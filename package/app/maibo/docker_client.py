"""Docker Engine API 客户端（Unix Socket，标准库实现）。

只发送 GET 请求：/version、/containers/json、/containers/{id}/stats、
/containers/{id}/json、/containers/{id}/logs、/events、/system/df。
包用户需要 docker 组权限（config/privilege 的 join-groups）；无法读取时整体降级，
前端不显示容器页，不报错。环境变量与日志中的敏感字段在返回前脱敏。
"""
import http.client
import json
import logging
import re
import socket
import threading
import time
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import quote, urlencode

log = logging.getLogger("maibo.docker")

SPARK_SECONDS = 3600
SPARK_BUCKETS = 120


def resample_spark(points, now, value_index=1, n=SPARK_BUCKETS):
    """把 5 秒一个点的近期序列重采样为近 1 小时的桶（默认 120 桶 / 30 秒）。"""
    if not points:
        return []
    start = now - SPARK_SECONDS
    sums = [0.0] * n
    counts = [0] * n
    for row in points:
        val = row[value_index] if len(row) > value_index else None
        if val is None:
            continue
        idx = int((row[0] - start) / SPARK_SECONDS * n)
        idx = max(0, min(n - 1, idx))
        sums[idx] += float(val)
        counts[idx] += 1
    return [round(sums[i] / counts[i], 1) if counts[i] else None for i in range(n)]


class DockerError(Exception):
    """容器引擎访问失败（消息为面向用户的中文提示）。"""


class _UnixHTTPConnection(http.client.HTTPConnection):
    """通过 Unix Socket 访问容器引擎的 HTTP 连接。"""

    def __init__(self, socket_path, timeout=3.0):
        super().__init__("localhost", timeout=timeout)
        self.socket_path = socket_path

    def connect(self):
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.settimeout(self.timeout)
        sock.connect(self.socket_path)
        self.sock = sock


class DockerClient:
    """容器引擎客户端：查询容器列表、统计、事件、日志与存储用量。"""

    def __init__(self, socket_path, timeout=2.5):
        self.socket_path = str(socket_path)
        self.timeout = timeout

    def _get_raw(self, path, timeout=None, accept="application/json"):
        conn = _UnixHTTPConnection(self.socket_path, timeout=timeout or self.timeout)
        try:
            conn.request("GET", path, headers={"Host": "localhost", "Accept": accept})
            resp = conn.getresponse()
            body = resp.read()
            status = resp.status
        finally:
            conn.close()
        if status >= 400:
            log.debug("容器引擎请求失败：%s -> HTTP %d", path.split("?")[0], status)
            raise DockerError("容器引擎返回错误（HTTP %d）" % status)
        return body

    def _get(self, path, timeout=None):
        body = self._get_raw(path, timeout=timeout)
        try:
            return json.loads(body.decode("utf-8"))
        except (ValueError, UnicodeDecodeError) as exc:
            log.debug("容器引擎返回无法解析：%s", exc)
            raise DockerError("容器引擎返回的数据无法解析")

    def _get_lines(self, path, timeout=None):
        """读取 NDJSON 响应（Docker /events 每行一个 JSON 对象）。"""
        body = self._get_raw(path, timeout=timeout)
        out = []
        try:
            text = body.decode("utf-8")
        except UnicodeDecodeError:
            raise DockerError("容器引擎返回的数据无法解析")
        for line in text.splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                val = json.loads(line)
            except ValueError:
                continue
            if isinstance(val, dict):
                out.append(val)
        return out

    def ping(self):
        self._get("/version", timeout=1.5)
        return True

    def containers(self):
        data = self._get("/containers/json?all=true")
        if not isinstance(data, list):
            log.debug("容器引擎容器列表格式异常：期望列表，实际 %s", type(data).__name__)
            raise DockerError("容器列表数据格式异常")
        return data

    def stats(self, container_id, timeout=3.0):
        return self._get("/containers/%s/stats?stream=false" % container_id, timeout=timeout)

    def inspect(self, container_id, timeout=2.5):
        return self._get("/containers/%s/json" % quote(str(container_id), safe=""),
                         timeout=timeout)

    def logs(self, container_id, tail=200, timeout=4.0):
        """按需读取容器最近日志（GET，仅查询）；返回 Docker 原始日志字节。"""
        try:
            tail = max(1, min(500, int(tail)))
        except (TypeError, ValueError):
            tail = 200
        path = ("/containers/%s/logs?stdout=1&stderr=1&timestamps=1&tail=%d" %
                (quote(str(container_id), safe=""), tail))
        return self._get_raw(path, timeout=timeout, accept="*/*")

    def events(self, since=None, until=None, filters=None, timeout=4.0):
        """获取一段时间内的容器事件（GET /events，带 since/until 会立即返回）。"""
        params = {}
        if since is not None:
            params["since"] = str(int(since))
        if until is not None:
            params["until"] = str(int(until))
        if filters:
            params["filters"] = json.dumps(filters, ensure_ascii=False, separators=(",", ":"))
        path = "/events"
        if params:
            path += "?" + urlencode(params)
        return self._get_lines(path, timeout=timeout)

    def df(self, timeout=5.0):
        """读取容器引擎磁盘占用汇总（GET /system/df，只查询）。"""
        return self._get("/system/df", timeout=timeout)


