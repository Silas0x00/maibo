#!/usr/bin/env python3
"""告警处置 P0 回归测试（不依赖真机、不写仓库文件）。

覆盖：
1. 四态处置：待处理 / 长期关注 / 已处理 / 已恢复，以及旧状态名兼容
2. 稍后提醒：不改变处置状态、推迟再次提醒、到期自动恢复计数
3. 「需要处理 N」计数口径：持续中 + 未处置 + 未稍后提醒
4. 恢复回音：条件消失后的事件进入 recently_recovered
5. HTTP API：/api/alerts/state 新状态与参数校验、/api/alerts 字段、快照字段
6. 前端静态约束：弹框主动作 / 稍后提醒 / 标记已处理、铃铛计数徽标、恢复回音接线

运行：python3 tests/test_alert_disposition.py
"""
import json
import os
import re
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "package" / "app"))

from maibo.alerts import AlertEngine, DISPOSITIONS, SNOOZE_MINUTES  # noqa: E402
from maibo.config import Paths, SettingsStore  # noqa: E402
from maibo.engine import Monitor  # noqa: E402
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


def _http(opener, port, method, path, payload=None, raw_body=None, headers=None):
    url = "http://127.0.0.1:%d%s%s" % (port, PREFIX, path)
    data = None
    hdrs = {"X-Trim-Userid": "1000", "X-Trim-Username": "tester", "X-Trim-Isadmin": "true"}
    if raw_body is not None:
        data = raw_body.encode("utf-8")
        hdrs["Content-Type"] = "application/json"
    elif payload is not None:
        data = json.dumps(payload).encode("utf-8")
        hdrs["Content-Type"] = "application/json"
    if headers:
        hdrs.update(headers)
    req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
    try:
        with opener.open(req, timeout=10) as resp:
            body = resp.read().decode("utf-8")
            return resp.status, json.loads(body) if body else {}
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8")
        try:
            return exc.code, json.loads(body) if body else {}
        except ValueError:
            return exc.code, {"error": body}


def _degraded_sample(ts, *array_names):
    names = array_names or ("md0",)
    return {
        "ts": ts,
        "storage": {
            "arrays": [{
                "name": n,
                "level_label": "RAID 5",
                "degraded": True,
                "degraded_count": 1,
                "remaining_fault_tolerance": 0,
                "members": [{"name": n + "-disk", "faulty": True}],
            } for n in names]
        },
    }


def _healthy_sample(ts, *array_names):
    names = array_names or ("md0",)
    return {
        "ts": ts,
        "storage": {"arrays": [{"name": n, "level_label": "RAID 5"} for n in names]},
    }


# ---------- [1] 四态处置 ----------

def test_disposition_states():
    print("[1] 四态处置：待处理 / 长期关注 / 已处理 / 已恢复")
    with tempfile.TemporaryDirectory(prefix="maibo-disp-") as tmp:
        base = 1800000000
        e = AlertEngine(os.path.join(tmp, "a.db"), now=base)
        e.on_sample(_degraded_sample(base), now=base)
        s = e.summary(30, now=base + 1)
        check(len(s["events"]) == 1, "阵列降级立即记录一条事件")
        ev = s["events"][0]
        eid = ev["id"]
        check(ev["disposition"] == "pending", "新事件处置状态为待处理")
        check(ev["status"] == "ongoing", "事件仍在持续")
        check(ev["snoozed"] is False and ev["snoozed_until"] is None, "新事件没有被稍后提醒")
        check(set(DISPOSITIONS) == {"pending", "watching", "handled", "recovered"},
              "四态处置取值固定")

        res = e.set_event_state(eid, "watching", now=base + 10)
        check(res["state"] == "watching" and res["disposition"] == "watching",
              "持续关注 → 长期关注")
        check(e.get_event(eid)["disposition"] == "watching", "长期关注写入后读回一致")

        res = e.set_event_state(eid, "handled", now=base + 20)
        check(res["state"] == "handled" and res["disposition"] == "handled",
              "标记已处理 → 已处理")
        check(e.get_event(eid)["read"] is True, "处置即已读")

        res = e.set_event_state(eid, "cleared", now=base + 30)
        check(res["state"] is None and res["disposition"] == "pending",
              "恢复提醒 → 回到待处理")
        check(e.get_event(eid)["ack_state"] is None, "恢复提醒清除处置记录")

        # 旧状态名兼容
        res = e.set_event_state(eid, "dismissed", now=base + 40)
        check(res["state"] == "handled", "旧值 dismissed 等价于标记已处理")
        res = e.set_event_state(eid, "pinned", now=base + 50)
        check(res["state"] == "watching", "旧值 pinned 等价于持续关注")

        # 条件消失 → 已恢复
        e.on_sample(_healthy_sample(base + 120), now=base + 120)
        s = e.summary(30, now=base + 121)
        done = s["events"][0]
        check(done["status"] == "resolved", "条件消失后事件结束")
        check(done["disposition"] == "recovered", "条件消失 → 已恢复")

        expect_value_error(lambda: e.set_event_state(eid, "bogus"), "非法处置状态报错")
        expect_value_error(lambda: e.set_event_state(True, "handled"), "布尔告警编号报错")


