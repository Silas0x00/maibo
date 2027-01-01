#!/usr/bin/env python3
"""0.6.33 上线前审计回归测试（不依赖真机、不访问外网、不写仓库文件）。

覆盖：
1. 告警恢复口径：无观测不误判恢复（温度缺失 / SMART 跳过 / 容量为 None / 卷消失 /
   空阵列 / Docker 不可用 / 进程无观测）与类型未知磁盘按 HDD 阈值
2. 告警钩子与事件：停用规则不发恢复通知、仅记录热变不发升级通知、网络方向标题更新、
   稍后提醒参数严格校验、alert_watch_count 与 judgment.watch_count
3. 外部通知：URL 拒绝空白 / 控制字符、邮箱密码校验、飞书授权完整凭据、清空代次阻止同批发送
4. 前端静态约束：通知保存冲突释放等待者、replaceHTML 与焦点键、采集开关原生禁用、
   通知中心已读焦点、存储页「只读挂载」文案
5. 文档与当前版本同步

运行：python3 tests/test_0_6_audit.py
"""
import json
import os
import re
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "package" / "app"))

from maibo import notify as notify_mod  # noqa: E402
from maibo.alerts import AlertEngine  # noqa: E402
from maibo.config import Paths, SettingsStore  # noqa: E402
from maibo.judgment import build_judgment  # noqa: E402
from maibo.notify import Notifier  # noqa: E402

PASS = 0
BASE = 1800000000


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


def make_notifier(tmp):
    paths = make_paths(tmp)
    store = SettingsStore(paths.settings_path)
    return Notifier(paths, store), store, paths


def with_patches(patches, fn):
    saved = {}
    for key, val in patches.items():
        saved[key] = getattr(notify_mod, key)
        setattr(notify_mod, key, val)
    try:
        return fn()
    finally:
        for key, val in saved.items():
            setattr(notify_mod, key, val)


# ---------- [1] 告警：无观测 ≠ 已恢复 ----------

