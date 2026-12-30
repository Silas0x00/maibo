"""系统事件表（最小事件源）：告警触发 / 升级 / 恢复、系统重启、阵列状态变化。

独立 SQLite 表 system_events，与历史 / 告警同库。
- 仅记录事实与时间，不做推断；
- 仅记录模式的告警不写入事件表（不打扰、不进「最近变化」）；
- 保留近 365 天且最多 1000 条。
"""
import logging
import sqlite3
import threading
import time
from pathlib import Path

from .history import is_corrupt_db_error, quarantine_corrupt_db
from .rules import SEVERITY_LABELS
from .schema import run_migrations

log = logging.getLogger("maibo.events")

MAX_EVENTS = 1000
RETENTION_DAYS = 365

EVENT_TYPES = (
    "alert_trigger", "alert_escalate", "alert_recover",
    "reboot",
    "array_degraded", "array_recovered",
    "array_sync_start", "array_sync_done",
    "docker_start", "docker_die", "docker_stop",
    "docker_restart", "docker_oom", "docker_health",
)
ALERT_EVENT_TYPES = ("alert_trigger", "alert_escalate", "alert_recover")
DOCKER_EVENT_TYPES = ("docker_start", "docker_die", "docker_stop",
                      "docker_restart", "docker_oom", "docker_health")

TYPE_LABELS = {
    "alert_trigger": "告警触发",
    "alert_escalate": "告警升级",
    "alert_recover": "告警恢复",
    "reboot": "系统重启",
    "array_degraded": "阵列降级",
    "array_recovered": "阵列恢复",
    "array_sync_start": "阵列同步开始",
    "array_sync_done": "阵列同步完成",
    "docker_start": "容器启动",
    "docker_die": "容器停止",
    "docker_stop": "容器已停止",
    "docker_restart": "容器重启",
    "docker_oom": "容器内存耗尽",
    "docker_health": "容器健康变化",
}
LEVEL_LABELS = {"info": "信息", "notice": "留意", "alert": "注意"}

DDL = """
CREATE TABLE IF NOT EXISTS system_events(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL,
    level TEXT NOT NULL DEFAULT 'info',
    severity TEXT,
    title TEXT NOT NULL,
    subject TEXT,
    detail TEXT,
    entity_kind TEXT,
    entity_id TEXT,
    source_id TEXT,
    created_at INTEGER NOT NULL
)
"""


