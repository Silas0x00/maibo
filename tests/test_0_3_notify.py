#!/usr/bin/env python3
"""0.3.0 多渠道通知回归测试（不依赖真机、不访问外网、不写仓库文件）。

运行：python3 tests/test_0_3_notify.py

覆盖：
1. 通知配置默认值、校验与旧配置升级（config_version 3）
2. 凭据校验、独立文件 0600 与接口不回显
3. 飞书签名 / 通用 Webhook 签名 / 消息构造
4. 通用 Webhook 本地 HTTP 发送、去重、级别过滤、失败重试与部分渠道重试
5. 邮件 SMTP（mock）与飞书响应校验（mock urlopen）
6. HTTP 路由与权限（非管理员 / 管理员）
7. 告警钩子管线、Monitor 集成、清理与数据统计、schema v3 迁移
8. 前端静态断言（设置 → 通知、清空通知记录、边界文案）
"""
import hashlib
import hmac
import json
import os
import sqlite3
import stat
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "package" / "app"))

from maibo import VERSION  # noqa: E402
from maibo import datastats as datastats_mod  # noqa: E402
from maibo import notify as notify_mod  # noqa: E402
from maibo.config import (CONFIG_VERSION, DEFAULT_SETTINGS, Paths,  # noqa: E402
                          SettingsStore, sanitize_settings)
from maibo.engine import Monitor  # noqa: E402
from maibo.notify import (DEFAULT_NOTIFY_CONFIG, Notifier,  # noqa: E402
                          build_feishu_interactive_payload, feishu_sign,
                          sanitize_notify_config, validate_feishu_url,
                          validate_webhook_url, webhook_signature)
from maibo.schema import (SCHEMA_VERSION, ensure_notify_tables,  # noqa: E402
                          run_migrations)
import server as maibo_server  # noqa: E402

PASS = 0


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


# ---------- 本地 Webhook 接收端 ----------

class _HookHandler(BaseHTTPRequestHandler):
    requests = []
    fail_first = 0
    response_status = 200
    response_body = b'{"ok":true}'

    def log_message(self, fmt, *args):
        pass

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or "0")
        raw = self.rfile.read(length)
        cls = type(self)
        cls.requests.append({
            "path": self.path,
            "headers": {k.lower(): v for k, v in self.headers.items()},
            "body": raw,
        })
        status = 500 if len(cls.requests) <= cls.fail_first else cls.response_status
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(cls.response_body)))
        self.end_headers()
        self.wfile.write(cls.response_body)


class _HookServer:
    def __init__(self):
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), _HookHandler)
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(target=self.httpd.serve_forever,
                                       kwargs={"poll_interval": 0.02}, daemon=True)
        self.thread.start()
        self.reset()

    def reset(self, fail_first=0):
        _HookHandler.requests = []
        _HookHandler.fail_first = fail_first

    @property
    def requests(self):
        return _HookHandler.requests

    def url(self, path="/hook"):
        return "http://127.0.0.1:%d%s" % (self.port, path)

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=2)


# ---------- [1] 配置校验与旧配置升级 ----------

def test_config():
    print("[1] 通知配置默认值、校验与旧配置升级")
    check(CONFIG_VERSION == 4 and DEFAULT_SETTINGS["config_version"] == 4,
          "CONFIG_VERSION 升到 4")
    defaults = sanitize_settings({})
    check(defaults["notify"] == DEFAULT_NOTIFY_CONFIG,
          "默认设置含通知默认配置")
    n = defaults["notify"]
    check(n["min_severity"] == "severe" and n["recovered"] is True
          and n["channels"]["feishu"]["enabled"] is False
          and n["channels"]["webhook"]["enabled"] is False
          and n["channels"]["email"]["enabled"] is False
          and n["channels"]["email"]["port"] == 465
          and n["channels"]["email"]["security"] == "ssl",
          "外部渠道默认关闭；默认推送级别为故障与严重、恢复也通知")
    expect_value_error(lambda: sanitize_settings({"bogus": 1}), "未知设置项仍然拒绝")
    merged = sanitize_settings({"notify": {"min_severity": "warning",
                                            "channels": {"webhook": {"enabled": True}}}})
    check(merged["notify"]["min_severity"] == "warning"
          and merged["notify"]["channels"]["webhook"]["enabled"] is True
          and merged["notify"]["recovered"] is True
          and merged["notify"]["channels"]["email"]["port"] == 465,
          "notify 部分字段合并并保留其它默认值")
    expect_value_error(lambda: sanitize_settings({"notify": {"min_severity": "loud"}}),
                       "非法推送级别报错")
    try:
        sanitize_notify_config({"min_severity": "loud"})
    except ValueError as exc:
        check("仅故障" in str(exc) and "全部告警" in str(exc),
              "推送级别错误文案为中文枚举")
    expect_value_error(lambda: sanitize_notify_config({"recovered": "yes"}),
                       "恢复开关必须布尔值")
    expect_value_error(lambda: sanitize_notify_config({"channels": {"sms": {"enabled": True}}}),
                       "未知渠道被拒绝")
    expect_value_error(lambda: sanitize_notify_config({"channels": {"feishu": {"enabled": True, "host": "x"}}}),
                       "渠道未知字段被拒绝")
    expect_value_error(lambda: sanitize_notify_config({"channels": {"email": {"port": 0}}}),
                       "端口下限校验")
    expect_value_error(lambda: sanitize_notify_config({"channels": {"email": {"port": 70000}}}),
                       "端口上限校验")
    expect_value_error(lambda: sanitize_notify_config({"channels": {"email": {"port": True}}}),
                       "端口不接受布尔值")
    expect_value_error(lambda: sanitize_notify_config({"channels": {"email": {"security": "none"}}}),
                       "加密方式白名单")
    expect_value_error(lambda: sanitize_notify_config({"channels": {"email": {"host": "bad host/x"}}}),
                       "邮件服务器地址拒绝空格与斜杠")
    expect_value_error(lambda: sanitize_notify_config({"channels": {"email": {"sender": "nope"}}}),
                       "发件人格式校验")
    expect_value_error(lambda: sanitize_notify_config(
        {"channels": {"email": {"recipients": ", ".join("%d@example.com" % i for i in range(11))}}}),
        "收件人最多 10 个")
    ok_mail = sanitize_notify_config({"channels": {"email": {
        "host": "smtp.example.com", "port": 587, "security": "starttls",
        "sender": "from@example.com", "recipients": "a@example.com; b@example.com"}}})
    check(ok_mail["channels"]["email"]["recipients"] == "a@example.com, b@example.com",
          "收件人支持分号并规范化为逗号分隔")

    with tempfile.TemporaryDirectory(prefix="maibo-0.3-cfg-") as tmp:
        etc = os.path.join(tmp, "etc")
        os.makedirs(etc)
        cfg_path = os.path.join(etc, "config.json")
        with open(cfg_path, "w", encoding="utf-8") as f:
            json.dump({"version": 1, "refresh_interval": 5,
                       "collect": {"sensors": True},
                       "rule_overrides": {"temp_high": {"threshold": 85}}}, f)
        store = SettingsStore(cfg_path)
        loaded = store.load()
        check(loaded.get("config_version") == 4
              and loaded.get("alert_profile") == "quiet"
              and loaded.get("refresh_interval") == 5
              and loaded.get("notify") == DEFAULT_NOTIFY_CONFIG,
              "0.2.0 旧配置升级保留原值并补齐通知默认配置")
        store.update({"notify": {"channels": {"webhook": {"enabled": True}}}})
        again = SettingsStore(cfg_path).load()
        check(again["notify"]["channels"]["webhook"]["enabled"] is True
              and again["notify"]["min_severity"] == "severe",
              "通知配置持久化到 config.json 并可重新读取")


