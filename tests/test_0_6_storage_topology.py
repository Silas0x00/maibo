#!/usr/bin/env python3
"""0.6.28–0.6.32 磁盘显示补全、存储拓扑图、多存储空间折叠、拓扑每盘读写与系统盘 lane 配色回归测试（静态断言）。

覆盖：
1. 概览存储卡追加系统盘行与数据卷容量口径不变
2. 存储页容量卡系统盘行、摘要系统盘计数与旧列表拓扑清理
3. 图形化存储拓扑：模型（存储空间 / 系统盘 / 未挂载阵列 / 未分配磁盘）、多盘磁盘仓与响应式几何
4. 动画、交互、无障碍、原位更新与签名缓存
5. 样式边界：不重新引入 backdrop-filter、reduced-motion / forced-colors、无新 #id / !important
6. 0.6.30 拓扑磁盘节点实时读写（节点高度 / 精简文案 / 悬停提示 / 原位更新）
7. 0.6.29 多存储空间折叠 / 聚合（概览前 3 + 汇总、容量卡前 4 + 展开 / 收起 / 限高滚动）
8. 0.6.29–0.6.32 版本与文档同步

运行：python3 tests/test_0_6_storage_topology.py
"""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WWW = ROOT / "package" / "app" / "www"
CSS = (WWW / "maibo.css").read_text(encoding="utf-8")
JS = (WWW / "maibo.js").read_text(encoding="utf-8")
HTML = (WWW / "index.html").read_text(encoding="utf-8")
SRC = ROOT / "frontend" / "src"
TOPO = (SRC / "storage-topology.js").read_text(encoding="utf-8")
STORAGE = (SRC / "storage.js").read_text(encoding="utf-8")
OVERVIEW = (SRC / "overview.js").read_text(encoding="utf-8")
CHARTS = (SRC / "charts.js").read_text(encoding="utf-8")
BINDINGS = (SRC / "bindings-events.js").read_text(encoding="utf-8")
INFO_DICT = (SRC / "info-dict.js").read_text(encoding="utf-8")
MANIFEST = (ROOT / "package" / "manifest").read_text(encoding="utf-8")
INIT = (ROOT / "package" / "app" / "maibo" / "__init__.py").read_text(encoding="utf-8")
CMDM = (ROOT / "package" / "cmd" / "main").read_text(encoding="utf-8")
CHANGELOG = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
SPEC = (ROOT / "docs" / "ui-spec.md").read_text(encoding="utf-8")
DATA_DOC = (ROOT / "docs" / "data-sources.md").read_text(encoding="utf-8")
ROADMAP = (ROOT / "docs" / "roadmap.md").read_text(encoding="utf-8")
AGENTS = (ROOT / "AGENTS.md").read_text(encoding="utf-8")
DEV = (ROOT / "docs" / "development.md").read_text(encoding="utf-8")

PASS = 0


def check(cond, msg):
    global PASS
    if not cond:
        raise AssertionError(msg)
    PASS += 1
    print("  [PASS]", msg)


