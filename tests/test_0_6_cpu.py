#!/usr/bin/env python3
"""0.6.16 CPU 页每内核区域回归测试（后端采集 + 前端静态断言，不访问外网）。

覆盖：
1. 采集器每核拓扑：thread_siblings_list / core_id / physical_package_id → physical_core / siblings；
   /proc/cpuinfo 配对兜底；cpu_capacity 存在差异才给 performance / efficiency
2. 前端每内核精简：移除重复的每核明细，保留柱图 + 顶部调频策略汇总 + 点击气泡
3. 中文调频策略映射与多策略按核号区间分组；同核线程悬停联动；性能核 / 能效核双色与图例
4. 左侧趋势图等高伸展、>16 核紧凑柱高、页脚频率口径
5. 文档与版本同步

运行：python3 tests/test_0_6_cpu.py
"""
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "package" / "app"))

from maibo.collectors import CoreCollector  # noqa: E402
from maibo.config import Paths  # noqa: E402

JS = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
CSS = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")
HTML = (ROOT / "package" / "app" / "www" / "index.html").read_text(encoding="utf-8")
CHANGELOG = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
SPEC = (ROOT / "docs" / "ui-spec.md").read_text(encoding="utf-8")
DATA_DOC = (ROOT / "docs" / "data-sources.md").read_text(encoding="utf-8")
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


def _write_fixture(root, core_ids, siblings, freqs, governors=None, caps=None, sysfs=True):
    proc = root / "proc"
    sysd = root / "sys"
    proc.mkdir(parents=True)
    n = len(core_ids)
    stat = ["cpu 1000 0 200 3800 0 0 0 0"]
    for i in range(n):
        stat.append("cpu%d %d 0 %d %d 0 0 0 0" % (i, 100 + i * 10, 50 + i * 5, 400 + i * 20))
    (proc / "stat").write_text("\n".join(stat) + "\n", encoding="utf-8")
    blocks = []
    for i in range(n):
        blocks.append(
            "processor\t: %d\nmodel name\t: Test CPU\nphysical id\t: 0\ncore id\t\t: %d\ncpu MHz\t\t: %.3f\n"
            % (i, core_ids[i], freqs[i])
        )
    (proc / "cpuinfo").write_text("\n".join(blocks), encoding="utf-8")
    if sysfs:
        for i in range(n):
            base = sysd / ("devices/system/cpu/cpu%d" % i)
            (base / "topology").mkdir(parents=True)
            (base / "cpufreq").mkdir(parents=True)
            (base / "topology/thread_siblings_list").write_text(
                ",".join(str(x) for x in siblings[i]), encoding="utf-8")
            (base / "topology/core_id").write_text(str(core_ids[i]), encoding="utf-8")
            (base / "topology/physical_package_id").write_text("0", encoding="utf-8")
            (base / "cpufreq/scaling_cur_freq").write_text(
                str(int(round(freqs[i] * 1000))), encoding="utf-8")
            if governors and governors[i]:
                (base / "cpufreq/scaling_governor").write_text(governors[i], encoding="utf-8")
            if caps and caps[i] is not None:
                (base / "cpu_capacity").write_text(str(caps[i]), encoding="utf-8")
    paths = Paths(etcdir=root / "etc", vardir=root / "var", tmpdir=root / "tmp",
                  proc_root=proc, sys_root=sysd, etc_root=root / "etc")
    paths.ensure_dirs()
    c = CoreCollector(paths)
    c._static = {"threads": n, "cores": max(core_ids) + 1}
    return c


def _sample(c):
    cur = c._read_cpu_stats()
    c._prev_cpu = {}
    for k, v in cur.items():
        c._prev_cpu[k] = {
            "total": v["total"] - 100,
            "idle": v["idle"] - 50,
            "user": v["user"] - 20,
            "system": v["system"] - 30,
            "iowait": v["iowait"],
        }
    return c._sample_cpu(c._static)


def test_backend_topology():
    print("[1] 每核拓扑 / 频率 / 调频策略采集")
    with tempfile.TemporaryDirectory(prefix="maibo-cpu-") as tmp:
        c = _write_fixture(
            Path(tmp),
            core_ids=[0, 1, 0, 1],
            siblings=[[0, 2], [1, 3], [0, 2], [1, 3]],
            freqs=[1500, 1600, 1700, 1800],
            governors=["powersave"] * 4,
            caps=[1024] * 4,
        )
        check(c._parse_cpu_list("0,2") == [0, 2]
              and c._parse_cpu_list("0-3,6") == [0, 1, 2, 3, 6],
              "CPU 列表解析支持逗号与区间格式")
        res = _sample(c)
        cores = {x["id"]: x for x in res["cores"]}
        check(len(cores) == 4 and all(cores[i]["pct"] == 50.0 for i in range(4)),
              "每核使用率按 /proc/stat 差值计算")
        check(cores[0]["physical_core"] == cores[2]["physical_core"]
              and cores[1]["physical_core"] == cores[3]["physical_core"]
              and cores[0]["physical_core"] != cores[1]["physical_core"],
              "同物理核的两个逻辑线程共享 physical_core 分组，不同物理核分开")
        check(cores[0]["siblings"] == [0, 2] and cores[3]["siblings"] == [1, 3],
              "siblings 保留同核线程号（含自身）")
        check(cores[0]["freq_mhz"] == 1500.0 and cores[3]["freq_mhz"] == 1800.0,
              "每核当前频率取自 scaling_cur_freq")
        check(all(cores[i]["governor"] == "powersave" for i in range(4)),
              "每核原始调频策略保留在 governor 字段")
        check(all(cores[i]["core_type"] is None for i in range(4)),
              "同构 CPU（容量相同）不输出性能核 / 能效核标签")