# ---------- [2] 凭据校验、0600 与不回显 ----------

def test_secrets_and_describe():
    print("[2] 凭据校验、独立存储 0600 与不回显")
    good_feishu = "https://open.feishu.cn/open-apis/bot/v2/hook/abc-123_DEF"
    check(validate_feishu_url(good_feishu) == good_feishu, "接受飞书官方 Webhook 地址")
    check(validate_feishu_url("https://open.larksuite.com/open-apis/bot/v2/hook/xyz")
          == "https://open.larksuite.com/open-apis/bot/v2/hook/xyz",
          "接受 Lark 国际版 Webhook 地址")
    for bad in ("http://open.feishu.cn/open-apis/bot/v2/hook/abc",
                "https://open.feishu.cn.evil.com/open-apis/bot/v2/hook/abc",
                "https://evil.com/open-apis/bot/v2/hook/abc",
                "https://open.feishu.cn/other/path/abc",
                "https://open.feishu.cn/open-apis/bot/v2/hook/",
                "https://open.feishu.cn/open-apis/bot/v2/hook/abc?x=1",
                "https://user:pass@open.feishu.cn/open-apis/bot/v2/hook/abc",
                "https://open.feishu.cn:8443/open-apis/bot/v2/hook/abc",
                "not a url"):
        expect_value_error(lambda b=bad: validate_feishu_url(b),
                           "拒绝不合格的飞书地址：%s" % bad[:42])
    good_hook = "https://example.com/notify?token=abc"
    check(validate_webhook_url(good_hook) == good_hook, "接受通用 Webhook 地址（含查询参数）")
    check(validate_webhook_url("http://127.0.0.1:8080/hook") == "http://127.0.0.1:8080/hook",
          "通用 Webhook 支持 http 与本地地址")
    for bad in ("ftp://example.com/hook", "javascript:alert(1)", "https:///hook",
                "https://user:pass@example.com/hook", "example.com/hook"):
        expect_value_error(lambda b=bad: validate_webhook_url(b),
                           "拒绝不合格的 Webhook 地址：%s" % bad[:36])

    with tempfile.TemporaryDirectory(prefix="maibo-0.3-sec-") as tmp:
        paths = make_paths(tmp)
        store = SettingsStore(paths.settings_path)
        notifier = Notifier(paths, store)
        try:
            desc0 = notifier.describe()
            check("admin" not in desc0,
                  "describe 只返回服务端字段（admin 由接口补充）")
            check(desc0["channels"]["webhook"]["configured"] is False
                  and desc0["channels"]["webhook"]["enabled"] is False,
                  "初始渠道未配置且关闭")
            check([o["label"] for o in desc0["severity_options"]]
                  == ["仅故障", "故障与严重", "全部告警"],
                  "推送级别选项带中文标签")

            url = "http://127.0.0.1:9/hook-SECRET-TOKEN"
            desc = notifier.save({
                "config": {"channels": {"webhook": {"enabled": True}}},
                "secrets": {"webhook": {"url": url, "secret": "SIG-SECRET-999"}},
            })
            raw_desc = json.dumps(desc, ensure_ascii=False)
            check(desc["channels"]["webhook"]["enabled"] is True
                  and desc["channels"]["webhook"]["configured"] is True
                  and desc["channels"]["webhook"]["url_set"] is True
                  and desc["channels"]["webhook"]["secret_set"] is True,
                  "保存后 describe 返回启用 / 已配置 / 标志位")
            check("SECRET-TOKEN" not in raw_desc and "SIG-SECRET-999" not in raw_desc
                  and "127.0.0.1" not in raw_desc,
                  "describe 不回显 Webhook 地址与签名密钥")
            secrets_path = Path(paths.notify_secrets_path)
            check(secrets_path.is_file()
                  and stat.S_IMODE(os.stat(secrets_path).st_mode) == 0o600,
                  "凭据文件独立保存且权限 0600")
            sec_data = json.loads(secrets_path.read_text(encoding="utf-8"))
            check(sec_data["webhook"]["url"] == url
                  and sec_data["webhook"]["secret"] == "SIG-SECRET-999",
                  "凭据内容写入独立文件")
            cfg_text = Path(paths.settings_path).read_text(encoding="utf-8")
            check("SECRET-TOKEN" not in cfg_text and "SIG-SECRET-999" not in cfg_text,
                  "config.json 不包含任何凭据")

            # 留空字段保持不变
            desc2 = notifier.save({"config": {"min_severity": "critical"},
                                   "secrets": {"webhook": {"url": "", "secret": ""}}})
            check(desc2["channels"]["webhook"]["configured"] is True
                  and desc2["channels"]["webhook"]["url_set"] is True
                  and desc2["channels"]["webhook"]["secret_set"] is True
                  and desc2["min_severity"] == "critical"
                  and desc2["channels"]["webhook"]["enabled"] is True,
                  "空凭据字段表示保持不变，其它配置照常更新")

            # 开启渠道必须已配置
            expect_value_error(lambda: notifier.save({
                "config": {"channels": {"feishu": {"enabled": True}}}}),
                "缺少飞书地址时禁止开启渠道")
            expect_value_error(lambda: notifier.save({
                "config": {"channels": {"email": {"enabled": True}}}}),
                "缺少邮件服务器 / 发件人 / 收件人时禁止开启渠道")
            expect_value_error(lambda: notifier.save({
                "secrets": {"feishu": {"webhook_url": "https://evil.com/open-apis/bot/v2/hook/x"}}}),
                "非法飞书地址被拒绝")
            try:
                notifier.save({"secrets": {"feishu": {"webhook_url": "https://evil.com/secret-token-xyz"}}})
            except ValueError as exc:
                check("secret-token-xyz" not in str(exc),
                      "校验错误不回显提交的地址内容")
            expect_value_error(lambda: notifier.save({
                "secrets": {"email": {"username": "only-user"}}}),
                "邮箱账号与密码必须同时填写")

            # 邮件配置 + 凭据
            desc3 = notifier.save({
                "config": {"channels": {"email": {
                    "enabled": True, "host": "smtp.example.com", "port": 465,
                    "security": "ssl", "sender": "from@example.com",
                    "recipients": "to@example.com"}}},
                "secrets": {"email": {"username": "mailer-user", "password": "mailer-pass"}},
            })
            raw3 = json.dumps(desc3, ensure_ascii=False)
            check(desc3["channels"]["email"]["configured"] is True
                  and desc3["channels"]["email"]["auth_set"] is True
                  and "mailer-user" not in raw3 and "mailer-pass" not in raw3,
                  "邮件凭据不回显，只返回 auth_set")

            # 清除凭据 → 自动关闭渠道
            desc4 = notifier.save({"clear_secrets": ["webhook"]})
            check(desc4["channels"]["webhook"]["enabled"] is False
                  and desc4["channels"]["webhook"]["configured"] is False
                  and desc4["channels"]["webhook"]["url_set"] is False,
                  "清除 Webhook 凭据后自动关闭渠道")
            sec_data2 = json.loads(secrets_path.read_text(encoding="utf-8"))
            check(sec_data2["webhook"]["url"] == "" and sec_data2["webhook"]["secret"] == "",
                  "清除后凭据文件不再含该渠道地址与密钥")
            desc5 = notifier.save({"clear_secrets": ["email"]})
            check(desc5["channels"]["email"]["enabled"] is False
                  and desc5["channels"]["email"]["auth_set"] is False,
                  "清除邮箱账号密码后自动关闭邮件渠道")
            expect_value_error(lambda: notifier.save({"clear_secrets": ["sms"]}),
                               "未知清理渠道报错")
            expect_value_error(lambda: notifier.save({"bogus": 1}), "未知顶层字段报错")
            check(notifier.describe()["channels"]["webhook"]["enabled"] is False,
                  "清除后仍未重新开启")
        finally:
            notifier.close()


