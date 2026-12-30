#!/usr/bin/env python3
"""0.6.2–0.6.3 进程分组行交互、抽屉展示与父级分组资源回归测试（静态 + 引擎断言，不访问外网）。

覆盖：
1. 多进程组行拆分：行主体 data-entity 打开父级详情，箭头按钮 data-proc-toggle 只展开 / 收起
2. 主 / 子进程标注只在与组名同名的 depth 0 根进程存在时生效
3. 进程抽屉所属分组 / 父进程 / 状态文案与容器组名补齐（引擎实体接口）
4. 服务抽屉状态行去重
5. 0.6.3 父级分组资源：服务抽屉主卡内存 / CPU 与进程 / 线程小卡；多进程分组在进程抽屉显示「分组资源」
6. 文档与版本同步

运行：python3 tests/test_0_6_process.py
"""
import sys
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "package" / "app"))

from maibo.engine import Monitor, process_group_resources  # noqa: E402

JS = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
CSS = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")
HTML = (ROOT / "package" / "app" / "www" / "index.html").read_text(encoding="utf-8")
CHANGELOG = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
SPEC = (ROOT / "docs" / "ui-spec.md").read_text(encoding="utf-8")
ROADMAP = (ROOT / "docs" / "roadmap.md").read_text(encoding="utf-8")

PASS = 0


def check(cond, msg):
    global PASS
    if not cond:
        raise AssertionError(msg)
    PASS += 1
    print("  ok  " + msg)


def test_group_row_interaction():
    print("[1] 分组行点击父级详情与箭头展开拆分")
    check("function procGroupEntity(g, items, sort) {" in JS
          and "function procGroupRootPid(items, sort) {" in JS,
          "新增分组父级实体解析与主进程回退辅助函数")
    check("var groupEntity = procGroupEntity(g, rawItems, ps.sort || 'cpu');" in JS
          and "var rowAttrs = groupEntity" in JS
          and """'<div class="pg-row"' + rowAttrs + '>'""" in JS
          and """data-entity="' + esc(groupEntity) + '" role="button" tabindex="0" aria-label="' + esc('查看 ' + groupLabel + ' 详情')""" in JS,
          "组行主体带 data-entity / role=button 可直接打开父级详情")
    check("""'<button type="button" class="pg-caret" data-proc-toggle="' + esc(g.key) + '" aria-expanded="' + (open ? 'true' : 'false') + '""" in JS
          and """esc((open ? '收起 ' : '展开 ') + groupLabel + ' 的 ' + groupCount + ' 个进程')""" in JS
          and """<button type="button" class="pg-row" data-proc-toggle=""" not in JS,
          "组行不再整体是展开按钮；独立箭头按钮只负责展开 / 收起并带 aria-label")
    check("return ent('service', nm || un || ref || label);" in JS
          and "return ent('container', (c && (c.id || c.short_id)) || ref || label);" in JS
          and "return pid != null ? ent('process', pid) : '';" in JS,
          "服务组打开服务抽屉（用服务名保持别名 / 关注键一致）、容器组打开容器抽屉、应用 / 内核线程组回退主进程抽屉")
    check("'data-proc-toggle', 'data-drv-label'" in JS,
          "data-proc-toggle 纳入焦点保持名单，展开 / 收起重绘后键盘焦点不丢")
    check("点击分组行查看服务 / 容器 / 主进程详情；点击左侧箭头展开 / 收起子进程" in JS
          and "点箭头展开子进程" in JS
          and HTML.count("按应用 / 程序分组 · 点箭头展开子进程") == 2,
          "面板说明与初始 meta 文案同步新的点击行为")
    check("button.pg-caret { position: relative; border: 0; padding: 0;" in CSS
          and "button.pg-caret::before { content: ''; position: absolute; inset: -5px -4px; }" in CSS
          and "button.pg-caret:focus-visible" in CSS,
          "箭头按钮去默认样式、扩大热区并保留键盘焦点环")


