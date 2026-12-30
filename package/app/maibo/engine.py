"""监控引擎：采样循环、历史写入、告警评估、Docker/服务/端口辅助线程与快照。"""
import copy
import logging
import threading
import time
from collections import deque
from datetime import datetime, timedelta

from . import VERSION
from .alerts import AlertEngine
from .collectors import (CoreCollector, common_port_usage,
                         read_failed_services, read_listening_ports,
                         read_services, read_socket_units, scan_socket_inodes)
from .config import Paths, SettingsStore
from .datastats import build_data_stats
from .docker_client import (DockerClient, DockerEventWatcher, DockerPoller,
                            SPARK_SECONDS, _extract_inspect_detail, parse_log_lines,
                            resample_spark, summarize_df)
from .events import SystemEvents
from .exports import export_alerts_csv, export_history_csv
from .history import History
from .judgment import build_judgment
from .notify import Notifier

log = logging.getLogger("maibo.engine")

SYNC_ACTION_LABELS = {
    "recovery": "重建",
    "resync": "重新同步",
    "reshape": "扩容 / 形态调整",
    "check": "一致性检查",
    "repair": "修复",
}


def _fmt_uptime(seconds):
    seconds = max(0, int(seconds))
    if seconds < 60:
        return "不到 1 分钟"
    minutes = seconds // 60
    if minutes < 60:
        return "%d 分钟" % minutes
    hours = minutes // 60
    if hours < 24:
        rest = minutes % 60
        return "%d 小时%s" % (hours, (" %d 分钟" % rest) if rest else "")
    days = hours // 24
    rest_h = hours % 24
    return "%d 天%s" % (days, (" %d 小时" % rest_h) if rest_h else "")


def container_group_names(docker):
    """容器短 ID → 容器名；Docker 快照不可用时返回空字典。"""
    names = {}
    try:
        dock = docker.snapshot()
        if dock.get("available"):
            for c in dock.get("items") or []:
                cid = str(c.get("id") or c.get("short_id") or "")
                if cid:
                    names[cid[:12]] = c.get("name") or cid[:12]
    except Exception:
        return {}
    return names


def process_group_resources(group):
    """进程组汇总字段（CPU / 内存 / 线程 / 进程数），与 /api/processes 组行口径一致。"""
    if not group:
        return None
    return {
        "cpu_pct": group.get("cpu_pct"),
        "mem_bytes": group.get("mem_bytes"),
        "threads": group.get("threads"),
        "processes": group.get("count"),
    }


def _fmt_bytes_short(n):
    try:
        v = float(n)
    except (TypeError, ValueError):
        return "—"
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if abs(v) < 1000 or unit == "TB":
            if unit == "B":
                return "%d B" % int(v)
            return ("%.1f %s" % (v, unit)).replace(".0 ", " ")
        v /= 1000.0
    return "—"