# ---------- [3] 签名与消息构造 ----------

def test_sign_and_message():
    print("[3] 飞书签名、Webhook 签名与消息构造")
    check(feishu_sign("abc", "1234567890") == "6XXqZsKHG1Sjy93bjHXKzd2K8sZZbrVx2dYEKuUCftg=",
          "飞书签名向量与官方算法一致（{timestamp}\\n{secret} 空消息 HMAC-SHA256）")
    expected = hmac.new("1700000000\nmy-secret".encode("utf-8"),
                        digestmod=hashlib.sha256).digest()
    import base64
    check(feishu_sign("my-secret", "1700000000") == base64.b64encode(expected).decode("ascii"),
          "飞书签名使用 timestamp + 换行 + secret 作为 HMAC 密钥")
    card = {"header": {"title": {"content": "脉搏 Maibo · 测试消息"}}, "elements": []}
    p_plain = build_feishu_interactive_payload(card, secret="", now=1700000000)
    check(p_plain["msg_type"] == "interactive" and p_plain["card"] == card
          and "timestamp" not in p_plain and "sign" not in p_plain,
          "未设密钥时飞书 payload 不带 timestamp / sign")
    p_sign = build_feishu_interactive_payload(card, secret="my-secret", now=1700000000)
    check(p_sign["timestamp"] == "1700000000"
          and p_sign["sign"] == feishu_sign("my-secret", "1700000000"),
          "设密钥时飞书 payload 带 timestamp 与 sign")
    body = b'{"a":1}'
    sig = webhook_signature("hook-secret", body)
    check(sig == "sha256=" + hmac.new(b"hook-secret", body, hashlib.sha256).hexdigest(),
          "通用 Webhook 签名为 sha256=<hmac hex>")

    m_trigger = notify_mod._build_message({
        "event_id": 5, "action": "alert_trigger", "severity": "critical",
        "title": "温度超过 90°C", "subject": "CPU 封装", "detail": "当前 93°C",
        "created_at": 1700000000,
    }, 1700000005)
    check("告警触发" in m_trigger["text"] and "温度超过 90°C" in m_trigger["text"]
          and "对象：CPU 封装" in m_trigger["text"] and "严重程度：故障" in m_trigger["text"]
          and "当前 93°C" in m_trigger["text"],
          "触发消息包含动作、标题、对象、严重程度与详情")
    check(m_trigger["subject"] == "[脉搏] 告警触发 · 温度超过 90°C"
          and m_trigger["payload"]["event"] == "alert_trigger"
          and m_trigger["payload"]["source"] == "maibo"
          and m_trigger["payload"]["version"] == VERSION
          and m_trigger["payload"]["event_id"] == 5
          and m_trigger["payload"]["sent_at"] == 1700000005,
          "消息主题与 Webhook JSON 字段完整")
    m_esc = notify_mod._build_message({
        "action": "alert_escalate", "severity": "critical",
        "title": "硬盘温度过高（升级为故障）", "subject": "sda", "detail": "d",
        "created_at": 1700000000,
    }, 1700000001)
    check("告警升级" in m_esc["text"], "升级消息带升级动作")
    m_rec = notify_mod._build_message({
        "action": "alert_recover", "severity": "severe",
        "title": "温度超过 90°C 已恢复", "subject": "CPU 封装", "detail": "",
        "created_at": 1700000000,
    }, 1700000002)
    check("告警恢复" in m_rec["text"] and "已恢复" in m_rec["subject"],
          "恢复消息带恢复动作")


# ---------- [4] 通用 Webhook 发送、去重、过滤与重试 ----------

def _setup_notifier(tmp, server=None, enable_webhook=True, secret="hook-secret-123"):
    paths = make_paths(tmp)
    store = SettingsStore(paths.settings_path)
    notifier = Notifier(paths, store)
    if enable_webhook and server is not None:
        notifier.save({
            "config": {"min_severity": "severe", "recovered": True,
                       "channels": {"webhook": {"enabled": True}}},
            "secrets": {"webhook": {"url": server.url(), "secret": secret}},
        })
    return paths, store, notifier