# ---------- [2] 稍后提醒 ----------

def test_snooze():
    print("[2] 稍后提醒：不改状态、推迟提醒、到期自动恢复")
    with tempfile.TemporaryDirectory(prefix="maibo-snooze-") as tmp:
        base = 1800000000
        e = AlertEngine(os.path.join(tmp, "a.db"), now=base)
        e.on_sample(_degraded_sample(base), now=base)
        eid = e.summary(30, now=base + 1)["events"][0]["id"]

        res = e.set_event_state(eid, "snoozed", now=base + 5, snooze_minutes=30)
        check(res["state"] == "snoozed", "稍后提醒写入成功")
        check(res["disposition"] == "pending", "稍后提醒不改变处置状态")
        check(res["snoozed_until"] == base + 5 + 1800, "稍后提醒时间 = 当前 + 30 分钟")
        ev = e.get_event(eid)
        check(ev["snoozed"] is True and ev["disposition"] == "pending",
              "事件带 snoozed 标记且状态仍为待处理")
        check(ev["read"] is True, "稍后提醒同时视为已读")

        res2 = e.set_event_state(eid, "snoozed", now=base + 6, snooze_minutes=120)
        check(res2["snoozed_until"] == base + 6 + 7200, "再次稍后提醒覆盖原时间")

        expect_value_error(lambda: e.set_event_state(eid, "snoozed", now=base + 7),
                           "稍后提醒缺少时长报错")
        expect_value_error(
            lambda: e.set_event_state(eid, "snoozed", now=base + 7, snooze_minutes=7),
            "非法稍后提醒时长报错")
        check(set(SNOOZE_MINUTES) == {30, 120, 1440}, "稍后提醒只提供三档时长")

        # 处置会清掉稍后提醒
        e.set_event_state(eid, "handled", now=base + 10)
        check(e.get_event(eid)["snoozed_until"] is None, "标记已处理会清掉稍后提醒")

        # 恢复提醒也会清掉稍后提醒
        e.set_event_state(eid, "snoozed", now=base + 20, snooze_minutes=1440)
        e.set_event_state(eid, "cleared", now=base + 30)
        check(e.get_event(eid)["snoozed_until"] is None, "恢复提醒会清掉稍后提醒")
        check(e.get_event(eid)["disposition"] == "pending", "恢复提醒后回到待处理")


# ---------- [3] 需要处理计数 ----------

def test_pending_count():
    print("[3] 「需要处理 N」计数口径")
    with tempfile.TemporaryDirectory(prefix="maibo-pending-") as tmp:
        base = 1800000000
        e = AlertEngine(os.path.join(tmp, "a.db"), now=base)
        e.on_sample(_degraded_sample(base, "md0", "md1"), now=base)
        s = e.summary(30, now=base + 1)
        ids = [ev["id"] for ev in s["events"]]
        check(s["pending_count"] == 2, "两条持续中告警计入需要处理")

        e.set_event_state(ids[0], "handled", now=base + 2)
        check(e.pending_count(now=base + 3) == 1, "已处理不再计入需要处理")
        e.set_event_state(ids[1], "watching", now=base + 4)
        check(e.pending_count(now=base + 5) == 0, "长期关注不再计入需要处理")

        # 稍后提醒也不计入
        e.set_event_state(ids[0], "cleared", now=base + 6)
        e.set_event_state(ids[0], "snoozed", now=base + 7, snooze_minutes=30)
        check(e.pending_count(now=base + 8) == 0, "稍后提醒不计入需要处理")
        # 到期后重新计入
        check(e.pending_count(now=base + 7 + 1801) == 1, "稍后提醒到期后重新计入需要处理")

        # 已恢复不计入
        e.on_sample(_healthy_sample(base + 60, "md0", "md1"), now=base + 60)
        check(e.pending_count(now=base + 61) == 0, "已恢复不再计入需要处理")


# ---------- [4] 恢复回音 ----------