def test_overview_system_row():
    print("[1] 概览存储卡系统盘行与容量口径")
    check("var sysVols = (st.volumes || []).filter(function (v) { return v && v.kind === 'system'; });"
          in OVERVIEW, "概览存储卡单独筛选系统盘卷")
    check("var vols = (st.volumes || []).filter(function (v) { return v && v.kind !== 'system'; });"
          in OVERVIEW, "概览存储卡数据卷仍不含系统盘")
    check('lgHtml += \'<span class="lg volrow is-sys" title="\'' in OVERVIEW,
          "概览存储明细末尾追加 .lg.volrow.is-sys 系统盘行")
    check("系统盘单独列出，不计入数据存储空间合计" in OVERVIEW
          and "v.label || '系统盘'" in OVERVIEW
          and "v.mount || '/'" in OVERVIEW,
          "系统盘行 tooltip 注明单独列出 / 不计入合计，并兼容旧数据缺少 label / mount")
    check("is-sys\" title=\"' +" in OVERVIEW and "data-key" not in
          OVERVIEW.split("sysVols.forEach(function (v) {", 1)[1].split("});", 1)[0],
          "系统盘行不带 data-key，不参与概览分段条联动")
    check("labels.push(label + ' ' + pctTxt + '（单独列出，不计入合计）');" in OVERVIEW,
          "概览存储条 aria-label 标注系统盘单独列出")
    check("var ovPool = storagePoolUsage(st);" in JS
          and "均按数据存储空间合计、不含系统盘" in JS,
          "容量主读数与口径说明保持不变（不含系统盘）")
    check(".lg.volrow.is-sys {" in CSS
          and ".lg.volrow.is-sys i { background: var(--ink-3); }" in CSS
          and "border-top: 1px solid var(--hairline)" in
          CSS.split(".lg.volrow.is-sys {", 1)[1].split("}", 1)[0],
          "系统盘行样式：分隔线 + 中性灰圆点")


def test_storage_system_disk():
    print("[2] 存储页系统盘显示与旧列表拓扑清理")
    check("sysVols.length + ' 块系统盘</span>'" in STORAGE,
          "存储页汇总 chips 追加「N 块系统盘」")
    check('class="dcap-row is-sys"' in STORAGE
          and "不计入上方容量合计" in STORAGE
          and "v.label || '系统盘'" in STORAGE,
          "容量卡系统盘行保留并标注不计入上方容量合计")
    check(".dcap-row.is-sys {" in CSS
          and ".dcap-row.is-sys .dcap-dot { background: var(--ink-3); }" in CSS,
          "容量卡系统盘行样式为分隔线 + 中性灰圆点")
    check("renderStorageTopology(ctx);" in STORAGE
          and "function renderStorageTopology(ctx)" not in STORAGE,
          "storage.js 仍调用新拓扑渲染函数，旧列表实现已移除")
    for old in (".topo-list", ".topo-item", ".topo-disks", ".topo-pool", ".topo-arr"):
        check(old not in CSS and old not in JS and old not in HTML,
              "旧拓扑列表样式 / 标记已清理：%s" % old)
    check('class="tpo-stage" id="storageTopo"' in HTML
          and "本机 → 存储空间 → 阵列 → 成员磁盘 · 点击存储空间或磁盘查看详情" in HTML,
          "拓扑容器改为 .tpo-stage 并更新说明文案")
    check('id="storageTopoPanel"' in HTML and "存储拓扑" in HTML,
          "存储拓扑面板保留")