def test_no_observation_not_recovered():
    print("[1] 告警恢复口径：采集缺失 / 跳过不误判恢复，明确观测消失才结束")

    # 磁盘温度：温度缺失、磁盘列表为空保留；明确低于阈值才结束
    with tempfile.TemporaryDirectory(prefix="maibo-audit-temp-") as tmp:
        e = AlertEngine(os.path.join(tmp, "a.db"), now=BASE)
        try:
            e.set_rules({"disk_temp": {"duration_min": 1}})
            hot = {"ts": BASE, "storage": {"disks": [
                {"name": "sda", "temp_c": 50, "rotational": True}]}}
            e.on_sample(hot, now=BASE)
            e.on_sample(dict(hot, ts=BASE + 60), now=BASE + 60)
            evs = [x for x in e.summary(30, now=BASE + 61)["events"]
                   if x["rule"] == "disk_temp"]
            check(len(evs) == 1 and evs[0]["status"] == "ongoing",
                  "硬盘温度达到阈值生成持续事件")
            eid = evs[0]["id"]

            e.on_sample({"ts": BASE + 70, "storage": {"disks": [
                {"name": "sda", "temp_c": None, "rotational": True}]}}, now=BASE + 70)
            check(e.get_event(eid, now=BASE + 71)["status"] == "ongoing",
                  "硬盘温度缺失（休眠 / 跳过）不误判恢复")

            e.on_sample({"ts": BASE + 80, "storage": {"disks": []}}, now=BASE + 80)
            check(e.get_event(eid, now=BASE + 81)["status"] == "ongoing",
                  "磁盘列表为空不误判恢复")

            e.on_sample({"ts": BASE + 90, "storage": {"disks": [
                {"name": "sda", "temp_c": 35, "rotational": True}]}}, now=BASE + 90)
            check(e.get_event(eid, now=BASE + 91)["status"] == "resolved",
                  "明确观测到温度回落才结束硬盘温度事件")
        finally:
            e.close()

    # 类型未知（采集器标记「磁盘」）按 HDD 阈值保守判定
    with tempfile.TemporaryDirectory(prefix="maibo-audit-unk-") as tmp:
        e = AlertEngine(os.path.join(tmp, "a.db"), now=BASE)
        try:
            e.set_rules({"disk_temp": {"duration_min": 1}})
            sample = {"ts": BASE, "storage": {"disks": [
                {"name": "sdx", "temp_c": 46, "type": "磁盘"}]}}
            e.on_sample(sample, now=BASE)
            e.on_sample(dict(sample, ts=BASE + 60), now=BASE + 60)
            evs = [x for x in e.summary(30, now=BASE + 61)["events"]
                   if x["rule"] == "disk_temp"]
            check(len(evs) == 1 and float(evs[0]["threshold"]) == 45.0
                  and "留意" in evs[0]["title"],
                  "类型未知磁盘按 HDD 45°C 留意阈值判定")
        finally:
            e.close()

    # 硬盘健康：SMART 被跳过 / 不可读、磁盘列表为空保留
    with tempfile.TemporaryDirectory(prefix="maibo-audit-smart-") as tmp:
        e = AlertEngine(os.path.join(tmp, "a.db"), now=BASE)
        try:
            e.on_sample({"ts": BASE, "storage": {
                "disks": [{"name": "sdb"}],
                "smart": {"disks": {"sdb": {"ok": True, "healthy": False}}}}}, now=BASE)
            evs = [x for x in e.summary(30, now=BASE + 1)["events"]
                   if x["rule"] == "disk_health"]
            check(len(evs) == 1 and evs[0]["status"] == "ongoing",
                  "SMART 健康异常生成硬盘健康事件")
            eid = evs[0]["id"]
            e.on_sample({"ts": BASE + 2, "storage": {
                "disks": [{"name": "sdb"}],
                "smart": {"disks": {"sdb": {"ok": False}}}}}, now=BASE + 2)
            check(e.get_event(eid, now=BASE + 3)["status"] == "ongoing",
                  "SMART 被跳过 / 不可读不误判恢复")
            e.on_sample({"ts": BASE + 4, "storage": {
                "disks": [], "smart": {"disks": {}}}}, now=BASE + 4)
            check(e.get_event(eid, now=BASE + 5)["status"] == "ongoing",
                  "磁盘列表为空不误判硬盘健康恢复")
            e.on_sample({"ts": BASE + 6, "storage": {
                "disks": [{"name": "sdb"}],
                "smart": {"disks": {"sdb": {"ok": True, "healthy": True}}}}}, now=BASE + 6)
            check(e.get_event(eid, now=BASE + 7)["status"] == "resolved",
                  "SMART 明确正常后结束硬盘健康事件")
        finally:
            e.close()

    # 存储容量：pct 为 None、volumes 为空、卷消失都保留，低于阈值才结束
    with tempfile.TemporaryDirectory(prefix="maibo-audit-vol-") as tmp:
        e = AlertEngine(os.path.join(tmp, "a.db"), now=BASE)
        try:
            e.set_rules({"storage_cap": {"duration_min": 1}})

            def vol_sample(ts, volumes):
                return {"ts": ts, "storage": {"volumes": volumes}}

            hot = vol_sample(BASE, [{"mount": "/vol1", "label": "vol1", "pct": 90,
                                     "used": 900, "total": 1000}])
            e.on_sample(hot, now=BASE)
            e.on_sample(dict(hot, ts=BASE + 60), now=BASE + 60)
            evs = [x for x in e.summary(30, now=BASE + 61)["events"]
                   if x["rule"] == "storage_cap"]
            check(len(evs) == 1 and evs[0]["status"] == "ongoing",
                  "存储空间容量达到阈值生成事件")
            eid = evs[0]["id"]
            e.on_sample(vol_sample(BASE + 70, [{"mount": "/vol1", "label": "vol1",
                                                "pct": None, "used": 0, "total": 0}]),
                        now=BASE + 70)
            check(e.get_event(eid, now=BASE + 71)["status"] == "ongoing",
                  "容量 pct 缺失不误判恢复")
            e.on_sample(vol_sample(BASE + 80, []), now=BASE + 80)
            check(e.get_event(eid, now=BASE + 81)["status"] == "ongoing",
                  "存储卷列表为空不误判恢复")
            e.on_sample(vol_sample(BASE + 90, [{"mount": "/vol2", "label": "vol2",
                                                "pct": 50, "used": 1, "total": 2}]),
                        now=BASE + 90)
            check(e.get_event(eid, now=BASE + 91)["status"] == "ongoing",
                  "卷从采集结果中消失不直接结束容量事件")
            e.on_sample(vol_sample(BASE + 100, [{"mount": "/vol1", "label": "vol1",
                                                 "pct": 80, "used": 800, "total": 1000}]),
                        now=BASE + 100)
            check(e.get_event(eid, now=BASE + 101)["status"] == "resolved",
                  "明确观测到低于阈值才结束容量事件")
        finally:
            e.close()

    # 阵列降级：arrays 为空保留，明确恢复正常才结束
    with tempfile.TemporaryDirectory(prefix="maibo-audit-arr-") as tmp:
        e = AlertEngine(os.path.join(tmp, "a.db"), now=BASE)
        try:
            deg = {"ts": BASE, "storage": {"arrays": [{
                "name": "md0", "level_label": "RAID 5", "degraded": True,
                "degraded_count": 1, "remaining_fault_tolerance": 0,
                "members": [{"name": "md0-disk", "faulty": True}]}]}}
            e.on_sample(deg, now=BASE)
            evs = [x for x in e.summary(30, now=BASE + 1)["events"]
                   if x["rule"] == "array_degraded"]
            check(len(evs) == 1, "阵列降级生成事件")
            eid = evs[0]["id"]
            e.on_sample({"ts": BASE + 2, "storage": {"arrays": []}}, now=BASE + 2)
            check(e.get_event(eid, now=BASE + 3)["status"] == "ongoing",
                  "阵列采集为空不误判恢复")
            e.on_sample({"ts": BASE + 4, "storage": {
                "arrays": [{"name": "md0", "level_label": "RAID 5"}]}}, now=BASE + 4)
            check(e.get_event(eid, now=BASE + 5)["status"] == "resolved",
                  "阵列明确恢复正常后结束事件")
        finally:
            e.close()

    # CPU 高占用：Docker 不可用 / 进程无观测保留；容器退出 / 进程无占用才结束
    with tempfile.TemporaryDirectory(prefix="maibo-audit-cpu-") as tmp:
        e = AlertEngine(os.path.join(tmp, "a.db"), now=BASE)
        try:
            e.set_rules({"cpu_high": {"duration_min": 1}})
            containers = {"items": [{"state": "running", "name": "web",
                                     "id": "abc", "cpu_pct": 150}]}
            sample = {"ts": BASE, "processes": {"top_cpu": [], "total": 2}}
            e.on_sample(sample, containers=containers, now=BASE)
            e.on_sample(dict(sample, ts=BASE + 60), containers=containers, now=BASE + 60)
            evs = [x for x in e.summary(30, now=BASE + 61)["events"]
                   if x["rule"] == "cpu_high"]
            check(len(evs) == 1 and evs[0]["status"] == "ongoing",
                  "容器 CPU 超阈值生成事件")
            eid = evs[0]["id"]
            e.on_sample(dict(sample, ts=BASE + 70), containers=None, now=BASE + 70)
            check(e.get_event(eid, now=BASE + 71)["status"] == "ongoing",
                  "Docker 不可用不误判容器 CPU 恢复")
            e.on_sample(dict(sample, ts=BASE + 80), containers={"items": []},
                        now=BASE + 80)
            check(e.get_event(eid, now=BASE + 81)["status"] == "resolved",
                  "容器明确不在运行列表后结束事件")
        finally:
            e.close()

    with tempfile.TemporaryDirectory(prefix="maibo-audit-proc-") as tmp:
        e = AlertEngine(os.path.join(tmp, "a.db"), now=BASE)
        try:
            e.set_rules({"cpu_high": {"duration_min": 1}})
            empty_c = {"items": []}
            hi = [{"pid": 123, "name": "ffmpeg", "cpu_pct": 140}]
            s0 = {"ts": BASE, "processes": {"top_cpu": hi, "total": 10}}
            e.on_sample(s0, containers=empty_c, now=BASE)
            e.on_sample(dict(s0, ts=BASE + 60), containers=empty_c, now=BASE + 60)
            evs = [x for x in e.summary(30, now=BASE + 61)["events"]
                   if x["rule"] == "cpu_high"]
            check(len(evs) == 1 and "ffmpeg" in (evs[0]["subject"] or ""),
                  "进程 CPU 超阈值生成事件")
            eid = evs[0]["id"]
            e.on_sample({"ts": BASE + 70, "processes": {"top_cpu": None, "total": 0}},
                        containers=empty_c, now=BASE + 70)
            check(e.get_event(eid, now=BASE + 71)["status"] == "ongoing",
                  "进程无观测（top_cpu 缺失）不误判恢复")
            e.on_sample({"ts": BASE + 80, "processes": {"top_cpu": [], "total": 0}},
                        containers=empty_c, now=BASE + 80)
            check(e.get_event(eid, now=BASE + 81)["status"] == "ongoing",
                  "进程总数 0 视作无观测不误判恢复")
            e.on_sample({"ts": BASE + 90, "processes": {
                "top_cpu": [{"pid": 1, "name": "init", "cpu_pct": 1}], "total": 100}},
                containers=empty_c, now=BASE + 90)
            check(e.get_event(eid, now=BASE + 91)["status"] == "resolved",
                  "进程数据源明确可用且不再高占用后结束事件")
        finally:
            e.close()


