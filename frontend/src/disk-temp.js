  // ---------- 硬盘温度：每块盘独占一行，各自带一条时间轴 ----------

  function driveRowScale(e) {
    // 每块盘用自己的纵轴范围：只看这一块盘自己的波动，才能看出峰值起伏
    var vals = [];
    if (e.hist && e.hist.values) {
      e.hist.values.forEach(function (v) { if (v != null && !isNaN(v)) vals.push(Number(v)); });
    }
    if (e.temp_c != null && !isNaN(e.temp_c)) vals.push(Number(e.temp_c));
    if (!vals.length) return null;
    var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
    if (hi - lo < 3) { var mid = (hi + lo) / 2; lo = mid - 1.5; hi = mid + 1.5; }
    var pad = Math.max(0.8, (hi - lo) * 0.18);
    lo -= pad; hi += pad;
    var th = e.thresholds || {};
    if (th.warn != null) {
      var w = Number(th.warn);
      // 阈值离当前读数不远时纳入视野，看得出还剩多少余量
      if (isFinite(w) && w > lo && w < hi + 10) hi = Math.max(hi, w + pad * 0.5);
    }
    lo = Math.floor(lo); hi = Math.ceil(hi);
    if (hi - lo < 4) hi = lo + 4;
    return { min: lo, max: hi };
  }
  function driveRowBits(e) {
    var bits = [e.typeName];
    if (e.diskSize) bits.push(fmtBytes(e.diskSize));
    if (e.diskArray) {
      if (e.diskArraySingle) {
        bits.push(e.diskArrayLabel || '单盘');
        bits.push('无冗余');
      } else {
        var lvl = e.diskArrayLevel ? String(e.diskArrayLevel).toUpperCase().replace(/RAID/, 'RAID ') : '';
        bits.push(e.diskArray + (lvl ? ' ' + lvl : ''));
        if (e.diskSlot != null) bits.push('阵列槽位 ' + e.diskSlot);
      }
    }
    return bits;
  }
  function driveRowTags(e) {
    var tags = [];
    if (e.diskSystem) tags.push('<span class="drv-tag is-sys">系统盘</span>');
    // 成员状态只出一个标签：故障 > 热备 > 其它状态
    if (e.diskFaulty) tags.push('<span class="drv-tag is-bad">故障</span>');
    else if (e.diskSpare) tags.push('<span class="drv-tag">热备</span>');
    else if (e.diskMemberState && e.diskMemberState !== 'active' && e.diskMemberState.indexOf('in_sync') === -1) {
      tags.push('<span class="drv-tag is-warn">' + esc(memberStateLabel(e.diskMemberState)) + '</span>');
    }
    if (e.diskAsleep) tags.push('<span class="drv-tag">已休眠</span>');
    else if (e.diskTempSkipped) tags.push('<span class="drv-tag">休眠中</span>');
    return tags.join('');
  }
  function renderDriveRow(e, rowEl) {
    var NS = 'http://www.w3.org/2000/svg';
    var tier = e.tier;
    var th = e.thresholds || {};
    var warn = (th.warn != null && isFinite(Number(th.warn))) ? Number(th.warn) : null;
    rowEl.classList.toggle('is-warn', tier === 'warn');
    rowEl.classList.toggle('is-crit', tier === 'crit');

    var idEl = rowEl.querySelector('.drv-id');
    if (idEl) idEl.textContent = e.diskName;
    var devEl = rowEl.querySelector('.drv-dev');
    if (devEl) { devEl.textContent = e.diskDevice || ''; devEl.hidden = !e.diskDevice; }
    var subEl = rowEl.querySelector('.drv-sub');
    if (subEl) subEl.textContent = driveRowBits(e).join(' · ');
    var modelEl = rowEl.querySelector('.drv-model');
    if (modelEl) {
      modelEl.textContent = e.diskModel || '';
      modelEl.hidden = !e.diskModel;
      modelEl.title = e.diskModel || '';
    }
    var tagsEl = rowEl.querySelector('.drv-tags');
    if (tagsEl) {
      var tags = driveRowTags(e);
      tagsEl.innerHTML = tags;
      tagsEl.hidden = !tags;
    }

    var valEl = rowEl.querySelector('.drv-val b');
    var unitEl = rowEl.querySelector('.drv-val > span');
    var hasTemp = e.temp_c != null && !isNaN(e.temp_c);
    var mutedTxt = hasTemp ? '' : diskSleepTxt(e.diskAsleep, e.diskTempSkipped);
    if (valEl) {
      valEl.textContent = mutedTxt || (hasTemp ? fmtNum(e.temp_c, 1) : '—');
      valEl.classList.toggle('is-hot', !!tier);
      valEl.classList.toggle('is-muted', !!mutedTxt);
    }
    if (unitEl) unitEl.hidden = !!mutedTxt;
    var stateEl = rowEl.querySelector('.drv-state');
    if (stateEl) {
      if (tier) {
        stateEl.hidden = false;
        stateEl.textContent = tier === 'crit' ? '告警' : '留意';
      } else {
        stateEl.hidden = true;
        stateEl.textContent = '';
      }
    }
    var statEl = rowEl.querySelector('.drv-stat');
    if (statEl) {
      if (e.hist && e.hist.stats && e.hist.stats.points && e.hist.stats.avg != null) {
        var st = e.hist.stats;
        statEl.textContent = '均 ' + fmtNum(st.avg, 1) + '°C · 峰 ' + fmtNum(st.max, 1) + '°C';
      } else {
        statEl.textContent = state.history ? '历史积累中' : (state.historyError ? '历史数据读取失败' : '历史读取中…');
      }
    }
    var thrTagEl = rowEl.querySelector('.drv-thr-tag');
    if (thrTagEl) {
      thrTagEl.hidden = warn == null;
      var thrTagTxt = thrTagEl.querySelector('span');
      if (thrTagTxt && warn != null) thrTagTxt.textContent = '留意 ' + fmtNum(warn, 0) + '°C';
    }

    // 曲线：渐变面积 + 折线 + 此刻实时点 + 留意阈值虚线
    var color = tier ? 'var(--red)' : e.driveColor;
    var scale = driveRowScale(e);
    var svg = rowEl.querySelector('.drv-plot svg');
    var thrEl = rowEl.querySelector('.drv-thr');
    var emptyEl = rowEl.querySelector('.drv-empty');
    var vals = (e.hist && e.hist.values) ? e.hist.values : [];
    if (svg) {
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      if (!scale) {
        if (thrEl) thrEl.hidden = true;
        if (emptyEl) {
          emptyEl.hidden = false;
          emptyEl.textContent = state.history ? '历史积累中' : (state.historyError ? '历史数据读取失败' : '历史读取中…');
        }
      } else {
        if (emptyEl) emptyEl.hidden = true;
        var lo = scale.min, hi = scale.max;
        [5, 75, 145].forEach(function (y) {
          var g = document.createElementNS(NS, 'line');
          g.setAttribute('x1', '0'); g.setAttribute('x2', '600');
          g.setAttribute('y1', String(y)); g.setAttribute('y2', String(y));
          g.setAttribute('class', 'drv-gridline');
          svg.appendChild(g);
        });
        // 缺测处断线：不让「没有数据」被画成「指标平稳」
        var segs = chartSegments(vals, 40, function (v, i) {
          var vv = Math.max(lo, Math.min(hi, v));
          return [(i / 39) * 600, Math.max(5, Math.min(145, 145 - ((vv - lo) / (hi - lo || 1)) * 140))];
        });
        if (segs.length) {
          var gid = 'drv-g-' + String(e.label || '').replace(/[^\w]/g, '');
          var defs = document.createElementNS(NS, 'defs');
          svgGradient(defs, gid, color, .22);
          svg.appendChild(defs);
          segs.forEach(function (pts) {
            var area = document.createElementNS(NS, 'path');
            area.setAttribute('d', segAreaD(pts, 145));
            area.setAttribute('class', 'drv-area');
            area.setAttribute('fill', 'url(#' + gid + ')');
            svg.appendChild(area);
            var line = document.createElementNS(NS, 'path');
            line.setAttribute('d', segPathD(pts));
            line.setAttribute('class', 'drv-line');
            line.style.stroke = color;
            svg.appendChild(line);
          });
          svgTitle(svg, (e.diskName || e.label || '硬盘') + ' 温度走势',
            '近 ' + (state.historyRange || '1h') + ' 每块盘自己的纵轴范围');
        }
        if (thrEl) {
          if (warn != null && warn >= lo && warn <= hi) {
            // 与 SVG 同一套映射（y = 145 − 比例 × 140，viewBox 150 高），否则虚线与刻度对不上
            var t = (warn - lo) / (hi - lo || 1);
            var pctTop = ((145 - t * 140) / 150) * 100;
            thrEl.hidden = false;
            thrEl.style.top = pctTop.toFixed(2) + '%';
          } else {
            thrEl.hidden = true;
          }
        }
        var axisSpans = rowEl.querySelectorAll('.drv-axis span');
        var axVals = [hi, (lo + hi) / 2, lo];
        for (var a = 0; a < axisSpans.length; a++) {
          axisSpans[a].textContent = fmtNum(axVals[a], 0) + '°C';
        }
      }
    }
    rowEl.title = e.diskName + (e.diskDevice ? ' · ' + e.diskDevice : '') + (e.diskModel ? ' · ' + e.diskModel : '') +
      (tier
        ? ' · ' + (tier === 'crit' ? '达到告警阈值 ' : '超过留意阈值 ') +
          fmtNum(tier === 'crit' ? th.crit : th.warn, 0) + '°C'
        : '') +
      (e.diskAsleep ? ' · 已休眠（未主动读取温度）' : (e.diskTempSkipped ? ' · 休眠中（已跳过温度读取以免唤醒）' : '')) +
      ' · 点击查看磁盘详情';
  }
  function renderSensDrives(model) {
    var card = byId('diskTempCard');
    var host = byId('diskTempGrid');
    var metaEl = byId('diskTempMeta');
    var noteEl = byId('diskTempNote');
    var drives = model.drives || [];
    if (card) card.hidden = !drives.length;
    if (!drives.length) return;
    var hottest = null, alertN = 0;
    drives.forEach(function (e) {
      if (e.temp_c != null && !isNaN(e.temp_c) && (!hottest || Number(e.temp_c) > Number(hottest.temp_c))) hottest = e;
      if (e.tier) alertN++;
    });
    if (card) card.classList.toggle('has-alert', alertN > 0);
    if (metaEl) {
      var bits = [drives.length + ' 块盘'];
      if (hottest) {
        bits.push('最高 ' + fmtTemp(hottest.temp_c) + '（' + hottest.diskName +
          (hottest.diskDevice ? ' · ' + hottest.diskDevice : '') + '）');
      }
      var asleepN = drives.filter(function (e) { return e.diskAsleep; }).length;
      var sleepN = drives.filter(function (e) { return !e.diskAsleep && e.diskTempSkipped; }).length;
      if (asleepN) bits.push(asleepN + ' 块已休眠');
      if (sleepN) bits.push(sleepN + ' 块休眠中');
      if (alertN) bits.push(alertN + ' 块偏高');
      metaEl.textContent = bits.join(' · ');
    }
    if (noteEl) {
      // 阈值不在此处直写数字（易与实际生效值混淆），改为跳转到「预警设置」调整
      noteEl.textContent = '曲线为该盘这段时间的温度走势，虚线为留意阈值；阈值按硬盘类型自动匹配，可在「预警设置」中调整。';
    }
    if (!host) return;
    var sig = drives.map(function (e) { return e.label + '@' + e.driveType; }).join('|');
    if (host.dataset.sig !== sig) {
      host.dataset.sig = sig;
      replaceHTML(host, drives.map(function (e) {
        return '<div class="drv-row" data-drv-label="' + esc(e.label) + '" data-entity="' + esc(ent('disk', e.diskMeta || e.diskName)) +
          '" role="button" tabindex="0" style="--dc:' + e.driveColor + '">' +
          '<div class="drv-idcol">' +
            '<div class="drv-name"><i class="drv-dot" aria-hidden="true"></i>' +
              '<b class="drv-id"></b><em class="drv-dev"></em></div>' +
            '<div class="drv-sub"></div>' +
            '<div class="drv-model"></div>' +
            '<div class="drv-tags"></div>' +
          '</div>' +
          '<div class="drv-chart">' +
            '<div class="drv-axis"><span>—</span><span>—</span><span>—</span></div>' +
            '<div class="drv-plot">' +
              '<svg viewBox="0 0 600 150" preserveAspectRatio="none" aria-hidden="true"></svg>' +
              '<span class="drv-cursor"></span>' +
              '<span class="drv-thr" hidden></span>' +
              '<div class="hc-tip drv-tip"></div>' +
              '<span class="drv-empty" hidden>历史积累中</span>' +
            '</div>' +
          '</div>' +
          '<div class="drv-valu">' +
            '<div class="drv-val"><b>—</b><span>°C</span><em class="drv-state" hidden></em></div>' +
            '<div class="drv-stat">—</div>' +
            '<div class="drv-thr-tag" hidden><i aria-hidden="true"></i><span></span></div>' +
          '</div>' +
        '</div>';
      }).join('') +
      '<div class="drv-xrow"><div class="drv-xaxis"><span>—</span><span>—</span><span>此刻</span></div></div>');
    }
    var byLabel = {};
    drives.forEach(function (e) { byLabel[e.label] = e; });
    host._drvMap = byLabel;
    $$('.drv-row', host).forEach(function (rowEl) {
      var e = byLabel[rowEl.dataset.drvLabel];
      if (!e) return;
      renderDriveRow(e, rowEl);
    });
    var times = histTimes();
    $$('.drv-xaxis span', host).forEach(function (sp, i) {
      var idx = i === 0 ? 0 : (i === 1 ? 19 : 39);
      sp.textContent = (i === 2) ? '此刻' : ((times && times[idx] != null) ? timeLabel(state.historyRange, times[idx]) : '—');
    });
  }
  function initDriveInteractions() {
    var host = byId('diskTempGrid');
    if (!host || host._drvBound) return;
    host._drvBound = true;
    function plotOf(node) {
      while (node && node !== host) {
        if (node.classList && node.classList.contains('drv-plot')) return node;
        node = node.parentNode;
      }
      return null;
    }
    function clearAll() {
      $$('.drv-cursor', host).forEach(function (c) { c.classList.remove('on'); });
      $$('.drv-tip', host).forEach(function (t) { t.classList.remove('on'); });
    }
    host.addEventListener('pointermove', function (ev) {
      var plot = plotOf(ev.target);
      if (!plot) { clearAll(); return; }
      var rowEl = plot.parentNode && plot.parentNode.parentNode;
      var map = host._drvMap || {};
      var e = rowEl && rowEl.dataset ? map[rowEl.dataset.drvLabel] : null;
      if (!e) return;
      var rect = plot.getBoundingClientRect();
      var pw = rect.width || 1;
      var rel = clamp((ev.clientX - rect.left) / pw, 0, 1);
      var i = Math.min(39, Math.max(0, Math.floor(rel * 40)));
      var pct = ((i + 0.5) / 40) * 100;
      // 竖线在所有盘之间同步，便于比较同一时刻的读数
      $$('.drv-row', host).forEach(function (r) {
        var c = r.querySelector('.drv-cursor');
        if (c) { c.style.left = pct + '%'; c.classList.add('on'); }
      });
      var vals = (e.hist && e.hist.values) ? e.hist.values : [];
      // 缺测点不展示：吸附到最近的「有值」采样点，避免提示框出现「—」
      function hasVal(idx) {
        var vv = vals[idx];
        return vv != null && !isNaN(vv);
      }
      if (!hasVal(i)) {
        var found = -1;
        for (var dist = 1; dist < 40 && found < 0; dist++) {
          if (i - dist >= 0 && hasVal(i - dist)) found = i - dist;
          else if (i + dist < 40 && hasVal(i + dist)) found = i + dist;
        }
        if (found < 0) return;
        i = found;
        pct = ((i + 0.5) / 40) * 100;
        $$('.drv-row', host).forEach(function (r) {
          var c = r.querySelector('.drv-cursor');
          if (c) { c.style.left = pct + '%'; c.classList.add('on'); }
        });
      }
      var v = vals[i];
      var times = histTimes();
      var tip = plot.querySelector('.drv-tip');
      if (tip) {
        var color = e.tier ? 'var(--red)' : e.driveColor;
        tip.innerHTML = '<span class="ht-t">' +
          esc(times && times[i] != null ? timeLabel(state.historyRange, times[i]) : '—') + '</span>' +
          '<span class="ht-r"><i style="background:' + color + '"></i>' + esc(e.diskName) +
          '<b>' + esc(v == null ? '—' : fmtTemp(v)) + '</b></span>';
        tip.classList.add('on');
        var tw = tip.offsetWidth || 0;
        var center = (pct / 100) * pw;
        if (tw) center = Math.max(tw / 2 + 4, Math.min(pw - tw / 2 - 4, center));
        tip.style.left = center + 'px';
      }
    });
    host.addEventListener('pointerleave', clearAll);
  }
  function sensTipHtmlFor(kind, key, model) {
    if (kind === 'chip') {
      var e = null;
      model.entries.forEach(function (x) { if (x.label === key) e = x; });
      if (!e) return '';
      var cur = (e.temp_c != null && !isNaN(e.temp_c)) ? fmtTemp(e.temp_c) : '—';
      var histTxt = '历史积累中';
      if (e.hist && e.hist.stats && e.hist.stats.points && e.hist.stats.avg != null) {
        var s = e.hist.stats;
        histTxt = sensRangeLabel() + ' 均 ' + fmtNum(s.avg, 1) + '°C · 峰 ' + fmtNum(s.max, 1) + '°C · 低 ' + fmtNum(s.min, 1) + '°C';
      } else if (state.historyError) {
        histTxt = '历史读取失败';
      }
      return '<span class="st-t"><i style="--st-dot:' + e.color + '"></i>' + esc(e.display || e.label) + '</span>' +
        '<span class="st-r">' + esc(sensCatName(e.cat)) + ' · 当前 ' + esc(cur) + ' · ' + (e.visible ? '已显示' : '已隐藏') + '</span>' +
        '<span class="st-r">' + esc(histTxt) + '</span>' +
        '<span class="st-h">' + (e.visible ? '点击隐藏曲线' : '点击显示曲线') + '</span>';
    }
    if (kind === 'cat') {
      var c = null;
      model.cats.forEach(function (x) { if (x.id === key) c = x; });
      if (!c) return '';
      var shown = 0;
      c.items.forEach(function (x) { if (x.visible) shown++; });
      var maxTxt = c.maxItem
        ? (fmtTemp(c.maxItem.temp_c) + ' · ' + (c.maxItem.display || c.maxItem.label))
        : '等待读数';
      return '<span class="st-t"><i style="--st-dot:' + c.color + '"></i>' + esc(c.name) + ' · ' + c.items.length + ' 个传感器</span>' +
        '<span class="st-r">当前最高 ' + esc(maxTxt) + '</span>' +
        '<span class="st-r">显示 ' + shown + ' / ' + c.items.length + ' 条曲线</span>' +
        '<span class="st-h">' + (c.on ? '点击隐藏整类曲线' : '点击显示整类曲线') + '</span>';
    }
    return '';
  }
  function positionSensTip(ev, target) {
    if (!sensTipEl) return;
    var w = sensTipEl.offsetWidth || 220;
    var h = sensTipEl.offsetHeight || 64;
    var vw = window.innerWidth, vh = window.innerHeight;
    var x = 0, y = 0;
    if (ev && typeof ev.clientX === 'number') {
      x = ev.clientX;
      y = ev.clientY - 12;
    } else if (target && target.getBoundingClientRect) {
      var r = target.getBoundingClientRect();
      x = r.left + r.width / 2;
      y = r.top - 6;
    } else {
      return;
    }
    var left = clamp(x - w / 2, 8, Math.max(8, vw - w - 8));
    var top = y - h;
    if (top < 8) {
      top = (ev && typeof ev.clientY === 'number')
        ? (ev.clientY + 20)
        : (target ? target.getBoundingClientRect().bottom + 8 : 8);
    }
    if (top + h > vh - 8) top = Math.max(8, vh - h - 8);
    sensTipEl.style.left = left.toFixed(1) + 'px';
    sensTipEl.style.top = top.toFixed(1) + 'px';
  }
  function showSensTip(kind, key, target, ev) {
    if (!sensTipEl) sensTipEl = byId('sensTip');
    if (!sensTipEl) return;
    var html = sensTipHtmlFor(kind, key, buildSensModel());
    if (!html) { hideSensTip(); return; }
    sensTipKind = kind;
    sensTipKey = key;
    sensTipEl.innerHTML = html;
    sensTipEl.classList.add('on');
    sensTipEl.setAttribute('aria-hidden', 'false');
    positionSensTip(ev, target);
  }
  function refreshSensTip() {
    if (!sensTipEl || !sensTipEl.classList.contains('on')) return;
    var html = sensTipHtmlFor(sensTipKind, sensTipKey, buildSensModel());
    if (html) sensTipEl.innerHTML = html;
  }
  function hideSensTip() {
    if (!sensTipEl) return;
    sensTipKind = '';
    sensTipKey = '';
    sensTipEl.classList.remove('on');
    sensTipEl.setAttribute('aria-hidden', 'true');
  }
  function applySensHi() {
    var label = state.sensHover;
    var cat = state.sensHoverCat;
    var host = byId('sensChips');
    var chartLabel = label;
    var chartCat = cat;
    if (host) {
      var catVisible = false;
      if (cat) {
        $$('.sens-chip', host).forEach(function (btn) {
          if (btn.dataset.sensChipCat === cat && btn.classList.contains('is-on')) catVisible = true;
        });
      }
      if (cat && !catVisible) chartCat = null;
      $$('.sens-chip', host).forEach(function (btn) {
        var hover = (!!label && btn.dataset.sensToggle === label) ||
          (!!cat && btn.dataset.sensChipCat === cat);
        btn.classList.toggle('is-hover', hover);
        // 悬停已关闭的项时只高亮开关，不把图上所有可见曲线一起压暗
        if (hover && btn.classList.contains('is-off') && !!label) chartLabel = null;
      });
      host.classList.toggle('has-hi', !!label || !!cat);
    }
    var catHost = byId('sensCats');
    if (catHost) {
      $$('.tcat', catHost).forEach(function (btn) {
        btn.classList.toggle('is-hover', !!cat && btn.dataset.sensCat === cat);
      });
    }
    var hc = heroCharts['sensTemp'];
    if (!hc) return;
    $$('[data-sens-label]', hc).forEach(function (el) {
      var on = true;
      if (chartLabel) on = el.getAttribute('data-sens-label') === chartLabel;
      else if (chartCat) on = el.getAttribute('data-sens-series-cat') === chartCat;
      el.classList.toggle('is-dim', !!(chartLabel || chartCat) && !on);
    });
  }
  function initSensorInteractions() {
    var host = byId('sensChips');
    var catHost = byId('sensCats');
    function chipOf(target) {
      return target && target.closest ? target.closest('.sens-chip') : null;
    }
    function tileOf(target) {
      return target && target.closest ? target.closest('.tcat[data-sens-cat]') : null;
    }
    if (host) {
      host.addEventListener('pointerover', function (ev) {
        var chip = chipOf(ev.target);
        if (!chip) return;
        var l = chip.dataset.sensToggle;
        if (l !== state.sensHover || state.sensHoverCat) {
          state.sensHover = l || null;
          state.sensHoverCat = null;
          applySensHi();
        }
        showSensTip('chip', l, chip, ev);
      });
      host.addEventListener('pointermove', function (ev) {
        if (sensTipKind === 'chip') positionSensTip(ev, null);
      });
      host.addEventListener('pointerout', function (ev) {
        var chip = chipOf(ev.target);
        if (!chip) return;
        if (chipOf(ev.relatedTarget)) return;
        if (state.sensHover) { state.sensHover = null; applySensHi(); }
        if (sensTipKind === 'chip') hideSensTip();
      });
      host.addEventListener('pointerleave', function () {
        if (state.sensHover) { state.sensHover = null; applySensHi(); }
        if (sensTipKind === 'chip') hideSensTip();
      });
      host.addEventListener('focusin', function (ev) {
        var chip = chipOf(ev.target);
        if (!chip) return;
        var l = chip.dataset.sensToggle;
        if (l) {
          state.sensHover = l;
          state.sensHoverCat = null;
          applySensHi();
          showSensTip('chip', l, chip, null);
        }
      });
      host.addEventListener('focusout', function (ev) {
        var chip = chipOf(ev.target);
        if (!chip) return;
        if (chipOf(ev.relatedTarget)) return;
        if (state.sensHover) { state.sensHover = null; applySensHi(); }
        if (sensTipKind === 'chip') hideSensTip();
      });
    }
    if (catHost) {
      catHost.addEventListener('pointerover', function (ev) {
        var tile = tileOf(ev.target);
        if (!tile) return;
        var id = tile.dataset.sensCat;
        if (id !== state.sensHoverCat || state.sensHover) {
          state.sensHoverCat = id || null;
          state.sensHover = null;
          applySensHi();
        }
        showSensTip('cat', id, tile, ev);
      });
      catHost.addEventListener('pointermove', function (ev) {
        if (sensTipKind === 'cat') positionSensTip(ev, null);
      });
      catHost.addEventListener('pointerout', function (ev) {
        var tile = tileOf(ev.target);
        if (!tile) return;
        if (tileOf(ev.relatedTarget)) return;
        if (state.sensHoverCat) { state.sensHoverCat = null; applySensHi(); }
        if (sensTipKind === 'cat') hideSensTip();
      });
      catHost.addEventListener('pointerleave', function () {
        if (state.sensHoverCat) { state.sensHoverCat = null; applySensHi(); }
        if (sensTipKind === 'cat') hideSensTip();
      });
      catHost.addEventListener('focusin', function (ev) {
        var tile = tileOf(ev.target);
        if (!tile) return;
        var id = tile.dataset.sensCat;
        if (id) {
          state.sensHoverCat = id;
          state.sensHover = null;
          applySensHi();
          showSensTip('cat', id, tile, null);
        }
      });
      catHost.addEventListener('focusout', function (ev) {
        var tile = tileOf(ev.target);
        if (!tile) return;
        if (tileOf(ev.relatedTarget)) return;
        if (state.sensHoverCat) { state.sensHoverCat = null; applySensHi(); }
        if (sensTipKind === 'cat') hideSensTip();
      });
    }
  }
  function rerenderSensors() {
    if (state.currentPage !== 'sensors') return;
    var ctx = state.snapshot && !state.snapshot.loading ? snapCtx(state.snapshot) : null;
    if (ctx) renderSensors(ctx);
    else drawHeroCharts('sensTemp');
  }
  function toggleSens(label) {
    var model = buildSensModel();
    var ent = model.entries.filter(function (e) { return e.label === label; })[0];
    if (!ent) return;
    var vis = loadSensVis();
    vis[label] = !ent.visible;
    saveSensVis();
    rerenderSensors();
  }
  function toggleSensCat(catId) {
    var model = buildSensModel();
    var cat = model.cats.filter(function (c) { return c.id === catId; })[0];
    if (!cat) return;
    var vis = loadSensVis();
    var target = !cat.on;
    cat.items.forEach(function (e) { vis[e.label] = target; });
    saveSensVis();
    rerenderSensors();
  }

  function renderSensors(ctx) {
    var se = ctx.sensors || {};
    var model = buildSensModel(ctx);
    var all = model.all;
    var hottest = null;
    all.forEach(function (e) {
      if (e.temp_c == null || isNaN(e.temp_c)) return;
      if (!hottest || Number(e.temp_c) > Number(hottest.temp_c)) hottest = e;
    });
    var hotTier = sensEntryTier(hottest);
    setText('sensorBig', hottest ? fmtNum(hottest.temp_c, 1) : '—');
    var bigEl = byId('sensorBig');
    if (bigEl) bigEl.classList.toggle('is-hot', !!hotTier);
    var subTxt;
    if (hottest) {
      subTxt = '当前最高 · ' + (hottest.display || hottest.label);
      if (hotTier) {
        subTxt += hottest.driveType
          ? (hotTier === 'crit' ? ' · 达到告警阈值' : ' · 超过留意阈值')
          : ' · 超过温度阈值';
      }
    } else {
      subTxt = se.disabled ? '已在设置中关闭温度与风扇采集'
        : (all.length ? '等待温度读数' : '未检测到可读的温度传感器');
    }
    setText('sensorSub', subTxt);

    var liveTxt = byId('sensLiveTxt');
    if (liveTxt) liveTxt.textContent = '实时 · 每 ' + refreshIntervalSec() + ' 秒';
    var liveEl = byId('sensLive');
    if (liveEl) {
      var ts = ctx.snap && ctx.snap.ts ? ctx.snap.ts : null;
      liveEl.title = ts != null
        ? ('最近更新 ' + clockLabel(ts) + ' · 每 ' + refreshIntervalSec() + ' 秒刷新')
        : '实时刷新';
    }

    renderSensCats(model);
    renderSensChips(model);
    syncSensChips(model);
    renderSensDrives(model);

    var hiddenCore = !model.entries.length;
    var chartWrap = byId('sensChartWrap');
    if (chartWrap) chartWrap.hidden = hiddenCore;
    var seriesHead = byId('sensSeriesHead');
    if (seriesHead) seriesHead.hidden = hiddenCore;
    var chipsHost = byId('sensChips');
    if (chipsHost) chipsHost.hidden = hiddenCore;
    if (hiddenCore) {
      var emptyEl0 = byId('sensChartEmpty');
      if (emptyEl0) emptyEl0.hidden = true;
    }

    var visibleCount = 0, pts = 0;
    model.entries.forEach(function (e) {
      if (!e.visible) return;
      visibleCount++;
      if (e.hist && e.hist.stats) pts += Number(e.hist.stats.points || 0);
    });
    var metaTxt;
    if (!model.entries.length) metaTxt = '—';
    else if (!model.hasHist) metaTxt = state.historyError ? '历史数据读取失败 · 可在页面顶部重试' : '历史读取中…';
    else if (!visibleCount) metaTxt = '未选择曲线';
    else if (!pts) metaTxt = '历史积累中 · 仅显示此刻读数';
    else metaTxt = sensRangeLabel() + ' · 40 段平均' + (pts < 12 ? ' · 部分时段积累中' : '');
    setText('sensChartMeta', metaTxt);
    setText('sensSeriesMeta', model.entries.length
      ? ('显示 ' + visibleCount + ' / ' + model.entries.length + ' 条')
      : '—');

    var mainEl = byId('sensMain');
    if (mainEl) mainEl.classList.toggle('is-empty', !all.length);
    var noneEl = byId('sensNone');
    if (noneEl) {
      noneEl.hidden = !!all.length;
      noneEl.textContent = se.disabled
        ? '已在设置中关闭温度与风扇采集，可在 设置 → 采集 中重新开启。'
        : '本机没有可读的温度传感器。';
    }

    drawHeroCharts('sensTemp');
    applySensHi();
    refreshSensTip();

    // 风扇：读取成功后显示面板；无法读取时只在「传感能力」与页脚说明，不占主区
    var fans = se.fans || [];
    var fanPanel = byId('fanPanel');
    if (fanPanel) fanPanel.hidden = !fans.length;
    var fanMeta = byId('fanPanelMeta');
    if (fanMeta) {
      fanMeta.textContent = fans.length
        ? ('已获取 ' + fans.length + ' 个风扇' + (se.fan_max != null ? ' · 最高 ' + se.fan_max + ' RPM' : ''))
        : '读取成功后显示';
    }
    var fanGrid = byId('fanGrid');
    if (fanGrid) {
      if (!fans.length) {
        if (fanGrid.innerHTML) fanGrid.innerHTML = '';
        fanGrid.dataset.sig = '';
      } else {
        var fanSig = fans.map(function (f) { return (f.id || f.label) + ':' + f.rpm; }).join('|');
        if (fanGrid.dataset.sig !== fanSig) {
          fanGrid.dataset.sig = fanSig;
          var maxRpm = 0;
          fans.forEach(function (f) { if (f.rpm != null && Number(f.rpm) > maxRpm) maxRpm = Number(f.rpm); });
          fanGrid.innerHTML = fans.map(function (f) {
            var rpm = f.rpm != null && !isNaN(f.rpm) ? Number(f.rpm) : null;
            var w = maxRpm > 0 && rpm != null ? clamp(rpm / maxRpm * 100, 3, 100) : 0;
            return '<div class="fancard">' +
              '<span class="fan-k">' + esc(f.label || f.id || '风扇') + '</span>' +
              '<b class="fan-v">' + (rpm != null ? esc(String(Math.round(rpm))) + '<small>RPM</small>' : '—') + '</b>' +
              '<span class="fanbar"><i style="width:' + (rpm != null ? w.toFixed(1) : 0) + '%"></i></span>' +
              '</div>';
          }).join('');
        }
      }
    }
  }

  function renderCaps(ctx) {
    // 设置关闭且不在传感页时不重写隐藏的能力区块；打开设置 / 切到传感页时再渲染
    if (!settingsOpen && state.currentPage !== 'sensors') return;
    var caps = ctx.caps || [];
    function pillClass(c) {
      return c.status === 'ok' ? 'ok' : (c.status === 'warn' ? 'warn' : 'no');
    }
    var smartCap = null;
    caps.forEach(function (c) {
      if (c.id === 'smart') smartCap = c;
    });
    var sp = byId('collectSmartPill');
    if (sp) {
      var sLabel = smartCap ? smartCap.label : '检测中';
      var sCls = 'pill ' + (smartCap ? pillClass(smartCap) : 'no');
      var sHtml = '<i></i>' + esc(sLabel);
      if (sp.className !== sCls) sp.className = sCls;
      if (sp._html !== sHtml) { sp.innerHTML = sHtml; sp._html = sHtml; }
      var sTitle = smartCap && smartCap.note ? smartCap.note : '正在检测';
      if (sp.title !== sTitle) sp.title = sTitle;
    }
    var capHtml = caps.map(function (c, i) {
      return '<div class="srow2' + (i === 0 ? ' first' : '') + '">' +
        '<div class="st"><b>' + esc(c.name) + '</b><span>' + esc(c.note) + '</span></div>' +
        '<span class="pill ' + pillClass(c) + '"><i></i>' + esc(c.label) + '</span></div>';
    }).join('');
    setHTMLCached('settingsCaps', capHtml);

    var tbl = '<div class="trow t-th" aria-hidden="true"><span>能力</span><span>状态</span><span>说明</span></div>';
    caps.forEach(function (c) {
      tbl += '<div class="trow"><span class="tname"><span>' + esc(c.name) + '</span></span>' +
        '<span><span class="pill ' + pillClass(c) + '"><i></i>' + esc(c.label) + '</span></span>' +
        '<span>' + esc(c.note) + '</span></div>';
    });
    setHTMLCached('sensorCapRows', tbl);
    setText('capTableMeta', '共 ' + caps.length + ' 项 · 默认折叠 · 无法读取的字段显示 — · 点击展开');
  }

