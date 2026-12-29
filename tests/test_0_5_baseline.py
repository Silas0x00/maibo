#!/usr/bin/env python3
"""0.5.0「回顾与基线」重做回归测试（不依赖真机、不访问外网、不写仓库文件）。

覆盖：
1. 基线口径：中位数（抗单次尖峰）、P25–P75 常态区间、工作日 / 周末同类日分组、
   位置判定（above / within / below）与样本数
2. 事件回放时间轴：区间降采样、缺测保留、事发时刻指标回填
3. 回放结论：主读数（lead）、一句话结论（headline）、峰值与事件重合判定
4. 前端静态断言：结论 / 时间轴 / 指标条 / 可点事件 / 常态图结构、旧版式已移除、
   涨跌不再用告警红

运行：python3 tests/test_0_5_baseline.py
"""
import os
import sys
import tempfile
import time
from datetime import datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "package" / "app"))

from maibo.engine import Monitor  # noqa: E402
from maibo.events import SystemEvents  # noqa: E402
from maibo.history import History  # noqa: E402

PASS = 0
JS_PATH = ROOT / "package" / "app" / "www" / "maibo.js"
HTML_PATH = ROOT / "package" / "app" / "www" / "index.html"
CSS_PATH = ROOT / "package" / "app" / "www" / "maibo.css"


def check(cond, msg):
    global PASS
    if not cond:
        raise AssertionError(msg)
    PASS += 1
    print("  PASS", msg)


def insert_hour(conn, ts, cpu, mem, temp=45.0, rx=3600, tx=1800, dr=1000, dw=500,
                cpu_max=None, mem_max=None):
    conn.execute(
        "INSERT OR REPLACE INTO hours(ts, cpu_avg, cpu_max, mem_avg, mem_max, "
        "temp_cpu_max, rx_bytes, tx_bytes, dr_bytes, dw_bytes, sample_count) "
        "VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        (ts, cpu, cpu_max if cpu_max is not None else cpu * 1.2,
         mem, mem_max if mem_max is not None else mem + 5, temp,
         rx, tx, dr, dw, 3600))


