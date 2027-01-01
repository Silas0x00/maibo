#!/usr/bin/env python3
"""0.6.24–0.6.32 界面修复回归测试（静态断言）。

覆盖：
1. 通知铃铛角标（待处理显示计数并脉冲，仅未读显示 7px 红色圆点且不脉冲）
2. 字体栈 Noto Sans SC 优先与仅大读数使用 Nunito 700（详见 test_0_6_fonts.py）
3. CPU 每核悬浮只高亮当前柱体，移除同核联动与常驻最忙高亮
4. 统计卡箭头绝对定位与概览微图伸展贴底（收紧底部留白）
5. 磁盘休眠统一显示「已休眠 / 休眠中」，传感页 / 抽屉 / 能力项口径一致
6. 全局 info 图标改内联 SVG #i-info 与间距调整
7. 设置 → 通用移除「界面与数据的保留方式」、「恢复默认」直接生效、首行去掉顶部内边距
8. 0.6.26 滚动区玻璃卡片 / 端口气泡 / 抽屉移除 backdrop-filter，顶栏与浮层保留模糊
9. 0.6.24–0.6.32 版本与文档同步

运行：python3 tests/test_0_6_ui_fix.py
"""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WWW = ROOT / "package" / "app" / "www"
CSS = (WWW / "maibo.css").read_text(encoding="utf-8")
JS = (WWW / "maibo.js").read_text(encoding="utf-8")
HTML = (WWW / "index.html").read_text(encoding="utf-8")
NOTIFY = (ROOT / "frontend" / "src" / "notify-center.js").read_text(encoding="utf-8")
BINDINGS = (ROOT / "frontend" / "src" / "bindings-events.js").read_text(encoding="utf-8")
SETTINGS = (ROOT / "frontend" / "src" / "settings.js").read_text(encoding="utf-8")
STORAGE = (ROOT / "frontend" / "src" / "storage.js").read_text(encoding="utf-8")
DISKTEMP = (ROOT / "frontend" / "src" / "disk-temp.js").read_text(encoding="utf-8")
DRAWER = (ROOT / "frontend" / "src" / "drawer-render.js").read_text(encoding="utf-8")
INFO_DICT = (ROOT / "frontend" / "src" / "info-dict.js").read_text(encoding="utf-8")
ENGINE = (ROOT / "package" / "app" / "maibo" / "engine.py").read_text(encoding="utf-8")
MANIFEST = (ROOT / "package" / "manifest").read_text(encoding="utf-8")
INIT = (ROOT / "package" / "app" / "maibo" / "__init__.py").read_text(encoding="utf-8")
CMDM = (ROOT / "package" / "cmd" / "main").read_text(encoding="utf-8")
CHANGELOG = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
SPEC = (ROOT / "docs" / "ui-spec.md").read_text(encoding="utf-8")
DATA_DOC = (ROOT / "docs" / "data-sources.md").read_text(encoding="utf-8")
ROADMAP = (ROOT / "docs" / "roadmap.md").read_text(encoding="utf-8")
AGENTS = (ROOT / "AGENTS.md").read_text(encoding="utf-8")

PASS = 0


def check(cond, msg):
    global PASS
    if not cond:
        raise AssertionError(msg)
    PASS += 1
    print("  ok  " + msg)