def _calc_cpu(stats):
    try:
        cpu = stats.get("cpu_stats") or {}
        pre = stats.get("precpu_stats") or {}
        usage = cpu.get("cpu_usage") or {}
        pre_usage = pre.get("cpu_usage") or {}
        total = usage.get("total_usage") or 0
        pre_total = pre_usage.get("total_usage") or 0
        system = cpu.get("system_cpu_usage") or 0
        pre_system = pre.get("system_cpu_usage") or 0
        cpu_delta = total - pre_total
        sys_delta = system - pre_system
        online = cpu.get("online_cpus") or len(usage.get("percpu_usage") or []) or 1
        if sys_delta > 0 and cpu_delta >= 0:
            return round(cpu_delta / sys_delta * online * 100.0, 1)
    except (TypeError, ZeroDivisionError, AttributeError):
        pass
    return None


def _calc_mem(stats):
    mem = stats.get("memory_stats") or {}
    usage = mem.get("usage")
    if usage is None:
        return None, None
    inner = mem.get("stats") or {}
    cache = inner.get("cache", inner.get("inactive_file", 0)) or 0
    used = max(0, usage - cache)
    limit = mem.get("limit") or 0
    pct = round(used / limit * 100.0, 1) if limit else None
    return used, pct


def _calc_blkio(stats):
    """汇总容器的块设备累计读写字节；没有该字段时返回 (None, None)。"""
    blk = stats.get("blkio_stats") or {}
    rows = blk.get("io_service_bytes_recursive")
    if not isinstance(rows, list):
        return None, None
    read_b = 0
    write_b = 0
    seen = False
    for row in rows:
        if not isinstance(row, dict):
            continue
        op = str(row.get("op") or "").lower()
        try:
            val = int(row.get("value"))
        except (TypeError, ValueError):
            continue
        if val < 0:
            continue
        if op == "read":
            read_b += val
            seen = True
        elif op == "write":
            write_b += val
            seen = True
    return (read_b, write_b) if seen else (None, None)


_SECRET_ENV_RE = re.compile(
    r"(PASS|PASSWD|PASSWORD|SECRET|TOKEN|KEY|AUTH|CREDENTIAL|COOKIE|PRIVATE|SESSION|DSN|WEBHOOK|DATABASE_URL)",
    re.I)

_INSPECT_SAFE_KEYS = (
    "restart_count", "oom_killed", "exit_code", "started_at", "health",
    "restart_policy", "restart_max_retries", "image_id", "compose_project",
    "compose_service", "compose_version", "memory_limit_bytes", "memory_swap_bytes",
    "cpu_quota", "cpu_period", "cpu_limit", "cpuset_cpus", "pids_limit",
    "network_mode", "readonly_rootfs", "privileged", "mounts_count",
    "networks_count", "env_count",
)


def _pos_int(value):
    if isinstance(value, bool):
        return None
    try:
        n = int(value)
    except (TypeError, ValueError):
        return None
    return n if n > 0 else None


def _str_or_none(value, limit=128):
    if value is None or isinstance(value, (dict, list, bool)):
        return None
    txt = str(value).strip()
    if not txt:
        return None
    return txt[:limit]


def _labels_of(cfg):
    labels = cfg.get("Labels") if isinstance(cfg, dict) else None
    return labels if isinstance(labels, dict) else {}


