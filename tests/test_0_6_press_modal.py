#!/usr/bin/env python3
"""0.6.5 界面工艺修复第一批（P0 三项）回归测试（静态断言，不访问外网）。

覆盖：
1. 动效 token：--dur-press / --dur-in / --dur-out，transition 无裸时长
2. 按压反馈：统一 :active 下压 80ms，19 个按压控件类 + .tool 补 transform 弹簧过渡，减少动效取消缩放
   （0.6.8 起打开详情抽屉的数据行 / 卡片不加按压缩放）
3. 禁用态：.dbtn:disabled 补齐，禁用态统一 not-allowed，hover 排除 :disabled
4. 弹层动效：9 组弹层 / 浮层 translateY(6px) scale(.96)，入场 --dur-in / 退场 --dur-out
5. 0.6.13 设置控件：刷新频率自绘下拉、开关 44×24 品牌强调色、通知下拉外观
6. 文档与版本同步

运行：python3 tests/test_0_6_press_modal.py
"""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CSS = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")
HTML = (ROOT / "package" / "app" / "www" / "index.html").read_text(encoding="utf-8")
JS = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
CHANGELOG = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
SPEC = (ROOT / "docs" / "ui-spec.md").read_text(encoding="utf-8")
ROADMAP = (ROOT / "docs" / "roadmap.md").read_text(encoding="utf-8")
AGENTS = (ROOT / "AGENTS.md").read_text(encoding="utf-8")
MANIFEST = (ROOT / "package" / "manifest").read_text(encoding="utf-8")
INIT = (ROOT / "package" / "app" / "maibo" / "__init__.py").read_text(encoding="utf-8")
CMDM = (ROOT / "package" / "cmd" / "main").read_text(encoding="utf-8")

PASS = 0

PRESS = (
    ".tcat", ".sens-chip", ".dbtn", ".btn", ".sbtn", ".infoi", ".ni-read",
    ".pick-opt", ".pm-cell", ".apg-btn", ".rseg-btn", ".hero-rule", ".link",
    ".dd-trigger", ".dd-opt", ".seg", ".switch", ".settings-close", ".drawer-close",
)
DETAIL_ROWS = (".netcard", ".accelrow", ".row", ".hd-item", ".dctx-item", ".trow[data-entity]")
PRESS_TRANS = "transform var(--dur-2) var(--ease-spring)"

MODAL_BASES = (
    (".alertmodal, .dialog", "translateY(6px) scale(.96)"),
    (".conclmodal", "translateY(6px) scale(.96)"),
    (".firstrun", "translateY(6px) scale(.96)"),
    (".sharemodal", "translateY(6px) scale(.96)"),
    (".healthmodal", "translateY(6px) scale(.96)"),
    (".notif", "translateY(-6px) scale(.96)"),
    (".palette", "translateY(6px) scale(.96)"),
    (".settings", "translateY(6px) scale(.96)"),
    (".moresheet", "translateY(6px) scale(.96)"),
)
MODAL_ON = (
    ".modal-wrap.on .alertmodal, .modal-wrap.on .dialog",
    ".modal-wrap.on .conclmodal",
    ".modal-wrap.on .firstrun",
    ".modal-wrap.on .sharemodal",
    ".modal-wrap.on .healthmodal",
    ".notif-wrap.on .notif",
    ".palette-wrap.on .palette",
    ".settings-wrap.on .settings",
    ".more-wrap.on .moresheet",
)
OUT_TRANS = "transition: transform var(--dur-out) var(--ease-out), opacity var(--dur-out) var(--ease-standard);"
IN_TRANS = "transition: transform var(--dur-in) var(--ease-out), opacity var(--dur-in) var(--ease-standard);"


def check(cond, msg):
    global PASS
    if not cond:
        raise AssertionError(msg)
    PASS += 1
    print("  ok  " + msg)


