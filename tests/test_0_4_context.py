#!/usr/bin/env python3
"""0.4.0 监控上下文回归测试（不依赖真机、不访问外网、不写仓库文件）。

覆盖：
1. 配置 v4：process_history 开关、关注列表、别名；校验规则与旧配置补齐
2. 数据库 schema v4：process_history 表与索引、旧库迁移与幂等
3. 历史：进程历史写入 / 裁剪 / 降采样 / 缺测、时段画像、区间汇总、清空、数据占用登记
4. 系统事件：Docker 事件类型、按范围查询与标签
5. Docker 客户端：inspect 白名单与管理员详情、日志脱敏 / 解码 / 解析、事件规范化、
   df 汇总、事件轮询去重与降级、logs / events / df / inspect 路径
6. 引擎：服务目录、按需日志、一键体检、事件回放、时段画像、对象详情扩展、
   容器事件钩子、进程历史记录
7. HTTP：catalog / healthcheck / replay / profile / container logs / entity 权限与参数
8. 前端静态断言：体检弹层、回顾与基线、目录页签、容器日志与配置、别名关注、版本号

运行：python3 tests/test_0_4_context.py
"""
import json
import os
import sqlite3
import stat
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from contextlib import contextmanager
from datetime import datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "package" / "app"))

from maibo import VERSION  # noqa: E402
from maibo import history as history_mod  # noqa: E402
from maibo.config import (  # noqa: E402
    CONFIG_VERSION, DEFAULT_SETTINGS, Paths, SettingsStore,
    sanitize_aliases, sanitize_entity_key, sanitize_ignored_services,
    sanitize_settings, sanitize_watchlist,
)
from maibo.datastats import build_data_stats  # noqa: E402
from maibo.docker_client import (  # noqa: E402
    DOCKER_EVENT_FILTERS, DockerClient, DockerError,
    DockerEventWatcher, _extract_inspect, _extract_inspect_detail,
    decode_log_payload, normalize_docker_event, parse_log_lines, redact_log_line,
    summarize_df,
)
from maibo.engine import Monitor  # noqa: E402
from maibo.events import (  # noqa: E402
    DOCKER_EVENT_TYPES, EVENT_TYPES, TYPE_LABELS, SystemEvents,
)
from maibo.history import (  # noqa: E402
    History, PROCESS_HISTORY_KEEP, PROCESS_HISTORY_MAX, PROCESS_HISTORY_TOP,
)
from maibo.schema import (  # noqa: E402
    SCHEMA_VERSION, ensure_process_history_table, run_migrations,
)
import server as maibo_server  # noqa: E402

PASS = 0
PREFIX = "/app/com-silasspace-maibo"
JS_PATH = ROOT / "package" / "app" / "www" / "maibo.js"
HTML_PATH = ROOT / "package" / "app" / "www" / "index.html"
CSS_PATH = ROOT / "package" / "app" / "www" / "maibo.css"
MANIFEST_PATH = ROOT / "package" / "manifest"


def check(cond, msg):
    global PASS
    if not cond:
        raise AssertionError(msg)
    PASS += 1
    print("  PASS", msg)


def expect_value_error(fn, msg):
    try:
        fn()
    except ValueError:
        check(True, msg)
        return
    raise AssertionError(msg)


@contextmanager
def patched(obj, **names):
    sentinel = object()
    old = {}
    for k, v in names.items():
        old[k] = obj.__dict__.get(k, sentinel)
        setattr(obj, k, v)
    try:
        yield
    finally:
        for k, v in old.items():
            if v is sentinel:
                try:
                    delattr(obj, k)
                except AttributeError:
                    pass
            else:
                setattr(obj, k, v)


@contextmanager
def patched_module(mod, **names):
    old = {k: getattr(mod, k) for k in names}
    for k, v in names.items():
        setattr(mod, k, v)
    try:
        yield
    finally:
        for k, v in old.items():
            setattr(mod, k, v)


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


# ---------- [1] 配置 v4 ----------

def test_config_v4():
    print("[1] 配置 v4：进程历史开关 / 关注列表 / 别名")
    check(CONFIG_VERSION == 4 and DEFAULT_SETTINGS["config_version"] == 4,
          "CONFIG_VERSION 为 4")
    check(DEFAULT_SETTINGS["collect"]["process_history"] is True,
          "默认开启进程历史记录")
    check(DEFAULT_SETTINGS["watchlist"] == [] and DEFAULT_SETTINGS["aliases"] == {}
          and DEFAULT_SETTINGS["ignored_services"] == [],
          "默认关注列表为空、别名为空对象、已忽略失败服务为空")

    check(sanitize_entity_key(" service:nginx.service ") == "service:nginx.service",
          "对象标识允许 service 且去首尾空白")
    check(sanitize_entity_key("disk:sda") == "disk:sda"
          and sanitize_entity_key("process:123") == "process:123"
          and sanitize_entity_key("container:abc_1.2-3") == "container:abc_1.2-3",
          "对象标识接受 disk / process / container 合法编号")
    check(sanitize_watchlist(["container:abc", " container:abc ", "disk:sda"])
          == ["container:abc", "disk:sda"],
          "关注列表去空白并去重")
    check(sanitize_aliases({"disk:sda": " 主盘 ", "process:1": "  "}) == {"disk:sda": "主盘"},
          "别名去空白，空别名被丢弃")
    check(sanitize_ignored_services([" exim4-base.service ", "exim4-base.service",
                                     "nut-monitor.service"]) ==
          ["exim4-base.service", "nut-monitor.service"],
          "已忽略失败服务列表去空白并去重保序")
    check(sanitize_settings({"collect": {"process_history": False}})["collect"]["process_history"]
          is False, "process_history 开关可关闭")

    for bad in ("bad", "container:", "foo:bar", "container:abc/def", "container:abc def", 5,
                "container:" + "a" * 121):
        expect_value_error(lambda b=bad: sanitize_entity_key(b),
                           "非法对象标识被拒绝：%r" % (bad,))
    expect_value_error(lambda: sanitize_watchlist("container:abc"), "关注列表必须是数组")
    expect_value_error(lambda: sanitize_watchlist(["container:%d" % i for i in range(101)]),
                       "关注对象最多 100 个")
    expect_value_error(lambda: sanitize_aliases(["disk:sda"]), "别名必须是对象")
    expect_value_error(lambda: sanitize_aliases({"container:%d" % i: "x" for i in range(101)}),
                       "别名最多 100 个")
    expect_value_error(lambda: sanitize_aliases({"disk:sda": "a" * 33}), "别名最多 32 个字符")
    expect_value_error(lambda: sanitize_aliases({"disk:sda": 12}), "别名必须是文本")
    expect_value_error(lambda: sanitize_aliases({"disk:sda": "a\nb"}), "别名不能包含换行")
    expect_value_error(lambda: sanitize_aliases({"disk:sda": "a\tb"}), "别名不能包含制表符")
    expect_value_error(lambda: sanitize_aliases({"disk:sda": "a\x01b"}), "别名不能包含控制字符")
    expect_value_error(lambda: sanitize_ignored_services("exim4-base.service"),
                       "忽略的服务列表必须是数组")
    expect_value_error(lambda: sanitize_ignored_services(["bad unit"]),
                       "服务名只能是 systemd 服务单元名")
    expect_value_error(lambda: sanitize_ignored_services([12]), "服务名必须是文本")
    expect_value_error(lambda: sanitize_ignored_services(["svc%d.service" % i for i in range(101)]),
                       "忽略的服务最多 100 个")
    check(sanitize_settings({"ignored_services": ["exim4-base.service"]})["ignored_services"]
          == ["exim4-base.service"], "设置中 ignored_services 可写入")
    expect_value_error(lambda: sanitize_settings({"watchlist": "container:abc"}),
                       "设置中 watchlist 必须是数组")
    expect_value_error(lambda: sanitize_settings({"collect": {"process_history": "no"}}),
                       "采集开关必须是布尔值")

    with tempfile.TemporaryDirectory(prefix="maibo-0.4-config-") as tmp:
        cfg_path = Path(tmp) / "config.json"
        old = {
            "version": 1, "config_version": 3, "refresh_interval": 5,
            "alert_profile": "standard",
            "collect": {"sensors": False, "containers": True, "smart": True, "history": False},
            "rule_overrides": {},
        }
        cfg_path.write_text(json.dumps(old), encoding="utf-8")
        store = SettingsStore(cfg_path)
        loaded = store.load()
        check(loaded["config_version"] == 4
              and loaded["collect"]["process_history"] is True
              and loaded["watchlist"] == [] and loaded["aliases"] == {}
              and loaded["ignored_services"] == [],
              "旧版配置读取后补齐 config_version 4 / process_history / watchlist / aliases / ignored_services")
        check(loaded["refresh_interval"] == 5 and loaded["alert_profile"] == "standard"
              and loaded["collect"]["sensors"] is False,
              "旧配置原有字段保留不变")
        saved = store.update({"watchlist": ["container:c1"],
                              "aliases": {"container:c1": "主站"},
                              "ignored_services": ["exim4-base.service"]})
        check(saved["watchlist"] == ["container:c1"] and saved["aliases"] == {"container:c1": "主站"}
              and saved["ignored_services"] == ["exim4-base.service"],
              "关注、别名与已忽略失败服务写入配置")
        check(stat.S_IMODE(os.stat(cfg_path).st_mode) == 0o600, "配置文件保持 0600")
        again = SettingsStore(cfg_path).load()
        check(again["watchlist"] == ["container:c1"] and again["aliases"] == {"container:c1": "主站"}
              and again["ignored_services"] == ["exim4-base.service"],
              "重新读取配置保留关注、别名与已忽略失败服务")


# ---------- [2] schema v4 ----------