def _extract_inspect(data):
    """提取诊断白名单字段（不含 env 值 / 命令行 / 任意自定义标签）。"""
    if not isinstance(data, dict):
        return {k: None for k in _INSPECT_SAFE_KEYS}
    state = data.get("State") or {}
    if not isinstance(state, dict):
        state = {}
    health = state.get("Health") or {}
    hostcfg = data.get("HostConfig") or {}
    if not isinstance(hostcfg, dict):
        hostcfg = {}
    rp = hostcfg.get("RestartPolicy") or {}
    if not isinstance(rp, dict):
        rp = {}
    cfg = data.get("Config") or {}
    if not isinstance(cfg, dict):
        cfg = {}
    labels = _labels_of(cfg)
    mounts = data.get("Mounts") or []
    netcfg = (data.get("NetworkSettings") or {})
    nets = netcfg.get("Networks") if isinstance(netcfg, dict) else None
    env = cfg.get("Env") if isinstance(cfg.get("Env"), list) else []
    quota = _pos_int(hostcfg.get("CpuQuota"))
    period = _pos_int(hostcfg.get("CpuPeriod"))
    out = {
        "restart_count": data.get("RestartCount"),
        "oom_killed": state.get("OOMKilled"),
        "exit_code": state.get("ExitCode"),
        "started_at": state.get("StartedAt"),
        "health": health.get("Status") if isinstance(health, dict) else None,
        "restart_policy": rp.get("Name"),
        "restart_max_retries": rp.get("MaximumRetryCount"),
        "image_id": _str_or_none(data.get("Image"), 128),
        "compose_project": _str_or_none(labels.get("com.docker.compose.project"), 64),
        "compose_service": _str_or_none(labels.get("com.docker.compose.service"), 64),
        "compose_version": _str_or_none(labels.get("com.docker.compose.version"), 32),
        "memory_limit_bytes": _pos_int(hostcfg.get("Memory")),
        "memory_swap_bytes": _pos_int(hostcfg.get("MemorySwap")),
        "cpu_quota": quota,
        "cpu_period": period,
        "cpu_limit": round(quota / float(period), 2) if quota and period else None,
        "cpuset_cpus": _str_or_none(hostcfg.get("CpusetCpus"), 64),
        "pids_limit": _pos_int(hostcfg.get("PidsLimit")),
        "network_mode": _str_or_none(hostcfg.get("NetworkMode"), 32),
        "readonly_rootfs": bool(hostcfg.get("ReadonlyRootfs")) if "ReadonlyRootfs" in hostcfg else None,
        "privileged": bool(hostcfg.get("Privileged")) if "Privileged" in hostcfg else None,
        "mounts_count": len(mounts) if isinstance(mounts, list) else 0,
        "networks_count": len(nets) if isinstance(nets, dict) else 0,
        "env_count": len(env),
    }
    for k in _INSPECT_SAFE_KEYS:
        if isinstance(out.get(k), (dict, list)):
            out[k] = None
    return out


def _extract_inspect_detail(data):
    """管理员可见的容器 inspect 详情：env 敏感值掩码，自定义标签不返回。"""
    detail = _extract_inspect(data)
    if not isinstance(data, dict):
        return detail
    cfg = data.get("Config") or {}
    if not isinstance(cfg, dict):
        cfg = {}
    hostcfg = data.get("HostConfig") or {}
    if not isinstance(hostcfg, dict):
        hostcfg = {}
    env_rows = []
    for item in (cfg.get("Env") or []):
        if not isinstance(item, str):
            continue
        key, _, val = item.partition("=")
        key = key.strip()[:64]
        if not key:
            continue
        masked = bool(_SECRET_ENV_RE.search(key))
        env_rows.append({
            "key": key,
            "value": ("••••••" if val else "") if masked else str(val)[:200],
            "masked": masked,
        })
    mounts = []
    for m in (data.get("Mounts") or []):
        if not isinstance(m, dict):
            continue
        mounts.append({
            "type": _str_or_none(m.get("Type"), 16) or "bind",
            "source": _str_or_none(m.get("Source"), 300),
            "destination": _str_or_none(m.get("Destination"), 300),
            "rw": bool(m.get("RW")),
            "mode": _str_or_none(m.get("Mode"), 32),
            "propagation": _str_or_none(m.get("Propagation"), 32),
        })
    netcfg = data.get("NetworkSettings") or {}
    nets = {}
    if isinstance(netcfg, dict) and isinstance(netcfg.get("Networks"), dict):
        for name, info in netcfg["Networks"].items():
            if not isinstance(info, dict):
                continue
            nets[str(name)[:64]] = {
                "name": str(name)[:64],
                "ip_address": _str_or_none(info.get("IPAddress"), 64),
                "gateway": _str_or_none(info.get("Gateway"), 64),
                "mac_address": _str_or_none(info.get("MacAddress"), 32),
            }
    labels = _labels_of(cfg)
    detail.update({
        "created": _str_or_none(data.get("Created"), 40),
        "platform": _str_or_none(data.get("Platform"), 32),
        "driver": _str_or_none(data.get("Driver"), 32),
        "env": env_rows[:100],
        "env_masked_count": sum(1 for e in env_rows if e["masked"]),
        "mounts": mounts[:50],
        "networks": list(nets.values()),
        "compose": {
            "project": detail.get("compose_project"),
            "service": detail.get("compose_service"),
            "version": detail.get("compose_version"),
            "working_dir": _str_or_none(labels.get("com.docker.compose.project.working_dir"), 200),
            "config_files": _str_or_none(labels.get("com.docker.compose.project.config_files"), 200),
        },
        "image_name": _str_or_none(cfg.get("Image"), 128),
        "entrypoint": None,
    })
    return detail


