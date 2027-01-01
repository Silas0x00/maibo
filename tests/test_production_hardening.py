#!/usr/bin/env python3
"""0.1.17 生产级可交付整改的独立回归测试（不依赖真机、不写仓库文件）。

覆盖：
1. 数据口径与文案一致性（D-01–D-14）
2. 请求失败显式错误态、重试与快照过期判断（E-01–E-06）
3. 设置行为与文案一致性（S-01–S-11）
4. 交互与可访问性（A-01–A-08）
5. 后端健壮性运行时复现（B-01–B-10）
6. CSS 动效 / 主题 token 落地（V-01）
7. 版本号五处同步与 manifest changelog（D-14）

运行：python3 tests/test_production_hardening.py
"""
import json
import logging
import os
import re
import sqlite3
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "package" / "app"))

from maibo.alerts import AlertEngine, MAX_EVENT_ID, WINDOW_KEEP  # noqa: E402
from maibo.collectors import CoreCollector, CLK_TCK  # noqa: E402
from maibo.config import Paths  # noqa: E402
from maibo.docker_client import DockerError, DockerPoller  # noqa: E402
from maibo.history import (History, _local_midnight, is_corrupt_db_error,  # noqa: E402
                           quarantine_corrupt_db)
import server as maibo_server  # noqa: E402

PASS = 0

JS_PATH = ROOT / "package" / "app" / "www" / "maibo.js"
HTML_PATH = ROOT / "package" / "app" / "www" / "index.html"
CSS_PATH = ROOT / "package" / "app" / "www" / "maibo.css"
ENGINE_PATH = ROOT / "package" / "app" / "maibo" / "engine.py"
RULES_PATH = ROOT / "package" / "app" / "maibo" / "rules.py"
COLLECTORS_PATH = ROOT / "package" / "app" / "maibo" / "collectors.py"
HISTORY_PATH = ROOT / "package" / "app" / "maibo" / "history.py"
MANIFEST_PATH = ROOT / "package" / "manifest"
INIT_PATH = ROOT / "package" / "app" / "maibo" / "__init__.py"
MAIN_SH_PATH = ROOT / "package" / "cmd" / "main"

JS = JS_PATH.read_text(encoding="utf-8")
HTML = HTML_PATH.read_text(encoding="utf-8")
CSS = CSS_PATH.read_text(encoding="utf-8")
ENGINE = ENGINE_PATH.read_text(encoding="utf-8")
RULES = RULES_PATH.read_text(encoding="utf-8")
COLLECTORS = COLLECTORS_PATH.read_text(encoding="utf-8")
HISTORY = HISTORY_PATH.read_text(encoding="utf-8")
MANIFEST = MANIFEST_PATH.read_text(encoding="utf-8")
INIT = INIT_PATH.read_text(encoding="utf-8")
MAIN_SH = MAIN_SH_PATH.read_text(encoding="utf-8")
SPEC = (ROOT / "docs" / "ui-spec.md").read_text(encoding="utf-8")


def check(cond, msg):
    global PASS
    if not cond:
        raise AssertionError(msg)
    PASS += 1
    print("  PASS", msg)


# ---------------------------------------------------------------- D 数据口径

