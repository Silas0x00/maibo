#!/usr/bin/env python3
"""特权版只读采集助手：提供白名单内的硬盘 SMART 读取。

特权版以 root 生命周期脚本启动本模块；Web 与采集服务降权为应用账号后，通过
本机 Unix Socket 请求读取 smartctl 输出。安全约束：
- 仅监听 TRIM_PKGVAR 下的 Unix Socket（root:应用组、0660），校验连接方 UID；
- 仅接受 ping / smart 两个操作，设备名严格校验，不接受任意路径或命令；
- 固定参数直接执行 smartctl（不经过 shell），带超时与输出上限，不写文件、不联网。
"""
import argparse
import json
import os
import re
import shutil
import signal
import socket
import socketserver
import struct
import subprocess
import sys
import threading

MAX_LINE = 4096
MAX_OUTPUT = 512 * 1024
MAX_STDERR = 64 * 1024
DEFAULT_TIMEOUT = 4.0
DEVICE_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,31}")
SMARTCTL_CANDIDATES = (
    "/usr/sbin/smartctl", "/sbin/smartctl", "/usr/bin/smartctl",
    "/usr/local/sbin/smartctl", "/usr/local/bin/smartctl",
)


class HelperUnavailable(Exception):
    """助手不可达或协议异常（调用方应回退本地读取）。"""


class HelperError(Exception):
    """助手已响应但拒绝或执行失败。"""


def find_smartctl():
    """查找系统 smartctl 可执行文件；找不到返回 None。"""
    path = shutil.which("smartctl")
    if path:
        return path
    for cand in SMARTCTL_CANDIDATES:
        if os.path.isfile(cand) and os.access(cand, os.X_OK):
            return cand
    return None


def valid_device(device):
    """校验设备名：只允许字母数字开头、无路径分隔符的短名称。"""
    return isinstance(device, str) and DEVICE_RE.fullmatch(device) is not None


def build_smartctl_cmd(exe, device, wake=False):
    """构造固定参数 smartctl 命令；设备名非法或参数类型异常抛 ValueError。"""
    if not valid_device(device):
        raise ValueError("设备名不合法")
    if not isinstance(wake, bool):
        raise ValueError("wake 必须是布尔值")
    dev = "/dev/" + device
    if wake:
        return [exe, "-j", "-H", "-A", "-i", dev]
    return [exe, "-j", "-n", "standby", "-H", "-A", "-i", dev]


def run_smartctl(exe, device, wake=False, timeout=DEFAULT_TIMEOUT, max_output=MAX_OUTPUT):
    """执行一次只读 smartctl；返回 {ok, rc, stdout, stderr} 或 {ok: False, error}。"""
    if not exe:
        return {"ok": False, "error": "系统未提供硬盘健康读取能力"}
    try:
        cmd = build_smartctl_cmd(exe, device, wake)
    except ValueError as exc:
        return {"ok": False, "error": str(exc)}
    try:
        proc = subprocess.run(
            cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            timeout=timeout, universal_newlines=True)
    except subprocess.TimeoutExpired:
        return {"ok": False, "error": "读取超时"}
    except FileNotFoundError:
        return {"ok": False, "error": "系统未提供硬盘健康读取能力"}
    except OSError:
        return {"ok": False, "error": "无法读取硬盘健康信息"}
    out = proc.stdout or ""
    err = proc.stderr or ""
    if len(out.encode("utf-8", "replace")) > max_output:
        return {"ok": False, "error": "读取结果超出限制"}
    if len(err.encode("utf-8", "replace")) > MAX_STDERR:
        return {"ok": False, "error": "读取结果超出限制"}
    return {"ok": True, "rc": int(proc.returncode), "stdout": out, "stderr": err}


