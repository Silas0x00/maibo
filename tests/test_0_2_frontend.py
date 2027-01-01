#!/usr/bin/env python3
"""0.2.0 前端静态回归测试（不依赖真机、不写仓库文件）。

覆盖：
1. T2.1 首屏答案层（状态句 / 依据 / 待办 / 留意 / 最近变化 / 上次查看 / 盲区 / aria-live）
2. T2.2 30 秒首启卡（替代默认导览；7 步导览保留在设置）
3. T2.3 存储拓扑（只读挂载 / mismatch / 块成员读取错误）
4. T2.4 网络双主读数 + 容器网络流量 + 写入最多容器
5. T2.5 容器 / 服务诊断最小集
6. T2.6 分享入口 + 状态图 + 页面截图 + 复制摘要 + GitHub 入口
7. T2.7 CSV 导出（告警筛选导出 / 历史聚合导出 / 截断与流向防护）
8. T2.8 UI 微调（顶栏常驻胶囊已移除 / 撤销条 / 对勾 / 闪光节制 / 触控 / 降透明 / SkipLink / 更多面板）
9. T2.9 首启 24h 积累提示 / 图表还需 X / 命令面板零结果出口
10. 设置：提醒模式（安静 / 标准）+ 规则提醒方式编辑与标签
11. D4 权限：告警处置限管理员（前端禁用 + 403 处理）
12. CSP 未放宽（页面截图用 data URL）与结构完整性

运行：python3 tests/test_0_2_frontend.py
"""
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
JS_PATH = ROOT / "package" / "app" / "www" / "maibo.js"
HTML_PATH = ROOT / "package" / "app" / "www" / "index.html"
CSS_PATH = ROOT / "package" / "app" / "www" / "maibo.css"
SERVER_PATH = ROOT / "package" / "app" / "server.py"

PASS = 0


def check(cond, msg):
    global PASS
    if not cond:
        raise AssertionError(msg)
    PASS += 1
    print("  PASS", msg)


