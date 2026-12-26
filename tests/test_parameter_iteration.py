#!/usr/bin/env python3
"""参数迭代（存储专业字段 / 累计观测 / 硬盘健康告警）的独立单元测试。

运行：python3 tests/test_parameter_iteration.py
"""
import json
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "package" / "app"))

from maibo.alerts import AlertEngine, RULES  # noqa: E402
from maibo.collectors import _parse_smartctl_output  # noqa: E402
from maibo.history import History  # noqa: E402

PASS = 0


def check(cond, msg):
    global PASS
    if not cond:
        raise AssertionError(msg)
    PASS += 1
    print("  PASS", msg)


def test_smart_parse():
    print("[1] SMART 解析扩展")
    ata = {
        "smartctl": {"exit_status": 0},
        "smart_status": {"passed": True},
        "temperature": {"current": 38},
        "power_on_time": {"hours": 12345},
        "ata_smart_attributes": {"table": [
            {"id": 5, "raw": {"value": 0}},
            {"id": 187, "raw": {"value": 4}},
            {"id": 197, "raw": {"value": 1}},
            {"id": 198, "raw": {"value": 5}},
            {"id": 199, "raw": {"value": 2}},
        ]},
    }
    r = _parse_smartctl_output(json.dumps(ata), 0)
    check(r["ok"] and r["power_on_hours"] == 12345, "ATA 通电时长")
    check(r["reported_uncorrectable"] == 4 and r["offline_uncorrectable"] == 5, "ATA 属性 187 / 198")
    check(r["available_spare"] is None and r["host_write_bytes"] is None, "ATA 无 NVMe 字段为 None")

    nvme = {
        "smartctl": {"exit_status": 0},
        "smart_status": {"passed": False},
        "nvme_smart_health_information_log": {
            "temperature": 41, "percentage_used": 3, "power_on_hours": 100,
            "media_errors": 0, "critical_warning": 0,
            "available_spare": 98, "available_spare_threshold": 10,
            "unsafe_shutdowns": 7, "power_cycles": 42,
            "data_units_read": 100, "data_units_written": 200,
        },
    }
    r = _parse_smartctl_output(json.dumps(nvme), 0)
    check(r["life_pct"] == 97.0 and r["healthy"] is False, "NVMe 寿命与健康")
    check(r["available_spare"] == 98 and r["available_spare_threshold"] == 10, "NVMe 可用备用块")
    check(r["unsafe_shutdowns"] == 7 and r["power_cycles"] == 42, "NVMe 不安全断电 / 通电次数")
    check(r["host_read_bytes"] == 100 * 512000 and r["host_write_bytes"] == 200 * 512000,
          "NVMe 主机读写字节换算")

    # 0.1.23 M-02：全空 / 权限 / 休眠 / 无法打开 如实归类，绝不虚假成功
    # 0.1.28：平台权限边界下读不到一律归类「需要系统权限」，不再出现「读取失败」
    r = _parse_smartctl_output(json.dumps({"smartctl": {"exit_status": 0}}), 0)
    check(not r["ok"] and r["error"] == "需要系统权限", "全空 JSON 不报成功")
    r = _parse_smartctl_output(json.dumps({
        "smartctl": {"exit_status": 0}, "smart_status": {},
        "ata_smart_attributes": {"table": []},
    }), 0)
    check(not r["ok"] and r["error"] == "需要系统权限", "全 null / 空属性表不报成功")
    r = _parse_smartctl_output(json.dumps({
        "smartctl": {"exit_status": 4, "messages": [
            {"string": "ATA command failed: Operation not permitted"}]},
    }), 4)
    check(not r["ok"] and r["error"] == "需要系统权限", "exit 4 + Operation not permitted 归类需要系统权限")
    r = _parse_smartctl_output(json.dumps({
        "smartctl": {"exit_status": 2, "messages": [
            {"string": "Device is in STANDBY mode, exit(2)"}]},
    }), 2)
    check(not r["ok"] and r["error"] == "休眠中（未唤醒）", "休眠盘归类休眠中（未唤醒）")
    r = _parse_smartctl_output(json.dumps({"smartctl": {"exit_status": 2}}), 2)
    check(not r["ok"] and r["error"] == "无法打开设备", "exit 2 且无数据归类无法打开设备")
    r = _parse_smartctl_output(json.dumps({
        "smartctl": {"exit_status": 4, "messages": [{"string": "SMART command failed"}]},
    }), 4)
    check(not r["ok"] and r["error"] == "需要系统权限",
          "exit 4 无实质数据（SMART / ATA 命令失败）归类需要系统权限")
    r = _parse_smartctl_output(json.dumps({
        "smartctl": {"exit_status": 0, "messages": [{"string": "Device info only"}]},
    }), 0)
    check(not r["ok"] and r["error"] == "需要系统权限", "无实质数据一律归类需要系统权限（不再用「读取失败」）")
    r = _parse_smartctl_output("not json at all", 4)
    check(not r["ok"] and r["error"] == "需要系统权限", "非 JSON 输出且命令失败归类需要系统权限")
    r = _parse_smartctl_output("", 0)
    check(not r["ok"] and r["error"] == "需要系统权限", "空输出归类需要系统权限")
    r = _parse_smartctl_output(json.dumps({
        "smartctl": {"exit_status": 0}, "smart_status": {"passed": True},
    }), 0)
    check(r["ok"] and r["healthy"] is True, "有健康结论即视为实质数据")
    src = (ROOT / "package" / "app" / "maibo" / "collectors.py").read_text(encoding="utf-8")
    check('"-j", "-n", "standby", "-H", "-A", "-i"' in src and "timeout=4.0" in src,
          "SMART 命令带 -n standby 且超时放宽到 4 秒")


