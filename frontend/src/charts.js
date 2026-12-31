  // ---------- 存储显示模式（简约 / 专业） ----------

  var heroDirty = {};
  var microDirty = false;

  function syncStorageModeControls(immediate) {
    [byId('storageModeSeg'), byId('setStorageMode')].forEach(function (seg) {
      if (!seg) return;
      $$('.seg, .rseg-btn', seg).forEach(function (b) {
        var on = b.dataset.smode === state.storageMode;
        b.classList.toggle('on', on);
        if (b.classList.contains('rseg-btn')) b.setAttribute('aria-checked', on ? 'true' : 'false');
      });
    });
    Object.keys(storageModeLenses).forEach(function (id) {
      var seg = byId(id), lens = storageModeLenses[id];
      if (!seg || !lens) return;
      var active = $('.seg.on', seg);
      if (active) lens.set(active, !immediate);
    });
  }

  function storageModeHintText(mode) {
    return mode === 'simple' ? '简约：容量、温度与风险' : '专业：容量趋势 · SMART · 成员明细';
  }

  function setStorageMode(mode, persist) {
    mode = mode === 'simple' ? 'simple' : 'pro';
    var changed = state.storageMode !== mode;
    state.storageMode = mode;
    root.dataset.storageMode = mode;
    var modeSeg = byId('storageModeSeg');
    if (modeSeg) {
      modeSeg.title = storageModeHintText(mode);
      modeSeg.setAttribute('aria-label', '存储显示模式 · ' + storageModeHintText(mode));
    }
    syncStorageModeControls(false);
    if (persist !== false) {
      try { localStorage.setItem('maibo-storage-mode', mode); } catch (e) {}
    }
    if (changed && state.snapshot && !state.snapshot.loading) {
      renderStorage(snapCtx(state.snapshot));
      if (drawerOpen && lastDrawerData && lastDrawerData.kind === 'disk') renderDrawer(lastDrawerData);
      showFlash(mode === 'simple' ? '存储页已切到简约模式' : '存储页已切到专业模式');
    }
  }

  function initStorageMode() {
    var saved = null;
    try { saved = localStorage.getItem('maibo-storage-mode'); } catch (e) {}
    state.storageMode = saved === 'simple' ? 'simple' : 'pro';
    root.dataset.storageMode = state.storageMode;
    var modeSeg = byId('storageModeSeg');
    if (modeSeg) {
      modeSeg.title = storageModeHintText(state.storageMode);
      modeSeg.setAttribute('aria-label', '存储显示模式 · ' + storageModeHintText(state.storageMode));
    }
    syncStorageModeControls(true);
  }

  // ---------- 共享参数气泡 ----------

  var popEl = null, popTitleEl = null, popBodyEl = null;
  var popTrigger = null;
  var popPinned = false;
  var popHideTimer = null;
  var activeMemCat = null;
  var activePoolSeg = null;

  var POP_SELECTOR = '.infoi[data-info], .corecell, [data-memcat], [data-poolseg]';

  function infoRowsHtml(item) {
    return '<p class="ip-def">' + esc(item.what) + '</p>' +
      '<div class="ip-row"><em>参考意义</em><span>' + esc(item.why) + '</span></div>' +
      '<div class="ip-row"><em>判读方式</em><span>' + esc(item.how) + '</span></div>';
  }

  function setPopTriggerExpanded(t, on) {
    if (!t || !t.setAttribute) return;
    if ((t.hasAttribute && (t.hasAttribute('data-info') || t.hasAttribute('data-memcat') ||
        t.hasAttribute('data-poolseg'))) || (t.classList && t.classList.contains('corecell'))) {
      t.setAttribute('aria-expanded', on ? 'true' : 'false');
      if (!t.hasAttribute('aria-describedby')) t.setAttribute('aria-describedby', 'infoPop');
    }
  }

  function memContentFor(t) {
    var cat = t.dataset.memcat;
    var item = INFO['mem_type_' + cat];
    if (!item) return null;
    var val = t.dataset.memval || '—';
    var pct = t.dataset.mempct || '—';
    var label = t.dataset.memlabel || '';
    return {
      kind: 'mem',
      title: item.title,
      html: '<div class="ip-core"><b>' + esc(val) + '</b><span>' + esc(label + ' · ' + pct) + '</span></div>' +
        infoRowsHtml(item)
    };
  }

  function highlightMemCat(cat) {
    activeMemCat = cat || null;
    var stack = byId('memStack');
    if (stack) stack.classList.toggle('hovering', !!activeMemCat);
    $$('#memStack [data-memcat], #memLegend [data-memcat], #nowGrid [data-memcat]').forEach(function (el) {
      el.classList.toggle('hot', !!activeMemCat && el.dataset.memcat === activeMemCat);
    });
  }

  function poolContentFor(t) {
    var d = t.dataset || {};
    var usedTxt = d.poolsegUsed || '—';
    var totalTxt = d.poolsegTotal || '—';
    var availTxt = d.poolsegAvail || '—';
    var pctTxt = d.poolsegPct || '—';
    var mountTxt = d.poolsegMount || '—';
    return {
      kind: 'tip',
      title: d.poolsegLabel || '存储空间',
      html: '<div class="ip-core"><b>' + esc(usedTxt) + '</b><span>已用 ' + esc(pctTxt) + ' · 共 ' + esc(totalTxt) + '</span></div>' +
        '<div class="ip-row"><em>可用</em><span>' + esc(availTxt) + '</span></div>' +
        '<div class="ip-row"><em>挂载点</em><span>' + esc(mountTxt) + '</span></div>' +
        '<p class="ip-def">点击下方列表行可定位到对应的存储空间卡片</p>'
    };
  }

  function highlightPoolSeg(key) {
    activePoolSeg = key || null;
    var bar = byId('diskCapBar');
    if (bar) {
      bar.classList.toggle('hovering', !!activePoolSeg);
      $$('.dcap-seg', bar).forEach(function (seg) {
        seg.classList.toggle('hot', !!activePoolSeg && seg.dataset.poolseg === activePoolSeg);
      });
    }
    var list = byId('diskCapList');
    if (list) {
      $$('.dcap-row', list).forEach(function (row) {
        row.classList.toggle('hot', !!activePoolSeg && row.dataset.jumpPool === activePoolSeg);
      });
    }
  }

  function popContentFor(t) {
    if (t.hasAttribute && t.hasAttribute('data-poolseg')) return poolContentFor(t);
    if (t.classList.contains('corecell')) {
      var id = t.dataset.coreId || t.dataset.core;
      var pct = t.dataset.pct;
      var val = (pct == null || pct === '') ? '—' : fmtPct1(Number(pct));
      var freq = t.dataset.freq ? fmtNum(Number(t.dataset.freq), 0) + ' MHz' : '—';
      var rawGov = t.dataset.gov || '';
      var govTxt = rawGov ? govLabel(rawGov) : '—';
      var govAttr = rawGov ? ' title="策略标识：' + esc(rawGov) + '"' : '';
      var extra = '';
      if (t.dataset.physicalCore) {
        var sibIds = (t.dataset.sib || '').split(',').filter(Boolean);
        var pcTxt = '物理核 ' + t.dataset.physicalCore +
          (sibIds.length > 1 ? ' · 线程 ' + sibIds.join(' / ') : '');
        extra += '<div><em>所属物理核</em><b>' + esc(pcTxt) + '</b></div>';
      }
      if (t.dataset.coreType) {
        extra += '<div><em>核心类型</em><b>' + esc(coreTypeLabel(t.dataset.coreType)) + '</b></div>';
      }
      return {
        kind: 'tip',
        title: '核 ' + id,
        html: '<div class="ip-core"><b>' + esc(val) + '</b><span>当前使用率</span></div>' +
          '<div class="ip-kv">' +
          '<div><em>频率</em><b>' + esc(freq) + '</b></div>' +
          '<div><em>调频策略</em><b' + govAttr + '>' + esc(govTxt) + '</b></div>' + extra +
          '</div>'
      };
    }
    if (t.dataset && t.dataset.memcat) return memContentFor(t);
    var key = t.dataset.info;
    var item = INFO[key];
    if (!item) return null;
    return {
      kind: 'info',
      title: item.title,
      html: infoRowsHtml(item)
    };
  }

  function positionPop(t) {
    if (!popEl || !t) return;
    var r = t.getBoundingClientRect();
    var vw = window.innerWidth, vh = window.innerHeight;
    var w = popEl.offsetWidth;
    var h = popEl.offsetHeight;
    var cx = r.left + r.width / 2;
    var left = clamp(cx - w / 2, 8, Math.max(8, vw - w - 8));
    var top = r.top - h - 10;
    var side = 'top';
    if (top < 8) {
      top = r.bottom + 10;
      side = 'bottom';
    }
    if (top + h > vh - 8) top = Math.max(8, vh - h - 8);
    popEl.dataset.side = side;
    popEl.style.left = left.toFixed(1) + 'px';
    popEl.style.top = top.toFixed(1) + 'px';
    popEl.style.setProperty('--ax', clamp(cx - left, 14, Math.max(14, w - 14)).toFixed(1) + 'px');
  }

  function openPopFor(t, pinned) {
    if (!popEl) {
      popEl = byId('infoPop');
      popTitleEl = byId('infoPopTitle');
      popBodyEl = byId('infoPopBody');
    }
    if (!popEl || !t) return;
    var content = popContentFor(t);
    if (!content) return;
    if (popHideTimer) { clearTimeout(popHideTimer); popHideTimer = null; }
    highlightMemCat((t.dataset && t.dataset.memcat) ? t.dataset.memcat : null);
    highlightPoolSeg((t.hasAttribute && t.hasAttribute('data-poolseg')) ? t.dataset.poolseg : null);
    var same = popTrigger === t && popEl.classList.contains('on');
    var wasOn = popEl.classList.contains('on');
    if (!same) {
      popTitleEl.textContent = content.title;
      popBodyEl.innerHTML = content.html;
      popEl.dataset.kind = content.kind;
      if (popBodyEl.scrollTop) popBodyEl.scrollTop = 0;
    }
    if (popTrigger && popTrigger !== t) setPopTriggerExpanded(popTrigger, false);
    popTrigger = t;
    if (pinned != null) popPinned = !!pinned;
    popEl.dataset.pinned = popPinned ? 'true' : 'false';
    setPopTriggerExpanded(t, true);
    if (!wasOn) {
      positionPop(t);
      popEl.classList.add('on');
      popEl.setAttribute('aria-hidden', 'false');
    } else {
      popEl.setAttribute('aria-hidden', 'false');
      positionPop(t);
    }
  }

  function closePop(force) {
    if (!popEl) return;
    if (popPinned && !force) return;
    if (force) popPinned = false;
    if (popHideTimer) { clearTimeout(popHideTimer); popHideTimer = null; }
    popEl.classList.remove('on');
    popEl.setAttribute('aria-hidden', 'true');
    popEl.dataset.pinned = 'false';
    if (popTrigger) setPopTriggerExpanded(popTrigger, false);
    popTrigger = null;
    highlightMemCat(null);
    highlightPoolSeg(null);
  }

  function schedulePopClose(t) {
    if (popPinned) return;
    if (popHideTimer) clearTimeout(popHideTimer);
    popHideTimer = setTimeout(function () {
      if (!popPinned && popTrigger === t) closePop(true);
    }, 120);
  }

  // 同物理核线程悬停联动：只做描边提示，不改变占用柱高度
  function highlightCoreSiblings(cell) {
    $$('.corecell.is-sib').forEach(function (el) { el.classList.remove('is-sib'); });
    if (!cell || !cell.classList || !cell.classList.contains('corecell')) return;
    var sibs = (cell.dataset.sib || '').split(',').filter(Boolean);
    if (!sibs.length) return;
    var host = cell.parentNode;
    if (!host) return;
    $$('.corecell', host).forEach(function (el) {
      if (el !== cell && sibs.indexOf(el.dataset.core) !== -1) el.classList.add('is-sib');
    });
  }

  function initInfoPopover() {
    $$('.infoi[data-info]').forEach(function (b) {
      if (!b.hasAttribute('aria-describedby')) b.setAttribute('aria-describedby', 'infoPop');
      if (!b.hasAttribute('aria-expanded')) b.setAttribute('aria-expanded', 'false');
    });
    document.addEventListener('mouseover', function (e) {
      var c = e.target && e.target.closest ? e.target.closest('.corecell') : null;
      if (c) highlightCoreSiblings(c);
      if (popPinned) return;
      var t = e.target && e.target.closest ? e.target.closest(POP_SELECTOR) : null;
      if (!t || popTrigger === t) return;
      openPopFor(t, false);
    });
    document.addEventListener('mouseout', function (e) {
      var c = e.target && e.target.closest ? e.target.closest('.corecell') : null;
      if (c && !(e.relatedTarget && c.contains(e.relatedTarget))) highlightCoreSiblings(null);
      if (popPinned) return;
      var t = e.target && e.target.closest ? e.target.closest(POP_SELECTOR) : null;
      if (!t) return;
      if (e.relatedTarget && t.contains(e.relatedTarget)) return;
      schedulePopClose(t);
    });
    document.addEventListener('focusin', function (e) {
      var t = e.target && e.target.closest ? e.target.closest(POP_SELECTOR) : null;
      if (t && t.classList.contains('corecell')) highlightCoreSiblings(t);
      if (!t || popPinned) return;
      openPopFor(t, false);
    });
    document.addEventListener('focusout', function (e) {
      var c = e.target && e.target.closest ? e.target.closest('.corecell') : null;
      if (c && !(e.relatedTarget && c.contains(e.relatedTarget))) highlightCoreSiblings(null);
      var t = e.target && e.target.closest ? e.target.closest(POP_SELECTOR) : null;
      if (!t || popPinned) return;
      schedulePopClose(t);
    });
    window.addEventListener('scroll', function (e) {
      if (popEl && e && e.target && (e.target === popEl || popEl.contains(e.target))) return;
      closePop(true);
    }, true);
    window.addEventListener('resize', function () { closePop(true); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && popEl && popEl.classList.contains('on')) closePop(true);
    });
  }

  // ---------- 历史数据访问 ----------

  function histValues(key) {
    var h = state.history;
    if (!h || h.range !== state.historyRange) return null;
    if (key.indexOf('sensor:') === 0) {
      var ss = h.sensor_series && h.sensor_series[key.slice(7)];
      return (ss && ss.values) ? ss.values : null;
    }
    if (!h.series) return null;
    var s = h.series[key];
    return (s && s.values) ? s.values : null;
  }
  function histStats(key) {
    var h = state.history;
    if (h && h.range === state.historyRange) {
      if (key.indexOf('sensor:') === 0) {
        var ss = h.sensor_series && h.sensor_series[key.slice(7)];
        if (ss && ss.stats) {
          return {
            avg: ss.stats.avg == null ? null : ss.stats.avg,
            max: ss.stats.max == null ? null : ss.stats.max,
            max_ts: ss.stats.max_ts == null ? null : ss.stats.max_ts,
            min: ss.stats.min == null ? null : ss.stats.min
          };
        }
        return { avg: null, max: null, max_ts: null, min: null };
      }
      if (h.series && h.series[key] && h.series[key].stats) {
        var st = h.series[key].stats;
        return {
          avg: st.avg == null ? null : st.avg,
          max: st.max == null ? null : st.max,
          max_ts: st.max_ts == null ? null : st.max_ts,
          min: st.min == null ? null : st.min
        };
      }
    }
    return { avg: null, max: null, max_ts: null, min: null };
  }
  function histTimes() {
    var h = state.history;
    if (!h || h.range !== state.historyRange) return null;
    return h.times || null;
  }
  function maxVals(list) {
    var m = 0;
    (list || []).forEach(function (arr) {
      if (!arr) return;
      arr.forEach(function (v) { if (v != null && !isNaN(v) && Number(v) > m) m = Number(v); });
    });
    return m;
  }

  // ---------- 微型柱状图 ----------

  var chartHistKey = { cpu: 'cpu', mem: 'mem', net: 'netRx', gpu: 'gpuUtil', npu: 'npuUtil' };

  var OV_TREND = {
    cpu: { label: '平均 CPU 使用率', sideTitle: 'CPU 占用最高', color: 'var(--cpu)' },
    mem: { label: '平均内存占用', sideTitle: '内存占用最高', color: 'var(--mem)' },
    net: { label: '平均网络吞吐', sideTitle: '各网卡当前速率', color: 'var(--net)' },
    disk: { label: '平均磁盘吞吐', sideTitle: '各磁盘当前吞吐', color: 'var(--disk)' },
    temp: { label: '平均 CPU 温度', sideTitle: '传感器当前温度', color: 'var(--temp)' },
    gpu: { label: '平均 GPU 使用率', sideTitle: 'GPU 当前状态', color: 'var(--gpu)' },
    npu: { label: '平均 NPU 使用率', sideTitle: 'NPU 当前状态', color: 'var(--npu)' }
  };
  var OV_RANGE_TXT = { '1h': '最近 1 小时', '24h': '最近 24 小时', '7d': '最近 7 天', '30d': '最近 30 天' };

  function hideChartTip(el) {
    if (el._hot >= 0 && el._bars[el._hot]) el._bars[el._hot].classList.remove('hot');
    el._hot = -1;
    var tip = $('.tip', el);
    var cursor = $('.cursor', el);
    if (tip) tip.classList.remove('show');
    if (cursor) cursor.classList.remove('show');
  }

  function initMicroCharts() {
    var NS = 'http://www.w3.org/2000/svg';
    $$('.chart[data-chart]').forEach(function (el) {
      var key = el.dataset.chart;
      var svg = $('svg', el);
      if (!svg) return;
      var bars = [];
      var n = 40, stride = 240 / n, bw = stride - 1.6;
      for (var i = 0; i < n; i++) {
        var x = (i * stride + 0.3).toFixed(2);
        var track = document.createElementNS(NS, 'rect');
        track.setAttribute('x', x);
        track.setAttribute('y', '4');
        track.setAttribute('width', bw.toFixed(2));
        track.setAttribute('height', '28');
        track.setAttribute('rx', '0');
        track.setAttribute('class', 'track');
        svg.appendChild(track);
        var bar = document.createElementNS(NS, 'rect');
        bar.setAttribute('x', x);
        bar.setAttribute('y', '4');
        bar.setAttribute('width', bw.toFixed(2));
        bar.setAttribute('height', '28');
        bar.setAttribute('rx', '1.4');
        bar.setAttribute('class', 'bar');
        bar.style.transform = 'scaleY(0.03)';
        svg.appendChild(bar);
        bars.push(bar);
      }
      el._bars = bars;
      // 网络微图：同一时间格内叠加「上传」细柱，与下载读取同一纵轴
      if (key === 'net') {
        var barsTx = [];
        for (var j = 0; j < n; j++) {
          var x2 = (j * stride + 0.3 + bw * 0.55).toFixed(2);
          var barUp = document.createElementNS(NS, 'rect');
          barUp.setAttribute('x', x2);
          barUp.setAttribute('y', '4');
          barUp.setAttribute('width', (bw * 0.45).toFixed(2));
          barUp.setAttribute('height', '28');
          barUp.setAttribute('rx', '1');
          barUp.setAttribute('class', 'bar bar-up');
          barUp.style.transform = 'scaleY(0.03)';
          svg.appendChild(barUp);
          barsTx.push(barUp);
        }
        el._barsTx = barsTx;
      }
      el._hot = -1;
      charts[key] = el;
      bindScrub(el, key);
    });
  }

  function drawMicroCharts(animate) {
    if (state.currentPage !== 'overview') {
      microDirty = true;
      return;
    }
    microDirty = false;
    Object.keys(charts).forEach(function (key) {
      var el = charts[key];
      var vals = histValues(chartHistKey[key]);
      var valsTx = key === 'net' ? histValues('netTx') : null;
      var scale = 100;
      if (key === 'net') {
        var mx = maxVals([vals, valsTx]);
        scale = niceMax(Math.max(0.5, mx * 1.1));
      }
      el._bars.forEach(function (bar, i) {
        var v = vals ? vals[i] : null;
        var frac = (v == null || isNaN(v)) ? 0 : clamp(Number(v) / scale, 0, 1);
        bar.style.transitionDelay = animate ? (i * 5) + 'ms' : '0ms';
        bar.style.transform = 'scaleY(' + Math.max(0.04, frac).toFixed(3) + ')';
      });
      if (el._barsTx) {
        el._barsTx.forEach(function (bar, i) {
          var tv = valsTx ? valsTx[i] : null;
          var tfrac = (tv == null || isNaN(tv)) ? 0 : clamp(Number(tv) / scale, 0, 1);
          bar.style.transitionDelay = animate ? (i * 5) + 'ms' : '0ms';
          bar.style.transform = 'scaleY(' + Math.max(0.04, tfrac).toFixed(3) + ')';
        });
      }
      hideChartTip(el);
    });
  }

  function bindScrub(el, key) {
    var tip = $('.tip', el);
    var cursor = $('.cursor', el);
    el.addEventListener('pointermove', function (e) {
      var vals = histValues(chartHistKey[key]);
      if (!vals) return;
      var rect = el.getBoundingClientRect();
      var rel = clamp((e.clientX - rect.left) / (rect.width || 1), 0, 1);
      var i = Math.min(39, Math.floor(rel * 40));
      if (i !== el._hot) {
        if (el._hot >= 0 && el._bars[el._hot]) el._bars[el._hot].classList.remove('hot');
        if (el._bars[i]) el._bars[i].classList.add('hot');
        el._hot = i;
        var pct = ((i + 0.5) / 40) * 100;
        var times = histTimes();
        var ts = times && times[i] != null ? times[i] : null;
        var v = vals[i];
        var valTxt = fmtPct0(v);
        if (key === 'net') {
          var valsTx = histValues('netTx');
          valTxt = '↓ ' + fmtRate(v) + ' · ↑ ' + fmtRate(valsTx ? valsTx[i] : null);
        }
        if (tip) {
          tip.innerHTML = '<b>' + esc(valTxt) + '</b> · ' + esc(ts != null ? timeLabel(state.historyRange, ts) : '—');
          tip.style.left = Math.min(86, Math.max(14, pct)) + '%';
        }
        if (cursor) cursor.style.left = pct + '%';
      }
      if (tip) tip.classList.add('show');
      if (cursor) cursor.classList.add('show');
    });
    el.addEventListener('pointerleave', function () { hideChartTip(el); });
  }

  // ---------- 主折线图（详情页） ----------

  function tempAxisRange(values) {
    // 纵轴跟随当前范围数据（限制在 20–90°C，最小跨度 10°C）：
    // 固定 20–90 会把 30–55°C 的日常读数压在中间一条线上，看不出波动
    var tMin = 20, tMax = 90;
    if (values.length) {
      var tvMin = Math.min.apply(null, values);
      var tvMax = Math.max.apply(null, values);
      var tPad = Math.max(2, (tvMax - tvMin) * 0.06);
      tMin = Math.floor((tvMin - tPad) / 5) * 5;
      tMax = Math.ceil((tvMax + tPad) / 5) * 5;
      if (tMax - tMin < 10) tMax = tMin + 10;
      if ((tMax - tMin) % 10 !== 0) tMax += 10 - ((tMax - tMin) % 10);
      if (tMin < 20) { tMax += 20 - tMin; tMin = 20; }
      if (tMax > 90) { tMin -= tMax - 90; tMax = 90; }
      if (tMin < 20) tMin = 20;
      if (tMax - tMin < 10) { if (tMin === 20) tMax = 30; else if (tMax === 90) tMin = 80; else tMax = tMin + 10; }
    }
    return {
      min: tMin, max: tMax,
      axis: [fmtNum(tMax, 0) + '°C', fmtNum((tMin + tMax) / 2, 0) + '°C', fmtNum(tMin, 0) + '°C']
    };
  }

  // ---------- 统一图表口径 ----------
  // 全站折线图共用三件事：缺测处断线、面积一律自上而下渐隐、SVG 带 title/desc。
  // 缺测断线是硬要求：把 null 直接连成直线，会把「没有数据」画成「指标平稳」。

  function chartSegments(vals, count, mapper) {
    // 含 null 的序列切成若干连续段，每段至少 1 点
    var segs = [], cur = [];
    for (var i = 0; i < count; i++) {
      var v = vals ? vals[i] : null;
      if (v == null || v === '' || isNaN(v)) {
        if (cur.length) { segs.push(cur); cur = []; }
        continue;
      }
      cur.push(mapper(Number(v), i));
    }
    if (cur.length) segs.push(cur);
    return segs;
  }
  function segPathD(pts) {
    return pts.map(function (p, i) {
      return (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1);
    }).join(' ');
  }
  function segAreaD(pts, baseY) {
    return segPathD(pts) + ' L' + pts[pts.length - 1][0].toFixed(1) + ' ' + baseY +
      ' L' + pts[0][0].toFixed(1) + ' ' + baseY + ' Z';
  }
  function svgTitle(svg, text, desc) {
    if (!svg) return;
    var NS = 'http://www.w3.org/2000/svg';
    var t = document.createElementNS(NS, 'title');
    t.textContent = text;
    svg.appendChild(t);
    if (desc) {
      var d = document.createElementNS(NS, 'desc');
      d.textContent = desc;
      svg.appendChild(d);
    }
  }
  function svgGradient(defs, id, color, topAlpha) {
    var NS = 'http://www.w3.org/2000/svg';
    var lg = document.createElementNS(NS, 'linearGradient');
    lg.setAttribute('id', id);
    lg.setAttribute('x1', '0'); lg.setAttribute('y1', '0');
    lg.setAttribute('x2', '0'); lg.setAttribute('y2', '1');
    var s1 = document.createElementNS(NS, 'stop');
    s1.setAttribute('offset', '0');
    s1.style.stopColor = color;
    s1.style.stopOpacity = String(topAlpha == null ? .22 : topAlpha);
    var s2 = document.createElementNS(NS, 'stop');
    s2.setAttribute('offset', '1');
    s2.style.stopColor = color;
    s2.style.stopOpacity = '0';
    lg.appendChild(s1); lg.appendChild(s2);
    defs.appendChild(lg);
    return id;
  }

  function heroConf(name) {
    var snap = state.snapshot || {};
    var memTotal = (snap.host && snap.host.mem_total) || (snap.memory && snap.memory.total) || 0;
    if (name === 'ovTrend') return heroConf(OV_TREND[state.ovTrend] ? state.ovTrend : 'cpu');
    if (name === 'cpu') {
      return {
        label: 'CPU 使用率走势',
        min: 0, max: 100, axis: ['100%', '50%', '0%'], fill: true,
        fmt: function (v) { return fmtPct0(v); },
        series: [{ hist: 'cpu', name: 'CPU', color: 'var(--cpu)' }]
      };
    }
    if (name === 'mem') {
      var gb = memTotal / GB;
      return {
        label: '内存占用走势',
        min: 0, max: 100,
        axis: [fmtNum(gb, 1) + ' GB', fmtNum(gb / 2, 1) + ' GB', '0 GB'], fill: true,
        fmt: function (v) { return fmtNum((v / 100) * gb, 1) + ' GB'; },
        series: [{ hist: 'mem', name: '已使用', color: 'var(--mem)' }]
      };
    }
    if (name === 'disk') {
      var md = maxVals([histValues('diskR'), histValues('diskW')]);
      var upd = niceMax(Math.max(10, md * 1.15));
      return {
        label: '磁盘吞吐走势',
        min: 0, max: upd,
        axis: [fmtRateAxis(upd), fmtRateAxis(upd / 2), '0 MB/s'], fill: true,
        fmt: function (v) { return fmtRate(v); },
        series: [
          { hist: 'diskR', name: '读取', color: 'var(--rx)' },
          { hist: 'diskW', name: '写入', color: 'var(--tx)' }
        ]
      };
    }
    if (name === 'net') {
      var mn = maxVals([histValues('netRx'), histValues('netTx')]);
      var upn = niceMax(Math.max(1, mn * 1.15));
      return {
        label: '网络吞吐走势',
        min: 0, max: upn,
        axis: [fmtRateAxis(upn), fmtRateAxis(upn / 2), '0 MB/s'], fill: false,
        fmt: function (v) { return fmtRate(v); },
        series: [
          { hist: 'netRx', name: '下载', color: 'var(--rx)' },
          { hist: 'netTx', name: '上传', color: 'var(--tx)' }
        ]
      };
    }
    if (name === 'temp') {
      var tv = [];
      ['tempCpu', 'tempDisk'].forEach(function (k) {
        (histValues(k) || []).forEach(function (v) { if (v != null && !isNaN(v)) tv.push(Number(v)); });
      });
      var ta = tempAxisRange(tv);
      // CPU 留意阈值画成虚线，让「还剩多少余量」一眼可见（硬盘阈值按盘型不同，另在硬盘页给出）
      var cpuWarn = tempLimits().cpu.warn;
      return {
        label: '温度走势',
        min: ta.min, max: ta.max, axis: ta.axis, fill: false,
        warnLine: (cpuWarn != null && isFinite(cpuWarn))
          ? { v: Number(cpuWarn), label: 'CPU 留意 ' + fmtNum(cpuWarn, 0) + '°C' }
          : null,
        fmt: function (v) { return fmtTemp(v); },
        series: [
          { hist: 'tempCpu', name: 'CPU 封装', color: 'var(--temp)' },
          { hist: 'tempDisk', name: '硬盘最高', color: 'var(--disk)' }
        ]
      };
    }
    if (name === 'sensTemp') {
      var model = buildSensModel();
      var vals = [];
      var series = [];
      model.entries.forEach(function (e) {
        if (!e.visible) return;
        if (e.hist && e.hist.values) {
          e.hist.values.forEach(function (v) { if (v != null && !isNaN(v)) vals.push(Number(v)); });
        }
        if (e.temp_c != null && !isNaN(e.temp_c)) vals.push(Number(e.temp_c));
        series.push({
          hist: 'sensor:' + e.label,
          name: e.display || e.label,
          color: e.color,
          sensorLabel: e.label,
          sensorCat: e.cat || ''
        });
      });
      var sa = tempAxisRange(vals);
      return {
        label: '核心温度走势',
        min: sa.min, max: sa.max, axis: sa.axis,
        fill: 'all', live: true,
        fmt: function (v) { return fmtTemp(v); },
        series: series
      };
    }
    if (name === 'cpuTotal') {
      var mc = maxVals([histValues('dcpu')]);
      var threads = (snap.host && snap.host.threads) || 1;
      var cap = Math.max(100, threads * 100);
      var base = mc > 0 ? mc * 1.15 : Math.min(cap, 400);
      var upc = niceMax(Math.max(100, base));
      return {
        label: '容器合计 CPU 走势（仅容器）',
        min: 0, max: upc, axis: [fmtPct0(upc), fmtPct0(upc / 2), '0%'], fill: true,
        fmt: function (v) { return fmtPct0(v); },
        series: [{ hist: 'dcpu', name: '容器合计 CPU', color: 'var(--cpu)' }]
      };
    }
    if (name === 'gpu' || name === 'npu') {
      var isGpu = name === 'gpu';
      return {
        label: (isGpu ? 'GPU' : 'NPU') + ' 使用率走势',
        min: 0, max: 100, axis: ['100%', '50%', '0%'], fill: true,
        fmt: function (v) { return fmtPct0(v); },
        series: [{
          hist: isGpu ? 'gpuUtil' : 'npuUtil',
          name: (isGpu ? 'GPU' : 'NPU') + ' 使用率',
          color: isGpu ? 'var(--gpu)' : 'var(--npu)'
        }]
      };
    }
    return null;
  }

  function initHeroCharts() {
    $$('.herochart[data-hero]').forEach(function (hc) {
      var name = hc.dataset.hero;
      heroCharts[name] = hc;
      hc.addEventListener('pointermove', function (e) {
        var conf = heroConf(name);
        var rows = hc._rows;
        if (!conf || !rows) return;
        var plot = $('.hc-plot', hc);
        if (!plot) return;
        var rect = plot.getBoundingClientRect();
        var rel = clamp((e.clientX - rect.left) / (rect.width || 1), 0, 1);
        var i = Math.min(39, Math.floor(rel * 40));
        // 缺测点不展示：吸附到最近的「有值」采样点，避免提示框出现「—」
        function hasData(idx) {
          for (var k = 0; k < rows.length; k++) {
            var v = rows[k] ? rows[k][idx] : null;
            if (v != null && !isNaN(v)) return true;
          }
          return false;
        }
        if (!hasData(i)) {
          var found = -1;
          for (var dist = 1; dist < 40 && found < 0; dist++) {
            if (i - dist >= 0 && hasData(i - dist)) found = i - dist;
            else if (i + dist < 40 && hasData(i + dist)) found = i + dist;
          }
          if (found < 0) return;
          i = found;
        }
        var pct = ((i + 0.5) / 40) * 100;
        var cursor = $('.hc-cursor', hc);
        var tip = $('.hc-tip', hc);
        if (cursor) { cursor.style.left = pct + '%'; cursor.classList.add('on'); }
        var times = histTimes();
        var html = '<span class="ht-t">' + esc(times && times[i] != null ? timeLabel(state.historyRange, times[i]) : '—') + '</span>';
        conf.series.forEach(function (s, idx) {
          var v = rows[idx] ? rows[idx][i] : null;
          html += '<span class="ht-r"><i style="background:' + s.color + '"></i>' + esc(s.name) +
            '<b>' + esc(v == null ? '—' : conf.fmt(v)) + '</b></span>';
        });
        if (tip) {
          tip.innerHTML = html;
          tip.classList.toggle('is-wide', conf.series.length > 5);
          tip.classList.add('on');
          // 按实际提示框宽度夹在绘图区内；两列放不下时退回单列，避免右侧溢出
          var pw = plot.clientWidth || rect.width || 1;
          var tw = tip.offsetWidth || 0;
          if (tip.classList.contains('is-wide') && tw > pw - 8) {
            tip.classList.remove('is-wide');
            tw = tip.offsetWidth || 0;
          }
          var center = (pct / 100) * pw;
          if (tw) {
            if (tw > pw - 8) center = pw / 2;
            else center = Math.max(tw / 2 + 4, Math.min(pw - tw / 2 - 4, center));
          }
          tip.style.left = center + 'px';
        }
      });
      hc.addEventListener('pointerleave', function () {
        var c = $('.hc-cursor', hc);
        var t = $('.hc-tip', hc);
        if (c) c.classList.remove('on');
        if (t) t.classList.remove('on');
      });
    });
  }

  function drawHeroCharts(only) {
    var NS = 'http://www.w3.org/2000/svg';
    Object.keys(heroCharts).forEach(function (name) {
      if (only && name !== only) return;
      var hc = heroCharts[name];
      var pageEl = hc && hc.closest ? hc.closest('.page') : null;
      if (pageEl && pageEl.hidden) {
        heroDirty[name] = true;
        return;
      }
      heroDirty[name] = false;
      var conf = heroConf(name);
      var svg = $('svg', hc);
      if (!conf || !svg) return;
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      // 可访问性：图名 / 范围 / 序列写进 <title> 与 <desc>，aria-label 由同一份口径生成
      var chartLabel = conf.label || '趋势走势';
      var rangeTxt0 = OV_RANGE_TXT[state.historyRange] || '';
      var seriesTxt0 = conf.series.length
        ? conf.series.map(function (s) { return s.name; }).join('、')
        : '未选择曲线';
      svgTitle(svg, chartLabel + '（' + rangeTxt0 + '）',
        '序列：' + seriesTxt0 + '；纵轴自下而上 ' + (conf.axis[2] || '') + ' 至 ' + (conf.axis[0] || ''));
      [5, 75, 145].forEach(function (y) {
        var g = document.createElementNS(NS, 'line');
        g.setAttribute('x1', '0');
        g.setAttribute('x2', '600');
        g.setAttribute('y1', String(y));
        g.setAttribute('y2', String(y));
        g.setAttribute('class', 'hc-grid');
        svg.appendChild(g);
      });
      var rows = conf.series.map(function (s) {
        var vals = histValues(s.hist);
        var arr = [];
        for (var i = 0; i < 40; i++) {
          var v = vals && vals[i] != null && !isNaN(vals[i]) ? Number(vals[i]) : null;
          arr.push(v);
        }
        return arr;
      });
      hc._rows = rows;
      var lo = conf.min, hi = conf.max;
      function pointAt(v, i) {
        var vv = Math.max(lo, Math.min(hi, v));
        var x = (i / 39) * 600;
        var y = 145 - ((vv - lo) / (hi - lo)) * 140;
        return [x, Math.max(5, Math.min(145, y))];
      }
      var lineSegs = rows.map(function (vals) {
        return chartSegments(vals, 40, function (v, i) { return pointAt(v, i); });
      });
      var areaMode = conf.fill === 'all' ? 'all' : (conf.fill ? 'first' : 'none');
      var areaDefs = null;
      if (areaMode !== 'none') {
        areaDefs = document.createElementNS(NS, 'defs');
        svg.appendChild(areaDefs);
      }
      // 阈值虚线：与硬盘行同一套写法（HTML 覆盖层，避免 preserveAspectRatio=none 把文字拉变形）
      var plotEl = $('.hc-plot', hc);
      var thrEl = plotEl ? $('.hc-thr', plotEl) : null;
      if (conf.warnLine && conf.warnLine.v != null && isFinite(conf.warnLine.v)) {
        var wl = Math.max(lo, Math.min(hi, Number(conf.warnLine.v)));
        var wy = Math.max(5, Math.min(145, 145 - ((wl - lo) / (hi - lo || 1)) * 140));
        var pctTop = (wy / 150) * 100;
        if (!thrEl && plotEl) {
          thrEl = document.createElement('div');
          thrEl.className = 'hc-thr';
          thrEl.innerHTML = '<i></i>';
          plotEl.appendChild(thrEl);
        }
        if (thrEl) {
          thrEl.hidden = false;
          thrEl.style.top = pctTop.toFixed(2) + '%';
          thrEl.classList.toggle('is-low', pctTop < 26);
          var wl2 = thrEl.querySelector('i');
          if (wl2) wl2.textContent = conf.warnLine.label;
        }
      } else if (thrEl) {
        thrEl.hidden = true;
      }
      // 先画全部面积、再画线，避免后一条曲线的面积压住前一条线
      // 面积一律用自上而下渐隐的渐变（与硬盘行、传感页同一口径），不再平涂
      lineSegs.forEach(function (segs, idx) {
        if (!segs.length) return;
        if (areaMode === 'none' || (areaMode === 'first' && idx > 0)) return;
        var s = conf.series[idx];
        var gid = 'hc-g-' + name + '-' + idx;
        svgGradient(areaDefs, gid, s.color, s.sensorLabel ? .20 : .22);
        segs.forEach(function (pts) {
          var area = document.createElementNS(NS, 'path');
          area.setAttribute('d', segAreaD(pts, 145));
          area.setAttribute('class', 'hc-area' + (s.sensorLabel ? ' is-sens' : ''));
          area.setAttribute('fill', 'url(#' + gid + ')');
          if (s.sensorLabel) area.setAttribute('data-sens-label', s.sensorLabel);
          if (s.sensorCat) area.setAttribute('data-sens-series-cat', s.sensorCat);
          svg.appendChild(area);
        });
      });
      lineSegs.forEach(function (segs, idx) {
        var s = conf.series[idx];
        segs.forEach(function (pts) {
          var line = document.createElementNS(NS, 'path');
          line.setAttribute('d', segPathD(pts));
          line.setAttribute('class', 'hc-line');
          line.style.stroke = s.color;
          if (s.sensorLabel) line.setAttribute('data-sens-label', s.sensorLabel);
          if (s.sensorCat) line.setAttribute('data-sens-series-cat', s.sensorCat);
          svg.appendChild(line);
          if (pts.length === 1) {
            var dot = document.createElementNS(NS, 'circle');
            dot.setAttribute('cx', pts[0][0].toFixed(1));
            dot.setAttribute('cy', pts[0][1].toFixed(1));
            dot.setAttribute('r', '3');
            dot.style.fill = s.color;
            if (s.sensorLabel) dot.setAttribute('data-sens-label', s.sensorLabel);
            if (s.sensorCat) dot.setAttribute('data-sens-series-cat', s.sensorCat);
            svg.appendChild(dot);
          }
        });
      });
      // 传感页：曲线止于最后一个采样点，不画右端实时点 / 脉冲环（与概览、CPU 等折线图一致）
      $$('.hc-y span', hc).forEach(function (sp, i) {
        if (conf.axis[i] != null) sp.textContent = conf.axis[i];
      });
      var times = histTimes();
      $$('.hc-x span', hc).forEach(function (sp, i) {
        var idx = i === 0 ? 0 : (i === 1 ? 19 : 39);
        if (conf.live && i === 2) sp.textContent = '此刻';
        else sp.textContent = (times && times[idx] != null) ? timeLabel(state.historyRange, times[idx]) : '—';
      });
      // 传感页：无数据 / 全部隐藏时的空态提示与高亮延续
      if (conf.live) updateSensChartEmpty(conf);
      // aria-label 与 <title> 同源：图名 + 时间范围 + 序列清单
      if (hc.getAttribute('role') !== 'img') hc.setAttribute('role', 'img');
      var hcAria = chartLabel + '，' + rangeTxt0 + '，' + seriesTxt0;
      if (hc.getAttribute('aria-label') !== hcAria) hc.setAttribute('aria-label', chartLabel + '，' + rangeTxt0 + '，' + seriesTxt0);
      updateHeroStats(hc, conf, conf.series.map(function (s) { return histStats(s.hist); }));
    });
  }

  function updateSensChartEmpty(conf) {
    var emptyEl = byId('sensChartEmpty');
    if (!emptyEl) return;
    var sModel = buildSensModel();
    if (!sModel.all.length) {
      var sensOff = !!(state.snapshot && state.snapshot.sensors && state.snapshot.sensors.disabled);
      setTextEl(emptyEl, sensOff ? '已在设置中关闭温度与风扇采集' : '本机没有可读的温度传感器');
      if (emptyEl.hidden) emptyEl.hidden = false;
    } else if (!sModel.entries.length) {
      if (!emptyEl.hidden) emptyEl.hidden = true;
    } else if (!conf.series.length) {
      setTextEl(emptyEl, '已隐藏全部曲线，在下方重新点选');
      if (emptyEl.hidden) emptyEl.hidden = false;
    } else if (!emptyEl.hidden) {
      emptyEl.hidden = true;
    }
    applySensHi();
  }

  function updateHeroStats(hc, conf, stats) {
    var pageEl = hc.closest ? hc.closest('.page') : null;
    var scope = pageEl || document;
    $$('[data-stat]', scope).forEach(function (el) {
      var which = el.dataset.stat;
      var val = null;
      if (which === 'min') val = stats[0] ? stats[0].min : null;
      else if (which === 'avg') val = stats[0] ? stats[0].avg : null;
      else if (which === 'avg1') val = stats[1] ? stats[1].avg : null;
      else if (which === 'peak') val = stats[0] ? stats[0].max : null;
      else if (which === 'peak1') val = stats[1] ? stats[1].max : null;
      setTextEl(el, (val == null) ? '—' : conf.fmt(val));
    });
  }

  function flushVisibleCharts() {
    Object.keys(heroCharts).forEach(function (name) {
      if (!heroDirty[name]) return;
      var hc = heroCharts[name];
      var pageEl = hc && hc.closest ? hc.closest('.page') : null;
      if (!pageEl || pageEl.dataset.page === state.currentPage) drawHeroCharts(name);
    });
    if (microDirty && state.currentPage === 'overview') drawMicroCharts(false);
  }