def handle_request(req, smartctl=None, timeout=DEFAULT_TIMEOUT, max_output=MAX_OUTPUT):
    """处理单个请求对象；所有字段按不可信输入校验，返回可序列化字典。"""
    if not isinstance(req, dict):
        return {"ok": False, "error": "请求格式错误"}
    op = req.get("op")
    if op == "ping":
        return {"ok": True, "op": "ping", "pid": os.getpid()}
    if op != "smart":
        return {"ok": False, "error": "不支持的操作"}
    device = req.get("device")
    if not valid_device(device):
        return {"ok": False, "error": "设备名不合法"}
    wake = req.get("wake", False)
    if not isinstance(wake, bool):
        return {"ok": False, "error": "wake 必须是布尔值"}
    exe = smartctl or find_smartctl()
    res = run_smartctl(exe, device, wake=wake, timeout=timeout, max_output=max_output)
    res["op"] = "smart"
    return res


def _peer_uid_ctypes(conn):
    """macOS 等 BSD 系统用 libc getpeereid(fd, &uid, &gid) 读取连接方 UID。"""
    try:
        import ctypes
        libc = ctypes.CDLL(None)
        uid = ctypes.c_uint32()
        gid = ctypes.c_uint32()
        rc = libc.getpeereid(conn.fileno(), ctypes.byref(uid), ctypes.byref(gid))
        if rc == 0:
            return int(uid.value)
    except (AttributeError, OSError, ImportError):
        pass
    return None


def peer_uid(conn):
    """读取连接方 UID（Linux 用 SO_PEERCRED，BSD / macOS 回退 getpeereid）。"""
    if hasattr(socket, "SO_PEERCRED"):
        try:
            raw = conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize("3i"))
            _pid, uid, _gid = struct.unpack("3i", raw)
            return uid
        except (AttributeError, OSError):
            pass
    try:
        uid, _gid = conn.getpeereid()
        return uid
    except (AttributeError, OSError):
        return _peer_uid_ctypes(conn)


class _HelperHandler(socketserver.StreamRequestHandler):
    """单连接处理：校验连接方 UID，读取一行 JSON 并返回一行 JSON。"""

    def handle(self):
        try:
            self.connection.settimeout(5.0)
            if peer_uid(self.connection) != self.server.allowed_uid:
                return
            raw = self.rfile.readline(MAX_LINE + 1)
            if not raw or len(raw) > MAX_LINE:
                self._reply({"ok": False, "error": "请求过长或为空"})
                return
            try:
                req = json.loads(raw.decode("utf-8", "replace"))
            except ValueError:
                self._reply({"ok": False, "error": "请求不是合法 JSON"})
                return
            res = handle_request(
                req, smartctl=self.server.smartctl,
                timeout=self.server.cmd_timeout, max_output=self.server.max_output)
            self._reply(res)
        except (OSError, socket.timeout):
            return

    def _reply(self, obj):
        data = json.dumps(obj, ensure_ascii=False).encode("utf-8") + b"\n"
        try:
            self.wfile.write(data)
        except OSError:
            pass


class PrivHelperServer(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    """多线程 Unix Socket 服务；Socket 属主 root:应用组、权限 0660。"""

    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, socket_path, allowed_uid, allowed_gid=None, smartctl=None,
                 cmd_timeout=DEFAULT_TIMEOUT, max_output=MAX_OUTPUT):
        if os.path.exists(socket_path):
            os.unlink(socket_path)
        super().__init__(socket_path, _HelperHandler)
        self.allowed_uid = int(allowed_uid)
        self.smartctl = smartctl
        self.cmd_timeout = float(cmd_timeout)
        self.max_output = int(max_output)
        if os.geteuid() == 0 and allowed_gid is not None:
            os.chown(socket_path, 0, int(allowed_gid))
        os.chmod(socket_path, 0o660)