def test_data_consistency():
    print("[D] 数据口径与文案一致性（D-01–D-14）")
    # D-01 区间峰值不重复百分号
    check("setText('tpCpuVal', pCpu.v == null ? '—' : fmtPct0(pCpu.v));" in JS
          and "setText('tpMemVal', pMem.v == null ? '—' : fmtPct0(pMem.v));" in JS
          and "fmtPct0(pCpu.v) + '%'" not in JS
          and "fmtPct0(pMem.v) + '%'" not in JS,
          "D-01 概览区间峰值 CPU / 内存只带一个 %")
    # D-02 持续中与近 24 小时累计口径（0.1.29 方案 A：只改文案，健康卡已删）
    check("持续中与近 24 小时" in SPEC
          and "持续中与近 24 小时" in (ROOT / "package" / "app" / "www" / "index.html").read_text(encoding="utf-8")
          and 'al-kpi-sub">持续中与近 24 小时' in (ROOT / "package" / "app" / "www" / "index.html").read_text(encoding="utf-8")
          and "card-health" not in JS and "id=\"health\"" not in (ROOT / "package" / "app" / "www" / "index.html").read_text(encoding="utf-8"),
          "D-02 值得关注口径文案统一为「持续中与近 24 小时」，系统健康卡已移除")
    # D-03 今日网络收发合计，与周 / 月一致（0.5.0 起可计量指标按 0 口径，合计关系不变）
    check("fmtBytes(num0(net.today_rx_bytes) + num0(net.today_tx_bytes))" in JS
          or "fmtBytes((Number(net.today_rx_bytes) || 0) + (Number(net.today_tx_bytes) || 0))" in JS,
          "D-03 概览网络「今日」为收发合计")
    # D-04 容器抽屉内存占比用宿主总内存作分母
    check("var memPct = (sn.memTotal > 0 && it.mem_bytes != null) ? (it.mem_bytes / sn.memTotal * 100) : null;" in JS
          and "it.mem_pct != null ? it.mem_pct :" not in JS,
          "D-04 容器抽屉内存占比与容器列表同源（宿主总内存）")
    # D-05 能力表传感器列表超出 5 个追加「等」
    check('sensor_names += " 等"' in ENGINE and "if n_sensors > 5:" in ENGINE,
          "D-05 传感器能力描述超过 5 个时追加「等」")
    # D-06 计数类规则值取整
    check("if (unit === '个成员' || unit === '项异常') return fmtNum(v, 0) + ' ' + unit;" in JS,
          "D-06 计数类规则值（个成员 / 项异常）显示整数")
    # D-07 存储摘要把 readonly / offline 也计入异常
    check("a.state === 'offline'" in JS
          and "a.state === 'readonly' && !a.degraded" in JS
          and "' 个离线</span>'" in JS and "' 个写保护</span>'" in JS
          and "return !offline.length && !degraded.length && !readonly.length && !syncing.length;" in JS,
          "D-07 存储摘要异常判定与 arrayStatus 对齐（含离线 / 写保护）")
    # D-08 概览存储与存储页口径一致（均不含系统盘）
    check("function storagePoolUsage(st)" in JS
          and "var ovPool = storagePoolUsage(st);" in JS
          and "均按数据存储空间合计、不含系统盘" in JS,
          "D-08 概览存储卡与存储页容量卡同口径并写入说明")
    # D-09 运行时长不足 1 分钟显示秒
    check("if (m > 0) return m + ' 分钟';" in JS and "return sec + ' 秒';" in JS,
          "D-09 运行时长不足 1 分钟显示秒级读数")
    # D-10 NVMe 大小写统一
    check('"NVMe" if cls == "nvme" else cls.upper()' in RULES
          and "(cls === 'nvme' ? 'NVMe' : cls.toUpperCase())" in JS
          and "cls.toUpperCase() + '）'" not in JS,
          "D-10 前后端硬盘类型 NVMe 大小写统一")
    # D-11 端口归属按层级表达（容器 / 进程 / 系统账号 / 未识别归属）
    check("未识别归属" in JS and "未识别归属" in HTML
          and "未知归属" not in JS and "未知归属" not in HTML and "归属未知" not in JS,
          "D-11 端口归属按层级表达，未识别时统一为「未识别归属」")
    # D-12 最近时间拼装不再出现「最近 刚刚」
    check("subParts.push('最近告警 ' + timeAgo(ovSummary.last_event_ts, now));" in JS
          and "'最近 ' + timeAgo(" not in JS,
          "D-12 告警总览最近时间不出现「最近 刚刚」")
    # D-13 日期格式统一（无空格）且跨年保留时分
    check("return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + hm;" in JS
          and "var sameY = d.getFullYear() === new Date().getFullYear();" in JS
          and "(d.getMonth() + 1) + ' 月 ' +" not in JS,
          "D-13 日期时间格式统一，跨年保留年月日与时分")
    # D-14 manifest changelog 无重复版本前缀（具体版本由 test_version_sync 校验）
    check("0.1.16：0.1.16：" not in MANIFEST, "D-14 manifest 历史 changelog 重复前缀已清理")


# ---------------------------------------------------------------- E 可观测性

def test_observability_static():
    print("[E] 请求失败显式错误态、重试与过期判断（E-01–E-06）")
    # E-01 告警记录失败错误态 + 重试
    check("alertsError: ''" in JS and 'data-empty-act="retry-alerts"' in JS
          and "告警记录读取失败" in JS and "告警记录更新失败" in JS,
          "E-01 告警记录读取失败显示错误态与重试，不再伪装空态")
    # E-02 热力图失败错误态 + 重试
    check("heatError: ''" in JS and 'data-empty-act="retry-heat"' in JS
          and "年度告警日历读取失败" in JS,
          "E-02 年度告警日历读取失败显示错误态与重试")
    # E-03 通知失败错误态 + 重试
    check("notifError: ''" in JS and "data-notif-retry" in JS
          and "通知读取失败" in JS and "通知更新失败" in JS,
          "E-03 通知读取失败显示错误态与重试")
    # E-04 历史失败错误态 + 重试
    check("historyError: ''" in JS and "data-retry-history" in JS
          and "历史数据读取失败" in JS,
          "E-04 历史趋势读取失败显示错误态与重试，不再无限 loading")
    # E-05 快照时间戳过期判断 + 文案覆盖假活
    check("var staleAfter = Math.max(20, refreshIntervalSec() * 3);" in JS
          and "var snapStale = !snap.loading && snap.ts != null &&" in JS
          and "与服务的连接中断或数据未及时更新" in HTML,
          "E-05 快照时间戳过期时同样置过期标记并更新提示文案")
    # E-06 响应体读取阶段超时也转中文
    check("function normApiError(err)" in JS
          and "return new Error('请求超时，请检查与服务的连接');" in JS
          and JS.count("throw normApiError(err);") >= 2,
          "E-06 响应体读取阶段的 AbortError 也转换为中文超时提示")


