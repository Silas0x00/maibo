#!/usr/bin/env python3
"""0.3.0 返工回归测试（不依赖真机、不访问外网、不写仓库文件）。

覆盖：
1. 进程归组：容器 cgroup / systemd 服务 / 同名程序；组汇总与排序；进程详情父子与所属分组
2. 引擎容器组名补齐（容器 · <name>）
3. HTTP 路由：/api/processes 参数校验与截断、settings / snapshot 剔除 notify、
   PUT /api/settings 拒绝 notify、非管理员通知接口边界
4. 飞书一键授权（设备流）：begin → 轮询 pending / 节流 / 成功写 0600 凭据并启用渠道、
   拒绝 / 过期 / Lark 重试 / 配置失败回滚、通用保存不能注入应用凭据、应用私聊发送与 token 失效重试
5. 清空通知记录与在途发送竞态（epoch 递增后不写回日志 / 任务）
6. 前端静态断言：移动底栏 5 项与「更多」高亮、每核明细、全部进程分组面板、
   进程抽屉父子信息、飞书一键授权卡片、通知表单抗刷新、通知定位

运行：python3 tests/test_0_3_rework.py
"""
import json
import os
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "package" / "app"))

from maibo import notify as notify_mod  # noqa: E402
from maibo.collectors import CoreCollector  # noqa: E402
from maibo.config import Paths, SettingsStore  # noqa: E402
from maibo.engine import Monitor  # noqa: E402
from maibo.notify import Notifier, NotifyError  # noqa: E402
import server as maibo_server  # noqa: E402

PASS = 0
PREFIX = "/app/com-silasspace-maibo"


def check(cond, msg):
    global PASS
    if not cond:
        raise AssertionError(msg)
    PASS += 1
    print("  PASS", msg)


def make_paths(tmp):
    paths = Paths(
        appdest=os.path.join(tmp, "app"),
        etcdir=os.path.join(tmp, "etc"),
        vardir=os.path.join(tmp, "var"),
        tmpdir=os.path.join(tmp, "tmp"),
        proc_root=os.path.join(tmp, "proc"),
        sys_root=os.path.join(tmp, "sys"),
        etc_root=os.path.join(tmp, "etcroot"),
        vol_root=os.path.join(tmp, "vol"),
        run_root=os.path.join(tmp, "run"),
        socket_path=os.path.join(tmp, "app.sock"),
        docker_sock=os.path.join(tmp, "docker.sock"),
        dev=True,
    )
    paths.ensure_dirs()
    return paths


def _http(opener, port, method, path, body=None, headers=None):
    url = "http://127.0.0.1:%d%s%s" % (port, PREFIX, path)
    data = None
    hdrs = dict(headers or {})
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        hdrs.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
    try:
        with opener.open(req, timeout=5) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8")
        try:
            return e.code, json.loads(raw)
        except ValueError:
            return e.code, raw


# ---------- [1] 进程归组与详情 ----------

def _write_proc(root, pid, name, ppid, cgroup_text, cmdline="", threads=1, rss_kb=100):
    d = Path(root) / str(pid)
    d.mkdir(parents=True, exist_ok=True)
    fields = ["S"] + ["0"] * 21
    fields[1] = str(ppid)
    (d / "stat").write_text("%d (%s) %s\n" % (pid, name, " ".join(fields)), encoding="utf-8")
    (d / "status").write_text(
        "Name:\t%s\nState:\tS (sleeping)\nPPid:\t%d\nThreads:\t%d\n"
        "VmRSS:\t%d kB\nUid:\t0\t0\t0\t0\n" % (name, ppid, threads, rss_kb),
        encoding="utf-8")
    (d / "cmdline").write_bytes(cmdline.encode("utf-8"))
    if cgroup_text is not None:
        (d / "cgroup").write_text(cgroup_text, encoding="utf-8")


