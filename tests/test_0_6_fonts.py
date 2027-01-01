#!/usr/bin/env python3
"""0.6.23–0.6.32 内置字体回归测试（静态断言，不访问外网）。

覆盖：
1. 三款 woff2（Nunito / Noto Sans SC / JetBrains Mono）与三份 OFL 许可文本随包存在且内容未变
2. maibo.css 的 @font-face、--font-sans / --font-num / --font-mono 与等宽替换
3. server.py 静态 MIME（.woff2 → font/woff2）与同源 CSP
4. 状态分享图使用内置字体栈并等待 document.fonts.load
5. 版本五处 / 文档同步（0.6.32，保留 0.6.23–0.6.31 历史）

运行：python3 tests/test_0_6_fonts.py
"""
import hashlib
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WWW = ROOT / "package" / "app" / "www"
FONTS = WWW / "fonts"
CSS = (WWW / "maibo.css").read_text(encoding="utf-8")
JS = (WWW / "maibo.js").read_text(encoding="utf-8")
HTML = (WWW / "index.html").read_text(encoding="utf-8")
SHARE = (ROOT / "frontend" / "src" / "share.js").read_text(encoding="utf-8")
SERVER = (ROOT / "package" / "app" / "server.py").read_text(encoding="utf-8")
MANIFEST = (ROOT / "package" / "manifest").read_text(encoding="utf-8")
INIT = (ROOT / "package" / "app" / "maibo" / "__init__.py").read_text(encoding="utf-8")
CMDM = (ROOT / "package" / "cmd" / "main").read_text(encoding="utf-8")
CHANGELOG = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
SPEC = (ROOT / "docs" / "ui-spec.md").read_text(encoding="utf-8")
ARCH = (ROOT / "docs" / "architecture.md").read_text(encoding="utf-8")
ROADMAP = (ROOT / "docs" / "roadmap.md").read_text(encoding="utf-8")
DEV = (ROOT / "docs" / "development.md").read_text(encoding="utf-8")
AGENTS = (ROOT / "AGENTS.md").read_text(encoding="utf-8")

PASS = 0


def check(cond, msg):
    global PASS
    if not cond:
        raise AssertionError(msg)
    PASS += 1
    print("  ok  " + msg)