def _extract_inspect_list(data):
    """轮询中使用的安全字段（无 env / 路径细节）。"""
    return _extract_inspect(data)


def _container_item(c, stats):
    name = (c.get("Names") or ["未命名"])[0].lstrip("/")
    cid = c.get("Id") or ""
    state = (c.get("State") or "").lower()
    ports = []
    for p in (c.get("Ports") or []):
        ports.append({
            "private": p.get("PrivatePort"),
            "public": p.get("PublicPort"),
            "type": p.get("Type") or "tcp",
            "ip": p.get("IP") or "",
        })
    item = {
        "id": cid,
        "short_id": cid[:12],
        "name": name,
        "image": c.get("Image") or "",
        "state": state or "unknown",
        "status": c.get("Status") or "",
        "created_at": c.get("Created"),
        "ports": ports,
        "cpu_pct": None,
        "mem_bytes": None,
        "mem_pct": None,
        "threads": None,
        "net_rx": None,
        "net_tx": None,
        "disk_read_bytes": None,
        "disk_write_bytes": None,
        "disk_read_mbps": None,
        "disk_write_mbps": None,
        "net_rx_mbps": None,
        "net_tx_mbps": None,
        "restart_count": None,
        "oom_killed": None,
        "exit_code": None,
        "started_at": None,
        "health": None,
        "restart_policy": None,
        "restart_max_retries": None,
        "image_id": None,
        "compose_project": None,
        "compose_service": None,
        "compose_version": None,
        "memory_limit_bytes": None,
        "memory_swap_bytes": None,
        "cpu_quota": None,
        "cpu_period": None,
        "cpu_limit": None,
        "cpuset_cpus": None,
        "pids_limit": None,
        "network_mode": None,
        "readonly_rootfs": None,
        "privileged": None,
        "mounts_count": 0,
        "networks_count": 0,
        "env_count": 0,
    }
    if stats:
        item["cpu_pct"] = _calc_cpu(stats)
        used, pct = _calc_mem(stats)
        item["mem_bytes"] = used
        item["mem_pct"] = pct
        pids = stats.get("pids_stats") or {}
        item["threads"] = pids.get("current")
        blk_r, blk_w = _calc_blkio(stats)
        item["disk_read_bytes"] = blk_r
        item["disk_write_bytes"] = blk_w
        net = stats.get("networks") or {}
        if net:
            rx = sum((v.get("rx_bytes") or 0) for v in net.values() if isinstance(v, dict))
            tx = sum((v.get("tx_bytes") or 0) for v in net.values() if isinstance(v, dict))
            item["net_rx"] = rx
            item["net_tx"] = tx
    return item


# ---------- 日志脱敏 / 事件规范化 / 事件轮询（0.4.0） ----------

LOG_LINE_MAX = 500
LOG_MAX_LINES = 300
DOCKER_EVENT_ACTIONS = ("start", "die", "stop", "restart", "oom", "health_status")
DOCKER_EVENT_FILTERS = {
    "type": ["container"],
    "event": list(DOCKER_EVENT_ACTIONS),
}