def test_process_grouping_and_detail():
    print("[1] 进程归组（容器 / 服务 / 程序）与进程详情父子信息")
    cid = "a" * 64
    check(CoreCollector._group_hint("0::/system.slice/docker-%s.scope" % cid)
          == ("container", "container:" + cid[:12], "容器 " + cid[:12], cid[:12]),
          "cgroup v2 docker scope 归为容器组")
    check(CoreCollector._group_hint("1:memory:/docker/%s\n" % cid)[0:2]
          == ("container", "container:" + cid[:12]),
          "cgroup v1 /docker/<id> 归为容器组")
    hint = CoreCollector._group_hint("0::/system.slice/ssh.service")
    check(hint[0] == "service" and hint[1] == "unit:ssh.service" and hint[2] == "ssh",
          "systemd .service 单元归为服务组并去掉 .service 后缀")
    check(CoreCollector._group_hint("0::/user.slice/user-1000.slice/user@1000.service/app.slice") is None,
          "user@ 用户实例单元不作为服务组")
    check(CoreCollector._group_hint("0::/init.scope") is None
          and CoreCollector._group_hint("") is None,
          "init.scope 与缺失 cgroup 落入程序名兜底")

    with tempfile.TemporaryDirectory(prefix="maibo-rework-proc-") as tmp:
        paths = make_paths(tmp)
        _write_proc(paths.proc, 1, "systemd", 0, "0::/init.scope", "/sbin/init", threads=3, rss_kb=200)
        _write_proc(paths.proc, 2, "kthreadd", 0, None, "", threads=1, rss_kb=0)
        _write_proc(paths.proc, 3, "kworker/0:0", 2, None, "", threads=1, rss_kb=0)
        _write_proc(paths.proc, 101, "nginx", 1, "0::/init.scope", "nginx: master", threads=2, rss_kb=1000)
        _write_proc(paths.proc, 102, "nginx", 101, None, "nginx: worker", threads=1, rss_kb=500)
        _write_proc(paths.proc, 200, "sshd", 1, "0::/system.slice/ssh.service", "/usr/sbin/sshd", threads=1, rss_kb=300)
        _write_proc(paths.proc, 300, "dockerd", 1, "0::/system.slice/docker-%s.scope" % cid,
                    "/usr/bin/dockerd", threads=4, rss_kb=100)

        c = CoreCollector(paths)
        c._proc_cache = [
            {"pid": 1, "ppid": 0, "name": "systemd", "cpu_pct": 1.0, "mem_bytes": 2000, "threads": 3, "started_at": 1000},
            {"pid": 2, "ppid": 0, "name": "kthreadd", "cpu_pct": 0.5, "mem_bytes": 0, "threads": 1, "started_at": 1000},
            {"pid": 3, "ppid": 2, "name": "kworker/0:0", "cpu_pct": 0.2, "mem_bytes": 0, "threads": 1, "started_at": 1000},
            {"pid": 101, "ppid": 1, "name": "nginx", "cpu_pct": 10.0, "mem_bytes": 10000, "threads": 2, "started_at": 1000},
            {"pid": 102, "ppid": 101, "name": "nginx", "cpu_pct": 5.0, "mem_bytes": 5000, "threads": 1, "started_at": 1000},
            {"pid": 200, "ppid": 1, "name": "sshd", "cpu_pct": 3.0, "mem_bytes": 3000, "threads": 1, "started_at": 1000},
            {"pid": 300, "ppid": 1, "name": "dockerd", "cpu_pct": 20.0, "mem_bytes": 1000, "threads": 4, "started_at": 1000},
        ]
        c._proc_total = 7
        c._proc_cache_ts = 12345.0

        res = c.processes_list("cpu")
        check(res["total"] == 7 and res["shown"] == 7 and len(res["items"]) == 7,
              "processes_list 返回 total / shown / items")
        groups = {g["key"]: g for g in res["groups"]}
        check(len(groups) == 5 and "container:" + cid[:12] in groups
              and "unit:ssh.service" in groups and "proc:nginx" in groups and "proc:systemd" in groups
              and "kernel:kernel" in groups,
              "进程按容器 / systemd 服务 / 内核线程 / 程序名归为五组")
        ng = groups["proc:nginx"]
        check(ng["kind"] == "app" and ng["label"] == "nginx" and ng["count"] == 2
              and abs(ng["cpu_pct"] - 15.0) < 1e-6 and ng["mem_bytes"] == 15000
              and ng["threads"] == 3,
              "同名程序组汇总 CPU / 内存 / 线程与进程数")
        kg = groups["kernel:kernel"]
        check(kg["kind"] == "kernel" and kg["label"] == "内核线程" and kg["count"] == 2
              and abs(kg["cpu_pct"] - 0.7) < 1e-6 and kg["mem_bytes"] == 0
              and kg["threads"] == 2,
              "内核线程（kthreadd 及其子进程）单独归为内核线程组并汇总线程数")
        cg = groups["container:" + cid[:12]]
        check(cg["kind"] == "container" and cg["label"] == "容器 " + cid[:12]
              and cg["count"] == 1 and cg["ref"] == cid[:12] and cg["threads"] == 4,
              "容器组带 kind / ref / 线程合计与容器标签")
        sg = groups["unit:ssh.service"]
        check(sg["kind"] == "service" and sg["label"] == "ssh" and sg["count"] == 1,
              "服务组标签去掉 .service 后缀")
        order = [g["key"] for g in res["groups"]]
        check(order[0] == "container:" + cid[:12] and order[1] == "proc:nginx"
              and order[-1] == "kernel:kernel",
              "默认按 CPU 汇总降序排列分组")
        by_pid = {e["pid"]: e for e in res["items"]}
        check(by_pid[300]["group_kind"] == "container"
              and by_pid[102]["group_key"] == "proc:nginx"
              and by_pid[200]["group_label"] == "ssh"
              and by_pid[2]["group_kind"] == "kernel"
              and by_pid[3]["group_key"] == "kernel:kernel"
              and all("group_key" in e and "group_label" in e for e in res["items"]),
              "每个进程条目带 group_key / group_kind / group_label")

        res_mem = c.processes_list("mem")
        check([g["key"] for g in res_mem["groups"]][:2] == ["proc:nginx", "unit:ssh.service"]
              and res_mem["groups"][-1]["key"] == "kernel:kernel",
              "sort=mem 按内存汇总降序")
        res_pid = c.processes_list("pid")
        check([g["key"] for g in res_pid["groups"]][:2] == ["proc:systemd", "kernel:kernel"],
              "sort=pid 按组内最小 PID 升序")
        res_name = c.processes_list("name")
        check(res_name["groups"][0]["label"] == "nginx"
              and res_name["groups"][1]["label"] == "ssh",
              "sort=name 按组标签名升序")
        check(c.processes_list("bogus")["sort"] == "cpu", "未知排序回退 cpu")

        # 详情：父进程名、子进程列表、所属分组
        d1 = c.process_detail(1)
        check(d1["parent_name"] == "" and d1["children_count"] == 3
              and [k["pid"] for k in d1["children"]] == [300, 101, 200]
              and d1["group_kind"] == "app" and d1["group_label"] == "systemd",
              "进程详情返回父进程名、按 CPU 排序的子进程与所属分组")
        d101 = c.process_detail(101)
        check(d101["parent_name"] == "systemd" and d101["children_count"] == 1
              and d101["children"][0]["pid"] == 102
              and d101["group_key"] == "proc:nginx" and d101["group_label"] == "nginx",
              "父进程详情带子进程（PID / 名称 / CPU / 内存）")
        d300 = c.process_detail(300)
        check(d300["group_kind"] == "container" and d300["group_label"] == "容器 " + cid[:12],
              "容器内进程详情带容器分组")
        d2 = c.process_detail(2)
        d3 = c.process_detail(3)
        check(d2["group_kind"] == "kernel" and d2["group_key"] == "kernel:kernel"
              and d2["group_label"] == "内核线程" and d2["children_count"] == 1
              and d2["children"][0]["pid"] == 3,
              "kthreadd 详情归为内核线程组并带子进程")
        check(d3["group_kind"] == "kernel" and d3["parent_name"] == "kthreadd",
              "内核线程子进程详情带父进程名与内核线程分组")
        check(c.process_detail(99999) is None, "不存在的进程返回 None")