def test_bell_badge():
    print("[1] 铃铛角标与未读红点")
    check("function syncBellBadge()" in JS and "function syncBellBadge()" in NOTIFY
          and "var hasPending = pending > 0;" in JS
          and "var hasUnread = unread > 0;" in JS
          and "var show = hasPending || hasUnread;" in JS
          and "if (dot.hidden !== !show) dot.hidden = !show;" in JS
          and "setTextEl(dot, hasPending ? (pending > 99 ? '99+' : String(pending)) : '');" in JS
          and "dot.classList.toggle('is-count', hasPending)" in JS
          and "setAttrIf(dot, 'data-mode', hasPending ? 'pending' : (hasUnread ? 'unread' : ''));" in JS,
          "角标统一由 syncBellBadge 计算：待处理显示计数胶囊，仅未读只留红点，都为 0 隐藏")
    check("'需要处理 · ' + pending + ' 条 · ' + unread + ' 条未读'" in JS
          and "else if (unread > 0) tip = unread + ' 条未读';" in JS
          and "else tip = '没有需要处理的告警';" in JS
          and "aria = '查看通知，' + pending + ' 条待处理，' + unread + ' 条未读'" in JS,
          "tooltip 与 aria-label 同时覆盖待处理、未读与两者并存")
    check("state.pendingCount = n;" in JS and "syncBellBadge();" in JS
          and "state.unreadCount = n;" in JS
          and "function updateBellPending(n)" in JS and "function updateBellUnread(n)" in JS
          and "var bellOn = (state.pendingCount || 0) > 0;" in JS,
          "待处理与未读更新都刷新角标；铃铛脉冲仍只由待处理数驱动")
    check(".tool .dot {" in CSS and "background: var(--red);" in CSS
          and "width: 7px; height: 7px; border-radius: 50%;" in CSS
          and ".tool .dot.is-count {" in CSS
          and re.search(r"\.tool \.dot\.is-count \{[^}]*font-weight: 600;", CSS, re.S) is not None
          and ".is-blinking .dot { animation: maiboDotPulse" in CSS
          and 'id="bellDot" hidden' in HTML,
          "仅未读显示 7px 红色圆点且不脉冲；待处理沿用旧版 16px 计数胶囊（字重 600）与脉冲")


def test_font_balance():
    print("[2] 字体栈与字重协调")
    check('--font-sans: "Noto Sans SC", "Nunito", system-ui, sans-serif;' in CSS
          and '--font-num: "Nunito", "Noto Sans SC", system-ui, sans-serif;' in CSS
          and "var SHARE_FONT = '\"Noto Sans SC\", \"Nunito\", system-ui, sans-serif';" in JS,
          "全局字体与分享图均 Noto Sans SC 优先，仅大读数使用 --font-num")
    for sel in (".num", ".hnum", ".tk-val", ".al-bignum"):
        check(re.search(r"(?m)^" + re.escape(sel)
                        + r"\s*\{[^}]*font-family: var\(--font-num\);[^}]*font-weight: 700;",
                        CSS, re.S) is not None,
              "%s 使用 Nunito 700" % sel)
    check("font-weight: 800" not in re.search(r"(?m)^\.sc-val \{[^}]*\}", CSS, re.S).group(0)
          and "font-weight: 800" not in re.search(r"(?m)^\.sub \.v \{[^}]*\}", CSS, re.S).group(0)
          and "'700 26px ' + SHARE_FONT" in JS and "'800 26px ' + SHARE_FONT" not in JS,
          "次级读数与分享图主读数统一 700，消除圆体突兀")


def test_cpu_hover():
    print("[3] CPU 悬浮只高亮当前核心")
    check("highlightCoreSiblings" not in JS and ".is-sib" not in CSS
          and "data-physical-core=" in JS and "data-sib=" in JS,
          "移除同物理核线程联动高亮，气泡仍保留所属物理核与同核线程信息")
    check(".corecell:hover .coreplot i," in CSS
          and ".corecell:focus-visible .coreplot i {" in CSS
          and ".corecell.is-max .coreplot" not in CSS
          and ".corecell.is-max .coreval { color: var(--ink); font-weight: 800; }" in CSS
          and "同一时间只显示并高亮当前查看的柱体" in JS
          and "同一物理核的两个线程在悬停时会一并标出" not in JS,
          "仅当前悬浮 / 聚焦柱体饱和高亮，最忙核只保留数值文字强调")