def sha256(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def test_assets():
    print("[1] 字体与许可文本随包")
    assets = {
        "nunito.woff2": (42172, "392ceb65b76c2fb3b67c410d5944b2c95d2feec1bebc18ca5d6c8600b66b1789"),
        "noto-sans-sc.woff2": (2134392, "df005dfb4b0b21a15c93aa43e4d5ebc716f1edd6d1d24879d8fe57e32561fcae"),
        "jetbrains-mono.woff2": (39540, "71994b58182d2fc513ba3b7b540a23e4c9b27f75012c14c330229ee7ad0f228a"),
        "OFL-Nunito.txt": (4385, "580df76c95a1ec5ab878ceb25bb3d85c6a076804e9c970c8c6972aea775fdf65"),
        "OFL-NotoSansSC.txt": (4388, "1c05c68c34f9708415aada51f17e1b0092d2cea709bf4a94cd38114f9e73d7d9"),
        "OFL-JetBrainsMono.txt": (4399, "a76abf002c49097d146e86740a3105a5d00450b1592e820a1109a8c5680cd697"),
    }
    for name, (size, digest) in assets.items():
        p = FONTS / name
        check(p.is_file(), "字体包内存在 %s" % name)
        check(p.stat().st_size == size, "%s 大小未变（%d 字节）" % (name, size))
        check(sha256(p) == digest, "%s 校验和未变" % name)
        if name.endswith(".woff2"):
            check(p.read_bytes()[:4] == b"wOF2", "%s 为 woff2 字体" % name)
    licenses = {
        "OFL-Nunito.txt": ["SIL OPEN FONT LICENSE", "Version 1.1",
                           "Copyright 2014 The Nunito Project Authors"],
        "OFL-NotoSansSC.txt": ["SIL OPEN FONT LICENSE", "Version 1.1",
                               "Copyright 2014-2021 Adobe", "Reserved Font Name 'Source'"],
        "OFL-JetBrainsMono.txt": ["SIL OPEN FONT LICENSE", "Version 1.1",
                                  "Copyright 2020 The JetBrains Mono Project Authors"],
    }
    for name, needles in licenses.items():
        text = (FONTS / name).read_text(encoding="utf-8")
        check(all(n in text for n in needles),
              "%s 为上游 OFL-1.1 原文并保留版权声明" % name)


def test_css():
    print("[2] @font-face 与字体栈")
    faces = [
        ("Nunito", "fonts/nunito.woff2", "200 1000"),
        ("Noto Sans SC", "fonts/noto-sans-sc.woff2", "100 900"),
        ("JetBrains Mono", "fonts/jetbrains-mono.woff2", "100 800"),
    ]
    check(CSS.count("@font-face") == 3, "maibo.css 仅声明三组 @font-face")
    for family, url, weight in faces:
        pat = (r'font-family: "%s";\s+src: url\("%s"\) format\("woff2"\);\s+'
               r"font-weight: %s;\s+font-style: normal;\s+font-display: swap;") % (
                   re.escape(family), re.escape(url), re.escape(weight))
        check(re.search(pat, CSS) is not None,
              "%s 同源 woff2、可变字重 %s、font-display: swap" % (family, weight))
    check('--font-sans: "Noto Sans SC", "Nunito", system-ui, sans-serif;' in CSS,
          "全局 --font-sans 为 Noto Sans SC → Nunito → system-ui")
    check('--font-num: "Nunito", "Noto Sans SC", system-ui, sans-serif;' in CSS,
          "--font-num 为大读数提供 Nunito → Noto Sans SC → system-ui")
    check('--font-mono: "JetBrains Mono", "Noto Sans SC", ui-monospace, monospace;' in CSS,
          "全局 --font-mono 为 JetBrains Mono → Noto Sans SC → 等宽回退")
    check("font-family: var(--font-sans);" in CSS, "body 使用 var(--font-sans)")
    check(re.search(r"body \{[^}]*font-family: var\(--font-sans\);\s+font-weight: 500;",
                    CSS, re.S) is not None, "正文默认字重 500")
    for sel in (".num", ".hnum", ".tk-val", ".al-bignum"):
        rule = re.search(r"(?m)^" + re.escape(sel) + r"\s*\{([^}]*)\}", CSS, re.S)
        check(rule is not None and "font-family: var(--font-num);" in rule.group(1)
              and "font-weight: 700;" in rule.group(1),
              "%s 使用 Nunito 700（--font-num）" % sel)
    for sel in (".sc-val", ".sub .v", ".unit", ".hunit"):
        rule = re.search(r"(?m)^" + re.escape(sel) + r"\s*\{([^}]*)\}", CSS, re.S)
        check(rule is not None and "font-weight: 700;" in rule.group(1)
              and "font-family: var(--font-num);" not in rule.group(1),
              "%s 使用 Noto 700（不切换为 --font-num）" % sel)
    check(re.search(r"\.cname \{[^}]*font-weight: 700;", CSS) is not None
          and re.search(r"\.rseg-btn\.on \{[^}]*font-weight: 700;", CSS) is not None,
          "标题与强调标签 700")
    check("button, input, select, textarea { font-family: inherit; }" in CSS,
          "表单控件继承全局字体")
    check("code, kbd, samp, pre { font-family: var(--font-mono); }" in CSS,
          "普通 code / kbd / samp / pre 使用等宽内置字体")
    for sel in (".mono", ".ncode", ".dlogs", ".drv-dev", ".denv-row span", ".denv-row b"):
        pat = re.escape(sel) + r"\s*\{[^}]*font-family: var\(--font-mono\);"
        check(re.search(pat, CSS, re.S) is not None, "%s 使用 var(--font-mono)" % sel)
    check("-apple-system" not in CSS and "SF Pro Text" not in CSS
          and "PingFang SC" not in CSS and "SFMono-Regular" not in CSS
          and "Menlo" not in CSS, "旧系统字体栈与 ui-monospace 栈已移除")
    check("url(http" not in CSS and "googleapis" not in CSS and "cdn." not in CSS,
          "字体全部同源，不引外链 CDN")


def test_server():
    print("[3] 静态 MIME 与 CSP")
    check('".woff2": "font/woff2",' in SERVER,
          "静态 MIME 表补充 .woff2 → font/woff2")
    check("default-src 'self'" in SERVER and "font-src" not in SERVER,
          "CSP 保持同源，未放宽外链字体")


def test_share():
    print("[4] 状态分享图字体")
    for name, text in (("share.js", SHARE), ("maibo.js", JS)):
        check('var SHARE_FONT = \'"Noto Sans SC", "Nunito", system-ui, sans-serif\';' in text,
              "%s SHARE_FONT 使用 Noto Sans SC 优先的内置字体栈" % name)
        check("function ensureShareFonts(cb)" in text and "document.fonts.load" in text,
              "%s 绘制前通过 document.fonts.load 等待字体" % name)
        check('document.fonts.load(\'600 26px "Nunito"\', \'0\')' in text
              and 'document.fonts.load(\'600 26px "Noto Sans SC"\', \'脉搏\')' in text,
              "%s 显式加载 Nunito 与 Noto Sans SC" % name)
        check("'700 26px ' + SHARE_FONT" in text and "'700 18px ' + SHARE_FONT" in text
              and "'700 11.5px ' + SHARE_FONT" in text
              and "'800 26px ' + SHARE_FONT" not in text,
              "%s 状态图主读数 / 标题为 700，与界面字重协调" % name)
        check(text.count("ensureShareFonts(") >= 3 and "statusToken === shareToken" in text,
              "%s 字体就绪后重绘状态图且导出前等待" % name)


def test_docs_version():
    print("[5] 版本与文档同步")
    check("version                    = 0.6.35" in MANIFEST, "manifest 版本为 0.6.32")
    check(re.search(r"^changelog\s+= 0\.6\.35：", MANIFEST, re.M) is not None,
          "manifest changelog 以 0.6.32：开头")
    check('VERSION = "0.6.35"' in INIT, "__init__.py 版本为 0.6.32")
    check('id="aboutVersion">0.6.35<' in HTML, "index.html 关于版本为 0.6.32")
    check("ctx.snap.version || '0.6.35'" in JS, "maibo.js 回退版本为 0.6.32")
    check('"version": "0.6.35"' in JS, "maibo.js Webhook 示例版本为 0.6.32")
    check("TRIM_APPVER:-0.6.35" in CMDM, "cmd/main 回退版本为 0.6.32")
    check(CHANGELOG.startswith("# Changelog\n\n## 0.6.35 — 2027-01-01"),
          "CHANGELOG 顶部记录 0.6.32（2026-12-31）")
    block32 = CHANGELOG.split("## 0.6.32", 1)[1].split("## 0.6.31", 1)[0]
    check("系统盘 lane" in block32 and "--accent" in block32 and "is-free" in block32,
          "CHANGELOG 0.6.32 记录拓扑系统盘 lane 改用品牌蓝与中性灰范围")
    block31 = CHANGELOG.split("## 0.6.31", 1)[1].split("## 0.6.30", 1)[0]
    check("系统盘 lane" in block31 and "--disk" in block31 and "is-free" in block31,
          "CHANGELOG 0.6.31 记录拓扑系统盘 lane 改用 --disk 与中性灰范围")
    block30 = CHANGELOG.split("## 0.6.30", 1)[1].split("## 0.6.29", 1)[0]
    check("拓扑" in block30 and "读写" in block30 and ".tpo-rw" in block30,
          "CHANGELOG 0.6.30 记录拓扑磁盘实时读写")
    block29 = CHANGELOG.split("## 0.6.29", 1)[1].split("## 0.6.28", 1)[0]
    check("折叠" in block29 and "state.capVolsOpen" in block29,
          "CHANGELOG 0.6.29 记录多存储空间折叠")
    block28 = CHANGELOG.split("## 0.6.28", 1)[1].split("## 0.6.27", 1)[0]
    check("存储拓扑" in block28 and "系统盘" in block28 and "磁盘仓" in block28,
          "CHANGELOG 0.6.28 记录系统盘展示与图形化存储拓扑")
    block27 = CHANGELOG.split("## 0.6.27", 1)[1].split("## 0.6.26", 1)[0]
    check("0.6.27" in block27 and "覆盖安装" in block27,
          "CHANGELOG 0.6.27 记录补丁版本递增与覆盖安装")
    block26 = CHANGELOG.split("## 0.6.26", 1)[1].split("## 0.6.25", 1)[0]
    check(all(x in block26 for x in ("backdrop-filter", "泛白", "portbubble")),
          "CHANGELOG 0.6.26 记录滚动区玻璃防漏绘修复")
    block25 = CHANGELOG.split("## 0.6.25", 1)[1].split("## 0.6.24", 1)[0]
    check(all(x in block25 for x in ("铃铛", "红色圆点", "padding-top")),
          "CHANGELOG 0.6.25 记录通知角标恢复旧版口径与设置首行间距")
    block = CHANGELOG.split("## 0.6.24", 1)[1].split("## 0.6.23", 1)[0]
    check(all(x in block for x in ("铃铛", "Noto Sans SC", "Nunito", "休眠中",
                                   "info", "恢复默认")),
          "CHANGELOG 0.6.24 记录字体、铃铛、休眠、图标与恢复默认修复")
    old = CHANGELOG.split("## 0.6.23", 1)[1].split("## 0.6.22", 1)[0]
    check(all(x in old for x in ("Nunito", "Noto Sans SC", "JetBrains Mono",
                                 "OFL 1.1", "font/woff2", "document.fonts.load",
                                 "字重校准")),
          "CHANGELOG 保留 0.6.23 内置字体、OFL 1.1、MIME、字重校准与分享图加载记录")
    check('--font-sans: "Noto Sans SC", "Nunito", system-ui, sans-serif' in SPEC
          and '--font-num: "Nunito", "Noto Sans SC", system-ui, sans-serif' in SPEC
          and "--font-mono" in SPEC and "字体全部同源内置（0.6.23" in SPEC
          and "字重校准（0.6.24）" in SPEC and "主读数 30px / 700" in SPEC
          and "-apple-system" not in SPEC and "SF Pro Text" not in SPEC,
          "ui-spec 同步 Noto 优先字体栈、--font-num 与 0.6.24 字重校准并移除旧系统字体栈")
    check("www/fonts/" in ARCH and "font/woff2" in ARCH,
          "architecture 同步字体目录与 woff2 MIME")
    check("0.6.23 已交付" in ROADMAP and "0.6.24 已交付" in ROADMAP
          and "0.6.25 已交付" in ROADMAP and "0.6.26 已交付" in ROADMAP
          and "0.6.27 已交付" in ROADMAP and "0.6.28 已交付" in ROADMAP
          and "0.6.29 已交付" in ROADMAP and "0.6.30 已交付" in ROADMAP
          and "0.6.32 已交付" in ROADMAP and "0.6.31 已交付" in ROADMAP and "Nunito" in ROADMAP,
          "roadmap 记录 0.6.23 / 0.6.24 / 0.6.25 / 0.6.26 / 0.6.27 / 0.6.28 / 0.6.29 / 0.6.30 / 0.6.31 / 0.6.32 交付")
    check("当前版本：**0.6.35**" in AGENTS and "内置字体（0.6.23）" in AGENTS
          and "界面修复（0.6.25）" in AGENTS and "界面修复（0.6.26）" in AGENTS
          and "存储显示与拓扑图（0.6.28）" in AGENTS
          and "多存储空间折叠与聚合（0.6.29）" in AGENTS
          and "拓扑磁盘读写（0.6.30）" in AGENTS
          and "拓扑系统盘 lane 配色（0.6.31–0.6.32）" in AGENTS
          and "--font-num" in AGENTS and "tests/test_0_6_fonts.py" in AGENTS,
          "AGENTS 同步当前版本、内置字体约定与测试命令")
    check("python3 tests/test_0_6_fonts.py" in DEV,
          "development 回归测试清单登记字体测试")


def main():
    print("== 0.6.23–0.6.32 内置字体回归测试 ==")
    test_assets()
    test_css()
    test_server()
    test_share()
    test_docs_version()
    print("ALL PASS (%d checks)" % PASS)


if __name__ == "__main__":
    main()