def test_observed_runtime():
    print("[2] 累计观测运行时长")
    with tempfile.TemporaryDirectory(prefix="maibo-rt-") as tmp:
        db = os.path.join(tmp, "history.db")
        h = History(db)
        h.record({"ts": 1000}, now=1000)
        h.record({"ts": 1001}, now=1001)
        h.record({"ts": 1002}, now=1002)
        check(h.period_totals(1002)["observed_runtime_seconds"] == 2.0, "相邻 1 秒间隔累计 2 秒")
        h.record({"ts": 1102}, now=1102)
        h.record({"ts": 1103}, now=1103)
        check(h.period_totals(1103)["observed_runtime_seconds"] == 3.0, "长间隔（停机/重启）不计入")
        h.close()

        h2 = History(db)
        check(h2.period_totals(1103)["observed_runtime_seconds"] == 3.0, "重启后读回累计值")
        h2.record({"ts": 1104}, now=1104)
        check(h2.period_totals(1104)["observed_runtime_seconds"] == 4.0, "重启后继续累加")
        h2.close()


def test_disk_health_alert():
    print("[3] 硬盘健康告警")
    check(len(RULES) == 9 and any(r["id"] == "disk_health" for r in RULES), "共 9 条规则含 disk_health")
    with tempfile.TemporaryDirectory(prefix="maibo-dh-") as tmp:
        base = 1800000000
        e = AlertEngine(os.path.join(tmp, "a.db"), now=base)
        good = {"ok": True, "healthy": True, "reallocated": 0, "pending": 0,
                "offline_uncorrectable": 0, "reported_uncorrectable": 0,
                "media_errors": 0, "critical_warning": 0}
        bad = {"ok": True, "healthy": True, "reallocated": 3, "pending": 2,
               "offline_uncorrectable": 1, "reported_uncorrectable": 0,
               "media_errors": 0, "critical_warning": 0}
        sample = {"ts": base, "storage": {
            "disks": [{"name": "sda"}, {"name": "sdb"}],
            "smart": {"disks": {"sda": good, "sdb": bad}},
        }}
        e.on_sample(sample, now=base)
        evs = e.summary(30, now=base + 1)["events"]
        check(len(evs) == 1 and evs[0]["rule"] == "disk_health", "异常盘立即记录 1 条")
        check(evs[0]["subject_id"] == "sdb" and "重映射扇区 3" in evs[0]["detail"], "主体与详情")
        e.close()

        e2 = AlertEngine(os.path.join(tmp, "b.db"), now=base)
        e2.on_sample({"ts": base, "storage": {
            "disks": [{"name": "sdb"}],
            "smart": {"disks": {"sdb": {"ok": False, "error": "需要系统权限"}}},
        }}, now=base)
        check(len(e2.summary(30, now=base + 1)["events"]) == 0, "SMART 不可读不误报")
        e2.close()

        e3 = AlertEngine(os.path.join(tmp, "c.db"), now=base)
        e3.on_sample({"ts": base, "storage": {
            "disks": [{"name": "nvme0n1"}],
            "smart": {"disks": {"nvme0n1": {
                "ok": True, "healthy": False, "media_errors": 2, "critical_warning": 1,
                "reallocated": 0, "pending": 0, "offline_uncorrectable": 0,
                "reported_uncorrectable": 0}}},
        }}, now=base)
        evs = e3.summary(30, now=base + 1)["events"]
        check(len(evs) == 1 and "健康状态异常" in evs[0]["detail"]
              and "介质错误 2" in evs[0]["detail"], "SMART 失败 / 介质错误触发")
        e3.close()


if __name__ == "__main__":
    test_smart_parse()
    test_observed_runtime()
    test_disk_health_alert()
    print("ALL PASS (%d checks)" % PASS)
