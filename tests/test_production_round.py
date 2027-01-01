#!/usr/bin/env python3
"""0.1.3 生产级迭代的独立回归测试（不依赖真机、不写仓库文件）。

覆盖：
1. 规则覆盖值校验 / 合并 / 文案与 SettingsStore 持久化
2. 规则热更新、持续中事件的峰值与详情实时刷新、非法覆盖不生效
3. 告警处置状态（关闭提醒 / 持续关注 / 取消）、已读、热力图、清理
4. HTTP API：/api/rules、/api/alerts/state、/api/alerts/heatmap、/api/data/clear 与管理员门控
5. 历史分层聚合的 enough 标记、清理与空间回收
6. 能力项失败文案（不含开发术语）
7. 参数说明气泡（#infoPop）静态约束：42 条已挂载、结构、禁用旧标签 / 重复尾巴
8. 概览卡片网格：宽屏三列、无四列特判、7 卡健康卡跨 2 列
9. 概览「此刻」环形卡静态约束：三张环形卡、SVG 环图、进程内存合计字段与旧列表样式移除
10. 概览「硬件」分组与「随时间变化」趋势面板：可切换指标页签、面板内时间范围、峰值与侧栏、响应式
11. CPU / 内存进程表与详情抽屉（Vitals 式）：紧凑条形、彩色头像、双主卡 + 迷你指标、CPU / 内存历史曲线与后端序列
12. 存储页重做：容量 / 读写总览双卡、层级空间卡与重建进度、物理磁盘表条件列、容器应用读写、SMART 权限引导与后端块设备统计
13. 告警页重做：总览单卡 + 每日分布、年度告警日历与事实条、规则彩色图标网格、记录时间列 / 持续中高亮
14. 传感页 0.1.14：核心温度曲线 + 独立每盘小图卡片 + 预警入口跳设置 + 全站超温标红
15. 逐传感器温度历史：分钟累计、小时汇总、1h / 24h / 7d / 30d 查询、裁剪与清理

运行：python3 tests/test_production_round.py
"""
import json
import os
import re
import sqlite3
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "package" / "app"))

from maibo.alerts import AlertEngine  # noqa: E402
from maibo.config import Paths, SettingsStore, sanitize_settings  # noqa: E402
from maibo.engine import Monitor  # noqa: E402
from maibo.history import History, HOURS_KEEP, SENSOR_MINUTES_KEEP  # noqa: E402
from maibo.rules import (RULE_META, effective_rules, format_text,  # noqa: E402
                         sanitize_overrides)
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


# ---------- [1] 规则元数据与覆盖值 ----------

def test_rules_validation():
    print("[1] 规则覆盖校验 / 合并 / 文案")
    check(len(RULE_META) == 9, "共 9 条规则元数据")
    check({r["id"] for r in RULE_META} == {
        "temp_high", "cpu_high", "mem_low", "disk_write", "net_io",
        "disk_temp", "storage_cap", "array_degraded", "disk_health",
    }, "规则 id 集合完整")

    clean = sanitize_overrides({
        "temp_high": {"threshold": 85, "duration_min": 5, "enabled": True},
        "mem_low": {"enabled": False},
        "disk_write": {"threshold": 2.5, "window_min": 15},
    })
    check(clean["temp_high"]["threshold"] == 85 and clean["temp_high"]["duration_min"] == 5,
          "合法覆盖值保留")
    check(clean["mem_low"] == {"enabled": False}, "开关覆盖值保留")
    check(clean["disk_write"]["threshold"] == 2.5, "浮点阈值保留")

    expect_value_error(lambda: sanitize_overrides({"nope": {"threshold": 1}}), "未知规则报错")
    expect_value_error(lambda: sanitize_overrides({"temp_high": {"bogus": 1}}), "未知字段报错")
    expect_value_error(lambda: sanitize_overrides({"temp_high": {"threshold": 200}}), "越界阈值报错")
    expect_value_error(lambda: sanitize_overrides({"temp_high": {"threshold": "90"}}), "字符串阈值报错")
    expect_value_error(lambda: sanitize_overrides({"temp_high": {"threshold": True}}), "布尔阈值报错")
    expect_value_error(lambda: sanitize_overrides({"temp_high": {"duration_min": 1.5}}), "非整数分钟报错")
    expect_value_error(lambda: sanitize_overrides({"temp_high": {"enabled": 1}}), "开关必须是布尔值")
    expect_value_error(lambda: sanitize_overrides({"disk_write": {"threshold": float("nan")}}),
                       "NaN 阈值报错")
    expect_value_error(lambda: sanitize_overrides({"disk_write": {"threshold": float("inf")}}),
                       "Infinity 阈值报错")
    expect_value_error(lambda: sanitize_overrides({"storage_cap": {"warn": 95, "crit": 90}}),
                       "容量告警阈值必须高于留意阈值")
    expect_value_error(lambda: sanitize_overrides({"disk_temp": {"warn_hdd": 60, "crit_hdd": 55}}),
                       "硬盘温度告警阈值必须高于留意阈值")

    rules = effective_rules({"temp_high": {"threshold": 82, "duration_min": 4}})
    by_id = {r["id"]: r for r in rules}
    t = by_id["temp_high"]
    check(t["threshold"] == 82 and t["duration"] == 240, "阈值与持续秒数按覆盖值换算")
    check(t["overridden"] == ["duration_min", "threshold"] and not t["is_default"],
          "overridden / is_default 标记")
    check(t["defaults"]["threshold"] == 90 and t["defaults"]["duration_min"] == 3,
          "defaults 保留默认值")
    check(t["text"] == "CPU 封装超过 82°C · 持续 4 分钟", "CPU 温度规则文案按生效值生成")
    check(by_id["mem_low"]["is_default"] and by_id["mem_low"]["threshold"] == 5,
          "未覆盖规则保持默认")
    check([r["id"] for r in rules][:2] == ["temp_high", "disk_temp"],
          "CPU 温度与硬盘温度两条规则相邻排列")
    dt = by_id["disk_temp"]
    check(dt["values"]["warn_hdd"] == 45 and dt["values"]["crit_hdd"] == 55
          and dt["values"]["warn_ssd"] == 60 and dt["values"]["crit_ssd"] == 70
          and dt["values"]["warn_nvme"] == 70 and dt["values"]["crit_nvme"] == 80,
          "硬盘温度默认阈值：机械硬盘 45/55、SATA 固态 60/70、NVMe 70/80")
    check("机械硬盘" in dt["text"] and "NVMe" in dt["text"] and "SATA 固态" in dt["text"]
          and "留意 / 告警" in dt["text"] and "5 分钟" in dt["text"],
          "硬盘温度规则文案写清类型、两档阈值与持续时间")
    labels = {f["key"]: f["label"] for f in dt["fields"]}
    check(labels["warn_hdd"] == "机械硬盘 留意阈值" and labels["crit_hdd"] == "机械硬盘 告警阈值"
          and labels["warn_ssd"] == "SATA 固态 留意阈值" and labels["warn_nvme"] == "NVMe 固态 留意阈值",
          "设置字段明确标注机械硬盘 / SATA 固态 / NVMe 固态")
    check("通用建议" in t["hint"] and "通用建议" in dt["hint"] and t["name"] == "CPU 温度过高",
          "规则输出用户可读的温度参考建议与明确名称")
    check("单容器 / 进程 ≥ 1 核（100%）· 持续 10 分钟" == format_text("cpu_high",
          by_id["cpu_high"]["values"]), "CPU 规则文案")
    check("每 10 分钟 5 GB" == format_text("disk_write", by_id["disk_write"]["values"]),
          "磁盘写入规则文案")
    check(format_text("disk_health", by_id["disk_health"]["values"]).startswith("健康失败"),
          "硬盘健康规则文案")

    # SettingsStore 持久化 rule_overrides
    with tempfile.TemporaryDirectory(prefix="maibo-cfg-") as tmp:
        path = os.path.join(tmp, "etc", "config.json")
        store = SettingsStore(path)
        updated = store.update({"rule_overrides": {"temp_high": {"threshold": 86}}})
        check(updated["rule_overrides"]["temp_high"]["threshold"] == 86, "update 写入覆盖值")
        reloaded = SettingsStore(path).load()
        check(reloaded["rule_overrides"]["temp_high"]["threshold"] == 86, "重启后从文件读回覆盖值")
        expect_value_error(lambda: store.update({"rule_overrides": {"temp_high": {"threshold": 999}}}),
                           "非法覆盖值被 SettingsStore 拒绝")
        check(store.load()["rule_overrides"]["temp_high"]["threshold"] == 86,
              "非法更新不破坏已有设置")
        expect_value_error(lambda: sanitize_settings({"refresh_interval": 3}), "非法刷新间隔报错")
        expect_value_error(lambda: sanitize_settings({"collect": {"smart": "yes"}}), "非法采集开关报错")
        try:
            store.update({"unknown": 1})
            raise AssertionError("未知设置项应当报错")
        except ValueError:
            check(True, "未知设置项报错")


# ---------- [2] 规则热更新与持续事件刷新 ----------

def test_alert_rule_runtime():
    print("[2] 规则热更新与持续中事件刷新")
    with tempfile.TemporaryDirectory(prefix="maibo-rule-") as tmp:
        base = 1800000000
        e = AlertEngine(os.path.join(tmp, "a.db"), now=base)

        rules = e.set_rules({"temp_high": {"threshold": 85, "duration_min": 1}})
        t = {r["id"]: r for r in rules}["temp_high"]
        check(t["threshold"] == 85 and t["duration"] == 60, "set_rules 热更新生效")
        check(e.rules()[-1]["id"] == "disk_health", "rules() 返回 9 条")

        # 无效覆盖值不生效，保持上一版
        e.set_rules({"temp_high": {"threshold": 500}})
        check({r["id"]: r for r in e.rules()}["temp_high"]["threshold"] == 85,
              "非法覆盖值时保持现有规则")

        e.on_sample({"ts": base, "temp_cpu": 86.0}, now=base)
        check(len(e.summary(30, now=base + 1)["events"]) == 0, "未达持续时间不记录")
        e.on_sample({"ts": base + 60, "temp_cpu": 86.0}, now=base + 60)
        evs = e.summary(30, now=base + 60)["events"]
        check(len(evs) == 1 and evs[0]["rule"] == "temp_high", "达到 1 分钟即记录事件")
        ev = evs[0]
        check(ev["threshold"] == 85 and "85°C" in ev["title"], "事件阈值 / 标题使用覆盖值")
        check(ev["status"] == "ongoing" and ev["severity"] == "severe", "持续中且为 severe（温度规则默认严重）")
        check(ev["severity_label"] == "严重", "事件带严重程度中文标签")
        check(abs(ev["peak"] - 86.0) < 1e-6 and "86.0°C" in ev["detail"], "初始峰值 / 详情")

        # 持续期间：峰值 / 详情应当随每次采样刷新（_decorate 叠加内存态）
        e.on_sample({"ts": base + 90, "temp_cpu": 87.5}, now=base + 90)
        ev2 = e.summary(30, now=base + 90)["events"][0]
        check(abs(ev2["peak"] - 87.5) < 1e-6, "持续中峰值随采样刷新")
        check("87.5°C" in ev2["detail"], "持续中详情随采样刷新")
        check(ev2["duration_seconds"] >= 30, "持续时长按当前时间计算")
        check(e.summary(30, now=base + 90)["attention"][0]["id"] == ev["id"],
              "SUMMARY attention 包含持续中事件")

        # 结束：写回最终峰值与详情
        e.on_sample({"ts": base + 120, "temp_cpu": 80.0}, now=base + 120)
        ev3 = e.get_event(ev["id"])
        check(ev3["status"] == "resolved" and ev3["ended_at"] == base + 120, "条件恢复后事件结束")
        check(abs(ev3["peak"] - 87.5) < 1e-6, "结束后峰值保留最大值")
        check(e.summary(30, now=base + 121)["summary"]["ongoing"] == 0, "无持续中事件")

        # 停用规则后不再记录
        e.set_rules({"temp_high": {"enabled": False}, "mem_low": {"enabled": False}})
        m = {r["id"]: r for r in e.rules()}
        check(m["temp_high"]["enabled"] is False and m["mem_low"]["enabled"] is False,
              "停用规则写入生效")
        before = e.summary(30, now=base + 130)["summary"]["total"]
        e.on_sample({"ts": base + 120, "temp_cpu": 99.0}, now=base + 120)
        e.on_sample({"ts": base + 190, "temp_cpu": 99.0}, now=base + 190)
        after = e.summary(30, now=base + 195)["summary"]["total"]
        check(after == before, "停用规则后不再产生新记录")
        e.set_rules({})
        check({r["id"]: r for r in e.rules()}["temp_high"]["threshold"] == 90,
              "set_rules({}) 恢复默认")
        e.close()


# ---------- [3] 告警确认状态 / 热力图 / 清理 ----------

def test_alert_state_heatmap_clear():
    print("[3] 告警处置状态 / 年度热力图 / 清理")
    with tempfile.TemporaryDirectory(prefix="maibo-ack-") as tmp:
        e = AlertEngine(os.path.join(tmp, "a.db"), now=1798000000)
        e.set_rules({})

        def insert(rule, peak, ts, subject, kind, sid, title, unit="°C", threshold=90,
                   detail="detail"):
            return e._insert_event(rule, title, subject, kind, sid, peak, unit,
                                   threshold, ts, detail, now=ts)

        ts_2025 = 1750000000  # 2025-06-15 附近
        ts_2026a = 1773100000  # 2026-03 附近
        ts_2026b = ts_2026a + 60
        id_old = insert("disk_write", 6.5, ts_2025, "磁盘", "磁盘", "disk", "磁盘写入量偏高",
                        unit="GB", threshold=5)
        id_a = insert("temp_high", 93.0, ts_2026a, "CPU 封装", "温度", "temp",
                      "温度超过 90°C · CPU 封装", detail="CPU 封装 当前 93.0°C")
        id_b = insert("disk_write", 7.5, ts_2026b, "磁盘", "磁盘", "disk", "磁盘写入量偏高",
                      unit="GB", threshold=5)
        check(id_old != id_a and id_a != id_b, "插入 3 条跨年事件")

        # 处置状态（四态：待处理 / 长期关注 / 已处理 / 已恢复）
        res = e.set_event_state(id_a, "watching", now=ts_2026a + 10, user="tester")
        check(res["state"] == "watching" and res["read"] is True, "长期关注写入成功")
        check(res["disposition"] == "watching", "长期关注对应处置状态 watching")
        check(res["unread_count"] == 2, "处置即已读，未读数减少")
        ev = e.get_event(id_a)
        check(ev["ack_state"] == "watching" and ev["read"] is True, "get_event 返回处置状态")
        check(ev["severity"] == "severe", "temp_high 判定为 severe")
        check("read" in ev and "read_at" in ev and "duration_seconds" in ev,
              "事件附带 read / read_at / duration_seconds")
        att = {x["id"]: x for x in e.summary(365, now=1798000000)["attention"]}
        check({id_a, id_b} <= set(att.keys()), "summary attention 包含两条持续中事件")
        check(att[id_a]["severity"] == "severe" and att[id_b]["severity"] == "warning",
              "summary attention 带 severity 且按规则分级")
        check(att[id_a]["ack_state"] == "watching", "attention 带 ack_state")
        check(att[id_a]["disposition"] == "watching", "attention 带四态处置")

        # 旧状态名仍可用（dismissed → 已处理，pinned → 长期关注）
        res = e.set_event_state(id_a, "dismissed", now=ts_2026a + 15)
        check(res["state"] == "handled" and e.get_event(id_a)["ack_state"] == "handled",
              "关闭提醒（旧值）等价于标记已处理")
        res = e.set_event_state(id_a, "handled", now=ts_2026a + 20)
        check(res["state"] == "handled" and e.get_event(id_a)["ack_state"] == "handled",
              "标记已处理写入成功")
        res = e.set_event_state(id_a, "cleared", now=ts_2026a + 30)
        check(res["state"] is None and e.get_event(id_a)["ack_state"] is None,
              "取消处置恢复空状态")
        check(e.get_event(id_a)["disposition"] == "pending", "恢复提醒后回到待处理")
        expect_value_error(lambda: e.set_event_state(id_a, "bogus"), "非法处置状态报错")
        expect_value_error(lambda: e.set_event_state(True, "watching"), "布尔告警编号报错")
        expect_value_error(lambda: e.set_event_state(1.5, "watching"), "小数告警编号报错")
        expect_value_error(lambda: e.set_event_state(-1, "watching"), "负数告警编号报错")
        expect_value_error(lambda: e.set_event_state("²", "watching"), "非 ASCII 数字告警编号报错")
        expect_value_error(lambda: e.set_event_state("9" * 19, "watching"), "超长字符串告警编号报错")
        expect_value_error(lambda: e.set_event_state(10 ** 30, "watching"), "超出数据库范围的整数告警编号报错")
        check(e.set_event_state(999999, "handled") is None, "不存在的告警返回 None")

        # 已读清理
        reads = e.clear_reads()
        check(reads["deleted"] >= 1 and reads["unread_count"] == 3, "clear_reads 清空已读记录")
        check(e.get_event(id_a)["read"] is False, "事件恢复未读")
        res = e.set_event_state(id_a, "cleared", now=ts_2026a + 35)
        check(res["read"] is False and res["state"] is None,
              "取消处置返回真实未读状态，不伪造已读")

        # 热力图（按自然年）
        hm26 = e.heatmap(2026, now=1798000000)
        check(hm26["year"] == 2026 and hm26["current_year"] == 2026, "热力图年份与当前年")
        check(hm26["total"] == 2, "2026 年共 2 条")
        check(len(hm26["days"]) == 365, "2026 年 365 天完整网格")
        check(sum(d["count"] for d in hm26["days"]) == 2, "事件落在对应日期")
        check(any(d["future"] for d in hm26["days"]), "未来日期带 future 标记")
        check(any(d["date"] == "2026-03-10" and d["count"] == 2 for d in hm26["days"]),
              "同日两条事件合并计数，日期字符串格式 YYYY-MM-DD")
        check(hm26["years"][0]["year"] == 2026 and any(y["year"] == 2025 and y["total"] == 1
                                                       for y in hm26["years"]),
              "年份选择包含当前年与有数据的往年")
        hm25 = e.heatmap(2025, now=1798000000)
        check(hm25["total"] == 1 and len(hm25["days"]) == 365, "2025 年热力图")
        expect_value_error(lambda: e.heatmap(1999, now=1798000000), "年份过小报错")
        expect_value_error(lambda: e.heatmap("abc", now=1798000000), "非数字年份报错")
        expect_value_error(lambda: e.heatmap(2099, now=1798000000), "年份过大报错")
        expect_value_error(lambda: e.heatmap(2027, now=1798000000), "未来年份报错")
        hm24 = e.heatmap(2024, now=1798000000)
        check(hm24["total"] == 0 and len(hm24["days"]) == 366 and
              any(y["year"] == 2024 for y in hm24["years"]),
              "闰年 366 天且请求年份进入年份列表")

        # 清理全部告警
        cleared = e.clear_all()
        check(cleared["events"] == 3 and cleared["reads"] == 0, "clear_all 返回事件计数")
        check(cleared.get("vacuum") is True, "告警 clear_all 返回 VACUUM 完成标记")
        check(e.summary(365, now=1798000000)["summary"]["total"] == 0, "清理后无事件")
        check(e.heatmap(2026, now=1798000000)["total"] == 0, "清理后热力图归零")
        check(e.summary(365, now=1798000000)["attention"] == [], "清理后无持续中事件")
        e.close()


# ---------- [4] HTTP API 与管理员门控 ----------

def _http(opener, port, method, path, body=None, headers=None, raw_body=None):
    url = "http://127.0.0.1:%d%s%s" % (port, PREFIX, path)
    data = None
    hdrs = dict(headers or {})
    if raw_body is not None:
        data = raw_body.encode("utf-8")
        hdrs.setdefault("Content-Type", "application/json")
    elif body is not None:
        data = json.dumps(body).encode("utf-8")
        hdrs.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
    try:
        with opener.open(req, timeout=5) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8")
        try:
            return exc.code, json.loads(raw)
        except ValueError:
            return exc.code, raw


def test_http_api():
    print("[4] HTTP API（规则 / 处置 / 热力图 / 清理 / 管理员门控）")
    with tempfile.TemporaryDirectory(prefix="maibo-http-") as tmp:
        paths = Paths(etcdir=os.path.join(tmp, "etc"),
                      vardir=os.path.join(tmp, "var"),
                      tmpdir=os.path.join(tmp, "tmp"))
        store = SettingsStore(paths.settings_path)
        mon = Monitor(paths, store)
        base = 1798000000
        ts_2025 = 1750000000
        ts_2026 = 1773100000
        mon.alerts.set_rules({})
        id_old = mon.alerts._insert_event(
            "disk_write", "磁盘写入量偏高", "磁盘", "磁盘", "disk", 6.5, "GB", 5,
            ts_2025, "detail", now=ts_2025)
        id_a = mon.alerts._insert_event(
            "temp_high", "温度超过 90°C · CPU 封装", "CPU 封装", "温度", "temp", 93.0,
            "°C", 90, ts_2026, "CPU 封装 当前 93.0°C", now=ts_2026)
        check(id_old and id_a, "HTTP 测试事件准备")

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
            st, body = _http(opener, port, "GET", "/api/rules")
            check(st == 200 and len(body["rules"]) == 9 and body["admin"] is True,
                  "GET /api/rules 返回 9 条规则与管理员标记")
            st, body = _http(opener, port, "PUT", "/api/rules",
                             {"overrides": {"temp_high": {"threshold": 82, "duration_min": 4}}})
            check(st == 200 and body["rule_overrides"]["temp_high"]["threshold"] == 82,
                  "PUT /api/rules 保存覆盖值")
            t = {r["id"]: r for r in body["rules"]}["temp_high"]
            check(t["threshold"] == 82 and t["duration"] == 240 and t["overridden"],
                  "PUT /api/rules 返回生效规则")
            st, body = _http(opener, port, "PUT", "/api/rules",
                             {"overrides": {"temp_high": {"threshold": 999}}})
            check(st == 400 and "错误" not in str(body) and body.get("error"),
                  "PUT /api/rules 越界值返回 400")
            check(mon.alerts.rules()[0]["threshold"] == 82, "非法 PUT 不改变生效规则")
            st, body = _http(opener, port, "PUT", "/api/rules", {"overrides": "x"})
            check(st == 400, "PUT /api/rules 非对象返回 400")
            st, body = _http(opener, port, "PUT", "/api/settings",
                             {"rule_overrides": {"mem_low": {"threshold": 7}}})
            check(st == 200 and {r["id"]: r for r in mon.alerts.rules()}["mem_low"]["threshold"] == 7,
                  "PUT /api/settings 带 rule_overrides 也会热更新")
            st, body = _http(opener, port, "PUT", "/api/rules", {"reset": True})
            check(st == 200 and body["rule_overrides"] == {} and
                  {r["id"]: r for r in body["rules"]}["temp_high"]["threshold"] == 90,
                  "PUT /api/rules reset 恢复默认")
            check({r["id"]: r for r in mon.alerts.rules()}["mem_low"]["threshold"] == 5,
                  "reset 同时清除 settings 里旧的规则覆盖")

            st, ds = _http(opener, port, "GET", "/api/data/stats")
            ds_groups = {g["key"]: g for g in (ds.get("groups") or [])}
            ds_tables = {t["key"]: t for t in ds_groups.get("alerts", {}).get("tables", [])}
            check(st == 200 and ds.get("engine") == "SQLite"
                  and isinstance(ds.get("dbstat"), bool)
                  and isinstance(ds.get("totals", {}).get("bytes"), int)
                  and ds["totals"]["bytes"] >= ds["totals"]["db_bytes"]
                  and ds["totals"]["log_bytes"] >= 0 and ds["totals"]["log_files"] >= 0
                  and "history" in ds_groups and "alerts" in ds_groups
                  and ds_tables.get("alert_events", {}).get("rows") == 2
                  and ds_tables.get("alert_events", {}).get("first_ts") == ts_2025
                  and ds_tables.get("alert_events", {}).get("last_ts") == ts_2026
                  and all(t.get("bytes") is not None for t in ds_tables.values()) == ds.get("dbstat")
                  and tmp not in json.dumps(ds, ensure_ascii=False),
                  "GET /api/data/stats 返回 SQLite 占用与分表条数 / 时间跨度，不暴露绝对路径")

            st, body = _http(opener, port, "GET", "/api/alerts/heatmap?year=2026")
            check(st == 200 and body["year"] == 2026 and body["total"] == 1 and
                  len(body["days"]) == 365, "GET /api/alerts/heatmap 年度数据")
            st, body = _http(opener, port, "GET", "/api/alerts/heatmap")
            check(st == 200 and body["year"] == body["current_year"], "缺省年份为当前年")
            st, body = _http(opener, port, "GET", "/api/alerts/heatmap?year=abc")
            check(st == 400, "非法年份返回 400")
            st, body = _http(opener, port, "GET", "/api/alerts/heatmap?year=1999")
            check(st == 400, "越界年份返回 400")

            st, body = _http(opener, port, "POST", "/api/alerts/state",
                             {"id": id_a, "state": "watching"})
            check(st == 200 and body["state"] == "watching" and body["read"] is True,
                  "POST /api/alerts/state 长期关注")
            check(body.get("pending_count") is not None, "处置接口返回需要处理计数")
            check(body.get("disposition") == "watching", "处置接口返回四态处置")
            st, body = _http(opener, port, "GET", "/api/alerts?days=365")
            ev = [x for x in body["events"] if x["id"] == id_a]
            check(st == 200 and ev and ev[0]["ack_state"] == "watching" and ev[0]["severity"] == "severe",
                  "GET /api/alerts 返回处置状态与 severity")
            st, body = _http(opener, port, "POST", "/api/alerts/state",
                             {"id": id_a, "state": "handled"})
            check(st == 200 and body["state"] == "handled", "POST 标记已处理")
            st, body = _http(opener, port, "POST", "/api/alerts/state",
                             {"id": id_a, "state": "cleared"})
            check(st == 200 and body["state"] is None, "POST 取消处置")
            st, body = _http(opener, port, "POST", "/api/alerts/state",
                             {"id": id_a, "state": "bogus"})
            check(st == 400, "非法 state 返回 400")
            st, body = _http(opener, port, "POST", "/api/alerts/state", {"state": "pinned"})
            check(st == 400, "缺少 id 返回 400")
            st, body = _http(opener, port, "POST", "/api/alerts/state",
                             {"id": 999999, "state": "pinned"})
            check(st == 404, "不存在的告警返回 404")
            st, body = _http(opener, port, "POST", "/api/alerts/state",
                             {"id": True, "state": "pinned"})
            check(st == 400, "布尔 id 返回 400")
            st, body = _http(opener, port, "POST", "/api/alerts/state",
                             {"id": 1.9, "state": "pinned"})
            check(st == 400, "小数 id 返回 400")
            st, body = _http(opener, port, "POST", "/api/alerts/state",
                             raw_body='{"id":1e400,"state":"pinned"}')
            check(st == 400, "1e400 返回 400 且连接未中断")
            st, body = _http(opener, port, "POST", "/api/alerts/state",
                             {"id": "²", "state": "pinned"})
            check(st == 400, "非 ASCII 数字 id 返回 400")
            st, body = _http(opener, port, "POST", "/api/alerts/state",
                             {"id": 10 ** 30, "state": "pinned"})
            check(st == 400, "超大整数 id 返回 400 且连接未中断")
            st, body = _http(opener, port, "POST", "/api/alerts/state",
                             raw_body='{"id":999999999999999999999999999999,"state":"pinned"}')
            check(st == 400, "原始超大 JSON 整数 id 返回 400")
            st, body = _http(opener, port, "POST", "/api/alerts/state",
                             {"id": "9" * 19, "state": "pinned"})
            check(st == 400, "超长数字字符串 id 返回 400")
            st, body = _http(opener, port, "POST", "/api/alerts/state",
                             {"id": str(id_a), "state": "handled"})
            check(st == 200 and body["event_id"] == id_a, "纯数字字符串 id 兼容")
            st, body = _http(opener, port, "GET", "/api/alerts?days=365")
            old_ev = [x for x in body["events"] if x["id"] == 1]
            check(old_ev and old_ev[0]["ack_state"] is None, "非法 id 请求不改动其他告警")

            # 非 dev 模式：网关头 + 管理员门控
            httpd.dev_mode = False
            user_only = {"X-Trim-Userid": "1000", "X-Trim-Isadmin": "false"}
            admin = {"X-Trim-Userid": "1000", "X-Trim-Isadmin": "true"}
            st, body = _http(opener, port, "GET", "/api/rules")
            check(st == 401, "非 dev 模式缺少身份头返回 401")
            st, body = _http(opener, port, "GET", "/api/rules", headers=user_only)
            check(st == 200 and body["admin"] is False, "普通用户 GET /api/rules 可读但 admin=false")
            st, body = _http(opener, port, "PUT", "/api/rules",
                             {"overrides": {"temp_high": {"threshold": 80}}}, headers=user_only)
            check(st == 403, "普通用户不能修改规则")
            st, body = _http(opener, port, "PUT", "/api/rules", {"reset": True}, headers=admin)
            check(st == 200, "管理员可以修改规则")
            st, body = _http(opener, port, "POST", "/api/alerts/state",
                             {"id": id_a, "state": "handled"}, headers=user_only)
            check(st == 403 and "管理员" in body.get("error", ""),
                  "普通用户不能处置告警（D4：处置限管理员）")
            st, body = _http(opener, port, "POST", "/api/alerts/state",
                             {"id": id_a, "state": "handled"}, headers=admin)
            check(st == 200 and body["state"] == "handled", "管理员可以处置告警")
            st, body = _http(opener, port, "POST", "/api/data/clear",
                             {"scope": "reads"}, headers=user_only)
            check(st == 403, "普通用户不能清理数据")
            st, body = _http(opener, port, "POST", "/api/data/clear",
                             {"scope": "reads"}, headers=admin)
            check(st == 200 and body["ok"] is True and body["result"]["scope"] == "reads",
                  "管理员可以清空已读")
            st, body = _http(opener, port, "DELETE", "/api/rules")
            check(st == 401, "未登录的 DELETE 返回 401")
            st, body = _http(opener, port, "DELETE", "/api/rules", headers=user_only)
            check(st == 405 and body.get("error"), "不支持的 DELETE 返回 JSON 405")
            st, body = _http(opener, port, "PATCH", "/api/rules", headers=user_only)
            check(st == 405 and body.get("error"), "不支持的 PATCH 返回 JSON 405")
            orig_detail = mon.collector.process_detail
            mon.collector.process_detail = lambda pid: {
                "pid": pid, "name": "demo", "cmdline": "demo --token=secret",
                "threads": 1, "mem_bytes": 1024, "ppid": 1, "uid": 1000,
                "state": "S (sleeping)", "cpu_pct": 0.0, "started_at": 1798000000}
            try:
                st, body = _http(opener, port, "GET", "/api/entity/process/1234",
                                 headers=user_only)
                check(st == 200 and body["process"]["cmdline"] == "demo …" and
                      body["process"].get("cmdline_restricted") is True,
                      "非管理员进程详情隐藏启动参数")
                st, body = _http(opener, port, "GET", "/api/entity/process/1234",
                                 headers=admin)
                check(st == 200 and body["process"]["cmdline"] == "demo --token=secret" and
                      not body["process"].get("cmdline_restricted"),
                      "管理员可见完整进程命令行")
            finally:
                mon.collector.process_detail = orig_detail
            httpd.dev_mode = True
            st, body = _http(opener, port, "POST", "/api/data/clear", {"scope": "bogus"})
            check(st == 400, "非法清理范围返回 400")
            st, body = _http(opener, port, "POST", "/api/data/clear", {"scope": "history"})
            check(st == 200 and body["result"]["scope"] == "history", "清空历史采样")
            st, body = _http(opener, port, "POST", "/api/data/clear", {"scope": "alerts"})
            check(st == 200 and body["result"]["scope"] == "alerts" and
                  body["result"].get("vacuum") is True, "清空告警记录并返回空间回收结果")
            st, ds = _http(opener, port, "GET", "/api/data/stats")
            ag = next(g for g in ds["groups"] if g["key"] == "alerts")
            check(st == 200 and ag["rows"] == 0, "清空告警后数据统计归零")
            st, body = _http(opener, port, "GET", "/api/alerts/heatmap?year=2026")
            check(st == 200 and body["total"] == 0, "清理后热力图归零")
        finally:
            httpd.shutdown()
            httpd.server_close()
            th.join(timeout=2)
            mon.history.close()
            mon.alerts.close()


# ---------- [5] 历史聚合与清理 ----------