# ---------- [2] 告警钩子 / 标题 / 参数 / 关注计数 ----------

def test_alert_hooks_and_validation():
    print("[2] 告警钩子、网络方向标题、稍后提醒校验与关注计数")

    # 停用规则只标记事件结束，不发恢复通知
    hooks = []
    with tempfile.TemporaryDirectory(prefix="maibo-audit-sil-") as tmp:
        e = AlertEngine(os.path.join(tmp, "a.db"), now=BASE,
                        on_event=lambda action, payload: hooks.append((action, payload)))
        try:
            e.set_rules({"temp_high": {"duration_min": 1}})
            e.on_sample({"ts": BASE, "temp_cpu": 95}, now=BASE)
            e.on_sample({"ts": BASE + 60, "temp_cpu": 95}, now=BASE + 60)
            check(any(a == "alert_trigger" and p.get("rule") == "temp_high"
                      for a, p in hooks), "CPU 温度事件触发时发出 alert_trigger")
            evs = [x for x in e.summary(30, now=BASE + 61)["events"]
                   if x["rule"] == "temp_high"]
            eid = evs[0]["id"]
            hooks[:] = []
            e.set_rules({"temp_high": {"mode": "off", "duration_min": 1}})
            e.on_sample({"ts": BASE + 70, "temp_cpu": 95}, now=BASE + 70)
            check(e.get_event(eid, now=BASE + 71)["status"] == "resolved",
                  "停用规则后事件标记为结束")
            check(not any(a == "alert_recover" for a, _ in hooks),
                  "停用规则不发恢复通知")
        finally:
            e.close()

    # 仅记录事件热切为主动提醒时不补发升级通知；标题 / 严重程度仍更新
    hooks = []
    with tempfile.TemporaryDirectory(prefix="maibo-audit-rec-") as tmp:
        e = AlertEngine(os.path.join(tmp, "a.db"), now=BASE,
                        on_event=lambda action, payload: hooks.append((action, payload)))
        try:
            e.set_rules({"storage_cap": {"mode": "record", "duration_min": 1}})

            def vol(ts, pct):
                return {"ts": ts, "storage": {"volumes": [{
                    "mount": "/vol1", "label": "vol1", "pct": pct,
                    "used": 900, "total": 1000}]}}

            e.on_sample(vol(BASE, 88), now=BASE)
            e.on_sample(vol(BASE + 60, 88), now=BASE + 60)
            evs = [x for x in e.summary(30, now=BASE + 61)["events"]
                   if x["rule"] == "storage_cap"]
            check(len(evs) == 1 and evs[0]["record_only"] is True,
                  "仅记录模式容量事件写入记录并带 record_only")
            eid = evs[0]["id"]
            check(not hooks, "仅记录事件不发出触发 / 升级通知钩子")
            e.set_rules({"storage_cap": {"mode": "call", "duration_min": 1}})
            e.on_sample(vol(BASE + 70, 96), now=BASE + 70)
            ev = e.get_event(eid, now=BASE + 71)
            check("告警" in ev["title"] and ev["severity"] == "severe",
                  "容量由留意升告警时标题与严重程度更新")
            check(ev["record_only"] is True, "热切后事件仍保持仅记录标记")
            check(not any(a == "alert_escalate" for a, _ in hooks),
                  "仅记录事件热切后不补发升级通知")
        finally:
            e.close()

    # 网络事件标题随方向更新并落库
    with tempfile.TemporaryDirectory(prefix="maibo-audit-net-") as tmp:
        e = AlertEngine(os.path.join(tmp, "a.db"), now=BASE)
        try:
            e.set_rules({"net_io": {"mode": "call", "threshold": 0.1, "window_min": 1}})
            e.on_sample({"ts": BASE, "network": {"rx_bytes_inc": 200000000,
                                                  "tx_bytes_inc": 0}}, now=BASE)
            e.on_sample({"ts": BASE + 10, "network": {"rx_bytes_inc": 200000000,
                                                       "tx_bytes_inc": 0}}, now=BASE + 10)
            evs = [x for x in e.summary(30, now=BASE + 11)["events"]
                   if x["rule"] == "net_io"]
            check(len(evs) == 1 and "接收" in evs[0]["title"],
                  "网络接收超阈值事件标题为接收方向")
            eid = evs[0]["id"]
            e.on_sample({"ts": BASE + 120, "network": {"rx_bytes_inc": 0,
                                                        "tx_bytes_inc": 200000000}},
                        now=BASE + 120)
            e.on_sample({"ts": BASE + 130, "network": {"rx_bytes_inc": 0,
                                                        "tx_bytes_inc": 200000000}},
                        now=BASE + 130)
            ev = e.get_event(eid, now=BASE + 131)
            with e._lock:
                db_title = e._conn.execute(
                    "SELECT title FROM alert_events WHERE id=?", (eid,)).fetchone()["title"]
            check("发送" in ev["title"] and db_title == ev["title"],
                  "网络方向切换后事件标题更新并落库")
            evs2 = [x for x in e.summary(30, now=BASE + 131)["events"]
                    if x["rule"] == "net_io"]
            check(len(evs2) == 1, "网络方向切换不产生重复事件")
        finally:
            e.close()

    # 稍后提醒参数严格校验
    with tempfile.TemporaryDirectory(prefix="maibo-audit-snz-") as tmp:
        e = AlertEngine(os.path.join(tmp, "a.db"), now=BASE)
        try:
            eid = e._insert_event(
                "temp_high", "温度超过 90°C · CPU 封装", "CPU 封装", "温度", "temp",
                95.0, "°C", 90, BASE, "CPU 封装 95°C", now=BASE)
            for bad in (True, 30.0, float("inf"), float("nan"), "30.0", "３０", "1e2"):
                expect_value_error(
                    lambda bad=bad: e.set_event_state(
                        eid, "snoozed", now=BASE + 1, snooze_minutes=bad),
                    "稍后提醒拒绝非法时长：%r" % (bad,))
            res = e.set_event_state(eid, "snoozed", now=BASE + 2, snooze_minutes="30")
            check(res["snoozed_until"] == BASE + 2 + 1800,
                  "稍后提醒接受纯数字字符串（按 30 分钟写入）")
        finally:
            e.close()

    # 关注计数：超过列表上限仍统计真实总数，且供 judgment.watch_count 使用
    with tempfile.TemporaryDirectory(prefix="maibo-audit-watch-") as tmp:
        e = AlertEngine(os.path.join(tmp, "a.db"), now=BASE)
        try:
            ids = []
            for i in range(25):
                ids.append(e._insert_event(
                    "temp_high", "温度超过 90°C · CPU 封装", "CPU 封装", "温度",
                    "cpu-%d" % i, 95.0, "°C", 90, BASE + i, "detail",
                    now=BASE + i, record_only=False))
            rec = e._insert_event(
                "temp_high", "温度超过 90°C · CPU 封装", "CPU 封装", "温度",
                "rec", 95.0, "°C", 90, BASE, "detail", now=BASE, record_only=True)
            for i, eid in enumerate(ids):
                if i < 13:
                    e.set_event_state(eid, "watching", now=BASE + 1)
                else:
                    e.set_event_state(eid, "snoozed", now=BASE + 1, snooze_minutes=30)
            e.set_event_state(rec, "watching", now=BASE + 1)
            s = e.summary(30, now=BASE + 2, limit=5)
            check(s["alert_watch_count"] == 25,
                  "alert_watch_count 统计全部长期关注 / 稍后提醒告警（不含仅记录）")
            check(len(s["attention"]) == 20, "attention 明细仍按上限 20 截断")
            j = build_judgment({}, s, [], now=BASE + 2)
            check(j["watch_count"] == 25 and len(j["watch"]) == 5,
                  "judgment.watch_count 取真实总数且列表截断为 5")
        finally:
            e.close()