def test_webhook_and_retry():
    print("[4] 通用 Webhook 发送、去重、级别过滤与失败重试")
    server = _HookServer()
    with tempfile.TemporaryDirectory(prefix="maibo-0.3-hook-") as tmp:
        paths, store, notifier = _setup_notifier(tmp, server)
        try:
            base = int(time.time()) + 1000
            payload = {
                "id": 7, "rule": "temp_high", "title": "温度超过 90°C",
                "subject": "CPU 封装", "severity": "severe",
                "started_at": base, "detail": "CPU 封装 当前 93.0°C",
                "record_only": False,
            }
            job_id = notifier.submit("alert_trigger", payload)
            check(bool(job_id), "告警触发写入待发送任务")
            check(notifier.submit("alert_trigger", payload) is None,
                  "同一事件动作严重程度去重，不重复入队")
            check(notifier.describe()["pending_jobs"] == 1, "describe 显示待发送任务数")
            check(len(server.requests) == 0, "提交任务不阻塞采样、不立即发送")
            n = notifier.process_pending(now=base + 1)
            check(n == 1 and len(server.requests) == 1, "后台处理发送一次 Webhook")
            req = server.requests[0]
            body = json.loads(req["body"].decode("utf-8"))
            check(req["path"] == "/hook" and req["headers"].get("content-type", "").startswith("application/json"),
                  "Webhook POST 到配置路径且 Content-Type 为 JSON")
            check(body["source"] == "maibo" and body["event"] == "alert_trigger"
                  and body["event_id"] == 7 and body["severity"] == "severe"
                  and body["title"] == "温度超过 90°C" and body["subject"] == "CPU 封装"
                  and "告警触发" in body["text"],
                  "Webhook 请求体包含来源 / 事件 / 严重程度 / 标题 / 对象 / 正文")
            want_sig = "sha256=" + hmac.new(b"hook-secret-123", req["body"], hashlib.sha256).hexdigest()
            check(req["headers"].get("x-maibo-signature") == want_sig,
                  "设置了签名密钥时带正确的 X-Maibo-Signature")
            check(req["headers"].get("x-maibo-event") == "alert_trigger",
                  "请求带 X-Maibo-Event 事件类型")
            check("hook-secret-123" not in json.dumps(req["headers"]) and
                  "hook-secret-123" not in req["body"].decode("utf-8"),
                  "签名密钥不随请求发送（只出现在签名里）")
            logs = notifier.log_rows(10)
            check(logs["total"] == 1 and logs["items"][0]["ok"] is True
                  and logs["items"][0]["channel"] == "webhook"
                  and logs["items"][0]["channel_label"] == "通用 Webhook"
                  and logs["items"][0]["action_label"] == "告警触发"
                  and logs["items"][0]["severity_label"] == "严重",
                  "发送成功写入通知记录并带中文标签")
            check(notifier.describe()["pending_jobs"] == 0, "发送成功后不再待发送")

            # 级别过滤：默认最低 severe，warning 不推送
            warn_payload = dict(payload, id=8, severity="warning", title="CPU 占用高")
            check(notifier.submit("alert_trigger", warn_payload) is None,
                  "低于最小严重程度（warning）不推送")
            notifier.save({"config": {"min_severity": "warning"}})
            check(bool(notifier.submit("alert_trigger", warn_payload)),
                  "调低推送级别后 warning 也会推送")
            notifier.process_pending(now=base + 2)
            check(len(server.requests) == 2, "warning 级别任务发送成功")
            notifier.save({"config": {"min_severity": "critical"}})
            sev_payload = dict(payload, id=9, severity="severe", title="温度超过")
            check(notifier.submit("alert_trigger", sev_payload) is None,
                  "调高到仅故障后 severe 不推送")
            notifier.save({"config": {"min_severity": "severe"}})

            # 仅记录 / 恢复开关
            rec_payload = dict(payload, id=10, title="温度超过 90°C 已恢复")
            rec_payload["severity"] = "severe"
            notifier.save({"config": {"recovered": False}})
            check(notifier.submit("alert_recover", rec_payload) is None,
                  "关闭恢复通知后恢复事件不推送")
            notifier.save({"config": {"recovered": True}})
            rec_id = notifier.submit("alert_recover", rec_payload)
            check(bool(rec_id), "开启恢复通知后恢复事件入队")
            notifier.process_pending(now=base + 3)
            rec_body = json.loads(server.requests[-1]["body"].decode("utf-8"))
            check(rec_body["event"] == "alert_recover" and "已恢复" in rec_body["title"],
                  "恢复通知以 alert_recover 发送")
            check(notifier.submit("alert_trigger", dict(payload, id=11, record_only=True)) is None,
                  "仅记录模式的告警不推送")
            check(notifier.submit("reboot", payload) is None, "非告警动作不入队")

            # 发送记录保留上限 1000 条
            with notifier._lock:
                with notifier._conn:
                    notifier._conn.executemany(
                        "INSERT INTO notify_log(ts, kind, channel, ok, title) VALUES (?,?,?,?,?)",
                        [(base + i, "alert", "webhook", 1, "x") for i in range(1005)])
            notifier._prune_locked(base + 2000)
            count_log = notifier.log_rows(1)["total"]
            check(count_log == 1000, "发送记录最多保留 1000 条")
            notifier.clear_all()
            check(notifier.log_rows(1)["total"] == 0 and notifier.describe()["total_jobs"] == 0,
                  "清空通知记录同时清空任务与记录")

            # 失败重试：连续 3 次失败后标记 failed
            server.reset(fail_first=10)
            fail_payload = dict(payload, id=20, title="磁盘温度过高")
            fail_payload["severity"] = "critical"
            t0 = base + 10000
            check(bool(notifier.submit("alert_trigger", fail_payload)), "失败场景任务入队")
            notifier.process_pending(now=t0)
            check(len(server.requests) == 1, "第一次尝试发送")
            lg = notifier.log_rows(5)
            check(lg["items"][0]["ok"] is False
                  and "HTTP 500" in (lg["items"][0]["error"] or "")
                  and "127.0.0.1" not in (lg["items"][0]["error"] or "")
                  and "hook-secret-123" not in (lg["items"][0]["error"] or ""),
                  "失败记录错误摘要且不含地址与密钥")
            with notifier._lock:
                row = notifier._conn.execute(
                    "SELECT status, attempts, next_attempt_at FROM notify_jobs WHERE event_id=20"
                ).fetchone()
            check(row["status"] == "pending" and row["attempts"] == 1
                  and row["next_attempt_at"] == t0 + 60,
                  "首次失败后按 60 秒退避重试")
            notifier.process_pending(now=t0 + 30)
            check(len(server.requests) == 1, "退避时间未到不重试")
            notifier.process_pending(now=t0 + 61)
            check(len(server.requests) == 2, "60 秒后第二次尝试")
            with notifier._lock:
                row2 = notifier._conn.execute(
                    "SELECT status, attempts, next_attempt_at FROM notify_jobs WHERE event_id=20"
                ).fetchone()
            check(row2["status"] == "pending" and row2["attempts"] == 2
                  and row2["next_attempt_at"] == t0 + 61 + 300,
                  "第二次失败后退避 5 分钟")
            notifier.process_pending(now=t0 + 400)
            check(len(server.requests) == 3, "5 分钟后第三次尝试")
            with notifier._lock:
                row3 = notifier._conn.execute(
                    "SELECT status, attempts FROM notify_jobs WHERE event_id=20"
                ).fetchone()
            check(row3["status"] == "failed" and row3["attempts"] == 3,
                  "第三次失败后标记 failed，不再重试")
            notifier.process_pending(now=t0 + 5000)
            check(len(server.requests) == 3, "failed 后不继续发送")

            # 失败一次后成功：记录两次尝试
            server.reset(fail_first=1)
            ok_payload = dict(payload, id=21, title="内存不足")
            ok_payload["severity"] = "critical"
            t1 = base + 20000
            notifier.submit("alert_trigger", ok_payload)
            notifier.process_pending(now=t1)
            notifier.process_pending(now=t1 + 61)
            check(len(server.requests) == 2, "失败后重试成功共发送两次")
            with notifier._lock:
                row4 = notifier._conn.execute(
                    "SELECT status, attempts, delivered FROM notify_jobs WHERE event_id=21"
                ).fetchone()
            check(row4["status"] == "sent" and row4["attempts"] == 2
                  and json.loads(row4["delivered"]) == ["webhook"],
                  "重试成功后状态 sent 且记录已送达渠道")
            last_logs = notifier.log_rows(5)["items"]
            check(last_logs[0]["ok"] is True and last_logs[1]["ok"] is False,
                  "重试成功保留失败与成功两条记录")

            # 多渠部分失败：只重试失败渠道
            saved_senders = dict(notify_mod._SENDERS)
            email_calls = {"n": 0}

            def fake_email(ch_cfg, ch_secrets, message, now=None):
                email_calls["n"] += 1
                if email_calls["n"] == 1:
                    raise notify_mod.NotifyError("邮件发送失败")

            try:
                notify_mod._SENDERS["email"] = fake_email
                server.reset(fail_first=0)
                notifier.save({
                    "config": {"min_severity": "severe", "recovered": True,
                               "channels": {"email": {
                                   "enabled": True, "host": "smtp.example.com",
                                   "port": 465, "security": "ssl",
                                   "sender": "from@example.com",
                                   "recipients": "to@example.com"},
                                   "webhook": {"enabled": True}}},
                })
                p_multi = dict(payload, id=22, severity="critical", title="阵列降级")
                t2 = base + 30000
                notifier.submit("alert_trigger", p_multi)
                before = len(server.requests)
                notifier.process_pending(now=t2)
                check(len(server.requests) == before + 1 and email_calls["n"] == 1,
                      "多渠道同时尝试发送")
                with notifier._lock:
                    mrow = notifier._conn.execute(
                        "SELECT status, delivered FROM notify_jobs WHERE event_id=22"
                    ).fetchone()
                check(mrow["status"] == "pending" and json.loads(mrow["delivered"]) == ["webhook"],
                      "部分失败：成功渠道记录为已送达，任务保持待重试")
                notifier.process_pending(now=t2 + 61)
                check(len(server.requests) == before + 1 and email_calls["n"] == 2,
                      "重试只发送失败渠道，不重复推送成功渠道")
                with notifier._lock:
                    mrow2 = notifier._conn.execute(
                        "SELECT status FROM notify_jobs WHERE event_id=22").fetchone()
                check(mrow2["status"] == "sent", "失败渠道重试成功后任务完成")
            finally:
                notify_mod._SENDERS.clear()
                notify_mod._SENDERS.update(saved_senders)

            # 关闭渠道后任务被跳过
            notifier.save({"config": {"channels": {"webhook": {"enabled": False},
                                                    "email": {"enabled": False}}}})
            check(notifier.submit("alert_trigger", dict(payload, id=23)) is None,
                  "没有已开启渠道时不入队")
        finally:
            notifier.close()
    server.close()