def test_engine_container_labels():
    print("[2] 引擎进程接口用 Docker 快照补齐容器组名")
    cid12 = "abcdef123456"

    class FakeCollector:
        def processes_list(self, sort="cpu"):
            return {
                "ts": 1, "total": 1, "shown": 1, "sort": sort,
                "items": [{"pid": 7, "name": "node", "group_kind": "container",
                           "group_key": "container:" + cid12, "group_label": "容器 " + cid12}],
                "groups": [{"key": "container:" + cid12, "kind": "container",
                            "label": "容器 " + cid12, "ref": cid12,
                            "cpu_pct": 2.0, "mem_bytes": 1024, "count": 1}],
            }

    class FakeDocker:
        def snapshot(self):
            return {"available": True, "items": [{"id": cid12 + "0" * 52, "name": "immich-server"}]}

    class FakeMon:
        collector = FakeCollector()
        docker = FakeDocker()

    res = Monitor.processes(FakeMon(), sort="cpu")
    check(res["groups"][0]["label"] == "容器 · immich-server"
          and res["groups"][0]["container_id"] == cid12
          and res["items"][0]["group_label"] == "容器 · immich-server",
          "容器组与进程条目标签补成「容器 · <名称>」")
    check(res["sort"] == "cpu" and res["shown"] == 1, "保留排序与计数")


# ---------- [3] HTTP 路由 ----------

class _FakeStore:
    def __init__(self, data):
        self.data = data

    def load(self):
        return json.loads(json.dumps(self.data))

    def update(self, patch):
        self.data.update(patch)
        return self.load()


class _FakeMon:
    def __init__(self):
        self.calls = []
        self.settings = _FakeStore({
            "refresh_interval": 2, "alert_profile": "quiet",
            "collect": {"sensors": True, "containers": True, "smart": True, "history": True},
            "rule_overrides": {}, "notify": {"min_severity": "severe", "secret_marker": 1},
        })
        self._procs = {
            "ts": 1, "total": 3, "shown": 3, "sort": "cpu",
            "items": [{"pid": 1, "name": "a"}, {"pid": 2, "name": "b"}, {"pid": 3, "name": "c"}],
            "groups": [{"key": "proc:a", "kind": "app", "label": "a"}],
        }

    def snapshot(self):
        return {"ts": 1, "host": {}, "settings": self.settings.load()}

    def processes(self, sort="cpu"):
        d = json.loads(json.dumps(self._procs))
        d["sort"] = sort
        self.calls.append(("processes", sort))
        return d

    def apply_settings(self, settings):
        self.calls.append(("apply_settings",))

    def notify_describe(self):
        return {"min_severity": "severe", "channels": {}}

    def notify_feishu_auth_poll(self):
        self.calls.append(("feishu_poll",))
        return {"status": "idle"}

    def notify_feishu_auth_start(self, brand="feishu"):
        self.calls.append(("feishu_start", brand))
        return {"ok": True, "verification_uri_complete": "https://accounts.feishu.cn/x",
                "user_code": "ABCD", "expires_in": 300, "interval": 5}


def test_http_routes_and_sanitize():
    print("[3] HTTP：/api/processes、settings / snapshot 剔除 notify 与通知接口权限")
    fake = _FakeMon()
    httpd = maibo_server.ThreadingDevHTTPServer(("127.0.0.1", 0), maibo_server.MaiboHandler)
    httpd.monitor = fake
    httpd.dev_mode = True
    httpd.gateway_prefix = PREFIX
    httpd.www_dir = ROOT / "package" / "app" / "www"
    port = httpd.server_address[1]
    th = threading.Thread(target=httpd.serve_forever,
                          kwargs={"poll_interval": 0.05}, daemon=True)
    th.start()
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    admin_headers = {"X-Trim-Userid": "1000", "X-Trim-Username": "admin",
                     "X-Trim-Isadmin": "true"}
    user_headers = {"X-Trim-Userid": "1001", "X-Trim-Username": "viewer",
                    "X-Trim-Isadmin": "false"}
    try:
        st, body = _http(opener, port, "GET", "/api/snapshot")
        check(st == 200 and "notify" not in (body.get("settings") or {}),
              "GET /api/snapshot 不再下发 settings.notify")
        st, body = _http(opener, port, "GET", "/api/settings")
        check(st == 200 and "notify" not in (body.get("settings") or {}),
              "GET /api/settings 不再下发 settings.notify")
        st, body = _http(opener, port, "PUT", "/api/settings",
                         {"notify": {"min_severity": "critical"}})
        check(st == 400 and "通知设置接口" in body.get("error", ""),
              "PUT /api/settings 携带 notify 返回 400（必须走 /api/notify）")
        check("secret_marker" in fake.settings.load().get("notify", {}),
              "被拒绝的请求不会改动已保存的通知配置")
        st, body = _http(opener, port, "PUT", "/api/settings", {"refresh_interval": 5})
        check(st == 200 and body["settings"].get("refresh_interval") == 5
              and "notify" not in body["settings"]
              and body.get("admin") is True,
              "PUT /api/settings 响应同样剔除 notify（与 GET 脱敏一致）")

        st, body = _http(opener, port, "GET", "/api/processes?sort=mem")
        check(st == 200 and body.get("sort") == "mem" and body["shown"] == 3
              and body["truncated"] is False,
              "GET /api/processes 返回进程与分组（sort 透传）")
        st, body = _http(opener, port, "GET", "/api/processes?sort=pid")
        check(st == 200 and body.get("sort") == "pid", "sort=pid 合法")
        st, body = _http(opener, port, "GET", "/api/processes?sort=bad")
        check(st == 400 and "sort" in body.get("error", ""), "非法 sort 返回 400")
        st, body = _http(opener, port, "GET", "/api/processes?limit=abc")
        check(st == 400 and "limit" in body.get("error", ""), "非数字 limit 返回 400")
        st, body = _http(opener, port, "GET", "/api/processes?limit=-1")
        check(st == 400 and "负数" in body.get("error", ""), "负数 limit 返回 400")
        st, body = _http(opener, port, "GET", "/api/processes?limit=2")
        check(st == 200 and len(body["items"]) == 2 and body["shown"] == 2
              and body["truncated"] is True and body["total"] == 3,
              "limit 截断 items 并同步 shown / truncated")
        st, body = _http(opener, port, "GET", "/api/processes?limit=100")
        check(st == 200 and len(body["items"]) == 3 and body["truncated"] is False,
              "limit 大于总数时不截断")

        # 权限边界：非管理员可看进程列表，但通知接口仅管理员
        httpd.dev_mode = False
        st, body = _http(opener, port, "GET", "/api/snapshot", headers=user_headers)
        check(st == 200 and "notify" not in (body.get("settings") or {}),
              "非管理员快照同样不含 notify")
        st, body = _http(opener, port, "GET", "/api/processes", headers=user_headers)
        check(st == 200 and len(body["items"]) == 3, "非管理员可读取全部进程列表")
        st, body = _http(opener, port, "GET", "/api/notify", headers=user_headers)
        check(st == 200 and body == {"admin": False}, "非管理员 GET /api/notify 只返回 admin:false")
        st, body = _http(opener, port, "GET", "/api/notify/feishu/auth/status",
                         headers=user_headers)
        check(st == 403 and "管理员" in body.get("error", ""),
              "非管理员不能查询飞书授权状态")
        st, body = _http(opener, port, "POST", "/api/notify/feishu/auth/start",
                         {}, headers=user_headers)
        check(st == 403 and "管理员" in body.get("error", ""),
              "非管理员不能发起飞书授权")
        st, body = _http(opener, port, "GET", "/api/notify/feishu/auth/status",
                         headers=admin_headers)
        check(st == 200 and body.get("status") == "idle"
              and ("feishu_poll",) in fake.calls,
              "管理员可查询飞书授权状态")
        st, body = _http(opener, port, "POST", "/api/notify/feishu/auth/start",
                         {}, headers=admin_headers)
        check(st == 200 and body.get("ok") is True
              and body.get("verification_uri_complete") == "https://accounts.feishu.cn/x"
              and ("feishu_start", "feishu") in fake.calls,
              "管理员可发起飞书授权并拿到授权链接")
    finally:
        httpd.shutdown()
        httpd.server_close()
        th.join(timeout=2)