def test_layout_tightening():
    print("[4] 布局与底部留白收紧")
    check(".statcard { position: relative;" in CSS
          and "button.statcard { padding-right: 28px;" in CSS
          and "  button.statcard { padding-right: 24px; }" in CSS
          and ".sc-go { position: absolute; right: 12px; bottom: 11px; margin: 0; width: 14px; height: 14px;" in CSS,
          "统计卡箭头绝对定位并保留右侧内边距，不再撑高卡片")
    check(".card > .chart, .card > .tempband { margin-top: auto; }" in CSS
          and ".grid > .card > .chart[data-chart] { margin-top: 10px; flex: 1 1 32px; min-height: 32px; height: auto; }" in CSS
          and ".grid > .card > .chart[data-chart] svg { height: 100%; }" in CSS
          and ".grid > .card > .chart[data-chart] .cursor { height: 100%; }" in CSS,
          "概览硬件卡微图以 flex 伸展贴底（保留原有 margin-top: auto 兼容）")


def test_sleep_wording():
    print("[5] 硬盘休眠文案与传感页口径")
    check("function diskSleepTxt(asleep, skipped)" in JS
          and "if (asleep) return '已休眠';" in JS and "if (skipped) return '休眠中';" in JS
          and "function diskSleepLabel(d)" in JS
          and "function diskSmartCells(d, sm, smartAny)" in JS
          and "休眠中，为避免唤醒未读取 SMART" in JS,
          "统一 helper：明确休眠显示已休眠，跳过显示休眠中，SMART 跳过态同步")
    check("diskSleepLabel(d) || '—'" in STORAGE and "diskSleepLabel(disk) || '—'" in STORAGE
          and "diskSleepLabel(d) || '—'" in DRAWER
          and "(skipN ? '（其中 ' + skipN + ' 块休眠中）' : '')" in STORAGE
          and "mSkipped ? ' · 休眠中，已跳过温度读取以免唤醒'" in STORAGE
          and "if (diskTempSkipped(d)) return { label: '休眠中', cls: 'no' };" in STORAGE
          and "&& !diskAsleep(disk) && !diskTempSkipped(disk)) {" in STORAGE,
          "存储表 / 成员卡 / 抽屉温度、状态与摘要统一休眠文案")
    check("diskSleepTxt(e.diskAsleep, e.diskTempSkipped)" in DISKTEMP
          and "if (e.diskAsleep) tags.push('<span class=\"drv-tag\">已休眠</span>');" in DISKTEMP
          and "else if (e.diskTempSkipped) tags.push('<span class=\"drv-tag\">休眠中</span>');" in DISKTEMP
          and "bits.push(asleepN + ' 块已休眠');" in DISKTEMP
          and "bits.push(sleepN + ' 块休眠中');" in DISKTEMP
          and "e.diskAsleep ? ' · 已休眠（未主动读取温度）' : (e.diskTempSkipped ? ' · 休眠中（已跳过温度读取以免唤醒）' : '')" in DISKTEMP,
          "传感页硬盘温度卡标签 / 读数 / meta / title 与存储页一致")
    check("未读取（防止唤醒）" not in JS and "未读取（防止唤醒）" not in HTML
          and ">未读取<" not in JS and ">未读取<" not in HTML
          and 'add("smart", "硬盘 SMART", "no", "休眠中",' in ENGINE
          and "已跳过 SMART 读取以免唤醒" in ENGINE
          and "已休眠」或「休眠中" in INFO_DICT
          and "显示「已休眠 / 休眠中」" in JS
          and "界面标注「已休眠 / 休眠中」" in HTML,
          "能力项 / 引导 / 指标说明 / 采集设置均统一为已休眠 / 休眠中，不再显示未读取")


