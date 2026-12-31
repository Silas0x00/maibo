  // ---------- 概览：事件回放与时段画像（0.5.0） ----------

  var BASELINE_METRICS = [
    { key: 'cpu', label: 'CPU', unit: 'pct', color: 'var(--cpu)' },
    { key: 'mem', label: '内存', unit: 'pct', color: 'var(--mem)' },
    { key: 'net', label: '流量', unit: 'bytes', color: 'var(--net)' },
    { key: 'disk', label: '磁盘', unit: 'bytes', color: 'var(--disk)' }
  ];

  var replayFailAt = 0;
  var profileFailAt = 0;

  function basHm(ts) {
    if (ts == null || isNaN(ts)) return '';
    var d = new Date(Number(ts) * 1000);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  // 回放区间的绝对日期表述：跨天时把两天都写出来，避免模糊的时间说法
  function basRangeText(start, end) {
    if (start == null || end == null) return '';
    var a = new Date(Number(start) * 1000);
    var b = new Date(Number(end) * 1000);
    var day = function (d) { return (d.getMonth() + 1) + '月' + d.getDate() + '日'; };
    var nowS = Math.floor(Date.now() / 1000);
    var tail = (Math.abs(nowS - Number(end)) < 120)
      ? '现在'
      : day(b) + ' ' + pad2(b.getHours()) + ':' + pad2(b.getMinutes());
    return day(a) + ' ' + pad2(a.getHours()) + ':' + pad2(a.getMinutes()) + ' – ' + tail;
  }

  function basMetricFmt(metric, value) {
    if (value == null || isNaN(value)) return '—';
    return metric.unit === 'pct' ? fmtPct1(value) : fmtBytes(value);
  }

  function baselineEventClass(type) {
    var t = String(type || '');
    if (t.indexOf('alert_') === 0) return 'is-alert';
    if (t.indexOf('array_') === 0) return 'is-disk';
    if (t.indexOf('docker_') === 0) return 'is-box';
    if (t === 'reboot') return 'is-sys';
    return 'is-gray';
  }

  function baselineStateTitle() {
    if (state.baselineTab === 'profile') {
      return '按小时和星期对比当前状态与日常规律';
    }
    var r = state.replay;
    var range = r ? basRangeText(r.start, r.end) : '';
    if (!range) return ((r && r.label) || '这段时间') + '：负载走势与系统事件';
    return range + '：负载走势与系统事件';
  }

  // 回看工具条（时间段 / 指标）常驻在 #baselineBody 之外，
  // 数据刷新与切换只在原内容上异步替换，不重建控件、不先清空成加载占位
  function syncBaselineControls() {
    var bar = byId('baselineBar');
    if (!bar) return;
    var isProfile = state.baselineTab === 'profile';
    var periods = byId('baselinePeriods');
    var metrics = byId('baselineMetrics');
    setHidden(periods, isProfile);
    setHidden(metrics, !isProfile);
    if (periods) {
      var pOn = null;
      $$('[data-replay-period]', periods).forEach(function (b) {
        var on = b.dataset.replayPeriod === (state.replayPeriod || '24h');
        if (on) pOn = b;
        if (b.classList.contains('on') !== on) b.classList.toggle('on', on);
        var pressed = on ? 'true' : 'false';
        if (b.getAttribute('aria-pressed') !== pressed) b.setAttribute('aria-pressed', pressed);
      });
      if (baselinePeriodLens && pOn) baselinePeriodLens.set(pOn, false);
    }
    if (metrics) {
      var mOn = null;
      var metricKey = state.baselineMetric || 'cpu';
      $$('[data-baseline-metric]', metrics).forEach(function (b) {
        var on = b.dataset.baselineMetric === metricKey;
        if (on) mOn = b;
        if (b.classList.contains('on') !== on) b.classList.toggle('on', on);
        var pressed = on ? 'true' : 'false';
        if (b.getAttribute('aria-pressed') !== pressed) b.setAttribute('aria-pressed', pressed);
      });
      if (metrics.dataset.active !== metricKey) metrics.dataset.active = metricKey;
      if (baselineMetricLens && mOn) baselineMetricLens.set(mOn, false);
    }
    // 页签刚由隐藏切换为显示时按钮还没有几何，下一帧按实际宽度重放指示块
    if (periods || metrics) {
      requestAnimationFrame(function () {
        if (baselinePeriodLens) baselinePeriodLens.refresh();
        if (baselineMetricLens) baselineMetricLens.refresh();
      });
    }
    var loading = isProfile ? !!state.profileLoading : !!state.replayLoading;
    var err = (isProfile ? state.profileError : state.replayError) || '';
    var hasData = isProfile ? !!state.profile : !!state.replay;
    var status = byId('baselineStatus');
    var retry = byId('baselineRetry');
    var statusTxt = '';
    if (loading && hasData) statusTxt = '正在读取…';
    else if (err && hasData) statusTxt = '更新失败：' + err;
    if (status) {
      if (status.textContent !== statusTxt) status.textContent = statusTxt;
      setHidden(status, !statusTxt);
    }
    if (retry) setHidden(retry, !(err && hasData));
    var body = byId('baselineBody');
    if (body) body.classList.toggle('is-updating', !!(loading && hasData));
  }

  function ensureBaselineData(force) {
    if (state.currentPage !== 'overview') return;
    var now = Date.now();
    if (state.baselineTab === 'replay') {
      if (!force && state.replayError && (now - replayFailAt) < 30000) return;
      if (force || !state.replay || state.replay.period !== state.replayPeriod ||
          (now - state.replayAt) > 60000) {
        loadReplay(state.replayPeriod, force);
      }
    } else {
      if (!force && state.profileError && (now - profileFailAt) < 30000) return;
      if (force || !state.profile || (now - state.profileAt) > 120000) {
        loadProfile(force);
      }
    }
  }

  function loadReplay(period, force) {
    period = period || state.replayPeriod || '24h';
    var hit = state.replayCache[period];
    if (!force && hit && (Date.now() - hit.at) < 60000) {
      if (state.replay !== hit.res || state.replayAt !== hit.at) {
        state.replay = hit.res;
        state.replayAt = hit.at;
        state.replayError = '';
        renderBaseline();
      }
      syncBaselineControls();
      return;
    }
    if (!force && state.replayLoading && state.replayPending === period) return;
    state.replayLoading = true;
    state.replayPending = period;
    state.replayError = '';
    syncBaselineControls();
    var token = ++replayToken;
    api('api/replay?period=' + encodeURIComponent(period)).then(function (res) {
      if (token !== replayToken) return;
      var at = Date.now();
      state.replayLoading = false;
      state.replayPending = '';
      state.replayCache[period] = { res: res, at: at };
      state.replay = res;
      state.replayAt = at;
      state.replayError = '';
      replayFailAt = 0;
      renderBaseline();
    }).catch(function (err) {
      if (token !== replayToken) return;
      state.replayLoading = false;
      state.replayPending = '';
      state.replayError = (err && err.message) || '请求失败';
      replayFailAt = Date.now();
      renderBaseline();
    });
  }

  function loadProfile(force) {
    if (!force && state.profile && (Date.now() - state.profileAt) < 120000) {
      renderBaseline();
      return;
    }
    if (!force && state.profileLoading) return;
    state.profileLoading = true;
    state.profileError = '';
    syncBaselineControls();
    var token = ++profileToken;
    api('api/profile').then(function (res) {
      if (token !== profileToken) return;
      state.profileLoading = false;
      state.profile = res;
      state.profileAt = Date.now();
      state.profileError = '';
      profileFailAt = 0;
      renderBaseline();
    }).catch(function (err) {
      if (token !== profileToken) return;
      state.profileLoading = false;
      state.profileError = (err && err.message) || '请求失败';
      profileFailAt = Date.now();
      renderBaseline();
    });
  }

  function setBaselineTab(tab) {
    state.baselineTab = tab === 'profile' ? 'profile' : 'replay';
    renderBaseline();
    ensureBaselineData(false);
  }

  function setReplayPeriod(period) {
    if (!period || period === state.replayPeriod) return;
    state.replayPeriod = period;
    state.replayShowAll = false;
    state.replayError = '';
    var hit = state.replayCache[period];
    if (hit) {
      state.replay = hit.res;
      state.replayAt = hit.at;
    }
    renderBaseline();
    loadReplay(period, false);
  }

  function setBaselineMetric(metric) {
    if (!metric || metric === state.baselineMetric) return;
    state.baselineMetric = metric;
    renderBaseline();
  }

  // ---------- 事件回放：结论 + 时间轴 + 指标条 + 可点事件 ----------

  function baselineVerdictHtml(r) {
    var sum = r.summary || {};
    var lead = sum.lead;
    var html = '<div class="bas-verdict">';
    html += '<span class="bv-label">' + esc(lead ? lead.label : '结论') + '</span>';
    html += '<b class="bv-val">' + esc(lead ? lead.value : '—') + '</b>';
    if (lead && (lead.at || lead.sub)) {
      html += '<span class="bv-sub">' +
        esc(lead.at ? '出现在 ' + lead.at : '') +
        (lead.sub ? (lead.at ? ' · ' : '') + esc(lead.sub) : '') + '</span>';
    }
    html += '<p class="bv-head">' + esc(sum.headline || '') + '</p>';
    html += '</div>';
    return html;
  }

  function baselineEventTypes(evs) {
    var counts = {};
    evs.forEach(function (ev) {
      var tl = ev.type_label || ev.type || '事件';
      counts[tl] = (counts[tl] || 0) + 1;
    });
    var keys = Object.keys(counts).sort(function (a, b) {
      return counts[b] - counts[a] || (a < b ? -1 : 1);
    });
    var top = keys.slice(0, 3).map(function (k) { return k + ' ' + counts[k]; });
    if (keys.length > 3) top.push('等 ' + keys.length + ' 类');
    return top.join(' · ');
  }

  function baselineTimelineHtml(r) {
    var pts = r.timeline || [];
    if (!pts.length) return '';
    var start = Number(r.start), end = Number(r.end);
    var span = Math.max(1, end - start);
    var vals = pts.map(function (p) { return p.cpu; });
    var nums = [];
    vals.forEach(function (v) { if (v != null && !isNaN(v)) nums.push(Number(v)); });
    if (!nums.length) return '';

    // 区间峰值（分钟内瞬时最大值）：结论里的读数就是它，曲线也必须看得见它
    var peak = null;
    pts.forEach(function (p) {
      if (p.cpu_max == null || isNaN(p.cpu_max)) return;
      var v = Number(p.cpu_max);
      if (!peak || v > peak.v) peak = { v: v, ts: Number(p.cpu_max_ts || p.ts) };
    });
    var topVal = nums.slice().sort(function (a, b) { return b - a; })[0];
    if (peak && peak.v > topVal) topVal = peak.v;
    var scaleMax = Math.max(10, Math.ceil(topVal / 10) * 10);

    var W = 600, TOP = 8, BOT = 92;
    // 横轴按真实时间落点，不按等分索引：采样点间隔不均时也不会画歪
    function xOf(ts) { return Math.max(0, Math.min(W, ((Number(ts) - start) / span) * W)); }
    function yOf(v) { return BOT - (Math.max(0, Math.min(scaleMax, Number(v))) / scaleMax) * (BOT - TOP); }
    function yPct(v) { return yOf(v) / BOT * 100; }

    // 曲线上任意时刻的高度（线性插值）：事件打点要正好落在曲线上
    function curveAt(ts) {
      var t = Number(ts);
      var prev = null;
      for (var i = 0; i < pts.length; i++) {
        var p = pts[i];
        if (p.cpu == null || isNaN(p.cpu)) { prev = null; continue; }
        var pt = Number(p.ts);
        if (t <= pt) {
          if (!prev) return Number(p.cpu);
          var k = (pt - prev.ts) === 0 ? 0 : (t - prev.ts) / (pt - prev.ts);
          return prev.v + (Number(p.cpu) - prev.v) * k;
        }
        prev = { ts: pt, v: Number(p.cpu) };
      }
      return prev ? prev.v : null;
    }

    var segs = chartSegments(vals, pts.length, function (v, i) {
      return [xOf(pts[i].ts), yOf(v)];
    });
    // 与全站折线图同一范式：2px 实线 + 线下方自上而下渐隐的面积（.22 → 0）
    var areas = segs.map(function (seg) {
      return '<path class="btl-area" d="' + segAreaD(seg, BOT) + '" fill="url(#btl-grad)"></path>';
    }).join('');
    var paths = segs.map(function (seg) {
      return '<path class="btl-line" d="' + segPathD(seg) + '"></path>';
    }).join('');

    // 峰值标记：结论说「峰值多少」，曲线上就得标得出来；常显标签靠近边缘时向内避让
    var peakMark = '';
    var peakTxt = '';
    if (peak) {
      var ppos = Math.max(1.4, Math.min(98.6, ((peak.ts - start) / span) * 100));
      var py = yPct(peak.v);
      var cvy = curveAt(peak.ts);
      var cy = cvy == null ? py : yPct(cvy);
      if (py < cy - 0.5) {
        peakMark += '<span class="btl-peakline" style="left:' + ppos.toFixed(2) + '%;top:' +
          py.toFixed(2) + '%;height:' + (cy - py).toFixed(2) + '%"></span>';
      }
      var pkTitle = 'CPU 峰值 ' + fmtPct0(peak.v) + ' · ' + basHm(peak.ts);
      peakMark += '<span class="btl-peak" style="left:' + ppos.toFixed(2) + '%;top:' + py.toFixed(2) +
        '%" title="' + esc(pkTitle) + '"><i></i></span>';
      var pkEdge = ppos < 20 ? ' is-left' : (ppos > 80 ? ' is-right' : '');
      var pkBelow = py < 24 ? ' is-below' : '';
      peakMark += '<span class="btl-peaklabel' + pkEdge + pkBelow + '" style="left:' + ppos.toFixed(2) +
        '%;top:' + py.toFixed(2) + '%">峰值 ' + esc(fmtPct0(peak.v)) + ' · ' + esc(basHm(peak.ts)) + '</span>';
      peakTxt = ' · 峰值 ' + fmtPct0(peak.v);
    }

    var events = r.events || [];
    var marks = events.map(function (ev, idx) {
      var ts = Number(ev.created_at || 0);
      var pos = Math.max(0, Math.min(100, ((ts - start) / span) * 100));
      var m = ev.metrics || {};
      var bits = [];
      if (m.cpu != null) bits.push('CPU ' + fmtPct1(m.cpu));
      if (m.temp != null) bits.push('温度 ' + fmtTemp(m.temp));
      if (m.net != null) bits.push('流量 ' + fmtBytes(m.net));
      var tip = '<span class="btl-tip-t">' + esc(ev.title || ev.type_label || '事件') + '</span>' +
        '<span class="btl-tip-m">' + esc(basHm(ts) + (bits.length ? ' · ' + bits.join(' · ') : '')) + '</span>';
      var edge = pos < 14 ? ' is-left' : (pos > 86 ? ' is-right' : '');
      var cv = curveAt(ts);
      var dotTop = cv == null ? yPct(scaleMax) : yPct(cv);
      // 圆点在曲线下半区时气泡往上弹，避免被图表底边裁掉
      var tipSide = dotTop < 50 ? 'is-below' : 'is-above';
      return '<button type="button" class="bas-tl-mark ' + baselineEventClass(ev.type) + edge +
        '" style="left:' + pos.toFixed(2) + '%;top:' + dotTop.toFixed(2) + '%" data-baseline-ev="' + idx + '"' +
        ' aria-label="' + esc((ev.title || '事件') + ' ' + basHm(ts) + '，定位到事件行') + '">' +
        '<span class="btl-dot"></span>' +
        '<span class="btl-tip ' + tipSide + '">' + tip + '</span></button>';
    }).join('');

    return '<div class="bas-tl">' +
      '<div class="btl-head"><span class="btl-label">CPU 负载曲线</span>' +
      '<span class="btl-meta">' + esc(r.label || '') + ' · ' + pts.length + ' 个采样点' + peakTxt + '</span></div>' +
      '<div class="btl-plot">' +
      '<div class="btl-y"><span style="top:' + (TOP / BOT * 100).toFixed(2) + '%">' + fmtPct0(scaleMax) + '</span>' +
      '<span style="top:50%">' + fmtPct0(scaleMax / 2) + '</span>' +
      '<span style="top:100%">0</span></div>' +
      '<div class="btl-canvas">' +
      '<svg viewBox="0 0 ' + W + ' ' + BOT + '" preserveAspectRatio="none" role="img" aria-label="CPU 负载曲线与事件标记">' +
      '<defs><linearGradient id="btl-grad" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" style="stop-color:var(--cpu);stop-opacity:.22"/>' +
      '<stop offset="1" style="stop-color:var(--cpu);stop-opacity:0"/></linearGradient></defs>' +
      '<line class="btl-grid" x1="0" y1="' + TOP + '" x2="' + W + '" y2="' + TOP + '"></line>' +
      '<line class="btl-grid" x1="0" y1="' + ((TOP + BOT) / 2).toFixed(1) + '" x2="' + W + '" y2="' + ((TOP + BOT) / 2).toFixed(1) + '"></line>' +
      '<line class="btl-grid" x1="0" y1="' + BOT + '" x2="' + W + '" y2="' + BOT + '"></line>' +
      areas + paths + '</svg>' +
      '<div class="btl-marks">' + peakMark + marks + '</div>' +
      '</div></div>' +
      '<div class="btl-x"><span>' + esc(basHm(start)) + '</span><span>' + esc(basHm(start + span / 2)) + '</span>' +
      '<span>' + esc(basHm(end)) + '</span></div>' +
      '<div class="btl-hint">曲线为每分钟平均，标记为区间瞬时峰值</div>' +
      '</div>';
  }

  function baselineMetricStrip(stats) {
    if (!stats || !stats.available) {
      return '<div class="bas-empty">' + esc((stats && stats.reason) || '这段时间还没有历史采样') + '</div>';
    }
    // 主读数统一墨色；分类色只作 6px 小圆点索引（CPU 蓝 / 内存紫 / 温度青 / 网络绿 / 磁盘橙）
    var items = [
      { name: 'CPU 平均', val: fmtPct1(stats.cpu_avg),
        sub: stats.cpu_max != null
          ? '最高 ' + fmtPct1(stats.cpu_max) + (stats.cpu_max_ts ? ' · ' + basHm(stats.cpu_max_ts) : '')
          : '', color: 'var(--cpu)' },
      { name: '内存平均', val: fmtPct1(stats.mem_avg),
        sub: stats.mem_max != null ? '最高 ' + fmtPct1(stats.mem_max) : '', color: 'var(--mem)' },
      { name: 'CPU 温度最高', val: fmtTemp(stats.temp_cpu_max),
        sub: stats.temp_cpu_max_ts ? basHm(stats.temp_cpu_max_ts) : '', color: 'var(--temp)' },
      { name: '网络总量', val: '↓ ' + fmtBytes(stats.net_rx_bytes || 0),
        sub: '↑ ' + fmtBytes(stats.net_tx_bytes || 0), color: 'var(--net)' },
      { name: '磁盘总量', val: '读 ' + fmtBytes(stats.disk_read_bytes || 0),
        sub: '写 ' + fmtBytes(stats.disk_write_bytes || 0), color: 'var(--disk)' }
    ];
    return '<div class="bas-strip">' + items.map(function (it) {
      return '<div class="bs-item" style="--bs-c:' + it.color + '">' +
        '<span class="bsi-name"><i class="bsi-dot" aria-hidden="true"></i>' + esc(it.name) + '</span>' +
        '<b class="bsi-val">' + esc(it.val) + '</b>' +
        (it.sub ? '<span class="bsi-sub">' + esc(it.sub) + '</span>' : '') + '</div>';
    }).join('') + '</div>';
  }

  function baselineEventTime(ts, span) {
    if (ts == null) return '';
    if (span > 86400) {
      var d = new Date(Number(ts) * 1000);
      return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + basHm(ts);
    }
    return basHm(ts);
  }

  function baselineEventRowHtml(ev, idx, span) {
    var type = String(ev.type || '');
    var title = ev.title || ev.type_label || '事件';
    var attrs = '';
    var tag = 'div';
    if (type.indexOf('alert_') === 0 && ev.source_id != null && ev.source_id !== '') {
      attrs = ' data-entity="' + esc(ent('alert', ev.source_id)) + '"';
      tag = 'button';
    } else if (type.indexOf('array_') === 0) {
      attrs = ' data-answer-go="storage" data-answer-anchor="storagePools"';
      tag = 'button';
    } else if (type.indexOf('docker_') === 0) {
      attrs = ' data-answer-go="containers" data-answer-tab="containers"';
      tag = 'button';
    }
    var m = ev.metrics || {};
    var bits = [];
    if (m.cpu != null) bits.push('CPU ' + fmtPct1(m.cpu));
    if (m.temp != null) bits.push('温度 ' + fmtTemp(m.temp));
    if (m.net != null) bits.push('流量 ' + fmtBytes(m.net));
    var meta = [];
    if (ev.type_label) meta.push(ev.type_label);
    if (bits.length) meta.push('事发时 ' + bits.join(' · '));
    var open = tag === 'button' ? ' type="button"' : '';
    return '<' + tag + open + ' class="bas-ev ' + baselineEventClass(type) + '" data-baseline-evrow="' + idx + '"' + attrs + '>' +
      '<span class="bev-dot"></span>' +
      '<span class="bev-main"><span class="bev-title">' + esc(title) + '</span>' +
      '<span class="bev-meta">' + esc(meta.join(' · ')) + '</span></span>' +
      '<span class="bev-time">' + esc(baselineEventTime(ev.created_at, span)) + '</span>' +
      '</' + tag + '>';
  }

  function baselineReplayHtml() {
    var r = state.replay;
    if (state.replayError && !r) {
      return '<div class="data-err"><span>读取失败：' + esc(state.replayError) + '</span>' +
        '<button type="button" class="sbtn" data-replay-retry="1">重新读取</button></div>';
    }
    if (!r) return '<div class="gh-empty">正在加载历史回放…</div>';
    var span = Math.max(1, Number(r.end) - Number(r.start));
    var evs = r.events || [];
    var hasData = !!(r.stats && r.stats.available) || !!(r.timeline && r.timeline.length) || evs.length > 0;
    // 这段时间什么都没有时只给一个空态，不再叠一个「结论 —」和重复的说明
    if (!hasData) {
      return '<div class="bas-empty">这段时间还没有历史采样与事件记录；机器再运行一段时间后，' +
        '这里会显示当时的负载曲线与发生过的系统事件。</div>';
    }
    var html = baselineVerdictHtml(r);
    html += baselineTimelineHtml(r);
    html += '<div class="bas-sec-head"><b>这段时间的汇总</b><span>整段平均 · 最高 · 总量</span></div>';
    html += baselineMetricStrip(r.stats || {});
    var totalEv = Number(r.event_count != null ? r.event_count : evs.length);
    if (!evs.length && totalEv <= 0) {
      html += '<div class="bas-empty">这段时间没有记录到告警、重启或其他系统事件。</div>';
      return html;
    }
    html += '<div class="bas-sec-head"><b>事件记录</b><span>共 ' + totalEv + ' 条' +
      (evs.length ? ' · ' + esc(baselineEventTypes(evs)) : '') + '</span></div>';
    if (!evs.length) {
      html += '<div class="bas-empty">这段时间没有记录到系统事件。</div>';
    } else {
      // 默认只列最近 5 条；可展开全部（容器限高滚动），点时间轴标记也会自动展开并定位
      var showAll = !!state.replayShowAll && evs.length > 5;
      var shown = showAll ? evs.slice().reverse() : evs.slice(-5).reverse();
      html += '<div class="bas-events' + (showAll ? ' is-all' : '') + '">' + shown.map(function (ev, i) {
        var idx = evs.length - 1 - i;
        return baselineEventRowHtml(ev, idx, span);
      }).join('') + '</div>';
      if (evs.length > 5) {
        html += '<p class="bas-note">' +
          (showAll
            ? '共 ' + evs.length + ' 条，当前显示全部；点事件行可跳到对应对象。'
            : '显示最近 5 条，共 ' + evs.length + ' 条；点事件行可跳到对应对象。') +
          ' <button type="button" class="bas-more" data-baseline-showall="1" aria-expanded="' +
          (showAll ? 'true' : 'false') + '">' +
          (showAll ? '收起，只看最近 5 条' : '展开全部 ' + evs.length + ' 条') + '</button></p>';
      }
    }
    return html;
  }

  // ---------- 时段画像：常态分布 + 当前时段对比 ----------

  function baselineHoursChart(p, metric) {
    var hourly = p.hourly || [];
    var key = metric.key;
    var cmp = p.compare || {};
    var cmpM = cmp.metrics ? (cmp.metrics[key] || {}) : {};
    var cur = cmpM.current != null && !isNaN(cmpM.current) ? Number(cmpM.current) : null;
    // 位置判定由后端按展示精度与样本量给出：样本不足不判异常，0.9% 与 0.9% 不会标成超出
    var abnormal = cmp.enough_samples !== false && Number(cmpM.samples || 0) >= 3 &&
      cmpM.position === 'above';
    var maxV = 0;
    hourly.forEach(function (h) {
      var st = h[key];
      if (st && st.p75 != null && Number(st.p75) > maxV) maxV = Number(st.p75);
      if (st && st.med != null && Number(st.med) > maxV) maxV = Number(st.med);
    });
    if (cur != null && cur > maxV) maxV = cur;
    var scaleMax = metric.unit === 'pct'
      ? Math.max(10, Math.ceil(maxV / 10) * 10)
      : Math.max(1, Math.ceil(maxV * 1.15));
    var nowHour = (cmp.hour != null) ? Number(cmp.hour) : null;
    var cols = hourly.map(function (h) {
      var st = h[key];
      var med = st ? st.med : null;
      var p25 = st ? st.p25 : null;
      var p75 = st ? st.p75 : null;
      var bottom = p25 != null ? (Math.max(0, Math.min(scaleMax, p25)) / scaleMax) * 100 : 0;
      var top = p75 != null ? (Math.max(0, Math.min(scaleMax, p75)) / scaleMax) * 100 : 0;
      var bandH = Math.max(0, top - bottom);
      var barH = med != null ? (Math.max(0, Math.min(scaleMax, med)) / scaleMax) * 100 : 0;
      var isNow = nowHour != null && Number(h.hour) === nowHour;
      var curY = cur != null ? (Math.max(0, Math.min(scaleMax, cur)) / scaleMax) * 100 : null;
      var over = '';
      if (isNow && curY != null && abnormal) {
        // 确实超出平时波动上沿：把「超出多少」直接画在柱子上
        over = '<span class="bas-hover" style="bottom:' + top.toFixed(1) +
          '%;height:' + Math.max(1.5, curY - top).toFixed(1) + '%"></span>';
      }
      var tipText = h.hour + ' 时 · 日常约 ' + basMetricFmt(metric, med) +
        (p25 != null && p75 != null
          ? ' · 日常波动 ' + basMetricFmt(metric, p25) + '–' + basMetricFmt(metric, p75) : '') +
        ' · 样本 ' + Number(h.samples || 0) + ' 天' +
        (isNow && cur != null ? ' · 当前 ' + basMetricFmt(metric, cur) : '');
      var anchorY = isNow && curY != null ? Math.max(barH, curY) : barH;
      return '<button type="button" class="bas-hcol' + (isNow ? ' is-now' : '') +
        (isNow && abnormal ? ' is-abnormal' : '') + '" data-bas-tip="' + esc(tipText) +
        '" data-bas-y="' + Math.max(0, Math.min(100, anchorY)).toFixed(1) + '"' +
        (isNow ? ' aria-current="time"' : '') + ' aria-label="' + esc(tipText) + '">' +
        (p25 != null ? '<span class="bas-hband" style="bottom:' + bottom.toFixed(1) +
          '%;height:' + bandH.toFixed(1) + '%"></span>' : '') +
        '<span class="bas-hbar"><i style="height:' + barH.toFixed(1) + '%"></i></span>' +
        over +
        '</button>';
    }).join('');
    var nowTag = nowHour != null && cur != null
      ? '<span class="bas-nowtag' + (abnormal ? ' is-abnormal' : '') +
        '" style="left:' + Math.max(9, Math.min(91, (nowHour + 0.5) / 24 * 100)).toFixed(2) +
        '%">当前 ' + esc(basMetricFmt(metric, cur)) + '</span>'
      : '';
    return '<div class="bas-hourswrap">' + nowTag +
      '<div class="bas-hplot"><div class="bas-hy">' +
      '<span style="top:0">' + esc(basMetricFmt(metric, scaleMax)) + '</span>' +
      '<span style="top:50%">' + esc(basMetricFmt(metric, scaleMax / 2)) + '</span>' +
      '<span style="top:100%">' + esc(basMetricFmt(metric, 0)) + '</span></div>' +
      '<div class="bas-hcols"><div class="bas-hgrid" aria-hidden="true"><i></i><i></i><i></i></div>' +
      '<div class="bas-hours" role="group" aria-label="每小时规律（0–23 点）">' + cols +
      '</div></div></div>' +
      '<div class="bas-hx"><span>0 时</span><span>6 时</span><span>12 时</span><span>18 时</span><span>23 时</span></div>' +
      '<div class="bas-tip" role="tooltip"></div></div>';
  }

  function baselineWeekChart(p, metric) {
    var week = p.weekday || [];
    var key = metric.key;
    // 纵轴只按中位数取值域：平时波动范围只进气泡，不再参与量程，
    // 否则某天波动特别宽会把曲线压成一条直线。
    var minV = null, maxV = null;
    week.forEach(function (w) {
      var st = w[key];
      if (!st || st.med == null) return;
      var v = Number(st.med);
      if (minV == null || v < minV) minV = v;
      if (maxV == null || v > maxV) maxV = v;
    });
    if (minV == null) {
      week.forEach(function (w) {
        var st = w[key];
        if (!st || st.p25 == null || st.p75 == null) return;
        var lo = Number(st.p25), hi = Number(st.p75);
        if (minV == null || lo < minV) minV = lo;
        if (maxV == null || hi > maxV) maxV = hi;
      });
    }
    if (minV == null) return '';
    // 折线图按数据范围自适应量程：平时波动很窄时，从 0 起算会把差异压成一条直线。
    // 但也要有下限：1~2 个百分点的差异不该被放大成巨浪，所以百分比指标至少给 10 个点的量程。
    var span = Math.max(1e-6, maxV - minV);
    var floor = metric.unit === 'pct' ? 10 : Math.max(1, Math.abs(maxV) * 0.35);
    var range = Math.max(span * 1.28, floor);
    var mid = (minV + maxV) / 2;
    var scaleMin = Math.max(0, mid - range / 2);
    var scaleMax = scaleMin + range;
    var W = 600, TOP = 10, BOT = 92;
    var n = Math.max(1, week.length - 1);
    function xOf(i) { return (i / n) * W; }
    function yOf(v) {
      var t = (Number(v) - scaleMin) / Math.max(1e-6, scaleMax - scaleMin);
      return BOT - (Math.max(0, Math.min(1, t)) * (BOT - TOP));
    }

    // 波动范围不再单独画成一块阴影（那是另一套语言），折线图统一用：
    // 2px 实线 + 线下方自上而下渐隐的面积 + 数据点圆点；波动范围放在气泡里。
    var vals = week.map(function (w) {
      var st = w[key];
      return st ? st.med : null;
    });
    var lineSegs = chartSegments(vals, week.length, function (v, i) {
      return [xOf(i), yOf(v)];
    });
    var gid = 'bas-wgrad-' + metric.key;
    var areas = lineSegs.map(function (seg) {
      return '<path class="bas-warea" d="' + segAreaD(seg, BOT) + '" fill="url(#' + gid + ')"></path>';
    }).join('');
    var lines = lineSegs.map(function (seg) {
      return '<path class="bas-wline" d="' + segPathD(seg) + '"></path>';
    }).join('');

    // 圆点用 HTML 叠层画（SVG 非等比拉伸会把圆压成椭圆）
    var dots = week.map(function (w, i) {
      var st = w[key];
      if (!st || st.med == null) return '';
      var days = w.days != null ? Number(w.days || 0) : Number(w.samples || 0);
      var tip = (w.label || '') + ' · 日常约 ' + basMetricFmt(metric, st.med) +
        (st.p25 != null ? ' · 日常波动 ' + basMetricFmt(metric, st.p25) +
          '–' + basMetricFmt(metric, st.p75) : '') +
        ' · 样本 ' + days + ' 天';
      return '<button type="button" class="bas-wdot" data-bas-tip="' + esc(tip) +
        '" aria-label="' + esc(tip) + '" style="left:' + (xOf(i) / W * 100).toFixed(2) +
        '%;top:' + (yOf(st.med) / BOT * 100).toFixed(2) + '%"><i></i></button>';
    }).join('');

    var todayIdx = (new Date().getDay() + 6) % 7;
    var todayTag = todayIdx < week.length
      ? '<span class="bas-wtoday" style="left:' + (xOf(todayIdx) / W * 100).toFixed(2) +
        '%">今天</span>'
      : '';
    // 星期与中位值按数据点绝对定位，首尾贴边对齐（用 flex 均分会和曲线错位）
    var labels = week.map(function (w, i) {
      var st = w[key];
      var val = st && st.med != null ? basMetricFmt(metric, st.med) : '—';
      var edge = i === 0 ? ' is-first' : (i === week.length - 1 ? ' is-last' : '');
      var left = i === 0 ? '0' : (i === week.length - 1 ? '100%' : (xOf(i) / W * 100).toFixed(2) + '%');
      return '<span class="bas-wlab' + edge + '" style="left:' + left + '">' +
        '<b>' + esc(w.label || '') + '</b><em>' + esc(val) + '</em></span>';
    }).join('');
    return '<div class="bas-weekwrap">' + todayTag +
      '<div class="bas-wplot">' +
      '<div class="bas-wy"><span style="top:' + (TOP / BOT * 100).toFixed(2) + '%">' +
      esc(basMetricFmt(metric, scaleMax)) + '</span>' +
      '<span style="top:50%">' + esc(basMetricFmt(metric, (scaleMax + scaleMin) / 2)) + '</span>' +
      '<span style="top:100%">' + esc(basMetricFmt(metric, scaleMin)) + '</span></div>' +
      '<div class="bas-wsvg"><svg viewBox="0 0 ' + W + ' ' + BOT + '" preserveAspectRatio="none" ' +
      'role="img" aria-label="周一至周日日常水平与波动范围">' +
      '<defs><linearGradient id="' + gid + '" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" style="stop-color:' + metric.color + ';stop-opacity:.22"/>' +
      '<stop offset="1" style="stop-color:' + metric.color + ';stop-opacity:0"/></linearGradient></defs>' +
      areas + lines +
      '</svg><div class="bas-wdots">' + dots + '</div></div></div>' +
      '<div class="bas-wx">' + labels + '</div><div class="bas-tip" role="tooltip"></div></div>';
  }

  function baselineNowCard(p, cmp, metric) {
    if (!cmp || !cmp.metrics) {
      return '<div class="bas-empty">历史记录不足，暂无法与日常规律对比。</div>';
    }
    var m = cmp.metrics[metric.key] || {};
    var enough = cmp.enough_samples !== false && Number(m.samples || 0) >= 3;
    var pos = enough ? m.position : null;
    var abnormal = pos === 'above';
    var curTxt = basMetricFmt(metric, m.current);
    var baseTxt = basMetricFmt(metric, m.baseline);
    var say;
    if (!enough || !pos) {
      say = '当前 ' + curTxt + '，同期日常约 ' + baseTxt + '；样本不足，暂不判定。';
    } else if (pos === 'above') {
      say = '当前 ' + curTxt + '，同期日常约 ' + baseTxt + '，高于日常波动范围。';
    } else if (pos === 'below') {
      say = '当前 ' + curTxt + '，同期日常约 ' + baseTxt + '，低于日常波动范围。';
    } else {
      say = '当前 ' + curTxt + '，同期日常约 ' + baseTxt + '，处于日常波动范围内。';
    }
    var scope = cmp.baseline_scope === 'same_daytype'
      ? (cmp.daytype_label || '') + '同时段'
      : '同时段';
    var deltaTxt = '—';
    if (m.delta_pct != null && !isNaN(m.delta_pct)) {
      var d = Number(m.delta_pct);
      deltaTxt = Math.abs(d) < 0.05 ? '基本持平'
        : (d >= 0 ? '+' : '') + trimZeros(d.toFixed(1)) + '%';
    }
    return '<div class="bn-head"><b>当前 · ' + Number(cmp.hour) + ' 时</b></div>' +
      '<b class="bn-val"><i class="bn-dot" aria-hidden="true"></i>' + esc(curTxt) + '</b>' +
      '<p class="bn-say' + (abnormal ? ' is-abnormal' : '') + '">' + esc(say) + '</p>' +
      '<details class="bn-detail"><summary>细节</summary>' +
      '<div class="bn-rows">' +
      '<span class="bn-row"><em>同期日常</em><b>' + esc(baseTxt) + '</b></span>' +
      '<span class="bn-row"><em>日常波动范围</em><b>' + esc(m.p25 != null
        ? basMetricFmt(metric, m.p25) + ' – ' + basMetricFmt(metric, m.p75) : '—') + '</b></span>' +
      '<span class="bn-row"><em>昨日同期</em><b>' + esc(basMetricFmt(metric, m.yesterday)) + '</b></span>' +
      '<span class="bn-row"><em>较日常</em><b>' + esc(deltaTxt) + '</b></span>' +
      '<span class="bn-row"><em>对比样本</em><b>' +
        esc(scope + ' · ' + Number(cmp.baseline_days || 0) + ' 天') + '</b></span>' +
      '</div></details>';
  }

  function baselineProfileHtml() {
    var p = state.profile;
    if (state.profileError && !p) {
      return '<div class="data-err"><span>读取失败：' + esc(state.profileError) + '</span>' +
        '<button type="button" class="sbtn" data-profile-retry="1">重新读取</button></div>';
    }
    if (!p) return '<div class="gh-empty">正在加载时段规律…</div>';
    var html = '';
    if (state.profileError) {
      html += '<div class="data-err"><span>更新失败：' + esc(state.profileError) + '</span>' +
        '<button type="button" class="sbtn" data-profile-retry="1">重试</button></div>';
    }
    if (!p.enough) {
      html += '<div class="bas-empty">历史数据还在积累（已覆盖约 ' + Number(p.coverage_hours || 0) +
        ' 小时；至少覆盖 24 小时才能得出时段规律）。' + (p.reason ? ' ' + esc(p.reason) : '') + '</div>';
    }
    var metricKey = state.baselineMetric || 'cpu';
    var metric = BASELINE_METRICS[0];
    BASELINE_METRICS.forEach(function (m) { if (m.key === metricKey) metric = m; });
    var hasHourly = (p.hourly || []).some(function (h) { return h[metric.key] && h[metric.key].med != null; });
    var colorVar = ' style="--bas-c:' + metric.color + '"';
    html += '<div class="bas-pgrid">';
    html += '<div class="bas-chartcard"' + colorVar + '><div class="bas-sec-head"><b>每小时规律（0–23 点）</b>' +
      '<span>柱体为日常水平 · 浅色为波动范围 · 点击查看数值</span></div>' +
      (hasHourly ? baselineHoursChart(p, metric)
        : '<div class="bas-empty">还没有按小时聚合的历史数据。</div>') + '</div>';
    html += '<aside class="bas-nowcard"' + colorVar + '>' + baselineNowCard(p, p.compare, metric) + '</aside>';
    html += '</div>';
    var hasWeek = (p.weekday || []).some(function (w) { return w[metric.key] && w[metric.key].med != null; });
    var weekReady = p.weekday_ready === true;
    var daysNeed = Number(p.days_needed || 0);
    if (!daysNeed && p.coverage_days != null) {
      daysNeed = Math.max(0, 7 - Number(p.coverage_days || 0));
    }
    html += '<div class="bas-chartcard"' + colorVar + '><div class="bas-sec-head"><b>每周规律（周一到周日）</b>' +
      '<span>按星期查看日常水平 · 点击圆点查看波动范围</span></div>' +
      (!weekReady
        ? '<div class="bas-empty">历史数据覆盖不足，再积累 ' + Math.max(1, daysNeed) +
          ' 天可生成每周规律。</div>'
        : (hasWeek ? baselineWeekChart(p, metric)
          : '<div class="bas-empty">还没有覆盖完整星期的历史数据。</div>')) + '</div>';
    return html;
  }