# ---------- [3] 外部通知 ----------

def test_notify_validation_and_completeness():
    print("[3] 通知校验：URL / 邮箱密码 / 飞书授权完整凭据 / 清空代次")

    bad_urls = [
        "https://example.com/hook\nX",
        "https://example.com/a b",
        "https://example.com/a\tb",
        "https://example.com/a\x00b",
        "https://" + "a" * 2100 + ".example.com/hook",
    ]
    for raw in bad_urls:
        expect_value_error(lambda raw=raw: notify_mod.validate_webhook_url(raw),
                           "Webhook 地址拒绝空白 / 换行 / 控制字符 / 超长：%r" % (raw[:28],))
    check(notify_mod.validate_webhook_url("  https://example.com/hook  ")
          == "https://example.com/hook", "Webhook 地址去除首尾空白后接受")
    expect_value_error(
        lambda: notify_mod.validate_feishu_url(
            "https://open.feishu.cn/open-apis/bot/v2/hook/abc\nX"),
        "飞书群机器人 Webhook 地址拒绝内部换行")
    expect_value_error(
        lambda: notify_mod.validate_feishu_url(
            "https://open.feishu.cn/open-apis/bot/v2/hook/abc def"),
        "飞书群机器人 Webhook 地址拒绝空格")

    with tempfile.TemporaryDirectory(prefix="maibo-audit-nval-") as tmp:
        n, store, paths = make_notifier(tmp)
        try:
            expect_value_error(
                lambda: n.save({"secrets": {"webhook": {
                    "url": "https://example.com/a b"}}}),
                "保存 Webhook 凭据拒绝含空格的地址")
            expect_value_error(
                lambda: n.save({"secrets": {"feishu": {
                    "webhook_url": "https://open.feishu.cn/open-apis/bot/v2/hook/x\nX"}}}),
                "保存飞书群机器人地址拒绝内部换行")
            expect_value_error(
                lambda: n.save({"secrets": {"email": {
                    "username": "mailer", "password": "x" * 513}}}),
                "邮箱密码超过 512 字符被拒绝")
            expect_value_error(
                lambda: n.save({"secrets": {"email": {
                    "username": "mailer", "password": "line1\nline2"}}}),
                "邮箱密码包含换行 / 控制字符被拒绝")
            n.save({"secrets": {"email": {
                "username": "mailer", "password": " pass phrase "}}})
            sec = json.loads(paths.notify_secrets_path.read_text(encoding="utf-8"))
            check(sec["email"]["password"] == " pass phrase ",
                  "邮箱密码允许空格且原样保存")
        finally:
            n.close()

    # 设备流响应解析：缺少 open_id / 应用凭据不完整时不当作成功
    def fake_poll(obj):
        return with_patches({"_post_json_obj": lambda *a, **k: obj},
                            lambda: notify_mod.feishu_registration_poll("dc"))

    res = fake_poll({"client_id": "cli_1", "client_secret": "sec_1",
                     "user_info": {}})
    check(res["status"] == "error" and "不完整" in res.get("error", ""),
          "飞书授权缺 open_id 返回错误而非成功")
    res = fake_poll({"client_id": "cli_1", "client_secret": "sec_1",
                     "user_info": {"tenant_brand": "lark"}})
    check(res["status"] == "error",
          "已有应用凭据但缺 open_id 时不误触发 Lark 重试")
    res = fake_poll({"user_info": {"tenant_brand": "lark"}})
    check(res["status"] == "retry_lark",
          "缺应用凭据且为国际版租户时仍走 Lark 端点重试")

    # 授权轮询成功分支二次校验：缺 open_id 不写凭据、不启用渠道
    with tempfile.TemporaryDirectory(prefix="maibo-audit-fs-") as tmp:
        def run():
            n, store, paths = make_notifier(tmp)
            try:
                n.feishu_auth_start()
                n._feishu_auth["last_poll"] = 0.0
                r = n.feishu_auth_poll()
                check(r["status"] == "error" and "不完整" in r.get("error", ""),
                      "飞书授权轮询缺 open_id 返回错误")
                unpaid = (not paths.notify_secrets_path.is_file()
                          or not (json.loads(paths.notify_secrets_path.read_text(
                              encoding="utf-8")).get("feishu") or {}).get("app_id"))
                check(unpaid, "不完整授权不写入凭据文件")
                check(store.load()["notify"]["channels"]["feishu"]["enabled"] is False,
                      "不完整授权不启用飞书渠道")
            finally:
                n.close()

        def begin_ok(brand="feishu"):
            return {"device_code": "dc-x", "user_code": "ABCD",
                    "verification_uri_complete": "https://accounts.feishu.cn/device?code=ABCD",
                    "expires_in": 300, "interval": 5}

        with_patches({
            "feishu_registration_begin": begin_ok,
            "feishu_registration_poll": lambda dc, brand="feishu": {
                "status": "success", "client_id": "cli_1", "client_secret": "sec_1",
                "open_id": "", "tenant_brand": "feishu"},
        }, run)


