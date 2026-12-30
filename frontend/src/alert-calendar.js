  // ---------- 记录筛选（类别 + 年 + 月） ----------

  function alertFilterKey() {
    var f = state.alertFilter || { cat: '', year: '', month: '' };
    return (f.cat || '') + '|' + (f.year || '') + '|' + (f.month || '') + '|' + (state.alertOnlyCall ? '1' : '0');
  }

  function alertFilterActive() {
    var f = state.alertFilter || { cat: '', year: '', month: '' };
    return !!(f.cat || f.year || f.month || state.alertOnlyCall);
  }

  function setAlertFilter(patch, keepFocusDay) {
    patch = patch || {};
    var cur = state.alertFilter || { cat: '', year: '', month: '' };
    var next = { cat: cur.cat || '', year: cur.year || '', month: cur.month || '' };
    if (patch.cat != null) next.cat = String(patch.cat);
    if (patch.year != null) {
      next.year = String(patch.year);
      if (patch.month == null) next.month = '';
    }
    if (patch.month != null) {
      next.month = String(patch.month);
      if (patch.year == null && next.month) next.year = next.month.slice(0, 4);
    }
    if (next.cat === (cur.cat || '') && next.year === (cur.year || '') &&
        next.month === (cur.month || '')) {
      renderAlertFilters();
      return;
    }
    state.alertFilter = next;
    if (!keepFocusDay) state.alertFocusDate = null;
    state.alertPage = 1;
    state.alertsAt = 0;
    alertsToken++;
    state.alertsLoading = false;
    // 记录侧换年月 → 日历同步定位到该年并高亮该月（双向定位）
    state.heatFocusMonth = next.month ? Number(next.month.slice(5, 7)) : null;
    if (next.year && Number(next.year) !== Number(state.heatmapYear)) {
      selectHeatYear(Number(next.year));
    } else {
      applyHeatFocusMonth();
    }
    renderAlertFilters();
    // 只更新记录区：总览 / 日历 / 规则不参与重绘
    renderAlertRecords();
    loadAlerts({ page: 1, limit: state.alertPageSize });
  }

  // 清除全部筛选（类别 + 年 + 月 + 仅看主动提醒）
  function clearAlertFilter() {
    state.alertFilter = { cat: '', year: '', month: '' };
    state.alertOnlyCall = false;
    var onlyBtn = byId('alertOnlyCall');
    if (onlyBtn) {
      onlyBtn.classList.remove('on');
      onlyBtn.setAttribute('aria-pressed', 'false');
    }
    state.alertFocusDate = null;
    state.heatFocusMonth = null;
    state.alertPage = 1;
    state.alertsAt = 0;
    alertsToken++;
    state.alertsLoading = false;
    applyHeatFocusMonth();
    renderAlertFilters();
    renderAlertRecords();
    loadAlerts({ page: 1, limit: state.alertPageSize });
  }

  // 从日历下钻到某天：记录表切到该月并高亮当天
  function applyAlertFilterMonth(dateStr) {
    var s = String(dateStr || '');
    if (s.length < 7) return;
    var ym = s.slice(0, 7);
    setAlertFilter({ year: ym.slice(0, 4), month: ym }, true);
    state.alertFocusDate = s;
    var titleEl = byId('alertTableTitle');
    if (titleEl && titleEl.scrollIntoView) {
      try { titleEl.scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch (e) { titleEl.scrollIntoView(); }
    }
  }

  // 类别分段胶囊：与时间范围同一套组件，指示块位置与时长一致
  function syncAlertCatLens(cat) {
    var group = byId('alertFilterCats');
    if (!group) return;
    var btns = $$('.seg', group);
    var active = null;
    btns.forEach(function (b) {
      var on = (b.dataset.afCat || '') === (cat || '');
      b.classList.toggle('on', on);
      if (on && !active) active = b;
    });
    if (alertCatLens && active && alertCatLens.current() !== active) {
      alertCatLens.set(active, false);
    }
  }

  function renderAlertFilters() {
    var f = state.alertFilter || { cat: '', year: '', month: '' };
    var cat = f.cat || '';
    syncAlertCatLens(cat);
    renderRecordYearBtn();
    renderRecordMonthBtn();
    var clear = byId('alertFilterClear');
    if (clear) {
      clear.hidden = !(cat || f.year || f.month);
      if (state.alertOnlyCall) clear.hidden = false;
    }
    var stateEl = byId('alertFilterState');
    if (stateEl) {
      var parts = [];
      if (cat) {
        var label = cat;
        for (var i = 0; i < ALERT_CATEGORIES.length; i++) {
          if (ALERT_CATEGORIES[i].key === cat) { label = ALERT_CATEGORIES[i].label; break; }
        }
        parts.push('类别 ' + label);
      }
      if (f.year) parts.push(f.year + ' 年');
      if (f.month) parts.push(Number(f.month.slice(5, 7)) + ' 月');
      if (state.alertOnlyCall) parts.push('仅看主动提醒');
      setText('alertFilterState', parts.length ? ('已筛选：' + parts.join(' · ')) : '');
    }
  }

  function positionHeatTip(e) {
    if (!heatTipEl) return;
    var x = e.clientX;
    var y = e.clientY - 14;
    var half = 90;
    x = Math.max(half, Math.min(window.innerWidth - half, x));
    if (y < 40) y = e.clientY + 26;
    heatTipEl.style.left = x + 'px';
    heatTipEl.style.top = y + 'px';
  }

  function showHeatTip(cell, e) {
    if (!heatTipEl || !cell) return;
    var cnt = Number(cell.dataset.count) || 0;
    var cellState = cell.dataset.state || 'ok';
    var sev = cell.dataset.sev || '';
    var txt = cellState === 'na' ? '未监测' : (cellState === 'future' ? '未到' : (cnt ? cnt + ' 条告警' : '无告警'));
    if (sev && cnt) txt += ' · ' + sevLabel(sev);
    heatTipEl.textContent = cell.dataset.date + ' · ' + txt;
    heatTipEl.setAttribute('data-state', cellState);
    heatTipEl.setAttribute('data-l', String(Number(cell.dataset.l) || 0));
    heatTipEl.classList.add('on');
    heatTipEl.setAttribute('aria-hidden', 'false');
    if (e && typeof e.clientX === 'number') {
      positionHeatTip(e);
    } else {
      var r = cell.getBoundingClientRect();
      positionHeatTip({ clientX: r.left + r.width / 2, clientY: r.top });
    }
  }

  function hideHeatTip(force) {
    if (!heatTipEl) return;
    if (heatPinned && !force) return;
    heatTipEl.classList.remove('on');
    heatTipEl.setAttribute('aria-hidden', 'true');
  }

  // ---------- 年度告警日历：滑行焦点环 / 抬起 / 邻格起伏（仿贡献度微网格交互） ----------
  // 网格仍是 DOM 格（读屏 / 键盘 / 点击清单不变）；焦点外环单独一层，
  // 浮点坐标 (周列, 星期行) 用指数阻尼 1 - e^(-18Δt) 追随目标格，
  // 焦点格抬起、2.2 格内邻格按距离平方微幅起伏、点击脉冲、日期胶囊脉动。
  function heatClamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }

  function heatReduceMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  // 以 .gh-cells 为定位原点量取：格宽、列距 / 行距与首格中心（缩放 / 抽屉挤压后重算）
  // 用网格几何 + 小数像素 rect 计算，避免 offsetLeft 取整在 53 列上累积出 1px 偏移
  function heatGeometry() {
    var grid = byId('heatGrid');
    if (!grid) return null;
    var wrap = grid.querySelector('.gh-cells');
    if (!wrap) return null;
    if (!wrap.querySelector('.gh-cell[data-date]')) return null;
    var rect = wrap.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    var cs = window.getComputedStyle ? window.getComputedStyle(wrap) : null;
    var gapX = cs ? parseFloat(cs.columnGap) : NaN;
    var gapY = cs ? parseFloat(cs.rowGap) : NaN;
    if (!(gapX >= 0)) gapX = 3;
    if (!(gapY >= 0)) gapY = 3;
    var weeks = Number(wrap.getAttribute('aria-colcount')) || 53;
    var cellW = (rect.width - (weeks - 1) * gapX) / weeks;
    var cellH = (rect.height - 6 * gapY) / 7;
    if (!(cellW > 0) || !(cellH > 0)) return null;
    return {
      wrap: wrap,
      cell: Math.min(cellW, cellH),
      colStride: cellW + gapX,
      rowStride: cellH + gapY,
      originX: cellW / 2,
      originY: cellH / 2
    };
  }

  function heatFxReset() {
    var fx = heatFx;
    if (fx) {
      if (fx.raf) cancelAnimationFrame(fx.raf);
      if (fx.ro) { try { fx.ro.disconnect(); } catch (e) {} }
      if (fx.active) fx.active.classList.remove('is-hot');
      if (fx.near) {
        for (var i = 0; i < fx.near.length; i++) fx.near[i].style.transform = '';
      }
      heatFx = null;
    }
    heatPinned = null;
    if (heatTipEl) {
      heatTipEl.style.setProperty('--tip-s', '1');
      heatTipEl.classList.remove('on');
      heatTipEl.setAttribute('aria-hidden', 'true');
    }
  }

  function heatFxSizeRing(fx) {
    var g = fx && fx.geom;
    if (!g) return;
    var unit = Math.max(0.42, Math.min(1.25, g.cell / 19.5));
    fx.unit = unit;
    var base = g.cell * 1.14 + 5.2 * unit;
    fx.ringSize = base;
    fx.ring.style.width = base.toFixed(2) + 'px';
    fx.ring.style.height = base.toFixed(2) + 'px';
    fx.ring.style.setProperty('--gh-rw', Math.max(1, Math.min(1.6, 1.5 * unit)).toFixed(2) + 'px');
  }

  function heatFxMount() {
    var grid = byId('heatGrid');
    var wrapEl = grid ? grid.querySelector('.gh-cells') : null;
    var ring = grid ? grid.querySelector('.gh-ring') : null;
    if (!wrapEl || !ring) { heatFx = null; return; }
    if (heatFx) heatFxReset();
    var map = {};
    var all = wrapEl.querySelectorAll('.gh-cell[aria-rowindex]');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      var c = (Number(el.getAttribute('aria-colindex')) || 1) - 1;
      var r = (Number(el.getAttribute('aria-rowindex')) || 1) - 1;
      map[c + ',' + r] = el;
    }
    var fx = {
      grid: grid, wrapEl: wrapEl, ring: ring, map: map,
      on: false, hasPos: false, locked: false, pointerIn: false,
      fCol: 0, fRow: 0, tCol: 0, tRow: 0,
      active: null, activeKey: '', near: [],
      clickPulse: 0, pillPulse: 0, clock: 0, last: 0, raf: 0,
      reduce: heatReduceMotion(), geom: null, unit: 1, ringSize: 18, ro: null
    };
    heatFx = fx;
    if (window.ResizeObserver) {
      fx.ro = new ResizeObserver(function () {
        var cur = heatFx;
        if (!cur || cur !== fx) return;
        cur.geom = heatGeometry();
        if (!cur.geom) return;
        heatFxSizeRing(cur);
        if (cur.on) {
          if (cur.reduce) heatFxRender(cur);
          else heatFxKick(cur);
        }
      });
      fx.ro.observe(wrapEl);
    }
  }

  function heatFxKick(fx) {
    if (!fx || fx.raf) return;
    fx.last = performance.now();
    fx.raf = requestAnimationFrame(heatFxTick);
  }

  function heatFxTick(now) {
    var fx = heatFx;
    if (!fx) return;
    fx.raf = 0;
    if (!fx.on) return;
    var dt = Math.min(Math.max((now - fx.last) / 1000, 0.0001), 0.05);
    fx.last = now;
    fx.clock += dt;
    var k = 1 - Math.exp(-18 * dt);
    fx.fCol += (fx.tCol - fx.fCol) * k;
    fx.fRow += (fx.tRow - fx.fRow) * k;
    fx.clickPulse *= Math.exp(-10 * dt);
    fx.pillPulse *= Math.exp(-9 * dt);
    heatFxRender(fx);
    if (fx.on) fx.raf = requestAnimationFrame(heatFxTick);
  }

  function heatFxRender(fx) {
    var g = fx.geom;
    if (!g || !fx.on) return;
    var unit = fx.unit || 1;
    var gc = Math.round(fx.fCol), gr = Math.round(fx.fRow);
    var key = gc + ',' + gr;
    var active = fx.map[key] || null;
    if (key !== fx.activeKey) {
      fx.activeKey = key;
      if (fx.active && fx.active !== active) {
        fx.active.classList.remove('is-hot');
        fx.active.style.transform = '';
      }
      fx.active = active;
      if (active) {
        active.classList.add('is-hot');
        if (!fx.reduce) fx.pillPulse = Math.max(fx.pillPulse, 0.75);
      }
    }
    var distA = Math.hypot(gc - fx.fCol, gr - fx.fRow);
    var lock = heatClamp01(1 - distA * 1.1);
    if (fx.active) {
      var elev = 1 + (0.14 - fx.clickPulse * 0.06) * lock;
      var lift = -1.6 * unit * lock;
      fx.active.style.transform = 'translate3d(0,' + lift.toFixed(2) + 'px,0) scale(' + elev.toFixed(4) + ')';
    }
    var prev = fx.near;
    if (prev.length) {
      for (var p = 0; p < prev.length; p++) {
        if (prev[p] !== fx.active) prev[p].style.transform = '';
      }
      fx.near = [];
    }
    if (!fx.reduce) {
      var baseC = Math.floor(fx.fCol), baseR = Math.floor(fx.fRow);
      for (var dc = -3; dc <= 3; dc++) {
        for (var dr = -3; dr <= 3; dr++) {
          var c = baseC + dc, r = baseR + dr;
          var nb = fx.map[c + ',' + r];
          if (!nb || nb === fx.active) continue;
          var dist = Math.hypot(c - fx.fCol, r - fx.fRow);
          var prox = heatClamp01(1 - dist / 2.2);
          if (prox <= 0.002) continue;
          var p2 = prox * prox;
          nb.style.transform = 'translate3d(0,' + (-0.6 * unit * p2).toFixed(2) + 'px,0) scale(' + (1 + p2 * 0.04).toFixed(4) + ')';
          fx.near.push(nb);
        }
      }
    }
    var breath = fx.reduce ? 0.5 : (0.5 + 0.5 * Math.sin(fx.clock * (Math.PI * 2 / 2.8) + 0.55));
    var cx = g.originX + fx.fCol * g.colStride;
    var cy = g.originY + fx.fRow * g.rowStride - 1.6 * unit * lock;
    var rs = fx.ringSize || 18;
    var ringScale = 1 + ((breath * 0.7 + fx.clickPulse * 2.0) * unit) / rs;
    fx.ring.style.transform = 'translate3d(' + (cx - rs / 2).toFixed(2) + 'px,' + (cy - rs / 2).toFixed(2) + 'px,0) scale(' + ringScale.toFixed(4) + ')';
    fx.ring.style.setProperty('--br', Math.min(1, breath + fx.clickPulse * 0.45).toFixed(3));
    if (heatTipEl) heatTipEl.style.setProperty('--tip-s', (1 + fx.pillPulse * 0.032).toFixed(4));
  }

  function heatFxTarget(cell) {
    var fx = heatFx;
    if (!fx || !cell) return;
    var col = (Number(cell.getAttribute('aria-colindex')) || 0) - 1;
    var row = (Number(cell.getAttribute('aria-rowindex')) || 0) - 1;
    if (col < 0 || row < 0) return;
    fx.reduce = heatReduceMotion();
    if (!fx.on || !fx.geom) {
      fx.geom = heatGeometry();
      if (!fx.geom) return;
      heatFxSizeRing(fx);
    }
    if (!fx.on) {
      fx.on = true;
      fx.clock = 0;
      fx.clickPulse = 0;
      fx.pillPulse = 0;
      fx.activeKey = '';
      if (!fx.hasPos) { fx.fCol = col; fx.fRow = row; fx.hasPos = true; }
      fx.ring.classList.add('is-on');
    }
    fx.tCol = col;
    fx.tRow = row;
    if (fx.reduce) {
      if (fx.raf) { cancelAnimationFrame(fx.raf); fx.raf = 0; }
      fx.fCol = col;
      fx.fRow = row;
      heatFxRender(fx);
      return;
    }
    heatFxKick(fx);
  }

  function heatFxPulse() {
    var fx = heatFx;
    if (!fx || !fx.on) return;
    fx.reduce = heatReduceMotion();
    if (fx.reduce) return;
    fx.clickPulse = 1;
    fx.pillPulse = 1;
    heatFxKick(fx);
  }

  function heatFxSetLocked(on) {
    var fx = heatFx;
    if (!fx) return;
    fx.locked = !!on;
    fx.ring.classList.toggle('is-locked', !!on);
  }

  function heatFxHide() {
    var fx = heatFx;
    if (!fx) return;
    fx.on = false;
    if (fx.raf) { cancelAnimationFrame(fx.raf); fx.raf = 0; }
    fx.ring.classList.remove('is-on');
    fx.ring.classList.remove('is-locked');
    fx.locked = false;
    if (fx.active) {
      fx.active.classList.remove('is-hot');
      fx.active.style.transform = '';
    }
    if (fx.near.length) {
      for (var i = 0; i < fx.near.length; i++) fx.near[i].style.transform = '';
      fx.near = [];
    }
    fx.active = null;
    fx.activeKey = '';
    if (heatTipEl) heatTipEl.style.setProperty('--tip-s', '1');
  }

  function fmtAlertTimeFull(ts) {
    if (ts == null || ts === '' || isNaN(Number(ts))) return '—';
    var d = new Date(Number(ts) * 1000);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' +
      pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }

  function fmtAlertTime(ts, now) {
    if (ts == null || ts === '' || isNaN(Number(ts))) return '—';
    var d = new Date(Number(ts) * 1000);
    var n = (now != null && !isNaN(Number(now))) ? new Date(Number(now) * 1000) : new Date();
    var hm = pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    var sameY = d.getFullYear() === n.getFullYear();
    if (sameY && d.getMonth() === n.getMonth() && d.getDate() === n.getDate()) return '今天 ' + hm;
    var yd = new Date(n.getFullYear(), n.getMonth(), n.getDate() - 1);
    if (d.getFullYear() === yd.getFullYear() && d.getMonth() === yd.getMonth() && d.getDate() === yd.getDate()) return '昨天 ' + hm;
    if (sameY) return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + hm;
    return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + hm;
  }

  function fmtDayLabel(ts, mmdd) {
    if (ts != null && ts !== '' && !isNaN(Number(ts))) {
      var d = new Date(Number(ts) * 1000);
      return (d.getMonth() + 1) + '月' + d.getDate() + '日';
    }
    if (mmdd && /^\d{2}-\d{2}$/.test(mmdd)) {
      return Number(mmdd.slice(0, 2)) + '月' + Number(mmdd.slice(3, 5)) + '日';
    }
    return '—';
  }

  function fmtAxisDay(ts) {
    if (ts == null || ts === '' || isNaN(Number(ts))) return '';
    var d = new Date(Number(ts) * 1000);
    var nowY = new Date().getFullYear();
    return (d.getFullYear() !== nowY ? d.getFullYear() + '年' : '') +
      (d.getMonth() + 1) + '月' + d.getDate() + '日';
  }

  function trendDayIso(ts, mmdd) {
    if (ts != null && ts !== '' && !isNaN(Number(ts))) {
      var d = new Date(Number(ts) * 1000);
      return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    }
    return mmdd ? (new Date().getFullYear() + '-' + mmdd) : '';
  }

  function positionAlertTrendTip(e) {
    if (!alertTrendTipEl) alertTrendTipEl = byId('alertTrendTip');
    if (!alertTrendTipEl) return;
    var x = e.clientX;
    var y = e.clientY - 14;
    var half = Math.max(58, alertTrendTipEl.offsetWidth / 2 + 4);
    x = Math.max(half, Math.min(window.innerWidth - half, x));
    if (y < 40) y = e.clientY + 26;
    alertTrendTipEl.style.left = x + 'px';
    alertTrendTipEl.style.top = y + 'px';
  }

  function showAlertTrendTip(bar, e) {
    if (!alertTrendTipEl) alertTrendTipEl = byId('alertTrendTip');
    if (!alertTrendTipEl || !bar) return;
    var cnt = Number(bar.dataset.count) || 0;
    var today = bar.dataset.today === '1';
    var date = bar.dataset.date || '';
    var txt = (date || '—') + (today ? ' · 今天' : '') + ' · ' + (cnt ? cnt + ' 条告警' : '无告警');
    alertTrendTipEl.textContent = txt;
    alertTrendTipEl.setAttribute('data-state', cnt ? 'alert' : 'ok');
    alertTrendTipEl.setAttribute('data-l', String(Number(bar.dataset.l) || 0));
    alertTrendTipEl.classList.add('on');
    alertTrendTipEl.setAttribute('aria-hidden', 'false');
    if (e && typeof e.clientX === 'number') positionAlertTrendTip(e);
    else {
      var r = bar.getBoundingClientRect();
      positionAlertTrendTip({ clientX: r.left + r.width / 2, clientY: r.top });
    }
  }

  function hideAlertTrendTip() {
    if (!alertTrendTipEl) return;
    alertTrendTipEl.classList.remove('on');
    alertTrendTipEl.setAttribute('aria-hidden', 'true');
    var barsEl = byId('alertTrendBars');
    if (barsEl) {
      barsEl.classList.remove('hovering');
      $$('.al-tbar.hot', barsEl).forEach(function (b) { b.classList.remove('hot'); });
    }
  }

  function renderAlertTrend(daily) {
    var host = byId('alertTrend');
    var barsEl = byId('alertTrendBars');
    var metaEl = byId('alertTrendMeta');
    var axisEl = byId('alertTrendAxis');
    var emptyEl = byId('alertTrendEmpty');
    if (!host || !barsEl) return;
    host.hidden = false;
    var hasAny = !!(daily && daily.length) &&
      daily.some(function (d) { return (Number(d.count) || 0) > 0; });
    if (!hasAny) {
      host.classList.add('is-empty');
      if (metaEl) setText('alertTrendMeta', state.alertsLoading ? '正在读取每日分布…' : '近 30 天无告警');
      if (barsEl._html !== '') { barsEl.innerHTML = ''; barsEl._html = ''; }
      hideAlertTrendTip();
      if (axisEl) setHTMLCached('alertTrendAxis', '');
      if (emptyEl) {
        setHTMLCached('alertTrendEmpty', state.alertsLoading
          ? emptyStateHtml('正在读取每日分布…', '读取完成后这里会显示近 30 天每天的告警条数。')
          : emptyStateHtml('近 30 天没有告警',
            '规则触发后会在这里显示每日条数；年度日历可查看全年分布。',
            '<span class="al-empty-acts"><button type="button" class="link" data-empty-act="calendar">查看全年日历</button>' +
            '<button type="button" class="link" data-empty-act="rules">' + rulesCountText() + '</button></span>'));
      }
      return;
    }
    host.classList.remove('is-empty');
    if (emptyEl && emptyEl._html) { emptyEl.innerHTML = ''; emptyEl._html = ''; }
    var n = daily.length;
    // 始终按真实每日绘制：范围越大柱子越密，不做周聚合（否则 180 天 / 1 年只剩粗块）
    var gap = n <= 45 ? 3 : (n <= 90 ? 2 : (n <= 180 ? 1 : 0));
    var dayMax = 0, dayPeak = null;
    daily.forEach(function (d) {
      var c = Number(d.count) || 0;
      if (c > dayMax) { dayMax = c; dayPeak = d; }
    });
    var metaTxt = dayMax > 0
      ? '单日最多 ' + dayMax + ' 条 · ' + fmtDayLabel(dayPeak.ts, dayPeak.date)
      : '范围内暂无告警';
    if (metaEl) setText('alertTrendMeta', metaTxt);
    var ariaTxt = '每日告警分布（按天，共 ' + n + ' 天）· ' + metaTxt;
    if (barsEl._aria !== ariaTxt) {
      barsEl._aria = ariaTxt;
      barsEl.setAttribute('aria-label', ariaTxt);
    }
    var styleSig = n + ':' + gap;
    if (barsEl._styleSig !== styleSig) {
      barsEl._styleSig = styleSig;
      barsEl.style.setProperty('--n', String(n));
      barsEl.style.setProperty('--tg', gap + 'px');
    }
    var html = daily.map(function (d, idx) {
      var c = Number(d.count) || 0;
      var pct = c > 0 ? Math.max(8, Math.round(c / dayMax * 100)) : 0;
      var isToday = idx === daily.length - 1;
      var iso = trendDayIso(d.ts, d.date);
      return '<span class="al-tbar' + (c ? ' has' : '') + (isToday ? ' is-today' : '') + '"' +
        ' data-date="' + esc(iso) + '" data-count="' + c + '" data-l="' + heatLevel(c) + '"' +
        ' data-today="' + (isToday ? '1' : '0') + '">' +
        '<i style="height:' + pct + '%"></i></span>';
    }).join('');
    var barsChanged = setHTMLCached('alertTrendBars', html);
    if (barsChanged) hideAlertTrendTip();
    // 底部日期轴：首 / 中 / 尾
    if (axisEl) {
      var first = daily[0], last = daily[daily.length - 1];
      var mid = daily[Math.floor((daily.length - 1) / 2)];
      var axisHtml = '<span>' + esc(fmtAxisDay(first.ts)) + '</span><span>' + esc(fmtAxisDay(mid.ts)) +
        '</span><span>' + esc(fmtAxisDay(last.ts)) + '</span>';
      setHTMLCached('alertTrendAxis', axisHtml);
    }
  }

  function renderAlertsPage() {
    var snap = state.snapshot;
    if (!snap || snap.loading) return;
    var a = snap.alerts || {};
    var full = (state.alerts && state.alerts.days === state.alertRange &&
      state.alertsFilterKey === alertFilterKey()) ? state.alerts : null;
    // 总览固定「近 30 天」口径：取快照数据，不随记录表范围控件漂移
    var ovSummary = a.summary || (full && full.days === 30 ? full.summary : null);
    var ovDaily = (a.daily && a.daily.length) ? a.daily
      : (full && full.days === 30 ? full.daily : null);
    var sevCounts = a.severity_counts || (full && full.days === 30 ? full.severity_counts : null);
    var events = full ? (full.events || []) : [];
    var now = snap.ts || Math.floor(Date.now() / 1000);

    setText('alertKicker', '告警 · 近 30 天');

    var worthEl = byId('alWorth');
    var ongoingEl = byId('alOngoing');
    if (ovSummary) {
      setText('alertTotal', ovSummary.total != null ? String(ovSummary.total) : '—');
      if (ovSummary.last_event_ts != null) {
        var subParts = [(ovSummary.days_with_events || 0) + ' 天有告警'];
        subParts.push('最近告警 ' + timeAgo(ovSummary.last_event_ts, now));
        setText('alertSub', subParts.join(' · '));
      } else {
        setText('alertSub', '近 30 天内暂无告警记录');
      }
      setText('alWorth', String(ovSummary.worth_count != null ? ovSummary.worth_count : 0));
      setText('alOngoing', String(ovSummary.ongoing != null ? ovSummary.ongoing : 0));
      setText('al24', String(ovSummary.last_24h != null ? ovSummary.last_24h : 0));
      if (worthEl) worthEl.classList.toggle('is-hot', (Number(ovSummary.worth_count) || 0) > 0);
      if (ongoingEl) ongoingEl.classList.toggle('is-warn', (Number(ovSummary.ongoing) || 0) > 0);
    } else {
      setText('alertTotal', '—');
      setText('alertSub', state.alertsError ? '告警记录读取失败' : '正在读取近 30 天告警记录…');
      setText('alWorth', '—');
      setText('alOngoing', '—');
      setText('al24', '—');
      if (worthEl) worthEl.classList.remove('is-hot');
      if (ongoingEl) ongoingEl.classList.remove('is-warn');
    }
    if (sevCounts) {
      setText('alSevCritical', String(sevCounts.critical != null ? sevCounts.critical : 0));
      setText('alSevSevere', String(sevCounts.severe != null ? sevCounts.severe : 0));
      setText('alSevWarning', String(sevCounts.warning != null ? sevCounts.warning : 0));
    } else {
      setText('alSevCritical', '—');
      setText('alSevSevere', '—');
      setText('alSevWarning', '—');
    }
    var ongoingEv = null;
    var worthList = a.worth || [];
    worthList.concat(events).some(function (e) {
      if (e.status === 'ongoing') { ongoingEv = e; return true; }
      return false;
    });
    setText('alOngoingSub', ongoingEv ? (ongoingEv.title || ongoingEv.subject || '持续中') : (ovSummary ? '当前无持续告警' : '—'));

    renderAlertTrend(ovDaily);
    renderHeatmap();
    renderHeatYearBtn();
    if (state.rules && state.rules.length) renderRules(state.rules);

    renderAlertRecords();
    renderAlertFilters();
  }

  // 记录表就地渲染：只重绘记录区（总览 / 日历 / 规则不参与，切换不再整页重绘）
  function renderAlertRecords() {
    if (state.currentPage !== 'alerts') return;
    var snap = state.snapshot;
    if (!snap || snap.loading) return;
    var payload = state.alerts;
    var fresh = !!(payload && payload.days === state.alertRange &&
      state.alertsFilterKey === alertFilterKey());
    var events = (payload && payload.events) || [];
    var loading = !!state.alertsLoading;
    // 请求卡住超过 20s 时不再保持「更新中」，避免界面停在变暗状态
    if (loading && state.alertsLoadingAt && Date.now() - state.alertsLoadingAt > 20000) loading = false;
    var filterOn = alertFilterActive();
    var rangeTxt = alertRangeText(state.alertRange);
    var now = snap.ts || Math.floor(Date.now() / 1000);
    var html = '<div class="trow t-th" aria-hidden="true"><span>事件</span><span>时间</span><span class="tnum">类别</span>' +
      '<span>严重程度</span><span class="tnum">峰值</span><span class="tnum">持续</span><span>状态</span></div>';
    var errEl = byId('alertError');
    if (errEl) {
      if (state.alertsError && payload) {
        errEl.innerHTML = '<span>告警记录更新失败：' + esc(state.alertsError) + '</span>' +
          '<button type="button" class="link" data-empty-act="retry-alerts">重试</button>';
        errEl.hidden = false;
      } else {
        errEl.hidden = true;
        errEl.innerHTML = '';
      }
    }
    if (!events.length) {
      if (state.alertsError && !payload) {
        html += emptyStateHtml('告警记录读取失败', state.alertsError,
          '<span class="al-empty-acts"><button type="button" class="link" data-empty-act="retry-alerts">重试</button></span>');
      } else if (loading && !payload) {
        html += emptyStateHtml('正在读取告警记录…', '读取完成后这里会按时间倒序列出记录。');
      } else if (filterOn) {
        html += emptyStateHtml('当前筛选下没有告警记录',
          '请调整类别、年份或月份，或扩大时间范围。',
          '<span class="al-empty-acts"><button type="button" class="link" data-empty-act="clear">清除筛选</button></span>');
      } else {
        html += emptyStateHtml(rangeTxt + '内没有告警记录',
          '温度、CPU、内存、磁盘写入、网络、硬盘温度与健康、存储容量或阵列达到规则阈值后，会记录在这里。',
          '<span class="al-empty-acts"><button type="button" class="link" data-empty-act="calendar">查看全年日历</button>' +
          '<button type="button" class="link" data-empty-act="rules">' + rulesCountText() + '</button></span>');
      }
    } else {
      html += events.map(function (ev) {
        var v = ruleVisual(ev.rule);
        var ongoing = ev.status === 'ongoing';
        var pill = ongoing
          ? '<span class="pill warn"><i></i>持续中</span>'
          : '<span class="pill is-ended"><i></i>已恢复</span>';
        var titleTxt = ev.title || ruleNameById(ev.rule);
        var focusDay = !!(state.alertFocusDate && alertDateStr(ev.started_at) === state.alertFocusDate);
        var recOnly = !!ev.record_only;
        return '<div class="trow' + (ongoing ? ' is-ongoing' : '') + (focusDay ? ' is-focusday' : '') +
          (recOnly ? ' is-reconly' : '') +
          '" data-entity="' + esc(ent('alert', ev.id)) + '" role="button" tabindex="0">' +
          '<span class="tname"><span class="tavatar ' + v.cls + '" aria-hidden="true"><svg class="ic" aria-hidden="true"><use href="#' + v.icon + '"/></svg></span>' +
          '<span class="al-ev-title" title="' + esc(titleTxt) + '">' + esc(titleTxt) + '</span>' +
          (recOnly ? '<span class="tag rec-only">仅记录</span>' : '') +
          (dispositionOf(ev) === 'recovered' ? '' : ackBadgeHtml(ev)) + '</span>' +
          '<span class="al-time" title="' + esc(fmtAlertTimeFull(ev.started_at)) + '">' + esc(fmtAlertTime(ev.started_at, now)) + '</span>' +
          '<span class="tnum">' + esc(ruleCategoryLabel(ev.rule)) + '</span>' +
          '<span>' + sevBadge(ev.severity) + '</span>' +
          '<span class="tnum">' + esc(fmtRuleVal(ev.peak, ev.unit)) + '</span>' +
          '<span class="tnum">' + esc(fmtDurationShort(ev.duration_seconds)) + '</span>' +
          '<span>' + pill + '</span></div>';
      }).join('');
    }
    setHTMLCached('alertRows', html);
    // 旧结果留在原地做底图，新结果到达后就地替换（不整页重绘）
    setAlertsUpdating(loading && !fresh);
    var totalForPager = 0;
    if (payload) {
      totalForPager = payload.filtered_total != null ? Number(payload.filtered_total)
        : (payload.summary && payload.summary.total != null ? Number(payload.summary.total) : 0);
    }
    renderAlertPager(totalForPager, state.alertPageSize, state.alertPage);
  }

  function setAlertsUpdating(on) {
    var card = byId('alertTableCard');
    if (!card) return;
    card.classList.toggle('is-updating', !!on);
  }

  // 记录行的本地日期（用于日历下钻后高亮当天）
  function alertDateStr(ts) {
    if (ts == null || ts === '' || isNaN(Number(ts))) return '';
    var d = new Date(Number(ts) * 1000);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  // 四态处置：pending 待处理 / watching 长期关注 / handled 已处理 / recovered 已恢复
  var DISPOSITION_LABELS = {
    pending: '待处理', watching: '长期关注', handled: '已处理', recovered: '已恢复'
  };
  var SNOOZE_OPTIONS = [
    { minutes: 30, label: '30 分钟后' },
    { minutes: 120, label: '2 小时后' },
    { minutes: 1440, label: '明天' }
  ];
  function dispositionOf(ev) {
    if (!ev) return 'pending';
    var d = ev.disposition;
    if (d === 'dismissed') d = 'handled';
    else if (d === 'pinned') d = 'watching';
    if (d && DISPOSITION_LABELS[d]) return d;
    if (ev.status === 'resolved') return 'recovered';
    if (ev.ack_state === 'handled' || ev.ack_state === 'dismissed') return 'handled';
    if (ev.ack_state === 'watching' || ev.ack_state === 'pinned') return 'watching';
    return 'pending';
  }
  function snoozeUntil(ev) {
    return (ev && ev.snoozed_until) ? Number(ev.snoozed_until) : 0;
  }
  function isSnoozed(ev, now) {
    var t = snoozeUntil(ev);
    if (!t) return false;
    return !now || t > now;
  }
  function ackBadgeHtml(ev) {
    if (!ev) return '';
    var d = dispositionOf(ev);
    if (d === 'handled') return '<span class="tag">已处理</span>';
    if (d === 'watching') return '<span class="tag">长期关注</span>';
    if (d === 'recovered') return '<span class="tag">已恢复</span>';
    if (isSnoozed(ev)) return '<span class="tag">稍后提醒</span>';
    return '';
  }

  // 告警对象行：subject 与 kind 同名或 subject 已含 kind 时只显示一次，空 subject 回退 kind
  function alertObjectText(ev) {
    if (!ev) return '—';
    var subj = String(ev.subject || '').trim();
    var kind = alertKind(ev);
    if (!subj) return kind || '—';
    if (!kind) return subj;
    if (subj === kind) return subj;
    if (subj.indexOf(kind) !== -1) return subj;
    return subj + ' · ' + kind;
  }

  function ackStateLabel(ev) {
    if (!ev) return '—';
    var d = dispositionOf(ev);
    if (d === 'handled') return '已处理';
    if (d === 'watching') return '长期关注';
    if (d === 'recovered') return '已恢复';
    if (isSnoozed(ev)) return '稍后提醒中';
    return ev.read ? '已读' : '未读';
  }

  function mapKnownEvents(id, fn) {
    var sid = String(id);
    function each(list) {
      if (!list || !list.length) return;
      list.forEach(function (ev) {
        if (ev && String(ev.id) === sid) fn(ev);
      });
    }
    each(state.attention);
    if (state.snapshot && state.snapshot.alerts) {
      each(state.snapshot.alerts.attention);
      each(state.snapshot.alerts.worth);
      each(state.snapshot.alerts.recent);
    }
    if (state.alerts) {
      each(state.alerts.events);
      each(state.alerts.attention);
      each(state.alerts.worth);
    }
    if (state.notifs && state.notifs.items) each(state.notifs.items);
  }

  function setAlertState(id, st, opts) {
    if (id == null || !st) return Promise.resolve(null);
    opts = opts || {};
    if (state.admin === false) {
      showFlash('只有管理员可以处置告警');
      return Promise.resolve(null);
    }
    var beforeDisp = 'pending';
    var beforeSeen = false;
    mapKnownEvents(id, function (ev) {
      if (!beforeSeen) { beforeDisp = dispositionOf(ev); beforeSeen = true; }
    });
    var body = { id: Number(id), state: st };
    if (st === 'snoozed') body.snooze_minutes = Number(opts.minutes) || 30;
    return api('api/alerts/state', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then(function (res) {
      var ack = (st === 'handled' || st === 'watching') ? st : null;
      var readNow = st === 'cleared' ? !!(res && res.read) : true;
      var prevDisp = null;
      var prevSeen = false;
      var disp = (res && res.disposition) ? res.disposition : null;
      mapKnownEvents(id, function (ev) {
        if (!prevSeen) { prevDisp = dispositionOf(ev); prevSeen = true; }
        if (ack) ev.ack_state = ack;
        else if (st === 'cleared') ev.ack_state = null;
        ev.disposition = disp || (st === 'handled' ? 'handled'
          : (st === 'watching' ? 'watching'
            : (st === 'snoozed' ? (prevDisp === 'watching' ? 'watching' : 'pending') : 'pending')));
        ev.snoozed_until = (res && res.snoozed_until) ? Number(res.snoozed_until)
          : (st === 'snoozed' ? Math.floor(Date.now() / 1000) + (body.snooze_minutes * 60) : null);
        ev.read = readNow;
        if (readNow) {
          if (!ev.read_at) ev.read_at = Math.floor(Date.now() / 1000);
        } else {
          ev.read_at = null;
        }
      });
      state.popupShown[String(id)] = true;
      if (res && res.unread_count != null) {
        state.unreadCount = Math.max(0, Number(res.unread_count) || 0);
        state.unreadAt = Date.now();
        if (state.snapshot && state.snapshot.alerts) state.snapshot.alerts.unread_count = state.unreadCount;
        if (state.alerts) state.alerts.unread_count = state.unreadCount;
        state.notifs.unread_count = state.unreadCount;
      }
      if (res && res.pending_count != null) {
        state.pendingCount = Math.max(0, Number(res.pending_count) || 0);
        if (state.snapshot && state.snapshot.alerts) state.snapshot.alerts.pending_count = state.pendingCount;
      }
      updateBellPending(state.pendingCount);
      updateBellUnread(state.unreadCount);
      updateAlertBlink();
      renderAlertRecords();
      if (state.currentPage === 'overview' && state.snapshot) nudgeSnapshot();
      if (state.notifOpen) renderNotifications();
      if (drawerOpen && lastDrawerData && lastDrawerData.kind === 'alert' &&
          lastDrawerData.event && String(lastDrawerData.event.id) === String(id)) {
        lastDrawerData.event.ack_state = ack;
        lastDrawerData.event.disposition = disp || lastDrawerData.event.disposition;
        lastDrawerData.event.snoozed_until = (res && res.snoozed_until) || null;
        lastDrawerData.event.read = readNow;
        if (!readNow) lastDrawerData.event.read_at = null;
        renderDrawer(lastDrawerData);
      }
      var flashMsg = '';
      if (st === 'handled') flashMsg = '已标记为已处理，该告警不再提醒';
      else if (st === 'watching') flashMsg = '已设为长期关注，保留在待办中';
      else if (st === 'snoozed') {
        var opt = null;
        for (var i = 0; i < SNOOZE_OPTIONS.length; i++) {
          if (SNOOZE_OPTIONS[i].minutes === body.snooze_minutes) opt = SNOOZE_OPTIONS[i];
        }
        flashMsg = (opt ? opt.label : '稍后') + '再提醒这条告警';
      } else if (st === 'cleared') {
        flashMsg = prevDisp === 'watching' ? '已取消长期关注' : '已恢复提醒';
      }
      // 5 秒撤销条：只对改变处置 / 稍后提醒状态的动作提供撤销
      var undoTo = null;
      var undoMsg = '';
      if (st === 'handled' && beforeDisp !== 'handled') {
        undoTo = beforeDisp === 'watching' ? 'watching' : 'cleared';
        undoMsg = '已标记为处理';
      } else if (st === 'watching' && beforeDisp !== 'watching') {
        undoTo = beforeDisp === 'handled' ? 'handled' : 'cleared';
        undoMsg = '已设为长期关注';
      } else if (st === 'snoozed') {
        undoTo = beforeDisp === 'watching' ? 'watching' : (beforeDisp === 'handled' ? 'handled' : 'cleared');
        undoMsg = '已设置稍后提醒';
      } else if (st === 'cleared' && (beforeDisp === 'watching' || beforeDisp === 'handled')) {
        undoTo = beforeDisp;
        undoMsg = beforeDisp === 'watching' ? '已取消长期关注' : '已恢复提醒';
      }
      if (opts.fromUndo) {
        showFlash('已撤销');
      } else if (undoTo && byId('undoBar')) {
        showUndo(undoMsg, function () {
          setAlertState(id, undoTo, { fromUndo: true, minutes: opts.minutes });
        });
      } else if (flashMsg) {
        showFlash(flashMsg);
      }
      return res;
    }).catch(function (err) {
      if (err && err.status === 403) {
        state.admin = false;
        renderSettingsState();
      }
      showFlash((err && err.message) || '操作失败');
      return null;
    });
  }

  function criticalBlinkActive() {
    // 只有「待处理」且未被稍后提醒的故障 / 严重级持续告警才脉冲：
    // 已处理、长期关注、稍后提醒都不再提醒
    var lists = [];
    if (state.snapshot && state.snapshot.alerts) lists.push(state.snapshot.alerts.attention || []);
    if (state.alerts) lists.push(state.alerts.attention || []);
    var now = (state.snapshot && state.snapshot.ts) || Math.floor(Date.now() / 1000);
    for (var i = 0; i < lists.length; i++) {
      var list = lists[i];
      for (var j = 0; j < list.length; j++) {
        var ev = list[j];
        if (!ev) continue;
        if (!isTopSeverity(ev.severity)) continue;
        if (ev.status !== 'ongoing') continue;
        if (dispositionOf(ev) !== 'pending') continue;
        if (isSnoozed(ev, now)) continue;
        return true;
      }
    }
    return false;
  }

  function updateAlertBlink() {
    var on = criticalBlinkActive();
    var bellOn = (state.pendingCount || 0) > 0;
    // 循环脉冲预算：一屏只保留一处脉冲——铃铛在闪时，告警页签不再同时闪
    var tabOn = on && !bellOn && state.currentPage !== 'alerts';
    $$('.nav .seg[data-page="alerts"], .mtab[data-page="alerts"]').forEach(function (el) {
      setClassIf(el, 'is-blinking', tabOn);
    });
    var bell = byId('bellBtn');
    if (bell) setClassIf(bell, 'is-blinking', bellOn);
  }

  // 恢复回音：条件消失的事件给一句正反馈，并自动关掉对应的紧急弹框
  function handleRecovered(alerts) {
    var list = (alerts && alerts.recently_recovered) || [];
    if (!state.recoveredInit) {
      // 首次拿到快照时静默登记，避免把历史事件当成“刚刚恢复”
      state.recoveredInit = true;
      for (var i = 0; i < list.length; i++) state.recoveredSeen[String(list[i].id)] = true;
      return;
    }
    for (var j = 0; j < list.length; j++) {
      var ev = list[j];
      if (!ev) continue;
      var key = String(ev.id);
      if (state.recoveredSeen[key]) continue;
      state.recoveredSeen[key] = true;
      if (state.alertModalOpen && state.alertModalEvent &&
          String(state.alertModalEvent.id) === key) {
        closeAlertModal();
      }
      showFlash('「' + (ev.title || ruleNameById(ev.rule) || '告警') + '」已恢复 · 持续 ' +
        fmtDurationShort(ev.duration_seconds));
    }
  }

  // 告警的主动作：去看出问题的东西
  function alertAction(ev) {
    var rule = ev && ev.rule;
    var sid = (ev && ev.subject_id) || '';
    if (rule === 'array_degraded') return { label: '查看阵列', page: 'storage', kind: 'array', target: sid };
    if (rule === 'disk_health') return { label: '查看硬盘', page: 'storage', kind: 'disk', target: sid };
    if (rule === 'disk_temp') return { label: '查看硬盘', page: 'storage', kind: 'disk', target: sid };
    if (rule === 'storage_cap') return { label: '查看存储空间', page: 'storage', kind: 'pool', target: sid };
    if (rule === 'temp_high') return { label: '查看温度', page: 'sensors' };
    if (rule === 'mem_low') return { label: '查看内存', page: 'memory' };
    if (rule === 'cpu_high') return { label: '查看 CPU', page: 'cpu' };
    if (rule === 'disk_write') return { label: '查看磁盘', page: 'storage' };
    if (rule === 'net_io') return { label: '查看网络', page: 'network' };
    return { label: '查看详情', page: 'alerts' };
  }

  // 阵列可能独立成卡，也可能内嵌在某个存储空间卡里：两种都定位到并高亮
  function focusStorageArray(name) {
    var cards = $$('#storagePools .poolcard');
    var target = null;
    cards.forEach(function (c) {
      if (c.dataset.poolId === String(name)) target = c;
    });
    if (!target) {
      $$('#storagePools .pool-array .pa-name').forEach(function (n) {
        if (!target && n.textContent && n.textContent.trim() === String(name) && n.closest) {
          target = n.closest('.poolcard');
        }
      });
    }
    if (!target) {
      showFlash('没有在存储页找到「' + name + '」，可到存储页查看阵列状态');
      return;
    }
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (target.scrollIntoView) {
      target.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
    }
    target.classList.add('is-flash');
    setTimeout(function () { target.classList.remove('is-flash'); }, 1400);
  }

  function goToAlertTarget(ev) {
    var act = alertAction(ev);
    if (act.page && PAGES.indexOf(act.page) !== -1 && act.page !== state.currentPage) {
      showPage(act.page);
    }
    if (act.kind === 'disk' && act.target) {
      openDrawer('disk', act.target);
      return;
    }
    if (act.kind === 'array' && act.target) {
      focusStorageArray(act.target);
      return;
    }
    if (act.kind === 'pool' && act.target) {
      jumpToPool(act.target);
    }
  }

  function openAlertModal(ev) {
    if (!ev) return;
    alertModalEl = alertModalEl || byId('alertModal');
    if (!alertModalEl) return;
    state.alertModalOpen = true;
    state.alertModalEvent = ev;
    rememberFocus('alertModal');
    var v = ruleVisual(ev.rule);
    var chip = byId('alertModalChip');
    if (chip) {
      chip.className = 'chip ' + v.cls;
      var use = chip.querySelector('use');
      if (use) use.setAttribute('href', '#' + v.icon);
    }
    setText('alertModalTitle', ev.title || ruleNameById(ev.rule) || '紧急告警');
    var now = (state.snapshot && state.snapshot.ts) || Math.floor(Date.now() / 1000);
    var metaBits = [];
    var objText = alertObjectText(ev);
    if (objText && objText !== '—') metaBits.push(objText);
    metaBits.push('持续 ' + fmtDurationShort(ev.duration_seconds));
    if (isSnoozed(ev, now)) metaBits.push('稍后提醒中');
    metaBits.push('开始于 ' + timeAgo(ev.started_at, now));
    setText('alertModalMeta', metaBits.filter(Boolean).join(' · '));
    setText('alertModalDesc', ev.detail || ((ev.title || ruleNameById(ev.rule)) + '达到规则阈值，目前仍在持续。'));
    var rows = [
      ['当前峰值', fmtRuleVal(ev.peak, ev.unit)],
      ['规则阈值', fmtRuleVal(ev.threshold, ev.unit)],
      ['规则', ruleNameById(ev.rule)],
      ['处置状态', DISPOSITION_LABELS[dispositionOf(ev)] || '待处理']
    ];
    setHTML('alertModalRows', rows.map(function (r) {
      return '<div class="am-row"><span>' + esc(r[0]) + '</span><b>' + esc(r[1]) + '</b></div>';
    }).join(''));
    var goBtn = byId('alertModalGo');
    if (goBtn) {
      var act = alertAction(ev);
      goBtn.hidden = false;
      goBtn.textContent = act.label + ' →';
      goBtn.setAttribute('data-alert-go', '1');
    }
    alertModalEl.hidden = false;
    requestAnimationFrame(function () { alertModalEl.classList.add('on'); });
    focusInto(alertModalEl);
  }

  function closeAlertModal() {
    if (!state.alertModalOpen || !alertModalEl) return;
    state.alertModalOpen = false;
    state.alertModalEvent = null;
    alertModalEl.classList.remove('on');
    setTimeout(function () { if (!state.alertModalOpen && alertModalEl) alertModalEl.hidden = true; }, 280);
    restoreFocus('alertModal');
  }

  function maybeShowAlertModal(alerts) {
    if (state.alertModalOpen || state.tourOpen || state.dialogOpen) return;
    if (state.firstRunOpen || state.shareOpen || state.moreOpen || state.conclOpen) return;
    if (!state.onboardingSeen) return;
    // D4：非管理员不能处置告警，不自动弹紧急框（铃铛、首屏与告警页仍可见）
    if (state.admin === false) return;
    var list = (alerts && alerts.attention) || state.attention || [];
    var now = (state.snapshot && state.snapshot.ts) || Math.floor(Date.now() / 1000);
    for (var i = 0; i < list.length; i++) {
      var ev = list[i];
      if (!ev) continue;
      if (!isTopSeverity(ev.severity) || ev.status !== 'ongoing') continue;
      // 只有「待处理」且没有稍后提醒的告警才打断
      if (dispositionOf(ev) !== 'pending') continue;
      if (isSnoozed(ev, now)) continue;
      if (state.popupShown[String(ev.id)]) continue;
      state.popupShown[String(ev.id)] = true;
      openAlertModal(ev);
      return;
    }
  }