def test_info_svg():
    print("[6] info 图标 SVG 与间距")
    check('<symbol id="i-info" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="7.8" r="1.35" fill="currentColor" stroke="none"/><path d="M12 11.2v5.3" stroke-width="2.2"/></symbol>' in HTML
          and HTML.count('use href="#i-info"') == 36 and ">i</button>" not in HTML,
          "内联 #i-info 符号（加粗圆环 + 实心点 + 竖画），静态按钮全部改用 SVG")
    check('<svg class="ic" aria-hidden="true"><use href="#i-info"/></svg></button>' in JS
          and "><svg class=\"ic\" aria-hidden=\"true\"><use href=\"#i-info\"/></svg></button>" in JS,
          "动态 infoBtn 与调频策略按钮同样输出 SVG")
    check("border: 0; border-radius: 50%;" in CSS
          and "display: inline-grid; place-items: center; vertical-align: middle;" in CSS
          and ".infoi .ic { width: 16px; height: 16px; stroke-width: 2; }" in CSS
          and ".infoi::after { content: ''; position: absolute; inset: -7px; border-radius: 50%; }" in CSS
          and ".infoi:hover { color: var(--accent-ink); background: var(--accent-bg); }" in CSS
          and ".infoi[aria-expanded=\"true\"] { color: var(--accent-ink); background: var(--accent-bg);" in CSS,
          ".infoi 为 16px 无边框透明按钮，悬停 / 展开用强调色淡底，保留热区伪元素")
    check(".sub .k { display: flex; align-items: center; gap: 4px;" in CSS
          and ".sub .k .infoi { width: 12px; height: 12px; flex: none; }" in CSS
          and ".tnum .infoi { margin-left: 5px; }" in CSS
          and ".tablehead h2 .infoi { margin-left: 2px; }" in CSS
          and ".dmrow span .infoi { margin-left: 4px; }" in CSS
          and ".hf .infoi { margin-left: 3px; vertical-align: -3px; }" in CSS
          and ".st-mode .infoi { margin-left: 4px; }" in CSS,
          "繁忙度等文字与 info 图标、表格 / 抽屉 / 子标签间距统一放宽")
    check("  .infoi { min-width: 0; min-height: 0; }" in CSS
          and "  .infoi::after { inset: -14.5px; }" in CSS,
          "粗指针下保持 16px 视觉尺寸并扩展触控热区")


def test_settings_general():
    print("[7] 设置 → 通用说明与恢复默认")
    check("界面与数据的保留方式" not in HTML and "所有改动只作用于这台 NAS 上的 Maibo" not in HTML
          and "刷新频率回到每 2 秒，提醒模式回到安静，外观回到浅色，采集项恢复默认（允许唤醒休眠硬盘保持关闭）" in HTML
          and "关注与别名清空，已忽略的失败服务恢复显示，告警规则（阈值、持续时间、严重程度、提醒方式与启用状态）恢复默认" in HTML
          and 'data-clear="defaults">恢复默认</button>' in HTML,
          "删除保留方式说明，恢复默认行说明包含外观与采集默认")
    check("defaults: {" not in SETTINGS
          and "function restoreDefaults()" in SETTINGS
          and "if (defaultsPending) return;" in SETTINGS
          and "if (defBtn) defBtn.disabled = true;" in SETTINGS
          and "规则尚未读取完成" not in SETTINGS
          and "showFlash('设置已恢复默认');" in SETTINGS
          and "showFlash((err && err.message) || '恢复默认失败');" in SETTINGS,
          "CLEAR_CONFIRM 移除 defaults，恢复默认带管理员校验 / 防重复提交 / 禁用按钮 / 成功与失败提示")
    check("if (clearBtn.dataset.clear === 'defaults') restoreDefaults();" in BINDINGS
          and "else openClearConfirm(clearBtn.dataset.clear);" in BINDINGS
          and "alerts: {" in SETTINGS and "history: {" in SETTINGS
          and "events: {" in SETTINGS and "notify: {" in SETTINGS
          and "reads: {" in SETTINGS and "local: {" in SETTINGS,
          "点击恢复默认直接调用 restoreDefaults，其他清理 / 重置仍走确认框")
    check(".srow2.first { border-top: 0; }\n.spane > .srow2.first:first-child { padding-top: 0; }" in CSS,
          "通用 / 关于直接以行开头时首行去掉顶部内边距，与其它分区顶部间距一致")