def test_notify_epoch_batch_cancel():
    print("[4] 通知清空代次：同批任务不再外发 / 不写回，跨渠道发送前检查代次")
    orig_senders = dict(notify_mod._SENDERS)

    # 同一批两个任务：第一个任务发送途中清空，后续任务不再发送
    with tempfile.TemporaryDirectory(prefix="maibo-audit-epoch1-") as tmp:
        n, store, paths = make_notifier(tmp)
        calls = []
        try:
            n.save({
                "config": {"channels": {"webhook": {"enabled": True}}},
                "secrets": {"webhook": {"url": "https://example.com/hook"}},
            })

            def sender(ch_cfg, ch_secrets, message, now=None):
                calls.append(message.get("payload", {}).get("event"))
                n.clear_all()
                return None

            notify_mod._SENDERS["webhook"] = sender
            for i in (1, 2):
                job = n.submit("alert_trigger", {
                    "id": i, "severity": "critical", "title": "告警 %d" % i,
                    "subject": "CPU", "detail": "持续高占用"})
                check(job is not None, "提交通知任务 %d" % i)
            n.process_pending(now=int(time.time()) + 1)
            check(len(calls) == 1, "清空后同一批后续任务不再外发")
            with n._lock:
                jobs = n._conn.execute("SELECT COUNT(*) FROM notify_jobs").fetchone()[0]
                logs = n._conn.execute("SELECT COUNT(*) FROM notify_log").fetchone()[0]
            check(jobs == 0 and logs == 0, "清空后同批任务与日志不写回")
        finally:
            n.close()

    # 同一任务多渠道路径：第一个渠道途中清空，后续渠道不再发送
    with tempfile.TemporaryDirectory(prefix="maibo-audit-epoch2-") as tmp:
        n, store, paths = make_notifier(tmp)
        calls = []
        try:
            n.save({
                "config": {"channels": {
                    "webhook": {"enabled": True},
                    "email": {"enabled": True, "host": "smtp.example.com", "port": 465,
                              "security": "ssl", "sender": "from@example.com",
                              "recipients": "to@example.com"},
                }},
                "secrets": {
                    "webhook": {"url": "https://example.com/hook"},
                    "email": {"username": "mailer", "password": "secret"},
                },
            })

            def sender(ch_cfg, ch_secrets, message, now=None):
                calls.append(now)
                n.clear_all()
                return None

            notify_mod._SENDERS["email"] = sender
            notify_mod._SENDERS["webhook"] = sender
            job = n.submit("alert_trigger", {
                "id": 9, "severity": "critical", "title": "内存告警",
                "subject": "内存", "detail": "可用内存不足"})
            check(job is not None, "多渠道配置下提交通知任务")
            n.process_pending(now=int(time.time()) + 1)
            check(len(calls) == 1, "跨渠道发送前检查代次，清空后不再发送下一渠道")
            with n._lock:
                jobs = n._conn.execute("SELECT COUNT(*) FROM notify_jobs").fetchone()[0]
                logs = n._conn.execute("SELECT COUNT(*) FROM notify_log").fetchone()[0]
            check(jobs == 0 and logs == 0, "多渠道清空后任务与日志不写回")
        finally:
            notify_mod._SENDERS.clear()
            notify_mod._SENDERS.update(orig_senders)
            n.close()