# ---------- [5] 邮件 SMTP（mock）与飞书响应校验（mock） ----------

class _FakeResp:
    def __init__(self, body, status=200):
        self._body = body if isinstance(body, bytes) else body.encode("utf-8")
        self.status = status

    def read(self, n=-1):
        return self._body if n is None or n < 0 else self._body[:n]

    def getcode(self):
        return self.status

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


def _patch_urlopen(fake):
    original = notify_mod.urllib.request.urlopen
    notify_mod.urllib.request.urlopen = fake
    return original


def test_email_and_feishu():
    print("[5] 邮件 SMTP（mock）与飞书机器人响应校验（mock）")
    with tempfile.TemporaryDirectory(prefix="maibo-0.3-mail-") as tmp:
        paths = make_paths(tmp)
        store = SettingsStore(paths.settings_path)
        notifier = Notifier(paths, store)
        try:
            calls = {}

            class FakeSMTPSSL:
                def __init__(self, host, port, timeout=None, context=None):
                    calls["host"] = host
                    calls["port"] = port
                    calls["timeout"] = timeout
                    calls["context"] = context
                    calls["ssl"] = True
                    calls["order"] = ["connect"]

                def starttls(self, context=None):
                    calls["order"].append("starttls")

                def login(self, user, password):
                    calls["login"] = (user, password)
                    calls["order"].append("login")

                def send_message(self, msg, from_addr=None, to_addrs=None):
                    calls["from"] = from_addr
                    calls["to"] = to_addrs
                    calls["msg"] = msg
                    calls["order"].append("send")

                def quit(self):
                    calls["order"].append("quit")

                def close(self):
                    pass

            class FakeSMTP:
                def __init__(self, host, port, timeout=None):
                    calls["host"] = host
                    calls["port"] = port
                    calls["timeout"] = timeout
                    calls["ssl"] = False
                    calls["order"] = ["connect"]

                def starttls(self, context=None):
                    calls["context"] = context
                    calls["order"].append("starttls")

                def login(self, user, password):
                    calls["login"] = (user, password)
                    calls["order"].append("login")

                def send_message(self, msg, from_addr=None, to_addrs=None):
                    calls["from"] = from_addr
                    calls["to"] = to_addrs
                    calls["msg"] = msg
                    calls["order"].append("send")

                def quit(self):
                    calls["order"].append("quit")

                def close(self):
                    pass

            orig_ssl = notify_mod.smtplib.SMTP_SSL
            orig_smtp = notify_mod.smtplib.SMTP
            notify_mod.smtplib.SMTP_SSL = FakeSMTPSSL
            notify_mod.smtplib.SMTP = FakeSMTP
            try:
                notifier.save({
                    "config": {"channels": {"email": {
                        "enabled": True, "host": "smtp.example.com", "port": 465,
                        "security": "ssl", "sender": "from@example.com",
                        "recipients": "a@example.com, b@example.com"}}},
                    "secrets": {"email": {"username": "mailer", "password": "mail-pass-777"}},
                })
                res = notifier.test("email")
                check(res["ok"] is True and res["channel"] == "email",
                      "邮件测试发送成功")
                check(calls.get("ssl") is True and calls.get("host") == "smtp.example.com"
                      and calls.get("port") == 465 and calls.get("context") is not None,
                      "SSL 模式使用 SMTP_SSL 与 TLS 上下文")
                check(calls.get("login") == ("mailer", "mail-pass-777")
                      and calls.get("from") == "from@example.com"
                      and calls.get("to") == ["a@example.com", "b@example.com"],
                      "SMTP 登录并按发件人 / 收件人列表发送")
                msg = calls.get("msg")
                plain = msg.get_body(preferencelist=("plain",)) if msg is not None else None
                body_text = plain.get_content() if plain is not None else ""
                check(msg is not None and "[脉搏] 测试通知" in msg["Subject"]
                      and "测试通知" in body_text
                      and "a@example.com" in msg["To"] and "b@example.com" in msg["To"],
                      "测试邮件主题、正文与收件人正确")
                logs = notifier.log_rows(5)["items"]
                check(logs[0]["kind"] == "test" and logs[0]["ok"] is True
                      and logs[0]["channel"] == "email"
                      and logs[0]["severity_label"] == "测试",
                      "测试发送写入通知记录（kind=test）")
                raw_desc = json.dumps(notifier.describe(), ensure_ascii=False)
                check("mailer" not in raw_desc and "mail-pass-777" not in raw_desc,
                      "邮件凭据不出现在 describe")
                raw_log = json.dumps(notifier.log_rows(5), ensure_ascii=False)
                check("mail-pass-777" not in raw_log, "密码不写入发送记录")

                # STARTTLS
                calls.clear()
                notifier.save({
                    "config": {"channels": {"email": {
                        "port": 587, "security": "starttls"}}},
                })
                res2 = notifier.test("email")
                check(res2["ok"] is True and calls.get("ssl") is False
                      and calls.get("port") == 587
                      and calls.get("order")[:3] == ["connect", "starttls", "login"],
                      "STARTTLS 模式先 starttls 再登录发送")
                raw_log_2 = json.dumps(notifier.log_rows(10), ensure_ascii=False)
                check("mailer" not in raw_log_2 and "mail-pass-777" not in raw_log_2
                      and "from@example.com" not in raw_log_2,
                      "STARTTLS 发送记录不含账号 / 密码 / 发件人字段")

                # 认证失败
                class FakeAuthFail(FakeSMTPSSL):
                    def login(self, user, password):
                        raise notify_mod.smtplib.SMTPAuthenticationError(535, b"bad credentials")

                notify_mod.smtplib.SMTP_SSL = FakeAuthFail
                notifier.save({"config": {"channels": {"email": {"security": "ssl", "port": 465}}}})
                res3 = notifier.test("email")
                check(res3["ok"] is False and res3["error"] == "邮件认证失败",
                      "SMTP 认证失败返回中文错误摘要")
                raw_log2 = json.dumps(notifier.log_rows(10), ensure_ascii=False)
                check("mail-pass-777" not in raw_log2 and "mailer" not in raw_log2,
                      "认证失败记录不泄露账号密码")
                notify_mod.smtplib.SMTP_SSL = FakeSMTPSSL

                # 无账号密码的中继
                calls.clear()
                notifier.save({"clear_secrets": ["email"]})
                notifier.save({
                    "config": {"channels": {"email": {"enabled": True, "host": "smtp.example.com",
                                                       "port": 465, "security": "ssl"}}},
                })
                res4 = notifier.test("email")
                check(res4["ok"] is True and "login" not in calls,
                      "未配置账号密码时跳过 SMTP 登录（支持不认证中继）")

                # 未配置渠道测试返回错误
                res5 = notifier.test("feishu")
                check(res5["ok"] is False and "飞书" in (res5["error"] or "")
                      and "一键授权" in (res5["error"] or ""),
                      "未配置的渠道测试发送返回中文提示（飞书提示一键授权或 Webhook）")
                expect_value_error(lambda: notifier.test("sms"), "未知测试渠道报错")
            finally:
                notify_mod.smtplib.SMTP_SSL = orig_ssl
                notify_mod.smtplib.SMTP = orig_smtp

            # 飞书：mock urlopen
            captured = {}

            def fake_urlopen(req, timeout=None):
                captured["url"] = req.full_url
                captured["data"] = req.data
                captured["headers"] = {k.lower(): v for k, v in req.header_items()}
                captured["timeout"] = timeout
                return _FakeResp(captured.get("body", '{"code":0,"msg":"success"}'))

            orig = _patch_urlopen(lambda req, timeout=None: fake_urlopen(req, timeout))
            try:
                feishu_url = "https://open.feishu.cn/open-apis/bot/v2/hook/feishu-token-abc"
                notifier.save({
                    "config": {"channels": {"feishu": {"enabled": True}}},
                    "secrets": {"feishu": {"webhook_url": feishu_url, "secret": "feishu-sign-secret"}},
                })
                res_f = notifier.test("feishu")
                check(res_f["ok"] is True, "飞书测试发送（code=0）成功")
                check(captured["url"] == feishu_url and captured["timeout"] == 8,
                      "请求发往配置的飞书 Webhook 地址")
                sent = json.loads(captured["data"].decode("utf-8"))
                card_text = json.dumps(sent.get("card") or {}, ensure_ascii=False)
                check(sent["msg_type"] == "interactive" and "脉搏 Maibo" in card_text
                      and "测试通知" in card_text
                      and sent["timestamp"] and sent["sign"] == feishu_sign("feishu-sign-secret", sent["timestamp"]),
                      "飞书请求带交互卡片消息与 timestamp/sign")
                check("application/json" in captured["headers"].get("content-type", "")
                      and "Maibo/" in captured["headers"].get("user-agent", ""),
                      "飞书请求头包含 Content-Type 与 User-Agent")
                check("feishu-sign-secret" not in captured["data"].decode("utf-8")
                      and "feishu-token-abc" not in json.dumps(notifier.describe()),
                      "飞书密钥不出现在消息体或 describe 中")

                # 飞书返回业务错误
                captured["body"] = '{"code":19021,"msg":"sign match fail"}'
                res_f2 = notifier.test("feishu")
                check(res_f2["ok"] is False and "19021" in (res_f2["error"] or "")
                      and "feishu-sign-secret" not in (res_f2["error"] or "")
                      and "feishu-token-abc" not in (res_f2["error"] or ""),
                      "飞书非 0 code 视为失败且错误摘要不含地址密钥")
                # 旧版 StatusCode 字段
                captured["body"] = '{"StatusCode":0,"StatusMessage":"success"}'
                res_f3 = notifier.test("feishu")
                check(res_f3["ok"] is True, "兼容旧版 StatusCode=0 响应")
                captured["body"] = '{"StatusCode":19024,"StatusMessage":"Key Words Not Found"}'
                res_f4 = notifier.test("feishu")
                check(res_f4["ok"] is False and "19024" in (res_f4["error"] or ""),
                      "旧版 StatusCode 非 0 视为失败")
                # 非 JSON 响应
                captured["body"] = 'not-json'
                res_f5 = notifier.test("feishu")
                check(res_f5["ok"] is False and "无法识别" in (res_f5["error"] or ""),
                      "飞书返回非 JSON 时按无法识别处理")
                # 无密钥时 payload 不带 timestamp / sign
                notifier.save({"clear_secrets": ["feishu"]})
                notifier.save({
                    "config": {"channels": {"feishu": {"enabled": True}}},
                    "secrets": {"feishu": {"webhook_url": feishu_url}},
                })
                captured["body"] = '{"code":0}'
                notifier.test("feishu")
                sent2 = json.loads(captured["data"].decode("utf-8"))
                check("timestamp" not in sent2 and "sign" not in sent2,
                      "飞书未设签名密钥时不发送 timestamp/sign")
            finally:
                notify_mod.urllib.request.urlopen = orig
        finally:
            notifier.close()


