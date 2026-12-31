#!/usr/bin/env python3
"""0.6.0 机械硬盘休眠保护、颜色语义与进程 / 网络列表回归测试（不依赖真机、不访问外网）。

覆盖：
1. 配置：collect.wake_hdd 默认关闭、布尔校验、旧配置补齐
2. 采集器：默认关闭时不读未知 / 休眠机械盘温度与 SMART，显示状态不伪造
3. 采集器：近期 I/O 证明活跃后可读；明确 sysfs 休眠显示已休眠
4. 采集器：开启允许唤醒后温度 / SMART 限频到 60 秒，SMART 命令去掉 -n standby
5. SMART 解析：休眠结果带 asleep / power_state
6. 前端静态：方向色 --rx / --tx、基线峰值标签、共享品牌图标、进程面板扁平化、网络容器表 6 列、休眠展示

运行：python3 tests/test_0_6_hdd.py
"""
import json
import os
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "package" / "app"))

from maibo import collectors as coll_mod  # noqa: E402
from maibo.collectors import CoreCollector, _parse_smartctl_output  # noqa: E402
from maibo.config import DEFAULT_SETTINGS, sanitize_settings  # noqa: E402

PASS = 0


def check(cond, msg):
    global PASS
    if not cond:
        raise AssertionError(msg)
    PASS += 1
    print("  PASS", msg)


def _diskstats_line(name, sec_r=0, sec_w=0, ticks=0):
    parts = ["8", "0", name] + ["0"] * 17
    parts[5] = str(sec_r)
    parts[9] = str(sec_w)
    parts[12] = str(ticks)
    return " ".join(parts) + "\n"


def _make_fixture(tmp):
    root = Path(tmp)
    proc, sysroot, etc, run = root / "proc", root / "sys", root / "etc", root / "run"
    for p in (proc, sysroot, etc, run):
        p.mkdir(parents=True)
    (proc / "mounts").write_text("")
    (proc / "diskstats").write_text(_diskstats_line("sda"))
    blockdir = sysroot / "devices" / "pci0000:00" / "ata1" / "block" / "sda"
    (blockdir / "queue").mkdir(parents=True)
    (blockdir / "device" / "power").mkdir(parents=True)
    (blockdir / "size").write_text("1000\n")
    (blockdir / "queue" / "rotational").write_text("1\n")
    (blockdir / "device" / "model").write_text("WDC WD20EZRZ\n")
    (sysroot / "block").mkdir(parents=True)
    os.symlink(str(blockdir), str(sysroot / "block" / "sda"))
    hw = sysroot / "class" / "hwmon" / "hwmon9"
    hw.mkdir(parents=True)
    (hw / "name").write_text("drivetemp\n")
    (hw / "temp1_input").write_text("24000\n")
    os.symlink(str(blockdir), str(hw / "device"))
    paths = SimpleNamespace(proc=proc, sys=sysroot, etc=etc, run=run)
    return root, proc, blockdir, paths


def test_config():
    print("[1] 配置：wake_hdd 默认关闭与校验")
    check(DEFAULT_SETTINGS["collect"].get("wake_hdd") is False,
          "DEFAULT_SETTINGS.collect.wake_hdd 默认关闭")
    s = sanitize_settings({"refresh_interval": 2})
    check(s["collect"].get("wake_hdd") is False,
          "旧配置未含 wake_hdd 时补齐为关闭")
    s = sanitize_settings({"collect": {"wake_hdd": True}})
    check(s["collect"]["wake_hdd"] is True,
          "允许显式开启 wake_hdd")
    ok = False
    try:
        sanitize_settings({"collect": {"wake_hdd": "yes"}})
    except ValueError:
        ok = True
    check(ok, "wake_hdd 非布尔值被拒绝")