def main():
    js = JS_PATH.read_text(encoding="utf-8")
    html = HTML_PATH.read_text(encoding="utf-8")
    css = CSS_PATH.read_text(encoding="utf-8")
    srv = SERVER_PATH.read_text(encoding="utf-8")

    # ---------------- 1. T2.1 首屏答案层 ----------------
    print("1. T2.1 首屏答案层")
    check("function renderAnswer(ctx) {" in js, "答案层渲染函数存在")
    check("renderAnswer(ctx);\n    var cpu = ctx.cpu" in js, "答案层在概览渲染中先行填充（界面位于系统结论弹框，早于 CPU 卡）")
    check("历史仍在积累（还需约 " in js, "24h 内首屏提示历史仍在积累")
    check("var spots = j.blind_spots || [];" in js, "盲区来自服务端 judgment")
    check("todo.slice(0, 3)" in js, "待办最多显示 3 条")
    check("ent('alert', ev.source_id)" in js, "最近变化可跳到对应告警")
    check('class="ans-item-act" data-answer-go="' in js, "答案项含跳转动作")
    check('data-answer-tab="services"' in js, "失败服务可跳到服务页签")
    check("var ansGo = t.closest('[data-answer-go]');" in js, "答案项跳转点击委托")
    check("var ansSvc = t.closest('[data-answer-svc]');" in js, "服务项点击委托")
    check("labelEl.setAttribute('aria-live', 'polite');" in js, "仅级别变化时 aria-live 播报")
    check("markAnswerViewed(Date.now())" in js, "看过概览记录时间锚点")
    check("localStorage.getItem(VIEW_KEY)" in js, "上次查看时间从 localStorage 读取")
    for hid in (
        "answerPanel", "answerLabel", "answerStmt", "answerMeta", "answerReasonsBtn",
        "answerReasons", "answerBlind", "answerTodoWrap", "answerTodo", "answerWatchWrap",
        "answerWatch", "answerRecentWrap", "answerRecent", "answerFoot",
        "answerAllBtn", "mainContent",
    ):
        check(('id="%s"' % hid) in html, "HTML 含 #%s" % hid)
    check('<a class="skip-link" href="#mainContent">跳到主要内容</a>' in html, "Skip Link 指向主内容")
    check('id="answerLabel" aria-live="polite"' in html, "HTML 状态句带 aria-live=polite")

    # ---------------- 2. T2.2 30 秒首启卡 ----------------
    print("2. T2.2 30 秒首启卡")
    check("function maybeShowFirstRun()" in js, "首启卡入口存在")
    check("else maybeShowFirstRun();" in js, "渲染快照后检查是否展示首启卡")
    check("function maybeShowTour()" in js, "9 步导览保留")
    check("function openTour(index)" in js, "导览可从设置重开")
    check("localStorage.setItem(ONBOARD_KEY, '1');" in js, "导览完成仍写 ONBOARD_KEY")
    check("使用引导（页内分步聚焦）" in js, "设置中保留使用引导说明")
    check("当前仅记录、不提醒" in js, "首启卡说明仅记录项")

    # ---------------- 3. T2.3 存储拓扑 ----------------
    print("3. T2.3 存储拓扑")
    check("function renderStorageTopology(ctx)" in js, "存储拓扑渲染函数存在")
    check("只读挂载" in js, "只读挂载标注")
    check("一致性差异 " in js, "阵列一致性差异标注")
    check("块成员有读取错误" in js, "块成员读取错误标注")

    # ---------------- 4. T2.4 网络双主读数 ----------------
    print("4. T2.4 网络双主读数")
    check("ovNetUpNum" in js and "netBigUp" in js, "概览网络卡上传数显")
    check("function renderNetBoxes(ctx)" in js, "网络页双主读数渲染")
    check("最忙的容器应用" in js and "titleEl.textContent = '最忙的容器应用'" in js
          and "titleEl.title = '最忙的容器应用'" in js
          and "netBoxBusiestChip" in js and "procIconInfo(top.name || '', 'container', top.image || '')" in js,
          "网络页容器归因（最忙容器应用统计卡带品牌 / 通用图标与悬停提示）")
    check("不提供主机进程级流量" in js and "不提供主机进程级流量" in html,
          "网络页说明不提供主机进程级流量")
    check("写入最多的容器应用" in js, "网络页容器归因（写入最多）")
    check("bar bar-up" in js, "容器网络双线趋势（上传条）")

    # ---------------- 5. T2.5 诊断最小集 ----------------
    print("5. T2.5 诊断最小集")
    check("function containerDiagTags(c)" in js, "容器诊断标签函数存在")
    check("OOM 终止" in js, "OOM 终止标签")
    check("健康异常" in js and "检查中" in js, "健康检查异常 / 检查中标签")
    check("failed_items" in js, "systemd failed 单元展示")
    check("['健康检查', containerHealthLabel(it.health)]" in js, "抽屉展示健康检查")
    check("['OOM 终止'," in js, "抽屉展示 OOM 终止")
    check("['重启策略'," in js, "抽屉展示重启策略")

    # ---------------- 6. T2.6 分享入口 ----------------
    print("6. T2.6 分享入口")
    for hid in (
        "shareBtn", "shareModal", "shareCanvas", "shareHide", "shareDownload",
        "shareCopyImg", "shareCopySummary", "issuesLink", "copySummaryBtn",
    ):
        check(('id="%s"' % hid) in html, "HTML 含 #%s" % hid)
    check('id="shareBtn" hidden' in html, "截图与分享入口暂时隐藏（hidden）")
    check("function drawStatusCard(canvas)" in js, "状态图 Canvas 自绘")
    check("function capturePagePng()" in js, "页面截图入口存在")
    check("foreignObject" in js, "页面截图走 SVG foreignObject")
    check("backdrop-filter:none!important" in js, "页面截图克隆关闭 backdrop-filter")
    check("shareHide: true" in js, "默认隐藏主机名 / IP / 序列号")
    check("（摘要不含主机名、IP 与序列号）" in js, "摘要文案声明不含敏感信息")
    check("window.open(href, '_blank', 'noopener')" in js, "GitHub Issues 新窗口打开")
    check("已复制 Issues 链接" in js, "新窗口失败时回退复制链接")
    check("function showShareBlob(tab)" in js, "预览改用 data URL（FileReader）")

    # ---------------- 7. T2.7 CSV 导出 ----------------
    print("7. T2.7 CSV 导出")
    check("function fetchCsv(url)" in js, "统一 CSV 下载封装")
    check("api/alerts/export?days=" in js, "告警导出接口")
    check("&call=1" in js, "告警导出携带仅看主动提醒筛选")
    check("api/history/export?granularity=" in js, "历史聚合导出接口")
    check("X-Maibo-Rows" in js, "解析导出行数")
    check("X-Maibo-Truncated" in js, "解析截断标记")
    check("达到上限" in js, "截断提示达到上限")
    check('id="alertOnlyCall"' in html, "告警页仅看主动提醒开关")
    check('id="exportGrain"' in html and 'id="exportHistoryBtn"' in html
          and "导出 CSV" in html,
          "设置数据导出区为粒度分段 + 单个导出 CSV 按钮")
    for g in ("minute", "hour", "day"):
        check(('data-export-grain="%s"' % g) in html, "设置含历史 %s 聚合导出粒度" % g)
    check("is-reconly" in js, "告警记录只记录行降级样式")
    check("tag rec-only" in js, "告警记录只记录标签")
    check("仅看主动提醒" in js, "告警筛选状态文案")

    # ---------------- 8. T2.8 UI 微调 ----------------
    print("8. T2.8 UI 微调")
    check("syncQuietPill" not in js and "quietPill" not in js, "顶栏常驻安静胶囊已从 JS 移除")
    check('id="quietPill"' not in html and "quiet-pill" not in css, "HTML / CSS 不含安静胶囊")
    check('id="undoBar"' in html and 'id="undoBtn"' in html, "HTML 含撤销条")
    check("function showUndo(msg, fn, ms)" in js, "5 秒撤销条函数")
    check("opts.fromUndo" in js, "撤销调用防递归")
    check("已撤销" in js, "撤销后提示")
    check("function doneMark(btn, text, ms)" in js, "就地换对勾函数")
    check("is-done" in js, "对勾状态类")
    check("var tabOn = on && !bellOn && state.currentPage !== 'alerts';" in js,
          "铃铛 / 标题脉冲预算（一屏只留一处）")
    check("function openMoreSheet()" in js and "function closeMoreSheet()" in js, "移动端更多面板")
    check("function buildMoreGrid()" in js, "移动端更多页网格生成")
    check("if (tab.dataset.goto === 'more') { openMoreSheet(); return; }" in js,
          "底部更多按钮打开页面网格而非设置")
    check('id="moreSheet"' in html and 'id="moreGrid"' in html, "HTML 含更多面板")
    check(".more-grid" in css, "CSS 含更多面板网格")
    check(".skip-link:focus" in css, "CSS Skip Link 聚焦态")
    check("@media (pointer: coarse)" in css and "min-height: 44px" in css, "粗指针触控 ≥44px")
    check("prefers-reduced-transparency" in css, "降透明媒体查询")
    check("scrollbar-gutter: stable" in css, "滚动条稳定留白")
    check("text-wrap: balance" in css, "标题平衡换行")

    # ---------------- 9. T2.9 空态与零结果 ----------------
    print("9. T2.9 空态与零结果")
    check("function histRemainText(h)" in js, "图表还需 X 计算函数")
    check("' · 还需约 '" in js, "还需约提示文案")
    check("' · 数据积累中' + histRemainText(h)" in js, "趋势卡拼接还需时间")
    check("没有匹配的结果" in js, "命令面板零结果保留原文案")
    check('class="pempty-acts"' in js, "命令面板零结果提供出口")
    check('data-palette-go="overview"' in js, "零结果出口：回到概览")
    check('data-palette-go="alerts"' in js, "零结果出口：回到告警")
    check('data-palette-settings="1"' in js, "零结果出口：打开设置")
    check("el._tickAt" in js, "数字闪光节制（3 秒内最多闪一次）")

    # ---------------- 10. 设置：提醒模式与规则提醒方式 ----------------
    print("10. 设置：提醒模式与规则提醒方式")
    check('class="rseg" id="setProfile" role="radiogroup" aria-label="提醒模式"' in html, "HTML 含提醒模式控件（统一分段）")
    check('data-profile="quiet"' in html and 'data-profile="standard"' in html, "安静 / 标准两档")
    check("var profileGroup = byId('setProfile');" in js
          and "profileGroup.addEventListener('click'" in js,
          "提醒模式统一分段控件接线（点击 .rseg-btn 写设置）")
    check("putSettings({ alert_profile: p })" in js, "切换提醒模式写设置")
    check("alert_profile: 'quiet'," in js, "恢复默认设置回到安静档")
    check("title: '清空系统事件'" in js, "数据清空含系统事件")
    check("scope === 'events'" in js, "清空分支处理 events")
    check("系统事件已清空" in js, "清空系统事件提示")
    check('data-clear="events"' in html, "HTML 含清空系统事件按钮")
    check("容器事件（启动 / 停止 / 重启 / 内存耗尽 / 健康状态变化）" in js
          and "容器事件（启动 / 停止 / 重启 / 内存耗尽 / 健康状态变化）" in html,
          "清空系统事件说明补充容器事件范围")
    check("告警触发 / 升级 / 恢复、系统重启、阵列状态变化与容器事件会出现在这里" in js,
          "最近变化空态说明补充容器事件")
    check("var MODE_LABELS = { call: '主动提醒', record: '仅记录', off: '停用' };" in js,
          "规则提醒方式三值中文标签")
    check("function ruleModeTag(rule)" in js, "规则列表提醒方式标签")
    check("is-record" in js, "仅记录标签类")
    check("ruleEnumLabel" in js, "规则编辑提醒方式选项标签")
    check("提醒方式" in html, "规则 pane 说明含提醒方式")
    check("提醒模式回到安静" in html, "恢复默认说明含提醒模式")

    # ---------------- 11. D4 权限：处置限管理员 ----------------
    print("11. D4 权限：处置限管理员")
    check("只有管理员可以处置告警" in js, "非管理员处置提示")
    check("ackLock" in js, "非管理员处置按钮禁用标记")
    check("err.status === 403" in js, "403 显式中文提示")
    check("if (state.admin === false) return;" in js, "非管理员不自动弹紧急框")

    # ---------------- 12. CSP 与兼容性 ----------------
    print("12. CSP 与兼容性")
    check("\"img-src 'self' data:; connect-src 'self'; base-uri 'self'; form-action 'self'\"" in srv,
          "CSP 未放宽（img-src 仍为 self data）")
    check("readAsDataURL(file.blob)" in js, "页面截图预览用 FileReader data URL")
    check("img.src = String(fr.result || '')" in js, "预览图来源为 data URL 而非 blob: 地址")

    print("\n全部通过：%d checks" % PASS)


if __name__ == "__main__":
    main()