def test_history_enough_and_clear():
    print("[5] 历史聚合 enough 标记与 clear_all")
    with tempfile.TemporaryDirectory(prefix="maibo-hist-") as tmp:
        h = History(os.path.join(tmp, "h.db"))
        check(h._conn.execute("PRAGMA auto_vacuum").fetchone()[0] == 2,
              "历史库启用增量空间回收")
        base = (1800000000 // 3600) * 3600
        for i in range(0, 4 * 3600, 60):
            ts = base + i
            h.record({"ts": ts, "network": {"rx_mbps": 1, "tx_mbps": 1},
                      "storage": {"read_mbps": 0.1, "write_mbps": 0.1}}, now=ts)
        now = base + 4 * 3600 + 10
        h.rollup(now)
        pt = h.period_totals(now)
        check(pt["week"].get("rx_bytes") is not None and pt["week"].get("enough") is False,
              "周聚合有数据但覆盖不足时 enough=false")
        check(pt["month"].get("enough") is False, "月聚合同样带 enough 标记")
        check(pt["week"]["rx_bytes"] == pt["month"]["rx_bytes"], "短窗口内周月累计一致")
        cleared = h.clear_all()
        check(cleared["scope"] == "history" and cleared["samples"] == 240 and
              cleared["minutes"] == 240 and cleared["hours"] == 4 and
              cleared.get("sensor_minutes") == 0 and cleared.get("sensor_hours") == 0,
              "clear_all 返回清理计数（含逐传感器分钟 / 小时表）")
        check(cleared.get("vacuum") is True, "clear_all 返回 VACUUM 完成标记")
        pt2 = h.period_totals(now)
        check(pt2["today"]["rx_bytes"] is None and pt2["week"]["rx_bytes"] is None,
              "清理后历史聚合归零")
        check(pt2["observed_runtime_seconds"] is None, "清理后累计观测时长清零")
        # 裁剪超过 500 行时触发增量回收（sqlite3 需要取回结果集才真正执行）
        now2 = base + 4 * 3600 + 10
        old_base = now2 - 10 * 86400
        with h._conn:
            h._conn.executemany("INSERT OR REPLACE INTO samples(ts) VALUES (?)",
                                [(old_base + i,) for i in range(600)])
        h._prune(now2)
        check(h._conn.execute("PRAGMA freelist_count").fetchone()[0] == 0,
              "历史裁剪后增量回收释放空闲页")
        h.close()
        try:
            h.clear_all()
            raise AssertionError("清理异常应当上抛，避免前端误判成功")
        except sqlite3.Error:
            check(True, "历史清理异常上抛（前端显示清理失败）")


# ---------- [6] 能力项失败文案 ----------

def test_capabilities_wording():
    print("[6] 能力项失败文案")
    with tempfile.TemporaryDirectory(prefix="maibo-cap-") as tmp:
        paths = Paths(etcdir=os.path.join(tmp, "etc"),
                      vardir=os.path.join(tmp, "var"),
                      tmpdir=os.path.join(tmp, "tmp"))
        store = SettingsStore(paths.settings_path)
        mon = Monitor(paths, store)
        try:
            sample = {
                "sensors": {"count": 0, "items": [], "fans": []},
                "memory": {"psi": {"available": False, "status": "正常"}},
                "storage": {"arrays": [], "smart": {"available": False,
                                                    "reason": "系统未提供硬盘健康读取能力"}},
                "gpu": {"available": False}, "npu": {"available": False},
                "network": {"interfaces": []},
            }
            items = mon._build_capabilities(
                sample, {"available": False, "error": "Docker API /containers/json -> HTTP 500"},
                None, [])
            text = " ".join(it["note"] for it in items)
            check(not any(bad in text for bad in
                          ("md 软", "smartctl", "Docker API", "sysfs", "/proc", "hwmon")),
                  "能力项失败文案不含开发术语")
            smart = {it["id"]: it for it in items}["smart"]
            check(smart["label"] == "无法读取" and "权限" not in smart["note"],
                  "SMART 无读取能力时标为无法读取")
            sample2 = dict(sample)
            sample2["storage"] = {"arrays": [], "smart": {"available": False,
                                                         "reason": "需要系统权限"}}
            smart2 = {it["id"]: it for it in mon._build_capabilities(
                sample2, {"available": False}, None, [])}["smart"]
            check(smart2["label"] == "需要权限" and "无权读取" in smart2["note"],
                  "SMART 权限不足时标为需要权限")
            from maibo.docker_client import DockerClient, DockerError
            dc = DockerClient(os.path.join(tmp, "docker.sock"))
            dc._get = lambda path, timeout=None: {"message": "unexpected"}
            try:
                dc.containers()
                bad_msg = None
            except DockerError as exc:
                bad_msg = str(exc)
            check(bad_msg == "容器列表数据格式异常" and "Docker" not in (bad_msg or ""),
                  "容器列表格式异常文案面向用户")
        finally:
            mon.history.close()
            mon.alerts.close()


# ---------- [7] 参数说明气泡静态约束 ----------

def test_info_pop_copy():
    print("[7] 参数说明气泡文案与结构")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
    html = (ROOT / "package" / "app" / "www" / "index.html").read_text(encoding="utf-8")
    css = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")
    start = js.index("var INFO = {")
    end = js.index("\n  };\n", start) + len("\n  };\n")
    block = js[start:end]
    rest = js[:start] + js[end:]
    keys = re.findall(r"^    ([a-z_]+): \{$", block, re.M)
    check(len(keys) == 49, "INFO 为 49 条已挂载参数")
    check("fstype" not in keys and "disk_health" not in keys,
          "未挂载的 fstype / disk_health 已删除")
    mounted = []
    for k in keys:
        if k.startswith("mem_type_"):
            continue
        if (('data-info="%s"' % k) in html
                or ('data-info="%s"' % k) in js
                or ("infoBtn('%s'" % k) in rest
                or re.search(r"['\"]%s['\"],\s*['\"]pro-only['\"]" % k, rest)):
            mounted.append(k)
    check(len(mounted) == 44 and "data-memcat" in js and "'mem_type_' + cat" in js,
          "44 个 data-info 条目与 5 个内存分类均有精确挂载入口")
    check('data-info="disk_temp"' in html, "硬盘温度卡挂载 disk_temp 说明入口")
    for k in ("mem_available", "swap", "net_ifaces", "net_ports", "storage_topo",
              "container_totals", "accel_metrics"):
        check(k in keys, "新增主要指标说明条目：%s" % k)
    check('class="ip-def"' in js and "<em>参考意义</em>" in js and "<em>判读方式</em>" in js
          and "<em>为什么重要</em>" not in js and "<em>怎么看</em>" not in js
          and "为什么关注" not in js,
          "infoRowsHtml 为定义段 + 参考意义 + 判读方式，无旧标签")
    check('aria-describedby="infoPop" aria-expanded="false"' in html
          and "function setPopTriggerExpanded(t, on)" in js
          and "popEl.dataset.pinned = popPinned ? 'true' : 'false';" in js
          and "if (popEl && e && e.target && (e.target === popEl || popEl.contains(e.target))) return;" in js
          and ".infopop[data-pinned=\"true\"]" in css
          and ".ip-body {" in css and "max-height: min(62vh, 360px);" in css
          and ".infoi::after { inset: -14.5px; }" in css,
          "信息气泡支持 aria 关联 / 固定态复制 / 内部滚动与粗指针 44px 热区")
    for bad in ("需要 SMART 权限", "不冒充", "最小二乘", "自启动以来", "至少积累约 30 分钟",
                "节能（powersave）在 AMD 平台", "同时存在多项风险", "还能估算可用时间",
                "Maibo 不读取平台内部接口"):
        check(bad not in block, "INFO 不含旧文案片段：%s" % bad)
    check("休眠或状态未知的机械硬盘默认跳过读取" in block
          and "acpi-cpufreq 下固定在最低频率" in block
          and "缓冲区 + 系统缓存 + 可回收 Slab" in block
          and "非 0 表示至少有一项成立" in block
          and "允许唤醒休眠硬盘" in block,
          "INFO 事实口径修正：休眠跳过、调频驱动、缓存口径与 NVMe 严重警告")
    check("width: min(340px, calc(100vw - 16px))" in css
          and ".ip-def {" in css and "grid-template-columns: max-content" not in css
          and '.infopop[data-kind="tip"]' in css,
          "气泡样式为固定宽 340px + 定义段 + 上下堆叠 + 窄 tip")


# ---------- [8] 概览卡片网格列数 ----------

def test_overview_grid_columns():
    print("[8] 概览卡片网格一行 3 个")
    css = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")
    check(".grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr));" in css,
          "概览网格默认三列")
    check(not re.search(r"\.grid[.\w,\s-]*\{[^}]*repeat\(4,", css),
          "不再为 7 / 8 张卡切换四列")
    check("card-health" not in css and "health-" not in css and "hb-" not in css,
          "0.1.29：系统健康卡样式已完全移除")
    check(re.search(r"@media \(max-width:\s*1100px\)\s*\{\s*\.grid\s*\{\s*grid-template-columns:\s*repeat\(2,", css),
          "≤1100px 保持两列")
    check(re.search(r"body\.drawer-open \.grid\s*\{\s*grid-template-columns:\s*repeat\(2,\s*minmax\(0, 1fr\)\);", css),
          "抽屉打开时宽屏保持两列")
    check("is-7" not in css and "is-8" not in css,
          "0.1.29：网格不再有 is-7 / is-8 变体")


# ---------- [9] 概览「此刻」环形卡 ----------

def test_overview_now_donuts():
    print("[9] 概览「此刻」环形卡")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
    css = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")
    col = (ROOT / "package" / "app" / "maibo" / "collectors.py").read_text(encoding="utf-8")
    start = js.index("function nowShades(base)")
    end = js.index("// ---------- CPU 页 ----------", start)
    now = js[start:end]
    check(".nowgrid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr)); gap: 10px; }" in css
          and ".nowcard {" in css and ".dn-seg {" in css and ".nc-center b {" in css,
          "此刻网格为 auto-fit 320px，环形卡样式就位")
    check(".nowrow" not in css and ".nbar" not in css
          and "grid-template-columns: 1fr; gap: 6px" not in css,
          "旧文字列表 / 进度条样式已移除")
    check(".nowgrid { gap: 8px; }" in css and ".nc-donut { width: 96px; height: 96px; }" in css,
          "≤760px 环形图收窄到 96px")
    check("function nowShades(base)" in now and "function nowDonut(rows, ariaLabel)" in now
          and "stroke-dasharray" in now and "rotate(-90 50 50)" in now,
          "nowDonut 用 stroke-dasharray 画弧并从 12 点方向起画")
    check(now.count("'<article class=\"nowcard\"") == 3,
          "此刻固定渲染 3 张环形卡（内存构成 / CPU / 内存）")
    check("useBox = boxes.available && runningBoxes.length >= 2" in now,
          "运行中容器 ≥ 2 个才切容器视角")
    for kw in ("内存构成", "各容器 CPU", "各进程 CPU", "各容器内存", "各进程内存",
               "procs.mem_total_bytes", "data-memcat=", "data-entity=",
               "当前没有明显占用", "暂未获取进程内存数据", "正在采集进程与容器数据…"):
        check(kw in now, "此刻实现包含：%s" % kw)
    check("#nowGrid [data-memcat]" in js and "INFO['mem_type_' + cat]" in js,
          "此刻内存分类复用 #infoPop 内存说明")
    check("self._proc_mem_total = 0" in col
          and 'self._proc_mem_total = sum(e["mem_bytes"] for e in entries)' in col
          and '"mem_total_bytes": self._proc_mem_total,' in col,
          "后端快照附带 processes.mem_total_bytes")


# ---------- [10] 概览「硬件」分组与「随时间变化」趋势面板 ----------

def test_overview_trend_panel():
    print("[10] 概览「硬件」分组与「随时间变化」趋势面板")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
    html = (ROOT / "package" / "app" / "www" / "index.html").read_text(encoding="utf-8")
    css = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")
    check('<h2 class="ov-sec" id="ovHardwareTitle">硬件</h2>' in html
          and '<section class="panel glass trend" id="trendPanel"' in html
          and 'data-hero="ovTrend"' in html,
          "概览有硬件分组标题与随时间变化面板")
    tabs = ["cpu", "mem", "net", "disk", "temp", "gpu", "npu"]
    check(all(('data-ovtrend="%s"' % t) in html for t in tabs)
          and 'data-ovtrend="gpu" hidden' in html and 'data-ovtrend="npu" hidden' in html
          and html.count('id="ovRangeSeg"') == 1 and 'id="trendPeaks"' in html,
          "趋势面板 5 个固定指标页签 + 默认隐藏的 GPU / NPU 页签 + 面板内时间范围 + 峰值行")
    check(".ov-sec { order: 0;" in css and ".trend { order: 4; }" in css
          and ".trend-body { display: grid; grid-template-columns: minmax(0, 1.85fr) minmax(0, 1fr);" in css
          and ".trend-tabs { flex-wrap: wrap; max-width: 100%; }" in css,
          "趋势面板样式：分组顺序、双栏布局与页签可换行")
    check(".trend-body { grid-template-columns: 1fr; }" in css
          and "body.drawer-open .trend-body { grid-template-columns: 1fr; }" in css
          and ".trend-peaks { grid-template-columns: repeat(2, minmax(0, 1fr)); }" in css,
          "≤900px、抽屉挤压与移动端趋势面板降级")
    for kw in ("var OV_TREND = {", "function renderOvTrend(ctx)", "function applyOvTrend(id, animate)",
               "function syncRangeControls(animate)", "function ovSideData(ctx, metric)",
               "function histPeak(key)", "if (name === 'ovTrend') return heroConf(",
               "if (state.currentPage === 'overview') renderOvTrend();",
               "renderOverview(ctx);\n        renderNow(ctx);\n        renderOvTrend(ctx);",
               "trendTabsLens = initLens(byId('trendTabs')",
               "trendRangeLens = initLens(byId('ovRangeSeg')",
               "var hide = (id === 'alerts' || id === 'overview');",
               "var hasGpu = !!(ctx && ctx.gpu && ctx.gpu.available);",
               "var hasNpu = !!(ctx && ctx.npu && ctx.npu.available);",
               "数据积累中", "ovFmt(metric, st0.avg)", "各网卡当前速率", "各磁盘当前吞吐", "传感器当前温度"):
        check(kw in js, "趋势实现包含：%s" % kw.replace("\n", " / "))
    check("if (name === 'ovTrend') return heroConf(OV_TREND[state.ovTrend] ? state.ovTrend : 'cpu');" in js,
          "趋势面板复用 heroConf 的历史序列与格式化口径")
    check("syncRangeControls(false);" in js and "trendRangeLens" in js
          and js.count("if (state.currentPage === 'overview') renderOvTrend();") >= 1
          and "if (state.currentPage === 'overview') {" in js
          and "if (changed) swapTrendChart();" in js,
          "概览隐藏顶栏范围，面板范围控件驱动并双向同步，历史加载后刷新面板")


# ---------- [11] 进程 / 容器表格与 Vitals 式详情抽屉 ----------

def test_process_table_and_drawer():
    print("[11] 进程 / 容器表格与详情抽屉（紧凑条形 · 彩色头像 · 趋势曲线）")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
    html = (ROOT / "package" / "app" / "www" / "index.html").read_text(encoding="utf-8")
    css = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")
    engine = (ROOT / "package" / "app" / "maibo" / "engine.py").read_text(encoding="utf-8")
    docker = (ROOT / "package" / "app" / "maibo" / "docker_client.py").read_text(encoding="utf-8")

    check(".tbar { display: inline-grid; grid-template-columns: 56px 56px; align-items: center; gap: 8px; justify-self: end; white-space: nowrap; }" in css,
          "表格条形与数值紧凑相邻（右对齐、固定 8px 间距；0.1.23 数值列固定宽）")
    check(".t-proc .trow { grid-template-columns: minmax(0, 1fr) 132px 104px 50px; }" in css,
          "CPU / 内存进程表使用固定数值列宽，数值位数变化不推动轨道")
    check(".tavatar {" in css and "background: color-mix(in srgb, var(--c) 22%, transparent);" in css
          and ".tag.tag-box {" in css,
          "彩色进程头像与容器标签样式就位")
    check(".dhero {" in css and ".dhero-card {" in css and ".dmini-card {" in css
          and ".dchart {" in css and ".dch-line {" in css and ".dch-area {" in css
          and ".dspark" not in css,
          "抽屉双主卡 / 迷你指标 / 趋势图样式就位，旧火花线样式移除")

    check('id="drawerHero"' in html and 'id="drawerMini"' in html and 'id="drawerCharts"' in html
          and "drawerSpark" not in html and "drawerSpark" not in js,
          "抽屉新增主卡 / 迷你指标 / 历史区容器，旧 drawerSpark 节点移除")

    for kw in ("function procIconInfo(name, kind, image)", "function procBrandOf(name, image)",
               "function procAvatarHtml(name, kindOrIsContainer, image)", "function dheroHtml(",
               "function dminiHtml(", "function dchartHtml(", "function renderDrawerCharts(data)",
               "function snapshotSizes()", "function coreUseText(cpuPct, cores)",
               "function clearDrawerBody()", "function setDrawerTiles(html)"):
        check(kw in js, "前端包含：%s" % kw.replace("function ", "").replace("(", "("))
    check("procHueClass" not in js and "procInitial" not in js and "PROC_HUES" not in js,
          "取消随机彩底首字母头像（删除哈希与首字母实现）")
    check("procAvatarHtml(p.name, false)" in js and "procAvatarHtml(c.name, 'container', c.image)" in js,
          "应用与进程子行用通用进程图标，容器表用品牌 / 通用容器图标")
    check("setDrawerHead('c-gray', pIconInfo.icon, pLabel" in js
          and "setDrawerHead('c-gray', cIconInfo.icon, cLabel" in js
          and "setDrawerHead('c-gray', svIconInfo.icon, svLabel" in js,
          "抽屉头部使用共享图标库（进程通用图标、容器 / 服务品牌 / 类型图标）")
    for kw in ("'内存', 'i-mem', 'c-mem'", "'CPU', 'i-cpu', 'c-cpu'", "'线程'", "'PID'",
               "'父进程'", "'运行时长'", "'累计流量'", "'创建于'", "'历史记录'",
               "历史积累中…", "个内核（共 ", "spark_mem", "renderDrawerCharts(data)",
               "dsecHtml('详细信息')"):
        check(kw in js, "抽屉实现包含：%s" % kw)
    check("平均 ' + fmt(sum / pts.length)" in js and "最低 ' + fmt(minV)" in js
          and "峰值 ' + fmt(maxV)" in js,
          "趋势图区分 CPU（平均 / 峰值）与内存（最低 / 峰值）统计口径")

    check("SPARK_BUCKETS = 120" in docker and "def resample_spark(points, now, value_index=1, n=SPARK_BUCKETS):" in docker
          and '"spark_mem": resample_spark(points, now, value_index=2)' in docker
          and 'dq.append((int(now), it["cpu_pct"], it["mem_bytes"]))' in docker,
          "容器近期序列同时记录 CPU 与内存并重采样为 120 桶")
    check("self._proc_sparks = {}" in engine and "def _record_proc_sparks(self, sample, now):" in engine
          and "self._record_proc_sparks(sample, now)" in engine
          and '"spark_mem": resample_spark(points, now, value_index=2)' in engine
          and "self._proc_sparks.clear()" in engine,
          "后端每 5 秒记录 top 进程 CPU / 内存，清空历史时同步清理")

    from maibo.docker_client import resample_spark
    now = 1000000
    pts = [(now - 120, 10.0, 1000.0), (now - 110, 20.0, 2000.0),
           (now - 30, None, 3000.0), (now - 5, 40.0, None)]
    cpu = resample_spark(pts, now, value_index=1)
    mem = resample_spark(pts, now, value_index=2)
    check(len(cpu) == 120 and len(mem) == 120 and cpu[:116] == [None] * 116,
          "重采样为固定 120 桶，空桶为 None")
    check(cpu[116] == 15.0 and mem[116] == 1500.0,
          "同一桶取有效样本平均（CPU 15.0 / 内存 1500.0）")
    check(cpu[119] == 40.0 and mem[119] == 3000.0,
          "None 值不参与平均（CPU 桶只计 40.0，内存桶只计 3000.0）")
    check(resample_spark([], now) == [], "空序列返回空数组")


# ---------- [12] 存储页重做 ----------

def test_storage_page():
    print("[12] 存储页重做：总览双卡 / 层级空间卡 / 物理磁盘表 / 应用读写 / 权限引导")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
    html = (ROOT / "package" / "app" / "www" / "index.html").read_text(encoding="utf-8")
    css = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")

    for needle in ('id="storageAlert"', 'class="st-tools"', 'class="st-top"', 'id="diskCapBar"',
                   'id="diskCapList"', 'id="storagePools"', 'id="diskTable"',
                   'id="storageAppsPanel"', 'id="storageApps"', 'id="smartPermBtn"',
                   'id="diskSmartNote"', 'data-info="storage_mode"', 'data-info="app_io"',
                   'data-info="today_io"', 'data-smode="simple"', 'data-smode="pro"'):
        check(needle in html, "存储页 HTML 含 %s" % needle)
    check(all(old not in html for old in ('id="storageSync"', 'id="storageModeHint"', 'id="diskList"',
                                          'class="store-modebar"', 'id="diskTempSub"', 'id="diskBusySub"')),
          "旧重建卡 / 模式条 / 磁盘一览 / 统计条节点已移除")
    check(html.count('data-perm-info="1"') >= 2
          and 'id="smartPermBtn" data-perm-info="1"' in html,
          "存储页与物理磁盘表均提供权限说明入口")

    for fn in ("function renderStorageAlert(arrays, vols)",
               "function renderStorageSummary(st, vols, disks, arrays)",
               "function renderStorageCapacity(st, vols)",
               "function renderDiskTable(st, vols, arrays, disks)",
               "function renderStoragePools(st, vols, arrays)",
               "function renderStorageApps(ctx)", "function jumpToPool(id)",
               "function storageSevRank(sev)", "function smartHealthShort(s)"):
        check(fn in js, "前端包含：%s" % fn)
    check(all(old not in js for old in ("function renderDiskBoard(", "function renderStorageSync(",
                                         "function smartStateInfo(", "var syncNodes")),
          "旧磁盘一览 / 独立重建卡 / 旧健康文案函数已移除")

    check("if (!offline && !arr.degraded && !sa) return;" in js
          and "data-jump-pool=" in js and "查看存储空间" in js
          and "host.dataset.sev = worst;" in js,
          "状态条只列离线 / 降级 / 同步阵列，按最严重级别着色并带跳转")
    check("vols || []).filter(function (v) { return v.kind !== 'system'; }" in js
          and "var poolVols = dataVols.length ? dataVols : (vols || []);" in js
          and "var sysVols = (vols || []).filter(function (v) { return v.kind === 'system'; });" in js,
          "容量总览仅合计数据存储空间，系统盘单列展示")
    check("<span class=\"tnum pro-only\">繁忙度' + infoBtn('busy') + '</span>'" in js
          and "(smartAny ? '<span class=\"pro-only\">健康</span><span class=\"tnum pro-only\">通电时长</span>' : '')" in js
          and "fmtPowerShort(sm.power_on_hours)" in js,
          "物理磁盘表：繁忙度带说明，健康 / 通电列仅 SMART 可读时出现")
    check("SMART 需系统权限 · 如何获取" in js and "无法读取的原因与获取方式" in js
          and "健康、寿命、通电时长与坏道计数" in js,
          "SMART 不可读时给出一处说明与获取方式，不逐行堆「需要系统权限」")
    check("if (!boxes.available || !items.length)" in js
          and "未检测到可用的容器引擎" in js
          and "当前容器环境没有提供磁盘读写统计" in js
          and "ranked.slice(0, 6)" in js and "另有 " in js
          and "ent('container', c.id)" in js,
          "应用读写：前 6 条排序展示，无引擎 / 无统计有空态，行点击进容器抽屉")
    check("jumpEl = t.closest('[data-jump-pool]')" in js
          and "jumpToPool(jumpEl.dataset.jumpPool)" in js
          and "target.classList.add('is-flash');" in js,
          "容量行 / 状态条共用 [data-jump-pool] 跳转并高亮目标卡片")
    check("'磁盘读写'" in js and "'累计磁盘'" in js
          and "'读 ' + (it.disk_read_mbps != null ? fmtRate(it.disk_read_mbps) : '—')" in js
          and "如何获取 SMART 数据" in js,
          "容器抽屉补充磁盘读写与累计磁盘行，磁盘抽屉补权限按钮")
    check("title: '权限说明：可读取项与需系统权限项'" in js
          and "界面里也没有单独开启它的开关" in js
          and "不会猜测或补 0" in js
          and "不申请 root 权限的原因" in js
          and "具体入口以你的系统版本为准" in js,
          "权限说明弹框说明当前边界、系统侧查看方式与不申请 root 的原因")
    check("function storageModeHintText(mode)" in js
          and "byId('storageModeHint')" not in js
          and "setText('storageModeHint'" not in js,
          "显示模式提示改为气泡与 title，旧提示行已移除")
    check("renderStorageAlert(arrays, vols);" in js and "renderStorageSummary(st, vols, disks, arrays);" in js
          and "renderStorageCapacity(st, vols);" in js and "renderDiskTable(st, vols, arrays, disks);" in js
          and "renderStoragePools(st, vols, arrays);" in js and "renderStorageApps(ctx);" in js,
          "renderStorage 按新顺序驱动六个渲染函数")
    check("infoBtn('sync')" in js and "pool-array" in js and "pa-prog" in js
          and "} else if (!arr && !isSys) {" in js,
          "空间卡内嵌阵列块（含同步进度与说明），系统盘不重复渲染单盘块")

    # 0.1.28 存储口径：单盘不标 RAID、单成员阵列不渲染 md 行、槽位只作阵列内编号
    collectors = (ROOT / "package" / "app" / "maibo" / "collectors.py").read_text(encoding="utf-8")
    engine = (ROOT / "package" / "app" / "maibo" / "engine.py").read_text(encoding="utf-8")
    check("function raidLabel(arr)" in js and "arr.single_disk ? '单盘' : levelLabel(arr.level)" in js
          and '"raid_label": "单盘" if single_disk else _md_level_label(level)' in collectors
          and "arr && !arr.single_disk" in js,
          "0.1.28 单盘按「单盘」呈现，不出现 RAID 字样与内核阵列名")
    check("multi = len(arr.get(\"members\") or []) > 1" in collectors
          and "d[\"slot\"] = mem.get(\"slot\") if multi else None" in collectors
          and "阵列槽位" in js and "' 槽位 '" not in js,
          "0.1.28 槽位只在多成员阵列下发并标为「阵列槽位」，单盘不显示")
    check("单盘 · 无冗余" in js and "这个存储空间只有 1 块硬盘" in js
          and "N 块成员" not in js,
          "0.1.28 成员与风险句改为单盘口径")
    check("storage[\"system_io\"] = system_io" in engine
          and "系统与其它进程（估算）" in js and "note" in engine,
          "0.1.28 应用磁盘读写新增「系统与其它进程（估算）」行（后端统一口径计算）")

    check(".st-alert {" in css and ".st-top { display: grid; grid-template-columns: minmax(0, 1.04fr) minmax(0, 1fr);" in css
          and ".dcap {" in css and ".dcap-list {" in css and ".pool-array {" in css
          and ".pa-prog {" in css and ".t-disc .trow {" in css and ".t-apps .trow {" in css,
          "存储页新结构样式（状态条 / 双卡 / 容量分段 / 层级卡 / 物理磁盘 / 应用表）就位")
    check(all(old not in css for old in (".synccard", ".synccapsule", ".syncfluid", ".disklist",
                                         ".diskrow", ".store-modebar")),
          "旧重建卡 / 磁盘一览 / 模式条样式已移除")
    check('[data-storage-mode="simple"] .pro-only { display: none !important; }' in css
          and "align-items: start; gap: 12px; }" in css
          and 'html[data-storage-mode="simple"] .t-disc .trow {' in css,
          "简约模式只隐藏 pro-only 列并收紧表格列模板，空间卡按内容高度排列")
    check("body.drawer-open .st-top { grid-template-columns: 1fr; }" in css
          and ".st-top { grid-template-columns: 1fr; }" in css
          and ".poolgrid { grid-template-columns: 1fr; gap: 10px; }" in css
          and ".st-alert-bar i, .pa-prog i, .dcap-seg i" in css,
          "响应式：抽屉挤压 / ≤900px 双卡单列、≤760px 空间卡单列，减弱动效覆盖")
    check(".t-disc.has-smart .trow { grid-template-columns: minmax(150px, 1.45fr)" in css
          and ".t-disc .trow { grid-template-columns: minmax(146px, 1.5fr) 70px 60px 84px minmax(112px, 1.2fr) 72px 72px 88px; min-width: 790px; }" in css,
          "物理磁盘表 8 列基础模板（min 790）与 10 列 SMART 模板")

    from maibo.docker_client import DockerError, DockerPoller, _calc_blkio, _container_item
    stats = {"blkio_stats": {"io_service_bytes_recursive": [
        {"op": "Read", "value": 1000}, {"op": "Write", "value": 2000}, {"op": "Total", "value": 3000}]}}
    check(_calc_blkio(stats) == (1000, 2000), "块设备累计字节按 op 汇总（Read / Write，忽略 Total）")
    check(_calc_blkio({"blkio_stats": {"io_service_bytes_recursive": [
        {"op": "read", "value": "10"}, {"op": "Write", "value": None}, {"op": "READ", "value": 5},
        {"op": "write", "value": -3}, {"op": "write", "value": 7}, None]}}) == (15, 7),
        "_calc_blkio 大小写不敏感，忽略非法 / 负值 / 非对象")
    check(_calc_blkio({}) == (None, None)
          and _calc_blkio({"blkio_stats": {"io_service_bytes_recursive": None}}) == (None, None)
          and _calc_blkio({"blkio_stats": {"io_service_bytes_recursive": [{"op": "Total", "value": 9}]}}) == (None, None),
          "缺少块设备统计时返回 (None, None)，不伪造 0")
    it0 = _container_item({"Id": "c" * 12, "Names": ["/immich"], "State": "running", "Image": "img:1"}, None)
    check(all(it0.get(k) is None for k in ("disk_read_bytes", "disk_write_bytes", "disk_read_mbps", "disk_write_mbps")),
          "容器条目默认带 4 个磁盘字段（None）")
    it1 = _container_item({"Id": "c" * 12, "Names": ["/immich"], "State": "running", "Image": "img:1"}, stats)
    check(it1["disk_read_bytes"] == 1000 and it1["disk_write_bytes"] == 2000 and it1["disk_read_mbps"] is None,
          "统计里有块设备数据时写入累计读写字节，速率留待轮询差分")

    class _StubClient:
        def __init__(self):
            self.blk = (1_000_000, 2_000_000)
            self.state = "running"
            self.fail = False

        def containers(self):
            if self.fail:
                raise DockerError("boom")
            return [{"Id": "a" * 64, "Names": ["/immich"], "State": self.state,
                     "Image": "immich:latest", "Status": "Up"}]

        def stats(self, cid):
            r, w = self.blk
            return {"blkio_stats": {"io_service_bytes_recursive": [
                {"op": "Read", "value": r}, {"op": "Write", "value": w}, {"op": "Total", "value": r + w}]},
                "cpu_stats": {}, "precpu_stats": {}, "memory_stats": {}, "pids_stats": {}}

    stub = _StubClient()
    poller = DockerPoller(stub, interval=5.0)
    poller.poll_once(now=1000.0)
    it = poller.snapshot()["items"][0]
    check(it["disk_read_bytes"] == 1_000_000 and it["disk_write_bytes"] == 2_000_000
          and it["disk_read_mbps"] is None and it["disk_write_mbps"] is None,
          "首次采样只有累计值，速率为 None（不伪造 0）")
    stub.blk = (11_000_000, 17_000_000)
    poller.poll_once(now=1005.0)
    it = poller.snapshot()["items"][0]
    check(it["disk_read_mbps"] == 2.0 and it["disk_write_mbps"] == 3.0,
          "第二次采样按时间差计算读写速率（2.0 / 3.0 MB/s）")
    stub.blk = (10_000_000, 16_000_000)
    poller.poll_once(now=1010.0)
    it = poller.snapshot()["items"][0]
    check(it["disk_read_mbps"] == 0.0 and it["disk_write_mbps"] == 0.0,
          "累计值回落时速率钳制为 0，不出现负值")
    stub.state = "exited"
    poller.poll_once(now=1015.0)
    stub.state = "running"
    stub.blk = (12_000_000, 20_000_000)
    poller.poll_once(now=1020.0)
    it = poller.snapshot()["items"][0]
    check(it["disk_read_mbps"] is None and it["disk_write_mbps"] is None,
          "容器停止后重新运行，首次采样不拿旧基线算速率")
    stub.fail = True
    poller.poll_once(now=1025.0)
    check(poller.snapshot()["available"] is False and poller._io_prev == {},
          "容器引擎读取失败时清空 IO 基线")


def test_alerts_page():
    print("[13] 告警页重做：总览单卡 / 每日分布 / 年度告警日历 / 规则网格 / 记录时间列")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
    html = (ROOT / "package" / "app" / "www" / "index.html").read_text(encoding="utf-8")
    css = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")
    a_start = html.index('id="page-alerts"')
    a_end = html.index('<footer class="foot">', a_start)
    alerts_html = html[a_start:a_end]

    for needle in ('class="panel glass al-summary"', 'id="alertRangeSeg"', 'id="alertTotal"',
                   'id="alertSub"', 'id="alertTrend"', 'id="alertTrendBars"', 'id="alertTrendMeta"',
                   'id="alertTrendAxis"', 'id="alertTrendEmpty"', 'id="alWorth"', 'id="alOngoing"',
                   'id="alOngoingSub"', 'id="al24"', 'id="alSevCritical"', 'id="alSevSevere"',
                   'id="alSevWarning"', 'class="al-sum-scope"', 'id="heatYearBtn"',
                   'id="heatYearBtnText"', 'id="heatRangeNote"', 'id="heatFactTotal"',
                   'id="heatFactActive"', 'id="heatFactPeak"', 'id="heatFactQuiet"',
                   'id="heatGrid"', 'id="heatScroll"', 'id="rulesCount"',
                   'class="rules al-rules" id="alertRules"', 'data-open-settings="rules"',
                   'id="alertRows"', 'id="alertPager"', 'class="alert-filters" id="alertFilters"',
                   'id="alertYearBtn"', 'id="alertYearText"', 'id="alertMonthBtn"',
                   'id="alertMonthText"', 'id="alertFilterClear"', 'id="alertFilterState"'):
        check(needle in alerts_html, "告警页 HTML 含 %s" % needle)
    check(all(old not in alerts_html for old in ('id="alertRangeHint"', 'class="alert-top"',
                                                 'class="statcard glass"', 'id="al30"', 'id="al30Days"',
                                                 'id="alRangeLabel"', 'id="heatMeta"',
                                                 'id="heatYearSeg"', 'id="heatYearSel"',
                                                 'id="heatDatePick"', 'id="heatYearLabel"',
                                                 'id="alertDateFilter"',
                                                 'class="store-modebar alert-rangebar"')),
          "旧范围提示条 / 4 统计卡 / 重复的第 4 卡 / 热力图 meta / 原生下拉与日期框已移除")
    check('id="heatTitle">年度告警日历</h2>' in alerts_html
          and all(('data-arange="%d"' % d) in alerts_html for d in (7, 30, 90, 180, 365))
          and alerts_html.count('class="seg') >= 5,
          "年度告警日历标题与 5 段范围按钮就位")
    check(alerts_html.count('class="hfact"') == 4
          and 'class="heat-legend"' in alerts_html
          and 'class="hl-ok"' in alerts_html and 'class="hl-na"' in alerts_html
          and 'class="hl-future"' in alerts_html and 'data-l="4"' in alerts_html
          and '每格 1 天' in alerts_html,
          "事实条 4 格与日历图例（正常 / 告警多 / 未监测 / 未到）就位")
    check('class="rules al-rules"' in alerts_html and '编辑规则' in alerts_html
          and '同一规则（按对象）每小时最多记录 1 次 · 保留近 1 年' in alerts_html,
          "规则面板头部计数 / 说明 / 编辑规则入口就位")

    check('function renderRules(rules) {' in js
          and "'<span class=\"tavatar rule-ico ' + v.cls" in js
          and 'rule-name' in js and 'rule-cond' in js and 'rule-off' in js
          and "rules.length + ' 条' + (offCount ? ' · ' + offCount + ' 条已停用' : ' · 全部启用')" in js,
          "renderRules 输出彩色图标 + 名称 / 条件 + 计数胶囊")
    check("if (rule === 'storage_cap') return { cls: 'c-disk', icon: 'i-rings' };" in js
          and "if (rule === 'array_degraded') return { cls: 'c-disk', icon: 'i-server' };" in js
          and "if (rule === 'disk_health') return { cls: 'c-disk', icon: 'i-shield' };" in js,
          "同类规则图标细分（容量 rings / 阵列 server / 盘健康 shield）")

    check('function renderAlertTrend(daily) {' in js
          and 'var gap = n <= 45 ? 3 : (n <= 90 ? 2 : (n <= 180 ? 1 : 0));' in js
          and 'bucketSize' not in js
          and "al-tbar' + (c ? ' has' : '') + (isToday ? ' is-today' : '')" in js
          and "setHTMLCached('alertTrendBars', html);" in js
          and "setHTMLCached('alertTrendAxis', axisHtml);" in js,
          "每日分布柱图：任何范围都按真实每日绘制（不再按周聚合）+ 今天标记 + 日期轴 + 缓存")
    check("'单日最多 ' + dayMax + ' 条 · ' + fmtDayLabel(dayPeak.ts, dayPeak.date)" in js
          and "'范围内暂无告警'" in js
          and 'renderAlertTrend(ovDaily);' in js
          and "var ovDaily = (a.daily && a.daily.length) ? a.daily" in js,
          "每日分布固定取近 30 天快照口径，峰值文案真实")
    check("setText('alertSub', subParts.join(' · '));" in js
          and "(ovSummary.days_with_events || 0) + ' 天有告警'" in js
          and "subParts.push('最近告警 ' + timeAgo(ovSummary.last_event_ts, now));" in js
          and "worthEl.classList.toggle('is-hot'" in js
          and "ongoingEl.classList.toggle('is-warn'" in js,
          "总览副句与 KPI 强调色由真实 summary 驱动")

    check('function fmtAlertTimeFull(ts) {' in js and 'function fmtAlertTime(ts, now) {' in js
          and "return '今天 ' + hm;" in js and "return '昨天 ' + hm;" in js
          and "return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + hm;" in js
          and "return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + hm;" in js,
          "fmtAlertTime 今天 / 昨天 / 同年 / 跨年格式与完整时间")
    check('<span>事件</span><span>时间</span><span class="tnum">类别</span>' in js
          and '<span>严重程度</span><span class="tnum">峰值</span>' in js
          and "(focusDay ? ' is-focusday' : '')" in js
          and "'<span class=\"pill warn\"><i></i>持续中</span>'" in js
          and "'<span class=\"pill is-ended\"><i></i>已恢复</span>'" in js
          and "'<span class=\"al-time\" title=\"' + esc(fmtAlertTimeFull(ev.started_at)) + '\">' + esc(fmtAlertTime(ev.started_at, now)) + '</span>'" in js
          and "<span class=\"tavatar ' + v.cls + '\" aria-hidden=\"true\">" in js,
          "记录表新增时间列、严重度列、分类头像、持续中高亮与中性已恢复状态")
    check('tdot' not in js[js.index('function renderAlertsPage() {'):js.index('function ackBadgeHtml(ev) {')],
          "记录表事件列不再用旧 tdot + 重复 kind 标签")

    check('function setHeatFacts(f) {' in js and "setFact('heatFactTotal'" in js
          and "setFact('heatFactActive'" in js and "setFact('heatFactPeak'" in js
          and "setFact('heatFactQuiet'" in js and 'function fmtQuietRange(from, to) {' in js
          and "'天 · 占已监测 ' + pctTxt" in js and "'天 · ' + fmtQuietRange(f.quiet.from, f.quiet.to)" in js,
          "年度日历事实条：总数 / 活跃天数与占比 / 单日峰值 / 最长无告警")
    check('var days = allDays;' in js
          and "d.date === todayStr ? ' is-today' : ''" in js
          and "' 年每日告警日历'" in js
          and "var noMsg = year + ' 年暂无告警数据';" in js,
          "年度日历整年渲染（含未到日期），今日格标记 is-today")
    check('function heatDateLabel(dateStr)' in js and "setText('heatMeta'" not in js
          and "byId('heatMeta')" not in js and "setText('alertRangeHint'" not in js
          and "setText('alRangeLabel'" not in js and "setText('al30'" not in js,
          "旧热力图 meta / 范围提示 / 重复统计卡写入逻辑已移除")

    check('.al-summary { display: grid; grid-template-columns: minmax(0, 1fr) minmax(256px, 292px);' in css
          and '.al-trend-bars { display: grid; grid-template-columns: repeat(var(--n, 30), minmax(0, 1fr));' in css
          and '.al-sum-side { display: flex; flex-direction: column;' in css
          and '.al-kpi-val.is-hot {' in css and '.al-kpi-val.is-warn {' in css,
          "总览单卡双栏、每日分布柱与 KPI 强调色样式就位")
    check('repeat(4, minmax(0, 1fr)); margin: 2px 0 12px;' in css
          and '--hm1: color-mix(in srgb, var(--red) 22%, var(--track));' in css
          and '--hm3: color-mix(in srgb, var(--red) 55%, var(--track));' in css
          and '--hm4: color-mix(in srgb, var(--red) 78%, var(--track));' in css
          and '.heat-legend i[data-l="4"] { background: var(--hm4); }' in css,
          "事实条 4 列与告警红 4 级柔和色阶（图例同源变量）")
    check('grid-template-columns: repeat(var(--gh-weeks, 53), minmax(0, 1fr));' in css
          and 'aspect-ratio: 1 / 1; border-radius: 24%;' in css
          and 'min-width: calc(var(--gh-weeks, 53) * var(--gh-min)' in css
          and '.gh-cell.is-today {' in css
          and '.gh-cell.is-blank { visibility: hidden; }' in css,
          "日历铺满宽度（1fr 列 + 正方形格 + 最小 9px 横滚）与今日环")
    check('.al-rules { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }' in css
          and '.al-rules .rule { display: flex;' in css
          and '.al-rules .rule-ico { width: 28px; height: 28px; border-radius: 9px;' in css
          and '.al-rules .rule.is-off { opacity: .6; }' in css
          and '.al-rules { grid-template-columns: repeat(2, minmax(0, 1fr)); }' in css
          and '.al-rules { grid-template-columns: 1fr; }' in css,
          "规则网格 3 / 2 / 1 列与彩色图标块样式")
    check('.t-alert .trow { grid-template-columns: minmax(0, 1.8fr) 104px 62px 72px 84px 88px 76px; min-width: 740px; }' in css
          and '.t-alert .trow.is-ongoing {' in css
          and ".t-alert .trow.is-ongoing::before {" in css
          and '.pill.is-ended {' in css
          and '.apg-btn { min-height: 24px; appearance: none; border: 1px solid transparent;' in css,
          "记录表 7 列模板（含严重度）、持续中竖条高亮、中性已结束与胶囊分页")
    check('.alert-filters #alertRangeSeg { width: 100%; }' in css
          and '.alert-filters #alertRangeSeg .seg { flex: 1 1 0; justify-content: center; padding: 4px 2px; font-size: 11px; }' in css
          and 'body.drawer-open .al-summary { grid-template-columns: minmax(0, 1fr); }' in css
          and '.hfact:nth-child(3) { border-left: 0; }' in css
          and '.typestack i, .typelegend .tlrow, .gh-cell, .al-tbar i,' in css,
          "响应式：≤760 记录范围分段满宽、抽屉挤压单列、事实条 2 列、减弱动效覆盖")
    check(all(old not in css for old in ('.alert-top', '.rules-grid', '.store-modebar',
                                         '.heat-controls', '.heat-meta',
                                         'color-mix(in srgb, var(--disk) 28%, var(--track))')),
          "旧 hero / 规则网格 / 橙阶热力图 / 旧提示条样式已移除")
    check('告警页的热力图按自然年' not in js
          and '年度告警日历按自然年显示，每格一天' in js
          and "desc: '规则 · 年度日历 · 记录'" in js
          and 'data-tip="告警规则 · 年度日历 · 记录"' in html,
          "可见文案与提示统一为「年度告警日历」")


def test_alerts_page_v2():
    print("[14] 告警页第二轮：整年日历四态 / 真实每日分布 / 年份与日期跳转 / 当天清单 / 记录筛选")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
    html = (ROOT / "package" / "app" / "www" / "index.html").read_text(encoding="utf-8")
    css = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")
    alerts_py = (ROOT / "package" / "app" / "maibo" / "alerts.py").read_text(encoding="utf-8")
    engine_py = (ROOT / "package" / "app" / "maibo" / "engine.py").read_text(encoding="utf-8")
    server_py = (ROOT / "package" / "app" / "server.py").read_text(encoding="utf-8")
    a_start = html.index('id="page-alerts"')
    a_end = html.index('<footer class="foot">', a_start)
    alerts_html = html[a_start:a_end]

    # ---- 后端：整年日历与记录筛选 ----
    check("def heatmap(self, year=None, now=None, monitored_since=None):" in alerts_py
          and '"monitored": monitored,' in alerts_py
          and '"monitored_days": monitored_days,' in alerts_py
          and '"range_from": range_from,' in alerts_py
          and '"range_to": today.strftime("%Y-%m-%d"),' in alerts_py,
          "heatmap 返回整年日期 + monitored / future 标记与有记录起止边界")
    check("coverage_day = _day_ts(coverage_from) if coverage_from else None" in alerts_py
          and "earliest_day = first_day if earliest_day is None else min(earliest_day, first_day)" in alerts_py
          and "min_year = min(current_year, datetime.fromtimestamp(earliest_day).year)" in alerts_py
          and "year_set = set(range(current_year, min_year - 1, -1))" in alerts_py
          and "for y in sorted(year_set, reverse=True):" in alerts_py,
          "年份下拉限定在最早有记录年份 → 当前年（不无限展开），并包含显式请求的年份")
    check("def summary(self, days=30, now=None, limit=100, offset=0, date=None, rules=None," in alerts_py
          and "where_parts.append(\"e.started_at >= ? AND e.started_at < ?\")" in alerts_py
          and 'where_parts.append("e.rule IN (%s)" % ",".join("?" * len(rule_list)))' in alerts_py
          and '"filtered_total": filtered_total,' in alerts_py
          and '"month": str(month) if month else None,' in alerts_py
          and '"year": str(year) if year else None}' in alerts_py,
          "summary 支持按日期 / 月份 / 年份与按规则筛选并返回筛选后条数")
    check("def alerts_query(self, days=30, limit=100, offset=0, date=None, rules=None, month=None," in engine_py
          and "self.alerts.summary(days=days, limit=limit, offset=offset, date=date," in engine_py
          and "since = self.history.first_sample_ts" in engine_py
          and "return self.alerts.heatmap(year=year, monitored_since=since)" in engine_py,
          "engine 透传筛选参数并把首次采样时间作为监测起点")
    check('raw_date = (qs.get("date") or [""])[0].strip()' in server_py
          and 'if raw_date and not re.match(r"^\\d{4}-\\d{2}-\\d{2}$", raw_date):' in server_py
          and 'rules = [r for r in (qs.get("rule") or [""])[0].split(",")' in server_py
          and "date=raw_date or None, rules=rules," in server_py,
          "/api/alerts 解析并校验 date 与 rule 查询参数")

    # ---- 前端：真实每日分布 ----
    check("var gap = n <= 45 ? 3 : (n <= 90 ? 2 : (n <= 180 ? 1 : 0));" in js
          and "var pct = c > 0 ? Math.max(8, Math.round(c / dayMax * 100)) : 0;" in js
          and "function fmtAxisDay(ts) {" in js
          and "'<span>' + esc(fmtAxisDay(first.ts)) + '</span><span>' + esc(fmtAxisDay(mid.ts))" in js,
          "每日分布任何范围都按真实每日绘制 + 首 / 中 / 尾日期轴")
    check("'每日告警分布（按天，共 ' + n + ' 天）· '" in js,
          "每日分布无障碍标签说明按天绘制")

    # ---- 前端：整年日历四态 ----
    check("var days = allDays;" in js
          and "var monitored = d.monitored !== false && !future;" in js
          and "cls += ' is-future';" in js and "cls += ' is-na';" in js
          and "cls += ' is-alert';" in js and "cls += ' is-ok';" in js
          and "var tipTxt = future ? '未到' : (!monitored ? '未监测' : (cnt ? cnt + ' 条告警' + sevTxt : '无告警'));" in js,
          "日历整年渲染并区分未到 / 未监测 / 正常 / 告警四态")
    check("var activeDays = 0, monitoredDays = 0, maxC = 0, peakDate = '';" in js
          and "if (mon) {" in js
          and "daysCount: monitoredDays," in js
          and "var pctTxt = f.activeDays > 0 ? (pct < 1 ? '<1%' : Math.round(pct) + '%') : '0%';" in js,
          "事实条按已监测天数统计，占比小于 1% 显示 <1%")
    check("data-state=\"' + cellState" in js
          and "var cellState = cell.dataset.state || 'ok';" in js
          and "cellState === 'na' ? '未监测' : (cellState === 'future' ? '未到'" in js,
          "格子状态写入 data-state，悬停提示区分未监测 / 未到")

    # ---- 前端：自绘年份浮层与记录侧年月 ----
    check("function openPickPop(trigger, buildHtml, onPick, opts) {" in js
          and "pop.className = 'pick-pop' + (opts && opts.className ? ' ' + opts.className : '');" in js
          and "closePickPop(true);" in js
          and "positionPickPop(trigger, pop);" in js,
          "自绘选择器浮层组件（胶囊触发器 + 浮层卡 + 样式变体 + 焦点归还）")
    check("function yearOptionHtml(y, selected, months) {" in js
          and "'<span class=\"po-bars\" aria-hidden=\"true\">' + bars + '</span></button>'" in js
          and "if (c > 0) p = max > 0 ? Math.max(18, Math.round(c / max * 100)) : 18;" in js,
          "年份浮层带 12 格月度强度条")
    check("function recordMonthPopHtml() {" in js
          and "'<div class=\"pick-months\">' + cells + '</div>'" in js
          and "aria-label=\"' + m + ' 月' + (c ? ' ' + c + ' 条告警' : ' 无告警记录') + '\"" in js,
          "记录侧月份浮层为 12 宫格并带当月条数")
    check("function focusHeatDate() {" in js
          and "state.heatFocusDate = null;" in js
          and "cell.classList.add('is-focus');" in js,
          "日历定位高亮当天格仍在")

    # ---- 前端：点击某天列出当天告警 ----
    check("function openHeatDay(dateStr, count) {" in js
          and "api('api/alerts?days=365&limit=50&date=' + encodeURIComponent(dateStr))" in js
          and "confirmLabel: '在记录中查看'" in js
          and "onConfirm: function () { applyAlertFilterMonth(dateStr); }" in js
          and "openHeatDay(cell.dataset.date, cnt);" in js,
          "点击有告警的一天打开当天清单弹框并可跳到该月记录")
    check("data-alert-ev=\"' + esc(ev.id)" in js
          and "var heatDayItem = t.closest('[data-alert-ev]');" in js
          and "if (evId) openEntity(ent('alert', evId));" in js,
          "当天清单条目可点开对应告警详情抽屉")

    # ---- 前端：记录筛选 ----
    check("var ALERT_CATEGORIES = [" in js
          and "{ key: 'temp', label: '温度', rules: ['temp_high', 'disk_temp'] }" in js
          and "{ key: 'disk', label: '磁盘', rules: ['disk_write', 'storage_cap', 'array_degraded', 'disk_health'] }" in js
          and "function ruleCategoryLabel(rule) {" in js
          and "esc(ruleCategoryLabel(ev.rule))" in js,
          "记录类别分组（温度 / CPU / 内存 / 磁盘 / 网络）与「类别」列口径一致")
    check("function setAlertFilter(patch, keepFocusDay) {" in js
          and "state.alertFilter = next;" in js
          and "state.alertPage = 1;" in js
          and "if (f.month) url += '&month=' + encodeURIComponent(f.month);" in js
          and "else if (f.year) url += '&year=' + encodeURIComponent(f.year);" in js
          and "if (fRules.length) url += '&rule=' + encodeURIComponent(fRules.join(','));" in js
          and "payload.filtered_total != null ? Number(payload.filtered_total)" in js
          and "state.alertsFilterKey === alertFilterKey()" in js,
          "记录筛选走服务端参数、分页总数按筛选后条数")
    check("function renderAlertFilters() {" in js
          and "syncAlertCatLens(cat);" in js
          and "clear.hidden = !(cat || f.year || f.month);" in js
          and "'已筛选：' + parts.join(' · ')" in js
          and "emptyStateHtml('当前筛选下没有告警记录'" in js,
          "筛选条状态回显、清除按钮与筛选空态文案")

    # ---- 前端：筛选切换就地软更新，不整页重绘 ----
    check("function renderAlertRecords() {" in js
          and "setAlertsUpdating(loading && !fresh);" in js
          and "function setAlertsUpdating(on) {" in js
          and "card.classList.toggle('is-updating', !!on);" in js,
          "记录表独立渲染 + 更新中状态标记")
    check("function setAlertFilter(patch, keepFocusDay) {" in js
          and "renderAlertsPage();" not in js.split("function setAlertFilter(patch, keepFocusDay) {")[1].split("function clearAlertFilter()")[0]
          and "renderAlertRecords();" in js.split("function setAlertFilter(patch, keepFocusDay) {")[1].split("function clearAlertFilter()")[0]
          and "renderAlertsPage();" not in js.split("function setAlertRange(days) {")[1].split("function loadAlerts(opts) {")[0]
          and "renderAlertRecords();" in js.split("function setAlertRange(days) {")[1].split("function loadAlerts(opts) {")[0]
          and "renderAlertsPage();" not in js.split("function clearAlertFilter() {")[1].split("function applyAlertFilterMonth(dateStr) {")[0],
          "切换类别 / 年月 / 时间范围只重绘记录区，总览与日历不参与")
    check("function applyHeatFocusMonth() {" in js
          and "el.classList.toggle('is-on', !!m && Number(el.dataset.m) === m);" in js
          and "data-m=\"' + m + '\"" in js
          and "(state.heatFocusMonth || 0) + ':'" not in js,
          "日历月份高亮改为类名切换，不再重建整年格子")
    check("function ruleStatsSig(list) {" in js
          and "state.ruleStatsSig" in js and "state.rulesSig" in js
          and "if (rulesChanged) {" in js,
          "规则与规则统计只在内容变化时重绘")

    # ---- 前端：类别筛选与时间范围共用分段胶囊 ----
    check('class="lens-seg mini" id="alertFilterCats"' in alerts_html
          and alerts_html.count('data-af-cat=') == 6
          and '<span class="lens" aria-hidden="true"></span>' in alerts_html
          and "initLens(byId('alertFilterCats')" in js
          and "alertCatLens = initLens" in js
          and "function syncAlertCatLens(cat) {" in js
          and "alertCatLens.current() !== active" in js,
          "类别筛选改用与时间范围同一套分段胶囊（同一指示块与时长）")
    check(".alert-filters .lens-seg.mini .seg:hover { color: var(--ink); }" in css
          and "transition: transform var(--dur-4) var(--ease-spring), width var(--dur-4) var(--ease-spring);" in css
          and "transition: color var(--dur-3) var(--ease-standard), transform var(--dur-2) var(--ease-spring);" in css
          and ".tablecard.is-updating .trow { opacity: .45;" in css
          and "@keyframes alUpdateSweep" in css
          and ".al-update {" in css
          and ".af-chip" not in css,
          "筛选胶囊动效统一 + 记录区软更新样式就位（旧芯片样式已移除）")

    # ---- HTML / CSS ----
    check('id="heatYearBtn"' in alerts_html and 'id="heatRangeNote"' in alerts_html
          and 'id="alertFilterCats"' in alerts_html
          and 'data-af-cat="disk"' in alerts_html
          and 'id="alertYearBtn"' in alerts_html and 'id="alertMonthBtn"' in alerts_html
          and 'id="alertFilterClear"' in alerts_html
          and 'id="alertFilterState"' in alerts_html
          and 'id="alertTableCard"' in alerts_html
          and 'class="al-update"' in alerts_html,
          "日历工具条与记录筛选条结构就位")
    check("--hm-ok: color-mix(in srgb, var(--net) 18%, var(--track));" in css
          and "--hm-na: color-mix(in srgb, var(--ink) 7%, var(--track));" in css
          and "--hm-future: transparent;" in css
          and ".gh-cell.is-ok { background: var(--hm-ok); }" in css
          and ".gh-cell.is-na { background: var(--hm-na); }" in css
          and ".gh-cell.is-future { background: var(--hm-future);" in css
          and ".heat-legend i.hl-ok {" in css and ".heat-legend i.hl-na {" in css
          and ".heat-legend i.hl-future {" in css,
          "日历四态配色与图例色块就位（正常绿 / 未监测灰 / 未到空心）")
    check("width: calc(100% - var(--gh-dows) - var(--gh-dows-gap));" in css
          and "margin-left: calc(var(--gh-dows) + var(--gh-dows-gap));" in css,
          "月份标签行与格区同宽，末列不再被面板右缘顶住")
    check(".hfact[data-k=\"total\"] .hfact-v" in css
          and ".hfact[data-k=\"active\"] .hfact-v" in css
          and ".hfact[data-k=\"quiet\"] .hfact-v" in css
          and ".heat-tools { display: flex;" in css
          and ".hd-item {" in css
          and ".al-trend-axis { display: flex;" in css,
          "事实条语义配色、日历工具条、筛选胶囊与当天清单样式就位")


def test_alerts_filter_runtime():
    print("[15] 告警记录筛选与整年日历：按日期 / 按规则 / 监测状态运行时行为")
    with tempfile.TemporaryDirectory(prefix="maibo-filter-") as tmp:
        e = AlertEngine(os.path.join(tmp, "f.db"), now=1798000000)
        e.set_rules({})

        def insert(rule, ts, title, sid="obj"):
            return e._insert_event(rule, title, "对象", "类型", sid, 1.0, "GB", 5, ts,
                                   "detail", now=ts)

        day1 = 1773100000  # 2026-03-10 附近
        day1b = day1 + 3600
        day2 = day1 + 86400  # 次日
        id_a = insert("temp_high", day1, "温度超过")
        id_b = insert("disk_write", day1b, "磁盘写入量偏高")
        id_c = insert("net_io", day2, "网络流量偏高")

        s_all = e.summary(365, now=1798000000)
        check(s_all["filtered_total"] == 3 and s_all["summary"]["total"] == 3,
              "无筛选时筛选条数与范围总数一致")

        day_str = time.strftime("%Y-%m-%d", time.localtime(day1))
        s_day = e.summary(365, now=1798000000, date=day_str)
        check(s_day["filtered_total"] == 2
              and {x["id"] for x in s_day["events"]} == {id_a, id_b},
              "按日期筛选只返回当天开始的事件")
        check(s_day["summary"]["total"] == 3,
              "按日期筛选不改变范围口径的总数（顶部总览仍是范围数）")
        check(s_day["filters"]["date"] == day_str, "筛选条件回显日期")

        s_rule = e.summary(365, now=1798000000, rules=["temp_high", "net_io"])
        check(s_rule["filtered_total"] == 2
              and {x["id"] for x in s_rule["events"]} == {id_a, id_c},
              "按规则筛选只返回命中规则的记录")
        check(s_rule["filters"]["rules"] == ["temp_high", "net_io"], "筛选条件回显规则列表")

        s_both = e.summary(365, now=1798000000, date=day_str, rules=["temp_high"])
        check(s_both["filtered_total"] == 1 and s_both["events"][0]["id"] == id_a,
              "日期与规则筛选可叠加")
        expect_value_error(lambda: e.summary(365, now=1798000000, date="2026/03/10"),
                           "非法日期格式报错")

        hm = e.heatmap(2026, now=1798000000, monitored_since=day2 - 3600)
        check(len(hm["days"]) == 365, "年度日历返回整年 365 天")
        day1_date = day_str
        d1 = next(d for d in hm["days"] if d["date"] == day1_date)
        d2 = next(d for d in hm["days"] if d["date"] == time.strftime("%Y-%m-%d", time.localtime(day2)))
        check(d1["count"] == 2 and d1["monitored"] is True,
              "有告警的日期即使早于监测起点也算已监测")
        check(d1["future"] is False, "过去日期不带 future 标记")
        future_days = [d for d in hm["days"] if d["future"]]
        check(len(future_days) > 0 and all(d["monitored"] is False for d in future_days),
              "未来日期标记为未到且不计入监测")
        check(hm["range_from"] == hm["range_from"] and hm["range_to"] >= hm["range_from"],
              "日历返回有记录起止边界")
        check(hm["monitored_days"] >= 1 and hm["monitored_days"] <= 365,
              "日历返回已监测天数")
        hm2 = e.heatmap(2026, now=1798000000, monitored_since=day1 - 86400 * 30)
        check(hm2["monitored_days"] >= hm["monitored_days"],
              "监测起点更早时已监测天数不减少")
        e.close()


def test_alerts_page_v3():
    print("[16] 告警页第三轮：严重程度三级 / 自绘年月浮层 / 范围作用域 / 统一空态 / 日历角标 / 规则统计")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
    html = (ROOT / "package" / "app" / "www" / "index.html").read_text(encoding="utf-8")
    css = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")
    alerts_py = (ROOT / "package" / "app" / "maibo" / "alerts.py").read_text(encoding="utf-8")
    rules_py = (ROOT / "package" / "app" / "maibo" / "rules.py").read_text(encoding="utf-8")
    server_py = (ROOT / "package" / "app" / "server.py").read_text(encoding="utf-8")
    a_start = html.index('id="page-alerts"')
    a_end = html.index('<footer class="foot">', a_start)
    alerts_html = html[a_start:a_end]

    # ---- 后端：严重程度分级 ----
    check('SEVERITY_ORDER = ("critical", "severe", "warning")' in rules_py
          and "SEVERITY_LABELS = {\"critical\": \"故障\", \"severe\": \"严重\", \"warning\": \"警告\"}" in rules_py
          and 'SEVERITY_FIELDS = {' in rules_py
          and '"type": "enum",' in rules_py,
          "严重程度三级定义（故障 / 严重 / 警告）与枚举型字段规格")
    check('RULE_SEVERITY = {' in rules_py
          and '"array_degraded": "critical",' in rules_py
          and '"disk_health": "critical",' in rules_py
          and '"temp_high": "severe",' in rules_py
          and '"mem_low": "severe",' in rules_py
          and '"cpu_high": "warning",' in rules_py,
          "规则级默认分级：故障 / 严重 / 警告各归其位")
    check('"severity": sev,' in rules_py
          and '"severity_label": SEVERITY_LABELS.get(sev, "警告"),' in rules_py
          and 'fields.append(dict(SEVERITY_FIELDS, default=RULE_SEVERITY.get(rid, "warning")))' in rules_py
          and 'if spec["type"] == "enum":' in rules_py,
          "生效规则输出严重程度与标签，管理员可覆盖枚举字段")
    check('severity TEXT,' in alerts_py
          and 'def _ensure_columns(conn):' in alerts_py
          and 'ALTER TABLE alert_events ADD COLUMN severity TEXT' in alerts_py
          and 'def _severity_for(self, rule_id, title, stored=None):' in alerts_py
          and 'TWO_TIER_RULES = ("disk_temp", "storage_cap")' in alerts_py
          and 'd["severity_label"] = SEVERITY_LABELS.get(d["severity"], "警告")' in alerts_py,
          "告警事件落库严重程度并兼容旧库补列，两档规则升一级")
    check('"severity_counts": severity_counts,' in alerts_py
          and '"rule_stats": rule_stats,' in alerts_py
          and 'GROUP BY rule", (now - 30 * 86400,)' in alerts_py
          and '"sev": day_sev.get(ts, ""),' in alerts_py
          and '"year_months": [{"year": y, "months": year_months.get(y, [0] * 12)}' in alerts_py,
          "分级统计 / 规则近 30 天统计 / 日历每日最高级别 / 各年逐月计数")
    check('raw_month = (qs.get("month") or [""])[0].strip()' in server_py
          and 'if raw_month and not re.match(r"^\\d{4}-\\d{2}$", raw_month):' in server_py
          and 'raw_year = (qs.get("year") or [""])[0].strip()' in server_py
          and 'month=raw_month or None, year=raw_year or None' in server_py,
          "/api/alerts 支持并校验 month / year 查询参数")

    # ---- 前端：严重程度贯通 ----
    check("var SEV_LABELS = { critical: '故障', severe: '严重', warning: '警告' };" in js
          and "function sevLabel(sev) {" in js
          and "function sevBadge(sev) {" in js
          and "function sevDot(sev) {" in js
          and "function isTopSeverity(sev) {" in js
          and "return sev === 'critical' || sev === 'severe';" in js,
          "前端严重程度工具函数与紧急提醒判定（故障 + 严重 = 最高两级）")
    check('id="alSevCritical"' in alerts_html and 'id="alSevSevere"' in alerts_html
          and 'id="alSevWarning"' in alerts_html
          and 'class="al-sev"' in alerts_html
          and "setText('alSevCritical'" in js
          and "setText('alSevWarning'" in js,
          "总览卡严重程度分布（故障 / 严重 / 警告计数）")
    check("'<span>严重程度</span><span class=\"tnum\">峰值</span>" in js
          and "sevBadge(ev.severity)" in js
          and "sevBadge(r.severity)" in js
          and "'<span class=\"ni-top\">' + sevDot(ev.severity) +" in js
          and "['严重程度', sevLabel(sev)]," in js,
          "严重程度贯通记录表 / 规则卡 / 通知中心 / 详情抽屉")
    check("var sev = d.sev || '';" in js
          and "data-sev=\"' + esc(sev) + '" in js
          and "if (sev && cnt) txt += ' · ' + sevLabel(sev);" in js
          and '<i class="gh-sev"></i>' not in js
          and ".gh-sev {" not in css
          and ".gh-cell[data-sev=" not in css,
          "年度日历不再画格内严重度角标（严重度只留在提示与当天清单文字里）")

    # ---- 前端：自绘浮层与范围作用域 ----
    check('<select' not in alerts_html and 'type="date"' not in alerts_html
          and 'class="pick-trigger" id="heatYearBtn"' in alerts_html
          and 'class="pick-trigger" id="alertYearBtn"' in alerts_html
          and 'class="pick-trigger" id="alertMonthBtn"' in alerts_html,
          "告警页不再使用原生 select / date，三个自绘触发器就位")
    check(".pick-pop {" in css
          and ".pick-opt.on::before {" in css
          and ".po-bars i { width: 4px; height: 13px;" in css
          and ".pick-months { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr));" in css
          and ".pm-cell.on {" in css,
          "浮层卡 / 选中胶囊 + 左侧指示条 / 月度强度条 / 12 宫格月份样式")
    check("e.key === 'ArrowDown' || e.key === 'ArrowUp'" in js
          and "closePickPop(true);" in js
          and "pickTrigger.focus()" in js,
          "浮层支持 ↑↓ 移动、Esc 关闭并把焦点归还触发器")
    check(alerts_html.index('id="alertRangeSeg"') > alerts_html.index('id="alertFilters"')
          and "setText('alertKicker', '告警 · 近 30 天');" in js
          and 'class="al-sum-scope">近 30 天口径</span>' in alerts_html
          and "var ovSummary = a.summary || (full && full.days === 30 ? full.summary : null);" in js,
          "范围控件下移到记录面板，总览固定近 30 天口径")
    check("function clearAlertFilter() {" in js
          and "state.alertFilter = { cat: '', year: '', month: '' };" in js
          and "state.heatFocusMonth = next.month ? Number(next.month.slice(5, 7)) : null;" in js,
          "清除筛选与年月联动（记录侧换年月 → 日历定位该年并高亮该月）")
    check("function applyAlertFilterMonth(dateStr) {" in js
          and "state.alertFocusDate = s;" in js
          and "(focusDay ? ' is-focusday' : '')" in js
          and ".t-alert .trow.is-focusday {" in css
          and "class=\"gh-month' + (Number(state.heatFocusMonth) === m ? ' is-on' : '')" in js,
          "日历下钻到某天：记录表切到该月并高亮当天行")

    # ---- 前端：统一空态与规则统计 ----
    check("function emptyStateHtml(title, sub, acts) {" in js
          and "function rulesCountText() {" in js
          and "emptyStateHtml('近 30 天没有告警'" in js
          and "emptyStateHtml('当前筛选下没有告警记录'" in js
          and ".al-empty { display: flex;" in css
          and ".al-empty-acts { display: flex;" in css
          and 'id="alertTrendEmpty"' in alerts_html,
          "分布 / 日历 / 记录三处共用统一空态块（图标 + 结论 + 出口）")
    check("var stats = state.ruleStats || {};" in js
          and "'近 30 天 ' + (Number(st.count) || 0) + ' 次 · 最近 ' + fmtDayLabel(st.last_ts)" in js
          and "state.ruleStats = ruleStatsMap(data.rule_stats);" in js
          and "function ruleStatsMap(list) {" in js
          and ".rule-stat { font-size: 10.5px;" in css,
          "规则卡显示近 30 天触发次数与最近一次触发时间")
    check("--sev-warn: #E8A317;" in css
          and "--sev-warn: #F0B429;" in css
          and ".sev-critical { --sev: var(--red); }" in css
          and ".sev-severe { --sev: var(--disk); }" in css
          and ".sev-warning { --sev: var(--sev-warn); }" in css,
          "严重程度语义 token 浅 / 深两套（红 / 橙 / 黄）")


def test_alerts_severity_runtime():
    print("[17] 严重程度与年月筛选运行时行为")
    with tempfile.TemporaryDirectory(prefix="maibo-sev-") as tmp:
        e = AlertEngine(os.path.join(tmp, "s.db"), now=1798000000)
        e.set_rules({})

        # 生效规则带严重程度与标签
        rules = {r["id"]: r for r in e.rules()}
        check(rules["array_degraded"]["severity"] == "critical"
              and rules["array_degraded"]["severity_label"] == "故障", "阵列降级为故障")
        check(rules["disk_health"]["severity"] == "critical", "硬盘健康为故障")
        check(rules["temp_high"]["severity"] == "severe"
              and rules["temp_high"]["severity_label"] == "严重", "温度超过为严重")
        check(rules["cpu_high"]["severity"] == "warning", "CPU 占用为警告")

        # 管理员可覆盖分级
        e.set_rules({"temp_high": {"severity": "critical"}})
        rules2 = {r["id"]: r for r in e.rules()}
        check(rules2["temp_high"]["severity"] == "critical", "管理员可把温度规则改为故障")
        e.set_rules({})
        rules3 = {r["id"]: r for r in e.rules()}
        check(rules3["temp_high"]["severity"] == "severe", "恢复默认分级")

        # 非法分级被拒绝
        try:
            sanitize_overrides({"temp_high": {"severity": "fatal"}})
            raise AssertionError("非法严重程度应当报错")
        except ValueError:
            check(True, "非法严重程度被拒绝")
        e.set_rules({"temp_high": {"severity": "fatal"}})
        rules_bad = {r["id"]: r for r in e.rules()}
        check(rules_bad["temp_high"]["severity"] == "severe", "非法分级不生效，保持原值")

        # 事件落库并带标签（时间落在近 30 天窗口内，便于验证 rule_stats）
        ts = 1798000000 - 86400
        id_crit = e._insert_event("array_degraded", "阵列降级", "阵列", "RAID", "raid",
                                  1.0, "", 1, ts, "detail", now=ts)
        id_warn = e._insert_event("cpu_high", "CPU 占用偏高", "进程", "进程", "proc",
                                  1.0, "%", 90, ts, "detail", now=ts)
        evs = {x["id"]: x for x in e.summary(365, now=1798000000)["events"]}
        check(evs[id_crit]["severity"] == "critical"
              and evs[id_crit]["severity_label"] == "故障", "故障事件带正确分级")
        check(evs[id_warn]["severity"] == "warning"
              and evs[id_warn]["severity_label"] == "警告", "警告事件带正确分级")

        # 分级统计
        s = e.summary(365, now=1798000000)
        check(s["severity_counts"]["critical"] == 1
              and s["severity_counts"]["warning"] == 1
              and s["severity_counts"]["severe"] == 0,
              "summary 返回三级分级统计")

        # 规则统计（近 30 天）
        stats = {x["rule"]: x for x in s["rule_stats"]}
        check(stats.get("array_degraded", {}).get("count") == 1
              and stats.get("array_degraded", {}).get("last_ts") == ts,
              "rule_stats 给出近 30 天次数与最近触发时间")

        # 两档阈值规则达到「告警」档升为严重
        id_two = e._insert_event("disk_temp", "硬盘温度告警", "硬盘", "硬盘", "disk",
                                 1.0, "°C", 60, ts, "detail", now=ts)
        id_two_low = e._insert_event("disk_temp", "硬盘温度偏高", "硬盘", "硬盘", "disk",
                                     1.0, "°C", 50, ts, "detail", now=ts)
        s2 = e.summary(365, now=1798000000)
        by_id = {x["id"]: x for x in s2["events"]}
        check(by_id[id_two]["severity"] == "severe", "两档规则达告警档升为严重")
        check(by_id[id_two_low]["severity"] == "warning", "两档规则留意档仍为警告")

        # 按月 / 按年筛选
        month_str = time.strftime("%Y-%m", time.localtime(ts))
        year_str = time.strftime("%Y", time.localtime(ts))
        s_month = e.summary(365, now=1798000000, month=month_str)
        check(s_month["filtered_total"] == 4
              and s_month["filters"]["month"] == month_str,
              "按月筛选命中当月记录并回显筛选条件")
        s_year = e.summary(365, now=1798000000, year=year_str)
        check(s_year["filtered_total"] == 4
              and s_year["filters"]["year"] == year_str,
              "按年筛选命中当年记录并回显筛选条件")
        s_other = e.summary(365, now=1798000000, year="2001")
        check(s_other["filtered_total"] == 0, "按年筛选无记录时返回 0 条")
        try:
            e.summary(365, now=1798000000, year="1999")
            raise AssertionError("越界年份应当报错")
        except ValueError:
            check(True, "越界年份被拒绝")
        expect_value_error(lambda: e.summary(365, now=1798000000, month="2026/03"),
                           "非法月份格式报错")
        expect_value_error(lambda: e.summary(365, now=1798000000, year="20x6"),
                           "非法年份格式报错")

        # 日历：每日最高级别 + 各年逐月计数
        hm = e.heatmap(int(year_str), now=1798000000, monitored_since=ts - 86400)
        day = next(d for d in hm["days"] if d["date"] == time.strftime("%Y-%m-%d", time.localtime(ts)))
        check(day["sev"] == "critical", "日历格带当天最高严重级别")
        ym = next((x for x in hm["year_months"] if x["year"] == int(year_str)), None)
        check(ym is not None and sum(ym["months"]) == 4, "日历返回各年逐月计数")
        e.close()


def test_overview_motion_and_ring_hover():
    print("[18] 概览动效统一（分段滑动 + 趋势图淡入）与此刻圆环悬停标记")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
    css = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")
    # 分段控件：指示块位置不变时不重写样式，避免把滑动过渡打断成瞬移
    check("if (lens.style.width === w && lens.style.transform === t) return;" in js
          and "lens.style.transition = 'none';" in js
          and "transition: transform var(--dur-4) var(--ease-spring), width var(--dur-4) var(--ease-spring);" in css,
          "分段指示块位置未变时不重写样式（滑动不再被打断成瞬移）")
    check("initLens(byId('trendTabs'), function (btn) { applyOvTrend(btn.dataset.ovtrend); })" in js
          and "applyOvTrend(btn.dataset.ovtrend, false)" not in js,
          "趋势指标切换不再以 animate=false 覆盖滑动动画")
    check("function swapTrendChart() {" in js
          and "main.classList.add('is-swap');" in js
          and ".trend-main.is-swap .hc-plot, .trend-main.is-swap .tk-val { animation: trendSwapIn var(--dur-4) var(--ease-out); }" in css
          and "@keyframes trendSwapIn { from { opacity: .25; } to { opacity: 1; } }" in css
          and "if (changed) swapTrendChart();" in js,
          "切换指标 / 范围时趋势图与读数淡入")
    # 此刻圆环：分段与图例行一一对应，悬停 / 聚焦双向标记
    check('<circle class="dn-seg" data-seg="' in js
          and "data-seg=\"' + i + '\" tabindex=\"0\"" in js
          and "<div class=\"nl-row\" data-seg=\"' + idx + '\"" in js,
          "圆环分段与图例行都带 data-seg 索引")
    check("function hotNowRing(el) {" in js
          and "var nowHot = null;" in js
          and "function nowHotState(el) {" in js
          and "return { card: cid, seg: seg };" in js
          and "s.classList.toggle('is-hot', on && s.getAttribute('data-seg') === nowHot.seg);" in js
          and "r.classList.toggle('is-hot', on && r.getAttribute('data-seg') === nowHot.seg);" in js
          and "data-nowcard=\"0\"" in js and "data-nowcard=\"1\"" in js and "data-nowcard=\"2\"" in js
          and "applyNowHot();" in js,
          "圆环高亮逻辑：按卡片序号 + 分段序号记录状态，重绘后按状态补回高亮")
    check("var html =" in js
          and "setHTMLCached('nowGrid', html);" in js
          and "function applyNowHot() {" in js,
          "此刻面板重绘后调用 applyNowHot 补回高亮")
    check("nowGridEl.addEventListener('pointerover'" in js
          and "e.target.closest('[data-seg]')" in js
          and "nowGridEl.addEventListener('pointerleave', function () { hotNowRing(null); });" in js
          and "nowGridEl.addEventListener('focusin'" in js
          and "nowGridEl.addEventListener('focusout', function () { hotNowRing(null); });" in js,
          "圆环支持鼠标悬停与键盘聚焦两种触发，离开即复位")
    check(".nowcard.is-hot .dn-seg { opacity: .28; }" in css
          and ".nowcard.is-hot .dn-seg.is-hot { opacity: 1; stroke-width: 15; }" in css
          and "transition: opacity var(--dur-3) var(--ease-standard), stroke-width var(--dur-3) var(--ease-out);" in css
          and ".nowcard.is-hot .nl-row:not(.is-hot) { opacity: .5; }" in css
          and ".nl-row.is-hot { background: var(--row-bg-hover); }" in css
          and ".nl-row.is-hot .nl-dot { transform: scale(1.3); }" in css,
          "圆环悬停样式：当前分段凸显加粗、其余退到背景、图例对应行被标记")


def test_rules_severity_enum_control():
    print("[19] 设置 → 告警规则：枚举型字段（严重程度）用分段选择器，不用数字输入框")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
    css = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")
    rules_py = (ROOT / "package" / "app" / "maibo" / "rules.py").read_text(encoding="utf-8")

    # 后端：严重程度是枚举字段，选项集固定三档
    check('"key": "severity", "label": "严重程度", "type": "enum",' in rules_py
          and '"options": list(SEVERITY_ORDER), "default": "warning",' in rules_py
          and 'if spec["type"] == "enum":' in rules_py,
          "后端把严重程度定义为枚举字段并按选项集校验")

    # 前端渲染：枚举字段走分段选择器，数值字段才用数字输入框
    check("if (f.type === 'enum') {" in js
          and 'class=\"rseg\" role=\"radiogroup\"' in js
          and 'data-rule-enum=\"' in js
          and 'data-rule-enum-val=\"' in js
          and "function enumLabel(v) {" in js,
          "枚举型字段渲染为分段选择器（radiogroup + 每项一个取值）")
    check("'<span class=\"rinput\"><input type=\"number\" inputmode=\"'" in js,
          "数值型字段仍用数字输入框")

    # 校验：枚举字段单列校验（取选中值、按选项集判定、默认值不写入）
    check("$$('[data-rule-enum]', card).forEach(function (grp) {" in js
          and "var on = grp.querySelector('.rseg-btn.on');" in js
          and "if (opts.indexOf(val) < 0) {" in js
          and "opts.map(enumLabel).join(' / ') + ' 之一'" in js
          and "if (val !== String(edflt)) patch[key] = val;" in js,
          "枚举字段按选项集校验，且与默认值相同不写入覆盖")

    # 交互：点选即改值并标记未保存；非管理员禁用
    check("settingsRulesEl.addEventListener('click', function (e) {" in js
          and "e.target.closest('.rseg-btn')" in js
          and "b.classList.toggle('on', on);" in js
          and "b.setAttribute('aria-checked', on ? 'true' : 'false');" in js
          and "if (rule) refreshRuleCard(rule, card);" in js
          and "updateRulesStatus();" in js
          and "state.rulesDirty = dirty;" in js,
          "点选分段即改值并立即保存，重算条件句并按草稿差异刷新状态")
    check("(admin ? '' : ' disabled') + '>' +" in js
          and ".rseg-btn:disabled { opacity: .45; cursor: not-allowed; }" in css,
          "非管理员时枚举项禁用")
    check(".rseg { display: flex;" in css
          and "background: var(--seg-bg);" in css
          and ".rseg-btn.on { background: var(--lens-bg); color: var(--ink); font-weight: 700; box-shadow: var(--lens-shadow); }" in css
          and "white-space: nowrap;" in css,
          "分段选择器样式：灰槽浮起选中态清晰且文字不换行")


def test_topbar_squeeze_with_drawer():
    print("[20] 抽屉打开时顶栏不被挤压（按主区实际宽度换行）")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
    css = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")

    # 脚本：量主列宽度（抽屉挤窄后视口宽度不再可靠）
    check("function syncMainWidth() {" in js
          and "var el = byId('appScroll');" in js
          and "document.body.classList.toggle('main-narrow', w <= MAIN_NARROW);" in js
          and "document.body.classList.toggle('main-tight', w <= MAIN_TIGHT);" in js
          and "new ResizeObserver(syncMainWidth).observe(scrollEl);" in js
          and "syncMainWidth();" in js,
          "按主列宽度（ResizeObserver 盯 appScroll）切换顶栏布局")
    check("function refreshLayoutAfterPush() {" in js
          and "syncMainWidth();" in js
          and "updateNav(ctx);\n    syncMainWidth();" in js,
          "抽屉开合与品牌信息更新后同步顶栏布局")

    # 样式：窄主区时导航折到第二行；顶栏任何时候都不折行
    check("body.main-narrow .topbar { flex-wrap: wrap; }" in css
          and "body.main-narrow .nav {" in css
          and "display: flex; flex-wrap: wrap; justify-content: center; gap: 2px;" in css
          and "body.main-narrow .tools { margin-left: auto; }" in css
          and "body.main-tight .brand-sub { display: none; }" in css
          and "body.main-tight .searchbtn span," in css
          and "body.main-tight .nav .seg { padding: 6px 5px; }" in css
          and "grid-template-columns: repeat(auto-fit, minmax(56px, 1fr));" not in css,
          "窄主区：导航按内容宽度折到第二行（不再等分整行压扁长项），极窄时收起品牌副标题与搜索文字")
    check("var MAIN_NARROW = 1200;" in js
          and "var MAIN_TIGHT = 700;" in js,
          "主区宽度阈值：1200px 折行、700px 进入紧凑档")
    check(".brand-sub { font-size: 10px; color: var(--ink-3); letter-spacing: .02em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }" in css
          and ".brand { display: inline-flex; align-items: center; gap: 9px; text-decoration: none; color: inherit; border-radius: 12px; min-width: 0; }" in css
          and ".brand-text { display: flex; flex-direction: column; line-height: 1.15; min-width: 0; }" in css,
          "品牌副标题不折行，放不下时省略号截断")
    check("font: inherit; font-size: 12.5px; cursor: pointer;\n  white-space: nowrap; flex: none;" in css
          and ".tools { display: flex; align-items: center; gap: 8px; flex: none; }" in css,
          "工具按钮不折行也不被压缩（搜索保持「搜索 ⌘K」一行）")
    check(".nav .seg { flex: none; }" in css
          and ".nav .seg span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }" in css,
          "导航项不被压扁，必要时省略号截断")


def test_brand_logo_unified():
    print("[21] 品牌 logo 与名称统一（用应用图标本身 + 全称「脉搏 Maibo」）")
    www = ROOT / "package" / "app" / "www"
    html = (www / "index.html").read_text(encoding="utf-8")
    css = (www / "maibo.css").read_text(encoding="utf-8")

    # 名称：顶栏用全称，界面内不再缩写成「脉搏」
    check('<span class="brand-name">脉搏 Maibo</span>' in html,
          "顶栏品牌名用全称「脉搏 Maibo」")
    check('<span class="brand-name">脉搏</span>' not in html,
          "界面内不再显示简称「脉搏」")
    check("<title>脉搏 Maibo</title>" in html
          and "<span>脉搏 Maibo</span>" in html,
          "页面标题与设置侧栏品牌名同为「脉搏 Maibo」")

    # 图标：品牌区一律引用应用图标原图，不再内嵌自绘 SVG
    check('<span class="brand-mark"><img class="brand-logo" src="logo.png"' in html
          and '<span class="brand-mark"><svg' not in html,
          "顶栏品牌图标改用 logo.png 原图")
    check(html.count('class="brand-logo" src="logo.png"') == 2,
          "顶栏与设置侧栏各用同一张 logo.png")
    check('<link rel="icon" href="logo.png" type="image/png">' in html
          and '<link rel="apple-touch-icon" href="logo.png">' in html
          and "favicon.svg" not in html,
          "浏览器图标与 apple-touch-icon 同用 logo.png，旧 favicon.svg 已移除")

    # 样式：容器不再自绘底色 / 投影，圆角交给图标本身
    check(".brand-logo { width: 100%; height: 100%; display: block; }" in css
          and ".brand-mark {" in css
          and "background: var(--accent); color: #fff;" not in css.split(".brand-mark {")[1].split("}")[0],
          "品牌图标容器不再叠底色与投影")
    check(".settings-brand .brand-mark { width: 24px; height: 24px; }" in css
          and ".brand-mark { width: 30px; height: 30px; }" in css,
          "品牌图标尺寸：32 / 设置侧栏 24 / 移动端 30")

    # 真源：logo.png 与应用图标 ICON_256.PNG 逐字节一致
    logo = www / "logo.png"
    icon = ROOT / "package" / "ICON_256.PNG"
    check(logo.is_file() and icon.is_file()
          and logo.read_bytes() == icon.read_bytes(),
          "logo.png 与 package/ICON_256.PNG 逐字节一致（同一张应用图标）")
    check(not (www / "favicon.svg").exists(),
          "旧 favicon.svg 已从静态资源中删除")


def test_lens_follows_layout():
    print("[22] 指示块跟随布局重算（缩放后不出现两个选中态）")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")

    # 指示块定位：按按钮真实几何，且容器不可见时不动几何
    check("var w = btn.offsetWidth + 'px';" in js
          and "var t = 'translateX(' + btn.offsetLeft + 'px)';" in js,
          "指示块按按钮 offsetLeft / offsetWidth 定位")
    check("if (!btn.getClientRects().length || !btn.offsetWidth) return;" in js,
          "按钮没有布局时跳过，不把指示块宽度写成 0")

    # 统一的刷新入口：所有分段控件共用
    check("function refreshAllLenses() {" in js
          and "allLenses.forEach(function (l) { if (l && l.refresh) l.refresh(); });" in js,
          "refreshAllLenses 统一重算全部指示块")

    # 触发点：主列宽度变化（ResizeObserver）与窗口缩放
    fn = js.split("function syncMainWidth() {")[1].split("\n  }")[0]
    check("refreshAllLenses();" in fn,
          "主列宽度变化后重算指示块（导航换网格布局时滑块不再停在旧坐标）")
    check("new ResizeObserver(syncMainWidth).observe(scrollEl);" in js,
          "主列宽度由 ResizeObserver 驱动")
    check("window.addEventListener('resize', function () {" in js
          and "requestAnimationFrame(function () {" in js
          and "syncMainWidth();" in js,
          "窗口缩放有 rAF 节流的兜底刷新")
    check("function refreshLayoutAfterPush() {" in js
          and "refreshAllLenses();" in js.split("function refreshLayoutAfterPush() {")[1].split("}")[0],
          "抽屉开合后同样重算指示块")


def test_heatmap_micro_motion():
    print("[23] 年度告警日历：滑行焦点环 / 抬起 / 邻格起伏（仿贡献度微网格交互）")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
    css = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")

    # 结构与挂载：独立焦点环挂在 .gh-cells 里，重绘前后重置 / 挂载
    check("'<span class=\"gh-ring\" aria-hidden=\"true\"></span></div>'" in js
          and "aria-rowcount=\"7\" aria-colcount=\"' + weeks + '\">' + rowsHtml +" in js,
          "日期格之外另挂 aria-hidden 的焦点环元素")
    check("grid._sig = sig;\n    heatFxReset();" in js
          and "heatFxMount();\n    applyHeatFocusMonth();" in js,
          "热力图重绘前重置、重建后挂载焦点环模块")

    # 阻尼滑行 + 焦点格抬起 + 邻居 2.2 格径向起伏
    check("function heatFxTick(now) {" in js
          and "var k = 1 - Math.exp(-18 * dt);" in js
          and "fx.fCol += (fx.tCol - fx.fCol) * k;" in js
          and "fx.fRow += (fx.tRow - fx.fRow) * k;" in js,
          "焦点环按指数阻尼 1 - e^(-18Δt) 在格间连续滑行")
    check("var elev = 1 + (0.14 - fx.clickPulse * 0.06) * lock;" in js
          and "var lift = -1.6 * unit * lock;" in js
          and "var dist = Math.hypot(c - fx.fCol, r - fx.fRow);" in js
          and "var prox = heatClamp01(1 - dist / 2.2);" in js
          and "0.6 * unit * p2" in js and "p2 * 0.04" in js,
          "焦点格抬起约 1.14 倍并上移，2.2 格内邻格按距离平方微幅起伏")
    check("var breath = fx.reduce ? 0.5 : (0.5 + 0.5 * Math.sin(fx.clock * (Math.PI * 2 / 2.8) + 0.55));" in js
          and "breath * 0.7 + fx.clickPulse * 2.0" in js
          and "fx.ring.style.setProperty('--br'" in js,
          "焦点环 2.8 秒呼吸脉动与点击扩张")

    # 点击脉冲 / 胶囊脉动
    check("heatGrid.addEventListener('pointerdown', function (e) {" in js
          and "fx.clickPulse = 1;" in js and "fx.pillPulse = 1;" in js
          and "fx.pillPulse = Math.max(fx.pillPulse, 0.75);" in js
          and "(1 + fx.pillPulse * 0.032).toFixed(4)" in js,
          "按下 / 切格触发脉冲：焦点格回弹、外环扩张、日期胶囊缩放")

    # 固定锁定 / 移出隐藏 / 切页复位
    check("heatPinned = cell;\n        heatFxTarget(cell);\n        heatFxSetLocked(true);" in js
          and "heatFxSetLocked(false);" in js
          and "function heatFxHide() {" in js
          and "if (id !== 'alerts') {" in js and "heatFxHide();" in js,
          "固定提示锁定外环；移出 / 失焦 / 切页淡出并复位")

    # 减弱动效与几何重算
    check("function heatReduceMotion() {" in js
          and "if (fx.reduce) {" in js and "fx.fCol = col;" in js
          and "function heatGeometry() {" in js
          and "fx.ro = new ResizeObserver(function () {" in js,
          "prefers-reduced-motion 下静态定位；ResizeObserver 重算网格几何")

    # 样式：焦点环、抬起光影 / 高光、胶囊色点、深色分隔光晕
    check(".gh-ring {" in css and ".gh-ring::before {" in css
          and ".gh-ring.is-on { opacity: calc(.76 + var(--br, .5) * .22); }" in css
          and ".gh-ring.is-locked { border-color: var(--accent); }" in css
          and ".gh-cells { position: relative; }" in css,
          "焦点外环 / 淡晕 / 锁定态样式就位")
    check(".gh-cell.is-hot {" in css
          and "0 0 0 1.6px var(--hm-halo)," in css
          and ".gh-cell[data-l=\"3\"].is-hot, .gh-cell[data-l=\"4\"].is-hot {" in css
          and "color-mix(in srgb, var(--red) 42%, transparent)" in css
          and ".gh-cell.is-hot::after {" in css
          and "background: linear-gradient(to bottom, var(--bar-hi), transparent 55%);" in css,
          "焦点格抬起：分隔光晕 + 投影 + 告警红柔光 + 顶部高光")
    check("--hm-halo: #ffffff;" in css
          and "[data-theme=\"dark\"] .heatpanel {" in css
          and "--hm-halo: #24242a;" in css
          and ".heat-canvas { width: 100%; min-width: 0; padding: 2px 8px 8px; }" in css,
          "深浅色分隔光晕变量与焦点环留白")
    check("transform: translate(-50%, -4px) scale(var(--tip-s, 1));" in css
          and ".heat-tip::before {" in css
          and ".heat-tip[data-state=\"alert\"][data-l=\"4\"] { --tip-dot: var(--red); }" in css
          and "heatTipEl.style.setProperty('--tip-s', (1 + fx.pillPulse * 0.032).toFixed(4));" in js
          and "heatTipEl.setAttribute('data-state', cellState);" in js,
          "悬停提示改为胶囊并带随分级变色的色点与脉动")
    check("transform: scale(1.16)" not in css
          and ".gh-cell[data-date]:hover { transform" not in css,
          "旧 CSS hover 缩放已移除（位移 / 缩放统一由脚本驱动）")

    # 去掉格内严重度圆点（用户 2026-12-24 拍板）
    check(".gh-sev" not in css and "gh-sev" not in js
          and "--sev-ring" not in css
          and "data-sev=\"' + esc(sev) + '\"" in js,
          "格内严重度角标已移除（data-sev 保留供提示文本读取）")


def test_notif_follows_topbar():
    print("[24] 通知面板锚定顶栏（抽屉展开 / 顶栏折行时不盖住抽屉）")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
    css = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")
    spec = (ROOT / "docs" / "ui-spec.md").read_text(encoding="utf-8")

    # 定位函数：所有宽度都按顶栏实际底部定位；桌面右缘对齐顶栏，移动端保留整宽
    check("function placeNotifPanel() {" in js
          and "var bar = $('.topbar');" in js
          and "var r = (bar && bar.getBoundingClientRect) ? bar.getBoundingClientRect() : null;" in js
          and "var top = r ? Math.max(8, Math.round(r.bottom + 8)) : (mobile ? 64 : 66);" in js
          and "var right = r ? Math.max(12, Math.round(window.innerWidth - r.right)) : 24;" in js,
          "通知定位统一按顶栏真实底部 + 8px（无几何时回退 64 / 66，桌面右缘对齐）")
    fn = js.split("function placeNotifPanel() {")[1].split("\n  function openNotifPanel")[0]
    check("panel.style.top = top + 'px';" in fn
          and "panel.style.right = right + 'px';" in fn
          and "panel.style.left = 'auto';" in fn
          and "panel.style.maxHeight = 'min(72vh, 620px, calc(100vh - ' + (top + 16) + 'px))';" in fn,
          "桌面内联写入 top / right / left / maxHeight")
    check("if (mobile) {" in fn
          and "panel.style.right = '';" in fn
          and "panel.style.left = '';" in fn
          and "panel.style.maxHeight = 'calc(100vh - ' + (top + 16) + 'px)';" in fn,
          "≤760px 只接管纵向位置与最大高度，保留整宽布局（触屏折行顶栏不重叠）")

    # 打开时立即定位；主列宽度变化（抽屉推挤 / 窗口缩放）时跟随重算
    check("notifEl.hidden = false;\n    placeNotifPanel();" in js,
          "打开通知面板时立即按顶栏定位")
    sync_fn = js.split("function syncMainWidth() {")[1].split("\n  }")[0]
    check("if (state.notifOpen) placeNotifPanel();" in sync_fn,
          "syncMainWidth 在通知打开时重算面板位置")
    check("new ResizeObserver(syncMainWidth).observe(scrollEl);" in js
          and "window.addEventListener('resize', function () {" in js,
          "抽屉推挤（ResizeObserver）与窗口缩放都走 syncMainWidth")

    # 回退样式仍保留，且规范同步
    check("position: absolute; top: 66px; right: 24px; width: min(388px, calc(100vw - 32px));" in css
          and ".notif { top: 64px; left: 10px; right: 10px; width: auto;" in css,
          "CSS 回退值（桌面 66/24、移动端整宽）保留")
    check("抽屉打开时顶栏随主列被挤窄（必要时折成两行），通知随之落在主列内、右缘与顶栏右缘对齐，不再盖住右侧抽屉" in spec,
          "ui-spec 已同步通知定位口径")


def test_sensors_page_layout():
    print("[25] 传感页 0.1.14：核心温度曲线 + 独立硬盘小图 + 预警入口跳设置 + 全站超温标红")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
    css = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")
    html = (ROOT / "package" / "app" / "www" / "index.html").read_text(encoding="utf-8")
    spec = (ROOT / "docs" / "ui-spec.md").read_text(encoding="utf-8")
    ds = (ROOT / "docs" / "data-sources.md").read_text(encoding="utf-8")
    rules_py = (ROOT / "package" / "app" / "maibo" / "rules.py").read_text(encoding="utf-8")
    collectors_py = (ROOT / "package" / "app" / "maibo" / "collectors.py").read_text(encoding="utf-8")
    sec = html.split('id="page-sensors"')[1].split('id="page-containers"')[0]

    # 旧结构 / 歧义入口 / 旧逐项列表移除
    check('class="statstrip' not in sec
          and 'id="sensPkg"' not in html and 'id="sensMax"' not in html
          and 'id="sensFanCard"' not in html and 'id="sensFan"' not in html
          and "sensTempBand" not in sec and "fan-empty" not in sec
          and "权限说明" not in sec and 'id="sensRuleVal"' not in html
          and 'id="sensRuleSub"' not in html and "updateSensRuleCard" not in js
          and 'class="sens-series"' not in sec and ".ss-item " not in css
          and "function renderSensList" not in js and "SENS_DISK_COLORS" not in js,
          "旧统计卡 / 阈值数字胶囊 / 三列逐项列表与权限入口清零")

    # 顶部入口：只写「预警设置」，点击打开设置 → 告警规则并定位温度规则
    check('class="hero-rule" data-open-settings="rules" data-rule-focus="temp_high"' in sec
          and '<span class="hero-rule-k">预警设置</span>' in sec
          and "90°C" not in sec and "告警阈值" not in sec,
          "温度主卡顶部改为「预警设置」入口，不再就地写 90°C 造成歧义")
    check("function maybeFocusRuleCard()" in js
          and "state.settingsFocusRule = focusRule || null;" in js
          and "openSettings(setEl.dataset.openSettings, setEl.dataset.ruleFocus || null);" in js
          and "var ids = rid === 'temp_high' ? ['temp_high', 'disk_temp'] : [rid];" in js
          and "if (r.hint) html += '<p class=\"rc-hint\">'" in js
          and ".rulecard.is-focus {" in css and ".rc-hint {" in css,
          "点击预警设置打开设置规则面板，滚动定位并高亮 CPU / 硬盘温度规则，规则卡显示参考建议")

    # 主卡结构：核心温度 + 独立硬盘温度卡 + 风扇 + 能力
    check('class="dcard glass sens-main" id="sensMain"' in sec
          and 'id="sensLive"' in sec and 'id="sensLiveTxt"' in sec
          and 'class="live-tag"' in sec and 'id="sensorBig"' in sec and 'id="sensorSub"' in sec
          and 'id="sensCats"' in sec and 'id="sensChips"' in sec
          and 'id="sensChartWrap"' in sec and 'id="sensChartEmpty"' in sec
          and 'id="sensSeriesHead"' in sec and 'id="sensSeriesMeta"' in sec,
          "温度主卡：当前最高读数 / 分类磁贴 / 核心温度曲线 / 曲线开关")
    check('<section class="panel glass sens-drives" id="diskTempCard" aria-labelledby="diskTempTitle" hidden>' in sec
          and '<h2 id="diskTempTitle">硬盘温度 <button type="button" class="infoi" data-info="disk_temp" aria-label="硬盘温度说明" aria-describedby="infoPop" aria-expanded="false"><svg class="ic" aria-hidden="true"><use href="#i-info"/></svg></button></h2>' in sec
          and 'id="diskTempMeta"' in sec and 'id="diskTempGrid"' in sec
          and 'id="diskTempNote"' in sec,
          "硬盘温度独立成卡，默认隐藏，有盘温传感器才显示，标题带说明入口")
    check('class="herochart sens-chart" data-hero="sensTemp"' in sec
          and 'id="sensAxisMax"' in sec and 'id="sensAxisMid"' in sec and 'id="sensAxisMin"' in sec
          and '<div class="hc-x"><span>—</span><span>—</span><span>此刻</span></div>' in sec,
          "核心温度曲线沿用 herochart 体系，末格写「此刻」")

    # 分类清理：硬盘 / 系统不混进核心曲线
    check("var SENS_CATS = [" in js and "var SENS_DRIVE_COLORS = { hdd: 'var(--disk)', ssd: 'var(--net)', nvme: 'var(--mem)' };" in js
          and "{ id: 'gpu', name: 'GPU' }" in js and "{ id: 'board', name: '主板' }" in js
          and "name: '系统'" not in js
          and "if (kind === 'system') return 'ignore';" in js
          and "if (/^(系统|主板\\s*\\d+)$/.test(label)) return 'ignore';" in js,
          "核心曲线只含 CPU / GPU / 主板 / 其它；系统与伪主板标签一律忽略（含旧历史残留）")
    check("var SENS_AUX_RE = /\\s*·\\s*传感器\\s*\\d+$/;" in js
          and "if (SENS_AUX_RE.test(it.label)) return;" in js
          and "if (SENS_AUX_RE.test(label)) return;" in js
          and "if (e.cat === 'drive') driveMap[e.disk || label] = e;" in js,
          "0.1.23 M-01：前端忽略旧 NVMe「· 传感器 N」重复项并按 disk 去重盘温")
    engine_py = (ROOT / "package" / "app" / "maibo" / "engine.py").read_text(encoding="utf-8")
    check("function sensFallbackName(label, kind)" in js
          and "return '无线网卡';" in js and "return '有线网卡';" in js
          and "return '内存条';" in js and "return '其它温度传感器';" in js
          and "display: it.display_label || ''" in js
          and "if (!e.display) e.display = sensFallbackName(e.label, e.kind);" in js
          and "if (cat === 'board' || cat === 'other')" in js
          and "e.display || e.label" in js
          and "name: e.display || e.label," in js
          and 'it.get("display_label") or it["label"]' in engine_py,
          "0.1.23 F-01：传感展示名映射（含旧历史兜底）、胶囊 / 图例 / 磁贴 / 能力项使用中文名，其它 / 主板默认取最高温项")
    check(all(("--sens-%d:" % i) in css for i in range(1, 11))
          and css.count("--sens-1:") >= 2
          and "var SENS_PALETTE = [" in js
          and "'var(--sens-1)', 'var(--sens-2)'" in js
          and "board: 'var(--sys)', other: 'var(--disk)'" in js
          and "#8E8E93" not in js
          and "e.color = SENS_PALETTE[colorCursor % SENS_PALETTE.length];" in js
          and "color: (leadItem && leadItem.color) || SENS_CAT_COLORS[c.id] || 'var(--ink-3)'," in js
          and "btn.style.setProperty('--sc', c.color);" in js,
          "0.1.23 F-02：深浅两套传感色板 token；曲线按稳定顺序取色、不再用灰色叠线；分类磁贴与主曲线同色")
    check(".big .num { min-width: 2.15em; text-align: right; }" in css
          and ".big-main { display: inline-flex; align-items: baseline; gap: 5px; flex: none; white-space: nowrap; }" in css
          and ".hbig-main { display: inline-flex; align-items: baseline; gap: 6px; flex: none; white-space: nowrap; }" in css
          and len(re.findall(r'class="[^"]*\bbig-main\b', html)) == 8
          and len(re.findall(r'class="[^"]*\bhbig-main\b', html)) == 11,
          "0.1.23 F-03 / 0.2.0 T2.4：概览大数字右对齐贴紧单位，数字 + 单位不拆行（.big 8 处含网络双主读数 / .hbig 11 处含网络上传主读数）")
    check("grid-template-columns: 7px minmax(0, 1fr) 54px 64px;" in css
          and ".ts-row { grid-template-columns: 7px minmax(0, 1fr) 44px 62px; }" in css
          and ".ts-val { min-width: 0; font-weight: 800;" in css
          and "grid-template-columns: 56px 56px;" in css
          and ".t-disc .tbar { grid-template-columns: 40px 42px; gap: 6px; }" in css
          and ".t-apps .tbar { grid-template-columns: 64px 66px; }" in css
          and ".hf { display: flex; flex-direction: column; gap: 1px; min-width: 7.4em; }" in css
          and "minmax(44px, max-content)" not in css
          and "minmax(36px, max-content)" not in css
          and "minmax(54px, max-content)" not in css
          and 'class="ts-val" title="' in js
          and 'b title="' in js,
          "0.1.23 F-08：排行数值列 64px、.tbar 固定数值宽（56 / 42 / 60px）、.hf 固定最小宽；超长值带 title 且不再用 max-content")
    check(".dch-area { opacity: 1; stroke: none; }" in css
          and ".dch-area { fill: var(--c)" not in css
          and ".dch-grad-top { stop-color: var(--c); stop-opacity: .22; }" in css
          and ".dch-grad-bot { stop-color: var(--c); stop-opacity: 0; }" in css
          and 'class="dch-area" fill="url(#' in js,
          "0.1.23 F-04：.dch-area 不再用 CSS fill 覆盖 SVG 渐变（顶部 22% → 透明）")
    check("function refreshDrawerLive(force)" in js
          and "if (!drawerOpen || !drawerKey || drawerGone) return;" in js
          and "drawerKey = { kind: kind, id: String(id) };" in js
          and "drawerKey = null;" in js
          and "refreshDrawerLive(false);" in js and "refreshDrawerLive(true);" in js
          and "if (opts && opts.live && sig && sig === drawerLastSig && lastDrawerData)" in js
          and "function drawerDataSig(data)" in js
          and "if (popEl && popEl.classList.contains('on')) return;" in js
          and "if (token !== drawerToken || !drawerOpen || !drawerKey) return;" in js
          and "aside.scrollTop = sc;" in js and "restoreFocusIn(aside, fp);" in js
          and "function showDrawerGone(kind, id)" in js
          and "该对象已不存在" in js and "data-drawer-close-gone" in js
          and ".dgone {" in css,
          "0.1.23 F-05：抽屉随轮询节流刷新（token 防竞态 / 弹层跳过 / 签名未变不重绘 / 滚动与焦点保持 / 消失显示提示与关闭按钮）")
    check("var coreMap = {}, driveMap = {};" in js
          and "e.tier = driveTier(e.temp_c, info.type);" in js
          and "drives.sort(function (a, b)" in js
          and "function sensDriveInfo(e, ctx)" in js
          and "var typeName = type === 'hdd' ? '机械硬盘' : (type === 'nvme' ? 'NVMe 固态' : '固态硬盘');" in js,
          "硬盘（含 NVMe）按盘拆分到独立模型，按盘名排序并识别类型")

    # 硬盘：每盘一行 + 每盘自己的时间轴
    check("function renderSensDrives(model)" in js
          and "class=\"drv-row\"" in js and "class=\"drv-idcol\"" in js
          and "class=\"drv-chart\"" in js and "class=\"drv-valu\"" in js
          and "class=\"drv-plot\"" in js and "class=\"drv-xaxis\"" in js
          and "function renderDriveRow(e, rowEl)" in js
          and "function driveRowScale(e)" in js
          and "function initDriveInteractions()" in js
          and ".drv-list { --drv-id-w: 206px;" in css
          and "grid-template-areas: \"id chart valu\";" in css
          and ".drv-grid { display: grid;" not in css and ".drvcard" not in css
          and "class=\"drvcard\"" not in js and "drv-spark" not in js
          and 'class="drv-list" id="diskTempGrid"' in sec,
          "硬盘区改为每盘一行（身份 / 该盘自己的时间轴 / 当前读数三栏），不再用小卡片网格")
    check("line.setAttribute('class', 'drv-line');" in js
          and "area.setAttribute('class', 'drv-area');" in js
          and "dot.setAttribute('class', 'drv-pt');" not in js and ".drv-pt" not in css
          and "var vals = (e.hist && e.hist.values) ? e.hist.values : [];" in js
          and "for (var i = 0; i < 40; i++) {" in js
          and "var pctTop = ((145 - t * 140) / 150) * 100;" in js
          and "thrEl.style.top = pctTop.toFixed(2) + '%';" in js
          and "var t = (warn - lo) / (hi - lo || 1);" in js
          and ".drv-thr {" in css and ".drv-gridline {" in css,
          "每盘曲线复用逐传感历史 40 桶（渐变面积 / 折线，不再画右端实时点），留意阈值虚线与 SVG 同一套 y 映射")
    check("host.addEventListener('pointermove'" in js
          and "$$('.drv-row', host).forEach(function (r) {" in js
          and "c.classList.add('on');" in js
          and "tip.classList.add('on');" in js
          and "center = Math.max(tw / 2 + 4, Math.min(pw - tw / 2 - 4, center));" in js
          and "host.addEventListener('pointerleave', clearAll);" in js
          and "$$('.drv-xaxis span', host).forEach" in js
          and ".drv-cursor.on { opacity: .5; }" in css,
          "悬停任一行：所有盘同步竖线、当前行出提示框且夹在绘图区内，底部共享一条时间刻度")
    check("var tier = e.tier;" in js
          and "rowEl.classList.toggle('is-warn', tier === 'warn');" in js
          and "rowEl.classList.toggle('is-crit', tier === 'crit');" in js
          and "stateEl.textContent = tier === 'crit' ? '告警' : '留意';" in js
          and "valEl.classList.toggle('is-hot', !!tier);" in js
          and "e.diskDevice = info.device;" in js
          and "device: (meta && meta.device) || (name ? '/dev/' + name : '')" in js
          and '"device": "/dev/" + name,' in collectors_py
          and "data-entity=\"' + esc(ent('disk', e.diskMeta || e.diskName))" in js
          and "e.diskModel = info.model;" in js and "e.diskSlot = info.slot;" in js,
          "盘温达标整行标红并出状态胶囊；行内写明盘符 / 型号 / 阵列槽位，整行可点开磁盘详情")
    check('data-rule-focus="disk_temp"' in sec
          and 'class="hero-rule drv-rule"' in sec
          and "阈值不在此处直写数字" in js
          and "留意 / 告警阈值：机械硬盘 " not in js
          and "核心 ' + sm.entries.length + ' 项" in js
          and "硬盘 ' + sm.drives.length + ' 块" in js
          and "if (e.diskFaulty) tags.push" in js and "else if (e.diskSpare) tags.push" in js,
          "硬盘卡新增「预警设置」入口（聚焦硬盘温度规则），本页不再直写阈值数字；页头改写核心 / 硬盘 / 风扇口径")

    # 核心曲线开关 / 悬停联动
    check("function renderSensChips(model)" in js and "function syncSensChips(model)" in js
          and "function toggleSens(label)" in js and "function toggleSensCat(catId)" in js
          and "var SENS_VIS_KEY = 'maibo-sensor-vis';" in js
          and "function loadSensVis()" in js and "function saveSensVis()" in js
          and "e.visible = (typeof visMap[e.label] === 'boolean') ? visMap[e.label] : e.primary;" in js
          and "if (state.currentPage === 'sensors' && state.snapshot && !state.snapshot.loading)" in js,
          "核心曲线开关（胶囊样式）沿用 localStorage 显隐持久化与悬停高亮")
    check("hist: 'sensor:' + e.label," in js
          and "var sa = tempAxisRange(vals);" in js
          and "fill: 'all', live: true," in js
          and "if (conf.live && i === 2) sp.textContent = '此刻';" in js
          and "var hotIdx = -1, hotVal = -Infinity;" not in js
          and "dot.setAttribute('class', 'hc-live');" not in js
          and "ring.setAttribute('class', 'hc-live-ring');" not in js
          and "liveValue" not in js and "drv-pt" not in js
          and ".hc-live" not in css and "hcLiveRing" not in css,
          "核心多序列曲线保留渐隐面积 / 自适应纵轴，去掉右端实时点与最热脉冲环（与概览 / CPU 折线图统一）")

    # 提示框修复
    check("width: max-content; box-sizing: border-box;" in css
          and ".hc-tip.is-wide { display: grid; grid-template-columns: repeat(2, max-content); column-gap: 12px; }" in css
          and "if (tip.classList.contains('is-wide') && tw > pw - 8) {" in js
          and "if (tw > pw - 8) center = pw / 2;" in js,
          "提示框改为 max-content 固有宽度，两列放不下时退回单列，靠右不再溢出框外")

    # 风扇：读到才显示
    check('<section class="panel glass fanblock" id="fanPanel" aria-labelledby="fanTitle" hidden>' in sec
          and "if (fanPanel) fanPanel.hidden = !fans.length;" in js
          and "if (!fans.length) {" in js and "fanGrid.innerHTML = '';" in js
          and "风扇转速由飞牛系统内部管理，读取成功后显示风扇面板" in sec,
          "风扇面板仍只在读到风扇时显示，无风扇不占主区")
    check("if (fanGrid.dataset.sig !== fanSig)" in js,
          "风扇网格按签名缓存，不随每次刷新重建")

    # 全站超温标红（规则同源）
    check("function tempLimits()" in js and "function coreTempOver(t)" in js
          and "function diskKindOf(d)" in js and "function driveTier(temp, type)" in js
          and "function diskTempTier(d)" in js and "function diskTempHot(d) { return !!diskTempTier(d); }" in js
          and "function diskTempNote(d)" in js
          and ".num.is-hot, .hnum.is-hot, .sub .v.is-hot, .sc-val.is-hot, .tnum.is-hot," in css
          and ".dtile.is-hot b, .tcat-v.is-hot, .sens-chip .sc-val.is-hot, .drv-val b.is-hot" in css
          and ".tb-cur.is-hot {" in css and ".dtile.is-hot {" in css,
          "前端阈值读取生效规则（CPU / 机械硬盘 / SATA 固态 / NVMe），超温统一标红样式")
    check("var ovNum = byId('ovTempNum');" in js
          and "ovNum.classList.toggle('is-hot', cpuHot);" in js
          and "ovDisk.classList.toggle('is-hot', diskAlert);" in js
          and "ovPeak.classList.toggle('is-hot', peakHot);" in js
          and "curEl.classList.toggle('is-hot', hasCur && Number(cur) >= alarm);" in js
          and "var alarm = tempLimits().cpu.warn;" in js
          and "if (alarmTxt) alarmTxt.textContent = fmtNum(alarm, 0) + '°C 告警';" in js
          and "alarmEl.style.right =" in js,
          "概览温度卡：CPU 封装 / 硬盘最高 / 今日峰值超阈值标红，温度带告警线跟随机型阈值")
    check('id="ovTempSys"' not in html and "ovTempSys" not in js
          and 'class="subs is-3" id="ovTempSubs"' in html
          and '<span class="tb-alarmtxt" id="tbAlarmTxt">90°C 告警</span>' in html
          and '<span class="tb-alarm" id="tbAlarm" aria-hidden="true"></span>' in html,
          "概览温度卡移除「系统」子项（4 → 3），告警线文案 / 刻度有可更新节点")
    check("var tempHot = tempDisk && diskTempTier(tempDisk);" in js
          and "envEl.innerHTML = '<span' + (tempHot ? ' class=\"is-hot\"' : '')" in js
          and "var discTier = diskTempTier(d);" in js
          and "dheroHtml('温度', 'i-temp', 'c-temp' + (discTier ? ' is-hot' : '')," in js
          and "discBarPct, discSub));" in js
          and ".dhero-card.is-hot .dh-val { color: var(--red-ink); }" in css
          and "var memberTitle = (disk.model || disk.name) +" in js
          and "hot ? ' · ' + diskTempNote(disk)" in js
          and "(mAsleep ? ' · 已休眠，未主动读取温度' : (mSkipped ? ' · 休眠中，已跳过温度读取以免唤醒' : '')))" in js,
          "存储页：磁盘表 / 环境摘要 / 阵列成员 / 磁盘抽屉温度超阈值标红并说明阈值")
    check("var accelTempHot = coreTempOver(temp);" in js
          and "stTempEl.classList.toggle('is-hot', accelTempHot);" in js
          and "setText(kind + 'StatTempSub', temp != null" in js
          and "'<span class=\"tnum' + (coreTempOver(it.temp_c) ? ' is-hot' : '')" in js
          and "dminiHtml('i-temp', 'c-temp', '温度', item.temp_c != null ? fmtNum(item.temp_c, 1) : '—', item.temp_c != null ? '°C' : ''," in js
          and "coreTempOver(item.temp_c) ? 'is-hot' : '') +" in js
          and ".dmini-card.is-hot b { color: var(--red-ink); }" in css
          and "var ovTempHot = coreTempOver(acc.temp_c);" in js
          and "ovTempEl.classList.toggle('is-hot', ovTempHot);" in js,
          "GPU / NPU 页统计卡、设备表、抽屉与概览卡片温度超阈值标红")
    check("var ovTempEl = byId(pre + 'Temp');" in js
          and "if (fanEl) fanEl.title = hasFan ? '来自温度传感器' : (se.disabled ? '已在设置中关闭温度与风扇采集'" in js
          and "ovNum.title = cpuHot ? ('超过温度阈值 ' + fmtNum(lim.cpu.warn, 0) + '°C')\n        : (se.disabled ? '已在设置中关闭温度与风扇采集' : '');" in js,
          "概览温度卡文案清理（关闭采集时说明原因，不再显示未检测到）")

    # 自适应温度纵轴 / 概览温度走势复用
    fn = js.split("function tempAxisRange(values) {")[1].split("function heroConf(name)")[0]
    check("var tPad = Math.max(2, (tvMax - tvMin) * 0.06);" in fn
          and "if (tMin < 20) { tMax += 20 - tMin; tMin = 20; }" in fn
          and "if (tMax > 90) { tMin -= tMax - 90; tMax = 90; }" in fn
          and "if (tMax - tMin < 10) { if (tMin === 20) tMax = 30; else if (tMax === 90) tMin = 80; else tMax = tMin + 10; }" in fn
          and "axis: [fmtNum(tMax, 0) + '°C', fmtNum((tMin + tMax) / 2, 0) + '°C', fmtNum(tMin, 0) + '°C']" in fn,
          "温度纵轴按当前范围自适应并夹在 20–90°C")
    check("if (name === 'ovTrend') return heroConf(OV_TREND[state.ovTrend] ? state.ovTrend : 'cpu');" in js
          and "['tempCpu', 'tempDisk'].forEach(function (k)" in js,
          "概览「温度」走势复用同一自适应口径")

    # 样式与响应式
    check(".sens-chips { display: flex; flex-wrap: wrap;" in css
          and ".sens-chip {" in css and ".sens-chip .sc-dot {" in css
          and ".drv-row {" in css and ".drv-row.is-warn, .drv-row.is-crit {" in css
          and ".drv-plot { position: relative; height: 92px;" in css
          and ".sens-chartwrap[hidden], .sens-series-head[hidden], .sens-chips[hidden] { display: none !important; }" in css
          and ".drv-row { grid-template-columns: minmax(0, 1fr) var(--drv-val-w); grid-template-areas: \"id valu\" \"chart chart\";" in css
          and ".drv-xaxis { grid-column: 1 / -1; }" in css,
          "曲线开关胶囊 / 硬盘行式布局与窄屏堆叠 / 隐藏规则就位")
    check(".sens-chip, .tcat, .drv-row, .sens-chart .hc-line, .hc-area.is-sens" in css
          and ".is-blinking .ic, .is-blinking .dot, .live-tag i," in css
          and ".trend-main.is-swap .hc-plot, .trend-main.is-swap .tk-val, .tablecard.is-updating .al-update { animation: none !important; }" in css
          and "hcLiveRing" not in css,
          "prefers-reduced-motion 下关闭实时标签与卡片动效")
    # 0.1.18 / 0.1.19：小屏硬盘行样式 —— 刻度对齐网格线、读数列不截断；卡内边距 / 告警底色收在圆角行内、阈值标签移至右侧读数栏、胶囊字号统一
    check(".drv-list { --drv-id-w: 206px; --drv-val-w: 112px; --drv-ax-w: 38px; }" in css
          and ".drv-axis span { position: absolute; right: 0; transform: translateY(-50%); white-space: nowrap; }" in css
          and ".drv-axis span:nth-child(1) { top: 3.33%; }" in css
          and ".drv-axis span:nth-child(2) { top: 50%; }" in css
          and ".drv-axis span:nth-child(3) { top: 96.67%; }" in css
          and ".drv-thr-tag {" in css and ".drv-thr-tag i { width: 12px;" in css
          and ".drv-thr i {" not in css and ".drv-thr.is-low i" not in css
          and ".hc-thr i {\n  position: absolute; left: 8px; top: -4px; transform: translateY(-100%);" in css
          and ".hc-thr.is-low i { top: 4px; transform: none; }" in css
          and "background: color-mix(in srgb, var(--glass-bg-strong) 82%, transparent);" in css
          and "--drv-val-w: 100px" not in css and "--drv-val-w: 92px" not in css,
          "0.1.18：硬盘行纵轴刻度与网格线对齐、读数列保持 112px 不截断；核心图阈值标签靠左浅底胶囊距左 8px")
    check(".sens-chip .sc-val { font-size: 11.5px; line-height: 1.2;" in css
          and ".sens-drives { margin-top: 12px; padding: 18px 20px 16px; }" in css
          and ".sens-drives { padding: 13px 13px 12px; }" in css
          and "gap: 14px; align-items: center; padding: 11px 8px 10px; border-radius: 14px; cursor: pointer;" in css
          and ".drv-row { grid-template-columns: minmax(0, 1fr) var(--drv-val-w); grid-template-areas: \"id valu\" \"chart chart\"; gap: 8px 12px; padding: 12px 8px; }" in css
          and ".drv-xrow { display: grid; grid-template-columns: var(--drv-id-w) minmax(0, 1fr) var(--drv-val-w); gap: 14px; padding: 2px 8px 0; }" in css
          and '<div class="drv-thr-tag" hidden><i aria-hidden="true"></i><span></span></div>' in js
          and "thrTagTxt.textContent = '留意 ' + fmtNum(warn, 0) + '°C';" in js
          and "阈值数值移到右侧读数栏" in spec,
          "0.1.19：显示曲线胶囊温度字号统一 11.5px；硬盘卡与行内边距对齐、告警底色收在圆角行内；阈值标签移至右侧读数栏")
    # 0.1.19 / 0.6.19：使用引导改为 9 步页内分步聚焦（同 logo、定位与键盘、只自动一次、设置重看）
    check('<div class="tour-layer" id="tour" hidden>' in html
          and 'id="tourRing"' in html and 'id="tourCard"' in html
          and '<img class="tour-logo" src="logo.png"' in html
          and 'id="onboard"' not in html and "ONBOARD_STEPS" not in js
          and "var TOUR_STEPS = [" in js
          and "title: '页面导航与搜索'" in js
          and "page: 'cpu'," in js and "targets: ['#rangeSeg']," in js
          and "title: '时间范围：控制趋势时长'" in js
          and "title: '指标卡与详情抽屉'" in js
          and "title: '系统结论与一键体检'" in js
          and "targets: ['#ovStatBtn']," in js
          and "title: '回看：历史回放与时段规律'" in js
          and "title: '传感与硬盘温度'" in js
          and "title: '容器与服务：明细、目录与端口'" in js
          and "title: '通知中心与外部通知'" in js
          and "title: '设置与开始使用'" in js
          and "id=\"tourStep\">1 / 9<" in html
          and 'id="firstRunTour"' in html and 'id="aboutTour"' not in html
          and 'id="reopenOnboard"' in html and "var reopenOnboard = byId('reopenOnboard');" in js
          and "function updateTourGeometry()" in js and "function maybeShowTour()" in js
          and "function openTour(index)" in js and "function closeTour(mark)" in js
          and "localStorage.setItem(ONBOARD_KEY, '1');" in js
          and "target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: reduce ? 'auto' : 'smooth' });" in js
          and "if (state.tourOpen) { e.preventDefault(); closeTour(true); return; }" in js
          and "if (e.key === 'ArrowRight') { e.preventDefault(); nextTour(); }" in js
          and "请先保存或放弃告警规则修改，再开始引导" not in js
          and "closeSettings(true);\n      setTimeout(function () { openTour(0); }, 200);" in js
          and "closeSettings(true);\n      setTimeout(function () { openTour(0); }, 220);" not in js
          and ".tour-ring {" in css and ".tour-card {" in css
          and "box-shadow: 0 0 0 2px var(--accent), 0 0 0 6px color-mix(in srgb, var(--accent) 20%, transparent), 0 0 0 9999px var(--tour-veil);" in css
          and ".tour-ring, .tour-card, .tour-dot," in css
          and "使用引导：页内分步聚焦" in spec,
          "0.6.19：使用引导 9 步页内聚焦（logo.png、跨页定位、Esc/←→/Tab、只自动一次；0.6.22 起重看入口收敛到设置通用）")

    # 0.1.23：真机证实 disk 组无法解锁 SMART，移除 disk 组并如实说明需要系统权限
    priv = (ROOT / "package" / "config" / "privilege").read_text(encoding="utf-8")
    check('"run-as": "package"' in priv and '"docker"' in priv and '"disk"' not in priv
          and "root" not in priv
          and "系统磁盘组" not in js and "系统磁盘组" not in html
          and "应用包已声明加入系统磁盘组" not in js
          and "普通应用账号无法读取" in html
          and "硬盘 SMART 等需要系统权限的项目无法读取时会写明原因" in js
          and "需要系统权限" in js
          and "需要系统权限" in html and "不提权" in html
          and "当前版本不申请" not in js and "当前版本不申请" not in html
          and "当前版本未声明" not in js and "当前版本未声明" not in html
          and "当前未申请" not in spec and "不申请 root / 系统权限" not in spec
          and "真机已验证边界" in ds
          and "return { text: '已读', cls: '' };" not in js
          and "已读取，无属性明细" not in js
          and "需要系统权限（普通应用账号无法读取）" in html,
          "0.1.23：privilege 只保留 docker（run-as=package、无 root）；SMART 虚假已读消除，权限说明如实写平台边界")

    # 后端规则 / 采集侧约束
    check('"name": "CPU 温度过高"' in rules_py
          and '"label": "机械硬盘 留意阈值"' in rules_py
          and '"label": "NVMe 固态 留意阈值"' in rules_py
          and '"label": "SATA 固态 留意阈值"' in rules_py
          and '"hint":' in rules_py
          and 'CPU 封装超过 %s°C · 持续 %s 分钟' in rules_py
          and '机械硬盘 ≥%s°C / ≥%s°C · SATA 固态 ≥%s°C / ≥%s°C · NVMe ≥%s°C / ≥%s°C（留意 / 告警）· 持续 %s 分钟' in rules_py,
          "后端规则元数据：名称 / 字段 / 通用建议 / 文案同步（设置中可见默认阈值）")

    # 规范同步
    check("传感页" in spec
          and "核心温度走势" in spec and "硬盘温度" in spec and "预警设置" in spec
          and "超温" in spec and "硬盘温度：每盘一行" in spec
          and "driveRowScale" in spec and ".drv-row" in spec and "留意阈值虚线" in spec,
          "ui-spec 已同步 0.1.15 硬盘行式布局与超温标红口径")


def test_sensor_history_series():
    print("[26] 逐传感器温度历史：分钟累计 / 小时汇总 / 四范围查询 / 裁剪与清理")
    with tempfile.TemporaryDirectory(prefix="maibo-sens-") as tmp:
        h = History(os.path.join(tmp, "h.db"))
        base = (1800000000 // 3600) * 3600  # 整点对齐
        for i in range(0, 3 * 3600, 30):
            ts = base + i
            h.record({
                "ts": ts,
                "network": {"rx_mbps": 0.0, "tx_mbps": 0.0},
                "storage": {"read_mbps": 0.0, "write_mbps": 0.0},
                "sensors": {"items": [
                    {"label": "CPU 封装", "kind": "cpu", "temp_c": 50.0 + (i // 3600)},
                    {"label": "硬盘 · sda", "kind": "disk", "temp_c": 36.0 + (i // 3600)},
                    {"label": "坏读数", "kind": "other", "temp_c": 999},
                    {"label": "空读数", "kind": "other", "temp_c": None},
                ]},
            }, now=ts)
        now = base + 3 * 3600 + 30
        h.rollup(now)
        nmin = h._conn.execute("SELECT COUNT(*) FROM sensor_minutes").fetchone()[0]
        nhour = h._conn.execute("SELECT COUNT(*) FROM sensor_hours").fetchone()[0]
        check(nmin == 360 and nhour == 6,
              "3 小时 × 2 个有效传感器累加为 360 条分钟行与 6 条小时行")
        labels = [r[0] for r in h._conn.execute(
            "SELECT DISTINCT label FROM sensor_minutes ORDER BY label").fetchall()]
        check("CPU 封装" in labels and "硬盘 · sda" in labels
              and "坏读数" not in labels and "空读数" not in labels,
              "越界（999°C）与缺读数（None）温度不写入逐传感器历史")
        row = h._conn.execute(
            "SELECT kind, avg, min, max, cnt FROM sensor_minutes "
            "WHERE label='CPU 封装' ORDER BY ts LIMIT 1").fetchone()
        check(row["kind"] == "cpu" and abs(row["avg"] - 50.0) < 1e-6
              and row["min"] == 50.0 and row["max"] == 50.0 and row["cnt"] == 2,
              "分钟桶保留 kind / 均值 / 极值 / 样本数（30 秒一条 → cnt=2）")
        hrow = h._conn.execute(
            "SELECT kind, avg, min, max, cnt FROM sensor_hours "
            "WHERE label='CPU 封装' ORDER BY ts").fetchall()
        check(len(hrow) == 3 and [round(r["avg"], 2) for r in hrow] == [50.0, 51.0, 52.0]
              and hrow[0]["cnt"] == 120 and hrow[2]["max"] == 52.0,
              "小时汇总按 cnt 加权平均（50 / 51 / 52）并累计样本数")

        with h._conn:
            h._conn.execute(
                "INSERT OR REPLACE INTO sensor_minutes"
                "(ts,label,kind,avg,min,max,cnt) VALUES (?,?,?,?,?,?,?)",
                (base, "NVMe · nvme0n1 · 传感器 1", "nvme", 40, 40, 40, 1))
        q1 = h.query_history("1h", now=now)
        ss1 = q1["sensor_series"]
        check("CPU 封装" in ss1 and "硬盘 · sda" in ss1
              and "NVMe · nvme0n1 · 传感器 1" not in ss1
              and ss1["CPU 封装"]["kind"] == "cpu"
              and len(ss1["CPU 封装"]["values"]) == 40
              and ss1["CPU 封装"]["stats"]["points"] > 0
              and "max_ts" in ss1["CPU 封装"]["stats"]
              and abs(ss1["CPU 封装"]["stats"]["avg"] - 52.0) < 0.01,
              "1h 查询用分钟表返回 40 桶序列与统计，旧版 NVMe 辅助传感器历史 key 被过滤")
        with h._conn:
            h._conn.execute(
                "DELETE FROM sensor_minutes WHERE label=?", ("NVMe · nvme0n1 · 传感器 1",))
        check("tempCpu" in q1["series"] and "tempDisk" in q1["series"],
              "原 11 条聚合序列（含 tempCpu / tempDisk）保持不变")
        q24 = h.query_history("24h", now=now)
        s24 = q24["sensor_series"]["CPU 封装"]
        check(len(s24["values"]) == 40 and s24["stats"]["min"] == 50.0
              and s24["stats"]["max"] == 52.0 and s24["stats"]["points"] == 6,
              "24h 查询合并分钟表：极值 50–52°C、40 桶对齐")
        q7 = h.query_history("7d", now=now)
        s7 = q7["sensor_series"]["CPU 封装"]
        check(q7["source"] == "hours" and len(s7["values"]) == 40
              and abs(s7["stats"]["avg"] - 51.0) < 0.01
              and s7["stats"]["max"] == 52.0 and s7["stats"]["min"] == 50.0,
              "7d 查询读取小时表（均值 51°C），逐传感器按小时聚合")
        q30 = h.query_history("30d", now=now)
        check("硬盘 · sda" in q30["sensor_series"]
              and len(q30["sensor_series"]["硬盘 · sda"]["values"]) == 40
              and q30["sensor_series"]["硬盘 · sda"]["stats"]["avg"] == 37.0,
              "30d 查询同样返回逐传感器小时序列")

        # 超出 48h 的分钟行与 1 年外的小时行被裁剪
        with h._conn:
            h._conn.execute(
                "INSERT OR REPLACE INTO sensor_minutes"
                "(ts,label,kind,avg,min,max,cnt) VALUES (?,?,?,?,?,?,?)",
                (now - SENSOR_MINUTES_KEEP - 60, "旧分钟", "cpu", 50, 50, 50, 1))
            h._conn.execute(
                "INSERT OR REPLACE INTO sensor_hours"
                "(ts,label,kind,avg,min,max,cnt) VALUES (?,?,?,?,?,?,?)",
                (now - HOURS_KEEP - 3600, "旧小时", "cpu", 50, 50, 50, 1))
        h._prune(now)
        check(h._conn.execute(
                  "SELECT COUNT(*) FROM sensor_minutes WHERE label='旧分钟'").fetchone()[0] == 0
              and h._conn.execute(
                  "SELECT COUNT(*) FROM sensor_hours WHERE label='旧小时'").fetchone()[0] == 0
              and h._conn.execute(
                  "SELECT COUNT(*) FROM sensor_minutes WHERE label='CPU 封装'").fetchone()[0] == 180,
              "裁剪删除 48 小时前的分钟行与 1 年外的小时行")
        cleared = h.clear_all()
        check(cleared.get("sensor_minutes") == 360 and cleared.get("sensor_hours") == 6
              and cleared.get("scope") == "history",
              "clear_all 统计并清空逐传感器分钟 / 小时表")
        check(h.query_history("1h", now=now)["sensor_series"] == {},
              "清理后 sensor_series 返回空对象")
        h.close()


def test_ui_unification():
    print("[27] 0.1.16 全站 UI / 微动效统一：动效 token、焦点与按压、图表口径、过期标记、文案模板")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
    css = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")
    html = (ROOT / "package" / "app" / "www" / "index.html").read_text(encoding="utf-8")

    # ---- 动效 token 层 ----
    for tok in ("--dur-1: 120ms", "--dur-2: 180ms", "--dur-3: 240ms", "--dur-4: 320ms",
                "--dur-grow: 700ms", "--ease-spring: cubic-bezier(.22, 1.12, .36, 1)",
                "--ease-soft", "--ease-standard: cubic-bezier(.4, 0, .2, 1)",
                "--press: .97", "--press-icon: .94"):
        check(tok in css, "动效 token 存在：%s" % tok.split(":")[0])
    check("--ease-fluid" not in css, "旧 --ease-fluid 已统一改名（--ease-soft）")
    naked = re.findall(r"transition:\s*[^;]*?\bease\b(?![-\w])", css)
    check(not naked, "全站 transition 不再出现裸 ease（统一走 --ease-standard）")
    check("transition: all" not in css, "无 transition: all（只动 transform / opacity / 颜色）")
    check(re.search(r"transition[^;]*\bwidth\b", css) is not None
          and "--dur-grow" in css, "宽度类动画只用 --dur-grow 这一档时长")

    # ---- 焦点与按压 ----
    check(':where(a, [role="button"], [tabindex]:not([tabindex="-1"]), [data-entity]):focus-visible' in css,
          "统一焦点环覆盖非 button 的可交互元素")
    check(".trow[data-entity]:focus-visible" in css, "表格行可聚焦且有可见焦点环")
    check(":active {\n  transform: scale(var(--press));\n}" in css
          or "transform: scale(var(--press));" in css, "统一按下反馈：主控件 scale(.97)")
    check("transform: scale(var(--press-icon))" in css, "小图标按下用 scale(.94)")
    check(".switch:disabled" in css, "开关禁用态有样式（不再是可点错觉）")
    check(".infoi::after" in css and "inset: -7px" in css
          and "  .infoi { min-width: 0; min-height: 0; }" in css
          and "  .infoi::after { inset: -14.5px; }" in css,
          "信息按钮桌面热区扩到 29px；粗指针保持 15px 视觉并用伪元素扩到约 44px")
    check(".notif-close:hover" in css, "通知面板关闭按钮补悬停反馈")
    check(".drv-row:hover" in css, "硬盘行补悬停反馈")

    # ---- 图表统一口径 ----
    check("function chartSegments(vals, count, mapper)" in js
          and "function segPathD(pts)" in js and "function segAreaD(pts, baseY)" in js,
          "共享图表辅助：分段（断线）/ 折线 / 面积")
    check("chartSegments(vals, 40" in js, "硬盘行曲线缺测处断线")
    check("var lineSegs = rows.map" in js, "主曲线缺测处断线")
    check("svgGradient(areaDefs, gid, s.color" in js, "主曲线面积统一为渐变")
    check(".hc-area { stroke: none; opacity: 1; }" in css, "面积不再平涂，统一走渐变")
    check(".hc-grid" in css and "[5, 75, 145].forEach" in js, "主图与硬盘行统一 3 条网格线")
    check('x1="0" y1="6"' in js and 'x1="0" y1="33"' in js and 'x1="0" y1="60"' in js,
          "抽屉趋势图也统一为 3 条网格线")
    check("function svgTitle(svg, text, desc)" in js and "svgTitle(svg, chartLabel" in js,
          "SVG 补 title / desc（读屏可读）")
    check("hc.setAttribute('role', 'img')" in js
          and "hc.setAttribute('aria-label', chartLabel" in js, "主图 aria-label 由同一口径生成")
    check(".hc-thr {" in css and "conf.warnLine" in js, "主图可画阈值虚线")
    check("warnLine: (cpuWarn != null" in js and "label: 'CPU 留意 '" in js,
          "概览温度曲线补 CPU 留意阈值虚线")

    # ---- 数据新鲜度 ----
    check('id="staleBar"' in html and "function setStale(on)" in js
          and "body.classList.toggle('is-stale'" in js, "断线时标记数据已过期（顶栏提示条）")
    check("setStale(true);" in js and "setStale(false);" in js, "断线与恢复都切换过期标记")
    check("body.is-stale .hnum" in css, "过期时大号读数降透明度")

    # ---- 克制的数值动效 ----
    check("function tickNum(el)" in js and "el.animate(" in js
          and "{ opacity: .55 }, { opacity: 1 }" in js, "大号读数变化只做一次透明度微闪")
    check("prefers-reduced-motion: reduce" in css and "reduceMotion.matches" in js,
          "数值微闪遵守减弱动效偏好")

    # ---- 导航状态 ----
    check("setAttribute('aria-current', 'page')" in js, "当前页在导航上标记 aria-current")

    # ---- 文案与单位 ----
    check("'正在读取…'" in js and "'历史读取中…'" in js and "'历史积累中'" in js,
          "加载 / 积累文案统一为三套模板")
    check("'暂无足够聚合数据'" not in js and "'数据积累中 · '" not in js,
          "旧文案变体已清理")
    check("function ruleNameById(" in js and "FALLBACK_RULES" in js,
          "未知规则回退用中文名，不回显内部 id")
    check("'其他'" in js, "未知枚举回退为「其他」")
    check("tpCpuVal" in js and "tpMemVal" in js, "区间峰值补齐单位")

    # ---- 实测补修：缺测提示框吸附 + 恢复后强制重拉历史 ----
    check("function hasData(idx)" in js and "if (!hasData(i)) {" in js
          and "if (found < 0) return;" in js,
          "主图悬停遇到缺测点吸附到最近的有值采样点（提示框不再出现「—」）")
    check("function hasVal(idx)" in js and "if (!hasVal(i)) {" in js,
          "硬盘行悬停同样吸附到最近的有值采样点")
    check("maybeLoadHistory(true);" in js, "断线恢复后强制重拉历史（补齐断线期间的缺口）")
    check("setStale(false);" in js and "setStale(true);" in js,
          "连接恢复与断开都会切换过期标记")

    # ---- 规范同步 ----
    spec = (ROOT / "docs" / "ui-spec.md").read_text(encoding="utf-8")
    check("统一视觉与动效规范" in spec and "动效 token" in spec and "缺测断线" in spec,
          "ui-spec 已补「统一视觉与动效规范」章节")
    check((ROOT / "docs" / "roadmap.md").exists(),
          "路线图文件已建立（docs/roadmap.md）")


def test_settings_p0_ux():
    print("[27] 设置界面 P0（0.1.21）：固定头部 + 数据分区 + 规则实时文案 / 校验 / 每卡恢复默认")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
    css = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")
    html = (ROOT / "package" / "app" / "www" / "index.html").read_text(encoding="utf-8")
    spec = (ROOT / "docs" / "ui-spec.md").read_text(encoding="utf-8")
    ds_doc = (ROOT / "docs" / "data-sources.md").read_text(encoding="utf-8")
    dd = (ROOT / "package" / "app" / "maibo" / "datastats.py").read_text(encoding="utf-8")
    server = (ROOT / "package" / "app" / "server.py").read_text(encoding="utf-8")
    engine = (ROOT / "package" / "app" / "maibo" / "engine.py").read_text(encoding="utf-8")

    # 1) 固定头部 + 独立滚动区：关闭按钮不再绝对定位压在滚动区右上角
    check('<header class="settings-head" id="settingsHead">' in html
          and '<h2 id="settingsTitle">通用</h2>' in html
          and html.index('id="settingsClose"') > html.index('class="settings-side"')
          and html.index('id="settingsClose"') < html.index('class="settings-main"')
          and "position: absolute; top: 12px; right: 12px; z-index: 3;" not in css
          and ".settings-close {\n  flex: none;" in css,
          "设置弹层：固定头部（标题 + 关闭按钮）位于滚动区上方，关闭按钮不再绝对定位")
    check(".settings-body { display: flex; flex-direction: column;" in css
          and ".settings-head.is-scrolled { border-bottom-color: var(--hairline); }" in css
          and "overscroll-behavior: contain; scrollbar-gutter: stable; scrollbar-width: thin;" in css
          and ".settings-main::-webkit-scrollbar { width: 8px; }" in css
          and ".settings-main::-webkit-scrollbar-thumb {" in css
          and "settingsHeadEl.classList.toggle('is-scrolled', settingsMainEl.scrollTop > 2);" in js
          and "var titles = { general: '通用', rules: '告警规则', notify: '通知', collect: '采集', caps: '传感支持', data: '数据', about: '关于' };" in js,
          "滚动只发生在内容区，细滚动条 + 滚动后头部发丝分隔线，标题随分区切换")
    check(html.count('<section class="spane"') == 7
          and "<h2>通用</h2>" not in html and "<h2>告警规则</h2>" not in html
          and ".settings-head h2 {" in css
          and ".settings-head { min-height: 46px;" in css
          and ".settings-main { padding: 12px 16px 14px; }" in css
          and 'class="snav" data-spane="notify"' in html and 'data-sbody="notify"' in html
          and 'class="ruleactions"' not in html and "class=\"notify-actions\"" not in js,
          "七个分区不再重复 <h2>；移动端头部与内容区收紧，已移除底部粘性操作条")
    check('<div class="sgroup">数据</div>' in html
          and 'class="snav" data-spane="data"' in html
          and 'data-sbody="data"' in html and 'id="dataStats" class="datastats"' in html
          and 'data-clear="alerts"' not in html.split('data-sbody="general"')[1].split('data-sbody="rules"')[0]
          and 'data-clear="history"' not in html.split('data-sbody="general"')[1].split('data-sbody="rules"')[0]
          and 'data-clear="alerts"' in html.split('data-sbody="data"')[1].split('data-sbody="about"')[0]
          and 'data-clear="history"' in html.split('data-sbody="data"')[1].split('data-sbody="about"')[0]
          and 'data-clear="reads"' in html.split('data-sbody="general"')[1].split('data-sbody="rules"')[0]
          and '<h3 class="ssh">通知与重置</h3>' in html
          and "SQLite 数据库（WAL 模式）" in html,
          "侧栏新增独立「数据」分区；清空告警 / 清空历史迁入数据分区，通用保留通知与重置")

    # 2) 后端 /api/data/stats 与 datastats 模块
    check('"/api/data/stats": "_get_data_stats"' in server
          and "def _get_data_stats(self, user, head_only):" in server
          and "读取数据统计失败" in server
          and "def data_stats(self):" in engine
          and "build_data_stats(self.paths.db_path, self.paths.log_path)" in engine
          and "def build_data_stats(db_path, log_path, now=None):" in dd
          and "mode=ro" in dd
          and "dbstat" in dd and "out[str(name)] = int(row[1] or 0)" in dd
          and '"key": "samples"' in dd and '"key": "alert_events"' in dd
          and "log_files" in dd and "journal_mode" in dd,
          "新增只读 GET /api/data/stats：SQLite 文件 / 日志大小 + 分表条数 / 跨度，dbstat 失败回退 None")
    check("function loadDataStats(force)" in js
          and "api('api/data/stats')" in js
          and "function renderDataStats()" in js
          and "function dataSpanText(first, last)" in js
          and "data-data-retry" in js
          and "当前运行环境不支持按表统计大小" in js
          and "表大小按 SQLite 页统计" in js
          and ".datastats { display: flex;" in css and ".dsum {" in css
          and ".datagroup {" in css and ".dg-row {" in css
          and ".data-err {" in css and ".datanote {" in css
          and "if (name === 'data') {\n      loadDataStats();" in js
          and "state.dataStatsAt = 0;" in js
          and "if (state.dataStats && settingsOpen && state.settingsPane === 'data') loadDataStats(true);" in js
          and "当前有 " in js and "条告警记录" in js and "条历史与聚合记录" in js,
          "数据分区：进入即读取（10 秒缓存 / 重试 / 失败保留旧数据），渲染总占用与分表条数 / 跨度 / 保留期，清空后失效重读")
    check("function dataClearNote(scope)" in js
          and "html: conf.html + (note ? '<p class=\"dl-note\">' + esc(note) + '</p>' : '')," in js
          and "不返回任何绝对路径" in ds_doc
          and "本机数据占用统计" in ds_doc and "/api/data/stats" in ds_doc
          and "dbstat" in ds_doc and "`meta`" in ds_doc,
          "数据统计口径写入 docs/data-sources.md（含 dbstat 不可用不估算、无绝对路径）")

    # 3) 规则：实时条件句 / 行内校验 / 每卡恢复默认 / 未保存标记
    check("function ruleSummaryText(ruleId, vals)" in js
          and "function ruleNumText(v)" in js
          and "'CPU 封装超过 ' + f(vals.threshold) + '°C · 持续 ' + f(vals.duration_min) + ' 分钟'" in js
          and "'单容器 / 进程 ≥ ' + f(cores) + ' 核（' + f(vals.threshold) + '%）· 持续 ' + f(vals.duration_min) + ' 分钟'" in js
          and "'可用 < ' + f(vals.threshold) + '% · 持续 ' + f(vals.duration_min) + ' 分钟'" in js
          and "'每 ' + f(vals.window_min) + ' 分钟 ' + f(vals.threshold) + ' GB'" in js
          and "'机械硬盘 ≥' + f(vals.warn_hdd) + '°C / ≥' + f(vals.crit_hdd)" in js
          and "'≥' + f(vals.warn) + '% 留意 / ≥' + f(vals.crit) + '% 告警 · 持续 ' + f(vals.duration_min) + ' 分钟'" in js
          and "if (ruleId === 'array_degraded') return '成员掉线即记录';" in js
          and "if (ruleId === 'disk_health') return '健康失败 / 坏道计数 > 0 · 立即记录（SMART 可读时）';" in js
          and "var txt = ruleSummaryText(rule.id, vals);" in js
          and "if (textEl.textContent !== txt) textEl.textContent = txt;" in js,
          "ruleSummaryText 与后端 format_text 九条规则同格式；改输入即重算 .rc-text")
    check("function validateRuleCard(rule, card)" in js
          and "issues[key] = '不能为空';" in js
          and "issues[key] = '必须是数字';" in js
          and "issues[key] = '必须是整数';" in js
          and "issues[key] = '不能小于 ' + spec.min + (spec.unit || '');" in js
          and "issues[key] = '不能大于 ' + spec.max + (spec.unit || '');" in js
          and "issues[ck] = '告警阈值必须高于留意阈值';" in js
          and "issues.crit = '告警阈值必须高于留意阈值';" in js
          and 'class="rerr"' in js and "data-rfield=\"" in js
          and "inp.setAttribute('aria-invalid', 'true');" in js
          and "setRulesState('请先修正标红的输入', true);" in js
          and ".rerr { display: block;" in css and ".rfield.is-err .rinput {" in css
          and ".rerr:empty { display: none; }" in css,
          "行内校验覆盖空 / 非数字 / 非整数 / 越界与跨字段冲突，错误字段 aria-invalid 且阻止自动保存")
    check("function applyRuleDefaults(rule, card)" in js
          and "data-rule-revert=\"" in js and "恢复此条默认" in js
          and "function ruleDefaultsText(rule)" in js
          and "'默认：' + (hasNum ? ruleSummaryText(rule.id, d) : '启用') +" in js
          and ".rc-foot { display: flex;" in css and 'class="sbtn" data-rule-revert="' in js
          and "revert.disabled = (state.admin === false) || atDefault;" in js
          and "revert.title = atDefault ? '当前已是默认值' : '把这张卡片恢复为默认值（立即保存并生效）';" in js,
          "每卡底部显示默认条件句与「恢复此条默认」（重置该卡为默认并立即保存生效），已是默认时禁用")
    check("function ruleDraftIsDirty(rule, vals)" in js
          and "function ruleDraftIsDefault(rule, vals, issues)" in js
          and "function scheduleRulesSave(delay)" in js
          and "function flushRuleSaveTimer()" in js
          and "function autoSaveRules()" in js
          and "if (rulesSaving) { rulesSaveQueued = true; return; }" in js
          and "setRulesState('正在保存…', false);" in js
          and "setRulesState('已保存并立即生效', false);" in js
          and "api('api/rules', {\n      method: 'PUT'," in js
          and 'class="rbadge rcustom"' in js
          and "customBadge.hidden = !(rule.overridden && rule.overridden.length);" in js
          and "rdirty" not in js and "rdirty" not in css
          and 'id="rulesSave"' not in html and "byId('rulesSave')" not in js
          and 'class="snav-dirty"' not in html and ".snav-dirty" not in css
          and "有未保存的规则修改" not in js and "有未保存的通知修改" not in js,
          "即时保存：开关 / 分段 / 恢复此条默认与输入提交后自动 PUT /api/rules，状态栏显示正在保存 / 已保存并立即生效；移除保存按钮、未保存徽标、侧栏圆点与关闭拦截")
    check("function syncRuleCardsFromServer()" in js
          and "function setRuleSwitchState(card, on)" in js
          and "function setRuleEnumSelection(card, key, val)" in js
          and "setRuleEnumSelection(rcard, 'mode', 'off');" in js
          and "setRuleSwitchState(card, btn.getAttribute('data-rule-enum-val') !== 'off');" in js
          and "if (fieldEl.classList.contains('is-err') || inp.getAttribute('aria-invalid') === 'true') return;" in js,
          "规则保存成功后按服务端结果回写控件（停用规则同步提醒方式为 off、重新启用回到默认提醒方式），跳过聚焦与报错字段，避免启用状态与提醒方式不一致导致反复保存")
    check("if (rule) refreshRuleCard(rule, card);\n        updateRulesStatus();" in js
          and "refreshAllRuleCards();" in js
          and "function syncRuleState()" in js
          and "if (state.rulesDirty && !rulesSaving) autoSaveRules();" in js
          and "function flushSettingsSaves()" in js
          and "function setRuleButtonsDisabled(" not in js and "function resetRules(" not in js
          and 'id="rulesReset"' not in html and 'id="rulesState"' in html
          and "rulesStateTimer = setTimeout(function () {" in js,
          "输入实时刷新卡片状态；校验错误时阻止自动保存；切换分区或关闭设置时刷新未提交改动；规则状态提示自动收起且移除全局恢复默认按钮")

    # 4) 规范 + 台账关键字
    check("## 设置" in spec
          and "固定头部 `.settings-head`" in spec
          and "数据分区" in spec
          and "ruleSummaryText(ruleId, values)" in spec
          and "恢复此条默认" in spec,
          "ui-spec 已补 0.1.21 设置界面 P0 规范")

    # 5) 后端数据统计模块：真实 SQLite / 日志轮转统计与 dbstat 不可用回退
    from maibo.datastats import build_data_stats, _dbstat_bytes
    with tempfile.TemporaryDirectory(prefix="maibo-ds-") as tmp:
        dbp = os.path.join(tmp, "maibo.db")
        h = History(dbp)
        ae = AlertEngine(dbp)
        h.record({"ts": 1798000000, "cpu": {"pct": 12}})
        h.record({"ts": 1798000005, "cpu": {"pct": 13}})
        h.rollup(1798000100)
        logp = os.path.join(tmp, "app.log")
        Path(logp).write_text("hello", encoding="utf-8")
        Path(logp + ".1").write_text("old", encoding="utf-8")
        Path(logp + ".bak").write_text("ignored", encoding="utf-8")
        st = build_data_stats(dbp, logp)
        gs = {g["key"]: g for g in st["groups"]}
        ht = {t["key"]: t for t in gs["history"]["tables"]}
        at = {t["key"]: t for t in gs["alerts"]["tables"]}
        check(st["engine"] == "SQLite" and st["journal_mode"] == "wal"
              and ht["samples"]["rows"] == 2
              and ht["samples"]["first_ts"] == 1798000000
              and ht["samples"]["last_ts"] == 1798000005
              and "meta" in ht and "alert_events" in at
              and st["totals"]["log_files"] == 2 and st["totals"]["log_bytes"] == 8
              and st["totals"]["bytes"] >= st["totals"]["db_bytes"] + st["totals"]["log_bytes"]
              and tmp not in json.dumps(st, ensure_ascii=False),
              "build_data_stats：SQLite / WAL / 采样条数与跨度 / 日志轮转（忽略非数字后缀），不泄露路径")
        check(isinstance(st["dbstat"], bool)
              and (all(t["bytes"] is not None for g in st["groups"] for t in g["tables"]) if st["dbstat"]
                   else all(t["bytes"] is None for g in st["groups"] for t in g["tables"])),
              "build_data_stats：dbstat 可用给表字节，不可用全为 None（不估算）")

        class _NoDbstat:
            def execute(self, *a, **k):
                raise sqlite3.OperationalError("no such table: dbstat")

        check(_dbstat_bytes(_NoDbstat()) is None, "dbstat 不可用回退为 None")
        h.close()
        ae.close()




# ---------- [17] 0.1.23 B4：服务 / 端口列表完整与端口归属 ----------

def test_b4_ports_services():
    print("[17] 0.1.23 B4：服务 / 端口列表完整、端口归属与端口抽屉")
    from unittest import mock
    from maibo.collectors import (read_listening_ports, read_services, read_socket_units,
                                  common_port_usage)
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
    css = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")
    html = (ROOT / "package" / "app" / "www" / "index.html").read_text(encoding="utf-8")
    coll = (ROOT / "package" / "app" / "maibo" / "collectors.py").read_text(encoding="utf-8")

    # 1) 端口 >120 条不截断 + uid / 账号映射
    with tempfile.TemporaryDirectory(prefix="maibo-ports-") as tmp:
        proc = Path(tmp) / "proc"
        (proc / "net").mkdir(parents=True)
        lines = ["  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode"]
        def tcp_line(port, uid, inode, addr="0100007F", state="0A"):
            return ("  0: %s:%04X 00000000:0000 %s 00000000:00000000 00:00000000 00000000 %5d 0 %s 1 0000000000000000 100 0 0 10 0"
                    % (addr, port, state, uid, inode))
        lines.append(tcp_line(22, 0, 1000))
        lines.append(tcp_line(8080, 1000, 1001))
        for i in range(130):
            lines.append(tcp_line(20000 + i, 0, 2000 + i))
        (proc / "net" / "tcp").write_text("\n".join(lines) + "\n", encoding="utf-8")
        (proc / "net" / "tcp6").write_text(lines[0] + "\n", encoding="utf-8")
        udp_lines = [lines[0],
                     "  0: 00000000:0035 00000000:0000 07 00000000:00000000 00:00000000 00000000     0 0 3000 2 0000000000000000 100 0 0 10 0"]
        (proc / "net" / "udp").write_text("\n".join(udp_lines) + "\n", encoding="utf-8")
        (proc / "net" / "udp6").write_text(lines[0] + "\n", encoding="utf-8")
        etc = Path(tmp) / "etc"
        etc.mkdir()
        (etc / "passwd").write_text("root:x:0:0:root:/root:/bin/sh\nsilas:x:1000:1000::/home/silas:/bin/sh\n",
                                    encoding="utf-8")
        ports = read_listening_ports(proc, {}, etc_root=etc)
        by_port = {p["port"]: p for p in ports}
        check(len(ports) == 133 and 20129 in by_port,
              "read_listening_ports：>120 条监听完整返回（130+2 条 TCP + 1 条 UDP）")
        check(by_port[22]["uid"] == 0 and by_port[22]["user"] == "root"
              and by_port[8080]["uid"] == 1000 and by_port[8080]["user"] == "silas"
              and by_port[53]["proto"] == "UDP" and by_port[53]["user"] == "root",
              "read_listening_ports：解析 uid 列并映射 /etc/passwd 账号（失败回退 uid）")
        ports_no_etc = read_listening_ports(proc, {}, etc_root=Path(tmp) / "missing")
        p8080 = next(p for p in ports_no_etc if p["port"] == 8080)
        check(p8080["uid"] == 1000 and p8080["user"] is None,
              "read_listening_ports：passwd 不可读时保留 uid、user 为 None")

    # 2) 服务 >60 条不截断
    class _Res:
        def __init__(self, rc=0, out=""):
            self.returncode = rc
            self.stdout = out
    svc_lines = ["svc%02d.service loaded active running Service %02d" % (i, i) for i in range(75)]
    with mock.patch("maibo.collectors.subprocess.run", return_value=_Res(0, "\n".join(svc_lines))):
        svcs = read_services()
    check(len(svcs) == 75 and svcs[-1]["name"] == "svc74" and svcs[-1]["unit"] == "svc74.service",
          "read_services：>60 条返回全部运行中服务")
    with mock.patch("maibo.collectors.subprocess.run", side_effect=OSError("no systemctl")):
        check(read_services() is None, "read_services：systemctl 不可用时返回 None")

    # 3) systemctl list-sockets 可选映射（失败静默）
    sock_out = ("0.0.0.0:22 sshd.socket ssh.service\n"
                "[::]:80 nginx.socket nginx.service\n"
                "/run/foo.sock ignored.socket\n"
                "127.0.0.53%lo:53 systemd-resolved.service\n")
    with mock.patch("maibo.collectors.subprocess.run", return_value=_Res(0, sock_out)):
        units = read_socket_units()
    check(units.get(22) == "sshd.socket" and units.get(80) == "nginx.socket"
          and units.get(53) == "systemd-resolved.service" and 0 not in units,
          "read_socket_units：按端口映射 systemd 单元，忽略路径监听")
    with mock.patch("maibo.collectors.subprocess.run", side_effect=OSError("no systemctl")):
        check(read_socket_units() == {}, "read_socket_units：不可用时静默返回空映射")

    # 4) 常见端口用途字典
    check("SSH" in common_port_usage(22) and "HTTPS" in common_port_usage(443)
          and "SMB" in common_port_usage(445) and "NFS" in common_port_usage(2049)
          and "PostgreSQL" in common_port_usage(5432) and "飞牛" in common_port_usage(5666)
          and common_port_usage(50000) == "动态 / 临时端口"
          and common_port_usage(12345) == "未收录的端口",
          "common_port_usage：常见用途、动态端口与未收录兜底（非占用者断言）")

    # 5) 快照计数 / 端口 usage / 端口实体 + HTTP 接口
    with tempfile.TemporaryDirectory(prefix="maibo-b4-") as tmp:
        paths = Paths(etcdir=os.path.join(tmp, "etc"),
                      vardir=os.path.join(tmp, "var"),
                      tmpdir=os.path.join(tmp, "tmp"))
        store = SettingsStore(paths.settings_path)
        mon = Monitor(paths, store)
        now = 1798200000
        try:
            mon._services = [{"name": "svc%02d" % i, "unit": "svc%02d.service" % i,
                              "state": "active", "sub": "running", "desc": "Service"} for i in range(75)]
            mon._ports = [
                {"port": 15432, "proto": "TCP", "address": "0.0.0.0:15432", "bound": "0.0.0.0",
                 "uid": 0, "user": "root", "pid": None, "process": None, "inode": "1",
                 "container": "PostgreSQL_19"},
                {"port": 22, "proto": "TCP", "address": "0.0.0.0:22", "bound": "0.0.0.0",
                 "uid": 0, "user": "root", "pid": None, "process": None, "inode": "2",
                 "unit": "sshd.socket"},
                {"port": 137, "proto": "UDP", "address": "192.0.2.255:137", "bound": "192.0.2.255",
                 "uid": 0, "user": "root", "pid": None, "process": None, "inode": "3"},
            ]
            docker_snap = {"available": True, "items": [
                {"id": "cid-pg", "name": "PostgreSQL_19", "ports": [
                    {"public": 15432, "private": 5432, "type": "tcp"}]}],
                "running": 1, "stopped": 0, "total": 1}
            sample = {
                "sensors": {"count": 0, "items": [], "fans": []},
                "memory": {"psi": {"available": False, "status": "正常"}},
                "storage": {"arrays": [], "smart": {"available": False}},
                "gpu": {"available": False}, "npu": {"available": False},
                "network": {"interfaces": []}, "processes": {},
                "host": {}, "cpu": {},
            }
            snap = mon._build_snapshot(sample, docker_snap, {}, now)
            check(snap["services"]["count"] == 75 and len(snap["services"]["items"]) == 75,
                  "_build_snapshot：服务 count 与 items 均为完整 75 条")
            check(snap["ports_total"] == 3 and len(snap["ports"]) == 3
                  and all(p.get("usage") for p in snap["ports"])
                  and next(p for p in snap["ports"] if p["port"] == 15432).get("container") == "PostgreSQL_19",
                  "_build_snapshot：ports_total 与端口 usage / 容器映射")
            cap_svc = next(it for it in snap["capabilities"] if it["id"] == "services")
            check("75" in cap_svc["note"], "能力项系统服务计数使用真实总数")

            mon._snapshot = snap
            ep = mon.entity("port", "tcp:15432")
            check(ep and ep["kind"] == "port" and ep["port"] == 15432 and ep["protocol"] == "TCP"
                  and ep["addresses"] == ["0.0.0.0:15432"]
                  and ep["container"] == "PostgreSQL_19" and ep["container_id"] == "cid-pg"
                  and ep["usage"] == "未收录的端口"
                  and ep["usage_note"] == "常见用途，非占用者断言" and ep["spark"] == [],
                  "engine.entity('port','tcp:15432')：地址 / 归属容器 / 常见用途 / 说明")
            ep22 = mon.entity("port", "tcp:22")
            check(ep22 and ep22["unit"] == "sshd.socket" and ep22["user"] == "root"
                  and ep22["pid"] is None and "SSH" in ep22["usage"],
                  "engine.entity('port','tcp:22')：systemd 单元与系统账号层级")
            check(mon.entity("port", "udp:15432") is None
                  and mon.entity("port", "tcp:99999") is None
                  and mon.entity("port", "icmp:22") is None
                  and mon.entity("port", "bad") is None,
                  "engine.entity('port')：不存在 / 非法标识返回 None")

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
                st, body = _http(opener, port, "GET", "/api/entity/port/tcp:15432")
                check(st == 200 and body.get("kind") == "port" and body.get("container") == "PostgreSQL_19",
                      "GET /api/entity/port/tcp:15432 返回端口实体")
                st, _ = _http(opener, port, "GET", "/api/entity/port/udp:15432")
                check(st == 404, "GET /api/entity/port 不存在时返回 404")
                st, _ = _http(opener, port, "GET", "/api/entity/port/bad")
                check(st == 404, "GET /api/entity/port 不存在的端口标识返回 404")
                st, _ = _http(opener, port, "GET", "/api/entity/port/bad%20id")
                check(st == 400, "GET /api/entity/port 非法标识字符返回 400")
            finally:
                httpd.shutdown()
                httpd.server_close()
        finally:
            mon.history.close()
            mon.alerts.close()

    # 6) 静态约束：去截断 / 聚合 / 可点 / 抽屉 / 文案
    check("out[:120]" not in coll and "services[:60]" not in coll
          and "svcs.slice(0, 60)" not in js and "items.slice(0, 80)" not in js
          and "function boxMoreHtml(name, total, shown)" in js
          and "显示更多（剩余 " in js and "data-box-more" in js,
          "F-07 静态：后端 / 前端均去掉 60 / 120 / 80 硬截断，超长列表可「显示更多」")
    check("uid = int(parts[7])" in coll and "etc_root" in coll
          and "def read_socket_units()" in coll and "def common_port_usage(port)" in coll
          and "5666: \"飞牛 fnOS 系统入口\"" in coll
          and "port" in maibo_server.ENTITY_KINDS,
          "F-06 静态：uid/账号、可选 systemd socket 映射、常见端口字典、ENTITY_KINDS 含 port")
    check("function aggPortRows(ports)" in js
          and "return ent('port', String(proto || 'tcp').toLowerCase() + ':' + port);" in js
          and "var PORT_USAGE_NOTE = '常见用途，非占用者断言';" in js
          and "var PORT_USAGE_UNKNOWN = '未收录的端口';" in js
          and "if (pUsage === PORT_USAGE_UNKNOWN && pOwner.kind === 'none') pUsage = '未收录的端口，归属需查看占用进程';" in js
          and "5666: '飞牛 fnOS 系统入口'" in js
          and "系统服务 · " in js and "未识别归属" in js
          and "来自连接表的系统账号" in js
          and "由系统服务 ' + (pt.unit || pOwner.name) + ' 的端口映射确定" in js
          and "系统服务，应用账号无权查看进程名" not in js
          and "if (kind === 'port')" in js and "if (kind === 'port') return '端口';" in js
          and "个端口 · ' + ports.length + ' 条监听" in js
          and "class=\"portuse\"" in js
          and "常见用途仅为解释，非占用者断言" in html and "未识别归属" in html,
          "F-06 静态：按 (port, proto) 聚合地址、全部端口可点、常见用途说明与端口抽屉")
    check(".t-ports .trow, .t-port .trow { grid-template-columns: 56px 1.2fr 1.35fr 48px 1.1fr 62px; min-width: 640px; }" in css
          and ".t-ports .tname, .t-port .tname { overflow: hidden; }" in css
          and "56px 1.25fr 1.3fr 46px" not in css
          and "56px 1.1fr 48px 1.2fr" not in css
          and ".portuse { min-width: 0;" in css and ".tmore {" in css,
          "F-06 静态：网络 / 容器端口表共用六列模板（归属可伸缩省略、协议固定 48px）与显示更多按钮样式")




# ---------- [18] 0.1.23 B5：已恢复去重与对象同名去重 ----------

def test_b5_alert_copy():
    print("[18] 0.1.23 B5：已恢复去重（概览 / 抽屉 / 通知 / 记录表）与对象同名去重")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")

    worth_fn = js[js.index("function renderWorth(ctx) {"):js.index("function renderOverview(ctx) {")]
    check("function renderWorth(ctx) {" in js
          and "dispNow === 'recovered' ? '已恢复'" not in js
          and "ackBadgeHtml(ev)" in worth_fn and "已恢复" not in worth_fn,
          "M-03 概览「值得关注」面板保留，已恢复仍不叠加重复徽标（由 ackBadgeHtml 输出单个徽标）")

    rec_fn = js[js.index("function renderAlertRecords() {"):js.index("function setAlertsUpdating(on)")]
    check("(dispositionOf(ev) === 'recovered' ? '' : ackBadgeHtml(ev)) + '</span>'" in rec_fn
          and "if (d === 'recovered') return '<span class=\"tag\">已恢复</span>';" in js
          and "'<span class=\"pill is-ended\"><i></i>已恢复</span>'" in rec_fn,
          "M-03 记录表：事件列不再叠加已恢复徽标，状态列保留单个已恢复")

    notif_fn = js[js.index("function renderNotifications() {"):js.index("function loadNotifications(")]
    check("var bits = [timeAgo(ev.started_at, now)];" in notif_fn
          and "if (ongoing) bits.push('持续中');" in notif_fn
          and "ongoing ? '持续中' : '已恢复'" not in notif_fn
          and "ackBadgeHtml(ev) + '</span>'" in notif_fn,
          "M-03 通知条目：meta 去掉固定已恢复，保留徽标单个已恢复")

    drawer = js[js.index("function renderDrawerAlert(data) {"):js.index("function renderDrawerPort(data) {")]
    check("var subBits = ['告警', sevLabel(sev), ongoing ? '持续中' : '已恢复'];" in drawer
          and "if (ongoing && dispLabel) subBits.push(dispLabel);" in drawer
          and "dminiHtml('i-pulse', 'c-gray', '持续', fmtDurationShort(ev.duration_seconds), '', ongoing ? '仍在持续' : '') +" in drawer
          and "if (ongoing) {" in drawer
          and "metaPairs.push(['处置状态', dispLabel]);" in drawer
          and "metaPairs.push(['提醒状态', ackStateLabel(ev)]);" in drawer
          and "'已恢复') + ' · ' + dispLabel" not in drawer
          and "ongoing ? '仍在持续' : '已恢复'" not in drawer,
          "M-03 告警抽屉：副行已恢复不拼处置标签、持续格副行去掉已恢复、已恢复隐藏提醒状态")

    check("function alertObjectText(ev)" in js
          and "if (subj === kind) return subj;" in js
          and "if (subj.indexOf(kind) !== -1) return subj;" in js
          and "if (!subj) return kind || '—';" in js
          and "['对象', alertObjectText(ev)]," in js
          and "(ev.subject || '—') + (ev.kind ? ' · ' + ev.kind : '')" not in js,
          "M-04 告警抽屉对象行：subject 与 kind 同名或已包含时只显示一次，空 subject 回退 kind")


# ---------- [19] 0.1.24 / 0.1.30：容器侧栏监听端口默认全量、超 48 脚注折叠 ----------

def test_port_chips_inline_expand():
    print("[19] 0.1.24 / 0.1.30：容器侧栏监听端口默认全量、超 48 脚注折叠")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
    css = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")
    check("var PORT_CHIPS_LIMIT = 48;" in js
          and "var portChipsExpanded = false;" in js
          and "var PORT_CHIPS_COLLAPSED" not in js
          and "var overLimit = byPort.length > PORT_CHIPS_LIMIT && !portChipsExpanded;" in js
          and "var shownP = overLimit ? byPort.slice(0, PORT_CHIPS_LIMIT) : byPort;" in js,
          "监听端口默认全量展示，超过 48 个才折叠；展开状态保留在内存（轮询不折叠）")
    check('data-port-toggle="1" aria-expanded="false" aria-controls="portChips">展开其余 ' in js
          and "' 个端口</button>'" in js
          and 'data-port-toggle="1" aria-expanded="true" aria-controls="portChips">收起端口</button>' in js
          and "is-more" not in js and "is-more" not in css
          and 'data-open-tab="ports" title="查看全部' not in js,
          "折叠入口改为卡片脚注文字按钮（aria-expanded 同步），不再渲染 +N 假端口气泡")
    check("setHTMLCached('portsFoot'," in js
          and "aria-controls=\"boxTableCard\">查看端口明细" in js
          and "'<span class=\"sf-hint\">点击气泡查看详情</span>'" in js
          and "'<span class=\"sf-acts\">' + portToggleHtml +" in js
          and "var activeBtn = document.querySelector('#boxTabs .seg[data-box=\"' + name + '\"]');" in js
          and "if (activeBtn) boxLens.set(activeBtn, true);" in js
          and ".side-foot .link { padding: 0; font-size: inherit; line-height: inherit; vertical-align: baseline; }" in css,
          "卡片脚注保留「查看端口明细」入口跳下方端口页签，选中态与滑轨同步（0.1.31 改为分组布局与缓存写入）")
    click_region = js[js.index("var portToggleEl = t.closest('[data-port-toggle]');"):
                      js.index("var tabEl = t.closest('[data-open-tab]');")]
    check("portChipsExpanded = !portChipsExpanded;" in click_region
          and "renderContainers(snapCtx(state.snapshot));" in click_region
          and "var nextPortToggle = document.querySelector('#portsFoot [data-port-toggle]');" in click_region
          and "nextPortToggle.focus({ preventScroll: true });" in click_region
          and "'data-port-toggle'" in js[js.index("var FOCUS_KEY_ATTRS"):js.index("function focusSigOf")],
          "点击脚注展开 / 收起立即重绘气泡并把焦点留在切换按钮（data-port-toggle 进入焦点保持名单）")


# ---------- [20] 0.1.25：端口类别与配色 ----------

def test_port_category_colors():
    print("[20] 0.1.25：端口类别配色（气泡 / 图例 / 表格 / 抽屉）")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
    css = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")
    html = (ROOT / "package" / "app" / "www" / "index.html").read_text(encoding="utf-8")

    check(all(t in css for t in [
              "--port-cat-remote: #007AFF;", "--port-cat-web: #34C759;", "--port-cat-file: #FF9500;",
              "--port-cat-data: #AF52DE;", "--port-cat-infra: #30B0C7;", "--port-cat-container: #A2845E;",
              "--port-cat-other: #8E8E93;"])
          and all(t in css for t in [
              "--port-cat-remote: #0A84FF;", "--port-cat-web: #30D158;", "--port-cat-file: #FF9F0A;",
              "--port-cat-data: #BF5AF2;", "--port-cat-infra: #64D2FF;", "--port-cat-container: #C4A27A;",
              "--port-cat-other: #98989D;"])
          and ".pcat-remote { --pc: var(--port-cat-remote); --pc-ink: var(--accent-ink); }" in css
          and ".pcat-container { --pc: var(--port-cat-container); --pc-ink: var(--box-ink); }" in css
          and ".portbubble.is-container" not in css and ".portbubble.is-system" not in css,
          "7 类端口色板：深浅主题各有 token 并映射到 .pcat-* 共用变量（0.1.32 起补 --pc-ink 文字色）")

    check("var PORT_CATS = {" in js
          and "var PORT_CAT_ORDER = ['remote', 'web', 'file', 'data', 'infra', 'container', 'other'];" in js
          and "22: 'remote', 80: 'web', 443: 'web'," in js
          and "111: 'file', 137: 'file', 138: 'file', 139: 'file', 445: 'file', 548: 'file', 2049: 'file'," in js
          and "3306: 'data', 5432: 'data', 6379: 'data'," in js
          and "53: 'infra', 1900: 'infra', 5353: 'infra', 5666: 'infra'" in js
          and "function portCategory(p) {" in js
          and "isC = !!(p.container || (p.ownerInfo && p.ownerInfo.kind === 'container') ||" in js
          and "function renderPortLegend(elId, rows) {" in js
          and "el.innerHTML = PORT_CAT_ORDER.filter(function (id) { return counts[id]; })" in js,
          "端口类别映射（远程 / 网页 / 文件共享 / 数据库 / 系统与网络 / 容器 / 其它）与图例生成")

    check("renderPortLegend('netPortLegend', agg.rows);" in js
          and "renderPortLegend('portCatLegend', byPort);" in js
          and "'<button type=\"button\" class=\"portbubble ' + cat.cls + '\" data-entity=\"'" in js
          and js.count("'<div class=\"trow ' + cat.cls + '\" data-entity=\"'") == 2
          and js.count("'<span class=\"portnum\"><i class=\"pcdot\" aria-hidden=\"true\"></i>' + esc(g.port) + '</span>'") == 2
          and "var cat = portCategory(g);" in js
          and "is-container" not in js and "is-system" not in js,
          "气泡与下方端口表行（网络页 / 容器页）按类别着色并带色点，标题带类别")

    check("var pCat = portCategory(pt);" in js
          and "pProto + ' · ' + pCat.label + ' · ' + pOwnerHead" in js
          and "dminiHtml('i-search', 'c-net', '常见用途', pUsage, '', pCat.label + ' · ' + pUsageNote)" in js
          and "['端口类别', pCat.label]," in js,
          "端口抽屉同步显示类别（副标题 / 常见用途磁贴 / meta）")

    check('id="portCatLegend" hidden' in html and 'id="netPortLegend" hidden' in html
          and ".portcat-legend { display: flex;" in css
          and ".pcdot { width: 7px; height: 7px;" in css
          and ".portnum { display: inline-flex;" in css
          and "color: var(--pc-ink, var(--ink));" in css,
          "类别图例容器与端口列色点 / 同色端口号样式")


# ---------- [21] 0.1.26：告警类别标签（窗口 → 磁盘 / 网络） ----------

def test_alert_kind_labels():
    print("[21] 0.1.26：告警类别标签去占位词「窗口」（值得关注 / 通知 / 弹框 / 抽屉）")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")

    check("function alertKind(ev)" in js
          and "return (!k || k === '窗口') ? '' : k;" in js
          and "function alertKindLabel(ev)" in js
          and "return alertKind(ev) || ruleShort(ev && ev.rule);" in js,
          "alertKind 把空值与旧库占位词「窗口」归一化为空，alertKindLabel 回退规则短名（磁盘 / 网络）")

    check("function renderWorth(ctx) {" in js
          and "esc(alertKindLabel(ev))" in js
          and "esc(ev.kind || ruleShort(ev.rule))" not in js,
          "概览「值得关注」与通知等告警类别标签统一用 alertKindLabel")

    obj = js[js.index("function alertObjectText(ev) {"):js.index("function ackStateLabel(ev) {")]
    check("var kind = alertKind(ev);" in obj
          and "var kind = String(ev.kind || '').trim();" not in obj,
          "告警对象行（抽屉）经 alertKind 归一化")

    modal = js[js.index("function openAlertModal(ev) {"):js.index("function closeAlertModal(")]
    check("var objText = alertObjectText(ev);" in modal
          and "if (objText && objText !== '—') metaBits.push(objText);" in modal
          and "if (ev.kind) metaBits.push(ev.kind);" not in modal,
          "紧急弹框 meta 用 alertObjectText 去重，不再单独拼 ev.kind / ev.subject")

    notif = js[js.index("function renderNotifications() {"):js.index("function loadNotifications(")]
    check("'<span class=\"tag\">' + esc(alertKindLabel(ev)) + '</span>'" in notif
          and "esc(ev.kind)" not in notif,
          "通知条目 tag 用 alertKindLabel，窗口事件显示磁盘 / 网络")

    # 后端：窗口累计类规则新事件的 kind 不再写占位词
    with tempfile.TemporaryDirectory(prefix="maibo-kind-") as tmp:
        e = AlertEngine(os.path.join(tmp, "a.db"), now=1800000000)
        e.set_rules({"disk_write": {"threshold": 0.5, "window_min": 10}})
        t0 = 1800000000
        each = 100 * 1024 * 1024   # 每秒 100 MB，6 秒累计 0.6 GB 超过 0.5 GB 阈值
        for i in range(10):
            t = t0 + i
            e.on_sample({"ts": t,
                         "storage": {"dr_bytes_inc": 0, "dw_bytes_inc": each},
                         "network": {"rx_bytes_inc": 0, "tx_bytes_inc": 0}}, now=t)
        rows = e._conn.execute(
            "SELECT rule, subject, kind, subject_id FROM alert_events WHERE rule='disk_write' ORDER BY id"
        ).fetchall()
        check(len(rows) >= 1 and all(r["subject"] == "磁盘" and r["kind"] == ""
                                     and r["subject_id"] == "window" for r in rows),
              "后端磁盘写入窗口事件 kind 为空（不再写入「窗口」），subject 保持「磁盘」")
        e.close()



# ---------- [22] 0.1.29 上线前整改 ----------

def test_0_1_29_prelaunch_fixes():
    print("[22] 0.1.29 上线前整改（单盘全路径 / 对比度 / 健康卡删除 / 端口 / 可访问性）")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
    html = (ROOT / "package" / "app" / "www" / "index.html").read_text(encoding="utf-8")
    css = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")
    eng = (ROOT / "package" / "app" / "maibo" / "engine.py").read_text(encoding="utf-8")
    coll = (ROOT / "package" / "app" / "maibo" / "collectors.py").read_text(encoding="utf-8")
    man = (ROOT / "package" / "manifest").read_text(encoding="utf-8")

    # 单盘全路径：传感行 / 能力项 / 存储异常 / 缺失成员 / 物理表 / 抽屉 / 搜索
    check("arraySingle: arrSingle," in js and "arrayLabel: arrLabel," in js
          and "if (e.diskArraySingle) {" in js and "bits.push(e.diskArrayLabel || '单盘');" in js
          and "bits.push('无冗余');" in js
          and "var arrTitle = arr.single_disk ? raidLabel(arr) : (arr.name + ' · ' + raidLabel(arr));" in js
          and "if (!arr.single_disk && arr.raid_disks != null && arr.active_disks != null)" in js
          and "var showSlot = !!(m && m.slot != null && !(arr && arr.single_disk));" in js
          and "arr.single_disk ? '未检测到磁盘' : ('RAID 成员数 ' + arr.raid_disks)" in js
          and "var memLabel = arr.single_disk ? '所在磁盘' : '成员磁盘';" in js
          and "var badgeCls = (arr && !arr.single_disk) ? ('is-' + String(arr.level || 'single').toLowerCase()) : 'is-single';" in js
          and "if (arr && arr.single_disk) ownSubBits.push('单盘 · 无冗余');" in js
          and "if (a.single_disk) return raidLabel(a) + ' · 无冗余';" in js
          and "阵列槽位 ' + esc(String(m.slot))" in js
          and "阵列槽位 ' + esc(String(d.slot))" in js
          and "desc: '存储空间 · 磁盘'" in js
          and "存储空间 · RAID" not in js,
          "P0-01 / P1-01 / P1-02 / P2-06 / P2-12：单盘全路径不出现 md / RAID / 槽位，单盘 · 无冗余")

    # 能力项单盘 / 多成员阵列（后端实际构造）
    with tempfile.TemporaryDirectory(prefix="maibo-0129-") as tmp:
        paths = Paths(etcdir=os.path.join(tmp, "etc"),
                      vardir=os.path.join(tmp, "var"),
                      tmpdir=os.path.join(tmp, "tmp"))
        store = SettingsStore(paths.settings_path)
        mon = Monitor(paths, store)
        try:
            sample = {
                "sensors": {"count": 0, "items": [], "fans": []},
                "memory": {"psi": {"available": False, "status": "正常"}},
                "storage": {"arrays": [
                    {"name": "md0", "single_disk": True, "raid_label": "单盘", "level": "raid1"},
                    {"name": "md1", "single_disk": True, "raid_label": "单盘", "level": "raid1"},
                ], "smart": {"available": False, "reason": "需要系统权限"}},
                "gpu": {"available": False}, "npu": {"available": False},
                "network": {"interfaces": []},
            }
            items = mon._build_capabilities(sample, {"available": False}, None, [])
            note = {it["id"]: it for it in items}["raid"]["note"]
            check(note == "已获取 2 个单盘存储空间" and "md" not in note and "RAID" not in note,
                  "P0-01 能力项：单盘只写「已获取 2 个单盘存储空间」，不出现 md / RAID")
            sample["storage"]["arrays"].append(
                {"name": "md2", "single_disk": False, "raid_label": "RAID 5", "level": "raid5"})
            note2 = {it["id"]: it for it in mon._build_capabilities(sample, {"available": False}, None, [])}["raid"]["note"]
            check(note2 == "已获取 2 个单盘存储空间、1 个 RAID 阵列：md2（RAID 5）",
                  "P0-01 能力项：单盘与多成员阵列混合时分别计数")
            # 历史告警标题归一
            e = AlertEngine(os.path.join(tmp, "alerts.db"), now=1800000000)
            ev = e._decorate({
                "id": 1, "rule": "disk_write", "title": "写入磁盘量突增", "subject": "磁盘",
                "kind": "", "subject_id": "window", "peak": 1.0, "unit": "GB", "threshold": 5.0,
                "started_at": 1800000000, "ended_at": 1800000060, "status": "resolved",
                "severity": "warning", "detail": "",
            }, 1800000100)
            check(ev["title"] == "磁盘写入量突增",
                  "P1-04 历史告警标题按规则归一化（写入磁盘量突增 → 磁盘写入量突增）")
            e.close()
        finally:
            mon.history.close()
            mon.alerts.close()

    # 商店描述与清空说明
    check("容器停止" not in man and "建议动作" not in man and "两套显示密度" not in man
          and "四态处置与稍后提醒" in man and "简约 / 专业两种视图" in man,
          "P1-05 manifest desc 按真实能力改写（无容器停止 / 建议动作 / 两套显示密度）")
    check("删除全部告警记录、每日计数、已读记录，以及处置状态（已处理 / 长期关注）与稍后提醒" in html
          and "不影响历史采样" in html
          and "关闭提醒" not in html and "关闭提醒" not in js
          and "处置状态（已处理 / 长期关注）与稍后提醒" in js,
          "P1-03 清空告警记录说明与后端实际清理范围一致，全站无「关闭提醒」")

    # 值得关注方案 A
    check('al-kpi-sub">持续中与近 24 小时' in html
          and "列出正在持续与近 24 小时内发生的事件（含已恢复）" in js
          and "'持续中与近 24 小时 ' + (asum.worth_count || 0) + ' 条'" in js,
          "P2-01 值得关注统一写「持续中与近 24 小时」（方案 A，口径不变）")

    # 端口：表列序一致 / 未收录文案 / 抽屉归属
    check(js.count("<span>端口</span><span>监听地址</span><span>归属</span><span>协议</span>") == 2
          and js.count("常见用途</span><span>状态</span></div>';") == 2
          and 'COMMON_PORT_UNKNOWN = "未收录的端口"' in coll
          and "var PORT_USAGE_UNKNOWN = '未收录的端口';" in js
          and "if (pUsage === PORT_USAGE_UNKNOWN && pOwner.kind === 'none') pUsage = '未收录的端口，归属需查看占用进程';" in js
          and "else if (pOwner.kind === 'container') pProcSub = '由容器 ' + pOwner.name + ' 的端口映射确定';" in js
          and "else if (pOwner.kind === 'unit') pProcSub = '由系统服务 ' + (pt.unit || pOwner.name) + ' 的端口映射确定';" in js
          and "来自连接表的系统账号" in js
          and "系统服务，应用账号无权查看进程名" not in js,
          "P2-02 / P2-08：两处端口表列序一致；未收录写短句；已识别归属不再写「无权查看」")
    check("var portDup = {};" in js
          and "var protoTag = portDup[String(g.port)] > 1" in js
          and '<em class="pb-proto">' in js
          and ".portbubble b .pb-proto {" in css,
          "P3-02 容器页同端口 TCP / UDP 气泡标出协议后缀")

    # GPU / NPU 表头 tnum
    check("(isGpu ? '显存' : '内存') + '</span><span class=\"tnum\">温度</span><span class=\"tnum\">频率</span></div>';" in js
          and "'<div class=\"trow t-th\" aria-hidden=\"true\"><span>设备</span><span class=\"tnum\">利用率</span><span class=\"tnum\">' +" in js,
          "P2-05 GPU / NPU 表头显存（内存）/ 温度 / 频率带 tnum")

    # 对比度：只调文字 token 与语义文字色，按钮品牌底色保持
    light = css[:css.index('[data-theme="dark"]')]
    dark = css[css.index('[data-theme="dark"]'):css.index('/* ============ 基础')] if '/* ============ 基础' in css else css[css.index('[data-theme="dark"]'):]
    check("--ink-2: rgba(60, 60, 67, .82);" in light and "--ink-3: rgba(60, 60, 67, .74);" in light
          and "--accent-ink: #0062CC;" in light and "--red-ink: #D70015;" in light
          and "--ink-3: rgba(235, 235, 245, .52);" in dark
          and "--accent-ink: #409CFF;" in dark and "--red-ink: #FF6961;" in dark
          and "--accent: #007AFF;" in light and "--red: #FF3B30;" in light
          and "--accent: #0A84FF;" in dark and "--red: #FF453A;" in dark
          and ".btn.primary { background: var(--accent);" in css
          and ".btn.danger { background: var(--red);" in css
          and ".dbtn.primary { background: var(--accent);" in css
          and ".sbtn.primary { background: var(--accent);" in css
          and not re.search(r"border-color:\s*var\(--accent-ink\)", css),
          "P1-06 对比度只调文字 token 与语义文字色；按钮品牌蓝 / 红底保持不变")

    # 删除系统健康卡
    check('id="health"' not in html and "card-health" not in html
          and "card-health" not in js and "card-health" not in css
          and "healthStatus" not in js and "healthNote" not in js and "healthLink" not in js
          and "hb-v" not in css and "hb-track" not in css
          and "is-7" not in css and "is-8" not in css,
          "P2-16 系统健康卡整卡删除（HTML / JS / CSS 无残留），网格不再有 is-7 / is-8")

    # 动效 token 与按压缩放
    decls = re.findall(r"(?:^|[;{]\s*)(transition|animation)\s*:\s*([^;}]+)", css)
    bare = [(p, v.strip()) for p, v in decls if re.search(r"\b\d*\.?\d+(?:ms|s)\b", v)]
    check(not bare
          and "--dur-pulse: 1.3s;" in css and "--dur-sens-pulse: 2s;" in css
          and "animation: trendSwapIn var(--dur-4) var(--ease-out);" in css
          and "animation: maiboPulse var(--dur-pulse) var(--ease-standard) infinite;" in css
          and "animation: sensLivePulse var(--dur-sens-pulse) var(--ease-soft) infinite;" in css
          and ".trow[data-entity], .settings-close, .drawer-close" in css,
          "P2-09 / P2-10：按压名单补齐；动效全部走 token，CSS 无裸时长")

    # 文案与术语 / 已知值回退 / 焦点与主题栏
    check("if (metaTheme) metaTheme.setAttribute('content', root.dataset.theme === 'dark' ? '#07080B' : '#EFEFF4');" in js
          and "if (d && DISPOSITION_LABELS[d]) return d;" in js
          and "if (d === 'dismissed') d = 'handled';" in js and "else if (d === 'pinned') d = 'watching';" in js
          and "return '阵列';" in js
          and "function procStateLabel(st) {" in js and "return '其他';" in js
          and "function containerStatusLabel(status, state) {" in js
          and "function powerStateLabel(v) {" in js
          and "fmtNum(sec / 3600, 0)" not in js
          and "表大小按 SQLite 页统计" in js and "分类合计 " in js
          and "var sign = perDay > 0 ? '+' : (perDay < 0 ? '−' : '');" in js
          and "sign + fmtBytes(Math.abs(perDay)) + '/天'" in js
          and "更新频率" not in html and "刷新频率" in html
          and "已使用交换" not in html and "交换空间" in html
          and "本机没有检测到" in js and "本机未检测到" not in js,
          "P2-04 / P2-14 / P2-15 / P3-02 / P3-03：术语、未知值回退、温度与文案统一")

    # 可访问性：SVG aria-hidden / 标题层级 h2 / Esc / 无健康卡
    check(all("aria-hidden" in m.group(0) for m in re.finditer(r"<svg\b[^>]*>", html))
          and js.count('<svg class="ic" aria-hidden="true"') == js.count('<svg class="ic"')
          and '<kbd>Esc</kbd>' in html
          and len(re.findall(r"<h3\b", html)) == 5 and html.count('<h3 class="ssh">') == 5
          and ".tablehead h2" in css and ".pool-title h3" in css and "summary h2" in css,
          "P3-04 / P3-06：装饰 SVG 全部 aria-hidden，页面标题为 h2（保留设置分组 h3），Esc 大小写统一")

    # 主题色 meta 随 data-theme
    check('<meta name="theme-color" id="themeColor" content="#EFEFF4">' in html,
          "P3-05 theme-color 由 setTheme 同步（浅 #EFEFF4 / 深 #07080B）")


# ---------- [23] 0.1.30：容器与服务页命名 / 三数概览 / 端口表与侧栏 ----------

def test_0_1_30_containers_services_page():
    print("[23] 0.1.30：容器与服务页命名、三数概览、端口表列宽与监听端口默认全量")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
    html = (ROOT / "package" / "app" / "www" / "index.html").read_text(encoding="utf-8")
    css = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")
    spec = (ROOT / "docs" / "ui-spec.md").read_text(encoding="utf-8")
    page = html[html.index('id="page-containers"'):html.index('id="page-alerts"')]

    check('<span>容器与服务</span>' in html
          and 'id="page-containers" data-page="containers" aria-label="容器与服务"' in html
          and 'id="mobContainers"' not in html
          and '<button type="button" class="mtab" data-goto="more" aria-haspopup="dialog">' in html
          and 'id="moreSheet"' in html
          and "containers: '容器与服务'" in js
          and "label: '容器与服务', desc: '容器 · 系统服务 · 端口', go: 'containers'" in js
          and "容器与服务页显示已在设置中关闭" in html
          and "→ 容器与服务 →" in js
          and "可在容器与服务页查看全部" in js
          and "var PAGES = ['overview', 'cpu', 'memory', 'storage', 'network', 'gpu', 'npu', 'sensors', 'containers', 'alerts'];" in js
          and '<span>容器</span>' not in html and '容器 · 此刻' not in html,
          "页面命名统一为「容器与服务」（顶栏 / 页面 aria / 移动底栏 / PAGE_TITLES / 搜索 / 设置 / 引导 / 存储脚注），路由仍为 containers")

    check('<span class="cname">容器与服务 · 此刻</span>' in page
          and page.count('class="hkpi"') == 3
          and 'id="boxRunning"' in page and '个容器在运行' in page and 'id="boxSub"' in page
          and 'id="boxHeroSvc"' in page and '个系统服务' in page and 'id="boxHeroSvcSub"' in page
          and 'id="boxHeroPorts"' in page and '个监听端口' in page and 'id="boxHeroPortsSub"' in page
          and 'boxStatRunning' not in page and 'boxStatRunning' not in js
          and 'boxStatSvc' not in page and 'boxStatSvc' not in js
          and page.count('class="statcard glass"') == 3
          and 'id="boxStatCpu"' in page and 'id="boxStatMem"' in page and 'id="boxTopBtn"' in page,
          "顶部大卡改为容器运行 / 系统服务 / 监听端口三数概览；重复的容器、系统服务统计卡已删除，统计条保留 3 张")

    check('data-hero="cpuTotal" aria-label="容器合计 CPU 趋势（仅容器）"' in page
          and 'id="boxLegendLimit">容器合计 CPU（仅容器）</span>' in page
          and "label: '容器合计 CPU 走势（仅容器）'" in js
          and "setText('boxLegendLimit', '容器合计 CPU（仅容器） · ' + logical + ' 核上限 ' + (logical * 100) + '%');" in js
          and (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8").count("hist: 'dcpu'") == 1,
          "下方曲线只展示容器合计 CPU 并明确标注「仅容器」，不把无历史的系统服务 / 端口计数拼进趋势图")

    check("setText('boxRunning', ct.available ? String(ct.running != null ? ct.running : 0) : '—');" in js
          and "setText('boxSub', ct.available" in js
          and "(ct.stopped ? ('另有 ' + ct.stopped + ' 个已停止') : ((ct.running || 0) ? '全部在运行' : '暂无容器'))" in js
          and "setText('boxHeroSvc', sv.available ? String(sv.count || 0) : '—');" in js
          and "'运行中的系统服务'" in js and "运行中的系统服务 · 只读查询" not in js
          and "setText('boxHeroPorts', String(byPort.length));" in js
          and "setText('boxHeroPortsSub', ports.length ? (ports.length + ' 条监听') : '暂未获取监听端口');" in js
          and "setText('boxStatRunning'" not in js and "setText('boxStatSvc'" not in js,
          "三数概览取值：容器运行 / 已停止、系统服务可用性、去重端口数与监听条数")

    check(".hero-kpis { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 4px 0; margin-top: 6px; }" in css
          and ".hkpi { min-width: 0; padding: 0 14px; }" in css
          and ".hkpi + .hkpi { border-left: 1px solid var(--hairline); }" in css
          and ".hero-kpis .hnum { font-size: 40px; }" in css
          and ".hk-sub {" in css
          and "#page-containers .hero, #page-cpu .hero { align-items: stretch; }" in css
          and "#page-containers .hero { align-items: start; }" not in css
          and ".hero-kpis { grid-template-columns: 1fr; gap: 10px; }" in css
          and ".hero-kpis .hnum { font-size: 30px; }" in css,
          "三数概览三列分隔与 ≤760px 单列；容器页主卡 / 侧栏等高对齐（0.1.31 起）")

    check(".t-ports .trow, .t-port .trow { grid-template-columns: 56px 1.2fr 1.35fr 48px 1.1fr 62px; min-width: 640px; }" in css
          and ".t-ports .tname, .t-port .tname { overflow: hidden; }" in css
          and ".t-ports .trow, .t-port .trow { min-width: 620px; }" in css
          and "56px 1.25fr 1.3fr 46px" not in css
          and "56px 1.1fr 48px 1.2fr" not in css,
          "网络页与容器页端口表共用六列模板：归属列可伸缩省略、协议列固定 48px，修复文字重叠")

    check("var PORT_CHIPS_LIMIT = 48;" in js
          and "var overLimit = byPort.length > PORT_CHIPS_LIMIT && !portChipsExpanded;" in js
          and "var shownP = overLimit ? byPort.slice(0, PORT_CHIPS_LIMIT) : byPort;" in js
          and 'data-port-toggle="1" aria-expanded="false" aria-controls="portChips">展开其余 ' in js
          and 'data-port-toggle="1" aria-expanded="true" aria-controls="portChips">收起端口</button>' in js
          and "is-more" not in js and "is-more" not in css
          and "PORT_CHIPS_COLLAPSED" not in js,
          "监听端口默认全量展示，超过 48 个才在脚注折叠；取消 +N 假端口气泡")

    check("## 容器与服务" in spec
          and "**页面命名**：顶栏、页面标题（`PAGE_TITLES.containers`）" in spec
          and "56px 1.2fr 1.35fr 48px 1.1fr 62px" in spec
          and "端口数超过 48 个才折叠" in spec
          and "主卡与「监听端口」侧栏底边齐平" in spec,
          "规范同步 0.1.30：命名、三数概览、统计卡收敛、端口表模板与 48 阈值")


def test_0_1_31_containers_layout_and_footnote():
    print("[24] 0.1.31：容器页左右卡片等高、脚注分组与「查看端口明细」可感知跳转")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
    html = (ROOT / "package" / "app" / "www" / "index.html").read_text(encoding="utf-8")
    css = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")
    spec = (ROOT / "docs" / "ui-spec.md").read_text(encoding="utf-8")

    check("#page-containers .hero, #page-cpu .hero { align-items: stretch; }" in css
          and "#page-containers .hero { align-items: start; }" not in css
          and "#page-containers .hero > article.dcard .herochart,\n#page-cpu .hero > article.dcard .herochart { flex: 1; display: flex; flex-direction: column; }" in css
          and "#page-containers .hero > article.dcard .hc-plot,\n#page-cpu .hero > article.dcard .hc-plot { height: auto; flex: 1; min-height: 150px; }" in css
          and "#page-containers .hero > article.dcard .hc-plot,\n  #page-cpu .hero > article.dcard .hc-plot { min-height: 108px; }" in css,
          "容器页主卡与侧栏恢复等高对齐；主卡图表占满剩余高度（桌面 min-height 150px，≤760px 108px）")

    check('<section class="panel glass tablecard" id="boxTableCard" aria-labelledby="boxTableTitle">' in html
          and ".tablecard { position: relative; scroll-margin-top: 92px; }" in css,
          "容器页明细卡补 #boxTableCard 锚点并设置 scroll-margin-top，滚到顶栏下方时不被粘性顶栏遮住")

    check('<span class="sf-hint">点击气泡查看详情</span>' in js
          and '<span class="sf-acts">\' + portToggleHtml +' in js
          and 'class="link sf-link" data-open-tab="ports" aria-controls="boxTableCard">查看端口明细' in js
          and '<svg class="ic" aria-hidden="true"><use href="#i-chev"/></svg></button>' in js
          and "点击气泡看详情" not in js
          and ".side-foot .sf-row { display: flex; align-items: center; flex-wrap: wrap; gap: 2px 10px; margin-top: 3px; }" in css
          and ".side-foot .sf-hint { color: var(--ink-3); }" in css
          and ".side-foot .sf-acts { display: inline-flex; align-items: center; flex-wrap: wrap; gap: 2px 8px; margin-left: auto; }" in css
          and ".side-foot .sf-link .ic { width: 12px; height: 12px; transform: rotate(90deg); }" in css,
          "脚注拆成计数 / 提示 / 操作三部分：提示为不可点灰字，操作是带下箭头的独立文字按钮（手型光标 + 悬停下划线）")

    check("setHTMLCached('portsFoot'," in js
          and "var chipHtml;" in js
          and "if (chips._html !== chipHtml) {" in js
          and "replaceHTML(chips, chipHtml);" in js
          and "chips._html = chipHtml;" in js,
          "端口气泡与脚注按内容缓存写入，轮询内容未变时不重建按钮节点，避免点击跨重绘丢失")

    check("var tableCard = byId('boxTableCard');" in js
          and "tableCard.scrollIntoView({ block: 'start', behavior: 'smooth' });" in js
          and "tabsEl.scrollIntoView({ block: 'nearest' })" not in js
          and "var activeSeg = document.querySelector('#boxTabs .seg.on');" in js
          and "if (e.detail === 0 && activeSeg && activeSeg.focus) {" in js,
          "点击「查看端口明细」切换端口页签后把整张明细卡滚到顶栏下方，页签与表格同时入镜；仅键盘触发时移动焦点")

    check("## 容器与服务" in spec
          and "align-items: stretch" in spec
          and "主卡与「监听端口」侧栏底边齐平" in spec
          and "点击气泡查看详情" in spec
          and "scroll-margin-top: 92px" in spec
          and "chips._html" in spec,
          "规范同步 0.1.31：等高布局、脚注分组、跳转与缓存写入")


# ---------- [25] 0.1.32：传感分钟持续落盘 / 语义文字色统一 / 容量十进制 ----------

def test_0_1_32_sensor_colors_and_units():
    print("[25] 0.1.32：传感分钟持续落盘、语义文字色统一与容量十进制")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
    css = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")
    from maibo.alerts import _fmt_bytes

    with tempfile.TemporaryDirectory(prefix="maibo-0132-") as tmp:
        db = os.path.join(tmp, "h.db")
        base = (1800000000 // 3600) * 3600

        def sample(ts, temp):
            return {
                "ts": ts,
                "network": {"rx_mbps": 0.0, "tx_mbps": 0.0},
                "storage": {"read_mbps": 0.0, "write_mbps": 0.0},
                "sensors": {"items": [{"label": "CPU 封装", "kind": "cpu", "temp_c": temp}]},
            }

        h = History(db)
        h.record(sample(base, 40.0), now=base)
        row = h._conn.execute(
            "SELECT kind, avg, min, max, cnt FROM sensor_minutes WHERE ts=? AND label=?",
            (base, "CPU 封装")).fetchone()
        check(row is not None and row["kind"] == "cpu" and row["cnt"] == 1
              and abs(row["avg"] - 40.0) < 1e-6
              and row["min"] == 40.0 and row["max"] == 40.0,
              "当前分钟首次采样立即落盘（不再等 rollup，重启最多丢 5 秒内的增量）")

        h.record(sample(base + 2, 44.0), now=base + 2)
        row = h._conn.execute(
            "SELECT cnt FROM sensor_minutes WHERE ts=? AND label=?", (base, "CPU 封装")).fetchone()
        check(row["cnt"] == 1, "5 秒内的后续采样不重复写库")

        h.record(sample(base + 5, 48.0), now=base + 5)
        row = h._conn.execute(
            "SELECT avg, min, max, cnt FROM sensor_minutes WHERE ts=? AND label=?",
            (base, "CPU 封装")).fetchone()
        check(row["cnt"] == 3 and abs(row["avg"] - 44.0) < 1e-6
              and row["min"] == 40.0 and row["max"] == 48.0,
              "满 5 秒把当前分钟累计 upsert 落盘（均值 / 极值 / 样本数同步）")

        h.record(sample(base + 60, 50.0), now=base + 60)
        row0 = h._conn.execute(
            "SELECT avg, cnt FROM sensor_minutes WHERE ts=? AND label=?", (base, "CPU 封装")).fetchone()
        row1 = h._conn.execute(
            "SELECT cnt FROM sensor_minutes WHERE ts=? AND label=?", (base + 60, "CPU 封装")).fetchone()
        check(row0["cnt"] == 3 and abs(row0["avg"] - 44.0) < 1e-6
              and base not in h._sensor_pending
              and row1 is not None and row1["cnt"] == 1,
              "跨分钟立即定稿上一分钟并移出内存，同时开始写新一分钟")
        h.close()

        h2 = History(db)
        h2.record(sample(base + 65, 60.0), now=base + 65)
        row = h2._conn.execute(
            "SELECT avg, min, max, cnt FROM sensor_minutes WHERE ts=? AND label=?",
            (base + 60, "CPU 封装")).fetchone()
        check(row["cnt"] == 2 and abs(row["avg"] - 55.0) < 1e-6
              and row["min"] == 50.0 and row["max"] == 60.0,
              "重启后从 sensor_minutes 读回当前分钟已落盘行，与新采样加权合并（不覆盖旧样本）")
        h2.close()

    with tempfile.TemporaryDirectory(prefix="maibo-0132-gap-") as tmp:
        h3 = History(os.path.join(tmp, "gap.db"))
        base2 = (1800000000 // 3600) * 3600
        with h3._conn:
            for m in range(0, 66):
                if m == 5:
                    continue
                h3._conn.execute(
                    "INSERT OR REPLACE INTO sensor_minutes"
                    "(ts, label, kind, avg, min, max, cnt) VALUES (?,?,?,?,?,?,?)",
                    (base2 + m * 60, "核心温度", "cpu", 50.0, 50.0, 50.0, 1))
        q1 = h3.query_history("1h", now=base2 + 3600)
        e1 = q1["sensor_series"]["核心温度"]
        v1, st1 = e1["values"], e1["stats"]
        check(len(v1) == 40 and v1[3] is None and v1[2] is not None and v1[4] is not None,
              "1h 桶覆盖到的分钟有缺失即断线（缺口桶为 null，相邻完整桶正常）")
        check(st1["points"] == sum(1 for v in v1 if v is not None)
              and abs(st1["avg"] - 50.0) < 0.01,
              "1h 统计只计入完整桶，points 与有效桶数一致")

        q2 = h3.query_history("1h", now=base2 + 3630)
        v2 = q2["sensor_series"]["核心温度"]["values"]
        check(v2[3] is None and v2[2] is not None and v2[4] is not None,
              "查询起点偏离整分 30 秒后同一缺口仍落在 null 桶（不再随桶相位时隐时现）")
        check(v2[0] is not None,
              "首桶把查询起点前不足一分钟的边界分钟也计入并校验（floor 到分钟取数）")

        q3 = h3.query_history("1h", now=base2 + 3900)
        v3 = q3["sensor_series"]["核心温度"]["values"]
        check(v3[0] is None,
              "桶恰好从缺失分钟开始时整桶为 null（旧逻辑会用相邻分钟数据把缺口补上）")
        h3.clear_all()
        check(h3._sensor_pending == {} and h3._sensor_written_min is None,
              "clear_all 同步重置传感器分钟落盘状态")
        h3.close()

    rules = {r["id"]: r for r in effective_rules()}
    check(_fmt_bytes(16018812928) == "16.0 GB"
          and _fmt_bytes(1000 ** 3) == "1.0 GB"
          and rules["disk_write"]["bytes"] == 5 * 1000 ** 3
          and rules["net_io"]["bytes"] == 1 * 1000 ** 3,
          "容量统一按十进制换算（1 GB = 1000³ B）：16.02 GB 内存显示 16.0 GB，规则阈值字节数同口径")

    rules_py = (ROOT / "package" / "app" / "maibo" / "rules.py").read_text(encoding="utf-8")
    alerts_py = (ROOT / "package" / "app" / "maibo" / "alerts.py").read_text(encoding="utf-8")
    check("GIB" not in rules_py and "GIB" not in alerts_py
          and "GB = 1000 ** 3" in rules_py and "GB = 1000 ** 3" in alerts_py
          and "while x >= 1000 and i < len(units) - 1:" in alerts_py,
          "后端规则阈值与告警详情同样改为十进制（1 GB = 1000³ B）")

    check("var GIB = 1024 * 1024 * 1024;" not in js
          and "GIB" not in js
          and "var GB = 1000 * 1000 * 1000;" in js
          and js.count("while (x >= 1000 && i < units.length - 1) { x /= 1000; i++; }") == 2
          and "return trimZeros((Number(bytes) / GB).toFixed(2));" in js
          and "return total > 0 ? fmtNum((Number(v) / 100) * (total / GB), 1) + ' GB' : fmtPct0(v);" in js
          and "var gb = memTotal / GB;" in js
          and "Math.max(0, Number(c.v)) / GB : 0;" in js,
          "前端容量十进制：fmtBytes / splitBytes / fmtGB / 内存页与概览内存轴统一按 1000 进位")

    check(all(t in css for t in [
              "--warn-ink: #A04D00;", "--ok-ink: #197A32;", "--mem-ink: #8839BD;",
              "--temp-ink: #0F6F80;", "--box-ink: #7A5F3F;", "--sys-ink: #4744B8;",
              "--gpu-ink: #B81B3A;", "--npu-ink: #7F6007;"])
          and all(t in css for t in [
              "--warn-ink: #FFB340;", "--ok-ink: #4CD964;", "--mem-ink: #D08BFF;",
              "--temp-ink: #6ED6F0;", "--box-ink: #D8B893;", "--sys-ink: #8A88FF;",
              "--gpu-ink: #FF6B8A;", "--npu-ink: #F2C94C;"])
          and "--accent-ink: #0062CC;" in css and "--red-ink: #D70015;" in css
          and "--accent-ink: #409CFF;" in css and "--red-ink: #FF6961;" in css,
          "深浅主题新增留意 / 正常 / 分类文字 ink token（既有 accent-ink / red-ink 与品牌底色不变）")

    check(".c-cpu { --c: var(--cpu); --c-ink: var(--accent-ink); }" in css
          and ".c-disk { --c: var(--disk); --c-ink: var(--warn-ink); }" in css
          and ".c-red { --c: var(--red); --c-ink: var(--red-ink); }" in css
          and ".c-gray { --c: var(--ink-3); --c-ink: var(--ink-2); }" in css
          and '.nav .seg[data-page="alerts"] { --nc: var(--red); --nc-ink: var(--red-ink); }' in css
          and '.mtab[data-page="storage"] { --nc: var(--disk); --nc-ink: var(--warn-ink); }' in css
          and ".seg.on { color: var(--nc-ink, var(--ink)); font-weight: 700; }" in css
          and "color: var(--nc-ink, var(--accent-ink));" in css,
          "分类 / 导航 / 页签强调文字改走对应 ink token，图形仍取分类原色")

    check(".pcat-web { --pc: var(--port-cat-web); --pc-ink: var(--ok-ink); }" in css
          and "--pb-ink: var(--pc-ink, var(--ink-2));" in css
          and ".portbubble b { font-weight: 700; font-size: 11px; letter-spacing: -.01em; color: var(--pb-ink); }" in css
          and "color: var(--pc-ink, var(--ink));" in css
          and "color: var(--c-ink, var(--ink));" in css
          and ".tbar b { font-weight: 800; text-align: right; color: var(--c-ink, var(--ink));" in css
          and ".pill.ok { color: var(--ok-ink);" in css
          and ".pill.warn { color: var(--warn-ink);" in css
          and ".pill.bad { color: var(--red-ink);" in css
          and ".spill.is-ok { color: var(--ok-ink);" in css
          and ".spill.is-bad { color: var(--red-ink);" in css,
          "端口气泡 / 端口号 / 进程头像与读数 / 状态胶囊文字统一走 ink token")

    check("background: color-mix(in srgb, var(--ink) 7%, transparent);" in css
          and "color-mix(in srgb, var(--red) 44%, var(--track))," in css
          and "color-mix(in srgb, var(--red) 78%, var(--track)));" in css
          and "box-shadow: inset 0 1px 0 var(--bar-hi);" in css
          and ".al-tbar.is-today:not(.has) i { background: color-mix(in srgb, var(--ink) 22%, transparent); }" in css
          and ".al-tbar.is-today i" not in css
          and ".al-trend-axis span:last-child { color: var(--ink-2); font-weight: 700; }" in css
          and "var pct = c > 0 ? Math.max(8, Math.round(c / dayMax * 100)) : 0;" in js
          and "al-tbar' + (c ? ' has' : '') + (isToday ? ' is-today' : '')" in js,
          "告警每日分布改红阶渐变（与热力图 / 迷你柱同阶），零值柱只留基线、今日基线加深；日期轴末位加粗")

    check(".al-kpi-val.is-hot { color: var(--red-ink); }" in css
          and ".al-kpi-val.is-warn { color: var(--warn-ink); }" in css
          and '.hfact[data-k="total"] .hfact-v, .hfact[data-k="peak"] .hfact-v { color: var(--red-ink); }' in css
          and '.hfact[data-k="active"] .hfact-v { color: var(--warn-ink); }' in css
          and '.hfact[data-k="quiet"] .hfact-v { color: var(--ok-ink); }' in css
          and "--al-ink: var(--warn-ink);" in css
          and '.st-alert-row[data-sev="bad"] { --al: var(--red); --al-ink: var(--red-ink); }' in css
          and "color: var(--al-ink);" in css
          and ".raidbadge.is-raid5, .raidbadge.is-raid6 { color: var(--sys-ink);" in css
          and ".rbadge[hidden] { display: none; }" in css
          and ".rbadge.rdirty" not in css,
          "告警 KPI 红 / 橙数字、年度事实条、风险占比与存储徽标文字改用 ink token")

    mix_colors = re.findall(r"(?<!-)\bcolor:\s*color-mix\([^;]+;", css)
    check(len(mix_colors) == 3
          and all(("var(--c) 68%" in x or "var(--c) 76%" in x or "var(--al) 72%" in x)
                  for x in mix_colors),
          "全站语义文字混色已清零：仅 3 处图形图标保留原色浅混")

    check('style="--c:var' not in js
          and 'class="pg-num tbar c-cpu"' in js
          and 'class="pg-num tbar c-mem"' in js
          and 'class="pl-num tbar c-cpu"' in js
          and 'class="pl-num tbar c-mem"' in js
          and 'class="tnum tbar pro-only c-disk"' in js
          and 'class="tnum tbar c-tx"' in js
          and 'class="tnum tbar c-rx"' in js,
          "进程表 / 应用读写读数列改由 c-* 类提供颜色变量，不再内联原色变量（读写方向 0.6.0 起用 c-tx / c-rx）")

    spec = (ROOT / "docs" / "ui-spec.md").read_text(encoding="utf-8")
    ds = (ROOT / "docs" / "data-sources.md").read_text(encoding="utf-8")
    check("## 颜色与主题" in spec
          and "以 `--warn-ink`" in spec
          and "al-tbar.has i" in spec
          and "44% → 78%" in spec
          and "1 GB = 1000³ B" in spec,
          "规范同步：文字 ink token、告警柱色阶与容量十进制")
    check("## 历史与聚合" in ds
          and "SENSOR_PERSIST_SEC" in ds
          and "跨分钟立即定稿" in ds
          and "1 GB = 1000³ B" in ds
          and "16018812928" in ds,
          "数据源文档同步 0.1.32：传感器落盘节奏、重启合并与容量换算")


# ---------- [26] 0.1.33：对外文案去「只读」定位 ----------

def test_0_1_33_copy_no_readonly():
    print("[26] 0.1.33：对外文案统一为「系统监控」，清除「只读」字样")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
    html = (ROOT / "package" / "app" / "www" / "index.html").read_text(encoding="utf-8")
    engine_py = (ROOT / "package" / "app" / "maibo" / "engine.py").read_text(encoding="utf-8")
    alerts_py = (ROOT / "package" / "app" / "maibo" / "alerts.py").read_text(encoding="utf-8")
    ui_cfg = (ROOT / "package" / "app" / "ui" / "config").read_text(encoding="utf-8")
    manifest = (ROOT / "package" / "manifest").read_text(encoding="utf-8")
    spec = (ROOT / "docs" / "ui-spec.md").read_text(encoding="utf-8")

    def no_readonly_positioning(text):
        # 0.2.0 T2.3：文件系统只读挂载（readonly mount）是新状态，不属于对外定位措辞
        cleaned = (text.replace("只读挂载", "")
                   .replace("挂载为只读时单独标注", "")
                   .replace("' · 只读'", ""))
        return "只读" not in cleaned

    check(no_readonly_positioning(html) and no_readonly_positioning(js),
          "前端页面与脚本（含引导 / 权限说明 / 各页来源说明 / 抽屉 / 能力项）不再出现定位性的「只读」字样（0.2.0 只读挂载状态除外）")
    check('<p class="sd">面向飞牛 fnOS 的系统监控应用。</p>' not in html
          and "本机运行，界面内置于应用" in html
          and 'id="aboutVersion">0.6.35<' in html
          and 'id="repoLink" href="https://github.com/Silas0x00/maibo"' in html
          and "项目开源地址" in html and "GitHub 仓库" in html
          and "源码、版本发布与手动安装包" in html
          and "非应用中心版本可从这里下载" in html
          and 'id="aboutTour"' not in html and 'id="readmeLink"' not in html
          and "脉搏 Maibo · 系统监控" in html,
          "设置 → 关于移除对外标语 / 旧引导 / README 行，新增项目开源地址并显示版本 0.6.32")
    check('id="docsLink" href="https://developer.fnnas.com/docs/guide/" target="_blank" rel="noopener noreferrer"' in html
          and "飞牛应用开放平台开发文档" in html,
          "设置 → 关于「文档依据」提供飞牛应用开放平台开发文档跳转链接")
    check("只看，不动 NAS" not in html
          and "不做写操作" not in html and "不修改 NAS" not in html
          and "默认仅本机运行：不需要账号，也不做多机纳管" in html
          and "外部通知默认关闭，只有管理员在「通知」中开启渠道后，才会向对应渠道发送告警" in html,
          "meta 描述与设置说明去掉写死只读定位的措辞，并同步外部通知边界")
    check("只读" not in engine_py and "只读" not in alerts_py
          and '"系统基础统计"' in engine_py
          and "应用不读取内部接口" in engine_py
          and "SMART 健康判定" in alerts_py,
          "后端返回界面的能力项说明与告警详情同步去掉「只读」")
    check(json.loads(ui_cfg)[".url"]["com.silasspace.maibo.main"]["desc"] == "系统监控"
          and "只读" not in ui_cfg and "只读" not in manifest,
          "应用中心 / 桌面入口描述改为「系统监控」，manifest 无只读字样")
    check("return { label: '写保护', cls: 'warn' };" in js
          and "+ readonly.length + ' 个写保护</span>'" in js
          and "权限边界：不需要账号、不申请 root" in js
          and "容器引擎统计 + 磁盘总量差额估算 · 每 5 秒更新" in js
          and "数据来自系统设备信息 · 实时采集" in js
          and "['单元', sv.unit || '—']" in js
          and "dminiHtml('i-server', 'c-gray', '类型', '服务', '', '系统服务')" in js,
          "阵列 readonly 状态展示为「写保护」；引导 / 来源说明 / 服务抽屉改用中性表述")
    check("## 对外称呼与实现边界" in spec
          and "「设置 → 关于」不放对外标语与边界行" in spec
          and "#repoLink" in spec and "项目开源地址" in spec
          and "写保护" in spec
          and "当前版本实现仍保持只读采集" in spec,
          "规范同步 0.1.33 / 0.6.22：对外称「系统监控」、写保护状态、关于页开源地址与实现边界说明")


# ---------- [27] 0.1.34：图表提示、存储 / 传感联动、抽屉彩色 hero 与今日标记 ----------

def test_0_1_34_interaction_and_details():
    print("[27] 0.1.34：告警柱提示、存储条 / 传感联动、硬盘网卡抽屉 hero 与日历今天标记")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
    html = (ROOT / "package" / "app" / "www" / "index.html").read_text(encoding="utf-8")
    css = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")
    spec = (ROOT / "docs" / "ui-spec.md").read_text(encoding="utf-8")

    check('id="alertTrendTip"' in html and 'id="sensTip"' in html
          and 'id="i-down"' in html and 'id="i-up"' in html
          and "function showAlertTrendTip(bar, e) {" in js
          and "function positionAlertTrendTip(e) {" in js
          and "function hideAlertTrendTip() {" in js
          and "trendBarsEl.addEventListener('pointerover'" in js
          and "alertTrendTipEl.classList.add('on');" in js
          and "data-today=\"' + (isToday ? '1' : '0') + '\"" in js
          and ".al-trend-bars.hovering .al-tbar:not(.hot) i { opacity: .42; }" in css
          and ".al-tbar.hot i { filter: brightness(1.08) saturate(1.08); }" in css,
          "告警每日分布柱悬停显示日期 / 今天 / 条数（共用 heat-tip 样式），高亮当前柱并压暗其余")

    check("data-poolseg=\"" in js
          and "role=\"button\" tabindex=\"0\" aria-label=" in js
          and "function poolContentFor(t) {" in js
          and "function highlightPoolSeg(key) {" in js
          and "highlightPoolSeg((t.hasAttribute && t.hasAttribute('data-poolseg')) ? t.dataset.poolseg : null);" in js
          and "highlightPoolSeg(null);" in js
          and "if (bar._html !== barHtml) {" in js
          and "if (freshSeg) {" in js
          and "t.hasAttribute('data-poolseg') && t.getAttribute('role') === 'button'" in js
          and ".dcap-seg:focus-visible { outline: 2px solid var(--accent); }" in css
          and ".dcap.hovering .dcap-seg:not(.hot) { opacity: .36; }" in css
          and ".dcap-row.hot {" in css
          and 'id="diskCapBar" role="group" aria-label="按存储空间划分的已用容量"' in html,
          "存储容量条按空间分段可悬停 / 点按：弹出占比与可用空间、高亮对应段与列表行、轮询后保持")

    check("function sensTipHtmlFor(kind, key, model) {" in js
          and "function showSensTip(kind, key, target, ev) {" in js
          and "function applySensHi() {" in js
          and "state.sensHoverCat = id || null;" in js
          and "btn.dataset.sensChipCat = e.cat || '';" in js
          and "if (s.sensorCat) line.setAttribute('data-sens-series-cat', s.sensorCat);" in js
          and "if (s.sensorCat) area.setAttribute('data-sens-series-cat', s.sensorCat);" in js
          and "btn.setAttribute('aria-label', (e.display || e.label) + ' · ' + hint);" in js
          and "refreshSensTip();" in js
          and ".sens-chip.is-hover { opacity: 1;" in css
          and ".sens-chips.has-hi .sens-chip:not(.is-hover) { opacity: .4; }" in css
          and ".tcat.is-hover {" in css
          and ".sens-tip {" in css and ".sens-tip.on { opacity: 1; }" in css,
          "传感页：分类磁贴 / 曲线胶囊悬停或聚焦高亮对应曲线并展示明细，点击切换行为不变")

    check("dheroHtml('容量', 'i-disk', 'c-disk', cap.num, cap.unit, null," in js
          and "dheroHtml('温度', 'i-temp', 'c-temp' + (discTier ? ' is-hot' : '')," in js
          and "dminiHtml('i-down', 'c-rx', '读取', rdV," in js
          and "dminiHtml('i-up', 'c-tx', '写入', wrV," in js
          and "dminiHtml('i-sliders', 'c-disk', '繁忙度', busyV," in js
          and "dminiHtml(discStIcon, discStCls, '状态', dst.label, ''," in js
          and "dheroHtml('下载', 'i-down', 'c-rx', rxV," in js
          and "dheroHtml('上传', 'i-up', 'c-tx', txV," in js
          and "dminiHtml('i-down', 'c-rx', '自开机接收', ifc.rx_bytes" in js
          and "dminiHtml('i-x', dropCls, '丢包', dropSum" in js
          and "var hasBar = barPct != null && !isNaN(Number(barPct));" in js
          and ("(hasBar ? '<div class=\"dh-bar\"><i style=\"width:' + pct.toFixed(1) + "
               "'%\"></i></div>' : '')") in js
          and ".dmini-card b small {" in css and ".dmini-card .dm-sub {" in css
          and ".dhero-card.is-hot {" in css,
          "硬盘 / 网卡抽屉改为彩色主卡 + 数据小卡（方向色统一 --rx 读 / 下载、--tx 写 / 上传，繁忙度仍 pro-only）")

    check(".gh-cell.is-today { box-shadow: none; }" in css
          and ".gh-cell.is-future.is-today { box-shadow: none; }" in css
          and ".gh-cell.is-today::before {" in css
          and ".gh-cell.is-future.is-today::before { background: var(--accent); box-shadow: none; }" in css
          and "--hm-today: #ffffff;" in css
          and '<i class="hl-today"></i>今天' in html
          and ".heat-legend i.hl-today {" in css
          and ".heat-legend i.hl-today::after {" in css
          and "color-mix(in srgb, var(--ink) 52%, transparent)" not in css,
          "年度告警日历「今天」去掉灰色外框，改为格心圆点并补图例说明")

    check("## 图表联动与悬停提示" in spec
          and "#alertTrendTip" in spec and "#sensTip" in spec,
          "规范同步图表联动与悬停提示")


# ---------- [28] 0.1.35：端口 / 告警 / GPU·NPU / 系统服务抽屉彩色主卡 ----------

def test_0_1_35_drawer_cards():
    print("[28] 0.1.35：端口 / 告警 / GPU·NPU / 系统服务抽屉改为彩色主卡 + 数据小卡")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
    css = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")
    spec = (ROOT / "docs" / "ui-spec.md").read_text(encoding="utf-8")

    alert_blk = js[js.index("function renderDrawerAlert(data) {"):js.index("function renderDrawerPort(data) {")]
    port_blk = js[js.index("function renderDrawerPort(data) {"):js.index("function renderDrawerIface(data) {")]
    svc_blk = js[js.index("function renderDrawerService(data) {"):js.index("function renderDrawerDisk(data) {")]
    acc_blk = js[js.index("function renderDrawerAccel(data, kind) {"):js.index("// 告警抽屉上下文")]

    check("setDrawerBlock('drawerHero',\n      dheroHtml('端口', 'i-net', 'c-net', pt.port != null ? String(pt.port) : '—', '', null, pProto + ' · ' + pCat.label) +" in port_blk
          and "dheroHtml('监听地址', 'i-pin', 'c-gray', pAddrs.length ? String(pAddrs.length) : '—', pAddrs.length ? '个' : '', null, pAddrSum)" in port_blk
          and "var pOwnerIcon = 'i-server';" in port_blk
          and "'归属', pOwnerHead, '', pOwnerSub)" in port_blk
          and "dminiHtml('i-shield', 'c-gray', '系统账号'" in port_blk
          and "dminiHtml('i-cpu', 'c-cpu', '使用进程'" in port_blk
          and "dminiHtml('i-search', 'c-net', '常见用途'" in port_blk
          and "setDrawerTiles(" not in port_blk,
          "端口抽屉改为彩色主卡（端口 / 监听地址）+ 4 张小卡（归属 / 账号 / 进程 / 常见用途）")

    check("var peakPct = (ev.peak != null && ev.threshold != null" in alert_blk
          and "dheroHtml('峰值', v.icon, v.cls + (sev === 'critical' ? ' is-hot' : ''), fmtRuleVal(ev.peak, ev.unit), '', peakPct, ruleNameById(ev.rule))" in alert_blk
          and "dheroHtml('阈值', 'i-sliders', 'c-gray', fmtRuleVal(ev.threshold, ev.unit), '', null, '规则阈值')" in alert_blk
          and "dminiHtml('i-pulse', 'c-gray', '持续'" in alert_blk
          and "dminiHtml('i-shield', disp === 'handled' ? 'c-ok'" in alert_blk
          and "dminiHtml('i-alert', (sev === 'critical' || sev === 'severe') ? 'c-red' : 'c-temp', '严重程度'" in alert_blk
          and "dminiHtml('i-gear', 'c-gray', '规则'" in alert_blk
          and "setDrawerTiles(" not in alert_blk,
          "告警抽屉改为彩色主卡（峰值按阈值画进度条 / 阈值）+ 4 张小卡（持续 / 处置或结束 / 严重程度 / 规则）")

    check("var ramPct = (ramI.used != null && ramI.total != null && Number(ramI.total) > 0)" in acc_blk
          and "dheroHtml('利用率', isGpuDr ? 'i-gpu' : 'i-npu', accelCls," in acc_blk
          and "dheroHtml(isGpuDr ? '显存' : '内存', 'i-mem', 'c-mem', ramHero.num, ramHero.unit, ramPct, ramSub)" in acc_blk
          and "dminiHtml('i-temp', 'c-temp', '温度'" in acc_blk
          and "coreTempOver(item.temp_c) ? 'is-hot' : '') +" in acc_blk
          and "dminiHtml('i-cpu', 'c-cpu', '频率'" in acc_blk
          and "dminiHtml('i-box', 'c-gray', '设备数'" in acc_blk
          and "dminiHtml('i-shield', pwrCls, '状态'" in acc_blk
          and "setDrawerTiles(" not in acc_blk
          and ".dmini-card.is-hot {" in css and ".dmini-card.is-hot b { color: var(--red-ink); }" in css,
          "GPU / NPU 抽屉改为彩色主卡（利用率 / 显存占用，带进度条）+ 4 张小卡，温度超阈小卡标红")

    check("dheroHtml('内存', 'i-mem', 'c-mem', svMem.num, svMem.unit, svMemPct," in svc_blk
          and "dheroHtml('CPU', 'i-cpu', 'c-cpu', svHasCpu ? fmtNum(svRes.cpu_pct, 1) : '—', svHasCpu ? '%' : ''," in svc_blk
          and "dminiHtml('i-pulse', svFailed ? 'c-red' : (svActive ? 'c-ok' : 'c-gray'), '状态'," in svc_blk
          and "dminiHtml('i-proc', 'c-gray', '进程'," in svc_blk
          and "dminiHtml('i-rings', 'c-gray', '线程'," in svc_blk
          and "dminiHtml('i-server', 'c-gray', '类型', '服务', '', '系统服务')" in svc_blk
          and "setDrawerTiles(" not in svc_blk,
          "系统服务抽屉改为内存 / CPU 主卡 + 状态 / 进程 / 线程 / 类型小卡（0.6.4）")

    check("## 抽屉" in spec
          and "抽屉统一为彩色主卡 + 数据小卡" in spec,
          "规范同步抽屉彩色主卡 + 数据小卡")


if __name__ == "__main__":
    test_rules_validation()
    test_alert_rule_runtime()
    test_alert_state_heatmap_clear()
    test_http_api()
    test_history_enough_and_clear()
    test_capabilities_wording()
    test_info_pop_copy()
    test_overview_grid_columns()
    test_overview_now_donuts()
    test_overview_trend_panel()
    test_process_table_and_drawer()
    test_storage_page()
    test_alerts_page()
    test_alerts_page_v2()
    test_alerts_filter_runtime()
    test_alerts_page_v3()
    test_alerts_severity_runtime()
    test_overview_motion_and_ring_hover()
    test_rules_severity_enum_control()
    test_topbar_squeeze_with_drawer()
    test_brand_logo_unified()
    test_lens_follows_layout()
    test_heatmap_micro_motion()
    test_notif_follows_topbar()
    test_sensors_page_layout()
    test_sensor_history_series()
    test_ui_unification()
    test_settings_p0_ux()
    test_b4_ports_services()
    test_b5_alert_copy()
    test_port_chips_inline_expand()
    test_port_category_colors()
    test_alert_kind_labels()
    test_0_1_29_prelaunch_fixes()
    test_0_1_30_containers_services_page()
    test_0_1_31_containers_layout_and_footnote()
    test_0_1_32_sensor_colors_and_units()
    test_0_1_33_copy_no_readonly()
    test_0_1_34_interaction_and_details()
    test_0_1_35_drawer_cards()
    print("ALL PASS (%d checks)" % PASS)
