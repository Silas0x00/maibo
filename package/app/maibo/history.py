"""本机历史与聚合（SQLite，标准库）。

保留策略：原始 1 秒 × 48 小时 → 1 分钟 × 30 天 → 小时 / 日 × 1 年。
逐传感器温度单独按分钟 / 小时聚合：1 分钟 × 48 小时 → 1 小时 × 1 年。
容量估算：原始约 17 MB，分钟约 9 MB，小时与日不足 3 MB；传感器聚合按每台约
10 个温感估算不足 3 MB。
"""
import json
import logging
import re
import sqlite3
import threading
import time
from datetime import datetime
from pathlib import Path

from .schema import run_migrations

log = logging.getLogger("maibo.history")

MIB = 1024 * 1024
SAMPLES_KEEP = 48 * 3600
MINUTES_KEEP = 30 * 86400
HOURS_KEEP = 365 * 86400
DAYS_KEEP = 365 * 86400
SENSOR_MINUTES_KEEP = 48 * 3600
RUNTIME_META_KEY = "observed_runtime_seconds"
RUNTIME_LAST_META_KEY = "observed_runtime_last_ts"
RUNTIME_MAX_STEP = 5.0
# 0.1.32：当前分钟传感器累计每 5 秒落盘一次，跨分钟立即定稿上一分钟（重启不丢整分钟）
SENSOR_PERSIST_SEC = 5
# 0.1.22 及更早把 NVMe 辅助温度通道写成「NVMe · <盘> · 传感器 N」，0.1.23 起每盘只留主盘温
SENSOR_AUX_RE = re.compile(r"\s*·\s*传感器\s*\d+$")

RANGES = {
    "1h": {"seconds": 3600, "buckets": 40},
    "24h": {"seconds": 86400, "buckets": 40},
    "7d": {"seconds": 7 * 86400, "buckets": 40},
    "30d": {"seconds": 30 * 86400, "buckets": 40},
}

SAMPLE_COLUMNS = [
    ("cpu", "REAL"), ("cpu_user", "REAL"), ("cpu_sys", "REAL"),
    ("mem_pct", "REAL"), ("mem_used", "INTEGER"), ("swap_used", "INTEGER"),
    ("disk_r", "REAL"), ("disk_w", "REAL"),
    ("net_rx", "REAL"), ("net_tx", "REAL"),
    ("temp_cpu", "REAL"), ("temp_disk", "REAL"), ("dcpu", "REAL"),
    ("vol_used", "INTEGER"), ("gpu_util", "REAL"), ("npu_util", "REAL"),
]

AGG_COLUMNS = [
    ("cpu", True, True, True), ("mem", True, True, True),
    ("disk_r", True, True, False), ("disk_w", True, True, False),
    ("net_rx", True, True, False), ("net_tx", True, True, False),
    ("temp_cpu", True, True, True), ("temp_disk", True, True, True),
    ("dcpu", True, True, False),
    ("gpu_util", True, True, True), ("npu_util", True, True, True),
]


def _create_tables(conn):
    conn.execute("""
        CREATE TABLE IF NOT EXISTS samples(
            ts INTEGER PRIMARY KEY,
            cpu REAL, cpu_user REAL, cpu_sys REAL,
            mem_pct REAL, mem_used INTEGER, swap_used INTEGER,
            disk_r REAL, disk_w REAL, net_rx REAL, net_tx REAL,
            temp_cpu REAL, temp_disk REAL, dcpu REAL,
            vol_used INTEGER, gpu_util REAL, npu_util REAL
        )""")
    for table in ("minutes", "hours", "days"):
        cols = []
        for name, avg, mx, mn in AGG_COLUMNS:
            cols.append("%s_avg REAL" % name)
            if mx:
                cols.append("%s_max REAL" % name)
            if mn:
                cols.append("%s_min REAL" % name)
        cols += [
            "rx_bytes INTEGER", "tx_bytes INTEGER",
            "dr_bytes INTEGER", "dw_bytes INTEGER",
            "sample_count INTEGER",
        ]
        conn.execute("CREATE TABLE IF NOT EXISTS %s(ts INTEGER PRIMARY KEY, %s)" %
                     (table, ", ".join(cols)))
    for table in ("sensor_minutes", "sensor_hours"):
        conn.execute(
            "CREATE TABLE IF NOT EXISTS %s("
            "ts INTEGER NOT NULL, label TEXT NOT NULL, kind TEXT, "
            "avg REAL, min REAL, max REAL, cnt INTEGER, "
            "PRIMARY KEY(ts, label)) WITHOUT ROWID" % table)
    conn.execute("CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT)")


def _local_midnight(ts):
    dt = datetime.fromtimestamp(ts)
    return int(dt.replace(hour=0, minute=0, second=0, microsecond=0).timestamp())


CORRUPT_DB_MARKERS = (
    "malformed", "not a database", "corrupt",
    "unsupported file format", "encrypted",
)


def is_corrupt_db_error(exc):
    """判断 SQLite 异常是否属于数据库文件损坏（锁等待等临时错误不隔离）。"""
    msg = str(exc or "").lower()
    return any(marker in msg for marker in CORRUPT_DB_MARKERS)


def quarantine_corrupt_db(db_path):
    """把损坏的 SQLite 文件（含 -wal / -shm）改名保留为 .corrupt-<ts>。"""
    db_path = Path(db_path)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    base = "%s.corrupt-%s" % (db_path.name, stamp)
    n = 0
    while True:
        suffix = "" if n == 0 else "-%d" % n
        target = db_path.with_name(base + suffix)
        if (not target.exists()
                and not target.with_name(target.name + "-wal").exists()
                and not target.with_name(target.name + "-shm").exists()):
            break
        n += 1
    try:
        for src in (db_path, db_path.with_name(db_path.name + "-wal"),
                    db_path.with_name(db_path.name + "-shm")):
            if not src.exists():
                continue
            if src == db_path:
                dest = target
            else:
                dest = target.with_name(target.name + src.name[len(db_path.name):])
            src.replace(dest)
    except OSError as exc:
        log.error("隔离损坏的数据库文件失败：%s（%s）", db_path, exc)
        return None
    return str(target)