# ---------- [6] HTTP 路由与权限 ----------

class _FakeMon:
    def __init__(self):
        self.calls = []

    def notify_describe(self):
        return {"min_severity": "severe", "recovered": True,
                "channels": {"feishu": {"enabled": False, "configured": False},
                             "email": {"enabled": False, "configured": False},
                             "webhook": {"enabled": False, "configured": False}},
                "severity_options": [{"key": "severe", "label": "故障与严重"}],
                "labels": {"channels": {"feishu": "飞书机器人", "email": "邮件",
                                        "webhook": "通用 Webhook"}}}

    def notify_save(self, data):
        self.calls.append(("save", data))
        if data.get("config", {}).get("min_severity") == "bad":
            raise ValueError("推送级别只能是 仅故障 / 故障与严重 / 全部告警")
        return self.notify_describe()

    def notify_test(self, channel):
        self.calls.append(("test", channel))
        if channel == "webhook" and "fail" in str(self.calls[-1]):
            return {"ok": False, "channel": channel, "error": "发送失败"}
        return {"ok": True, "channel": channel, "error": None}

    def notify_log(self, limit=100, offset=0, channel=None, result=None):
        self.calls.append(("log", limit, offset, channel, result))
        return {"items": [], "total": 0, "all_total": 0, "latest": None,
                "channel": channel or "", "result": result or "",
                "offset": offset, "limit": limit, "has_more": False,
                "retention_days": 365, "max_rows": 1000}


def _http(opener, port, method, path, body=None, headers=None):
    url = "http://127.0.0.1:%d/app/com-silasspace-maibo%s" % (port, path)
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


