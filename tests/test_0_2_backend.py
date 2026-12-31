#!/usr/bin/env python3
"""0.2.0 后端底座回归测试（不依赖真机、不写仓库文件）。

覆盖：
1. 规则提醒方式（主动提醒 / 仅记录 / 关闭）与提醒模式（安静 / 标准）
2. 配置升级：config_version / alert_profile、旧配置兼容
3. 仅记录策略：不增 pending、不进铃铛 / 值得关注 / 通知 / 最近恢复，记录冷却 6 小时
4. 系统事件表：告警钩子、保留上限、清理、datastats 登记
5. 意外重启与阵列状态变化事件
6. 答案层 judgment：与 pending_count 同源、盲区、待办、留意、依据
7. CSV 导出：告警筛选导出、历史聚合导出、BOM、公式注入防护、行数上限
8. 新 HTTP 路由：/api/events、/api/alerts/export、/api/history/export、/api/data/clear events
9. Docker 诊断字段白名单与容器网络速率
10. 只读挂载与 failed 服务读取

运行：python3 tests/test_0_2_backend.py
"""
import json
import os
import sys
import tempfile
import threading
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "package" / "app"))

from maibo.alerts import AlertEngine, COOLDOWN, RECORD_COOLDOWN  # noqa: E402
from maibo.collectors import CoreCollector  # noqa: E402
from maibo.config import (CONFIG_VERSION, Paths, SettingsStore,  # noqa: E402
                          sanitize_settings)
from maibo.docker_client import (_container_item, _extract_inspect,  # noqa: E402
                                 DockerPoller)
from maibo.engine import Monitor  # noqa: E402
from maibo.events import MAX_EVENTS, SystemEvents  # noqa: E402
from maibo.exports import (export_alerts_csv, export_history_csv,  # noqa: E402
                           safe_cell, tz_label)
from maibo.rules import (ALERT_PROFILES, RECORD_DEFAULT_RULES,  # noqa: E402
                         effective_rules, sanitize_overrides)
import server as maibo_server  # noqa: E402

PASS = 0
PREFIX = "/app/com-silasspace-maibo"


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


def _monitor(tmp):
    paths = Paths(etcdir=os.path.join(tmp, "etc"),
                  vardir=os.path.join(tmp, "var"),
                  tmpdir=os.path.join(tmp, "tmp"))
    store = SettingsStore(paths.settings_path)
    return Monitor(paths, store)


def _http_json(opener, port, method, path, body=None, headers=None):
    url = "http://127.0.0.1:%d%s" % (port, path)
    data = None
    hdrs = dict(headers or {})
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        hdrs.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
    try:
        with opener.open(req, timeout=5) as resp:
            return resp.status, dict(resp.headers), resp.read()
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read()