# ---------- [4] 飞书一键授权（设备流） ----------

def _make_notifier(tmp):
    paths = make_paths(tmp)
    store = SettingsStore(paths.settings_path)
    n = Notifier(paths, store)
    return n, store, paths


def _with_patches(patches, fn):
    saved = {}
    for key, val in patches.items():
        saved[key] = getattr(notify_mod, key)
        setattr(notify_mod, key, val)
    try:
        return fn()
    finally:
        for key, val in saved.items():
            setattr(notify_mod, key, val)


def test_feishu_auth_flow():
    print("[4] 飞书一键授权（设备流）：发起 → 轮询 → 写凭据 → 启用 → 私聊发送")
    begin_calls = []
    poll_calls = []

    def fake_begin(brand="feishu"):
        begin_calls.append(brand)
        return {"device_code": "dc-1", "user_code": "ABCD",
                "verification_uri_complete": "https://accounts.feishu.cn/device?code=ABCD",
                "expires_in": 300, "interval": 5}

    seq = [
        {"status": "pending"},
        {"status": "success", "client_id": "cli_1", "client_secret": "sec_1",
         "open_id": "ou_1", "tenant_brand": "feishu"},
    ]

    def fake_poll(device_code, brand="feishu"):
        poll_calls.append((device_code, brand))
        return seq.pop(0)

    notify_mod._FEISHU_TOKEN_CACHE.clear()

    def run():
        with tempfile.TemporaryDirectory(prefix="maibo-rework-fs-") as tmp:
            n, store, paths = _make_notifier(tmp)
            try:
                start = n.feishu_auth_start()
                check(start["verification_uri_complete"].startswith("https://accounts.feishu.cn/")
                      and start["user_code"] == "ABCD" and start["expires_in"] == 300
                      and start["interval"] == 5 and begin_calls == ["feishu"],
                      "发起授权返回授权链接 / 用户码 / 有效期 / 间隔")
                r1 = n.feishu_auth_poll()
                check(r1["status"] == "pending" and len(poll_calls) == 1,
                      "首次轮询返回 pending 并请求一次")
                r2 = n.feishu_auth_poll()
                check(r2["status"] == "pending" and len(poll_calls) == 1,
                      "轮询遵守 interval，不会密集请求")
                n._feishu_auth["last_poll"] = 0.0
                r3 = n.feishu_auth_poll()
                check(r3["status"] == "success" and r3.get("configured") is True
                      and r3.get("enabled") is True and len(poll_calls) == 2,
                      "用户确认后轮询成功并自动启用渠道")
                sec_path = paths.notify_secrets_path
                check(sec_path.is_file() and (os.stat(str(sec_path)).st_mode & 0o777) == 0o600,
                      "飞书应用凭据写入独立凭据文件（0600）")
                sec = json.loads(sec_path.read_text(encoding="utf-8"))
                fe = sec.get("feishu") or {}
                check(fe.get("app_id") == "cli_1" and fe.get("app_secret") == "sec_1"
                      and fe.get("open_id") == "ou_1" and fe.get("brand") == "feishu",
                      "凭据文件保存 app_id / app_secret / open_id / brand")
                cfg = store.load()
                check(cfg["notify"]["channels"]["feishu"]["enabled"] is True,
                      "授权成功后自动写入并启用飞书渠道")
                desc = n.describe()["channels"]["feishu"]
                check(desc["configured"] is True and desc["mode"] == "app"
                      and desc["app_set"] is True and desc["open_id_set"] is True
                      and desc["brand"] == "feishu"
                      and desc["webhook_url_set"] is False,
                      "通知描述只返回标志位（mode=app）且不回显凭据")
                r4 = n.feishu_auth_poll()
                check(r4["status"] == "success" and len(poll_calls) == 2,
                      "授权成功后不再重复请求网络")

                try:
                    n.save({"secrets": {"feishu": {"app_id": "evil"}}})
                    rejected = False
                except ValueError as exc:
                    rejected = "未知的凭据字段" in str(exc)
                check(rejected, "通用保存接口不能注入飞书应用凭据（app_id 等仅授权流程可写）")

                # 应用私聊发送 + token 失效重试一次
                calls = []
                msg_fail = [True]

                def fake_post(url, payload, headers=None, timeout=None, form=False):
                    calls.append((url, payload, headers or {}))
                    if "tenant_access_token" in url:
                        tok = "tok1" if sum(1 for u, _, _ in calls if "tenant_access_token" in u) == 1 else "tok2"
                        return {"code": 0, "tenant_access_token": tok, "expire": 7200}
                    if msg_fail[0]:
                        msg_fail[0] = False
                        return {"code": 99991663, "msg": "token invalid"}
                    return {"code": 0, "msg": "ok"}

                res = _with_patches({"_post_json_obj": fake_post}, lambda: n.test("feishu"))
                check(res["ok"] is True and res.get("error") is None,
                      "授权后的飞书渠道测试发送成功")
                tok_calls = [c for c in calls if "tenant_access_token" in c[0]]
                msg_calls = [c for c in calls if "im/v1/messages" in c[0]]
                check(len(tok_calls) == 2 and len(msg_calls) == 2,
                      "tenant_access_token 失效时强制刷新并重试一次")
                m1 = msg_calls[0]
                card_text = json.dumps(json.loads(m1[1]["content"]), ensure_ascii=False)
                check("receive_id_type=open_id" in m1[0]
                      and m1[1].get("receive_id") == "ou_1"
                      and m1[1].get("msg_type") == "interactive"
                      and "Maibo" in card_text
                      and m1[2].get("Authorization") == "Bearer tok1",
                      "飞书应用消息按 open_id 私聊发送交互卡片并携带 Bearer 凭证")
                check(msg_calls[1][2].get("Authorization") == "Bearer tok2",
                      "重试消息使用刷新后的 token")
                rows = n.log_rows(limit=10)["items"]
                check(rows and rows[0]["channel"] == "feishu" and rows[0]["ok"] is True
                      and rows[0]["action"] == "test",
                      "测试发送写入通知发送记录")
            finally:
                n.close()

    _with_patches({"feishu_registration_begin": fake_begin,
                   "feishu_registration_poll": fake_poll}, run)


