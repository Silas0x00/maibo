  // ---------- 自绘选择器浮层（替代原生 select / date） ----------

  var pickPop = null;
  var pickTrigger = null;
  var pickItems = [];
  var pickIndex = 0;

  function closePickPop(restoreFocus) {
    if (!pickPop) return;
    if (pickPop.parentNode) pickPop.parentNode.removeChild(pickPop);
    pickPop = null;
    pickItems = [];
    pickIndex = 0;
    if (pickTrigger) {
      pickTrigger.setAttribute('aria-expanded', 'false');
      if (restoreFocus !== false && pickTrigger.focus) {
        try { pickTrigger.focus(); } catch (e) {}
      }
      pickTrigger = null;
    }
  }

  function positionPickPop(trigger, pop) {
    if (!trigger || !pop) return;
    var r = trigger.getBoundingClientRect();
    var w = pop.offsetWidth || 220;
    var h = pop.offsetHeight || 180;
    var left = r.right - w;
    if (left < 8) left = 8;
    if (left + w > window.innerWidth - 8) left = Math.max(8, window.innerWidth - 8 - w);
    var top = r.bottom + 6;
    if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 6);
    pop.style.left = Math.round(left) + 'px';
    pop.style.top = Math.round(top) + 'px';
  }

  function collectPickItems(pop) {
    pickItems = Array.prototype.slice.call(pop.querySelectorAll('[data-pick-val]'));
    pickIndex = 0;
    for (var i = 0; i < pickItems.length; i++) {
      if (pickItems[i].classList.contains('on')) pickIndex = i;
    }
  }

  function refreshPickPop(html) {
    if (!pickPop) return;
    pickPop.innerHTML = html;
    collectPickItems(pickPop);
    positionPickPop(pickTrigger, pickPop);
  }

  // 打开浮层；同一触发器再次调用即收起。选项统一用 data-pick-val 标注取值。
  function openPickPop(trigger, buildHtml, onPick, opts) {
    if (!trigger) return;
    if (pickPop && pickTrigger === trigger) { closePickPop(true); return; }
    closePickPop(false);
    pickTrigger = trigger;
    trigger.setAttribute('aria-expanded', 'true');
    var pop = document.createElement('div');
    pop.className = 'pick-pop' + (opts && opts.className ? ' ' + opts.className : '');
    pop.setAttribute('role', 'listbox');
    document.body.appendChild(pop);
    pickPop = pop;
    refreshPickPop(buildHtml());
    positionPickPop(trigger, pop);
    if (pickItems.length) {
      var firstOpt = pickItems[pickIndex] || pickItems[0];
      if (firstOpt && firstOpt.focus) {
        try { firstOpt.focus({ preventScroll: true }); } catch (e) { try { firstOpt.focus(); } catch (focusErr) {} }
      }
    }
    pop.addEventListener('click', function (e) {
      var opt = e.target && e.target.closest ? e.target.closest('[data-pick-val]') : null;
      if (!opt || !pop.contains(opt)) return;
      e.preventDefault();
      var val = opt.getAttribute('data-pick-val');
      closePickPop(true);
      if (onPick) onPick(val, opt);
    });
  }

  function heatYearsList() {
    var hm = state.heatmap;
    var years = (hm && hm.years && hm.years.length) ? hm.years
      : ((state.heatYears && state.heatYears.length) ? state.heatYears : null);
    if (!years || !years.length) {
      var cur = Number(state.heatmapYear || (hm && hm.year) || new Date().getFullYear());
      years = [{ year: cur, total: 0 }];
    }
    return years;
  }

  // 某年 12 个月的告警条数（用于年份浮层的月度强度条与月份浮层的计数）
  function heatMonthsOfYear(year) {
    var hm = state.heatmap;
    var list = (hm && hm.year_months) ? hm.year_months : null;
    if (!list || !list.length) return null;
    for (var i = 0; i < list.length; i++) {
      if (Number(list[i].year) === Number(year)) return list[i].months || null;
    }
    return null;
  }

  function yearOptionHtml(y, selected, months) {
    var counts = months || [];
    var max = 0;
    for (var i = 0; i < counts.length; i++) {
      if (Number(counts[i]) > max) max = Number(counts[i]);
    }
    var bars = '';
    for (var m = 0; m < 12; m++) {
      var c = Number(counts[m]) || 0;
      var p = 0;
      if (c > 0) p = max > 0 ? Math.max(18, Math.round(c / max * 100)) : 18;
      bars += '<i style="--p:' + p + '%"></i>';
    }
    return '<button type="button" class="pick-opt' + (selected ? ' on' : '') + '" role="option"' +
      ' aria-selected="' + (selected ? 'true' : 'false') + '" data-pick-val="' + esc(y.year) + '">' +
      '<span class="po-main"><span class="po-year">' + esc(y.year) + ' 年</span>' +
      '<span class="po-count">' + (Number(y.total) || 0) + ' 条</span></span>' +
      '<span class="po-bars" aria-hidden="true">' + bars + '</span></button>';
  }

  function heatYearPopHtml() {
    var years = heatYearsList();
    var cur = Number(state.heatmapYear || (state.heatmap && state.heatmap.year) || new Date().getFullYear());
    if (!years.length) return '<div class="gh-empty">暂无记录年份</div>';
    return '<div class="pick-list">' + years.map(function (y) {
      return yearOptionHtml(y, Number(y.year) === cur, heatMonthsOfYear(y.year));
    }).join('') + '</div>';
  }

  function recordYearPopHtml() {
    var f = state.alertFilter || { cat: '', year: '', month: '' };
    var years = heatYearsList();
    return '<div class="pick-head"><span>按年份筛选记录</span>' +
      '<button type="button" class="pick-reset" data-pick-val="">全部年份</button></div>' +
      '<div class="pick-list">' + years.map(function (y) {
        return yearOptionHtml(y, String(f.year || '') === String(y.year), heatMonthsOfYear(y.year));
      }).join('') + '</div>';
  }

  function recordMonthPopHtml() {
    var f = state.alertFilter || { cat: '', year: '', month: '' };
    var year = String(f.year || state.heatmapYear || new Date().getFullYear());
    var months = heatMonthsOfYear(year) || [];
    var selM = f.month ? Number(f.month.slice(5, 7)) : 0;
    var cells = '';
    for (var m = 1; m <= 12; m++) {
      var c = Number(months[m - 1]) || 0;
      var on = selM === m;
      cells += '<button type="button" class="pm-cell' + (on ? ' on' : '') + (c ? '' : ' zero') + '"' +
        ' role="option" aria-selected="' + (on ? 'true' : 'false') + '" data-pick-val="' + m + '"' +
        ' aria-label="' + m + ' 月' + (c ? ' ' + c + ' 条告警' : ' 无告警记录') + '">' +
        '<span class="pm-m">' + m + '</span><span class="pm-c">' + (c ? c : '—') + '</span></button>';
    }
    return '<div class="pick-head"><span>' + esc(year) + ' 年</span>' +
      '<button type="button" class="pick-reset" data-pick-val="">全部月份</button></div>' +
      '<div class="pick-months">' + cells + '</div>';
  }

  function renderHeatYearBtn() {
    var textEl = byId('heatYearBtnText');
    var cur = Number(state.heatmapYear || (state.heatmap && state.heatmap.year) || new Date().getFullYear());
    if (textEl) {
      var txt = cur + ' 年';
      if (textEl.textContent !== txt) textEl.textContent = txt;
    }
  }

  function renderRecordYearBtn() {
    var textEl = byId('alertYearText');
    if (!textEl) return;
    var f = state.alertFilter || {};
    var txt = f.year ? (f.year + ' 年') : '全部年份';
    if (textEl.textContent !== txt) textEl.textContent = txt;
  }

  function renderRecordMonthBtn() {
    var textEl = byId('alertMonthText');
    if (!textEl) return;
    var f = state.alertFilter || {};
    var txt = f.month ? (Number(f.month.slice(5, 7)) + ' 月') : '全部月份';
    if (textEl.textContent !== txt) textEl.textContent = txt;
  }

  function heatRangeNoteText() {
    var el = byId('heatRangeNote');
    if (!el) return;
    var hm = state.heatmap;
    var txt;
    if (!hm) {
      txt = state.heatLoading ? '正在读取有记录范围…' : (state.heatError ? '读取失败' : '暂无记录范围');
    } else if (hm.range_from) {
      txt = '有记录：' + heatDateLabel(hm.range_from) + ' 起';
    } else {
      txt = '尚无告警记录';
    }
    if (el.textContent !== txt) el.textContent = txt;
  }

  function heatMonthOf(dateStr) {
    return Number(String(dateStr).slice(5, 7));
  }

  function heatDateLabel(dateStr) {
    var p = String(dateStr || '').split('-');
    if (p.length < 3) return dateStr || '—';
    return Number(p[1]) + '月' + Number(p[2]) + '日';
  }

  function setFact(id, main, sub) {
    var el = byId(id);
    if (!el) return;
    var html = esc(main) + (sub ? ' <small>' + esc(sub) + '</small>' : '');
    if (el._html === html) return;
    el._html = html;
    el.innerHTML = html;
  }

  function fmtQuietRange(from, to) {
    if (!from) return '';
    if (from === to) return heatDateLabel(from);
    var a = String(from).split('-'), b = String(to).split('-');
    if (a[1] === b[1]) return Number(a[1]) + '月' + Number(a[2]) + '日–' + Number(b[2]) + '日';
    return heatDateLabel(from) + '–' + heatDateLabel(to);
  }

  function setHeatFacts(f) {
    if (!f) {
      setFact('heatFactTotal', '—', '');
      setFact('heatFactActive', '—', '');
      setFact('heatFactPeak', '—', '');
      setFact('heatFactQuiet', '—', '');
      return;
    }
    setFact('heatFactTotal', String(f.total), '条');
    var pct = f.daysCount ? (f.activeDays / f.daysCount * 100) : 0;
    var pctTxt = f.activeDays > 0 ? (pct < 1 ? '<1%' : Math.round(pct) + '%') : '0%';
    setFact('heatFactActive', String(f.activeDays), '天 · 占已监测 ' + pctTxt);
    if (f.peak) setFact('heatFactPeak', String(f.peak.count), '条 · ' + heatDateLabel(f.peak.date));
    else setFact('heatFactPeak', '0', '条');
    if (f.quiet) setFact('heatFactQuiet', String(f.quiet.days), '天 · ' + fmtQuietRange(f.quiet.from, f.quiet.to));
    else setFact('heatFactQuiet', '0', '天 · 每天都有告警');
  }

  function renderHeatmap() {
    var grid = byId('heatGrid');
    if (!grid) return;
    var hm = state.heatmap;
    if (!hm) {
      setHeatFacts(null);
      heatRangeNoteText();
      if (state.heatError && !state.heatLoading) {
        var errSig = 'err|' + state.heatError;
        if (grid._sig !== errSig) {
          grid._sig = errSig;
          heatFxReset();
          grid.innerHTML = emptyStateHtml('年度告警日历读取失败', state.heatError,
            '<span class="al-empty-acts"><button type="button" class="link" data-empty-act="retry-heat">重试</button></span>');
        }
        return;
      }
      var emptyMsg = state.heatLoading ? '正在读取年度告警日历…' : '暂无年度告警数据';
      if (grid._sig !== 'empty|' + emptyMsg) {
        grid._sig = 'empty|' + emptyMsg;
        heatFxReset();
        grid.innerHTML = state.heatLoading
          ? '<div class="gh-empty">' + emptyMsg + '</div>'
          : emptyStateHtml('这一年还没有告警记录', '日历会显示有记录的第一天；也可先了解规则触发条件。',
            '<span class="al-empty-acts"><button type="button" class="link" data-empty-act="rules">' + rulesCountText() + '</button></span>');
      }
      return;
    }
    var year = Number(hm.year) || Number(hm.current_year) || new Date().getFullYear();
    heatRangeNoteText();
    var allDays = hm.days || [];
    if (!allDays.length) {
      setHeatFacts(null);
      var noMsg = year + ' 年暂无告警数据';
      if (grid._sig !== 'nodays|' + year) {
        grid._sig = 'nodays|' + year;
        heatFxReset();
        grid.innerHTML = emptyStateHtml(noMsg, '请更换年份，或先了解规则触发条件。',
          '<span class="al-empty-acts"><button type="button" class="link" data-empty-act="rules">' + rulesCountText() + '</button></span>');
      }
      return;
    }
    var total = Number(hm.total) || 0;
    var activeDays = 0, monitoredDays = 0, maxC = 0, peakDate = '';
    var quietBest = 0, quietBegin = -1, quietCur = 0, quietCurBegin = 0;
    allDays.forEach(function (d, i) {
      var c = Number(d.count) || 0;
      var mon = d.monitored !== false && !d.future;
      if (mon) {
        monitoredDays++;
        if (c > 0) {
          activeDays++;
          if (c > maxC) { maxC = c; peakDate = d.date; }
          quietCur = 0;
        } else {
          if (quietCur === 0) quietCurBegin = i;
          quietCur++;
          if (quietCur > quietBest) { quietBest = quietCur; quietBegin = quietCurBegin; }
        }
      } else {
        quietCur = 0;
      }
    });
    var quietEnd = quietBest ? quietBegin + quietBest - 1 : -1;
    setHeatFacts({
      total: total,
      activeDays: activeDays,
      daysCount: monitoredDays,
      peak: maxC > 0 ? { count: maxC, date: peakDate } : null,
      quiet: quietBest > 0 ? { days: quietBest, from: allDays[quietBegin].date, to: allDays[quietEnd].date } : null
    });

    // 按本地日历换算周几，避免 UTC 偏移
    function dowOf(dateStr) {
      var p = String(dateStr).split('-');
      var d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
      return (d.getDay() + 6) % 7; // 周一 = 0
    }
    var days = allDays;
    var lead = dowOf(days[0].date);
    var totalCells = lead + days.length;
    var weeks = Math.ceil(totalCells / 7);
    var nowDate = new Date();
    var todayStr = nowDate.getFullYear() + '-' + pad2(nowDate.getMonth() + 1) + '-' + pad2(nowDate.getDate());
    var sig = year + ':' + weeks + ':' + days.map(function (d) {
      return (Number(d.count) || 0) + (d.date === todayStr ? 't' : '') +
        (d.future ? 'f' : (d.monitored === false ? 'n' : '')) + (d.sev ? d.sev.charAt(0) : '');
    }).join(',');
    if (grid._sig === sig) {
      applyHeatFocusMonth();
      focusHeatDate();
      return;
    }
    grid._sig = sig;
    heatFxReset();

    var monthHtml = '';
    var lastWeek = -1;
    for (var m = 1; m <= 12; m++) {
      var firstIdx = -1;
      for (var i = 0; i < days.length; i++) {
        if (heatMonthOf(days[i].date) === m) { firstIdx = i; break; }
      }
      if (firstIdx < 0) continue;
      var weekIdx = Math.floor((lead + firstIdx) / 7);
      var nextIdx = -1;
      for (var j = firstIdx; j < days.length; j++) {
        if (heatMonthOf(days[j].date) !== m) { nextIdx = j; break; }
      }
      var endCell = nextIdx < 0 ? totalCells : (lead + nextIdx);
      var span = Math.max(1, Math.ceil(endCell / 7) - weekIdx);
      if (weekIdx <= lastWeek) continue;
      lastWeek = weekIdx;
      monthHtml += '<span class="gh-month' + (Number(state.heatFocusMonth) === m ? ' is-on' : '') +
        '" data-m="' + m + '" style="grid-column:' + (weekIdx + 1) + ' / span ' +
        Math.min(span, weeks - weekIdx) + '">' + m + ' 月</span>';
    }
    var dows = ['一', '', '三', '', '五', '', '日'];
    var dowsHtml = dows.map(function (t) { return '<span>' + t + '</span>'; }).join('');
    // 漫游 tabindex：整张年度网格只占一个 Tab 停靠点，方向键在日期之间移动
    var initIdx = days.length - 1;
    if (year === nowDate.getFullYear()) {
      for (var ti = 0; ti < days.length; ti++) {
        if (days[ti].date === todayStr) { initIdx = ti; break; }
      }
    } else {
      for (var pi = days.length - 1; pi >= 0; pi--) {
        if ((Number(days[pi].count) || 0) > 0) { initIdx = pi; break; }
      }
    }
    // 行语义：每周一行为 role=row（display:contents 不改变网格尺寸），整年 7 行 × 周列
    var rowsHtml = '';
    for (var rr = 0; rr < 7; rr++) {
      rowsHtml += '<div class="gh-row" role="row">';
      for (var cc = 0; cc < weeks; cc++) {
        var slot = cc * 7 + rr;
        var posStyle = ' style="grid-row:' + (rr + 1) + ';grid-column:' + (cc + 1) + '"';
        var dIdx = slot - lead;
        if (dIdx < 0 || dIdx >= days.length) {
          rowsHtml += '<span class="gh-cell is-blank" aria-hidden="true"' + posStyle + '></span>';
          continue;
        }
        var d = days[dIdx];
        var cnt = Number(d.count) || 0;
        var lv = heatLevel(cnt);
        var sev = d.sev || '';
        var future = !!d.future;
        var monitored = d.monitored !== false && !future;
        var cls = 'gh-cell';
        var cellState = '';
        if (future) { cellState = 'future'; cls += ' is-future'; }
        else if (!monitored) { cellState = 'na'; cls += ' is-na'; }
        else if (cnt > 0) { cellState = 'alert'; cls += ' is-alert'; }
        else { cellState = 'ok'; cls += ' is-ok'; }
        var sevTxt = sev ? (' · ' + sevLabel(sev)) : '';
        var tipTxt = future ? '未到' : (!monitored ? '未监测' : (cnt ? cnt + ' 条告警' + sevTxt : '无告警'));
        var title = d.date + ' · ' + tipTxt;
        var attrs = future
          ? ' role="gridcell" aria-label="' + esc(title) + '"'
          : ' role="gridcell" tabindex="' + (dIdx === initIdx ? '0' : '-1') + '" data-idx="' + dIdx +
            '" data-l="' + lv + '" data-date="' + esc(d.date) + '" data-count="' + cnt +
            '" data-state="' + cellState + '" data-sev="' + esc(sev) + '" aria-label="' + esc(title) + '"';
        rowsHtml += '<span class="' + cls + (d.date === todayStr ? ' is-today' : '') + '"' + attrs +
          ' aria-rowindex="' + (rr + 1) + '" aria-colindex="' + (cc + 1) + '"' + posStyle + '></span>';
      }
      rowsHtml += '</div>';
    }
    heatPinned = null;
    hideHeatTip(true);
    replaceHTML(grid, '<div class="gh-wrap" style="--gh-weeks:' + weeks + '">' +
      '<div class="gh-months">' + monthHtml + '</div>' +
      '<div class="gh-body">' +
        '<div class="gh-dows" aria-hidden="true">' + dowsHtml + '</div>' +
        '<div class="gh-cells" role="grid" aria-label="' + esc(year + ' 年每日告警日历') +
          '" aria-rowcount="7" aria-colcount="' + weeks + '">' + rowsHtml +
          '<span class="gh-ring" aria-hidden="true"></span></div>' +
      '</div>' +
    '</div>');
    heatFxMount();
    applyHeatFocusMonth();
    focusHeatDate();
  }

  // 日历月份高亮：只切类名，不重建 365 格
  function applyHeatFocusMonth() {
    var grid = byId('heatGrid');
    if (!grid) return;
    var m = Number(state.heatFocusMonth) || 0;
    $$('.gh-month', grid).forEach(function (el) {
      el.classList.toggle('is-on', !!m && Number(el.dataset.m) === m);
    });
  }

  // 日期跳转后定位到当天格
  function focusHeatDate() {
    var dateStr = state.heatFocusDate;
    if (!dateStr) return;
    var cell = document.querySelector('.gh-cell[data-date="' + dateStr + '"]');
    state.heatFocusDate = null;
    if (!cell) return;
    if (cell.scrollIntoView) {
      try { cell.scrollIntoView({ block: 'nearest', inline: 'center' }); } catch (e) {}
    }
    cell.classList.add('is-focus');
    setTimeout(function () { cell.classList.remove('is-focus'); }, 1800);
  }

  // 点击某一天：列出当天的告警记录
  function openHeatDay(dateStr, count) {
    if (!dateStr) return;
    api('api/alerts?days=365&limit=50&date=' + encodeURIComponent(dateStr)).then(function (data) {
      var events = (data && data.events) || [];
      var now = (data && data.now) || Math.floor(Date.now() / 1000);
      var html;
      if (!events.length) {
        html = '<p class="hd-empty">这一天没有告警记录。</p>';
      } else {
        html = '<div class="hd-list">' + events.map(function (ev) {
          var v = ruleVisual(ev.rule);
          var ongoing = ev.status === 'ongoing';
          return '<div class="hd-item' + (ongoing ? ' is-ongoing' : '') + '" data-alert-ev="' + esc(ev.id) +
            '" role="button" tabindex="0">' +
            '<span class="tavatar ' + v.cls + '" aria-hidden="true"><svg class="ic" aria-hidden="true"><use href="#' + v.icon + '"/></svg></span>' +
            '<span class="hd-main"><span class="hd-title">' + esc(ev.title || ruleNameById(ev.rule)) + '</span>' +
            '<span class="hd-meta">' + esc(fmtAlertTime(ev.started_at, now)) + ' · ' +
            esc(ruleCategoryLabel(ev.rule)) +
            (ev.peak != null ? ' · 峰值 ' + esc(fmtRuleVal(ev.peak, ev.unit)) : '') + '</span></span>' +
            sevBadge(ev.severity) +
            (ongoing ? '<span class="pill warn"><i></i>持续中</span>' : '<span class="pill is-ended"><i></i>已恢复</span>') +
            '</div>';
        }).join('') + '</div>';
      }
      openDialog({
        title: heatDateLabel(dateStr) + ' · ' + (events.length || count || 0) + ' 条告警',
        html: html,
        cancelLabel: '关闭',
        confirmLabel: '在记录中查看',
        onConfirm: function () { applyAlertFilterMonth(dateStr); }
      });
    }).catch(function () {
      showFlash('读取当天告警失败');
    });
  }