def test_topology_model_and_layout():
    print("[3] 图形化存储拓扑模型、磁盘仓与响应式几何")
    mf = json.loads((ROOT / "frontend" / "manifest.json").read_text(encoding="utf-8"))
    srcs = mf.get("sources", [])
    check("storage-topology.js" in srcs
          and srcs.index("storage-topology.js") == srcs.index("storage.js") + 1,
          "manifest 在 storage.js 之后登记 storage-topology.js 分片")
    check(len(list(SRC.glob("*.js"))) == len(srcs) == 34,
          "前端分片清单与磁盘一致（34 个分片）")
    check("function renderStorageTopology(ctx)" in TOPO
          and "function topoModel(ctx)" in TOPO
          and "function topoPlan(model, W)" in TOPO,
          "拓扑渲染函数与模型 / 布局规划位于独立分片")
    check("kind: v.kind === 'system' ? 'sys' : 'vol'" in TOPO
          and "kind: 'orphan'" in TOPO
          and "kind: 'free'" in TOPO
          and "title: '未分配磁盘'" in TOPO
          and "title: '未挂载到存储空间'" in TOPO,
          "lane 覆盖数据卷 / 系统盘 / 未挂载阵列 / 未分配磁盘")
    check("sysVols.length + ' 块系统盘'" in TOPO
          and "root.sub" in TOPO and "运行正常" in TOPO,
          "根节点汇总磁盘 / 存储空间 / 系统盘数量与整体状态")
    sys_branch = TOPO.split("else if (lane.kind === 'sys') {", 1)[1].split(
        "} else if (lane.kind === 'free')", 1)[0]
    check("top = '直通'" in sys_branch
          and "p.compact ? '系统盘' : '系统盘 · 不入阵列'" in sys_branch
          and "未检测到阵列" not in sys_branch,
          "系统盘直通显示「直通 / 系统盘 · 不入阵列」且不再出现「未检测到阵列」")
    check("function topoDiskGrid(" in TOPO
          and "tpo-bay" in TOPO
          and "diskMin" in TOPO and "diskMax" in TOPO
          and "shift = Math.max(0, diskArea - grid.bayW)" in TOPO
          and "x: gridX + (nd.x - diskX)" in TOPO,
          "多盘磁盘仓网格换行，宽屏磁盘仓右对齐")
    check("if (W < 560)" in TOPO
          and "var narrow = innerW < 268;" in TOPO
          and "if (rawW < 200) rawW = 880;" in TOPO,
          "≥560 三列、<560 双行、内宽 <268 纵向堆叠，隐藏容器保底宽度")
    check("showTile = !p.compact || v.w >= 160" in TOPO
          and "pctW = Math.ceil(topoMeasure(pctTxt, 12.5)) + 2" in TOPO,
          "紧凑卡片按宽度隐藏图标并动态预留百分比宽度，避免文字截断")
    check("topoTrunc(" in TOPO and "topoMeasure(" in TOPO
          and "topoOrth(" in TOPO and "rx=\"' + (TOPO_NODE_R + 8) + '\"" in TOPO,
          "文本测量 / 截断、圆角折线与磁盘仓圆角（10 + 8 = 18）就位")
    check("'只读挂载'" in TOPO
          and "'一致性差异 ' + arr.mismatch_cnt" in TOPO
          and "' 块成员有读取错误'" in TOPO
          and "syncLabel(syncAction)" in TOPO
          and "data-topo-syncbar" in TOPO and "data-topo-arrpct" in TOPO,
          "只读挂载、一致性差异、成员读取错误与同步进度保留")