class SystemEvents:
    """系统事件表：告警与容器事件的写入、查询、清理与保留期维护。"""

    def __init__(self, db_path):
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._open_db()
        try:
            with self._lock:
                with self._conn:
                    self._prune_locked()
        except sqlite3.Error as exc:
            log.warning("初始化系统事件表清理失败（不影响启动）：%s", exc)

    def _connect_db(self):
        self._conn = sqlite3.connect(str(self.db_path), timeout=5,
                                     check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        try:
            self._conn.execute("PRAGMA journal_mode=WAL")
            self._conn.execute("PRAGMA synchronous=NORMAL")
        except sqlite3.Error:
            pass
        with self._conn:
            self._conn.execute(DDL)
            self._conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_events_created ON system_events(created_at)")
            self._conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_events_type ON system_events(type)")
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
            log.error("系统事件库文件损坏，已隔离重建：%s（%s；原文件：%s）",
                      self.db_path, exc, moved or "隔离失败")
            self._connect_db()

    # 说明：__init__ 里先建连接再处理损坏隔离，保持与其他模块一致的顺序
    def close(self):
        with self._lock:
            try:
                self._conn.close()
            except sqlite3.Error:
                pass

    def _prune_locked(self, now=None):
        now = int(now or time.time())
        self._conn.execute(
            "DELETE FROM system_events WHERE created_at < ?",
            (now - RETENTION_DAYS * 86400,))
        self._conn.execute(
            "DELETE FROM system_events WHERE id IN ("
            "SELECT id FROM system_events ORDER BY id DESC LIMIT -1 OFFSET ?)",
            (MAX_EVENTS,))

    def add(self, etype, title, detail="", level="info", severity=None,
            subject=None, entity_kind=None, entity_id=None, source_id=None, now=None):
        """写入一条系统事件；未知类型直接拒绝（调用方多为钩子，异常会被吞并记日志）。"""
        if etype not in EVENT_TYPES:
            raise ValueError("未知的系统事件类型：%s" % etype)
        if level not in LEVEL_LABELS:
            level = "info"
        ts = int(now if now is not None else time.time())
        with self._lock:
            with self._conn:
                cur = self._conn.execute(
                    "INSERT INTO system_events(type, level, severity, title, subject, detail, "
                    "entity_kind, entity_id, source_id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
                    (etype, level, severity, str(title or "")[:200],
                     (str(subject)[:200] if subject else None),
                     (str(detail or "")[:500]),
                     (str(entity_kind)[:32] if entity_kind else None),
                     (str(entity_id)[:128] if entity_id else None),
                     (str(source_id)[:64] if source_id else None), ts))
                event_id = cur.lastrowid
                self._prune_locked(ts)
        return event_id

    def record_alert(self, action, payload):
        """告警引擎事件钩子：把非仅记录告警的触发 / 升级 / 恢复写入系统事件。"""
        if action not in ALERT_EVENT_TYPES or not isinstance(payload, dict):
            return None
        if payload.get("record_only"):
            return None
        sev = payload.get("severity") or "warning"
        sev_label = SEVERITY_LABELS.get(sev, "警告")
        title = str(payload.get("title") or "告警")
        subject = payload.get("subject")
        if action == "alert_trigger":
            etype = "alert_trigger"
            level = "alert" if sev in ("critical", "severe") else "notice"
            out_title = title
            detail = payload.get("detail") or ""
        elif action == "alert_escalate":
            etype = "alert_escalate"
            level = "alert"
            out_title = "%s（升级为%s）" % (title, sev_label)
            detail = payload.get("detail") or ""
        else:
            etype = "alert_recover"
            level = "info"
            out_title = "%s 已恢复" % title
            detail = "条件已恢复正常。"
        return self.add(
            etype, out_title, detail=detail, level=level, severity=sev,
            subject=subject, entity_kind=payload.get("kind"),
            entity_id=payload.get("subject_id"),
            source_id=str(payload.get("id")) if payload.get("id") is not None else None)

    @staticmethod
    def _row_dict(row):
        d = dict(row)
        d["type_label"] = TYPE_LABELS.get(d.get("type"), d.get("type") or "")
        d["level_label"] = LEVEL_LABELS.get(d.get("level"), "信息")
        return d

    def query(self, limit=50, since=None):
        try:
            limit = max(1, min(200, int(limit)))
        except (TypeError, ValueError):
            limit = 50
        try:
            with self._lock:
                total = self._conn.execute(
                    "SELECT COUNT(*) FROM system_events").fetchone()[0]
                if since:
                    rows = self._conn.execute(
                        "SELECT * FROM system_events WHERE created_at >= ? "
                        "ORDER BY created_at DESC, id DESC LIMIT ?",
                        (int(since), limit)).fetchall()
                else:
                    rows = self._conn.execute(
                        "SELECT * FROM system_events ORDER BY created_at DESC, id DESC LIMIT ?",
                        (limit,)).fetchall()
        except sqlite3.Error as exc:
            log.warning("读取系统事件失败：%s", exc)
            rows = []
            total = 0
        return {
            "events": [self._row_dict(r) for r in rows],
            "total": int(total or 0),
            "max_events": MAX_EVENTS,
            "retention_days": RETENTION_DAYS,
        }

    def between(self, start, end, limit=200):
        """按时间范围读取事件（升序，供事件回放时间线使用）。"""
        try:
            start_i, end_i = int(start), int(end)
            limit = max(1, min(500, int(limit)))
        except (TypeError, ValueError):
            return []
        try:
            with self._lock:
                rows = self._conn.execute(
                    "SELECT * FROM system_events WHERE created_at >= ? AND created_at <= ? "
                    "ORDER BY created_at ASC, id ASC LIMIT ?",
                    (start_i, end_i, limit)).fetchall()
        except sqlite3.Error as exc:
            log.warning("按范围读取系统事件失败：%s", exc)
            rows = []
        return [self._row_dict(r) for r in rows]

    def recent(self, limit=5, now=None):
        res = self.query(limit=limit)
        events = res.get("events") or []
        if now is not None:
            now_i = int(now)
            for ev in events:
                ev["ago_seconds"] = max(0, now_i - int(ev.get("created_at") or now_i))
        return events

    def count(self):
        try:
            with self._lock:
                return int(self._conn.execute(
                    "SELECT COUNT(*) FROM system_events").fetchone()[0] or 0)
        except sqlite3.Error:
            return 0

    def clear_all(self):
        try:
            with self._lock:
                with self._conn:
                    n = self._conn.execute(
                        "SELECT COUNT(*) FROM system_events").fetchone()[0]
                    self._conn.execute("DELETE FROM system_events")
                vacuum_ok = True
                try:
                    self._conn.execute("VACUUM")
                except sqlite3.Error:
                    vacuum_ok = False
            return {"scope": "events", "events": int(n or 0), "vacuum": vacuum_ok}
        except sqlite3.Error:
            log.exception("清空系统事件失败")
            raise

    def clear_alerts(self):
        """清空告警记录时同步删除来源为告警的系统事件。"""
        try:
            with self._lock:
                with self._conn:
                    cur = self._conn.execute(
                        "DELETE FROM system_events WHERE type IN (?,?,?)",
                        ALERT_EVENT_TYPES)
                    deleted = cur.rowcount or 0
            return deleted
        except sqlite3.Error:
            log.warning("清理告警来源的系统事件失败", exc_info=True)
            return 0