def insert_minute(conn, ts, cpu, mem, temp=45.0, rx=100, tx=50, dr=10, dw=5):
    conn.execute(
        "INSERT OR REPLACE INTO minutes(ts, cpu_avg, cpu_max, mem_avg, mem_max, "
        "temp_cpu_max, rx_bytes, tx_bytes, dr_bytes, dw_bytes, sample_count) "
        "VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        (ts, cpu, cpu * 1.3, mem, mem + 5, temp, rx, tx, dr, dw, 60))


def test_baseline_stats():
    print("— 基线口径 —")
    check(History._median([]) is None and History._median([5.0]) == 5.0,
          "空样本无中位数，单样本中位数为自身")
    check(History._median([1.0, 3.0, 2.0]) == 2.0
          and History._median([1.0, 2.0, 3.0, 4.0]) == 2.5,
          "中位数奇偶样本取值正确")
    check(History._percentile([0.0, 10.0], 25) == 2.5
          and History._percentile([0.0, 10.0], 75) == 7.5,
          "P25 / P75 用线性插值")
    check(History._percentile([], 50) is None and History._percentile([3.0], 50) == 3.0,
          "空样本无分位数，单样本分位数为自身")


def test_time_profile_baseline():
    print("— 时段画像基线 —")
    now = int(datetime(2026, 12, 30, 14, 0, 0).timestamp())  # 周三
    with tempfile.TemporaryDirectory(prefix="maibo-0.5-prof-") as tmp:
        h = History(os.path.join(tmp, "a.db"))
        # 近 14 天同一小时：工作日 30 / 40 / 50，周末 90 / 95 / 100
        with h._lock, h._conn:
            for day in range(14):
                base = now - day * 86400
                dt = datetime.fromtimestamp(base)
                hour_ts = int(dt.replace(hour=14, minute=0, second=0, microsecond=0).timestamp())
                weekend = dt.weekday() >= 5
                vals = [90.0, 95.0, 100.0] if weekend else [30.0, 40.0, 50.0]
                for i, v in enumerate(vals):
                    insert_hour(h._conn, hour_ts - (i * 86400), v, 50.0)
                # 其它小时各补一条，避免只有单小时有数据
                for hh in range(24):
                    if hh == 14:
                        continue
                    insert_hour(h._conn, int(dt.replace(hour=hh, minute=0, second=0,
                                                       microsecond=0).timestamp()), 20.0, 45.0)
        prof = h.time_profile(now=now)
        check(prof["enough"] is True, "覆盖足够时画像可用")
        check(prof["baseline_kind"] == "median", "基线口径标记为中位数")
        h14 = prof["hourly"][14]
        check(h14["cpu"]["med"] is not None and h14["cpu"]["p25"] is not None
              and h14["cpu"]["p75"] is not None and h14["cpu"]["n"] == h14["samples"],
              "小时桶给出中位数与常态区间并带样本数")
        cmp_ = prof["compare"]
        check(cmp_["hour"] == 14 and cmp_["daytype"] == "weekday"
              and cmp_["daytype_label"] == "工作日",
              "当前时段标注日型")
        check(cmp_["baseline_scope"] == "same_daytype"
              and cmp_["baseline_days"] >= 2,
              "工作日基线优先取同类日样本")
        cpu = cmp_["metrics"]["cpu"]
        check(cpu["baseline"] is not None and cpu["p25"] is not None
              and cpu["p75"] is not None,
              "对比项给出基线与常态区间")
        check(cpu["position"] in ("above", "within", "below"),
              "对比项给出相对常态区间的位置")
        check(cpu["samples"] == cmp_["baseline_days"],
              "对比项样本数与基线天数一致")
        # 中位数不应被单次尖峰拉偏：把某一天改成 1000 后中位数不变
        spike_ts = int(datetime.fromtimestamp(now).replace(hour=14, minute=0, second=0,
                                                        microsecond=0).timestamp())
        with h._lock, h._conn:
            insert_hour(h._conn, spike_ts, 1000.0, 50.0)
        prof2 = h.time_profile(now=now)
        check(prof2["compare"]["metrics"]["cpu"]["baseline"] == cpu["baseline"],
              "单次尖峰不改变中位数基线（均值口径会被拉偏）")


def test_timeline_and_summary():
    print("— 回放时间轴与结论 —")
    now = int(datetime(2026, 12, 30, 14, 0, 0).timestamp())
    night = int(datetime(2026, 12, 29, 22, 0, 0).timestamp())
    with tempfile.TemporaryDirectory(prefix="maibo-0.5-replay-") as tmp:
        db = os.path.join(tmp, "a.db")
        h = History(db)
        ev = SystemEvents(db)
        with h._lock, h._conn:
            for i in range(120):
                insert_minute(h._conn, night + i * 60, 10.0 + i * 0.5, 40.0)
        mon = Monitor.__new__(Monitor)
        mon.history = h
        mon.events = ev
        ev.add("alert_trigger", "CPU 使用率超过阈值", level="alert", severity="severe",
               source_id="42", now=night + 3000)
        ev.add("docker_die", "容器 web 已退出", level="notice", now=night + 2000)
        rep = mon.replay("24h", now=now)
        check(rep["timeline"] and len(rep["timeline"]) <= 60,
              "时间轴返回且不超过 60 个点")
        check(all("ts" in p and "cpu" in p for p in rep["timeline"]),
              "时间轴点带时间与 CPU 读数")
        check(all("cpu_max" in p and "cpu_max_ts" in p for p in rep["timeline"]),
              "时间轴点同时带曲线值与区间峰值")
        tl_peak = max((p["cpu_max"] or 0) for p in rep["timeline"])
        check(abs(tl_peak - (rep["stats"]["cpu_max"] or 0)) <= 0.5,
              "时间轴上的峰值与结论里的峰值是同一个数（结论读数在曲线上看得见）")
        check(all(p["ts"] for p in rep["timeline"])
              and all(rep["timeline"][i]["ts"] <= rep["timeline"][i + 1]["ts"]
                      for i in range(len(rep["timeline"]) - 1)),
              "时间轴按真实时间递增")
        check(all(e.get("metrics") for e in rep["events"]),
              "每条事件回填事发时刻的指标")
        check(all(e["metrics"].get("cpu_max") is not None for e in rep["events"]),
              "事发指标同时带曲线值与峰值")
        near = rep["events"][0]
        check(near["metrics"]["gap_seconds"] <= 3600,
              "事发指标取 1 小时内的最近采样")
        summ = rep["summary"]
        check(summ["lead"] and summ["lead"]["label"] == "CPU 峰值"
              and summ["lead"]["value"].endswith("%"),
              "结论给出主读数（CPU 峰值）")
        check(Monitor._pct(100.0) == "100%" and Monitor._pct(33.4) == "33.4%",
              "主读数整数值不带 .0 尾巴")
        check(isinstance(summ["headline"], str) and summ["headline"],
              "结论给出一句话说明")
        check("narrative" not in rep, "0.5.0 移除 narrative 字段")
        # 峰值落在告警时刻附近 → headline 指出重合
        if summ["peak_event"]:
            check(summ["peak_event"]["title"] in summ["headline"],
                  "峰值与事件重合时结论点出该事件")
        # 无事件时结论不编造
        ev2 = SystemEvents(os.path.join(tmp, "b.db"))
        mon2 = Monitor.__new__(Monitor)
        mon2.history = History(os.path.join(tmp, "b.db"))
        mon2.events = ev2
        rep2 = mon2.replay("24h", now=now)
        check(rep2["summary"]["headline"] == "这段时间还没有历史采样与事件记录。",
              "既无事件又无采样时不编造结论")


def test_history_peak_ts():
    print("— 趋势峰值口径（瞬时峰值 + max_ts）—")
    now = int(datetime(2026, 12, 30, 14, 0, 0).timestamp())
    with tempfile.TemporaryDirectory(prefix="maibo-0.5-peak-") as tmp:
        h = History(os.path.join(tmp, "p.db"))
        with h._lock, h._conn:
            insert_minute(h._conn, now - 3000, 10.0, 40.0)  # avg 10, cpu_max 13
            h._conn.execute(
                "INSERT OR REPLACE INTO minutes(ts, cpu_avg, cpu_max, mem_avg, mem_max, "
                "temp_cpu_max, rx_bytes, tx_bytes, dr_bytes, dw_bytes, sample_count) "
                "VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                (now - 2400, 20.0, 88.0, 41.0, 44.0, 50.0, 100, 50, 10, 5, 60))
        q = h.query_history("24h", now=now)
        cpu = q["series"]["cpu"]
        vals = [v for v in cpu["values"] if v is not None]
        check(abs(cpu["stats"]["max"] - 88.0) < 1e-6
              and cpu["stats"]["max_ts"] == now - 2400,
              "历史 stats 峰值取桶内瞬时最大值并带出现时刻 max_ts")
        check(cpu["stats"]["max"] > max(vals),
              "峰值不被桶均值抹平（max_ts 对应瞬时峰值而不是均值最高桶）")


def test_release_fixes_static():
    print("— 0.5.0 上线前修复静态断言 —")
    js = JS_PATH.read_text(encoding="utf-8")
    css = CSS_PATH.read_text(encoding="utf-8")
    server = (ROOT / "package" / "app" / "server.py").read_text(encoding="utf-8")
    # F4 依据首次点开立即渲染（loading 快照无 judgment 时保持空态）
    check("if (box && state.answerOpen && state.snapshot && state.snapshot.judgment)" in js
          and "renderAnswer(snapCtx(state.snapshot));\n        box = byId('answerReasons');" in js,
          "系统结论「依据」首次点开即按当前快照补渲染")
    # F5 磁盘阵列槽位统一用 · 分隔
    check("var a = e.diskArray" not in js
          and "if (e.diskSlot != null) bits.push('阵列槽位 ' + e.diskSlot);" in js,
          "磁盘行阵列名与槽位之间统一用「 · 」分隔")
    # F1 前端失败服务抽屉与名称解析
    check("function serviceStateLabel(" in js and "function serviceSubLabel(" in js
          and "serviceStateLabel(sv.state)" in js
          and "serviceSubLabel(sv.sub)" in js
          and "(snap.services && snap.services.failed_items)" in js
          and "sv.state === 'active' ? '运行中' : (sv.state || '—')" not in js,
          "失败服务抽屉状态映射中文，名称解析并入 failed_items")
    # F9 关于页无 fnOS 版本号时不重复行标题
    check("'未读取到 fnOS 版本号'" in js and "'系统 ' + (ctx.host.os_name" not in js,
          "关于页缺少 fnOS 版本号时给出明确说明而非重复系统名")
    # F10 PUT /api/settings 响应脱敏
    check('{"settings": self._sanitize_settings(updated), "admin": True}' in server,
          "PUT /api/settings 响应与 GET 一致剔除 notify")
    # F7 窄屏导航 / 卡片标题 / 明细页签
    check(".sc-top > span:not(.scchip) { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }" in css
          and ".tablehead #boxTabs { max-width: 100%; overflow-x: auto; overflow-y: hidden; scrollbar-width: none; }" in css,
          "窄屏卡片标题省略、明细页签可横向滚动")


def test_frontend_static():
    print("— 前端静态断言 —")
    js = JS_PATH.read_text(encoding="utf-8")
    css = CSS_PATH.read_text(encoding="utf-8")
    html = HTML_PATH.read_text(encoding="utf-8")
    for fn in ("function baselineVerdictHtml(", "function baselineTimelineHtml(",
               "function baselineMetricStrip(", "function baselineEventRowHtml(",
               "function baselineHoursChart(", "function baselineWeekChart(",
               "function baselineNowCard(", "function focusBaselineEvent("):
        check(fn in js, "JS 含 %s" % fn)
    for cls in (".bas-verdict", ".bv-val", ".bas-tl", ".btl-line", ".btl-tip",
                ".bas-tl-mark", ".bas-strip", ".bsi-val", ".bas-ev", ".bev-dot",
                ".bas-hband", ".bas-nowtag", ".bas-nowcard", ".bn-pos",
                ".btl-peak", ".btl-peakline"):
        check(cls in css, "CSS 含 %s" % cls)
    check("data-baseline-metric" in js and "data-baseline-ev=" in js
          and "data-baseline-evrow=" in js,
          "JS 含指标切换与时间轴定位交互")
    check("function curveAt(" in js and "xOf(pts[i].ts)" in js,
          "时间轴横轴按真实时间落点、事件打点插值落在曲线上")
    check("top: 2px" not in css.split(".baseline")[1][:4000]
          and ".btl-dot { position: absolute; left: 50%; top: 50%;" in css,
          "事件圆点不再钉在图顶（改为按曲线高度定位）")
    check("cpu_max" in js and "p.cpu_max" in js,
          "前端读取时间轴的区间峰值并在曲线上标出")
    check(".btl-y span { position: absolute" in css,
          "纵轴刻度按网格线对齐")
    check("data-entity=\"' + esc(ent('alert', ev.source_id)) + '\"" in js
          or "ent('alert', ev.source_id)" in js,
          "告警类事件可点开对应告警抽屉")
    check("data-answer-go=\"storage\"" in js and "data-answer-go=\"containers\"" in js,
          "阵列 / 容器类事件可跳对应页面")
    check(".bas-delta" not in css and "is-up" not in css.split(".baseline")[1][:4000],
          "旧版相对基线涨跌色已移除（偏离常态不再用告警红）")
    check(".bas-stats" not in css and ".bas-cmps" not in css and ".bas-range" not in css,
          "旧版 5 张平级卡 / 对比卡 / 时间胶囊已移除")
    check("evs.slice(-5).reverse()" in js, "事件回放默认只展示最近 5 条")
    check("data-baseline-showall" in js and "state.replayShowAll" in js
          and ".bas-events.is-all { max-height: 380px; overflow-y: auto;" in css,
          "事件回放可展开全部（限高滚动）并支持收起")
    check("if (!row && state.replay" in js and "state.replayShowAll = true;" in js,
          "时间轴标记定位不到事件行时自动展开全部再定位")
    check("baselineStateTitle" in js and "r.label" in js,
          "面板副标题并入当前时间段")
    check("h.hour % 3 === 0" not in js and "bas-hcol em" not in css,
          "柱图上方重复的小时刻度已移除")
    check('id="baselinePanel"' in html and 'data-baseline="profile"' in html,
          "概览保留回顾与基线面板与两个页签")
    check("prefers-reduced-motion" in js and "focusBaselineEvent" in js,
          "时间轴定位尊重减少动效偏好")
    # 0.5.0 复核：时段命名、指标配色、异常区分、一周常态密度
    check("'last_night', '夜间'" in js and "昨晚" not in js,
          "回放区间改称「夜间」（跨天的 18:00–06:00 不再用「昨晚」含糊表述）")
    check("function basRangeText(" in js and "basRangeText(r.start, r.end)" in js,
          "回放副标题给出绝对日期区间")
    for m, c in (("'cpu'", "var(--cpu)"), ("'mem'", "var(--mem)"),
                 ("'net'", "var(--net)"), ("'disk'", "var(--disk)")):
        check("{ key: %s," % m in js and c in js,
              "指标 %s 有独立配色 %s" % (m, c))
    check("--bas-c:" in js and "var(--bas-c, var(--cpu))" in css,
          "图表柱色跟随所选指标")
    check("is-abnormal" in js and "bas-hover" in js and ".bas-hover" in css,
          "当前值超出常态上沿时单独标红")
    check("bas-wline" in js and "bas-warea" in js and ".bas-wline" in css,
          "一周常态改为连续曲线 + 渐隐面积（全站折线图范式）")
    check("bas-wband" not in js and ".bas-wband" not in css,
          "常态区间不再单独画成阴影块（改由气泡呈现）")
    check("stop-opacity:.22" in js and 'stop-opacity:0' in js,
          "面积渐变自上而下渐隐（与全站折线图一致）")
    check(".bas-witem" not in css and ".bas-week {" not in css,
          "一周常态的 7 根孤立小柱已移除")
    # 0.5.0 复核二：指标条配色、空态去重、0 与横杠口径
    check("bsi-dot" in js and ".bsi-dot" in css
          and "background: var(--bs-c, var(--ink-3))" in css
          and "style=\"--bs-c:' + it.color + '\"" in js,
          "事件回放指标条改为分类色 6px 圆点 + 墨色数字（CPU / 内存 / 温度 / 网络 / 磁盘）")
    check("color: 'var(--temp)'" in js and "color: 'var(--disk)'" in js
          and "color: 'var(--net)'" in js,
          "指标条覆盖温度 / 网络 / 磁盘，分类色只做小面积索引")
    check("--cpu-ink" not in css and "--net-ink" not in css and "--disk-ink" not in css
          and "--bas-ink" not in js and "--bas-ink" not in css
          and "color: var(--ink); font-variant-numeric: tabular-nums;" in css
          and "bn-dot" in js and ".bn-dot" in css
          and ".bas-metrics .rseg-btn.on {" in css,
          "撤掉基线 ink 借用，画像当前值墨色 + 分类色点，指标切换对齐趋势页签分类色激活态")
    check(".btl-peaklabel" in css and ".btl-peakline" in css
          and "border-left: 1px dashed" in css
          and "峰值 ' + esc(fmtPct0(peak.v)) + ' · ' + esc(basHm(peak.ts))" in js
          and "曲线为每分钟平均，标记为区间瞬时峰值" in js
          and ".btl-hint" in css,
          "基线峰值常显标签（左右边缘向内避让 / 顶部向下翻转）、真虚线与读图说明")
    check("function histPeak(key)" in js and "var pk1 = histPeak(firstKey);" in js
          and "ovCombinedPeak" not in js and "function ovPeak(" not in js
          and "histPeak('netRx')" in js and "histPeak('netTx')" in js,
          "趋势 KPI 与区间峰值统一取瞬时峰值 stats.max（不用桶均值峰值、网络分方向）")
    check("if (!hasData)" in js and "还没有历史采样与事件记录" in js,
          "回放无数据时只给一个空态（不再叠结论与重复说明）")
    check("function num0(" in js and "num0(cpu.pct)" in js
          and "num0(net.rx_mbps)" in js and "num0(st.read_mbps)" in js,
          "首屏可计量指标缺失即显示 0")
    check("cpuTemp != null ? String(Math.round(cpuTemp)) : '—'" in js,
          "温度取不到时仍显示横杠")
    check("ovCpuNum" in html and "ovNetNum" in html and "ovDiskRead" in html,
          "首屏数值位保留（CPU / 网络 / 存储）")


def main():
    print("0.5.0 回顾与基线回归测试")
    test_baseline_stats()
    test_time_profile_baseline()
    test_timeline_and_summary()
    test_history_peak_ts()
    test_frontend_static()
    test_release_fixes_static()
    print("ALL PASS: %d checks" % PASS)


if __name__ == "__main__":
    main()
