#!/usr/bin/env python3
"""特权版（独立包名 + root 生命周期 + runuser 降权 + 只读 SMART 助手）回归测试。

覆盖：
1. 覆盖层静态：独立包名 / 权限 / UI 入口 / 生命周期 / 只读助手边界；商店包保持不变
2. 只读助手：设备名校验、固定 smartctl 参数、超时与输出上限、peer UID 校验、Unix Socket 往返
3. 运行时补丁：SMART 经助手读取、休眠盘跳过、助手不可达回退本地 smartctl、能力项与 snapshot 标记
4. 构建与文档：scripts/package.sh --privileged、README / AGENTS 同步

不依赖真机、不访问外网；运行：python3 tests/test_privileged_variant.py
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "package" / "app"))

import maibo  # noqa: E402
from maibo import collectors as coll_mod  # noqa: E402
from maibo import engine as engine_mod  # noqa: E402

maibo.__path__.append(str(ROOT / "package-priv" / "app" / "maibo"))
from maibo import priv_helper, priv_patch  # noqa: E402

PASS = 0


def check(cond, msg):
    global PASS
    if not cond:
        raise AssertionError(msg)
    PASS += 1
    print("  PASS", msg)


def parse_manifest(text):
    out = {}
    for line in text.splitlines():
        if "=" in line and not line.strip().startswith("#"):
            k, v = line.split("=", 1)
            out[k.strip()] = v.strip()
    return out


def _fake_smartctl(tmp, log_args=True, sleep_sec=0, big=0):
    p = Path(tmp) / "smartctl"
    lines = ["#!/bin/sh"]
    if log_args:
        lines.append('if [ -n "$FAKE_SMART_LOG" ]; then printf "%s\\n" "$*" >> "$FAKE_SMART_LOG"; fi')
    if sleep_sec:
        lines.append("sleep %s" % sleep_sec)
    if big:
        lines.append("i=0")
        lines.append('while [ "$i" -lt %d ]; do printf "xxxxxxxxxx"; i=$((i+1)); done' % (big // 10))
    else:
        lines.append('printf \'%s\\n\' \'{"smartctl":{"exit_status":0},"smart_status":{"passed":true}}\'')
    p.write_text("\n".join(lines) + "\n")
    os.chmod(p, 0o755)
    return str(p)


def test_static_overlay():
    print("[1] 覆盖层静态：独立包名 / 权限 / 生命周期 / 商店包不变")
    store_man = parse_manifest((ROOT / "package" / "manifest").read_text(encoding="utf-8"))
    priv_man = parse_manifest((ROOT / "package-priv" / "manifest").read_text(encoding="utf-8"))
    check(store_man["appname"] == "com.silasspace.maibo", "商店版 appname 保持 com.silasspace.maibo")
    check(priv_man["appname"] == "com.silasspace.maibo.priv",
          "特权版使用独立 appname com.silasspace.maibo.priv")
    check(priv_man["version"] == store_man["version"], "特权版与商店版版本一致")
    check("特权版" in priv_man["display_name"], "特权版显示名标注特权版")
    check(priv_man["desktop_applaunchname"] == "com.silasspace.maibo.priv.main",
          "特权版 desktop_applaunchname 匹配自身入口")
    check(priv_man["changelog"].startswith(store_man["version"] + "："),
          "特权版 changelog 以版本号开头")

    store_cfg = json.loads((ROOT / "package" / "config" / "privilege").read_text(encoding="utf-8"))
    priv_cfg = json.loads((ROOT / "package-priv" / "config" / "privilege").read_text(encoding="utf-8"))
    check(store_cfg["defaults"]["run-as"] == "package", "商店版权限保持 run-as=package")
    check(priv_cfg["defaults"]["run-as"] == "root", "特权版权限 run-as=root（仅生命周期）")
    check(priv_cfg["username"] == "maibo_priv" and priv_cfg["groupname"] == "maibo_priv",
          "特权版使用独立应用账号 maibo_priv")
    check(priv_cfg["join-groups"] == ["docker"], "特权版 join-groups 仅保留 docker")

    for rel in ("app/maibo/priv_helper.py", "app/maibo/priv_patch.py", "app/priv_boot.py"):
        check(not (ROOT / "package" / rel).exists(), "商店包不包含特权版文件：%s" % rel)
    check((ROOT / "package-priv" / "app" / "maibo" / "priv_helper.py").is_file(),
          "特权版覆盖层包含只读助手")

    ui = json.loads((ROOT / "package-priv" / "app" / "ui" / "config").read_text(encoding="utf-8"))
    entry = (ui.get(".url") or {}).get("com.silasspace.maibo.priv.main") or {}
    check(entry.get("gatewayPrefix") == "/app/com-silasspace-maibo-priv"
          and entry.get("url") == "/app/com-silasspace-maibo-priv"
          and entry.get("gatewaySocket") == "app.sock",
          "特权版 UI 入口使用独立网关路径与 app.sock")

    main = (ROOT / "package-priv" / "cmd" / "main").read_text(encoding="utf-8")
    check('APP_NAME="com.silasspace.maibo.priv"' in main
          and 'GATEWAY_PREFIX="/app/com-silasspace-maibo-priv"' in main,
          "特权版生命周期脚本包名与网关路径一致")
    check('runuser -u "$APP_USER"' in main and 'MAIBO_PRIV_SOCKET="$PRIV_SOCKET"' in main,
          "特权版用 runuser 降权启动服务并传递助手 Socket")
    check("ensure_dirs\n  rotate_log\n  start_helper\n  if status_app; then" in main,
          "启动顺序：整理目录 → 启动只读助手 → 启动 / 检查服务")
    check("  stop_service\n  stop_helper" in main, "停止顺序：先停服务再停助手")
    check('find_helper_pid' in main and '/^Uid:/ {print $2; exit}' in main,
          "助手进程识别要求 root 属主 + 脚本 / Socket 参数，不信任可写 pid 文件")
    check('is_app_pid()' in main and 'pid_uid' in main,
          "服务进程停止前校验属主为应用账号，避免 root 误杀其他进程")
    rc = subprocess.run(["bash", "-n", str(ROOT / "package-priv" / "cmd" / "main")])
    check(rc.returncode == 0, "特权版 cmd/main bash 语法检查通过")

    helper_text = (ROOT / "package-priv" / "app" / "maibo" / "priv_helper.py").read_text(
        encoding="utf-8")
    for need in ("SO_PEERCRED", "AF_UNIX", "subprocess.run", "DEVICE_RE", "MAX_OUTPUT"):
        check(need in helper_text, "只读助手包含边界：%s" % need)
    for bad in ("shell=True", "os.system", "AF_INET", "popen("):
        check(bad not in helper_text, "只读助手不包含：%s" % bad)
    boot = (ROOT / "package-priv" / "app" / "priv_boot.py").read_text(encoding="utf-8")
    check("priv_patch.install()" in boot and "server.main()" in boot,
          "特权版启动入口先安装补丁再启动原服务")
    patch_text = (ROOT / "package-priv" / "app" / "maibo" / "priv_patch.py").read_text(
        encoding="utf-8")
    check("特权采集已启用" in patch_text and 'snap["privileged"] = priv_helper.enabled()' in patch_text,
          "特权版补丁提供「特权采集已启用」能力项与 snapshot 标记")
    pkg_sh = (ROOT / "scripts" / "package.sh").read_text(encoding="utf-8")
    check("--privileged" in pkg_sh and "package-priv" in pkg_sh
          and "/app/com-silasspace-maibo-priv/" in pkg_sh,
          "打包脚本支持 --privileged 构建并改写变体 base href")
    agents = (ROOT / "AGENTS.md").read_text(encoding="utf-8")
    readme_en = (ROOT / "README.md").read_text(encoding="utf-8")
    readme_zh = (ROOT / "README.zh-CN.md").read_text(encoding="utf-8")
    check("package-priv" in agents and "com.silasspace.maibo.priv" in agents,
          "AGENTS.md 已记录特权版双轨权限与包名")
    check("com.silasspace.maibo.priv" in readme_en and "Privileged" in readme_en,
          "README.md 已记录特权版说明")
    check("com.silasspace.maibo.priv" in readme_zh and "特权版" in readme_zh,
          "README.zh-CN.md 已记录特权版说明")


def test_helper_validation():
    print("[2] 只读助手：校验、固定参数、超时与输出上限")
    for name in ("sda", "sdb", "nvme0n1", "sda1", "mmcblk0"):
        check(priv_helper.valid_device(name), "合法设备名：%s" % name)
    for bad in ("", " ../sda", "sda;rm -rf /", "sda/../x", "-sda", "a" * 33, "sda\n",
                "sda b", "../etc", None, 123):
        check(not priv_helper.valid_device(bad), "拒绝非法设备名：%r" % (bad,))

    exe = "/usr/sbin/smartctl"
    cmd = priv_helper.build_smartctl_cmd(exe, "sda", wake=False)
    check(cmd == [exe, "-j", "-n", "standby", "-H", "-A", "-i", "/dev/sda"],
          "默认固定 smartctl 参数（含 -n standby）")
    cmd_wake = priv_helper.build_smartctl_cmd(exe, "nvme0n1", wake=True)
    check(cmd_wake == [exe, "-j", "-H", "-A", "-i", "/dev/nvme0n1"],
          "允许唤醒时去掉 -n standby，设备路径由 /dev/ 前缀拼接")
    for args in (("sda", "yes"), ("../x", False)):
        try:
            priv_helper.build_smartctl_cmd(exe, *args)
            check(False, "非法参数应抛 ValueError")
        except ValueError:
            check(True, "非法参数抛 ValueError：%r" % (args,))

    tmp = tempfile.mkdtemp(prefix="maibo-helper-")
    try:
        fake = _fake_smartctl(tmp)
        log = os.path.join(tmp, "smart.log")
        os.environ["FAKE_SMART_LOG"] = log
        check(priv_helper.handle_request({"op": "ping"}).get("ok") is True, "ping 返回 ok")
        check(priv_helper.handle_request({"op": "evil"}).get("ok") is False, "拒绝白名单外操作")
        check(priv_helper.handle_request("x").get("ok") is False, "拒绝非对象请求")
        res = priv_helper.handle_request(
            {"op": "smart", "device": "../etc", "wake": False}, smartctl=fake)
        check(res.get("ok") is False and "设备名" in res.get("error", ""), "非法设备名不执行 smartctl")
        res = priv_helper.handle_request(
            {"op": "smart", "device": "sda", "wake": "yes"}, smartctl=fake)
        check(res.get("ok") is False and "wake" in res.get("error", ""), "wake 非布尔值被拒绝")
        res = priv_helper.handle_request(
            {"op": "smart", "device": "sda", "wake": False}, smartctl=fake)
        check(res.get("ok") is True and res.get("rc") == 0
              and "smart_status" in res.get("stdout", ""), "smart 请求返回 smartctl 原始输出")
        first = Path(log).read_text(encoding="utf-8").splitlines()[-1]
        check("-n standby" in first and "/dev/sda" in first
              and first.startswith("-j "), "助手按固定参数调用 smartctl（含 -n standby）")
        priv_helper.handle_request({"op": "smart", "device": "sda", "wake": True}, smartctl=fake)
        second = Path(log).read_text(encoding="utf-8").splitlines()[-1]
        check("-n standby" not in second, "wake=true 时命令不带 -n standby")

        check(priv_helper.run_smartctl(None, "sda").get("ok") is False,
              "无 smartctl 时返回不可用")
        missing = priv_helper.run_smartctl("/nonexistent/smartctl", "sda")
        check(missing.get("ok") is False and "未提供" in missing.get("error", ""),
              "smartctl 不存在时归类为未提供")

        slow_path = Path(tmp) / "slow-smartctl"
        slow_path.write_text("#!/bin/sh\nsleep 0.3\n")
        os.chmod(slow_path, 0o755)
        to = priv_helper.run_smartctl(str(slow_path), "sda", timeout=0.05)
        check(to.get("ok") is False and "超时" in to.get("error", ""), "smartctl 超时返回读取超时")

        big_path = Path(tmp) / "big-smartctl"
        big_path.write_text('#!/bin/sh\ni=0\nwhile [ "$i" -lt 200 ]; do printf "xxxxxxxxxx"; '
                            'i=$((i+1)); done\n')
        os.chmod(big_path, 0o755)
        big = priv_helper.run_smartctl(str(big_path), "sda", max_output=1000)
        check(big.get("ok") is False and "超出限制" in big.get("error", ""), "输出超过上限被拒绝")
    finally:
        os.environ.pop("FAKE_SMART_LOG", None)
        shutil.rmtree(tmp, ignore_errors=True)


def _start_test_server(sock_path, fake, allowed_uid=None, allowed_gid=None):
    srv = priv_helper.PrivHelperServer(
        str(sock_path), os.getuid() if allowed_uid is None else allowed_uid,
        allowed_gid=os.getgid() if allowed_gid is None else allowed_gid,
        smartctl=fake, cmd_timeout=1.0)
    th = threading.Thread(target=srv.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
    th.start()
    return srv, th


def test_helper_socket():
    print("[3] 只读助手：Unix Socket 往返与 peer UID 校验")
    tmp = tempfile.mkdtemp(prefix="mp-", dir=str(ROOT / ".tmp"))
    log = os.path.join(tmp, "smart.log")
    os.environ["FAKE_SMART_LOG"] = log
    fake = _fake_smartctl(tmp)
    sock = os.path.join(tmp, "priv.sock")
    sock2 = os.path.join(tmp, "priv2.sock")
    srv = srv2 = th = th2 = None
    try:
        srv, th = _start_test_server(sock, fake, allowed_uid=os.getuid(),
                                     allowed_gid=os.getgid())
        check(priv_helper.ping(sock, timeout=1.0), "ping 通过 Unix Socket 成功")
        got = priv_helper.probe_smart(sock, "sda", wake=False)
        check(got["rc"] == 0 and "smart_status" in got["stdout"], "probe_smart 返回 smartctl 输出")
        first = Path(log).read_text(encoding="utf-8").splitlines()[-1]
        check("-n standby" in first, "Socket 路径同样使用固定 -n standby 参数")
        priv_helper.probe_smart(sock, "sda", wake=True)
        second = Path(log).read_text(encoding="utf-8").splitlines()[-1]
        check("-n standby" not in second, "Socket 路径 wake=true 去掉 -n standby")
        bad = priv_helper.request(sock, {"op": "smart", "device": "../../x"})
        check(bad.get("ok") is False and "设备名" in bad.get("error", ""),
              "Socket 请求非法设备名被助手拒绝")

        srv2, th2 = _start_test_server(sock2, fake, allowed_uid=os.getuid() + 1,
                                       allowed_gid=os.getgid())
        check(not priv_helper.ping(sock2, timeout=0.5),
              "连接方 UID 不匹配时助手不响应（peer UID 校验生效）")
    finally:
        for s, t in ((srv, th), (srv2, th2)):
            if s is not None:
                s.shutdown()
                s.server_close()
            if t is not None:
                t.join(1.0)
        os.environ.pop("FAKE_SMART_LOG", None)
        shutil.rmtree(tmp, ignore_errors=True)


def test_patch_and_collector():
    print("[4] 运行时补丁：助手 SMART、休眠跳过、回退与能力标记")
    tmp = tempfile.mkdtemp(prefix="mp-", dir=str(ROOT / ".tmp"))
    log = os.path.join(tmp, "smart.log")
    os.environ["FAKE_SMART_LOG"] = log
    fake = _fake_smartctl(tmp)
    sock = os.path.join(tmp, "priv.sock")
    srv, th = _start_test_server(sock, fake, allowed_uid=os.getuid(),
                                 allowed_gid=os.getgid())
    old_env = os.environ.get("MAIBO_PRIV_SOCKET")
    try:
        # 先验证 snapshot 包装：用桩替身捕获 orig_snap，避免真正启动 Monitor
        real_snap = engine_mod.Monitor._build_snapshot
        engine_mod.Monitor._build_snapshot = lambda self, *a, **k: {"ok": True}

        os.environ["MAIBO_PRIV_SOCKET"] = sock
        check(priv_helper.enabled() and priv_helper.socket_path() == sock,
              "MAIBO_PRIV_SOCKET 控制特权版开关")
        priv_patch.install()
        priv_patch.install()  # 幂等
        mon_stub = SimpleNamespace(_services_error=None)
        snap = engine_mod.Monitor._build_snapshot(mon_stub)
        check(snap.get("privileged") is True, "特权版 snapshot 增加 privileged 标记")
        engine_mod.Monitor._build_snapshot = real_snap

        sample = {
            "sensors": {"count": 0}, "memory": {}, "network": {},
            "storage": {"arrays": [], "smart": {"available": True, "disks": {"sda": {"ok": True}}}},
            "gpu": {}, "npu": {},
        }
        docker = {"available": True, "running": 0, "stopped": 0}
        items = engine_mod.Monitor._build_capabilities(mon_stub, sample, docker, None, [])
        priv_items = [it for it in items if it.get("id") == "privileged"]
        check(len(priv_items) == 1 and priv_items[0]["label"] == "已启用"
              and "特权采集已启用" in priv_items[0]["note"],
              "特权版能力项显示「特权采集已启用」")
        os.environ.pop("MAIBO_PRIV_SOCKET", None)
        items2 = engine_mod.Monitor._build_capabilities(mon_stub, sample, docker, None, [])
        check(not any(it.get("id") == "privileged" for it in items2),
              "未设置 MAIBO_PRIV_SOCKET 时不显示特权能力项（商店版路径不变）")
        os.environ["MAIBO_PRIV_SOCKET"] = sock

        paths = SimpleNamespace(proc=Path("/nonexistent/proc"), sys=Path("/nonexistent/sys"),
                                etc=Path("/nonexistent/etc"))
        c = coll_mod.CoreCollector(paths)
        res = c._probe_smart_sync(["sda"], wake_hdd=False)
        d = (res.get("disks") or {}).get("sda") or {}
        check(res.get("available") is True and d.get("ok") is True and d.get("healthy") is True,
              "SMART 探测经只读助手取得健康结论")
        last_line = Path(log).read_text(encoding="utf-8").splitlines()[-1]
        check("-n standby" in last_line and "/dev/sda" in last_line,
              "补丁路径按唤醒配置传递 smartctl 参数")

        # 休眠盘默认跳过，允许唤醒后才查询
        c._hdd_power = {"sdb": "sleeping"}
        before = len(Path(log).read_text(encoding="utf-8").splitlines())
        res_sleep = c._probe_smart_sync(["sdb"], wake_hdd=False)
        after = len(Path(log).read_text(encoding="utf-8").splitlines())
        sd = (res_sleep.get("disks") or {}).get("sdb") or {}
        check(sd.get("skipped") is True and sd.get("asleep") is True and after == before
              and "休眠" in (res_sleep.get("reason") or ""),
              "休眠盘默认不调用助手，保留休眠标记")
        res_wake = c._probe_smart_sync(["sdb"], wake_hdd=True)
        check((res_wake.get("disks") or {}).get("sdb", {}).get("ok") is True
              and "-n standby" not in Path(log).read_text(encoding="utf-8").splitlines()[-1],
              "允许唤醒后经助手查询且去掉 -n standby")

        # 助手不可达回退本地 smartctl（原有实现）
        class _Proc:
            returncode = 0
            stdout = json.dumps({"smartctl": {"exit_status": 0},
                                 "smart_status": {"passed": True}})
            stderr = ""

        calls = []
        orig_run = coll_mod.subprocess.run
        coll_mod.subprocess.run = lambda *a, **k: (calls.append(a), _Proc())[1]
        try:
            c._find_smartctl = lambda: "/fake/smartctl"
            missing_sock = os.path.join(tmp, "missing.sock")
            os.environ["MAIBO_PRIV_SOCKET"] = missing_sock
            res_fb = c._probe_smart_sync(["sda"], wake_hdd=False)
            check(res_fb.get("available") is True and len(calls) == 1
                  and calls[0][0][0] == "/fake/smartctl",
                  "助手 Socket 不存在时回退本地 smartctl")
            Path(missing_sock).write_text("not a socket", encoding="utf-8")
            calls.clear()
            c._probe_smart_sync(["sda"], wake_hdd=False)
            check(len(calls) == 1, "助手连接失败时按盘回退本地 smartctl")
        finally:
            coll_mod.subprocess.run = orig_run
            os.environ["MAIBO_PRIV_SOCKET"] = sock

        # 助手未就绪时能力项如实降级
        priv_patch._PING_CACHE["ts"] = 0.0
        os.environ["MAIBO_PRIV_SOCKET"] = os.path.join(tmp, "none.sock")
        cap = priv_patch._priv_capability()
        check(cap["id"] == "privileged" and cap["label"] == "未就绪"
              and "回退" in cap["note"], "助手未运行时能力项显示未就绪并说明回退")
    finally:
        if old_env is None:
            os.environ.pop("MAIBO_PRIV_SOCKET", None)
        else:
            os.environ["MAIBO_PRIV_SOCKET"] = old_env
        os.environ.pop("FAKE_SMART_LOG", None)
        if srv is not None:
            srv.shutdown()
            srv.server_close()
        if th is not None:
            th.join(1.0)
        shutil.rmtree(tmp, ignore_errors=True)


def main():
    test_static_overlay()
    test_helper_validation()
    test_helper_socket()
    test_patch_and_collector()
    print("ALL PASS (%d checks)" % PASS)


if __name__ == "__main__":
    main()
