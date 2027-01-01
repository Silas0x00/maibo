"""多渠道通知（0.3.0）：飞书机器人 / 邮件 SMTP / 通用 Webhook。

边界：
- 外部渠道默认关闭，只有管理员可以配置与开启；开启后 Maibo 会按管理员填写的地址访问外网；
- 凭据（飞书 Webhook 地址与签名密钥、SMTP 账号密码、通用 Webhook 地址与签名密钥）
  单独保存在配置目录的 notify-secrets.json（权限 0600），接口只返回是否已配置，
  绝不回显，也不写入日志；
- 通知任务与发送记录存本地 SQLite（notify_jobs / notify_log），后台线程发送、不阻塞采样；
- 同一事件动作严重程度去重；失败有限重试（最多 3 次，退避 60 秒 / 5 分钟）；
- 发送记录保留近 1 年且最多 1000 条；已完成任务保留 30 天。
"""
import base64
import hashlib
import hmac
import json
import logging
import os
import re
import smtplib
import socket
import sqlite3
import ssl
import tempfile
import threading
import time
import urllib.error
import urllib.request
from collections import deque
from email.message import EmailMessage
from html import escape as html_escape
from pathlib import Path
from urllib.parse import urlencode, urlsplit

from . import VERSION
from .history import is_corrupt_db_error, quarantine_corrupt_db
from .rules import SEVERITY_LABELS
from .schema import ensure_notify_tables, run_migrations

log = logging.getLogger("maibo.notify")

CHANNELS = ("feishu", "email", "webhook")
CHANNEL_LABELS = {"feishu": "飞书机器人", "email": "邮件", "webhook": "通用 Webhook"}

MIN_SEVERITY_CHOICES = ("critical", "severe", "warning")
MIN_SEVERITY_LABELS = {"critical": "仅故障", "severe": "故障与严重", "warning": "全部告警"}
SEVERITY_RANK = {"warning": 1, "severe": 2, "critical": 3}

ALERT_ACTIONS = ("alert_trigger", "alert_escalate", "alert_recover")
DOCKER_ACTIONS = ("docker_die", "docker_restart", "docker_oom", "docker_health")
NOTIFY_ACTIONS = ALERT_ACTIONS + DOCKER_ACTIONS
ACTION_LABELS = {
    "alert_trigger": "告警触发",
    "alert_escalate": "告警升级",
    "alert_recover": "告警恢复",
    "docker_die": "容器停止",
    "docker_restart": "容器重启",
    "docker_oom": "容器内存耗尽",
    "docker_health": "容器健康异常",
    "test": "测试消息",
}
KIND_LABELS = {"alert": "告警", "docker": "容器事件", "test": "测试消息"}
JOB_STATUS_LABELS = {"pending": "待发送", "sent": "已发送", "failed": "发送失败", "skipped": "已跳过"}

EMAIL_SECURITY = ("ssl", "starttls")
FEISHU_HOSTS = ("open.feishu.cn", "open.larksuite.com")
FEISHU_PATH_PREFIX = "/open-apis/bot/v2/hook/"
FEISHU_REGISTRATION_URL = "https://accounts.feishu.cn/oauth/v1/app/registration"
FEISHU_LARK_REGISTRATION_URL = "https://accounts.larksuite.com/oauth/v1/app/registration"
FEISHU_OPEN_BASES = {"feishu": "https://open.feishu.cn", "lark": "https://open.larksuite.com"}
FEISHU_AUTH_TTL_DEFAULT = 300
FEISHU_AUTH_INTERVAL_DEFAULT = 5
FEISHU_AUTH_POLL_MAX = 60
FEISHU_AUTH_TIMEOUT = 10
FEISHU_TOKEN_INVALID_CODES = (99991661, 99991663, 99991664, 99991668)

MAX_ATTEMPTS = 3
RETRY_BACKOFF = (60, 300)
HTTP_TIMEOUT = 8
SMTP_TIMEOUT = 10
LOG_RETENTION_DAYS = 365
MAX_LOG_ROWS = 1000
JOB_RETENTION_DAYS = 30
MAX_URL_LEN = 2048
MAX_BODY_READ = 65536

EMAIL_RE = re.compile(r"^[^@\s<>]{1,64}@[^@\s<>]{1,255}$")
HOST_RE = re.compile(r"^[A-Za-z0-9._\-]{1,255}$")

DEFAULT_NOTIFY_CONFIG = {
    "min_severity": "severe",
    "recovered": True,
    "channels": {
        "feishu": {"enabled": False},
        "email": {
            "enabled": False,
            "host": "",
            "port": 465,
            "security": "ssl",
            "sender": "",
            "recipients": "",
        },
        "webhook": {"enabled": False},
    },
}

class NotifyError(Exception):
    """通知发送失败（消息面向用户，不含地址与凭据）。"""

def _clone(obj):
    return json.loads(json.dumps(obj))

def _empty_channel_secrets(channel):
    if channel == "feishu":
        return {"webhook_url": "", "secret": "", "app_id": "", "app_secret": "",
                "open_id": "", "brand": ""}
    if channel == "email":
        return {"username": "", "password": ""}
    if channel == "webhook":
        return {"url": "", "secret": ""}
    return {}

def _empty_secrets():
    return {ch: _empty_channel_secrets(ch) for ch in CHANNELS}

def parse_recipients(raw):
    """把逗号 / 分号 / 换行分隔的收件人文本拆为去空白地址列表。"""
    if not isinstance(raw, str):
        return []
    parts = re.split(r"[,;\n，；]+", raw)
    return [p.strip() for p in parts if p.strip()]


def _validate_email_addr(addr, label):
    if not isinstance(addr, str) or not EMAIL_RE.match(addr.strip()):
        raise ValueError("%s格式不正确" % label)
    return addr.strip()


def sanitize_notify_config(raw, base=None):
    """校验并合并通知配置（不含凭据）；非法字段抛 ValueError。"""
    if base is None:
        base = _clone(DEFAULT_NOTIFY_CONFIG)
    if not isinstance(raw, dict):
        raise ValueError("通知设置必须是对象")
    out = _clone(base)
    unknown = set(raw) - {"min_severity", "recovered", "channels"}
    if unknown:
        raise ValueError("未知的通知设置项：%s" % ", ".join(sorted(unknown)))

    if "min_severity" in raw:
        val = raw["min_severity"]
        if not isinstance(val, str) or val not in MIN_SEVERITY_CHOICES:
            raise ValueError("推送级别只能是 仅故障 / 故障与严重 / 全部告警")
        out["min_severity"] = val

    if "recovered" in raw:
        val = raw["recovered"]
        if not isinstance(val, bool):
            raise ValueError("恢复通知开关必须是布尔值")
        out["recovered"] = val

    if "channels" in raw:
        chans = raw["channels"]
        if not isinstance(chans, dict):
            raise ValueError("channels 必须是对象")
        unknown_ch = set(chans) - set(CHANNELS)
        if unknown_ch:
            raise ValueError("未知的通知渠道：%s" % ", ".join(sorted(unknown_ch)))
        for key, val in chans.items():
            if not isinstance(val, dict):
                raise ValueError("渠道配置必须是对象：%s" % key)
            if key in ("feishu", "webhook"):
                extra = set(val) - {"enabled"}
                if extra:
                    raise ValueError("未知的渠道设置项：%s" % ", ".join(sorted(extra)))
                if "enabled" in val:
                    if not isinstance(val["enabled"], bool):
                        raise ValueError("渠道开关必须是布尔值：%s" % key)
                    out["channels"][key]["enabled"] = val["enabled"]
            else:
                allowed = {"enabled", "host", "port", "security", "sender", "recipients"}
                extra = set(val) - allowed
                if extra:
                    raise ValueError("未知的渠道设置项：%s" % ", ".join(sorted(extra)))
                cur = out["channels"]["email"]
                if "enabled" in val:
                    if not isinstance(val["enabled"], bool):
                        raise ValueError("渠道开关必须是布尔值：email")
                    cur["enabled"] = val["enabled"]
                if "host" in val:
                    host = val["host"]
                    if not isinstance(host, str):
                        raise ValueError("邮件服务器地址必须是文本")
                    host = host.strip()
                    if host and not HOST_RE.match(host):
                        raise ValueError("邮件服务器地址格式不正确")
                    cur["host"] = host
                if "port" in val:
                    port = val["port"]
                    if isinstance(port, bool) or not isinstance(port, int) or not (1 <= port <= 65535):
                        raise ValueError("邮件端口需在 1–65535 之间")
                    cur["port"] = port
                if "security" in val:
                    sec = val["security"]
                    if not isinstance(sec, str) or sec not in EMAIL_SECURITY:
                        raise ValueError("邮件加密方式只能是 SSL/TLS 或 STARTTLS")
                    cur["security"] = sec
                if "sender" in val:
                    sender = val["sender"]
                    if not isinstance(sender, str):
                        raise ValueError("发件人地址必须是文本")
                    sender = sender.strip()
                    if sender:
                        _validate_email_addr(sender, "发件人地址")
                    cur["sender"] = sender
                if "recipients" in val:
                    raw_r = val["recipients"]
                    if not isinstance(raw_r, str):
                        raise ValueError("收件人地址必须是文本")
                    recips = parse_recipients(raw_r)
                    if len(recips) > 10:
                        raise ValueError("收件人最多填写 10 个地址")
                    for r in recips:
                        _validate_email_addr(r, "收件人地址")
                    cur["recipients"] = ", ".join(recips)
    return out