def test_default_wake_off():
    print("[2] 默认关闭：未知 / 休眠机械盘不读温度与 SMART")
    with tempfile.TemporaryDirectory(prefix="maibo-hdd-") as tmp:
        root, proc, blockdir, paths = _make_fixture(tmp)
        c = CoreCollector(paths)
        t0 = 1700000000.0
        s = c._scan_sensors(wake_hdd=False, now=t0)
        item = next((it for it in s["items"] if it["label"] == "硬盘 · sda"), None)
        check(item is not None and item["temp_c"] is None and item.get("temp_skipped") is True
              and item.get("power_state") == "unknown" and item.get("asleep") is False,
              "无近期 I/O 证据时不下发机械盘温度，标记未读取 / unknown")
        check(s["_disk_temps"] == {} and s["disk_max"] is None,
              "跳过的机械盘不进入盘温字典与最高温度")
        st = c._sample_storage(t0, s, with_smart=False, wake_hdd=False)
        d = st["disks"][0]
        check(d["temp_c"] is None and d["temp_skipped"] is True and d["asleep"] is False
              and d["power_state"] == "unknown" and st.get("wake_hdd") is False,
              "存储快照保留电源 / 跳过标记且不伪造已休眠")

        # 明确 sysfs 休眠：显示已休眠，且不启动 SMART 探测线程
        (blockdir / "device" / "power" / "runtime_status").write_text("suspended\n")
        s2 = c._scan_sensors(wake_hdd=False, now=t0 + 2)
        item2 = next(it for it in s2["items"] if it["label"] == "硬盘 · sda")
        check(item2["temp_c"] is None and item2.get("asleep") is True
              and item2.get("power_state") == "sleeping",
              "sysfs 明确 suspended → 传感项显示已休眠")
        st2 = c._sample_storage(t0 + 2, s2, with_smart=True, wake_hdd=False)
        d2 = st2["disks"][0]
        smart = st2["smart"]
        check(d2["asleep"] is True and d2["power_state"] == "sleeping",
              "存储快照标记已休眠")
        sd = (smart.get("disks") or {}).get("sda") or {}
        check(sd.get("skipped") is True and sd.get("asleep") is True
              and "休眠" in (sd.get("error") or ""),
              "休眠机械盘的 SMART 合并为跳过说明")
        check(c._smart_thread is None and smart.get("pending") is False,
              "全部机械盘休眠时不启动 SMART 探测线程")
        check("休眠" in (smart.get("reason") or ""),
              "SMART 总结说明休眠而不是误报需要权限")


def test_active_io_and_wake_on():
    print("[3] 近期 I/O 与允许唤醒")
    with tempfile.TemporaryDirectory(prefix="maibo-hdd2-") as tmp:
        root, proc, blockdir, paths = _make_fixture(tmp)
        c = CoreCollector(paths)
        t0 = 1700000000.0
        c._refresh_hdd_activity(t0)
        (proc / "diskstats").write_text(_diskstats_line("sda", sec_r=10, sec_w=20, ticks=5))
        c._refresh_hdd_activity(t0 + 1)
        s = c._scan_sensors(wake_hdd=False, now=t0 + 2)
        item = next(it for it in s["items"] if it["label"] == "硬盘 · sda")
        check(item["temp_c"] == 24.0 and s["_disk_temps"].get("sda") == 24.0,
              "近期有 I/O 证据的机械盘允许读取温度")
        st = c._sample_storage(t0 + 2, s, with_smart=False, wake_hdd=False)
        check(st["disks"][0]["power_state"] == "active",
              "有 I/O 证据时电源状态为活跃")

        # 允许唤醒：即使没有 I/O 也读温度，但 60 秒内使用缓存
        c2 = CoreCollector(paths)
        s_wake = c2._scan_sensors(wake_hdd=True, now=t0)
        item_w = next(it for it in s_wake["items"] if it["label"] == "硬盘 · sda")
        check(item_w["temp_c"] == 24.0,
              "开启允许唤醒后可直接读取机械盘温度")
        (Path(tmp) / "sys" / "class" / "hwmon" / "hwmon9" / "temp1_input").write_text("30000\n")
        s_wake2 = c2._scan_sensors(wake_hdd=True, now=t0 + 1)
        item_w2 = next(it for it in s_wake2["items"] if it["label"] == "硬盘 · sda")
        check(item_w2["temp_c"] == 24.0,
              "允许唤醒时 60 秒内复用缓存，不跟随 2 秒采样反复读盘")
        s_wake3 = c2._scan_sensors(wake_hdd=True, now=t0 + 61)
        item_w3 = next(it for it in s_wake3["items"] if it["label"] == "硬盘 · sda")
        check(item_w3["temp_c"] == 30.0,
              "满 60 秒后重新读取机械盘温度")