def test_scroll_glass():
    print("[8] 0.6.26 滚动区玻璃卡片移除 backdrop-filter")
    m = re.search(r"\.app-scroll \.glass:not\(\.topbar\) \{([^}]*)\}", CSS, re.S)
    check(m is not None
          and "background: color-mix(in srgb, var(--glass-bg) 42%, var(--glass-bg-strong));" in m.group(1)
          and "-webkit-backdrop-filter: none;" in m.group(1)
          and "backdrop-filter: none;" in m.group(1),
          "滚动容器内的玻璃卡片移除背景模糊，改用略实的半透明底")
    drawer = re.search(r"\.drawer \{([^}]*)\}", CSS, re.S)
    check(drawer is not None
          and "background: var(--glass-bg-strong);" in drawer.group(1)
          and "-webkit-backdrop-filter: none; backdrop-filter: none;" in drawer.group(1),
          "抽屉保留 --glass-bg-strong 实底并移除 backdrop-filter")
    pb = re.search(r"\.portbubble \{([^}]*)\}", CSS, re.S)
    check(pb is not None
          and "backdrop-filter" not in pb.group(1)
          and "color-mix(in srgb, var(--pb) 12%, var(--glass-bg-strong))" in pb.group(1),
          "端口气泡不再使用 backdrop-filter，底色混合略调为 12%")
    m_glass = re.search(r"\n\.glass \{([^}]*)\}", CSS, re.S)
    check(m_glass is not None
          and "backdrop-filter: blur(28px) saturate(1.7);" in m_glass.group(1),
          ".glass 保留磨砂模糊，供顶栏与浮层使用")
    check("不在 `.app-scroll` 内的浮层" in SPEC or "不在 `.app-scroll` 内的浮层" in AGENTS
          or "背景模糊只保留给顶栏与浮层" in SPEC,
          "界面规范记录背景模糊只保留顶栏与浮层")


