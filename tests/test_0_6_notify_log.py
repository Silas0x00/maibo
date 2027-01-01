#!/usr/bin/env python3
"""0.6.6 通知模块文案与结构优化 + 0.6.7 关于页文档依据链接回归测试（不依赖真机、不访问外网、不写仓库文件）。

覆盖：
1. 测试消息样例单一来源（TEST_MESSAGE_SAMPLE / _test_job）与测试记录字段
2. 发送记录查询：筛选（channel / result）、分页、全量 total / all_total / latest、标签装饰
3. 告警抽屉外发记录（event_deliveries）标题 / 对象字段
4. 前端静态断言：术语、群机器人备选与官方文档链接、Webhook 8 秒说明、最近发送折叠分页筛选、行跳转、抽屉字段
5. 样式与文档 / 版本同步

运行：python3 tests/test_0_6_notify_log.py
"""
import os
import re
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "package" / "app"))

from maibo import VERSION  # noqa: E402
from maibo import notify as notify_mod  # noqa: E402
from maibo.config import Paths, SettingsStore  # noqa: E402
from maibo.notify import (ACTION_LABELS, KIND_LABELS,  # noqa: E402
                          TEST_MESSAGE_SAMPLE, Notifier, _build_test_message,
                          _test_job)

JS = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
CSS = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")
HTML = (ROOT / "package" / "app" / "www" / "index.html").read_text(encoding="utf-8")
CHANGELOG = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
SPEC = (ROOT / "docs" / "ui-spec.md").read_text(encoding="utf-8")
DATASOURCES = (ROOT / "docs" / "data-sources.md").read_text(encoding="utf-8")
ARCH = (ROOT / "docs" / "architecture.md").read_text(encoding="utf-8")
ROADMAP = (ROOT / "docs" / "roadmap.md").read_text(encoding="utf-8")
AGENTS = (ROOT / "AGENTS.md").read_text(encoding="utf-8")
DEVDOC = (ROOT / "docs" / "development.md").read_text(encoding="utf-8")
MANIFEST = (ROOT / "package" / "manifest").read_text(encoding="utf-8")
INIT = (ROOT / "package" / "app" / "maibo" / "__init__.py").read_text(encoding="utf-8")
CMDM = (ROOT / "package" / "cmd" / "main").read_text(encoding="utf-8")

PASS = 0


def check(cond, msg):
    global PASS
    if not cond:
        raise AssertionError(msg)
    PASS += 1
    print("  ok  " + msg)


def make_paths(tmp):
    return Paths(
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


def _insert_log(notifier, ts, kind, channel, ok, event_id=None, action=None,
                severity=None, title=None, subject=None, error=None):
    with notifier._lock:
        with notifier._conn:
            notifier._conn.execute(
                "INSERT INTO notify_log(ts, kind, channel, ok, event_id, action, "
                "severity, title, subject, detail, error) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                (ts, kind, channel, 1 if ok else 0, event_id, action, severity,
                 title, subject, "详情", error))


# ---------- [1] 测试消息样例单一来源 ----------