def test_recovery_echo():
    print("[4] 恢复回音：刚刚结束的事件")
    with tempfile.TemporaryDirectory(prefix="maibo-recover-") as tmp:
        base = 1800000000
        e = AlertEngine(os.path.join(tmp, "a.db"), now=base)
        e.on_sample(_degraded_sample(base), now=base)
        eid = e.summary(30, now=base + 1)["events"][0]["id"]
        check(e.recently_recovered(now=base + 2) == [], "未结束时没有恢复事件")

        e.on_sample(_healthy_sample(base + 300), now=base + 300)
        rec = e.recently_recovered(now=base + 301)
        check(len(rec) == 1 and rec[0]["id"] == eid, "条件消失后进入恢复回音列表")
        check(rec[0]["duration_seconds"] == 300, "恢复回音带持续时长")
        check(e.recently_recovered(now=base + 300 + 3600) == [], "超出窗口不再回音")

        s = e.summary(30, now=base + 302)
        check(len(s["recently_recovered"]) == 1, "summary 附带恢复回音列表")


# ---------- [5] HTTP API ----------

def test_http_api():
    print("[5] HTTP API：处置接口 / 列表字段 / 快照字段")
    with tempfile.TemporaryDirectory(prefix="maibo-disphp-") as tmp:
        paths = Paths(etcdir=os.path.join(tmp, "etc"),
                      vardir=os.path.join(tmp, "var"),
                      tmpdir=os.path.join(tmp, "tmp"))
        store = SettingsStore(paths.settings_path)
        mon = Monitor(paths, store)
        base = 1798000000
        eid = mon.alerts._insert_event(
            "array_degraded", "阵列降级 · md0（RAID 5）", "md0（RAID 5）", "阵列", "md0",
            1.0, "个成员", 1, base, "阵列 md0 处于降级状态（缺少 1 个成员）", now=base)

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
            st, body = _http(opener, port, "POST", "/api/alerts/state",
                             {"id": eid, "state": "watching"})
            check(st == 200 and body["state"] == "watching", "POST 长期关注")
            check(body["disposition"] == "watching", "接口返回四态处置")
            check(body["pending_count"] == 0, "长期关注后需要处理计数为 0")

            st, body = _http(opener, port, "POST", "/api/alerts/state",
                             {"id": eid, "state": "snoozed", "snooze_minutes": 30})
            check(st == 200 and body["state"] == "snoozed", "POST 稍后提醒")
            check(abs(int(body["snoozed_until"]) - (int(time.time()) + 1800)) <= 5,
                  "接口返回稍后提醒截止时间")
            check(body["disposition"] == "watching", "稍后提醒不改变处置状态")

            st, body = _http(opener, port, "POST", "/api/alerts/state",
                             {"id": eid, "state": "snoozed"})
            check(st == 400, "稍后提醒缺少时长返回 400")
            st, body = _http(opener, port, "POST", "/api/alerts/state",
                             {"id": eid, "state": "snoozed", "snooze_minutes": 7})
            check(st == 400, "非法稍后提醒时长返回 400")
            st, body = _http(opener, port, "POST", "/api/alerts/state",
                             {"id": eid, "state": "bogus"})
            check(st == 400, "非法 state 返回 400")

            st, body = _http(opener, port, "GET", "/api/alerts?days=30")
            ev = [x for x in body["events"] if x["id"] == eid]
            check(st == 200 and ev, "GET /api/alerts 返回事件")
            check(ev[0]["disposition"] == "watching", "列表项带四态处置")
            check("snoozed_until" in ev[0], "列表项带稍后提醒时间")

            st, body = _http(opener, port, "GET", "/api/alerts?days=30")
            check(st == 200 and "pending_count" in body, "列表接口带需要处理计数")
            check("recently_recovered" in body, "列表接口带恢复回音列表")

            snap_payload = mon.alerts.summary(days=30, now=int(time.time()))
            check("pending_count" in snap_payload, "快照数据源带需要处理计数")
            check("recently_recovered" in snap_payload, "快照数据源带恢复回音列表")

            st, body = _http(opener, port, "POST", "/api/alerts/state",
                             {"id": eid, "state": "handled"})
            check(st == 200 and body["disposition"] == "handled", "POST 标记已处理")
            st, body = _http(opener, port, "POST", "/api/alerts/state",
                             {"id": eid, "state": "cleared"})
            check(st == 200 and body["state"] is None and body["disposition"] == "pending",
                  "POST 恢复提醒回到待处理")
        finally:
            httpd.shutdown()
            httpd.server_close()


# ---------- [6] 前端静态约束 ----------

