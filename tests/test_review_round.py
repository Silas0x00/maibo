#!/usr/bin/env python3
"""全局审查改版回归测试：告警 1 年保留 / 分页 / 通知已读、网络多网卡聚合、实体与 HTTP 路由。

运行：python3 tests/test_review_round.py
"""
import json
import os
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "package" / "app"))

from maibo import alerts as alerts_mod  # noqa: E402
from maibo.alerts import AlertEngine  # noqa: E402
from maibo.collectors import CoreCollector  # noqa: E402
from maibo.engine import Monitor  # noqa: E402
import server as maibo_server  # noqa: E402

PASS = 0
MIB = 1024 * 1024


def check(cond, msg):
    global PASS
    if not cond:
        raise AssertionError(msg)
    PASS += 1
    print("  PASS", msg)


def _insert(eng, started_at, now, rule="temp_high", peaks=None):
    return eng._insert_event(
        rule, "温度超过 90°C", "CPU 封装", "cpu", "cpu", 95.0, "°C", 90,
        started_at, "CPU 封装温度 95.0°C", now=now)


def test_alerts_range_paging():
    print("[1] 告警范围 / 分页 / 每日聚合 / 保留")
    with tempfile.TemporaryDirectory(prefix="maibo-rr-") as tmp:
        base = int(datetime(2026, 6, 15, 12, 0, 0).timestamp())
        now = base + 60
        e = AlertEngine(os.path.join(tmp, "a.db"), now=base)
        plan = [(0, 8), (1, 2), (5, 5), (40, 10), (120, 20), (300, 30), (360, 30)]
        ids = []
        for day_off, n in plan:
            for _ in range(n):
                ids.append(_insert(e, base - day_off * 86400, base))
        # 全部置为已结束，验证时间范围按 started_at 过滤（不再因 ongoing 无条件纳入）
        with e._conn:
            e._conn.execute("UPDATE alert_events SET status='resolved', ended_at=started_at+60")
        check(len(ids) == 105, "写入 105 条跨 0~360 天事件")

        s30 = e.summary(days=30, now=now, limit=100, offset=0)
        check(s30["summary"]["total"] == 15 and len(s30["events"]) == 15, "近 30 天共 15 条")
        check(len(s30["daily"]) == 30 and sum(d["count"] for d in s30["daily"]) == 15,
              "近 30 天每日计数 30 项且合计 15")
        check(s30["daily"][-1]["date"] == "06-15" and s30["daily"][-1]["count"] == 8,
              "今日计数 8 条（本地日期）")
        check(s30["has_more"] is False and s30["limit"] == 100, "近 30 天无更多")

        s90 = e.summary(days=90, now=now)
        check(s90["summary"]["total"] == 25 and len(s90["daily"]) == 90, "近 90 天 25 条")
        check(sum(d["count"] for d in s90["daily"]) == 25, "近 90 天每日合计一致")

        y = e.summary(days=365, now=now, limit=100, offset=0)
        check(y["days"] == 365 and y["summary"]["total"] == 105, "近 1 年共 105 条")
        check(len(y["events"]) == 100 and y["has_more"] is True, "limit=100 截断且 has_more")
        check(len(y["daily"]) == 365 and sum(d["count"] for d in y["daily"]) == 105,
              "近 1 年每日合计 105（不受列表截断影响）")
        check(y["summary"]["days_with_events"] == 7, "7 天有告警")
        y2 = e.summary(days=365, now=now, limit=100, offset=100)
        check(len(y2["events"]) == 5 and y2["has_more"] is False, "offset=100 取回剩余 5 条")
        all_ids = [x["id"] for x in y["events"]] + [x["id"] for x in y2["events"]]
        check(len(set(all_ids)) == 105, "两页无重复且覆盖 105 条")

        check(e.summary(days=999, now=now)["days"] == 365, "days 上限 365")
        check(e.summary(days=0, now=now)["days"] == 1, "days 下限 1")
        check(e.summary(days=365, now=now, limit=9999)["limit"] == 500, "limit 上限 500")
        check(e.summary(days=365, now=now, limit=0)["limit"] == 1, "limit 下限 1")
        check(e.summary(days=365, now=now, offset=-5)["offset"] == 0, "offset 负值归零")
        check(y["retention_days"] == 365 and y["max_events"] == 5000, "暴露保留策略字段")

        # 超过 365 天的事件写入时即被裁剪
        old_id = _insert(e, base - 366 * 86400, base)
        check(e.get_event(old_id, now=now) is None, "366 天前事件写入即裁剪")
        check(e.summary(days=365, now=now, limit=500)["summary"]["total"] == 105,
              "裁剪后总数仍为 105")
        e.close()

        # MAX_EVENTS 裁剪 + 每日计数重建
        orig_max = alerts_mod.MAX_EVENTS
        try:
            alerts_mod.MAX_EVENTS = 5
            e2 = AlertEngine(os.path.join(tmp, "b.db"), now=base)
            for i in range(8):
                _insert(e2, base - i * 86400, base)
            with e2._conn:
                e2._conn.execute("UPDATE alert_events SET status='resolved', ended_at=started_at+60")
            s = e2.summary(days=30, now=now, limit=100)
            check(s["summary"]["total"] == 5, "MAX_EVENTS=5 时仅保留最近 5 条")
            check(sum(d["count"] for d in s["daily"]) == 5, "裁剪后每日计数重建为 5")
            e2.close()
        finally:
            alerts_mod.MAX_EVENTS = orig_max