class Monitor:
    """监控引擎：周期采样、历史与告警联动、辅助线程轮询与快照生成。"""
    def __init__(self, paths: Paths, settings: SettingsStore):
        self.paths = paths
        self.settings = settings
        self.collector = CoreCollector(paths)
        self.history = History(paths.db_path)
        self.events = SystemEvents(paths.db_path)
        try:
            initial = settings.load() or {}
        except Exception:
            initial = {}
        profile = initial.get("alert_profile") or "quiet"
        self.alerts = AlertEngine(paths.db_path, on_event=self._on_alert_event, profile=profile)
        try:
            self.alerts.set_rules(initial.get("rule_overrides"), profile)
        except Exception:
            log.exception("初始化告警规则失败，使用默认规则")
        self.notifier = Notifier(paths, settings)
        self.docker_client = DockerClient(paths.docker_sock)
        self.docker = DockerPoller(
            self.docker_client, interval=5.0,
            enabled=lambda: self._collect_enabled("containers"))
        self.docker_events = DockerEventWatcher(
            self.docker_client, self._on_docker_event,
            enabled=lambda: self._collect_enabled("containers"), interval=5.0)
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._threads = []
        self._snapshot = None
        self._ports = []
        self._services = None
        self._services_error = None
        self._services_checked = 0
        self._inode_map = {}
        self._inode_scanned = 0
        self._socket_units = {}
        self._socket_units_at = 0.0
        self._proc_sparks = {}      # pid -> deque[(ts, cpu_pct, mem_bytes)]
        self._proc_spark_ts = 0
        self._totals_cache = None
        self._totals_ts = 0
        self._trend_cache = None
        self._trend_ts = 0
        self._alerts_cache = None
        self._alerts_ts = 0
        self._events_cache = None
        self._events_ts = 0
        self._failed_units = []
        self._failed_error = None
        self._array_state = {}
        self._tick_count = 0
        self._proc_hist_ts = 0.0
        self._catalog_df_cache = None
        self._catalog_df_ts = 0.0
        self._started_at = int(time.time())

    def _on_alert_event(self, action, payload):
        """告警引擎事件钩子：写入系统事件、提交外部通知，并让快照事件缓存失效。"""
        try:
            self.events.record_alert(action, payload)
        finally:
            self._events_ts = 0
            self._events_cache = None
        try:
            self.notifier.submit(action, payload)
        except Exception:
            log.exception("提交通知任务失败：%s", action)

    def _on_docker_event(self, ev):
        """容器事件钩子：写入系统事件表并提交需要通知的事件。"""
        if not isinstance(ev, dict):
            return None
        action = ev.get("action")
        health = ev.get("health")
        cid = str(ev.get("container_id") or "")
        short = str(ev.get("short_id") or cid[:12])
        name = str(ev.get("name") or short)
        image = str(ev.get("image") or "")
        ts = ev.get("time")
        now_i = int(ts) if ts is not None else int(time.time())
        detail = ("镜像：%s" % image) if image else "容器 %s" % short
        notify_action = None
        severity = None
        level = "info"
        if action == "start":
            etype, title = "docker_start", "容器已启动 · %s" % name
        elif action == "die":
            etype, title = "docker_die", "容器已停止 · %s" % name
            code = ev.get("exit_code")
            if code is not None:
                detail += "；退出码 %s" % code
            level, severity, notify_action = "notice", "warning", "docker_die"
        elif action == "stop":
            etype, title = "docker_stop", "容器已停止 · %s" % name
        elif action == "restart":
            etype, title = "docker_restart", "容器已重启 · %s" % name
            level, severity, notify_action = "notice", "warning", "docker_restart"
        elif action == "oom":
            etype, title = "docker_oom", "容器内存耗尽 · %s" % name
            detail = "容器因内存不足被终止（OOM）；" + detail
            level, severity, notify_action = "alert", "critical", "docker_oom"
        elif action == "health_status":
            status = str(health or "").lower()
            if status == "healthy":
                etype, title = "docker_health", "容器健康恢复 · %s" % name
                detail = "健康检查状态恢复正常；" + detail
            elif status == "unhealthy":
                etype, title = "docker_health", "容器健康异常 · %s" % name
                detail = "健康检查报告异常；" + detail
                level, severity, notify_action = "notice", "warning", "docker_health"
            else:
                etype, title = "docker_health", "容器健康状态变化 · %s" % name
                detail = "健康检查状态：%s；%s" % (status or "未知", detail)
        else:
            return None
        try:
            self.events.add(
                etype, title, detail=detail, level=level, severity=severity,
                subject=name, entity_kind="container", entity_id=cid,
                source_id=short or None, now=now_i)
        except Exception:
            log.exception("写入容器事件失败：%s", action)
        finally:
            self._events_ts = 0
            self._events_cache = None
        if notify_action:
            payload = {
                "title": title, "subject": name, "detail": detail,
                "severity": severity, "kind": "container", "subject_id": cid,
                "started_at": ev.get("time_nano") if ev.get("time_nano") is not None else now_i,
            }
            try:
                self.notifier.submit(notify_action, payload)
            except Exception:
                log.exception("提交容器事件通知失败：%s", action)
        return etype

    # ---------- 生命周期 ----------

    def _collect_enabled(self, key):
        try:
            return bool(self.settings.load().get("collect", {}).get(key, True))
        except Exception:
            return True

    def apply_settings(self, settings):
        """设置变更后热更新依赖的状态（告警规则覆盖值、提醒模式与通知配置）。"""
        settings = settings or {}
        self.alerts.set_rules(settings.get("rule_overrides") or {},
                              settings.get("alert_profile") or "quiet")
        try:
            self.notifier.apply_settings(settings.get("notify"))
        except Exception:
            log.exception("应用通知设置失败")
        self._alerts_ts = 0
        self._alerts_cache = None
        self._events_ts = 0
        self._events_cache = None

    def set_alert_state(self, event_id, state, user=None, snooze_minutes=None):
        res = self.alerts.set_event_state(event_id, state, user=user,
                                          snooze_minutes=snooze_minutes)
        if res is not None:
            self._alerts_ts = 0
            self._alerts_cache = None
        return res

    def alerts_heatmap(self, year=None):
        try:
            since = self.history.first_sample_ts
        except Exception:
            since = None
        return self.alerts.heatmap(year=year, monitored_since=since)

    def clear_data(self, scope):
        """清空应用自己的数据：alerts / history / reads / events / notify。只操作本地 SQLite。"""
        if scope == "alerts":
            res = self.alerts.clear_all()
            try:
                res["events"] = self.events.clear_alerts()
            except Exception:
                log.exception("清理告警来源系统事件失败")
        elif scope == "history":
            res = self.history.clear_all()
        elif scope == "reads":
            res = self.alerts.clear_reads()
        elif scope == "events":
            res = self.events.clear_all()
        elif scope == "notify":
            res = self.notifier.clear_all()
        else:
            raise ValueError("scope 只能是 alerts / history / reads / events / notify")
        self._alerts_cache = None
        self._alerts_ts = 0
        self._events_ts = 0
        self._events_cache = None
        self._totals_cache = None
        self._totals_ts = 0
        self._trend_cache = None
        self._trend_ts = 0
        if scope == "history":
            with self._lock:
                self._proc_sparks.clear()
        return res

    def start(self):
        # 预热一次，初始化 CPU / 网络 / 磁盘计数器差值
        try:
            warm = self.collector.sample(time.time(), with_sensors=False, with_smart=False)
            self._last_sample = warm
        except Exception:
            log.exception("预热采样失败")
            self._last_sample = None
        self._snapshot = {
            "loading": True,
            "ts": int(time.time()),
            "version": VERSION,
            "uptime_seconds": 0,
            "settings": self.settings.load(),
        }
        self.docker.start()
        self.docker_events.start()
        try:
            self.notifier.start()
        except Exception:
            log.exception("启动通知线程失败")
        for target, name in ((self._sample_loop, "maibo-sample"),
                             (self._aux_loop, "maibo-aux"),
                             (self._rollup_loop, "maibo-rollup")):
            t = threading.Thread(target=target, name=name, daemon=True)
            t.start()
            self._threads.append(t)

    def stop(self):
        self._stop.set()
        for t in self._threads:
            t.join(timeout=3)
        try:
            self.docker_events.stop()
        except Exception:
            pass
        try:
            self.docker.stop()
        except Exception:
            pass
        try:
            self.history.close()
        except Exception:
            pass
        try:
            self.alerts.close()
        except Exception:
            pass
        try:
            self.events.close()
        except Exception:
            pass
        try:
            self.notifier.close()
        except Exception:
            pass

    # ---------- 线程 ----------

    def _sample_loop(self):
        next_t = time.time() + 0.6
        while not self._stop.is_set():
            wait = next_t - time.time()
            if wait > 0 and self._stop.wait(wait):
                break
            now = time.time()
            next_t += 1.0
            if next_t < now - 1:
                next_t = now + 1.0
            try:
                self._tick(now)
            except Exception:
                log.exception("采样循环异常")

    def _tick(self, now):
        settings = self.settings.load()
        collect = settings.get("collect", {})
        with_sensors = bool(collect.get("sensors", True))
        with_smart = bool(collect.get("smart", True))
        wake_hdd = bool(collect.get("wake_hdd", False))
        sample = self.collector.sample(now, with_sensors=with_sensors, with_smart=with_smart,
                                       wake_hdd=wake_hdd)
        self._last_sample = sample
        self._record_proc_sparks(sample, now)
        docker_snap = self.docker.snapshot() if collect.get("containers", True) else {
            "available": False, "error": "已在设置中关闭", "disabled": True,
            "items": [], "running": 0, "stopped": 0, "total": 0,
            "cpu_pct": None, "mem_bytes": None, "checked_at": None,
        }
        dcpu = docker_snap.get("cpu_pct") if docker_snap.get("available") else None
        if collect.get("history", True):
            self.history.record(sample, dcpu=dcpu)
        try:
            self.alerts.on_sample(sample, docker_snap if docker_snap.get("available") else None, now)
        except Exception:
            log.exception("告警评估异常")
        try:
            self._check_system_state(sample, now)
        except Exception:
            log.exception("系统事件检查异常")
        snap = self._build_snapshot(sample, docker_snap, settings, now)
        with self._lock:
            self._snapshot = snap
        self._tick_count += 1
        if self._tick_count == 1 or self._tick_count % 60 == 0:
            cpu = sample.get("cpu", {}).get("pct")
            mem = sample.get("memory", {}).get("pct")
            log.info("sample ok #%d: cpu=%s%% mem=%s%% vols=%d disks=%d sensors=%d procs=%d docker=%s",
                     self._tick_count, cpu, mem, len(sample["storage"].get("volumes", [])),
                     len(sample["storage"].get("disks", [])),
                     sample.get("sensors", {}).get("count", 0),
                     sample.get("processes", {}).get("total", 0),
                     "on" if docker_snap.get("available") else "off")

    def _check_system_state(self, sample, now):
        """意外重启与阵列状态变化写入系统事件（首次观测只建基准，不产生事件）。"""
        self._check_boot(sample, now)
        self._check_arrays(sample, now)

    def _check_boot(self, sample, now):
        host = (sample or {}).get("host") or {}
        boot = host.get("boot_time")
        if boot is None:
            return
        boot = int(boot)
        prev_raw = self.history.get_meta("last_boot_time")
        if prev_raw is None:
            self.history.set_meta("last_boot_time", str(boot))
            return
        try:
            prev = int(float(prev_raw))
        except (TypeError, ValueError):
            prev = boot
        if boot > prev + 30:
            detail = "检测到本机重新启动"
            up = host.get("uptime")
            if up is not None:
                detail += "，当前已运行 %s" % _fmt_uptime(up)
            self.events.add("reboot", "系统已重启", detail=detail, level="info",
                            entity_kind="host", entity_id="host", now=int(now))
            self.history.set_meta("last_boot_time", str(boot))
            self._events_ts = 0
            self._events_cache = None
        elif boot < prev - 30:
            # 系统时间 / 时钟源被调整：只更新基准，不误报重启
            self.history.set_meta("last_boot_time", str(boot))

    def _check_arrays(self, sample, now):
        arrays = ((sample or {}).get("storage") or {}).get("arrays") or []
        cur = {}
        for a in arrays:
            name = a.get("name")
            if not name:
                continue
            sync = a.get("sync") or {}
            cur[name] = {
                "degraded": bool(a.get("degraded")),
                "action": sync.get("action") or None,
                "label": a.get("raid_label") or a.get("level_label") or a.get("level") or "阵列",
            }
        if not self._array_state:
            self._array_state = cur
            return
        changed = False
        now_i = int(now)
        for name, st in cur.items():
            prev = self._array_state.get(name)
            if prev is None:
                continue
            label = st.get("label") or "阵列"
            subject = "%s（%s）" % (name, label)
            if st["degraded"] and not prev["degraded"]:
                self.events.add(
                    "array_degraded", "阵列降级 · %s" % subject,
                    detail="阵列 %s 进入降级状态，请优先备份并检查故障盘。" % name,
                    level="alert", severity="critical", subject=subject,
                    entity_kind="array", entity_id=name, now=now_i)
                changed = True
            elif prev["degraded"] and not st["degraded"]:
                self.events.add(
                    "array_recovered", "阵列已恢复 · %s" % subject,
                    detail="阵列 %s 已恢复正常状态。" % name, level="info",
                    subject=subject, entity_kind="array", entity_id=name, now=now_i)
                changed = True
            cur_sync = bool(st["action"])
            prev_sync = bool(prev["action"])
            if cur_sync and not prev_sync:
                action_label = SYNC_ACTION_LABELS.get(st["action"], st["action"])
                self.events.add(
                    "array_sync_start", "阵列开始同步 · %s" % subject,
                    detail="阵列 %s 开始%s。" % (name, action_label), level="info",
                    subject=subject, entity_kind="array", entity_id=name, now=now_i)
                changed = True
            elif prev_sync and not cur_sync:
                self.events.add(
                    "array_sync_done", "阵列同步完成 · %s" % subject,
                    detail="阵列 %s 的同步 / 检查任务已结束。" % name, level="info",
                    subject=subject, entity_kind="array", entity_id=name, now=now_i)
                changed = True
        for name in list(self._array_state.keys()):
            if name not in cur:
                self._array_state.pop(name, None)
        self._array_state = cur
        if changed:
            self._events_ts = 0
            self._events_cache = None

    def _record_proc_sparks(self, sample, now):
        """每 5 秒记录一次 top 进程的 CPU / 内存，供详情抽屉画近 1 小时趋势。"""
        if now - self._proc_spark_ts < 5:
            return
        self._proc_spark_ts = now
        procs = sample.get("processes") or {}
        seen = {}
        for p in (procs.get("top_cpu") or []) + (procs.get("top_mem") or []):
            pid = p.get("pid")
            if pid is None or pid in seen:
                continue
            seen[pid] = (int(now), p.get("cpu_pct"), p.get("mem_bytes"))
        with self._lock:
            for pid, row in seen.items():
                dq = self._proc_sparks.get(pid)
                if dq is None:
                    dq = deque(maxlen=SPARK_SECONDS // 5)
                    self._proc_sparks[pid] = dq
                dq.append(row)
                while dq and dq[0][0] < now - SPARK_SECONDS:
                    dq.popleft()
            for pid in list(self._proc_sparks.keys()):
                dq = self._proc_sparks[pid]
                if not dq or dq[-1][0] < now - SPARK_SECONDS:
                    self._proc_sparks.pop(pid, None)

    def _aux_loop(self):
        while not self._stop.is_set():
            now = time.time()
            try:
                if now - self._inode_scanned >= 15:
                    self._inode_map = scan_socket_inodes(self.paths.proc, timeout=1.0)
                    self._inode_scanned = now
                if now - self._socket_units_at >= 60:
                    self._socket_units_at = now
                    self._socket_units = read_socket_units()
                ports = read_listening_ports(self.paths.proc, self._inode_map,
                                             etc_root=self.paths.etc)
                with self._lock:
                    units = dict(self._socket_units or {})
                for p in ports:
                    u = units.get(p.get("port"))
                    if u and not p.get("unit"):
                        p["unit"] = u
                with self._lock:
                    self._ports = ports
                containers_on = self._collect_enabled("containers")
                if not containers_on:
                    with self._lock:
                        self._services = None
                        self._services_error = "已在设置中关闭"
                        self._failed_units = []
                    self._services_checked = 0
                elif now - self._services_checked >= 30:
                    self._services_checked = now
                    services = read_services()
                    failed = read_failed_services() if services is not None else None
                    with self._lock:
                        self._services = services
                        self._services_error = None if services is not None else "系统服务列表不可用或无权查询"
                        self._failed_units = failed or []
                        self._failed_error = None if failed is not None else "系统服务列表不可用或无权查询"
                if now - self._proc_hist_ts >= 30:
                    self._record_process_history(now)
            except Exception:
                log.exception("辅助采集异常")
            self._stop.wait(5)

    def _record_process_history(self, now=None, sample=None):
        """每 30 秒把 top 进程（CPU / 内存）写入进程历史；关闭采集开关时跳过。"""
        now_f = float(now if now is not None else time.time())
        if not self._collect_enabled("process_history"):
            self._proc_hist_ts = now_f
            return 0
        sample = sample if isinstance(sample, dict) else getattr(self, "_last_sample", None)
        if not isinstance(sample, dict):
            return 0
        procs = sample.get("processes") or {}
        rows = []
        seen = set()
        for p in (procs.get("top_cpu") or [])[:10] + (procs.get("top_mem") or [])[:8]:
            if not isinstance(p, dict):
                continue
            pid = p.get("pid")
            if pid is None or pid in seen:
                continue
            seen.add(pid)
            rows.append({
                "pid": pid, "name": p.get("name") or "",
                "cpu_pct": p.get("cpu_pct"), "mem_bytes": p.get("mem_bytes"),
            })
            if len(rows) >= 16:
                break
        inserted = self.history.record_process_history(rows, now=now_f)
        self._proc_hist_ts = now_f
        return inserted

    def _rollup_loop(self):
        # 启动 15 秒后做第一次聚合，之后每 30 秒一次
        if self._stop.wait(15):
            return
        while not self._stop.is_set():
            try:
                self.history.rollup()
            except Exception:
                log.exception("历史聚合异常")
            if self._stop.wait(30):
                break

    # ---------- 快照 ----------

    def _period_totals(self, now):
        if self._totals_cache is None or now - self._totals_ts >= 5:
            self._totals_cache = self.history.period_totals(now)
            self._totals_ts = now
        return self._totals_cache

    def _alerts_summary(self, now):
        if self._alerts_cache is None or now - self._alerts_ts >= 3:
            self._alerts_cache = self.alerts.summary(days=30, now=now)
            self._alerts_ts = now
        return self._alerts_cache

    def _build_capabilities(self, sample, docker_snap, services, ports):
        sensors = sample.get("sensors") or {}
        memory = sample.get("memory") or {}
        net = sample.get("network") or {}
        items = []

        def add(cid, name, status, label, note):
            items.append({"id": cid, "name": name, "status": status, "label": label, "note": note})

        add("base", "CPU · 内存 · 存储 · 网络", "ok", "可用", "系统基础统计")
        if sensors.get("disabled"):
            add("sensors", "温度传感器", "no", "已关闭", "已在 设置 → 采集 中关闭")
            add("fan", "风扇转速", "no", "已关闭", "已在 设置 → 采集 中关闭")
        else:
            n_sensors = sensors.get("count", 0)
            if n_sensors:
                sensor_names = "、".join(
                    it.get("display_label") or it["label"] for it in sensors.get("items", [])[:5])
                if n_sensors > 5:
                    sensor_names += " 等"
                add("sensors", "温度传感器", "ok", "可用",
                    "共 %d 个传感器：%s" % (n_sensors, sensor_names))
            else:
                add("sensors", "温度传感器", "no", "未检测到", "本机没有可读的温度传感器")
            fans = sensors.get("fans") or []
            if fans:
                add("fan", "风扇转速", "ok", "可用",
                    "已获取 %d 个风扇：%s RPM" % (len(fans), " / ".join(str(f["rpm"]) for f in fans[:3])))
            else:
                add("fan", "风扇转速", "warn", "无法读取",
                    "本机没有提供风扇转速读数（飞牛系统内部管理，应用不读取内部接口）")
        storage = sample.get("storage") or {}
        arrays = storage.get("arrays") or []
        if arrays:
            singles = [a for a in arrays if a.get("single_disk")]
            multi = [a for a in arrays if not a.get("single_disk")]
            bits = []
            if singles:
                bits.append("%d 个单盘存储空间" % len(singles))
            if multi:
                mdesc = "、".join("%s（%s%s）" % (
                    a.get("name"), a.get("raid_label") or a.get("level_label") or a.get("level") or "阵列",
                    "，降级" if a.get("degraded") else "") for a in multi[:3])
                if len(multi) > 3:
                    mdesc += " 等"
                bits.append("%d 个 RAID 阵列：%s" % (len(multi), mdesc))
            add("raid", "存储空间" if not multi else "RAID 阵列", "ok", "可用",
                "已获取 " + "、".join(bits))
        else:
            add("raid", "存储空间", "no", "未检测到", "本机没有检测到存储空间或软 RAID 阵列")
        smart = storage.get("smart") or {}
        if smart.get("disabled"):
            add("smart", "硬盘 SMART", "no", "未开启", "当前配置未开启 SMART 读取；硬盘温度仍来自温度传感器")
        elif smart.get("available"):
            ok_n = sum(1 for x in (smart.get("disks") or {}).values() if x.get("ok"))
            add("smart", "硬盘 SMART", "ok", "可用",
                "已获取 %d 块盘健康摘要；温度仍优先来自温度传感器" % ok_n)
        else:
            reason = smart.get("reason") or "未探测"
            if "休眠" in reason:
                add("smart", "硬盘 SMART", "no", "休眠中",
                    "机械硬盘处于休眠状态，未主动读取 SMART；可在 设置 → 采集 中开启「允许唤醒休眠硬盘」")
            elif "防止唤醒" in reason:
                add("smart", "硬盘 SMART", "no", "未读取",
                    "机械硬盘当前未读取；为防止唤醒，未读取休眠或未知状态硬盘的 SMART")
            elif "权限" in reason:
                add("smart", "硬盘 SMART", "warn", "需要权限",
                    "当前应用账号无权读取硬盘健康详情；硬盘温度来自温度传感器")
            else:
                add("smart", "硬盘 SMART", "warn", "无法读取",
                    "无法读取硬盘健康详情；硬盘温度来自温度传感器")
        psi = memory.get("psi") or {}
        if psi.get("available"):
            add("psi", "内存压力", "ok", "可用", "系统提供的内存压力数据")
        else:
            add("psi", "内存压力", "warn", "不可用",
                "系统未提供内存压力数据，当前按可用内存估算（状态：%s）" % psi.get("status", "—"))
        if docker_snap.get("disabled"):
            add("containers", "容器（Docker）", "no", "已关闭", "已在 设置 → 采集 中关闭")
        elif docker_snap.get("available"):
            add("containers", "容器（Docker）", "ok", "可用",
                "%d 个运行中 · %d 个已停止" % (
                    docker_snap.get("running", 0), docker_snap.get("stopped", 0)))
        else:
            add("containers", "容器（Docker）", "warn", "不可用",
                "无法读取容器信息（未检测到容器引擎，或当前账号无权访问）")
        if services is not None:
            add("services", "系统服务", "ok", "可用", "系统运行中服务 %d 个" % len(services))
        else:
            err = self._services_error or "系统服务列表不可用或无权查询"
            add("services", "系统服务", "warn", "无法读取", err)
        uniq_ports = len({(p.get("port"), str(p.get("proto") or "tcp").lower()) for p in ports
                          if p.get("port") is not None})
        add("ports", "监听端口", "ok", "可用",
            "%d 条监听（%d 个端口）" % (len(ports), uniq_ports))
        wireless_ifaces = [i for i in net.get("interfaces", []) if i.get("wireless")]
        if wireless_ifaces:
            sig = [i.get("signal_dbm") for i in wireless_ifaces if i.get("signal_dbm") is not None]
            if sig:
                add("wifi", "Wi-Fi 信号", "ok", "可用", "已读取 Wi-Fi 信号强度（不读取 SSID）")
            else:
                add("wifi", "Wi-Fi 信号", "warn", "无法读取", "已检测到无线网卡，当前未连接或无法读取信号强度")
        else:
            add("wifi", "Wi-Fi", "no", "未检测到", "本机没有无线网卡")

        gpu = sample.get("gpu") or {}
        if gpu.get("available"):
            gitems = gpu.get("items") or []
            names = "、".join(it.get("model") or "GPU" for it in gitems[:3])
            add("gpu", "GPU", "ok", "可用",
                "检测到 %d 个设备：%s（%s）" % (
                    gpu.get("count", len(gitems)), names,
                    "含利用率读数" if gpu.get("busy_supported") else "当前驱动未提供利用率"))
        else:
            add("gpu", "GPU", "no", "未检测到", "本机没有检测到 GPU")
        npu = sample.get("npu") or {}
        if npu.get("available"):
            nitems = npu.get("items") or []
            names = "、".join(it.get("model") or "NPU" for it in nitems[:3])
            add("npu", "NPU", "ok", "可用",
                "检测到 %d 个设备：%s（%s）" % (
                    npu.get("count", len(nitems)), names,
                    "含利用率读数" if npu.get("busy_supported") else "当前驱动未提供利用率"))
        else:
            add("npu", "NPU", "no", "未检测到", "本机没有检测到 NPU")
        # 固定边界（与 docs/data-sources.md 一致）
        add("ups", "UPS · 电池", "no", "未检测到", "本机没有检测到 UPS / 电池")
        add("bluetooth", "蓝牙 · 声效", "no", "不做", "不采集蓝牙 / 声效")
        add("fanctl", "风扇控制 · 蜂鸣器", "no", "不做", "不提供风扇控制与蜂鸣器操作")
        return items

    def _build_snapshot(self, sample, docker_snap, settings, now):
        now_i = int(now)
        totals = self._period_totals(now)
        alerts_data = self._alerts_summary(now)
        with self._lock:
            ports = [dict(p) for p in self._ports]
            services = copy.deepcopy(self._services)

        # 端口 → 容器名映射
        port_owner = {}
        if docker_snap.get("available"):
            for c in docker_snap.get("items", []):
                for p in c.get("ports", []):
                    pub = p.get("public")
                    if pub:
                        port_owner.setdefault((pub, (p.get("type") or "tcp").upper()), c.get("name"))
        for p in ports:
            owner = port_owner.get((p["port"], p["proto"]))
            if owner:
                p["container"] = owner
            p["usage"] = common_port_usage(p["port"])

        sensors = sample.get("sensors") or {}
        storage = sample.get("storage") or {}
        today = totals.get("today", {})
        storage = dict(storage)
        storage["today_read_bytes"] = today.get("dr_bytes")
        storage["today_write_bytes"] = today.get("dw_bytes")
        storage["today_cpu_avg"] = today.get("cpu_avg")
        storage["today_cpu_max"] = today.get("cpu_max")
        storage["today_mem_avg"] = today.get("mem_avg")
        storage["today_temp_max"] = today.get("temp_cpu_max")
        storage["today_temp_min"] = today.get("temp_cpu_min")
        if self._trend_cache is None or now - self._trend_ts >= 30:
            # 容量趋势与界面口径一致：只用数据存储空间（不含系统盘）
            pool_total = pool_used = 0
            pool_seen = False
            for v in (storage.get("volumes") or []):
                if v.get("kind") == "system":
                    continue
                pool_seen = True
                pool_total += float(v.get("total") or 0)
                pool_used += float(v.get("used") or 0)
            if not pool_seen:
                pool_total = float(storage.get("total") or 0)
                pool_used = float(storage.get("used") or 0)
            self._trend_cache = self.history.storage_trend(
                now, total=pool_total, used=pool_used)
            self._trend_ts = now
        storage["trend"] = self._trend_cache

        network = dict(sample.get("network") or {})
        network["today_rx_bytes"] = today.get("rx_bytes")
        network["today_tx_bytes"] = today.get("tx_bytes")
        week = totals.get("week", {})
        month = totals.get("month", {})
        network["week"] = week if week.get("rx_bytes") is not None else None
        network["month"] = month if month.get("rx_bytes") is not None else None
        network["coverage_seconds"] = totals.get("coverage_seconds", 0)

        docker_for_api = dict(docker_snap)
        if not docker_snap.get("available"):
            docker_for_api["items"] = []

        # 「系统与其它进程」估算：全部物理盘块设备读写合计 − 容器合计。
        # 单位对齐：宿主磁盘速率按 MiB/s（1024×1024），容器侧为十进制 MB/s，
        # 换算到同一口径再相减；容器统计可能含阵列层重复计数，差额异常时标为不可估算。
        system_io = {"read_mbps": None, "write_mbps": None, "note": "unavailable"}
        host_r = storage.get("read_mbps")
        host_w = storage.get("write_mbps")
        if host_r is not None or host_w is not None:
            cont_r = cont_w = 0.0
            cont_n = 0
            for it in (docker_for_api.get("items") or []):
                if it.get("state") != "running":
                    continue
                if it.get("disk_read_mbps") is not None:
                    cont_r += float(it.get("disk_read_mbps") or 0.0)
                    cont_n += 1
                if it.get("disk_write_mbps") is not None:
                    cont_w += float(it.get("disk_write_mbps") or 0.0)
            mb_to_mib = 1000000.0 / (1024.0 * 1024.0)
            cont_r *= mb_to_mib
            cont_w *= mb_to_mib
            over = ((host_r is not None and cont_r > float(host_r) + 0.05) or
                    (host_w is not None and cont_w > float(host_w) + 0.05))
            if over:
                # 容器块设备统计可能同时记阵列层与物理盘，合计超过磁盘总量时无法可靠归因
                system_io = {"read_mbps": None, "write_mbps": None, "note": "unreliable"}
            else:
                system_io = {
                    "read_mbps": round(max(0.0, float(host_r or 0.0) - cont_r), 2),
                    "write_mbps": round(max(0.0, float(host_w or 0.0) - cont_w), 2),
                    "note": "estimate" if cont_n else "no_container_data",
                    "host_read_mbps": host_r,
                    "host_write_mbps": host_w,
                    "container_read_mbps": round(cont_r, 2),
                    "container_write_mbps": round(cont_w, 2),
                }
        storage["system_io"] = system_io

        if self._events_cache is None or now - self._events_ts >= 5:
            self._events_cache = self.events.recent(limit=12, now=now_i)
            self._events_ts = now
        with self._lock:
            failed_units = [dict(x) for x in (self._failed_units or [])]
        capabilities = self._build_capabilities(sample, docker_snap, services, ports)
        judgment = build_judgment(
            sample, alerts_data, capabilities, self._events_cache,
            failed_units=failed_units, now=now_i,
            first_sample_ts=totals.get("first_sample_ts"))
        sn = {
            "loading": False,
            "ts": now_i,
            "version": VERSION,
            "uptime_seconds": int(now - self._started_at),
            "host": sample.get("host"),
            "cpu": sample.get("cpu"),
            "memory": sample.get("memory"),
            "storage": storage,
            "network": network,
            "sensors": sensors,
            "gpu": sample.get("gpu"),
            "npu": sample.get("npu"),
            "processes": sample.get("processes"),
            "containers": docker_for_api,
            "services": {
                "available": services is not None,
                "items": services or [],
                "count": len(services) if services is not None else 0,
                "error": self._services_error,
                "failed_items": failed_units,
                "failed_count": len(failed_units),
            },
            "ports": ports,
            "ports_total": len(ports),
            "alerts": {
                "summary": alerts_data.get("summary"),
                "worth": alerts_data.get("worth", []),
                "recent": alerts_data.get("events", [])[:8],
                "attention": alerts_data.get("attention", []),
                "daily": alerts_data.get("daily", []),
                "rules": alerts_data.get("rules", []),
                "severity_counts": alerts_data.get("severity_counts"),
                "rule_stats": alerts_data.get("rule_stats"),
                "unread_count": alerts_data.get("unread_count", 0),
                "pending_count": alerts_data.get("pending_count", 0),
                "recently_recovered": alerts_data.get("recently_recovered", []),
            },
            "judgment": judgment,
            "capabilities": capabilities,
            "settings": settings,
            "totals": {
                "coverage_seconds": totals.get("coverage_seconds", 0),
                "first_sample_ts": totals.get("first_sample_ts"),
                "observed_runtime_seconds": totals.get("observed_runtime_seconds"),
                "week": week,
                "month": month,
            },
        }
        return sn

    def snapshot(self):
        with self._lock:
            if self._snapshot is None:
                return {"loading": True, "ts": int(time.time()), "version": VERSION}
            return copy.deepcopy(self._snapshot)

    def history_query(self, range_key="1h", page=None):
        return self.history.query_history(range_key, page=page)

    def alerts_query(self, days=30, limit=100, offset=0, date=None, rules=None, month=None,
                     year=None, only_call=False):
        return self.alerts.summary(days=days, limit=limit, offset=offset, date=date,
                                   rules=rules, month=month, year=year,
                                   only_call=only_call)

    def events_query(self, limit=50, since=None):
        return self.events.query(limit=limit, since=since)

    def notify_describe(self):
        return self.notifier.describe()

    def notify_save(self, data):
        res = self.notifier.save(data)
        try:
            self.apply_settings(self.settings.load())
        except Exception:
            log.exception("应用通知设置失败")
        return res

    def notify_test(self, channel):
        return self.notifier.test(channel)

    def notify_log(self, limit=100, offset=0, channel=None, result=None):
        return self.notifier.log_rows(limit=limit, offset=offset,
                                      channel=channel, result=result)

    def notify_feishu_auth_start(self, brand="feishu"):
        return self.notifier.feishu_auth_start(brand=brand)

    def notify_feishu_auth_poll(self):
        return self.notifier.feishu_auth_poll()

    def _container_group_names(self):
        """容器短 ID → 容器名；Docker 快照不可用时返回空字典。"""
        return container_group_names(getattr(self, "docker", None))

    def processes(self, sort="cpu"):
        """全部进程按应用/程序归组（按需接口）；容器组名用当前 Docker 快照补齐。"""
        data = self.collector.processes_list(sort=sort)
        names = container_group_names(getattr(self, "docker", None))
        if names:
            for g in data.get("groups") or []:
                if g.get("kind") == "container":
                    ref = str(g.get("ref") or "")
                    if ref in names:
                        g["label"] = "容器 · " + names[ref]
                        g["container_id"] = ref
            for e in data.get("items") or []:
                if e.get("group_kind") == "container":
                    ref = str(e.get("group_key") or "").split(":", 1)[-1]
                    if ref in names:
                        e["group_label"] = "容器 · " + names[ref]
        return data

    def alerts_export(self, days=30, date=None, rules=None, month=None, year=None,
                      only_call=False, now=None):
        """按当前告警页筛选导出 CSV（与页面同源同一套过滤）。"""
        now_i = int(now or time.time())
        res = self.alerts.export_events(
            days=days, date=date, rules=rules, month=month, year=year,
            only_call=only_call, now=now_i, max_rows=5000)
        events = res.get("events") or []
        rule_names = {r["id"]: r["name"] for r in self.alerts.rules()}
        for ev in events:
            ev["rule_name"] = rule_names.get(ev.get("rule"), ev.get("rule"))
        parts = []
        if date:
            parts.append("日期 %s" % date)
        elif month:
            parts.append("月份 %s" % month)
        elif year:
            parts.append("年份 %s" % year)
        else:
            parts.append("近 %d 天" % int(days))
        if rules:
            names = [rule_names.get(r, r) for r in rules]
            parts.append("规则：" + "、".join(names))
        if only_call:
            parts.append("仅看主动提醒")
        scope = " · ".join(parts)
        body = export_alerts_csv(events, scope, now=now_i,
                                 truncated=bool(res.get("truncated")), limit=5000)
        stamp = time.strftime("%Y%m%d-%H%M%S", time.localtime(now_i))
        return {
            "body": body,
            "rows": int(res.get("rows") or 0),
            "filtered_total": int(res.get("filtered_total") or 0),
            "truncated": bool(res.get("truncated")),
            "scope": scope,
            "filename": "maibo-alerts-%s.csv" % stamp,
        }

    def history_export(self, granularity="hour", now=None):
        """导出历史聚合（1 分钟 / 1 小时 / 日，不导出 48 小时原始秒样本）。"""
        if granularity not in ("minute", "hour", "day"):
            raise ValueError("granularity 只能是 minute / hour / day")
        now_i = int(now or time.time())
        res = self.history.export_aggregates(granularity, max_rows=50000)
        labels = {"minute": "1 分钟聚合", "hour": "1 小时聚合", "day": "日聚合"}
        retention = {"minute": "保留近 30 天", "hour": "保留近 1 年", "day": "保留近 1 年"}
        scope = "%s · %s" % (labels[granularity], retention[granularity])
        rows = res.get("rows") or []
        body = export_history_csv(rows, granularity, scope, now=now_i,
                                  truncated=bool(res.get("truncated")),
                                  limit=int(res.get("limit") or 50000))
        stamp = time.strftime("%Y%m%d-%H%M%S", time.localtime(now_i))
        return {
            "body": body,
            "rows": len(rows),
            "truncated": bool(res.get("truncated")),
            "scope": scope,
            "filename": "maibo-history-%s-%s.csv" % (granularity, stamp),
        }

    def notifications(self, limit=50, offset=0):
        return self.alerts.notifications(limit=limit, offset=offset)

    def mark_notifications_read(self, ids=None, all=False):
        result = self.alerts.mark_read(ids=ids, mark_all=all)
        # 让下一次快照重新统计未读数，避免读到旧缓存
        self._alerts_ts = 0
        return result

    def capabilities_query(self):
        with self._lock:
            snap = copy.deepcopy(self._snapshot) if self._snapshot else None
        if not snap:
            return {"items": []}
        return {"items": snap.get("capabilities", [])}

    def data_stats(self):
        """本机 SQLite / 日志占用统计（不返回路径）。"""
        return build_data_stats(self.paths.db_path, self.paths.log_path)

    # ---------- 服务目录 / 体检 / 回放 / 时段画像（0.4.0） ----------

    @staticmethod
    def _container_config_issues(c):
        issues = []
        if not isinstance(c, dict):
            return issues
        if c.get("oom_killed"):
            issues.append({"code": "oom", "severity": "warn", "label": "曾被 OOM 终止"})
        if str(c.get("health") or "").lower() == "unhealthy":
            issues.append({"code": "unhealthy", "severity": "warn", "label": "健康检查异常"})
        if c.get("state") != "running":
            try:
                code = int(c.get("exit_code"))
            except (TypeError, ValueError):
                code = 0
            if code != 0:
                issues.append({"code": "exit_nonzero", "severity": "warn",
                               "label": "最近退出码非 0（%d）" % code})
        rp = c.get("restart_policy")
        if not rp or str(rp).lower() in ("no", "none"):
            issues.append({"code": "no_restart_policy", "severity": "info",
                           "label": "未设置自动重启策略"})
        if not c.get("memory_limit_bytes"):
            issues.append({"code": "no_memory_limit", "severity": "info",
                           "label": "未设置内存上限"})
        try:
            rc = int(c.get("restart_count") or 0)
        except (TypeError, ValueError):
            rc = 0
        if rc >= 5:
            issues.append({"code": "frequent_restart", "severity": "info",
                           "label": "重启次数较多（%d 次）" % rc})
        return issues

    def catalog(self, include_df=False, now=None):
        """服务目录：compose 分组、配置体检、系统服务资源与容器引擎占用。"""
        now_f = float(now if now is not None else time.time())
        now_i = int(now_f)
        try:
            settings = self.settings.load()
        except Exception:
            settings = {}
        aliases = settings.get("aliases") or {}
        watchlist = set(settings.get("watchlist") or [])
        dock = self.docker.snapshot()
        items = list(dock.get("items") or []) if dock.get("available") else []
        projects = {}
        findings = []
        total_cpu = 0.0
        total_mem = 0
        for c in items:
            project = c.get("compose_project") or ""
            gkey = project or "__standalone__"
            g = projects.get(gkey)
            if g is None:
                g = {
                    "key": gkey,
                    "project": project or None,
                    "label": project or "独立容器",
                    "containers": [],
                    "running": 0, "stopped": 0,
                    "cpu_pct": 0.0, "mem_bytes": 0,
                    "issue_warn": 0, "issue_info": 0,
                }
                projects[gkey] = g
            issues = self._container_config_issues(c)
            ek = "container:" + str(c.get("id") or "")
            entry = {
                "id": c.get("id"), "short_id": c.get("short_id"),
                "name": c.get("name") or "",
                "alias": aliases.get(ek),
                "watched": ek in watchlist,
                "entity_key": ek,
                "image": c.get("image") or "",
                "image_id": c.get("image_id"),
                "state": c.get("state") or "unknown",
                "health": c.get("health"),
                "restart_policy": c.get("restart_policy"),
                "restart_count": c.get("restart_count"),
                "oom_killed": c.get("oom_killed"),
                "exit_code": c.get("exit_code"),
                "compose_project": c.get("compose_project"),
                "compose_service": c.get("compose_service"),
                "compose_version": c.get("compose_version"),
                "memory_limit_bytes": c.get("memory_limit_bytes"),
                "cpu_limit": c.get("cpu_limit"),
                "network_mode": c.get("network_mode"),
                "mounts_count": c.get("mounts_count"),
                "networks_count": c.get("networks_count"),
                "env_count": c.get("env_count"),
                "ports": c.get("ports") or [],
                "cpu_pct": c.get("cpu_pct"),
                "mem_bytes": c.get("mem_bytes"),
                "issues": issues,
            }
            g["containers"].append(entry)
            if entry["state"] == "running":
                g["running"] += 1
            else:
                g["stopped"] += 1
            if isinstance(entry["cpu_pct"], (int, float)):
                g["cpu_pct"] += float(entry["cpu_pct"])
                total_cpu += float(entry["cpu_pct"])
            if isinstance(entry["mem_bytes"], (int, float)):
                g["mem_bytes"] += int(entry["mem_bytes"])
                total_mem += int(entry["mem_bytes"])
            for issue in issues:
                rec = {"scope": "container", "entity_key": ek,
                       "name": entry["alias"] or entry["name"],
                       "code": issue["code"], "severity": issue["severity"],
                       "label": issue["label"]}
                findings.append(rec)
                if issue["severity"] == "warn":
                    g["issue_warn"] += 1
                else:
                    g["issue_info"] += 1
        project_list = []
        for g in projects.values():
            g["cpu_pct"] = round(g["cpu_pct"], 1)
            g["containers"].sort(key=lambda x: (
                0 if x["state"] == "running" else 1,
                -(x.get("cpu_pct") or 0), (x.get("name") or "").lower()))
            project_list.append(g)
        project_list.sort(key=lambda g: (
            1 if g["key"] == "__standalone__" else 0,
            (g.get("label") or "").lower()))
        try:
            proc = self.collector.processes_list(sort="cpu")
        except Exception:
            proc = {"groups": []}
        proc_groups = {g.get("key"): g for g in (proc.get("groups") or [])
                       if g.get("kind") == "service"}
        with self._lock:
            services = copy.deepcopy(self._services)
            failed = [dict(x) for x in (self._failed_units or [])]
        svc_rows = []
        seen_units = set()
        if services is not None:
            for svc in services:
                unit = svc.get("unit") or (str(svc.get("name") or "") + ".service")
                seen_units.add(unit)
                ek = "service:" + str(svc.get("name") or unit)
                g = proc_groups.get("unit:" + unit)
                row = dict(svc)
                row["entity_key"] = ek
                row["alias"] = aliases.get(ek)
                row["watched"] = ek in watchlist
                row["resources"] = process_group_resources(g)
                svc_rows.append(row)
        for f in failed:
            unit = f.get("unit") or (str(f.get("name") or "") + ".service")
            if unit in seen_units:
                continue
            ek = "service:" + str(f.get("name") or unit)
            g = proc_groups.get("unit:" + unit)
            row = dict(f)
            row["entity_key"] = ek
            row["alias"] = aliases.get(ek)
            row["watched"] = ek in watchlist
            row["resources"] = process_group_resources(g)
            svc_rows.append(row)
            findings.append({
                "scope": "service", "entity_key": ek,
                "name": row["alias"] or row.get("name") or unit,
                "code": "service_failed", "severity": "warn",
                "label": "系统服务处于失败状态",
            })
        svc_rows.sort(key=lambda r: (
            0 if (r.get("watched") or r.get("state") == "failed") else 1,
            -float((r.get("resources") or {}).get("cpu_pct") or 0),
            (r.get("name") or "").lower()))
        df_data = None
        if include_df and dock.get("available"):
            if self._catalog_df_cache is not None and now_f - self._catalog_df_ts < 30:
                df_data = self._catalog_df_cache
            else:
                try:
                    df_raw = self.docker_client.df()
                    df_data = summarize_df(df_raw)
                except Exception as exc:
                    df_data = {"available": False, "error": str(exc) or "容器引擎占用读取失败"}
                self._catalog_df_cache = df_data
                self._catalog_df_ts = now_f
        return {
            "generated_at": now_i,
            "docker_available": bool(dock.get("available")),
            "docker_error": dock.get("error"),
            "projects": project_list,
            "services": svc_rows,
            "services_available": services is not None,
            "findings": findings,
            "summary": {
                "projects": len(project_list),
                "containers": len(items),
                "services": len(svc_rows),
                "warn": sum(1 for f in findings if f["severity"] == "warn"),
                "info": sum(1 for f in findings if f["severity"] == "info"),
                "cpu_pct": round(total_cpu, 1),
                "mem_bytes": total_mem,
            },
            "docker_df": df_data,
        }

    def container_logs(self, ident, tail=100):
        """管理员按需读取容器最近日志：仅 GET，返回前脱敏。"""
        if not self._collect_enabled("containers"):
            return {"available": False, "error": "已在设置中关闭容器采集", "lines": [], "count": 0}
        res = self.docker.get_container(ident, now=time.time())
        if not res:
            return None
        item = res["item"]
        try:
            tail = max(1, min(300, int(tail)))
        except (TypeError, ValueError):
            tail = 100
        try:
            raw = self.docker_client.logs(item["id"], tail=tail)
            parsed = parse_log_lines(raw, max_lines=tail, tail=tail)
            return {
                "available": True, "error": None,
                "container": item.get("name"),
                "id": item.get("id"),
                **parsed,
            }
        except Exception as exc:
            msg = "容器引擎不可用或当前账号无权读取日志"
            if str(exc):
                msg = msg + "（%s）" % str(exc)
            return {"available": False, "error": msg, "lines": [], "count": 0}

    def healthcheck(self, now=None):
        """一键体检：把当前结论、盲区、指标与建议动作合成可分享报告。"""
        now_i = int(now if now is not None else time.time())
        snap = self.snapshot()
        if not snap or snap.get("loading"):
            return {"loading": True, "generated_at": now_i, "version": VERSION}
        j = snap.get("judgment") or {}
        cpu = snap.get("cpu") or {}
        mem = snap.get("memory") or {}
        storage = snap.get("storage") or {}
        sensors = snap.get("sensors") or {}
        containers = snap.get("containers") or {}
        services = snap.get("services") or {}
        checks = []
        for c in (snap.get("capabilities") or []):
            checks.append({
                "id": c.get("id"), "name": c.get("name"),
                "status": c.get("status"), "label": c.get("label"),
                "note": c.get("note"),
            })
        todo = [dict(x) for x in (j.get("todo") or [])[:3]]
        watch = [dict(x) for x in (j.get("watch") or [])[:5]]
        blind = [dict(x) for x in (j.get("blind_spots") or [])]
        actions = []
        seen_actions = set()
        for item in todo + watch:
            label = item.get("action_label")
            page = item.get("page")
            key = (label, page)
            if label and page and key not in seen_actions:
                seen_actions.add(key)
                actions.append({"label": label, "page": page})
        if blind:
            k = ("查看能力与限制", "caps")
            if k not in seen_actions:
                seen_actions.add(k)
                actions.append({"label": k[0], "settings": k[1]})
        if not actions:
            actions.append({"label": "查看概览", "page": "overview"})
        temp = sensors.get("cpu_package")
        if temp is None:
            temp = sensors.get("cpu_max")
        metrics = {
            "cpu_pct": cpu.get("pct"),
            "mem_pct": mem.get("pct"),
            "storage_pct": storage.get("pct"),
            "temp_cpu": temp,
            "containers_running": containers.get("running") if containers.get("available") else None,
            "containers_total": containers.get("total") if containers.get("available") else None,
            "services_count": services.get("count") if services.get("available") else None,
            "services_failed": services.get("failed_count") if services.get("available") else None,
        }
        level = j.get("level") or "ok"
        label = j.get("label") or "已体检"
        statement = j.get("statement") or ""
        lines = [
            "脉搏 Maibo 一键体检 · " + label,
            statement,
        ]
        if metrics["cpu_pct"] is not None or metrics["mem_pct"] is not None:
            bits = []
            if metrics["cpu_pct"] is not None:
                bits.append("CPU %.1f%%" % float(metrics["cpu_pct"]))
            if metrics["mem_pct"] is not None:
                bits.append("内存 %.1f%%" % float(metrics["mem_pct"]))
            if metrics["storage_pct"] is not None:
                bits.append("存储 %.1f%%" % float(metrics["storage_pct"]))
            if metrics["temp_cpu"] is not None:
                bits.append("CPU 温度 %.1f°C" % float(metrics["temp_cpu"]))
            lines.append("当前：" + " · ".join(bits))
        if metrics["containers_total"] is not None:
            lines.append("容器：%d 个运行中 / 共 %d 个" % (
                int(metrics["containers_running"] or 0), int(metrics["containers_total"] or 0)))
        if metrics["services_count"] is not None:
            s = "系统服务：%d 个运行中" % int(metrics["services_count"])
            if metrics["services_failed"]:
                s += "，%d 个失败" % int(metrics["services_failed"])
            lines.append(s)
        if todo:
            lines.append("需要处理：")
            for it in todo:
                lines.append("- %s" % (it.get("subject") or it.get("title") or it.get("rule_name") or "待处理"))
        if watch and len(watch) <= 5:
            lines.append("需留意：" + "、".join(
                (it.get("subject") or it.get("title") or it.get("rule_name") or "留意项") for it in watch))
        if blind:
            lines.append("暂无法读取：" + "、".join(b.get("label") or b.get("key") or "" for b in blind))
        lines.append("由 脉搏 Maibo 在本机生成，不含主机名 / IP / 序列号。")
        return {
            "loading": False,
            "generated_at": now_i,
            "version": VERSION,
            "level": level,
            "label": label,
            "statement": statement,
            "pending_count": int(j.get("pending_count") or 0),
            "watch_count": int(j.get("watch_count") or 0),
            "todo": todo,
            "watch": watch,
            "blind_spots": blind,
            "checks": checks,
            "actions": actions,
            "metrics": metrics,
            "coverage": {
                "first_sample_ts": j.get("first_sample_ts"),
                "monitored_seconds": j.get("monitored_seconds") or 0,
            },
            "share_text": "\n".join(lines),
        }

    @staticmethod
    def _replay_period(period, now_i):
        dt = datetime.fromtimestamp(now_i)
        if period == "last_night":
            today6 = int(dt.replace(hour=6, minute=0, second=0, microsecond=0).timestamp())
            if now_i >= today6:
                end = today6
                start_dt = (datetime.fromtimestamp(today6) - timedelta(days=1)).replace(hour=18)
                start = int(start_dt.timestamp())
                label = "夜间 18:00 – 06:00"
            else:
                end = now_i
                start_dt = (dt - timedelta(days=1)).replace(hour=18, minute=0, second=0, microsecond=0)
                start = int(start_dt.timestamp())
                label = "夜间 18:00 – 现在"
            return start, end, label
        if period == "today":
            start = int(dt.replace(hour=0, minute=0, second=0, microsecond=0).timestamp())
            return start, now_i, "今天 00:00 – 现在"
        if period == "24h":
            return now_i - 86400, now_i, "过去 24 小时"
        if period == "7d":
            return now_i - 7 * 86400, now_i, "过去 7 天"
        raise ValueError("period 只能是 last_night / today / 24h / 7d")

    @staticmethod
    def _pct(v):
        """百分比读数：整数值不拖小数尾巴（100% 而不是 100.0%）。"""
        if v is None:
            return None
        try:
            x = float(v)
        except (TypeError, ValueError):
            return None
        return ("%.1f" % x).rstrip("0").rstrip(".") + "%"

    @staticmethod
    def _metrics_at(timeline, ts):
        """取离给定时刻最近的采样点：给每条事件配上「事发当时的指标」。"""
        if not timeline or ts is None:
            return None
        try:
            target = int(ts)
        except (TypeError, ValueError):
            return None
        best = None
        best_gap = None
        for pt in timeline:
            gap = abs(int(pt.get("ts") or 0) - target)
            if best_gap is None or gap < best_gap:
                best_gap = gap
                best = pt
        if best is None or best_gap is None or best_gap > Monitor._metrics_tolerance(timeline):
            return None
        return {
            "ts": int(best.get("ts") or 0),
            "gap_seconds": int(best_gap),
            "cpu": best.get("cpu"), "mem": best.get("mem"),
            "temp": best.get("temp"), "net": best.get("net"), "disk": best.get("disk"),
            "cpu_max": best.get("cpu_max"), "cpu_max_ts": best.get("cpu_max_ts"),
        }

    @staticmethod
    def _metrics_tolerance(timeline):
        """就近取样允许的最大偏差：至少 1 小时，长区间按采样间隔放宽。"""
        gaps = []
        for i in range(1, len(timeline)):
            a = int(timeline[i - 1].get("ts") or 0)
            b = int(timeline[i].get("ts") or 0)
            if b > a:
                gaps.append(b - a)
        if not gaps:
            return 3600
        gaps.sort()
        median = gaps[len(gaps) // 2]
        return max(3600, int(median * 1.5))

    @staticmethod
    def _replay_summary(label, events, stats, timeline):
        """把这段时间浓缩成一句人话结论 + 关键读数（前端直接展示，不再自己拼）。"""
        peak_ts = stats.get("cpu_max_ts")
        peak_event = None
        if peak_ts and events:
            # 峰值时刻附近的事件：优先取告警类（CPU 峰值撞上 CPU 告警才是有意义的重合）
            def ev_rank(ev):
                is_alert = str(ev.get("type") or "").startswith("alert_")
                gap = abs(int(ev.get("created_at") or 0) - int(peak_ts))
                return (0 if is_alert else 1, gap)
            near = [(ev_rank(ev), ev) for ev in events
                    if abs(int(ev.get("created_at") or 0) - int(peak_ts)) <= 1800]
            if near:
                near.sort(key=lambda item: item[0])
                ev = near[0][1]
                peak_event = {
                    "title": ev.get("title") or "",
                    "ts": int(ev.get("created_at") or 0),
                    "type_label": ev.get("type_label") or "",
                    "gap": near[0][0][1],
                }
        has_stats = bool(stats.get("available")) and stats.get("cpu_max") is not None
        lead = None
        head = ""
        if has_stats:
            peak_at = time.strftime("%H:%M", time.localtime(peak_ts)) if peak_ts else None
            lead = {
                "label": "CPU 最高",
                "value": Monitor._pct(stats["cpu_max"]),
                "at": peak_at,
                "sub": ("平均 %s" % Monitor._pct(stats["cpu_avg"]))
                if stats.get("cpu_avg") is not None else None,
            }
            head = "%s：CPU 最高 %s" % (label, Monitor._pct(stats["cpu_max"]))
            if peak_at:
                head += "（%s）" % peak_at
            if stats.get("cpu_avg") is not None:
                head += "，平均 %s" % Monitor._pct(stats["cpu_avg"])
        if not events and not has_stats:
            headline = "这段时间还没有历史采样与事件记录。"
        elif has_stats:
            if not events:
                headline = head + "；没有记录到系统事件。"
            elif peak_event:
                headline = head + "；记录到 %d 条事件，最高点就在「%s」那一刻。" % (
                    len(events), peak_event["title"])
            else:
                headline = head + "；记录到 %d 条事件。" % len(events)
        else:
            headline = "记录到 %d 条事件；这段时间没有负载采样。" % len(events)
        return {
            "headline": headline,
            "lead": lead,
            "peak_ts": peak_ts,
            "peak_event": peak_event,
        }

    def replay(self, period="24h", now=None):
        """事件回放：给定时间段的事件时间线、历史聚合摘要与结论。"""
        now_i = int(now if now is not None else time.time())
        start, end, label = self._replay_period(period, now_i)
        events = self.events.between(start, end, limit=200)
        stats = self.history.range_summary(start, end)
        timeline = self.history.range_timeline(start, end, 60)
        for ev in events:
            ev["metrics"] = self._metrics_at(timeline, ev.get("created_at"))
        summary = self._replay_summary(label, events, stats, timeline)
        return {
            "period": period,
            "label": label,
            "start": int(start),
            "end": int(end),
            "now": now_i,
            "stats": stats,
            "events": events,
            "event_count": len(events),
            "timeline": timeline,
            "summary": summary,
        }

    def profile(self, now=None):
        return self.history.time_profile(now=now)

    def entity(self, kind, ident, now=None, admin=False):
        now = now or time.time()
        if kind == "container":
            if ident in ("", "0"):
                return None
            res = self.docker.get_container(ident, now=now)
            if not res:
                return None
            out = {
                "kind": "container",
                "id": res["item"]["id"],
                "item": res["item"],
                "spark": res["spark"],
                "spark_mem": res.get("spark_mem", []),
                "now": res.get("now", int(now)),
            }
            if admin:
                detail = None
                try:
                    raw = self.docker_client.inspect(res["item"]["id"])
                    if raw:
                        detail = _extract_inspect_detail(raw)
                except Exception:
                    detail = None
                out["inspect"] = detail
            return out
        if kind == "process":
            try:
                pid = int(ident)
            except ValueError:
                return None
            detail = self.collector.process_detail(pid)
            if not detail:
                return None
            if detail.get("group_kind") == "container":
                ref = str(detail.get("group_key") or "").split(":", 1)[-1]
                names = self._container_group_names()
                if ref in names:
                    detail["group_label"] = "容器 · " + names[ref]
            group_res = None
            try:
                pdata = self.collector.processes_list(sort="cpu")
                gkey = detail.get("group_key")
                g = next((x for x in (pdata.get("groups") or [])
                          if x.get("key") == gkey), None)
                group_res = process_group_resources(g)
            except Exception:
                group_res = None
            with self._lock:
                dq = self._proc_sparks.get(pid)
                points = list(dq) if dq else []
            hist = self.history.process_history_for(pid, hours=24, now=now)
            return {
                "kind": "process",
                "id": str(pid),
                "process": detail,
                "group_resources": group_res,
                "spark": resample_spark(points, now, value_index=1),
                "spark_mem": resample_spark(points, now, value_index=2),
                "history": hist,
                "now": int(now),
            }
        if kind == "service":
            with self._lock:
                services = copy.deepcopy(self._services) or []
                failed_units = copy.deepcopy(self._failed_units) or []
            svc = next((s for s in services
                        if ident in (s.get("name"), s.get("unit"))), None)
            if svc is None:
                # 失败服务不在运行列表里（list-units 默认不含 failed），从 failed_items 补查，
                # 否则服务区 / 目录 / 体检里点开失败服务会 404
                svc = next((s for s in failed_units
                            if ident in (s.get("name"), s.get("unit"))), None)
            if svc is None:
                return None
            res = None
            try:
                proc = self.collector.processes_list(sort="cpu")
                unit_key = "unit:" + (svc.get("unit") or (svc.get("name", "") + ".service"))
                g = next((g for g in (proc.get("groups") or [])
                          if g.get("key") == unit_key), None)
                res = process_group_resources(g)
            except Exception:
                res = None
            return {"kind": "service", "id": ident, "service": svc,
                    "resources": res, "spark": []}
        if kind == "alert":
            try:
                eid = int(ident)
            except ValueError:
                return None
            event = self.alerts.get_event(eid, now=now)
            if not event:
                return None
            out = {"kind": "alert", "id": str(eid), "event": event, "spark": []}
            if admin:
                # 发送记录仅管理员可见；非管理员响应不含任何通知投递信息
                try:
                    out["notify"] = self.notifier.event_deliveries(eid)
                except Exception:
                    out["notify"] = {"items": [], "pending": []}
            return out
        if kind == "iface":
            snap = self.snapshot()
            if snap.get("loading"):
                return None
            network = snap.get("network") or {}
            iface = next((i for i in (network.get("interfaces") or [])
                          if i.get("name") == ident), None)
            if not iface:
                return None
            return {"kind": "iface", "id": ident, "iface": iface, "spark": []}
        if kind in ("gpu", "npu"):
            snap = self.snapshot()
            if snap.get("loading"):
                return None
            accel = snap.get(kind) or {}
            items = accel.get("items") or []
            item = next((it for it in items if str(it.get("index")) == ident), None)
            if item is None:
                item = next((it for it in items if it.get("pci") == ident), None)
            if item is None:
                return None
            meta = {k: accel.get(k) for k in (
                "available", "count", "busy", "busy_max", "temp_c", "ram",
                "freq_mhz", "freq_max_mhz", "busy_supported", "source", "checked_at")}
            return {"kind": kind, "id": str(item.get("index")), "item": item,
                    "accel": meta, "spark": []}
        if kind == "disk":
            snap = self.snapshot()
            if snap.get("loading"):
                return None
            storage = snap.get("storage") or {}
            disk = next((d for d in (storage.get("disks") or []) if d.get("name") == ident), None)
            if not disk:
                return None
            arr_names = disk.get("arrays") or []
            arrays = [a for a in (storage.get("arrays") or []) if a.get("name") in arr_names]
            vols = [{
                "id": v.get("id"), "mount": v.get("mount"), "label": v.get("label"),
                "kind": v.get("kind"), "pct": v.get("pct"), "fstype": v.get("fstype"),
            } for v in (storage.get("volumes") or []) if ident in (v.get("disks") or [])]
            member = None
            for a in arrays:
                for m in (a.get("members") or []):
                    if m.get("disk") == ident and member is None:
                        # 单成员阵列的 slot 只是内核内部编号，不作为「槽位」对外呈现
                        multi = len(a.get("members") or []) > 1
                        member = {
                            "array": a.get("name"), "name": m.get("name"),
                            "slot": m.get("slot") if multi else None,
                            "state": m.get("state"),
                            "errors": m.get("errors"), "faulty": bool(m.get("faulty")),
                            "spare": bool(m.get("spare")),
                        }
            smart_all = storage.get("smart") or {}
            return {
                "kind": "disk",
                "id": ident,
                "disk": disk,
                "arrays": arrays,
                "volumes": vols,
                "member": member,
                "smart": (smart_all.get("disks") or {}).get(ident),
                "smart_global": {
                    "available": bool(smart_all.get("available")),
                    "reason": smart_all.get("reason") or "",
                    "disabled": bool(smart_all.get("disabled")),
                    "pending": bool(smart_all.get("pending")),
                },
                "spark": [],
            }
        if kind == "port":
            parts = str(ident or "").split(":")
            if len(parts) != 2:
                return None
            proto = parts[0].strip().lower()
            if proto not in ("tcp", "udp"):
                return None
            try:
                port = int(parts[1])
            except (TypeError, ValueError):
                return None
            if port <= 0 or port > 65535:
                return None
            snap = self.snapshot()
            if not snap or snap.get("loading"):
                return None
            rows = [p for p in (snap.get("ports") or [])
                    if p.get("port") == port
                    and str(p.get("proto") or "").lower() == proto]
            if not rows:
                return None
            addrs = []
            for r in rows:
                a = r.get("address")
                if a and a not in addrs:
                    addrs.append(a)
            container = next((r.get("container") for r in rows if r.get("container")), None)
            proc = next((r for r in rows if r.get("process")), None)
            unit = next((r.get("unit") for r in rows if r.get("unit")), None)
            user = next((r.get("user") for r in rows if r.get("user")), None)
            uid = next((r.get("uid") for r in rows if r.get("uid") is not None), None)
            cid = None
            if container:
                for c in ((snap.get("containers") or {}).get("items") or []):
                    if c.get("name") == container:
                        cid = c.get("id")
                        break
            return {
                "kind": "port",
                "id": "%s:%d" % (proto, port),
                "port": port,
                "proto": proto,
                "protocol": proto.upper(),
                "addresses": addrs,
                "uid": uid,
                "user": user,
                "pid": proc.get("pid") if proc else None,
                "process": proc.get("process") if proc else None,
                "unit": unit,
                "container": container,
                "container_id": cid,
                "usage": common_port_usage(port),
                "usage_note": "常见用途，非占用者断言",
                "spark": [],
            }
        return None