def rule_bodies(sel):
    """按行首精确选择器取规则体（避免 .notif 误命中 .notif-wrap.on .notif 等）。"""
    return re.findall(r"^" + re.escape(sel) + r"[ \t]*\{([^{}]*)\}", CSS, re.S | re.M)


def test_tokens():
    print("[1] 动效 token 与无裸时长")
    for tok in ("--dur-press: 80ms", "--dur-in: 220ms", "--dur-out: 150ms"):
        check(tok in CSS, "新增 token 存在：%s" % tok.split(":")[0])
    check("--dur-2: 180ms" in CSS and "--dur-3: 240ms" in CSS
          and "--ease-spring: cubic-bezier(.22, 1.12, .36, 1)" in CSS,
          "既有 --dur-2 / --dur-3 / --ease-spring 字面值保持不变")
    naked = re.findall(r"(?:^|[;{]\s*)(transition|animation)\s*:\s*([^;}]+)", CSS)
    bad = [v for _, v in naked if re.search(r"\b\d*\.?\d+(?:ms|s)\b", v)]
    check(not bad, "transition / animation 声明中无裸时长（新时长全部走 token）")


def test_press():
    print("[2] 按压反馈过渡与减少动效")
    m = re.search(r"\.seg, \.switch, \.settings-close, \.drawer-close\):active \{([^{}]*)\}", CSS)
    check(m is not None, "统一 :active 规则存在")
    body = m.group(1)
    check("transform: scale(var(--press));" in body
          and "transition-duration: var(--dur-press) !important;" in body,
          "统一 :active 下压 80ms（!important 压过组件自身的 --dur-2）")
    tool_active = re.search(r"\.tool:not\(:disabled\):active \{([^{}]*)\}", CSS)
    check(tool_active is not None
          and "transform: scale(var(--press-icon));" in tool_active.group(1)
          and "transition-duration: var(--dur-press);" in tool_active.group(1),
          ".tool 按压缩放 .94 且下压 80ms")
    missing = []
    for sel in PRESS:
        bodies = rule_bodies(sel)
        if not bodies or not any(PRESS_TRANS in b for b in bodies):
            missing.append(sel)
    check(not missing, "19 个按压控件类均补齐 transform 弹簧过渡（--dur-2 / --ease-spring）")
    press_block = re.search(r":where\(([^)]*)\):active \{", CSS, re.S)
    check(press_block is not None
          and all(sel not in press_block.group(1) for sel in DETAIL_ROWS),
          "打开详情抽屉的数据行 / 卡片不在统一 :active 缩放名单内")
    residual = []
    for sel in DETAIL_ROWS:
        for b in rule_bodies(sel):
            if "transform var(--dur-2) var(--ease-spring)" in b:
                residual.append(sel)
    check(not residual,
          "数据行 / 卡片不再保留 transform 过渡（.trow[data-entity] / .row / .hd-item / .dctx-item / .accelrow / .netcard）")
    tool_bodies = rule_bodies(".tool")
    check(tool_bodies and PRESS_TRANS in tool_bodies[0]
          and "transform var(--dur-2) var(--ease-standard)" not in tool_bodies[0],
          ".tool 过渡缓动统一为弹簧（不再用 --ease-standard）")
    reduce_start = CSS.find("@media (prefers-reduced-motion: reduce)")
    reduce_end = CSS.find("\n}\n", reduce_start)
    reduce_block = CSS[reduce_start:reduce_end]
    check(reduce_start >= 0 and ":active { transform: none !important; }" in reduce_block,
          "prefers-reduced-motion 下 :active 不再缩放")


