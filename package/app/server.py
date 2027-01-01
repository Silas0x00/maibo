#!/usr/bin/env python3
"""脉搏 Maibo 服务入口：Unix Socket HTTP 服务 + 静态文件 + /api/*。

生产环境只监听 ${TRIM_APPDEST}/app.sock（由统一网关转发）；
本地调试：MAIBO_DEV=1 MAIBO_DATA_DIR=.tmp/dev python3 server.py（监听 127.0.0.1:8765）。
"""
import json
import logging
import mimetypes
import os
import posixpath
import re
import signal
import socketserver
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

APP_DIR = Path(__file__).resolve().parent
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

from maibo import VERSION  # noqa: E402
from maibo.alerts import MAX_EVENT_ID  # noqa: E402
from maibo.config import Paths, SettingsStore  # noqa: E402
from maibo.engine import Monitor  # noqa: E402
from maibo.history import RANGES  # noqa: E402
from maibo.notify import NotifyError  # noqa: E402

log = logging.getLogger("maibo.server")

MAX_BODY = 16 * 1024
ENTITY_KINDS = {"container", "process", "service", "alert", "disk", "iface", "gpu", "npu", "port"}
SAFE_ID = re.compile(r"^[A-Za-z0-9_.:@\-]{1,128}$")

# 路由表：path → handler 方法名；写接口标注是否仅管理员（权限口径集中在这里与各 handler 双保险）
GET_ROUTES = {
    "/api/snapshot": "_get_snapshot",
    "/api/history": "_get_history",
    "/api/history/export": "_get_history_export",
    "/api/alerts": "_get_alerts",
    "/api/alerts/export": "_get_alerts_export",
    "/api/alerts/heatmap": "_get_alerts_heatmap",
    "/api/notifications": "_get_notifications",
    "/api/events": "_get_events",
    "/api/capabilities": "_get_capabilities",
    "/api/data/stats": "_get_data_stats",
    "/api/rules": "_get_rules",
    "/api/settings": "_get_settings",
    "/api/notify": "_get_notify",
    "/api/notify/log": "_get_notify_log",
    "/api/notify/feishu/auth/status": "_get_feishu_auth_status",
    "/api/processes": "_get_processes",
    "/api/catalog": "_get_catalog",
    "/api/healthcheck": "_get_healthcheck",
    "/api/replay": "_get_replay",
    "/api/profile": "_get_profile",
    "/api/container/logs": "_get_container_logs",
    "/api/health": "_get_health",
}
POST_ROUTES = {
    "/api/notifications/read": ("_handle_notifications_read", False, ""),
    "/api/alerts/state": ("_handle_alert_state", True, "需要管理员权限才能处置告警"),
    "/api/data/clear": ("_handle_data_clear", True, "需要管理员权限才能清理数据"),
    "/api/notify/test": ("_handle_notify_test", True, "需要管理员权限才能配置通知"),
    "/api/notify/feishu/auth/start": ("_handle_feishu_auth_start", True, "需要管理员权限才能配置通知"),
}
PUT_ROUTES = {
    "/api/settings": ("_handle_settings_put", True, "需要管理员权限才能修改设置"),
    "/api/settings/theme": ("_handle_theme_put", False, ""),
    "/api/rules": ("_handle_rules_put", True, "需要管理员权限才能修改告警规则"),
    "/api/notify": ("_handle_notify_put", True, "需要管理员权限才能配置通知"),
}
CLEAR_SCOPES = ("alerts", "history", "reads", "events", "notify")


