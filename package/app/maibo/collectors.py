"""采集内核：/proc、/sys、statfs、/proc/net/*。

所有数据都来自本机系统接口，不调用特权命令，不对 NAS 做任何写操作。
无法读取的字段返回 None（前端显示「—」），不用 0 代替。
"""
import fcntl
import json
import os
import re
import shutil
import socket
import struct
import subprocess
import threading
import time
from pathlib import Path

MIB = 1024 * 1024
GIB = 1024 ** 3
FNOS_APP_NAME = os.environ.get("TRIM_APPNAME") or "com.silasspace.maibo"
FNOS_API_SOCKET = "/var/run/trim_open_gateway_apiscope.socket"
try:
    PAGE_SIZE = os.sysconf("SC_PAGE_SIZE")
except (ValueError, OSError):
    PAGE_SIZE = 4096
try:
    CLK_TCK = os.sysconf("SC_CLK_TCK")
except (ValueError, OSError):
    CLK_TCK = 100


def read_text(path, default=""):
    """读取 UTF-8 文本文件（容错替换）；失败时返回默认值。"""
    try:
        return Path(path).read_text(encoding="utf-8", errors="replace")
    except OSError:
        return default


def read_bytes(path, limit=4096):
    """读取最多 limit 字节的二进制内容；失败时返回空字节串。"""
    try:
        with open(path, "rb") as f:
            return f.read(limit)
    except OSError:
        return b""


def read_lines(path):
    """按行读取文本文件；读取失败时返回空列表。"""
    text = read_text(path)
    return text.splitlines() if text else []


def _decode_chunked(data):
    """解码 HTTP/1.1 chunked 响应体；解析失败返回空串。"""
    out = bytearray()
    try:
        while data:
            line, sep, rest = data.partition(b"\r\n")
            if not sep:
                break
            size_text = line.split(b";", 1)[0].strip()
            size = int(size_text, 16)
            if size <= 0:
                break
            if len(rest) < size:
                break
            out.extend(rest[:size])
            data = rest[size + 2:]
    except (ValueError, IndexError):
        return b""
    return bytes(out)


def _fetch_platform_system_version(timeout=0.7):
    """通过官方后端 API 读取 fnOS 系统版本。

    依据 https://developer.fnnas.com/api/calling 与 /api/platform-config：
    POST /api/v1/trimapp over Unix Socket /var/run/trim_open_gateway_apiscope.socket，
    Authorization: Bearer $TRIM_API_TOKEN，请求 trim.system.getPlatformConfig。
    token 每次从环境变量读取，不落盘、不返回给前端；无法读取返回 None。
    """
    token = os.environ.get("TRIM_API_TOKEN")
    sock_path = os.environ.get("MAIBO_API_SOCKET") or FNOS_API_SOCKET
    if not token or not os.path.exists(sock_path):
        return None
    payload = json.dumps({
        "reqId": str(int(time.time() * 1000)),
        "req": "trim.system.getPlatformConfig",
        "appName": FNOS_APP_NAME,
        "data": {},
    }).encode("utf-8")
    req = (
        b"POST /api/v1/trimapp HTTP/1.1\r\n"
        b"Host: localhost\r\n"
        b"Content-Type: application/json\r\n"
        b"Authorization: Bearer " + token.encode("utf-8", "ignore") + b"\r\n"
        b"Content-Length: " + str(len(payload)).encode("ascii") + b"\r\n"
        b"Connection: close\r\n\r\n" + payload
    )
    sock = None
    try:
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.settimeout(timeout)
        sock.connect(sock_path)
        sock.sendall(req)
        chunks = []
        total = 0
        while total < 65536:
            buf = sock.recv(4096)
            if not buf:
                break
            chunks.append(buf)
            total += len(buf)
    except OSError:
        return None
    finally:
        if sock is not None:
            try:
                sock.close()
            except OSError:
                pass
    raw = b"".join(chunks)
    head, sep, body = raw.partition(b"\r\n\r\n")
    if not sep:
        return None
    status = head.split(b"\r\n", 1)[0]
    if b" 200" not in status:
        return None
    if b"transfer-encoding: chunked" in head.lower():
        body = _decode_chunked(body)
    try:
        data = json.loads(body.decode("utf-8", "replace"))
    except (ValueError, TypeError):
        return None
    if not isinstance(data, dict) or data.get("code") not in (0, "0"):
        return None
    info = data.get("data")
    if not isinstance(info, dict):
        return None
    ver = info.get("systemVersion")
    if isinstance(ver, str) and ver.strip():
        return ver.strip()[:64]
    return None


def _read_fnos_version():
    """读取 fnOS 版本号：优先官方环境变量 TRIM_SYS_VERSION，缺失时回退平台配置 API。"""
    ver = os.environ.get("TRIM_SYS_VERSION")
    if isinstance(ver, str):
        ver = ver.strip().strip('"').strip("'")
        if ver:
            return ver[:64]
    return _fetch_platform_system_version()


def _to_int(value, default=None):
    try:
        return int(value)
    except (TypeError, ValueError):
        try:
            return int(float(value))
        except (TypeError, ValueError):
            return default


def _to_float(value, default=None):
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _clamp(v, lo=0.0, hi=100.0):
    if v is None:
        return None
    return max(lo, min(hi, v))


def _round(v, digits=2):
    return None if v is None else round(v, digits)


def _select_top_cpu(procs, limit=15):
    """进程 CPU 排行：保留有内存占用的进程（空闲时也返回 0% 进程），按 CPU、内存、pid 排序。

    避免「采样完成但所有进程 CPU 为 0」时 top_cpu 为空，被前端误当成仍在采集。
    """
    items = [p for p in procs if (p.get("cpu_pct") or 0) > 0 or (p.get("mem_bytes") or 0) > 0]
    items.sort(key=lambda p: (-(p.get("cpu_pct") or 0), -(p.get("mem_bytes") or 0), p.get("pid") or 0))
    return items[:limit]


# 进程归组：容器 cgroup → systemd 服务单元 → 同名程序（comm）
_CONTAINER_CGROUP_RE = re.compile(
    r"(?:docker[-_/]|libpod[-_/]|crio[-_/]|cri-containerd[-_/]|containerd[-_/]|podman[-_/])"
    r"([0-9a-f]{12,64})(?:\.scope)?")
_LONG_ID_CGROUP_RE = re.compile(r"/([0-9a-f]{64})(?:\.scope)?(?:/|$)")
_UNIT_CGROUP_RE = re.compile(r"/([A-Za-z0-9@._\-]+\.service)(?:/|$)")
_GENERIC_UNITS = ("init.scope",)
_PCI_SLOT_RE = re.compile(r"^[0-9a-fA-F]{4}:[0-9a-fA-F]{2}:[0-9a-fA-F]{2}\.[0-9a-fA-F]$")


def min_pid_of(group, entries):
    """返回进程组内最小 PID；没有匹配进程时返回 0。"""
    pids = [e.get("pid") or 0 for e in entries if e.get("group_key") == group.get("key")]
    return min(pids) if pids else 0


def _rate(cur, prev, dt, scale=MIB):
    """累计计数器差值 → 每秒速率（默认 MB/s）。计数器回绕/重置时返回 0。"""
    if cur is None or prev is None or not dt or dt <= 0:
        return None
    delta = cur - prev
    if delta < 0:
        delta = 0
    return delta / dt / scale


SMART_TTL = 60.0
# 机械硬盘休眠保护：默认只在近期有 I/O 证据时读盘；允许唤醒后也限频到 60 秒
HDD_ACTIVE_WINDOW = 60.0
HDD_TEMP_ACTIVE_TTL = 15.0
HDD_TEMP_WAKE_TTL = 60.0
MD_ACTIONS = ("resync", "recovery", "reshape", "check", "repair")


def _md_level_label(level):
    level = (level or "").lower()
    if re.match(r"^raid\d+$", level):
        return "RAID " + level[4:]
    if level == "linear":
        return "Linear"
    if level == "multipath":
        return "Multipath"
    if not level:
        return "无阵列"
    return level.upper()


def nominal_fault_tolerance(level, raid_disks):
    """按 RAID 级别与磁盘数计算标称容错块数；单盘 RAID 1 [1/1] 容错为 0。"""
    level = (level or "").lower()
    n = raid_disks or 0
    if level == "raid1":
        return max(0, n - 1) if n >= 1 else 0
    if level == "raid5":
        return 1 if n >= 2 else 0
    if level == "raid6":
        return 2 if n >= 3 else 0
    if level == "raid4":
        return 1 if n >= 2 else 0
    if level == "raid10":
        return 1 if n >= 2 else 0
    return 0


def _normalize_md_action(action):
    if not action:
        return None
    a = action.strip().lower()
    if a in ("idle", "none", ""):
        return None
    if a in ("recover", "recovery"):
        return "recovery"
    if a in ("resync", "reshape", "check", "repair"):
        return a
    return None


def _whole_disk_name(name):
    if not name:
        return name
    m = re.match(r"^(nvme\d+n\d+)p\d+$", name)
    if m:
        return m.group(1)
    m = re.match(r"^(mmcblk\d+)p\d+$", name)
    if m:
        return m.group(1)
    m = re.match(r"^([a-z]+)\d+$", name)
    if m:
        return m.group(1)
    return name


def parse_mdstat(text):
    """解析 /proc/mdstat 为 {mdName: {...}}；sysfs 缺失时作为兜底来源。"""
    arrays = {}
    current = None
    for raw in (text or "").splitlines():
        line = raw.rstrip()
        m = re.match(r"^(md[0-9A-Za-z_]+)\s*:\s*(.*)$", line)
        if m:
            name, rest = m.group(1), m.group(2).strip()
            tokens = rest.split()
            state = tokens[0] if tokens else ""
            level = None
            members = []
            for tok in tokens[1:]:
                mm = re.match(r"^(\S+?)\[(\d+)\]((?:\([A-Za-z]\))*)$", tok)
                if mm:
                    flags = re.findall(r"\(([A-Za-z])\)", tok)
                    members.append({"name": mm.group(1), "index": int(mm.group(2)),
                                    "flags": flags})
                    continue
                low = tok.lower()
                if level is None and (re.match(r"^raid\d+$", low) or low in ("linear", "multipath")):
                    level = low
            current = {
                "name": name,
                "state": state,
                "level": level,
                "members": members,
                "raid_disks": None,
                "active_disks": None,
                "blocks": None,
                "flags": [],
                "bitmap": None,
                "sync": {
                    "action": None, "pct": None, "completed": None, "total": None,
                    "speed_kib_s": None, "eta_seconds": None, "pending": False,
                },
            }
            arrays[name] = current
            continue
        if current is None:
            continue
        s = line.strip()
        if not s:
            continue
        if s.startswith("unused devices"):
            current = None
            continue
        mb = re.search(r"(\d+)\s+blocks", s)
        if mb and current["blocks"] is None:
            current["blocks"] = _to_int(mb.group(1))
        ml = re.search(r"\blevel\s+(\d+)", s)
        if ml and not current["level"]:
            current["level"] = "raid" + ml.group(1)
        mst = re.search(r"\[(\d+)/(\d+)\]\s*\[([U_]+)\]", s)
        if mst:
            current["raid_disks"] = int(mst.group(1))
            current["active_disks"] = int(mst.group(2))
        msy = re.search(r"\b(resync|recovery|reshape|check|repair)\s*=\s*([A-Za-z]+|[\d.]+%)", s)
        if msy:
            syn = current["sync"]
            syn["action"] = msy.group(1).lower()
            val = msy.group(2)
            if val.lower() in ("pending", "delayed"):
                syn["pending"] = True
            else:
                try:
                    syn["pct"] = round(max(0.0, min(100.0, float(val.rstrip("%")))), 1)
                except ValueError:
                    pass
            mc = re.search(r"\((\d+)/(\d+)\)", s)
            if mc:
                syn["completed"] = int(mc.group(1))
                syn["total"] = int(mc.group(2))
            mf = re.search(r"finish=([\d.]+)min", s)
            if mf:
                syn["eta_seconds"] = int(float(mf.group(1)) * 60)
            msp = re.search(r"speed=(\d+)K/sec", s)
            if msp:
                syn["speed_kib_s"] = int(msp.group(1))
        if s.startswith("bitmap:"):
            current["bitmap"] = s
    return arrays


def _parse_smartctl_output(stdout, returncode, stderr=""):
    """解析 smartctl -j 输出；失败归类为权限 / 休眠 / 无法打开 / 超时。

    只有拿到实质数据（健康结论、ATA 属性表或 NVMe 健康日志）才算 ok=True；
    空 JSON、全 null 或仅剩消息一律视为未获取。平台权限边界下无法读取 SMART
    一律归类「需要系统权限」，避免与权限说明 / 存储页出现两套说法。
    """
    data = None
    try:
        data = json.loads(stdout) if stdout else None
    except ValueError:
        data = None
    msgs = []
    exit_status = None
    if isinstance(data, dict):
        sc = data.get("smartctl") or {}
        if isinstance(sc, dict):
            es = _to_int(sc.get("exit_status"))
            if es is not None:
                exit_status = es
        for m in sc.get("messages") or []:
            if isinstance(m, dict) and m.get("string"):
                msgs.append(str(m["string"]))
    rc = returncode if returncode is not None else (exit_status if exit_status is not None else 0)
    text = " ".join(msgs + [stderr or ""]).lower()
    power_mode = ""
    if isinstance(data, dict):
        pm = data.get("power_mode")
        if isinstance(pm, str) and pm.strip():
            power_mode = pm.strip().lower()
    if any(k in text for k in ("permission denied", "operation not permitted",
                               "not permitted", "permission", "requires root",
                               "must be root", "access denied", "root privileges",
                               "cap_sys_admin", "cap_sys_rawio")):
        return {"ok": False, "error": "需要系统权限"}
    if power_mode in ("standby", "sleep", "sleeping") or any(k in text for k in (
            "standby", "sleep mode", "sleeping", "low-power",
            "low power", "suspended", "device is in sleep")):
        return {"ok": False, "error": "休眠中（未唤醒）", "asleep": True, "power_state": "sleeping"}
    open_failed = bool(rc & 2) if rc else False
    if open_failed:
        return {"ok": False, "error": "无法打开设备"}
    if not isinstance(data, dict):
        # 退出码非零（SMART / ATA 命令失败等）同样属于「无法读取」：普通应用账号
        # 下内核会拦截 ATA 透传与 NVMe 管理命令，统一按需要系统权限呈现。
        return {"ok": False, "error": "需要系统权限"}
    status = data.get("smart_status")
    healthy = status.get("passed") if isinstance(status, dict) else None
    table = ((data.get("ata_smart_attributes") or {}).get("table") or [])
    if not isinstance(table, list):
        table = []
    table = [x for x in table if isinstance(x, dict)]
    nlog = data.get("nvme_smart_health_information_log") or {}
    if not isinstance(nlog, dict):
        nlog = {}
    # 实质数据：健康结论 / ATA 属性表 / NVMe 健康日志任一存在
    has_substance = (healthy is not None) or bool(table) or bool(nlog)
    if not has_substance:
        if any(k in text for k in (
                "failed to open", "unable to open", "cannot open", "open device",
                "no such device", "device not found", "read device identity failed")):
            return {"ok": False, "error": "无法打开设备"}
        return {"ok": False, "error": "需要系统权限"}
    temp_c = None
    t = data.get("temperature")
    if isinstance(t, dict) and t.get("current") is not None:
        temp_c = _to_float(t.get("current"))
    if temp_c is None and nlog.get("temperature") is not None:
        temp_c = _to_float(nlog.get("temperature"))
    power_on = None
    pot = data.get("power_on_time")
    if isinstance(pot, dict) and pot.get("hours") is not None:
        power_on = _to_int(pot.get("hours"))
    elif nlog.get("power_on_hours") is not None:
        power_on = _to_int(nlog.get("power_on_hours"))
    life_pct = None
    if nlog.get("percentage_used") is not None:
        pu = _to_float(nlog.get("percentage_used"))
        if pu is not None:
            life_pct = round(max(0.0, 100.0 - pu), 1)
    reallocated = pending = crc = None
    offline_uncorrectable = reported_uncorrectable = None
    for attr in table:
        aid = _to_int(attr.get("id"))
        raw = attr.get("raw")
        raw_val = None
        if isinstance(raw, dict):
            raw_val = _to_int(raw.get("value"))
        elif raw is not None:
            raw_val = _to_int(raw)
        if aid == 5:
            reallocated = raw_val
        elif aid == 187:
            reported_uncorrectable = raw_val
        elif aid == 197:
            pending = raw_val
        elif aid == 198:
            offline_uncorrectable = raw_val
        elif aid == 199:
            crc = raw_val
    media_errors = _to_int(nlog.get("media_errors"))
    crit_warn = _to_int(nlog.get("critical_warning"))
    available_spare = _to_int(nlog.get("available_spare"))
    available_spare_threshold = _to_int(nlog.get("available_spare_threshold"))
    unsafe_shutdowns = _to_int(nlog.get("unsafe_shutdowns"))
    power_cycles = _to_int(nlog.get("power_cycles"))

    def _nvme_data_bytes(units):
        u = _to_int(units)
        if u is None:
            return None
        # NVMe 规范：1 个 data unit = 1000 × 512 字节
        return u * 1000 * 512

    host_read_bytes = _nvme_data_bytes(nlog.get("data_units_read"))
    host_write_bytes = _nvme_data_bytes(nlog.get("data_units_written"))
    return {
        "ok": True, "healthy": healthy, "temp_c": _round(temp_c, 1),
        "asleep": False, "power_state": "active",
        "power_on_hours": power_on, "life_pct": life_pct,
        "reallocated": reallocated, "pending": pending, "crc_errors": crc,
        "offline_uncorrectable": offline_uncorrectable,
        "reported_uncorrectable": reported_uncorrectable,
        "media_errors": media_errors, "critical_warning": crit_warn,
        "available_spare": available_spare,
        "available_spare_threshold": available_spare_threshold,
        "unsafe_shutdowns": unsafe_shutdowns, "power_cycles": power_cycles,
        "host_read_bytes": host_read_bytes, "host_write_bytes": host_write_bytes,
    }