def test_http_routes():
    print("[6] HTTP 路由与权限（/api/notify、/api/notify/log、/api/notify/test）")
    import urllib.error  # noqa: F401
    fake = _FakeMon()
    httpd = maibo_server.ThreadingDevHTTPServer(("127.0.0.1", 0), maibo_server.MaiboHandler)
    httpd.monitor = fake
    httpd.dev_mode = True
    httpd.gateway_prefix = "/app/com-silasspace-maibo"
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
        # dev 模式等同管理员
        st, body = _http(opener, port, "GET", "/api/notify")
        check(st == 200 and body.get("admin") is True and "min_severity" in body,
              "GET /api/notify（管理员）返回通知描述")
        st, body = _http(opener, port, "GET", "/api/notify/log?limit=999")
        check(st == 200 and body["max_rows"] == 1000
              and fake.calls[-1] == ("log", 200, 0, None, None),
              "GET /api/notify/log 夹紧 limit 上限 200")
        st, body = _http(opener, port, "GET",
                         "/api/notify/log?limit=20&offset=40&channel=feishu&result=fail")
        check(st == 200 and fake.calls[-1] == ("log", 20, 40, "feishu", "fail")
              and body["channel"] == "feishu" and body["result"] == "fail",
              "GET /api/notify/log 透传 channel / result 筛选与分页")
        st, body = _http(opener, port, "GET",
                         "/api/notify/log?channel=sms&result=bogus&offset=-5")
        check(st == 200 and fake.calls[-1] == ("log", 100, 0, None, None)
              and body["channel"] == "" and body["result"] == "",
              "GET /api/notify/log 非法筛选参数回退为空与 offset 夹紧 0")
        st, body = _http(opener, port, "PUT", "/api/notify", {"config": {"min_severity": "warning"}})
        check(st == 200 and body.get("admin") is True
              and fake.calls[-1][0] == "save",
              "PUT /api/notify 保存并返回最新描述")
        st, body = _http(opener, port, "PUT", "/api/notify", {"config": {"min_severity": "bad"}})
        check(st == 400 and "推送级别" in body.get("error", ""),
              "PUT /api/notify 校验失败返回 400 中文错误")
        st, body = _http(opener, port, "POST", "/api/notify/test", {"channel": "email"})
        check(st == 200 and body["ok"] is True and fake.calls[-1] == ("test", "email"),
              "POST /api/notify/test 测试发送")
        st, body = _http(opener, port, "POST", "/api/notify/test", {"channel": "sms"})
        check(st == 400, "POST /api/notify/test 未知渠道返回 400")
        st, body = _http(opener, port, "POST", "/api/data/clear", {"scope": "bogus"})
        check(st == 400 and "notify" in body.get("error", ""),
              "POST /api/data/clear 错误文案列出 notify")

        # 非 dev 模式：权限边界
        httpd.dev_mode = False
        st, body = _http(opener, port, "GET", "/api/notify", headers=user_headers)
        check(st == 200 and body == {"admin": False},
              "非管理员 GET /api/notify 只返回 admin:false")
        st, body = _http(opener, port, "GET", "/api/notify", headers=admin_headers)
        check(st == 200 and body.get("admin") is True, "管理员带身份头可读取")
        st, body = _http(opener, port, "GET", "/api/notify/log", headers=user_headers)
        check(st == 403 and "管理员" in body.get("error", ""),
              "非管理员不能查看通知发送记录")
        st, body = _http(opener, port, "GET", "/api/notify/log", headers=admin_headers)
        check(st == 200, "管理员可查看通知发送记录")
        st, body = _http(opener, port, "PUT", "/api/notify",
                         {"config": {"min_severity": "warning"}}, headers=user_headers)
        check(st == 403 and "管理员" in body.get("error", ""),
              "非管理员不能修改通知配置")
        st, body = _http(opener, port, "POST", "/api/notify/test", {"channel": "email"},
                         headers=user_headers)
        check(st == 403 and "管理员" in body.get("error", ""),
              "非管理员不能测试发送")
        st, body = _http(opener, port, "POST", "/api/notify/test", {"channel": "email"},
                         headers=admin_headers)
        check(st == 200 and body.get("ok") is True, "管理员可测试发送")
    finally:
        httpd.shutdown()
        httpd.server_close()
        th.join(timeout=2)


# ---------- [7] 告警钩子、Monitor 集成、清理与迁移 ----------