def test_topology_animation_interaction_live():
    print("[4] 动画、交互、原位更新与缓存")
    topo_css = CSS.split("/* ============ 0.6.28：存储拓扑图（内联 SVG） ============ */",
                         1)[1].split(".st-topwriter {", 1)[0]
    check(".tpo-flow {" in topo_css and "animation: tpoFlow" in topo_css
          and "@keyframes tpoFlow" in topo_css
          and ".tpo-led.is-busy {" in topo_css and "@keyframes tpoLed" in topo_css
          and ".tpo-anim {" in topo_css and "@keyframes tpoRise" in topo_css
          and "@keyframes tpoGrow" in topo_css
          and ".tpo-lane.tpo-anim .tpo-bar-fill {" in topo_css,
          "拓扑动效完整：连线流动 / LED 呼吸 / 入场错峰 / 容量条增长")
    check(".tpo-lane:hover .tpo-flow { opacity: .95; stroke-width: 2.5; }" in topo_css
          and ".tpo-lane:hover .tpo-lane-bg {" in topo_css
          and ".tpo-lane:hover .tpo-bay {" in topo_css
          and ".tpo-lane.is-sync .tpo-flow { animation-duration: var(--dur-topo-flow-fast);" in topo_css
          and ".tpo-node.is-link:hover {" in topo_css,
          "lane / 节点悬停高亮，阵列同步时流动加速")
    check(".tpo-flow, .tpo-led.is-busy, .tpo-anim, .tpo-bar-fill { animation: none !important; }"
          in CSS and ".tpo-node.is-link:hover { transform: none; }" in CSS,
          "prefers-reduced-motion 关闭拓扑动画与悬停位移")
    check(".tpo-lane-bg, .tpo-bay, .tpo-node-bg, .tpo-root-bg { fill: Canvas; stroke: CanvasText; }"
          in CSS and ".tpo-flow { stroke: Highlight; }" in CSS,
          "forced-colors 模式保留画布描边")
    check("backdrop-filter" not in topo_css and "!important" not in topo_css
          and re.search(r"(^|[,\s])#[A-Za-z]", topo_css) is None,
          "新增拓扑样式不含 backdrop-filter / !important / #id 选择器")
    check(".tpo-lane.is-sys { --tpo-accent: var(--accent); --tpo-ink: var(--accent-ink); }"
          in topo_css
          and ".tpo-lane.is-free, .tpo-lane.is-orphan { --tpo-accent: var(--ink-3); --tpo-ink: var(--ink-2); }"
          in topo_css
          and ".tpo-lane { --tpo-accent: var(--disk); --tpo-ink: var(--warn-ink); }" in topo_css
          and ".tpo-root { --tpo-accent: var(--disk); --tpo-ink: var(--warn-ink); }"
          in topo_css
          and ".tpo-lane.is-free .tpo-lane-bg { fill: color-mix(in srgb, var(--ink) 1.4%, transparent); }" in topo_css
          and ".tpo-lane.is-sys .tpo-lane-bg" not in topo_css,
          "0.6.32 系统盘 lane 使用品牌蓝 --accent / --accent-ink 与普通 lane 背景，数据存储空间沿用 --disk，中性灰只用于未挂载阵列 / 未分配磁盘")
    check(".lg.volrow.is-sys i { background: var(--ink-3); }" in CSS
          and ".dcap-row.is-sys .dcap-dot { background: var(--ink-3); }" in CSS,
          "概览 / 容量卡系统盘行中性灰圆点保留（表达不计入数据合计）")
    check('data-jump-pool="' in TOPO
          and 'data-entity="' + "' + esc(ent('disk', d.name))" in TOPO
          and 'role="button" tabindex="0"' in TOPO
          and 'aria-label="' in TOPO
          and 'data-topo-disk="' in TOPO,
          "存储空间 / 磁盘节点带可点击与键盘语义（role / tabindex / aria-label）")
    check("if (t.dataset.jumpPool && t.tagName !== 'BUTTON' && t.getAttribute('role') === 'button') {"
          in BINDINGS
          and "jumpToPool(t.dataset.jumpPool);" in BINDINGS
          and "target.classList.add('is-flash');" in STORAGE,
          "键盘 Enter / Space 可触发存储空间跳转并短暂高亮")
    check("function topoLiveVols(" in TOPO and "function topoLiveArrays(" in TOPO
          and "function topoLiveDisks(" in TOPO and "function topoLiveUpdate(" in TOPO
          and "data-topo-vpct" in TOPO and "data-topo-vbar" in TOPO
          and "data-topo-vused" in TOPO and "data-topo-temp" in TOPO
          and "data-topo-state" in TOPO and "data-topo-led" in TOPO,
          "容量 / 温度 / 状态 / LED / 同步进度具备原位更新钩子")
    check("if (host._topoSig === sig) {" in TOPO
          and "topoLiveUpdate(host, ctx);" in TOPO
          and "topoStructSig(model)" in TOPO
          and "host._topoStruct !== structSig" in TOPO,
          "签名未变时只更新读数，结构变化才重建节点并重播入场动效")
    check("new ResizeObserver(schedule)" in TOPO
          and "setTimeout(check, 140)" in TOPO
          and "window.addEventListener('resize', schedule)" in TOPO,
          "容器 / 窗口宽度变化经 140ms 防抖重排")
    check("diskAsleep(d)" in TOPO and "diskTempSkipped(d)" in TOPO
          and "entityLabelOf('disk', d.name, d.name)" in TOPO
          and "busy_pct" in TOPO and "read_mbps" in TOPO and "write_mbps" in TOPO,
          "磁盘节点沿用休眠 / 别名口径与活动 LED 判定")
    check("悬停可查看数据通路、读写速率、繁忙度与节点详情" in INFO_DICT
          and "多块磁盘收纳在磁盘仓分区中并按可用宽度自动换行" in INFO_DICT
          and "系统盘在存储页单独列出，概览存储卡明细末行也会显示系统盘占用" in INFO_DICT,
          "信息词典 pool / storage_topo 同步系统盘与图形化拓扑说明")


