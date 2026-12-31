  // ---------- 概览 · 随时间变化 ----------

  // 区间峰值统一取瞬时峰值（后端 stats.max）与出现时刻（stats.max_ts），
  // 不再用 40 段桶均值去取峰值（那样会抹平尖峰、与结论口径对不上）
  function histPeak(key) {
    var st = histStats(key);
    return {
      v: st.max == null ? null : st.max,
      ts: st.max_ts == null ? null : st.max_ts
    };
  }

  function ovFmt(metric, v) {
    if (v == null || isNaN(v)) return '—';
    if (metric === 'mem') {
      var snap = state.snapshot || {};
      var total = (snap.host && snap.host.mem_total) || (snap.memory && snap.memory.total) || 0;
      return total > 0 ? fmtNum((Number(v) / 100) * (total / GB), 1) + ' GB' : fmtPct0(v);
    }
    if (metric === 'cpu' || metric === 'gpu' || metric === 'npu') return fmtPct0(v);
    if (metric === 'temp') return fmtTemp(v);
    return fmtRate(v);
  }

  function ovSideData(ctx, metric) {
    var procs = ctx.procs || {}, net = ctx.net || {}, storage = ctx.storage || {}, sensors = ctx.sensors || {};
    function procRows(list, key, fmtVal) {
      var items = groupProcs(list, key).filter(function (g) { return g.v > 0; });
      items.sort(function (a, b) { return b.v - a.v; });
      var top = items.slice(0, 10);
      var max = top.length ? top[0].v : 0;
      return top.map(function (g) {
        return {
          name: g.name, val: fmtVal(g.v), frac: max > 0 ? g.v / max : 0,
          entity: ent('process', g.pid), aria: g.name + ' ' + fmtVal(g.v)
        };
      });
    }
    if (metric === 'cpu') {
      var rows = procRows(procs.top_cpu, 'cpu_pct', fmtPct1);
      return { title: 'CPU 占用最高', meta: rows.length ? (procs.total || rows.length) + ' 个进程' : '进程', color: 'var(--cpu)', rows: rows, empty: '当前没有明显占用' };
    }
    if (metric === 'mem') {
      var rows = procRows(procs.top_mem, 'mem_bytes', fmtBytes);
      return { title: '内存占用最高', meta: rows.length ? (procs.total || rows.length) + ' 个进程' : '进程', color: 'var(--mem)', rows: rows, empty: '暂未获取进程内存数据' };
    }
    if (metric === 'net') {
      var ifs = (net.interfaces || []).filter(function (i) { return i.aggregate !== false; });
      var items = ifs.map(function (i) {
        var v = (Number(i.rx_mbps) || 0) + (Number(i.tx_mbps) || 0);
        return { name: i.name, v: v, rx: i.rx_mbps, tx: i.tx_mbps, entity: ent('iface', i.name) };
      }).sort(function (a, b) { return b.v - a.v; }).slice(0, 10);
      var max = items.length ? items[0].v : 0;
      var rows = items.map(function (r) {
        return {
          name: r.name, val: fmtRate(r.v), frac: max > 0 ? r.v / max : 0, entity: r.entity,
          aria: r.name + ' 下载 ' + fmtRate(r.rx) + ' 上传 ' + fmtRate(r.tx)
        };
      });
      return { title: '各网卡当前速率', meta: ifs.length ? ifs.length + ' 个接口' : '接口', color: 'var(--net)', rows: rows, empty: '未检测到网络接口' };
    }
    if (metric === 'disk') {
      var disks = storage.disks || [];
      var items = disks.map(function (d) {
        var v = (Number(d.read_mbps) || 0) + (Number(d.write_mbps) || 0);
        return { name: d.name, v: v, r: d.read_mbps, w: d.write_mbps, entity: ent('disk', d.name) };
      }).sort(function (a, b) { return b.v - a.v; }).slice(0, 10);
      var max = items.length ? items[0].v : 0;
      var rows = items.map(function (r) {
        return {
          name: r.name, val: fmtRate(r.v), frac: max > 0 ? r.v / max : 0, entity: r.entity,
          aria: r.name + ' 读取 ' + fmtRate(r.r) + ' 写入 ' + fmtRate(r.w)
        };
      });
      return { title: '各磁盘当前吞吐', meta: disks.length ? disks.length + ' 块磁盘' : '磁盘', color: 'var(--disk)', rows: rows, empty: '暂未获取磁盘吞吐数据' };
    }
    if (metric === 'temp') {
      var items = (sensors.items || []).filter(function (it) { return it && it.temp_c != null && !isNaN(it.temp_c); });
      items.sort(function (a, b) { return Number(b.temp_c) - Number(a.temp_c); });
      var rows = items.slice(0, 10).map(function (it) {
        var label = it.display_label || sensFallbackName(it.label || it.id || '传感器', it.kind);
        return {
          name: label, val: fmtTemp(it.temp_c), frac: clamp((Number(it.temp_c) - 20) / 70, 0, 1),
          aria: label + ' ' + fmtTemp(it.temp_c)
        };
      });
      return { title: '传感器当前温度', meta: items.length ? items.length + ' 个读数' : '传感器', color: 'var(--temp)', rows: rows, empty: '暂未获取温度传感器数据' };
    }
    if (metric === 'gpu' || metric === 'npu') {
      var acc = ctx[metric] || {};
      var items = acc.items || [];
      var rows = items.map(function (it, idx) {
        var b = (it.busy != null && !isNaN(it.busy)) ? Number(it.busy) : null;
        var name = it.model || ('设备 ' + (idx + 1));
        var id = it.index != null ? it.index : idx;
        return {
          name: name, val: b == null ? '—' : fmtPct0(b), frac: b == null ? 0 : clamp(b / 100, 0, 1),
          entity: ent(metric, id), aria: name + ' ' + (b == null ? '读数不可用' : fmtPct0(b))
        };
      });
      return {
        title: (metric === 'gpu' ? 'GPU' : 'NPU') + ' 当前状态',
        meta: items.length ? items.length + ' 个设备' : '设备',
        color: metric === 'gpu' ? 'var(--gpu)' : 'var(--npu)', rows: rows, empty: '未检测到设备'
      };
    }
    return { title: '', meta: '', color: 'var(--ink-3)', rows: [], empty: '暂无数据' };
  }

  // 数据不足时给出「还需约 X」：enough 判定要求覆盖过半且至少 3 个样本
  function histRemainText(h) {
    if (!h || h.enough !== false) return '';
    var cover = Number(h.coverage_seconds || 0);
    var span = Number(h.range_seconds || 0);
    if (!(span > 0)) return '';
    var need = Math.max(0, span * 0.5 - cover);
    if (need <= 0) return '';
    if (need < 3600) return ' · 还需约 ' + Math.max(1, Math.ceil(need / 60)) + ' 分钟';
    if (need < 86400) return ' · 还需约 ' + Math.max(1, Math.ceil(need / 3600)) + ' 小时';
    return ' · 还需约 ' + Math.max(1, Math.ceil(need / 86400)) + ' 天';
  }

  function renderOvTrend(ctx) {
    var tabs = byId('trendTabs');
    var metric = OV_TREND[state.ovTrend] ? state.ovTrend : 'cpu';
    if (!ctx && state.snapshot && !state.snapshot.loading) ctx = snapCtx(state.snapshot);

    if (tabs) {
      var hasGpu = !!(ctx && ctx.gpu && ctx.gpu.available);
      var hasNpu = !!(ctx && ctx.npu && ctx.npu.available);
      var gpuTab = $('.seg[data-ovtrend="gpu"]', tabs);
      var npuTab = $('.seg[data-ovtrend="npu"]', tabs);
      var visChanged = false;
      if (gpuTab && gpuTab.hidden === hasGpu) { gpuTab.hidden = !hasGpu; visChanged = true; }
      if (npuTab && npuTab.hidden === hasNpu) { npuTab.hidden = !hasNpu; visChanged = true; }
      if (metric === 'gpu' && !hasGpu) metric = 'cpu';
      if (metric === 'npu' && !hasNpu) metric = 'cpu';
      state.ovTrend = metric;
      var activeBtn = $('.seg[data-ovtrend="' + metric + '"]', tabs);
      var cur = $('.seg.on', tabs);
      if (cur !== activeBtn && activeBtn) {
        $$('.seg', tabs).forEach(function (b) { b.classList.toggle('on', b === activeBtn); });
        if (trendTabsLens) trendTabsLens.set(activeBtn, false);
        visChanged = true;
      }
      $$('.seg', tabs).forEach(function (b) { var pressed = b === activeBtn ? 'true' : 'false'; if (b.getAttribute('aria-pressed') !== pressed) b.setAttribute('aria-pressed', pressed); });
      if (tabs.dataset.active !== metric) tabs.dataset.active = metric;
      if (visChanged && trendTabsLens) trendTabsLens.refresh();
    }

    var m = OV_TREND[metric];
    var conf = heroConf('ovTrend');
    var h = (state.history && state.history.range === state.historyRange) ? state.history : null;
    var range = state.historyRange;
    var sub = h
      ? ((OV_RANGE_TXT[range] || '') + ' · 40 段平均' + (h.enough === false ? ' · 数据积累中' + histRemainText(h) : ''))
      : (state.historyError ? '历史数据读取失败 · 可在页面顶部重试' : '正在读取历史数据…');
    setText('trendSub', sub);
    if (!m || !conf) return;
    var hc = $('.herochart[data-hero="ovTrend"]');
    // 与主图同一口径：图名 + 时间范围 + 序列清单（不再只写「XX 趋势」）
    if (hc) {
      var ovSeries = (conf.series || []).map(function (s) { return s.name; }).join('、');
      setAttrIf(hc, 'aria-label', m.label + '趋势，' + (OV_RANGE_TXT[range] || '') +
        '，' + (ovSeries || '未选择曲线'));
    }

    // KPI 与统计
    var firstKey = conf.series[0].hist;
    var st0 = histStats(firstKey);
    var kpiVal, kpiNote;
    var statsDef;
    if (metric === 'net' || metric === 'disk') {
      var pre = metric === 'net' ? ['下载', '上传'] : ['读取', '写入'];
      var stA = histStats(conf.series[0].hist);
      var stB = histStats(conf.series[1].hist);
      var avgSum = (stA.avg != null || stB.avg != null) ? (Number(stA.avg || 0) + Number(stB.avg || 0)) : null;
      kpiVal = fmtRate(avgSum);
      // 网络 / 磁盘分方向显示各自峰值：把两个方向的桶均值峰值相加不是有意义的读数
      kpiNote = (stA.max == null && stB.max == null)
        ? '—'
        : (pre[0] + '峰值 ' + fmtRate(stA.max) + ' · ' + pre[1] + '峰值 ' + fmtRate(stB.max));
      statsDef = [
        [pre[0] + '平均', fmtRate(stA.avg)],
        [pre[0] + '峰值', fmtRate(stA.max)],
        [pre[1] + '平均', fmtRate(stB.avg)],
        [pre[1] + '峰值', fmtRate(stB.max)]
      ];
    } else {
      kpiVal = ovFmt(metric, st0.avg);
      var pk1 = histPeak(firstKey);
      kpiNote = pk1.v == null ? '—' : '峰值 ' + ovFmt(metric, pk1.v) + (pk1.ts != null ? ' · ' + timeLabel(range, pk1.ts) : '');
      statsDef = [
        ['平均', ovFmt(metric, st0.avg)],
        ['峰值', ovFmt(metric, st0.max)],
        ['最低', ovFmt(metric, st0.min)],
        metric === 'temp' ? ['硬盘峰值', ovFmt('temp', histStats('tempDisk').max)] : ['', '']
      ];
    }
    setText('trendKpiLabel', m.label);
    setText('trendKpiVal', kpiVal);
    setText('trendKpiNote', kpiNote);
    for (var si = 0; si < 4; si++) {
      var sw = byId('trendStat' + si + 'W');
      if (!sw) continue;
      var def = statsDef[si] || ['', ''];
      sw.hidden = !def[0];
      setText('trendStat' + si + 'L', def[0]);
      setText('trendStat' + si + 'V', def[1]);
    }
    var legendEl = byId('trendLegend');
    if (legendEl) {
      var lgHtml = conf.series.length > 1 ? conf.series.map(function (s) {
        return '<span class="lg" style="--sc:' + s.color + '"><i></i>' + esc(s.name) + '</span>';
      }).join('') : '';
      if (legendEl._html !== lgHtml) {
        legendEl.innerHTML = lgHtml;
        legendEl._html = lgHtml;
      }
      legendEl.hidden = conf.series.length <= 1;
    }

    // 当前排行侧栏（来自最新快照）
    if (ctx) {
      var side = ovSideData(ctx, metric);
      setText('trendSideTitle', side.title);
      setText('trendSideMeta', side.meta);
      var sideHtml;
      if (!side.rows.length) {
        sideHtml = '<div class="ts-empty">' + esc(side.empty) + '</div>';
      } else {
        sideHtml = side.rows.map(function (r) {
          var attrs = r.entity
            ? ' data-entity="' + esc(r.entity) + '" role="button" tabindex="0" aria-label="' + esc(r.aria + '，查看详情') + '"'
            : '';
          return '<div class="ts-row"' + attrs + '>' +
            '<i class="ts-dot" style="background:' + side.color + '"></i>' +
            '<span class="ts-name" title="' + esc(r.name) + '">' + esc(r.name) + '</span>' +
            '<span class="ts-track"><i style="width:' + (clamp(r.frac, 0, 1) * 100).toFixed(1) + '%;--c:' + side.color + '"></i></span>' +
            '<b class="ts-val" title="' + esc(r.val) + '">' + esc(r.val) + '</b></div>';
        }).join('');
      }
      setHTMLCached('trendSide', sideHtml);
    }

    // 区间峰值（CPU / 内存 / 温度 / 网络）：统一取瞬时峰值与出现时刻
    var pCpu = histPeak('cpu');
    var pMem = histPeak('mem');
    var pTemp = histPeak('tempCpu');
    if (pTemp.v == null) pTemp = histPeak('tempDisk');
    var pNetRx = histPeak('netRx');
    var pNetTx = histPeak('netTx');
    setText('tpCpuVal', pCpu.v == null ? '—' : fmtPct0(pCpu.v));
    setText('tpCpuTime', pCpu.ts == null ? '—' : timeLabel(range, pCpu.ts));
    setText('tpMemVal', pMem.v == null ? '—' : fmtPct0(pMem.v));
    setText('tpMemTime', pMem.ts == null ? '—' : timeLabel(range, pMem.ts));
    setText('tpTempVal', pTemp.v == null ? '—' : fmtTemp(pTemp.v));
    setText('tpTempTime', pTemp.ts == null ? '—' : timeLabel(range, pTemp.ts));
    setText('tpNetVal', pNetRx.v == null ? '—' : '↓ ' + fmtRate(pNetRx.v));
    setText('tpNetTime', pNetTx.v == null ? '—' : '↑ ' + fmtRate(pNetTx.v));
  }

  function applyOvTrend(id, animate) {
    if (!OV_TREND[id]) id = 'cpu';
    var changed = state.ovTrend !== id;
    state.ovTrend = id;
    var tabs = byId('trendTabs');
    if (tabs) {
      var btn = $('.seg[data-ovtrend="' + id + '"]', tabs);
      if (btn) {
        $$('.seg', tabs).forEach(function (b) {
          b.classList.toggle('on', b === btn);
          b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
        });
        if (trendTabsLens) trendTabsLens.set(btn, animate !== false);
      }
      tabs.dataset.active = id;
    }
    if (changed) swapTrendChart();
    renderOvTrend();
    drawHeroCharts();
  }

  // 趋势图切换：指标 / 范围变化时淡入，避免瞬时替换
  function swapTrendChart() {
    var hc = heroCharts['ovTrend'];
    if (!hc || !hc.closest) return;
    var main = hc.closest('.trend-main');
    if (!main) return;
    main.classList.remove('is-swap');
    void main.offsetWidth;
    main.classList.add('is-swap');
  }

  function syncRangeControls(animate) {
    [[byId('rangeSeg'), rangeLens], [byId('ovRangeSeg'), trendRangeLens]].forEach(function (pair) {
      var seg = pair[0], lens = pair[1];
      if (!seg) return;
      var target = $$('.seg', seg).filter(function (b) { return b.dataset.range === state.historyRange; })[0];
      if (!target) return;
      $$('.seg', seg).forEach(function (b) { b.classList.toggle('on', b === target); });
      if (lens) lens.set(target, animate !== false);
    });
  }