class MaiboHandler(BaseHTTPRequestHandler):
    """HTTP 请求处理器：提供页面静态资源与 /api/* 接口。"""

    server_version = "Maibo/" + VERSION
    sys_version = ""
    protocol_version = "HTTP/1.1"
    timeout = 65

    # ---------- 基础工具 ----------

    @property
    def mon(self):
        return self.server.monitor

    @property
    def dev(self):
        return self.server.dev_mode

    def log_message(self, fmt, *args):
        """屏蔽默认带客户端地址的访问日志（Unix Socket 无地址）；重要错误由 log_error 输出。"""
        log.debug("http: " + fmt, *args)

    def log_request(self, code="-", size="-"):
        try:
            status = int(code)
        except (TypeError, ValueError):
            status = 0
        if status >= 400 or self.dev:
            log.info("%s %s -> %s", getattr(self, "command", "-"),
                     (getattr(self, "path", "") or "").split("?")[0], code)

    def _headers(self, extra=None):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Frame-Options", "SAMEORIGIN")
        if getattr(self, "close_connection", False):
            self.send_header("Connection", "close")
        if extra:
            for k, v in extra.items():
                self.send_header(k, v)

    def _send(self, status, body, content_type, extra=None, head_only=False):
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self._headers(extra)
        self.end_headers()
        if not head_only and body:
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass

    def _send_json(self, status, obj, extra=None, head_only=False):
        raw = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        extra2 = {"Cache-Control": "no-store"}
        if extra:
            extra2.update(extra)
        self._send(status, raw, "application/json; charset=utf-8", extra2, head_only)

    def _error_json(self, status, message):
        self._send_json(status, {"error": message})

    def _send_text(self, status, text, head_only=False):
        self._send(status, text, "text/plain; charset=utf-8",
                   {"Cache-Control": "no-store"}, head_only)

    # ---------- 身份 ----------

    def _gateway_user(self):
        if self.dev:
            return {"uid": "dev", "name": "dev", "is_admin": True}
        uid = (self.headers.get("X-Trim-Userid") or "").strip()
        if not uid:
            return None
        return {
            "uid": uid[:64],
            "name": (self.headers.get("X-Trim-Username") or "")[:128],
            "is_admin": (self.headers.get("X-Trim-Isadmin") or "").strip().lower() == "true",
        }

    # ---------- 路径 ----------

    def _normalize_path(self, raw_path):
        path = unquote(urlsplit(raw_path).path)
        if "\x00" in path or "\\" in path:
            return None
        parts = path.split("/")
        if ".." in parts or "." in parts:
            return None
        norm = posixpath.normpath(path)
        if path.endswith("/") and not norm.endswith("/"):
            norm += "/"
        prefix = self.server.gateway_prefix.rstrip("/")
        if prefix and (norm == prefix or norm.startswith(prefix + "/")):
            norm = norm[len(prefix):] or "/"
        if self.dev and norm == "":
            return "/"
        return norm

    # ---------- 方法 ----------

    def do_HEAD(self):
        self._dispatch(head_only=True)

    def do_GET(self):
        self._dispatch(head_only=False)

    def do_POST(self):
        self._dispatch_post()

    def do_PUT(self):
        self._dispatch_put()

    def _dispatch_unsupported(self):
        self.close_connection = True
        user = self._gateway_user()
        if user is None:
            self._error_json(401, "未登录或缺少网关身份")
            return
        path = self._normalize_path(self.path)
        if path is None:
            self._error_json(400, "非法路径")
            return
        self._error_json(405, "不支持的请求方法")

    def do_DELETE(self):
        self._dispatch_unsupported()

    def do_PATCH(self):
        self._dispatch_unsupported()

    def do_OPTIONS(self):
        self._dispatch_unsupported()

    def _dispatch(self, head_only=False):
        user = self._gateway_user()
        if user is None:
            self.close_connection = True
            if head_only:
                self._send_text(401, "未登录或缺少网关身份", head_only=True)
            else:
                self._error_json(401, "未登录或缺少网关身份")
            return
        path = self._normalize_path(self.path)
        if path is None:
            self._send_text(400, "非法路径", head_only)
            return
        if path.startswith("/api/"):
            self._handle_api_get(path, user, head_only)
        else:
            self._serve_static(path, head_only)

    def _dispatch_put(self):
        # 写接口被拒绝时可能未读取请求体：一律关闭连接，防止残留字节污染 keep-alive
        self.close_connection = True
        user = self._gateway_user()
        if user is None:
            self._error_json(401, "未登录或缺少网关身份")
            return
        path = self._normalize_path(self.path)
        if path is None:
            self._error_json(400, "非法路径")
            return
        route = PUT_ROUTES.get(path)
        if route is None:
            self._error_json(405, "不支持的请求方法")
            return
        handler_name, admin_only, admin_msg = route
        if admin_only and not self._require_admin(user, admin_msg):
            return
        getattr(self, handler_name)(user)

    def _dispatch_post(self):
        # 写接口统一关闭连接，避免未读取的请求体污染 keep-alive
        self.close_connection = True
        user = self._gateway_user()
        if user is None:
            self._error_json(401, "未登录或缺少网关身份")
            return
        path = self._normalize_path(self.path)
        if path is None:
            self._error_json(400, "非法路径")
            return
        route = POST_ROUTES.get(path)
        if route is None:
            self._error_json(405, "不支持的请求方法")
            return
        handler_name, admin_only, admin_msg = route
        if admin_only and not self._require_admin(user, admin_msg):
            return
        getattr(self, handler_name)(user)

    # ---------- 路由 ----------

    def _require_admin(self, user, message):
        if user["is_admin"]:
            return True
        self._error_json(403, message)
        return False

    def _query(self):
        return parse_qs(urlsplit(self.path).query)

    def _handle_api_get(self, path, user, head_only):
        route = GET_ROUTES.get(path)
        if route is not None:
            getattr(self, route)(user, head_only)
            return
        if path.startswith("/api/entity/"):
            self._handle_entity_get(path, user, head_only)
            return
        self._error_json(404, "接口不存在")

    def _send_csv(self, res):
        extra = {
            "Cache-Control": "no-store",
            "Content-Disposition": 'attachment; filename="%s"' % res["filename"],
            "X-Maibo-Rows": str(res.get("rows", 0)),
            "X-Maibo-Truncated": "1" if res.get("truncated") else "0",
        }
        self._send(200, res["body"], "text/csv; charset=utf-8", extra)

    # ---------- GET ----------

    @staticmethod
    def _sanitize_settings(settings):
        """设置对外只暴露界面需要的字段：通知配置走 /api/notify（仅管理员），其余接口一律剔除。"""
        if not isinstance(settings, dict):
            return settings
        out = dict(settings)
        out.pop("notify", None)
        return out

    def _get_snapshot(self, user, head_only):
        snap = self.mon.snapshot()
        if isinstance(snap, dict) and isinstance(snap.get("settings"), dict):
            snap = dict(snap)
            snap["settings"] = self._sanitize_settings(snap["settings"])
        self._send_json(200, snap, head_only=head_only)

    def _get_processes(self, user, head_only):
        qs = self._query()
        sort = (qs.get("sort") or ["cpu"])[0]
        if sort not in ("cpu", "mem", "pid", "name"):
            self._error_json(400, "sort 只能是 cpu / mem / pid / name")
            return
        try:
            limit = int((qs.get("limit") or ["0"])[0])
        except ValueError:
            self._error_json(400, "limit 必须是数字")
            return
        if limit < 0:
            self._error_json(400, "limit 不能为负数")
            return
        data = self.mon.processes(sort=sort)
        items = data.get("items") or []
        truncated = False
        if limit > 0 and len(items) > min(limit, 5000):
            data["items"] = items[:min(limit, 5000)]
            data["shown"] = len(data["items"])
            truncated = True
        data["truncated"] = truncated
        self._send_json(200, data, head_only=head_only)

    def _get_history(self, user, head_only):
        qs = self._query()
        range_key = (qs.get("range") or ["1h"])[0]
        if range_key not in RANGES:
            self._error_json(400, "range 只能是 1h / 24h / 7d / 30d")
            return
        page = (qs.get("page") or [""])[0][:32]
        self._send_json(200, self.mon.history_query(range_key, page=page), head_only=head_only)

    def _get_history_export(self, user, head_only):
        qs = self._query()
        granularity = (qs.get("granularity") or ["hour"])[0]
        if granularity not in ("minute", "hour", "day"):
            self._error_json(400, "granularity 只能是 minute / hour / day")
            return
        try:
            res = self.mon.history_export(granularity)
        except ValueError as exc:
            self._error_json(400, str(exc))
            return
        except Exception:
            log.exception("导出历史聚合失败")
            self._error_json(500, "导出历史聚合失败")
            return
        self._send_csv(res)

    def _parse_alert_params(self, qs):
        try:
            days = int((qs.get("days") or ["30"])[0])
        except ValueError:
            days = 30
        days = max(1, min(365, days))
        try:
            limit = int((qs.get("limit") or ["100"])[0])
        except ValueError:
            limit = 100
        limit = max(1, min(500, limit))
        try:
            offset = int((qs.get("offset") or ["0"])[0])
        except ValueError:
            offset = 0
        offset = max(0, offset)
        raw_date = (qs.get("date") or [""])[0].strip()
        if raw_date and not re.match(r"^\d{4}-\d{2}-\d{2}$", raw_date):
            raise ValueError("date 必须是 YYYY-MM-DD")
        raw_month = (qs.get("month") or [""])[0].strip()
        if raw_month and not re.match(r"^\d{4}-\d{2}$", raw_month):
            raise ValueError("month 必须是 YYYY-MM")
        raw_year = (qs.get("year") or [""])[0].strip()
        if raw_year and not re.match(r"^\d{4}$", raw_year):
            raise ValueError("year 必须是 YYYY")
        rules = [r for r in (qs.get("rule") or [""])[0].split(",")
                 if re.match(r"^[a-z0-9_]{1,32}$", r.strip())]
        only_call = (qs.get("call") or [""])[0] in ("1", "true", "yes")
        return {"days": days, "limit": limit, "offset": offset, "raw_date": raw_date,
                "raw_month": raw_month, "raw_year": raw_year, "rules": rules,
                "only_call": only_call}

    def _get_alerts(self, user, head_only):
        qs = self._query()
        try:
            parsed = self._parse_alert_params(qs)
        except ValueError as exc:
            self._error_json(400, str(exc))
            return
        days, limit, offset = parsed["days"], parsed["limit"], parsed["offset"]
        raw_date, raw_month, raw_year = parsed["raw_date"], parsed["raw_month"], parsed["raw_year"]
        rules, only_call = parsed["rules"], parsed["only_call"]
        try:
            data = self.mon.alerts_query(days, limit=limit, offset=offset,
                                          date=raw_date or None, rules=rules,
                                          month=raw_month or None, year=raw_year or None,
                                          only_call=only_call)
        except ValueError as exc:
            self._error_json(400, str(exc))
            return
        self._send_json(200, data, head_only=head_only)

    def _get_alerts_export(self, user, head_only):
        qs = self._query()
        try:
            parsed = self._parse_alert_params(qs)
        except ValueError as exc:
            self._error_json(400, str(exc))
            return
        try:
            res = self.mon.alerts_export(
                days=parsed["days"], date=parsed["raw_date"] or None,
                rules=parsed["rules"], month=parsed["raw_month"] or None,
                year=parsed["raw_year"] or None, only_call=parsed["only_call"])
        except ValueError as exc:
            self._error_json(400, str(exc))
            return
        self._send_csv(res)

    def _get_notifications(self, user, head_only):
        qs = self._query()
        try:
            limit = int((qs.get("limit") or ["50"])[0])
        except ValueError:
            limit = 50
        limit = max(1, min(200, limit))
        try:
            offset = int((qs.get("offset") or ["0"])[0])
        except ValueError:
            offset = 0
        offset = max(0, offset)
        self._send_json(200, self.mon.notifications(limit=limit, offset=offset),
                        head_only=head_only)

    def _get_events(self, user, head_only):
        qs = self._query()
        try:
            limit = int((qs.get("limit") or ["50"])[0])
        except ValueError:
            limit = 50
        limit = max(1, min(200, limit))
        since = (qs.get("since") or [""])[0].strip()
        since_ts = None
        if since:
            try:
                since_ts = int(since)
            except ValueError:
                self._error_json(400, "since 必须是时间戳")
                return
        self._send_json(200, self.mon.events_query(limit=limit, since=since_ts),
                        head_only=head_only)

    def _get_capabilities(self, user, head_only):
        self._send_json(200, self.mon.capabilities_query(), head_only=head_only)

    def _get_data_stats(self, user, head_only):
        try:
            data = self.mon.data_stats()
        except Exception:
            log.exception("读取数据统计失败")
            self._error_json(500, "读取数据统计失败")
            return
        self._send_json(200, data, head_only=head_only)

    def _get_rules(self, user, head_only):
        self._send_json(200, {
            "rules": self.mon.alerts.rules(),
            "admin": user["is_admin"],
        }, head_only=head_only)

    def _get_alerts_heatmap(self, user, head_only):
        qs = self._query()
        raw_year = (qs.get("year") or [""])[0]
        year = None
        if raw_year:
            try:
                year = int(raw_year)
            except ValueError:
                self._error_json(400, "year 必须是年份数字")
                return
        try:
            data = self.mon.alerts_heatmap(year)
        except ValueError as exc:
            self._error_json(400, str(exc))
            return
        self._send_json(200, data, head_only=head_only)

    def _get_settings(self, user, head_only):
        self._send_json(200, {
            "settings": self._sanitize_settings(self.mon.settings.load()),
            "admin": user["is_admin"],
            "refresh_choices": [1, 2, 5, 10],
            "alert_profiles": [{"key": "quiet", "label": "安静"},
                               {"key": "standard", "label": "标准"}],
        }, head_only=head_only)

    def _get_notify(self, user, head_only):
        if not user["is_admin"]:
            # 非管理员只返回无权限标记，不暴露渠道是否配置等任何信息
            self._send_json(200, {"admin": False}, head_only=head_only)
            return
        data = self.mon.notify_describe()
        data["admin"] = True
        self._send_json(200, data, head_only=head_only)

    def _get_notify_log(self, user, head_only):
        if not self._require_admin(user, "需要管理员权限才能查看通知发送记录"):
            return
        qs = self._query()
        try:
            limit = int((qs.get("limit") or ["100"])[0])
        except ValueError:
            limit = 100
        limit = max(1, min(200, limit))
        try:
            offset = int((qs.get("offset") or ["0"])[0])
        except ValueError:
            offset = 0
        offset = max(0, min(1000000, offset))
        channel = (qs.get("channel") or [""])[0].strip()
        if channel not in ("feishu", "email", "webhook"):
            channel = ""
        result = (qs.get("result") or [""])[0].strip()
        if result not in ("ok", "fail"):
            result = ""
        try:
            data = self.mon.notify_log(limit=limit, offset=offset,
                                       channel=channel or None, result=result or None)
        except Exception:
            log.exception("读取通知发送记录失败")
            self._error_json(500, "读取通知发送记录失败")
            return
        self._send_json(200, data, head_only=head_only)

    def _get_feishu_auth_status(self, user, head_only):
        if not self._require_admin(user, "需要管理员权限才能配置通知"):
            return
        try:
            res = self.mon.notify_feishu_auth_poll()
        except Exception:
            log.exception("查询飞书授权状态失败")
            self._error_json(500, "查询飞书授权状态失败")
            return
        self._send_json(200, res, head_only=head_only)

    def _get_catalog(self, user, head_only):
        qs = self._query()
        include_df = (qs.get("df") or [""])[0] in ("1", "true", "yes")
        try:
            data = self.mon.catalog(include_df=include_df)
        except Exception:
            log.exception("读取服务目录失败")
            self._error_json(500, "读取服务目录失败")
            return
        self._send_json(200, data, head_only=head_only)

    def _get_healthcheck(self, user, head_only):
        try:
            data = self.mon.healthcheck()
        except Exception:
            log.exception("生成体检报告失败")
            self._error_json(500, "生成体检报告失败")
            return
        self._send_json(200, data, head_only=head_only)

    def _get_replay(self, user, head_only):
        qs = self._query()
        period = (qs.get("period") or ["24h"])[0]
        if period not in ("last_night", "today", "24h", "7d"):
            self._error_json(400, "period 只能是 last_night / today / 24h / 7d")
            return
        try:
            data = self.mon.replay(period=period)
        except ValueError as exc:
            self._error_json(400, str(exc))
            return
        except Exception:
            log.exception("读取事件回放失败")
            self._error_json(500, "读取事件回放失败")
            return
        self._send_json(200, data, head_only=head_only)

    def _get_profile(self, user, head_only):
        try:
            data = self.mon.profile()
        except Exception:
            log.exception("读取时段画像失败")
            self._error_json(500, "读取时段画像失败")
            return
        self._send_json(200, data, head_only=head_only)

    def _get_container_logs(self, user, head_only):
        if not self._require_admin(user, "需要管理员权限才能查看容器日志"):
            return
        qs = self._query()
        ident = (qs.get("id") or [""])[0]
        if not ident or not SAFE_ID.match(ident):
            self._error_json(400, "无效的容器标识")
            return
        try:
            tail = int((qs.get("tail") or ["100"])[0])
        except ValueError:
            self._error_json(400, "tail 必须是数字")
            return
        if tail < 1 or tail > 300:
            self._error_json(400, "tail 需在 1–300 之间")
            return
        try:
            res = self.mon.container_logs(ident, tail=tail)
        except Exception:
            log.exception("读取容器日志失败")
            self._error_json(500, "读取容器日志失败")
            return
        if res is None:
            self._error_json(404, "未找到该容器")
            return
        self._send_json(200, res, head_only=head_only)

    def _get_health(self, user, head_only):
        self._send_json(200, {"ok": True, "version": VERSION, "ts": int(time.time())},
                        head_only=head_only)

    def _handle_entity_get(self, path, user, head_only):
        rest = path[len("/api/entity/"):]
        parts = rest.split("/", 1)
        if len(parts) != 2:
            self._error_json(404, "未找到该对象")
            return
        kind, ident = parts[0], unquote(parts[1])
        if kind not in ENTITY_KINDS or not SAFE_ID.match(ident):
            self._error_json(400, "无效的对象标识")
            return
        result = self.mon.entity(kind, ident, admin=user["is_admin"])
        if result is None:
            self._error_json(404, "未找到该对象")
            return
        if kind == "process" and not user["is_admin"]:
            result = self._redact_process_entity(result)
        self._send_json(200, result, head_only=head_only)

    @staticmethod
    def _redact_process_entity(result):
        """非管理员只看程序名，不暴露命令行参数（可能含口令、token、连接串）。"""
        proc = result.get("process") if isinstance(result, dict) else None
        if not isinstance(proc, dict):
            return result
        out = dict(result)
        proc = dict(proc)
        parts = str(proc.get("cmdline") or "").split()
        if parts:
            proc["cmdline"] = parts[0] + (" …" if len(parts) > 1 else "")
        proc["cmdline_restricted"] = len(parts) > 1
        out["process"] = proc
        return out

    def _read_json_body(self):
        try:
            length = int(self.headers.get("Content-Length") or "0")
        except ValueError:
            return None, "Content-Length 无效"
        if length <= 0 or length > MAX_BODY:
            return None, "请求体过大或为空"
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return None, "请求体不是合法 JSON"
        if not isinstance(data, dict):
            return None, "请求体必须是 JSON 对象"
        return data, None

    def _handle_notifications_read(self, user):
        data, err = self._read_json_body()
        if err:
            self._error_json(400, err)
            return
        mark_all = data.get("all") is True
        ids = data.get("ids")
        if not mark_all:
            if not isinstance(ids, list) or not ids or len(ids) > 500:
                self._error_json(400, "请提供 ids 数组或 all=true")
                return
            for x in ids:
                if isinstance(x, bool) or not isinstance(x, (int, str)):
                    self._error_json(400, "ids 只能是数字")
                    return
                if isinstance(x, int):
                    ok_id = 1 <= x <= MAX_EVENT_ID
                else:
                    ok_id = False
                    if x.isascii() and x.isdigit() and 1 <= len(x) <= 18:
                        try:
                            ok_id = 1 <= int(x) <= MAX_EVENT_ID
                        except (ValueError, OverflowError):
                            ok_id = False
                if not ok_id:
                    self._error_json(400, "ids 只能是正整数")
                    return
        try:
            result = self.mon.mark_notifications_read(ids=ids, all=mark_all)
        except Exception:
            log.exception("标记通知已读失败")
            self._error_json(500, "标记已读失败")
            return
        log.info("notifications read by %s: marked=%s%s",
                 user.get("name") or user["uid"], result.get("marked"),
                 " (all)" if mark_all else "")
        self._send_json(200, result)

    def _handle_settings_put(self, user):
        if not user["is_admin"]:
            self._error_json(403, "需要管理员权限才能修改设置")
            return
        data, err = self._read_json_body()
        if err:
            self._error_json(400, err)
            return
        if isinstance(data, dict) and "notify" in data:
            # 通知配置必须走 /api/notify（Notifier.save 负责「启用前须已配置」校验与凭据分离）
            self._error_json(400, "通知配置请通过通知设置接口保存")
            return
        try:
            updated = self.mon.settings.update(data)
        except ValueError as exc:
            self._error_json(400, str(exc))
            return
        except OSError:
            log.exception("写入设置失败")
            self._error_json(500, "写入设置失败")
            return
        try:
            self.mon.apply_settings(updated)
        except Exception:
            log.exception("应用设置失败")
        log.info("settings updated by %s: refresh=%s collect=%s rules_overridden=%s",
                 user.get("name") or user["uid"], updated.get("refresh_interval"),
                 updated.get("collect"), sorted((updated.get("rule_overrides") or {}).keys()))
        self._send_json(200, {"settings": self._sanitize_settings(updated), "admin": True})

    def _handle_theme_put(self, user):
        """更新外观主题（所有登录用户可用，是唯一允许非管理员写入的设置项）。"""
        data, err = self._read_json_body()
        if err:
            self._error_json(400, err)
            return
        if set(data.keys()) != {"theme"}:
            self._error_json(400, "外观主题接口只接受 theme 字段")
            return
        try:
            updated = self.mon.settings.update({"theme": data.get("theme")})
        except ValueError as exc:
            self._error_json(400, str(exc))
            return
        except OSError:
            log.exception("写入外观主题失败")
            self._error_json(500, "写入外观主题失败")
            return
        log.info("theme updated by %s: %s",
                 user.get("name") or user["uid"], updated.get("theme"))
        self._send_json(200, {"theme": updated["theme"]})

    def _handle_rules_put(self, user):
        if not user["is_admin"]:
            self._error_json(403, "需要管理员权限才能修改告警规则")
            return
        data, err = self._read_json_body()
        if err:
            self._error_json(400, err)
            return
        if data.get("reset") is True:
            patch = {"rule_overrides": {}}
        else:
            overrides = data.get("overrides")
            if not isinstance(overrides, dict):
                self._error_json(400, "请提供 overrides 对象，或 {\"reset\": true}")
                return
            patch = {"rule_overrides": overrides}
        try:
            updated = self.mon.settings.update(patch)
        except ValueError as exc:
            self._error_json(400, str(exc))
            return
        except OSError:
            log.exception("写入告警规则失败")
            self._error_json(500, "写入告警规则失败")
            return
        try:
            self.mon.apply_settings(updated)
        except Exception:
            log.exception("应用告警规则失败")
            self._error_json(500, "应用告警规则失败")
            return
        log.info("alert rules updated by %s: %s", user.get("name") or user["uid"],
                 "reset" if data.get("reset") is True else sorted(
                     (updated.get("rule_overrides") or {}).keys()))
        self._send_json(200, {"rules": self.mon.alerts.rules(),
                              "rule_overrides": updated.get("rule_overrides") or {}})

    def _handle_notify_put(self, user):
        if not self._require_admin(user, "需要管理员权限才能配置通知"):
            return
        data, err = self._read_json_body()
        if err:
            self._error_json(400, err)
            return
        try:
            res = self.mon.notify_save(data)
        except ValueError as exc:
            self._error_json(400, str(exc))
            return
        except OSError:
            log.exception("保存通知设置失败")
            self._error_json(500, "保存通知设置失败")
            return
        except Exception:
            log.exception("保存通知设置失败")
            self._error_json(500, "保存通知设置失败")
            return
        log.info("notify settings updated by %s: severity=%s recovered=%s channels=%s cleared=%s",
                 user.get("name") or user["uid"], res.get("min_severity"),
                 res.get("recovered"),
                 sorted([k for k, v in (res.get("channels") or {}).items() if v.get("enabled")]),
                 sorted(data.get("clear_secrets") or []))
        res["admin"] = True
        self._send_json(200, res)

    def _handle_feishu_auth_start(self, user):
        if not self._require_admin(user, "需要管理员权限才能配置通知"):
            return
        try:
            res = self.mon.notify_feishu_auth_start()
        except NotifyError as exc:
            self._error_json(400, str(exc))
            return
        except Exception:
            log.exception("发起飞书授权失败")
            self._error_json(500, "发起飞书授权失败")
            return
        log.info("feishu auth started by %s", user.get("name") or user["uid"])
        self._send_json(200, res)

    def _handle_notify_test(self, user):
        if not self._require_admin(user, "需要管理员权限才能配置通知"):
            return
        data, err = self._read_json_body()
        if err:
            self._error_json(400, err)
            return
        channel = data.get("channel")
        if channel not in ("feishu", "email", "webhook"):
            self._error_json(400, "channel 只能是 feishu / email / webhook")
            return
        try:
            res = self.mon.notify_test(channel)
        except ValueError as exc:
            self._error_json(400, str(exc))
            return
        except Exception:
            log.exception("发送测试通知失败：%s", channel)
            self._error_json(500, "发送测试失败")
            return
        log.info("notify test by %s: channel=%s ok=%s",
                 user.get("name") or user["uid"], channel, bool(res.get("ok")))
        self._send_json(200, {"ok": bool(res.get("ok")), "channel": channel,
                              "error": res.get("error")})

    def _handle_alert_state(self, user):
        if not self._require_admin(user, "需要管理员权限才能处置告警"):
            return
        data, err = self._read_json_body()
        if err:
            self._error_json(400, err)
            return
        state = data.get("state")
        # 四态处置：handled 已处理 / watching 长期关注 / snoozed 稍后提醒 / cleared 恢复提醒
        # 旧值 dismissed / pinned 仍然接受，等价于 handled / watching
        if state not in ("handled", "watching", "snoozed", "cleared",
                         "dismissed", "pinned"):
            self._error_json(400, "state 只能是 handled / watching / snoozed / cleared")
            return
        snooze_minutes = data.get("snooze_minutes")
        if state == "snoozed" and snooze_minutes is None:
            self._error_json(400, "稍后提醒需要指定时长（snooze_minutes）")
            return
        raw_id = data.get("id")
        eid = None
        if isinstance(raw_id, int) and not isinstance(raw_id, bool):
            if 1 <= raw_id <= MAX_EVENT_ID:
                eid = raw_id
        elif isinstance(raw_id, str):
            if raw_id.isascii() and raw_id.isdigit() and 1 <= len(raw_id) <= 18:
                try:
                    parsed = int(raw_id)
                except (ValueError, OverflowError):
                    parsed = 0
                if 1 <= parsed <= MAX_EVENT_ID:
                    eid = parsed
        if eid is None:
            self._error_json(400, "缺少有效的告警编号")
            return
        try:
            res = self.mon.set_alert_state(eid, state, user=user.get("name") or user["uid"],
                                           snooze_minutes=snooze_minutes)
        except ValueError as exc:
            self._error_json(400, str(exc))
            return
        if res is None:
            self._error_json(404, "告警记录不存在")
            return
        log.info("alert #%s state=%s by %s", eid, state, user.get("name") or user["uid"])
        self._send_json(200, res)

    def _handle_data_clear(self, user):
        if not user["is_admin"]:
            self._error_json(403, "需要管理员权限才能清理数据")
            return
        data, err = self._read_json_body()
        if err:
            self._error_json(400, err)
            return
        scope = data.get("scope")
        if scope not in CLEAR_SCOPES:
            self._error_json(400, "scope 只能是 alerts / history / reads / events / notify")
            return
        try:
            res = self.mon.clear_data(scope)
        except ValueError as exc:
            self._error_json(400, str(exc))
            return
        except Exception:
            log.exception("清理数据失败")
            self._error_json(500, "清理数据失败")
            return
        log.info("data clear by %s: scope=%s result=%s",
                 user.get("name") or user["uid"], scope, res)
        self._send_json(200, {"ok": True, "result": res})

    # ---------- 静态文件 ----------

    def _serve_static(self, path, head_only):
        if path in ("/", ""):
            rel = "index.html"
        else:
            rel = path.lstrip("/")
            if rel.endswith("/"):
                rel += "index.html"
        if not rel or rel.startswith("api/"):
            self._send_text(404, "Not Found", head_only)
            return
        www = self.server.www_dir
        try:
            target = (www / rel).resolve()
            www_resolved = www.resolve()
            if os.path.commonpath([str(target), str(www_resolved)]) != str(www_resolved):
                self._send_text(403, "Forbidden", head_only)
                return
        except (OSError, ValueError):
            self._send_text(400, "Bad Request", head_only)
            return
        if not target.is_file():
            self._send_text(404, "Not Found", head_only)
            return
        try:
            body = target.read_bytes()
        except OSError:
            self._send_text(500, "读取文件失败", head_only)
            return
        suffix = target.suffix.lower()
        ctype = {
            ".html": "text/html; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".js": "application/javascript; charset=utf-8",
            ".png": "image/png",
            ".svg": "image/svg+xml",
            ".ico": "image/x-icon",
            ".json": "application/json; charset=utf-8",
            ".woff2": "font/woff2",
        }.get(suffix) or mimetypes.guess_type(str(target))[0] or "application/octet-stream"
        extra = {"Cache-Control": "no-cache"}
        if suffix in (".html",):
            extra["Cache-Control"] = "no-store"
            extra["Content-Security-Policy"] = (
                "default-src 'self'; style-src 'self' 'unsafe-inline'; "
                "img-src 'self' data:; connect-src 'self'; base-uri 'self'; form-action 'self'")
        elif suffix in (".css", ".js"):
            # 与 index.html 同源发布：每次协商缓存，避免升级后界面与脚本版本错配
            extra["Cache-Control"] = "no-cache"
        self._send(200, body, ctype, extra, head_only)