def test_topology_disk_io():
    print("[5] 0.6.30 拓扑磁盘实时读写")
    check(TOPO.count("diskH: 80") == 2 and "diskH: 64" not in TOPO,
          "宽屏 / 紧凑磁盘节点高度均由 64 调整为 80")
    check("function topoDiskRwInfo(d)" in TOPO
          and "if (diskSleepLabel(d)) return { text: '读写 —', muted: true, tip: null };" in TOPO
          and "return { text: '读写 —', muted: true, tip: '—' };" in TOPO
          and "return { text: '空闲', muted: true, tip: '空闲' };" in TOPO
          and "' · 写 ' + (w != null ? fmtRateNum(w) : '—') + ' MB/s';" in TOPO
          and "var tip = '读 ' + (r != null ? fmtRate(r) : '—') +" in TOPO,
          "topoDiskRwInfo 输出节点紧凑读写、空闲、读写 — 与悬停完整速率")
    check("var rw = topoDiskRwInfo(d);" in TOPO
          and "var rwMax = Math.max(24, w - 16);" in TOPO
          and "var rwTxt = topoTrunc(rw.text, rwMax, 10);" in TOPO
          and "<text class=\"tpo-rw' + (rw.muted ? ' is-muted' : '') + '\" data-topo-rw=\"' + esc(d.name) +" in TOPO
          and "'\" data-topo-rw-w=\"' + rwMax + '\" x=\"' + (x + 8) + '\" y=\"' + (y + 73) + '\">' + esc(rwTxt) + '</text>'" in TOPO,
          "磁盘节点底部 y=73 绘制实时读写行并按宽度截断")
    check("if (rw.tip) bits.push('读写：' + rw.tip);" in TOPO
          and "if (!sleepTxt && d.busy_pct != null && !isNaN(d.busy_pct)) {" in TOPO
          and "bits.push('繁忙度 ' + fmtPct1(d.busy_pct));" in TOPO,
          "悬停提示补充读写与繁忙度，休眠盘不显示繁忙度")
    check("collect('[data-topo-rw]', map.rw, 'data-topo-rw');" in TOPO
          and "var rwEl = map.rw[d.name];" in TOPO
          and "topoSetText(rwEl, topoTrunc(rw.text, rwMax, 10));" in TOPO
          and "topoSetClass(rwEl, 'tpo-rw' + (rw.muted ? ' is-muted' : ''));" in TOPO,
          "读写行通过 data-topo-rw 原位更新文本与弱化态，不重建节点")
    check(".tpo-rw { font-family: var(--font-num); font-size: 10px; font-weight: 600; fill: var(--ink-2); font-variant-numeric: tabular-nums; }" in CSS
          and ".tpo-rw.is-muted { fill: var(--ink-3); font-weight: 500; }" in CSS,
          "读写行样式沿用数字字体与等宽数字，弱化态使用中性灰")
    check("磁盘节点右上角显示温度，底部一行显示实时读写" in INFO_DICT
          and "空闲显示「空闲」" in INFO_DICT
          and "休眠或未读取显示「读写 —」" in INFO_DICT
          and "读写速率、繁忙度" in INFO_DICT,
          "信息词典 storage_topo 同步温度 / 实时读写 / 悬停繁忙度说明")