def test_notify_worker_thread():
    print("[4b] 通知后台线程：启动 / 消费任务 / 停止")
    orig_senders = dict(notify_mod._SENDERS)
    with tempfile.TemporaryDirectory(prefix="maibo-audit-thr-") as tmp:
        n, store, paths = make_notifier(tmp)
        sent = []
        try:
            n.save({
                "config": {"channels": {"webhook": {"enabled": True}}},
                "secrets": {"webhook": {"url": "https://example.com/hook"}},
            })

            def sender(ch_cfg, ch_secrets, message, now=None):
                sent.append(message.get("payload", {}).get("event"))
                return None

            notify_mod._SENDERS["webhook"] = sender
            n.start()
            n.start()
            check(n._thread is not None and n._thread.is_alive()
                  and n._thread.name == "maibo-notify",
                  "通知后台线程名称为 maibo-notify 且重复 start 幂等")
            job = n.submit("alert_trigger", {
                "id": 21, "severity": "critical", "title": "磁盘温度告警",
                "subject": "sda", "detail": "温度过高"})
            check(job is not None, "后台线程测试任务提交成功")
            deadline = time.time() + 2.0
            while time.time() < deadline and not sent:
                time.sleep(0.02)
            check(len(sent) == 1, "后台线程自动消费任务并调用渠道发送")
            deadline = time.time() + 2.0
            status = None
            while time.time() < deadline:
                with n._lock:
                    row = n._conn.execute(
                        "SELECT status FROM notify_jobs WHERE id=?", (job,)).fetchone()
                status = row["status"] if row else None
                if status == "sent":
                    break
                time.sleep(0.02)
            check(status == "sent", "后台线程发送成功并更新任务状态")
            n.stop()
            check(n._thread is None, "stop 后通知线程退出并清理引用")
        finally:
            notify_mod._SENDERS.clear()
            notify_mod._SENDERS.update(orig_senders)
            n.close()