# ---------------------------------------------------------------- S 设置一致性

def test_settings_consistency():
    print("[S] 设置行为与文案一致性（S-01–S-11）")
    # S-01 关闭容器采集后保留入口并说明
    check("if (c.disabled) return false;" in JS
          and "已在设置中关闭容器采集" in JS
          and "已在设置中关闭容器采集。" in JS,
          "S-01 关闭容器采集后入口保留并显示已关闭说明")
    # S-02 关闭温度与风扇采集：后端 disabled 标记 + 能力表 + 前端文案
    check('sensors["disabled"] = not bool(with_sensors)' in COLLECTORS
          and 'add("sensors", "温度传感器", "no", "已关闭", "已在 设置 → 采集 中关闭")' in ENGINE
          and "已在设置中关闭温度与风扇采集" in JS,
          "S-02 关闭温度与风扇采集后显示已关闭而非没有传感器")
    # S-03 清空历史文案完整披露 + 清掉 first_sample_ts
    check("逐传感器温度历史" in HTML and "逐传感器温度历史" in JS
          and '(RUNTIME_META_KEY, RUNTIME_LAST_META_KEY, "first_sample_ts")' in HISTORY
          and "今日」统计与累计观测会一并清零" in JS,
          "S-03 清空历史披露影响范围并清理 first_sample_ts")
    # S-04 关闭历史记录副作用披露
    check("关闭后停止记录历史与聚合，「今日」统计与累计观测不再更新" in HTML
          and "已有数据保留，可随时重新开启" in HTML,
          "S-04 关闭「记录历史与聚合」的副作用写入设置说明")
    # S-05 重置本机偏好 5 个键（主题改存应用设置）+ 文档同步
    check("['maibo-storage-mode', 'maibo-alert-range', 'maibo-alert-page-size', SENS_VIS_KEY, ONBOARD_KEY]" in JS
          and "maibo-theme" not in JS.split("function clearLocalPrefs()", 1)[1].split("function restoreDefaults()", 1)[0]
          and "传感曲线显隐" in JS
          and "重置本机显示偏好清 5 个 key" in SPEC,
          "S-05 重置本机显示偏好包含 5 个键（外观主题改存应用设置）并与文档一致")
    # S-06 恢复默认规则说明与直接生效（0.6.24：不再弹确认框）
    check("采集项恢复默认（允许唤醒休眠硬盘保持关闭）" in HTML
          and "告警规则（阈值、持续时间、严重程度、提醒方式与启用状态）恢复默认" in HTML
          and "界面与数据的保留方式" not in HTML
          and "defaults: {" not in JS
          and "if (clearBtn.dataset.clear === 'defaults') restoreDefaults();" in JS
          and "if (defaultsPending) return;" in JS
          and "if (defBtn) defBtn.disabled = true;" in JS
          and "showFlash('设置已恢复默认');" in JS
          and "采集项全部开启" not in JS
          and "function resetRules(" not in JS,
          "S-06 恢复默认行说明保留休眠盘默认关闭，点击直接生效（有防重复提交守卫）")
    # S-07 设置改为即时保存：关闭时不拦截未保存规则改动
    check("function closeSettings(force)" in JS
          and "function scheduleRulesSave(delay)" in JS
          and "function autoSaveRules()" in JS
          and "function flushSettingsSaves()" in JS
          and "有未保存的规则修改" not in JS
          and "有未保存的通知修改" not in JS
          and "放弃修改" not in JS and "继续编辑" not in JS,
          "S-07 设置即时保存：规则与通知改动自动写入，关闭时刷新而未保存提交且不再弹拦截确认")
    # S-08 INFO 不引用不存在的旧文案
    check("写入突增" not in JS and "暂无足够聚合数据" not in JS,
          "S-08 INFO 不再引用已废弃的旧文案")
    # S-09 首次引导补全与措辞（0.6.19 升级为 9 步）
    check("重新查看 9 步页内引导" in HTML
          and "页面导航与搜索、时间范围、指标卡与详情抽屉、系统结论与体检、回看" in HTML
          and "传感与硬盘温度、容器与服务、通知中心与外部通知、设置与开始使用" in HTML
          and "title: '设置与开始使用'" in JS
          and "硬盘 SMART 等需要系统权限的项目无法读取时会写明原因" in JS
          and "风扇转速由飞牛平台内部管理" in JS
          and "这两类字段显示「—」" not in JS,
          "S-09 首次引导补全「设置与开始使用」并改写绝对化措辞（如实说明 SMART 权限边界）")
    # S-10 SMART 不可用文案不再指向不存在的开关
    check("当前配置未开启 SMART 读取" in COLLECTORS
          and "当前配置未开启 SMART 读取；硬盘温度仍来自温度传感器" in ENGINE
          and "var COLLECT_LABELS = { sensors: '读取温度与风扇', containers: '读取容器与服务', history: '记录历史与聚合', wake_hdd: '允许唤醒休眠硬盘' };" in JS,
          "S-10 SMART 提示说明真实原因，前端移除死常量")
    # S-11 无数据 statcard 禁用并说明
    check(HTML.count('disabled title="暂无可用数据"') >= 4
          and "busiest.disabled = true;" in JS
          and "topBtn.disabled = true;" in JS
          and "busiestBtn.disabled = !(busiest && busiest.name);" in JS,
          "S-11 无数据时 4 个统计卡禁用并给出原因")


