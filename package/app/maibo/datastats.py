"""本机数据占用统计（不暴露任何路径）。

只统计应用自己的 SQLite 数据库与运行日志：
- 文件大小来自 os.stat（主库 / WAL / SHM / 运行日志及轮转）；
- 各表条数与时间跨度来自 SELECT COUNT(*) / MIN / MAX；
- 按表字节数来自 SQLite dbstat 虚表（索引页计入所属表），
  环境不支持 dbstat 时返回 None，不估算、不编造。
"""
import os
import sqlite3
import time
from pathlib import Path

# 与 server.LOG_BACKUPS 一致：app.log + app.log.1..3；实际扫描 app.log.* 名下数字后缀
GROUPS = [
    {"key": "history", "label": "历史采样"},
    {"key": "alerts", "label": "告警记录"},
    {"key": "events", "label": "系统事件"},
    {"key": "notify", "label": "通知发送"},
]

# ts 为该表用来计算时间跨度的列；None 表示不计算（如 meta）
TABLE_SPECS = [
    {"key": "samples", "group": "history", "label": "原始采样",
     "retention": "保留 48 小时", "ts": "ts", "clear": "history"},
    {"key": "minutes", "group": "history", "label": "1 分钟聚合",
     "retention": "保留 30 天", "ts": "ts", "clear": "history"},
    {"key": "hours", "group": "history", "label": "小时聚合",
     "retention": "保留 1 年", "ts": "ts", "clear": "history"},
    {"key": "days", "group": "history", "label": "日聚合",
     "retention": "保留 1 年", "ts": "ts", "clear": "history"},
    {"key": "sensor_minutes", "group": "history", "label": "传感器分钟聚合",
     "retention": "保留 48 小时", "ts": "ts", "clear": "history"},
    {"key": "sensor_hours", "group": "history", "label": "传感器小时聚合",
     "retention": "保留 1 年", "ts": "ts", "clear": "history"},
    {"key": "meta", "group": "history", "label": "运行元数据",
     "retention": "清空历史时重置（重启基准保留）", "ts": None, "clear": "history"},
    {"key": "process_history", "group": "history", "label": "进程历史",
     "retention": "保留 7 天 · 最多 20000 条", "ts": "ts", "clear": "history"},
    {"key": "alert_events", "group": "alerts", "label": "告警记录",
     "retention": "保留近 1 年 · 最多 5000 条", "ts": "started_at", "clear": "alerts"},
    {"key": "alert_daily", "group": "alerts", "label": "每日告警计数",
     "retention": "随告警记录清理", "ts": "day_ts", "clear": "alerts"},
    {"key": "alert_reads", "group": "alerts", "label": "已读状态",
     "retention": "随告警记录清理", "ts": "read_at", "clear": "reads"},
    {"key": "alert_acks", "group": "alerts", "label": "处置状态",
     "retention": "随告警记录清理", "ts": "updated_at", "clear": "alerts"},
    {"key": "alert_snoozes", "group": "alerts", "label": "稍后提醒",
     "retention": "随告警记录清理", "ts": "created_at", "clear": "alerts"},
    {"key": "system_events", "group": "events", "label": "系统事件",
     "retention": "保留近 1 年 · 最多 1000 条", "ts": "created_at", "clear": "events"},
    {"key": "notify_log", "group": "notify", "label": "通知发送记录",
     "retention": "保留近 1 年 · 最多 1000 条", "ts": "ts", "clear": "notify"},
    {"key": "notify_jobs", "group": "notify", "label": "通知任务",
     "retention": "已完成任务保留 30 天", "ts": "created_at", "clear": "notify"},
]


def _file_size(path):
    try:
        return int(os.path.getsize(path))
    except OSError:
        return 0


def _log_files(log_path):
    log_path = Path(log_path)
    files = []
    try:
        if log_path.is_file():
            files.append(log_path)
        prefix = log_path.name + "."
        for p in sorted(log_path.parent.glob(log_path.name + ".*")):
            suffix = p.name[len(prefix):]
            if suffix.isdigit() and p.is_file():
                files.append(p)
    except OSError:
        pass
    return files


def _dbstat_bytes(conn):
    """返回 {表名: 字节}；SQLite 未启用 dbstat 时返回 None。"""
    try:
        rows = conn.execute(
            "SELECT m.tbl_name AS tbl, SUM(s.pgsize) AS bytes "
            "FROM dbstat s JOIN sqlite_master m ON m.name = s.name "
            "WHERE m.type IN ('table', 'index') GROUP BY m.tbl_name").fetchall()
    except sqlite3.Error:
        return None
    out = {}
    for row in rows:
        name = row[0]
        if not name:
            continue
        try:
            out[str(name)] = int(row[1] or 0)
        except (TypeError, ValueError):
            continue
    return out


def build_data_stats(db_path, log_path, now=None):
    """读取数据库与日志占用；数据库不可读时抛出 sqlite3.Error 由调用方转 500。"""
    db_path = Path(db_path)
    log_path = Path(log_path)
    db_bytes = _file_size(db_path)
    wal_bytes = _file_size(db_path.with_name(db_path.name + "-wal"))
    shm_bytes = _file_size(db_path.with_name(db_path.name + "-shm"))
    log_files = _log_files(log_path)
    log_bytes = sum(_file_size(p) for p in log_files)

    conn = sqlite3.connect("file:%s?mode=ro" % db_path.as_posix(), uri=True, timeout=3)
    try:
        try:
            row = conn.execute("PRAGMA journal_mode").fetchone()
            journal_mode = str(row[0]).lower() if row and row[0] is not None else None
        except sqlite3.Error:
            journal_mode = None
        dbstat = _dbstat_bytes(conn)
        table_stats = {}
        for spec in TABLE_SPECS:
            table = spec["key"]
            ts_col = spec["ts"]
            try:
                if ts_col:
                    row = conn.execute(
                        "SELECT COUNT(*), MIN(%s), MAX(%s) FROM %s" %
                        (ts_col, ts_col, table)).fetchone()
                else:
                    row = conn.execute("SELECT COUNT(*) FROM %s" % table).fetchone()
                    row = (row[0], None, None)
            except sqlite3.Error:
                # 旧库尚未建某张表时按空表显示，不让整个统计失败
                row = (0, None, None)
            table_stats[table] = {
                "key": table,
                "label": spec["label"],
                "retention": spec["retention"],
                "clear": spec.get("clear"),
                "rows": int(row[0] or 0),
                "bytes": int(dbstat.get(table, 0)) if dbstat is not None else None,
                "first_ts": int(row[1]) if row[1] is not None else None,
                "last_ts": int(row[2]) if row[2] is not None else None,
            }
    finally:
        try:
            conn.close()
        except sqlite3.Error:
            pass

    groups = []
    for g in GROUPS:
        tables = [table_stats[s["key"]] for s in TABLE_SPECS if s["group"] == g["key"]]
        groups.append({
            "key": g["key"],
            "label": g["label"],
            "rows": sum(t["rows"] for t in tables),
            "bytes": sum(t["bytes"] for t in tables) if dbstat is not None else None,
            "tables": tables,
        })

    return {
        "generated_at": int(now if now is not None else time.time()),
        "engine": "SQLite",
        "journal_mode": journal_mode,
        "dbstat": dbstat is not None,
        "totals": {
            "bytes": int(db_bytes + wal_bytes + shm_bytes + log_bytes),
            "db_bytes": int(db_bytes),
            "wal_bytes": int(wal_bytes),
            "shm_bytes": int(shm_bytes),
            "log_bytes": int(log_bytes),
            "log_files": len(log_files),
        },
        "groups": groups,
    }