def test_test_message_single_source():
    print("[1] 测试消息样例单一来源与测试记录")
    check(ACTION_LABELS["test"] == "测试消息" and KIND_LABELS["test"] == "测试消息",
          "动作与类别标签统一为「测试消息」")
    check(TEST_MESSAGE_SAMPLE["title"] == "测试通知"
          and TEST_MESSAGE_SAMPLE["subject"] == "CPU 温度（示例）"
          and "测试消息" in TEST_MESSAGE_SAMPLE["detail"],
          "测试消息样例定义标题、CPU 温度对象与说明")

    job = _test_job(1234)
    check(job["action"] == "test" and job["event_id"] is None
          and job["severity"] == "severe" and job["created_at"] == 1234
          and job["title"] == TEST_MESSAGE_SAMPLE["title"]
          and job["subject"] == TEST_MESSAGE_SAMPLE["subject"]
          and job["detail"] == TEST_MESSAGE_SAMPLE["detail"],
          "_test_job 构造唯一测试任务样例（event_id 为空、严重程度 severe）")

    msg = _build_test_message(1234)
    payload = msg["payload"]
    check(payload["event"] == "test" and payload["event_label"] == "测试消息"
          and payload["kind"] == "test" and payload["kind_label"] == "测试消息"
          and payload["test"] is True
          and payload["title"] == TEST_MESSAGE_SAMPLE["title"]
          and payload["subject"] == TEST_MESSAGE_SAMPLE["subject"]
          and payload["detail"] == TEST_MESSAGE_SAMPLE["detail"],
          "_build_test_message 直接复用样例字段")
    check(msg["subject"] == "[脉搏] 测试通知"
          and "【脉搏 Maibo】测试消息" in msg["text"]
          and "对象：CPU 温度（示例）" in msg["text"],
          "测试消息主题、正文标题与对象一致")

    with tempfile.TemporaryDirectory(prefix="maibo-0.6.6-notify-") as tmp:
        paths = make_paths(tmp)
        store = SettingsStore(paths.settings_path)
        notifier = Notifier(paths, store)
        orig = notify_mod._SENDERS["webhook"]
        captured = {}

        def fake_send(ch_cfg, ch_secrets, message, now=None):
            captured["message"] = message
            captured["now"] = now

        try:
            notifier.save({
                "config": {"channels": {"webhook": {"enabled": True}}},
                "secrets": {"webhook": {"url": "http://127.0.0.1:9/hook-066"}},
            })
            notify_mod._SENDERS["webhook"] = fake_send
            res = notifier.test("webhook")
        finally:
            notify_mod._SENDERS["webhook"] = orig
        try:
            check(res["ok"] is True and res["channel"] == "webhook",
                  "发送测试（webhook）成功返回")
            sent_payload = captured["message"]["payload"]
            check(sent_payload["title"] == TEST_MESSAGE_SAMPLE["title"]
                  and sent_payload["subject"] == TEST_MESSAGE_SAMPLE["subject"]
                  and sent_payload["detail"] == TEST_MESSAGE_SAMPLE["detail"]
                  and sent_payload["event"] == "test"
                  and sent_payload["event_id"] is None,
                  "Notifier.test 发送的消息与 _test_job 样例同源")
            lg = notifier.log_rows(10)
            row = lg["items"][0]
            check(lg["total"] == 1 and lg["all_total"] == 1
                  and lg["latest"] is not None and lg["latest"]["id"] == row["id"],
                  "测试后记录写入并返回 all_total / latest")
            check(row["kind"] == "test" and row["action"] == "test"
                  and row["kind_label"] == "测试消息"
                  and row["action_label"] == "测试消息"
                  and row["severity_label"] == "测试"
                  and row["title"] == TEST_MESSAGE_SAMPLE["title"]
                  and row["subject"] == TEST_MESSAGE_SAMPLE["subject"]
                  and row["ok"] is True,
                  "测试记录标题 / 对象与样例一致，严重程度标签显示「测试」")
        finally:
            notifier.close()


# ---------- [2] 发送记录筛选、分页与全量最新状态 ----------