def test_many_volumes_collapse():
    print("[6] 0.6.29 多存储空间折叠与聚合")
    check("var OV_VOL_ROWS = 3;" in OVERVIEW
          and "vols.slice(0, OV_VOL_ROWS).forEach(function (v) {" in OVERVIEW
          and "var rest = ovRestHtml(vols.slice(OV_VOL_ROWS));" in OVERVIEW
          and OVERVIEW.index("ovRestHtml(vols.slice(OV_VOL_ROWS))") <
          OVERVIEW.index("sysVols.forEach(function (v) {"),
          "概览存储卡只列前 3 个数据卷，其余在系统盘行之前合并")
    check("var name = '另有 ' + rest.length + ' 个存储空间';" in OVERVIEW
          and "'<span class=\"lg volrow is-rest\" data-key=\"__rest\" title=\"'" in OVERVIEW
          and "'<span class=\"segbar is-vol is-rest' + (cls ? ' is-' + cls : '') + '\" data-key=\"__rest\"'" in OVERVIEW
          and "（已计入上方合计）" in OVERVIEW and "rest.slice(0, 5).map(function (v) {" in OVERVIEW,
          "概览汇总行与分段条按 __rest 合并，tooltip 列出被合并空间前 5 项")
    check("var CAP_VOL_ROWS = 4;" in STORAGE
          and "function volumeSum(list)" in STORAGE
          and "var sum = volumeSum(pool);" in STORAGE
          and "var collapse = poolVols.length > CAP_VOL_ROWS;" in STORAGE
          and "var shown = collapse && !open ? poolVols.slice(0, CAP_VOL_ROWS) : poolVols;" in STORAGE
          and "var rest = collapse && !open ? poolVols.slice(CAP_VOL_ROWS) : [];" in STORAGE
          and "if (poolVols.length <= CAP_VOL_ROWS) state.capVolsOpen = false;" in STORAGE,
          "存储容量卡超过 4 个数据卷折叠，volumeSum 与 storagePoolUsage 共用汇总口径")
    check("data-poolseg=\"__rest\"" in STORAGE
          and "data-poolseg-rest=\"1\" data-poolseg-count=" in STORAGE
          and "bar.classList.toggle('is-dense', segCount > 8);" in STORAGE
          and "class=\"dcap-row is-rest\" data-vol-toggle=\"cap\" data-poolseg-row=\"__rest\"" in STORAGE
          and "class=\"dcap-row is-collapse\" data-vol-toggle=\"cap\" aria-expanded=\"true\"" in STORAGE,
          "容量卡汇总色条 / 汇总行 / 收起行与密集色条标记就位")
    check("'<div class=\"dcap-scroll' + (open ? ' is-all' : '') + '\">'" in STORAGE
          and "if (list._html === html) return;" in STORAGE
          and "if (newScroll && prevTop > 0) newScroll.scrollTop = prevTop;" in STORAGE
          and "state.capVolsOpen = !state.capVolsOpen;" in STORAGE
          and "function toggleCapVols()" in STORAGE
          and "capVolsOpen: false" in JS,
          "展开全部 / 收起、限高滚动容器、HTML 缓存与滚动位置保留就位")
    check("var volToggle = t.closest('[data-vol-toggle]');" in BINDINGS
          and "toggleCapVols();" in BINDINGS,
          "点击 / 键盘 Enter / Space 由统一点击委托切换容量卡展开")
    check("if (d.poolsegRest) {" in CHARTS
          and "已计入上方容量合计；点击下方「另有…」可展开全部存储空间" in CHARTS
          and "var rowKey = row.dataset.poolsegRow || row.dataset.jumpPool;" in CHARTS,
          "汇总色条气泡与列表汇总行高亮按 __rest 联动")
    check(".segbar.is-vol.is-rest i { background: linear-gradient(90deg, color-mix(in srgb, var(--ink-3) 32%, transparent), var(--ink-3)); }" in CSS
          and ".lg.volrow.is-rest i { background: var(--ink-3); }" in CSS
          and ".dcap-seg.is-rest i { background: linear-gradient(90deg, color-mix(in srgb, var(--ink-3) 32%, transparent), var(--ink-3)); }" in CSS
          and ".dcap-row.is-rest .dcap-dot { background: var(--ink-3); }" in CSS
          and ".dcap-row.is-rest .ic { transform: rotate(90deg); }" in CSS
          and ".dcap-row.is-collapse .ic { transform: rotate(-90deg); }" in CSS,
          "汇总段 / 汇总行使用中性灰，展开收起箭头通过旋转区分")
    check(".dcap-scroll { display: flex; flex-direction: column; gap: 1px; min-height: 0; }" in CSS
          and ".dcap-scroll.is-all { max-height: 224px; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; padding-right: 2px; }" in CSS
          and ".dcap.is-dense { gap: 2px; }" in CSS
          and ".dcap.is-dense .dcap-seg { min-width: 3px; }" in CSS,
          "展开列表限高 224px 滚动，分段数 >8 使用紧凑色条间距")
    check("另有 N 个存储空间" in INFO_DICT
          and "展开后的列表限高滚动" in INFO_DICT,
          "信息词典 pool 同步多存储空间折叠与展开说明")