def test_feishu_auth_failures_and_rollback():
    print("[5] 飞书授权：拒绝 / 过期 / Lark 端点 / 配置失败回滚 / 响应解析")

    def begin_ok(brand="feishu"):
        return {"device_code": "dc-2", "user_code": "WXYZ",
                "verification_uri_complete": "https://accounts.feishu.cn/device?code=WXYZ",
                "expires_in": 300, "interval": 5}

    def run_denied():
        with tempfile.TemporaryDirectory(prefix="maibo-rework-fs2-") as tmp:
            n, store, paths = _make_notifier(tmp)
            try:
                n.feishu_auth_start()
                n._feishu_auth["last_poll"] = 0.0
                r = n.feishu_auth_poll()
                check(r["status"] == "denied" and "拒绝" in r.get("error", ""),
                      "用户拒绝授权返回 denied 与中文原因")
                r2 = n.feishu_auth_poll()
                check(r2["status"] == "denied" and "拒绝" in r2.get("error", ""),
                      "拒绝后状态保持且不再请求网络")
                n.feishu_auth_start()
                n._feishu_auth["expires_at"] = time.time() - 1
                r3 = n.feishu_auth_poll()
                check(r3["status"] == "expired" and "过期" in r3.get("error", ""),
                      "本地有效期到点后返回 expired")
            finally:
                n.close()

    _with_patches({"feishu_registration_begin": begin_ok,
                   "feishu_registration_poll": lambda dc, brand="feishu": {"status": "denied",
                                                                          "error": "已在飞书中拒绝授权"}},
                  run_denied)

    # Lark 重试：首轮缺 secret 且 tenant_brand=lark
    lark_brands = []

    def poll_lark(device_code, brand="feishu"):
        lark_brands.append(brand)
        if brand == "lark":
            return {"status": "success", "client_id": "cli_l", "client_secret": "sec_l",
                    "open_id": "ou_l", "tenant_brand": "lark"}
        return {"status": "retry_lark"}

    def run_lark():
        with tempfile.TemporaryDirectory(prefix="maibo-rework-fs3-") as tmp:
            n, store, paths = _make_notifier(tmp)
            try:
                n.feishu_auth_start()
                n._feishu_auth["last_poll"] = 0.0
                r1 = n.feishu_auth_poll()
                check(r1["status"] == "pending" and n._feishu_auth["brand"] == "lark",
                      "国际版租户缺凭据时切到 Lark 端点并保持等待")
                n._feishu_auth["last_poll"] = 0.0
                r2 = n.feishu_auth_poll()
                check(r2["status"] == "success" and lark_brands == ["feishu", "lark"],
                      "切到 Lark 端点后完成授权")
                sec = json.loads(paths.notify_secrets_path.read_text(encoding="utf-8"))
                check(sec["feishu"]["brand"] == "lark" and sec["feishu"]["app_id"] == "cli_l",
                      "Lark 租户品牌写入凭据")
            finally:
                n.close()

    _with_patches({"feishu_registration_begin": begin_ok,
                   "feishu_registration_poll": poll_lark}, run_lark)

    # 配置写入失败：回滚凭据
    def run_rollback():
        with tempfile.TemporaryDirectory(prefix="maibo-rework-fs4-") as tmp:
            n, store, paths = _make_notifier(tmp)
            try:
                n.feishu_auth_start()
                n._feishu_auth["last_poll"] = 0.0

                def boom(_patch):
                    raise OSError("disk full")

                store.update = boom
                r = n.feishu_auth_poll()
                check(r["status"] == "error" and "保存飞书授权失败" in r.get("error", ""),
                      "配置写入失败时返回错误状态")
                sec = json.loads(paths.notify_secrets_path.read_text(encoding="utf-8"))
                check(not sec.get("feishu", {}).get("app_id"),
                      "配置写入失败时回滚凭据文件")
                check(store.load()["notify"]["channels"]["feishu"]["enabled"] is False,
                      "回滚后飞书渠道保持关闭")
            finally:
                n.close()

    _with_patches({"feishu_registration_begin": begin_ok,
                   "feishu_registration_poll": lambda dc, brand="feishu": {
                       "status": "success", "client_id": "cli_1", "client_secret": "sec_1",
                       "open_id": "ou_1", "tenant_brand": "feishu"}},
                  run_rollback)

    # 响应解析与 begin 校验
    def parse_tests():
        cases = [
            ({"error": "authorization_pending"}, "pending"),
            ({"error": "slow_down"}, "slow_down"),
            ({"error": "access_denied"}, "denied"),
            ({"error": "expired_token"}, "expired"),
            ({"error": "bad"}, "error"),
        ]
        for obj, expect in cases:
            res = _with_patches({"_post_json_obj": lambda *a, **k: dict(obj)},
                                lambda o=obj: notify_mod.feishu_registration_poll("dc"))
            check(res["status"] == expect, "设备流响应 %s 解析为 %s" % (obj, expect))
        res = _with_patches({"_post_json_obj": lambda *a, **k: {"user_info": {"tenant_brand": "lark"}}},
                            lambda: notify_mod.feishu_registration_poll("dc", brand="feishu"))
        check(res["status"] == "retry_lark", "缺凭据且 tenant_brand=lark 触发 retry_lark")
        res = _with_patches({"_post_json_obj": lambda *a, **k: {
            "client_id": "c", "client_secret": "s", "user_info": {"open_id": "o"}}},
            lambda: notify_mod.feishu_registration_poll("dc", brand="feishu"))
        check(res["status"] == "success" and res["tenant_brand"] == "feishu",
              "成功响应带回 client_id / client_secret / open_id / tenant_brand")

        seen = []

        def fake_post(url, payload, **kw):
            seen.append((url, payload, kw.get("form")))
            return {"device_code": "d", "user_code": "U",
                    "verification_uri_complete": "https://accounts.larksuite.com/x",
                    "expires_in": 600, "interval": 5}

        res = _with_patches({"_post_json_obj": fake_post},
                            lambda: notify_mod.feishu_registration_begin(brand="lark"))
        check(res["device_code"] == "d" and seen and "accounts.larksuite.com" in seen[0][0]
              and seen[0][2] is True and seen[0][1].get("action") == "begin",
              "begin 走表单 POST，brand=lark 使用 Lark 端点")
        try:
            _with_patches({"_post_json_obj": lambda *a, **k: {"error": "server_error"}},
                          lambda: notify_mod.feishu_registration_begin())
            failed = False
        except NotifyError:
            failed = True
        check(failed, "begin 返回 error 时抛出 NotifyError")

    parse_tests()


