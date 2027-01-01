"""告警规则引擎（事件与处置存应用自己的 SQLite）。

9 条内置规则（默认值，可由管理员在 设置 → 告警规则 中覆盖）：
- 温度超过：CPU 封装温度 > 90°C，持续 3 分钟
- CPU 占用超过：单个容器 / 进程 ≥ 1 个核（100%），持续 10 分钟
- 内存不足：可用内存 < 5%，持续 5 分钟
- 磁盘写入量：统计窗口（默认 10 分钟）内累计写入 ≥ 5 GB
- 网络流量：统计窗口（默认 10 分钟）内累计发送或接收 ≥ 1 GB
- 硬盘温度：HDD ≥ 45°C / NVMe ≥ 70°C / SSD ≥ 60°C 留意，HDD ≥ 55°C / NVMe ≥ 80°C / SSD ≥ 70°C 告警，持续 5 分钟
- 存储空间容量：≥ 85% 留意 / ≥ 95% 告警，持续 5 分钟
- 阵列降级：RAID 阵列降级或成员故障，立即记录
- 硬盘健康：SMART 健康失败或重映射 / 待映射 / 离线不可修正 / 介质错误 / 严重警告 > 0，立即记录
  （仅在 SMART 可读时判定，无法读取不误报）
冷却：同一规则（按对象）每小时最多记录 1 次；保留近 365 天且最多 5000 条记录。
通知已读状态与四态处置（待处理 / 长期关注 / 已处理 / 已恢复）及稍后提醒存应用自己的 SQLite；事件删除时同步清理。
"""
import logging
import sqlite3
import threading
import time
from collections import deque
from datetime import datetime, timedelta
from pathlib import Path

from .rules import effective_rules, SEVERITY_LABELS, SEVERITY_ORDER
from .history import is_corrupt_db_error, quarantine_corrupt_db
from .schema import run_migrations

log = logging.getLogger("maibo.alerts")

GB = 1000 ** 3

RULES = effective_rules()

# 处置状态（用户维度）：handled 已处理 / watching 长期关注；未处置即待处理
ACK_STATES = ("handled", "watching")
# 旧库兼容：dismissed（关闭提醒）→ handled，pinned（持续关注）→ watching
ACK_STATE_ALIASES = {
    "dismissed": "handled",
    "pinned": "watching",
    "handled": "handled",
    "watching": "watching",
}
# 四态处置：pending 待处理 / watching 长期关注 / handled 已处理 / recovered 已恢复
DISPOSITIONS = ("pending", "watching", "handled", "recovered")
# 旧库历史标题归一化（按规则）：0.1.29 起读取时统一为当前规则文案，避免新旧两种标题并存
TITLE_ALIASES = {
    "disk_write": {"写入磁盘量突增": "磁盘写入量突增"},
}
# 稍后提醒可选时长（分钟）：30 分钟 / 2 小时 / 明天
SNOOZE_MINUTES = (30, 120, 1440)
# 恢复回音窗口：最近多久内结束的事件算“刚刚恢复”
RECOVERED_WINDOW = 180
MAX_EVENT_ID = (1 << 63) - 1

# 严重程度：critical 故障 / severe 严重 / warning 警告
SEVERITY_RANK = {"warning": 1, "severe": 2, "critical": 3}
SEVERITY_BY_RULE = {
    "temp_high": "severe",
    "cpu_high": "warning",
    "mem_low": "severe",
    "disk_write": "warning",
    "net_io": "warning",
    "disk_temp": "warning",
    "storage_cap": "warning",
    "array_degraded": "critical",
    "disk_health": "critical",
}
# 两档阈值规则：达到「告警」档时升一级为「严重」
TWO_TIER_RULES = ("disk_temp", "storage_cap")


def _fmt_rule_num(x):
    if isinstance(x, float) and x.is_integer():
        return str(int(x))
    return ("%g" % x) if isinstance(x, float) else str(x)


def _fmt_bytes(n):
    if n is None:
        return "—"
    units = ["B", "KB", "MB", "GB", "TB", "PB"]
    x = float(n)
    i = 0
    while x >= 1000 and i < len(units) - 1:
        x /= 1000.0
        i += 1
    if i == 0:
        return "%d B" % int(x)
    return "%.1f %s" % (x, units[i])

COOLDOWN = 3600
# 仅记录模式（不打断）的同类事件记录冷却更长，避免刷屏污染记录
RECORD_COOLDOWN = 6 * 3600
MAX_EVENTS = 5000
RETENTION_DAYS = 365
# 最大可配规则窗口 120 分钟（rules.py window_min max=120）+ 120 秒余量
WINDOW_KEEP = 120 * 60 + 120


def _day_ts(ts):
    """本地零点时间戳（每日计数 key）。"""
    dt = datetime.fromtimestamp(int(ts))
    return int(dt.replace(hour=0, minute=0, second=0, microsecond=0).timestamp())


def _create_table(conn):
    conn.execute("""
        CREATE TABLE IF NOT EXISTS alert_events(
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            rule TEXT NOT NULL,
            title TEXT NOT NULL,
            subject TEXT,
            kind TEXT,
            subject_id TEXT,
            peak REAL,
            unit TEXT,
            threshold REAL,
            started_at INTEGER NOT NULL,
            ended_at INTEGER,
            status TEXT NOT NULL DEFAULT 'ongoing',
            severity TEXT,
            detail TEXT,
            record_only INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL
        )""")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_alert_started ON alert_events(started_at)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_alert_rule ON alert_events(rule)")
    conn.execute("""
        CREATE TABLE IF NOT EXISTS alert_daily(
            day_ts INTEGER PRIMARY KEY,
            count INTEGER NOT NULL DEFAULT 0
        )""")
    conn.execute("""
        CREATE TABLE IF NOT EXISTS alert_reads(
            event_id INTEGER PRIMARY KEY,
            read_at INTEGER NOT NULL
        )""")
    conn.execute("""
        CREATE TABLE IF NOT EXISTS alert_acks(
            event_id INTEGER PRIMARY KEY,
            state TEXT NOT NULL,
            updated_at INTEGER NOT NULL,
            updated_by TEXT
        )""")
    conn.execute("""
        CREATE TABLE IF NOT EXISTS alert_snoozes(
            event_id INTEGER PRIMARY KEY,
            until_ts INTEGER NOT NULL,
            created_at INTEGER NOT NULL
        )""")


def _ensure_columns(conn):
    """旧库补列（严重程度 severity / 仅记录 record_only 为后加字段）。"""
    try:
        cols = {r[1] for r in conn.execute("PRAGMA table_info(alert_events)")}
    except sqlite3.Error:
        return
    if "severity" not in cols:
        try:
            conn.execute("ALTER TABLE alert_events ADD COLUMN severity TEXT")
        except sqlite3.Error:
            pass
    if "record_only" not in cols:
        try:
            conn.execute("ALTER TABLE alert_events ADD COLUMN record_only INTEGER NOT NULL DEFAULT 0")
        except sqlite3.Error:
            pass


_EVENT_SELECT = (
    "SELECT e.*, r.read_at AS read_at, a.state AS ack_state, s.until_ts AS snoozed_until "
    "FROM alert_events e LEFT JOIN alert_reads r ON r.event_id = e.id "
    "LEFT JOIN alert_acks a ON a.event_id = e.id "
    "LEFT JOIN alert_snoozes s ON s.event_id = e.id"
)