class _QuietErrorMixin:
    """客户端提前断开（BrokenPipe / ConnectionReset）时静默处理，不刷堆栈。"""

    def handle_error(self, request, client_address):
        exc = sys.exc_info()[1]
        if isinstance(exc, (BrokenPipeError, ConnectionResetError)):
            return
        log.exception("请求处理异常")


class ThreadingUnixHTTPServer(_QuietErrorMixin, socketserver.ThreadingMixIn,
                               socketserver.UnixStreamServer):
    """基于 Unix Socket 的多线程 HTTP 服务（fnOS 网关模式）。"""

    daemon_threads = True
    allow_reuse_address = True

    def server_bind(self):
        super().server_bind()
        # Unix Socket 路径也记录供清理
        self.server_name = "maibo"
        self.server_port = 0

    def get_request(self):
        request, _addr = super().get_request()
        return request, ("unix", 0)


class ThreadingDevHTTPServer(_QuietErrorMixin, ThreadingHTTPServer):
    """本地开发用的多线程 TCP HTTP 服务。"""

    daemon_threads = True
    allow_reuse_address = True


def _setup_logging():
    level = logging.DEBUG if os.environ.get("MAIBO_DEBUG") == "1" else logging.INFO
    logging.basicConfig(
        level=level,
        stream=sys.stderr,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S",
    )