PCI_VENDORS = {
    "0x1002": "AMD", "0x1022": "AMD", "0x10de": "NVIDIA", "0x8086": "Intel",
    "0x13b5": "ARM", "0x5143": "Qualcomm", "0x1ed5": "摩尔线程",
    "0x1e60": "摩尔线程", "0x1d17": "兆芯", "0x1010": "Imagination",
}
GPU_VIRTUAL_VENDORS = {
    "0x1a03", "0x102b", "0x1234", "0x1b36", "0x15ad", "0x80ee",
    "0x1414", "0x1af4", "0x1b21",
}
GPU_VIRTUAL_DRIVERS = {
    "vkms", "vgem", "simpledrm", "qxl", "bochs", "bochs-drm", "cirrus",
    "ast", "mgag200", "hyperv_drm", "vmwgfx", "virtio_gpu", "vboxvideo",
    "udl", "gm12u320",
}
NPU_EXCLUDE_DRIVERS = (
    "qat", "dlb", "iaa", "idxd", "dsa", "cxl", "vfio", "uacce", "hisi",
    "dax", "pci_endpoint",
)
NPU_DRIVER_NAMES = (
    ("intel_vpu", "Intel NPU"),
    ("ivpu", "Intel NPU"),
    ("amdxdna", "AMD Ryzen AI NPU"),
    ("rknpu", "Rockchip NPU"),
    ("ethosu", "Arm Ethos-U NPU"),
    ("hailo", "Hailo NPU"),
)


def _glob_paths(base, pattern):
    try:
        return sorted(Path(base).glob(pattern))
    except OSError:
        return []


def _read_uevent(base):
    info = {}
    for line in read_lines(Path(base) / "uevent"):
        if "=" in line:
            k, v = line.split("=", 1)
            info[k.strip()] = v.strip()
    return info


def _device_driver(dev, uevent):
    name = (uevent.get("DRIVER") or "").strip()
    if name:
        return name
    try:
        link = os.readlink(str(Path(dev) / "driver"))
        return os.path.basename(link.rstrip("/"))
    except OSError:
        return ""


def _norm_hex_id(value):
    v = (value or "").strip().lower()
    if not v:
        return ""
    if v.startswith("0x"):
        v = v[2:]
    try:
        return "0x%04x" % int(v, 16)
    except ValueError:
        return ""


def _pci_ids(dev, uevent):
    vendor = _norm_hex_id(read_text(Path(dev) / "vendor"))
    device = _norm_hex_id(read_text(Path(dev) / "device"))
    pci_id = (uevent.get("PCI_ID") or "").strip()
    if pci_id and ":" in pci_id:
        v, d = pci_id.split(":", 1)
        vendor = vendor or _norm_hex_id(v)
        device = device or _norm_hex_id(d)
    full = "%s:%s" % (vendor[2:], device[2:]) if vendor and device else ""
    return vendor, device, full


def _pci_class(dev, uevent):
    cls = (uevent.get("PCI_CLASS") or "").strip().lower()
    if not cls:
        cls = read_text(Path(dev) / "class").strip().lower()
    if not cls:
        return ""
    try:
        val = int(cls, 16)
    except ValueError:
        return ""
    return "0x%06x" % val


def _read_ram(dev, total_name, used_name):
    total = _to_int(read_text(Path(dev) / total_name).strip())
    used = _to_int(read_text(Path(dev) / used_name).strip())
    if total is not None and total <= 0:
        total = None
    if used is not None and used < 0:
        used = None
    if total is not None and used is not None and used > total:
        used = total
    if total is None and used is None:
        return None
    free = max(0, total - used) if (total is not None and used is not None) else None
    return {"total": total, "used": used, "free": free}


def _accel_summary(kind, items, now):
    busy_vals = [it["busy"] for it in items if it.get("busy") is not None]
    temp_vals = [it["temp_c"] for it in items if it.get("temp_c") is not None]
    freq_vals = [it["freq_mhz"] for it in items if it.get("freq_mhz") is not None]
    fmax_vals = [it["freq_max_mhz"] for it in items if it.get("freq_max_mhz") is not None]
    ram_total = None
    ram_used = None
    for it in items:
        r = it.get("ram") or {}
        if r.get("total") is not None:
            ram_total = (ram_total or 0) + r["total"]
        if r.get("used") is not None:
            ram_used = (ram_used or 0) + r["used"]
    ram = None
    if ram_total is not None or ram_used is not None:
        free = max(0, ram_total - ram_used) if (ram_total is not None and ram_used is not None) else None
        ram = {"total": ram_total, "used": ram_used, "free": free}
    available = len(items) > 0
    if not available:
        reason = "未检测到 GPU 设备" if kind == "gpu" else "未检测到 NPU 设备"
    else:
        reason = ""
    return {
        "available": available,
        "reason": reason,
        "count": len(items),
        "items": items,
        "busy": round(sum(busy_vals) / len(busy_vals), 1) if busy_vals else None,
        "busy_max": max(busy_vals) if busy_vals else None,
        "temp_c": max(temp_vals) if temp_vals else None,
        "ram": ram,
        "freq_mhz": max(freq_vals) if freq_vals else None,
        "freq_max_mhz": max(fmax_vals) if fmax_vals else None,
        "busy_supported": any(it.get("busy_metric") is not None for it in items),
        "source": "系统设备信息",
        "checked_at": int(now),
    }


_OTHER_SENSOR_PREFIXES = (
    ("wifi", ("mt7921", "mt7922", "mt7925", "mt76")),
    ("wired", ("r8169", "r8125", "igc", "igb", "e1000")),
    ("mem", ("spd5118",)),
)


def _other_sensor_class(*names):
    """把其它类温度传感器的内核驱动名映射为中文类别（不改存储主键 label）。"""
    for raw in names:
        low = str(raw or "").lower()
        for cls, prefixes in _OTHER_SENSOR_PREFIXES:
            if low.startswith(prefixes):
                return cls
    return "other"