class AlertEngine:
    """告警引擎：规则求值、事件落库、通知回调与四态处置查询。"""
    def _connect_db(self):
        self._conn = sqlite3.connect(str(self.db_path), timeout=5, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        try:
            self._conn.execute("PRAGMA journal_mode=WAL")
            self._conn.execute("PRAGMA synchronous=NORMAL")
        except sqlite3.Error:
            pass
        with self._conn:
            _create_table(self._conn)
            _ensure_columns(self._conn)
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
            log.error("告警库文件损坏，已隔离重建：%s（%s；原文件：%s）", self.db_path, exc, moved or "隔离失败")
            self._connect_db()

    def __init__(self, db_path, now=None, on_event=None, profile="quiet"):
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._open_db()
        self._event_hook = on_event
        self._profile = profile if profile in ("quiet", "standard") else "quiet"
        self._rules = effective_rules(profile=self._profile)
        self._rule_map = {r["id"]: r for r in self._rules}
        # 上次记录时间（冷却用）
        self._last_record = {}
        try:
            now_ts = int(now or time.time())
            # 保留近 365 天且最多 MAX_EVENTS 条
            self._conn.execute(
                "DELETE FROM alert_events WHERE started_at < ?",
                (now_ts - RETENTION_DAYS * 86400,))
            self._conn.execute(
                "DELETE FROM alert_events WHERE id IN ("
                "SELECT id FROM alert_events ORDER BY id DESC LIMIT -1 OFFSET ?)",
                (MAX_EVENTS,))
            self._rebuild_daily()
            for row in self._conn.execute("SELECT rule, MAX(started_at) AS ts FROM alert_events GROUP BY rule"):
                self._last_record[row["rule"]] = row["ts"] or 0
            for row in self._conn.execute(
                    "SELECT rule, subject_id, MAX(started_at) AS ts FROM alert_events "
                    "WHERE subject_id IS NOT NULL GROUP BY rule, subject_id"):
                self._last_record["%s|%s" % (row["rule"], row["subject_id"])] = row["ts"] or 0
            # 重启后把上次未结束的事件标为已结束，避免永远“持续中”
            self._conn.execute(
                "UPDATE alert_events SET status='resolved', ended_at=COALESCE(ended_at, ?) "
                "WHERE status='ongoing'", (now_ts,))
            self._conn.commit()
        except sqlite3.Error as exc:
            log.warning("初始化告警库清理 / 重建失败（不影响启动）：%s", exc)
        self._cond = {}          # (rule, subject_key) -> {start, peak, ...}
        self._active = {}        # (rule, subject_key) -> {id, started_at, peak, ...}
        self._window = deque()   # (ts, dr, dw, rx, tx)

    def set_rules(self, overrides=None, profile=None):
        """应用规则覆盖值与提醒模式（热更新，无需重启）。非法覆盖值时保持现有规则。"""
        if profile is None:
            profile = self._profile
        if profile not in ("quiet", "standard"):
            profile = self._profile
        try:
            rules = effective_rules(overrides or {}, profile=profile)
        except ValueError:
            return self._rules
        with self._lock:
            self._rules = rules
            self._rule_map = {r["id"]: r for r in rules}
            self._profile = profile
        return rules

    def _emit_hook(self, action, payload):
        hook = self._event_hook
        if not hook:
            return
        try:
            hook(action, payload)
        except Exception:
            log.exception("系统事件回调失败：%s", action)

    def rules(self):
        with self._lock:
            return [dict(r) for r in self._rules]

    def _rebuild_daily(self):
        """按 alert_events 重建每日计数并清理孤儿已读记录（调用方持有连接事务）。"""
        counts = {}
        for row in self._conn.execute("SELECT started_at FROM alert_events"):
            k = _day_ts(row["started_at"])
            counts[k] = counts.get(k, 0) + 1
        self._conn.execute("DELETE FROM alert_daily")
        if counts:
            self._conn.executemany(
                "INSERT INTO alert_daily(day_ts, count) VALUES (?, ?)", list(counts.items()))
        self._conn.execute(
            "DELETE FROM alert_reads WHERE event_id NOT IN (SELECT id FROM alert_events)")
        self._conn.execute(
            "DELETE FROM alert_acks WHERE event_id NOT IN (SELECT id FROM alert_events)")
        self._conn.execute(
            "DELETE FROM alert_snoozes WHERE event_id NOT IN (SELECT id FROM alert_events)")

    def close(self):
        with self._lock:
            try:
                self._conn.close()
            except sqlite3.Error:
                pass

    # ---------- 写入事件 ----------

    def _insert_event(self, rule_id, title, subject, kind, subject_id, peak, unit,
                      threshold, started_at, detail, now=None, severity=None, record_only=False):
        created = int(time.time())
        now_ts = int(now or created)
        pruned = False
        sev = self._severity_for(rule_id, title, severity)
        with self._conn:
            cur = self._conn.execute(
                "INSERT INTO alert_events(rule, title, subject, kind, subject_id, peak, unit, "
                "threshold, started_at, ended_at, status, severity, detail, record_only, created_at) "
                "VALUES (?,?,?,?,?,?,?,?,?,NULL,'ongoing',?,?,?,?)",
                (rule_id, title, subject, kind, subject_id, peak, unit, threshold,
                 int(started_at), sev, detail, 1 if record_only else 0, created))
            event_id = cur.lastrowid
            self._conn.execute(
                "INSERT INTO alert_daily(day_ts, count) VALUES (?, 1) "
                "ON CONFLICT(day_ts) DO UPDATE SET count = count + 1",
                (_day_ts(started_at),))
            # 保留近 365 天且最多 MAX_EVENTS 条；有裁剪时重建每日计数保持精确
            cur = self._conn.execute(
                "DELETE FROM alert_events WHERE started_at < ?",
                (now_ts - RETENTION_DAYS * 86400,))
            if cur.rowcount and cur.rowcount > 0:
                pruned = True
            cur = self._conn.execute(
                "DELETE FROM alert_events WHERE id IN ("
                "SELECT id FROM alert_events ORDER BY id DESC LIMIT -1 OFFSET ?)",
                (MAX_EVENTS,))
            if cur.rowcount and cur.rowcount > 0:
                pruned = True
            if pruned:
                self._rebuild_daily()
        self._last_record[rule_id] = max(self._last_record.get(rule_id, 0), int(started_at))
        if subject_id:
            k = "%s|%s" % (rule_id, subject_id)
            self._last_record[k] = max(self._last_record.get(k, 0), int(started_at))
        if not record_only:
            self._emit_hook("alert_trigger", {
                "id": event_id, "rule": rule_id, "title": title, "subject": subject,
                "kind": kind, "subject_id": subject_id, "severity": sev,
                "started_at": int(started_at), "detail": detail,
                "threshold": threshold, "unit": unit, "record_only": False,
            })
        return event_id

    def _resolve_event(self, state, now, peak=None, emit=True):
        """调用方需已持有 self._lock。"""
        event_id = state.get("id")
        if not event_id:
            return
        info = None
        try:
            with self._conn:
                self._conn.execute(
                    "UPDATE alert_events SET status='resolved', ended_at=?, peak=?, detail=? WHERE id=?",
                    (int(now), peak if peak is not None else state.get("peak"),
                     state.get("detail", ""), event_id))
            if emit:
                row = self._conn.execute(
                    "SELECT id, rule, title, subject, kind, subject_id, severity, record_only, "
                    "started_at, ended_at FROM alert_events WHERE id=?", (event_id,)).fetchone()
                if row is not None and not row["record_only"]:
                    info = dict(row)
        except sqlite3.Error as exc:
            log.warning("标记告警事件结束失败（#%s）：%s", event_id, exc)
        if info:
            self._emit_hook("alert_recover", {
                "id": info["id"], "rule": info["rule"], "title": info["title"],
                "subject": info["subject"], "kind": info["kind"],
                "subject_id": info["subject_id"], "severity": info["severity"],
                "started_at": info["started_at"], "ended_at": info["ended_at"],
                "record_only": False,
            })

    def _update_peak(self, state, peak):
        if peak is None:
            return
        if state.get("peak") is None or peak > state["peak"]:
            state["peak"] = peak

    def _can_record(self, rule_id, now, gap=None):
        last = self._last_record.get(rule_id, 0)
        return (now - last) >= (COOLDOWN if gap is None else gap)

    def _can_record_key(self, rule_id, subject_id, now, gap=None):
        if subject_id is None:
            return self._can_record(rule_id, now, gap)
        last = self._last_record.get("%s|%s" % (rule_id, subject_id), 0)
        return (now - last) >= (COOLDOWN if gap is None else gap)

    def _update_event_fields(self, state, title, threshold, peak, detail, severity=None):
        event_id = state.get("id")
        if not event_id:
            return
        try:
            with self._conn:
                if severity is None:
                    self._conn.execute(
                        "UPDATE alert_events SET title=?, threshold=?, peak=?, detail=? WHERE id=?",
                        (title, threshold, peak, detail, event_id))
                else:
                    self._conn.execute(
                        "UPDATE alert_events SET title=?, threshold=?, peak=?, detail=?, "
                        "severity=? WHERE id=?",
                        (title, threshold, peak, detail, severity, event_id))
        except sqlite3.Error as exc:
            log.warning("更新告警事件字段失败（#%s）：%s", event_id, exc)

    # ---------- 每秒钟评估 ----------

    def on_sample(self, sample, containers=None, now=None):
        now = int(now or sample.get("ts") or time.time())
        storage = sample.get("storage") or {}
        network = sample.get("network") or {}
        with self._lock:
            try:
                self._window.append((
                    now,
                    storage.get("dr_bytes_inc") or 0,
                    storage.get("dw_bytes_inc") or 0,
                    network.get("rx_bytes_inc") or 0,
                    network.get("tx_bytes_inc") or 0,
                ))
                cutoff = now - WINDOW_KEEP
                while self._window and self._window[0][0] < cutoff:
                    self._window.popleft()
            except Exception as exc:
                log.warning("记录告警统计窗口采样失败：%s", exc)
            evals = [
                ("temp_high", lambda: self._eval_temp(sample, now)),
                ("disk_temp", lambda: self._eval_disk_temp(sample, now)),
                ("storage_cap", lambda: self._eval_storage_cap(sample, now)),
                ("array_degraded", lambda: self._eval_array_degraded(sample, now)),
                ("disk_health", lambda: self._eval_disk_health(sample, now)),
                ("mem_low", lambda: self._eval_mem(sample, now)),
                ("cpu_high", lambda: self._eval_cpu(sample, containers, now)),
                ("window", lambda: self._eval_window(sample, now)),
            ]
            for rid, fn in evals:
                try:
                    rule = self._rule_map.get(rid)
                    if rule is not None and not rule.get("enabled", True):
                        self._silence_rule(rid, now)
                        continue
                    fn()
                except Exception:
                    # 单条规则异常不影响其它规则
                    log.exception("告警规则评估失败：%s", rid)

    def _silence_rule(self, rule_id, now):
        for ck in [k for k in self._cond if k[0] == rule_id]:
            self._cond.pop(ck, None)
        for ak in [k for k in self._active if k[0] == rule_id]:
            self._resolve_event(self._active.pop(ak), now, emit=False)

    def _eval_sustained(self, rule_id, key, condition, value, now, make_title,
                        make_detail, subject, kind, subject_id, threshold=None,
                        per_subject=False):
        rule = self._rule_map[rule_id]
        cond_key = (rule_id, key)
        active_key = (rule_id, key)
        thr = rule["threshold"] if threshold is None else threshold
        record_only = rule.get("mode") == "record"
        gap = RECORD_COOLDOWN if record_only else COOLDOWN
        if condition:
            st = self._cond.get(cond_key)
            if st is None:
                st = {"start": now, "peak": value}
                self._cond[cond_key] = st
            self._update_peak(st, value)
            active = self._active.get(active_key)
            if active is not None:
                self._update_peak(active, value)
                detail = make_detail(value)
                title = make_title(value)
                active["detail"] = detail
                # 同一条事件内阈值升降（例如留意 ↔ 告警）时同步更新记录，
                # 避免降档后残留高档的标题 / 阈值 / 严重程度；规则分级热更新也在这里落库。
                old_sev = active.get("severity")
                sev = self._severity_for(rule_id, title)
                if (active.get("threshold") is None or thr != active.get("threshold")
                        or active.get("title") != title
                        or active.get("severity") != sev):
                    active["threshold"] = thr
                    active["title"] = title
                    active["unit"] = rule["unit"]
                    active["severity"] = sev
                    self._update_event_fields(active, title, thr, active.get("peak"), detail, sev)
                    if (not active.get("record_only", record_only) and old_sev in SEVERITY_RANK
                            and sev in SEVERITY_RANK
                            and SEVERITY_RANK[sev] > SEVERITY_RANK[old_sev]):
                        self._emit_hook("alert_escalate", {
                            "id": active.get("id"), "rule": rule_id, "title": title,
                            "subject": subject, "kind": kind, "subject_id": subject_id,
                            "severity": sev, "old_severity": old_sev,
                            "started_at": active.get("started_at"), "detail": detail,
                            "record_only": False,
                        })
                return
            can = (self._can_record_key(rule_id, subject_id, now, gap)
                   if per_subject else self._can_record(rule_id, now, gap))
            if now - st["start"] >= rule["duration"] and can:
                detail = make_detail(value)
                title = make_title(value)
                event_id = self._insert_event(
                    rule_id, title, subject, kind, subject_id,
                    st["peak"], rule["unit"], thr, st["start"], detail, now=now,
                    record_only=record_only)
                self._active[active_key] = {
                    "id": event_id, "started_at": st["start"], "peak": st["peak"],
                    "detail": detail, "rule": rule_id, "subject": subject,
                    "kind": kind, "subject_id": subject_id, "title": title,
                    "threshold": thr, "unit": rule["unit"],
                    "severity": self._severity_for(rule_id, title),
                    "record_only": record_only,
                }
        else:
            if cond_key in self._cond:
                self._cond.pop(cond_key, None)
            active = self._active.pop(active_key, None)
            if active is not None:
                self._resolve_event(active, now)

    def _eval_temp(self, sample, now):
        cpu_t = sample.get("temp_cpu")
        if cpu_t is None:
            return
        rule = self._rule_map["temp_high"]
        def title(_v, rule=rule):
            return "温度超过 %s°C · CPU 封装" % _fmt_rule_num(rule["threshold"])
        def detail(v):
            return "CPU 封装 当前 %.1f°C，按阈值 %d°C 判定；每 %d 分钟复核。" % (
                v, rule["threshold"], rule["duration"] // 60)
        self._eval_sustained("temp_high", "cpu", cpu_t > rule["threshold"],
                             float(cpu_t), now, title, detail,
                             "CPU 封装", "温度", "temp")

    def _eval_disk_temp(self, sample, now):
        storage = sample.get("storage") or {}
        disks = storage.get("disks") or []
        rule = self._rule_map["disk_temp"]
        live_keys = set()
        for d in disks:
            name = d.get("name")
            temp = d.get("temp_c")
            if name:
                live_keys.add(("disk_temp", "disk:" + str(name)))
            if not name or temp is None:
                continue
            nvme = "nvme" in str(name).lower() or d.get("type") == "NVMe SSD"
            tiers = rule.get("tiers") or {}
            if nvme:
                warn_th, crit_th, cls = tiers.get("NVMe", (70.0, 80.0, "NVMe"))
            elif d.get("rotational") or d.get("type") in ("HDD", "磁盘"):
                warn_th, crit_th, cls = tiers.get("HDD", (45.0, 55.0, "HDD"))
            else:
                warn_th, crit_th, cls = tiers.get("SSD", (60.0, 70.0, "SSD"))
            key = "disk:" + str(name)
            cond = float(temp) >= warn_th
            tier_thr = crit_th if float(temp) >= crit_th else warn_th
            tier_word = "告警" if float(temp) >= crit_th else "留意"
            def title(_v, name=name, tier_word=tier_word):
                return "硬盘温度%s · %s" % (tier_word, name)
            def detail(v, name=name, cls=cls, warn_th=warn_th, crit_th=crit_th, tier_word=tier_word):
                return "%s（%s）当前 %.1f°C，达到%s阈值 %d°C；每 %d 分钟复核。" % (
                    name, cls, v, tier_word, crit_th if tier_word == "告警" else warn_th,
                    rule["duration"] // 60)
            self._eval_sustained("disk_temp", key, cond, float(temp), now, title, detail,
                                 "硬盘 · " + str(name), "硬盘", str(name),
                                 threshold=tier_thr, per_subject=True)
        for ck in list(self._cond.keys()):
            if ck[0] == "disk_temp" and ck not in live_keys and disks:
                self._cond.pop(ck, None)
        for ak in list(self._active.keys()):
            if ak[0] == "disk_temp" and ak not in live_keys and disks:
                self._resolve_event(self._active.pop(ak), now)

    def _eval_storage_cap(self, sample, now):
        storage = sample.get("storage") or {}
        vols = storage.get("volumes") or []
        rule = self._rule_map["storage_cap"]
        live_keys = set()
        for v in vols:
            pct = v.get("pct")
            mount = v.get("mount")
            if mount:
                live_keys.add(("storage_cap", "vol:" + str(mount)))
            if pct is None or not mount:
                continue
            key = "vol:" + str(mount)
            label = v.get("label") or mount
            if v.get("kind") == "system":
                subject = "系统盘（/）"
                kind = "系统盘"
                short = "系统盘"
            else:
                subject = "%s（%s）" % (label, mount)
                kind = "存储空间"
                short = label
            warn_th = float(rule.get("warn", 85))
            crit_th = float(rule.get("crit", 95))
            cond = float(pct) >= warn_th
            tier_thr = crit_th if float(pct) >= crit_th else warn_th
            tier_word = "告警" if float(pct) >= crit_th else "留意"
            def title(_v, short=short, tier_word=tier_word):
                return "存储空间容量%s · %s" % (tier_word, short)
            def detail(x, subject=subject, tier_word=tier_word, v=v):
                rule_thr = crit_th if tier_word == "告警" else warn_th
                return "%s 已用 %.1f%%（%s / %s），达到%s阈值 %s%%；每 %d 分钟复核。" % (
                    subject, x, _fmt_bytes(v.get("used")), _fmt_bytes(v.get("total")),
                    tier_word, _fmt_rule_num(rule_thr), rule["duration"] // 60)
            self._eval_sustained("storage_cap", key, cond, round(float(pct), 2), now,
                                 title, detail, subject, kind, str(mount),
                                 threshold=tier_thr, per_subject=True)
        for ck in list(self._cond.keys()):
            if ck[0] == "storage_cap" and ck not in live_keys and vols:
                self._cond.pop(ck, None)
        # 卷从采集结果消失可能是 statvfs 瞬时失败：保留活动事件，只有明确观测到低于阈值才结束

    def _eval_array_degraded(self, sample, now):
        storage = sample.get("storage") or {}
        arrays = storage.get("arrays") or []
        live_keys = set()
        for a in arrays:
            name = a.get("name")
            if not name:
                continue
            key = "array:" + str(name)
            live_keys.add(("array_degraded", key))
            faulty = [m for m in (a.get("members") or []) if m.get("faulty")]
            cond = bool(a.get("degraded")) or bool(faulty)
            missing_n = int(a.get("degraded_count") or 0)
            if not missing_n and faulty:
                missing_n = len(faulty)
            if not missing_n and cond:
                missing_n = 1
            level_label = a.get("level_label") or a.get("level") or "阵列"
            subject = "%s（%s）" % (name, level_label)
            def title(_v, subject=subject):
                return "阵列降级 · %s" % subject
            def detail(_v, a=a, faulty=faulty, missing_n=missing_n):
                parts = []
                if missing_n:
                    parts.append("缺少 %d 个成员" % missing_n)
                if faulty:
                    parts.append("故障成员：" + "、".join(
                        str(m.get("name") or m.get("disk")) for m in faulty))
                if not parts:
                    parts.append("阵列处于降级状态")
                rem = a.get("remaining_fault_tolerance")
                extra = "；当前剩余容错 %s" % rem if rem is not None else ""
                return "阵列 %s 处于降级状态（%s）%s。请优先备份并检查故障盘。" % (
                    a.get("name"), "，".join(parts), extra)
            self._eval_sustained("array_degraded", key, cond, float(max(1, missing_n)), now,
                                 title, detail, subject, "阵列", str(name),
                                 threshold=1, per_subject=True)
        for ck in list(self._cond.keys()):
            if ck[0] == "array_degraded" and ck not in live_keys and arrays:
                self._cond.pop(ck, None)
        for ak in list(self._active.keys()):
            if ak[0] == "array_degraded" and ak not in live_keys and arrays:
                self._resolve_event(self._active.pop(ak), now)

    def _eval_disk_health(self, sample, now):
        storage = sample.get("storage") or {}
        smart = storage.get("smart") or {}
        smart_disks = smart.get("disks") or {}
        live_keys = set()
        disks = storage.get("disks") or []
        for d in disks:
            name = d.get("name")
            if not name:
                continue
            info = smart_disks.get(name) or {}
            key = "disk:" + str(name)
            live_keys.add(("disk_health", key))
            # 仅在 SMART 可读时判定；无法读取保持沉默，不误报也不误恢复
            if not info.get("ok"):
                continue
            signals = []
            if info.get("healthy") is False:
                signals.append("健康状态异常")
            if (info.get("critical_warning") or 0) > 0:
                signals.append("严重警告 %d" % info["critical_warning"])
            if (info.get("pending") or 0) > 0:
                signals.append("待映射扇区 %d" % info["pending"])
            if (info.get("offline_uncorrectable") or 0) > 0:
                signals.append("离线不可修正 %d" % info["offline_uncorrectable"])
            if (info.get("reported_uncorrectable") or 0) > 0:
                signals.append("报告不可修正 %d" % info["reported_uncorrectable"])
            if (info.get("reallocated") or 0) > 0:
                signals.append("重映射扇区 %d" % info["reallocated"])
            if (info.get("media_errors") or 0) > 0:
                signals.append("介质错误 %d" % info["media_errors"])
            cond = bool(signals)
            def title(_v, name=name):
                return "硬盘健康异常 · %s" % name
            def detail(_v, name=name, signals=signals):
                return "%s：%s；请优先备份并检查该盘（SMART 健康判定）。" % (
                    name, "、".join(signals))
            self._eval_sustained("disk_health", key, cond,
                                 float(len(signals)) if cond else 0.0,
                                 now, title, detail,
                                 "硬盘 · " + str(name), "硬盘", str(name),
                                 threshold=1, per_subject=True)
        for ck in list(self._cond.keys()):
            if ck[0] == "disk_health" and ck not in live_keys and disks:
                self._cond.pop(ck, None)
        for ak in list(self._active.keys()):
            if ak[0] == "disk_health" and ak not in live_keys and disks:
                self._resolve_event(self._active.pop(ak), now)

    def _eval_mem(self, sample, now):
        mem = sample.get("memory") or {}
        total = mem.get("total") or 0
        avail = mem.get("available")
        if not total or avail is None:
            return
        avail_pct = avail / total * 100.0
        rule = self._rule_map["mem_low"]
        def title(_v, rule=rule):
            return "可用内存低于 %s%%" % _fmt_rule_num(rule["threshold"])
        def detail(v):
            return "可用内存仅占 %.1f%%（%.1f GB / %.1f GB）。" % (v, avail / GB, total / GB)
        self._eval_sustained("mem_low", "mem", avail_pct < float(rule["threshold"]),
                             round(avail_pct, 2), now, title, detail, "内存", "内存", "mem")

    def _eval_cpu(self, sample, containers, now):
        rule = self._rule_map["cpu_high"]
        cpu_thr = float(rule["threshold"])
        candidates = []
        # 容器
        if containers:
            for c in (containers.get("items") or []):
                if c.get("state") != "running":
                    continue
                cpu = c.get("cpu_pct")
                if cpu is not None and cpu >= cpu_thr:
                    candidates.append({
                        "key": "c:%s" % (c.get("name") or c.get("id")),
                        "name": c.get("name") or c.get("id"),
                        "subject": c.get("name") or c.get("id"),
                        "kind": "容器",
                        "subject_id": c.get("id") or c.get("name"),
                        "cpu": cpu,
                    })
        # 进程（取 CPU 前 15）
        pobj = sample.get("processes") or {}
        procs = pobj.get("top_cpu") or []
        has_procs = pobj.get("top_cpu") is not None and int(pobj.get("total", 1) or 0) > 0
        for p in procs:
            cpu = p.get("cpu_pct")
            if cpu is not None and cpu >= cpu_thr:
                candidates.append({
                    "key": "p:%s" % p.get("pid"),
                    "name": p.get("name") or ("pid %s" % p.get("pid")),
                    "subject": "%s (pid %s)" % (p.get("name"), p.get("pid")),
                    "kind": "进程",
                    "subject_id": str(p.get("pid")),
                    "cpu": cpu,
                })
        live_keys = set()
        for c in candidates:
            live_keys.add((("cpu_high", c["key"])))
            def title(_v, c=c):
                return "%s 持续高占用 CPU" % c["name"]
            def detail(v, c=c, rule=rule):
                return "%s 当前占用 %.1f%%（阈值 %s%%；单核 100%% = 1 个核），已持续判定 %d 分钟。" % (
                    c["name"], v, _fmt_rule_num(rule["threshold"]), rule["duration"] // 60)
            self._eval_sustained("cpu_high", c["key"], True, float(c["cpu"]), now,
                                 title, detail, c["subject"], c["kind"], c["subject_id"],
                                 per_subject=True)
        # 不再超阈值的对象清零并结束；数据源不可用时保留活动事件（无观测 ≠ 已恢复）
        for key in list(self._cond.keys()):
            if (key[0] == "cpu_high" and key not in live_keys
                    and (containers is not None if key[1].startswith("c:") else has_procs)):
                self._cond.pop(key, None)
        for key in list(self._active.keys()):
            if (key[0] == "cpu_high" and key not in live_keys
                    and (containers is not None if key[1].startswith("c:") else has_procs)):
                active = self._active.pop(key)
                self._resolve_event(active, now)

    def _window_sums(self, seconds, now):
        window = self._window
        if not window:
            return None
        cutoff = now - seconds
        recent = [x for x in window if x[0] >= cutoff]
        if not recent:
            return None
        span = min(seconds, now - recent[0][0] + 1)
        if span < 5:
            return None
        return {
            "span": span,
            "dr": sum(x[1] for x in recent),
            "dw": sum(x[2] for x in recent),
            "rx": sum(x[3] for x in recent),
            "tx": sum(x[4] for x in recent),
        }

    def _eval_window(self, sample, now):
        # 写入磁盘
        rule = self._rule_map["disk_write"]
        if not rule.get("enabled", True):
            self._silence_rule("disk_write", now)
        else:
            stats = self._window_sums(int(rule.get("window", 600)), now)
            if stats:
                write_gb = stats["dw"] / GB
                self._eval_window_rule(
                    "disk_write", stats["dw"] >= rule["bytes"], write_gb,
                    "磁盘写入量突增", "磁盘",
                    "过去 %d 分钟累计写入 %.2f GB（阈值 %s GB）。" % (
                        max(1, int(stats["span"] // 60)), write_gb,
                        _fmt_rule_num(rule["threshold"])),
                    now)
        # 发送或接收
        rule2 = self._rule_map["net_io"]
        if not rule2.get("enabled", True):
            self._silence_rule("net_io", now)
            return
        stats2 = self._window_sums(int(rule2.get("window", 600)), now)
        if not stats2:
            return
        io_bytes = max(stats2["rx"], stats2["tx"])
        direction = "接收" if stats2["rx"] >= stats2["tx"] else "发送"
        io_gb = io_bytes / GB
        self._eval_window_rule(
            "net_io", io_bytes >= rule2["bytes"], io_gb,
            "网络%s量突增" % direction, "网络",
            "过去 %d 分钟累计%s %.2f GB（阈值 %s GB）。" % (
                max(1, int(stats2["span"] // 60)), direction, io_gb,
                _fmt_rule_num(rule2["threshold"])),
            now)

    def _eval_window_rule(self, rule_id, condition, value_gb, title, subject, detail, now):
        rule = self._rule_map[rule_id]
        key = (rule_id, "window")
        record_only = rule.get("mode") == "record"
        gap = RECORD_COOLDOWN if record_only else COOLDOWN
        if condition:
            active = self._active.get(key)
            if active is None:
                if self._can_record(rule_id, now, gap):
                    # 窗口累计类规则没有具体对象，kind 留空（前端回退规则短名：磁盘 / 网络）
                    event_id = self._insert_event(
                        rule_id, title, subject, "", "window",
                        round(value_gb, 2), rule["unit"], rule["threshold"],
                        now, detail, now=now, record_only=record_only)
                    self._active[key] = {
                        "id": event_id, "started_at": now, "peak": round(value_gb, 2),
                        "detail": detail, "rule": rule_id, "title": title,
                    }
                return
            self._update_peak(active, round(value_gb, 2))
            active["detail"] = detail
            if active.get("title") != title:
                active["title"] = title
                self._update_event_fields(active, title, rule["threshold"], active.get("peak"), detail)
        else:
            # 窗口逐步滑出阈值后，给事件标记结束（延迟 60 秒避免抖动）
            active = self._active.get(key)
            if active is not None:
                if now - active.get("started_at", now) >= 60:
                    state = self._active.pop(key)
                    self._resolve_event(state, now)

    def get_event(self, event_id, now=None):
        now = int(now or time.time())
        try:
            with self._lock:
                row = self._conn.execute(
                    "SELECT e.*, r.read_at AS read_at, a.state AS ack_state, s.until_ts AS snoozed_until "
                    "FROM alert_events e LEFT JOIN alert_reads r ON r.event_id = e.id "
                    "LEFT JOIN alert_acks a ON a.event_id = e.id "
                    "LEFT JOIN alert_snoozes s ON s.event_id = e.id WHERE e.id=?",
                    (int(event_id),)).fetchone()
            if not row:
                return None
            return self._decorate(row, now)
        except (sqlite3.Error, ValueError, TypeError):
            return None

    # ---------- 状态 / 清理 ----------

    def _severity_for(self, rule_id, title, stored=None):
        """严重程度：规则默认值（管理员可覆盖）＋ 两档规则的「告警」档升一级。
        合并时取更高等级（critical > severe > warning），不把管理员配置的
        高等级（例如把硬盘温度设为「故障」）降级。
        """
        sev = stored
        if not sev:
            rule = self._rule_map.get(rule_id) or {}
            sev = rule.get("severity") or SEVERITY_BY_RULE.get(rule_id, "warning")
        if sev not in SEVERITY_ORDER:
            sev = "warning"
        if rule_id in TWO_TIER_RULES and title and "告警" in str(title):
            if SEVERITY_ORDER.index(sev) > SEVERITY_ORDER.index("severe"):
                sev = "severe"
        return sev

    def _disposition(self, d):
        """四态处置：条件消失 → 已恢复；否则按用户处置（已处理 / 长期关注 / 待处理）。"""
        if d.get("status") == "resolved":
            return "recovered"
        ack = d.get("ack_state")
        if ack == "handled":
            return "handled"
        if ack == "watching":
            return "watching"
        return "pending"

    def _decorate(self, row, now):
        d = dict(row)
        read_at = d.pop("read_at", None)
        ack = d.pop("ack_state", None)
        snooze_until = d.pop("snoozed_until", None)
        d["read"] = read_at is not None
        d["read_at"] = read_at
        ack = ACK_STATE_ALIASES.get(ack, ack) if ack else None
        d["ack_state"] = ack if ack in ACK_STATES else None
        d["snoozed_until"] = int(snooze_until) if snooze_until else None
        # 持续中的事件以内存态为准：峰值 / 详情 / 标题 / 阈值随每次采样刷新，结束时再写回库
        if d.get("status") == "ongoing":
            active = None
            try:
                with self._lock:
                    for st in self._active.values():
                        if st.get("id") == d.get("id"):
                            active = dict(st)
                            break
            except Exception:
                active = None
            if active:
                if active.get("peak") is not None:
                    d["peak"] = active["peak"]
                if active.get("detail"):
                    d["detail"] = active["detail"]
                if active.get("title"):
                    d["title"] = active["title"]
                if active.get("threshold") is not None:
                    d["threshold"] = active["threshold"]
                if active.get("unit"):
                    d["unit"] = active["unit"]
                # 持续中的事件按当前规则与当前档位重算严重程度（含管理员热更新）
                d["severity"] = None
        alias = TITLE_ALIASES.get(d.get("rule") or "", {}).get(d.get("title"))
        if alias:
            d["title"] = alias
        d["duration_seconds"] = max(0, int((d.get("ended_at") or now) - d["started_at"]))
        d["severity"] = self._severity_for(d.get("rule"), d.get("title"), d.get("severity"))
        d["severity_label"] = SEVERITY_LABELS.get(d["severity"], "警告")
        d["disposition"] = self._disposition(d)
        d["snoozed"] = bool(d["snoozed_until"] and d["snoozed_until"] > int(now))
        d["record_only"] = bool(d.get("record_only"))
        return d

    def set_event_state(self, event_id, state, now=None, user=None, snooze_minutes=None):
        """用户对告警的处置。
        - handled 已处理：移出待办，不再提醒（旧的 dismissed 同义）
        - watching 长期关注：留在待办顶部，不再弹框（旧的 pinned 同义）
        - snoozed 稍后提醒：不改处置状态，只推迟下一次提醒
        - cleared 恢复提醒：清除处置与稍后提醒，回到待处理
        """
        now = int(now or time.time())
        state = ACK_STATE_ALIASES.get(state, state)
        if state not in ("handled", "watching", "snoozed", "cleared"):
            raise ValueError("state 只能是 handled / watching / snoozed / cleared")
        if state == "snoozed":
            if isinstance(snooze_minutes, bool):
                raise ValueError("稍后提醒需要指定时长（分钟）")
            if isinstance(snooze_minutes, str):
                raw = snooze_minutes.strip()
                if not (raw.isascii() and raw.isdigit()):
                    raise ValueError("稍后提醒需要指定时长（分钟）")
                snooze_minutes = int(raw)
            if not isinstance(snooze_minutes, int):
                raise ValueError("稍后提醒需要指定时长（分钟）")
            if snooze_minutes not in SNOOZE_MINUTES:
                raise ValueError("稍后提醒时长只能是 30 分钟 / 2 小时 / 明天")
        if isinstance(event_id, bool):
            raise ValueError("无效的告警编号")
        if isinstance(event_id, int):
            eid = event_id
        elif isinstance(event_id, str) and event_id.isascii():
            if not (event_id.isdigit() and 1 <= len(event_id) <= 18):
                raise ValueError("无效的告警编号")
            try:
                eid = int(event_id)
            except (ValueError, OverflowError):
                raise ValueError("无效的告警编号")
        else:
            raise ValueError("无效的告警编号")
        if eid <= 0 or eid > MAX_EVENT_ID:
            raise ValueError("无效的告警编号")
        try:
            with self._lock:
                row = self._conn.execute("SELECT id, status FROM alert_events WHERE id=?", (eid,)).fetchone()
                if not row:
                    return None
                with self._conn:
                    if state == "cleared":
                        self._conn.execute("DELETE FROM alert_acks WHERE event_id=?", (eid,))
                        self._conn.execute("DELETE FROM alert_snoozes WHERE event_id=?", (eid,))
                    elif state == "snoozed":
                        # 只推迟提醒，不改变处置状态
                        self._conn.execute(
                            "INSERT INTO alert_snoozes(event_id, until_ts, created_at) VALUES (?,?,?) "
                            "ON CONFLICT(event_id) DO UPDATE SET until_ts=excluded.until_ts, "
                            "created_at=excluded.created_at",
                            (eid, now + snooze_minutes * 60, now))
                        self._conn.execute(
                            "INSERT OR IGNORE INTO alert_reads(event_id, read_at) VALUES (?,?)",
                            (eid, now))
                    else:
                        self._conn.execute(
                            "INSERT INTO alert_acks(event_id, state, updated_at, updated_by) "
                            "VALUES (?,?,?,?) ON CONFLICT(event_id) DO UPDATE SET "
                            "state=excluded.state, updated_at=excluded.updated_at, updated_by=excluded.updated_by",
                            (eid, state, now, (user or "")[:64] or None))
                        # 处置即视为已读；同时清掉稍后提醒
                        self._conn.execute(
                            "INSERT OR IGNORE INTO alert_reads(event_id, read_at) VALUES (?,?)",
                            (eid, now))
                        self._conn.execute("DELETE FROM alert_snoozes WHERE event_id=?", (eid,))
                # 返回真实已读状态：cleared 只取消处置，不会凭空把未读变成已读
                read_row = self._conn.execute(
                    "SELECT 1 FROM alert_reads WHERE event_id=?", (eid,)).fetchone()
                read = read_row is not None
                unread = self._unread_count_locked()
                pending = self._pending_count_locked(now)
                ev_row = self._conn.execute(
                    "SELECT status FROM alert_events WHERE id=?", (eid,)).fetchone()
                snooze_row = self._conn.execute(
                    "SELECT until_ts FROM alert_snoozes WHERE event_id=?", (eid,)).fetchone()
                snoozed_until = int(snooze_row["until_ts"]) if snooze_row else None
                ack_row = self._conn.execute(
                    "SELECT state FROM alert_acks WHERE event_id=?", (eid,)).fetchone()
                ack_state = ACK_STATE_ALIASES.get(ack_row["state"], ack_row["state"]) if ack_row else None
            disposition = self._disposition({
                "status": ev_row["status"] if ev_row else "resolved",
                "ack_state": ack_state,
            })
            return {"event_id": eid, "state": None if state == "cleared" else state,
                    "ack_state": ack_state, "disposition": disposition,
                    "snoozed_until": snoozed_until,
                    "read": read, "unread_count": unread, "pending_count": pending}
        except (sqlite3.Error, OverflowError) as exc:
            log.warning("更新告警处置状态失败（#%s）：%s", eid, exc)
            return None

    def clear_reads(self):
        try:
            with self._lock:
                with self._conn:
                    cur = self._conn.execute("DELETE FROM alert_reads")
                    deleted = cur.rowcount or 0
                unread = self._unread_count_locked()
            return {"scope": "reads", "deleted": deleted, "unread_count": unread}
        except sqlite3.Error:
            log.exception("清空告警已读记录失败")
            raise

    def clear_all(self):
        """清空告警记录（事件 / 每日计数 / 已读 / 处置状态）并重置内存态。"""
        try:
            with self._lock:
                with self._conn:
                    n_events = self._conn.execute("SELECT COUNT(*) FROM alert_events").fetchone()[0]
                    n_reads = self._conn.execute("SELECT COUNT(*) FROM alert_reads").fetchone()[0]
                    n_acks = self._conn.execute("SELECT COUNT(*) FROM alert_acks").fetchone()[0]
                    n_snoozes = self._conn.execute("SELECT COUNT(*) FROM alert_snoozes").fetchone()[0]
                    self._conn.execute("DELETE FROM alert_acks")
                    self._conn.execute("DELETE FROM alert_snoozes")
                    self._conn.execute("DELETE FROM alert_reads")
                    self._conn.execute("DELETE FROM alert_daily")
                    self._conn.execute("DELETE FROM alert_events")
                self._cond.clear()
                self._active.clear()
                self._last_record.clear()
                self._window.clear()
                vacuum_ok = True
                try:
                    self._conn.execute("VACUUM")
                except sqlite3.Error as exc:
                    vacuum_ok = False
                    log.warning("清理告警后 VACUUM 失败（不影响已清理的数据）：%s", exc)
            return {"scope": "alerts", "events": int(n_events or 0),
                    "reads": int(n_reads or 0), "acks": int(n_acks or 0),
                    "snoozes": int(n_snoozes or 0),
                    "vacuum": vacuum_ok}
        except sqlite3.Error:
            log.exception("清空告警记录失败")
            raise

    def heatmap(self, year=None, now=None, monitored_since=None):
        """按自然年返回每日告警数（年度告警日历）。
        days 覆盖整年 1/1–12/31，每天带 monitored / future 标记：
        - monitored：处于监测期（系统最早有记录的一天之后），或当天本身有告警记录
        - future：晚于今天（未到），不计入统计
        """
        now = int(now or time.time())
        current_year = datetime.fromtimestamp(now).year
        if year is None:
            year = current_year
        try:
            year = int(year)
        except (TypeError, ValueError):
            raise ValueError("year 必须是年份数字")
        if year < 2000 or year > current_year:
            raise ValueError("年份超出范围（不能晚于当前年份）")
        start_dt = datetime(year, 1, 1)
        end_dt = datetime(year + 1, 1, 1)
        start_ts = int(start_dt.timestamp())
        end_ts = int(end_dt.timestamp())
        counts = {}
        total = 0
        max_count = 0
        first_ts = None
        last_ts = None
        day_sev = {}
        year_months = {}
        try:
            with self._lock:
                for r in self._conn.execute(
                        "SELECT day_ts, count FROM alert_daily WHERE day_ts >= ? AND day_ts < ?",
                        (start_ts, end_ts)):
                    c = int(r["count"] or 0)
                    counts[int(r["day_ts"])] = c
                    total += c
                    if c > max_count:
                        max_count = c
                row = self._conn.execute(
                    "SELECT MIN(day_ts) AS m, MAX(day_ts) AS x FROM alert_daily").fetchone()
                if row:
                    if row["m"]:
                        first_ts = int(row["m"])
                    if row["x"]:
                        last_ts = int(row["x"])
                # 每日最高严重程度（按事件逐条解析，取当天最高级）
                for r in self._conn.execute(
                        "SELECT started_at, rule, title, severity FROM alert_events "
                        "WHERE started_at >= ? AND started_at < ?", (start_ts, end_ts)):
                    dts = _day_ts(int(r["started_at"]))
                    sev = self._severity_for(r["rule"], r["title"], r["severity"])
                    if SEVERITY_RANK.get(sev, 0) > SEVERITY_RANK.get(day_sev.get(dts, ""), 0):
                        day_sev[dts] = sev
                # 各年每月告警数（供年份 / 月份选择器画强度条）
                for r in self._conn.execute("SELECT day_ts, count FROM alert_daily"):
                    dts = int(r["day_ts"])
                    dt = datetime.fromtimestamp(dts)
                    ym = year_months.setdefault(dt.year, [0] * 12)
                    ym[dt.month - 1] += int(r["count"] or 0)
        except sqlite3.Error:
            first_ts = None
            last_ts = None
        # 监测起点：优先用应用首次采样时间，其次用最早一条告警记录
        coverage_from = None
        if monitored_since:
            try:
                coverage_from = int(monitored_since)
            except (TypeError, ValueError):
                coverage_from = None
        if coverage_from is None:
            coverage_from = first_ts
        coverage_day = _day_ts(coverage_from) if coverage_from else None
        # 有记录的最早一天（监测起点与最早告警取更早者）：年份下拉与日期跳转都以它为界
        earliest_day = coverage_day
        if first_ts:
            first_day = _day_ts(first_ts)
            earliest_day = first_day if earliest_day is None else min(earliest_day, first_day)
        # 年份列表：有记录的最早年份 → 当前年（不无限展开），并包含显式请求的年份
        min_year = current_year
        if earliest_day:
            min_year = min(current_year, datetime.fromtimestamp(earliest_day).year)
        year_set = set(range(current_year, min_year - 1, -1))
        if year < min_year:
            year_set.add(year)
        years = []
        try:
            with self._lock:
                for y in sorted(year_set, reverse=True):
                    ys = int(datetime(y, 1, 1).timestamp())
                    ye = int(datetime(y + 1, 1, 1).timestamp())
                    cnt = 0
                    for r in self._conn.execute(
                            "SELECT COALESCE(SUM(count), 0) AS s FROM alert_daily "
                            "WHERE day_ts >= ? AND day_ts < ?", (ys, ye)):
                        cnt = int(r["s"] or 0)
                    years.append({"year": y, "total": cnt})
        except sqlite3.Error:
            years = [{"year": current_year, "total": 0}]
        days = []
        from datetime import date
        one = timedelta(days=1)
        cur = date(year, 1, 1)
        end_date = date(year, 12, 31)
        today = datetime.fromtimestamp(now).date()
        monitored_days = 0
        while cur <= end_date:
            ts = int(datetime(cur.year, cur.month, cur.day).timestamp())
            c = counts.get(ts, 0)
            future = cur > today
            monitored = (not future) and (c > 0 or (coverage_day is not None and ts >= coverage_day))
            if monitored:
                monitored_days += 1
            days.append({
                "date": cur.strftime("%Y-%m-%d"),
                "count": c,
                "future": future,
                "monitored": monitored,
                "sev": day_sev.get(ts, ""),
            })
            cur += one
        range_from = None
        if earliest_day:
            range_from = datetime.fromtimestamp(earliest_day).strftime("%Y-%m-%d")
        return {
            "year": year,
            "current_year": current_year,
            "years": years,
            "days": days,
            "total": total,
            "max": max_count,
            "monitored_since": coverage_day,
            "monitored_days": monitored_days,
            "year_months": [{"year": y, "months": year_months.get(y, [0] * 12)}
                            for y in sorted(year_months.keys(), reverse=True)],
            "first_ts": first_ts,
            "last_ts": last_ts,
            "today": today.strftime("%Y-%m-%d"),
            "range_from": range_from,
            "range_to": today.strftime("%Y-%m-%d"),
        }

    # ---------- 查询 ----------

    def _unread_count_locked(self):
        row = self._conn.execute(
            "SELECT COUNT(*) AS n FROM alert_events e "
            "LEFT JOIN alert_reads r ON r.event_id = e.id "
            "WHERE r.event_id IS NULL AND COALESCE(e.record_only, 0)=0").fetchone()
        return int(row["n"]) if row and row["n"] is not None else 0

    def _pending_count_locked(self, now):
        """需要处理 N：持续中 + 未处置（既非已处理也非长期关注）+ 未处于稍后提醒。"""
        row = self._conn.execute(
            "SELECT COUNT(*) AS n FROM alert_events e "
            "LEFT JOIN alert_acks a ON a.event_id = e.id LEFT JOIN alert_snoozes s ON s.event_id = e.id "
            "WHERE e.status='ongoing' AND a.event_id IS NULL AND COALESCE(e.record_only, 0)=0 "
            "AND (s.event_id IS NULL OR s.until_ts <= ?)", (int(now),)).fetchone()
        return int(row["n"]) if row and row["n"] is not None else 0

    def _alert_watch_count_locked(self, now):
        """持续中且未处理的告警数（不含待处理、已处理与仅记录）：长期关注 / 稍后提醒中。"""
        row = self._conn.execute(
            "SELECT COUNT(*) AS n FROM alert_events e LEFT JOIN alert_acks a ON a.event_id=e.id "
            "LEFT JOIN alert_snoozes s ON s.event_id=e.id WHERE e.status='ongoing' "
            "AND COALESCE(e.record_only,0)=0 AND (a.state IN ('watching','pinned') OR "
            "(a.event_id IS NULL AND s.event_id IS NOT NULL AND s.until_ts > ?))", (now,)).fetchone()
        return int(row["n"] or 0) if row else 0

    def pending_count(self, now=None):
        now = int(now or time.time())
        try:
            with self._lock:
                return self._pending_count_locked(now)
        except sqlite3.Error:
            return 0

    def recently_recovered(self, now=None, window=None):
        """最近结束的事件（恢复回音）：条件消失即视为已恢复。"""
        now = int(now or time.time())
        window = int(window or RECOVERED_WINDOW)
        out = []
        try:
            with self._lock:
                rows = self._conn.execute(
                    "SELECT id, rule, title, subject, kind, severity, started_at, ended_at "
                    "FROM alert_events WHERE status='resolved' AND ended_at IS NOT NULL "
                    "AND COALESCE(record_only, 0)=0 AND ended_at > ? ORDER BY ended_at DESC LIMIT 5",
                    (now - window,)).fetchall()
            for r in rows:
                d = dict(r)
                d["duration_seconds"] = max(0, int(d["ended_at"] - d["started_at"]))
                d["severity"] = self._severity_for(d.get("rule"), d.get("title"), d.get("severity"))
                d["severity_label"] = SEVERITY_LABELS.get(d["severity"], "警告")
                out.append(d)
        except sqlite3.Error:
            return []
        return out

    def unread_count(self, now=None):
        try:
            with self._lock:
                return self._unread_count_locked()
        except sqlite3.Error:
            return 0

    def notifications(self, limit=50, offset=0, now=None):
        now = int(now or time.time())
        try:
            limit = int(limit)
        except (TypeError, ValueError):
            limit = 50
        limit = max(1, min(200, limit))
        try:
            offset = int(offset)
        except (TypeError, ValueError):
            offset = 0
        offset = max(0, offset)
        items = []
        total = unread = 0
        try:
            with self._lock:
                row = self._conn.execute(
                    "SELECT COUNT(*) AS n FROM alert_events "
                    "WHERE COALESCE(record_only, 0)=0").fetchone()
                total = int(row["n"]) if row and row["n"] is not None else 0
                unread = self._unread_count_locked()
                rows = self._conn.execute(
                    _EVENT_SELECT +
                    " WHERE COALESCE(e.record_only, 0)=0 "
                    "ORDER BY e.started_at DESC, e.id DESC LIMIT ? OFFSET ?",
                    (limit, offset)).fetchall()
            for r in rows:
                items.append(self._decorate(r, now))
        except sqlite3.Error:
            items = []
        return {
            "now": now,
            "items": items,
            "total": total,
            "unread_count": unread,
            "limit": limit,
            "offset": offset,
            "has_more": offset + len(items) < total,
        }

    def mark_read(self, ids=None, mark_all=False, now=None):
        now = int(now or time.time())
        marked = 0
        try:
            with self._lock:
                with self._conn:
                    if mark_all:
                        cur = self._conn.execute(
                            "INSERT OR IGNORE INTO alert_reads(event_id, read_at) "
                            "SELECT id, ? FROM alert_events", (now,))
                        marked = max(0, cur.rowcount or 0)
                    else:
                        valid = []
                        for raw in (ids or []):
                            if isinstance(raw, bool):
                                continue
                            if isinstance(raw, int):
                                v = raw
                            elif isinstance(raw, str):
                                if not (raw.isascii() and raw.isdigit()
                                        and 1 <= len(raw) <= 18):
                                    continue
                                try:
                                    v = int(raw)
                                except (ValueError, OverflowError):
                                    continue
                            else:
                                continue
                            if 1 <= v <= MAX_EVENT_ID and v not in valid:
                                valid.append(v)
                        if valid:
                            q = ",".join("?" for _ in valid)
                            cur = self._conn.execute(
                                "INSERT OR IGNORE INTO alert_reads(event_id, read_at) "
                                "SELECT id, ? FROM alert_events WHERE id IN (%s)" % q,
                                [now] + valid)
                            marked = max(0, cur.rowcount or 0)
                unread = self._unread_count_locked()
            return {"marked": marked, "unread_count": unread}
        except sqlite3.Error as exc:
            log.warning("标记通知已读失败：%s", exc)
            return {"marked": 0, "unread_count": self.unread_count()}

    def summary(self, days=30, now=None, limit=100, offset=0, date=None, rules=None,
                month=None, year=None, only_call=False):
        now = int(now or time.time())
        try:
            days = int(days)
        except (TypeError, ValueError):
            days = 30
        days = max(1, min(RETENTION_DAYS, days))
        try:
            limit = int(limit)
        except (TypeError, ValueError):
            limit = 100
        limit = max(1, min(500, limit))
        try:
            offset = int(offset)
        except (TypeError, ValueError):
            offset = 0
        offset = max(0, offset)
        start = now - days * 86400
        today_date = datetime.fromtimestamp(now).date()
        midnight_ts = int(datetime(today_date.year, today_date.month, today_date.day).timestamp())
        last24 = now - 86400
        # 记录筛选：按本地日期（当天开始的事件）、按月份与按规则分组
        day_start = day_end = None
        if date:
            try:
                d = datetime.strptime(str(date).strip(), "%Y-%m-%d").date()
            except (TypeError, ValueError):
                raise ValueError("date 必须是 YYYY-MM-DD")
            day_start = int(datetime(d.year, d.month, d.day).timestamp())
            day_end = day_start + 86400
        month_start = month_end = None
        if month:
            try:
                ym = datetime.strptime(str(month).strip(), "%Y-%m")
            except (TypeError, ValueError):
                raise ValueError("month 必须是 YYYY-MM")
            month_start = int(datetime(ym.year, ym.month, 1).timestamp())
            if ym.month == 12:
                month_end = int(datetime(ym.year + 1, 1, 1).timestamp())
            else:
                month_end = int(datetime(ym.year, ym.month + 1, 1).timestamp())
        year_start = year_end = None
        if year:
            try:
                yy = int(str(year).strip())
            except (TypeError, ValueError):
                raise ValueError("year 必须是 YYYY")
            if yy < 2000 or yy > 2100:
                raise ValueError("year 超出范围")
            year_start = int(datetime(yy, 1, 1).timestamp())
            year_end = int(datetime(yy + 1, 1, 1).timestamp())
        rule_list = []
        for r in (rules or []):
            r = str(r).strip()
            if r and r not in rule_list:
                rule_list.append(r)
        where_parts = []
        where_params = []
        if day_start is not None:
            where_parts.append("e.started_at >= ? AND e.started_at < ?")
            where_params += [day_start, day_end]
        elif month_start is not None:
            where_parts.append("e.started_at >= ? AND e.started_at < ?")
            where_params += [month_start, month_end]
        elif year_start is not None:
            where_parts.append("e.started_at >= ? AND e.started_at < ?")
            where_params += [year_start, year_end]
        else:
            where_parts.append("(e.started_at >= ? OR e.status='ongoing')")
            where_params.append(start)
        if rule_list:
            where_parts.append("e.rule IN (%s)" % ",".join("?" * len(rule_list)))
            where_params += rule_list
        if only_call:
            where_parts.append("COALESCE(e.record_only, 0)=0")
        where_sql = " AND ".join(where_parts)
        events = []
        worth = []
        attention = []
        counts = {"total": 0, "ongoing": 0, "today": 0, "last24": 0, "worth": 0, "last_ts": None}
        unread = 0
        daily_counts = {}
        filtered_total = 0
        severity_counts = {"critical": 0, "severe": 0, "warning": 0}
        rule_stats = []
        try:
            with self._lock:
                row = self._conn.execute(
                    "SELECT COUNT(*) AS total, "
                    "COALESCE(SUM(CASE WHEN status='ongoing' THEN 1 ELSE 0 END), 0) AS ongoing, "
                    "COALESCE(SUM(CASE WHEN started_at >= ? THEN 1 ELSE 0 END), 0) AS today, "
                    "COALESCE(SUM(CASE WHEN started_at >= ? THEN 1 ELSE 0 END), 0) AS last24, "
                    "MAX(started_at) AS last_ts "
                    "FROM alert_events WHERE started_at >= ? OR status='ongoing'",
                    (midnight_ts, last24, start)).fetchone()
                if row:
                    counts = {
                        "total": int(row["total"] or 0),
                        "ongoing": int(row["ongoing"] or 0),
                        "today": int(row["today"] or 0),
                        "last24": int(row["last24"] or 0),
                        "last_ts": row["last_ts"],
                    }
                rows = self._conn.execute(
                    _EVENT_SELECT +
                    " WHERE " + where_sql +
                    " ORDER BY e.started_at DESC, e.id DESC LIMIT ? OFFSET ?",
                    list(where_params) + [limit, offset]).fetchall()
                cnt_row = self._conn.execute(
                    "SELECT COUNT(*) AS n FROM alert_events e WHERE " + where_sql,
                    list(where_params)).fetchone()
                filtered_total = int(cnt_row["n"] or 0) if cnt_row else 0
                worth_rows = self._conn.execute(
                    _EVENT_SELECT +
                    " WHERE COALESCE(e.record_only, 0)=0 "
                    "AND (e.status='ongoing' OR e.started_at >= ?) "
                    "ORDER BY CASE WHEN e.status='ongoing' THEN 0 ELSE 1 END, "
                    "e.started_at DESC, e.id DESC LIMIT 4", (last24,)).fetchall()
                attention_rows = self._conn.execute(
                    _EVENT_SELECT +
                    " WHERE e.status='ongoing' AND COALESCE(e.record_only, 0)=0 "
                    "ORDER BY e.started_at DESC, e.id DESC LIMIT 20").fetchall()
                worth_count_row = self._conn.execute(
                    "SELECT COUNT(*) AS n FROM alert_events "
                    "WHERE COALESCE(record_only, 0)=0 AND (status='ongoing' OR started_at >= ?)",
                    (last24,)).fetchone()
                counts["worth"] = int(worth_count_row["n"] or 0) if worth_count_row else 0
                sev_rows = self._conn.execute(
                    "SELECT rule, title, severity FROM alert_events "
                    "WHERE started_at >= ? OR status='ongoing'", (start,)).fetchall()
                severity_counts = {"critical": 0, "severe": 0, "warning": 0}
                for r in sev_rows:
                    sev = self._severity_for(r["rule"], r["title"], r["severity"])
                    severity_counts[sev] = severity_counts.get(sev, 0) + 1
                stat_rows = self._conn.execute(
                    "SELECT rule, COUNT(*) AS n, MAX(started_at) AS last_ts FROM alert_events "
                    "WHERE started_at >= ? GROUP BY rule", (now - 30 * 86400,)).fetchall()
                rule_stats = [{"rule": r["rule"], "count": int(r["n"] or 0),
                               "last_ts": int(r["last_ts"] or 0)} for r in stat_rows]
                for r in self._conn.execute(
                        "SELECT day_ts, count FROM alert_daily WHERE day_ts >= ? AND day_ts <= ?",
                        (start - 86400, midnight_ts + 86400)):
                    daily_counts[int(r["day_ts"])] = int(r["count"] or 0)
                unread = self._unread_count_locked()
                pending = self._pending_count_locked(now)
                counts["watch"] = self._alert_watch_count_locked(now)
            for r in rows:
                events.append(self._decorate(r, now))
            for r in worth_rows:
                worth.append(self._decorate(r, now))
            for r in attention_rows:
                attention.append(self._decorate(r, now))
        except sqlite3.Error:
            events = []
            worth = []
            attention = []
            daily_counts = {}
            pending = 0
        # 近 N 天每日计数（本地日期，来自独立计数表，不受列表截断影响）
        daily = []
        for i in range(days - 1, -1, -1):
            day = today_date - timedelta(days=i)
            ts = int(datetime(day.year, day.month, day.day).timestamp())
            daily.append({
                "ts": ts,
                "date": datetime.fromtimestamp(ts).strftime("%m-%d"),
                "count": daily_counts.get(ts, 0),
            })

        total = counts["total"]
        days_with = sum(1 for d in daily if d["count"] > 0)
        return {
            "days": days,
            "now": now,
            "rules": self._rules,
            "events": events,
            "daily": daily,
            "summary": {
                "total": total,
                "ongoing": counts["ongoing"],
                "today": counts["today"],
                "last_24h": counts["last24"],
                "days_with_events": days_with,
                "worth_count": counts["worth"],
                "last_event_ts": counts["last_ts"],
            },
            "worth": worth[:4],
            "attention": attention,
            "unread_count": unread,
            "pending_count": pending,
            "alert_watch_count": counts.get("watch", 0),
            "recently_recovered": self.recently_recovered(now),
            "limit": limit,
            "offset": offset,
            "filtered_total": filtered_total,
            "filters": {"date": str(date) if date else None, "rules": rule_list,
                        "month": str(month) if month else None,
                        "year": str(year) if year else None},
            "severity_counts": severity_counts,
            "rule_stats": rule_stats,
            "has_more": offset + len(events) < filtered_total,
            "cooldown": COOLDOWN,
            "record_cooldown": RECORD_COOLDOWN,
            "max_events": MAX_EVENTS,
            "retention_days": RETENTION_DAYS,
        }

    def export_events(self, days=30, date=None, rules=None, month=None, year=None,
                      only_call=False, now=None, max_rows=5000):
        """按当前筛选导出全部匹配告警（分页读取，有行数上限）。"""
        now = int(now or time.time())
        try:
            max_rows = max(1, min(5000, int(max_rows)))
        except (TypeError, ValueError):
            max_rows = 5000
        out = []
        filtered_total = 0
        truncated = False
        offset = 0
        while True:
            page = self.summary(days=days, now=now, limit=500, offset=offset,
                                date=date, rules=rules, month=month, year=year,
                                only_call=only_call)
            rows = page.get("events") or []
            filtered_total = int(page.get("filtered_total") or 0)
            if not rows:
                break
            if len(out) + len(rows) > max_rows:
                out.extend(rows[:max_rows - len(out)])
                truncated = True
                break
            out.extend(rows)
            offset += 500
            if offset >= filtered_total:
                break
        return {
            "events": out[:max_rows],
            "rows": min(len(out), max_rows),
            "filtered_total": filtered_total,
            "truncated": truncated or len(out) > max_rows,
            "filters": {"days": days, "date": date, "rules": list(rules or []),
                        "month": month, "year": year, "only_call": bool(only_call)},
        }