# ---------- [5] 清空与在途发送竞态 ----------

def test_clear_all_epoch_race():
    print("[6] 清空通知记录与在途发送竞态：清理代次阻止写回")
    with tempfile.TemporaryDirectory(prefix="maibo-rework-clear-") as tmp:
        n, store, paths = _make_notifier(tmp)
        orig_sender = notify_mod._SENDERS["webhook"]
        try:
            n.save({"config": {"channels": {"webhook": {"enabled": True}}},
                    "secrets": {"webhook": {"url": "https://example.com/hook"}}})

            def racy_sender(ch_cfg, ch_secrets, message, now=None):
                n.clear_all()
                return None

            notify_mod._SENDERS["webhook"] = racy_sender
            job_id = n.submit("alert_trigger",
                              {"id": 1, "severity": "critical", "title": "CPU 告警",
                               "subject": "CPU", "detail": "持续高占用"})
            check(job_id is not None, "提交通知任务成功（webhook 已开启）")
            n.process_pending(now=int(time.time()) + 1)
            with n._lock:
                jobs = n._conn.execute("SELECT COUNT(*) FROM notify_jobs").fetchone()[0]
                logs = n._conn.execute("SELECT COUNT(*) FROM notify_log").fetchone()[0]
            check(jobs == 0 and logs == 0,
                  "发送途中清空后，任务与发送记录都不会被写回")

            res = n.test("webhook")
            with n._lock:
                logs2 = n._conn.execute("SELECT COUNT(*) FROM notify_log").fetchone()[0]
            check(res["ok"] is True and logs2 == 0,
                  "测试发送途中清空后，不再写回发送记录")

            # 正常路径仍会记录（epoch 未变）
            notify_mod._SENDERS["webhook"] = lambda *a, **k: None
            n.submit("alert_trigger",
                     {"id": 2, "severity": "critical", "title": "内存告警",
                      "subject": "内存", "detail": "使用率过高"})
            n.process_pending(now=int(time.time()) + 1)
            with n._lock:
                jobs2 = n._conn.execute("SELECT status FROM notify_jobs").fetchall()
                logs3 = n._conn.execute("SELECT COUNT(*) FROM notify_log").fetchone()[0]
            check(len(jobs2) == 1 and jobs2[0]["status"] == "sent" and logs3 == 1,
                  "未清空时发送成功并记录日志")
        finally:
            notify_mod._SENDERS["webhook"] = orig_sender
            n.close()


# ---------- [6] 前端静态断言 ----------