def test_main_process_labels():
    print("[2] 主进程 / 子进程标注与抽屉展示修正")
    check("var sameName = mainPid != null && !!gl && String(p.name || '').trim().toLowerCase() === gl;" in JS
          and "if (!gl || String(tp.name || '').trim().toLowerCase() !== gl) continue;" in JS
          and "if (mainPid == null || Number(tp.pid) < Number(mainPid)) mainPid = tp.pid;" in JS
          and "p.pid === mainPid ? '主进程' : '子进程'" in JS,
          "只有存在与组名同名的 depth 0 根进程时才标主进程 / 子进程，主进程取最小 PID")
    check("function procGroupLabelText(p) {" in JS
          and "if (kind === 'kernel') return '内核线程';" in JS
          and r"raw.match(/^容器\s*(?:·\s*)?(.*)$/)" in JS
          and "return '容器 · ' + ((c && c.name) ? c.name : idOrName);" in JS
          and r"if (kind === 'service') return '服务 · ' + raw.replace(/^服务\s*·\s*/, '');" in JS
          and "var pGroupTxt = procGroupLabelText(p);" in JS
          and "p.group_kind === 'kernel' ? '内核线程 · '" not in JS,
          "进程抽屉所属分组按类型收敛：容器解析容器名、内核线程不重复前缀")
    check("var pHasParent = p.ppid != null && Number(p.ppid) > 0 && Number(p.ppid) !== Number(p.pid);" in JS
          and "var pParent = pHasParent" in JS
          and "if (pHasParent) {" in JS
          and "pHasParent ? ('PID ' + p.ppid) : '无父进程'" in JS,
          "无父进程（PPID 0 / 自身）显示「无」与「无父进程」，不再渲染 PID 0 或父进程按钮")
    check("if (s.length > 1 && s.charAt(1) === ' ' && PROC_STATES[s.charAt(0)]) return PROC_STATES[s.charAt(0)];" in JS
          and "if (low.indexOf('tracing stop') !== -1) return '跟踪';" in JS,
          "进程状态优先按 /proc status 首字母映射并补齐 tracing stop")
    check("var svSubTxt = serviceSubLabel(sv.sub);" in JS
          and "sv.sub && svSubTxt !== svStateTxt ? ' / ' + svSubTxt : ''" in JS
          and "['状态', svStateLine]" in JS,
          "服务抽屉状态与子状态文案相同时只显示一次")


def test_group_resources():
    print("[4] 父级分组资源消耗（0.6.3）")
    check("""<div class="dgrp" id="drawerGroup" hidden></div>""" in HTML
          and ".dgrp { display: flex; flex-direction: column; gap: 8px; }" in CSS
          and "setDrawerBlock('drawerGroup', '');" in JS,
          "抽屉新增独立分组资源块并在切换抽屉时清空")
    check("var pGrpRes = data.group_resources || null;" in JS
          and "if (pGrpRes && pGrpCount > 1) {" in JS
          and "dminiHtml('i-mem', 'c-mem', '分组内存'" in JS
          and "dminiHtml('i-cpu', 'c-cpu', '分组 CPU'" in JS
          and "setDrawerBlock('drawerGroup', pGrpHtml);" in JS,
          "多进程分组在进程抽屉显示「分组资源」内存 / CPU 小卡，单进程组不重复展示")
    check("var svRes = data.resources || null;" in JS
          and "dheroHtml('内存', 'i-mem', 'c-mem', svMem.num, svMem.unit, svMemPct" in JS
          and "dheroHtml('CPU', 'i-cpu', 'c-cpu', svHasCpu" in JS
          and "dminiHtml('i-proc', 'c-gray', '进程'" in JS
          and "dminiHtml('i-rings', 'c-gray', '线程'" in JS
          and "暂未获取分组占用" in JS
          and "svBits" not in JS,
          "服务抽屉主卡改为内存 / CPU，小卡展示状态 / 进程 / 线程 / 类型，meta 不再重复资源占用")
    check(process_group_resources({"cpu_pct": 5.0, "mem_bytes": 2048, "threads": 12, "count": 3})
          == {"cpu_pct": 5.0, "mem_bytes": 2048, "threads": 12, "processes": 3}
          and process_group_resources(None) is None,
          "process_group_resources 统一产出分组 CPU / 内存 / 线程 / 进程数")