def test_log_rows_filters_and_pagination():
    print("[2] 发送记录筛选 / 分页 / 全量 total / all_total / latest")
    with tempfile.TemporaryDirectory(prefix="maibo-0.6.6-log-") as tmp:
        paths = make_paths(tmp)
        store = SettingsStore(paths.settings_path)
        notifier = Notifier(paths, store)
        try:
            base = 1760000000
            _insert_log(notifier, base + 1, "alert", "feishu", True, 11,
                        "alert_trigger", "critical", "CPU 温度过高", "CPU 温度")
            _insert_log(notifier, base + 2, "alert", "email", False, 12,
                        "alert_trigger", "severe", "磁盘温度过高", "sda", "连接超时")
            _insert_log(notifier, base + 3, "test", "webhook", True, None,
                        "test", "severe", "测试通知", "CPU 温度（示例）")
            _insert_log(notifier, base + 4, "alert", "feishu", False, 13,
                        "alert_recover", "severe", "CPU 温度已恢复", "CPU 温度", "HTTP 500")
            _insert_log(notifier, base + 5, "docker", "email", True, 14,
                        "docker_die", "warning", "容器退出", "web")

            all_rows = notifier.log_rows(limit=2, offset=0)
            check(all_rows["total"] == 5 and all_rows["all_total"] == 5
                  and all_rows["has_more"] is True and len(all_rows["items"]) == 2
                  and all_rows["offset"] == 0 and all_rows["limit"] == 2,
                  "默认查询返回 total / all_total / has_more 与分页条目")
            check(all_rows["items"][0]["title"] == "容器退出"
                  and all_rows["items"][1]["title"] == "CPU 温度已恢复",
                  "记录按时间倒序分页")
            latest = all_rows["latest"]
            check(latest is not None and latest["title"] == "容器退出"
                  and latest["ok"] is True and latest["channel"] == "email"
                  and latest["channel_label"] == "邮件"
                  and latest["kind_label"] == "容器事件"
                  and latest["action_label"] == "容器停止"
                  and latest["severity_label"] == "警告",
                  "latest 为全量最新一条并带渠道 / 类别 / 动作 / 严重程度标签")
            last_page = notifier.log_rows(limit=2, offset=4)
            check(last_page["total"] == 5 and len(last_page["items"]) == 1
                  and last_page["has_more"] is False
                  and last_page["items"][0]["title"] == "CPU 温度过高",
                  "offset 分页末页正确且 has_more 为 False")

            feishu = notifier.log_rows(limit=10, channel="feishu")
            check(feishu["total"] == 2 and feishu["all_total"] == 5
                  and feishu["channel"] == "feishu"
                  and all(it["channel"] == "feishu" for it in feishu["items"]),
                  "按渠道筛选只影响 total / items，all_total 保持全量")
            check(feishu["latest"] is not None
                  and feishu["latest"]["title"] == "容器退出",
                  "筛选时 latest 仍为全量最新一条")
            failed = notifier.log_rows(limit=10, result="fail")
            check(failed["total"] == 2 and failed["result"] == "fail"
                  and all(it["ok"] is False for it in failed["items"]),
                  "按结果 fail 筛选只返回失败记录")
            ok_feishu = notifier.log_rows(limit=10, channel="feishu", result="ok")
            check(ok_feishu["total"] == 1 and ok_feishu["channel"] == "feishu"
                  and ok_feishu["result"] == "ok"
                  and ok_feishu["items"][0]["title"] == "CPU 温度过高",
                  "渠道与结果组合筛选生效")
            test_rows = notifier.log_rows(limit=10, channel="webhook")
            check(test_rows["items"][0]["action"] == "test"
                  and test_rows["items"][0]["severity_label"] == "测试",
                  "action=test 记录严重程度标签固定为「测试」")
            bogus = notifier.log_rows(limit=999, offset=-5,
                                      channel="sms", result="bogus")
            check(bogus["total"] == 5 and bogus["channel"] == ""
                  and bogus["result"] == "" and bogus["limit"] == 200
                  and bogus["offset"] == 0,
                  "非法筛选值视为不筛选，limit 夹紧 200、offset 夹紧 0")
        finally:
            notifier.close()


# ---------- [3] 告警抽屉外发记录标题与对象 ----------

def test_event_deliveries_fields():
    print("[3] 告警抽屉外发记录（event_deliveries）标题 / 对象")
    with tempfile.TemporaryDirectory(prefix="maibo-0.6.6-ev-") as tmp:
        paths = make_paths(tmp)
        store = SettingsStore(paths.settings_path)
        notifier = Notifier(paths, store)
        try:
            base = 1760001000
            _insert_log(notifier, base + 10, "alert", "feishu", True, 77,
                        "alert_trigger", "severe", "CPU 温度过高", "CPU 温度")
            _insert_log(notifier, base + 20, "alert", "email", False, 77,
                        "alert_trigger", "severe", "CPU 温度过高", "CPU 温度", "连接超时")
            _insert_log(notifier, base + 30, "alert", "webhook", True, 78,
                        "alert_trigger", "severe", "其他告警", "磁盘")
            data = notifier.event_deliveries(77)
            items = data["items"]
            check(len(items) == 2 and all(it["title"] == "CPU 温度过高"
                                          and it["subject"] == "CPU 温度"
                                          for it in items),
                  "event_deliveries 返回每条外发记录的标题与对象")
            check(items[0]["ok"] is False and items[0]["error"] == "连接超时"
                  and items[0]["channel_label"] == "邮件"
                  and items[0]["action_label"] == "告警触发"
                  and items[0]["severity_label"] == "严重"
                  and items[1]["ok"] is True,
                  "外发记录带统一标签字段并按时间倒序")
            check(len(notifier.event_deliveries(78)["items"]) == 1
                  and notifier.event_deliveries(78)["items"][0]["title"] == "其他告警",
                  "只返回对应事件的外发记录")
        finally:
            notifier.close()


# ---------- [4] 前端静态断言 ----------