def test_frontend_static():
    print("[6] 前端静态约束：弹框动作 / 铃铛计数 / 恢复回音")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
    html = (ROOT / "package" / "app" / "www" / "index.html").read_text(encoding="utf-8")
    css = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")

    check('id="alertModalGo"' in html and 'id="alertModalSnooze"' in html
          and 'id="alertModalDismiss"' in html,
          "紧急弹框具备主动作 / 稍后提醒 / 标记已处理三个按钮")
    check('>标记已处理<' in html and 'alertModalPin' not in html,
          "弹框按钮文案为「标记已处理」，旧的「持续关注」主按钮已移除")
    check('aria-label="稍后提醒（30 分钟内不再提醒）"' in html,
          "关闭按钮语义写明是稍后提醒")
    check('id="alertModalHint"' in html
          and "关闭、点击遮罩或按 Esc 会将这条告警稍后提醒 30 分钟。" in html
          and 'aria-describedby="alertModalDesc alertModalHint"' in html
          and ".am-hint {" in css,
          "紧急告警弹框常显关闭 / 遮罩 / Esc 等价于稍后提醒 30 分钟")

    check("function dispositionOf(ev)" in js
          and "var DISPOSITION_LABELS = {" in js
          and "pending: '待处理'" in js and "watching: '长期关注'" in js
          and "handled: '已处理'" in js and "recovered: '已恢复'" in js,
          "前端有四态处置判定与文案")
    check("function handleRecovered(alerts)" in js
          and "recently_recovered" in js
          and "已恢复 · 持续 " in js,
          "恢复回音接线：收到恢复事件给出正反馈")
    check("function alertAction(ev)" in js and "查看阵列" in js
          and "function focusStorageArray(name)" in js
          and "function goToAlertTarget(ev)" in js,
          "弹框主动作：按规则跳到阵列 / 硬盘 / 传感等落点")
    check("function updateBellPending(n)" in js and "function updateBellUnread(n)" in js
          and "function syncBellBadge()" in js
          and "var hasPending = pending > 0;" in js
          and "var hasUnread = unread > 0;" in js
          and "var show = hasPending || hasUnread;" in js
          and "'需要处理 · '" in js and "条未读" in js
          and "dot.classList.toggle('is-count', hasPending)" in js
          and "setAttrIf(dot, 'data-mode', hasPending ? 'pending' : (hasUnread ? 'unread' : ''));" in js,
          "铃铛待处理显示计数徽标并随铃铛脉冲，仅未读显示 7px 红点（不计数、不脉冲）")
    check(".tool .dot.is-count {" in css and "width: 7px; height: 7px; border-radius: 50%;" in css
          and ".is-blinking .dot { animation: maiboDotPulse" in css,
          "铃铛计数徽标与未读红点样式沿用旧版口径")
    check("snoozeFromModal(30)" in js and "setAlertState(ev.id, 'snoozed'" in js
          and "'snoozed', { minutes: 30 }" in js,
          "关闭弹框等价于稍后提醒 30 分钟")
    check("if (dispositionOf(ev) !== 'pending') continue;" in js
          and "if (isSnoozed(ev, now)) continue;" in js,
          "只有待处理且未稍后提醒的告警才打断")
    check("if (dispositionOf(ev) !== 'pending') continue;" in js,
          "脉冲只对未处置的故障 / 严重告警")
    check("data-alert-snooze=" in js and 'data-alert-state="handled"' in js
          and 'data-alert-state="watching"' in js and 'data-alert-state="cleared"' in js,
          "告警详情抽屉提供四态处置按钮")
    check(re.search(r"state\.pendingCount", js) is not None,
          "待处理计数进入前端状态")
    engine_src = (ROOT / "package" / "app" / "maibo" / "engine.py").read_text(encoding="utf-8")
    check('"pending_count": alerts_data.get("pending_count", 0)' in engine_src
          and '"recently_recovered": alerts_data.get("recently_recovered", [])' in engine_src,
          "快照下发需要处理计数与恢复回音")
    check("已结束" not in js[js.index("function renderAlertRecords("):
                               js.index("function ackBadgeHtml(ev) {")],
          "告警记录表不再出现「已结束」旧文案")
    check("ongoing ? '仍在持续' : ''" in js and "尚未处理" in js and "保留在待办中" in js
          and "不再提醒" in js and "条件已消失" in js,
          "告警详情抽屉按四态给出处置口径，已恢复不再重复写「已恢复」")
    check("「关闭提醒 / 持续关注」状态" not in js
          and "处置状态（已处理 / 长期关注）与稍后提醒" in js,
          "清空告警记录的确认框按新口径披露处置与稍后提醒")
    ds_src = (ROOT / "package" / "app" / "maibo" / "datastats.py").read_text(encoding="utf-8")
    check('"key": "alert_snoozes"' in ds_src and '"label": "稍后提醒"' in ds_src,
          "本机数据占用统计列出稍后提醒表")


def main():
    test_disposition_states()
    test_snooze()
    test_pending_count()
    test_recovery_echo()
    test_http_api()
    test_frontend_static()
    print("\nALL PASS (%d checks)" % PASS)
    return 0


if __name__ == "__main__":
    sys.exit(main())