def _http(opener, port, method, path, body=None, headers=None):
    st, _hdrs, raw = _http_json(opener, port, method, path, body=body, headers=headers)
    try:
        return st, json.loads(raw.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return st, raw


# ---------- [1] 规则提醒方式与提醒模式 ----------

def test_rules_modes_and_config():
    print("[1] 规则提醒方式与提醒模式")
    quiet = {r["id"]: r for r in effective_rules({}, "quiet")}
    std = {r["id"]: r for r in effective_rules({}, "standard")}
    check(all(quiet[rid]["mode"] == "record" and quiet[rid]["enabled"]
              for rid in RECORD_DEFAULT_RULES),
          "安静档下网络流量 / 磁盘写入默认仅记录")
    check(quiet["temp_high"]["mode"] == "call" and quiet["array_degraded"]["mode"] == "call",
          "安静档下其它规则默认主动提醒")
    check(all(r["mode"] == "call" for r in std.values()),
          "标准档下全部规则默认主动提醒")
    check(quiet["temp_high"]["mode_label"] == "主动提醒"
          and {f["key"] for f in quiet["temp_high"]["fields"]} >= {"enabled", "mode", "severity"}
          and quiet["temp_high"]["defaults"]["mode"] == "call",
          "规则输出提醒方式与模式字段 / 默认值")
    check(quiet["net_io"]["defaults"]["mode"] == "record",
          "安静档规则默认值随档位变化")

    over = {r["id"]: r for r in effective_rules({"disk_write": {"mode": "call"}}, "quiet")}
    check(over["disk_write"]["mode"] == "call" and over["disk_write"]["enabled"],
          "覆盖 mode=call 可退出默认仅记录")
    over2 = {r["id"]: r for r in effective_rules({"temp_high": {"mode": "off"}}, "quiet")}
    check(over2["temp_high"]["mode"] == "off" and not over2["temp_high"]["enabled"],
          "mode=off 与 enabled=False 等价")
    over3 = {r["id"]: r for r in effective_rules({"mem_low": {"enabled": False}}, "quiet")}
    check(over3["mem_low"]["mode"] == "off" and not over3["mem_low"]["enabled"],
          "旧 enabled=False 覆盖归一为停用")
    over4 = {r["id"]: r for r in effective_rules(
        {"net_io": {"enabled": False, "mode": "call"}}, "quiet")}
    check(over4["net_io"]["mode"] == "off" or not over4["net_io"]["enabled"],
          "enabled=False 与 mode 冲突时保持关闭")
    over5 = {r["id"]: r for r in effective_rules({"net_io": {"mode": "record"}}, "standard")}
    check(over5["net_io"]["mode"] == "record", "标准档下可单独把规则改为仅记录")
    check(sanitize_overrides({"net_io": {"mode": "record"}}) == {"net_io": {"mode": "record"}},
          "覆盖值校验接受 mode=record")
    expect_value_error(lambda: sanitize_overrides({"net_io": {"mode": "loud"}}),
                       "非法提醒方式报错")
    try:
        sanitize_overrides({"net_io": {"mode": "loud"}})
    except ValueError as exc:
        check("主动提醒" in str(exc) and "仅记录" in str(exc) and "停用" in str(exc),
              "提醒方式枚举错误文案使用中文标签")
    check(ALERT_PROFILES == ("quiet", "standard"), "提醒模式只有安静 / 标准")

    # 配置升级
    defaults = sanitize_settings({})
    check(defaults.get("config_version") == CONFIG_VERSION == 4
          and defaults.get("alert_profile") == "quiet"
          and defaults.get("version") == 1,
          "默认设置含 config_version=4 与 alert_profile=quiet")
    check(sanitize_settings({"alert_profile": "standard"})["alert_profile"] == "standard",
          "可设置标准档")
    expect_value_error(lambda: sanitize_settings({"alert_profile": "loud"}),
                       "非法提醒模式报错")
    try:
        sanitize_settings({"alert_profile": "loud"})
    except ValueError as exc:
        check("安静" in str(exc) and "标准" in str(exc), "提醒模式错误文案为中文")
    with tempfile.TemporaryDirectory(prefix="maibo-0.2-cfg-") as tmp:
        etc = os.path.join(tmp, "etc")
        os.makedirs(etc)
        with open(os.path.join(etc, "config.json"), "w", encoding="utf-8") as f:
            json.dump({"version": 1, "refresh_interval": 5,
                       "collect": {"sensors": True},
                       "rule_overrides": {"temp_high": {"threshold": 85}}}, f)
        store = SettingsStore(os.path.join(etc, "config.json"))
        loaded = store.load()
        check(loaded.get("refresh_interval") == 5
              and loaded.get("config_version") == 4
              and loaded.get("alert_profile") == "quiet"
              and loaded.get("rule_overrides", {}).get("temp_high", {}).get("threshold") == 85,
              "0.1.35 旧配置升级保留原值并补齐 0.2.0 / 0.3.0 / 0.4.0 字段")
        expect_value_error(lambda: sanitize_settings({"bogus": 1}), "未知设置项仍然拒绝")


# ---------- [2] 仅记录策略与系统事件钩子 ----------

def test_record_only_and_events():
    print("[2] 仅记录策略、记录冷却与系统事件钩子")
    with tempfile.TemporaryDirectory(prefix="maibo-0.2-rec-") as tmp:
        db = os.path.join(tmp, "a.db")
        ev = SystemEvents(db)
        eng = AlertEngine(db, on_event=ev.record_alert, profile="quiet")
        base = 1798000000
        # 10 条仅记录事件（不同对象，绕过同类冷却）
        for i in range(10):
            eng._insert_event(
                "disk_write", "磁盘写入量突增", "磁盘", "", "window", 6.0 + i * 0.1,
                "GB", 5, base + i * 10, "detail", now=base + i * 10, record_only=True)
        s = eng.summary(days=365, now=base + 100)
        check(s["pending_count"] == 0, "10 条仅记录事件后 pending_count 仍为 0")
        check(s["unread_count"] == 0, "仅记录事件不进未读铃铛")
        check(s["attention"] == [] and s["worth"] == [], "仅记录事件不进值得关注 / 待处理")
        check(s["recently_recovered"] == [], "仅记录事件不进最近恢复")
        notif = eng.notifications()
        check(notif["total"] == 0 and notif["items"] == [], "仅记录事件不进通知中心")
        check(len(s["events"]) >= 10 and all(e["record_only"] for e in s["events"][:10]),
              "仅记录事件仍保留在告警记录列表（带 record_only 标记）")
        check(ev.count() == 0, "仅记录事件不写系统事件表")
        check(eng.get_event(s["events"][0]["id"], now=base + 100)["record_only"] is True,
              "事件详情带 record_only 字段")

        # 正常事件：进 pending、写 alert_trigger；恢复写 alert_recover
        eid = eng._insert_event(
            "temp_high", "温度超过 90°C · CPU 封装", "CPU 封装", "温度", "temp", 93.0,
            "°C", 90, base + 200, "CPU 封装 当前 93.0°C", now=base + 200)
        s2 = eng.summary(days=365, now=base + 210)
        check(s2["pending_count"] == 1 and len(s2["attention"]) == 1,
              "正常事件进入需要处理")
        check(ev.count() == 1 and ev.recent(1, now=base + 210)[0]["type"] == "alert_trigger",
              "告警触发写入系统事件")
        eng._resolve_event({"id": eid, "peak": 93.0, "detail": "resolved"},
                           base + 300)
        types = [e["type"] for e in ev.query(limit=5)["events"]]
        check(types[:2] == ["alert_recover", "alert_trigger"],
              "告警恢复追加 alert_recover 事件")

        # 旧库补列后事件仍按非仅记录处理（兼容路径）
        old = eng._insert_event(
            "mem_low", "可用内存低于 5%", "内存", "内存", "mem", 3.0, "%", 5,
            base + 400, "detail", now=base + 400, record_only=True)
        eng._resolve_event({"id": old, "peak": 3.0, "detail": "x"}, base + 500)
        check(len([e for e in ev.query(limit=10)["events"]
                   if e["type"] == "alert_recover"]) == 1,
              "仅记录事件恢复不写恢复事件")

        # 窗口规则：安静档默认仅记录 → 不增 pending；切标准档 → 主动提醒
        eng._eval_window_rule("disk_write", True, 6.0, "磁盘写入量突增", "磁盘",
                              "detail", base + 1000)
        check(eng.summary(days=365, now=base + 1010)["pending_count"] == 0,
              "安静档窗口规则默认仅记录（_eval_window_rule 不产生 pending）")
        eng._eval_window_rule("disk_write", False, 0, "磁盘写入量突增", "磁盘",
                              "detail", base + 1060)
        eng.set_rules({}, "standard")
        eng._eval_window_rule("net_io", True, 2.0, "网络流量突增", "网络",
                              "detail", base + 1100)
        check(eng.summary(days=365, now=base + 1110)["pending_count"] == 1,
              "标准档窗口规则默认主动提醒")
        check(RECORD_COOLDOWN == 6 * 3600 and COOLDOWN == 3600,
              "仅记录记录冷却 6 小时，普通冷却保持 1 小时")

        # 记录冷却：6 小时内同规则不重复记录（普通冷却 1 小时就会重复）
        with tempfile.TemporaryDirectory(prefix="maibo-0.2-cd-") as tmp2:
            eng2 = AlertEngine(os.path.join(tmp2, "c.db"), profile="quiet")
            t0 = 1798000000
            eng2._eval_window_rule("net_io", True, 2.0, "网络流量突增", "网络", "d", t0)
            eng2._eval_window_rule("net_io", False, 0, "网络流量突增", "网络", "d", t0 + 60)
            eng2._eval_window_rule("net_io", True, 2.0, "网络流量突增", "网络", "d", t0 + 3601)
            check(eng2.notifications()["total"] == 0, "仅记录不产生通知")
            total_after_one_hour = eng2.summary(days=30, now=t0 + 3700)["filtered_total"]
            eng2._eval_window_rule("net_io", False, 0, "网络流量突增", "网络", "d", t0 + 3700)
            eng2._eval_window_rule("net_io", True, 2.0, "网络流量突增", "网络", "d", t0 + RECORD_COOLDOWN + 120)
            total_after_six = eng2.summary(days=30, now=t0 + RECORD_COOLDOWN + 200)["filtered_total"]
            check(total_after_one_hour == 1 and total_after_six == 2,
                  "仅记录同一规则在 1 小时后仍被 6 小时记录冷却拦住，6 小时后才再记一条")
            eng2.close()
        eng.close()
        ev.close()


# ---------- [3] 系统事件表保留 / 清理 / datastats ----------

def test_events_table_and_datastats():
    print("[3] 系统事件表保留上限、清理与数据占用登记")
    with tempfile.TemporaryDirectory(prefix="maibo-0.2-ev-") as tmp:
        db = os.path.join(tmp, "e.db")
        ev = SystemEvents(db)
        now = 1798000000
        try:
            ev.add("bogus", "x", now=now)
            raise AssertionError("未知事件类型应报错")
        except ValueError:
            check(True, "未知系统事件类型被拒绝")
        old_id = ev.add("reboot", "系统已重启", detail="d", now=now - 366 * 86400)
        check(old_id is not None, "写入旧事件")
        # 构造超过上限的事件
        for i in range(MAX_EVENTS + 5):
            ev.add("reboot", "重启 #%d" % i, now=now + i + 1)
        total = ev.count()
        check(total == MAX_EVENTS, "系统事件最多保留 1000 条")
        check(ev.add("reboot", "latest", now=now + 10000) and ev.count() == MAX_EVENTS,
              "超过上限继续滚动保留最新")
        q = ev.query(limit=3)
        check(len(q["events"]) == 3 and q["events"][0]["title"] == "latest"
              and q["events"][0]["type_label"] == "系统重启",
              "事件按时间倒序返回并带中文类型标签")
        rec = ev.recent(2, now=now + 10060)
        check(rec[0]["ago_seconds"] == 60, "recent 带相对秒数")
        # 清理
        ev.add("alert_trigger", "a", source_id="1", now=now + 20000)
        ev.add("array_sync_start", "b", now=now + 20001)
        cleared = ev.clear_alerts()
        check(cleared == 1 and ev.count() == MAX_EVENTS - 1,
              "clear_alerts 只删告警来源事件")
        res = ev.clear_all()
        check(res["scope"] == "events" and res["events"] > 0 and res["vacuum"] is True
              and ev.count() == 0, "clear_all 清空系统事件")
        ev.close()

        # datastats 登记
        from maibo.datastats import GROUPS, TABLE_SPECS, build_data_stats
        specs = {t["key"]: t for t in TABLE_SPECS}
        check("system_events" in specs and specs["system_events"]["group"] == "events"
              and specs["system_events"]["clear"] == "events"
              and any(g["key"] == "events" for g in GROUPS),
              "datastats 登记系统事件表与清理范围")
        check(specs["alert_snoozes"]["label"] == "稍后提醒"
              and specs["samples"]["clear"] == "history",
              "既有表清单字段保持并补齐清理范围")
        stats = build_data_stats(db, os.path.join(tmp, "app.log"), now=now)
        eg = [g for g in stats["groups"] if g["key"] == "events"][0]
        check(eg["tables"][0]["key"] == "system_events" and eg["rows"] == 0,
              "数据占用统计返回系统事件分组")


# ---------- [4] 引擎：意外重启与阵列状态变化 ----------

def test_engine_system_state():
    print("[4] 引擎：意外重启 / 阵列状态变化 / 清空范围")
    with tempfile.TemporaryDirectory(prefix="maibo-0.2-mon-") as tmp:
        mon = _monitor(tmp)
        now = 1798000000
        sample = {"host": {"boot_time": 1000, "uptime": 5000}}
        mon._check_boot(sample, now)
        check(mon.events.count() == 0, "首次观测开机时间只记基准，不产生重启事件")
        check(mon.history.get_meta("last_boot_time") == "1000", "开机基准写入元数据")
        mon._check_boot({"host": {"boot_time": 1000, "uptime": 5010}}, now + 10)
        check(mon.events.count() == 0, "开机时间未变不误报重启")
        mon._check_boot({"host": {"boot_time": 900, "uptime": 100}}, now + 20)
        check(mon.events.count() == 0, "开机时间回退（时钟调整）只更新基准不误报")
        mon._check_boot({"host": {"boot_time": 2000, "uptime": 120}}, now + 120)
        evs = mon.events.query(limit=5)["events"]
        check(len(evs) == 1 and evs[0]["type"] == "reboot"
              and "已重启" in evs[0]["title"] and "2 分钟" in evs[0]["detail"],
              "开机时间前移产生系统重启事件并附已运行时长")

        # 阵列状态
        def arr(degraded=False, action=None):
            return {"storage": {"arrays": [{
                "name": "md0", "raid_label": "RAID 5", "level": "raid5",
                "degraded": degraded, "sync": {"action": action}}]}}
        mon._check_arrays(arr(), now + 200)
        check(mon.events.count() == 1, "首次观测阵列状态只建基准")
        mon._check_arrays(arr(degraded=True), now + 210)
        mon._check_arrays(arr(degraded=True, action="resync"), now + 220)
        mon._check_arrays(arr(degraded=True), now + 230)
        mon._check_arrays(arr(degraded=False), now + 240)
        types = [e["type"] for e in mon.events.query(limit=10)["events"]]
        check(types[:4] == ["array_recovered", "array_sync_done", "array_sync_start",
                            "array_degraded"],
              "阵列降级 / 开始同步 / 完成同步 / 恢复依次写入系统事件")
        check(mon.events.recent(1, now=now + 250)[0]["type"] == "array_recovered",
              "事件表最新一条为阵列恢复")

        # 清空范围
        mon.events.add("alert_trigger", "触发器", source_id="1", now=now + 300)
        mon.clear_data("alerts")
        left = [e for e in mon.events.query(limit=20)["events"]
                if e["type"].startswith("alert_")]
        check(left == [], "清空告警记录同步删除告警来源系统事件")
        res = mon.clear_data("events")
        check(res["scope"] == "events" and mon.events.count() == 0, "可单独清空系统事件")
        try:
            mon.clear_data("bogus")
            raise AssertionError("非法清理范围应报错")
        except ValueError:
            check(True, "非法清理范围报错")
        mon.stop()


# ---------- [5] 答案层 judgment ----------

def test_judgment():
    print("[5] 答案层 judgment：同源计数 / 盲区 / 待办 / 留意")
    with tempfile.TemporaryDirectory(prefix="maibo-0.2-jd-") as tmp:
        mon = _monitor(tmp)
        now = 1798000000
        base_sample = {
            "ts": now, "host": {"boot_time": now - 3600, "uptime": 3600, "cpu_model": "CPU"},
            "cpu": {"pct": 3.0}, "memory": {"pct": 20.0},
            "storage": {"volumes": [], "disks": [], "arrays": [],
                        "smart": {"available": False, "reason": "需要系统权限"}},
            "network": {"interfaces": []}, "sensors": {"count": 0, "items": [], "fans": []},
            "gpu": {"available": False}, "npu": {"available": False}, "processes": {"total": 0},
        }
        docker_off = {"available": False, "disabled": True, "items": [],
                      "running": 0, "stopped": 0, "total": 0}
        # 无告警：ok 级别，但因 SMART 等盲区不写「一切正常」
        with mon._lock:
            mon._services = None
            mon._services_error = "系统服务列表不可用或无权查询"
            mon._failed_units = []
        settings = {"collect": {}, "alert_profile": "quiet"}
        sn = mon._build_snapshot(base_sample, docker_off, settings, now)
        j = sn["judgment"]
        check(j["level"] == "ok" and j["label"] == "暂无异常"
              and j["pending_count"] == 0,
              "无告警且有盲区时级别为正常但标签写「暂无异常」")
        bkeys = [b["key"] for b in j["blind_spots"]]
        check("smart" in bkeys, "SMART 读不到进入盲区")
        check("gpu" not in bkeys and "npu" not in bkeys and "wifi" not in bkeys,
              "盲区不直接列 capabilities 全量（不含 GPU / NPU / Wi-Fi 未检测到）")
        check(all(b["key"] != "ups" and b["key"] != "bluetooth" for b in j["blind_spots"]),
              "固定边界不进入盲区列表")
        check(sn["alerts"]["pending_count"] == j["pending_count"],
              "snapshot 的 pending_count 与 judgment 同源")

        # 一条待处理告警 → action 级别，todo 带主动作
        eid = mon.alerts._insert_event(
            "temp_high", "温度超过 90°C · CPU 封装", "CPU 封装", "温度", "temp", 93.0,
            "°C", 90, now - 600, "CPU 封装 当前 93.0°C", now=now - 590)
        mon._alerts_cache = None
        mon._alerts_ts = 0
        sn2 = mon._build_snapshot(base_sample, docker_off, settings, now)
        j2 = sn2["judgment"]
        check(j2["level"] == "action" and j2["label"] == "1 项需要处理"
              and j2["pending_count"] == 1 == sn2["alerts"]["pending_count"],
              "有告警时级别为需要处理且计数与铃铛同源")
        check(j2["todo"] and j2["todo"][0]["id"] == eid
              and j2["todo"][0]["action_label"] == "查看 CPU 温度"
              and j2["todo"][0]["page"] == "cpu",
              "需要你做什么第一条与告警对应并带落点")
        check(len(j2["reasons"]) >= 1 and j2["reasons"][0]["threshold"] == 90
              and j2["reasons"][0]["unit"] == "°C",
              "依据包含阈值 / 单位 / 对象")
        check(all(not (e["type"] == "alert_trigger" and str(e.get("source_id")) == str(eid))
                  for e in j2["recent_changes"])
              and len(j2["todo"]) <= 3 and j2["pending_count"] == 1
              and j2["watch_count"] == len(j2["watch"]),
              "待办最多 3 条且计数为真实总数，待办中的告警触发不再重复进最近变化")
        mon.events.add("reboot", "系统已重启", detail="测试", level="info", now=now - 60)
        mon._events_ts = 0
        mon._events_cache = None
        j2b = mon._build_snapshot(base_sample, docker_off, settings, now)["judgment"]
        check(any(e["type"] == "reboot" for e in j2b["recent_changes"])
              and len(j2b["recent_changes"]) <= 5,
              "最近变化保留非告警系统事件且不超过 5 条")

        # 已处理 → 不算需要处理也不重复提醒
        mon.alerts.set_event_state(eid, "handled", user="dev", now=now)
        mon._alerts_cache = None
        mon._alerts_ts = 0
        sn3 = mon._build_snapshot(base_sample, docker_off, settings, now)
        check(sn3["judgment"]["pending_count"] == 0
              and sn3["judgment"]["level"] == "ok",
              "已处理告警不再计入需要处理")

        # 长期关注 → 留意级别
        eid2 = mon.alerts._insert_event(
            "storage_cap", "存储空间容量警告 · 存储空间 1", "存储空间 1", "存储", "storage",
            86.0, "%", 85, now - 30, "已用 86%", now=now - 25)
        mon.alerts.set_event_state(eid2, "watching", user="dev", now=now)
        mon._alerts_cache = None
        mon._alerts_ts = 0
        j4 = mon._build_snapshot(base_sample, docker_off, settings, now)["judgment"]
        check(j4["level"] == "notice" and j4["label"] == "1 项留意"
              and j4["watch_count"] >= 1 and j4["todo"] == [],
              "长期关注告警归为留意且不阻塞首屏")

        # failed 服务进入留意；待办只放待处理告警，数量与列表一致
        mon._failed_units = [{"unit": "demo.service", "name": "demo", "desc": "Demo"}]
        j5 = mon._build_snapshot(base_sample, docker_off, settings, now)["judgment"]
        check(any(t["source"] == "service" and t["id"] == "demo.service" for t in j5["watch"])
              and all(t["source"] != "service" for t in j5["todo"])
              and j5["watch_count"] == len(j5["watch"]),
              "systemd 失败服务进入留意且数量与列表一致")
        sn5b = mon._build_snapshot(base_sample, docker_off,
                                   dict(settings, ignored_services=["demo.service"]), now)
        j5b = sn5b["judgment"]
        check(all(t.get("id") != "demo.service" for t in j5b["watch"])
              and j5b["watch_count"] == j5["watch_count"] - 1
              and sn5b["services"]["failed_count"] == 1
              and any(u.get("unit") == "demo.service" for u in sn5b["services"]["failed_items"]),
              "已忽略的失败服务不进入结论留意，服务真实失败状态仍保留")

        # 留意超过 5 条：列表截断为 5 条，watch_count 仍为真实总数（前端补「另有 N 项」）
        for i in range(4):
            wid = mon.alerts._insert_event(
                "temp_high", "温度超过 90°C · 节点 %d" % i, "节点 %d" % i, "温度", "temp",
                93.0, "°C", 90, now - 100 - i, "详情", now=now - 90 - i)
            mon.alerts.set_event_state(wid, "watching", user="dev", now=now)
        mon._alerts_cache = None
        mon._alerts_ts = 0
        j6 = mon._build_snapshot(base_sample, docker_off, settings, now)["judgment"]
        check(j6["watch_count"] == 6 and len(j6["watch"]) == 5
              and j6["label"] == "6 项留意" and j6["level"] == "notice",
              "留意超过 5 条时 watch_count 保留真实总数、列表截断为 5 条")
        mon.events.clear_all()
        mon.alerts.clear_all()
        mon.stop()


# ---------- [6] CSV 导出 ----------

def test_exports():
    print("[6] CSV 导出：BOM / 公式注入 / 元数据 / 截断")
    check(safe_cell("=1+1") == "'=1+1" and safe_cell("+1") == "'+1"
          and safe_cell("-x") == "'-x" and safe_cell("@x") == "'@x"
          and safe_cell("\tx") == "'\tx" and safe_cell("\rx") == "'\rx",
          "文本单元格以公式前缀开头时加单引号")
    check(safe_cell(-5) == -5 and safe_cell(12.5) == 12.5 and safe_cell(None) == "",
          "负数数字保持数字，不当作公式")
    check(tz_label().startswith("UTC") and len(tz_label()) == 9, "时区标签形如 UTC+08:00")
    ev = {
        "id": 7, "rule": "temp_high", "title": "温度超过 90°C · CPU 封装",
        "subject": "=CMD()", "severity": "severe", "severity_label": "严重",
        "disposition": "pending", "record_only": False, "peak": 93.0, "threshold": 90,
        "unit": "°C", "started_at": 1798000000, "ended_at": None,
        "duration_seconds": 300, "detail": "当前 93.0°C",
    }
    body = export_alerts_csv([ev], "近 30 天 · 仅看主动提醒", now=1798000300)
    check(body[:3] == b"\xef\xbb\xbf", "CSV 以 UTF-8 BOM 开头")
    text = body.decode("utf-8-sig")
    lines = text.splitlines()
    check(lines[0].startswith("# 脉搏 Maibo 告警记录导出")
          and "范围：近 30 天 · 仅看主动提醒" in lines[0]
          and "条数：1" in lines[0] and "UTC" in lines[0],
          "首行元数据写明范围 / 条数 / 时区")
    check("开始时间（UTC" in lines[1] and "峰值" in lines[1] and "单位" in lines[1],
          "表头包含时区与单位列")
    check("'=CMD()" in lines[2] and "严重" in lines[2] and "待处理" in lines[2],
          "告警行防公式注入并带中文枚举")
    trunc = export_alerts_csv([ev], "近 30 天", now=1798000300, truncated=True, limit=5000)
    check("已达上限，仅导出前 5000 条" in trunc.decode("utf-8-sig"), "截断时元数据注明上限")
    hist = export_history_csv(
        [{"ts": 1798000000, "cpu_avg": 12.345, "mem_avg": 40.0, "rx_bytes": 1000,
          "sample_count": 60}], "minute", "1 分钟聚合 · 保留近 30 天", now=1798000300)
    htext = hist.decode("utf-8-sig")
    check(hist[:3] == b"\xef\xbb\xbf" and "CPU 使用率均值（%）" in htext
          and "12.35" in htext and "1 分钟聚合" in htext,
          "历史聚合 CSV 带 BOM、列头单位与批次信息")


# ---------- [7] Docker 诊断与网络速率 / 只读挂载 ----------

def test_docker_and_collector_details():
    print("[7] Docker 诊断字段与容器网络速率 / 只读挂载")
    info = _extract_inspect({
        "RestartCount": 3, "State": {"OOMKilled": True, "ExitCode": 137,
                                     "StartedAt": "2026-12-26T00:00:00Z",
                                     "Health": {"Status": "unhealthy"}},
        "HostConfig": {"RestartPolicy": {"Name": "always", "MaximumRetryCount": 0}},
        "Config": {"Env": ["SECRET=abc"], "Cmd": ["sh"]},
    })
    check(info["restart_count"] == 3 and info["oom_killed"] is True
          and info["exit_code"] == 137 and info["health"] == "unhealthy"
          and info["restart_policy"] == "always" and info["started_at"].startswith("2026"),
          "inspect 白名单提取重启 / OOM / 退出码 / 健康 / 启动时间 / 重启策略")
    check("Env" not in json.dumps(info) and "SECRET" not in json.dumps(info),
          "inspect 不提取环境变量 / 命令行等敏感字段")
    item = _container_item({"Id": "a" * 64, "Names": ["/immich"], "State": "running",
                            "Image": "immich:latest"}, None)
    check(all(k in item for k in ("net_rx_mbps", "net_tx_mbps", "restart_count",
                                  "oom_killed", "exit_code", "health", "started_at",
                                  "restart_policy")),
          "容器条目补齐网络速率与诊断字段（默认 None）")

    class _Stub:
        def __init__(self):
            self.rx, self.tx = 1_000_000, 2_000_000

        def containers(self):
            return [{"Id": "a" * 64, "Names": ["/immich"], "State": "running",
                     "Image": "immich:latest"}]

        def stats(self, cid):
            return {"networks": {"eth0": {"rx_bytes": self.rx, "tx_bytes": self.tx}},
                    "cpu_stats": {}, "precpu_stats": {}, "memory_stats": {}, "pids_stats": {}}

        def inspect(self, cid):
            return {"RestartCount": 2,
                    "State": {"OOMKilled": False, "ExitCode": 0,
                              "StartedAt": "2026-12-26T00:00:00Z",
                              "Health": {"Status": "healthy"}},
                    "HostConfig": {"RestartPolicy": {"Name": "unless-stopped"}}}

    stub = _Stub()
    poller = DockerPoller(stub, interval=5.0)
    poller.poll_once(now=1000.0)
    it = poller.snapshot()["items"][0]
    check(it["restart_count"] == 2 and it["health"] == "healthy"
          and it["restart_policy"] == "unless-stopped",
          "轮询结果合入 inspect 诊断字段")
    check(it["net_rx_mbps"] is None and it["net_tx_mbps"] is None,
          "首次采样容器网络速率不伪造 0")
    stub.rx, stub.tx = 11_000_000, 12_000_000
    poller.poll_once(now=1005.0)
    it = poller.snapshot()["items"][0]
    check(it["net_rx_mbps"] == 2.0 and it["net_tx_mbps"] == 2.0,
          "相邻两次累计字节差计算容器网络速率")
    stub.rx, stub.tx = 10_000_000, 11_000_000
    poller.poll_once(now=1010.0)
    it = poller.snapshot()["items"][0]
    check(it["net_rx_mbps"] == 0.0 and it["net_tx_mbps"] == 0.0,
          "计数器回退按 0 处理不出现负速率")

    # 只读挂载解析
    with tempfile.TemporaryDirectory(prefix="maibo-0.2-mnt-") as tmp:
        proc = Path(tmp) / "proc"
        proc.mkdir()
        (proc / "mounts").write_text(
            "/dev/md0 /vol1 ext4 rw,relatime 0 0\n"
            "/dev/sdb1 /vol2 btrfs ro,relatime 0 0\n"
            "tmpfs /vol3 tmpfs rw 0 0\n", encoding="utf-8")
        paths = Paths(etcdir=os.path.join(tmp, "etc"), vardir=os.path.join(tmp, "var"),
                      tmpdir=os.path.join(tmp, "tmp"), proc_root=str(proc))
        col = CoreCollector(paths)
        mounts = {(m["mount"]): m for m in col._parse_mounts()}
        check(mounts.get("/vol1", {}).get("readonly") is False
              and mounts.get("/vol2", {}).get("readonly") is True
              and "/vol3" not in mounts,
              "挂载解析识别只读（ro）并过滤 tmpfs 存储空间")


# ---------- [8] HTTP 新路由 ----------

def test_http_routes():
    print("[8] HTTP：事件 / 导出 / 设置档位 / 清理范围 / 权限")
    with tempfile.TemporaryDirectory(prefix="maibo-0.2-http-") as tmp:
        mon = _monitor(tmp)
        now = 1798000000
        id_call = mon.alerts._insert_event(
            "temp_high", "温度超过 90°C · CPU 封装", "CPU 封装", "温度", "temp", 93.0,
            "°C", 90, now - 100, "detail", now=now - 90)
        id_rec = mon.alerts._insert_event(
            "disk_write", "磁盘写入量突增", "磁盘", "", "window", 6.0, "GB", 5,
            now - 80, "detail", now=now - 70, record_only=True)
        mon.events.add("reboot", "系统已重启", detail="d", now=now - 50)
        sample = {
            "ts": now, "host": {"boot_time": now - 60, "uptime": 60},
            "cpu": {}, "memory": {},
            "storage": {"volumes": [], "disks": [], "arrays": [],
                        "smart": {"available": True, "disks": {}}},
            "network": {"interfaces": []},
            "sensors": {"count": 1, "items": [{"label": "x"}], "fans": [{"rpm": 1200}]},
            "gpu": {"available": False}, "npu": {"available": False}, "processes": {},
        }
        with mon._lock:
            mon._services = []
            mon._failed_units = []
        mon._snapshot = mon._build_snapshot(
            sample, {"available": False, "disabled": True, "items": []},
            {"collect": {}}, now)
        with mon.history._conn:
            mon.history._conn.execute(
                "INSERT OR REPLACE INTO minutes(ts, cpu_avg, mem_avg, rx_bytes) "
                "VALUES (?,?,?,?)", (now - 60, 12.5, 40.0, 123456))

        httpd = maibo_server.ThreadingDevHTTPServer(("127.0.0.1", 0), maibo_server.MaiboHandler)
        httpd.monitor = mon
        httpd.dev_mode = True
        httpd.gateway_prefix = PREFIX
        httpd.www_dir = ROOT / "package" / "app" / "www"
        port = httpd.server_address[1]
        th = threading.Thread(target=httpd.serve_forever,
                              kwargs={"poll_interval": 0.05}, daemon=True)
        th.start()
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        try:
            st, body = _http(opener, port, "GET", "/api/events?limit=5")
            check(st == 200 and body["total"] >= 2
                  and any(e["title"] == "系统已重启" for e in body["events"])
                  and body["max_events"] == 1000,
                  "GET /api/events 返回系统事件与保留上限")
            st, body = _http(opener, port, "GET", "/api/events?since=abc")
            check(st == 400, "GET /api/events since 非法返回 400")

            st, body = _http(opener, port, "GET", "/api/alerts?days=365")
            check(st == 200 and len(body["events"]) == 2, "GET /api/alerts 默认包含仅记录")
            st, body = _http(opener, port, "GET", "/api/alerts?days=365&call=1")
            check(st == 200 and len(body["events"]) == 1
                  and body["events"][0]["id"] == id_call,
                  "GET /api/alerts?call=1 只返回会主动提醒的事件")

            st, hdrs, raw = _http_json(
                opener, port, "GET", "/api/alerts/export?days=365&call=1")
            text = raw.decode("utf-8-sig")
            check(st == 200 and "text/csv" in hdrs.get("Content-Type", "")
                  and "attachment" in hdrs.get("Content-Disposition", "")
                  and raw[:3] == b"\xef\xbb\xbf"
                  and "仅看主动提醒" in text.splitlines()[0]
                  and "温度超过" in text and "磁盘写入量" not in text
                  and hdrs.get("X-Maibo-Rows") == "1",
                  "GET /api/alerts/export 按筛选导出 CSV（BOM / 附件 / 行数头）")
            st, body = _http(opener, port, "GET", "/api/alerts/export?date=bad")
            check(st == 400 and isinstance(body, dict), "导出接口复用筛选参数校验")

            st, hdrs, raw = _http_json(
                opener, port, "GET", "/api/history/export?granularity=minute")
            htext = raw.decode("utf-8-sig")
            check(st == 200 and "text/csv" in hdrs.get("Content-Type", "")
                  and raw[:3] == b"\xef\xbb\xbf"
                  and "CPU 使用率均值（%）" in htext and "12.5" in htext,
                  "GET /api/history/export 返回历史聚合 CSV")
            st, body = _http(opener, port, "GET", "/api/history/export?granularity=second")
            check(st == 400, "历史导出非法粒度返回 400")

            st, body = _http(opener, port, "GET", "/api/settings")
            check(st == 200 and any(p["key"] == "quiet" for p in body.get("alert_profiles", []))
                  and body["settings"].get("alert_profile") == "quiet",
                  "GET /api/settings 返回提醒模式选项与当前值")

            st, body = _http(opener, port, "POST", "/api/data/clear", {"scope": "events"})
            check(st == 200 and body["result"]["scope"] == "events"
                  and mon.events.count() == 0, "POST /api/data/clear 支持 events 范围")
            st, body = _http(opener, port, "POST", "/api/data/clear", {"scope": "bogus"})
            check(st == 400, "非法清理范围仍返回 400")
            st, body = _http(opener, port, "PUT", "/api/rules",
                             {"overrides": {"net_io": {"mode": "call"}}})
            check(st == 200 and {r["id"]: r for r in body["rules"]}["net_io"]["mode"] == "call",
                  "PUT /api/rules 支持修改 mode")
            st, body = _http(opener, port, "PUT", "/api/settings",
                             {"alert_profile": "standard"})
            check(st == 200 and body["settings"]["alert_profile"] == "standard",
                  "PUT /api/settings 支持切换提醒模式")
            check({r["id"]: r for r in mon.alerts.rules()}["net_io"]["mode"] == "call"
                  and mon.alerts._profile == "standard",
                  "设置切换热更新到告警引擎")

            # 非管理员：可读导出、不可处置 / 清空 / 改设置
            httpd.dev_mode = False
            user = {"X-Trim-Userid": "1001", "X-Trim-Isadmin": "false"}
            admin = {"X-Trim-Userid": "1001", "X-Trim-Isadmin": "true"}
            st, hdrs, raw = _http_json(
                opener, port, "GET", "/api/alerts/export?days=365", headers=user)
            check(st == 200 and raw[:3] == b"\xef\xbb\xbf",
                  "非管理员与页面一致可导出告警 CSV")
            st, hdrs, raw = _http_json(
                opener, port, "GET", "/api/history/export?granularity=hour", headers=user)
            check(st == 200, "非管理员可导出历史聚合 CSV")
            st, body = _http(opener, port, "POST", "/api/alerts/state",
                             {"id": id_call, "state": "handled"}, headers=user)
            check(st == 403 and "管理员" in body.get("error", ""),
                  "非管理员不能处置告警（D4）")
            st, body = _http(opener, port, "POST", "/api/data/clear",
                             {"scope": "events"}, headers=user)
            check(st == 403, "非管理员不能清空系统事件")
            st, body = _http(opener, port, "PUT", "/api/settings",
                             {"alert_profile": "quiet"}, headers=user)
            check(st == 403, "非管理员不能修改设置")
            st, body = _http(opener, port, "PUT", "/api/settings",
                             {"alert_profile": "quiet"}, headers=admin)
            check(st == 200 and body["settings"]["alert_profile"] == "quiet",
                  "管理员可以修改设置")
            st, body = _http(opener, port, "POST", "/api/alerts/state",
                             {"id": id_call, "state": "handled"}, headers=admin)
            check(st == 200 and body["state"] == "handled", "管理员可以处置告警")
            st, body = _http(opener, port, "GET", "/api/snapshot", headers=user)
            check(st == 200 and "judgment" in body
                  and body["judgment"]["pending_count"] == body["alerts"]["pending_count"],
                  "快照下发 judgment 且与 alerts.pending_count 一致")
        finally:
            httpd.shutdown()
            httpd.server_close()
            th.join(timeout=2)
            mon.stop()


if __name__ == "__main__":
    test_rules_modes_and_config()
    test_record_only_and_events()
    test_events_table_and_datastats()
    test_engine_system_state()
    test_judgment()
    test_exports()
    test_docker_and_collector_details()
    test_http_routes()
    print("ALL PASS (%d checks)" % PASS)