def test_notifications():
    print("[2] 通知中心分页与已读")
    with tempfile.TemporaryDirectory(prefix="maibo-rr-n-") as tmp:
        base = int(datetime(2026, 6, 15, 12, 0, 0).timestamp())
        db = os.path.join(tmp, "n.db")
        e = AlertEngine(db, now=base)
        ids = []
        for i in range(60):
            ids.append(_insert(e, base - i * 600, base))
        n = e.notifications(limit=50, offset=0, now=base + 10)
        check(n["total"] == 60 and len(n["items"]) == 50 and n["has_more"] is True,
              "通知默认 50 条 + has_more")
        check(n["unread_count"] == 60 and n["items"][0]["read"] is False, "初始 60 未读")
        check(n["items"][0]["id"] == ids[0], "按时间倒序（最新在前）")
        n2 = e.notifications(limit=50, offset=50, now=base + 10)
        check(len(n2["items"]) == 10 and n2["has_more"] is False, "offset=50 取回剩余 10 条")

        first = n["items"][0]["id"]
        r = e.mark_read(ids=[first, first, "bad", 999999], now=base + 20)
        check(r["marked"] == 1 and r["unread_count"] == 59, "单项已读去重且忽略无效 ID")
        n3 = e.notifications(limit=5, offset=0, now=base + 30)
        check(n3["items"][0]["id"] == first and n3["items"][0]["read"] is True
              and n3["items"][0]["read_at"] == base + 20, "已读状态与时间写入")
        check(n3["items"][1]["read"] is False and n3["unread_count"] == 59, "其余仍未读")

        s = e.summary(days=30, now=base + 30)
        check(s["unread_count"] == 59 and s["events"][0]["read"] is True, "告警摘要同步已读状态")

        r_all = e.mark_read(mark_all=True, now=base + 40)
        check(r_all["marked"] == 59 and r_all["unread_count"] == 0, "全部已读")
        check(e.notifications(now=base + 41)["unread_count"] == 0, "未读归零")
        e.close()

        # 重启后已读状态保持；新事件重新计未读
        e2 = AlertEngine(db, now=base + 50)
        check(e2.unread_count() == 0, "重启后保持 0 未读")
        new_id = _insert(e2, base + 60, base + 60)
        check(e2.unread_count() == 1, "新增事件计为 1 未读")
        n4 = e2.notifications(limit=200, now=base + 61)
        check(n4["items"][0]["id"] == new_id and n4["items"][0]["read"] is False,
              "新事件在通知列表顶部且未读")
        e2.close()