def test_schema_v4():
    print("[2] 数据库 schema v4：进程历史表与旧库迁移")
    with tempfile.TemporaryDirectory(prefix="maibo-0.4-schema-") as tmp:
        db = os.path.join(tmp, "old.db")
        conn = sqlite3.connect(db)
        try:
            conn.execute(
                "CREATE TABLE alert_events(id INTEGER PRIMARY KEY AUTOINCREMENT, "
                "rule TEXT NOT NULL, title TEXT NOT NULL, subject TEXT, kind TEXT, "
                "subject_id TEXT, peak REAL, unit TEXT, threshold REAL, "
                "started_at INTEGER NOT NULL, ended_at INTEGER, "
                "status TEXT NOT NULL DEFAULT 'ongoing', severity TEXT, detail TEXT, "
                "record_only INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)")
            conn.execute("PRAGMA user_version = 3")
            conn.commit()
            check(SCHEMA_VERSION == 4, "SCHEMA_VERSION 为 4")
            check(run_migrations(conn) == 4, "旧库从 v3 迁移到 v4")
            names = {r[0] for r in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table'")}
            check("process_history" in names, "迁移 v4 创建 process_history 表")
            idx = {r[0] for r in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='index'")}
            check("idx_proc_hist_ts" in idx and "idx_proc_hist_pid" in idx,
                  "process_history 含时间与进程索引")
            cols = {r[1] for r in conn.execute("PRAGMA table_info(process_history)")}
            check(cols == {"id", "ts", "pid", "name", "cpu_pct", "mem_bytes"},
                  "process_history 字段与设计一致")
            check(run_migrations(conn) == 4, "重复迁移幂等返回 4")
            ensure_process_history_table(conn)
            ensure_process_history_table(conn)
            check(True, "ensure_process_history_table 可重复调用")
        finally:
            conn.close()
        conn = sqlite3.connect(os.path.join(tmp, "fresh.db"))
        try:
            check(run_migrations(conn) == 4, "新库直接迁移到 v4")
            names = {r[0] for r in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table'")}
            check({"process_history", "notify_jobs", "notify_log"} <= names,
                  "新库同时拥有通知表与进程历史表")
        finally:
            conn.close()


# ---------- [3] 历史 / 系统事件 ----------

def _insert_hour(conn, ts, cpu, mem, temp=None, rx=3600, tx=1800, dr=1000, dw=500,
                 cpu_max=None, mem_max=None, sample_count=60):
    conn.execute(
        "INSERT OR REPLACE INTO hours(ts, cpu_avg, cpu_max, mem_avg, mem_max, temp_cpu_max, "
        "net_rx_avg, net_tx_avg, rx_bytes, tx_bytes, dr_bytes, dw_bytes, sample_count) "
        "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (ts, cpu, cpu_max if cpu_max is not None else cpu + 10.0, mem,
         mem_max if mem_max is not None else mem + 5.0, temp, 100.0, 50.0,
         rx, tx, dr, dw, sample_count))


def _insert_minute(conn, ts, cpu_avg, cpu_max, mem_avg, mem_max, temp, rx, tx, dr, dw):
    conn.execute(
        "INSERT OR REPLACE INTO minutes(ts, cpu_avg, cpu_max, mem_avg, mem_max, temp_cpu_max, "
        "rx_bytes, tx_bytes, dr_bytes, dw_bytes, sample_count) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        (ts, cpu_avg, cpu_max, mem_avg, mem_max, temp, rx, tx, dr, dw, 60))


def test_history_and_events():
    print("[3] 进程历史 / 时段画像 / 区间汇总 / 清空 / 数据占用 / 系统事件")
    with tempfile.TemporaryDirectory(prefix="maibo-0.4-hist-") as tmp:
        paths = make_paths(tmp)
        h = History(paths.db_path)
        try:
            check(PROCESS_HISTORY_KEEP == 7 * 86400
                  and PROCESS_HISTORY_MAX == 20000 and PROCESS_HISTORY_TOP == 16,
                  "进程历史保留 7 天 / 最多 20000 条 / 单次最多 16 条")
            conn = sqlite3.connect(paths.db_path)
            try:
                uv = conn.execute("PRAGMA user_version").fetchone()[0]
            finally:
                conn.close()
            check(uv == 4, "History 打开新库后 user_version 为 4")

            now0 = 1_800_000_000
            check(h.record_process_history([], now=now0) == 0, "空进程列表不写入")
            check(h.record_process_history([
                {"pid": None}, {"pid": 0}, {"pid": "abc"}, "bad", {"pid": -1},
            ], now=now0) == 0, "非法进程项全部跳过")
            inserted = h.record_process_history([
                {"pid": 5, "name": "worker", "cpu_pct": 12.345, "mem_bytes": 1048576},
                {"pid": 5, "name": "worker-dup", "cpu_pct": 99.0, "mem_bytes": 1},
                {"pid": 6, "name": "", "cpu_pct": None, "mem_bytes": None},
            ], now=now0)
            check(inserted == 2, "写入去重并接受缺测进程")
            res5 = h.process_history_for(5, now=now0)
            check(res5["count"] == 1 and res5["pid"] == 5 and res5["hours"] == 24,
                  "按 PID 读取进程历史返回 1 个采样点")
            pts5 = res5["points"]
            check(len(pts5) == 1 and pts5[0][0] == now0 and pts5[0][1] == 12.35
                  and pts5[0][2] == 1048576, "CPU 保留两位小数、内存为字节")
            res6 = h.process_history_for(6, now=now0)
            check(res6["points"][0][1] is None and res6["points"][0][2] is None,
                  "缺测值保留 None")
            check(h.process_history_for("bad")["points"] == []
                  and h.process_history_for("bad")["pid"] is None,
                  "非法 PID 返回空历史")
            check(h.process_history_for(999, now=now0) == {
                "pid": 999, "hours": 24, "points": [], "count": 0},
                "无记录 PID 返回空历史")
            check(h.process_history_for(5, hours=0, now=now0)["hours"] == 1
                  and h.process_history_for(5, hours=999, now=now0)["hours"] == 168
                  and h.process_history_for(5, hours="x", now=now0)["hours"] == 24,
                  "hours 越界或非数字被收敛")

            # 单次最多 16 条
            many = [{"pid": 100 + i, "name": "p%d" % i, "cpu_pct": i * 0.5,
                     "mem_bytes": i * 1024} for i in range(20)]
            check(h.record_process_history(many, now=now0 + 30) == 16,
                  "单次最多写入 16 条进程历史")

            # 降采样：300 个点压到 ≤120 个桶并保留平均值
            base = now0 + 3600
            rows = []
            for i in range(300):
                rows.append((base - 300 * 60 + i * 60, 42, "busy",
                             10.0 if i % 2 == 0 else 20.0, 1000 + i))
            with h._lock, h._conn:
                h._conn.executemany(
                    "INSERT INTO process_history(ts, pid, name, cpu_pct, mem_bytes) "
                    "VALUES (?,?,?,?,?)", rows)
            hist = h.process_history_for(42, hours=24, now=base, max_points=120)
            check(hist["count"] == 300 and len(hist["points"]) <= 120
                  and len(hist["points"]) > 1, "超过 max_points 时按时间分桶降采样")
            check(all(len(p) == 3 for p in hist["points"])
                  and all(10.0 <= p[1] <= 20.0 for p in hist["points"]),
                  "降采样点保留 CPU 平均值区间")
            check([p[0] for p in hist["points"]] == sorted(p[0] for p in hist["points"]),
                  "降采样后按时间升序")

            # 整桶全缺测保留 None
            hole_base = now0 + 7200
            hole_rows = [(hole_base - 1800 + i * 60, 77, "idle", None, None)
                         for i in range(30)]
            with h._lock, h._conn:
                h._conn.executemany(
                    "INSERT INTO process_history(ts, pid, name, cpu_pct, mem_bytes) "
                    "VALUES (?,?,?,?,?)", hole_rows)
            hole = h.process_history_for(77, hours=24, now=hole_base, max_points=5)
            check(len(hole["points"]) == 1 and hole["points"][0][1] is None
                  and hole["points"][0][2] is None, "整桶缺测时保留 None 点")

            # 保留 7 天：旧数据被清理
            old_ts = now0 - PROCESS_HISTORY_KEEP - 10
            h.record_process_history([{"pid": 888, "name": "old", "cpu_pct": 1.0,
                                       "mem_bytes": 10}], now=old_ts)
            h.record_process_history([{"pid": 999, "name": "new", "cpu_pct": 2.0,
                                       "mem_bytes": 20}], now=now0)
            check(h.process_history_for(888, hours=24, now=now0)["points"] == [],
                  "超过 7 天的进程历史被清理")
            check(h.process_history_for(999, now=now0)["count"] == 1,
                  "当前进程历史保留")

            # 条数上限：按常量缩小后验证裁剪逻辑
            with patched_module(history_mod, PROCESS_HISTORY_MAX=50):
                with h._lock, h._conn:
                    h._conn.execute("DELETE FROM process_history")
                    h._conn.executemany(
                        "INSERT INTO process_history(ts, pid, name, cpu_pct, mem_bytes) "
                        "VALUES (?,?,?,?,?)",
                        [(now0 + i, 500, "bulk", 1.0, 1) for i in range(50)])
                h.record_process_history([{"pid": 501, "name": "latest", "cpu_pct": 3.0,
                                           "mem_bytes": 3}], now=now0 + 100)
                total = h._conn.execute(
                    "SELECT COUNT(*) FROM process_history").fetchone()[0]
                kept = h._conn.execute(
                    "SELECT COUNT(*) FROM process_history WHERE pid=501").fetchone()[0]
            check(total == 50 and kept == 1, "超出条数上限时裁剪最旧记录并保留新记录")

            # 时段画像：空库
            empty_prof = h.time_profile(now=now0)
            check(empty_prof["enough"] is False and empty_prof["reason"] == "历史数据积累中"
                  and empty_prof["hourly"] == [] and empty_prof["weekday"] == []
                  and empty_prof["compare"] is None and empty_prof["coverage_hours"] == 0,
                  "时段画像空库给出积累中提示")

            # 时段画像：30 小时数据 + 昨日同时段对比
            cur_dt = datetime(2026, 12, 26, 14, 0, 0)
            cur_ts = int(cur_dt.timestamp())
            y_ts = cur_ts - 86400
            with h._lock, h._conn:
                for i in range(30):
                    ts = cur_ts - (29 - i) * 3600
                    if ts == cur_ts:
                        _insert_hour(h._conn, ts, 40.0, 50.0, temp=55.0, rx=3600, tx=1800,
                                     dr=1000, dw=500, cpu_max=60.0, mem_max=70.0)
                    elif ts == y_ts:
                        _insert_hour(h._conn, ts, 25.0, 40.0, temp=50.0, rx=8640, tx=4320,
                                     dr=2000, dw=1000, cpu_max=30.0, mem_max=45.0)
                    else:
                        _insert_hour(h._conn, ts, 20.0, 40.0, temp=45.0, rx=3600, tx=1800,
                                     dr=1000, dw=500, cpu_max=30.0, mem_max=45.0)
            prof = h.time_profile(now=cur_ts + 1200)
            check(prof["enough"] is True and prof["coverage_hours"] == 30
                  and prof["window_days"] == 30, "覆盖 30 小时后时段画像 enough 为真")
            check(prof["coverage_days"] == 1 and prof["days_needed"] == 6
                  and prof["weekday_ready"] is False,
                  "覆盖不足 7 天时一周规律未就绪并给出还需天数")
            check(len(prof["hourly"]) == 24 and len(prof["weekday"]) == 7,
                  "时段画像输出 24 小时与 7 天桶")
            h14 = prof["hourly"][14]
            check(h14["hour"] == 14 and h14["samples"] == 2
                  and h14["cpu"]["med"] == 32.5 and h14["cpu"]["p25"] == 28.8
                  and h14["cpu"]["p75"] == 36.2 and h14["cpu"]["n"] == 2
                  and h14["mem"]["med"] == 45.0 and h14["net"]["med"] == 9180
                  and h14["disk"]["med"] == 2250,
                  "小时桶给出中位数与 P25–P75 常态区间")
            check(all("samples" in p and "cpu" in p and "days" in p for p in prof["weekday"])
                  and [p["label"] for p in prof["weekday"]][:3] == ["周一", "周二", "周三"]
                  and any(p["cpu"] and p["cpu"]["med"] is not None for p in prof["weekday"]),
                  "星期桶带中文标签、中位数与覆盖天数")
            cmp_ = prof["compare"]
            check(cmp_["hour"] == 14 and cmp_["current_ts"] == cur_ts
                  and cmp_["yesterday_ts"] == y_ts and cmp_["baseline_days"] == 1
                  and cmp_["enough_samples"] is False,
                  "同时段对比给出当前 / 昨日 / 基线天数与样本是否充足")
            check(cmp_["baseline_scope"] in ("same_daytype", "all")
                  and cmp_["daytype"] in ("weekday", "weekend")
                  and cmp_["daytype_label"] in ("工作日", "周末"),
                  "基线标注同类日范围与日型")
            cpu_cmp = cmp_["metrics"]["cpu"]
            check(cpu_cmp["label"] == "CPU" and cpu_cmp["current"] == 40.0
                  and cpu_cmp["yesterday"] == 25.0 and cpu_cmp["baseline"] == 25.0
                  and cpu_cmp["delta_yesterday_pct"] == 60.0
                  and cpu_cmp["delta_pct"] == 60.0,
                  "CPU 同时段涨幅按昨日与基线计算")
            check(cpu_cmp["p25"] == 25.0 and cpu_cmp["p75"] == 25.0
                  and cpu_cmp["position"] is None and cpu_cmp["samples"] == 1,
                  "同期样本少于 3 天时不给位置判定（不判异常）")
            check(cmp_["metrics"]["mem"]["delta_yesterday_pct"] == 25.0
                  and cmp_["metrics"]["net"]["delta_yesterday_pct"] == -58.3
                  and cmp_["metrics"]["disk"]["delta_yesterday_pct"] == -50.0,
                  "内存 / 流量 / 磁盘涨幅计算正确")
            check(prof["hourly"][15]["cpu"]["med"] == 20.0
                  and prof["hourly"][15]["samples"] == 1,
                  "只出现一次的小时桶按单样本聚合")

            # 区间汇总：空区间与非法参数
            empty_range = h.range_summary(cur_ts + 30 * 86400, cur_ts + 30 * 86400 + 3600)
            check(empty_range["available"] is False and empty_range["rows"] == 0
                  and empty_range["reason"] == "这段时间还没有历史采样"
                  and empty_range["table"] == "minutes" and empty_range["cpu_avg"] is None,
                  "无采样区间返回不可用原因")
            check(h.range_summary("bad", 1)["reason"] == "时间范围无效"
                  and h.range_summary(10, 10)["reason"] == "时间范围无效",
                  "非法或反向区间被拒绝")
            # ≤72h 使用分钟表
            start_m = cur_ts + 20 * 86400
            with h._lock, h._conn:
                _insert_minute(h._conn, start_m + 60, 10.0, 15.0, 20.0, 25.0, 45.0,
                               100, 50, 10, 5)
                _insert_minute(h._conn, start_m + 120, 30.0, 50.0, 40.0, 45.0, 65.0,
                               200, 150, 20, 15)
            rsm = h.range_summary(start_m, start_m + 3600)
            check(rsm["available"] is True and rsm["table"] == "minutes" and rsm["rows"] == 2
                  and rsm["cpu_avg"] == 20.0 and rsm["cpu_max"] == 50.0
                  and rsm["cpu_max_ts"] == start_m + 120
                  and rsm["mem_avg"] == 30.0 and rsm["mem_max"] == 45.0
                  and rsm["temp_cpu_max"] == 65.0 and rsm["temp_cpu_max_ts"] == start_m + 120
                  and rsm["net_rx_bytes"] == 300 and rsm["net_tx_bytes"] == 200
                  and rsm["disk_read_bytes"] == 30 and rsm["disk_write_bytes"] == 20,
                  "≤72 小时区间用分钟表并汇总均值 / 峰值 / 累计流量")
            # >72h 使用小时表
            start_h = cur_ts + 40 * 86400
            with h._lock, h._conn:
                _insert_hour(h._conn, start_h + 3600, 5.0, 10.0, temp=40.0,
                             rx=1000, tx=500, dr=100, dw=50, cpu_max=8.0, mem_max=12.0)
                _insert_hour(h._conn, start_h + 7200, 15.0, 20.0, temp=50.0,
                             rx=2000, tx=1500, dr=200, dw=150, cpu_max=20.0, mem_max=30.0)
            rsh = h.range_summary(start_h, start_h + 8 * 86400)
            check(rsh["available"] is True and rsh["table"] == "hours" and rsh["rows"] == 2
                  and rsh["cpu_avg"] == 10.0 and rsh["cpu_max"] == 20.0
                  and rsh["mem_avg"] == 15.0 and rsh["mem_max"] == 30.0
                  and rsh["temp_cpu_max"] == 50.0 and rsh["net_rx_bytes"] == 3000
                  and rsh["net_tx_bytes"] == 2000 and rsh["disk_read_bytes"] == 300
                  and rsh["disk_write_bytes"] == 200,
                  ">72 小时区间用小时表")

            # 数据占用统计登记 process_history
            stats = build_data_stats(paths.db_path, paths.log_path, now=cur_ts)
            hist_group = next(g for g in stats["groups"] if g["key"] == "history")
            ph = next(t for t in hist_group["tables"] if t["key"] == "process_history")
            check(ph["label"] == "进程历史"
                  and ph["retention"] == "保留 7 天 · 最多 20000 条"
                  and ph["clear"] == "history" and ph["rows"] > 0,
                  "数据占用统计登记进程历史（归 history 分组与清空范围）")

            # 清空历史
            ph_before = h._conn.execute(
                "SELECT COUNT(*) FROM process_history").fetchone()[0]
            cleared = h.clear_all()
            check(cleared["scope"] == "history" and cleared["process_history"] == ph_before
                  and ph_before > 0, "清空历史统计并删除进程历史")
            check(h._conn.execute(
                "SELECT COUNT(*) FROM process_history").fetchone()[0] == 0
                and h._conn.execute("SELECT COUNT(*) FROM hours").fetchone()[0] == 0
                and h._conn.execute("SELECT COUNT(*) FROM minutes").fetchone()[0] == 0,
                "清空后进程历史与聚合表均为空")
            check(h.process_history_for(5, now=now0)["points"] == [],
                  "清空后进程历史查询为空")

            # 系统事件：Docker 事件类型与按范围查询
            check(set(DOCKER_EVENT_TYPES) <= set(EVENT_TYPES)
                  and all(t in TYPE_LABELS for t in DOCKER_EVENT_TYPES),
                  "Docker 事件类型已登记并带中文标签")
            ev = SystemEvents(paths.db_path)
            try:
                ebase = 1_800_000_000
                ev.add("docker_start", "容器已启动 · web", now=ebase + 300)
                ev.add("docker_die", "容器已停止 · web", level="notice",
                       severity="warning", now=ebase + 100)
                ev.add("docker_oom", "容器内存耗尽 · db", level="alert",
                       severity="critical", now=ebase + 200)
                rows = ev.between(ebase + 100, ebase + 300)
                check([r["type"] for r in rows]
                      == ["docker_die", "docker_oom", "docker_start"],
                      "between 按时间升序返回区间事件")
                check(rows[0]["type_label"] == "容器停止" and rows[0]["level_label"] == "留意"
                      and rows[2]["level_label"] == "信息",
                      "区间事件附带类型与级别标签")
                limited = ev.between(ebase + 100, ebase + 300, limit=2)
                check([r["type"] for r in limited] == ["docker_die", "docker_oom"],
                      "between 支持条数上限")
                try:
                    ev.add("unknown_event", "未知")
                    check(False, "未知系统事件类型应被拒绝")
                except ValueError:
                    check(True, "未知系统事件类型被拒绝")
            finally:
                ev.close()
        finally:
            h.close()


# ---------- [4] Docker 客户端 ----------

def _inspect_sample():
    return {
        "Id": "c" * 64,
        "Created": "2026-12-26T10:00:00.123456789Z",
        "Platform": "linux",
        "Driver": "overlay2",
        "RestartCount": 7,
        "Image": "sha256:" + "a" * 64,
        "State": {
            "OOMKilled": True, "ExitCode": 137,
            "StartedAt": "2026-12-26T09:00:00.000000000Z",
            "Health": {"Status": "unhealthy"},
        },
        "HostConfig": {
            "RestartPolicy": {"Name": "unless-stopped", "MaximumRetryCount": 3},
            "Memory": 536870912, "MemorySwap": 1073741824,
            "CpuQuota": 50000, "CpuPeriod": 100000,
            "CpusetCpus": "0-1", "PidsLimit": 256,
            "NetworkMode": "bridge", "ReadonlyRootfs": True, "Privileged": False,
        },
        "Config": {
            "Image": "nginx:latest",
            "Env": [
                "SECRET=leaked-secret-value",
                "PATH=/usr/local/bin:/usr/bin",
                "API_TOKEN=token-value-123",
                "LONG=" + "x" * 300,
            ],
            "Labels": {
                "com.docker.compose.project": "web",
                "com.docker.compose.service": "app",
                "com.docker.compose.version": "2.24.1",
                "com.docker.compose.project.working_dir": "/srv/web",
                "com.docker.compose.project.config_files": "/srv/web/docker-compose.yml",
                "custom.secret.label": "leaked-label-value",
            },
        },
        "Mounts": [
            {"Type": "bind", "Source": "/srv/data", "Destination": "/data", "RW": True,
             "Mode": "rw", "Propagation": "rprivate"},
            {"Type": "volume", "Source": "/var/lib/docker/volumes/db", "Destination": "/var/lib",
             "RW": False, "Mode": "ro", "Propagation": ""},
        ],
        "NetworkSettings": {
            "Networks": {
                "bridge": {"IPAddress": "172.17.0.2", "Gateway": "172.17.0.1",
                           "MacAddress": "02:42:ac:11:00:02"},
                "web_default": {"IPAddress": "172.20.0.5", "Gateway": "172.20.0.1",
                                "MacAddress": "02:42:ac:14:00:05"},
            },
        },
    }


class _FakeDockerWatcherClient:
    def __init__(self, batches):
        self.batches = list(batches)
        self.calls = []

    def events(self, since=None, until=None, filters=None, timeout=4.0):
        self.calls.append({"since": since, "until": until, "filters": filters})
        nxt = self.batches.pop(0) if self.batches else []
        if isinstance(nxt, Exception):
            raise nxt
        return nxt


def _raw_docker_event(action="die", cid=None, name="web", ts=1700000000,
                      nano=1700000000123456789, rtype="container", **attrs):
    cid = cid or ("c" * 64)
    a = {"name": name}
    a.update(attrs)
    raw = {"Type": rtype, "Action": action,
           "Actor": {"ID": cid, "Attributes": a}, "time": ts}
    if nano is not None:
        raw["timeNano"] = nano
    return raw


def test_docker_client_context():
    print("[4] Docker 客户端：inspect / 日志脱敏 / 事件 / df / 轮询")
    raw = _inspect_sample()
    insp = _extract_inspect(raw)
    blob = json.dumps(insp, ensure_ascii=False)
    check("Env" not in insp and "leaked-secret-value" not in blob
          and "token-value-123" not in blob and "leaked-label-value" not in blob,
          "轮询白名单 inspect 不含 env 值与自定义标签")
    check(insp["restart_count"] == 7 and insp["oom_killed"] is True
          and insp["exit_code"] == 137 and insp["health"] == "unhealthy"
          and insp["restart_policy"] == "unless-stopped"
          and insp["restart_max_retries"] == 3,
          "inspect 白名单包含重启 / 健康 / 退出状态")
    check(insp["memory_limit_bytes"] == 536870912
          and insp["memory_swap_bytes"] == 1073741824
          and insp["cpu_quota"] == 50000 and insp["cpu_period"] == 100000
          and insp["cpu_limit"] == 0.5 and insp["cpuset_cpus"] == "0-1"
          and insp["pids_limit"] == 256 and insp["network_mode"] == "bridge"
          and insp["readonly_rootfs"] is True and insp["privileged"] is False,
          "inspect 白名单包含资源上限 / 网络 / 根文件系统可写状态")
    check(insp["compose_project"] == "web" and insp["compose_service"] == "app"
          and insp["compose_version"] == "2.24.1"
          and insp["mounts_count"] == 2 and insp["networks_count"] == 2
          and insp["env_count"] == 4 and insp["image_id"] == "sha256:" + "a" * 64,
          "inspect 白名单包含 Compose 标签与挂载 / 网络 / 环境变量计数")
    check(_extract_inspect("bad")["restart_count"] is None, "inspect 非对象输入安全降级")

    detail = _extract_inspect_detail(raw)
    dblob = json.dumps(detail, ensure_ascii=False)
    check("leaked-secret-value" not in dblob and "token-value-123" not in dblob
          and "leaked-label-value" not in dblob,
          "管理员 inspect 详情不暴露敏感值与自定义标签")
    env_map = {e["key"]: e for e in detail["env"]}
    check(env_map["SECRET"]["masked"] is True
          and env_map["SECRET"]["value"] == "••••••"
          and env_map["API_TOKEN"]["masked"] is True
          and env_map["PATH"]["masked"] is False
          and env_map["PATH"]["value"] == "/usr/local/bin:/usr/bin",
          "管理员详情对敏感环境变量掩码、普通变量保留")
    check(len(env_map["LONG"]["value"]) == 200, "管理员详情环境变量值截断到 200 字符")
    check(detail["env_masked_count"] == 2, "管理员详情统计已掩码变量数量")
    check(detail["platform"] == "linux" and detail["driver"] == "overlay2"
          and detail["created"].startswith("2026-12-26")
          and detail["image_name"] == "nginx:latest" and detail["entrypoint"] is None,
          "管理员详情包含平台 / 驱动 / 镜像名且不返回入口命令")
    check(len(detail["env"]) == 4, "管理员详情返回环境变量条目")
    check(detail["mounts"][0]["destination"] == "/data"
          and detail["mounts"][0]["rw"] is True
          and detail["mounts"][1]["rw"] is False
          and detail["mounts"][1]["mode"] == "ro",
          "管理员详情返回挂载目标与读写状态")
    net = next(n for n in detail["networks"] if n["name"] == "bridge")
    check(net["ip_address"] == "172.17.0.2" and net["gateway"] == "172.17.0.1"
          and net["mac_address"] == "02:42:ac:11:00:02", "管理员详情返回网络地址")
    check(detail["compose"] == {
        "project": "web", "service": "app", "version": "2.24.1",
        "working_dir": "/srv/web", "config_files": "/srv/web/docker-compose.yml",
    }, "管理员详情返回 Compose 项目信息")

    many_env = dict(raw)
    many_env["Config"] = {"Env": ["K%d=v%d" % (i, i) for i in range(105)]}
    many_detail = _extract_inspect_detail(many_env)
    check(len(many_detail["env"]) == 100, "管理员详情环境变量最多返回 100 项")

    # 日志脱敏
    check(redact_log_line("password=supersecret rest") == "password=*** rest",
          "脱敏键值对密码")
    check(redact_log_line("api_key: abc123, next") == "api_key: ***, next",
          "脱敏冒号分隔的 api_key")
    check(redact_log_line('password="secret"') == 'password="***"',
          "脱敏带引号的密码值并保留引号")
    check(redact_log_line("Authorization: Bearer abc.def.ghi")
          == "Authorization: Bearer ***", "脱敏 Authorization Bearer 令牌且保留方案名")
    check(redact_log_line("Authorization: Basic dXNlcjpwYXNz")
          == "Authorization: Basic ***", "脱敏 Authorization Basic 令牌")
    check(redact_log_line("Bearer tok.abc-123") == "Bearer ***", "脱敏裸 Bearer 令牌")
    check(redact_log_line("db https://user:pass@host/db") == "db https://user:***@host/db",
          "脱敏 URL 内嵌凭据")
    check(redact_log_line("key sk-abcdefghijklmnop end") == "key *** end"
          and redact_log_line("x ghp_abcdefghijklmnop q") == "x *** q"
          and redact_log_line("x xoxb-12345678-abcdef q") == "x *** q",
          "脱敏常见密钥前缀")
    check(redact_log_line("nothing sensitive here") == "nothing sensitive here",
          "普通日志行保持不变")

    # 日志解码
    def frame(stream, payload):
        return bytes([stream, 0, 0, 0]) + len(payload).to_bytes(4, "big") + payload

    multi = frame(1, "out line\n".encode("utf-8")) + frame(2, "err line\n".encode("utf-8"))
    check(decode_log_payload(multi) == "out line\nerr line\n",
          "解码 Docker 8 字节多路复用日志帧（stdout / stderr 合并）")
    check(decode_log_payload(b"tty line\n") == "tty line\n", "兼容 TTY 原始文本")
    check(decode_log_payload(None) == "" and decode_log_payload("plain") == "plain",
          "空值 / 字符串输入安全处理")
    check("part" in decode_log_payload(frame(1, b"part") + b"\x01\x00"),
          "截断的多路复用流降级按原始字节解码（不抛异常）")

    parsed = parse_log_lines(b"line1\npassword=abc\nline3\n")
    check(parsed["count"] == 3 and parsed["total"] == 3 and parsed["masked"] == 1
          and parsed["truncated"] is False
          and parsed["lines"][1] == "password=***", "解析并脱敏多行日志")
    parsed_tail = parse_log_lines(b"a\nb\nc\n", max_lines=100, tail=3)
    check(parsed_tail["truncated"] is True, "日志行数达到 tail 时标记截断")
    check(parse_log_lines(b"a\nb\nc\n", max_lines=100, tail=5)["truncated"] is False,
          "日志行数小于 tail 时不标记截断")
    parsed_max = parse_log_lines(b"1\n2\n3\n4\n5\n", max_lines=2)
    check(parsed_max["lines"] == ["4", "5"] and parsed_max["count"] == 2
          and parsed_max["total"] == 5 and parsed_max["truncated"] is True,
          "超出 max_lines 时保留最近若干行")
    check(len(parse_log_lines(("x" * 800 + "\n").encode("utf-8"))["lines"][0]) == 500,
          "单行日志截断到 500 字符")
    crlf = parse_log_lines(b"a\r\nb\rc\r\n")
    check(crlf["lines"] == ["a", "b", "c"], "统一处理 CRLF / CR 换行")
    many_lines = ("\n".join("l%d" % i for i in range(305)) + "\n").encode("utf-8")
    parsed_301 = parse_log_lines(many_lines, max_lines=999)
    check(parsed_301["count"] == 300 and parsed_301["total"] == 305
          and parsed_301["truncated"] is True, "日志最多保留 300 行")

    # 事件规范化
    ev_unhealthy = normalize_docker_event(_raw_docker_event(
        "health_status: unhealthy", name="/web", image="nginx:latest"))
    check(ev_unhealthy["action"] == "health_status" and ev_unhealthy["health"] == "unhealthy"
          and ev_unhealthy["name"] == "web" and ev_unhealthy["short_id"] == "c" * 12
          and ev_unhealthy["image"] == "nginx:latest"
          and ev_unhealthy["time"] == 1700000000
          and ev_unhealthy["event_key"]
          == "1700000000123456789|health_status|unhealthy|" + "c" * 64,
          "规范化健康状态事件并生成去重键")
    check(normalize_docker_event(_raw_docker_event("health_status: healthy"))["health"]
          == "healthy", "规范化健康恢复事件")
    ev_die = normalize_docker_event(_raw_docker_event("die", exitCode="137"))
    check(ev_die["action"] == "die" and ev_die["exit_code"] == 137,
          "规范化 die 事件并转换退出码")
    legacy = normalize_docker_event({"status": "stop", "id": "abc123456789",
                                     "time": 1700000001})
    check(legacy["action"] == "stop" and legacy["container_id"] == "abc123456789"
          and legacy["name"] == "abc123456789", "兼容仅含 status / id 的旧格式事件")
    check(normalize_docker_event(_raw_docker_event(rtype="image")) is None,
          "非 container 事件被忽略")
    check(normalize_docker_event(_raw_docker_event("pause")) is None,
          "未知动作被忽略")
    check(normalize_docker_event({"Type": "container", "Action": "start"}) is None,
          "缺少容器 ID 的事件被忽略")
    check(normalize_docker_event(None) is None, "非对象事件安全返回 None")

    # df 汇总
    df = summarize_df({
        "LayersSize": 1000,
        "Images": [{"Size": 100}, {"Size": 200}, {"Size": "bad"}],
        "Containers": [{"SizeRw": 50}],
        "Volumes": [{"UsageData": {"Size": 70}}, {"NoUsage": True}],
        "BuildCache": [{"Size": 30}],
    })
    check(df["available"] is True and df["layers_bytes"] == 1000
          and df["images_count"] == 3 and df["images_bytes"] == 300
          and df["containers_count"] == 1 and df["containers_bytes"] == 50
          and df["volumes_count"] == 2 and df["volumes_bytes"] == 70
          and df["build_cache_bytes"] == 30
          and df["total_bytes"] == 1000 + 50 + 70 + 30,
          "容器引擎占用汇总字段与合计正确")
    check(summarize_df("bad")["available"] is False, "df 非对象输入降级不可用")

    # 事件轮询
    client = _FakeDockerWatcherClient([
        [],
        [_raw_docker_event("die", nano=1001), _raw_docker_event("die", nano=1001),
         _raw_docker_event("start", nano=1002),
         _raw_docker_event("ping", nano=1003)],
        [_raw_docker_event("die", nano=1001)],
        DockerError("socket 不可用"),
        [_raw_docker_event("restart", nano=1004, ts=1700000009)],
    ])
    seen_events = []
    watcher = DockerEventWatcher(client, lambda e: seen_events.append(e))
    check(watcher.poll_once(now=1000.0) == 0, "首次轮询不回放历史事件")
    check(client.calls[0]["since"] == 1000 and client.calls[0]["until"] == 1000
          and client.calls[0]["filters"] == DOCKER_EVENT_FILTERS,
          "首次轮询以当前时刻为起点并带事件过滤条件")
    check(watcher.poll_once(now=1005.7) == 2
          and client.calls[1]["since"] == 1000 and client.calls[1]["until"] == 1005,
          "下一次轮询从上次结束前 1 秒重叠拉取并忽略无效事件")
    check([e["action"] for e in seen_events] == ["die", "start"],
          "回调收到规范化事件")
    st = watcher.status()
    check(st["last_poll_at"] == 1005 and st["seen"] == 2
          and st["last_event_at"] == 1700000000, "状态包含轮询时间 / 事件时间 / 去重数量")
    check(watcher.poll_once(now=1010.0) == 0
          and client.calls[2]["since"] == 1004 and client.calls[2]["until"] == 1010,
          "重叠窗口内重复事件仅处理一次")
    check(watcher.poll_once(now=1015.0) == 0
          and watcher.status()["last_poll_at"] == 1010,
          "轮询失败静默返回 0 且不更新成功时间")
    check(watcher.poll_once(now=1020.0) == 1
          and client.calls[4]["since"] == 1009 and client.calls[4]["until"] == 1020,
          "失败后下一次轮询沿用失败前的起点")
    check(seen_events[-1]["action"] == "restart"
          and watcher.status()["last_event_at"] == 1700000009,
          "失败恢复后继续处理新事件")

    # LRU 去重上限 500
    lru_batch = [_raw_docker_event("start", nano=i, ts=1700000000 + i)
                 for i in range(1, 502)]
    lru_seen = []
    lru = DockerEventWatcher(_FakeDockerWatcherClient([
        [], lru_batch, [_raw_docker_event("start", nano=1, ts=1700000001)],
    ]), lambda e: lru_seen.append(e))
    lru.poll_once(now=2000.0)
    check(lru.poll_once(now=2001.0) == 501 and lru.status()["seen"] == 500
          and len(lru_seen) == 501, "同批事件全部处理，去重窗口最多保留 500 条")
    check(lru.poll_once(now=2002.0) == 1, "超出窗口被淘汰的旧事件可再次处理")

    # 线程启停
    thread_watcher = DockerEventWatcher(
        _FakeDockerWatcherClient([]), lambda e: None, interval=0.02)
    thread_watcher.start()
    time.sleep(0.05)
    thread_watcher.stop()
    check(thread_watcher._thread is not None and not thread_watcher._thread.is_alive(),
          "事件轮询线程可启动并停止")

    # DockerClient 路径与协议
    c = DockerClient("/nonexistent/docker.sock")
    captured = {}

    def fake_raw(path, timeout=None, accept="application/json"):
        captured["path"] = path
        captured["timeout"] = timeout
        captured["accept"] = accept
        return b"RAW-LOG-BYTES"

    with patched(c, _get_raw=fake_raw):
        out = c.logs("abc def", tail=999)
    check(out == b"RAW-LOG-BYTES"
          and captured["path"]
          == "/containers/abc%20def/logs?stdout=1&stderr=1&timestamps=1&tail=500"
          and captured["accept"] == "*/*", "logs 请求路径带 timestamps=1 且 tail 收敛到 500")
    with patched(c, _get_raw=fake_raw):
        c.logs("abc", tail="bad")
    check(captured["path"].endswith("&tail=200"), "logs 非法 tail 回退 200")

    with patched(c, _get_lines=lambda path, timeout=None: captured.update({"path": path}) or []):
        c.events(since=100, until=200,
                 filters={"type": ["container"], "event": ["die"]})
    qs = urllib.parse.parse_qs(urllib.parse.urlsplit(captured["path"]).query)
    check(urllib.parse.urlsplit(captured["path"]).path == "/events"
          and qs["since"] == ["100"] and qs["until"] == ["200"]
          and qs["filters"] == ['{"type":["container"],"event":["die"]}'],
          "events 请求带 since / until / filters 紧凑 JSON")
    c2 = DockerClient("/nonexistent/docker.sock")
    raw_ndjson = b'{"a":1}\n\nnot-json\n{"b":2}\n'
    with patched(c2, _get_raw=lambda path, timeout=None, accept="application/json": raw_ndjson):
        lines = c2._get_lines("/events")
    check(lines == [{"a": 1}, {"b": 2}], "NDJSON 按行解析并忽略空白与坏行")
    with patched(c2, _get_raw=lambda path, timeout=None, accept="application/json": b"\xff\xfe"):
        try:
            c2._get_lines("/events")
            check(False, "非 UTF-8 响应应报 DockerError")
        except DockerError:
            check(True, "非 UTF-8 响应报 DockerError")
    with patched(c2, _get=lambda path, timeout=None:
                 captured.update({"path": path}) or {"ok": 1}):
        check(c2.df() == {"ok": 1} and captured["path"] == "/system/df",
              "df 请求 /system/df")
        captured.clear()
        c2.inspect("a/b c")
    check(captured["path"] == "/containers/a%2Fb%20c/json", "inspect 对容器 ID 做 URL 编码")


# ---------- [5] 引擎 ----------

class _SubmitRecorder:
    def __init__(self):
        self.calls = []

    def submit(self, action, payload):
        self.calls.append((action, payload))
        return len(self.calls)


def _container_snapshot():
    return {
        "available": True, "error": None,
        "items": [
            {
                "id": "c1", "short_id": "c1", "name": "web", "image": "nginx:latest",
                "image_id": "sha256:1", "state": "running", "health": "unhealthy",
                "restart_policy": "always", "restart_count": 6, "oom_killed": True,
                "exit_code": 0, "compose_project": "proj", "compose_service": "web",
                "compose_version": "2.24", "memory_limit_bytes": 0, "cpu_limit": None,
                "network_mode": "bridge", "mounts_count": 1, "networks_count": 1,
                "env_count": 2, "ports": [], "cpu_pct": 10.5, "mem_bytes": 1000,
            },
            {
                "id": "c2", "short_id": "c2", "name": "side", "image": "busybox:latest",
                "image_id": "sha256:2", "state": "exited", "health": None,
                "restart_policy": "", "restart_count": 0, "oom_killed": False,
                "exit_code": 137, "compose_project": "", "compose_service": None,
                "compose_version": None, "memory_limit_bytes": 0, "cpu_limit": None,
                "network_mode": "bridge", "mounts_count": 0, "networks_count": 1,
                "env_count": 0, "ports": [], "cpu_pct": None, "mem_bytes": None,
            },
            {
                "id": "c3", "short_id": "c3", "name": "db", "image": "postgres:16",
                "image_id": "sha256:3", "state": "running", "health": "healthy",
                "restart_policy": "on-failure", "restart_count": 0, "oom_killed": False,
                "exit_code": 0, "compose_project": "proj", "compose_service": "db",
                "compose_version": "2.24", "memory_limit_bytes": 536870912,
                "cpu_limit": None, "network_mode": "bridge", "mounts_count": 1,
                "networks_count": 1, "env_count": 3, "ports": [], "cpu_pct": 2.0,
                "mem_bytes": 2000,
            },
        ],
    }


def test_engine_context():
    print("[5] 引擎：服务目录 / 按需日志 / 一键体检 / 回放 / 画像 / 对象扩展 / 事件钩子")
    with tempfile.TemporaryDirectory(prefix="maibo-0.4-engine-") as tmp:
        paths = make_paths(tmp)
        store = SettingsStore(paths.settings_path)
        mon = Monitor(paths, store)
        try:
            # --- 时段画像（空库） ---
            prof_empty = mon.profile(now=1_800_000_000)
            check(prof_empty["enough"] is False and prof_empty["reason"] == "历史数据积累中"
                  and prof_empty["now"] == 1_800_000_000,
                  "Monitor.profile 委托历史时段画像")

            # --- 事件回放 ---
            now_dt = (datetime.now() + timedelta(days=10)).replace(
                hour=14, minute=0, second=0, microsecond=0)
            now_i = int(now_dt.timestamp())
            day_start = int(now_dt.replace(hour=0, minute=0, second=0, microsecond=0).timestamp())
            check(mon._replay_period("today", now_i)
                  == (day_start, now_i, "今天 00:00 – 现在"),
                  "回放今天范围从本地零点开始")
            check(mon._replay_period("24h", now_i)
                  == (now_i - 86400, now_i, "过去 24 小时"),
                  "回放过去 24 小时范围")
            check(mon._replay_period("7d", now_i)
                  == (now_i - 7 * 86400, now_i, "过去 7 天"),
                  "回放过去 7 天范围")
            ln_start = int((now_dt - timedelta(days=1)).replace(hour=18).timestamp())
            ln_end = int(now_dt.replace(hour=6).timestamp())
            check(mon._replay_period("last_night", now_i)
                  == (ln_start, ln_end, "夜间 18:00 – 06:00"),
                  "06:00 之后回放夜间 18:00 到 06:00")
            early_i = int(now_dt.replace(hour=3).timestamp())
            early_start = int((now_dt - timedelta(days=1)).replace(hour=18).timestamp())
            check(mon._replay_period("last_night", early_i)
                  == (early_start, early_i, "夜间 18:00 – 现在"),
                  "06:00 之前回放到当前时刻")
            try:
                mon._replay_period("bad", now_i)
                check(False, "非法回放周期应报 ValueError")
            except ValueError:
                check(True, "非法回放周期报 ValueError")

            empty_replay = mon.replay("last_night", now=now_i)
            check(empty_replay["period"] == "last_night"
                  and empty_replay["label"] == "夜间 18:00 – 06:00"
                  and empty_replay["start"] == ln_start and empty_replay["end"] == ln_end
                  and empty_replay["now"] == now_i
                  and empty_replay["events"] == [] and empty_replay["event_count"] == 0
                  and empty_replay["stats"]["available"] is False,
                  "无事件无采样时回放返回空统计")
            check(empty_replay["summary"]["headline"] == "这段时间还没有历史采样与事件记录。"
                  and empty_replay["summary"]["lead"] is None
                  and empty_replay["summary"]["peak_event"] is None
                  and empty_replay["timeline"] == [],
                  "空回放给出结论与空时间轴")
            check("narrative" not in empty_replay,
                  "0.5.0 移除 narrative 字段")

            # 写入事件与分钟采样后回放
            mon.events.add("docker_die", "容器已停止 · web", level="notice",
                           severity="warning", now=ln_start + 1000)
            mon.events.add("reboot", "系统重启", now=ln_start + 2000)
            with mon.history._lock, mon.history._conn:
                _insert_minute(mon.history._conn, ln_start + 60, 10.0, 15.0,
                               20.0, 25.0, 45.0, 100, 50, 10, 5)
                _insert_minute(mon.history._conn, ln_start + 120, 30.0, 50.0,
                               40.0, 45.0, 65.0, 200, 150, 20, 15)
            rep = mon.replay("last_night", now=now_i)
            check(rep["event_count"] == 2 and len(rep["events"]) == 2
                  and [e["created_at"] for e in rep["events"]]
                  == [ln_start + 1000, ln_start + 2000]
                  and rep["events"][0]["type_label"] == "容器停止"
                  and rep["events"][1]["type_label"] == "系统重启",
                  "回放按时间升序返回区间事件与标签")
            check(len(rep["timeline"]) == 2
                  and rep["timeline"][0]["ts"] == ln_start + 60
                  and rep["timeline"][0]["cpu"] == 10.0
                  and rep["timeline"][1]["cpu"] == 30.0,
                  "回放附带区间负载时间轴")
            check(all((e.get("metrics") or {}).get("cpu") == 30.0 for e in rep["events"])
                  and rep["events"][0]["metrics"]["gap_seconds"] < rep["events"][1]["metrics"]["gap_seconds"],
                  "每条事件带上事发时刻最近采样的指标")
            check(rep["stats"]["available"] is True and rep["stats"]["rows"] == 2
                  and rep["stats"]["cpu_avg"] == 20.0
                  and rep["stats"]["cpu_max"] == 50.0, "回放附带区间历史摘要")
            summ = rep["summary"]
            check(summ["headline"].startswith("夜间 18:00 – 06:00：CPU 最高 50%")
                  and "平均 20%" in summ["headline"]
                  and "记录到 2 条事件" in summ["headline"]
                  and "容器已停止 · web" in summ["headline"],
                  "回放结论是一句人话并指出最高点与事件重合")
            check(summ["lead"] and summ["lead"]["label"] == "CPU 最高"
                  and summ["lead"]["value"] == "50%"
                  and summ["lead"]["sub"] == "平均 20%",
                  "回放结论给出主读数（CPU 最高）")
            check(summ["peak_ts"] == rep["stats"]["cpu_max_ts"]
                  and summ["peak_event"] is not None
                  and summ["peak_event"]["type_label"] == "容器停止",
                  "峰值 ±30 分钟内的事件被标记（容器停止早于重启，优先选中）")

            # --- 容器事件钩子 ---
            rec = _SubmitRecorder()
            base = int(time.time()) + 100000
            cid = "d" * 64
            cname = "web"
            img = "nginx:latest"
            with patched(mon, notifier=rec):
                r = mon._on_docker_event({
                    "action": "start", "container_id": cid, "short_id": cid[:12],
                    "name": cname, "image": img, "time": base + 10,
                })
                check(r == "docker_start" and not rec.calls,
                      "容器启动只记事件不通知")
                rows = mon.events.between(base + 10, base + 10)
                check(len(rows) == 1 and rows[0]["type"] == "docker_start"
                      and rows[0]["level"] == "info" and rows[0]["entity_kind"] == "container"
                      and rows[0]["entity_id"] == cid and rows[0]["source_id"] == cid[:12]
                      and "已启动 · web" in rows[0]["title"],
                      "容器启动写入系统事件（对象 / 来源 / 标题）")

                r = mon._on_docker_event({
                    "action": "die", "container_id": cid, "short_id": cid[:12],
                    "name": cname, "image": img, "exit_code": 137,
                    "time": base + 20, "time_nano": base * 1000000000 + 20,
                })
                rows = mon.events.between(base + 20, base + 20)
                check(r == "docker_die" and len(rows) == 1
                      and rows[0]["level"] == "notice" and rows[0]["severity"] == "warning"
                      and "退出码 137" in rows[0]["detail"]
                      and "nginx:latest" in rows[0]["detail"],
                      "容器退出写入留意事件并含退出码与镜像")
                check(len(rec.calls) == 1 and rec.calls[0][0] == "docker_die"
                      and rec.calls[0][1]["severity"] == "warning"
                      and rec.calls[0][1]["kind"] == "container"
                      and rec.calls[0][1]["subject"] == "web"
                      and rec.calls[0][1]["subject_id"] == cid
                      and rec.calls[0][1]["started_at"] == base * 1000000000 + 20,
                      "容器退出提交通知任务（级别 / 对象 / 时间）")

                r = mon._on_docker_event({
                    "action": "stop", "container_id": cid, "short_id": cid[:12],
                    "name": cname, "image": img, "time": base + 30,
                })
                check(r == "docker_stop" and len(rec.calls) == 1,
                      "容器主动停止仅记录不通知")

                r = mon._on_docker_event({
                    "action": "restart", "container_id": cid, "short_id": cid[:12],
                    "name": cname, "image": img, "time": base + 40,
                })
                check(r == "docker_restart" and len(rec.calls) == 2
                      and rec.calls[-1][0] == "docker_restart"
                      and rec.calls[-1][1]["severity"] == "warning",
                      "容器重启提交通知")

                r = mon._on_docker_event({
                    "action": "oom", "container_id": cid, "short_id": cid[:12],
                    "name": cname, "image": img, "time": base + 50,
                })
                rows = mon.events.between(base + 50, base + 50)
                check(r == "docker_oom" and len(rec.calls) == 3
                      and rec.calls[-1][0] == "docker_oom"
                      and rec.calls[-1][1]["severity"] == "critical"
                      and rows[0]["level"] == "alert" and rows[0]["severity"] == "critical"
                      and "内存不足" in rows[0]["detail"],
                      "容器 OOM 写入注意事件并按严重级别通知")

                r = mon._on_docker_event({
                    "action": "health_status", "health": "healthy",
                    "container_id": cid, "short_id": cid[:12],
                    "name": cname, "image": img, "time": base + 60,
                })
                rows = mon.events.between(base + 60, base + 60)
                check(r == "docker_health" and len(rec.calls) == 3
                      and rows[0]["level"] == "info"
                      and "健康恢复 · web" in rows[0]["title"],
                      "健康恢复写入信息事件不通知")

                r = mon._on_docker_event({
                    "action": "health_status", "health": "unhealthy",
                    "container_id": cid, "short_id": cid[:12],
                    "name": cname, "image": img, "time": base + 70,
                })
                rows = mon.events.between(base + 70, base + 70)
                check(r == "docker_health" and len(rec.calls) == 4
                      and rec.calls[-1][0] == "docker_health"
                      and rec.calls[-1][1]["severity"] == "warning"
                      and rows[0]["level"] == "notice",
                      "健康异常写入留意事件并通知")

                r = mon._on_docker_event({
                    "action": "health_status", "health": "starting",
                    "container_id": cid, "short_id": cid[:12],
                    "name": cname, "image": img, "time": base + 80,
                })
                rows = mon.events.between(base + 80, base + 80)
                check(r == "docker_health" and len(rec.calls) == 4
                      and rows[0]["level"] == "info"
                      and "健康状态变化 · web" in rows[0]["title"],
                      "其他健康状态仅记录不通知")
                check(mon._on_docker_event({"action": "pause"}) is None
                      and mon._on_docker_event("bad") is None,
                      "未知动作或非对象容器事件返回 None")

            # --- 进程历史记录 ---
            sample = {"processes": {
                "top_cpu": [{"pid": i, "name": "p%d" % i, "cpu_pct": i * 1.5,
                             "mem_bytes": i * 1024} for i in range(1, 12)],
                "top_mem": [{"pid": i, "name": "p%d" % i, "cpu_pct": i * 1.0,
                             "mem_bytes": i * 2048} for i in range(20, 40)],
            }}
            ph_now = 1_800_100_000
            n1 = mon._record_process_history(now=ph_now, sample=sample)
            check(n1 == 16 and mon._proc_hist_ts == float(ph_now),
                  "_record_process_history 写入去重后最多 16 条")
            check(mon.history.process_history_for(1, now=ph_now)["count"] == 1,
                  "记录后可按 PID 查询进程历史")
            store.update({"collect": {"process_history": False}})
            n2 = mon._record_process_history(now=ph_now + 30, sample=sample)
            check(n2 == 0 and mon._proc_hist_ts == float(ph_now + 30),
                  "关闭进程历史开关后跳过记录")
            check(mon.history.process_history_for(1, now=ph_now + 30)["count"] == 1,
                  "关闭开关后不新增记录")
            store.update({"collect": {"process_history": True}})

            # --- 服务目录 ---
            mon.settings.update({
                "watchlist": ["container:c1", "service:web"],
                "aliases": {
                    "container:c1": "主站", "container:c2": "备用",
                    "service:web": "网站服务", "service:extra": "附加服务",
                },
            })
            procs = {
                "groups": [
                    {"key": "unit:web.service", "kind": "service", "label": "web",
                     "cpu_pct": 5.0, "mem_bytes": 2048, "threads": 12, "count": 3},
                    {"key": "unit:extra.service", "kind": "service", "label": "extra",
                     "cpu_pct": 0.5, "mem_bytes": 10, "count": 1},
                    {"key": "proc:bash", "kind": "app", "label": "bash",
                     "cpu_pct": 99.0, "mem_bytes": 9, "count": 1},
                ],
                "items": [],
            }
            mon._services = [
                {"name": "web", "unit": "web.service", "label": "Web", "state": "failed"},
                {"name": "ssh", "unit": "ssh.service", "label": "SSH", "state": "running"},
            ]
            mon._failed_units = [
                {"name": "extra", "unit": "extra.service", "label": "Extra",
                 "state": "failed"},
            ]
            mon._catalog_df_cache = None
            df_calls = []

            def fake_df(timeout=5.0):
                df_calls.append(timeout)
                return {
                    "LayersSize": 1000, "Images": [{"Size": 300}],
                    "Containers": [{"SizeRw": 50}],
                    "Volumes": [{"UsageData": {"Size": 70}}],
                    "BuildCache": [{"Size": 30}],
                }

            with patched(mon.docker, snapshot=_container_snapshot), \
                    patched(mon.collector, processes_list=lambda sort="cpu": procs), \
                    patched(mon.docker_client, df=fake_df):
                cat = mon.catalog(include_df=True, now=1000.0)
                check(cat["docker_available"] is True and cat["docker_error"] is None,
                      "目录返回容器引擎可用状态")
                check(cat["summary"] == {
                    "projects": 2, "containers": 3, "services": 3,
                    "warn": 4, "info": 4, "cpu_pct": 12.5, "mem_bytes": 3000,
                }, "目录汇总统计项目 / 容器 / 服务 / 警告与资源")
                check([p["key"] for p in cat["projects"]] == ["proj", "__standalone__"]
                      and cat["projects"][1]["label"] == "独立容器",
                      "目录按 Compose 项目分组，独立容器排最后")
                proj = cat["projects"][0]
                check(proj["label"] == "proj" and proj["running"] == 2
                      and proj["stopped"] == 0 and proj["cpu_pct"] == 12.5
                      and proj["mem_bytes"] == 3000 and proj["issue_warn"] == 2
                      and proj["issue_info"] == 2,
                      "Compose 项目汇总运行数 / 资源 / 问题数")
                check([c["id"] for c in proj["containers"]] == ["c1", "c3"],
                      "项目内运行容器按 CPU 降序排列")
                c1 = proj["containers"][0]
                check(c1["alias"] == "主站" and c1["watched"] is True
                      and c1["entity_key"] == "container:c1",
                      "容器条目附带别名 / 关注 / 对象标识")
                c2 = cat["projects"][1]["containers"][0]
                check(c2["alias"] == "备用" and c2["watched"] is False
                      and c2["state"] == "exited",
                      "独立容器保留别名且关注为假")
                c1_codes = {i["code"]: i["severity"] for i in c1["issues"]}
                check(c1_codes == {"oom": "warn", "unhealthy": "warn",
                                   "no_memory_limit": "info", "frequent_restart": "info"},
                      "容器配置体检命中 OOM / 健康 / 内存上限 / 频繁重启")
                c2_codes = {i["code"]: i["severity"] for i in c2["issues"]}
                check(c2_codes == {"exit_nonzero": "warn", "no_restart_policy": "info",
                                   "no_memory_limit": "info"},
                      "容器配置体检命中退出码非 0 / 无重启策略 / 无内存上限")
                check(proj["containers"][1]["issues"] == [], "配置完整的容器无问题项")
                fcodes = [f["code"] for f in cat["findings"]]
                check(fcodes.count("service_failed") == 1 and len(cat["findings"]) == 8,
                      "体检问题列表包含容器与服务失败项")
                c1_find = next(f for f in cat["findings"] if f["entity_key"] == "container:c1")
                check(c1_find["name"] == "主站", "问题列表优先显示别名")
                svc_names = [s["name"] for s in cat["services"]]
                check(svc_names == ["web", "extra", "ssh"],
                      "系统服务关注 / 失败优先并按资源排序")
                web = cat["services"][0]
                check(web["alias"] == "网站服务" and web["watched"] is True
                      and web["resources"] == {"cpu_pct": 5.0, "mem_bytes": 2048,
                                               "threads": 12, "processes": 3},
                      "服务条目附带别名 / 关注 / 进程组资源")
                check(cat["services"][2]["resources"] is None
                      and cat["services"][2]["alias"] is None,
                      "无进程组的服务资源为空")
                extra_find = next(f for f in cat["findings"] if f["entity_key"] == "service:extra")
                check(extra_find["name"] == "附加服务" and extra_find["scope"] == "service",
                      "失败服务问题项优先显示别名")
                d = cat["docker_df"]
                check(d["available"] is True and d["images_bytes"] == 300
                      and d["total_bytes"] == 1150 and len(df_calls) == 1,
                      "目录按需附带容器引擎占用")
                mon.catalog(include_df=True, now=1010.0)
                check(len(df_calls) == 1, "容器引擎占用 30 秒内使用缓存")
                mon.catalog(include_df=True, now=1050.0)
                check(len(df_calls) == 2, "超过 30 秒重新读取容器引擎占用")
                no_df = mon.catalog(include_df=False, now=1060.0)
                check(no_df["docker_df"] is None and len(df_calls) == 2,
                      "未请求 df 时返回 docker_df=None")

                with patched(mon.docker, snapshot=lambda: {
                        "available": False, "error": "当前账号无权读取容器信息",
                        "items": []}):
                    down = mon.catalog(include_df=True, now=1070.0)
                check(down["docker_available"] is False
                      and down["docker_error"] == "当前账号无权读取容器信息"
                      and down["projects"] == [] and down["docker_df"] is None
                      and down["summary"]["containers"] == 0
                      and down["summary"]["warn"] == 1,
                      "容器引擎不可用时目录降级为服务目录")
            mon._services = None
            mon._failed_units = []

            # --- 按需日志 ---
            logs_calls = []

            def fake_logs(cid_, tail=200, timeout=4.0):
                logs_calls.append((cid_, tail))
                return b"line-ok\nAuthorization: Bearer topsecret\n"

            fake_item = {"id": "abc123", "name": "web"}
            with patched(mon.docker, get_container=lambda ident, now=None: {
                    "item": fake_item, "spark": [], "spark_mem": [], "now": 1}), \
                    patched(mon.docker_client, logs=fake_logs):
                cl = mon.container_logs("abc", tail=50)
                check(cl["available"] is True and cl["error"] is None
                      and cl["container"] == "web" and cl["id"] == "abc123"
                      and cl["count"] == 2 and cl["masked"] == 1
                      and cl["lines"][1] == "Authorization: Bearer ***",
                      "按需读取容器日志并脱敏敏感行")
                check(logs_calls[-1] == ("abc123", 50), "日志读取传递容器 ID 与 tail")
                mon.container_logs("abc", tail=999)
                check(logs_calls[-1][1] == 300, "tail 上限收敛到 300")
                mon.container_logs("abc", tail="bad")
                check(logs_calls[-1][1] == 100, "非法 tail 回退 100")
                with patched(mon.docker_client, logs=lambda *a, **k: (_ for _ in ()).throw(
                        DockerError("日志接口不可用"))):
                    err = mon.container_logs("abc", tail=10)
                check(err["available"] is False and err["lines"] == []
                      and err["count"] == 0 and "日志接口不可用" in err["error"],
                      "日志读取失败返回中文原因且不含路径")
                with patched(mon.docker, get_container=lambda ident, now=None: None):
                    check(mon.container_logs("missing") is None, "未找到容器返回 None")
            store.update({"collect": {"containers": False}})
            with patched(mon.docker, get_container=lambda ident, now=None: {
                    "item": fake_item, "spark": [], "spark_mem": [], "now": 1}):
                off = mon.container_logs("abc")
            check(off["available"] is False and "已在设置中关闭容器采集" in off["error"],
                  "关闭容器采集后日志接口返回不可用")
            store.update({"collect": {"containers": True}})

            # --- 一键体检 ---
            with patched(mon, snapshot=lambda: {"loading": True}):
                loading = mon.healthcheck(now=123)
            check(loading["loading"] is True and loading["version"] == "0.6.35"
                  and loading["generated_at"] == 123, "快照加载中体检返回 loading")

            full_snap = {
                "loading": False,
                "judgment": {
                    "level": "notice", "label": "需要留意",
                    "statement": "CPU 负载偏高，2 项待处理。",
                    "pending_count": 5, "watch_count": 6,
                    "todo": [
                        {"subject": "CPU 负载", "action_label": "查看 CPU", "page": "cpu"},
                        {"subject": "存储空间", "action_label": "查看存储", "page": "storage"},
                        {"subject": "温度", "action_label": "查看 CPU", "page": "cpu"},
                        {"subject": "第四项", "action_label": "查看网络", "page": "network"},
                    ],
                    "watch": [
                        {"subject": "内存", "action_label": "查看内存", "page": "memory"},
                        {"subject": "w0", "action_label": "查看", "page": "cpu"},
                        {"subject": "w1", "action_label": "查看", "page": "cpu"},
                        {"subject": "w2", "action_label": "查看", "page": "cpu"},
                        {"subject": "w3", "action_label": "查看", "page": "cpu"},
                        {"subject": "w4", "action_label": "查看", "page": "cpu"},
                    ],
                    "blind_spots": [
                        {"key": "smart", "label": "硬盘健康"},
                        {"key": "fan", "label": "风扇转速"},
                    ],
                    "first_sample_ts": 100, "monitored_seconds": 3600,
                },
                "capabilities": [
                    {"id": "base", "name": "CPU · 内存", "status": "ok",
                     "label": "可用", "note": "系统基础统计"},
                    {"id": "sensors", "name": "温度传感器", "status": "no",
                     "label": "未检测到", "note": "本机没有可读的温度传感器"},
                ],
                "cpu": {"pct": 42.5}, "memory": {"pct": 61.2},
                "storage": {"pct": 73.0}, "sensors": {"cpu_package": 58.0},
                "containers": {"available": True, "running": 3, "total": 5},
                "services": {"available": True, "count": 120, "failed_count": 2},
            }
            with patched(mon, snapshot=lambda: full_snap):
                hc = mon.healthcheck(now=456)
            check(hc["loading"] is False and hc["generated_at"] == 456
                  and hc["version"] == "0.6.35" and hc["level"] == "notice"
                  and hc["label"] == "需要留意"
                  and hc["statement"] == "CPU 负载偏高，2 项待处理。"
                  and hc["pending_count"] == 5 and hc["watch_count"] == 6,
                  "体检报告汇总结论 / 待办 / 关注数量")
            check(len(hc["todo"]) == 3 and len(hc["watch"]) == 5,
                  "体检报告待办最多 3 条、留意最多 5 条")
            check(len(hc["checks"]) == 2 and hc["checks"][0]["id"] == "base"
                  and hc["checks"][1]["label"] == "未检测到"
                  and len(hc["blind_spots"]) == 2,
                  "体检报告保留能力检查与盲区")
            check(hc["metrics"] == {
                "cpu_pct": 42.5, "mem_pct": 61.2, "storage_pct": 73.0,
                "temp_cpu": 58.0, "containers_running": 3, "containers_total": 5,
                "services_count": 120, "services_failed": 2,
            }, "体检报告指标取当前快照读数")
            actions = hc["actions"]
            check(len(actions) == 5
                  and actions[0] == {"label": "查看 CPU", "page": "cpu"}
                  and sum(1 for a in actions if a["label"] == "查看 CPU") == 1
                  and {"label": "查看能力与限制", "settings": "caps"} in actions
                  and all(a.get("label") != "查看网络" for a in actions),
                  "体检动作去重，截断后的待办不再出现，盲区追加能力入口")
            check(hc["coverage"] == {"first_sample_ts": 100, "monitored_seconds": 3600},
                  "体检报告覆盖范围")

            share = hc["share_text"]
            check(share.startswith("脉搏 Maibo 一键体检 · 需要留意\nCPU 负载偏高，2 项待处理。"),
                  "体检摘要以结论开头")
            check("当前：CPU 42.5% · 内存 61.2% · 存储 73.0% · CPU 温度 58.0°C" in share,
                  "体检摘要包含当前指标")
            check("容器：3 个运行中 / 共 5 个" in share
                  and "系统服务：120 个运行中，2 个失败" in share,
                  "体检摘要包含容器与服务概况")
            check("需要处理：\n- CPU 负载\n- 存储空间\n- 温度\n另有 2 项需要处理，请在告警页查看全部。" in share,
                  "体检摘要列出待办（最多 3 条）并在截断时提示另有 N 项")
            check("需留意：内存、w0、w1、w2、w3 等共 6 项" in share
                  and "暂无法读取：硬盘健康、风扇转速" in share,
                  "体检摘要列出留意（截断补真实总数）与盲区")
            tail_line = "由 脉搏 Maibo 在本机生成，不含主机名 / IP / 序列号。"
            check(share.endswith(tail_line) and share.count(tail_line) == 1,
                  "体检摘要以不含主机信息声明结尾")
            check("192.168." not in share and "hostname" not in share.lower(),
                  "体检摘要不含主机名与内网 IP")

            sensor_fallback = dict(full_snap, sensors={"cpu_max": 47.5})
            with patched(mon, snapshot=lambda: sensor_fallback):
                hc_fb = mon.healthcheck(now=457)
            check(hc_fb["metrics"]["temp_cpu"] == 47.5, "缺少封装温度时回退取传感器最高温")

            minimal_snap = {
                "loading": False, "judgment": {}, "capabilities": [],
                "cpu": {}, "memory": {}, "storage": {}, "sensors": {},
                "containers": {"available": False}, "services": {"available": False},
            }
            with patched(mon, snapshot=lambda: minimal_snap):
                hc_min = mon.healthcheck(now=458)
            check(hc_min["level"] == "ok" and hc_min["label"] == "已体检"
                  and hc_min["statement"] == "" and hc_min["actions"]
                  == [{"label": "查看概览", "page": "overview"}]
                  and hc_min["metrics"]["containers_running"] is None
                  and hc_min["metrics"]["services_count"] is None
                  and hc_min["share_text"].endswith(tail_line),
                  "体检报告空结论回退默认标签与概览入口")

            # --- 对象详情扩展 ---
            inspect_calls = []

            def fake_inspect(cid_):
                inspect_calls.append(cid_)
                return _inspect_sample()

            container_res = {
                "item": {"id": "abc123", "name": "web"},
                "spark": [], "spark_mem": [], "now": 1,
            }
            with patched(mon.docker, get_container=lambda ident, now=None:
                         container_res if ident == "abc" else None), \
                    patched(mon.docker_client, inspect=fake_inspect):
                ent_user = mon.entity("container", "abc", admin=False)
                check("inspect" not in ent_user and inspect_calls == [],
                      "非管理员容器详情不读取 inspect")
                ent_admin = mon.entity("container", "abc", admin=True)
                check(ent_admin["kind"] == "container" and ent_admin["id"] == "abc123"
                      and ent_admin["inspect"] is not None
                      and ent_admin["inspect"]["compose"]["project"] == "web"
                      and inspect_calls == ["abc123"],
                      "管理员容器详情附带 inspect 摘要")
                env_detail = {e["key"]: e for e in ent_admin["inspect"]["env"]}
                check(env_detail["SECRET"]["value"] == "••••••",
                      "管理员容器详情环境变量已掩码")
                check(mon.entity("container", "", admin=True) is None
                      and mon.entity("container", "0", admin=True) is None
                      and mon.entity("container", "missing", admin=True) is None,
                      "空标识与不存在容器返回 None")
                with patched(mon.docker_client, inspect=lambda cid_: (_ for _ in ()).throw(
                        DockerError("inspect 失败"))):
                    ent_fail = mon.entity("container", "abc", admin=True)
                check(ent_fail["inspect"] is None, "inspect 失败时容器详情降级为 None")

            # 进程详情附带 24 小时历史
            proc_detail = {"pid": 321, "name": "worker", "cmdline": "worker --flag"}
            mon.history.record_process_history([
                {"pid": 321, "name": "worker", "cpu_pct": 7.5, "mem_bytes": 4096},
            ], now=ph_now)
            with patched(mon.collector, process_detail=lambda pid:
                         proc_detail if pid == 321 else None):
                pent = mon.entity("process", "321", now=ph_now)
                check(pent["kind"] == "process" and pent["id"] == "321"
                      and pent["process"]["name"] == "worker"
                      and pent["history"]["pid"] == 321
                      and pent["history"]["count"] >= 1,
                      "进程详情附带 24 小时进程历史")
                check(mon.entity("process", "abc") is None
                      and mon.entity("process", "999", now=ph_now) is None,
                      "非法或不存在的进程返回 None")

            # 服务详情附带资源占用
            mon._services = [{"name": "web", "unit": "web.service",
                              "label": "Web", "state": "running"}]
            procs = {"groups": [
                {"key": "unit:web.service", "kind": "service", "label": "web",
                 "cpu_pct": 5.0, "mem_bytes": 2048, "threads": 12, "count": 3},
            ], "items": []}
            with patched(mon.collector, processes_list=lambda sort="cpu": procs):
                sent = mon.entity("service", "web")
                check(sent["kind"] == "service"
                      and sent["resources"] == {"cpu_pct": 5.0, "mem_bytes": 2048,
                                                "threads": 12, "processes": 3},
                      "服务详情附带进程组资源占用")
                check(mon.entity("service", "web.service")["id"] == "web.service"
                      and mon.entity("service", "nope") is None,
                      "服务详情支持按 unit 查询并拒绝未知服务")
            # 失败服务不在运行列表里，也能从 failed_items 打开详情（服务区 / 目录 / 体检入口共用）
            mon._failed_units = [{"name": "extra", "unit": "extra.service",
                                  "state": "failed", "sub": "failed",
                                  "desc": "Extra daemon"}]
            with patched(mon.collector, processes_list=lambda sort="cpu": procs):
                failed_ent = mon.entity("service", "extra")
                check(failed_ent is not None and failed_ent["kind"] == "service"
                      and failed_ent["id"] == "extra"
                      and failed_ent["service"]["state"] == "failed"
                      and failed_ent["service"]["unit"] == "extra.service"
                      and failed_ent["resources"] is None,
                      "失败服务（不在运行列表）按实体打开详情")
                check(mon.entity("service", "extra.service")["id"] == "extra.service",
                      "失败服务支持按 unit 查询")
            mon._services = None
            mon._failed_units = []
        finally:
            mon.history.close()
            mon.events.close()
            mon.alerts.close()
            mon.notifier.close()


# ---------- [6] HTTP ----------

class _FakeCtxMon:
    def __init__(self):
        self.calls = []

    def catalog(self, include_df=False):
        self.calls.append(("catalog", include_df))
        return {"generated_at": 1, "docker_available": False, "projects": [],
                "services": [], "findings": [], "summary": {}, "docker_df": None}

    def healthcheck(self):
        self.calls.append(("healthcheck",))
        return {"loading": False, "label": "状态良好", "version": "0.6.35"}

    def replay(self, period="24h"):
        self.calls.append(("replay", period))
        if period == "today":
            raise ValueError("period 只能是 last_night / today / 24h / 7d")
        return {"period": period, "label": "过去 7 天", "start": 0, "end": 1,
                "events": [], "event_count": 0, "narrative": []}

    def profile(self):
        self.calls.append(("profile",))
        return {"now": 1, "enough": False, "reason": "历史数据积累中",
                "hourly": [], "weekday": [], "compare": None}

    def container_logs(self, ident, tail=100):
        self.calls.append(("container_logs", ident, tail))
        if ident == "missing":
            return None
        return {"available": True, "error": None, "container": "web", "id": ident,
                "lines": ["hi"], "count": 1, "total": 1, "masked": 0,
                "truncated": False}

    def entity(self, kind, ident, admin=False):
        self.calls.append(("entity", kind, ident, admin))
        return {"kind": kind, "id": ident, "admin_seen": admin}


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


def test_http_context():
    print("[6] HTTP：目录 / 体检 / 回放 / 画像 / 容器日志 / 对象详情权限")
    fake = _FakeCtxMon()
    httpd = maibo_server.ThreadingDevHTTPServer(("127.0.0.1", 0),
                                                maibo_server.MaiboHandler)
    httpd.monitor = fake
    httpd.dev_mode = False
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
        st, body = _http(opener, port, "GET", "/api/catalog", headers=user_headers)
        check(st == 200 and body["projects"] == [] and ("catalog", False) in fake.calls,
              "GET /api/catalog 默认不带 df")
        st, body = _http(opener, port, "GET", "/api/catalog?df=1", headers=user_headers)
        check(st == 200 and ("catalog", True) in fake.calls, "GET /api/catalog?df=1 请求占用统计")
        st, body = _http(opener, port, "GET", "/api/catalog?df=true", headers=user_headers)
        check(st == 200 and fake.calls[-1] == ("catalog", True), "df=true 视为真")
        st, body = _http(opener, port, "GET", "/api/catalog?df=0", headers=user_headers)
        check(st == 200 and fake.calls[-1] == ("catalog", False), "df=0 视为假")

        st, body = _http(opener, port, "GET", "/api/healthcheck", headers=user_headers)
        check(st == 200 and body["label"] == "状态良好"
              and ("healthcheck",) in fake.calls, "GET /api/healthcheck 返回体检报告")

        st, body = _http(opener, port, "GET", "/api/replay", headers=user_headers)
        check(st == 200 and body["period"] == "24h"
              and ("replay", "24h") in fake.calls, "GET /api/replay 默认过去 24 小时")
        st, body = _http(opener, port, "GET", "/api/replay?period=24h", headers=user_headers)
        check(st == 200 and body["period"] == "24h", "GET /api/replay 支持 24h")
        st, body = _http(opener, port, "GET", "/api/replay?period=bad", headers=user_headers)
        check(st == 400 and "period" in body.get("error", ""), "非法 period 返回 400")
        st, body = _http(opener, port, "GET", "/api/replay?period=today", headers=user_headers)
        check(st == 400 and "period" in body.get("error", ""),
              "回放周期 ValueError 转 400")

        st, body = _http(opener, port, "GET", "/api/profile", headers=user_headers)
        check(st == 200 and body["enough"] is False
              and ("profile",) in fake.calls, "GET /api/profile 返回时段画像")

        # 容器日志：非管理员 403，管理员参数校验与 404 / 200
        st, body = _http(opener, port, "GET", "/api/container/logs?id=abc",
                         headers=user_headers)
        check(st == 403 and "管理员" in body.get("error", ""),
              "非管理员读取容器日志返回 403")
        check(not any(c[0] == "container_logs" for c in fake.calls),
              "非管理员请求不进入日志读取")
        st, body = _http(opener, port, "GET", "/api/container/logs",
                         headers=admin_headers)
        check(st == 400 and "无效的容器标识" in body.get("error", ""),
              "缺少容器标识返回 400")
        st, body = _http(opener, port, "GET", "/api/container/logs?id=../etc",
                         headers=admin_headers)
        check(st == 400 and "无效的容器标识" in body.get("error", ""),
              "非法容器标识返回 400")
        st, body = _http(opener, port, "GET", "/api/container/logs?id=abc&tail=abc",
                         headers=admin_headers)
        check(st == 400 and "tail 必须是数字" in body.get("error", ""),
              "非数字 tail 返回 400")
        st, body = _http(opener, port, "GET", "/api/container/logs?id=abc&tail=0",
                         headers=admin_headers)
        check(st == 400 and "1–300" in body.get("error", ""), "tail=0 返回 400")
        st, body = _http(opener, port, "GET", "/api/container/logs?id=abc&tail=301",
                         headers=admin_headers)
        check(st == 400 and "1–300" in body.get("error", ""), "tail=301 返回 400")
        st, body = _http(opener, port, "GET", "/api/container/logs?id=missing",
                         headers=admin_headers)
        check(st == 404 and "未找到该容器" in body.get("error", ""),
              "不存在的容器返回 404")
        st, body = _http(opener, port, "GET", "/api/container/logs?id=web1&tail=50",
                         headers=admin_headers)
        check(st == 200 and body["available"] is True and body["container"] == "web"
              and ("container_logs", "web1", 50) in fake.calls,
              "管理员可按需读取容器日志")
        st, body = _http(opener, port, "GET", "/api/container/logs?id=web1",
                         headers=admin_headers)
        check(st == 200 and fake.calls[-1] == ("container_logs", "web1", 100),
              "容器日志 tail 默认 100")

        # 对象详情：管理员标志透传
        st, body = _http(opener, port, "GET", "/api/entity/container/c1",
                         headers=admin_headers)
        check(st == 200 and body["admin_seen"] is True
              and ("entity", "container", "c1", True) in fake.calls,
              "管理员读取对象详情传 admin=True")
        st, body = _http(opener, port, "GET", "/api/entity/container/c1",
                         headers=user_headers)
        check(st == 200 and body["admin_seen"] is False
              and ("entity", "container", "c1", False) in fake.calls,
              "非管理员读取对象详情传 admin=False")
    finally:
        httpd.shutdown()
        httpd.server_close()
        th.join(timeout=2)


# ---------- [7] 前端静态断言 ----------

def _clean_readonly(text):
    return (text.replace("只读挂载", "")
            .replace("挂载为只读时单独标注", "")
            .replace("' · 只读'", ""))


def test_frontend_static():
    print("[7] 前端静态断言：体检 / 基线 / 目录 / 日志 / 别名关注 / 版本")
    js = JS_PATH.read_text(encoding="utf-8")
    html = HTML_PATH.read_text(encoding="utf-8")
    css = CSS_PATH.read_text(encoding="utf-8")
    manifest = MANIFEST_PATH.read_text(encoding="utf-8")

    for hid in ("healthBtn", "healthModal", "healthCopySummary", "healthClose",
                "baselinePanel", "baselineTabs", "boxTabCatalog", "boxCatalog"):
        check(('id="%s"' % hid) in html, "HTML 含 #%s" % hid)
    for gone in ("healthCanvas", "healthStage", "healthDownload", "healthCopyImg"):
        check(('id="%s"' % gone) not in html,
              "体检弹层不含 #%s（纯文字报告，无体检卡预览与图片导出）" % gone)
    for fn in ("drawHealthCard", "healthCanvasBlob"):
        check(("function %s(" % fn) not in js, "JS 不再包含 %s" % fn)
    check("var loading = !h || !!h.loading;" in js and "正在体检本机状态…" in js
          and "state.healthLoading ? ' · 更新中…'" in js,
          "体检弹层处理快照未就绪与刷新中状态")
    check('class="hm-note"' in html and "摘要不含主机名 / IP / 序列号" in html
          and 'id="healthCopySummary" disabled' in html
          and "? '正在体检…' : '—'" in js,
          "体检弹层底栏保留摘要隐私提示与复制摘要（未加载时禁用）")
    for frag in ('data-baseline="replay"', 'data-baseline="profile"',
                 'data-box="catalog"', 'data-boxpanel="catalog"',
                 'data-collect="process_history"'):
        check(frag in html, "HTML 含 %s" % frag)

    for fn in ("function dchartTsHtml(", "function containerLogsHtml(",
               "function loadContainerLogs(", "function loadCatalog(",
               "function renderCatalogPanel(", "function openHealthCheck(",
               "function renderBaseline(", "function loadReplay(",
               "function loadProfile(", "function openAliasDialog(",
               "function entityCurrentName(", "function toggleEntityWatch("):
        check(fn in js, "JS 含 %s" % fn)
    for frag in ("api('api/catalog?df=1'", "api('api/healthcheck'",
                 "api('api/replay?period=' + encodeURIComponent(period))",
                 "api('api/profile')",
                 "api('api/container/logs?id=' + encodeURIComponent(cid)",
                 "'24 小时进程历史'", "不可写（受限）",
                 "data-alias-edit", "data-watch-toggle", "data-container-logs",
                 "openAliasDialog(ap.kind, ap.id, entityCurrentName(ap.kind, ap.id))",
                 "data-health-go", "data-replay-period",
                 "process_history: '记录进程历史'"):
        check(frag in js, "JS 含 %s" % frag)

    for cls in (".healthmodal", ".hm-note", ".bas-hours", ".cat-sum", ".dlogs", ".denv",
                ".tag.is-watch"):
        check(cls in css, "CSS 含 %s" % cls)

    # 0.6.19 P1/P2：关注与别名集中管理、数量一致、命令面板、清理缓存与空态用词
    check('id="watchAliasBox"' in html and "function renderWatchAliasBox()" in js
          and "data-alias-clear" in js and "WATCH_KIND_LABELS" in js
          and "暂无关注对象与别名" in js and "进程按 PID 记录" in html
          and ".wal-row {" in css and ".wal-acts {" in css,
          "设置 → 通用提供关注与别名集中管理清单（可修改 / 清除别名与取消关注）")
    check("function renderAnswerLists(j, todo, todoWrap, todoEl, watchWrap, watchEl)" in js
          and "function renderAnswerBlind(j, blindEl)" in js
          and 'id="answerTodoCount"' in html and 'id="answerWatchCount"' in html
          and "ans-more-link" in js and 'data-answer-go="alerts"' in js
          and ".ans-more-link {" in css and ".hm-more {" in css,
          "系统结论待办 / 留意按真实总数显示并在截断时提示另有 N 项")
    check("function invalidateBaselineCaches(includeProfile)" in js
          and "invalidateBaselineCaches(false);" in js
          and "invalidateBaselineCaches(true);" in js,
          "清空告警 / 系统事件 / 历史采样后回看与时段规律缓存同步失效")
    check("hint: entCaps.length ? ('仅显示' + entCaps.join('、') + '，输入关键字可查找全部') : ''" in js
          and "group: '进程'" in js and "procItems.length > 8" in js
          and "act: 'settings', pane: 'rules'" in js
          and "act: 'settings', pane: 'notify'" in js
          and "act: 'settings', pane: 'collect'" in js
          and "act: 'settings', pane: 'data'" in js
          and "openSettings(it.pane || 'general');" in js
          and "g.hintEl.hidden = !!q || !has;" in js
          and "hintEl.className = 'pmore';" in js and ".pmore {" in css,
          "命令面板截断提示 / 设置分区直达 / 进程搜索")
    check("共 ' + services.length + ' 个，当前显示前 60 个。" in js
          and "当前没有正在运行的系统服务。" in js
          and "暂无容器。" in js
          and "未发现明显的容器配置问题。" in js
          and "emptyRow('没有正在运行的系统服务。')" not in js
          and ">没有容器。<" not in js and ">没有发现明显的容器配置问题。<" not in js,
          "目录页截断提示与空态用词统一")
    check('id="aboutTour"' not in html and 'id="readmeLink"' not in html
          and "var aboutTour" not in js
          and 'id="repoLink" href="https://github.com/Silas0x00/maibo"' in html
          and 'id="docsLink"' in html
          and 'id="firstRunTour"' in html and "var firstRunTour = byId('firstRunTour');" in js,
          "首启卡提供使用引导入口；关于页移除旧使用引导与 README 链接，新增项目开源地址")
    check(".baseline { order: 5; }" in css,
          "回看在概览 flex 排序中固定排最后（order: 5）")
    check("evs.slice(-5).reverse()" in js and "bas-narr" not in js,
          "历史回放只展示最近 5 条事件且不重复渲染 narrative")
    check('id="worth"' in html and "function renderWorth(ctx) {" in js
          and ".worth { order: 2; }" in css
          and "worth: alerts.worth || []" in js and "worth.slice(0, 4)" in js
          and "暂无值得关注的事件" in js and "esc(alertKindLabel(ev))" in js,
          "概览保留独立「值得关注」面板（硬件卡之后、此刻之前，读取 alerts.worth 最多 4 条）")
    check('id="answerAllBtn"' in html and "查看全部告警" in js
          and 'data-go="alerts"' in html,
          "答案层底部保留查看全部告警入口")
    check("if (it.disposition === 'watching') bits.push('长期关注');" in js
          and "if (it.snoozed || it.disposition === 'snoozed') bits.push('稍后提醒中');" in js,
          "答案层留意项显示长期关注 / 稍后提醒中标签")

    # 2026-12-31 概览与回看体验修复：整卡可点 / 温度卡补位 / 值得关注并入失败服务 / 侧栏 8 行 / 回看异步更新
    check('id="overview" data-cards="5"' in html
          and 'id="cpu" data-go="cpu"' in html and 'id="temp" data-go="sensors"' in html
          and 'data-go="gpu"' in html and 'data-go="npu"' in html
          and ".card[data-go] { cursor: pointer; }" in css
          and ".card[data-go]:hover .chev" in css
          and "function syncOverviewGrid()" in js and "syncOverviewGrid();" in js
          and '.grid[data-cards="5"] > .card.c-temp { grid-column: span 2; }' in css
          and '.grid[data-cards="7"] > .card.c-temp {' in css
          and '.grid[data-cards="7"] > .card.c-temp { grid-column: 1 / -1; }' in css
          and "c-temp:last-child:nth-child(3n+1)" not in css,
          "硬件卡整卡可点且无 NPU（6 张卡）时温度卡与其它卡同宽、不再独占一行留空位")
    check('id="baselineBar"' in html and 'id="baselinePeriods"' in html
          and 'id="baselineMetrics"' in html and 'id="baselineStatus"' in html
          and 'id="baselineRetry"' in html
          and "function syncBaselineControls()" in js
          and "function setReplayPeriod(period)" in js
          and "function setBaselineMetric(metric)" in js
          and "state.replayCache[period] = { res: res, at: at };" in js
          and "state.replay = null;" not in js[js.index("function setReplayPeriod(period)"):js.index("function setBaselineMetric(metric)")]
          and '<div class="rseg bas-periods" role="group" aria-label="回放时间段">' not in js
          and 'class="rseg bas-periods"' not in html and 'class="rseg bas-metrics"' not in html
          and 'class="lens-seg mini bas-periods" id="baselinePeriods"' in html
          and 'class="lens-seg mini bas-metrics" id="baselineMetrics"' in html
          and "正在读取…" in js and ".bas-body.is-updating" in css
          and "data-baseline-retry" in js,
          "回看时间段 / 指标控件常驻，切换与刷新异步就地更新（保留旧数据 + 缓存 + 状态条），不再整块清空重载")
    check("function worthServiceItems(ctx)" in js
          and "function worthServiceRowHtml(it)" in js
          and "worth.length < 4 && svcWorth.length" in js
          and 'data-answer-svc="' in js and '<span class="tag">系统服务</span>' in js
          and "source === 'service'" in js,
          "概览「值得关注」并入系统结论中的失败服务，消除与「N 项留意」的冲突")
    check("var top = items.slice(0, 10);" in js
          and ".sort(function (a, b) { return b.v - a.v; }).slice(0, 10);" in js
          and "var rows = items.slice(0, 10).map(function (it) {" in js
          and "var top = items.slice(0, 5);" not in js
          and ".slice(0, 8)" not in js,
          "随时间变化侧栏排行上限由 5 行提升到 10 行")

    # 0.6.21 概览 5 项修复：卡片图表底对齐 / 传感器翻译 / 存储空间明细 / 失败服务可忽略
    check("display: flex; flex-direction: column;" in css
          and ".card > .chart, .card > .tempband { margin-top: auto; }" in css
          and "renderOverviewStorage(st, ovUsed, ovAvail, ovTot);" in js
          and "function renderOverviewStorage(" in js
          and "segbar is-vol" in js and "lg volrow" in js
          and ".stackbar.is-vols {" in css and ".lg.volrow {" in css
          and "capacityClass(v.pct)" in js and ".vol-usage" in css,
          "概览硬件卡图表底边对齐，存储卡按数据存储空间展示分段容量条与每卷明细")
    check("it.display_label || sensFallbackName(it.label || it.id || '传感器', it.kind)" in js
          and "function sensFallbackName(" in js,
          "概览传感器排行使用中文 display_label 并保留旧快照兜底翻译")
    check('id="ignoredSvcBox"' in html and "function renderIgnoredSvcBox()" in js
          and "function toggleServiceIgnored(unit)" in js
          and "data-service-ignore" in js
          and "ignored_services" in js and "ignored_services: []" in js
          and "已忽略的失败服务" in html and "恢复显示" in js
          and ".row-ign {" in css and ".ans-item-ign {" in css,
          "失败服务可在值得关注 / 系统结论中忽略并在设置 → 通用恢复显示")

    # 0.4.0 概览重排：硬件图表置顶 + 标题旁「系统结论」按钮弹框 + 基线新卡片样式
    check('id="ovStatBtn"' in html and 'aria-controls="conclModal"' in html
          and 'id="conclModal"' in html and 'id="answerPanel"' in html,
          "HTML 提供「系统结论」按钮与弹框")
    page_ov = html.split('id="page-overview"', 1)[1].split('id="page-cpu"', 1)[0]
    check('id="ovHardwareTitle"' in page_ov and 'id="overview"' in page_ov
          and 'answerPanel' not in page_ov
          and page_ov.find('id="overview"') < page_ov.find('id="worth"')
          < page_ov.find('id="nowPanel"')
          < page_ov.find('id="trendPanel"') < page_ov.find('id="baselinePanel"'),
          "概览页以硬件图表卡开头，答案层不再位于概览页内，面板顺序为 硬件 → 值得关注 → 此刻 → 趋势 → 基线")
    modal_part = html.split('id="conclModal"', 1)[1].split('id="healthModal"', 1)[0]
    check('id="answerPanel"' in modal_part and 'id="answerAllBtn"' in modal_part
          and 'id="healthBtn"' in modal_part,
          "系统结论弹框承载答案层全部内容（结论 / 一键体检 / 查看全部告警）")
    check("function openConclModal(" in js and "function closeConclModal(" in js
          and "function updateStatusButton(" in js,
          "系统结论弹框打开 / 关闭 / 按钮状态更新函数存在")
    check("function updateStatusButton(j) {" in js
          and "if (txt) txt.textContent = label || '系统结论';" in js
          and "var tip = label ? ('系统结论：' + label) : '系统结论';" in js,
          "状态按钮直接使用 judgment.label 作为结论文案（不再放第二个铃铛与计数徽章）")
    check("if (state.conclOpen) closeConclModal();" in js
          and "if (statBtn) statBtn.hidden = (id !== 'overview');" in js,
          "系统结论弹框与其他浮层互斥且按钮仅在概览页显示")
    for cls in (".ovstat", ".pt-head", ".conclmodal", ".bas-chartcard"):
        check(cls in css, "CSS 含 %s" % cls)
    check('class="ovnotif"' not in html and 'id="recentModal"' not in html
          and 'id="bellBtn"' in html and 'id="notifPanel"' in html,
          "旧的「最近通知」胶囊（第二个铃铛）已移除，顶栏通知中心保留")
    check("function baselineTimelineHtml(" in js and "var BASELINE_METRICS" in js
          and "function baselineNowCard(" in js,
          "回看使用时间轴与平时规律")
    check("重新查看 9 步页内引导" in html
          and "页面导航与搜索、时间范围、指标卡与详情抽屉、系统结论与体检、回看" in html
          and "传感与硬盘温度、容器与服务、通知中心与外部通知、设置与开始使用" in html,
          "设置 → 使用引导说明按语义分三行且不带句末标点")

    check('id="aboutVersion">0.6.35<' in html, "关于版本显示 0.6.32")
    check("ctx.snap.version || '0.6.35'" in js, "JS 版本回退值为 0.6.32")
    check(any(line.strip() == "version                    = 0.6.35"
              for line in manifest.splitlines()), "manifest 版本为 0.6.32")
    check(any(line.startswith("changelog") and "0.6.35：" in line
              for line in manifest.splitlines()), "manifest changelog 以 0.6.32：开头")

    check("var COLLECT_LABELS = { sensors: '读取温度与风扇', containers: '读取容器与服务', history: '记录历史与聚合', wake_hdd: '允许唤醒休眠硬盘' };"
          in js, "COLLECT_LABELS 原有常量行保留并补充 wake_hdd 提示")
    check("var PAGES = ['overview', 'cpu', 'memory', 'storage', 'network', "
          "'gpu', 'npu', 'sensors', 'containers', 'alerts'];" in js,
          "PAGES 页面清单保持不变")
    check("is-more" not in js and "is-more" not in css,
          "新样式不使用 is-more 类名")
    check("只读" not in _clean_readonly(js) and "只读" not in _clean_readonly(html),
          "新增前端文案不含定位性的「只读」（仅保留只读挂载状态）")
    check(VERSION == "0.6.35", "后端 VERSION 为 0.6.32")


def main():
    test_config_v4()
    test_schema_v4()
    test_history_and_events()
    test_docker_client_context()
    test_engine_context()
    test_http_context()
    test_frontend_static()
    print("ALL PASS: %d checks" % PASS)


if __name__ == "__main__":
    main()