def test_monitor_schema_and_stats():
    print("[7] 告警钩子管线、Monitor 集成、清理、数据统计与 schema v3")
    server = _HookServer()
    with tempfile.TemporaryDirectory(prefix="maibo-0.3-mon-") as tmp:
        paths = make_paths(tmp)
        store = SettingsStore(paths.settings_path)
        mon = Monitor(paths, store)
        try:
            desc = mon.notify_save({
                "config": {"min_severity": "severe", "recovered": True,
                           "channels": {"webhook": {"enabled": True}}},
                "secrets": {"webhook": {"url": server.url(), "secret": "mon-secret"}},
            })
            check(desc["channels"]["webhook"]["configured"] is True
                  and desc["channels"]["webhook"]["enabled"] is True,
                  "Monitor.notify_save 保存并返回最新描述")
            saved_settings = mon.settings.load()
            check(saved_settings["notify"]["channels"]["webhook"]["enabled"] is True,
                  "通知配置写入设置存储")
            check(os.path.isfile(paths.notify_secrets_path), "凭据写入独立文件")

            # 告警钩子：非仅记录 → 系统事件 + 通知任务
            base = int(time.time()) + 1000
            payload = {"id": 101, "rule": "temp_high", "title": "温度超过 90°C",
                       "subject": "CPU 封装", "kind": "temp", "subject_id": "cpu",
                       "severity": "severe", "started_at": base,
                       "detail": "CPU 封装 当前 93.0°C", "record_only": False}
            mon._on_alert_event("alert_trigger", payload)
            check(mon.events.count() >= 1, "告警触发仍写入系统事件")
            check(mon.notify_describe()["pending_jobs"] == 1,
                  "告警钩子提交通知任务")
            mon._on_alert_event("alert_trigger", dict(payload, record_only=True))
            check(mon.notify_describe()["pending_jobs"] == 1,
                  "仅记录事件不提交通知任务")
            mon.notifier.process_pending(now=base + 1)
            check(len(server.requests) == 1, "告警钩子任务经后台处理发送 Webhook")
            body = json.loads(server.requests[0]["body"].decode("utf-8"))
            check(body["event"] == "alert_trigger" and body["event_id"] == 101
                  and body["title"] == "温度超过 90°C",
                  "通知请求与告警事件一致")
            log_data = mon.notify_log(limit=10)
            check(log_data["total"] == 1 and log_data["items"][0]["ok"] is True,
                  "Monitor.notify_log 返回发送记录")

            # apply_settings 热更新通知配置
            updated = mon.settings.update({"notify": {"min_severity": "critical"}})
            mon.apply_settings(updated)
            mon._on_alert_event("alert_trigger", dict(payload, id=102, severity="severe"))
            check(mon.notify_describe()["pending_jobs"] == 0,
                  "apply_settings 后新级别立即生效（severe 不推送）")

            # 恢复配置再测试清理
            updated2 = mon.settings.update({"notify": {"min_severity": "severe"}})
            mon.apply_settings(updated2)
            res = mon.clear_data("notify")
            check(res["scope"] == "notify" and res["log"] >= 1 and res["jobs"] >= 1
                  and res["vacuum"] is True,
                  "clear_data('notify') 清空任务与记录")
            check(mon.notify_log(10)["total"] == 0
                  and mon.notify_describe()["pending_jobs"] == 0,
                  "清理后通知记录与任务为空")
            expect_value_error(lambda: mon.clear_data("bogus"), "未知清理范围报错")
            try:
                mon.clear_data("bogus")
            except ValueError as exc:
                check("notify" in str(exc), "清理范围错误文案包含 notify")

            # data_stats 包含通知分组与表
            stats = datastats_mod.build_data_stats(paths.db_path, paths.log_path)
            group_keys = [g["key"] for g in stats["groups"]]
            check("notify" in group_keys, "数据占用统计包含通知发送分组")
            ng = next(g for g in stats["groups"] if g["key"] == "notify")
            check(ng["label"] == "通知发送" and {t["key"] for t in ng["tables"]}
                  == {"notify_log", "notify_jobs"},
                  "通知分组包含发送记录与任务表")
            nl = next(t for t in ng["tables"] if t["key"] == "notify_log")
            check(nl["clear"] == "notify" and "1000" in nl["retention"]
                  and "1 年" in nl["retention"],
                  "通知发送记录登记清理范围与保留策略")
            nj = next(t for t in ng["tables"] if t["key"] == "notify_jobs")
            check(nj["clear"] == "notify" and "30 天" in nj["retention"],
                  "通知任务登记清理范围与 30 天保留")

            # 事件表清理与通知记录互不影响
            mon._on_alert_event("alert_trigger", dict(payload, id=103))
            mon._on_alert_event("alert_recover", dict(payload, id=103, title="温度超过 90°C 已恢复"))
            before_events = mon.events.count()
            mon.notifier.process_pending(now=base + 5)
            mon.clear_data("alerts")
            check(mon.events.count() < before_events,
                  "清空告警记录仍会清理告警来源系统事件")
            check(mon.notify_describe()["total_jobs"] >= 1,
                  "清空告警记录不影响通知任务与记录")
        finally:
            mon.stop()

    # schema 迁移：旧库 v2 → v3
    with tempfile.TemporaryDirectory(prefix="maibo-0.3-schema-") as tmp:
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
            conn.execute("PRAGMA user_version = 2")
            conn.commit()
            check(SCHEMA_VERSION == 4, "SCHEMA_VERSION 升到 4")
            ver = run_migrations(conn)
            check(ver == 4, "旧库从 v2 迁移到 v4")
            names = {r[0] for r in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table'")}
            check("notify_jobs" in names and "notify_log" in names,
                  "迁移 v3 创建通知任务与发送记录表")
            cols = {r[1] for r in conn.execute("PRAGMA table_info(notify_jobs)")}
            check({"job_key", "delivered", "attempts", "next_attempt_at",
                   "last_error", "completed_at"} <= cols,
                  "notify_jobs 包含去重键 / 已送达渠道 / 重试与完成字段")
            check(run_migrations(conn) == 4, "重复迁移幂等返回 4")
            ensure_notify_tables(conn)
            check(True, "ensure_notify_tables 可重复调用")
        finally:
            conn.close()
        # 通知模块打开的旧库也能自动补齐表
        conn = sqlite3.connect(db)
        try:
            conn.execute("PRAGMA user_version = 2")
            conn.commit()
        finally:
            conn.close()
        paths = make_paths(tmp)
        os.makedirs(os.path.dirname(paths.db_path), exist_ok=True)
        # 复用同一个旧库
        import shutil
        shutil.copy(db, paths.db_path)
        store = SettingsStore(paths.settings_path)
        notifier = Notifier(paths, store)
        try:
            check(notifier.log_rows(5)["total"] == 0, "旧库打开后通知记录可查询")
            conn2 = sqlite3.connect(str(paths.db_path))
            try:
                uv = conn2.execute("PRAGMA user_version").fetchone()[0]
            finally:
                conn2.close()
            check(uv == 4, "通知模块打开旧库时自动迁移到 v4")
        finally:
            notifier.close()
    server.close()


# ---------- [8] 前端静态断言 ----------

def test_frontend_static():
    print("[8] 前端静态断言（设置 → 通知、清空通知记录、边界文案）")
    html = (ROOT / "package" / "app" / "www" / "index.html").read_text(encoding="utf-8")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
    css = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")

    check('data-spane="notify"' in html and 'data-sbody="notify"' in html
          and 'id="notifyBody"' in html,
          "设置侧栏新增「通知」入口与面板容器")
    check('data-clear="notify"' in html and "清空通知记录" in html,
          "设置 → 数据新增「清空通知记录」")
    check("默认仅本机运行：不需要账号，也不做多机纳管" in html
          and "外部通知默认关闭，只有管理员在「通知」中开启渠道后，才会向对应渠道发送告警" in html,
          "通用边界文案同步为「默认仅本机 + 外部通知默认关闭」")
    check("把告警推送到外部渠道；外部渠道默认关闭，只有管理员可以配置" in html
          and "开启后 Maibo 会向配置的飞书 / 邮件 / 通用 Webhook 发送告警" in html
          and "凭据只保存在本机，保存后不再回显" in html
          and "权限 0600" not in html and "不会写入日志" not in html,
          "通知面板说明精简为面向用户的表述，不再暴露文件权限与日志实现细节")
    check("function renderNotify" in js and "function saveNotify" in js
          and "function testNotify" in js and "function clearNotifySecret" in js
          and "function loadNotifyLog" in js and "function renderNotifyLog" in js,
          "前端包含通知渲染、保存、测试、清除与发送记录函数")
    check("api('api/notify')" in js and "api('api/notify/log?limit='" in js
          and "api('api/notify/test'" in js and "method: 'PUT'" in js,
          "前端调用 /api/notify、/api/notify/log 与 /api/notify/test")
    check("data-notify-sev" in js and "data-notify-enabled" in js
          and "data-notify-recovered" in js and "data-notify-test" in js
          and "data-notify-clear-secret" in js and "data-notify-log-refresh" in js
          and "data-notify-input" in js,
          "前端绑定推送级别、渠道开关、恢复开关、测试、清除与日志刷新事件")
    check("notify: '通知'" in js and "title: '清空通知记录'" in js
          and "function ensureNotifySaved" in js and "修改后自动保存" not in js
          and 'id="notifyState"' in html and "data-notify-retry" in js
          and "有未保存的通知修改" not in js
          and 'id="notifySave"' not in html and "saveNotify({ rollback: true })" in js,
          "设置面板标题、清空确认与即时保存（顶部行内状态提示、无保存按钮与关闭拦截）已接入通知")
    check("保存后地址与密钥不再回显" in js
          and "inputBox('password'" in js
          and "只有管理员可以查看和配置外部通知渠道" in js,
          "凭据字段使用密码输入且非管理员只显示无权限说明")
    check("'api/notify/log?limit='" in js
          and "loadNotifyLog(true)" in js
          and "state.notifyLog = null" in js,
          "清空通知记录后重置本地发送记录状态")
    check(".ncard" in css and ".nfields" in css and ".nlog-row" in css
          and ".nfoot" in css and ".rseg-btn" in css,
          "通知面板样式已添加")
    check("else if (scope === 'notify')" in js
          and "if (scope === 'notify')" in js
          and "清空通知记录" in js,
          "清理范围 notify 已在数据清理与统计说明中接入")


def main():
    test_config()
    test_secrets_and_describe()
    test_sign_and_message()
    test_webhook_and_retry()
    test_email_and_feishu()
    test_http_routes()
    test_monitor_schema_and_stats()
    test_frontend_static()
    print("\n✓ 0.3.0 通知回归测试通过：%d checks" % PASS)


if __name__ == "__main__":
    main()