LOG_MAX_BYTES = 5 * 1024 * 1024
LOG_BACKUPS = 3


def _rotate_logs(log_path, max_bytes=None, backups=None):
    """按体积轮转日志文件（.1 最新），保留 backups 份。"""
    log_path = Path(log_path)
    limit = LOG_MAX_BYTES if max_bytes is None else int(max_bytes)
    keep = LOG_BACKUPS if backups is None else int(backups)
    try:
        if not log_path.exists() or log_path.stat().st_size <= limit:
            return False
    except OSError:
        return False
    for handler in logging.getLogger().handlers:
        try:
            handler.flush()
        except Exception:
            pass
    try:
        for i in range(keep - 1, 0, -1):
            src = log_path.with_name("%s.%d" % (log_path.name, i))
            dst = log_path.with_name("%s.%d" % (log_path.name, i + 1))
            if src.exists():
                os.replace(str(src), str(dst))
        os.replace(str(log_path), str(log_path.with_name(log_path.name + ".1")))
        return True
    except OSError:
        log.warning("日志轮转失败：%s", log_path, exc_info=True)
        return False


def _reopen_stdio(log_path):
    """轮转后把 stdout / stderr 指向新的日志文件。"""
    try:
        fd = os.open(str(log_path), os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o644)
    except OSError:
        log.warning("重新打开日志文件失败：%s", log_path, exc_info=True)
        return False
    try:
        os.dup2(fd, 1)
        os.dup2(fd, 2)
    finally:
        if fd > 2:
            os.close(fd)
    return True