def test_smart_probe_command_and_parse():
    print("[4] SMART 命令与解析")
    r = _parse_smartctl_output(json.dumps({
        "smartctl": {"exit_status": 2, "messages": [{"string": "Device is in STANDBY mode"}]},
    }), 2)
    check(r.get("asleep") is True and r.get("power_state") == "sleeping",
          "SMART 休眠结果带 asleep / power_state")
    r2 = _parse_smartctl_output(json.dumps({"smartctl": {"exit_status": 0}, "power_mode": "STANDBY"}), 2)
    check(r2.get("asleep") is True, "power_mode STANDBY 归类休眠")

    with tempfile.TemporaryDirectory(prefix="maibo-hdd3-") as tmp:
        root, proc, blockdir, paths = _make_fixture(tmp)
        c = CoreCollector(paths)
        c._find_smartctl = lambda: "/usr/bin/smartctl"
        calls = []

        class FakeProc:
            returncode = 0
            stderr = ""
            stdout = json.dumps({"smartctl": {"exit_status": 0}, "smart_status": {"passed": True}})

        orig = coll_mod.subprocess.run

        def fake_run(cmd, **kw):
            calls.append(list(cmd))
            return FakeProc()

        coll_mod.subprocess.run = fake_run
        try:
            c._hdd_power.clear()
            res_off = c._probe_smart_sync(["sda"], wake_hdd=False)
            res_on = c._probe_smart_sync(["sda"], wake_hdd=True)
        finally:
            coll_mod.subprocess.run = orig
        check(len(calls) == 2 and "-n" in calls[0] and "standby" in calls[0],
              "默认关闭时 SMART 探测仍带 -n standby")
        check("-n" not in calls[1] and "standby" not in calls[1],
              "允许唤醒时 SMART 探测不带 -n standby（允许读取并可能唤醒）")
        info = (res_on.get("disks") or {}).get("sda") or {}
        check(info.get("ok") is True and info.get("power_state") == "active"
              and (res_off.get("disks") or {}).get("sda", {}).get("ok") is True,
              "SMART 成功结果标记 active")


def test_frontend_static():
    print("[5] 前端静态断言")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
    css = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")
    html = (ROOT / "package" / "app" / "www" / "index.html").read_text(encoding="utf-8")

    check("--rx:" in css and "--tx:" in css
          and "--cpu-ink" not in css and "--net-ink" not in css and "--disk-ink" not in css,
          "方向 token --rx / --tx 就位，撤掉旧 ink 借用")
    check(".c-rx {" in css and ".c-tx {" in css
          and "border-left: 1px dashed" in css and ".btl-peaklabel" in css
          and "曲线为每分钟平均，标记为区间瞬时峰值" in js,
          "方向分类色与基线峰值常显标签 / 真虚线 / 读图说明就位")
    for slug in ("docker", "postgresql", "redis", "nginx", "mysql", "mariadb", "mongodb",
                 "jellyfin", "homeassistant", "qbittorrent", "nextcloud"):
        check(('id="i-b-%s"' % slug) in html, "内联品牌图标存在：%s" % slug)
    check("function procIconInfo(" in js and "function procAvatarHtml(" in js
          and "is-brand" in css and "fill: currentColor" in css
          and "procHueClass" not in js and "procInitial" not in js and "PROC_HUES" not in js,
          "共享单色图标库替换随机彩底首字母")
    check("function procMultiGroups(" in js and 'class="pg-row is-flat"' in js
          and "主进程" in js and "子进程" in js and "pg-pid" in js
          and "'<span class=\"tag\">' + kindLabel" not in js
          and ".pg-caret.is-blank" in css,
          "进程面板：单进程组扁平化、组行去种类胶囊、同名父子显示主 / 子进程")
    check("function renderNetBoxes(ctx)" in js and "data-netbox-toggle=" in js
          and "bnet-child" in js and "bnet-dl" in js
          and "container:' + shortId" in js.replace("'container:' + shortId", "container:' + shortId")
          and "最忙的容器应用" in html and "netBoxBusiestBtn" in html
          and "netWeekCard" in html and "netBusiestBtn" in html
          and "netMonthVal" not in html and "netMonthVal" not in js,
          "网络页 4 卡 + 最忙接口摘要 + 容器网络 6 列表与按需展开进程")
    check("data-collect=\"wake_hdd\"" in html
          and "允许唤醒休眠硬盘" in html and "系统或其他程序仍可能唤醒硬盘" in html
          and "wake_hdd: false" in js and "s.collect && s.collect.wake_hdd" in js,
          "设置 → 采集新增允许唤醒休眠硬盘（默认关闭 + 边界文案）")
    check("function diskAsleep(" in js and "function diskSleepTxt(" in js
          and "if (asleep) return '已休眠';" in js and "if (skipped) return '休眠中';" in js
          and "休眠中，为避免唤醒未读取 SMART" in js
          and "未读取（防止唤醒）" not in js and "暂未获取温度" in js
          and "temp_skipped" in js and ".drv-val b.is-muted" in css
          and ".t-disc .tcell-main.is-muted" in css,
          "存储 / 抽屉 / 传感页统一显示已休眠与休眠中，不再显示未读取")
    check("function dminiHtml(iconId, cls, label, value, unit, sub, extraCls, subHtml)" in js
          and ".dm-sub .dm-dir.dl" in css and ".dm-sub .dm-dir.ul" in css,
          "抽屉网络流量 tile 方向色与磁盘读写方向色统一")


def main():
    test_config()
    test_default_wake_off()
    test_active_io_and_wake_on()
    test_smart_probe_command_and_parse()
    test_frontend_static()
    print("ALL PASS (%d checks)" % PASS)


if __name__ == "__main__":
    main()