# ---------------------------------------------------------------- A 可访问性

def test_a11y_static():
    print("[A] 交互与可访问性（A-01–A-08）")
    # A-01 轮询重建保留焦点
    check("var FOCUS_KEY_ATTRS = [" in JS
          and "function captureFocusIn(root)" in JS
          and "function restoreFocusIn(root, fp)" in JS
          and "function replaceHTML(el, html)" in JS
          and JS.count("replaceHTML(") >= 20
          and "el.innerHTML = html;" not in JS.split("function setHTML(id, html)")[1].split("function infoBtn")[0],
          "A-01 轮询重建列表按稳定标识找回键盘焦点")
    # A-02 非 BUTTON 的 role=button 行支持 Enter / Space
    check("if (t.dataset.entity && t.tagName !== 'BUTTON' && t.getAttribute('role') === 'button')" in JS
          and "if (t.dataset.alertEv && t.tagName !== 'BUTTON' && t.getAttribute('role') === 'button')" in JS
          and "data-alert-ev=\"' + esc(ev.id) +" in JS,
          "A-02 硬盘行与告警行支持 Enter / Space 打开详情")
    # A-03 pick-pop 键盘可用
    check("if (pickItems.length) {" in JS
          and "if (!pickPop.contains(document.activeElement)) return;" in JS
          and "if (e.key === 'Tab') {" in JS,
          "A-03 pick-pop 打开后聚焦首项，Tab 关闭并归还焦点")
    # A-04 分段 / 筛选按钮 aria-pressed
    check("b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');" in JS,
          "A-04 分段与筛选按钮同步 aria-pressed")
    # A-05 通知面板模态语义 + 抽屉随宽度同步
    check('class="notif glass" role="dialog" aria-modal="true"' in HTML
          and "function syncDrawerModal()" in JS
          and "syncDrawerModal();" in JS
          and "window.addEventListener('resize', function () {\n      syncDrawerModal();" in JS,
          "A-05 通知面板补 aria-modal，抽屉模态语义随宽度同步")
    # A-06 命令面板输入框可访问名称
    check('id="paletteInput" type="text" aria-label="搜索页面、容器、服务、磁盘、进程或操作"' in HTML
          and 'placeholder="搜索页面、容器、服务、磁盘、进程或操作…"' in HTML,
          "A-06 命令面板输入框补 aria-label 并覆盖进程搜索")
    # A-07 通知项无嵌套交互元素
    check('class="notif-open" data-entity=' in JS
          and ".notif-open { flex: 1;" in CSS
          and "data-notif-id=\"' + esc(ev.id) + '\">'" in JS,
          "A-07 通知项改为单一可点击按钮 + 独立操作按钮，无嵌套交互")
    # A-08 切换主题同步 URL
    check("u.searchParams.set('theme', root.dataset.theme);" in JS
          and "history.replaceState(history.state, '', u.pathname + u.search + u.hash);" in JS,
          "A-08 切换主题同步 ?theme= 到 URL，刷新后主题保持")


# ---------------------------------------------------------------- B 后端健壮性

def test_b01_window_keep():
    print("[B-01] 120 分钟规则窗口不被裁剪")
    check(WINDOW_KEEP >= 7320, "B-01 WINDOW_KEEP 覆盖最大 120 分钟窗口 + 余量")
    with tempfile.TemporaryDirectory(prefix="maibo-b01-") as tmp:
        e = AlertEngine(os.path.join(tmp, "a.db"), now=1800000000)
        e.set_rules({"net_io": {"threshold": 0.1, "window_min": 120}})
        step = 10
        n = 7200 // step
        t0 = 1800000000
        each = 10 * 1024 * 1024
        for i in range(n):
            t = t0 + i * step
            e.on_sample({"ts": t,
                         "storage": {"dr_bytes_inc": 0, "dw_bytes_inc": 0},
                         "network": {"rx_bytes_inc": each, "tx_bytes_inc": 0}}, now=t)
        last = t0 + (n - 1) * step
        stats = e._window_sums(7200, last)
        check(stats is not None and stats["rx"] == n * each,
              "B-01 7200 秒窗口统计与原始数据一致（不裁成 660 秒）")
        check(len(e._window) == n, "B-01 窗口队列保留全部 720 个采样点")
        e.close()