class CoreCollector:
    """本机指标采集器：CPU、内存、网络、存储、传感器与进程数据。"""
    def __init__(self, paths):
        self.paths = paths
        self.proc = paths.proc
        self.sys = paths.sys
        self.etc = paths.etc
        self._static = None
        self._prev_cpu = None
        self._prev_net_ts = None
        self._prev_net = {}
        self._prev_disk_ts = None
        self._prev_disk = {}
        self._prev_proc = {}
        self._prev_proc_ts = None
        self._proc_cache = []
        self._proc_cache_ts = 0
        self._proc_total = 0
        self._proc_mem_total = 0
        self._proc_group_cache = {"ts": 0, "hints": {}}
        self._cpu_gov = {}
        self._cpu_gov_ts = 0.0
        self._cpu_topo = None
        self._cpu_topo_n = 0
        self._disks_meta = None
        self._last_static_load = 0
        self._volstat_loaded = False
        self._volstat_override = None
        self._sync_seen = {}
        self._prev_sync = {}
        self._smart_lock = threading.Lock()
        self._smart_state = {
            "available": False, "reason": "正在探测", "disks": {},
            "checked_at": None, "pending": False,
        }
        self._smart_thread = None
        self._smart_last_start = 0.0
        self._hdd_stats_prev = {}
        self._hdd_active_at = {}
        self._hdd_power = {}
        self._hdd_temp_cache = {}
        self._prev_gpu_idle = {}
        self._prev_npu_busy = {}
        self._fnos_version = None
        self._fnos_version_at = 0.0

    # ---------- 主机与静态信息 ----------

    def _load_static(self):
        if self._static is not None:
            return self._static
        info = {
            "hostname": read_text(self.proc / "sys/kernel/hostname").strip() or socket.gethostname(),
            "kernel": read_text(self.proc / "version").strip(),
            "os_name": "",
            "fnos_version": None,
            "cpu_model": "CPU",
            "cores": 0,
            "threads": 0,
            "mem_total": 0,
            "arch": os.uname().machine if hasattr(os, "uname") else "",
        }
        for line in read_lines(self.etc / "os-release"):
            if line.startswith("PRETTY_NAME="):
                info["os_name"] = line.split("=", 1)[1].strip().strip('"').strip("'")
                break
        if not info["os_name"]:
            info["os_name"] = "飞牛 fnOS"

        model = ""
        logical = 0
        pairs = set()
        pkg = None
        core = None
        for line in read_lines(self.proc / "cpuinfo"):
            if ":" not in line:
                continue
            k, v = line.split(":", 1)
            k = k.strip().lower()
            v = v.strip()
            if k == "model name" and not model:
                model = v
            elif k == "processor":
                logical += 1
            elif k in ("physical id", "core id"):
                if k == "physical id":
                    pkg = v
                else:
                    core = v
                    if pkg is not None:
                        pairs.add((pkg, core))
                    else:
                        pairs.add(core)
        if model:
            # 去掉 (R)(TM) 之类冗长商标，界面保持紧凑
            info["cpu_model"] = re.sub(r"\s*\((R|TM|tm)\)", "", model).strip()
        else:
            info["cpu_model"] = "CPU"
        hw_cores = len(pairs) if pairs else 0
        info["threads"] = logical
        info["cores"] = hw_cores or logical

        # 内存总量从 /proc/meminfo 读，避免依赖静态加载顺序
        meminfo = self._read_meminfo()
        info["mem_total"] = meminfo.get("MemTotal", 0)
        self._static = info
        return info

    def _refresh_host_dynamic(self):
        info = dict(self._load_static())
        up_lines = read_lines(self.proc / "uptime")
        uptime = _to_float(up_lines[0].split()[0]) if up_lines else None
        if uptime is None:
            try:
                uptime = time.clock_gettime(time.CLOCK_BOOTTIME)
            except (AttributeError, OSError):
                uptime = None
        now = time.time()
        # fnOS 版本号：官方环境变量 TRIM_SYS_VERSION 优先，缺失时用平台配置 API；无法读取保持 None，前端回退 os-release
        if self._fnos_version is None and (self._fnos_version_at == 0.0 or now - self._fnos_version_at >= 300):
            self._fnos_version_at = now
            self._fnos_version = _read_fnos_version()
        info["fnos_version"] = self._fnos_version
        info["uptime"] = int(uptime) if uptime is not None else None
        info["boot_time"] = int(now - uptime) if uptime is not None else None
        return info

    # ---------- CPU ----------

    def _read_cpu_stats(self):
        stats = {}
        for line in read_lines(self.proc / "stat"):
            if not line.startswith("cpu"):
                continue
            parts = line.split()
            if len(parts) < 5:
                continue
            nums = []
            for x in parts[1:]:
                try:
                    nums.append(int(x))
                except ValueError:
                    nums.append(0)
            while len(nums) < 8:
                nums.append(0)
            stats[parts[0]] = {
                "total": sum(nums[:8]),
                "idle": nums[3] + nums[4],
                "user": nums[0] + nums[1],
                "system": nums[2] + nums[5] + nums[6] + nums[7],
                "iowait": nums[4],
            }
        return stats

    def _read_core_freqs(self, n):
        """每核当前频率（MHz）：sysfs scaling_cur_freq → /proc/cpuinfo cpu MHz 兜底。"""
        out = {}
        for i in range(max(0, n)):
            raw = read_text(self.sys / ("devices/system/cpu/cpu%d/cpufreq/scaling_cur_freq" % i)).strip()
            khz = _to_float(raw)
            if khz:
                out[i] = round(khz / 1000.0, 0)
        if len(out) < n:
            idx = 0
            for line in read_lines(self.proc / "cpuinfo"):
                low = line.lower()
                if low.startswith("processor"):
                    idx = _to_int(line.split(":", 1)[1], idx) if ":" in line else idx
                elif low.startswith("cpu mhz") and idx not in out:
                    mhz = _to_float(line.split(":", 1)[1].strip())
                    if mhz:
                        out[idx] = round(mhz, 0)
        return out

    def _read_cpu_governors(self, n):
        """每核调频策略；60 秒内复用缓存，无法读取返回空（不报错）。"""
        now = time.time()
        if now - self._cpu_gov_ts > 60:
            govs = {}
            for i in range(max(0, n)):
                g = read_text(self.sys / ("devices/system/cpu/cpu%d/cpufreq/scaling_governor" % i)).strip()
                if g:
                    govs[i] = g[:24]
            self._cpu_gov = govs
            self._cpu_gov_ts = now
        return self._cpu_gov

    def _parse_cpu_list(self, raw):
        """解析 sysfs CPU 列表（如 0,8 或 0-3）。"""
        out = set()
        for part in (raw or "").strip().split(","):
            part = part.strip()
            if not part:
                continue
            if "-" in part:
                a, _, b = part.partition("-")
                lo, hi = _to_int(a), _to_int(b)
                if lo is not None and hi is not None and lo <= hi and hi - lo <= 4096:
                    out.update(range(lo, hi + 1))
            else:
                v = _to_int(part)
                if v is not None:
                    out.add(v)
        return sorted(out)

    def _cpuinfo_core_map(self):
        """逻辑核 → (physical id, core id) 兜底映射。"""
        mapping = {}
        cur = None
        pkg = None
        core = None
        for line in read_lines(self.proc / "cpuinfo"):
            if not line.strip():
                cur = None
                pkg = None
                core = None
                continue
            if ":" not in line:
                continue
            k, v = line.split(":", 1)
            k = k.strip().lower()
            v = v.strip()
            if k == "processor":
                cur = _to_int(v)
                pkg = None
                core = None
            elif k == "physical id":
                pkg = v
            elif k == "core id":
                core = v
                if cur is not None:
                    mapping[cur] = (pkg, core)
        return mapping

    def _read_cpu_topology(self, n):
        """每核物理核配对 / 同核线程 / 核心类型；只读 sysfs，失败降级为不标注。"""
        if self._cpu_topo is not None and self._cpu_topo_n == n:
            return self._cpu_topo
        n = max(0, n)
        cpuinfo_map = self._cpuinfo_core_map()
        raw = {}
        caps = {}
        for i in range(n):
            base = self.sys / ("devices/system/cpu/cpu%d" % i)
            sibs = self._parse_cpu_list(read_text(base / "topology/thread_siblings_list"))
            core_raw = read_text(base / "topology/core_id").strip()
            pkg_raw = read_text(base / "topology/physical_package_id").strip()
            key = None
            if core_raw:
                key = (pkg_raw or "0", core_raw)
            elif i in cpuinfo_map and cpuinfo_map[i][1]:
                pkg_fb, core_fb = cpuinfo_map[i]
                key = (pkg_fb or pkg_raw or "0", core_fb)
            elif sibs:
                key = ("sib", str(min(sibs)))
            cap_raw = read_text(base / "cpu_capacity").strip() or read_text(
                base / "topology/cpu_capacity").strip()
            cap = _to_float(cap_raw)
            if cap is not None and cap > 0:
                caps[i] = cap
            raw[i] = {"key": key, "siblings": sibs}
        group_of = {}
        topo = {}
        for i in range(n):
            key = raw[i]["key"]
            if key is not None:
                if key not in group_of:
                    group_of[key] = len(group_of)
                pc = group_of[key]
            else:
                pc = None
            topo[i] = {"physical_core": pc, "siblings": list(raw[i]["siblings"]),
                       "core_type": None}
        if group_of:
            members = {}
            for i in range(n):
                pc = topo[i]["physical_core"]
                if pc is not None:
                    members.setdefault(pc, []).append(i)
            for i in range(n):
                pc = topo[i]["physical_core"]
                if pc is not None and not topo[i]["siblings"]:
                    topo[i]["siblings"] = sorted(members.get(pc, []))
        if len(caps) >= 2:
            group_cap = {}
            for i, cap in caps.items():
                pc = topo[i]["physical_core"]
                key = pc if pc is not None else ("cpu", i)
                if key not in group_cap or cap > group_cap[key]:
                    group_cap[key] = cap
            vals = list(group_cap.values())
            hi, lo = max(vals), min(vals)
            if hi > lo:
                for i in range(n):
                    pc = topo[i]["physical_core"]
                    key = pc if pc is not None else ("cpu", i)
                    if key in group_cap:
                        topo[i]["core_type"] = "performance" if group_cap[key] >= hi else "efficiency"
        self._cpu_topo = topo
        self._cpu_topo_n = n
        return topo

    def _sample_cpu(self, host):
        cur = self._read_cpu_stats()
        prev = self._prev_cpu
        self._prev_cpu = cur
        pct = user = system = iowait = None
        cores = []
        if prev and "cpu" in cur and "cpu" in prev:
            c = cur["cpu"]
            p = prev["cpu"]
            dt = c["total"] - p["total"]
            if dt > 0:
                busy = dt - (c["idle"] - p["idle"])
                pct = _clamp(busy / dt * 100)
                user = _clamp((c["user"] - p["user"]) / dt * 100)
                system = _clamp((c["system"] - p["system"]) / dt * 100)
                iowait = _clamp((c["iowait"] - p["iowait"]) / dt * 100)
            core_keys = sorted(
                (k for k in cur if k.startswith("cpu") and k != "cpu" and k[3:].isdigit()),
                key=lambda k: int(k[3:]))
            # 每核频率 / 调频器：优先 sysfs cpufreq，无法读取退回 /proc/cpuinfo 的 cpu MHz
            core_freqs = self._read_core_freqs(len(core_keys))
            govs = self._read_cpu_governors(len(core_keys))
            topo = self._read_cpu_topology(len(core_keys))
            for k in core_keys:
                cid = int(k[3:])
                t = topo.get(cid) or {}
                item = {"id": cid, "pct": None,
                        "freq_mhz": core_freqs.get(cid), "governor": govs.get(cid),
                        "physical_core": t.get("physical_core"),
                        "siblings": t.get("siblings") or [],
                        "core_type": t.get("core_type")}
                if k in prev:
                    cd = cur[k]["total"] - prev[k]["total"]
                    if cd > 0:
                        cp = (cd - (cur[k]["idle"] - prev[k]["idle"])) / cd * 100
                        item["pct"] = _round(_clamp(cp), 1)
                cores.append(item)
        load = [0.0, 0.0, 0.0]
        parts = (read_lines(self.proc / "loadavg") or [""])[0].split()
        for i in range(min(3, len(parts))):
            load[i] = _to_float(parts[i], 0.0)
        freq = None
        f = _to_float(read_text(self.sys / "devices/system/cpu/cpu0/cpufreq/scaling_cur_freq").strip())
        if f:
            freq = round(f / 1000.0, 0)
        else:
            for line in read_lines(self.proc / "cpuinfo"):
                if line.lower().startswith("cpu mhz"):
                    freq = round(_to_float(line.split(":", 1)[1].strip(), 0.0), 0)
                    break
        if not freq and cores:
            vals = [c["freq_mhz"] for c in cores if c.get("freq_mhz")]
            if vals:
                freq = round(sum(vals) / len(vals), 0)
        return {
            "pct": _round(pct, 1),
            "user": _round(user, 1),
            "system": _round(system, 1),
            "iowait": _round(iowait, 1),
            "cores": cores,
            "load": load,
            "freq_mhz": freq,
            "logical": host.get("threads", 0),
        }

    # ---------- 内存 ----------

    def _read_meminfo(self):
        data = {}
        for line in read_lines(self.proc / "meminfo"):
            if ":" not in line:
                continue
            k, v = line.split(":", 1)
            parts = v.strip().split()
            if not parts:
                continue
            val = _to_int(parts[0], 0)
            if len(parts) > 1 and parts[1].lower() == "kb":
                val *= 1024
            data[k.strip()] = val
        return data

    def _sample_memory(self):
        m = self._read_meminfo()
        total = m.get("MemTotal", 0)
        free = m.get("MemFree", 0)
        buffers = m.get("Buffers", 0)
        cached = m.get("Cached", 0)
        sreclaim = m.get("SReclaimable", 0)
        sunreclaim = m.get("SUnreclaim", 0)
        shmem = m.get("Shmem", 0)
        available = m.get("MemAvailable")
        if available is None:
            available = free + buffers + cached
        available = max(0, min(total, available))
        used = max(0, total - available)
        swap_total = m.get("SwapTotal", 0)
        swap_free = m.get("SwapFree", 0)
        swap_used = max(0, swap_total - swap_free)
        slab = sunreclaim
        app = max(0, used - shmem - slab)
        reclaimable = min(available, buffers + cached + sreclaim)
        idle_avail = max(0, available - reclaimable)
        pct = (used / total * 100) if total else None

        psi_text = read_text(self.proc / "pressure/memory")
        psi_available = False
        psi_some10 = None
        for line in psi_text.splitlines():
            if line.startswith("some"):
                for token in line.split()[1:]:
                    if token.startswith("avg10="):
                        psi_some10 = _to_float(token.split("=", 1)[1])
                        psi_available = psi_some10 is not None
        if psi_some10 is not None:
            psi_status = "正常" if psi_some10 < 10 else ("略紧" if psi_some10 < 30 else "紧张")
        else:
            avail_pct = (available / total * 100) if total else 100
            psi_status = "正常" if avail_pct >= 20 else ("略紧" if avail_pct >= 10 else "紧张")

        return {
            "total": total,
            "used": used,
            "available": available,
            "free": free,
            "buffers": buffers,
            "cached": cached + sreclaim,
            "shared": shmem,
            "slab": slab,
            "swap_total": swap_total,
            "swap_used": swap_used,
            "pct": _round(pct, 1),
            "parts": {
                "app": app,
                "shared": shmem,
                "slab": slab,
                "cache": reclaimable,
                "idle": idle_avail,
            },
            "psi": {
                "source": "系统压力数据" if psi_available else "按可用内存估算",
                "available": psi_available,
                "some10": psi_some10,
                "status": psi_status,
            },
        }

    # ---------- 进程 ----------

    def _sample_processes(self, now):
        if self._proc_cache and now - self._proc_cache_ts < 2:
            return self._proc_cache, self._proc_total
        dt = now - self._prev_proc_ts if self._prev_proc_ts else 0
        # 进程 CPU 按「单核 100%」口径可超过 100%，上限为逻辑核数 × 100%
        cores = int(self._load_static().get("threads") or 0) or (os.cpu_count() or 0)
        max_cpu = max(100.0, float(cores) * 100.0)
        new_prev = {}
        entries = []
        total = 0
        try:
            names = os.listdir(self.proc)
        except OSError:
            names = []
        for name in names:
            if not name.isdigit():
                continue
            total += 1
            pid = int(name)
            data = read_text(self.proc / name / "stat")
            if not data:
                continue
            lp = data.find("(")
            rp = data.rfind(")")
            if lp == -1 or rp == -1:
                continue
            comm = data[lp + 1:rp]
            rest = data[rp + 2:].split()
            if len(rest) < 22:
                continue
            ppid = _to_int(rest[1], 0)
            utime = _to_int(rest[11], 0)
            stime = _to_int(rest[12], 0)
            threads = _to_int(rest[17], 0)
            starttime = _to_int(rest[19], 0)
            rss_pages = _to_int(rest[21], 0)
            state = rest[0]
            try:
                uid = os.stat(str(self.proc / name)).st_uid
            except OSError:
                uid = None
            ticks = utime + stime
            prev = self._prev_proc.get(pid)
            cpu = None
            if prev and prev[1] == starttime and dt > 0:
                cpu = _clamp((ticks - prev[0]) / CLK_TCK / dt * 100, 0.0, max_cpu)
            else:
                cpu = 0.0
            new_prev[pid] = (ticks, starttime)
            entries.append({
                "pid": pid,
                "ppid": ppid,
                "uid": uid,
                "name": comm,
                "cpu_pct": _round(cpu, 1),
                "mem_bytes": max(0, rss_pages) * PAGE_SIZE,
                "threads": threads,
                "state": state,
                "started_at": None,
            })
        self._prev_proc = new_prev
        self._prev_proc_ts = now
        host_boot = None
        if entries:
            # 运行时长：启动时间戳 = 开机时间 + starttime/CLK_TCK
            uptime_vals = read_lines(self.proc / "uptime")
            uptime = _to_float(uptime_vals[0].split()[0], None) if uptime_vals else None
            if uptime is not None:
                host_boot = now - uptime
        if host_boot is not None:
            for e in entries:
                pid = e["pid"]
                st = new_prev.get(pid, (0, 0))[1]
                e["started_at"] = int(host_boot + st / CLK_TCK)
        self._proc_cache = entries
        self._proc_cache_ts = now
        self._proc_total = max(total, len(entries))
        self._proc_mem_total = sum(e["mem_bytes"] for e in entries)
        return entries, self._proc_total

    @staticmethod
    def _group_hint(cgroup_text):
        """从 /proc/<pid>/cgroup 推归组提示：容器 → systemd 服务 → None（由调用方退回程序名）。"""
        unit = None
        cid = None
        for line in (cgroup_text or "").splitlines():
            parts = line.split(":", 2)
            path = parts[-1] if len(parts) >= 3 else line
            if not path:
                continue
            if not cid:
                m = _CONTAINER_CGROUP_RE.search(path)
                if m:
                    cid = m.group(1)[:64]
                else:
                    m2 = _LONG_ID_CGROUP_RE.search(path)
                    if m2:
                        cid = m2.group(1)
            for um in _UNIT_CGROUP_RE.finditer(path):
                name = um.group(1)
                if name.startswith("user@") or name in _GENERIC_UNITS:
                    continue
                unit = name
        if cid:
            return ("container", "container:" + cid[:12], "容器 " + cid[:12], cid[:12])
        if unit:
            label = unit[:-8] if unit.endswith(".service") else unit
            return ("service", "unit:" + unit, label, unit)
        return None

    def _proc_group_hints(self, entries):
        ts = self._proc_cache_ts
        cache = self._proc_group_cache
        if cache.get("ts") != ts:
            hints = {}
            for e in entries:
                pid = e.get("pid")
                if pid == 2 or e.get("ppid") == 2:
                    # Linux 内核线程：kthreadd（PID 2）及其 direct children，不读 cgroup
                    hints[pid] = ("kernel", "kernel:kernel", "内核线程", "kernel")
                    continue
                txt = read_text(self.proc / str(pid) / "cgroup") if pid is not None else ""
                hints[pid] = self._group_hint(txt)
            cache = {"ts": ts, "hints": hints}
            self._proc_group_cache = cache
        return cache

    def processes_list(self, sort="cpu"):
        """全部进程（按需接口）：附带归组键与组汇总，不进入 1 秒采样快照。"""
        entries = [dict(e) for e in (self._proc_cache or [])]
        cache = self._proc_group_hints(entries)
        hints = cache.get("hints") or {}
        groups = {}
        for e in entries:
            pid = e.get("pid")
            hint = hints.get(pid)
            if hint:
                kind, key, label, ref = hint
            else:
                name = e.get("name") or "未知"
                kind, key, label, ref = "app", "proc:" + name, name, name
            e["group_key"] = key
            e["group_kind"] = kind
            e["group_label"] = label
            g = groups.get(key)
            if not g:
                g = {"key": key, "kind": kind, "label": label, "ref": ref,
                     "cpu_pct": 0.0, "mem_bytes": 0, "threads": 0, "count": 0,
                     "_cpu_none": True}
                groups[key] = g
            if e.get("cpu_pct") is not None:
                g["cpu_pct"] += float(e["cpu_pct"])
                g["_cpu_none"] = False
            g["mem_bytes"] += int(e.get("mem_bytes") or 0)
            g["threads"] += int(e.get("threads") or 0)
            g["count"] += 1
        glist = []
        for g in groups.values():
            if g.pop("_cpu_none", False):
                g["cpu_pct"] = None
            else:
                g["cpu_pct"] = _round(g["cpu_pct"], 1)
            glist.append(g)
        sort = sort if sort in ("cpu", "mem", "pid", "name") else "cpu"
        if sort == "cpu":
            glist.sort(key=lambda g: (-(g.get("cpu_pct") or 0), -(g.get("mem_bytes") or 0),
                                      g.get("label") or ""))
            entries.sort(key=lambda e: (-(e.get("cpu_pct") or 0), -(e.get("mem_bytes") or 0),
                                        e.get("pid") or 0))
        elif sort == "mem":
            glist.sort(key=lambda g: (-(g.get("mem_bytes") or 0), -(g.get("cpu_pct") or 0),
                                      g.get("label") or ""))
            entries.sort(key=lambda e: (-(e.get("mem_bytes") or 0), -(e.get("cpu_pct") or 0),
                                        e.get("pid") or 0))
        elif sort == "name":
            glist.sort(key=lambda g: ((g.get("label") or "").lower(), g.get("key") or ""))
            entries.sort(key=lambda e: ((e.get("name") or "").lower(), e.get("pid") or 0))
        else:
            glist.sort(key=lambda g: (min_pid_of(g, entries), g.get("label") or ""))
            entries.sort(key=lambda e: e.get("pid") or 0)
        return {
            "ts": int(self._proc_cache_ts or time.time()),
            "total": int(self._proc_total or len(entries)),
            "shown": len(entries),
            "sort": sort,
            "items": entries,
            "groups": glist,
        }

    def process_detail(self, pid):
        """抽屉详情：按需读取单个进程的 cmdline / 状态 / 内存。"""
        p = self.proc / str(pid)
        if not p.is_dir():
            return None
        data = read_text(p / "stat")
        if not data or "(" not in data or ")" not in data:
            return None
        comm = data[data.find("(") + 1:data.rfind(")")]
        status = {}
        for line in read_lines(p / "status"):
            if ":" in line:
                k, v = line.split(":", 1)
                status[k.strip()] = v.strip()
        raw_cmd = read_bytes(p / "cmdline", 1024).replace(b"\x00", b" ").decode("utf-8", "replace").strip()
        rss_kb = _to_int(status.get("VmRSS", "0 kB").split()[0], 0)
        ppid = _to_int(status.get("PPid"), 0)
        uid = status.get("Uid", "").split()[0] if status.get("Uid") else None
        cached = next((e for e in self._proc_cache if e["pid"] == pid), None)
        parent_name = ""
        if ppid and ppid != pid:
            parent_name = read_text(self.proc / str(ppid) / "comm").strip()
            if not parent_name:
                pe = next((e for e in self._proc_cache if e["pid"] == ppid), None)
                parent_name = (pe.get("name") or "") if pe else ""
        kids = [{"pid": e["pid"], "name": e.get("name") or "",
                 "cpu_pct": e.get("cpu_pct"), "mem_bytes": e.get("mem_bytes")}
                for e in self._proc_cache if e.get("ppid") == pid]
        kids.sort(key=lambda k: (-(k.get("cpu_pct") or 0), -(k.get("mem_bytes") or 0),
                                 k.get("pid") or 0))
        if pid == 2 or ppid == 2:
            hint = ("kernel", "kernel:kernel", "内核线程", "kernel")
        else:
            hint = self._group_hint(read_text(p / "cgroup"))
        if hint:
            gkind, gkey, glabel, _ref = hint
        else:
            gkind, gkey, glabel = "app", "proc:" + comm, comm
        result = {
            "pid": pid,
            "name": comm,
            "cmdline": raw_cmd,
            "threads": _to_int(status.get("Threads"), 0),
            "mem_bytes": rss_kb * 1024,
            "ppid": ppid,
            "parent_name": parent_name,
            "children": kids[:20],
            "children_count": len(kids),
            "group_kind": gkind,
            "group_key": gkey,
            "group_label": glabel,
            "uid": _to_int(uid),
            "state": status.get("State", ""),
            "cpu_pct": cached.get("cpu_pct") if cached else None,
            "started_at": cached.get("started_at") if cached else None,
        }
        return result

    # ---------- 传感器 ----------

    def _scan_sensors(self, wake_hdd=False, now=None):
        now = now if now is not None else time.time()
        self._refresh_hdd_activity(now)
        meta = self._load_disks_meta()
        items = []
        fans = []
        disk_temps = {}
        seen_hwmon = set()
        seen_disk_sensors = set()
        other_meta = {}
        hwmon_root = self.sys / "class" / "hwmon"
        try:
            hwmons = sorted(os.listdir(hwmon_root))
        except OSError:
            hwmons = []
        for hw in hwmons:
            base = hwmon_root / hw
            name = read_text(base / "name").strip() or hw
            name_l = name.lower()
            real = ""
            try:
                real = os.path.realpath(base / "device")
            except OSError:
                real = ""
            disk = self._disk_from_path(real) or self._disk_from_path(os.path.realpath(base))
            if any(x in name_l for x in ("k10temp", "coretemp", "zenpower", "cpu_thermal")):
                kind = "cpu"
            elif "nvme" in name_l:
                kind = "nvme"
            elif "drivetemp" in name_l:
                kind = "disk"
            elif any(x in name_l for x in ("amdgpu", "i915", "xe", "radeon", "nouveau", "nvidia",
                                           "intel_vpu", "amdxdna")):
                kind = "gpu"
            elif any(x in name_l for x in ("nct", "it87", "f71", "w83", "asus", "gigabyte",
                                           "ec_sensors")):
                # 真正的 Super I/O / EC 主板温感芯片才归为主板
                kind = "board"
            elif "acpitz" in name_l or "thermal" in name_l:
                # ACPI 温区 / 通用热区没有稳定的硬件语义（此前被标成「系统」「主板 N」），不展示
                kind = "hidden"
            else:
                kind = "other"
            # 温度输入
            try:
                files = [] if kind == "hidden" else sorted(
                    f for f in os.listdir(base) if re.match(r"^temp\d+_input$", f))
            except OSError:
                files = []
            disk_best = {}
            disk_skip = {}
            disk_mode = "read"
            if kind == "disk":
                disk_key = disk or hw
                hdd = bool(disk and (meta.get(disk) or {}).get("rotational"))
                if hdd:
                    st = self._hdd_current_state(disk, meta, now)
                    if wake_hdd:
                        cached = self._hdd_temp_cache.get(disk)
                        if cached and cached[0] is not None and (now - cached[1]) < HDD_TEMP_WAKE_TTL:
                            disk_mode = "cache"
                        else:
                            disk_mode = "read"
                    elif st == "sleeping":
                        disk_mode = "skip_sleep"
                    elif st == "active":
                        cached = self._hdd_temp_cache.get(disk)
                        if cached and cached[0] is not None and (now - cached[1]) < HDD_TEMP_ACTIVE_TTL:
                            disk_mode = "cache"
                        else:
                            disk_mode = "read"
                    else:
                        disk_mode = "skip_unknown"
                if disk_mode == "cache" and files:
                    cached = self._hdd_temp_cache.get(disk)
                    if cached and cached[0] is not None:
                        disk_best[disk_key] = (0, "0", cached[0], disk)
                elif disk_mode in ("skip_sleep", "skip_unknown") and files:
                    num = "0"
                    mnum = re.match(r"^temp(\d+)_input$", files[0])
                    if mnum:
                        num = mnum.group(1)
                    disk_skip[disk_key] = {
                        "num": num, "disk": disk,
                        "state": "sleeping" if disk_mode == "skip_sleep" else "unknown",
                    }
            for idx, fname in enumerate(files):
                if kind == "disk" and disk_mode in ("cache", "skip_sleep", "skip_unknown"):
                    continue
                val = _to_float(read_text(base / fname).strip())
                if val is None:
                    continue
                temp_c = round(val / 1000.0, 1)
                if temp_c <= -50 or temp_c >= 200:
                    continue
                num = fname[len("temp"):-len("_input")]
                raw_label = read_text(base / f"temp{num}_label").strip()
                if kind in ("nvme", "disk"):
                    # 每块硬盘只保留 1 条主盘温：NVMe 优先 Composite，其余辅助通道不进入盘温清单
                    key = disk or hw
                    priority = 0 if kind == "disk" else (
                        0 if raw_label.lower() == "composite" else 1)
                    prev = disk_best.get(key)
                    if prev is None or (priority, num) < (prev[0], prev[1]):
                        disk_best[key] = (priority, num, temp_c, disk)
                    continue
                if kind == "cpu":
                    if raw_label in ("Tctl", "Tdie"):
                        label = "CPU 封装"
                    elif raw_label.upper().startswith("TCCD"):
                        label = "CCD " + raw_label[4:]
                    elif raw_label:
                        label = raw_label
                    elif idx == 0:
                        label = "CPU 封装"
                    else:
                        label = "核心 %d" % idx
                elif kind == "gpu":
                    low = raw_label.lower()
                    if low in ("", "edge"):
                        label = "GPU 温度" if idx == 0 else "GPU 温度 %d" % (idx + 1)
                    elif low == "junction":
                        label = "GPU 热点"
                    elif low in ("mem", "vram"):
                        label = "GPU 显存"
                    else:
                        label = "GPU " + raw_label
                elif kind == "board":
                    if idx == 0 or not raw_label or raw_label.upper() == "SYSTIN":
                        label = "主板"
                    else:
                        label = "主板 · " + raw_label
                else:
                    label = raw_label or "%s %d" % (name, idx + 1)
                sid = "%s:t%s" % (hw, num)
                if kind == "other":
                    other_meta[sid] = (_other_sensor_class(name, raw_label),
                                       self._iface_for_hwmon(real))
                items.append({"id": sid, "label": label, "display_label": label,
                              "kind": kind, "temp_c": temp_c, "disk": disk,
                              "source": name})
            if kind in ("nvme", "disk"):
                for key in sorted(disk_best):
                    _, num, temp_c, dname = disk_best[key]
                    if dname and (kind, dname) in seen_disk_sensors:
                        continue
                    if kind == "nvme":
                        label = "NVMe" if not dname else "NVMe · " + dname
                    else:
                        label = "硬盘 · " + dname if dname else "硬盘"
                    sid = "%s:t%s" % (hw, num)
                    items.append({"id": sid, "label": label, "display_label": label,
                                  "kind": kind, "temp_c": temp_c, "disk": dname,
                                  "source": name})
                    if dname:
                        seen_disk_sensors.add((kind, dname))
                        disk_temps.setdefault(dname, temp_c)
                        if kind == "disk":
                            self._hdd_temp_cache[dname] = (temp_c, now)
                for key in sorted(disk_skip):
                    info = disk_skip[key]
                    dname = info["disk"]
                    if dname and (kind, dname) in seen_disk_sensors:
                        continue
                    label = "硬盘 · " + dname if dname else "硬盘"
                    sid = "%s:t%s" % (hw, info["num"])
                    asleep = info["state"] == "sleeping"
                    items.append({"id": sid, "label": label, "display_label": label,
                                  "kind": kind, "temp_c": None, "disk": dname,
                                  "source": name, "power_state": info["state"],
                                  "asleep": asleep, "temp_skipped": True})
                    if dname:
                        seen_disk_sensors.add((kind, dname))
            # 风扇输入
            try:
                ffiles = sorted(f for f in os.listdir(base) if re.match(r"^fan\d+_input$", f))
            except OSError:
                ffiles = []
            for fname in ffiles:
                rpm = _to_int(read_text(base / fname).strip())
                if rpm is not None and rpm > 0:
                    num = fname[len("fan"):-len("_input")]
                    raw_label = read_text(base / f"fan{num}_label").strip()
                    label = raw_label or ("风扇" if len(ffiles) == 1 else "风扇 " + num)
                    fans.append({"id": "%s:f%s" % (hw, num), "label": label, "rpm": rpm})
            seen_hwmon.add(hw)

        # thermal_zone 兜底（没有 hwmon CPU 温度时）
        has_cpu = any(it["kind"] == "cpu" for it in items)
        if not has_cpu:
            tz_root = self.sys / "class" / "thermal"
            try:
                zones = sorted(os.listdir(tz_root))
            except OSError:
                zones = []
            for zone in zones:
                if not zone.startswith("thermal_zone"):
                    continue
                base = tz_root / zone
                typ = read_text(base / "type").strip()
                val = _to_float(read_text(base / "temp").strip())
                if val is None:
                    continue
                temp_c = round(val / 1000.0, 1)
                if temp_c <= -50 or temp_c >= 200:
                    continue
                low = (typ or zone).lower()
                if "cpu" in low or "x86_pkg" in low or "soc" in low:
                    kind = "cpu"
                    label = "CPU 封装"
                elif "nvme" in low:
                    if any(it["kind"] == "nvme" for it in items):
                        continue
                    kind = "nvme"
                    label = "NVMe"
                elif "acpi" in low:
                    # ACPI 热区语义模糊，不作为传感器项展示
                    continue
                else:
                    kind = "other"
                    label = typ or zone
                    other_meta[zone] = (_other_sensor_class(typ, zone), "")
                items.append({"id": zone, "label": label, "display_label": label,
                              "kind": kind, "temp_c": temp_c, "disk": None,
                              "source": "thermal"})

        # 其它类传感器展示名：无线网卡 / 有线网卡 / 内存条 / 其它温度传感器 N
        other_groups = {"wifi": [], "wired": [], "mem": [], "other": []}
        for it in items:
            if it.get("kind") != "other":
                continue
            cls, ifname = other_meta.get(it.get("id"), ("other", ""))
            other_groups.setdefault(cls, []).append((it, ifname))
        other_base = {"wifi": "无线网卡", "wired": "有线网卡", "mem": "内存条", "other": "其它温度传感器"}
        for cls, entries in other_groups.items():
            base = other_base.get(cls, "其它温度传感器")
            use_num = len(entries) > 1
            idx = 0
            for it, ifname in entries:
                idx += 1
                if cls == "wired" and ifname:
                    disp = base + " " + ifname
                elif cls == "other":
                    disp = "%s %d" % (base, idx)
                elif use_num:
                    disp = "%s %d" % (base, idx)
                else:
                    disp = base
                it["display_label"] = disp

        order = {"cpu": 0, "core": 1, "nvme": 2, "disk": 3, "gpu": 4, "board": 5, "other": 6}
        items.sort(key=lambda it: (order.get(it["kind"], 9), it["label"]))
        cpu_items = [it for it in items if it["kind"] in ("cpu",)]
        core_items = [it for it in items if it["kind"] == "core"]
        cpu_package = None
        if cpu_items:
            pkg = next((it for it in cpu_items if "封装" in it["label"]), cpu_items[0])
            cpu_package = pkg["temp_c"]
        elif core_items:
            cpu_package = max(it["temp_c"] for it in core_items)
        cpu_vals = [it["temp_c"] for it in items if it["kind"] in ("cpu", "core")]
        disk_vals = list(disk_temps.values()) + [it["temp_c"] for it in items
                                                 if it["kind"] in ("nvme", "disk")
                                                 and not it["disk"] and it.get("temp_c") is not None]
        return {
            "items": items,
            "fans": fans,
            "cpu_package": cpu_package,
            "cpu_max": max(cpu_vals) if cpu_vals else None,
            "disk_max": max(disk_vals) if disk_vals else None,
            "fan_max": max((f["rpm"] for f in fans), default=None),
            "count": len(items),
            "_disk_temps": disk_temps,
        }

    def _iface_for_hwmon(self, real):
        """按 hwmon device 的 realpath 匹配 /sys/class/net 网卡名（匹配失败返回空串）。"""
        if not real:
            return ""
        net_root = self.sys / "class" / "net"
        try:
            names = sorted(os.listdir(net_root))
        except OSError:
            return ""
        target = str(real).rstrip("/")
        for nm in names:
            link = net_root / nm / "device"
            try:
                if not link.exists():
                    continue
                r = os.path.realpath(link).rstrip("/")
            except OSError:
                continue
            if not r:
                continue
            if r == target or target.startswith(r + "/") or r.startswith(target + "/"):
                return nm
        return ""

    def _disk_from_path(self, real):
        if not real:
            return None
        m = re.search(r"/(nvme\d+n\d+)(?:/|$)", real)
        if m:
            return m.group(1)
        m = re.search(r"/(nvme\d+)(?:/|$)", real)
        if m:
            for cand in (m.group(1) + "n1", m.group(1)):
                if (self.sys / "block" / cand).exists():
                    return cand
        m = re.search(r"/block/([a-zA-Z0-9]+)(?:/|$)", real)
        if m and (self.sys / "block" / m.group(1)).exists():
            return m.group(1)
        m = re.search(r"/(sd[a-z]+|mmcblk\d+|vd[a-z]+)(?:/|$)", real)
        if m:
            return m.group(1)
        # drivetemp 等 hwmon 的 device 路径通常不含 sdX；
        # 若该设备目录是某个块设备的祖先（.../0:0:0:0 → .../0:0:0:0/block/sda），据此归属
        try:
            prefix = real.rstrip("/") + "/"
            for cand in sorted(os.listdir(self.sys / "block")):
                if not re.match(r"^(sd[a-z]+|nvme\d+n\d+|mmcblk\d+|vd[a-z]+|hd[a-z]+)$", cand):
                    continue
                try:
                    breal = os.path.realpath(str(self.sys / "block" / cand))
                except OSError:
                    continue
                if breal.startswith(prefix):
                    return cand
        except OSError:
            pass
        return None

    # ---------- 存储 ----------

    def _udev_value(self, base, keys):
        dev = read_text(base / "dev").strip()
        if not dev or not re.match(r"^\d+:\d+$", dev):
            return None
        path = self.paths.run / "udev" / "data" / ("b" + dev)
        found = {}
        for line in read_lines(path):
            if line.startswith("E:"):
                k, _, v = line[2:].partition("=")
                if k in keys and k not in found and v.strip():
                    found[k] = v.strip()
        # 按调用方给的 key 优先级返回，而不是按 udev 文件里的行序
        for k in keys:
            if k in found:
                return found[k]
        return None

    def _pcie_link(self, base):
        candidates = [base / "device", base]
        try:
            real = Path(os.path.realpath(str(base)))
            candidates.append(real)
            candidates.append(real / "device")
        except OSError:
            pass
        for start in candidates:
            p = start
            for _ in range(8):
                spd = read_text(p / "current_link_speed").strip()
                if spd:
                    width = read_text(p / "current_link_width").strip()
                    gen = None
                    m = re.search(r"([\d.]+)\s*GT/s", spd)
                    if m:
                        speed = _to_float(m.group(1))
                        gen = {2.5: "1.0", 5.0: "2.0", 8.0: "3.0", 16.0: "4.0",
                               32.0: "5.0", 64.0: "6.0"}.get(speed)
                    if gen and width.isdigit():
                        return "PCIe %s x%s" % (gen, width)
                    return spd + ((" x" + width) if width else "")
                if p == p.parent:
                    break
                p = p.parent
        return None

    def _sata_link(self, base):
        starts = [base, base / "device"]
        try:
            real = Path(os.path.realpath(str(base)))
            starts.append(real)
            starts.append(real / "device")
        except OSError:
            pass
        for start in starts:
            p = start
            for _ in range(10):
                try:
                    entries = sorted(os.listdir(str(p)))
                except OSError:
                    entries = []
                for entry in entries:
                    if entry.startswith("link"):
                        spd = read_text(p / entry / "sata_spd").strip()
                        if spd:
                            return "SATA " + spd
                spd_direct = read_text(p / "sata_spd").strip()
                if spd_direct:
                    return "SATA " + spd_direct
                if p == p.parent:
                    break
                p = p.parent
        # 真机内核可能把 sata_spd 放在 /sys/class/ata_link/linkN 下，按路径里的 ataN 匹配
        try:
            real = os.path.realpath(str(base))
        except OSError:
            real = ""
        atas = set(re.findall(r"/(ata\d+)(?:/|$)", real + "/"))
        try:
            link_root = self.sys / "class" / "ata_link"
            names = sorted(os.listdir(str(link_root)))
        except OSError:
            names = []
        for name in names:
            lp = link_root / name
            try:
                lreal = os.path.realpath(str(lp))
            except OSError:
                lreal = ""
            if atas and lreal and not any(("/%s/" % a) in (lreal + "/") for a in atas):
                continue
            spd = read_text(lp / "sata_spd").strip()
            if spd:
                return "SATA " + spd
        return None

    def _disk_link(self, base, name):
        if "nvme" in name.lower():
            return self._pcie_link(base)
        # SATA / HDD 不应把上游 PCIe 控制器速率当成硬盘链路
        return self._sata_link(base)

    def _load_disks_meta(self):
        if self._disks_meta is not None:
            return self._disks_meta
        meta = {}
        block_root = self.sys / "block"
        try:
            names = sorted(os.listdir(block_root))
        except OSError:
            names = []
        for name in names:
            if not re.match(r"^(sd[a-z]+|nvme\d+n\d+|mmcblk\d+|vd[a-z]+|hd[a-z]+)$", name):
                continue
            base = block_root / name
            size_sectors = _to_int(read_text(base / "size").strip())
            model = (read_text(base / "device/model").strip()
                     or read_text(base / "device/name").strip()
                     or self._udev_value(base, ("ID_MODEL", "ID_MODEL_ENC")) or name)
            rot = read_text(base / "queue/rotational").strip()
            if "nvme" in name:
                dtype = "NVMe SSD"
            elif rot == "0":
                dtype = "SSD"
            elif rot == "1":
                dtype = "HDD"
            else:
                dtype = "磁盘"
            serial = (read_text(base / "device/serial").strip()
                      or self._udev_value(base, ("ID_SERIAL_SHORT", "ID_SERIAL"))
                      or read_text(base / "device/wwid").strip()
                      or None)
            firmware = (read_text(base / "device/firmware_rev").strip()
                        or read_text(base / "device/rev").strip()
                        or read_text(base / "device/firmware").strip()
                        or self._udev_value(base, ("ID_REVISION", "ID_FW_VERSION")) or None)
            meta[name] = {
                "name": name,
                "device": "/dev/" + name,
                "model": model[:48],
                "size_bytes": (size_sectors or 0) * 512,
                "type": dtype,
                "rotational": rot == "1",
                "serial": serial[:64] if serial else None,
                "firmware": firmware[:48] if firmware else None,
                "link": self._disk_link(base, name),
            }
        self._disks_meta = meta
        return meta

    def _read_diskstats(self):
        stats = {}
        for line in read_lines(self.proc / "diskstats"):
            parts = line.split()
            if len(parts) < 14:
                continue
            name = parts[2]
            sec_r = _to_int(parts[5], 0)
            sec_w = _to_int(parts[9], 0)
            # 第 13 列 io_ticks（毫秒）：设备有 IO 进行中的墙钟时间，用于繁忙度
            io_ticks = _to_int(parts[12], 0) if len(parts) > 12 else 0
            stats[name] = (sec_r * 512, sec_w * 512, io_ticks)
        return stats

    def _refresh_hdd_activity(self, now):
        """用 /proc/diskstats 的计数器变化标记近期活跃的机械盘（不读盘、不触发 I/O）。"""
        meta = self._load_disks_meta()
        cur = self._read_diskstats()
        for name, info in meta.items():
            if not info.get("rotational"):
                continue
            c = cur.get(name)
            prev = self._hdd_stats_prev.get(name)
            if c and prev and len(c) >= 3 and len(prev) >= 3:
                if c[0] != prev[0] or c[1] != prev[1] or c[2] != prev[2]:
                    self._hdd_active_at[name] = now
                    if self._hdd_power.get(name) != "active":
                        self._hdd_power[name] = "active"
            self._hdd_stats_prev[name] = c

    def _sysfs_disk_power(self, name):
        """只读 sysfs 电源信号：仅把明确的 suspended / standby 判为休眠，不猜测。"""
        base = self.sys / "block" / name
        vals = []
        for p in (base / "device" / "power" / "runtime_status",
                  base / "device" / "state",
                  base / "power" / "runtime_status"):
            try:
                if not p.exists():
                    continue
                v = read_text(p).strip().lower()
            except OSError:
                continue
            if v:
                vals.append(v)
        awake = False
        for v in vals:
            if any(k in v for k in ("suspend", "standby", "sleep")):
                return "sleeping"
            if v in ("active", "running", "resuming"):
                awake = True
        return "awake" if awake else "unknown"

    def _hdd_current_state(self, name, meta, now):
        """返回机械盘电源状态：sleeping（明确休眠）/ active（近期 I/O）/ unknown。"""
        info = meta.get(name) or {}
        if not info.get("rotational"):
            return "active"
        prev = self._hdd_power.get(name)
        if prev == "sleeping_sysfs":
            sysp = self._sysfs_disk_power(name)
            if sysp == "sleeping":
                return "sleeping"
            if sysp == "awake":
                self._hdd_power.pop(name, None)
            else:
                return "sleeping"
        elif str(prev or "").startswith("sleeping"):
            return "sleeping"
        else:
            if self._sysfs_disk_power(name) == "sleeping":
                self._hdd_power[name] = "sleeping_sysfs"
                return "sleeping"
        last = self._hdd_active_at.get(name)
        if last is not None and (now - last) <= HDD_ACTIVE_WINDOW:
            return "active"
        return "unknown"

    def _parse_mounts(self):
        result = []
        for line in read_lines(self.proc / "mounts"):
            parts = line.split()
            if len(parts) < 3:
                continue
            spec, mount, fstype = parts[0], parts[1], parts[2]
            opts = parts[3] if len(parts) > 3 else ""
            mount = mount.replace("\\040", " ")
            if mount == "/" or re.match(r"^/vol\d+$", mount):
                if mount == "/" or fstype not in ("squashfs", "tmpfs", "devtmpfs", "overlay"):
                    result.append({"spec": spec, "mount": mount, "fstype": fstype,
                                   "readonly": "ro" in opts.split(",")})
        return result

    def _resolve_volume_chain(self, spec, disk_names):
        dev = spec
        if dev.startswith("/dev/"):
            dev = dev[len("/dev/"):]
        if "/" in dev:
            try:
                dev = os.path.basename(os.path.realpath(spec))
            except OSError:
                dev = dev.rsplit("/", 1)[-1]
        arrays = set()
        disks = set()
        seen = set()

        def walk(name):
            if not name or name in seen:
                return
            seen.add(name)
            if re.match(r"^md[0-9A-Za-z_]+$", name):
                arrays.add(name)
            p = self.sys / "class" / "block" / name
            slaves = p / "slaves"
            if slaves.is_dir():
                try:
                    children = os.listdir(slaves)
                except OSError:
                    children = []
                if children:
                    for c in children:
                        walk(c)
                    return
            if name in disk_names:
                disks.add(name)
                return
            parent = _whole_disk_name(name)
            if parent and parent != name and parent in disk_names:
                disks.add(parent)

        walk(dev)
        return sorted(arrays), sorted(disks)

    def _parse_md_arrays(self, now):
        parsed = parse_mdstat(read_text(self.proc / "mdstat"))
        block_root = self.sys / "block"
        try:
            sys_names = sorted(n for n in os.listdir(str(block_root))
                               if re.match(r"^md[0-9A-Za-z_]+$", n))
        except OSError:
            sys_names = []
        names = sorted(set(parsed.keys()) | set(sys_names))
        arrays = []
        for name in names:
            pm = parsed.get(name) or {}
            base = block_root / name
            md_dir = base / "md"
            sys_level = read_text(md_dir / "level").strip().lower()
            level = (sys_level or pm.get("level") or "").lower()
            sys_rd = _to_int(read_text(md_dir / "raid_disks").strip())
            deg_txt = read_text(md_dir / "degraded").strip()
            sys_deg = None
            if deg_txt and deg_txt.lower() != "none":
                sys_deg = _to_int(deg_txt)
            sys_state = read_text(md_dir / "array_state").strip().lower()
            sys_action = _normalize_md_action(read_text(md_dir / "sync_action").strip())
            mismatch = _to_int(read_text(md_dir / "mismatch_cnt").strip())
            sync_completed_text = read_text(md_dir / "sync_completed").strip()

            p_members = pm.get("members") or []
            sys_members = {}
            try:
                dev_dirs = sorted(d for d in os.listdir(str(md_dir)) if d.startswith("dev-"))
            except OSError:
                dev_dirs = []
            for entry in dev_dirs:
                devname = entry[4:]
                st_raw = read_text(md_dir / entry / "state").strip()
                st_parts = [x.strip() for x in st_raw.split(",") if x.strip()]
                errs = _to_int(read_text(md_dir / entry / "errors").strip())
                slot_txt = read_text(md_dir / entry / "slot").strip()
                slot = _to_int(slot_txt) if slot_txt and slot_txt.lower() != "none" else None
                sys_members[devname] = {
                    "name": devname,
                    "state": st_raw or None,
                    "errors": errs,
                    "slot": slot,
                    "faulty": "faulty" in st_parts,
                    "spare": ("spare" in st_parts or "replacement" in st_parts),
                    "flags": st_parts,
                }
            member_map = dict(sys_members)
            ordered = []
            for pmm in p_members:
                n = pmm["name"]
                if n in ordered:
                    continue
                ordered.append(n)
                item = member_map.get(n)
                if item is None:
                    item = {
                        "name": n, "state": None, "errors": None, "slot": pmm.get("index"),
                        "faulty": False, "spare": False, "flags": [],
                    }
                if item.get("slot") is None:
                    item["slot"] = pmm.get("index")
                pflags = set(pmm.get("flags") or [])
                if "F" in pflags:
                    item["faulty"] = True
                if "S" in pflags:
                    item["spare"] = True
                if not item.get("state"):
                    item["state"] = "faulty" if item["faulty"] else ("spare" if item["spare"] else "in_sync")
                member_map[n] = item
            for n in sorted(sys_members.keys()):
                if n not in ordered:
                    ordered.append(n)
            members = []
            for n in ordered:
                item = member_map[n]
                members.append({
                    "name": n,
                    "disk": _whole_disk_name(n),
                    "slot": item.get("slot"),
                    "state": item.get("state"),
                    "errors": item.get("errors"),
                    "faulty": bool(item.get("faulty")),
                    "spare": bool(item.get("spare")),
                })
            members.sort(key=lambda m: (m["slot"] is None, m["slot"] if m["slot"] is not None else 0, m["name"]))

            parsed_rd = pm.get("raid_disks")
            parsed_active = pm.get("active_disks")
            raid_disks = sys_rd if sys_rd else parsed_rd
            if not raid_disks:
                raid_disks = len(members) or None
            faulty_members = [m for m in members if m["faulty"]]
            spare_count = sum(1 for m in members if m["spare"] and not m["faulty"])
            if sys_deg is not None:
                degraded_count = max(0, sys_deg)
            elif parsed_active is not None and raid_disks:
                degraded_count = max(0, raid_disks - parsed_active)
            else:
                degraded_count = len(faulty_members)
            if sys_deg is not None and raid_disks:
                active_disks = max(0, raid_disks - degraded_count)
            elif parsed_active is not None:
                active_disks = parsed_active
            else:
                active_disks = max(0, len(members) - len(faulty_members) - spare_count)
            if raid_disks is None:
                raid_disks = active_disks + degraded_count
            degraded = bool(degraded_count > 0 or faulty_members)
            if not degraded and raid_disks and active_disks < raid_disks and level not in ("linear", "multipath"):
                degraded = True
                degraded_count = max(degraded_count, raid_disks - active_disks)

            p_sync = pm.get("sync") or {}
            md_action = _normalize_md_action(p_sync.get("action"))
            action = sys_action or md_action
            sys_completed = None
            sys_total = None
            sys_pct = None
            mc = re.match(r"^\s*(\d+)\s*/\s*(\d+)\s*$", sync_completed_text)
            if mc:
                sys_completed = int(mc.group(1))
                sys_total = int(mc.group(2))
                if sys_total > 0:
                    sys_pct = round(max(0.0, min(100.0, sys_completed * 100.0 / sys_total)), 1)
            pct = None
            if action:
                if sys_pct is not None:
                    pct = sys_pct
                elif p_sync.get("pct") is not None:
                    pct = p_sync.get("pct")
            speed_kib_s = p_sync.get("speed_kib_s")
            speed_mbps = round(speed_kib_s / 1024.0, 1) if speed_kib_s else None
            eta_seconds = p_sync.get("eta_seconds")
            if action and eta_seconds is None and speed_kib_s and p_sync.get("completed") is not None \
                    and p_sync.get("total") and md_action == action:
                remaining = max(0, p_sync["total"] - p_sync["completed"])
                eta_seconds = int(remaining / speed_kib_s)
            if action and speed_mbps is None and sys_completed is not None and sys_total:
                prev = self._prev_sync.get(name)
                if prev and prev[0] and prev[3] == action and now > prev[0] and sys_completed >= prev[1]:
                    dt = now - prev[0]
                    delta = sys_completed - prev[1]
                    if dt > 0 and delta > 0:
                        speed_mbps = round(delta * 512 / dt / MIB, 1)
                        remaining = max(0, sys_total - sys_completed)
                        eta_seconds = int(remaining / (delta / dt))
            if action and sys_completed is not None:
                self._prev_sync[name] = (now, sys_completed, sys_total, action)
            else:
                self._prev_sync.pop(name, None)
            seen = self._sync_seen.get(name)
            if action:
                if not seen or seen.get("action") != action:
                    seen = {"action": action, "started": now}
                    self._sync_seen[name] = seen
                elapsed_seconds = max(0, int(now - seen.get("started", now)))
            else:
                self._sync_seen.pop(name, None)
                elapsed_seconds = None
            state_norm = "active"
            raw_state = sys_state or pm.get("state") or ""
            if raw_state in ("inactive", "clear", "suspended"):
                state_norm = "offline"
            elif raw_state == "readonly":
                state_norm = "readonly"
            elif raw_state in ("active", "clean", "read-write", "write-pending", "active-idle"):
                state_norm = "active"
            elif raw_state:
                state_norm = raw_state
            flags = []
            if degraded:
                flags.append("degraded")
            if state_norm == "offline":
                flags.append("offline")
            if state_norm == "readonly":
                flags.append("readonly")
            nominal = nominal_fault_tolerance(level, raid_disks)
            single_disk = (level == "raid1" and (raid_disks or 0) <= 1)
            remaining_ft = 0 if single_disk else max(0, nominal - degraded_count)
            arrays.append({
                "name": name,
                "level": level,
                "level_label": _md_level_label(level),
                # 单成员阵列（fnOS 把独立硬盘挂成单盘 mdadm）在界面上按「单盘」呈现，
                # 不暴露 RAID 字样与内核阵列名
                "raid_label": "单盘" if single_disk else _md_level_label(level),
                "member_count": len(members),
                "raid_disks": raid_disks,
                "active_disks": active_disks,
                "degraded": degraded,
                "degraded_count": degraded_count,
                "state": state_norm,
                "array_state": sys_state or pm.get("state") or None,
                "flags": flags,
                "mismatch_cnt": mismatch,
                "fault_tolerance": nominal,
                "remaining_fault_tolerance": remaining_ft,
                "single_disk": single_disk,
                "missing": max(0, (raid_disks or 0) - active_disks),
                "members": members,
                "sync": {
                    "action": action,
                    "active": bool(action),
                    "pct": pct if action else None,
                    "speed_mbps": speed_mbps if action else None,
                    "speed_kib_s": speed_kib_s if action else None,
                    "eta_seconds": eta_seconds if action else None,
                    "elapsed_seconds": elapsed_seconds if action else None,
                    "completed": sys_completed if sys_completed is not None else p_sync.get("completed"),
                    "total": sys_total if sys_total is not None else p_sync.get("total"),
                    "pending": bool(p_sync.get("pending")) if action else False,
                },
                "volumes": [],
            })
        return arrays

    def _find_smartctl(self):
        path = shutil.which("smartctl")
        if path:
            return path
        for cand in ("/usr/sbin/smartctl", "/sbin/smartctl", "/usr/bin/smartctl",
                     "/usr/local/sbin/smartctl", "/usr/local/bin/smartctl"):
            if os.path.isfile(cand) and os.access(cand, os.X_OK):
                return cand
        return None

    def _probe_smart_sync(self, disk_names, wake_hdd=False):
        exe = self._find_smartctl()
        if not exe:
            return {"available": False, "reason": "系统未提供硬盘健康读取能力", "disks": {}}
        disks = {}
        reasons = {}
        for name in disk_names:
            if not wake_hdd and str(self._hdd_power.get(name) or "").startswith("sleeping"):
                disks[name] = {"ok": False, "error": "休眠中（未唤醒）", "asleep": True,
                               "power_state": "sleeping", "skipped": True}
                reasons["休眠中（未唤醒）"] = reasons.get("休眠中（未唤醒）", 0) + 1
                continue
            dev = "/dev/" + name
            cmd = [exe, "-j", "-n", "standby", "-H", "-A", "-i", dev]
            if wake_hdd:
                cmd = [exe, "-j", "-H", "-A", "-i", dev]
            try:
                proc = subprocess.run(
                    cmd,
                    stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                    timeout=4.0, universal_newlines=True)
            except FileNotFoundError:
                return {"available": False, "reason": "系统未提供硬盘健康读取能力", "disks": {}}
            except subprocess.TimeoutExpired:
                disks[name] = {"ok": False, "error": "读取超时"}
                reasons["读取超时"] = reasons.get("读取超时", 0) + 1
                continue
            except OSError:
                disks[name] = {"ok": False, "error": "无法读取硬盘健康信息"}
                reasons["无法读取硬盘健康信息"] = reasons.get("无法读取硬盘健康信息", 0) + 1
                continue
            res = _parse_smartctl_output(proc.stdout, proc.returncode, proc.stderr)
            disks[name] = res
            if not res.get("ok"):
                reason = res.get("error") or "需要系统权限"
                reasons[reason] = reasons.get(reason, 0) + 1
        ok_n = sum(1 for d in disks.values() if d.get("ok"))
        if ok_n:
            return {"available": True, "reason": "", "disks": disks}
        reason = max(reasons.items(), key=lambda kv: kv[1])[0] if reasons else "需要系统权限"
        return {"available": False, "reason": reason, "disks": disks}

    def _smart_worker(self, disk_names, wake_hdd=False):
        try:
            res = self._probe_smart_sync(disk_names, wake_hdd=wake_hdd)
        except Exception:
            res = {"available": False, "reason": "探测失败", "disks": {}}
        now_ts = time.time()
        for name, info in (res.get("disks") or {}).items():
            if not isinstance(info, dict):
                continue
            if info.get("ok"):
                if wake_hdd:
                    self._hdd_active_at[name] = now_ts
                if str(self._hdd_power.get(name) or "").startswith("sleeping"):
                    self._hdd_power[name] = "active"
            elif info.get("asleep") or "休眠" in str(info.get("error") or ""):
                self._hdd_power[name] = "sleeping_smart"
        with self._smart_lock:
            self._smart_state = {
                "available": bool(res.get("available")),
                "reason": res.get("reason") or "",
                "disks": res.get("disks") or {},
                "checked_at": int(time.time()),
                "pending": False,
            }

    def _smart_snapshot(self, now, disk_names, enabled, wake_hdd=False, meta=None):
        if not enabled:
            return {"available": False, "reason": "当前配置未开启 SMART 读取", "disabled": True,
                    "disks": {}, "checked_at": None, "pending": False}
        names = sorted(disk_names or [])
        if not names:
            return {"available": False, "reason": "没有可探测的磁盘", "disks": {},
                    "checked_at": None, "pending": False}
        meta = meta if meta is not None else self._load_disks_meta()
        probe_names = []
        skipped = {}
        for name in names:
            info = meta.get(name) or {}
            if info.get("rotational"):
                state = self._hdd_current_state(name, meta, now)
                if not wake_hdd and state != "active":
                    asleep = state == "sleeping"
                    skipped[name] = {
                        "ok": False,
                        "error": "休眠中（未唤醒）" if asleep else "未读取（防止唤醒）",
                        "skipped": True,
                        "asleep": asleep,
                        "power_state": state,
                    }
                    continue
            probe_names.append(name)
        t = None
        if probe_names:
            with self._smart_lock:
                alive = self._smart_thread is not None and self._smart_thread.is_alive()
                if now - self._smart_last_start >= SMART_TTL and not alive:
                    self._smart_last_start = now
                    if self._smart_state.get("checked_at") is None:
                        self._smart_state["reason"] = "正在探测"
                    self._smart_state["pending"] = True
                    t = threading.Thread(target=self._smart_worker,
                                         args=(probe_names, wake_hdd),
                                         name="maibo-smart", daemon=True)
                    self._smart_thread = t
            if t is not None:
                t.start()
        with self._smart_lock:
            disks = dict(self._smart_state.get("disks") or {})
            base_reason = self._smart_state.get("reason") or ""
            pending = bool(self._smart_state.get("pending"))
            checked_at = self._smart_state.get("checked_at")
        for n, s in skipped.items():
            disks[n] = s
        ok_n = sum(1 for v in disks.values() if isinstance(v, dict) and v.get("ok"))
        available = ok_n > 0
        if not probe_names and skipped:
            pending = False
            if ok_n > 0:
                reason = ""
            elif any(s.get("asleep") for s in skipped.values()):
                reason = "休眠中（未唤醒）"
            else:
                reason = "未读取（防止唤醒）"
        else:
            reason = base_reason if not available else ""
            if available and reason == "正在探测":
                reason = ""
        return {
            "available": available,
            "reason": reason,
            "disabled": False,
            "disks": disks,
            "checked_at": checked_at,
            "pending": pending,
        }

    def _volume_inodes(self, mount):
        vol_root = getattr(self.paths, "vol_root", Path("/"))
        target = vol_root / mount.lstrip("/")
        try:
            st = os.statvfs(str(target))
        except OSError:
            return None, None, None
        total = int(getattr(st, "f_files", 0) or 0)
        free = int(getattr(st, "f_ffree", 0) or 0)
        if total <= 0:
            return None, None, None
        used = max(0, total - free)
        return total, used, _round(used / total * 100, 1)

    def _volume_usage(self, mount):
        if not self._volstat_loaded:
            self._volstat_loaded = True
            vol_root = getattr(self.paths, "vol_root", Path("/"))
            if vol_root != Path("/"):
                try:
                    p = vol_root / "statvfs.json"
                    if p.is_file():
                        self._volstat_override = json.loads(p.read_text(encoding="utf-8"))
                except (OSError, ValueError):
                    self._volstat_override = None
        if isinstance(self._volstat_override, dict):
            item = self._volstat_override.get(mount)
            if isinstance(item, dict):
                total = max(0, _to_int(item.get("total"), 0) or 0)
                used = max(0, _to_int(item.get("used"), 0) or 0)
                avail_raw = item.get("avail")
                avail = max(0, _to_int(avail_raw, total - used)) if avail_raw is not None else max(0, total - used)
                if total > 0:
                    return total, used, avail
        vol_root = getattr(self.paths, "vol_root", Path("/"))
        target = vol_root / mount.lstrip("/")
        try:
            st = os.statvfs(str(target))
            frsize = getattr(st, "f_frsize", 0) or st.f_bsize
            total = st.f_blocks * frsize
            avail = st.f_bavail * frsize
        except OSError:
            return None
        if total <= 0:
            return None
        used = max(0, total - avail)
        return total, used, avail

    def _sample_storage(self, now, sensors, with_smart=True, wake_hdd=False):
        disk_temps = sensors.get("_disk_temps") or {}
        meta = dict(self._load_disks_meta())
        cur_stats = self._read_diskstats()
        disk_names = set(meta.keys())
        arrays = self._parse_md_arrays(now)
        disk_read = {}
        disk_write = {}
        disk_busy = {}
        dt = now - self._prev_disk_ts if self._prev_disk_ts else 0
        dr_inc = 0
        dw_inc = 0
        any_prev_disk = False
        for name in disk_names:
            cur = cur_stats.get(name)
            prev = self._prev_disk.get(name)
            if cur and prev and dt > 0:
                disk_read[name] = _rate(cur[0], prev[0], dt)
                disk_write[name] = _rate(cur[1], prev[1], dt)
                if len(cur) > 2 and len(prev) > 2 and cur[2] >= prev[2]:
                    disk_busy[name] = _round(_clamp((cur[2] - prev[2]) / (dt * 1000.0) * 100.0), 1)
                else:
                    disk_busy[name] = None
                dr_inc += max(0, cur[0] - prev[0])
                dw_inc += max(0, cur[1] - prev[1])
                any_prev_disk = True
            else:
                disk_read[name] = None
                disk_write[name] = None
                disk_busy[name] = None
        self._prev_disk = {k: v for k, v in cur_stats.items() if k in disk_names}
        self._prev_disk_ts = now

        volumes = []
        mounts = self._parse_mounts()
        root_disks = set()
        for m in mounts:
            mount = m["mount"]
            usage = self._volume_usage(mount)
            if not usage:
                continue
            total, used, avail = usage
            pct = used / total * 100 if total else None
            inodes_total, inodes_used, inode_pct = self._volume_inodes(mount)
            array_names, backing = self._resolve_volume_chain(m["spec"], disk_names)
            if mount == "/":
                root_disks.update(backing)
            rates_r = [disk_read[d] for d in backing if disk_read.get(d) is not None]
            rates_w = [disk_write[d] for d in backing if disk_write.get(d) is not None]
            temps = [disk_temps[d] for d in backing if d in disk_temps]
            if mount == "/":
                label = "系统盘"
                kind = "system"
                order = 1000
            else:
                num = int(mount[len("/vol"):])
                label = "存储空间 %d" % num
                kind = "volume"
                order = num
            volumes.append({
                "id": mount,
                "mount": mount,
                "label": label,
                "kind": kind,
                "fstype": m["fstype"],
                "device": m["spec"],
                "readonly": bool(m.get("readonly")),
                "total": total,
                "used": used,
                "avail": avail,
                "pct": _round(pct, 1),
                "inodes_total": inodes_total,
                "inodes_used": inodes_used,
                "inode_pct": inode_pct,
                "read_mbps": _round(sum(rates_r), 2) if rates_r else None,
                "write_mbps": _round(sum(rates_w), 2) if rates_w else None,
                "temp_c": max(temps) if temps else None,
                "disks": backing,
                "arrays": array_names,
                "array": array_names[0] if array_names else None,
                "_order": order,
            })
        volumes.sort(key=lambda v: v["_order"])
        for v in volumes:
            v.pop("_order", None)

        arrays_by_name = {a["name"]: a for a in arrays}
        for v in volumes:
            for an in v.get("arrays") or []:
                if an in arrays_by_name and v["mount"] not in arrays_by_name[an]["volumes"]:
                    arrays_by_name[an]["volumes"].append(v["mount"])

        member_idx = {}
        for a in arrays:
            for m in a.get("members") or []:
                member_idx.setdefault(m.get("disk"), (a, m))

        disks = []
        for name in sorted(meta.keys()):
            d = dict(meta[name])
            d["read_mbps"] = _round(disk_read.get(name), 2)
            d["write_mbps"] = _round(disk_write.get(name), 2)
            d["busy_pct"] = disk_busy.get(name)
            d["temp_c"] = disk_temps.get(name)
            is_hdd = bool(d.get("rotational"))
            if is_hdd:
                pstate = self._hdd_current_state(name, meta, now)
            else:
                pstate = "active"
            d["power_state"] = pstate
            d["asleep"] = bool(is_hdd and pstate == "sleeping")
            d["temp_skipped"] = bool(
                is_hdd and not wake_hdd and pstate != "active"
                and d["temp_c"] is None)
            d["system"] = name in root_disks
            info = member_idx.get(name)
            if info:
                arr, mem = info
                d["array"] = arr["name"]
                d["arrays"] = [a["name"] for a in arrays
                               if any(mm.get("disk") == name for mm in (a.get("members") or []))]
                # 槽位是阵列内编号（md slot），不是硬盘背板物理槽位；
                # 只有多成员阵列才有对照意义，单盘卷不下发，前端不显示
                multi = len(arr.get("members") or []) > 1
                d["slot"] = mem.get("slot") if multi else None
                d["member_state"] = mem.get("state")
                d["member_errors"] = mem.get("errors")
                d["faulty"] = bool(mem.get("faulty"))
                d["spare"] = bool(mem.get("spare"))
            else:
                d["array"] = None
                d["arrays"] = []
                d["slot"] = None
                d["member_state"] = None
                d["member_errors"] = None
                d["faulty"] = False
                d["spare"] = False
            d["volumes"] = [v["mount"] for v in volumes if name in (v.get("disks") or [])]
            disks.append(d)

        read_vals = [disk_read[d] for d in disk_names if disk_read.get(d) is not None]
        write_vals = [disk_write[d] for d in disk_names if disk_write.get(d) is not None]
        total = sum(v["total"] for v in volumes)
        used = sum(v["used"] for v in volumes)
        avail = sum(v["avail"] for v in volumes)
        smart = self._smart_snapshot(now, disk_names, with_smart, wake_hdd=wake_hdd, meta=meta)
        return {
            "volumes": volumes,
            "disks": disks,
            "arrays": arrays,
            "smart": smart,
            "wake_hdd": bool(wake_hdd),
            "total": total,
            "used": used,
            "avail": avail,
            "pct": _round(used / total * 100 if total else None, 1),
            "read_mbps": _round(sum(read_vals), 2) if read_vals else None,
            "write_mbps": _round(sum(write_vals), 2) if write_vals else None,
            "temp_max": max(disk_temps.values()) if disk_temps else None,
            "dr_bytes_inc": dr_inc if any_prev_disk else None,
            "dw_bytes_inc": dw_inc if any_prev_disk else None,
        }

    # ---------- 网络 ----------

    def _iface_ipv4(self, name):
        try:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            try:
                packed = struct.pack("256s", name[:15].encode("utf-8"))
                res = fcntl.ioctl(s.fileno(), 0x8915, packed)  # SIOCGIFADDR
                return socket.inet_ntoa(res[20:24])
            finally:
                s.close()
        except OSError:
            return None

    def _read_ipv6(self):
        result = {}
        for line in read_lines(self.proc / "net/if_inet6"):
            parts = line.split()
            if len(parts) < 6:
                continue
            addr_hex, _idx, _plen, scope, _flags, ifname = parts[:6]
            try:
                groups = [addr_hex[i:i + 4] for i in range(0, 32, 4)]
                ip = socket.inet_ntop(socket.AF_INET6, bytes.fromhex("".join(groups)))
            except (ValueError, OSError):
                continue
            if ip.startswith("::1") or ip.lower().startswith("fe80::"):
                continue
            if scope != "00":
                continue
            result.setdefault(ifname, ip)
        return result

    def _read_wireless(self):
        result = {}
        lines = read_lines(self.proc / "net/wireless")
        for line in lines:
            if ":" not in line:
                continue
            name, rest = line.split(":", 1)
            name = name.strip()
            if (name == "Inter-| sta-|   Quality        |   Discarded packets  | Missed | WE"
                    or name.lower().startswith("face")):
                continue
            parts = rest.split()
            if len(parts) >= 2:
                # rest: status quality level noise ...
                level = None
                for token in parts:
                    val = _to_float(token.replace(".", "", 1) if token.endswith(".") else token)
                    if val is not None and val < 0:
                        level = val
                        break
                if level is not None:
                    result[name] = level
        return result

    def _read_gateway(self):
        for line in read_lines(self.proc / "net/route")[1:]:
            parts = line.split()
            if len(parts) < 8:
                continue
            if parts[1] == "00000000" and parts[7] == "00000000":
                try:
                    raw = bytes.fromhex(parts[2])
                    return socket.inet_ntoa(raw[::-1])
                except (ValueError, OSError):
                    return None
        return None

    def _read_dns(self):
        servers = []
        for line in read_lines(self.etc / "resolv.conf"):
            line = line.strip()
            if line.startswith("nameserver"):
                parts = line.split()
                if len(parts) > 1 and parts[1] not in servers:
                    servers.append(parts[1])
        return servers[:4]

    def _sample_network(self, now):
        raw = {}
        for line in read_lines(self.proc / "net/dev"):
            if ":" not in line:
                continue
            name, data = line.split(":", 1)
            name = name.strip()
            fields = data.split()
            if len(fields) < 9:
                continue

            def _f(idx):
                return _to_int(fields[idx], 0) if idx < len(fields) else 0

            raw[name] = {
                "rx_bytes": _f(0), "rx_packets": _f(1),
                "rx_errors": _f(2), "rx_dropped": _f(3),
                "tx_bytes": _f(8), "tx_packets": _f(9),
                "tx_errors": _f(10), "tx_dropped": _f(11),
            }

        net_root = self.sys / "class" / "net"
        try:
            candidates = sorted(os.listdir(net_root))
        except OSError:
            candidates = sorted(raw.keys())
        virtual_prefixes = ("lo", "docker", "veth", "br-", "virbr", "tun", "tap",
                            "wg", "tailscale", "zt", "cni", "flannel", "kube", "podman")
        ifaces = []
        for name in candidates:
            # /sys/class/net/bonding_masters 是文件不是网卡，名字以 bond 开头需排除
            if name in ("lo", "bonding_masters") or name.startswith(virtual_prefixes[1:]):
                continue
            base = net_root / name
            if not base.is_dir():
                continue
            if (base / "device").exists() or name.startswith(("eth", "en", "wl", "bond", "lan")):
                ifaces.append(name)
        if not ifaces:
            for name in candidates:
                if name in ("lo", "bonding_masters") or name.startswith(virtual_prefixes[1:]):
                    continue
                if (net_root / name).is_dir():
                    ifaces.append(name)
        if not ifaces:
            for name in raw:
                if name != "lo" and not name.startswith(virtual_prefixes[1:]):
                    ifaces.append(name)

        # bond / bridge 从属关系：/sys/class/net/<name>/master 指向主接口
        iface_set = set(ifaces)
        master_of = {}
        slaves_of = {}
        for name in ifaces:
            link = net_root / name / "master"
            try:
                if link.exists() or link.is_symlink():
                    master = os.path.basename(os.path.realpath(str(link)))
                    if master and master != name and master in iface_set:
                        master_of[name] = master
                        slaves_of.setdefault(master, []).append(name)
            except OSError:
                continue

        ipv6_map = self._read_ipv6()
        wireless = self._read_wireless()
        dt = now - self._prev_net_ts if self._prev_net_ts else 0
        result = []
        prev_new = {}
        rx_vals = []
        tx_vals = []
        rx_inc = 0
        tx_inc = 0
        any_prev_net = False
        boot_rx = 0
        boot_tx = 0
        online_count = 0
        for name in ifaces:
            base = net_root / name
            cur = raw.get(name)
            prev = self._prev_net.get(name)
            cur_rx = cur["rx_bytes"] if cur else None
            cur_tx = cur["tx_bytes"] if cur else None
            rx_mbps = _rate(cur_rx, prev[0], dt) if cur and prev else None
            tx_mbps = _rate(cur_tx, prev[1], dt) if cur and prev else None
            if cur:
                prev_new[name] = (cur_rx, cur_tx)
            operstate = read_text(base / "operstate").strip() or "unknown"
            carrier_txt = read_text(base / "carrier").strip()
            connected = operstate == "up" or (operstate == "unknown" and carrier_txt == "1")
            speed = _to_int(read_text(base / "speed").strip())
            if speed is not None and speed <= 0:
                speed = None
            mac = read_text(base / "address").strip() or None
            is_wireless = (base / "wireless").exists() or (base / "phy80211").exists() or name in wireless
            signal = wireless.get(name)
            ssid = None
            is_aggregate = name not in master_of
            result.append({
                "name": name,
                "mac": mac,
                "state": operstate,
                "connected": connected,
                "speed_mbps": speed,
                "ipv4": self._iface_ipv4(name),
                "ipv6": ipv6_map.get(name),
                "wireless": is_wireless,
                "ssid": ssid,
                "signal_dbm": signal,
                "rx_mbps": _round(rx_mbps, 2),
                "tx_mbps": _round(tx_mbps, 2),
                "rx_bytes": cur_rx,
                "tx_bytes": cur_tx,
                "rx_errors": cur["rx_errors"] if cur else None,
                "rx_dropped": cur["rx_dropped"] if cur else None,
                "tx_errors": cur["tx_errors"] if cur else None,
                "tx_dropped": cur["tx_dropped"] if cur else None,
                "master": master_of.get(name),
                "slaves": sorted(slaves_of.get(name, [])),
                "aggregate": is_aggregate,
            })
            if not is_aggregate:
                continue
            # 聚合口径：仅统计主接口（bond）或独立网卡，避免与从属口重复计数
            if rx_mbps is not None:
                rx_vals.append(rx_mbps)
            if tx_mbps is not None:
                tx_vals.append(tx_mbps)
            if cur and prev and dt > 0:
                rx_inc += max(0, cur_rx - prev[0])
                tx_inc += max(0, cur_tx - prev[1])
                any_prev_net = True
            if cur:
                boot_rx += cur_rx
                boot_tx += cur_tx
            if connected:
                online_count += 1
        self._prev_net = prev_new
        self._prev_net_ts = now

        total_rx = _round(sum(rx_vals), 2) if rx_vals else None
        total_tx = _round(sum(tx_vals), 2) if tx_vals else None
        agg_ifaces = [x for x in result if x.get("aggregate")]
        busiest = None
        if agg_ifaces:
            def score(x):
                return (x["rx_mbps"] or 0) + (x["tx_mbps"] or 0)
            top = max(agg_ifaces, key=score)
            if score(top) > 0 or len(agg_ifaces) == 1:
                busiest = {"name": top["name"], "mbps": _round(score(top), 2),
                           "speed_mbps": top["speed_mbps"], "connected": top["connected"]}
        return {
            "interfaces": result,
            "interface_count": len(agg_ifaces),
            "online_count": online_count,
            "rx_mbps": total_rx,
            "tx_mbps": total_tx,
            "gateway": self._read_gateway(),
            "dns": self._read_dns(),
            "boot_rx_bytes": boot_rx,
            "boot_tx_bytes": boot_tx,
            "rx_bytes_inc": rx_inc if any_prev_net else None,
            "tx_bytes_inc": tx_inc if any_prev_net else None,
            "busiest": busiest,
        }

    # ---------- GPU / NPU（读取 sysfs，不打开设备节点） ----------

    def _accel_temp(self, dev_path):
        temps = []
        candidates = []
        dev = Path(dev_path)
        try:
            for name in sorted(os.listdir(dev / "hwmon")):
                if name.startswith("hwmon"):
                    candidates.append(dev / "hwmon" / name)
        except OSError:
            pass
        real_dev = ""
        try:
            real_dev = os.path.realpath(str(dev))
        except OSError:
            real_dev = ""
        if real_dev:
            class_root = self.sys / "class" / "hwmon"
            try:
                for name in sorted(os.listdir(class_root)):
                    base = class_root / name
                    try:
                        if os.path.realpath(str(base / "device")) == real_dev:
                            candidates.append(base)
                    except OSError:
                        continue
            except OSError:
                pass
        for base in candidates:
            try:
                files = sorted(f for f in os.listdir(base) if re.match(r"^temp\d+_input$", f))
            except OSError:
                continue
            for fname in files:
                val = _to_float(read_text(base / fname).strip())
                if val is None:
                    continue
                c = round(val / 1000.0, 1)
                if -40 <= c <= 150:
                    temps.append(c)
        return max(temps) if temps else None

    def _accel_freq(self, dev_path, kind):
        cur = None
        mx = None
        dev = Path(dev_path)

        def first_num(paths):
            for path in paths:
                v = _to_float(read_text(path).strip())
                if v is not None and v >= 0:
                    return int(round(v))
            return None

        if kind == "gpu":
            cur = first_num(
                [dev / "gt_act_freq_mhz", dev / "gt/gt0/rps_cur_freq_mhz",
                 dev / "gt/rps_cur_freq_mhz", dev / "gt/gt0/rps_act_freq_mhz",
                 dev / "gt/rps_act_freq_mhz"]
                + _glob_paths(dev, "gt/gt*/rps_cur_freq_mhz")
                + _glob_paths(dev, "gt/gt*/rps_act_freq_mhz")
                + _glob_paths(dev, "tile*/gt*/freq0/act_freq"))
            mx = first_num(
                [dev / "gt_max_freq_mhz", dev / "gt/gt0/rps_max_freq_mhz",
                 dev / "gt/rps_max_freq_mhz", dev / "gt/gt0/rps_boost_freq_mhz"]
                + _glob_paths(dev, "gt/gt*/rps_max_freq_mhz")
                + _glob_paths(dev, "tile*/gt*/freq0/hw_max_freq"))
            if cur is None:
                for path in _glob_paths(dev, "hwmon/hwmon*/freq1_input"):
                    v = _to_float(read_text(path).strip())
                    if v is not None and v > 0:
                        cur = int(round(v / 1000000.0))
                        break
            if mx is None:
                for path in _glob_paths(dev, "hwmon/hwmon*/freq1_max"):
                    v = _to_float(read_text(path).strip())
                    if v is not None and v > 0:
                        mx = int(round(v / 1000000.0))
                        break
        else:
            cur = first_num([dev / "npu_current_frequency_mhz", dev / "freq/current_freq"])
            mx = first_num([dev / "npu_max_frequency_mhz", dev / "freq/hw_max_freq"])
        return cur, mx

    def _gpu_busy(self, card_dir, dev_dir, now):
        txt = read_text(dev_dir / "gpu_busy_percent").strip()
        if txt:
            val = _clamp(_to_float(txt), 0.0, 100.0)
            if val is not None:
                return round(val, 1), "gpu_busy_percent", False

        patterns = (
            ("gt/gt*/rc6_residency_ms", "rc6_residency"),
            ("gt/rc6_residency_ms", "rc6_residency"),
            ("power/rc6_residency_ms", "rc6_residency"),
            ("tile*/gt*/gtidle/idle_residency_ms", "gt_idle_residency"),
            ("gt/gt*/gtidle/idle_residency_ms", "gt_idle_residency"),
        )
        bases = [dev_dir]
        if card_dir is not None:
            bases.insert(0, card_dir)
        metric_hint = None
        busy_vals = []
        for base in bases:
            for pat, metric in patterns:
                for path in _glob_paths(base, pat):
                    cur = _to_float(read_text(path).strip())
                    if cur is None:
                        continue
                    if metric_hint is None:
                        metric_hint = metric
                    try:
                        key = os.path.realpath(str(path))
                    except OSError:
                        key = str(path)
                    prev = self._prev_gpu_idle.get(key)
                    self._prev_gpu_idle[key] = (cur, now)
                    if prev is None:
                        continue
                    pv, pts = prev
                    dt = now - pts
                    delta = cur - pv
                    if dt > 0 and delta >= 0:
                        busy = _clamp(100.0 * (1.0 - (delta / 1000.0) / dt), 0.0, 100.0)
                        busy_vals.append(round(busy, 1))
        if busy_vals:
            return round(sum(busy_vals) / len(busy_vals), 1), metric_hint, True
        if metric_hint is not None:
            return None, metric_hint, True

        # 频率占比回退（Intel 核显等）：按当前频率 / 最大频率估算，标注为估算
        act = None
        maxf = None
        for pat in ("gt_act_freq_mhz", "gt/gt0/rps_act_freq_mhz", "gt/rps_act_freq_mhz",
                    "gt/gt*/rps_act_freq_mhz", "tile*/gt*/freq0/act_freq"):
            for path in _glob_paths(dev_dir, pat):
                v = _to_float(read_text(path).strip())
                if v is not None and v >= 0:
                    act = v
                    break
            if act is not None:
                break
        for pat in ("gt_max_freq_mhz", "gt/gt0/rps_max_freq_mhz", "gt/rps_max_freq_mhz",
                    "gt/gt*/rps_max_freq_mhz", "tile*/gt*/freq0/hw_max_freq"):
            for path in _glob_paths(dev_dir, pat):
                v = _to_float(read_text(path).strip())
                if v is not None and v > 0:
                    maxf = v
                    break
            if maxf is not None:
                break
        if act is not None and maxf:
            return round(_clamp(act / maxf * 100.0, 0.0, 100.0), 1), "freq_ratio", True
        return None, None, False

    def _npu_busy(self, dev_path, now):
        txt = read_text(dev_path / "npu_busy_time_us").strip()
        if txt:
            cur = _to_float(txt)
            if cur is not None:
                try:
                    key = os.path.realpath(str(dev_path))
                except OSError:
                    key = str(dev_path)
                prev = self._prev_npu_busy.get(key)
                self._prev_npu_busy[key] = (cur, now)
                if prev is not None:
                    pv, pts = prev
                    dt = now - pts
                    delta = cur - pv
                    if dt > 0 and delta >= 0:
                        busy = _clamp(delta / (dt * 1000000.0) * 100.0, 0.0, 100.0)
                        return round(busy, 1), "npu_busy_time_us", False
                return None, "npu_busy_time_us", False
        for fname in ("npu_busy_percent", "busy_percent", "npu_utilization", "utilization"):
            raw = read_text(dev_path / fname).strip()
            if raw:
                val = _to_float(raw)
                if val is not None:
                    return round(_clamp(val, 0.0, 100.0), 1), fname, False
        return None, None, False

    def _sample_gpu(self, now):
        items = []
        seen = {}

        def build_item(dev_path, card_name, card_dir):
            real = os.path.realpath(str(dev_path))
            if not real or not os.path.isdir(real):
                return None
            dev = Path(real)
            ue = _read_uevent(dev)
            driver = _device_driver(dev, ue)
            driver_l = driver.lower()
            vendor, device, pci_id = _pci_ids(dev, ue)
            cls = _pci_class(dev, ue)
            if vendor in GPU_VIRTUAL_VENDORS or driver_l in GPU_VIRTUAL_DRIVERS:
                return None
            if card_name is None:
                if not (cls.startswith("0x0300") or cls.startswith("0x0302") or cls.startswith("0x0380")):
                    return None
                if not driver_l:
                    return None
            vendor_name = PCI_VENDORS.get(vendor, "")
            model = ""
            if vendor == "0x10de":
                slot = (ue.get("PCI_SLOT_NAME") or os.path.basename(real)).strip()
                info = read_text(self.proc / "driver" / "nvidia" / "gpus" / slot / "information")
                for line in info.splitlines():
                    if line.lower().startswith("model:"):
                        model = line.split(":", 1)[1].strip()
                        break
            if not model:
                for fname in ("label", "product_name", "name"):
                    txt = read_text(dev / fname).strip()
                    if txt and len(txt) <= 64:
                        model = txt
                        break
            if not model:
                model = (vendor_name + " 显卡") if vendor_name else "GPU 设备"

            busy, metric, estimated = self._gpu_busy(card_dir, dev, now)
            temp = self._accel_temp(dev)
            ram = _read_ram(dev, "mem_info_vram_total", "mem_info_vram_used")
            freq, freq_max = self._accel_freq(dev, "gpu")
            state = read_text(dev / "power" / "runtime_status").strip() or None
            notes = []
            if metric is None:
                if vendor == "0x10de":
                    notes.append("当前 NVIDIA 驱动未提供无需额外工具的利用率与显存读数；本版本不调用厂商工具")
                else:
                    notes.append("当前驱动未提供无需特权的利用率读数")
            if metric == "freq_ratio":
                notes.append("利用率为频率占比估算，不是驱动直报")
            if metric in ("rc6_residency", "gt_idle_residency"):
                notes.append("利用率由空闲驻留时间差分估算")
            pci_slot = (ue.get("PCI_SLOT_NAME") or "").strip()
            if not pci_slot and _PCI_SLOT_RE.match(os.path.basename(real)):
                pci_slot = os.path.basename(real)
            item = {
                "index": len(items),
                "id": card_name or pci_slot or ("gpu%d" % (len(items) + 1)),
                "card": card_name,
                "pci": pci_slot,
                "vendor": vendor_name or "未知",
                "vendor_id": vendor,
                "device_id": device,
                "pci_id": pci_id,
                "model": model,
                "driver": driver or "未知",
                "state": state,
                "busy": busy,
                "busy_metric": metric,
                "busy_estimated": bool(estimated),
                "temp_c": temp,
                "ram": ram,
                "freq_mhz": freq,
                "freq_max_mhz": freq_max,
                "fw_version": None,
                "device_type": None,
                "power_state": state,
                "notes": notes,
            }
            seen[real] = item
            items.append(item)
            return item

        drm_root = self.sys / "class" / "drm"
        drm_cards = {}
        try:
            names = sorted(os.listdir(drm_root))
        except OSError:
            names = []
        for name in names:
            if not re.match(r"^card\d+$", name):
                continue
            base = drm_root / name
            dev_path = base / "device"
            if not dev_path.exists():
                continue
            try:
                real = os.path.realpath(str(dev_path))
            except OSError:
                continue
            drm_cards[real] = name
            if real in seen:
                continue
            build_item(dev_path, name, base)

        pci_root = self.sys / "bus" / "pci" / "devices"
        try:
            pci_names = sorted(os.listdir(pci_root))
        except OSError:
            pci_names = []
        for name in pci_names:
            base = pci_root / name
            try:
                real = os.path.realpath(str(base))
            except OSError:
                continue
            if real in seen:
                continue
            build_item(base, drm_cards.get(real), None)

        items.sort(key=lambda it: (it.get("card") or "zzz", it.get("pci") or ""))
        for i, it in enumerate(items):
            it["index"] = i
        return _accel_summary("gpu", items, now)

    def _sample_npu(self, now):
        items = []
        seen = {}

        def build_item(dev_path, pci_only):
            real = os.path.realpath(str(dev_path))
            if not real or not os.path.isdir(real):
                return None
            dev = Path(real)
            ue = _read_uevent(dev)
            driver = _device_driver(dev, ue)
            driver_l = driver.lower()
            vendor, device, pci_id = _pci_ids(dev, ue)
            cls = _pci_class(dev, ue)
            if any(x in driver_l for x in NPU_EXCLUDE_DRIVERS):
                return None
            if pci_only:
                if not cls.startswith("0x1200") or not driver_l:
                    return None
            model = ""
            for needle, label in NPU_DRIVER_NAMES:
                if needle in driver_l:
                    model = label
                    break
            if not model:
                vendor_name = PCI_VENDORS.get(vendor, "")
                if any(x in driver_l for x in ("npu", "vpu", "xdna")):
                    model = (vendor_name + " NPU") if vendor_name else "NPU 加速器"
                else:
                    model = (vendor_name + " AI 加速器") if vendor_name else "AI 加速器"

            busy, metric, estimated = self._npu_busy(dev, now)
            temp = self._accel_temp(dev)
            ram = _read_ram(dev, "npu_memory_total", "npu_memory_utilization")
            freq, freq_max = self._accel_freq(dev, "npu")
            fw_version = read_text(dev / "fw_version").strip() or None
            device_type = read_text(dev / "device_type").strip() or None
            power_state = read_text(dev / "power_state").strip() or None
            state = power_state or read_text(dev / "power" / "runtime_status").strip() or None
            notes = []
            if metric is None:
                if "amdxdna" in driver_l:
                    notes.append("当前驱动未提供无需特权的利用率读数；本版本不打开设备节点")
                else:
                    notes.append("当前驱动未提供无需特权的利用率读数")
            if metric == "npu_busy_time_us":
                notes.append("利用率由累计忙碌时间两次采样差分估算")
            pci_slot = (ue.get("PCI_SLOT_NAME") or "").strip()
            if not pci_slot and _PCI_SLOT_RE.match(os.path.basename(real)):
                pci_slot = os.path.basename(real)
            item = {
                "index": len(items),
                "id": pci_slot or ("accel%d" % (len(items) + 1)),
                "card": None,
                "pci": pci_slot,
                "vendor": PCI_VENDORS.get(vendor, "") or "未知",
                "vendor_id": vendor,
                "device_id": device,
                "pci_id": pci_id,
                "model": model,
                "driver": driver or "未知",
                "state": state,
                "busy": busy,
                "busy_metric": metric,
                "busy_estimated": bool(estimated),
                "temp_c": temp,
                "ram": ram,
                "freq_mhz": freq,
                "freq_max_mhz": freq_max,
                "fw_version": fw_version,
                "device_type": device_type,
                "power_state": power_state,
                "notes": notes,
            }
            seen[real] = item
            items.append(item)
            return item

        accel_root = self.sys / "class" / "accel"
        try:
            names = sorted(os.listdir(accel_root))
        except OSError:
            names = []
        for name in names:
            if not name.startswith("accel"):
                continue
            base = accel_root / name
            dev_path = base / "device"
            if not dev_path.exists():
                dev_path = base
            try:
                real = os.path.realpath(str(dev_path))
            except OSError:
                continue
            if real in seen:
                continue
            build_item(dev_path, False)

        pci_root = self.sys / "bus" / "pci" / "devices"
        try:
            pci_names = sorted(os.listdir(pci_root))
        except OSError:
            pci_names = []
        for name in pci_names:
            base = pci_root / name
            try:
                real = os.path.realpath(str(base))
            except OSError:
                continue
            if real in seen:
                continue
            build_item(base, True)

        items.sort(key=lambda it: (it.get("pci") or "", it.get("id") or ""))
        for i, it in enumerate(items):
            it["index"] = i
        return _accel_summary("npu", items, now)

    # ---------- 汇总 ----------

    def sample(self, now=None, with_sensors=True, with_smart=True, wake_hdd=False):
        now = now or time.time()
        host = self._refresh_host_dynamic()
        cpu = self._sample_cpu(host)
        memory = self._sample_memory()
        if with_sensors:
            sensors = self._scan_sensors(wake_hdd=wake_hdd, now=now)
        else:
            sensors = {"items": [], "fans": [], "cpu_package": None, "cpu_max": None,
                       "disk_max": None, "fan_max": None, "count": 0, "_disk_temps": {}}
        sensors["disabled"] = not bool(with_sensors)
        storage = self._sample_storage(now, sensors, with_smart=with_smart, wake_hdd=wake_hdd)
        network = self._sample_network(now)
        procs, proc_total = self._sample_processes(now)
        top_cpu = _select_top_cpu(procs)
        top_mem = sorted([p for p in procs if p["mem_bytes"] > 0],
                         key=lambda p: p["mem_bytes"], reverse=True)[:15]
        sensors_public = {k: v for k, v in sensors.items() if not k.startswith("_")}
        gpu = self._sample_gpu(now)
        npu = self._sample_npu(now)
        return {
            "ts": int(now),
            "host": host,
            "cpu": cpu,
            "memory": memory,
            "storage": storage,
            "network": network,
            "sensors": sensors_public,
            "gpu": gpu,
            "npu": npu,
            "processes": {
                "total": proc_total,
                "mem_total_bytes": self._proc_mem_total,
                "top_cpu": top_cpu,
                "top_mem": top_mem,
            },
            "temp_cpu": sensors["cpu_package"],
            "temp_disk": sensors["disk_max"],
        }