_LOG_PATTERNS = [
    # Authorization 头连同认证方案（Bearer / Basic 等）一起掩码
    (re.compile(r"(?i)(authorization\s*[:=]\s*)([A-Za-z]+\s+)?([^\s,;\"']+)"), r"\1\2***"),
    # 键值对：值可带引号，掩码后保留引号
    (re.compile(r"(?i)(password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|auth[_-]?key|"
                r"cookie|session)(\s*[:=]\s*)([\"']?)([^\s,;\"']+)"), r"\1\2\3***"),
    (re.compile(r"(?i)(bearer\s+)[A-Za-z0-9._~+/\-]+=*"), r"\1***"),
    (re.compile(r"(?i)(://[^/\s:@]+:)([^@\s/]+)(@)"), r"\1***\3"),
    (re.compile(r"\b(sk-[A-Za-z0-9_\-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,}|xox[baprs]-[A-Za-z0-9\-]{8,})\b"),
     "***"),
]


def redact_log_line(line):
    """对单行日志做常见凭据脱敏（不记录原始值）。"""
    text = str(line or "")[:LOG_LINE_MAX]
    for pat, repl in _LOG_PATTERNS:
        text = pat.sub(repl, text)
    return text


def decode_log_payload(raw):
    """解码 Docker 日志流：支持 8 字节多路复用头，也兼容 TTY 原始文本。"""
    if raw is None:
        return ""
    if isinstance(raw, str):
        return raw
    data = bytes(raw)
    frames = []
    i = 0
    ok = False
    n = len(data)
    while i + 8 <= n:
        if data[i] not in (0, 1, 2) or data[i + 1:i + 4] != b"\x00\x00\x00":
            break
        size = int.from_bytes(data[i + 4:i + 8], "big")
        if size < 0 or i + 8 + size > n:
            break
        frames.append(data[i + 8:i + 8 + size])
        i += 8 + size
        ok = True
    if ok and i == n:
        return b"".join(frames).decode("utf-8", "replace")
    return data.decode("utf-8", "replace")


def parse_log_lines(raw, max_lines=200, tail=None):
    """解析并脱敏容器日志，返回用于接口的行列表与统计。"""
    try:
        max_lines = max(1, min(LOG_MAX_LINES, int(max_lines)))
    except (TypeError, ValueError):
        max_lines = 200
    text = decode_log_payload(raw)
    lines = [ln for ln in text.replace("\r\n", "\n").replace("\r", "\n").split("\n")]
    while lines and lines[-1] == "":
        lines.pop()
    total = len(lines)
    truncated = total > max_lines or (tail is not None and total >= int(tail))
    if total > max_lines:
        lines = lines[-max_lines:]
    out = []
    masked = 0
    for ln in lines:
        clean = redact_log_line(ln)
        if clean != str(ln)[:LOG_LINE_MAX]:
            masked += 1
        out.append(clean)
    return {"lines": out, "count": len(out), "total": total, "masked": masked,
            "truncated": truncated}


def normalize_docker_event(raw):
    """把 Docker /events 原始对象规范化为 {action, container_id, name, ...}。"""
    if not isinstance(raw, dict):
        return None
    rtype = raw.get("Type") or raw.get("type")
    if rtype and rtype != "container":
        return None
    action_raw = str(raw.get("Action") or raw.get("status") or "").strip()
    if not action_raw:
        return None
    health = None
    if action_raw.startswith("health_status"):
        parts = action_raw.split(":", 1)
        health = parts[1].strip().lower() if len(parts) > 1 else None
        action = "health_status"
    else:
        action = action_raw.lower()
    if action not in DOCKER_EVENT_ACTIONS:
        return None
    actor = raw.get("Actor") if isinstance(raw.get("Actor"), dict) else {}
    attrs = actor.get("Attributes") if isinstance(actor.get("Attributes"), dict) else {}
    cid = str(actor.get("ID") or raw.get("id") or "")
    if not cid:
        return None
    name = str(attrs.get("name") or attrs.get("Name") or cid[:12]).lstrip("/")
    if not name:
        name = cid[:12]
    exit_code = attrs.get("exitCode")
    try:
        exit_code = int(exit_code) if exit_code is not None else None
    except (TypeError, ValueError):
        exit_code = None
    t = raw.get("time")
    try:
        ts = int(t) if t is not None else int(time.time())
    except (TypeError, ValueError):
        ts = int(time.time())
    nano = raw.get("timeNano")
    key = "%s|%s|%s|%s" % (nano if nano is not None else ts, action, health or "", cid)
    return {
        "action": action,
        "health": health,
        "container_id": cid,
        "short_id": cid[:12],
        "name": name[:128],
        "image": str(attrs.get("image") or "")[:160],
        "exit_code": exit_code,
        "time": ts,
        "time_nano": nano,
        "event_key": key,
    }