def _start_log_rotation(log_path):
    """仅当 stderr 确实写入 log_path（生产由 cmd/main 重定向）时启动运行期轮转。"""
    log_path = Path(log_path)
    try:
        st = log_path.stat()
        fd_st = os.fstat(2)
        if st.st_ino != fd_st.st_ino or st.st_dev != fd_st.st_dev:
            return None
    except OSError:
        return None

    def _loop():
        while True:
            time.sleep(60)
            try:
                if not log_path.exists():
                    _reopen_stdio(log_path)
                    continue
                if log_path.stat().st_size <= LOG_MAX_BYTES:
                    continue
                if not _rotate_logs(log_path):
                    continue
                _reopen_stdio(log_path)
                log.info("日志超过 %d MB，已轮转（保留 %d 份）",
                         LOG_MAX_BYTES // (1024 * 1024), LOG_BACKUPS)
            except Exception:
                log.warning("运行期日志轮转检查失败", exc_info=True)

    thread = threading.Thread(target=_loop, name="maibo-logrotate", daemon=True)
    thread.start()
    return thread


def main():
    """进程入口：初始化日志、路径与设置，启动监控线程和 HTTP 服务。"""
    _setup_logging()
    paths = Paths()
    paths.ensure_dirs()
    if not paths.dev:
        _start_log_rotation(paths.log_path)
    settings = SettingsStore(paths.settings_path)
    monitor = Monitor(paths, settings)
    monitor.start()

    if paths.dev:
        port = int(os.environ.get("MAIBO_PORT", "8765"))
        httpd = ThreadingDevHTTPServer(("127.0.0.1", port), MaiboHandler)
        log.info("Maibo %s dev server on http://127.0.0.1:%d%s/ (www=%s data=%s)",
                 VERSION, port, paths.gateway_prefix, paths.www_dir, paths.vardir)
    else:
        sock = paths.socket_path
        if sock.exists():
            try:
                sock.unlink()
            except OSError:
                log.warning("无法清理旧的 Socket：%s", sock)
        httpd = ThreadingUnixHTTPServer(str(sock), MaiboHandler)
        try:
            os.chmod(str(sock), 0o666)
        except OSError:
            log.warning("无法设置 Socket 权限：%s", sock)
        log.info("Maibo %s listening on unix:%s prefix=%s pid=%d",
                 VERSION, sock, paths.gateway_prefix, os.getpid())

    httpd.monitor = monitor
    httpd.dev_mode = paths.dev
    httpd.gateway_prefix = paths.gateway_prefix
    httpd.www_dir = paths.www_dir

    shutting = threading.Event()

    def _shutdown(signum, _frame):
        if shutting.is_set():
            return
        shutting.set()
        log.info("收到信号 %s，正在停止", signum)
        threading.Thread(target=httpd.shutdown, daemon=True).start()

    try:
        signal.signal(signal.SIGTERM, _shutdown)
        signal.signal(signal.SIGINT, _shutdown)
    except (ValueError, OSError):
        pass

    try:
        httpd.serve_forever(poll_interval=0.4)
    finally:
        try:
            httpd.server_close()
        except Exception:
            pass
        if not paths.dev:
            try:
                if paths.socket_path.exists():
                    paths.socket_path.unlink()
            except OSError:
                pass
        monitor.stop()
        log.info("Maibo 已停止")


if __name__ == "__main__":
    main()