def _write_net_fixture(root, bond_rx, bond_tx, eth0_rx, eth1_rx, eth2_rx=1000):
    proc = root / "proc"
    sysroot = root / "sys"
    etc = root / "etc"
    for p in (proc / "net", sysroot / "class" / "net", etc):
        p.mkdir(parents=True, exist_ok=True)
    (proc / "net" / "dev").write_text(
        "Inter-|   Receive                                                |  Transmit\n"
        " face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed\n"
        "    lo: 100 1 0 0 0 0 0 0 100 1 0 0 0 0 0 0\n"
        "bondt0: %d 100 0 0 0 0 0 0 %d 100 0 0 0 0 0 0\n"
        " etht0: %d 100 0 0 0 0 0 0 262144 100 0 0 0 0 0 0\n"
        " etht1: %d 100 3 4 0 0 0 0 131072 100 1 2 0 0 0 0\n"
        " etht2: %d 100 0 0 0 0 0 0 500 100 0 0 0 0 0 0\n"
        % (bond_rx, bond_tx, eth0_rx, eth1_rx, eth2_rx))
    (proc / "net" / "route").write_text(
        "Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT\n"
        "bondt0\t00000000\t0101A8C0\t0003\t0\t0\t0\t00000000\t0\t0\t0\n")
    (proc / "net" / "if_inet6").write_text("")
    (proc / "net" / "wireless").write_text("")
    (etc / "resolv.conf").write_text("nameserver 192.0.2.1\n")
    net_root = sysroot / "class" / "net"
    specs = {
        "bondt0": ("up", "2500", "00:11:22:33:44:55"),
        "etht0": ("up", "1000", "00:11:22:33:44:66"),
        "etht1": ("up", "1000", "00:11:22:33:44:77"),
        "etht2": ("up", "1000", "00:11:22:33:44:88"),
    }
    for name, (state, speed, mac) in specs.items():
        d = net_root / name
        d.mkdir(parents=True, exist_ok=True)
        (d / "operstate").write_text(state + "\n")
        (d / "speed").write_text(speed + "\n")
        (d / "address").write_text(mac + "\n")
    for slave in ("etht0", "etht1"):
        link = net_root / slave / "master"
        if link.exists() or link.is_symlink():
            link.unlink()
        os.symlink("../bondt0", str(link))
    # /sys/class/net 下的 bonding_masters 是文件而非网卡
    (net_root / "bonding_masters").write_text("bondt0\n")
    return SimpleNamespace(proc=proc, sys=sysroot, etc=etc)


def test_network_aggregate():
    print("[3] 网络多网卡聚合口径与错误/丢包")
    with tempfile.TemporaryDirectory(prefix="maibo-rr-net-") as tmp:
        paths = _write_net_fixture(Path(tmp), 3000, 1500, 1000, 2000)
        c = CoreCollector(paths)
        n1 = c._sample_network(1000)
        by = {i["name"]: i for i in n1["interfaces"]}
        check(set(by) == {"bondt0", "etht0", "etht1", "etht2"},
              "列出物理/聚合网卡（排除 lo 与 bonding_masters）")
        check(by["bondt0"]["aggregate"] is True and by["bondt0"]["slaves"] == ["etht0", "etht1"],
              "bondt0 识别为聚合口并列出成员")
        check(by["etht0"]["aggregate"] is False and by["etht0"]["master"] == "bondt0",
              "etht0 从属 bondt0")
        check(by["etht1"]["rx_errors"] == 3 and by["etht1"]["tx_errors"] == 1
              and by["etht1"]["rx_dropped"] == 4 and by["etht1"]["tx_dropped"] == 2,
              "解析从属口错误 / 丢包计数")
        check(n1["interface_count"] == 2 and n1["online_count"] == 2,
              "聚合口径：2 个接口（bondt0 + etht2）、2 个在线")
        check(n1["boot_rx_bytes"] == 3000 + 1000 and n1["boot_tx_bytes"] == 1500 + 500,
              "开机累计不重复计入从属口")
        check(n1["rx_mbps"] is None and n1["busiest"] is None, "首次采样无速率")

        # 第二次采样：bond 速率 = 成员合计（不叠加），etht2 无变化
        paths2 = _write_net_fixture(Path(tmp), 3000 + 1572864, 1500 + 393216,
                                    1000 + 1048576, 2000 + 524288)
        c.proc = paths2.proc
        c.sys = paths2.sys
        c.etc = paths2.etc
        n2 = c._sample_network(1001)
        check(n2["rx_mbps"] == 1.5 and n2["tx_mbps"] == 0.38,
              "总速率仅计 bondt0（1.5 / 0.375→0.38 MB/s），不叠加成员口")
        check(n2["rx_bytes_inc"] == 1572864 and n2["tx_bytes_inc"] == 393216,
              "窗口增量同样按聚合口径")
        check(n2["boot_rx_bytes"] == 3000 + 1572864 + 1000, "开机累计只加主接口")
        check(n2["busiest"]["name"] == "bondt0" and n2["busiest"]["mbps"] == 1.88,
              "最忙接口为 bondt0")
        by2 = {i["name"]: i for i in n2["interfaces"]}
        check(by2["etht0"]["rx_mbps"] == 1.0 and by2["etht1"]["rx_mbps"] == 0.5,
              "从属口自身速率仍可单独展示")