def test_docs_version():
    print("[7] 0.6.32 版本与文档同步")
    check("version                    = 0.6.35" in MANIFEST
          and re.search(r"^changelog\s+= 0\.6\.35：", MANIFEST, re.M) is not None,
          "manifest 版本与 changelog 为 0.6.32")
    check('VERSION = "0.6.35"' in INIT, "__init__.py 版本为 0.6.32")
    check('id="aboutVersion">0.6.35<' in HTML, "index.html 关于版本为 0.6.32")
    check("ctx.snap.version || '0.6.35'" in JS
          and '"version": "0.6.35"' in JS,
          "maibo.js 回退版本与 Webhook 示例版本为 0.6.32")
    check("TRIM_APPVER:-0.6.35" in CMDM, "cmd/main 回退版本为 0.6.32")
    check(CHANGELOG.startswith("# Changelog\n\n## 0.6.35 — 2027-01-01"),
          "CHANGELOG 顶部记录 0.6.32（2026-12-31）")
    block32 = CHANGELOG.split("## 0.6.32", 1)[1].split("## 0.6.31", 1)[0]
    check(all(x in block32 for x in ("--accent", "is-free", "is-orphan", "不入阵列", "待复验")),
          "CHANGELOG 0.6.32 记录系统盘 lane 品牌蓝、数据空间橙 / 未使用灰与真机待复验")
    block31 = CHANGELOG.split("## 0.6.31", 1)[1].split("## 0.6.30", 1)[0]
    check(all(x in block31 for x in ("--disk", "is-free", "is-orphan", "不入阵列", "待复验")),
          "CHANGELOG 0.6.31 记录系统盘 lane 板块色、中性灰范围与真机待复验")
    block30 = CHANGELOG.split("## 0.6.30", 1)[1].split("## 0.6.29", 1)[0]
    check(all(x in block30 for x in ("读 x · 写 y MB/s", "空闲", "读写 —", "80px",
                                     "topoDiskTip", "data-topo-rw", "待复验")),
          "CHANGELOG 0.6.30 记录拓扑磁盘实时读写、悬停繁忙度、节点高度与真机待复验")
    block29 = CHANGELOG.split("## 0.6.29", 1)[1].split("## 0.6.28", 1)[0]
    check(all(x in block29 for x in ("另有 N 个存储空间", "dcap-scroll", "state.capVolsOpen",
                                     "is-dense", "224px", "待复验")),
          "CHANGELOG 0.6.29 记录多存储空间折叠、展开 / 收起、限高滚动与真机待复验")
    block28 = CHANGELOG.split("## 0.6.28", 1)[1].split("## 0.6.27", 1)[0]
    check(all(x in block28 for x in ("系统盘", "存储拓扑", "磁盘仓", "tpo-flow",
                                     "prefers-reduced-motion", "backdrop-filter")),
          "CHANGELOG 0.6.28 记录系统盘显示、存储拓扑、磁盘仓、动画与合成层边界")
    check("存储拓扑图（0.6.28" in SPEC
          and ".lg.volrow.is-sys" in SPEC
          and "`.tpo-bay` 磁盘仓" in SPEC
          and "内宽 <268 时改为纵向堆叠" in SPEC
          and "系统盘 · 不入阵列" in SPEC
          and "prefers-reduced-motion" in SPEC
          and "另有 N 个存储空间" in SPEC and "data-poolseg-rest" in SPEC
          and "state.capVolsOpen" in SPEC and "限高 224px" in SPEC and ".is-dense" in SPEC
          and "0.6.30 起磁盘节点高度调整为 80px" in SPEC and ".tpo-rw" in SPEC
          and "data-topo-rw-w" in SPEC and "读写 —" in SPEC
          and "0.6.32 起系统盘 lane 改用系统盘统一的品牌蓝" in SPEC
          and "图标底板 / 连线 / 悬停高亮同步" in SPEC,
          "ui-spec 同步系统盘行、拓扑结构 / 响应式 / 动效、多存储空间折叠与 0.6.30–0.6.32 拓扑读写 / 系统盘配色")
    check("系统盘展示与拓扑（0.6.28）" in DATA_DOC
          and "多存储空间展示（0.6.29）" in DATA_DOC and "前端展示层收敛" in DATA_DOC
          and "不含系统盘" in DATA_DOC and "storagePoolUsage" in DATA_DOC
          and "拓扑每盘读写展示（0.6.30）" in DATA_DOC and "不伪造 0" in DATA_DOC,
          "data-sources 同步系统盘展示、容量口径、多存储空间与拓扑每盘读写说明")
    check("0.6.32 已交付" in ROADMAP and "0.6.31 已交付" in ROADMAP
          and "0.6.30 已交付" in ROADMAP
          and "0.6.29 已交付" in ROADMAP and "0.6.28 已交付" in ROADMAP
          and "frontend/src/storage-topology.js" in ROADMAP
          and "test_0_6_storage_topology.py" in ROADMAP,
          "roadmap 记录 0.6.28 / 0.6.29 / 0.6.30 / 0.6.31 / 0.6.32 交付与测试")
    check("当前版本：**0.6.35**" in AGENTS
          and "存储显示与拓扑图（0.6.28）" in AGENTS
          and "多存储空间折叠与聚合（0.6.29）" in AGENTS
          and "拓扑磁盘读写（0.6.30）" in AGENTS
          and "拓扑系统盘 lane 配色（0.6.31–0.6.32）" in AGENTS
          and "frontend/src/*.js` 共 34 个分片" in AGENTS
          and "tests/test_0_6_storage_topology.py" in AGENTS,
          "AGENTS 同步当前版本、34 分片、存储拓扑 / 多存储空间 / 拓扑读写 / 系统盘 lane 配色约定与测试命令")
    check("python3 tests/test_0_6_storage_topology.py" in DEV and "0.6.32" in DEV,
          "development 回归测试清单登记存储拓扑、多存储空间、拓扑读写与系统盘 lane 配色测试")


def main():
    print("== 0.6.28–0.6.32 磁盘显示、存储拓扑、多存储空间、每盘读写与系统盘 lane 配色回归测试 ==")
    test_overview_system_row()
    test_storage_system_disk()
    test_topology_model_and_layout()
    test_topology_animation_interaction_live()
    test_topology_disk_io()
    test_many_volumes_collapse()
    test_docs_version()
    print("ALL PASS (%d checks)" % PASS)


if __name__ == "__main__":
    main()
