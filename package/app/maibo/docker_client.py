"""Docker Engine API 客户端（Unix Socket，标准库实现）。

只发送 GET 请求：/version、/containers/json、/containers/{id}/stats。
包用户需要 docker 组权限（config/privilege 的 join-groups）；读不到时整体降级，
前端不显示容器页，不报错。
"""
import http.client
import json
import logging
import socket
import threading
import time
from collections import deque
from concurrent.futures import ThreadPoolExecutor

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
    pass


class _UnixHTTPConnection(http.client.HTTPConnection):
    def __init__(self, socket_path, timeout=3.0):
        super().__init__("localhost", timeout=timeout)
        self.socket_path = socket_path

    def connect(self):
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.settimeout(self.timeout)
        sock.connect(self.socket_path)
        self.sock = sock


class DockerClient:
    def __init__(self, socket_path, timeout=2.5):
        self.socket_path = str(socket_path)
        self.timeout = timeout

    def _get(self, path, timeout=None):
        conn = _UnixHTTPConnection(self.socket_path, timeout=timeout or self.timeout)
        try:
            conn.request("GET", path, headers={"Host": "localhost", "Accept": "application/json"})
            resp = conn.getresponse()
            body = resp.read()
            status = resp.status
        finally:
            conn.close()
        if status >= 400:
            log.debug("容器引擎请求失败：%s -> HTTP %d", path.split("?")[0], status)
            raise DockerError("容器引擎返回错误（HTTP %d）" % status)
        try:
            return json.loads(body.decode("utf-8"))
        except (ValueError, UnicodeDecodeError) as exc:
            log.debug("容器引擎返回无法解析：%s", exc)
            raise DockerError("容器引擎返回的数据无法解析")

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
        return self._get("/containers/%s/json" % container_id, timeout=timeout)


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


def _extract_inspect(data):
    """只提取诊断所需的白名单字段（不落 env / 命令行等敏感内容）。"""
    if not isinstance(data, dict):
        return {}
    state = data.get("State") or {}
    health = state.get("Health") or {}
    hostcfg = data.get("HostConfig") or {}
    rp = hostcfg.get("RestartPolicy") or {}
    out = {
        "restart_count": data.get("RestartCount"),
        "oom_killed": state.get("OOMKilled"),
        "exit_code": state.get("ExitCode"),
        "started_at": state.get("StartedAt"),
        "health": health.get("Status") if isinstance(health, dict) else None,
        "restart_policy": rp.get("Name"),
        "restart_max_retries": rp.get("MaximumRetryCount"),
    }
    for k in ("restart_count", "oom_killed", "exit_code", "started_at",
              "health", "restart_policy", "restart_max_retries"):
        if isinstance(out.get(k), (dict, list)):
            out[k] = None
    return out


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