def test_real_device_regressions():
    print("[3b] 真机修复回归：drivetemp 映射 / NVMe 标签 / SATA 链路 / 序列号")
    with tempfile.TemporaryDirectory(prefix="maibo-rr-real-") as tmp:
        root = Path(tmp)
        proc, sysroot, etc, run = root / "proc", root / "sys", root / "etc", root / "run"
        for p in (proc, sysroot, etc, run):
            p.mkdir(parents=True)
        # SATA 盘：块设备在 .../0:0:0:0/block/sda；drivetemp 的 device 指向 .../0:0:0:0（路径不含 sda）
        devdir = sysroot / "devices" / "pci0000:00" / "0000:00:17.0" / "ata1" / \
            "host0" / "target0:0:0" / "0:0:0:0"
        blockdir = devdir / "block" / "sda"
        (blockdir / "queue").mkdir(parents=True)
        (blockdir / "device").mkdir()
        (blockdir / "size").write_text("1000\n")
        (blockdir / "dev").write_text("8:0\n")
        (blockdir / "queue" / "rotational").write_text("1\n")
        (blockdir / "device" / "model").write_text("WDC WD20EZRZ\n")
        (blockdir / "device" / "wwid").write_text("naa.50014ee264f3dd50\n")
        (sysroot / "block").mkdir(parents=True)
        os.symlink(str(blockdir), str(sysroot / "block" / "sda"))
        udev = run / "udev" / "data"
        udev.mkdir(parents=True)
        # 真机 udev 数据里 ID_SERIAL 行比 ID_SERIAL_SHORT 先出现，仍应优先短序列
        (udev / "b8:0").write_text(
            "E:ID_MODEL=WDC_WD20EZRZ\n"
            "E:ID_SERIAL=WDC_WD20EZRZ-00Z5HB0_WD-WCC4M3SZRAX3\n"
            "E:ID_SERIAL_SHORT=WD-WCC4M3SZRAX3\n")
        hw = sysroot / "class" / "hwmon" / "hwmon9"
        hw.mkdir(parents=True)
        (hw / "name").write_text("drivetemp\n")
        (hw / "temp1_input").write_text("24000\n")
        os.symlink(str(devdir), str(hw / "device"))
        # NVMe：temp1=Composite、temp2/3=Sensor 1/2
        nvdev = sysroot / "devices" / "nvme0n1"
        nvdev.mkdir(parents=True)
        os.symlink(str(nvdev), str(sysroot / "block" / "nvme0n1"))
        nv = sysroot / "class" / "hwmon" / "hwmon2"
        nv.mkdir(parents=True)
        (nv / "name").write_text("nvme\n")
        (nv / "temp1_input").write_text("30900\n")
        (nv / "temp1_label").write_text("Composite\n")
        (nv / "temp2_input").write_text("30900\n")
        (nv / "temp2_label").write_text("Sensor 1\n")
        (nv / "temp3_input").write_text("25900\n")
        (nv / "temp3_label").write_text("Sensor 2\n")
        os.symlink(str(nvdev), str(nv / "device"))
        # 上游 PCIe 控制器有速率，SATA 盘不应误用它
        ctrl = sysroot / "devices" / "pci0000:00" / "0000:00:17.0"
        (ctrl / "current_link_speed").write_text("8.0 GT/s PCIe\n")
        (ctrl / "current_link_width").write_text("1\n")

        # ACPI 温区（此前误标为「系统」「主板 2」）不展示；真正的 Super I/O 板载传感器保留为「主板」
        acpi = sysroot / "class" / "hwmon" / "hwmon7"
        acpi.mkdir(parents=True)
        (acpi / "name").write_text("acpitz\n")
        (acpi / "temp1_input").write_text("27800\n")
        (acpi / "temp2_input").write_text("30300\n")
        board_hw = sysroot / "class" / "hwmon" / "hwmon8"
        board_hw.mkdir(parents=True)
        (board_hw / "name").write_text("nct6775\n")
        (board_hw / "temp1_input").write_text("33000\n")
        (board_hw / "temp1_label").write_text("SYSTIN\n")
        # 0.1.23 F-01：其它类传感器 display_label 中文映射（不改存储主键 label）
        netdev = sysroot / "devices" / "pci0000:00" / "0000:02:00.0"
        netdev.mkdir(parents=True)
        (sysroot / "class" / "net" / "enp5s0").mkdir(parents=True)
        os.symlink(str(netdev), str(sysroot / "class" / "net" / "enp5s0" / "device"))
        wired = sysroot / "class" / "hwmon" / "hwmon20"
        wired.mkdir(parents=True)
        (wired / "name").write_text("r8169_0_100:00\n")
        (wired / "temp1_input").write_text("30000\n")
        os.symlink(str(netdev), str(wired / "device"))
        wifi = sysroot / "class" / "hwmon" / "hwmon21"
        wifi.mkdir(parents=True)
        (wifi / "name").write_text("mt7921_phy0\n")
        (wifi / "temp1_input").write_text("34000\n")
        mem = sysroot / "class" / "hwmon" / "hwmon22"
        mem.mkdir(parents=True)
        (mem / "name").write_text("spd5118\n")
        (mem / "temp1_input").write_text("38000\n")
        (mem / "temp2_input").write_text("37000\n")
        unk = sysroot / "class" / "hwmon" / "hwmon23"
        unk.mkdir(parents=True)
        (unk / "name").write_text("acme_xyz\n")
        (unk / "temp1_input").write_text("27000\n")

        paths = SimpleNamespace(proc=proc, sys=sysroot, etc=etc, run=run)
        c = CoreCollector(paths)
        s = c._scan_sensors(wake_hdd=True)
        by_label = {it["label"]: it for it in s["items"]}
        check("硬盘 · sda" in by_label and by_label["硬盘 · sda"]["disk"] == "sda",
              "drivetemp 通过块设备祖先路径映射到 sda")
        check(by_label["硬盘 · sda"]["temp_c"] == 24.0 and s["_disk_temps"].get("sda") == 24.0,
              "sda 温度进入传感器与盘温字典")
        check("NVMe · nvme0n1" in by_label
              and "NVMe · nvme0n1 · 传感器 1" not in by_label
              and "NVMe · nvme0n1 · 传感器 2" not in by_label
              and sum(1 for it in s["items"] if it["kind"] == "nvme") == 1
              and by_label["NVMe · nvme0n1"]["temp_c"] == 30.9
              and s["count"] == len(s["items"]),
              "NVMe 每盘只保留 1 条主盘温（优先 Composite），辅助传感器不重复进入清单")
        check("系统" not in by_label and "主板 2" not in by_label
              and all(it["kind"] != "system" for it in s["items"]),
              "ACPI 温区不再以「系统」「主板 2」身份进入传感列表")
        check(by_label.get("主板", {}).get("kind") == "board"
              and by_label["主板"]["temp_c"] == 33.0,
              "真正的 Super I/O 主板温感保留为「主板」")
        dmap = {it["label"]: it.get("display_label") for it in s["items"] if it["kind"] == "other"}
        check(dmap.get("mt7921_phy0 1") == "无线网卡"
              and dmap.get("r8169_0_100:00 1") == "有线网卡 enp5s0"
              and dmap.get("spd5118 1") == "内存条 1" and dmap.get("spd5118 2") == "内存条 2"
              and dmap.get("acme_xyz 1") == "其它温度传感器 1",
              "F-01：其它传感器 display_label 映射为无线网卡 / 有线网卡（接口名）/ 内存条（多根编号）/ 其它温度传感器 N")
        check(all(it.get("display_label") for it in s["items"]),
              "F-01：每条传感器都带 display_label（非其它项与 label 相同）")
        check(any(it["label"] == "r8169_0_100:00 1" for it in s["items"]),
              "F-01：label 主键保持原样，历史与 maibo-sensor-vis 不断档")
        meta = c._load_disks_meta()
        check(meta["sda"]["serial"] == "WD-WCC4M3SZRAX3", "SATA 序列号优先 udev ID_SERIAL_SHORT")
        check(meta["sda"]["link"] is None, "SATA 盘不误用上游 PCIe 控制器速率")
        # /sys/class/ata_link/linkN/sata_spd 兜底
        al = ctrl / "ata1" / "link1"
        al.mkdir(parents=True)
        (al / "sata_spd").write_text("6.0 Gbps\n")
        (sysroot / "class" / "ata_link").mkdir(parents=True)
        os.symlink(str(al), str(sysroot / "class" / "ata_link" / "link1"))
        c._disks_meta = None
        meta2 = c._load_disks_meta()
        check(meta2["sda"]["link"] == "SATA 6.0 Gbps", "通过 /sys/class/ata_link 读取 SATA 速率")