# ---------- [5] 前端静态约束 ----------

def test_frontend_static():
    print("[5] 前端静态约束：通知保存等待者 / 焦点 / 禁用态 / 只读挂载")
    src = ROOT / "frontend" / "src"
    sn = (src / "settings-notify.js").read_text(encoding="utf-8")
    core = (src / "core.js").read_text(encoding="utf-8")
    settings = (src / "settings.js").read_text(encoding="utf-8")
    storage = (src / "storage.js").read_text(encoding="utf-8")
    center = (src / "notify-center.js").read_text(encoding="utf-8")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")

    m = re.search(r"if \(rev !== notifySaveRev\) \{(.*?)\n      \}", sn, re.S)
    check(m is not None and "state.notifyDirty = true;" in m.group(1)
          and "saveNotify();" in m.group(1) and "return;" in m.group(1),
          "saveNotify 版本冲突分支重新入队并释放等待者")
    check(sn.count("replaceHTML(") >= 4
          and "replaceHTML(host, html)" in sn
          and "replaceHTML(filtersEl, fh)" in sn,
          "通知表单 / 加载态 / 最近发送日志改用 replaceHTML")
    for key in ("data-notify-input", "data-notify-test", "data-notify-log-refresh",
                "data-notify-dd-trigger", "data-feishu-auth-copy", "data-netbox-toggle"):
        check(key in core, "焦点键覆盖 %s" % key)
    check("if (sw.disabled !== admin) sw.disabled = admin;" in settings,
          "非管理员时采集开关同步原生 disabled")
    check("' · 只读挂载'" in storage and "' · 只读'" not in storage,
          "存储页只读挂载状态文案统一为「只读挂载」")
    check("var openBtn = readId ? $('.notif-item[data-notif-id=\"' + readId + '\"] .notif-open') : null;"
          in center and "if (openBtn && openBtn.focus) openBtn.focus();" in center,
          "通知中心标记已读后焦点回到对应通知行")
    check("if (state.unreadCount <= 0)" not in center,
          "通知中心已移除未读归零跳过重绘的早退")
    check("function replaceHTML(" in js and "' · 只读挂载'" in js,
          "重建后的 maibo.js 包含前端修复")