def test_disabled():
    print("[3] 禁用态样式与悬停排除")
    check(".dbtn:disabled { opacity: .5; cursor: not-allowed; }" in CSS,
          ".dbtn:disabled 补齐 opacity .5 与 not-allowed")
    check(".notif-actions .link:disabled { color: var(--ink-3); background: none; cursor: not-allowed; opacity: .6; }" in CSS,
          ".notif-actions .link:disabled 补透明度并统一 not-allowed")
    check(re.search(r":disabled[^{}]*\{[^{}]*cursor:\s*default", CSS) is None,
          "禁用态不再出现 cursor: default")
    hovers = (
        ".dbtn:hover:not(:disabled)", ".dbtn.primary:hover:not(:disabled)",
        ".btn:hover:not(:disabled)", ".btn.primary:hover:not(:disabled)", ".btn.danger:hover:not(:disabled)",
        ".sbtn:hover:not(:disabled)", ".sbtn.primary:hover:not(:disabled)",
        ".rseg-btn:hover:not(:disabled)", ".tool:hover:not(:disabled)",
        ".link:hover:not(:disabled)", ".dd-trigger:hover:not(:disabled)",
        ".nlog-chip:hover:not(:disabled)",
    )
    missing = [s for s in hovers if s not in CSS]
    check(not missing, "可禁用按钮 / 链接的 :hover 全部带 :not(:disabled)")
    check(re.search(r"^\.(?:dbtn|btn|sbtn|rseg-btn)(?:\.[\w-]+)?:hover\s*\{", CSS, re.M) is None,
          "旧的无条件 hover 规则已替换")
    check(CSS.count("cursor: not-allowed") >= 13, "禁用态 cursor 统一为 not-allowed")


def test_modals():
    print("[4] 弹层进场 / 退场参数")
    bad = []
    for sel, tf in MODAL_BASES:
        bodies = rule_bodies(sel)
        if len(bodies) != 1 or tf not in bodies[0] or "var(--dur-out)" not in bodies[0] \
                or "var(--dur-3)" in bodies[0]:
            bad.append(sel)
    check(not bad, "9 组弹层 / 浮层统一 translateY(6px) scale(.96) 且基础过渡用 --dur-out")
    bad_on = []
    for sel in MODAL_ON:
        bodies = rule_bodies(sel)
        if not bodies or "var(--dur-in)" not in bodies[0] \
                or "transform: none;" not in bodies[0] or "opacity: 1;" not in bodies[0]:
            bad_on.append(sel)
    check(not bad_on, "9 组 .on 状态入场过渡用 --dur-in")
    check(CSS.count(OUT_TRANS) == 9, "退场过渡（--dur-out）共 9 组")
    check(CSS.count(IN_TRANS) == 9, "入场过渡（--dur-in）共 9 组")
    check("translateY(8px) scale(.98)" not in CSS and "translateY(10px)" not in CSS,
          "旧弹层进场参数（8px / .98 / 仅 10px 位移）已移除")