def test_entities():
    print("[4] 实体接口 iface / gpu / npu")
    mon = Monitor.__new__(Monitor)
    mon._lock = threading.Lock()
    mon._snapshot = {
        "loading": False,
        "network": {"interfaces": [
            {"name": "bond0", "aggregate": True, "slaves": ["eth0", "eth1"]},
        ]},
        "gpu": {"available": True, "count": 1, "busy": 12.0, "temp_c": 45.0,
                "items": [{"index": 0, "pci": "0000:00:03.0", "model": "AMD 显卡"}]},
        "npu": {"available": True, "count": 1, "busy": 30.0,
                "items": [{"index": 0, "pci": "0000:00:04.0", "model": "Intel NPU"}]},
    }
    r = mon.entity("iface", "bond0")
    check(r and r["kind"] == "iface" and r["iface"]["slaves"] == ["eth0", "eth1"], "iface 实体")
    check(mon.entity("iface", "eth0") is None, "未知网卡返回 None")
    g = mon.entity("gpu", "0")
    check(g and g["kind"] == "gpu" and g["item"]["model"] == "AMD 显卡"
          and g["accel"]["busy"] == 12.0, "gpu 按序号匹配并带 accel 摘要")
    gp = mon.entity("gpu", "0000:00:03.0")
    check(gp and gp["id"] == "0", "gpu 按 PCI 地址匹配")
    n = mon.entity("npu", "0")
    check(n and n["kind"] == "npu" and n["item"]["model"] == "Intel NPU", "npu 实体")
    check(mon.entity("gpu", "9") is None, "不存在的设备返回 None")