def test_docs_version():
    print("[9] 版本与文档同步")
    check("version                    = 0.6.35" in MANIFEST
          and re.search(r"^changelog\s+= 0\.6\.35：", MANIFEST, re.M) is not None
          and 'VERSION = "0.6.35"' in INIT
          and 'id="aboutVersion">0.6.35<' in HTML
          and "ctx.snap.version || '0.6.35'" in JS
          and '"version": "0.6.35"' in JS
          and "TRIM_APPVER:-0.6.35" in CMDM,
          "五处版本与 Webhook 示例版本同步为 0.6.32")
    block32 = CHANGELOG.split("## 0.6.32", 1)[1].split("## 0.6.31", 1)[0]
    block31 = CHANGELOG.split("## 0.6.31", 1)[1].split("## 0.6.30", 1)[0]
    block30 = CHANGELOG.split("## 0.6.30", 1)[1].split("## 0.6.29", 1)[0]
    block29 = CHANGELOG.split("## 0.6.29", 1)[1].split("## 0.6.28", 1)[0]
    block28 = CHANGELOG.split("## 0.6.28", 1)[1].split("## 0.6.27", 1)[0]
    block27 = CHANGELOG.split("## 0.6.27", 1)[1].split("## 0.6.26", 1)[0]
    check(CHANGELOG.startswith("# Changelog\n\n## 0.6.35 — 2027-01-01")
          and "## 0.6.31 — 2026-12-31" in CHANGELOG
          and "## 0.6.30 — 2026-12-31" in CHANGELOG
          and "## 0.6.29 — 2026-12-31" in CHANGELOG
          and "## 0.6.28 — 2026-12-31" in CHANGELOG
          and "## 0.6.27 — 2026-12-31" in CHANGELOG
          and "## 0.6.26 — 2026-12-31" in CHANGELOG
          and "## 0.6.25 — 2026-12-31" in CHANGELOG
          and "## 0.6.24 — 2026-12-31" in CHANGELOG
          and "## 0.6.23 — 2026-12-31" in CHANGELOG
          and "backdrop-filter" in CHANGELOG and "泛白" in CHANGELOG
          and "系统盘 lane" in block32 and "--accent" in block32 and "is-free" in block32
          and "系统盘 lane" in block31 and "--disk" in block31 and "is-free" in block31
          and "读写" in block30 and "80px" in block30 and "data-topo-rw" in block30 and "繁忙度" in block30
          and "折叠" in block29 and "state.capVolsOpen" in block29
          and "存储拓扑" in block28 and "系统盘" in block28 and "磁盘仓" in block28
          and "0.6.27" in block27 and "覆盖安装" in block27,
          "CHANGELOG 顶部记录 0.6.32（系统盘 lane 品牌蓝）并保留 0.6.31 / 0.6.30 / 0.6.29 / 0.6.28 / 0.6.27 / 0.6.26 / 0.6.25 / 0.6.24 / 0.6.23")
    check("铃铛 `#bellDot` 恢复旧版角标口径" in SPEC
          and "7px 红色圆点" in SPEC
          and "统计卡 `.statstrip`" in SPEC
          and "信息按钮 `.infoi` 为 16px 内联 SVG" in SPEC
          and "0.6.24 统一文案" in SPEC
          and "恢复默认」直接写入而不弹确认框" in SPEC
          and "padding-top: 0" in SPEC
          and "背景模糊只保留给顶栏与浮层" in SPEC
          and "已休眠 / 休眠中" in DATA_DOC
          and "0.6.32 已交付" in ROADMAP and "0.6.31 已交付" in ROADMAP
          and "0.6.30 已交付" in ROADMAP
          and "0.6.29 已交付" in ROADMAP and "0.6.28 已交付" in ROADMAP
          and "0.6.27 已交付" in ROADMAP
          and "0.6.26 已交付" in ROADMAP
          and "0.6.25 已交付" in ROADMAP and "0.6.24 已交付" in ROADMAP
          and "当前版本：**0.6.35**" in AGENTS
          and "界面修复（0.6.26）" in AGENTS and "界面修复（0.6.25）" in AGENTS
          and "存储显示与拓扑图（0.6.28）" in AGENTS
          and "多存储空间折叠与聚合（0.6.29）" in AGENTS
          and "拓扑磁盘读写（0.6.30）" in AGENTS
          and "拓扑系统盘 lane 配色（0.6.31–0.6.32）" in AGENTS
          and "存储拓扑图（0.6.28" in SPEC
          and "0.6.30 起磁盘节点高度调整为 80px" in SPEC
          and "0.6.32 起系统盘 lane 改用系统盘统一的品牌蓝" in SPEC
          and "图标底板 / 连线 / 悬停高亮同步" in SPEC
          and "另有 N 个存储空间" in SPEC
          and "系统盘展示与拓扑（0.6.28）" in DATA_DOC
          and "多存储空间展示（0.6.29）" in DATA_DOC
          and "拓扑每盘读写展示（0.6.30）" in DATA_DOC
          and "tests/test_0_6_ui_fix.py" in AGENTS,
          "ui-spec / data-sources / roadmap / AGENTS 同步 0.6.24–0.6.32 各项修复与版本递增")


def main():
    print("== 0.6.24–0.6.32 界面修复回归测试 ==")
    test_bell_badge()
    test_font_balance()
    test_cpu_hover()
    test_layout_tightening()
    test_sleep_wording()
    test_info_svg()
    test_settings_general()
    test_scroll_glass()
    test_docs_version()
    print("ALL PASS (%d checks)" % PASS)


if __name__ == "__main__":
    main()