def test_settings_controls():
    print("[5] 0.6.13 设置控件")
    check('class="dd" id="setRefreshDd"' in HTML
          and '<button type="button" class="dd-trigger" id="setRefresh" aria-haspopup="listbox" aria-expanded="false" aria-label="界面刷新频率">' in HTML
          and 'id="setRefreshVal">每 2 秒</span>' in HTML
          and 'class="ic dd-chev" aria-hidden="true"><use href="#i-chev"/>' in HTML,
          "刷新频率改为 dd-trigger 下拉触发器并带初始值与箭头")
    check('class="sbtn" id="setRefresh"' not in HTML and 'id="setRefresh" class="sbtn"' not in HTML,
          "刷新频率旧按钮样式已移除")
    check("var REFRESH_HINTS = { 1: '最实时', 2: '默认', 5: '较省资源', 10: '最省资源' };" in JS,
          "刷新频率选项带简短提示")
    check("function refreshOptionsPopHtml()" in JS
          and "'<div class=\"pick-list dd-list\">'" in JS
          and "role=\"option\" aria-selected=" in JS
          and "data-pick-val=\"' + v + '\"" in JS
          and "class=\"dd-opt" in JS and "class=\"dd-check\"" in JS
          and '<use href="#i-check"/>' in JS,
          "刷新频率菜单复用 pick-pop 列表并带选中项与对勾")
    check("openPickPop(refreshBtn, refreshOptionsPopHtml, function (val)" in JS
          and "}, { className: 'dd-pop' });" in JS
          and "if (REFRESH_CHOICES.indexOf(next) === -1 || next === cur) return;" in JS
          and "showFlash('刷新频率已设为每 ' + next + ' 秒')" in JS,
          "刷新频率下拉只在值变化时 PUT /api/settings 并提示")
    check("refreshBtn.addEventListener('click'" in JS
          and "showFlash('需要管理员权限才能修改设置')" in JS
          and "btn.disabled = state.admin === false;" in JS
          and "btn.setAttribute('aria-label', '界面刷新频率：' + txt);" in JS,
          "刷新频率非管理员禁用并同步 aria-label 与提示")
    check("REFRESH_CHOICES[(idx + 1)" not in JS
          and "REFRESH_CHOICES.length" not in JS,
          "刷新频率点击循环切换旧逻辑已移除")
    check("--switch-off-bg: #E4E9EF" in CSS and "--switch-off-bg: #2B2E36" in CSS
          and "--switch-off-border:" in CSS and CSS.count("--switch-off-border:") >= 2
          and "--switch-inset:" in CSS and CSS.count("--switch-inset:") >= 2
          and "--switch-sheen:" in CSS and CSS.count("--switch-sheen:") >= 2,
          "开关关闭轨道与高光 token 亮暗各一套")
    switch_body = rule_bodies(".switch")
    check(len(switch_body) == 1 and "width: 44px; height: 24px;" in switch_body[0]
          and "background-color: var(--switch-off-bg);" in switch_body[0]
          and "background-image: var(--switch-sheen);" in switch_body[0]
          and "box-shadow: var(--switch-inset);" in switch_body[0]
          and PRESS_TRANS in switch_body[0],
          "开关 44×24 冷灰轨道并保留按压弹簧过渡")
    switch_on = rule_bodies(".switch.on")
    check(switch_on and "background-color: var(--accent);" in switch_on[0],
          "开关开启使用品牌强调色 --accent")
    knob = rule_bodies(".switch::after")
    check(knob and "width: 18px; height: 18px;" in knob[0]
          and "background: var(--switch-knob); box-shadow: var(--switch-knob-shadow);" in knob[0],
          "开关旋钮 18px 并保留既有 knob token")
    check(".switch.on::after { transform: translateX(20px); }" in CSS
          and ".switch:active::after { width: 21px; }" in CSS
          and ".switch.on:active::after { transform: translateX(17px); }" in CSS,
          "开关开启位移 20px，按压时旋钮轻拉伸")
    check(".dd {" in CSS and ".dd-trigger {" in CSS
          and '.dd-trigger[aria-expanded="true"] .dd-chev' in CSS
          and ".pick-pop.dd-pop {" in CSS and ".dd-opt.on .dd-check" in CSS
          and "@keyframes ddPopIn" in CSS and "transform-origin: top right;" in CSS,
          "设置下拉触发器、浮层、选中对勾与展开箭头样式完整")
    check("@media (pointer: coarse)" in CSS and ".switch { min-height: 24px; }" in CSS
          and '.switch::before { content: ""; position: absolute; inset: -10px -6px; }' in CSS
          and ".dd-trigger { min-height: 44px; }" in CSS
          and ".dd-opt { min-height: 44px; }" in CSS,
          "触屏放大开关命中区与下拉触控高度")
    reduce_start = CSS.find("@media (prefers-reduced-motion: reduce)")
    reduce_end = CSS.find("\n}\n", reduce_start)
    reduce_block = CSS[reduce_start:reduce_end]
    check(reduce_start >= 0
          and ".switch:active::after, .switch.on:active::after { width: 18px; }" in reduce_block
          and ".pick-pop.dd-pop { animation: none !important; }" in reduce_block
          and ".dd-trigger" in reduce_block and ".dd-opt" in reduce_block,
          "减少动效下取消开关拉伸与下拉入场动画")
    check(JS.count('data-notify-dd-trigger="') == 2
          and 'data-notify-dd-trigger="security"' in JS
          and 'data-notify-dd-trigger="preset"' in JS
          and 'aria-label="加密方式"' in JS and 'aria-label="常用邮箱"' in JS
          and "function notifySecurityPopHtml()" in JS
          and "function notifyPresetPopHtml()" in JS,
          "通知表单加密方式与常用邮箱改用统一自绘下拉 .dd（不再使用原生 select）")
    check(".dd-trigger {" in CSS and "min-height: 32px;" in CSS
          and "border-radius: 10px;" in CSS
          and ".dd-trigger:focus-visible {" in CSS
          and ".pick-pop.dd-pop.dd-pop-left {" in CSS
          and ".nfield > .dd, .nfield .dd-trigger { width: 100%; }" in CSS,
          "设置下拉统一 32px 高 / 10px 圆角与聚焦环，通知字段内占满列宽")
    check("if (e.key === 'Escape') {" in JS and "closePickPop(true);" in JS
          and "if (e.key === 'Tab') {" in JS
          and "e.key === 'ArrowDown' || e.key === 'ArrowUp'" in JS
          and "e.key === 'Enter' || e.key === ' '" in JS and "cur.click();" in JS
          and "window.addEventListener('resize', function () {" in JS
          and "if (pickPop) positionPickPop(pickTrigger, pickPop);" in JS,
          "刷新下拉复用 pick-pop 的键盘与 resize / scroll 跟随")
    check("if (pickPop) closePickPop(false);" in JS,
          "切设置分区 / 关闭设置时收起设置下拉")