class _FakeMon:
    def __init__(self):
        self.calls = []

    def snapshot(self):
        return {"loading": False, "ts": 1}

    def alerts_query(self, days=30, limit=100, offset=0, date=None, rules=None, month=None,
                     year=None, only_call=False):
        self.calls.append(("alerts", days, limit, offset))
        return {"days": days, "limit": limit, "offset": offset, "events": [],
                "daily": [], "summary": {}, "has_more": False}

    def notifications(self, limit=50, offset=0):
        self.calls.append(("notif", limit, offset))
        return {"items": [], "total": 0, "unread_count": 0,
                "limit": limit, "offset": offset, "has_more": False}

    def mark_notifications_read(self, ids=None, all=False):
        self.calls.append(("read", ids, all))
        return {"marked": 1 if all else len(ids or []), "unread_count": 0}

    def entity(self, kind, ident, now=None, admin=False):
        self.calls.append(("entity", kind, ident))
        if kind in ("iface", "gpu", "npu"):
            return {"kind": kind, "id": ident}
        return None


def _http(opener, port, method, path, body=None, headers=None):
    url = "http://127.0.0.1:%d/app/com-silasspace-maibo%s" % (port, path)
    data = None
    hdrs = dict(headers or {})
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        hdrs.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
    try:
        with opener.open(req, timeout=5) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8")
        try:
            return e.code, json.loads(raw)
        except ValueError:
            return e.code, raw


