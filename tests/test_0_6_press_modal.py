#!/usr/bin/env python3
"""0.6.5 界面工艺修复第一批（P0 三项）回归测试（静态断言，不访问外网）。

覆盖：
1. 动效 token：--dur-press / --dur-in / --dur-out，transition 无裸时长
2. 按压反馈：统一 :active 下压 80ms，23 个按压类 + .tool 补 transform 弹簧过渡，减少动效取消缩放
3. 禁用态：.dbtn:disabled 补齐，禁用态统一 not-allowed，hover 排除 :disabled
4. 弹层动效：9 组弹层 / 浮层 translateY(6px) scale(.96)，入场 --dur-in / 退场 --dur-out
5. 文档与版本同步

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
    ".tcat", ".sens-chip", ".netcard", ".accelrow", ".dbtn", ".btn", ".sbtn", ".infoi", ".ni-read",
    ".pick-opt", ".pm-cell", ".apg-btn", ".rseg-btn", ".hero-rule", ".link", ".row", ".hd-item",
    ".dctx-item", ".seg", ".switch", ".trow[data-entity]", ".settings-close", ".drawer-close",
)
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
    m = re.search(r"\.seg, \.switch, \.trow\[data-entity\], \.settings-close, \.drawer-close\):active \{([^{}]*)\}", CSS)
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
    check(not missing, "23 个按压类均补齐 transform 弹簧过渡（--dur-2 / --ease-spring）")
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
        ".link:hover:not(:disabled)", ".rc-revert:hover:not(:disabled)",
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


def test_docs_release():
    print("[5] 文档与版本同步")
    check(CHANGELOG.startswith("# Changelog\n\n## 0.6.5 — 2026-12-30"),
          "CHANGELOG 顶部记录 0.6.5（2026-12-30）")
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
    check("0.6.5 已交付" in ROADMAP and "test_0_6_press_modal.py" in ROADMAP,
          "roadmap 记录 0.6.5 交付")
    check("当前版本：**0.6.5**" in AGENTS
          and "tests/test_0_6_press_modal.py" in AGENTS
          and "--dur-out" in AGENTS,
          "AGENTS 更新当前版本、测试命令与动效约定")
    check("version                    = 0.6.5" in MANIFEST
          and re.search(r"^changelog\s+= 0\.6\.5：", MANIFEST, re.M) is not None
          and 'VERSION = "0.6.5"' in INIT
          and 'id="aboutVersion">0.6.5<' in HTML
          and "ctx.snap.version || '0.6.5'" in JS
          and "TRIM_APPVER:-0.6.5" in CMDM,
          "五处版本同步为 0.6.5")


def main():
    test_tokens()
    test_press()
    test_disabled()
    test_modals()
    test_docs_release()
    print("\nALL PASS (%d checks)" % PASS)


if __name__ == "__main__":
    main()