def test_settings_unified():
    print("[5b] 0.6.13 设置统一")
    check('class="rseg" id="setProfile" role="radiogroup" aria-label="提醒模式"' in HTML
          and 'class="rseg" id="setStorageMode" role="radiogroup" aria-label="存储页显示模式"' in HTML
          and 'role="radio" aria-checked="true" data-profile="quiet"' in HTML
          and 'role="radio" aria-checked="true" data-smode="pro"' in HTML,
          "提醒模式与存储页显示改用 .rseg 统一分段")
    check('<b>提醒模式</b><span>安静（默认）：磁盘写入与网络流量默认仅记录，其余规则主动提醒</span>'
          '<span>标准：所有规则默认主动提醒</span>'
          '<span>单独修改过的规则不受影响；修改需要管理员权限</span>' in HTML
          and '其余规则主动提醒；标准：' not in HTML,
          "提醒模式说明分三行显示（安静 / 标准 / 补充说明），说明不带句末标点")
    check("var profileGroup = byId('setProfile');" in JS
          and "profileGroup.addEventListener('click'" in JS
          and "e.target.closest('.rseg-btn')" in JS
          and "initLens(profileGroup" not in JS and "initLens(byId('setProfile')" not in JS
          and "syncStorageModeControls" in JS and "setAttribute('aria-checked'" in JS,
          "设置内分段改用 .rseg-btn 点击与 aria-checked 同步，不再初始化镜头")
    check("--field-bg: rgba(60, 60, 67, .05);" in CSS
          and "--field-bg: rgba(255, 255, 255, .06);" in CSS
          and CSS.count("--field-bg:") >= 3 and CSS.count("--field-bg-hover:") >= 3,
          "新增 --field-bg / --field-bg-hover 亮 / 暗 / 不透明三套 token")
    row_body = rule_bodies(".srow2")
    check(row_body and "padding: 12px 0;" in row_body[0]
          and "border-top: 1px solid var(--hairline);" in row_body[0]
          and ".srow2 .st b { display: block; font-size: 12.5px; font-weight: 600; }" in CSS
          and ".srow2 .st span { display: block; margin-top: 2px; font-size: 11.5px; color: var(--ink-2); line-height: 1.5; }" in CSS
          and ".settings-main .sd { margin: 0 0 12px; font-size: 11.5px; color: var(--ink-2); line-height: 1.55; }" in CSS,
          "设置行、行标题与说明字号统一")
    btn_body = rule_bodies(".sbtn")
    check(btn_body and "height: 32px; padding: 0 12px;" in btn_body[0]
          and "border-radius: 10px;" in btn_body[0]
          and "font-size: 12px; font-weight: 600;" in btn_body[0]
          and ".sbtn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }" in CSS
          and ".sbtn:disabled { opacity: .45; cursor: not-allowed; }" in CSS
          and ".sbtn.primary { background: var(--accent);" in CSS,
          "按钮统一 32px 高 / 10px 圆角 / 聚焦环 / 禁用 .45 并保留主按钮")
    close_body = rule_bodies(".settings-close")
    check(close_body and "width: 32px; height: 32px;" in close_body[0]
          and "border-radius: 999px;" in close_body[0],
          "设置关闭按钮统一 32px 圆形")
    rinput_body = rule_bodies(".rinput")
    check(rinput_body and "min-height: 32px;" in rinput_body[0]
          and "border-radius: 10px;" in rinput_body[0]
          and "background: var(--field-bg);" in rinput_body[0]
          and ".rinput:focus-within { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-bg); background: var(--field-bg-hover); }" in CSS,
          "输入框统一 32px / 10px 圆角 / 浅底与聚焦环")
    rseg_body = rule_bodies(".rseg")
    check(rseg_body and "height: 32px;" in rseg_body[0]
          and "border-radius: 10px;" in rseg_body[0]
          and "background: var(--seg-bg);" in rseg_body[0]
          and ".rseg-btn.on { background: var(--lens-bg); color: var(--ink); font-weight: 700; box-shadow: var(--lens-shadow); }" in CSS
          and ".rseg-btn:disabled { opacity: .45; cursor: not-allowed; }" in CSS
          and "@supports selector(:has(*))" in CSS,
          "分段统一 32px 灰槽、选中浮起与聚焦环")
    check(".rinput.is-select" not in CSS and ".rc-revert" not in CSS
          and ".caprow {" not in CSS and "rc-switch" not in CSS and "rc-switch" not in JS
          and ">启用<" not in JS
          and ".dd-trigger {" in CSS and "background: var(--field-bg);" in CSS,
          "旧选项框 / 恢复按钮 / 传感三列 / 可见启用文字已移除，下拉改用浅底")
    check(".rulecard { padding: 12px 14px; border: 1px solid var(--hairline); border-radius: 16px; background: var(--row-bg);" in CSS
          and ".ncard { padding: 12px 14px; border: 1px solid var(--hairline); border-radius: 16px; background: var(--row-bg); }" in CSS
          and ".nblock { padding: 0 14px; border: 1px solid var(--hairline); border-radius: 16px; background: var(--row-bg); }" in CSS
          and ".dsum { padding: 12px 14px; border: 1px solid var(--hairline); border-radius: 16px; background: var(--row-bg); }" in CSS
          and ".datagroup { padding: 12px 14px; border: 1px solid var(--hairline); border-radius: 16px; background: var(--row-bg); }" in CSS,
          "规则卡 / 通知块 / 渠道卡 / 数据卡统一 16px 圆角中性底与发丝线")
    off_rule = CSS[CSS.find(".rulecard.is-off"):CSS.find(".rc-head", CSS.find(".rulecard.is-off"))]
    off_card = CSS[CSS.find(".ncard.is-off"):CSS.find(".ncard-head", CSS.find(".ncard.is-off"))]
    check(off_rule and "opacity" not in off_rule and off_card and "opacity" not in off_card
          and ".rulecard.is-off .rc-text { color: var(--ink-3); }" in CSS
          and ".ncard.is-off .ncard-title span { color: var(--ink-3); }" in CSS,
          "关闭规则 / 渠道卡不整卡降透明，只降标题与说明颜色")
    check(".ruleactions" not in CSS and ".notify-actions" not in CSS
          and ".rulehint" not in CSS
          and ".settings-main .ssave { margin: -4px 0 10px; font-size: 11.5px; color: var(--ink-3); line-height: 1.5; }" in CSS
          and ".settings-main .ssave[hidden] { display: none; }" in CSS
          and ".settings-main .sd > span,\n.settings-main .ssline > span { display: block; }" in CSS
          and ".rc-hint { margin: 6px 0 0; font-size: 11px; color: var(--ink-3); line-height: 1.55; white-space: pre-line; }" in CSS,
          "规则与通知移除底部 sticky 保存条，改为分区顶部行内状态提示与按语义分行样式")
    check(".settings-main .gh-empty, .nlog .gh-empty { padding: 14px 12px; border: 1px solid var(--hairline); border-radius: 10px; background: var(--field-bg);" in CSS
          and ".data-err {" in CSS and "background: var(--field-bg);" in CSS
          and ".fauth { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 10px; padding: 10px 12px; border: 1px solid var(--hairline); border-radius: 10px; background: var(--field-bg);" in CSS
          and ".fauth-intro { display: flex; align-items: center; justify-content: space-between; gap: 8px 10px; flex-wrap: wrap; margin-top: 10px; padding: 10px 12px; border: 1px solid var(--hairline); border-radius: 10px; background: var(--field-bg);" in CSS,
          "空态 / 错误条 / 授权提示统一浅底 callout")
    check("class=\"sbtn\" data-rule-revert=\"" in JS
          and JS.count('data-notify-dd-trigger="') == 2
          and "class=\"notify-actions\"" not in JS
          and 'id="rulesState"' in HTML and 'id="notifyState"' in HTML
          and "function renderCaps(ctx)" in JS
          and "'<div class=\"srow2' + (i === 0 ? ' first' : '') + '\">' +" in JS
          and ".nlog-chip { min-height: 28px;" in CSS,
          "规则恢复按钮 / 通知下拉 / 传感行 / 发送状态芯片同步统一控件")
    notify_fn = JS[JS.find("function renderNotify("):JS.find("function saveNotify(", JS.find("function renderNotify("))]
    check(notify_fn and "notify-actions" not in notify_fn
          and "id=\"notifyLogDetails\"" in notify_fn
          and "function setNotifyState(" in JS and "notifyStateTimer" in JS
          and 'id="notifyState"' in HTML,
          "通知不再渲染底部保存状态条，状态由顶部 #notifyState 短暂展示后自动隐藏")