def test_b02_cpu_clamp():
    print("[B-02] 多核进程 CPU 不被钳到 100%")
    with tempfile.TemporaryDirectory(prefix="maibo-b02-") as tmp:
        root = Path(tmp)
        proc = root / "proc"
        (proc / "1").mkdir(parents=True)
        (proc / "2").mkdir(parents=True)
        fields = ["S"] + ["0"] * 21
        fields[11] = str(4 * CLK_TCK)   # utime = 4 秒 CPU / 1 秒墙钟 = 400%
        fields[12] = "0"
        fields[17] = "8"
        fields[19] = "1000"
        fields[21] = "10"
        (proc / "1" / "stat").write_text("1 (worker) " + " ".join(fields) + "\n")
        fields2 = list(fields)
        fields2[11] = "0"
        fields2[19] = "2000"
        (proc / "2" / "stat").write_text("2 (idle) " + " ".join(fields2) + "\n")
        paths = Paths(etcdir=root / "etc", vardir=root / "var", tmpdir=root / "tmp",
                      proc_root=proc, sys_root=root / "sys", etc_root=root / "etc")
        paths.ensure_dirs()
        c = CoreCollector(paths)
        c._static = {"threads": 8, "cores": 4}
        c._prev_proc = {1: (0, 1000), 2: (0, 2000)}
        c._prev_proc_ts = 100.0
        entries, _total = c._sample_processes(101.0)
        by_pid = {x["pid"]: x for x in entries}
        check(by_pid[1]["cpu_pct"] == 400.0, "B-02 8 线程主机上进程 400% 读数不被钳到 100%")
        check(by_pid[2]["cpu_pct"] == 0.0, "B-02 空闲进程保持 0%")
        check("function cpuBarPct(cpuPct, cores) {" in JS
              and "var cap = Math.max(100, n * 100);" in JS
              and JS.count("cpuBarPct(") == 7,
              "B-02 前端 cpuBarPct 按逻辑核上限换算条宽并用于 6 处（含全部进程列表与服务抽屉）")


def test_b03_cpu_cooldown():
    print("[B-03] 不同进程 CPU 告警按主体独立冷却")
    with tempfile.TemporaryDirectory(prefix="maibo-b03-") as tmp:
        base = 1800000000
        e = AlertEngine(os.path.join(tmp, "a.db"), now=base)
        e.set_rules({"cpu_high": {"threshold": 100, "duration_min": 1}})
        top = [{"pid": 11, "name": "ffmpeg", "cpu_pct": 350.0},
               {"pid": 22, "name": "node", "cpu_pct": 220.0}]
        e.on_sample({"ts": base, "processes": {"top_cpu": top}}, now=base)
        e.on_sample({"ts": base + 60, "processes": {"top_cpu": top}}, now=base + 60)
        evs = e.summary(30, now=base + 61)["events"]
        sids = sorted(str(ev.get("subject_id")) for ev in evs if ev["rule"] == "cpu_high")
        check(sids == ["11", "22"], "B-03 两个高占用进程各自触发事件（不被全局冷却吞掉）")
        e.close()


def test_b04_severity_downgrade():
    print("[B-04] 两档规则升降档字段与严重程度一致")
    with tempfile.TemporaryDirectory(prefix="maibo-b04-") as tmp:
        base = 1800000000
        e = AlertEngine(os.path.join(tmp, "a.db"), now=base)
        e.set_rules({"disk_temp": {"duration_min": 1}})

        def disk(ts, temp, name="sda"):
            e.on_sample({"ts": ts, "storage": {"disks": [
                {"name": name, "temp_c": temp, "rotational": True, "type": "HDD"}]}}, now=ts)

        disk(base, 50.0)
        disk(base + 60, 50.0)
        ev = e.summary(30, now=base + 61)["events"][0]
        check("留意" in ev["title"] and ev["severity"] == "warning"
              and ev["threshold"] == 45, "B-04 留意档事件初始为警告")
        disk(base + 90, 60.0)
        ev = e.summary(30, now=base + 91)["events"][0]
        check("告警" in ev["title"] and ev["severity"] == "severe"
              and ev["threshold"] == 55, "B-04 升到告警档后标题 / 阈值 / 严重度同步升级")
        disk(base + 120, 50.0)
        ev = e.summary(30, now=base + 121)["events"][0]
        check("留意" in ev["title"] and ev["severity"] == "warning"
              and ev["threshold"] == 45, "B-04 降回留意档后标题 / 阈值 / 严重度同步降档")
        disk(base + 150, 30.0)
        ev = e.get_event(ev["id"])
        check(ev["status"] == "resolved" and "留意" in ev["title"]
              and ev["threshold"] == 45 and ev["severity"] == "warning",
              "B-04 结束后落库字段保持降档后的值")

        # 管理员配置 critical 不被「告警」档降为 severe
        e.set_rules({"disk_temp": {"duration_min": 1, "severity": "critical"}})
        disk(base + 200, 85.0, name="nvme0")
        disk(base + 260, 85.0, name="nvme0")
        ev2 = [x for x in e.summary(30, now=base + 261)["events"]
               if x.get("subject_id") == "nvme0"][0]
        check("告警" in ev2["title"] and ev2["severity"] == "critical",
              "B-04 管理员配置的故障等级不被两档规则降级")
        e.close()