# ---------- 端口 ----------

def _decode_ipv4(hex_addr):
    try:
        n = int(hex_addr, 16)
        return socket.inet_ntoa(struct.pack("<L", n))
    except (ValueError, struct.error, OSError):
        return None


def _decode_ipv6(hex_addr):
    try:
        raw = bytes.fromhex(hex_addr)
        out = b"".join(raw[i:i + 4][::-1] for i in range(0, 16, 4))
        return socket.inet_ntop(socket.AF_INET6, out)
    except (ValueError, OSError):
        return None


def scan_socket_inodes(proc_root, timeout=1.0):
    """尝试从 /proc/[pid]/fd 反查 socket inode → 进程；权限不足时只返回可读的部分。"""
    mapping = {}
    start = time.time()
    try:
        names = os.listdir(proc_root)
    except OSError:
        return mapping
    for name in names:
        if not name.isdigit():
            continue
        if time.time() - start > timeout:
            break
        fd_dir = Path(proc_root) / name / "fd"
        try:
            fds = os.listdir(fd_dir)
        except OSError:
            continue
        comm = ""
        for fd in fds:
            if time.time() - start > timeout:
                break
            try:
                target = os.readlink(fd_dir / fd)
            except OSError:
                continue
            if target.startswith("socket:[") and target.endswith("]"):
                inode = target[8:-1]
                if inode not in mapping:
                    if not comm:
                        raw = read_bytes(Path(proc_root) / name / "comm", 128)
                        comm = raw.decode("utf-8", "replace").strip() or ("pid %s" % name)
                    mapping[inode] = {"pid": int(name), "name": comm}
    return mapping