def test_backend_hybrid_and_fallback():
    print("[2] 异构核心识别与 cpuinfo 兜底")
    with tempfile.TemporaryDirectory(prefix="maibo-cpu-hyb-") as tmp:
        c = _write_fixture(
            Path(tmp),
            core_ids=[0, 1, 2, 3],
            siblings=[[0], [1], [2], [3]],
            freqs=[3000, 3100, 1800, 1900],
            governors=["powersave", "powersave", "powersave", "powersave"],
            caps=[1024, 1024, 512, 512],
        )
        res = _sample(c)
        types = {x["id"]: x["core_type"] for x in res["cores"]}
        check(types == {0: "performance", 1: "performance", 2: "efficiency", 3: "efficiency"},
              "cpu_capacity 存在差异时按容量高 / 低标注 performance / efficiency")
        check(c._read_cpu_topology(4)[0]["core_type"] == "performance"
              and c._read_cpu_topology(4)[2]["core_type"] == "efficiency",
              "拓扑结果缓存复用且稳定")

    with tempfile.TemporaryDirectory(prefix="maibo-cpu-fb-") as tmp:
        c = _write_fixture(
            Path(tmp),
            core_ids=[0, 1, 0, 1],
            siblings=[[], [], [], []],
            freqs=[2100, 2200, 2300, 2400],
            sysfs=False,
        )
        res = _sample(c)
        cores = {x["id"]: x for x in res["cores"]}
        check(cores[0]["physical_core"] == cores[2]["physical_core"]
              and cores[0]["siblings"] == [0, 2]
              and cores[1]["siblings"] == [1, 3],
              "sysfs 缺失时由 /proc/cpuinfo 的 physical id / core id 兜底配对")
        check(cores[0]["freq_mhz"] == 2100.0 and cores[0]["governor"] is None
              and cores[0]["core_type"] is None,
              "sysfs 缺失时频率退回 cpu MHz，策略 / 核心类型保持空值不报错")


def test_frontend_markup_and_js():
    print("[3] 前端每内核结构、汇总与交互")
    cpu_start = HTML.index('id="page-cpu"')
    cpu_html = HTML[cpu_start:HTML.index('id="page-memory"', cpu_start)]
    check('id="cpuCoreMeta" hidden' in cpu_html and 'id="cpuCores"' in cpu_html
          and cpu_html.index('id="cpuCoreMeta"') < cpu_html.index('id="cpuCores"')
          and 'cpuCoreDetailBox' not in cpu_html and 'cpuCoreDetail' not in cpu_html
          and '每核明细' not in cpu_html,
          "CPU 页移除每核明细，保留顶部汇总行 + 每内核柱图")
    check("var GOVERNOR_LABELS = {" in JS
          and "powersave: '节能（动态调频）'" in JS
          and "performance: '性能'" in JS
          and "schedutil: '调度调速'" in JS
          and "ondemand: '按需'" in JS
          and "conservative: '保守'" in JS
          and "userspace: '用户态'" in JS
          and "var CORE_TYPE_LABELS = { performance: '性能核', efficiency: '能效核' };" in JS,
          "调频策略与核心类型有中文映射")
    check("function govLabel(g)" in JS and "function coreTypeLabel(t)" in JS
          and "function coreIdRange(ids)" in JS and "function coreGovGroups(cores)" in JS
          and "function renderCoreMeta(cores)" in JS and "renderCoreMeta(cores);" in JS
          and "function renderCoreDetail" not in JS and "renderCoreDetail(" not in JS,
          "调频策略按核汇总（核号区间分组）并移除旧每核明细渲染")
    check("renderCoreMeta(cores);" in JS and "renderCoreBars(cores);" in JS
          and "调频策略：" in JS and "核 ' + coreIdRange(g.ids) + ' ' + govLabel(g.governor)" in JS
          and "data-info=\"cpu_governor\"" in JS and "cpu_governor: {" in JS,
          "顶部汇总显示调频策略与说明入口，各核不一致时按核号列出")
    check("data-physical-core=" in JS and "data-core-type=" in JS and "data-sib=" in JS
          and "所属物理核" in JS and "核心类型" in JS and "策略标识：" in JS
          and "物理核 ' + t.dataset.physicalCore" in JS,
          "单核气泡携带中文调频策略、所属物理核 / 同核线程与核心类型")
    check("highlightCoreSiblings" not in JS and ".is-sib" not in JS
          and "data-physical-core=" in JS and "siblings" in JS,
          "0.6.24 起移除同物理核线程联动高亮，仅保留气泡内的物理核 / 同核线程信息")
    check("host.classList.toggle('is-dense', n > 16);" in JS
          and "'各核频率 ' + fmtNum(fmin, 0) + '–' + fmtNum(fmax, 0) + ' MHz'" in JS
          and "'当前频率 ' + fmtNum(fmin, 0) + ' MHz'" in JS
          and "footParts.push(h.cores + ' 物理核')" not in JS
          and "footParts.push(h.threads + ' 线程')" not in JS,
          ">16 核启用紧凑柱高；页脚改显示各核频率范围 / 当前频率，不再重复核数")
    check("cpu_cores: {" in JS and "同一时间只显示并高亮当前查看的柱体" in JS
          and "同一物理核的两个线程在悬停时会一并标出" not in JS
          and "cpu_governor: {" in JS
          and "amd-pstate 与 intel_pstate 下通常仍随负载调频" in JS
          and "acpi-cpufreq 下固定在最低频率" in JS,
          "指标说明按驱动区分节能策略并写明同一时间只高亮当前柱体")