def test_http_routes():
    print("[5] HTTP 路由（告警 / 通知 / 实体）")
    fake = _FakeMon()
    httpd = maibo_server.ThreadingDevHTTPServer(("127.0.0.1", 0), maibo_server.MaiboHandler)
    httpd.monitor = fake
    httpd.dev_mode = True
    httpd.gateway_prefix = "/app/com-silasspace-maibo"
    httpd.www_dir = ROOT / "package" / "app" / "www"
    port = httpd.server_address[1]
    th = threading.Thread(target=httpd.serve_forever,
                          kwargs={"poll_interval": 0.05}, daemon=True)
    th.start()
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        st, body = _http(opener, port, "GET", "/api/alerts?days=365&limit=999&offset=-3")
        check(st == 200 and body["days"] == 365 and body["limit"] == 500
              and body["offset"] == 0, "GET /api/alerts 解析并夹紧参数")
        _http(opener, port, "GET", "/api/alerts?days=abc&limit=abc&offset=abc")
        check(fake.calls[-1] == ("alerts", 30, 100, 0), "非法查询参数回退默认值")
        _http(opener, port, "GET", "/api/alerts?days=0&limit=0")
        check(fake.calls[-1] == ("alerts", 1, 1, 0), "days / limit 下限")
        _http(opener, port, "GET", "/api/alerts?days=999")
        check(fake.calls[-1][1] == 365, "days 上限 365")

        st, body = _http(opener, port, "GET", "/api/notifications?limit=999&offset=-5")
        check(st == 200 and body["limit"] == 200 and body["offset"] == 0,
              "GET /api/notifications 夹紧 limit / offset")
        _http(opener, port, "GET", "/api/notifications?limit=abc")
        check(fake.calls[-1] == ("notif", 50, 0), "通知非法 limit 回退 50")

        st, body = _http(opener, port, "POST", "/api/notifications/read", {"all": True})
        check(st == 200 and body["marked"] == 1 and fake.calls[-1] == ("read", None, True),
              "POST 全部已读")
        st, body = _http(opener, port, "POST", "/api/notifications/read", {"ids": [1, 2]})
        check(st == 200 and fake.calls[-1] == ("read", [1, 2], False), "POST 指定 ids 已读")
        st, body = _http(opener, port, "POST", "/api/notifications/read", {"ids": []})
        check(st == 400, "空 ids 返回 400")
        st, body = _http(opener, port, "POST", "/api/notifications/read", {"ids": [True]})
        check(st == 400, "布尔值 ids 返回 400")
        st, body = _http(opener, port, "POST", "/api/notifications/read", {"ids": "x"})
        check(st == 400, "非数组 ids 返回 400")
        st, body = _http(opener, port, "POST", "/api/notifications/read", {"ids": [1] * 501})
        check(st == 400, "超过 500 个 ids 返回 400")
        st, body = _http(opener, port, "POST", "/api/settings", {"a": 1})
        check(st == 405, "其它 POST 返回 405")

        for kind, ident in (("iface", "bond0"), ("gpu", "0"), ("npu", "0000:00:03.0")):
            st, body = _http(opener, port, "GET", "/api/entity/%s/%s" % (kind, ident))
            check(st == 200 and body["kind"] == kind, "GET /api/entity/%s/%s" % (kind, ident))
        st, body = _http(opener, port, "GET", "/api/entity/bogus/x")
        check(st == 400, "未知实体类型返回 400")
        st, body = _http(opener, port, "GET", "/api/entity/alert/12")
        check(st == 404, "实体不存在返回 404")

        # 非 dev 模式：缺少网关头返回 401，带身份头可访问
        httpd.dev_mode = False
        st, body = _http(opener, port, "GET", "/api/notifications")
        check(st == 401, "非 dev 模式缺少身份头返回 401")
        st, body = _http(opener, port, "GET", "/api/notifications",
                         headers={"X-Trim-Userid": "1000"})
        check(st == 200, "带 X-Trim-Userid 可访问")
    finally:
        httpd.shutdown()
        httpd.server_close()
        th.join(timeout=2)