def _passwd_users(etc_root=None):
    """读取 /etc/passwd 的 uid → 账号名映射；无法读取返回空表（不阻断端口采集）。"""
    path = Path(etc_root) / "passwd" if etc_root else Path("/etc/passwd")
    users = {}
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                parts = line.rstrip("\n").split(":")
                if len(parts) >= 3 and parts[2].isdigit():
                    users[int(parts[2])] = parts[0]
    except OSError:
        return {}
    return users


def read_listening_ports(proc_root, inode_map=None, etc_root=None):
    """读取 /proc/net 的 TCP / UDP 监听表，合并同端口并附带进程归属。"""
    proc_root = Path(proc_root)
    inode_map = inode_map or {}
    users = _passwd_users(etc_root)

    def parse(file_name, proto, want_listen):
        rows = []
        path = proc_root / "net" / file_name
        lines = read_lines(path)
        if not lines:
            return rows
        for line in lines[1:]:
            parts = line.split()
            if len(parts) < 10:
                continue
            local = parts[1]
            state = parts[3]
            inode = parts[9]
            if ":" not in local:
                continue
            addr_hex, port_hex = local.rsplit(":", 1)
            try:
                port = int(port_hex, 16)
            except ValueError:
                continue
            if port <= 0:
                continue
            if want_listen:
                if state != "0A":
                    continue
            else:
                # UDP：只保留主动绑定且未连接对端的套接字
                if state != "07":
                    continue
                remote = parts[2]
                # IPv4 未连接 UDP 的远端为 00000000:0000，IPv6 为 32 个 0 + :0000
                if not remote.endswith(":0000") or not (remote.startswith("00000000:")
                                                         or remote.startswith("00000000000000000000000000000000")):
                    continue
            if len(addr_hex) == 8:
                ip = _decode_ipv4(addr_hex)
                if ip is None:
                    continue
                addr = "0.0.0.0" if ip == "0.0.0.0" else ip
                display = "%s:%d" % (addr, port)
            else:
                ip = _decode_ipv6(addr_hex)
                if ip is None:
                    continue
                addr = "::" if ip == "::" else ip
                display = "[%s]:%d" % (addr, port)
            owner = inode_map.get(inode)
            uid = None
            if len(parts) > 7 and parts[7].isdigit():
                uid = int(parts[7])
            rows.append({
                "port": port,
                "proto": proto,
                "address": display,
                "bound": addr,
                "uid": uid,
                "user": users.get(uid) if uid is not None else None,
                "pid": owner["pid"] if owner else None,
                "process": owner["name"] if owner else None,
                "inode": inode,
            })
        return rows

    rows = []
    rows += parse("tcp", "TCP", True)
    rows += parse("tcp6", "TCP", True)
    rows += parse("udp", "UDP", False)
    rows += parse("udp6", "UDP", False)
    # 同一端口可能同时在 IPv4/IPv6 监听，合并显示
    merged = {}
    for r in rows:
        key = (r["proto"], r["port"], r["bound"] if r["bound"] not in ("0.0.0.0", "::") else "*")
        if key not in merged:
            merged[key] = r
        else:
            if r["bound"] == "::" or (merged[key]["bound"] == "0.0.0.0" and r["bound"] != "0.0.0.0"):
                merged[key] = r
    out = sorted(merged.values(), key=lambda r: (r["port"], r["proto"]))
    return out