def test_frontend_css():
    print("[4] 布局与配色样式")
    check("#page-containers .hero, #page-cpu .hero { align-items: stretch; }" in CSS
          and "#page-cpu .hero > article.dcard .herochart { flex: 1; display: flex; flex-direction: column; }" in CSS
          and "#page-cpu .hero > article.dcard .hc-plot { height: auto; flex: 1; min-height: 150px; }" in CSS
          and "#page-cpu .hero > article.dcard .hc-plot { min-height: 108px; }" in CSS,
          "CPU 主卡趋势图与容器页共用等高伸展规则（含 ≤760px 最小高度）")
    check(".coremeta { display: flex;" in CSS and ".coremeta[hidden] { display: none; }" in CSS
          and ".coregov {" in CSS and ".corelegend {" in CSS
          and ".corelegend .ct-eff i { background: var(--core-eff); }" in CSS
          and "--core-eff: #0F8F7E;" in CSS and "--core-eff: #2FD4B8;" in CSS,
          "调频策略汇总 / 图例样式与性能核（CPU 蓝）/ 能效核（--core-eff）双色就位")
    check(".corebars.is-dense .coreplot { height: 60px; }" in CSS
          and '.corecell[data-core-type="efficiency"] { --core-c: var(--core-eff); }' in CSS
          and "color-mix(in srgb, var(--core-c) 26%, var(--track))" in CSS
          and ".corecell.is-sib" not in CSS
          and ".corecell:hover .coreplot i," in CSS
          and ".corecell:focus-visible .coreplot i {" in CSS
          and ".corecell.is-max .coreplot" not in CSS
          and ".corecell.is-max .coreval { color: var(--ink); font-weight: 800; }" in CSS,
          "多核紧凑柱高、核心类型柱色就位；仅当前悬浮 / 聚焦柱体高亮，最忙核只保留文字强调")
    check(".coredeets" not in CSS and ".coredetail" not in CSS and ".corerow" not in CSS,
          "旧每核明细样式已移除")


def test_docs_and_version():
    print("[5] 文档与 0.6.32 版本同步")
    check("version                    = 0.6.35" in MANIFEST
          and "changelog                  = 0.6.35：" in MANIFEST
          and 'VERSION = "0.6.35"' in INIT
          and 'id="aboutVersion">0.6.35<' in HTML
          and "ctx.snap.version || '0.6.35'" in JS
          and '"version": "0.6.35"' in JS
          and "TRIM_APPVER:-0.6.35" in CMDM,
          "版本号同步五处（manifest / __init__.py / index.html / maibo.js / cmd/main）")
    check("## 0.6.16 — 2026-12-30" in CHANGELOG
          and "每核明细" in CHANGELOG and "性能核 / 能效核" in CHANGELOG
          and "0.6.16 已交付" in ROADMAP
          and "当前版本：**0.6.35**" in AGENTS
          and "tests/test_0_6_cpu.py" in AGENTS,
          "CHANGELOG / roadmap / AGENTS 记录 0.6.16 与当前 0.6.32 版本及真机待确认项")
    check("调频策略与核心类型" in SPEC
          and "原 `#cpuCoreDetailBox`" in SPEC
          and "`cpu.cores[]` 带 `physical_core` / `siblings` / `core_type`" in SPEC
          and "physical_core, siblings, core_type" in DATA_DOC
          and "`cpu_capacity` 可读且各物理核存在差异" in DATA_DOC,
          "ui-spec / data-sources 同步每核精简、拓扑与核心类型字段")


def main():
    print("== 0.6.16 CPU 页每内核回归测试 ==")
    test_backend_topology()
    test_backend_hybrid_and_fallback()
    test_frontend_markup_and_js()
    test_frontend_css()
    test_docs_and_version()
    print("ALL PASS (%d checks)" % PASS)


if __name__ == "__main__":
    main()