def test_frontend_static():
    print("[7] 前端静态断言：移动底栏 / 每核明细 / 全部进程 / 飞书授权 / 抗刷新 / 定位")
    html = (ROOT / "package" / "app" / "www" / "index.html").read_text(encoding="utf-8")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
    css = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")

    mb_start = html.index('<nav class="mobilebar')
    mb_section = html[mb_start:html.index('</nav>', mb_start)]
    check(mb_section.count('class="mtab') == 5
          and 'data-page="overview"' in mb_section and 'data-page="cpu"' in mb_section
          and 'data-page="storage"' in mb_section and 'data-page="alerts"' in mb_section
          and 'data-goto="more"' in mb_section and 'aria-haspopup="dialog"' in mb_section
          and 'id="mobContainers"' not in html and 'mobContainers' not in js,
          "移动底栏改为 5 项（概览 / CPU / 存储 / 告警 / 更多），移除容器与服务项")
    check("var mobilePrimary = (id === 'overview' || id === 'cpu' || id === 'storage' || id === 'alerts');" in js
          and "else if (t.dataset.goto === 'more') on = !mobilePrimary;" in js
          and "if (t.dataset.page) on = t.dataset.page === id;" in js
          and "if (on) t.setAttribute('aria-current', 'page');" in js
          and "if (tab.dataset.goto === 'more') { openMoreSheet(); return; }" in js,
          "移动底栏高亮当前页；非四个主页时高亮「更多」并设 aria-current")
    check('.mtab[data-goto="more"]' in css and '.mtab[data-page="cpu"]' in css
          and '.mtab[data-page="containers"]' not in css
          and '.mtab[data-page="alerts"]' in css,
          "移动底栏分类色规则同步到新页签")

    check('id="cpuCoreMeta"' in html and 'id="cpuCores"' in html
          and 'id="cpuCoreDetailBox"' not in html and 'id="cpuCoreDetail"' not in html,
          "CPU 页每内核区域为柱图 + 调频策略汇总，不再重复渲染每核明细列表")
    check("function renderCoreBars(cores)" in js
          and "renderCoreBars(cores);" in js
          and "function renderCoreMeta(cores)" in js
          and "renderCoreMeta(cores);" in js
          and "data-freq=" in js and "data-gov=" in js
          and "freq_mhz" in js and "governor" in js
          and "GOVERNOR_LABELS" in js and "节能（动态调频）" in js
          and ".coredetail" not in css and ".corerow" not in css,
          "每内核柱图承载核号 / 使用率，调频策略按汇总显示并支持单核气泡查看频率与策略")
    check("'频率'" in js and "调频策略" in js and "ip-kv" in css,
          "单核悬停提示补充频率与调频策略")

    check('id="procAllTitle">应用与进程<' in html
          and 'id="memProcAllTitle">应用与进程<' in html
          and 'id="cpuRows"' not in html and 'id="memRows"' not in html
          and "CPU 占用排行" not in html and "内存占用排行" not in html
          and "setHTMLCached('cpuRows'" not in js and "setHTMLCached('memRows'" not in js,
          "CPU / 内存页的占用排行与全部进程合并为单张「应用与进程」面板")
    check('id="procList"' in html and 'id="procSearch"' in html
          and 'id="procSortSeg"' in html and 'id="procExpandAll"' in html
          and 'id="procAllMeta"' in html and 'id="procError"' in html,
          "CPU 页包含「应用与进程」面板（搜索 / 排序 / 全部展开 / 错误重试）")
    check('id="memProcAllTitle"' in html and 'id="memProcList"' in html
          and 'id="memProcSearch"' in html and 'id="memProcSortSeg"' in html
          and 'id="memProcExpandAll"' in html and 'id="memProcAllMeta"' in html
          and 'id="memProcError"' in html
          and 'class="seg on" data-proc-sort="mem"' in html,
          "内存页「应用与进程」面板默认按内存排序")
    check("function loadProcesses(force)" in js
          and "function renderProcList()" in js
          and "function toggleProcGroup(key)" in js
          and "function toggleProcExpandAll()" in js
          and "function setProcSort(sort)" in js
          and "function procGroupTree(" in js
          and "function procMultiGroups(" in js
          and "function procGroupIconHtml(" in js
          and "api('api/processes?sort=" in js
          and "data-proc-toggle=" in js and "data-proc-retry=" in js
          and "function procPanelKey()" in js
          and "function procGroupEntity(" in js
          and "function procGroupLabelText(" in js
          and "if (kind === 'kernel') return '内核线程';" in js
          and "var primaryMem = ps.sort === 'mem' || (ps.sort === 'name' && pkey === 'memory');" in js
          and "var groupThreads = g.threads != null ? Number(g.threads) : 0;" in js
          and "groupThreads += Number(it.threads) || 0;" in js
          and 'title="组内线程合计"' in js
          and 'class="pg-row is-flat"' in js and "主进程" in js and "子进程" in js
          and "procAvatarHtml(ref, 'service')" in js
          and "p.pid === mainPid ? '主进程' : '子进程'" in js
          and "multi.forEach(function (g) { map[g.key] = true; })" in js,
          "应用与进程通过 /api/processes 加载并按分组折叠 / 展开、支持搜索、排序、主指标切换与组内线程合计；单进程组扁平化、组行图标与同名父子去重")
    check("'按应用 / 程序分组 · 共 ' + totalTxt + ' 个进程'" in js
          and ".procpanel" in css and ".pg-row" in css and ".pl-row" in css
          and ".pg-name .tag { display: none; }" in css
          and ".pg-caret.is-blank" in css and ".pg-pid" in css
          and ".pg-row > .tavatar" in css
          and "calc(34px + var(--depth, 0) * 16px)" in css
          and "padding-left: calc(32px + var(--depth, 0) * 12px);" in css
          and ".pg-name b, .pl-pname { white-space: normal;" in css
          and ".pl-row .tbar, .pg-row .tbar {" in css,
          "进程分组面板样式完整，子进程与组行图标位对齐并按层级缩进，移动端保留图标不截断")
    check('id="collectSmartPill"' in html
          and 'class="pill no" id="collectSmartPill"' in html
          and "已启用" not in html
          and "if (c.id === 'smart') smartCap = c;" in js
          and "var sLabel = smartCap ? smartCap.label : '检测中';" in js
          and "sp.className = sCls;" in js,
          "设置 → 采集的硬盘 SMART 状态跟随能力检测动态更新，不再固定写已启用")

    check("p.parent_name" in js and "p.children_count" in js
          and "p.group_label" in js and "p.group_kind" in js
          and "查看父进程" in js and "子进程" in js
          and "esc(ent('process', p.ppid))" in js
          and "esc(ent('process', c.pid))" in js,
          "进程抽屉展示所属分组、父进程与子进程跳转")

    check("function startFeishuAuth()" in js and "function startFeishuPolling()" in js
          and "function stopFeishuPolling()" in js and "function cancelFeishuAuth()" in js
          and "api('api/notify/feishu/auth/start'" in js
          and "api('api/notify/feishu/auth/status'" in js
          and "data-feishu-auth-start=\"1\"" in js
          and "data-feishu-auth-copy=\"1\"" in js
          and "data-feishu-auth-cancel=\"1\"" in js,
          "飞书绑定改为一键授权（发起 / 轮询 / 复制链接 / 取消）")
    check("if (name !== 'notify') stopFeishuPolling();" in js
          and "if (state.feishuAuth && state.feishuAuth.status === 'pending') startFeishuPolling();" in js
          and "群机器人 Webhook（备选）" in js and 'class="nadv"' in js
          and ".fauth" in css and ".nadv" in css,
          "离开通知页与关闭设置停止轮询；群机器人 Webhook 作为备选默认折叠")

    # 0.3.0 界面返工：顶栏胶囊移除 / 分段选中态 / 通知页重排 / 预设邮箱 / 接入教程
    check("quietPill" not in js and "quiet-pill" not in css
          and 'id="quietPill"' not in html
          and "安静中 · 仅故障提醒" not in html,
          "顶栏不再常驻「安静中 · 仅故障提醒」胶囊")
    check("background: var(--seg-bg);" in css
          and ".rseg-btn.on { background: var(--lens-bg); color: var(--ink); font-weight: 600; box-shadow: var(--lens-shadow); }" in css
          and "white-space: nowrap;" in css
          and ".rseg-btn:hover" in css
          and ".rseg-btn:disabled { opacity: .45; cursor: not-allowed; }" in css,
          "分段控件采用灰槽 + 浮起选中态并禁止选项换行")
    check("var EMAIL_PRESETS = {" in js and "smtp.qq.com" in js and "smtp.163.com" in js
          and "smtp.gmail.com" in js and "smtp.office365.com" in js
          and "其他邮箱（手动填写）" in js
          and 'data-notify-dd-trigger="preset"' in js
          and "function notifyPresetPopHtml()" in js
          and "function applyEmailPreset(key)" in js
          and "applyEmailPreset(val)" in js,
          "邮件支持常用邮箱预设与「其他邮箱」手动填写，统一自绘下拉选择后自动填充服务器 / 端口 / 加密")
    check('data-feishu-auth-url="1"' in js and "复制链接" in js
          and "复制上面的链接发到手机或另一台电脑打开" in js
          and "'<details class=\"nadv\"' + (fe.webhook_url_set ? ' open' : '')" in js,
          "飞书一键授权给出可复制链接，群机器人 Webhook 默认折叠")
    fe_card = js[js.find("var feIntro = '';"):js.find("// 邮件 SMTP")]
    fe_adv_end = fe_card.find("'</details>'")
    check(fe_adv_end > 0
          and 'data-notify-test="feishu"' in fe_card[fe_adv_end:]
          and 'data-notify-clear-secret="feishu"' in fe_card[fe_adv_end:],
          "飞书卡测试发送与清除凭据固定在卡片底部常显，不随高级兜底折叠隐藏")
    check("接入说明与请求示例" in js and "X-Maibo-Signature" in js
          and "HMAC-SHA256" in js and "class=\"ncode\"" in js
          and "\"triggered_at\"" in js,
          "通用 Webhook 提供接入说明与请求示例")
    check("'<div class=\"notify-actions\">'" in js
          and "'<details class=\"nlogsec\" id=\"notifyLogDetails\"'" in js
          and ".notify-actions {" in css and ".nlogsec {" in css
          and ".nblock {" in css and ".nrow {" in css
          and ".nlog .gh-empty" in css,
          "通知页改用独立保存栏 / 折叠日志分组与紧凑空态，不再沿用规则面板压边底条")

    check("if (!force && state.notifyDirty && host._built)" in js
          and "if (!force && host._built && host._html === html)" in js
          and "timeout: 30000" in js,
          "通知表单抗轮询重建（未保存修改时保留输入与焦点），测试发送超时 30 秒")

    check("var top = r ? Math.max(8, Math.round(r.bottom + 8)) : (mobile ? 64 : 66);" in js
          and "var right = r ? Math.max(12, Math.round(window.innerWidth - r.right)) : 24;" in js
          and "panel.style.maxHeight = 'calc(100vh - ' + (top + 16) + 'px)';" in js
          and "panel.style.top = '';" not in js,
          "通知面板所有宽度按顶栏实际底部定位，移动端只写 top / maxHeight")

    check("function syncShareHideOpt()" in js
          and "syncShareHideOpt();" in js
          and 'id="shareHideOpt"' in html
          and "原样截取，可能包含主机名 / IP / 序列号" in js,
          "分享弹层在页面截图页签隐藏脱敏开关并披露原样截取")

    check("@media (max-width: 760px)" in css
          and ".settings-side { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr));" in css
          and ".snav .ic" in css
          and ".ruleactions, .notify-actions { bottom: -14px; margin-left: 0; margin-right: 0; margin-bottom: -14px; padding: 10px 0 14px; }" in css,
          "移动设置侧栏两行网格展示全部 7 项，规则 / 通知保存栏不再内溢")


def main():
    test_process_grouping_and_detail()
    test_engine_container_labels()
    test_http_routes_and_sanitize()
    test_feishu_auth_flow()
    test_feishu_auth_failures_and_rollback()
    test_clear_all_epoch_race()
    test_frontend_static()
    print("\n✓ 0.3.0 返工回归测试通过：%d checks" % PASS)


if __name__ == "__main__":
    main()