def test_frontend_static():
    print("[4] 前端静态断言：文案 / 文档链接 / 折叠分页筛选 / 行跳转")
    check("高级兜底" not in JS and "高级兜底" not in HTML and "高级兜底" not in CSS
          and "群机器人 Webhook 接入" not in JS,
          "界面不再出现「高级兜底」或「群机器人 Webhook 接入」")
    check("'<summary>群机器人 Webhook（备选）</summary>'" in JS,
          "飞书群机器人折叠标题改为「群机器人 Webhook（备选）」")
    check("'<p class=\"ndoc ndoc-adv\"><a href=\"' + feDocUrl" in JS
          and "https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot?lang=zh-CN" in JS
          and "https://open.larksuite.com/document/client-docs/bot-v3/add-custom-bot" in JS
          and "查看飞书官方文档" in JS and "查看 Lark 官方文档" in JS
          and "target=\"_blank\" rel=\"noopener noreferrer\"" in JS,
          "飞书 / Lark 官方文档链接常显在折叠区外并按品牌切换")
    check("建议使用 HTTPS" in JS
          and "超时（8 秒）最多尝试 3 次，间隔 1 分钟和 5 分钟" in JS
          and "超时（10 秒）" not in JS and "强制使用 HTTPS" not in JS,
          "通用 Webhook 接入说明修正为建议 HTTPS 与 8 秒超时")
    check("测试发送" not in JS
          and "已向' + sentTo + '发送测试消息" in JS
          and "发送测试失败：" in JS and "发送测试失败" in JS,
          "前端界面术语统一为「发送测试 / 发送测试消息」")
    check("notifyLogOpen: false" in JS and "notifyLogPage: 1" in JS
          and "notifyLogChannel: 'all'" in JS and "notifyLogResult: 'all'" in JS
          and "notifyLogLoadingMore" not in JS and "data-notify-log-more" not in JS,
          "最近发送默认折叠，状态含分页 / 渠道 / 结果筛选，移除加载更多")
    check("var NOTIFY_LOG_PAGE = 20;" in JS
          and "'<details class=\"nlogsec\" id=\"notifyLogDetails\"' + (state.notifyLogOpen ? ' open' : '')" in JS
          and "var prevLogDetails = $('#notifyLogDetails', host);" in JS
          and "if (prevLogDetails) state.notifyLogOpen = !!prevLogDetails.open;" in JS
          and "api('api/notify/log?limit=' + NOTIFY_LOG_PAGE + '&offset=' + offset + chParam + resParam)" in JS
          and "chParam = curChannel !== 'all' ? '&channel=' + encodeURIComponent(curChannel) : ''" in JS
          and "resParam = curResult !== 'all' ? '&result=' + encodeURIComponent(curResult) : ''" in JS,
          "最近发送以 details 默认折叠、每页 20 条并携带渠道 / 结果参数")
    check("function notifyLogSummaryText" in JS and "最新：" in JS
          and "共 ' + allTotal + ' 条" in JS
          and "latest.ok ? '已发送' : '发送失败'" in JS
          and "'待发送 ' + pending + ' 条'" in JS
          and "待发送 ' + pending" in JS,
          "折叠摘要显示总数、最新一条状态与待发送数量")
    check("function notifyLogFiltersHtml" in JS
          and "data-notify-log-channel" in JS and "data-notify-log-result" in JS
          and "aria-pressed" in JS
          and "['all', '全部渠道'], ['feishu', '飞书'], ['email', '邮件'], ['webhook', 'Webhook']" in JS
          and "['all', '全部结果'], ['ok', '已发送'], ['fail', '发送失败']" in JS
          and "if ((state.notifyLogChannel || 'all') === chVal) return;" in JS
          and "if ((state.notifyLogResult || 'all') === resVal) return;" in JS
          and "data-notify-log-clear-filter=\"1\"" in JS
          and "没有符合筛选条件的发送记录" in JS,
          "最近发送提供渠道 / 结果筛选芯片、清除筛选与无结果提示")
    check("'<span class=\"' + (it.ok ? 'nlog-ok' : 'nlog-fail') + '\">' + (it.ok ? '已发送' : '发送失败') + '</span>'" in JS
          and "渠道 · 动作 · 标题" not in JS
          and "var head = chLabel + ' · ' + actLabel + (isTest ? '' : (it.title ? ' · ' + it.title : ''));" in JS
          and "if (it.subject) subBits.push(it.subject);" in JS
          and "if (it.error) subBits.push(it.error);" in JS,
          "记录行状态词统一「已发送 / 发送失败」，行内容含渠道 · 动作 · 标题与对象 / 错误")
    check("'<div class=\"nlog-pager\">'" in JS
          and "data-notify-log-page=\"prev\"" in JS
          and "data-notify-log-page=\"next\"" in JS
          and ">上一页</button>" in JS and ">下一页</button>" in JS
          and "第 ' + page + ' / ' + pages + ' 页" in JS
          and "第 ' + start + '–' + end + ' 条，共 ' + totalNow + ' 条" in JS
          and "data-notify-log-page='prev|next'" not in JS,
          "最近发送分页器与范围提示（第 X–Y 条，共 Z 条 / 第 X / Y 页）")
    check("'<button type=\"button\" class=\"nlog-row is-link\" data-notify-log-event=\"' + esc(it.event_id)" in JS
          and "openEntity(ent('alert', lgEvId));" in JS
          and "if (settingsOpen) closeSettings(true);" in JS
          and "'<div class=\"nlog-row\">' + inner + '</div>'" in JS,
          "带 event_id 的记录行可点击跳转告警抽屉，无事件行保持静态")
    check("var ntfHead = (n.channel_label || notifyChannelLabel(n.channel))" in JS
          and "(n.action_label ? ' · ' + n.action_label : '')" in JS
          and "(n.title ? ' · ' + n.title : '')" in JS
          and "ntfDetail.push('对象：' + n.subject);" in JS
          and "ntfDetail.push(n.error);" in JS,
          "告警抽屉外部通知补充消息标题与对象字段")
    check(".nlog-summary {" in CSS and ".nlog-chip {" in CSS and ".nlog-chip.on {" in CSS
          and ".nlog-pager {" in CSS and "button.nlog-row {" in CSS
          and ".ndoc-adv {" in CSS and ".nlog-more" not in CSS
          and "list-style: none;" in CSS,
          "新增折叠摘要 / 筛选芯片 / 分页 / 可点行样式并移除加载更多样式")
    check("data-notify-log-channel" in JS and "data-notify-log-result" in JS
          and "data-notify-log-page" in JS and "data-notify-log-event" in JS
          and "'data-notify-log-channel', 'data-notify-log-result', 'data-notify-log-page', 'data-notify-log-event'" in JS,
          "焦点恢复保留筛选 / 分页 / 跳转属性")


