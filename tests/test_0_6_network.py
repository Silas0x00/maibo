#!/usr/bin/env python3
"""0.6.4 网络板块页首卡片改版回归测试（静态断言，不访问外网）。

覆盖：
1. 页首 HTML：左栏速率摘要（双速率 / 副标 / 双峰值）+ 右栏当前值图例 + 双折线图
2. 前端渲染：图例当前值与副标文案、空态与 title 说明
3. 趋势图配置：无面积填充双折线（fill: false，方向色 --rx / --tx）
4. 样式：两栏网格、左栏方向色箭头、峰值贴底、窄屏单列
5. 文档与版本同步

运行：python3 tests/test_0_6_network.py
"""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
JS = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
CSS = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")
HTML = (ROOT / "package" / "app" / "www" / "index.html").read_text(encoding="utf-8")
CHANGELOG = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
SPEC = (ROOT / "docs" / "ui-spec.md").read_text(encoding="utf-8")
ROADMAP = (ROOT / "docs" / "roadmap.md").read_text(encoding="utf-8")
AGENTS = (ROOT / "AGENTS.md").read_text(encoding="utf-8")
MANIFEST = (ROOT / "package" / "manifest").read_text(encoding="utf-8")
INIT = (ROOT / "package" / "app" / "maibo" / "__init__.py").read_text(encoding="utf-8")
CMDM = (ROOT / "package" / "cmd" / "main").read_text(encoding="utf-8")

PASS = 0


def check(cond, msg):
    global PASS
    if not cond:
        raise AssertionError(msg)
    PASS += 1
    print("  ok  " + msg)


def test_hero_markup():
    print("[1] 页首 HTML 结构")
    m = re.search(r'<article class="dcard glass net-hero">(.*?)</article>', HTML, re.S)
    check(m is not None, "网络 hero 使用 .net-hero 卡片")
    block = m.group(1)
    check('class="net-rail"' in block and 'class="net-main"' in block,
          "卡片分为左栏速率摘要 .net-rail 与右栏图表 .net-main")
    rail = block.split('class="net-main"')[0]
    main = block.split('class="net-main"')[1]
    check('class="net-rate hbig-main is-rx"' in rail
          and 'id="netBig"' in rail
          and 'href="#i-down"' in rail
          and 'class="net-rate hbig-main is-tx"' in rail
          and 'id="netBigUp"' in rail
          and 'href="#i-up"' in rail,
          "左栏竖排 ↓ 下载 / ↑ 上传两个大号速率读数（保留 hbig-main 计数）")
    check('<div class="hsub" id="netSub">下载和上传</div>' in rail,
          "左栏副标默认显示「下载和上传」")
    check('class="net-peaks"' in rail
          and '<em>下载峰值</em><b data-stat="peak">' in rail
          and '<em>上传峰值</em><b data-stat="peak1">' in rail,
          "左栏底部并列「下载峰值 / 上传峰值」")
    check('class="net-legend legend"' in main
          and 'id="netLegendDown"' in main and 'id="netLegendUp"' in main
          and 'style="--sc:var(--rx)"' in main and 'style="--sc:var(--tx)"' in main,
          "右栏顶部图例带当前值节点并绑定方向色")
    check('class="herochart" data-hero="net"' in main
          and 'id="netAxisMax"' in main and 'id="netAxisMid"' in main
          and '>0 MB/s<' in main and 'class="hc-x"' in main,
          "图例下方保留网络趋势图（右 Y 轴三档 + 底部三段时间）")
    check('hbig is-dual' not in HTML
          and len(re.findall(r'class="[^"]*\bhbig-main\b', HTML)) == 11,
          "旧网络 hero 结构已移除且 hbig-main 总数保持 11")