# ---------- 系统服务 ----------

def read_services():
    """查询 systemd 正在运行的服务；不可用（非 systemd / 无权限）返回 None。"""
    cmd = ["systemctl", "list-units", "--type=service", "--state=running",
           "--plain", "--no-legend", "--no-pager"]
    env = dict(os.environ)
    env["LC_ALL"] = "C"
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=2.5, env=env)
    except (OSError, subprocess.SubprocessError):
        return None
    if res.returncode != 0:
        return None
    services = []
    for line in res.stdout.splitlines():
        line = line.strip()
        if not line:
            continue
        parts = line.split(None, 4)
        if len(parts) < 4:
            continue
        unit, _load, active, sub = parts[0], parts[1], parts[2], parts[3]
        desc = parts[4] if len(parts) > 4 else ""
        if not unit.endswith(".service"):
            continue
        services.append({
            "name": unit[:-len(".service")] if unit.endswith(".service") else unit,
            "unit": unit,
            "state": active,
            "sub": sub,
            "desc": desc,
        })
    return services


def read_failed_services():
    """查询 systemd 处于 failed 状态的服务单元；不可用（非 systemd / 无权限）返回 None。"""
    cmd = ["systemctl", "list-units", "--type=service", "--state=failed",
           "--plain", "--no-legend", "--no-pager"]
    env = dict(os.environ)
    env["LC_ALL"] = "C"
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=2.5, env=env)
    except (OSError, subprocess.SubprocessError):
        return None
    if res.returncode != 0:
        return None
    items = []
    for line in res.stdout.splitlines():
        line = line.strip()
        if not line:
            continue
        parts = line.split(None, 4)
        if len(parts) < 4:
            continue
        unit, _load, active, sub = parts[0], parts[1], parts[2], parts[3]
        desc = parts[4] if len(parts) > 4 else ""
        if not unit.endswith(".service"):
            continue
        items.append({
            "name": unit[:-len(".service")],
            "unit": unit,
            "state": active,
            "sub": sub,
            "desc": desc,
        })
    return items