def test_platform_config_api():
    print("[6] fnOS 平台配置 API 与进程 CPU 排行")
    import socket
    from maibo import collectors as collectors_mod
    check(collectors_mod._decode_chunked(b"5\r\nhello\r\n0\r\n\r\n") == b"hello",
          "chunked 响应解码")
    procs = [
        {"pid": 3, "name": "kthreadd", "cpu_pct": 0.0, "mem_bytes": 0},
        {"pid": 2, "name": "nginx", "cpu_pct": 0.0, "mem_bytes": 10 * MIB},
        {"pid": 1, "name": "busy", "cpu_pct": 12.5, "mem_bytes": MIB},
    ]
    top = collectors_mod._select_top_cpu(procs)
    check([p["name"] for p in top] == ["busy", "nginx"],
          "空闲时 top_cpu 仍含 0% 但有内存占用的进程")
    check(all(p["name"] != "kthreadd" for p in top), "CPU 与内存均为 0 的进程不入榜")

    old_sys_ver = os.environ.pop("TRIM_SYS_VERSION", None)
    try:
        os.environ["TRIM_SYS_VERSION"] = "  1.2.1202  "
        check(collectors_mod._read_fnos_version() == "1.2.1202",
              "TRIM_SYS_VERSION 优先于平台配置 API")
    finally:
        if old_sys_ver is None:
            os.environ.pop("TRIM_SYS_VERSION", None)
        else:
            os.environ["TRIM_SYS_VERSION"] = old_sys_ver

    # macOS 的 AF_UNIX 路径上限约 104 字节，临时目录过长时改用项目 .tmp 下的短名
    sock_dir = ROOT / ".tmp"
    sock_dir.mkdir(parents=True, exist_ok=True)
    sock_path = os.path.join(str(sock_dir), "mapi-%d.sock" % os.getpid())
    srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    seen = {}
    old_tok = os.environ.pop("TRIM_API_TOKEN", None)
    old_sock = os.environ.pop("MAIBO_API_SOCKET", None)

    def serve():
        conn, _ = srv.accept()
        data = b""
        while b"\r\n\r\n" not in data:
            chunk = conn.recv(4096)
            if not chunk:
                break
            data += chunk
        head, _, rest = data.partition(b"\r\n\r\n")
        length = 0
        for line in head.split(b"\r\n")[1:]:
            key, _, val = line.partition(b":")
            if key.strip().lower() == b"content-length":
                length = int(val.strip() or b"0")
        while len(rest) < length:
            chunk = conn.recv(4096)
            if not chunk:
                break
            rest += chunk
        try:
            seen["req"] = json.loads(rest.decode("utf-8", "replace"))
        except ValueError:
            seen["req"] = {}
        seen["auth"] = b"authorization: bearer test-token" in head.lower()
        body = json.dumps({
            "reqId": "1", "code": 0, "msg": "",
            "data": {"systemLanguage": "zh-CN", "systemVersion": "1.2.1202"},
        }).encode("utf-8")
        chunked = (b"%x\r\n" % len(body)) + body + b"\r\n0\r\n\r\n"
        conn.sendall(
            b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n"
            b"Transfer-Encoding: chunked\r\nConnection: close\r\n\r\n" + chunked)
        conn.close()

    try:
        srv.bind(sock_path)
        srv.listen(1)
        th = threading.Thread(target=serve, daemon=True)
        th.start()
        check(collectors_mod._fetch_platform_system_version() is None,
              "缺少 TRIM_API_TOKEN 时返回 None")
        os.environ["TRIM_API_TOKEN"] = "test-token"
        os.environ["MAIBO_API_SOCKET"] = sock_path
        ver = collectors_mod._fetch_platform_system_version()
        th.join(timeout=2)
        check(ver == "1.2.1202", "读取 systemVersion 成功")
        check(seen.get("req", {}).get("req") == "trim.system.getPlatformConfig",
              "请求 req 为 trim.system.getPlatformConfig")
        check(seen.get("auth") is True, "请求携带 Authorization Bearer token")
    finally:
        srv.close()
        try:
            os.unlink(sock_path)
        except OSError:
            pass
        if old_tok is None:
            os.environ.pop("TRIM_API_TOKEN", None)
        else:
            os.environ["TRIM_API_TOKEN"] = old_tok
        if old_sock is None:
            os.environ.pop("MAIBO_API_SOCKET", None)
        else:
            os.environ["MAIBO_API_SOCKET"] = old_sock


if __name__ == "__main__":
    test_alerts_range_paging()
    test_notifications()
    test_network_aggregate()
    test_real_device_regressions()
    test_entities()
    test_http_routes()
    test_platform_config_api()
    print("ALL PASS (%d checks)" % PASS)