def test_render_js():
    print("[2] 前端渲染与趋势图配置")
    check("setText('netLegendDown', fmtRate(net.rx_mbps));" in JS
          and "setText('netLegendUp', fmtRate(net.tx_mbps));" in JS,
          "图例当前值随下载 / 上传速率刷新（fmtRate）")
    check("netSubEl.textContent = '下载和上传';" in JS
          and "netSubEl.title = sub;" in JS,
          "副标固定「下载和上传」，在线接口 / 成员口径移入 title")
    check("sub += ' · 下载与上传分开统计（bond 成员口不重复计入）';" in JS
          and "sub = '未检测到网络接口';" in JS,
          "原动态说明仍完整保留在 title 中（含无接口空态）")
    net_conf = JS.split("if (name === 'net') {", 1)[1].split("if (name === 'temp')", 1)[0]
    check("axis: [fmtRateAxis(upn), fmtRateAxis(upn / 2), '0 MB/s'], fill: false," in net_conf
          and "{ hist: 'netRx', name: '下载', color: 'var(--rx)' }" in net_conf
          and "{ hist: 'netTx', name: '上传', color: 'var(--tx)' }" in net_conf,
          "趋势图配置为无面积填充双折线（下载 --rx / 上传 --tx）")


def test_css_layout():
    print("[3] 页首样式与响应式")
    check(".net-hero {\n  display: grid; grid-template-columns: minmax(146px, 186px) minmax(0, 1fr);\n  column-gap: 22px; row-gap: 0; align-items: stretch;\n}" in CSS,
          "桌面两栏网格 minmax(146px,186px) + 1fr、列距 22px")
    check(".net-rate-ic { display: inline-grid; place-items: center; width: 17px; height: 17px; flex: none; color: var(--rx); }" in CSS
          and ".net-rate.is-tx .net-rate-ic { color: var(--tx); }" in CSS
          and ".net-rate .hnum { font-size: 36px; letter-spacing: -.03em; line-height: 1.04; }" in CSS,
          "速率箭头用方向色 --rx / --tx，数字 36px 墨色")
    check("width: 100%; margin-top: auto; padding-top: 18px;" in CSS
          and "grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px 10px;" in CSS,
          "底部双峰值两列等宽并贴底")
    check(".net-legend .lg i { width: 12px; height: 2px; border-radius: 999px; background: var(--sc); }" in CSS
          and ".net-legend .lg b { color: var(--ink); font-weight: 800; font-variant-numeric: tabular-nums; }" in CSS,
          "图例短横用方向色、当前值墨色等宽数字")
    check(".net-main .hc-plot { height: auto; flex: 1; min-height: 170px; }" in CSS
          and "@media (max-width: 760px) {\n  .net-hero { grid-template-columns: minmax(0, 1fr); row-gap: 10px; }" in CSS
          and ".net-main .hc-plot { min-height: 132px; height: 132px; flex: none; }" in CSS,
          "右栏图表占满余量，≤760px 单列且图高 132px")


def test_docs_and_version():
    print("[4] 文档与版本同步")
    check("## 0.6.4 — 2026-12-29" in CHANGELOG
          and "重新设计网络板块页首卡片" in CHANGELOG
          and "netLegendDown" in CHANGELOG,
          "CHANGELOG 顶部记录 0.6.4 网络页首改版")
    check("聚合总览（0.6.4 改版）" in SPEC
          and "net-legend" in SPEC and "fill: false" in SPEC
          and "≤760px 改为单列" in SPEC,
          "ui-spec 同步网络页首两栏布局、图例与无填充双折线")
    check("0.6.4 已交付" in ROADMAP and "无填充双折线" in ROADMAP
          and "**真机待确认**" in ROADMAP.split("0.6.4 已交付", 1)[1].split("\n", 1)[0],
          "roadmap 记录 0.6.4 交付与真机待确认项")
    check("当前版本：**0.6.29**" in AGENTS
          and "0.6.4 改版页首" in AGENTS
          and "tests/test_0_6_network.py" in AGENTS,
          "AGENTS 更新当前版本、网络页约定与测试命令")
    check("version                    = 0.6.29" in MANIFEST
          and 'VERSION = "0.6.29"' in INIT
          and 'id="aboutVersion">0.6.29<' in HTML
          and "ctx.snap.version || '0.6.29'" in JS
          and "TRIM_APPVER:-0.6.29" in CMDM,
          "五处版本同步为 0.6.29")


def main():
    test_hero_markup()
    test_render_js()
    test_css_layout()
    test_docs_and_version()
    print("ALL PASS (%d checks)" % PASS)


if __name__ == "__main__":
    main()
