"""SQLite 结构版本与迁移（PRAGMA user_version）。

应用所有表位于同一个 SQLite 文件（历史 / 告警 / 系统事件）。
- 各模块启动时仍用 CREATE TABLE IF NOT EXISTS 建表并补列，保证新库与旧库都能直接打开；
- 本模块负责把旧库结构升级到 SCHEMA_VERSION，并记录版本号；
- 迁移必须幂等：重复执行不报错、不丢数据。
"""
import logging
import sqlite3

log = logging.getLogger("maibo.schema")

# v1：0.1.x 历史 + 告警基础表；v2：0.2.0 增加告警提醒方式列与系统事件表；
# v3：0.3.0 增加通知任务与发送记录表；v4：0.4.0 增加进程历史表
SCHEMA_VERSION = 4

NOTIFY_DDL = (
    """CREATE TABLE IF NOT EXISTS notify_jobs(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        job_key TEXT NOT NULL UNIQUE,
        event_id INTEGER,
        action TEXT NOT NULL,
        severity TEXT,
        title TEXT NOT NULL,
        subject TEXT,
        detail TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at INTEGER NOT NULL,
        delivered TEXT NOT NULL DEFAULT '',
        last_error TEXT,
        created_at INTEGER NOT NULL,
        completed_at INTEGER
    )""",
    "CREATE INDEX IF NOT EXISTS idx_notify_jobs_status ON notify_jobs(status, next_attempt_at)",
    """CREATE TABLE IF NOT EXISTS notify_log(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        kind TEXT NOT NULL DEFAULT 'alert',
        channel TEXT NOT NULL,
        ok INTEGER NOT NULL DEFAULT 0,
        event_id INTEGER,
        action TEXT,
        severity TEXT,
        title TEXT,
        subject TEXT,
        detail TEXT,
        error TEXT
    )""",
    "CREATE INDEX IF NOT EXISTS idx_notify_log_ts ON notify_log(ts)",
)


def ensure_notify_tables(conn):
    """创建通知任务与发送记录表（幂等，旧库可直接升级）。"""
    for stmt in NOTIFY_DDL:
        conn.execute(stmt)


PROCESS_HISTORY_DDL = (
    """CREATE TABLE IF NOT EXISTS process_history(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        pid INTEGER NOT NULL,
        name TEXT NOT NULL,
        cpu_pct REAL,
        mem_bytes INTEGER
    )""",
    "CREATE INDEX IF NOT EXISTS idx_proc_hist_ts ON process_history(ts)",
    "CREATE INDEX IF NOT EXISTS idx_proc_hist_pid ON process_history(pid, ts)",
)


def ensure_process_history_table(conn):
    """创建进程历史表（幂等，旧库可直接升级）。"""
    for stmt in PROCESS_HISTORY_DDL:
        conn.execute(stmt)


def current_version(conn):
    """读取 SQLite 的 PRAGMA user_version；读取失败返回 0。"""
    try:
        row = conn.execute("PRAGMA user_version").fetchone()
        return int(row[0]) if row and row[0] is not None else 0
    except (sqlite3.Error, TypeError, ValueError):
        return 0


def _column_names(conn, table):
    try:
        return {r[1] for r in conn.execute("PRAGMA table_info(%s)" % table)}
    except sqlite3.Error:
        return set()


def _migrate_v2(conn):
    """0.1.x → 0.2.0：告警事件补 record_only 列；system_events 表由 events 模块按需创建。"""
    if "alert_events" in _table_names(conn):
        cols = _column_names(conn, "alert_events")
        if "record_only" not in cols:
            conn.execute("ALTER TABLE alert_events ADD COLUMN record_only INTEGER NOT NULL DEFAULT 0")


def _table_names(conn):
    try:
        return {r[0] for r in conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table'")}
    except sqlite3.Error:
        return set()


def _migrate_v3(conn):
    """0.2.0 → 0.3.0：增加通知任务与发送记录表。"""
    ensure_notify_tables(conn)


def _migrate_v4(conn):
    """0.3.0 → 0.4.0：增加进程历史表。"""
    ensure_process_history_table(conn)


_MIGRATIONS = [
    (1, lambda conn: None),
    (2, _migrate_v2),
    (3, _migrate_v3),
    (4, _migrate_v4),
]


def run_migrations(conn):
    """把当前连接对应的数据库升级到 SCHEMA_VERSION；返回升级后的版本号。"""
    version = current_version(conn)
    if version >= SCHEMA_VERSION:
        return version
    for ver, fn in sorted(_MIGRATIONS, key=lambda x: x[0]):
        if ver <= version:
            continue
        try:
            fn(conn)
            conn.execute("PRAGMA user_version = %d" % int(ver))
            conn.commit()
        except sqlite3.Error as exc:
            log.warning("数据库结构迁移到 v%d 失败（不影响继续运行）：%s", ver, exc)
            try:
                conn.rollback()
            except sqlite3.Error:
                pass
            return version
        version = ver
    return version