def summarize_df(data):
    """把 /system/df 响应收敛成占用汇总（不落镜像 / 卷名与路径）。"""
    if not isinstance(data, dict):
        return {"available": False, "error": "容器引擎占用数据格式异常"}
    def _sum(rows, field):
        total = 0
        for row in rows if isinstance(rows, list) else []:
            if not isinstance(row, dict):
                continue
            try:
                total += max(0, int(row.get(field) or 0))
            except (TypeError, ValueError):
                continue
        return total
    images = data.get("Images") if isinstance(data.get("Images"), list) else []
    containers = data.get("Containers") if isinstance(data.get("Containers"), list) else []
    volumes = data.get("Volumes") if isinstance(data.get("Volumes"), list) else []
    build_cache = data.get("BuildCache") if isinstance(data.get("BuildCache"), list) else []
    layers = max(0, int(data.get("LayersSize") or 0)) if str(data.get("LayersSize") or "").lstrip("-").isdigit() else 0
    images_bytes = _sum(images, "Size")
    containers_bytes = _sum(containers, "SizeRw")
    volumes_bytes = 0
    for v in volumes:
        if not isinstance(v, dict):
            continue
        usage = v.get("UsageData")
        if isinstance(usage, dict):
            try:
                volumes_bytes += max(0, int(usage.get("Size") or 0))
            except (TypeError, ValueError):
                pass
    build_bytes = _sum(build_cache, "Size")
    return {
        "available": True,
        "error": None,
        "layers_bytes": layers,
        "images_count": len(images),
        "images_bytes": images_bytes,
        "containers_count": len(containers),
        "containers_bytes": containers_bytes,
        "volumes_count": len(volumes),
        "volumes_bytes": volumes_bytes,
        "build_cache_bytes": build_bytes,
        "total_bytes": layers + containers_bytes + volumes_bytes + build_bytes,
    }


class DockerEventWatcher:
    """每 5 秒用 GET /events?since&until 拉取容器事件；失败静默降级，不阻塞采样。"""

    def __init__(self, client, on_event, enabled=None, interval=5.0):
        self.client = client
        self.on_event = on_event
        self.enabled = enabled or (lambda: True)
        self.interval = interval
        self._stop = threading.Event()
        self._thread = None
        self._lock = threading.Lock()
        self._last_since = None
        self._seen = deque(maxlen=500)
        self._seen_set = set()
        self._err_key = None
        self._err_ts = 0.0
        self._last_poll_at = None
        self._last_event_at = None

    def start(self):
        if self._thread is not None:
            return
        self._thread = threading.Thread(target=self._loop, name="maibo-docker-events",
                                        daemon=True)
        self._thread.start()

    def stop(self):
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=3)

    def _loop(self):
        while not self._stop.is_set():
            if self.enabled():
                try:
                    self.poll_once()
                except Exception as exc:
                    log.warning("容器事件轮询异常：%s", exc)
            else:
                with self._lock:
                    self._last_since = None
            self._stop.wait(self.interval)

    def _remember(self, key):
        if key in self._seen_set:
            return False
        if len(self._seen) >= self._seen.maxlen:
            old = self._seen.popleft()
            self._seen_set.discard(old)
        self._seen.append(key)
        self._seen_set.add(key)
        return True

    def poll_once(self, now=None):
        now_f = float(now if now is not None else time.time())
        now_i = int(now_f)
        with self._lock:
            if self._last_since is None:
                # 首次只从当前时刻开始，不回放历史事件
                self._last_since = now_i
            since = self._last_since
            until = max(since, now_i)
        try:
            raw_events = self.client.events(
                since=since, until=until, filters=DOCKER_EVENT_FILTERS)
        except Exception as exc:
            key = str(exc) or type(exc).__name__
            if key != self._err_key or now_f - self._err_ts >= 60:
                self._err_key = key
                self._err_ts = now_f
                log.debug("容器事件读取失败（静默降级）：%s", key)
            return 0
        self._err_key = None
        with self._lock:
            # 重叠 1 秒避免同秒边界漏事件，重复由 _seen 去重
            self._last_since = max(self._last_since, until - 1)
            self._last_poll_at = now_i
        count = 0
        for raw in raw_events or []:
            ev = normalize_docker_event(raw)
            if not ev:
                continue
            with self._lock:
                if not self._remember(ev["event_key"]):
                    continue
                self._last_event_at = ev["time"] or now_i
            try:
                self.on_event(ev)
            except Exception:
                log.exception("处理容器事件失败：%s", ev.get("action"))
            count += 1
        return count

    def status(self):
        with self._lock:
            return {
                "last_poll_at": self._last_poll_at,
                "last_event_at": self._last_event_at,
                "seen": len(self._seen_set),
            }