def test_b05_corrupt_db():
    print("[B-05] 损坏数据库隔离并重建")
    check(is_corrupt_db_error(sqlite3.DatabaseError("database disk image is malformed")),
          "B-05 malformed 识别为损坏")
    check(is_corrupt_db_error(sqlite3.DatabaseError("file is not a database")),
          "B-05 not a database 识别为损坏")
    check(not is_corrupt_db_error(sqlite3.OperationalError("database is locked")),
          "B-05 锁等待不误判为损坏")
    with tempfile.TemporaryDirectory(prefix="maibo-b05-") as tmp:
        direct = Path(tmp) / "direct.db"
        direct.write_bytes(b"bad file")
        (Path(tmp) / "direct.db-wal").write_bytes(b"wal")
        target = quarantine_corrupt_db(direct)
        check(target is not None and Path(target).exists()
              and not direct.exists()
              and Path(target + "-wal").exists(),
              "B-05 quarantine 保留主库与 -wal 文件")
        bad = Path(tmp) / "maibo.db"
        bad.write_bytes(b"this is definitely not a sqlite database" * 50)
        h = History(str(bad))
        moved = list(Path(tmp).glob("maibo.db.corrupt-*"))
        check(bool(moved) and bad.exists(), "B-05 历史库坏文件被改名保留并重建新库")
        h.record({"ts": 1800000000, "cpu": {"pct": 1.0}}, now=1800000000)
        check(h.period_totals(1800000060)["coverage_seconds"] >= 0,
              "B-05 重建后的历史库可正常写入")
        h.close()

        bad2 = Path(tmp) / "bad_alert.db"
        bad2.write_bytes(b"\x00\x01garbage not a database" * 50)
        e = AlertEngine(str(bad2))
        moved2 = list(Path(tmp).glob("bad_alert.db.corrupt-*"))
        check(bool(moved2) and len(e.rules()) == 9, "B-05 告警库坏文件隔离后仍可启动")
        eid = e._insert_event("cpu_high", "t", "s", "k", "sid", 1.0, "%", 100,
                              1800000000, "d", now=1800000000)
        check(e.get_event(eid) is not None, "B-05 重建后的告警库可正常写入事件")
        e.close()


def test_b06_logging():
    print("[B-06] 容器日志节流与日志轮转")
    records = []

    class Cap(logging.Handler):
        def emit(self, record):
            records.append(record)

    logger = logging.getLogger("maibo.docker")
    cap = Cap()
    old_level = logger.level
    logger.setLevel(logging.INFO)
    logger.addHandler(cap)
    try:
        class Stub:
            def __init__(self):
                self.mode = "docker"

            def containers(self):
                if self.mode == "docker":
                    raise DockerError("boom")
                if self.mode == "os":
                    raise ConnectionRefusedError("refused")
                return []

            def stats(self, cid):
                return {}

        stub = Stub()
        p = DockerPoller(stub, interval=5.0)
        p.poll_once(now=1000.0)
        p.poll_once(now=1001.0)
        warns = [r for r in records if r.levelno == logging.WARNING]
        check(len(warns) == 1, "B-06 同类 DockerError 连续失败 60 秒内只打一条 warning")
        stub.mode = "os"
        p.poll_once(now=1002.0)
        p.poll_once(now=1003.0)
        warns = [r for r in records if r.levelno == logging.WARNING]
        check(len(warns) == 2, "B-06 错误状态变化时立即记录，之后同样节流")
        stub.mode = "ok"
        p.poll_once(now=1004.0)
        infos = [r for r in records if r.levelno == logging.INFO and "恢复" in r.getMessage()]
        check(len(infos) == 1, "B-06 恢复时记录一条 info")
        stub.mode = "docker"
        p.poll_once(now=1005.0)
        warns = [r for r in records if r.levelno == logging.WARNING]
        check(len(warns) == 3, "B-06 恢复后再次故障立即记录")
    finally:
        logger.removeHandler(cap)
        logger.setLevel(old_level)

    with tempfile.TemporaryDirectory(prefix="maibo-b06-") as tmp:
        lp = Path(tmp) / "app.log"
        lp.write_bytes(b"a" * 100)
        check(maibo_server._rotate_logs(lp, max_bytes=50, backups=2) is True
              and (Path(tmp) / "app.log.1").read_bytes() == b"a" * 100
              and not lp.exists(), "B-06 超过体积上限时轮转为 .1")
        lp.write_bytes(b"b" * 100)
        maibo_server._rotate_logs(lp, max_bytes=50, backups=2)
        lp.write_bytes(b"c" * 100)
        maibo_server._rotate_logs(lp, max_bytes=50, backups=2)
        check((Path(tmp) / "app.log.1").read_bytes() == b"c" * 100
              and (Path(tmp) / "app.log.2").read_bytes() == b"b" * 100
              and not (Path(tmp) / "app.log.3").exists(),
              "B-06 轮转只保留指定份数（最新在 .1）")
        check(maibo_server._start_log_rotation(lp) is None,
              "B-06 stderr 未指向日志文件时（测试 / dev）不启动运行期轮转")
        check('mv -f "${LOG_FILE}.2" "${LOG_FILE}.3"' in MAIN_SH
              and 'mv -f "${LOG_FILE}.1" "${LOG_FILE}.2"' in MAIN_SH,
              "B-06 启动脚本轮转保留 3 份")
        check(MAIN_SH.index("if status_app; then") < MAIN_SH.index('mv -f "$LOG_FILE"'),
              "B-06 已运行时 start 不轮转正在写入的日志")