# ---------- [6] 文档与版本同步 ----------

def test_docs_version():
    print("[6] 版本与文档同步")
    manifest = (ROOT / "package" / "manifest").read_text(encoding="utf-8")
    init = (ROOT / "package" / "app" / "maibo" / "__init__.py").read_text(encoding="utf-8")
    html = (ROOT / "package" / "app" / "www" / "index.html").read_text(encoding="utf-8")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
    cmd = (ROOT / "package" / "cmd" / "main").read_text(encoding="utf-8")
    changelog = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
    agents = (ROOT / "AGENTS.md").read_text(encoding="utf-8")
    roadmap = (ROOT / "docs" / "roadmap.md").read_text(encoding="utf-8")
    data_doc = (ROOT / "docs" / "data-sources.md").read_text(encoding="utf-8")
    dev_doc = (ROOT / "docs" / "development.md").read_text(encoding="utf-8")
    readme_en = (ROOT / "README.md").read_text(encoding="utf-8")
    readme_zh = (ROOT / "README.zh-CN.md").read_text(encoding="utf-8")
    preflight = (ROOT / "scripts" / "preflight.py").read_text(encoding="utf-8")

    check("version                    = 0.6.35" in manifest
          and re.search(r"^changelog\s+= 0\.6\.35：", manifest, re.M) is not None
          and "只读" not in manifest,
          "manifest 版本与 changelog 为 0.6.35（changelog 不含只读字样）")
    check('VERSION = "0.6.35"' in init
          and 'id="aboutVersion">0.6.35<' in html
          and "ctx.snap.version || '0.6.35'" in js
          and '"version": "0.6.35"' in js
          and "TRIM_APPVER:-0.6.35" in cmd,
          "五处版本与 Webhook 示例版本同步为 0.6.35")
    check(changelog.startswith("# Changelog\n\n## 0.6.35 — 2027-01-01")
          and "## 0.6.33 — 2027-01-01" in changelog
          and "## 0.6.32 — 2026-12-31" in changelog,
          "CHANGELOG 顶部记录 0.6.35（2027-01-01）并保留 0.6.33 / 0.6.32")
    block = changelog.split("## 0.6.33", 1)[1].split("## 0.6.32", 1)[0]
    check(all(x in block for x in ("无观测 ≠ 已恢复", "alert_watch_count", "飞书",
                                    "replaceHTML", "真机" )),
          "CHANGELOG 0.6.33 记录告警 / 通知 / 前端修复与真机待复验")
    check("当前版本：**0.6.35**" in agents
          and "tests/test_0_6_audit.py" in agents
          and "tests/test_0_5_baseline.py" in agents
          and "无观测 ≠ 已恢复" in agents
          and "只读挂载" in agents,
          "AGENTS 同步当前版本、审计测试命令与 0.6.33 约定")
    check("0.6.33 已交付" in roadmap and "test_0_6_audit.py" in roadmap,
          "roadmap 记录 0.6.33 交付与测试")
    check("≥ 1 个核（100%" in data_doc
          and "无观测 ≠ 已恢复" in data_doc
          and "alert_watch_count" in data_doc
          and "类型未知的磁盘按 HDD" in data_doc
          and "完整的 `app_id` / `app_secret` / `open_id`" in data_doc
          and "拒绝内部空白、换行、NUL 与控制字符" in data_doc,
          "data-sources 同步无观测恢复口径、阈值符号与通知校验")
    check("python3 tests/test_0_6_audit.py" in dev_doc
          and "Webhook 示例" in dev_doc
          and "顶层白名单" in dev_doc,
          "development 登记审计测试并更新预检说明")
    check('shown as "asleep / sleeping"' in readme_en
          and "「已休眠 / 休眠中」" in readme_zh
          and "24 test files" in readme_en
          and "24 个测试文件" in readme_zh,
          "README 休眠文案与 0.6.24 统一并更新测试文件数量")
    check('webhook_example = \'"version": "%s"\'' in preflight
          and "顶层存在未允许内容" in preflight
          and 'groups != ["docker"]' in preflight,
          "preflight 校验 Webhook 示例版本与包内容白名单 / 权限边界")


def main():
    print("== 0.6.33 上线前审计回归测试 ==")
    test_no_observation_not_recovered()
    test_alert_hooks_and_validation()
    test_notify_validation_and_completeness()
    test_notify_epoch_batch_cancel()
    test_notify_worker_thread()
    test_frontend_static()
    test_docs_version()
    print("\nALL PASS: %d checks" % PASS)


if __name__ == "__main__":
    main()
