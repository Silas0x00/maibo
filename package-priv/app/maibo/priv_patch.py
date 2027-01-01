"""特权版运行时补丁：SMART 助手桥接与能力标记。

仅由特权版的 priv_boot.py 导入并调用 install()；商店包不包含本模块，不会安装补丁。
补丁只替换运行时行为，不改动 package/ 下的商店版源码。
"""
import os
import threading
import time

from . import priv_helper
from .collectors import _parse_smartctl_output

_PING_LOCK = threading.Lock()
_PING_CACHE = {"ts": 0.0, "ok": False}
_INSTALLED = False


def _helper_online():
    """带 5 秒缓存的助手探活，避免每次生成能力项都同步请求。"""
    now = time.time()
    with _PING_LOCK:
        if now - _PING_CACHE["ts"] < 5.0:
            return _PING_CACHE["ok"]
    sock = priv_helper.socket_path()
    ok = bool(sock) and priv_helper.ping(sock, timeout=0.2)
    with _PING_LOCK:
        _PING_CACHE["ts"] = time.time()
        _PING_CACHE["ok"] = ok
    return ok


def _priv_capability():
    """特权版能力项：仅特权版（设置了 MAIBO_PRIV_SOCKET）返回。"""
    if _helper_online():
        return {
            "id": "privileged", "name": "特权采集", "status": "ok", "label": "已启用",
            "note": "特权采集已启用：通过只读助手读取硬盘 SMART；Web 服务以应用账号运行",
        }
    return {
        "id": "privileged", "name": "特权采集", "status": "warn", "label": "未就绪",
        "note": "特权采集助手未运行，已回退为普通读取",
    }


def _probe_with_helper(orig_probe, collector, disk_names, wake_hdd=False):
    """优先通过特权助手读取每盘 SMART；助手不可达时按盘回退原 smartctl 实现。"""
    sock = priv_helper.socket_path()
    if not sock or not os.path.exists(sock):
        return orig_probe(collector, disk_names, wake_hdd=wake_hdd)
    disks = {}
    reasons = {}
    for name in disk_names:
        if not wake_hdd and str(collector._hdd_power.get(name) or "").startswith("sleeping"):
            disks[name] = {"ok": False, "error": "休眠中（未唤醒）", "asleep": True,
                           "power_state": "sleeping", "skipped": True}
            reasons["休眠中（未唤醒）"] = reasons.get("休眠中（未唤醒）", 0) + 1
            continue
        try:
            raw = priv_helper.probe_smart(sock, name, wake=wake_hdd)
        except priv_helper.HelperUnavailable:
            fb = orig_probe(collector, [name], wake_hdd=wake_hdd)
            res = (fb.get("disks") or {}).get(name)
            if not isinstance(res, dict):
                res = {"ok": False, "error": "无法读取硬盘健康信息"}
        except priv_helper.HelperError as exc:
            res = {"ok": False, "error": str(exc) or "无法读取硬盘健康信息"}
        else:
            res = _parse_smartctl_output(raw["stdout"], raw["rc"], raw["stderr"])
        disks[name] = res
        if not res.get("ok"):
            reason = res.get("error") or "需要系统权限"
            reasons[reason] = reasons.get(reason, 0) + 1
    ok_n = sum(1 for d in disks.values() if d.get("ok"))
    if ok_n:
        return {"available": True, "reason": "", "disks": disks}
    reason = max(reasons.items(), key=lambda kv: kv[1])[0] if reasons else "需要系统权限"
    return {"available": False, "reason": reason, "disks": disks}


def install():
    """安装运行时补丁（幂等）；仅特权版启动入口调用。"""
    global _INSTALLED
    if _INSTALLED:
        return
    from . import collectors as collectors_mod
    from . import engine as engine_mod

    cls = collectors_mod.CoreCollector
    orig_probe = cls._probe_smart_sync

    def probe_smart_sync(self, disk_names, wake_hdd=False):
        if not priv_helper.enabled():
            return orig_probe(self, disk_names, wake_hdd=wake_hdd)
        return _probe_with_helper(orig_probe, self, disk_names, wake_hdd=wake_hdd)

    cls._probe_smart_sync = probe_smart_sync

    mon_cls = engine_mod.Monitor
    orig_caps = mon_cls._build_capabilities

    def build_capabilities(self, sample, docker_snap, services, ports):
        items = orig_caps(self, sample, docker_snap, services, ports)
        if priv_helper.enabled():
            items = list(items) + [_priv_capability()]
        return items

    mon_cls._build_capabilities = build_capabilities

    orig_snap = mon_cls._build_snapshot

    def build_snapshot(self, *args, **kwargs):
        snap = orig_snap(self, *args, **kwargs)
        if isinstance(snap, dict):
            snap["privileged"] = priv_helper.enabled()
        return snap

    mon_cls._build_snapshot = build_snapshot
    _INSTALLED = True