def test_b07_b08_b09_runtime():
    print("[B-07/08/09] 清理失败上抛、通知 ID 校验与首采时间清理")
    with tempfile.TemporaryDirectory(prefix="maibo-b07-") as tmp:
        db = os.path.join(tmp, "a.db")
        e = AlertEngine(db, now=1800000000)
        base = 1800000000
        ids = []
        for i in range(3):
            ids.append(e._insert_event("temp_high", "温度超过 90°C · CPU 封装", "CPU", "温度",
                                       "temp", 91.0, "°C", 90, base - i * 60, "d",
                                       now=base - i * 60))
        weird = [10 ** 30, "9" * 19, "²", True, 1.5, -1, 0, None, "abc"]
        r = e.mark_read(ids=weird + [ids[0], str(ids[0]), ids[0]], now=base + 10)
        check(r["marked"] == 1 and r["unread_count"] == 2,
              "B-08 超大 / 非法 ID 被安全忽略，合法 ID 仍标注已读")
        e.close()
        try:
            e.clear_all()
            raise AssertionError("告警清理异常应当上抛")
        except sqlite3.Error:
            check(True, "B-07 告警 clear_all 失败上抛（前端可显示清理失败）")
        try:
            e.clear_reads()
            raise AssertionError("已读清理异常应当上抛")
        except sqlite3.Error:
            check(True, "B-07 告警 clear_reads 失败上抛")

        h = History(os.path.join(tmp, "h.db"))
        h.record({"ts": 1800000000, "cpu": {"pct": 1.0}}, now=1800000000)
        check(h.first_sample_ts == 1800000000, "B-09 写入后记录首采时间")
        h.clear_all()
        row = h._conn.execute(
            "SELECT value FROM meta WHERE key='first_sample_ts'").fetchone()
        check(row is None and h.first_sample_ts is None,
              "B-09 清空历史后 first_sample_ts 一并清理")
        h.close()
        try:
            h.clear_all()
            raise AssertionError("历史清理异常应当上抛")
        except sqlite3.Error:
            check(True, "B-07 历史 clear_all 失败上抛")
        check(MAX_EVENT_ID == (1 << 63) - 1, "B-08 MAX_EVENT_ID 与 DB 上界一致")


def test_b10_rollup_days():
    print("[B-10] 日聚合补跑缺失日期")
    with tempfile.TemporaryDirectory(prefix="maibo-b10-") as tmp:
        h = History(os.path.join(tmp, "h.db"))
        now = int(time.time())
        cur_day = _local_midnight(now)
        day1 = cur_day - 3 * 86400
        day2 = cur_day - 2 * 86400
        day3 = cur_day - 86400
        for day, hour, cnt in ((day1, 10, 4), (day2, 5, 3), (day3, 12, 2)):
            h._conn.execute(
                "INSERT INTO hours(ts, sample_count, cpu_avg) VALUES (?,?,?)",
                (day + hour * 3600, cnt, 12.5))
        h._conn.commit()
        h.rollup(cur_day + 43200)
        rows = [(int(r[0]), int(r[1])) for r in h._conn.execute(
            "SELECT ts, sample_count FROM days ORDER BY ts").fetchall()]
        check(rows == [(day1, 4), (day2, 3), (day3, 2)],
              "B-10 缺失的多天日聚合一次补回")
        h.rollup(cur_day + 43260)
        rows2 = [(int(r[0]), int(r[1])) for r in h._conn.execute(
            "SELECT ts, sample_count FROM days ORDER BY ts").fetchall()]
        check(rows2 == rows, "B-10 重复聚合不产生重复日记录")
        h.close()