class History:
    def __init__(self, db_path):
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._open()
        self._first_ts = self._load_first_ts()
        self._runtime = self._load_meta_float(RUNTIME_META_KEY, 0.0)
        self._runtime_last_ts = self._load_meta_float(RUNTIME_LAST_META_KEY, None)
        # 逐传感器温度按分钟累计：当前分钟每 5 秒落盘、跨分钟定稿，rollup 继续兜底
        self._sensor_pending = {}
        self._sensor_written_min = None
        self._sensor_written_at = 0.0

    def _connect(self):
        self._conn = sqlite3.connect(str(self.db_path), timeout=5,
                                     check_same_thread=False)
        self._conn.row_factory = sqlite3.Row

    def _open(self):
        self._connect()
        try:
            self._ensure_auto_vacuum()
            self._conn.execute("PRAGMA journal_mode=WAL")
            self._conn.execute("PRAGMA synchronous=NORMAL")
            self._create()
        except sqlite3.DatabaseError as exc:
            if not is_corrupt_db_error(exc):
                raise
            try:
                self._conn.close()
            except sqlite3.Error:
                pass
            moved = quarantine_corrupt_db(self.db_path)
            log.error("历史库文件损坏，已隔离重建：%s（%s；原文件：%s）",
                      self.db_path, exc, moved or "隔离失败")
            self._connect()
            self._ensure_auto_vacuum()
            self._conn.execute("PRAGMA journal_mode=WAL")
            self._conn.execute("PRAGMA synchronous=NORMAL")
            self._create()

    def _ensure_auto_vacuum(self):
        """启用增量回收，避免长期裁剪后数据库文件只增不减。"""
        try:
            mode = self._conn.execute("PRAGMA auto_vacuum").fetchone()[0]
            if mode == 2:
                return True
            self._conn.execute("PRAGMA auto_vacuum=INCREMENTAL")
            if self._conn.execute("PRAGMA auto_vacuum").fetchone()[0] != 2:
                # 旧库 / 已有 WAL 头的库需要执行一次 VACUUM 才能切换回收模式
                self._conn.execute("VACUUM")
            return self._conn.execute("PRAGMA auto_vacuum").fetchone()[0] == 2
        except sqlite3.Error as exc:
            log.warning("启用历史库空间回收失败（不影响记录功能）：%s", exc)
            return False

    def _create(self):
        with self._conn:
            _create_tables(self._conn)
            # 旧库兼容：0.1.0 的 samples 表没有 vol_used / gpu_util / npu_util 列
            try:
                cols = [row[1] for row in self._conn.execute("PRAGMA table_info(samples)").fetchall()]
                if "vol_used" not in cols:
                    self._conn.execute("ALTER TABLE samples ADD COLUMN vol_used INTEGER")
                if "gpu_util" not in cols:
                    self._conn.execute("ALTER TABLE samples ADD COLUMN gpu_util REAL")
                if "npu_util" not in cols:
                    self._conn.execute("ALTER TABLE samples ADD COLUMN npu_util REAL")
            except sqlite3.Error:
                pass
            for table in ("minutes", "hours", "days"):
                try:
                    have = [row[1] for row in self._conn.execute(
                        "PRAGMA table_info(%s)" % table).fetchall()]
                    for name, _avg, mx, mn in AGG_COLUMNS:
                        suffixes = ["avg"]
                        if mx:
                            suffixes.append("max")
                        if mn:
                            suffixes.append("min")
                        for suffix in suffixes:
                            col = "%s_%s" % (name, suffix)
                            if col not in have:
                                self._conn.execute(
                                    "ALTER TABLE %s ADD COLUMN %s REAL" % (table, col))
                except sqlite3.Error:
                    pass
        try:
            run_migrations(self._conn)
        except sqlite3.Error as exc:
            log.warning("历史库结构迁移失败：%s", exc)

    def get_meta(self, key, default=None):
        """读取通用元数据（如 last_boot_time）；失败返回默认值。"""
        try:
            with self._lock:
                row = self._conn.execute(
                    "SELECT value FROM meta WHERE key=?", (key,)).fetchone()
            return row[0] if row and row[0] is not None else default
        except sqlite3.Error:
            return default

    def set_meta(self, key, value):
        """写入通用元数据（不随清空历史重置）。"""
        try:
            with self._lock:
                with self._conn:
                    self._conn.execute(
                        "INSERT OR REPLACE INTO meta(key, value) VALUES(?, ?)",
                        (key, str(value)))
            return True
        except sqlite3.Error as exc:
            log.warning("写入元数据失败（%s）：%s", key, exc)
            return False

    def export_aggregates(self, granularity, max_rows=50000, now=None):
        """读取历史聚合表用于 CSV 导出（最常用的分钟 / 小时 / 日，不导原始秒样本）。"""
        table = {"minute": "minutes", "hour": "hours", "day": "days"}.get(granularity)
        if not table:
            raise ValueError("granularity 只能是 minute / hour / day")
        try:
            max_rows = max(1, min(50000, int(max_rows)))
        except (TypeError, ValueError):
            max_rows = 50000
        try:
            with self._reader() as conn:
                rows = conn.execute(
                    "SELECT * FROM %s ORDER BY ts DESC LIMIT ?" % table,
                    (max_rows + 1,)).fetchall()
        except sqlite3.Error as exc:
            log.warning("读取历史聚合用于导出失败：%s", exc)
            raise
        truncated = len(rows) > max_rows
        rows = rows[:max_rows]
        rows.reverse()
        return {"rows": [dict(r) for r in rows], "truncated": truncated,
                "granularity": granularity, "limit": max_rows}

    def _load_first_ts(self):
        try:
            row = self._conn.execute("SELECT value FROM meta WHERE key='first_sample_ts'").fetchone()
            return int(row[0]) if row else None
        except (sqlite3.Error, ValueError):
            return None

    def _load_meta_float(self, key, default=None):
        try:
            row = self._conn.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
            return float(row[0]) if row and row[0] is not None else default
        except (sqlite3.Error, ValueError):
            return default

    def close(self):
        with self._lock:
            try:
                self._conn.close()
            except sqlite3.Error:
                pass

    def _reader(self):
        conn = sqlite3.connect("file:%s?mode=ro" % self.db_path.as_posix(),
                               uri=True, timeout=3)
        conn.row_factory = sqlite3.Row
        return conn

    # ---------- 写入 ----------

    def record(self, sample, dcpu=None, now=None):
        ts = int(sample.get("ts") or time.time())
        cpu = sample.get("cpu") or {}
        mem = sample.get("memory") or {}
        storage = sample.get("storage") or {}
        network = sample.get("network") or {}
        gpu = sample.get("gpu") or {}
        npu = sample.get("npu") or {}
        row = (
            ts,
            cpu.get("pct"), cpu.get("user"), cpu.get("system"),
            mem.get("pct"), mem.get("used"), mem.get("swap_used"),
            storage.get("read_mbps"), storage.get("write_mbps"),
            network.get("rx_mbps"), network.get("tx_mbps"),
            sample.get("temp_cpu"), sample.get("temp_disk"), dcpu,
            storage.get("used"), gpu.get("busy"), npu.get("busy"),
        )
        with self._lock:
            # 累计观测运行时长：只累加相邻采样间 ≤ 5 秒的间隔，
            # 重启 / 停机 / 采样中断的时间不计入。
            added = 0.0
            if self._runtime_last_ts is not None:
                delta = ts - self._runtime_last_ts
                if 0 < delta <= RUNTIME_MAX_STEP:
                    added = float(delta)
            new_runtime = self._runtime + added
            try:
                self._conn.execute(
                    "INSERT OR REPLACE INTO samples(ts, cpu, cpu_user, cpu_sys, "
                    "mem_pct, mem_used, swap_used, disk_r, disk_w, net_rx, net_tx, "
                    "temp_cpu, temp_disk, dcpu, vol_used, gpu_util, npu_util) VALUES (" +
                    ",".join("?" * 17) + ")",
                    row)
                if self._first_ts is None:
                    self._conn.execute(
                        "INSERT OR REPLACE INTO meta(key, value) VALUES('first_sample_ts', ?)",
                        (str(ts),))
                self._conn.execute(
                    "INSERT OR REPLACE INTO meta(key, value) VALUES(?, ?)",
                    (RUNTIME_META_KEY, "%.1f" % new_runtime))
                self._conn.execute(
                    "INSERT OR REPLACE INTO meta(key, value) VALUES(?, ?)",
                    (RUNTIME_LAST_META_KEY, str(int(ts))))
                self._conn.commit()
            except sqlite3.Error as exc:
                log.warning("写入历史采样失败（ts=%s）：%s", ts, exc)
                try:
                    self._conn.rollback()
                except sqlite3.Error:
                    pass
                return
            if self._first_ts is None:
                self._first_ts = ts
            self._runtime = new_runtime
            self._runtime_last_ts = ts
            self._accumulate_sensors(ts, sample)
            self._persist_sensor_minutes(ts)

    def _sensor_pending_for(self, bucket):
        """取当前分钟的累计字典；首次遇到该分钟时从库里恢复已落盘部分（重启续写）。"""
        pending = self._sensor_pending.get(bucket)
        if pending is not None:
            return pending
        pending = {}
        try:
            rows = self._conn.execute(
                "SELECT label, kind, avg, min, max, cnt FROM sensor_minutes WHERE ts=?",
                (bucket,)).fetchall()
            for r in rows:
                label = r["label"]
                cnt = int(r["cnt"] or 0)
                avg = r["avg"]
                if not label or cnt <= 0 or avg is None:
                    continue
                lo = r["min"] if r["min"] is not None else avg
                hi = r["max"] if r["max"] is not None else avg
                pending[label] = [r["kind"] or "", float(avg) * cnt, cnt, float(lo), float(hi)]
        except sqlite3.Error:
            pass
        self._sensor_pending[bucket] = pending
        return pending

    def _accumulate_sensors(self, ts, sample):
        """把本次采样里的每个温度传感器累加到当前分钟桶。"""
        sensors = sample.get("sensors") or {}
        items = sensors.get("items") or []
        if not items:
            return
        bucket = (int(ts) // 60) * 60
        pending = self._sensor_pending_for(bucket)
        for it in items:
            if not isinstance(it, dict):
                continue
            label = it.get("label")
            val = it.get("temp_c")
            if not label or val is None:
                continue
            try:
                temp = float(val)
            except (TypeError, ValueError):
                continue
            if temp <= -50 or temp >= 200:
                continue
            entry = pending.get(label)
            if entry is None:
                pending[label] = [it.get("kind") or "", temp, 1, temp, temp]
            else:
                if it.get("kind"):
                    entry[0] = it.get("kind")
                entry[1] += temp
                entry[2] += 1
                if temp < entry[3]:
                    entry[3] = temp
                if temp > entry[4]:
                    entry[4] = temp

    def _write_sensor_minute(self, minute, entries):
        rows = []
        for label, entry in entries.items():
            cnt = entry[2]
            if cnt <= 0:
                continue
            rows.append((minute, label, entry[0], entry[1] / cnt, entry[3], entry[4], cnt))
        if rows:
            self._conn.executemany(
                "INSERT OR REPLACE INTO sensor_minutes"
                "(ts, label, kind, avg, min, max, cnt) VALUES (?,?,?,?,?,?,?)",
                rows)

    def _persist_sensor_minutes(self, ts):
        """当前分钟每 5 秒落盘、跨分钟立即定稿上一分钟（调用方持有 self._lock）。"""
        ts = int(ts)
        cur_min = (ts // 60) * 60
        closed = sorted(m for m in self._sensor_pending if m < cur_min)
        cur = self._sensor_pending.get(cur_min)
        due_cur = bool(cur) and (
            self._sensor_written_min != cur_min
            or ts - self._sensor_written_at >= SENSOR_PERSIST_SEC)
        if not closed and not due_cur:
            return
        try:
            for minute in closed:
                self._write_sensor_minute(minute, self._sensor_pending[minute])
            if due_cur:
                self._write_sensor_minute(cur_min, cur)
            self._conn.commit()
        except sqlite3.Error as exc:
            log.warning("写入传感器分钟聚合失败（ts=%s）：%s", ts, exc)
            try:
                self._conn.rollback()
            except sqlite3.Error:
                pass
            return
        for minute in closed:
            self._sensor_pending.pop(minute, None)
        if due_cur:
            self._sensor_written_min = cur_min
            self._sensor_written_at = ts

    def _flush_sensor_pending(self, now):
        """把已结束分钟的传感器累计写入 sensor_minutes；返回已写入的分钟桶列表。"""
        cur_min = (int(now) // 60) * 60
        ready = sorted(m for m in self._sensor_pending if m < cur_min)
        if not ready:
            return []
        for minute in ready:
            self._write_sensor_minute(minute, self._sensor_pending[minute])
        return ready

    @property
    def first_sample_ts(self):
        return self._first_ts

    # ---------- 聚合 ----------

    def rollup(self, now=None):
        now = now or time.time()
        with self._lock:
            flushed = []
            try:
                flushed = self._flush_sensor_pending(now)
                self._rollup_minutes(now)
                self._rollup_hours(now)
                self._rollup_days(now)
                self._rollup_sensor_hours(now)
                self._prune(now)
            except sqlite3.Error:
                log.exception("历史聚合失败")
                try:
                    self._conn.rollback()
                except sqlite3.Error:
                    pass
            else:
                for minute in flushed:
                    self._sensor_pending.pop(minute, None)

    def _agg_expr(self, src_col, agg):
        return "%s(%s)" % (agg, src_col)

    def _rollup_minutes(self, now):
        cur_min = (int(now) // 60) * 60
        row = self._conn.execute("SELECT MAX(ts) FROM minutes").fetchone()
        if row and row[0] is not None:
            start = row[0] + 60
        else:
            row = self._conn.execute("SELECT MIN(ts) FROM samples").fetchone()
            if not row or row[0] is None:
                return
            start = (row[0] // 60) * 60
        if start >= cur_min:
            return
        src_map = {
            "cpu": ("cpu", True, True, True),
            "mem": ("mem_pct", True, True, True),
            "disk_r": ("disk_r", True, True, False),
            "disk_w": ("disk_w", True, True, False),
            "net_rx": ("net_rx", True, True, False),
            "net_tx": ("net_tx", True, True, False),
            "temp_cpu": ("temp_cpu", True, True, True),
            "temp_disk": ("temp_disk", True, True, True),
            "dcpu": ("dcpu", True, True, False),
            "gpu_util": ("gpu_util", True, True, True),
            "npu_util": ("npu_util", True, True, True),
        }
        select_cols = ["(ts/60)*60 AS b", "COUNT(*) AS n"]
        for name, (col, avg, mx, mn) in src_map.items():
            select_cols.append("AVG(%s) AS %s_avg" % (col, name))
            select_cols.append("MAX(%s) AS %s_max" % (col, name))
            if mn:
                select_cols.append("MIN(%s) AS %s_min" % (col, name))
        select_cols += [
            "SUM(COALESCE(net_rx,0)) * %d AS rx_bytes" % MIB,
            "SUM(COALESCE(net_tx,0)) * %d AS tx_bytes" % MIB,
            "SUM(COALESCE(disk_r,0)) * %d AS dr_bytes" % MIB,
            "SUM(COALESCE(disk_w,0)) * %d AS dw_bytes" % MIB,
        ]
        sql = ("SELECT " + ", ".join(select_cols) + " FROM samples "
               "WHERE ts >= ? AND ts < ? GROUP BY b ORDER BY b")
        rows = self._conn.execute(sql, (start, cur_min)).fetchall()
        for r in rows:
            self._insert_bucket("minutes", r)

    def _rollup_hours(self, now):
        cur_hour = (int(now) // 3600) * 3600
        row = self._conn.execute("SELECT MAX(ts) FROM hours").fetchone()
        if row and row[0] is not None:
            start = row[0] + 3600
        else:
            row = self._conn.execute("SELECT MIN(ts) FROM minutes").fetchone()
            if not row or row[0] is None:
                return
            start = (row[0] // 3600) * 3600
        if start >= cur_hour:
            return
        select_cols = ["(ts/3600)*3600 AS b", "SUM(COALESCE(sample_count,1)) AS n"]
        for name, _avg, mx, mn in AGG_COLUMNS:
            select_cols.append("AVG(%s_avg) AS %s_avg" % (name, name))
            if mx:
                select_cols.append("MAX(%s_max) AS %s_max" % (name, name))
            if mn:
                select_cols.append("MIN(%s_min) AS %s_min" % (name, name))
        select_cols += ["SUM(COALESCE(rx_bytes,0)) AS rx_bytes",
                        "SUM(COALESCE(tx_bytes,0)) AS tx_bytes",
                        "SUM(COALESCE(dr_bytes,0)) AS dr_bytes",
                        "SUM(COALESCE(dw_bytes,0)) AS dw_bytes"]
        sql = ("SELECT " + ", ".join(select_cols) + " FROM minutes "
               "WHERE ts >= ? AND ts < ? GROUP BY b ORDER BY b")
        rows = self._conn.execute(sql, (start, cur_hour)).fetchall()
        for r in rows:
            self._insert_bucket("hours", r)

    def _rollup_days(self, now):
        cur_day = _local_midnight(now)
        row = self._conn.execute("SELECT MAX(ts) FROM days").fetchone()
        if row and row[0] is not None:
            start = _local_midnight(row[0]) + 86400
        else:
            row = self._conn.execute("SELECT MIN(ts) FROM hours").fetchone()
            if not row or row[0] is None:
                return
            start = _local_midnight(row[0])
        if start >= cur_day:
            return
        # 只处理已完整结束的本地日；从上次聚合到的下一天起补跑缺失日期
        rows = self._conn.execute(
            "SELECT * FROM hours WHERE ts >= ? AND ts < ? ORDER BY ts",
            (start, cur_day)).fetchall()
        if not rows:
            return
        buckets = {}
        for row in rows:
            ts = row[0]
            day = _local_midnight(ts)
            buckets.setdefault(day, []).append(row)
        for day, items in buckets.items():
            vals = {}
            vals["ts"] = day
            vals["sample_count"] = sum((it["sample_count"] or 0) for it in items)
            for name, _avg, mx, mn in AGG_COLUMNS:
                avg_vals = [it["%s_avg" % name] for it in items if it["%s_avg" % name] is not None]
                vals["%s_avg" % name] = sum(avg_vals) / len(avg_vals) if avg_vals else None
                if mx:
                    mx_vals = [it["%s_max" % name] for it in items if it["%s_max" % name] is not None]
                    vals["%s_max" % name] = max(mx_vals) if mx_vals else None
                if mn:
                    mn_vals = [it["%s_min" % name] for it in items if it["%s_min" % name] is not None]
                    vals["%s_min" % name] = min(mn_vals) if mn_vals else None
            for col in ("rx_bytes", "tx_bytes", "dr_bytes", "dw_bytes"):
                vals[col] = sum((it[col] or 0) for it in items)
            self._insert_bucket("days", vals)

    def _rollup_sensor_hours(self, now):
        cur_hour = (int(now) // 3600) * 3600
        row = self._conn.execute("SELECT MAX(ts) FROM sensor_hours").fetchone()
        if row and row[0] is not None:
            start = row[0] + 3600
        else:
            row = self._conn.execute("SELECT MIN(ts) FROM sensor_minutes").fetchone()
            if not row or row[0] is None:
                return
            start = (row[0] // 3600) * 3600
        if start >= cur_hour:
            return
        rows = self._conn.execute(
            "SELECT (ts/3600)*3600 AS b, label, MAX(kind) AS kind, "
            "SUM(avg * cnt) / SUM(cnt) AS avg, MIN(min) AS min, MAX(max) AS max, "
            "SUM(cnt) AS cnt FROM sensor_minutes "
            "WHERE ts >= ? AND ts < ? GROUP BY b, label ORDER BY b, label",
            (start, cur_hour)).fetchall()
        for r in rows:
            self._conn.execute(
                "INSERT OR REPLACE INTO sensor_hours"
                "(ts, label, kind, avg, min, max, cnt) VALUES (?,?,?,?,?,?,?)",
                (int(r["b"]), r["label"], r["kind"], r["avg"], r["min"], r["max"], r["cnt"]))

    def _bucket_columns(self, table):
        if table == "minutes":
            cols = ["ts", "sample_count"]
            for name, avg, mx, mn in AGG_COLUMNS:
                cols.append("%s_avg" % name)
                if mx:
                    cols.append("%s_max" % name)
                if mn:
                    cols.append("%s_min" % name)
            cols += ["rx_bytes", "tx_bytes", "dr_bytes", "dw_bytes"]
            return cols
        cols = ["ts", "sample_count"]
        for name, avg, mx, mn in AGG_COLUMNS:
            cols.append("%s_avg" % name)
            if mx:
                cols.append("%s_max" % name)
            if mn:
                cols.append("%s_min" % name)
        cols += ["rx_bytes", "tx_bytes", "dr_bytes", "dw_bytes"]
        return cols

    def _insert_bucket(self, table, row):
        cols = self._bucket_columns(table)
        if isinstance(row, sqlite3.Row) or isinstance(row, dict):
            keys = row.keys()
            vals = []
            for c in cols:
                if c in keys:
                    vals.append(row[c])
                elif c == "ts" and "b" in keys:
                    vals.append(row["b"])   # rollup 查询里时间桶别名为 b
                elif c == "sample_count" and "n" in keys:
                    vals.append(row["n"])   # 汇总计数别名为 n
                else:
                    vals.append(None)
        else:
            # sqlite3.Row 在 group by 查询里可直接按列名读；普通 tuple 不支持
            vals = list(row)
            if len(vals) != len(cols):
                return
        # 把首列 ts 对齐
        if table == "minutes":
            vals[0] = int(vals[0] // 60 * 60)
        elif table == "hours":
            vals[0] = int(vals[0] // 3600 * 3600)
        sql = "INSERT OR REPLACE INTO %s(%s) VALUES (%s)" % (
            table, ",".join(cols), ",".join("?" * len(cols)))
        self._conn.execute(sql, vals)

    def clear_all(self):
        """清空历史采样与聚合（保留连接，重置累计观测）。"""
        counts = {}
        try:
            with self._lock:
                with self._conn:
                    for table in ("samples", "minutes", "hours", "days",
                                  "sensor_minutes", "sensor_hours"):
                        row = self._conn.execute("SELECT COUNT(*) FROM %s" % table).fetchone()
                        counts[table] = int(row[0] or 0)
                        self._conn.execute("DELETE FROM %s" % table)
                    self._conn.execute(
                        "DELETE FROM meta WHERE key IN (?, ?, ?)",
                        (RUNTIME_META_KEY, RUNTIME_LAST_META_KEY, "first_sample_ts"))
                self._first_ts = None
                self._runtime = 0.0
                self._runtime_last_ts = None
                self._sensor_pending = {}
                self._sensor_written_min = None
                self._sensor_written_at = 0.0
                vacuum_ok = True
                try:
                    self._conn.execute("VACUUM")
                except sqlite3.Error as exc:
                    vacuum_ok = False
                    log.warning("清理历史后 VACUUM 失败（不影响已清理的数据）：%s", exc)
            counts["scope"] = "history"
            counts["vacuum"] = vacuum_ok
            return counts
        except sqlite3.Error:
            log.exception("清理历史数据失败")
            raise

    def _prune(self, now):
        now = int(now)
        removed = 0
        cur = self._conn.execute("DELETE FROM samples WHERE ts < ?", (now - SAMPLES_KEEP,))
        removed += cur.rowcount
        cur = self._conn.execute("DELETE FROM minutes WHERE ts < ?", (now - MINUTES_KEEP,))
        removed += cur.rowcount
        cur = self._conn.execute("DELETE FROM hours WHERE ts < ?", (now - HOURS_KEEP,))
        removed += cur.rowcount
        cur = self._conn.execute("DELETE FROM days WHERE ts < ?", (now - DAYS_KEEP,))
        removed += cur.rowcount
        cur = self._conn.execute("DELETE FROM sensor_minutes WHERE ts < ?",
                                 (now - SENSOR_MINUTES_KEEP,))
        removed += cur.rowcount
        cur = self._conn.execute("DELETE FROM sensor_hours WHERE ts < ?",
                                 (now - HOURS_KEEP,))
        removed += cur.rowcount
        self._conn.commit()
        if removed > 500:
            try:
                mode = self._conn.execute("PRAGMA auto_vacuum").fetchone()[0]
                if mode == 2:
                    # sqlite3 需要取回结果集才会真正推进 incremental_vacuum
                    self._conn.execute("PRAGMA incremental_vacuum").fetchall()
                else:
                    self._conn.execute("VACUUM")
            except sqlite3.Error as exc:
                log.warning("历史裁剪后回收空间失败（不影响记录功能）：%s", exc)

    # ---------- 查询 ----------

    def period_totals(self, now=None):
        now = int(now or time.time())
        midnight = _local_midnight(now)
        result = {
            "today": {"rx_bytes": None, "tx_bytes": None, "dr_bytes": None, "dw_bytes": None,
                      "cpu_avg": None, "cpu_max": None, "mem_avg": None,
                      "temp_cpu_max": None, "temp_cpu_min": None},
            "week": {"rx_bytes": None, "tx_bytes": None, "dr_bytes": None, "dw_bytes": None},
            "month": {"rx_bytes": None, "tx_bytes": None, "dr_bytes": None, "dw_bytes": None},
            "first_sample_ts": self._first_ts,
            "coverage_seconds": (now - self._first_ts) if self._first_ts else 0,
            "observed_runtime_seconds": None,
        }
        try:
            with self._reader() as conn:
                rt = conn.execute(
                    "SELECT value FROM meta WHERE key=?", (RUNTIME_META_KEY,)).fetchone()
                if rt and rt[0] is not None:
                    result["observed_runtime_seconds"] = round(float(rt[0]), 1)
                row = conn.execute(
                    "SELECT COUNT(*) AS n, SUM(COALESCE(rx_bytes,0)) AS rx, SUM(COALESCE(tx_bytes,0)) AS tx, "
                    "SUM(COALESCE(dr_bytes,0)) AS dr, SUM(COALESCE(dw_bytes,0)) AS dw, "
                    "AVG(cpu_avg) AS cpu_avg, MAX(cpu_max) AS cpu_max, AVG(mem_avg) AS mem_avg, "
                    "MAX(temp_cpu_max) AS tmax, MIN(temp_cpu_min) AS tmin "
                    "FROM minutes WHERE ts >= ?", (midnight,)).fetchone()
                if row and row["n"]:
                    t = result["today"]
                    t["rx_bytes"] = int(row["rx"] or 0)
                    t["tx_bytes"] = int(row["tx"] or 0)
                    t["dr_bytes"] = int(row["dr"] or 0)
                    t["dw_bytes"] = int(row["dw"] or 0)
                    t["cpu_avg"] = round(row["cpu_avg"], 1) if row["cpu_avg"] is not None else None
                    t["cpu_max"] = round(row["cpu_max"], 1) if row["cpu_max"] is not None else None
                    t["mem_avg"] = round(row["mem_avg"], 1) if row["mem_avg"] is not None else None
                    t["temp_cpu_max"] = round(row["tmax"], 1) if row["tmax"] is not None else None
                    t["temp_cpu_min"] = round(row["tmin"], 1) if row["tmin"] is not None else None
                for key, delta in (("week", 7 * 86400), ("month", 30 * 86400)):
                    r2 = conn.execute(
                        "SELECT COUNT(*) AS n, SUM(COALESCE(rx_bytes,0)) AS rx, SUM(COALESCE(tx_bytes,0)) AS tx, "
                        "SUM(COALESCE(dr_bytes,0)) AS dr, SUM(COALESCE(dw_bytes,0)) AS dw "
                        "FROM hours WHERE ts >= ?", (now - delta,)).fetchone()
                    if r2 and r2["n"]:
                        result[key] = {
                            "rx_bytes": int(r2["rx"] or 0), "tx_bytes": int(r2["tx"] or 0),
                            "dr_bytes": int(r2["dr"] or 0), "dw_bytes": int(r2["dw"] or 0),
                            "enough": bool(conn.execute(
                                "SELECT COUNT(*) FROM hours WHERE ts >= ? AND ts <= ?",
                                (now - delta, now)).fetchone()[0] >= max(2, delta // 3600 * 0.5)),
                        }
        except sqlite3.Error as exc:
            log.warning("读取周期汇总失败：%s", exc)
        return result

    def storage_trend(self, now=None, total=None, used=None, window_hours=48):
        """按 samples.vol_used 最小二乘估算容量增长与预计写满时间。"""
        now = int(now or time.time())
        start = now - int(window_hours) * 3600
        result = {
            "window_hours": int(window_hours),
            "points": 0,
            "span_seconds": 0,
            "first_ts": None,
            "last_ts": None,
            "growth_bytes_per_day": None,
            "days_to_full": None,
            "full_at": None,
            "reason": None,
        }
        try:
            with self._reader() as conn:
                row = conn.execute(
                    "SELECT COUNT(*) AS n, MIN(ts) AS t0, MAX(ts) AS t1, "
                    "AVG(ts * vol_used) - AVG(ts) * AVG(vol_used) AS cov, "
                    "AVG(ts * ts) - AVG(ts) * AVG(ts) AS varx "
                    "FROM samples WHERE ts >= ? AND ts <= ? AND vol_used IS NOT NULL",
                    (start, now)).fetchone()
        except sqlite3.Error as exc:
            log.warning("计算容量增长趋势失败：%s", exc)
            row = None
        if not row or not row["n"]:
            result["reason"] = "数据积累中"
            return result
        span = int(row["t1"] - row["t0"]) if row["t0"] is not None else 0
        result["points"] = int(row["n"])
        result["span_seconds"] = span
        result["first_ts"] = row["t0"]
        result["last_ts"] = row["t1"]
        if row["n"] < 3 or not row["varx"] or row["varx"] <= 0 or span < 600:
            result["reason"] = "数据积累中"
            return result
        slope = float(row["cov"]) / float(row["varx"])  # bytes / second
        per_day = slope * 86400.0
        result["growth_bytes_per_day"] = int(round(per_day))
        if total is not None and used is not None and per_day > 0:
            free = max(0.0, float(total) - float(used))
            days = free / per_day
            result["days_to_full"] = round(days, 1)
            result["full_at"] = int(now + days * 86400)
        return result

    def query_history(self, range_key="1h", page=None, now=None):
        now = int(now or time.time())
        if range_key not in RANGES:
            range_key = "1h"
        spec = RANGES[range_key]
        span = spec["seconds"]
        n_buckets = spec["buckets"]
        start = now - span
        table = "samples" if range_key == "1h" else ("minutes" if range_key == "24h" else "hours")

        def _col(name, *suffixes):
            if table == "samples":
                return name if name != "mem" else "mem_pct"
            return name + "_avg"

        col_map = {
            "cpu": (_col("cpu"), "cpu_max", "cpu_min"),
            "mem": (_col("mem"), "mem_max", "mem_min"),
            "diskR": (_col("disk_r"), "disk_r_max", None),
            "diskW": (_col("disk_w"), "disk_w_max", None),
            "netRx": (_col("net_rx"), "net_rx_max", None),
            "netTx": (_col("net_tx"), "net_tx_max", None),
            "tempCpu": (_col("temp_cpu"), "temp_cpu_max", "temp_cpu_min"),
            "tempDisk": (_col("temp_disk"), "temp_disk_max", "temp_disk_min"),
            "dcpu": (_col("dcpu"), "dcpu_max", None),
            "gpuUtil": (_col("gpu_util"), "gpu_util_max", "gpu_util_min"),
            "npuUtil": (_col("npu_util"), "npu_util_max", "npu_util_min"),
        }
        need_maxmin = table != "samples"
        select_cols = ["ts"]
        for k, (avg_col, max_col, min_col) in col_map.items():
            select_cols.append("%s AS v_%s" % (avg_col, k))
            if need_maxmin:
                select_cols.append("%s AS x_%s" % (max_col, k))
                if min_col:
                    select_cols.append("%s AS n_%s" % (min_col, k))

        bucket_sec = span / n_buckets
        counts = [0] * n_buckets
        sums = {k: [0.0] * n_buckets for k in col_map}
        nsums = {k: [0] * n_buckets for k in col_map}
        maxes = {k: [None] * n_buckets for k in col_map}
        mins = {k: [None] * n_buckets for k in col_map}
        rows_count = 0
        first_ts = last_ts = None
        try:
            with self._reader() as conn:
                sql = "SELECT %s FROM %s WHERE ts >= ? AND ts <= ? ORDER BY ts" % (
                    ", ".join(select_cols), table)
                rows = conn.execute(sql, (start, now)).fetchall()
            for row in rows:
                ts = row["ts"]
                if ts is None:
                    continue
                if first_ts is None:
                    first_ts = ts
                last_ts = ts
                rows_count += 1
                idx = int((ts - start) / bucket_sec)
                idx = max(0, min(n_buckets - 1, idx))
                counts[idx] += 1
                for k, (avg_col, max_col, min_col) in col_map.items():
                    v = row["v_" + k]
                    if v is not None:
                        sums[k][idx] += float(v)
                        nsums[k][idx] += 1
                    if need_maxmin:
                        mx = row["x_" + k]
                        if mx is not None:
                            cur = maxes[k][idx]
                            maxes[k][idx] = mx if cur is None else max(cur, mx)
                        if min_col:
                            mn = row["n_" + k]
                            if mn is not None:
                                cur = mins[k][idx]
                                mins[k][idx] = mn if cur is None else min(cur, mn)
                    elif v is not None:
                        cur = maxes[k][idx]
                        maxes[k][idx] = v if cur is None else max(cur, v)
                        if min_col:
                            cur = mins[k][idx]
                            mins[k][idx] = v if cur is None else min(cur, v)
        except sqlite3.Error as exc:
            log.warning("查询历史序列失败（%s）：%s", range_key, exc)
            rows = []

        series = {}
        for k in col_map:
            vals = [round(sums[k][i] / nsums[k][i], 2) if nsums[k][i] else None
                    for i in range(n_buckets)]
            present = [v for v in vals if v is not None]
            mx_vals = [round(v, 2) for v in maxes[k] if v is not None]
            mn_vals = [round(v, 2) for v in mins[k] if v is not None]
            series[k] = {
                "values": vals,
                "stats": {
                    "avg": round(sum(present) / len(present), 2) if present else None,
                    "max": max(mx_vals) if mx_vals else (max(present) if present else None),
                    "min": min(mn_vals) if mn_vals else (min(present) if present else None),
                    "points": len(present),
                },
            }
        times = [int(start + i * bucket_sec) for i in range(n_buckets)]
        coverage = (last_ts - first_ts) if first_ts is not None and last_ts is not None else 0
        return {
            "range": range_key,
            "page": page,
            "now": now,
            "times": times,
            "counts": counts,
            "source": table,
            "rows": rows_count,
            "coverage_seconds": coverage,
            "range_seconds": span,
            "enough": bool(coverage >= span * 0.5 and rows_count >= 3),
            "series": series,
            "sensor_series": self._sensor_series(range_key, start, now, n_buckets, bucket_sec),
            "totals": self.period_totals(now),
        }

    def _sensor_series(self, range_key, start, now, n_buckets, bucket_sec):
        """按传感器标签返回当前范围的 40 桶温度序列（1h / 24h 用分钟表，7d / 30d 用小时表）。

        1h 的 90 秒桶宽于 1 分钟源粒度：桶值要求覆盖到的每个分钟都有记录，
        缺任何一分钟即返回 null（缺测断线），避免同一缺口随桶边界滑动时隐时现。
        """
        table = "sensor_minutes" if range_key in ("1h", "24h") else "sensor_hours"
        need_cover = range_key == "1h"
        q_start = (int(start) // 60) * 60 if need_cover else start
        acc = {}
        seen = {}
        try:
            with self._reader() as conn:
                rows = conn.execute(
                    "SELECT ts, label, kind, avg, min, max, cnt FROM %s "
                    "WHERE ts >= ? AND ts <= ? ORDER BY ts" % table,
                    (q_start, now)).fetchall()
            for row in rows:
                ts = row["ts"]
                label = row["label"]
                if ts is None or not label:
                    continue
                if SENSOR_AUX_RE.search(label):
                    # 旧版辅助 NVMe 传感器 key 不再返回，避免硬盘温度曲线重复
                    continue
                entity = acc.get(label)
                if entity is None:
                    entity = {
                        "kind": row["kind"] or "",
                        "sum": [0.0] * n_buckets, "cnt": [0.0] * n_buckets,
                        "max": [None] * n_buckets, "min": [None] * n_buckets,
                    }
                    acc[label] = entity
                if need_cover:
                    pres = seen.setdefault(label, set())
                    if row["cnt"] and row["avg"] is not None:
                        pres.add(int(ts))
                idx = int((ts - start) / bucket_sec)
                idx = max(0, min(n_buckets - 1, idx))
                if row["kind"] and not entity["kind"]:
                    entity["kind"] = row["kind"]
                weight = float(row["cnt"] or 1)
                avg = row["avg"]
                if avg is not None:
                    entity["sum"][idx] += float(avg) * weight
                    entity["cnt"][idx] += weight
                mx = row["max"] if row["max"] is not None else avg
                if mx is not None:
                    cur = entity["max"][idx]
                    entity["max"][idx] = float(mx) if cur is None else max(cur, float(mx))
                mn = row["min"] if row["min"] is not None else avg
                if mn is not None:
                    cur = entity["min"][idx]
                    entity["min"][idx] = float(mn) if cur is None else min(cur, float(mn))
        except sqlite3.Error as exc:
            log.warning("查询传感器历史失败（%s）：%s", range_key, exc)
            acc = {}
            seen = {}
        out = {}
        for label, entity in acc.items():
            pres = seen.get(label) or set()
            ok_idx = []
            for i in range(n_buckets):
                ok = entity["cnt"][i] > 0
                if ok and need_cover:
                    b0 = int(start + i * bucket_sec)
                    b1 = int(start + (i + 1) * bucket_sec)
                    m = (b0 // 60) * 60
                    while m < b1:
                        if m not in pres:
                            ok = False
                            break
                        m += 60
                if ok:
                    ok_idx.append(i)
            vals = [round(entity["sum"][i] / entity["cnt"][i], 2) if i in ok_idx else None
                    for i in range(n_buckets)]
            present = [vals[i] for i in ok_idx]
            mx_vals = [entity["max"][i] for i in ok_idx if entity["max"][i] is not None]
            mn_vals = [entity["min"][i] for i in ok_idx if entity["min"][i] is not None]
            out[label] = {
                "kind": entity["kind"],
                "values": vals,
                "stats": {
                    "avg": round(sum(present) / len(present), 2) if present else None,
                    "max": round(max(mx_vals), 2) if mx_vals else (max(present) if present else None),
                    "min": round(min(mn_vals), 2) if mn_vals else (min(present) if present else None),
                    "points": len(present),
                },
            }
        return out