# ---------- 凭据校验与存储 ----------


def validate_feishu_url(url):
    """校验飞书群机器人 Webhook 地址（仅 https 官方域名与路径）；非法时抛 ValueError。"""
    if not isinstance(url, str):
        raise ValueError("飞书 Webhook 地址格式不正确")
    url = url.strip()
    if not url or len(url) > MAX_URL_LEN or any(ord(c) < 33 or ord(c) == 127 for c in url):
        raise ValueError("飞书 Webhook 地址格式不正确")
    try:
        parts = urlsplit(url)
        host = (parts.hostname or "").lower()
        port = parts.port
    except ValueError:
        raise ValueError("飞书 Webhook 地址格式不正确")
    if parts.scheme != "https" or host not in FEISHU_HOSTS or port or parts.username or parts.password:
        raise ValueError("飞书 Webhook 地址需为 https://open.feishu.cn/open-apis/bot/v2/hook/… 的地址")
    if parts.query or parts.fragment:
        raise ValueError("飞书 Webhook 地址不应包含查询参数")
    if not parts.path.startswith(FEISHU_PATH_PREFIX) or len(parts.path) <= len(FEISHU_PATH_PREFIX):
        raise ValueError("飞书 Webhook 地址需包含 /open-apis/bot/v2/hook/ 后的机器人标识")
    return url


def validate_webhook_url(url):
    """校验通用 Webhook 地址（http / https 且不含账号信息）；非法时抛 ValueError。"""
    if not isinstance(url, str):
        raise ValueError("Webhook 地址格式不正确")
    url = url.strip()
    if not url or len(url) > MAX_URL_LEN or any(ord(c) < 33 or ord(c) == 127 for c in url):
        raise ValueError("Webhook 地址格式不正确")
    try:
        parts = urlsplit(url)
        host = parts.hostname
        port = parts.port
    except ValueError:
        raise ValueError("Webhook 地址格式不正确")
    if parts.scheme not in ("http", "https") or not host:
        raise ValueError("Webhook 地址需以 http:// 或 https:// 开头并包含主机名")
    if parts.username or parts.password:
        raise ValueError("Webhook 地址不应包含账号信息")
    _ = port
    return url


def _check_secret_text(val, label, max_len=256, allow_space=False):
    if not isinstance(val, str):
        raise ValueError("%s必须是文本" % label)
    if not allow_space:
        val = val.strip()
    if len(val) > max_len:
        raise ValueError("%s过长" % label)
    if any(ord(c) < 32 for c in val):
        raise ValueError("%s不能包含换行或控制字符" % label)
    return val


class NotifySecretsStore:
    """独立凭据文件（0600）：只在服务端读写，接口不回显内容。"""

    def __init__(self, path):
        self.path = Path(path)
        self._lock = threading.Lock()

    def load(self):
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return _empty_secrets()
        except (OSError, ValueError):
            log.warning("读取通知凭据失败，已按未配置处理")
            return _empty_secrets()
        out = _empty_secrets()
        if not isinstance(raw, dict):
            return out
        for ch in CHANNELS:
            src = raw.get(ch)
            if not isinstance(src, dict):
                continue
            for k in out[ch]:
                v = src.get(k)
                if isinstance(v, str):
                    out[ch][k] = v
        return out

    def save(self, data):
        with self._lock:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            fd, tmp_name = tempfile.mkstemp(prefix=".notify-secrets.", dir=str(self.path.parent))
            try:
                with os.fdopen(fd, "w", encoding="utf-8") as f:
                    json.dump(data, f, ensure_ascii=False, indent=2)
                    f.flush()
                    os.fsync(f.fileno())
                os.chmod(tmp_name, 0o600)
                os.replace(tmp_name, self.path)
                try:
                    os.chmod(self.path, 0o600)
                except OSError:
                    pass
            except Exception:
                try:
                    os.unlink(tmp_name)
                except OSError:
                    pass
                raise


def _feishu_app_ready(ch_secrets):
    s = ch_secrets or {}
    return bool(s.get("app_id") and s.get("app_secret") and s.get("open_id"))


def _is_configured(channel, ch_cfg, ch_secrets):
    if channel == "feishu":
        return bool((ch_secrets or {}).get("webhook_url")) or _feishu_app_ready(ch_secrets)
    if channel == "webhook":
        return bool((ch_secrets or {}).get("url"))
    if channel == "email":
        cfg = ch_cfg or {}
        return bool(cfg.get("host") and cfg.get("sender") and cfg.get("recipients")
                    and cfg.get("port") and cfg.get("security") in EMAIL_SECURITY)
    return False


def _missing_message(channel):
    if channel == "feishu":
        return "请先一键授权飞书，或填写飞书 Webhook 地址再开启渠道"
    if channel == "webhook":
        return "请先填写 Webhook 地址再开启渠道"
    return "请先填写邮件服务器、发件人与收件人再开启渠道"


def _apply_secrets_patch(channel, patch, target):
    if not isinstance(patch, dict):
        raise ValueError("凭据必须是对象")
    # 飞书应用凭据（app_id / app_secret / open_id）只能由一键授权流程写入，不接受通用保存注入
    allowed = ({"webhook_url", "secret"} if channel == "feishu"
               else set(_empty_channel_secrets(channel)))
    extra = set(patch) - allowed
    if extra:
        raise ValueError("未知的凭据字段：%s" % ", ".join(sorted(extra)))
    for key, val in patch.items():
        if val is None:
            continue
        if not isinstance(val, str):
            raise ValueError("凭据字段必须是文本")
        if channel == "feishu":
            if key == "webhook_url":
                if val.strip():
                    target["webhook_url"] = validate_feishu_url(val)
            else:
                val = _check_secret_text(val, "飞书签名密钥")
                if val:
                    target["secret"] = val
        elif channel == "webhook":
            if key == "url":
                if val.strip():
                    target["url"] = validate_webhook_url(val)
            else:
                val = _check_secret_text(val, "Webhook 签名密钥")
                if val:
                    target["secret"] = val
        else:
            if key == "username":
                val = _check_secret_text(val, "邮箱账号", max_len=255)
                if val:
                    target["username"] = val
            else:
                val = _check_secret_text(val, "邮箱密码", max_len=512, allow_space=True)
                if val:
                    target["password"] = val
    if channel == "email":
        has_user = bool(target.get("username"))
        has_pass = bool(target.get("password"))
        if has_user != has_pass:
            raise ValueError("邮箱账号和密码需要同时填写")


def _describe_flags(channel, ch_cfg, ch_secrets):
    s = ch_secrets or {}
    if channel == "feishu":
        app_set = _feishu_app_ready(s)
        webhook_set = bool(s.get("webhook_url"))
        mode = "app" if app_set else ("webhook" if webhook_set else "")
        return {"webhook_url_set": webhook_set,
                "secret_set": bool(s.get("secret")),
                "app_set": app_set,
                "open_id_set": bool(s.get("open_id")),
                "brand": s.get("brand") if s.get("brand") in ("feishu", "lark") else "",
                "mode": mode}
    if channel == "webhook":
        return {"url_set": bool(s.get("url")), "secret_set": bool(s.get("secret"))}
    return {"auth_set": bool(s.get("username") and s.get("password"))}