def serve(socket_path, allowed_uid, allowed_gid=None, smartctl=None,
          cmd_timeout=DEFAULT_TIMEOUT, max_output=MAX_OUTPUT):
    """启动助手服务并阻塞直到收到退出信号；退出时清理 Socket。"""
    srv = PrivHelperServer(
        socket_path, allowed_uid, allowed_gid=allowed_gid, smartctl=smartctl,
        cmd_timeout=cmd_timeout, max_output=max_output)
    stop_once = threading.Event()

    def _stop(signum, _frame):
        if stop_once.is_set():
            return
        stop_once.set()
        threading.Thread(target=srv.shutdown, daemon=True).start()

    try:
        signal.signal(signal.SIGTERM, _stop)
        signal.signal(signal.SIGINT, _stop)
    except (ValueError, OSError):
        pass
    try:
        srv.serve_forever(poll_interval=0.3)
    finally:
        try:
            srv.server_close()
        except OSError:
            pass
        try:
            if os.path.exists(socket_path):
                os.unlink(socket_path)
        except OSError:
            pass


def _read_reply(sock, limit=2 * 1024 * 1024):
    """读取一行响应（最多 limit 字节）；对端关闭或超长时抛 HelperUnavailable。"""
    chunks = []
    total = 0
    while True:
        chunk = sock.recv(65536)
        if not chunk:
            break
        chunks.append(chunk)
        total += len(chunk)
        if total > limit:
            raise HelperUnavailable("助手响应过长")
        if b"\n" in chunk:
            break
    return b"".join(chunks).split(b"\n", 1)[0]


def request(socket_path, payload, timeout=6.0):
    """向助手发送一条 JSON 请求并解析响应；传输层失败抛 HelperUnavailable。"""
    if not socket_path:
        raise HelperUnavailable("未配置助手 Socket")
    sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    raw = b""
    try:
        sock.settimeout(timeout)
        sock.connect(socket_path)
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8") + b"\n"
        sock.sendall(data)
        raw = _read_reply(sock)
    except (OSError, socket.timeout, ValueError) as exc:
        raise HelperUnavailable(str(exc) or "助手不可用")
    finally:
        try:
            sock.close()
        except OSError:
            pass
    if not raw:
        raise HelperUnavailable("助手没有响应")
    try:
        obj = json.loads(raw.decode("utf-8", "replace"))
    except ValueError:
        raise HelperUnavailable("助手响应无法解析")
    if not isinstance(obj, dict):
        raise HelperUnavailable("助手响应格式错误")
    return obj


def socket_path():
    """返回当前进程配置的助手 Socket（未启用时返回空字符串）。"""
    return os.environ.get("MAIBO_PRIV_SOCKET") or ""


def enabled():
    """是否运行在特权版（仅特权版启动入口设置 MAIBO_PRIV_SOCKET）。"""
    return bool(socket_path())


def ping(path, timeout=0.3):
    """快速探活；任何异常都返回 False。"""
    try:
        res = request(path, {"op": "ping"}, timeout=timeout)
    except HelperUnavailable:
        return False
    return bool(res.get("ok"))


def probe_smart(path, device, wake=False, timeout=DEFAULT_TIMEOUT + 2.0):
    """请求助手读取单盘 SMART；不可达抛 HelperUnavailable，业务失败抛 HelperError。"""
    res = request(path, {"op": "smart", "device": device, "wake": bool(wake)},
                  timeout=timeout)
    if not res.get("ok"):
        raise HelperError(str(res.get("error") or "无法读取硬盘健康信息"))
    try:
        rc = int(res.get("rc") or 0)
    except (TypeError, ValueError):
        raise HelperUnavailable("助手响应格式错误")
    return {
        "stdout": str(res.get("stdout") or ""),
        "rc": rc,
        "stderr": str(res.get("stderr") or ""),
    }


def main(argv=None):
    """命令行入口：--socket / --uid / --gid / --smartctl（仅测试时显式指定）。"""
    ap = argparse.ArgumentParser(description="Maibo 特权版只读采集助手")
    ap.add_argument("--socket", required=True)
    ap.add_argument("--uid", type=int, required=True)
    ap.add_argument("--gid", type=int, default=None)
    ap.add_argument("--smartctl", default=None)
    args = ap.parse_args(argv)
    if not os.path.isabs(args.socket):
        sys.stderr.write("socket path must be absolute\n")
        return 2
    serve(args.socket, args.uid, allowed_gid=args.gid, smartctl=args.smartctl)
    return 0


if __name__ == "__main__":
    sys.exit(main())