# ---------- 端口说明 / systemd socket ----------

COMMON_PORTS = {
    22: "SSH（远程登录）",
    53: "DNS（域名解析）",
    80: "HTTP（网页服务）",
    111: "rpcbind（NFS RPC）",
    137: "NetBIOS 名称服务",
    138: "NetBIOS 数据报服务",
    139: "NetBIOS 会话服务",
    443: "HTTPS（加密网页）",
    445: "SMB（文件共享）",
    548: "AFP（苹果文件共享）",
    1900: "UPnP / SSDP",
    2049: "NFS（网络文件系统）",
    3306: "MySQL 数据库",
    5353: "mDNS（局域网服务发现）",
    5432: "PostgreSQL 数据库",
    5666: "飞牛 fnOS 系统入口",
    6379: "Redis 缓存",
}
COMMON_PORT_NOTE = "常见用途，非占用者断言"
COMMON_PORT_UNKNOWN = "未收录的端口"


def common_port_usage(port):
    """常见端口用途（仅作解释，不当作占用者断言）。"""
    try:
        n = int(port)
    except (TypeError, ValueError):
        return COMMON_PORT_UNKNOWN
    if n in COMMON_PORTS:
        return COMMON_PORTS[n]
    if 49152 <= n <= 65535:
        return "动态 / 临时端口"
    return COMMON_PORT_UNKNOWN


def read_socket_units():
    """可选映射：systemctl list-sockets → {port: unit}；失败静默返回空表。"""
    cmd = ["systemctl", "list-sockets", "--no-legend", "--no-pager"]
    env = dict(os.environ)
    env["LC_ALL"] = "C"
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=2.0, env=env)
    except (OSError, subprocess.SubprocessError):
        return {}
    if res.returncode != 0:
        return {}
    mapping = {}
    for line in res.stdout.splitlines():
        line = line.strip()
        if not line:
            continue
        parts = line.split(None, 2)
        if len(parts) < 2:
            continue
        listen, unit = parts[0], parts[1]
        if not unit.endswith((".socket", ".service")):
            continue
        if ":" not in listen:
            continue
        port_txt = listen.rsplit(":", 1)[1]
        if not port_txt.isdigit():
            continue
        port = int(port_txt)
        if 0 < port <= 65535:
            mapping.setdefault(port, unit)
    return mapping