def test_engine_process_entity():
    print("[3] 引擎实体接口补齐容器组名（与 /api/processes 一致）")
    detail = {
        "pid": 300, "name": "nginx", "cmdline": "nginx", "threads": 2,
        "mem_bytes": 4096, "ppid": 1, "parent_name": "systemd",
        "children": [], "children_count": 0,
        "group_kind": "container", "group_key": "container:abcdef123456",
        "group_label": "容器 abcdef123456", "uid": 0, "state": "S (sleeping)",
        "cpu_pct": 1.0, "started_at": 123,
    }

    class FakeCollector:
        def process_detail(self, pid):
            return dict(detail) if pid == 300 else None

        def processes_list(self, sort="cpu"):
            return {"groups": [{
                "key": "container:abcdef123456", "kind": "container",
                "label": "容器 abcdef123456", "cpu_pct": 3.5, "mem_bytes": 8192,
                "threads": 4, "count": 2,
            }], "items": []}

    class FakeHistory:
        def process_history_for(self, pid, hours=24, now=None):
            return {"pid": pid, "hours": hours, "points": []}

    class FakeDocker:
        def __init__(self, data=None, fail=False):
            self.data = data
            self.fail = fail

        def snapshot(self):
            if self.fail:
                raise RuntimeError("docker 不可用")
            return self.data or {"available": False, "items": []}

    def make_mon(docker):
        mon = Monitor.__new__(Monitor)
        mon.collector = FakeCollector()
        mon.docker = docker
        mon.history = FakeHistory()
        mon._lock = threading.Lock()
        mon._proc_sparks = {}
        return mon

    mon = make_mon(FakeDocker({"available": True, "items": [
        {"id": "abcdef123456" + "0" * 52, "name": "immich-server"}]}))
    ent = mon.entity("process", "300", now=123)
    check(ent["process"]["group_label"] == "容器 · immich-server",
          "进程详情容器组名补齐为「容器 · <容器名>」")
    check(ent["group_resources"] == {"cpu_pct": 3.5, "mem_bytes": 8192,
                                     "threads": 4, "processes": 2},
          "进程实体返回所属分组的 CPU / 内存 / 线程 / 进程数汇总")
    check("_container_group_names()" in Path(
        ROOT / "package" / "app" / "maibo" / "engine.py").read_text(encoding="utf-8"),
          "引擎复用 _container_group_names 统一容器组名来源")

    mon2 = make_mon(FakeDocker(fail=True))
    ent2 = mon2.entity("process", "300", now=123)
    check(ent2["process"]["group_label"] == "容器 abcdef123456",
          "Docker 快照不可用时保留采集层分组标签，不抛错")

    mon3 = make_mon(FakeDocker({"available": False, "items": []}))
    ent3 = mon3.entity("process", "300", now=123)
    check(ent3["process"]["group_label"] == "容器 abcdef123456",
          "容器引擎未启用时保留原始分组标签")

    check(mon.entity("process", "999", now=123) is None,
          "不存在的进程仍返回 None")


def test_docs_sync():
    print("[5] 文档同步")
    check("## 0.6.3 — 2026-12-29" in CHANGELOG
          and "父级分组详情补齐资源消耗" in CHANGELOG
          and "group_resources" in CHANGELOG,
          "CHANGELOG 顶部记录 0.6.3 父级分组资源")
    check("## 0.6.2 — 2026-12-29" in CHANGELOG
          and "多进程组行拆为两个点击目标" in CHANGELOG
          and "应用 / 内核线程组进主进程抽屉" in CHANGELOG,
          "CHANGELOG 保留 0.6.2 分组行与抽屉修正记录")
    check("button.pg-caret[data-proc-toggle]" in SPEC
          and "没有同名根进程时保留原进程名" in SPEC
          and "容器解析为「容器 · <容器名>」" in SPEC
          and "无父进程时显示「—」/「无父进程」、详情「无」" in SPEC
          and "状态与子状态文案相同时只显示一次" in SPEC
          and "分组资源（0.6.3）" in SPEC
          and "主卡（0.6.3 起）为内存" in SPEC,
          "ui-spec 同步分组行交互、抽屉展示与分组资源约定")
    check("0.6.2 已交付" in ROADMAP and "0.6.3 已交付" in ROADMAP,
          "roadmap 记录 0.6.2 与 0.6.3 交付与真机待确认项")


def main():
    test_group_row_interaction()
    test_main_process_labels()
    test_group_resources()
    test_engine_process_entity()
    test_docs_sync()
    print("ALL PASS (%d checks)" % PASS)


if __name__ == "__main__":
    main()