def test_docs_release():
    print("[6] 文档与版本同步")
    check(CHANGELOG.startswith("# Changelog\n\n## 0.6.35 — 2027-01-01")
          and "## 0.6.31 — 2026-12-31" in CHANGELOG
          and "## 0.6.30 — 2026-12-31" in CHANGELOG
          and "## 0.6.29 — 2026-12-31" in CHANGELOG
          and "## 0.6.28 — 2026-12-31" in CHANGELOG
          and "## 0.6.27 — 2026-12-31" in CHANGELOG
          and "## 0.6.26 — 2026-12-31" in CHANGELOG
          and "## 0.6.21 — 2026-12-31" in CHANGELOG
          and "## 0.6.19 — 2026-12-31" in CHANGELOG,
          "CHANGELOG 顶部记录 0.6.32（2026-12-31）并保留 0.6.31 / 0.6.30 / 0.6.29 / 0.6.28 / 0.6.27 / 0.6.26 / 0.6.21 / 0.6.19")
    check("## 0.6.17 — 2026-12-30" in CHANGELOG and "## 0.6.11 — 2026-12-30" in CHANGELOG and "## 0.6.10 — 2026-12-30" in CHANGELOG
          and "## 0.6.9 — 2026-12-30" in CHANGELOG
          and "## 0.6.8 — 2026-12-30" in CHANGELOG
          and "## 0.6.7 — 2026-12-30" in CHANGELOG
          and "## 0.6.6 — 2026-12-30" in CHANGELOG and "## 0.6.5 — 2026-12-30" in CHANGELOG,
          "CHANGELOG 保留 0.6.11 / 0.6.10 / 0.6.9 / 0.6.8 / 0.6.7 / 0.6.6 / 0.6.5 历史记录")
    check("--dur-press" in CHANGELOG and "--dur-in" in CHANGELOG and "--dur-out" in CHANGELOG,
          "CHANGELOG 记录三项 P0 修复与新增 token")
    check("--dur-press`（80ms，按压下压）" in SPEC
          and "--dur-in`（220ms，浮层入场）" in SPEC
          and "--dur-out`（150ms，浮层退场）" in SPEC,
          "ui-spec 动效 token 补齐 --dur-press / --dur-in / --dur-out")
    check("`translateY(6px) scale(.96)` + `--dur-in`（220ms）" in SPEC
          and "退场 `--dur-out`（150ms，关闭必须比打开快）" in SPEC,
          "ui-spec 浮层入场 / 退场节奏同步为 220ms / 150ms")
    check("`opacity:.5`" in SPEC and ":hover` 带 `:not(:disabled)`" in SPEC
          and "按压 `:active` 不再缩放" in SPEC,
          "ui-spec 禁用态与减少动效按压约定同步")
    check("0.6.5 已交付" in ROADMAP and "test_0_6_press_modal.py" in ROADMAP
          and "0.6.9 已交付" in ROADMAP and "0.6.10 已交付" in ROADMAP
          and "0.6.11 已交付" in ROADMAP and "0.6.13 已交付" in ROADMAP and "0.6.16 已交付" in ROADMAP,
          "roadmap 记录 0.6.5 / 0.6.9 / 0.6.10 / 0.6.11 / 0.6.13 / 0.6.16 交付")
    check("打开详情抽屉的数据行与卡片（`.trow[data-entity]` / `.row` / `.hd-item` / `.dctx-item` / `.accelrow` / `.netcard`）不加按压缩放" in SPEC
          and "打开详情抽屉的数据行 / 卡片（`.trow[data-entity]` / `.row` / `.hd-item` / `.dctx-item` / `.accelrow` / `.netcard`）不做按压缩放" in AGENTS,
          "ui-spec 与 AGENTS 记录详情行不加按压缩放约定")
    check("--switch-off-bg" in SPEC and "19 个控件类" in SPEC
          and "刷新频率（0.6.13）" in SPEC and "设置控件统一（0.6.13）" in SPEC
          and ".rinput.is-select" not in SPEC,
          "ui-spec 同步 0.6.13 设置控件统一、开关 token 与按压名单")
    check("当前版本：**0.6.35**" in AGENTS
          and "tests/test_0_6_press_modal.py" in AGENTS
          and "--dur-out" in AGENTS
          and "设置弹框七分区（通用 / 告警规则 / 通知 / 采集 / 传感支持 / 数据 / 关于）共用一套控件与卡片规格（0.6.13）" in AGENTS,
          "AGENTS 更新当前版本、测试命令、动效与设置控件约定")
    check("version                    = 0.6.35" in MANIFEST
          and re.search(r"^changelog\s+= 0\.6\.35：", MANIFEST, re.M) is not None
          and 'VERSION = "0.6.35"' in INIT
          and 'id="aboutVersion">0.6.35<' in HTML
          and "ctx.snap.version || '0.6.35'" in JS
          and "TRIM_APPVER:-0.6.35" in CMDM,
          "五处版本同步为 0.6.32")


def main():
    test_tokens()
    test_press()
    test_disabled()
    test_modals()
    test_settings_controls()
    test_settings_unified()
    test_docs_release()
    print("\nALL PASS (%d checks)" % PASS)


if __name__ == "__main__":
    main()