# ---------------------------------------------------------------- B HTTP 边界

class _FakeMon:
    def __init__(self):
        self.calls = []
        self.fail_clear = False

    def mark_notifications_read(self, ids=None, all=False):
        self.calls.append(("read", ids, all))
        return {"marked": 1 if all else len(ids or []), "unread_count": 0}

    def clear_data(self, scope):
        self.calls.append(("clear", scope))
        if self.fail_clear:
            raise RuntimeError("boom")
        return {"ok": True}


def _http(opener, port, method, path, body=None):
    url = "http://127.0.0.1:%d%s" % (port, path)
    data = None
    hdrs = {}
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


def test_http_bounds():
    print("[B-07/08] HTTP 边界：通知 ids 越界 400、清理失败 500")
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
        st, body = _http(opener, port, "POST", "/api/notifications/read", {"ids": [1]})
        check(st == 200 and fake.calls[-1] == ("read", [1], False),
              "B-08 合法 ids 返回 200")
        for bad in ([2 ** 63], [-1], [0], [1.5], ["9" * 19], ["abc"], [True]):
            st, body = _http(opener, port, "POST", "/api/notifications/read", {"ids": bad})
            check(st == 400 and "ids" in (body or {}).get("error", ""),
                  "B-08 越界 / 非法 ids 返回 400：%r" % (bad,))
        fake.fail_clear = True
        st, body = _http(opener, port, "POST", "/api/data/clear", {"scope": "history"})
        check(st == 500 and "error" in (body or {}) and "ok" not in (body or {}),
              "B-07 清理异常返回 500 而不是 ok:true")
    finally:
        httpd.shutdown()
        httpd.server_close()


# ---------------------------------------------------------------- V CSS token

def test_css_tokens():
    print("[V] CSS 动效 / 主题 token 落地（V-01）")
    check(CSS.count("var(--bar-hi)") >= 7
          and CSS.count("inset 0 1px 0 var(--bar-hi)") >= 6
          and "background: linear-gradient(to bottom, var(--bar-hi), transparent 55%);" in CSS,
          "V-01 数据条 / 热力格顶部高光改用 --bar-hi token（健康卡删除后 --bar-hi 7 处 / inset 6 处）")
    check("background: var(--switch-knob); box-shadow: var(--switch-knob-shadow);" in CSS,
          "V-01 开关旋钮改用 --switch-knob / --switch-knob-shadow token")
    check(CSS.count("--bar-hi:") == 2 and CSS.count("--switch-knob:") >= 2,
          "V-01 亮 / 暗主题均定义 --bar-hi 与 --switch-knob")
    check("transition: all" not in CSS, "V-01 无 transition: all 复活")


# ---------------------------------------------------------------- 版本同步

def test_version_sync():
    print("[D-14] 版本号五处同步与 manifest changelog")
    m = re.search(r'VERSION\s*=\s*"([^"]+)"', INIT)
    check(m is not None, "版本读取自 __init__.py")
    ver = m.group(1)
    check(re.search(r"^version\s*=\s*%s\s*$" % re.escape(ver), MANIFEST, re.M) is not None,
          "manifest version = %s" % ver)
    check(('id="aboutVersion">%s<' % ver) in HTML, "index.html #aboutVersion = %s" % ver)
    check(("ctx.snap.version || '%s'" % ver) in JS, "maibo.js 版本回退值 = %s" % ver)
    check(("${TRIM_APPVER:-%s}" % ver) in MAIN_SH, "cmd/main 版本回退值 = %s" % ver)
    line = [ln for ln in MANIFEST.splitlines() if ln.strip().startswith("changelog")][0]
    changelog = line.split("=", 1)[1].strip()
    check(changelog.startswith(ver + "：")
          and (ver + "：" + ver + "：") not in MANIFEST,
          "manifest changelog 以单个 %s： 开头（D-14）" % ver)


if __name__ == "__main__":
    test_data_consistency()
    test_observability_static()
    test_settings_consistency()
    test_a11y_static()
    test_b01_window_keep()
    test_b02_cpu_clamp()
    test_b03_cpu_cooldown()
    test_b04_severity_downgrade()
    test_b05_corrupt_db()
    test_b06_logging()
    test_b07_b08_b09_runtime()
    test_b10_rollup_days()
    test_http_bounds()
    test_css_tokens()
    test_version_sync()
    print("ALL PASS (%d checks)" % PASS)