class DockerPoller:
    """后台每 5 秒轮询一次容器列表与统计，失败时整体标记不可用。"""

    def __init__(self, client, interval=5.0, enabled=None):
        self.client = client
        self.interval = interval
        self.enabled = enabled or (lambda: True)
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._thread = None
        self._data = self._empty("尚未读取")
        self._sparks = {}   # container id -> deque[(ts, cpu_pct, mem_bytes)]
        self._io_prev = {}  # container id -> (ts, read_bytes, write_bytes)
        self._net_prev = {}  # container id -> (ts, net_rx, net_tx)
        self._first_seen = {}
        self._last_err_key = None
        self._last_err_ts = 0.0

    @staticmethod
    def _empty(error=None):
        return {
            "available": False,
            "error": error,
            "items": [],
            "running": 0,
            "stopped": 0,
            "total": 0,
            "cpu_pct": None,
            "mem_bytes": None,
            "checked_at": None,
        }

    def _note_error(self, prefix, detail, exc=None):
        """同类同消息的失败 60 秒最多记录一条，状态变化时立即记录。"""
        key = "%s|%s" % (prefix, detail)
        now = time.time()
        if key == self._last_err_key and now - self._last_err_ts < 60:
            return
        self._last_err_key = key
        self._last_err_ts = now
        if exc is not None:
            log.warning("%s：%s", prefix, detail, exc_info=exc)
        else:
            log.warning("%s：%s", prefix, detail)

    def _note_recovered(self):
        if self._last_err_key is not None:
            log.info("容器引擎连接已恢复")
        self._last_err_key = None
        self._last_err_ts = 0.0

    def start(self):
        if self._thread is not None:
            return
        self._thread = threading.Thread(target=self._loop, name="maibo-docker", daemon=True)
        self._thread.start()

    def stop(self):
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=3)

    def _loop(self):
        while not self._stop.is_set():
            if self.enabled():
                try:
                    self.poll_once()
                except Exception as exc:
                    self._note_error("容器轮询异常", str(exc) or type(exc).__name__, exc)
            else:
                with self._lock:
                    self._data = self._empty("已在设置中关闭")
                self._sparks.clear()
                self._io_prev.clear()
                self._net_prev.clear()
            self._stop.wait(self.interval)

    def poll_once(self, now=None):
        now = now or time.time()
        try:
            raw = self.client.containers()
            running = [c for c in raw if (c.get("State") or "").lower() == "running"]
            stats_map = {}
            inspect_map = {}
            if raw:
                inspect_fn = getattr(self.client, "inspect", None)
                with ThreadPoolExecutor(max_workers=min(6, max(1, len(raw)))) as pool:
                    futures = {}
                    for c in raw:
                        cid = c.get("Id") or ""
                        if not cid:
                            continue
                        if callable(inspect_fn):
                            futures[("i", cid)] = pool.submit(inspect_fn, cid)
                        if (c.get("State") or "").lower() == "running":
                            futures[("s", cid)] = pool.submit(self.client.stats, cid)
                    for (kind, cid), fut in futures.items():
                        try:
                            val = fut.result(timeout=4)
                        except Exception:
                            val = None
                        if kind == "s":
                            stats_map[cid] = val
                        else:
                            inspect_map[cid] = val
            items = []
            for c in raw:
                cid = c.get("Id") or ""
                it = _container_item(c, stats_map.get(cid))
                it.update(_extract_inspect(inspect_map.get(cid)))
                items.append(it)
            # 用相邻两次累计字节差计算容器读写速率（首次采样为 None，不伪造 0）
            io_next = {}
            for it in items:
                if it["state"] != "running":
                    continue
                rb, wb = it.get("disk_read_bytes"), it.get("disk_write_bytes")
                if rb is None or wb is None:
                    continue
                cid = it["id"]
                prev = self._io_prev.get(cid)
                if prev and now > prev[0]:
                    dt = now - prev[0]
                    it["disk_read_mbps"] = round(max(0, rb - prev[1]) / dt / 1e6, 2)
                    it["disk_write_mbps"] = round(max(0, wb - prev[2]) / dt / 1e6, 2)
                io_next[cid] = (now, rb, wb)
            self._io_prev = io_next
            # 容器网络速率：相邻两次累计字节差（首次采样为 None，不伪造 0）
            net_next = {}
            for it in items:
                if it["state"] != "running":
                    continue
                rx, tx = it.get("net_rx"), it.get("net_tx")
                if rx is None or tx is None:
                    continue
                cid = it["id"]
                prev = self._net_prev.get(cid)
                if prev and now > prev[0]:
                    dt = now - prev[0]
                    it["net_rx_mbps"] = round(max(0, rx - prev[1]) / dt / 1e6, 2)
                    it["net_tx_mbps"] = round(max(0, tx - prev[2]) / dt / 1e6, 2)
                net_next[cid] = (now, rx, tx)
            self._net_prev = net_next
            items.sort(key=lambda x: (
                0 if x["state"] == "running" else 1,
                -(x["cpu_pct"] or 0), x["name"].lower()))
            cpu_vals = [it["cpu_pct"] for it in items
                        if it["state"] == "running" and it["cpu_pct"] is not None]
            mem_vals = [it["mem_bytes"] for it in items
                        if it["state"] == "running" and it["mem_bytes"] is not None]
            data = {
                "available": True,
                "error": None,
                "items": items,
                "running": sum(1 for it in items if it["state"] == "running"),
                "stopped": sum(1 for it in items if it["state"] != "running"),
                "total": len(items),
                "cpu_pct": round(sum(cpu_vals), 1) if cpu_vals else 0.0,
                "mem_bytes": sum(mem_vals) if mem_vals else 0,
                "checked_at": int(now),
            }
            with self._lock:
                self._data = data
                live = set()
                for it in items:
                    if it["state"] != "running":
                        continue
                    cid = it["id"]
                    live.add(cid)
                    dq = self._sparks.setdefault(cid, deque(maxlen=SPARK_SECONDS // 5))
                    dq.append((int(now), it["cpu_pct"], it["mem_bytes"]))
                    while dq and dq[0][0] < now - SPARK_SECONDS:
                        dq.popleft()
                for cid in list(self._sparks.keys()):
                    if cid not in live:
                        self._sparks.pop(cid, None)
            self._note_recovered()
        except DockerError as exc:
            self._note_error("容器引擎请求失败", str(exc))
            self._io_prev.clear()
            self._net_prev.clear()
            with self._lock:
                self._data = self._empty(str(exc))
        except (OSError, socket.error) as exc:
            msg = ("当前账号无权读取容器信息" if isinstance(exc, PermissionError)
                   else "无法连接容器引擎（未检测到或未运行）")
            self._note_error("连接容器引擎失败", "%s（%s）" % (msg, exc))
            self._io_prev.clear()
            self._net_prev.clear()
            with self._lock:
                self._data = self._empty(msg)
        except Exception as exc:
            self._note_error("读取容器信息失败", str(exc) or type(exc).__name__, exc)
            self._io_prev.clear()
            self._net_prev.clear()
            with self._lock:
                self._data = self._empty("容器信息读取失败")

    def snapshot(self):
        with self._lock:
            data = dict(self._data)
            data["items"] = [dict(it) for it in data.get("items", [])]
            return data

    def get_container(self, cid, now=None):
        now = int(now or time.time())
        with self._lock:
            for it in self._data.get("items", []):
                if it["id"] == cid or it["short_id"] == cid or it["name"] == cid:
                    item = dict(it)
                    break
            else:
                return None
            dq = self._sparks.get(item["id"])
            points = list(dq) if dq else []
        return {
            "item": item,
            "spark": resample_spark(points, now, value_index=1),
            "spark_mem": resample_spark(points, now, value_index=2),
            "now": now,
        }