# ---------- [5] 文档与版本同步 ----------

def test_docs_and_release():
    print("[5] 文档与 0.6.32 版本同步")
    check(CHANGELOG.startswith("# Changelog\n\n## 0.6.35 — 2027-01-01")
          and "## 0.6.31 — 2026-12-31" in CHANGELOG
          and "## 0.6.30 — 2026-12-31" in CHANGELOG
          and "## 0.6.29 — 2026-12-31" in CHANGELOG
          and "## 0.6.28 — 2026-12-31" in CHANGELOG
          and "## 0.6.27 — 2026-12-31" in CHANGELOG
          and "## 0.6.26 — 2026-12-31" in CHANGELOG
          and "## 0.6.21 — 2026-12-31" in CHANGELOG
          and "## 0.6.19 — 2026-12-31" in CHANGELOG
          and "## 0.6.17 — 2026-12-30" in CHANGELOG
          and "## 0.6.16 — 2026-12-30" in CHANGELOG
          and "## 0.6.11 — 2026-12-30" in CHANGELOG
          and "## 0.6.10 — 2026-12-30" in CHANGELOG
          and "## 0.6.9 — 2026-12-30" in CHANGELOG
          and "## 0.6.8 — 2026-12-30" in CHANGELOG
          and "## 0.6.7 — 2026-12-30" in CHANGELOG
          and "## 0.6.6 — 2026-12-30" in CHANGELOG
          and "## 0.6.5 — 2026-12-30" in CHANGELOG,
          "CHANGELOG 顶部记录 0.6.32（2026-12-31）并保留 0.6.31 / 0.6.30 / 0.6.29 / 0.6.28 / 0.6.27 / 0.6.26 / 0.6.21 / 0.6.19 / 0.6.17 / 0.6.16 / 0.6.11 / 0.6.10 / 0.6.9 / 0.6.8 / 0.6.7 / 0.6.6 / 0.6.5")
    check("version                    = 0.6.35" in MANIFEST
          and re.search(r"^changelog\s+= 0\.6\.35：", MANIFEST, re.M) is not None
          and 'VERSION = "0.6.35"' in INIT and VERSION == "0.6.35"
          and 'id="aboutVersion">0.6.35<' in HTML
          and "ctx.snap.version || '0.6.35'" in JS
          and '"version": "0.6.35"' in JS
          and "TRIM_APPVER:-0.6.35" in CMDM,
          "五处版本与 Webhook 示例版本同步为 0.6.32")
    check("当前版本：**0.6.35**" in AGENTS
          and "tests/test_0_6_notify_log.py" in AGENTS
          and "群机器人 Webhook 为备选" in AGENTS
          and "发送测试与飞书一键授权前先自动保存当前修改" in AGENTS
          and "all_total" in AGENTS and "latest" in AGENTS
          and "https://developer.fnnas.com/docs/guide/" in AGENTS,
          "AGENTS 同步当前版本、测试命令、备选文案、日志接口字段与文档首页")
    check('id="docsLink" href="https://developer.fnnas.com/docs/guide/" target="_blank" rel="noopener noreferrer"' in HTML
          and "飞牛应用开放平台开发文档" in HTML
          and "https://developer.fnnas.com/docs/guide/" in DEVDOC
          and "https://developer.fnnas.com/docs/core-concepts/privilege/" in DEVDOC
          and "https://developer.fnnas.com/api/calling/" in DEVDOC
          and "https://developer.fnnas.com/docs/guide/" in SPEC
          and "#docsLink" in SPEC,
          "关于页「文档依据」链接与开发文档清单完整地址已同步")
    check("0.6.7 已交付" in ROADMAP and "https://developer.fnnas.com/docs/guide/" in ROADMAP,
          "roadmap 记录 0.6.7 交付")
    for name, text in (("AGENTS", AGENTS), ("ui-spec", SPEC),
                       ("data-sources", DATASOURCES), ("roadmap", ROADMAP),
                       ("architecture", ARCH)):
        check("高级兜底" not in text, "%s 不再出现「高级兜底」" % name)
    check("群机器人 Webhook（备选）" in SPEC
          and "发送测试`（`data-notify-test`" in SPEC
          and "8 秒超时" in SPEC and "建议使用 HTTPS" in SPEC
          and "查看飞书官方文档" in SPEC and "查看 Lark 官方文档" in SPEC
          and "默认折叠的 `<details class=\"nlogsec\" id=\"notifyLogDetails\">`" in SPEC
          and "每页 20 条" in SPEC
          and "data-notify-log-channel" in SPEC and "data-notify-log-result" in SPEC
          and "data-notify-log-event" in SPEC and "清除筛选" in SPEC
          and "标题" in SPEC and "对象 `subject`" in SPEC,
          "ui-spec 同步通知文案、文档链接、最近发送折叠分页筛选与抽屉字段")
    check("测试发送" not in SPEC and "发送测试" in SPEC,
          "ui-spec 术语统一为「发送测试」")
    check("飞书群机器人 Webhook（备选）" in DATASOURCES
          and "TEST_MESSAGE_SAMPLE" in DATASOURCES and "_test_job" in DATASOURCES
          and "CPU 温度（示例）" in DATASOURCES
          and "GET /api/notify/log?limit=100&offset=0&channel=&result=" in DATASOURCES
          and "all_total" in DATASOURCES and "latest" in DATASOURCES
          and "event_deliveries" in DATASOURCES,
          "data-sources 同步备选文案、测试样例单一来源与发送记录查询字段")
    check("0.6.6 已交付" in ROADMAP and "test_0_6_notify_log.py" in ROADMAP
          and "群机器人 Webhook（备选）" in ROADMAP,
          "roadmap 记录 0.6.6 交付与测试")
    check("GET /api/notify/log?limit=&offset=&channel=&result=" in ARCH
          and "all_total" in ARCH and "latest" in ARCH
          and "发送测试" in ARCH and "测试发送" not in ARCH
          and "群机器人 Webhook（备选）" in ARCH,
          "architecture 同步日志接口参数、术语与备选文案")
    check("测试发送" not in AGENTS and "测试发送" not in DATASOURCES
          and "测试发送" not in ROADMAP,
          "AGENTS / data-sources / roadmap 术语统一为「发送测试」")


def main():
    test_test_message_single_source()
    test_log_rows_filters_and_pagination()
    test_event_deliveries_fields()
    test_frontend_static()
    test_docs_and_release()
    print("\n✓ 0.6.6 通知模块 / 0.6.7–0.6.32 回归测试通过：%d checks" % PASS)


if __name__ == "__main__":
    main()