# ---------- 发送实现 ----------


def feishu_sign(secret, timestamp):
    """飞书自定义机器人签名：string_to_sign = "{timestamp}\\n{secret}"，空消息 HMAC-SHA256。"""
    string_to_sign = "%s\n%s" % (timestamp, secret)
    digest = hmac.new(string_to_sign.encode("utf-8"), digestmod=hashlib.sha256).digest()
    return base64.b64encode(digest).decode("ascii")


def webhook_signature(secret, body_bytes):
    """计算通用 Webhook 请求体的 HMAC-SHA256 签名（sha256=<hex>）。"""
    return "sha256=" + hmac.new(secret.encode("utf-8"), body_bytes, hashlib.sha256).hexdigest()


def build_feishu_interactive_payload(card, secret="", now=None):
    """飞书交互卡片消息（自定义群机器人与应用私聊共用同一张卡片结构）。"""
    payload = {"msg_type": "interactive", "card": card}
    if secret:
        ts = str(int(now if now is not None else time.time()))
        payload["timestamp"] = ts
        payload["sign"] = feishu_sign(secret, ts)
    return payload


def _post_bytes(url, body, headers=None, timeout=HTTP_TIMEOUT):
    req_headers = {
        "Content-Type": "application/json; charset=utf-8",
        "Accept": "application/json",
        "User-Agent": "Maibo/" + VERSION,
    }
    if headers:
        req_headers.update(headers)
    req = urllib.request.Request(url, data=body, headers=req_headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read(MAX_BODY_READ)
            status = getattr(resp, "status", None)
            if status is None:
                status = resp.getcode()
    except urllib.error.HTTPError:
        raise
    if status and not (200 <= int(status) < 300):
        raise NotifyError("目标返回错误（HTTP %s）" % int(status))
    return raw


def _feishu_nonzero(value):
    try:
        return int(value) != 0
    except (TypeError, ValueError):
        return True


def _feishu_error_text(obj, fallback):
    """把飞书响应里的错误码转成用户可读文案，不带任何凭据。"""
    if not isinstance(obj, dict):
        return fallback
    code = obj.get("code")
    err = obj.get("error") or ""
    desc = obj.get("error_description") or obj.get("msg") or ""
    if err:
        desc = desc or err
    if code is not None and _feishu_nonzero(code):
        return "%s（%s）" % (fallback, code)
    if desc:
        return "%s：%s" % (fallback, str(desc)[:120])
    return fallback


def _post_json_obj(url, payload, headers=None, timeout=HTTP_TIMEOUT, form=False):
    """POST JSON 或表单并解析 JSON 响应；HTTP 4xx 也读取响应体（飞书错误码在体里）。"""
    if form:
        body = urlencode(payload).encode("utf-8")
        ctype = "application/x-www-form-urlencoded"
    else:
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        ctype = "application/json; charset=utf-8"
    req_headers = {
        "Content-Type": ctype,
        "Accept": "application/json",
        "User-Agent": "Maibo/" + VERSION,
    }
    if headers:
        req_headers.update(headers)
    req = urllib.request.Request(url, data=body, headers=req_headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read(MAX_BODY_READ)
    except urllib.error.HTTPError as exc:
        try:
            raw = exc.read(MAX_BODY_READ)
        except Exception:
            raw = b""
        if not raw:
            raise NotifyError("飞书服务返回错误（HTTP %s）" % getattr(exc, "code", "?"))
    except urllib.error.URLError as exc:
        reason = getattr(exc, "reason", None)
        if isinstance(reason, socket.timeout):
            raise NotifyError("连接飞书服务超时")
        raise NotifyError("无法连接飞书服务，请检查本机网络")
    except (socket.timeout, TimeoutError):
        raise NotifyError("连接飞书服务超时")
    except OSError:
        raise NotifyError("无法连接飞书服务，请检查本机网络")
    if not raw:
        raise NotifyError("飞书服务返回为空")
    try:
        obj = json.loads(raw.decode("utf-8", "replace"))
    except ValueError:
        raise NotifyError("飞书服务返回内容无法识别")
    if not isinstance(obj, dict):
        raise NotifyError("飞书服务返回内容无法识别")
    return obj


# ---------- 飞书一键授权（App Registration Device Flow，RFC 8628 风格） ----------

def feishu_registration_begin(brand="feishu"):
    """发起应用注册设备流；返回 device_code / 授权链接 / 有效期 / 轮询间隔。"""
    url = FEISHU_LARK_REGISTRATION_URL if brand == "lark" else FEISHU_REGISTRATION_URL
    obj = _post_json_obj(url, {
        "action": "begin",
        "archetype": "PersonalAgent",
        "auth_method": "client_secret",
        "request_user_info": "open_id tenant_brand",
    }, timeout=FEISHU_AUTH_TIMEOUT, form=True)
    if obj.get("error") or not obj.get("device_code"):
        raise NotifyError(_feishu_error_text(obj, "发起飞书授权失败"))
    url = obj.get("verification_uri_complete") or obj.get("verification_uri") or ""
    if not url or not str(url).startswith("https://"):
        raise NotifyError("飞书授权服务没有返回授权链接")
    try:
        expires_in = max(30, min(900, int(obj.get("expires_in") or FEISHU_AUTH_TTL_DEFAULT)))
    except (TypeError, ValueError):
        expires_in = FEISHU_AUTH_TTL_DEFAULT
    try:
        interval = max(FEISHU_AUTH_INTERVAL_DEFAULT, min(30, int(obj.get("interval") or FEISHU_AUTH_INTERVAL_DEFAULT)))
    except (TypeError, ValueError):
        interval = FEISHU_AUTH_INTERVAL_DEFAULT
    return {
        "device_code": str(obj.get("device_code")),
        "user_code": str(obj.get("user_code") or ""),
        "verification_uri_complete": str(url),
        "expires_in": expires_in,
        "interval": interval,
    }


def feishu_registration_poll(device_code, brand="feishu"):
    """轮询一次注册结果；返回 {status: pending/slow_down/denied/expired/success/error, ...}。"""
    url = FEISHU_LARK_REGISTRATION_URL if brand == "lark" else FEISHU_REGISTRATION_URL
    obj = _post_json_obj(url, {
        "action": "poll",
        "device_code": device_code,
    }, timeout=FEISHU_AUTH_TIMEOUT, form=True)
    err = str(obj.get("error") or "")
    if err:
        if err == "authorization_pending":
            return {"status": "pending"}
        if err == "slow_down":
            return {"status": "slow_down"}
        if err == "access_denied":
            return {"status": "denied", "error": "已在飞书中拒绝授权"}
        if err in ("expired_token", "expired"):
            return {"status": "expired", "error": "授权链接已过期，请重新发起"}
        return {"status": "error", "error": _feishu_error_text(obj, "飞书授权失败")}
    client_id = str(obj.get("client_id") or "")
    client_secret = str(obj.get("client_secret") or "")
    info = obj.get("user_info") if isinstance(obj.get("user_info"), dict) else {}
    tenant_brand = str(info.get("tenant_brand") or "").lower()
    if tenant_brand not in ("feishu", "lark"):
        tenant_brand = "feishu" if brand == "lark" else (brand or "feishu")
    open_id = str(info.get("open_id") or "")
    if not (client_id and client_secret and open_id):
        if not (client_id and client_secret) and tenant_brand == "lark" and brand != "lark":
            # 国际版租户：改走 Lark 账号端点重试
            return {"status": "retry_lark"}
        return {"status": "error", "error": "飞书授权返回不完整，请重试"}
    return {"status": "success", "client_id": client_id, "client_secret": client_secret,
            "open_id": open_id, "tenant_brand": tenant_brand}


_FEISHU_TOKEN_LOCK = threading.Lock()
_FEISHU_TOKEN_CACHE = {}


def _feishu_tenant_token(app_id, app_secret, brand="feishu", force=False):
    """换取并缓存 tenant_access_token（约 2 小时有效，提前 60 秒刷新）。"""
    base = FEISHU_OPEN_BASES.get(brand) or FEISHU_OPEN_BASES["feishu"]
    key = (brand, app_id)
    now = time.time()
    with _FEISHU_TOKEN_LOCK:
        cached = _FEISHU_TOKEN_CACHE.get(key)
        if cached and not force and cached.get("secret") == app_secret and cached.get("expires_at", 0) > now + 60:
            return cached["token"]
    obj = _post_json_obj(base + "/open-apis/auth/v3/tenant_access_token/internal",
                         {"app_id": app_id, "app_secret": app_secret}, timeout=HTTP_TIMEOUT)
    token = obj.get("tenant_access_token")
    if not token or _feishu_nonzero(obj.get("code", 0)):
        raise NotifyError(_feishu_error_text(obj, "获取飞书访问凭证失败"))
    try:
        expire = int(obj.get("expire") or 7200)
    except (TypeError, ValueError):
        expire = 7200
    with _FEISHU_TOKEN_LOCK:
        _FEISHU_TOKEN_CACHE[key] = {"token": token, "secret": app_secret,
                                    "expires_at": now + max(60, expire)}
    return token


def _send_feishu_app(ch_secrets, message):
    app_id = (ch_secrets or {}).get("app_id") or ""
    app_secret = (ch_secrets or {}).get("app_secret") or ""
    open_id = (ch_secrets or {}).get("open_id") or ""
    brand = (ch_secrets or {}).get("brand") or "feishu"
    if brand not in FEISHU_OPEN_BASES:
        brand = "feishu"
    if not (app_id and app_secret and open_id):
        raise NotifyError("飞书应用授权未完成，请重新一键授权")
    base = FEISHU_OPEN_BASES[brand]
    payload = {
        "receive_id": open_id,
        "msg_type": "interactive",
        "content": json.dumps(message.get("card") or {}, ensure_ascii=False),
    }
    token = _feishu_tenant_token(app_id, app_secret, brand)
    obj = None
    for attempt in range(2):
        obj = _post_json_obj(base + "/open-apis/im/v1/messages?receive_id_type=open_id",
                             payload, headers={"Authorization": "Bearer " + token},
                             timeout=HTTP_TIMEOUT)
        code = obj.get("code", 0)
        if not _feishu_nonzero(code):
            return
        if attempt == 0 and code in FEISHU_TOKEN_INVALID_CODES:
            token = _feishu_tenant_token(app_id, app_secret, brand, force=True)
            continue
        raise NotifyError(_feishu_error_text(obj, "飞书消息发送失败"))
    raise NotifyError("飞书消息发送失败")


def _send_feishu(ch_cfg, ch_secrets, message, now=None):
    if _feishu_app_ready(ch_secrets):
        _send_feishu_app(ch_secrets, message)
        return
    url = (ch_secrets or {}).get("webhook_url") or ""
    if not url:
        raise NotifyError("飞书尚未连接，请先完成一键授权或填写群机器人 Webhook 地址")
    secret = (ch_secrets or {}).get("secret") or ""
    payload = build_feishu_interactive_payload(message["card"], secret=secret, now=now)
    body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    raw = _post_bytes(url, body, timeout=HTTP_TIMEOUT)
    if not raw:
        raise NotifyError("飞书机器人返回为空")
    try:
        obj = json.loads(raw.decode("utf-8", "replace"))
    except ValueError:
        raise NotifyError("飞书机器人返回内容无法识别")
    if not isinstance(obj, dict):
        raise NotifyError("飞书机器人返回内容无法识别")
    code = obj.get("code")
    status_code = obj.get("StatusCode")
    if code is not None and _feishu_nonzero(code):
        raise NotifyError("飞书机器人返回错误（code=%s）" % code)
    if status_code is not None and _feishu_nonzero(status_code):
        raise NotifyError("飞书机器人返回错误（code=%s）" % status_code)


def _send_webhook(ch_cfg, ch_secrets, message, now=None):
    url = (ch_secrets or {}).get("url") or ""
    if not url:
        raise NotifyError("Webhook 地址未配置")
    secret = (ch_secrets or {}).get("secret") or ""
    payload = dict(message["payload"])
    payload["text"] = message["text"]
    body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    headers = {"X-Maibo-Event": str(payload.get("event") or "alert")}
    if secret:
        headers["X-Maibo-Signature"] = webhook_signature(secret, body)
    _post_bytes(url, body, headers=headers, timeout=HTTP_TIMEOUT)


def _send_email(ch_cfg, ch_secrets, message, now=None):
    cfg = ch_cfg or {}
    host = cfg.get("host") or ""
    sender = cfg.get("sender") or ""
    recipients = parse_recipients(cfg.get("recipients") or "")
    if not host or not sender or not recipients:
        raise NotifyError("邮件服务器、发件人或收件人未配置")
    try:
        port = int(cfg.get("port") or 465)
    except (TypeError, ValueError):
        raise NotifyError("邮件端口无效")
    security = cfg.get("security") or "ssl"
    username = (ch_secrets or {}).get("username") or ""
    password = (ch_secrets or {}).get("password") or ""
    msg = EmailMessage()
    msg["Subject"] = message["subject"][:200]
    msg["From"] = sender
    msg["To"] = ", ".join(recipients)
    msg.set_content(message["text"])
    if message.get("html"):
        msg.add_alternative(message["html"], subtype="html")
    context = ssl.create_default_context()
    server = None
    try:
        if security == "starttls":
            server = smtplib.SMTP(host, port, timeout=SMTP_TIMEOUT)
            server.starttls(context=context)
        else:
            server = smtplib.SMTP_SSL(host, port, timeout=SMTP_TIMEOUT, context=context)
        if username:
            server.login(username, password)
        server.send_message(msg, from_addr=sender, to_addrs=recipients)
    finally:
        if server is not None:
            try:
                server.quit()
            except Exception:
                try:
                    server.close()
                except Exception:
                    pass


def _friendly_error(exc):
    if isinstance(exc, NotifyError):
        return str(exc)
    if isinstance(exc, urllib.error.HTTPError):
        return "目标返回错误（HTTP %s）" % getattr(exc, "code", "?")
    if isinstance(exc, urllib.error.URLError):
        reason = getattr(exc, "reason", None)
        if isinstance(reason, socket.timeout):
            return "请求超时"
        if isinstance(reason, ssl.SSLError):
            return "TLS 握手失败"
        return "无法连接目标地址"
    if isinstance(exc, smtplib.SMTPAuthenticationError):
        return "邮件认证失败"
    if isinstance(exc, smtplib.SMTPRecipientsRefused):
        return "收件人被拒绝"
    if isinstance(exc, smtplib.SMTPSenderRefused):
        return "发件人被拒绝"
    if isinstance(exc, smtplib.SMTPResponseException):
        return "邮件服务器返回错误（%s）" % getattr(exc, "smtp_code", "?")
    if isinstance(exc, smtplib.SMTPException):
        return "邮件发送失败"
    if isinstance(exc, socket.timeout):
        return "请求超时"
    if isinstance(exc, ssl.SSLError):
        return "TLS 握手失败"
    if isinstance(exc, (ConnectionError, OSError)):
        return "网络连接失败"
    return "发送失败"


def _fmt_time(ts):
    return time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(int(ts)))


def _message_theme(action, severity):
    """按动作 / 严重程度取飞书卡片色板与邮件强调色。"""
    if action == "alert_recover":
        return "green", "#248A3D"
    if action == "docker_oom" or severity == "critical":
        return "red", "#D92D20"
    if action == "alert_escalate" or severity == "severe":
        return "orange", "#C2410C"
    if severity == "warning":
        return "yellow", "#A16207"
    return "blue", "#0A84FF"


def _build_feishu_card(header_title, template, title, detail, subject, sev_label, time_text, is_test):
    elements = []
    body = "**%s**" % title
    if detail:
        body += "\n" + str(detail)
    elements.append({"tag": "div", "text": {"tag": "lark_md", "content": body[:2000]}})
    fields = []
    if subject:
        fields.append(("对象", subject))
    fields.append(("严重程度", sev_label))
    fields.append(("时间", time_text))
    elements.append({"tag": "div", "fields": [
        {"is_short": True, "text": {"tag": "lark_md",
                                    "content": "**%s**\n%s" % (k, str(v)[:400])}}
        for k, v in fields
    ]})
    elements.append({"tag": "hr"})
    footer = "脉搏 Maibo · 系统监控" + (" · 测试消息" if is_test else "")
    elements.append({"tag": "note", "elements": [
        {"tag": "plain_text", "content": footer}
    ]})
    return {
        "config": {"wide_screen_mode": True},
        "header": {
            "template": template,
            "title": {"tag": "plain_text", "content": header_title},
        },
        "elements": elements,
    }


def _build_email_html(title, event_label, subject, sev_label, time_text, detail, is_test, color):
    def esc(v):
        return html_escape(str(v if v is not None else ""), quote=True)

    rows = []
    if subject:
        rows.append(("对象", subject))
    rows.append(("严重程度", sev_label))
    rows.append(("时间", time_text))
    field_html = ""
    for k, v in rows:
        field_html += (
            '<tr><td style="padding:4px 12px 4px 0;font-size:13px;line-height:1.6;'
            'color:#6e6e73;white-space:nowrap;vertical-align:top;">' + esc(k) + '</td>'
            '<td style="padding:4px 0;font-size:13px;line-height:1.6;color:#1d1d1f;'
            'word-break:break-word;">' + esc(v) + '</td></tr>'
        )
    detail_html = ""
    if detail:
        detail_html = (
            '<tr><td style="padding:8px 24px 2px;">'
            '<div style="padding:12px 14px;border-radius:10px;background:#f5f5f7;'
            'font-size:14px;line-height:1.75;color:#1d1d1f;word-break:break-word;">'
            + esc(detail).replace("\n", "<br>") + '</div></td></tr>'
        )
    foot_extra = " · 测试消息" if is_test else ""
    return (
        '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width, initial-scale=1">'
        '<title>' + esc(title) + '</title></head>'
        '<body style="margin:0;padding:24px 12px;background:#f5f5f7;">'
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" '
        'style="max-width:600px;margin:0 auto;border-collapse:separate;background:#ffffff;'
        'border:1px solid #e5e5ea;border-radius:14px;overflow:hidden;'
        "font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',Arial,sans-serif;"
        'color:#1d1d1f;">'
        '<tr><td style="height:4px;background:' + color + ';font-size:0;line-height:0;">&nbsp;</td></tr>'
        '<tr><td style="padding:20px 24px 4px;">'
        '<div style="font-size:12px;line-height:1.5;color:#6e6e73;">脉搏 Maibo · ' + esc(event_label) + '</div>'
        '<div style="margin-top:6px;font-size:20px;font-weight:600;line-height:1.4;color:#1d1d1f;'
        'word-break:break-word;">' + esc(title) + '</div>'
        '</td></tr>'
        '<tr><td style="padding:8px 24px 2px;"><table role="presentation" cellpadding="0" cellspacing="0">'
        + field_html + '</table></td></tr>'
        + detail_html +
        '<tr><td style="padding:16px 24px 22px;">'
        '<div style="border-top:1px solid #e5e5ea;padding-top:12px;font-size:12px;line-height:1.6;color:#6e6e73;">'
        '脉搏 Maibo · 系统监控' + foot_extra + '<br>本邮件由本机监控服务自动发送。'
        '</div></td></tr>'
        '</table></body></html>'
    )


def _build_message(job, now):
    action = job.get("action") or "alert_trigger"
    is_test = action == "test" or bool(job.get("is_test"))
    title = job.get("title") or ("测试通知" if is_test else "告警")
    subject = job.get("subject") or ""
    detail = job.get("detail") or ""
    sev = job.get("severity") or "warning"
    sev_label = SEVERITY_LABELS.get(sev, "警告")
    action_label = ACTION_LABELS.get(action, "告警")
    kind = "test" if is_test else ("docker" if action.startswith("docker_") else "alert")
    kind_label = KIND_LABELS.get(kind, "告警")
    event_label = "测试消息" if is_test else action_label
    created = job.get("created_at")
    time_ts = int(created) if created is not None else int(now)
    time_text = _fmt_time(time_ts)
    lines = ["【脉搏 Maibo】%s" % event_label, title]
    if subject:
        lines.append("对象：%s" % subject)
    lines.append("严重程度：%s" % sev_label)
    lines.append("时间：%s" % time_text)
    if detail:
        lines.append(str(detail))
    text = "\n".join(lines)
    payload = {
        "source": "maibo",
        "version": VERSION,
        "event": action,
        "event_label": event_label,
        "kind": kind,
        "kind_label": kind_label,
        "event_id": job.get("event_id"),
        "severity": sev,
        "severity_label": sev_label,
        "title": title,
        "subject": subject,
        "detail": str(detail),
        "triggered_at": created,
        "sent_at": int(now),
        "text": text,
    }
    if is_test:
        payload["test"] = True
    template, color = _message_theme(action, sev)
    header_title = "脉搏 Maibo · " + event_label
    card = _build_feishu_card(
        header_title, template, title, detail, subject, sev_label, time_text, is_test)
    html = _build_email_html(
        title, event_label, subject, sev_label, time_text, detail, is_test, color)
    subject_line = "[脉搏] 测试通知" if is_test else "[脉搏] %s · %s" % (action_label, title)
    return {"subject": subject_line, "text": text, "payload": payload, "card": card, "html": html}


TEST_MESSAGE_SAMPLE = {
    "title": "测试通知",
    "subject": "CPU 温度（示例）",
    "detail": "这是一条测试消息，用于确认通知渠道配置可用；真实告警会显示当前值、阈值与持续时间。",
}


def _test_job(now):
    """测试消息与测试记录共用的唯一任务样例（消息构建与日志写入同源）。"""
    now_i = int(now)
    return {
        "event_id": None,
        "action": "test",
        "severity": "severe",
        "title": TEST_MESSAGE_SAMPLE["title"],
        "subject": TEST_MESSAGE_SAMPLE["subject"],
        "detail": TEST_MESSAGE_SAMPLE["detail"],
        "created_at": now_i,
    }


def _build_test_message(now):
    now_i = int(now)
    return _build_message(_test_job(now_i), now_i)


_SENDERS = {
    "feishu": _send_feishu,
    "email": _send_email,
    "webhook": _send_webhook,
}


# ---------- 通知器 ----------


class Notifier:
    """通知器：通知任务队列、后台发送线程、失败重试与发送记录。"""
    def __init__(self, paths, settings):
        self.paths = paths
        self.settings = settings
        self.db_path = Path(paths.db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.secrets = NotifySecretsStore(paths.notify_secrets_path)
        self._lock = threading.Lock()
        self._work_lock = threading.Lock()
        self._epoch = 0
        self._feishu_auth = None
        self._feishu_auth_lock = threading.Lock()
        self._queue = deque()
        self._cv = threading.Condition()
        self._stop = threading.Event()
        self._thread = None
        self._config = _clone(DEFAULT_NOTIFY_CONFIG)
        try:
            loaded = (settings.load() or {}).get("notify")
            if loaded:
                self._config = sanitize_notify_config(loaded)
        except Exception:
            log.warning("读取通知设置失败，使用默认值")
        self._open_db()
        try:
            with self._lock:
                with self._conn:
                    self._prune_locked(int(time.time()))
        except sqlite3.Error as exc:
            log.warning("初始化通知表清理失败（不影响启动）：%s", exc)

    def _connect_db(self):
        self._conn = sqlite3.connect(str(self.db_path), timeout=5, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        try:
            self._conn.execute("PRAGMA journal_mode=WAL")
            self._conn.execute("PRAGMA synchronous=NORMAL")
        except sqlite3.Error:
            pass
        with self._conn:
            ensure_notify_tables(self._conn)
        run_migrations(self._conn)

    def _open_db(self):
        try:
            self._connect_db()
        except sqlite3.DatabaseError as exc:
            if not is_corrupt_db_error(exc):
                raise
            try:
                self._conn.close()
            except sqlite3.Error:
                pass
            moved = quarantine_corrupt_db(self.db_path)
            log.error("通知库文件损坏，已隔离重建：%s（%s；原文件：%s）", self.db_path, exc, moved or "隔离失败")
            self._connect_db()

    def close(self):
        self.stop()
        with self._lock:
            try:
                self._conn.close()
            except sqlite3.Error:
                pass

    # ---------- 生命周期 ----------

    def start(self):
        if self._thread is not None and self._thread.is_alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._worker_loop, name="maibo-notify", daemon=True)
        self._thread.start()

    def stop(self):
        self._stop.set()
        with self._cv:
            self._cv.notify_all()
        t = self._thread
        if t is not None and t.is_alive():
            t.join(timeout=3)
        self._thread = None

    def _worker_loop(self):
        while not self._stop.is_set():
            try:
                self.process_pending()
            except Exception:
                log.exception("通知发送循环异常")
            with self._cv:
                if self._stop.is_set():
                    break
                self._cv.wait(timeout=5.0)

    # ---------- 设置与凭据 ----------

    def apply_settings(self, notify_cfg=None):
        try:
            cfg = sanitize_notify_config(notify_cfg or {})
        except ValueError:
            return
        with self._lock:
            self._config = cfg

    def _config_copy(self):
        with self._lock:
            return _clone(self._config)

    # ---------- 飞书一键授权（设备流） ----------

    @staticmethod
    def _feishu_auth_public(sess, now=None):
        if not sess:
            return {"status": "idle"}
        now = now if now is not None else time.time()
        remaining = max(0, int(sess.get("expires_at", 0) - now))
        status = sess.get("status") or "pending"
        if status == "pending" and remaining <= 0:
            status = "expired"
        out = {"status": status,
               "interval": int(sess.get("interval") or FEISHU_AUTH_INTERVAL_DEFAULT),
               "expires_in": remaining}
        if status == "expired":
            out["error"] = "授权链接已过期，请重新发起"
        elif sess.get("error"):
            out["error"] = sess["error"]
        return out

    def feishu_auth_start(self, brand="feishu"):
        """发起一键授权：返回飞书授权链接，用户确认后由 feishu_auth_poll 完成绑定。"""
        brand = brand if brand in ("feishu", "lark") else "feishu"
        reg = feishu_registration_begin(brand=brand)
        sess = {
            "device_code": reg["device_code"],
            "user_code": reg["user_code"],
            "verification_uri_complete": reg["verification_uri_complete"],
            "interval": reg["interval"],
            "status": "pending",
            "expires_at": time.time() + reg["expires_in"],
            "brand": brand,
            "last_poll": 0.0,
            "error": "",
        }
        with self._feishu_auth_lock:
            self._feishu_auth = sess
        return {"ok": True,
                "verification_uri_complete": reg["verification_uri_complete"],
                "user_code": reg["user_code"],
                "expires_in": reg["expires_in"],
                "interval": reg["interval"]}

    def feishu_auth_poll(self):
        now = time.time()
        with self._feishu_auth_lock:
            sess = self._feishu_auth
            if not sess:
                return {"status": "idle"}
            if sess.get("status") in ("denied", "expired", "error", "success"):
                return self._feishu_auth_public(sess, now)
            if now >= sess.get("expires_at", 0):
                sess["status"] = "expired"
                sess["error"] = "授权链接已过期，请重新发起"
                return self._feishu_auth_public(sess, now)
            if now - sess.get("last_poll", 0.0) < sess.get("interval", FEISHU_AUTH_INTERVAL_DEFAULT):
                return self._feishu_auth_public(sess, now)
            sess["last_poll"] = now
            device_code = sess["device_code"]
            brand = sess.get("brand") or "feishu"
        try:
            res = feishu_registration_poll(device_code, brand=brand)
        except NotifyError as exc:
            msg = str(exc)
            transient = ("无法连接" in msg or "超时" in msg or "返回为空" in msg)
            with self._feishu_auth_lock:
                if self._feishu_auth is sess:
                    if not transient:
                        sess["status"] = "error"
                        sess["error"] = msg
                    out = self._feishu_auth_public(sess, now)
                    if transient:
                        out["status"] = "pending"
                        out["error"] = msg
                    return out
                return self._feishu_auth_public(self._feishu_auth, now)
        status = res.get("status")
        if status == "retry_lark":
            with self._feishu_auth_lock:
                if self._feishu_auth is sess:
                    sess["brand"] = "lark"
                    sess["last_poll"] = 0.0
                return self._feishu_auth_public(self._feishu_auth, now)
        if status != "success":
            with self._feishu_auth_lock:
                if self._feishu_auth is not sess:
                    return self._feishu_auth_public(self._feishu_auth, now)
                if status == "slow_down":
                    sess["interval"] = min(FEISHU_AUTH_POLL_MAX, int(sess.get("interval") or 5) + 5)
                    return self._feishu_auth_public(sess, now)
                if status == "pending":
                    return self._feishu_auth_public(sess, now)
                sess["status"] = "error" if status not in ("denied", "expired") else status
                sess["error"] = res.get("error") or "飞书授权未完成"
                return self._feishu_auth_public(sess, now)
        # 授权完成：先校验凭据完整，再写 0600 凭据文件与配置并启用渠道；配置失败则回滚凭据
        cid, csec = str(res.get("client_id") or ""), str(res.get("client_secret") or "")
        oid = str(res.get("open_id") or "")
        if not (cid and csec and oid):
            with self._feishu_auth_lock:
                if self._feishu_auth is sess:
                    sess["status"], sess["error"] = "error", "飞书授权返回不完整，请重试"
                return self._feishu_auth_public(self._feishu_auth, now)
        old_secrets = self.secrets.load()
        new_secrets = _clone(old_secrets)
        fe = new_secrets.setdefault("feishu", _empty_channel_secrets("feishu"))
        fe["app_id"] = cid[:128]
        fe["app_secret"] = csec[:512]
        fe["open_id"] = oid[:128]
        fe["brand"] = res.get("tenant_brand") if res.get("tenant_brand") in ("feishu", "lark") else "feishu"
        cfg = self._config_copy()
        cfg["channels"]["feishu"]["enabled"] = True
        try:
            self.secrets.save(new_secrets)
            try:
                updated = self.settings.update({"notify": cfg})
            except Exception:
                try:
                    self.secrets.save(old_secrets)
                except Exception:
                    log.exception("回滚飞书凭据失败")
                raise
            self._config = sanitize_notify_config((updated or {}).get("notify") or cfg)
        except Exception:
            log.exception("保存飞书授权失败")
            with self._feishu_auth_lock:
                if self._feishu_auth is sess:
                    sess["status"] = "error"
                    sess["error"] = "保存飞书授权失败，请重试"
                return self._feishu_auth_public(self._feishu_auth, now)
        with self._feishu_auth_lock:
            if self._feishu_auth is sess:
                sess["status"] = "success"
                sess["error"] = ""
            out = self._feishu_auth_public(self._feishu_auth, now)
        out["configured"] = True
        out["enabled"] = True
        return out

    def _active_channels(self, cfg, secrets):
        out = []
        for ch in CHANNELS:
            ch_cfg = cfg["channels"].get(ch) or {}
            if ch_cfg.get("enabled") and _is_configured(ch, ch_cfg, secrets.get(ch) or {}):
                out.append(ch)
        return out

    def describe(self):
        cfg = self._config_copy()
        secrets = self.secrets.load()
        channels = {}
        for ch in CHANNELS:
            info = _clone(cfg["channels"][ch])
            info["label"] = CHANNEL_LABELS[ch]
            info["configured"] = _is_configured(ch, cfg["channels"][ch], secrets.get(ch) or {})
            info.update(_describe_flags(ch, cfg["channels"][ch], secrets.get(ch) or {}))
            channels[ch] = info
        try:
            with self._lock:
                pending_jobs = int(self._conn.execute(
                    "SELECT COUNT(*) FROM notify_jobs WHERE status='pending'").fetchone()[0] or 0)
                total_jobs = int(self._conn.execute(
                    "SELECT COUNT(*) FROM notify_jobs").fetchone()[0] or 0)
        except sqlite3.Error:
            pending_jobs = 0
            total_jobs = 0
        return {
            "min_severity": cfg["min_severity"],
            "recovered": cfg["recovered"],
            "channels": channels,
            "severity_options": [
                {"key": k, "label": MIN_SEVERITY_LABELS[k]} for k in MIN_SEVERITY_CHOICES
            ],
            "channel_order": list(CHANNELS),
            "labels": {
                "channels": CHANNEL_LABELS,
                "actions": ACTION_LABELS,
                "kinds": KIND_LABELS,
                "job_status": JOB_STATUS_LABELS,
                "severities": SEVERITY_LABELS,
            },
            "pending_jobs": pending_jobs,
            "total_jobs": total_jobs,
            "retention": {
                "log_days": LOG_RETENTION_DAYS,
                "log_max": MAX_LOG_ROWS,
                "job_days": JOB_RETENTION_DAYS,
            },
            "max_attempts": MAX_ATTEMPTS,
        }

    def save(self, data):
        if not isinstance(data, dict):
            raise ValueError("请求体必须是 JSON 对象")
        unknown = set(data) - {"config", "secrets", "clear_secrets"}
        if unknown:
            raise ValueError("未知的通知设置项：%s" % ", ".join(sorted(unknown)))
        cur_cfg = self._config_copy()
        cur_secrets = self.secrets.load()
        new_cfg = cur_cfg
        new_secrets = _clone(cur_secrets)
        if "config" in data:
            if not isinstance(data["config"], dict):
                raise ValueError("通知配置必须是对象")
            new_cfg = sanitize_notify_config(data["config"], base=cur_cfg)
        clear = data.get("clear_secrets")
        if clear is not None:
            if not isinstance(clear, list):
                raise ValueError("clear_secrets 必须是渠道数组")
            for ch in clear:
                if ch not in CHANNELS:
                    raise ValueError("未知的通知渠道：%s" % ch)
                new_secrets[ch] = _empty_channel_secrets(ch)
                if ch == "email":
                    # 清除邮箱账号密码：同时清空并停用，避免残留半套配置
                    new_cfg["channels"]["email"]["enabled"] = False
                else:
                    new_cfg["channels"][ch]["enabled"] = False
        if "secrets" in data:
            patch = data["secrets"]
            if not isinstance(patch, dict):
                raise ValueError("凭据必须是对象")
            unknown_ch = set(patch) - set(CHANNELS)
            if unknown_ch:
                raise ValueError("未知的通知渠道：%s" % ", ".join(sorted(unknown_ch)))
            # 校验顺序与合并无关，先合并再整体校验
            for ch, val in patch.items():
                _apply_secrets_patch(ch, val, new_secrets[ch])
        for ch in CHANNELS:
            if new_cfg["channels"][ch].get("enabled"):
                if not _is_configured(ch, new_cfg["channels"][ch], new_secrets[ch]):
                    raise ValueError(_missing_message(ch))
        # 先写凭据，再写配置；配置写失败则回滚凭据
        self.secrets.save(new_secrets)
        try:
            updated = self.settings.update({"notify": new_cfg})
        except Exception:
            try:
                self.secrets.save(cur_secrets)
            except Exception:
                pass
            raise
        with self._lock:
            notify_cfg = (updated or {}).get("notify") or new_cfg
            self._config = sanitize_notify_config(notify_cfg)
        return self.describe()

    # ---------- 任务提交 ----------

    def submit(self, action, payload):
        if action not in NOTIFY_ACTIONS or not isinstance(payload, dict):
            return None
        if payload.get("record_only"):
            return None
        cfg = self._config_copy()
        if action == "alert_recover" and not cfg.get("recovered"):
            return None
        sev = payload.get("severity") or "warning"
        min_sev = cfg.get("min_severity") or "severe"
        if SEVERITY_RANK.get(sev, 1) < SEVERITY_RANK.get(min_sev, 3):
            return None
        secrets = self.secrets.load()
        if not self._active_channels(cfg, secrets):
            return None
        event_id = payload.get("id")
        try:
            event_id_int = int(event_id) if event_id is not None else None
        except (TypeError, ValueError):
            event_id_int = None
        title = str(payload.get("title") or "告警")
        subject = payload.get("subject")
        detail = payload.get("detail") or ""
        if action == "alert_escalate":
            title = "%s（升级为%s）" % (title, SEVERITY_LABELS.get(sev, "严重"))
        elif action == "alert_recover":
            title = "%s 已恢复" % title
            if not detail:
                detail = "条件已恢复正常。"
        key_part = event_id_int if event_id_int is not None else payload.get("started_at")
        job_key = "%s|%s|%s" % (key_part if key_part is not None else 0, action, sev)
        now_i = int(time.time())
        with self._lock:
            with self._conn:
                cur = self._conn.execute(
                    "INSERT OR IGNORE INTO notify_jobs(job_key, event_id, action, severity, "
                    "title, subject, detail, status, attempts, next_attempt_at, delivered, "
                    "created_at) VALUES (?,?,?,?,?,?,?,'pending',0,?, '', ?)",
                    (job_key, event_id_int, action, sev, title[:200],
                     (str(subject)[:200] if subject else None),
                     str(detail)[:500], now_i, now_i))
                job_id = cur.lastrowid if cur.rowcount else None
        if job_id:
            with self._cv:
                self._cv.notify()
        return job_id

    def process_pending(self, now=None):
        """处理到期的待发送任务；返回本轮处理的任务数（供后台线程与测试调用）。"""
        now_i = int(now if now is not None else time.time())
        if not self._work_lock.acquire(False):
            return 0
        try:
            epoch = self._epoch
            cfg = self._config_copy()
            secrets = self.secrets.load()
            with self._lock:
                try:
                    rows = self._conn.execute(
                        "SELECT * FROM notify_jobs WHERE status='pending' AND next_attempt_at <= ? "
                        "ORDER BY id LIMIT 20", (now_i,)).fetchall()
                except sqlite3.Error as exc:
                    log.warning("读取通知任务失败：%s", exc)
                    return 0
            count = 0
            for row in rows:
                if self._epoch != epoch:
                    break
                try:
                    self._process_job(dict(row), cfg, secrets, now_i, epoch=epoch)
                except Exception:
                    log.exception("处理通知任务失败（#%s）", row["id"])
                count += 1
            try:
                with self._lock:
                    with self._conn:
                        self._prune_locked(now_i)
            except sqlite3.Error as exc:
                log.warning("清理通知记录失败：%s", exc)
            return count
        finally:
            self._work_lock.release()

    def _log_row(self, ts, kind, channel, ok, job, error=None):
        return (
            int(ts), kind, channel, 1 if ok else 0,
            job.get("event_id"), job.get("action"), job.get("severity"),
            str(job.get("title") or "")[:200],
            (str(job.get("subject"))[:200] if job.get("subject") else None),
            (str(job.get("detail") or "")[:300]),
            (str(error)[:200] if error else None),
        )

    def _process_job(self, job, cfg, secrets, now_i, epoch=None):
        job_id = job.get("id")
        epoch = self._epoch if epoch is None else epoch
        if self._epoch != epoch:
            return
        active = self._active_channels(cfg, secrets)
        if not active:
            with self._lock:
                if self._epoch != epoch:
                    return
                with self._conn:
                    self._conn.execute(
                        "UPDATE notify_jobs SET status='skipped', completed_at=?, "
                        "last_error=? WHERE id=?",
                        (now_i, "没有已开启且已配置的渠道", job_id))
            return
        try:
            delivered = json.loads(job.get("delivered") or "[]")
        except (TypeError, ValueError):
            delivered = []
        if not isinstance(delivered, list):
            delivered = []
        message = _build_message(job, now_i)
        last_error = None
        failed_any = False
        for ch in active:
            if ch in delivered:
                continue
            if self._epoch != epoch:
                return
            ch_cfg = cfg["channels"].get(ch) or {}
            ch_secrets = secrets.get(ch) or {}
            err = None
            try:
                _SENDERS[ch](ch_cfg, ch_secrets, message, now=now_i)
            except Exception as exc:
                err = _friendly_error(exc)
            ok = err is None
            with self._lock:
                if self._epoch != epoch:
                    return
                with self._conn:
                    log_kind = "docker" if str(job.get("action") or "").startswith("docker_") else "alert"
                    self._conn.execute(
                        "INSERT INTO notify_log(ts, kind, channel, ok, event_id, action, "
                        "severity, title, subject, detail, error) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                        self._log_row(now_i, log_kind, ch, ok, job, err))
                    if ok:
                        delivered.append(ch)
                        self._conn.execute(
                            "UPDATE notify_jobs SET delivered=? WHERE id=?",
                            (json.dumps(delivered), job_id))
            if not ok:
                failed_any = True
                last_error = err
        remaining = [c for c in active if c not in delivered]
        attempts = int(job.get("attempts") or 0) + 1
        with self._lock:
            if self._epoch != epoch:
                return
            with self._conn:
                if not failed_any and not remaining:
                    self._conn.execute(
                        "UPDATE notify_jobs SET status='sent', attempts=?, completed_at=?, "
                        "last_error=NULL WHERE id=?", (attempts, now_i, job_id))
                elif failed_any:
                    if attempts >= MAX_ATTEMPTS:
                        self._conn.execute(
                            "UPDATE notify_jobs SET status='failed', attempts=?, "
                            "completed_at=?, last_error=? WHERE id=?",
                            (attempts, now_i, last_error, job_id))
                    else:
                        backoff = RETRY_BACKOFF[min(attempts - 1, len(RETRY_BACKOFF) - 1)]
                        self._conn.execute(
                            "UPDATE notify_jobs SET status='pending', attempts=?, "
                            "next_attempt_at=?, last_error=? WHERE id=?",
                            (attempts, now_i + backoff, last_error, job_id))
                else:
                    # 仍有渠道未尝试但本轮未失败（极少见）：下一轮继续
                    self._conn.execute(
                        "UPDATE notify_jobs SET status='pending', attempts=?, "
                        "next_attempt_at=? WHERE id=?", (attempts, now_i + 60, job_id))

    # ---------- 发送测试 ----------

    def test(self, channel):
        if channel not in CHANNELS:
            raise ValueError("channel 只能是 feishu / email / webhook")
        cfg = self._config_copy()
        secrets = self.secrets.load()
        ch_cfg = cfg["channels"].get(channel) or {}
        ch_secrets = secrets.get(channel) or {}
        if not _is_configured(channel, ch_cfg, ch_secrets):
            if channel == "feishu":
                msg = "请先完成飞书一键授权，或填写并保存群机器人 Webhook 地址"
            elif channel == "webhook":
                msg = "请先填写并保存 Webhook 地址"
            else:
                msg = "请先填写并保存邮件服务器、发件人与收件人"
            return {"ok": False, "channel": channel, "error": msg}
        now_i = int(time.time())
        epoch = self._epoch
        job = _test_job(now_i)
        message = _build_message(job, now_i)
        err = None
        try:
            _SENDERS[channel](ch_cfg, ch_secrets, message, now=now_i)
        except Exception as exc:
            err = _friendly_error(exc)
        ok = err is None
        try:
            with self._lock:
                if self._epoch != epoch:
                    return {"ok": ok, "channel": channel, "error": err}
                with self._conn:
                    self._conn.execute(
                        "INSERT INTO notify_log(ts, kind, channel, ok, event_id, action, "
                        "severity, title, subject, detail, error) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                        self._log_row(now_i, "test", channel, ok, job, err))
                    self._prune_locked(now_i)
        except sqlite3.Error as exc:
            log.warning("记录发送测试失败：%s", exc)
        return {"ok": ok, "channel": channel, "error": err}

    # ---------- 发送记录与清理 ----------

    @staticmethod
    def _decorate_log_row(row):
        d = dict(row)
        d["ok"] = bool(d.get("ok"))
        d["channel_label"] = CHANNEL_LABELS.get(d.get("channel"), d.get("channel") or "")
        d["kind_label"] = KIND_LABELS.get(d.get("kind"), d.get("kind") or "")
        d["action_label"] = ACTION_LABELS.get(d.get("action"), d.get("action") or "")
        if d.get("action") == "test":
            d["severity_label"] = "测试"
        else:
            d["severity_label"] = SEVERITY_LABELS.get(d.get("severity"), d.get("severity") or "")
        return d

    def log_rows(self, limit=100, offset=0, channel=None, result=None):
        try:
            limit = max(1, min(200, int(limit)))
        except (TypeError, ValueError):
            limit = 100
        try:
            offset = max(0, int(offset))
        except (TypeError, ValueError):
            offset = 0
        ch = channel if channel in CHANNELS else None
        res = result if result in ("ok", "fail") else None
        where = []
        args = []
        if ch:
            where.append("channel=?")
            args.append(ch)
        if res == "ok":
            where.append("ok=1")
        elif res == "fail":
            where.append("ok=0")
        where_sql = (" WHERE " + " AND ".join(where)) if where else ""
        try:
            with self._lock:
                rows = self._conn.execute(
                    "SELECT id, ts, kind, channel, ok, event_id, action, severity, title, "
                    "subject, detail, error FROM notify_log" + where_sql +
                    " ORDER BY ts DESC, id DESC LIMIT ? OFFSET ?",
                    args + [limit, offset]).fetchall()
                total = self._conn.execute(
                    "SELECT COUNT(*) FROM notify_log" + where_sql, args).fetchone()[0]
                all_total = self._conn.execute("SELECT COUNT(*) FROM notify_log").fetchone()[0]
                latest_row = self._conn.execute(
                    "SELECT id, ts, kind, channel, ok, action, severity, title, subject "
                    "FROM notify_log ORDER BY ts DESC, id DESC LIMIT 1").fetchone()
        except sqlite3.Error as exc:
            log.warning("读取通知发送记录失败：%s", exc)
            rows = []
            total = 0
            all_total = 0
            latest_row = None
        items = [self._decorate_log_row(r) for r in rows]
        latest = self._decorate_log_row(latest_row) if latest_row is not None else None
        total_i = int(total or 0)
        all_total_i = int(all_total or 0)
        return {
            "items": items,
            "total": total_i,
            "all_total": all_total_i,
            "latest": latest,
            "offset": offset,
            "limit": limit,
            "has_more": (offset + len(items)) < total_i,
            "channel": ch or "",
            "result": res or "",
            "retention_days": LOG_RETENTION_DAYS,
            "max_rows": MAX_LOG_ROWS,
        }

    def event_deliveries(self, event_id, limit=50):
        """某条告警 / 事件对应的外部通知投递记录（仅管理员接口使用）。"""
        try:
            eid = int(event_id)
        except (TypeError, ValueError):
            return {"items": [], "pending": []}
        items = []
        pending = []
        try:
            with self._lock:
                rows = self._conn.execute(
                    "SELECT id, ts, channel, ok, action, severity, title, subject, error "
                    "FROM notify_log WHERE event_id=? ORDER BY ts DESC, id DESC LIMIT ?",
                    (eid, max(1, min(100, int(limit or 50))))).fetchall()
                jobs = self._conn.execute(
                    "SELECT action, severity, attempts, next_attempt_at, last_error "
                    "FROM notify_jobs WHERE event_id=? AND status='pending' "
                    "ORDER BY next_attempt_at ASC LIMIT 10", (eid,)).fetchall()
        except sqlite3.Error as exc:
            log.warning("读取事件通知记录失败：%s", exc)
            rows = []
            jobs = []
        for r in rows:
            items.append(self._decorate_log_row(r))
        for j in jobs:
            d = dict(j)
            d["action_label"] = ACTION_LABELS.get(d.get("action"), d.get("action") or "")
            d["severity_label"] = SEVERITY_LABELS.get(d.get("severity"), d.get("severity") or "")
            pending.append(d)
        return {"items": items, "pending": pending}

    def _prune_locked(self, now=None):
        now = int(now or time.time())
        self._conn.execute(
            "DELETE FROM notify_log WHERE ts < ?",
            (now - LOG_RETENTION_DAYS * 86400,))
        self._conn.execute(
            "DELETE FROM notify_log WHERE id IN ("
            "SELECT id FROM notify_log ORDER BY id DESC LIMIT -1 OFFSET ?)",
            (MAX_LOG_ROWS,))
        self._conn.execute(
            "DELETE FROM notify_jobs WHERE status IN ('sent','failed','skipped') "
            "AND COALESCE(completed_at, created_at) < ?",
            (now - JOB_RETENTION_DAYS * 86400,))

    def clear_all(self):
        try:
            with self._lock:
                # 递增清理代次：正在发送中的任务即使随后返回，也不会把日志或任务写回刚清空的表
                self._epoch += 1
                with self._conn:
                    jobs = self._conn.execute(
                        "SELECT COUNT(*) FROM notify_jobs").fetchone()[0]
                    rows = self._conn.execute(
                        "SELECT COUNT(*) FROM notify_log").fetchone()[0]
                    self._conn.execute("DELETE FROM notify_jobs")
                    self._conn.execute("DELETE FROM notify_log")
                vacuum_ok = True
                try:
                    self._conn.execute("VACUUM")
                except sqlite3.Error:
                    vacuum_ok = False
            return {"scope": "notify", "jobs": int(jobs or 0),
                    "log": int(rows or 0), "vacuum": vacuum_ok}
        except sqlite3.Error:
            log.exception("清空通知记录失败")
            raise
