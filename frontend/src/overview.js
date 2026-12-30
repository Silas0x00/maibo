  // ---------- 全局框架渲染 ----------

  function renderLoading() {
    setText('brandSub', '正在读取本机数据…');
    setText('pageMeta', '正在读取本机数据…');
  }

  function updateNav(ctx) {
    var hidden = containersHidden(ctx.snap);
    var cbtn = byId('navContainers');
    var changed = false;
    if (cbtn && cbtn.hidden !== hidden) { cbtn.hidden = hidden; changed = true; }
    if (hidden && state.currentPage === 'containers') {
      showPage('overview');
      return;
    }
    if (changed && navLens) navLens.refresh();
  }

  function osDisplayName(h) {
    h = h || {};
    if (h.fnos_version) return 'fnOS ' + h.fnos_version;
    return h.os_name || 'fnOS';
  }

  function renderChrome(ctx) {
    var h = ctx.host;
    if (h && h.cpu_model) {
      setText('brandSub', [
        (h.cores ? h.cores + ' 核 ' + (h.threads || h.cores) + ' 线程' : ''),
        h.mem_total ? fmtBytes(h.mem_total) : '',
        osDisplayName(h)
      ].filter(Boolean).join(' · '));
    }
    updateNav(ctx);
    syncMainWidth();

    if (ctx.alerts && ctx.alerts.unread_count != null) {
      // 刚操作过已读时以本地为准，避免在途旧快照把未读数拨回去
      if (Date.now() - state.unreadAt > 3000) {
        state.unreadCount = Number(ctx.alerts.unread_count) || 0;
      }
    }
    if (ctx.alerts && ctx.alerts.pending_count != null) {
      state.pendingCount = Number(ctx.alerts.pending_count) || 0;
    }
    updateBellPending(state.pendingCount);
    updateBellUnread(state.unreadCount);
    updateAlertBlink();
    handleRecovered(ctx.alerts);
    maybeShowAlertModal(ctx.alerts);

    // 页脚
    var foot = [];
    if (ctx.boxes.available) foot.push((ctx.boxes.running || 0) + ' 个容器');
    foot.push((ctx.procs.total || 0) + ' 个进程');
    if (ctx.services.available) foot.push((ctx.services.count || 0) + ' 个系统服务');
    setText('footLeft', foot.join(' · '));

    updatePageHeader(ctx);
  }

  function updatePageHeader(ctx) {
    var id = state.currentPage;
    setText('pageTitle', PAGE_TITLES[id] || '概览');
    var meta = ctx && ctx.snap && !ctx.snap.loading ? buildMeta(id, ctx) : '正在读取本机数据…';
    var metaEl = byId('pageMeta');
    if (metaEl && state.historyError && id !== 'alerts' && ctx && ctx.snap && !ctx.snap.loading) {
      var metaHtml = esc(meta) + ' · <span class="meta-err">历史数据读取失败：' + esc(state.historyError) +
        '</span> <button type="button" class="link" data-retry-history>重试</button>';
      if (metaEl._metaHtml !== metaHtml) {
        metaEl._metaHtml = metaHtml;
        replaceHTML(metaEl, metaHtml);
      }
    } else {
      if (metaEl) metaEl._metaHtml = '';
      setText('pageMeta', meta);
    }
    document.title = (PAGE_TITLES[id] || '概览') + ' · 脉搏 Maibo';
  }

  // ---------- 概览页 ----------

  function tempPos(v) {
    if (v == null || isNaN(v)) return null;
    return clamp((Number(v) - 20) / 70 * 100, 0, 100);
  }

  function renderTempBand(ids, cur, min, max) {
    var trackEl = byId(ids.track);
    var rangeEl = byId(ids.range);
    var curEl = byId(ids.cur);
    var txtEl = byId(ids.rangeTxt);
    var hasCur = cur != null && !isNaN(cur);
    var hasMin = min != null && !isNaN(min);
    var hasMax = max != null && !isNaN(max);
    var hasRange = hasMin && hasMax;
    var alarm = tempLimits().cpu.warn;
    if (curEl) {
      if (hasCur) {
        setHidden(curEl, false);
        setStyleIf(curEl, 'left', tempPos(cur).toFixed(2) + '%');
      } else {
        setHidden(curEl, true);
      }
      var curHot = hasCur && Number(cur) >= alarm;
      if (curEl.classList.contains('is-hot') !== curHot) curEl.classList.toggle('is-hot', hasCur && Number(cur) >= alarm);
    }
    if (rangeEl) {
      if (hasRange) {
        var lo = Math.min(Number(min), Number(max));
        var hi = Math.max(Number(min), Number(max));
        var l = tempPos(lo);
        var r = tempPos(hi);
        setHidden(rangeEl, false);
        setStyleIf(rangeEl, 'left', l.toFixed(2) + '%');
        setStyleIf(rangeEl, 'width', Math.max(1.5, r - l).toFixed(2) + '%');
      } else {
        setHidden(rangeEl, true);
      }
    }
    if (txtEl) {
      if (hasRange) {
        var tLo = Math.min(Number(min), Number(max));
        var tHi = Math.max(Number(min), Number(max));
        setTextEl(txtEl, Math.abs(tHi - tLo) < 0.05
          ? ('今日区间 ' + fmtTemp(tLo) + ' · 暂无波动')
          : ('今日区间 ' + fmtTemp(tLo) + ' – ' + fmtTemp(tHi)));
      } else {
        setTextEl(txtEl, '今日区间 · 数据积累中');
      }
    }
    var alarmTxt = byId('tbAlarmTxt');
    var alarmTxtVal = fmtNum(alarm, 0) + '°C 告警';
    if (alarmTxt && alarmTxt.textContent !== alarmTxtVal) { if (alarmTxt) alarmTxt.textContent = fmtNum(alarm, 0) + '°C 告警'; }
    var alarmEl = byId('tbAlarm');
    if (alarmEl) {
      var ap = tempPos(alarm);
      var alarmRight = (ap == null ? 0 : Math.max(0, 100 - ap)).toFixed(2) + '%';
      var acache = alarmEl._styleCache || (alarmEl._styleCache = {});
      if (acache.right !== alarmRight) { acache.right = alarmRight; alarmEl.style.right = alarmRight; }
    }
    if (trackEl) {
      var bits = [];
      if (hasCur) bits.push('当前 ' + fmtTemp(cur));
      if (hasRange) bits.push('今日区间 ' + fmtTemp(Math.min(Number(min), Number(max))) + ' 至 ' + fmtTemp(Math.max(Number(min), Number(max))));
      bits.push('告警线 ' + fmtNum(alarm, 0) + ' 摄氏度，范围 20 至 90 摄氏度');
      setAttrIf(trackEl, 'aria-label', 'CPU 温度：' + bits.join('，'));
    }
  }

  function primaryIface(ifs) {
    if (!ifs || !ifs.length) return null;
    var list = ifs.filter(function (i) { return i.aggregate !== false; });
    if (!list.length) list = ifs.slice();
    var sorted = list.sort(function (a, b) {
      var ca = a.connected ? 1 : 0, cb = b.connected ? 1 : 0;
      if (ca !== cb) return cb - ca;
      var sa = a.speed_mbps || 0, sb = b.speed_mbps || 0;
      if (sa !== sb) return sb - sa;
      return ((b.rx_mbps || 0) + (b.tx_mbps || 0)) - ((a.rx_mbps || 0) + (a.tx_mbps || 0));
    });
    return sorted[0];
  }

  function renderAccelOverview(kind, ctx) {
    var isGpu = kind === 'gpu';
    var card = byId(isGpu ? 'ovGpuCard' : 'ovNpuCard');
    if (!card) return;
    var acc = isGpu ? ctx.gpu : ctx.npu;
    var items = (acc && acc.available && acc.items) ? acc.items : [];
    setHidden(card, !items.length);
    if (!items.length) return;
    var pre = isGpu ? 'ovGpu' : 'ovNpu';
    var busy = acc.busy;
    setText(pre + 'Num', String(Math.round(num0(busy))));
    var noteBits = [];
    if (items.length > 1) noteBits.push(items.length + ' 个设备');
    if (items[0] && items[0].model) noteBits.push(items[0].model);
    setText(pre + 'Note', noteBits.join(' · '));
    var ram = acc.ram || {};
    var memTxt = ram.used != null ? fmtBytes(ram.used)
      : (ram.total != null ? fmtBytes(ram.total) : fmtBytes(0));
    setText(pre + 'Mem', memTxt);
    var memEl = byId(pre + 'Mem');
    if (memEl) {
      setAttrIf(memEl, 'title', (ram.used != null && ram.total != null)
        ? ('已用 ' + fmtBytes(ram.used) + ' / 共 ' + fmtBytes(ram.total))
        : '驱动未提供完整读数');
    }
    setText(pre + 'Temp', fmtTemp(acc.temp_c));
    var ovTempEl = byId(pre + 'Temp');
    if (ovTempEl) {
      var ovTempHot = coreTempOver(acc.temp_c);
      if (ovTempEl.classList.contains('is-hot') !== ovTempHot) ovTempEl.classList.toggle('is-hot', ovTempHot);
      setAttrIf(ovTempEl, 'title', ovTempHot ? ('超过温度阈值 ' + fmtNum(tempLimits().cpu.warn, 0) + '°C') : '');
    }
    setText(pre + 'Freq', acc.freq_mhz != null ? fmtNum(acc.freq_mhz, 0) + ' MHz' : '—');
    setText(pre + 'Dev', items.length + ' 个');
  }

  // ---------- 首屏答案层（服务端 judgment 单一真源，前端只渲染） ----------

  function answerDescBits(it) {
    var bits = [];
    if (it.detail) bits.push(it.detail);
    if (it.peak != null && it.threshold != null) {
      bits.push('峰值 ' + fmtRuleVal(it.peak, it.unit) + ' / 阈值 ' + fmtRuleVal(it.threshold, it.unit));
    } else if (it.peak != null) {
      bits.push('峰值 ' + fmtRuleVal(it.peak, it.unit));
    }
    if (it.duration_seconds) bits.push('持续 ' + fmtDurationShort(it.duration_seconds));
    if (it.disposition === 'watching') bits.push('长期关注');
    if (it.snoozed || it.disposition === 'snoozed') bits.push('稍后提醒中');
    return bits;
  }
  function answerItemTitle(it) {
    var name = it.rule_name || it.title || '告警';
    var t = it.source === 'service' ? name : (name + (it.subject ? ' · ' + it.subject : ''));
    return t;
  }
  function answerItemHtml(it, isWatch) {
    var soul = '';
    if (it.source === 'service' && it.id) soul = ' data-answer-svc="' + esc(it.id) + '"';
    else if (it.id != null) soul = ' data-entity="' + esc(ent('alert', it.id)) + '"';
    var bits = answerDescBits(it);
    var act = '';
    if (!isWatch) {
      var page = it.page || 'alerts';
      var tab = it.source === 'service' ? ' data-answer-tab="services"' : '';
      act = '<button type="button" class="ans-item-act" data-answer-go="' + esc(page) + '"' + tab +
        ' aria-label="' + esc((it.action_label || '查看') + '：' + answerItemTitle(it)) + '">' +
        esc(it.action_label || '查看') + ' →</button>';
    }
    return '<div class="ans-item' + (isWatch ? ' is-watch' : '') + '" role="button" tabindex="0"' + soul + '>' +
      sevDot(it.severity) +
      '<span class="ans-item-main"><span class="ans-item-title">' + esc(answerItemTitle(it)) + '</span>' +
      (bits.length ? '<span class="ans-item-desc">' + esc(bits.join(' · ')) + '</span>' : '') +
      '</span>' + act + '</div>';
  }
  function answerReasonRow(it) {
    var fact = [];
    if (it.detail) fact.push(esc(it.detail));
    if (it.peak != null && it.threshold != null) {
      fact.push('峰值 ' + esc(fmtRuleVal(it.peak, it.unit)) + ' / 阈值 ' + esc(fmtRuleVal(it.threshold, it.unit)));
    }
    if (it.duration_seconds) fact.push('持续 ' + esc(fmtDurationShort(it.duration_seconds)));
    if (it.disposition === 'snoozed') fact.push('稍后提醒中');
    if (it.record_only) fact.push('仅记录');
    return '<div class="ans-reason">' + sevDot(it.severity) +
      '<b>' + esc(it.rule_name || '告警') + '</b>' +
      (it.subject ? '<span class="ar-sep">·</span><span>' + esc(it.subject) + '</span>' : '') +
      (fact.length ? '<span class="ar-fact">' + fact.join(' · ') + '</span>' : '') + '</div>';
  }
  function answerRecentRow(ev, now) {
    var type = ev.type || '';
    var title = ev.title || ev.type_label || '变化';
    var time = ev.created_at ? timeAgo(ev.created_at, now) : '';
    var cls = 'ans-recent-row';
    var inner = '<span class="ar-type">' + esc(ev.type_label || '变化') + '</span>' +
      '<span class="ar-title">' + esc(title) + '</span>' +
      '<span class="ar-time">' + esc(time) + '</span>';
    if (type.indexOf('alert_') === 0 && ev.source_id != null && ev.source_id !== '') {
      return '<button type="button" class="' + cls + '" data-entity="' + esc(ent('alert', ev.source_id)) + '">' + inner + '</button>';
    }
    if (type.indexOf('array_') === 0) {
      return '<button type="button" class="' + cls + '" data-answer-go="storage" data-answer-anchor="storagePools">' + inner + '</button>';
    }
    return '<div class="' + cls + '">' + inner + '</div>';
  }

  function updateStatusButton(j) {
    var btn = byId('ovStatBtn');
    if (!btn) return;
    var lvl = (j && j.level) || '';
    if (btn.dataset.level !== lvl) btn.dataset.level = lvl;
    var label = (j && j.label) || '';
    var txt = byId('ovStatTxt');
    var labelTxt = label || '系统结论';
    if (txt && txt.textContent !== labelTxt) { if (txt) txt.textContent = label || '系统结论'; }
    var tip = label ? ('系统结论：' + label) : '系统结论';
    if (btn.title !== tip) btn.title = tip;
    setAttrIf(btn, 'aria-label', tip + '（打开查看依据与一键体检）');
  }

  function answerMetaHtml(now, j) {
    var metaBits = [];
    metaBits.push(state.ovLastView
      ? ('上次查看 ' + timeAgo(state.ovLastView / 1000, now))
      : '首次查看');
    var mon = Number(j.monitored_seconds) || 0;
    if (j.first_sample_ts) {
      metaBits.push('已监测 ' + fmtUptimeLong(mon));
      if (mon < 86400) {
        metaBits.push('历史仍在积累（还需约 ' + fmtUptimeLong(Math.max(0, 86400 - mon)) + '）');
      }
    }
    if (j.uptime != null) metaBits.push('本次开机 ' + fmtUptimeLong(j.uptime));
    return metaBits.map(function (t) { return '<span>' + esc(t) + '</span>'; }).join('');
  }

  function renderAnswer(ctx) {
    var panel = byId('answerPanel');
    if (!panel) return;
    var j = ctx.judgment;
    var labelEl = byId('answerLabel');
    var stmtEl = byId('answerStmt');
    var metaEl = byId('answerMeta');
    var reasonsEl = byId('answerReasons');
    var blindEl = byId('answerBlind');
    var todoWrap = byId('answerTodoWrap');
    var todoEl = byId('answerTodo');
    var watchWrap = byId('answerWatchWrap');
    var watchEl = byId('answerWatch');
    var recentWrap = byId('answerRecentWrap');
    var recentEl = byId('answerRecent');
    var footEl = byId('answerFoot');
    var reasonsBtn = byId('answerReasonsBtn');
    if (!j) {
      if (panel.dataset.level !== '') panel.dataset.level = '';
      if (labelEl) setTextEl(labelEl, '正在读取本机数据…');
      if (stmtEl) setTextEl(stmtEl, '—');
      if (metaEl) setTextEl(metaEl, '');
      if (reasonsBtn) setHidden(reasonsBtn, true);
      if (blindEl) setHidden(blindEl, true);
      if (todoWrap) setHidden(todoWrap, true);
      if (watchWrap) setHidden(watchWrap, true);
      if (recentWrap) setHidden(recentWrap, true);
      if (footEl) setHidden(footEl, true);
      updateStatusButton(null);
      return;
    }
    var now = ctx.snap.ts || Math.floor(Date.now() / 1000);
    var level = j.level || 'ok';
    var prevLevel = panel.dataset.level || '';
    if (prevLevel !== level) panel.dataset.level = level;
    // 仅级别变化时让读屏播报：同一级别内的计数刷新不打断用户
    if (labelEl) {
      if (prevLevel && prevLevel !== level) {
        labelEl.setAttribute('aria-live', 'polite');
        setTimeout(function () {
          if (labelEl && panel.dataset.level === level) labelEl.setAttribute('aria-live', 'off');
        }, 1200);
      } else if (prevLevel === level && labelEl.getAttribute('aria-live') !== 'off') {
        labelEl.setAttribute('aria-live', 'off');
      }
      if (labelEl.textContent !== String(j.label || '—')) labelEl.textContent = String(j.label || '—');
    }
    if (stmtEl) {
      var stmt = j.statement || '—';
      if (stmtEl.textContent !== stmt) stmtEl.textContent = stmt;
    }
    // 时间锚点：上次查看 + 已监测 + 本次开机 + 首启 24h 历史积累
    if (metaEl) {
      var metaHtml = answerMetaHtml(now, j);
      if (metaEl._ansMeta !== metaHtml) {
        metaEl.innerHTML = metaHtml;
        metaEl._ansMeta = metaHtml;
      }
    }
    // 依据
    var reasons = j.reasons || [];
    if (reasonsBtn) {
      setHidden(reasonsBtn, !reasons.length);
      var exp = state.answerOpen && reasons.length ? 'true' : 'false';
      if (reasonsBtn.getAttribute('aria-expanded') !== exp) {
        reasonsBtn.setAttribute('aria-expanded', state.answerOpen && reasons.length ? 'true' : 'false');
      }
    }
    if (reasonsEl) {
      if (reasons.length && state.answerOpen) {
        var reasonHtml = reasons.map(answerReasonRow).join('') +
          '<div class="ans-reason-meta">来自 ' + esc(currentRules().length) + ' 条内置规则的实时判断；' +
          '“需要处理”与铃铛计数同源。状态级别只在正常 / 留意 / 需要处理之间变化时播报。</div>';
        if (reasonsEl._ansHtml !== reasonHtml) {
          reasonsEl.innerHTML = reasonHtml;
          reasonsEl._ansHtml = reasonHtml;
        }
        setHidden(reasonsEl, false);
      } else {
        setHidden(reasonsEl, true);
      }
    }
    // 盲区（只列相关项）
    var spots = j.blind_spots || [];
    if (blindEl) {
      if (spots.length) {
        var blindHtml = '<b>暂无法读取</b>' + spots.map(function (b) {
          return '<span class="ab-item" title="' + esc(b.reason || '') + '">' + esc(b.label || b.key) + '</span>';
        }).join('');
        if (blindEl._ansBlind !== blindHtml) {
          blindEl.innerHTML = blindHtml;
          blindEl._ansBlind = blindHtml;
        }
        setHidden(blindEl, false);
      } else {
        setHidden(blindEl, true);
      }
    }
    // 需要你做什么（≤3）
    var todo = j.todo || [];
    if (todoWrap && todoEl) {
      if (todo.length) {
        var todoHtml = todo.slice(0, 3).map(function (it) { return answerItemHtml(it, false); }).join('');
        if (todoEl._ansHtml !== todoHtml) {
          todoEl.innerHTML = todoHtml;
          todoEl._ansHtml = todoHtml;
        }
        setHidden(todoWrap, false);
      } else {
        setHidden(todoWrap, true);
      }
    }
    // 留意（去掉已在待办里的）
    var seenKey = {};
    todo.forEach(function (it) { if (it && it.key) seenKey[it.key] = true; });
    var watch = (j.watch || []).filter(function (it) {
      return it && !seenKey[it.key];
    }).slice(0, 5);
    if (watchWrap && watchEl) {
      if (watch.length) {
        var watchHtml = watch.map(function (it) { return answerItemHtml(it, true); }).join('');
        if (watchEl._ansHtml !== watchHtml) {
          watchEl.innerHTML = watchHtml;
          watchEl._ansHtml = watchHtml;
        }
        setHidden(watchWrap, false);
      } else {
        setHidden(watchWrap, true);
      }
    }
    // 最近变化（≤5）
    var recent = j.recent_changes || [];
    if (recentWrap && recentEl) {
      var recentHtml = recent.length
        ? recent.slice(0, 5).map(function (ev) { return answerRecentRow(ev, now); }).join('')
        : '<div class="ans-empty">近期没有记录到变化（告警触发 / 恢复、系统重启与阵列状态变化会出现在这里）。</div>';
      if (recentEl._ansHtml !== recentHtml) {
        recentEl.innerHTML = recentHtml;
        recentEl._ansHtml = recentHtml;
      }
      setHidden(recentWrap, false);
    }
    // 底部「查看全部告警」入口（原「值得关注」面板的查看全部入口并入答案层）
    if (footEl) {
      var allTotal = Number((ctx.summary && ctx.summary.total) || 0);
      setText('answerAllTxt', '查看全部告警' + (allTotal > 0 ? '（' + allTotal + ' 条）' : ''));
      setHidden(footEl, false);
    }
    updateStatusButton(j);
  }

  // 概览「值得关注」：持续中与近 24 小时的告警事件（最多 4 条，含已恢复；仅记录不进）
  function renderWorth(ctx) {
    var s = ctx.summary || {};
    var worth = ctx.worth || [];
    var allBtn = byId('worthAll');
    if (allBtn) {
      setHTMLCachedEl(allBtn, '查看全部' + ((s.total || 0) > 0 ? ' ' + (s.total || 0) + ' 条' : '') +
        ' <svg class="ic" aria-hidden="true"><use href="#i-chev"/></svg>');
    }
    var rows = byId('worthRows');
    if (!rows) return;
    if (!worth.length) {
      setHTMLCached('worthRows', '<div class="row" style="cursor:default">' +
        '<span class="chip c-gray"><svg class="ic" aria-hidden="true"><use href="#i-rings"/></svg></span>' +
        '<span class="rt"><span class="rtitle">暂无值得关注的事件</span>' +
        '<span class="rdesc">系统平稳。' + currentRules().length + ' 条内置规则达到阈值后会出现在这里。</span></span></div>');
      return;
    }
    var now = ctx.snap.ts || Math.floor(Date.now() / 1000);
    var worthHtml = worth.slice(0, 4).map(function (ev) {
      var v = ruleVisual(ev.rule);
      var ongoing = ev.status === 'ongoing';
      var badge = ongoing ? '持续中' : fmtDurationShort(ev.duration_seconds);
      return '<div class="row" role="button" tabindex="0" data-entity="' + esc(ent('alert', ev.id)) + '">' +
        '<span class="chip ' + v.cls + '"><svg class="ic" aria-hidden="true"><use href="#' + v.icon + '"/></svg></span>' +
        '<span class="rt"><span class="rtitle">' + esc(ev.title || ruleNameById(ev.rule)) +
        ' <span class="count">' + esc(badge) + '</span>' + ackBadgeHtml(ev) + '</span>' +
        '<span class="rdesc">' + esc(ev.detail || '') + '</span></span>' +
        '<span class="rside"><span class="nowv">峰值 ' + esc(fmtRuleVal(ev.peak, ev.unit)) + '</span>' +
        '<span class="tag">' + esc(alertKindLabel(ev)) + '</span>' +
        '<span class="time">' + esc(timeAgo(ev.started_at, now)) + '</span></span></div>';
    }).join('');
    setHTMLCached('worthRows', worthHtml);
  }

  function renderOvTemp(ctx) {
    var se = ctx.sensors, st = ctx.storage;
    // 温度与风扇
    var lim = tempLimits();
    var cpuTemp = se.cpu_package != null ? se.cpu_package : se.cpu_max;
    setText('ovTempNum', cpuTemp != null ? String(Math.round(cpuTemp)) : '—');
    var ovNum = byId('ovTempNum');
    if (ovNum) {
      var cpuHot = cpuTemp != null && Number(cpuTemp) >= lim.cpu.warn;
      if (ovNum.classList.contains('is-hot') !== cpuHot) ovNum.classList.toggle('is-hot', cpuHot);
      var cpuTip = cpuHot ? ('超过温度阈值 ' + fmtNum(lim.cpu.warn, 0) + '°C')
        : (se.disabled ? '已在设置中关闭温度与风扇采集' : '');
      if (ovNum.title !== cpuTip) {
        ovNum.title = cpuHot ? ('超过温度阈值 ' + fmtNum(lim.cpu.warn, 0) + '°C')
        : (se.disabled ? '已在设置中关闭温度与风扇采集' : '');
      }
    }
    var disks = (ctx.storage && ctx.storage.disks) || [];
    var diskMax = se.disk_max, diskAlert = false;
    disks.forEach(function (d) {
      if (d.temp_c != null && !isNaN(d.temp_c) && (diskMax == null || Number(d.temp_c) > Number(diskMax))) {
        diskMax = d.temp_c;
      }
      if (diskTempTier(d)) diskAlert = true;
    });
    if (!disks.length) {
      (se.items || []).forEach(function (it) {
        if (!it || (it.kind !== 'disk' && it.kind !== 'nvme')) return;
        var fd = { name: it.disk || it.label || '', temp_c: it.temp_c, rotational: it.kind === 'disk' };
        if (diskTempTier(fd)) diskAlert = true;
      });
    }
    setText('ovTempDisk', fmtTemp(diskMax));
    var ovDisk = byId('ovTempDisk');
    if (ovDisk) {
      if (ovDisk.classList.contains('is-hot') !== diskAlert) ovDisk.classList.toggle('is-hot', diskAlert);
      setAttrIf(ovDisk, 'title', diskAlert ? '有硬盘温度超过阈值，详见存储页或传感页' : '');
    }
    setText('ovTempPeak', fmtTemp(st.today_temp_max));
    var ovPeak = byId('ovTempPeak');
    if (ovPeak) {
      var peakHot = st.today_temp_max != null && Number(st.today_temp_max) >= lim.cpu.warn;
      if (ovPeak.classList.contains('is-hot') !== peakHot) ovPeak.classList.toggle('is-hot', peakHot);
      setAttrIf(ovPeak, 'title', peakHot ? ('今日峰值达到温度阈值 ' + fmtNum(lim.cpu.warn, 0) + '°C') : '');
    }
    var hasFan = se.fan_max != null;
    var fanEl = byId('ovTempFan');
    setText('ovTempFan', hasFan ? se.fan_max + ' RPM' : '—');
    var fanTip = hasFan ? '来自温度传感器' : (se.disabled ? '已在设置中关闭温度与风扇采集'
      : '飞牛平台风扇转速由系统内部管理，应用不接入内部接口；读取成功后显示');
    if (fanEl && fanEl.title !== fanTip) {
      if (fanEl) fanEl.title = hasFan ? '来自温度传感器' : (se.disabled ? '已在设置中关闭温度与风扇采集'
        : '飞牛平台风扇转速由系统内部管理，应用不接入内部接口；读取成功后显示');
    }
    renderTempBand({ track: 'tbTrack', range: 'tbRange', cur: 'tbCur', rangeTxt: 'tbRangeTxt' },
      cpuTemp, st.today_temp_min, st.today_temp_max);
  }

  function renderOverview(ctx) {
    renderWorth(ctx);
    renderAnswer(ctx);
    var cpu = ctx.cpu, mem = ctx.mem, st = ctx.storage, net = ctx.net, se = ctx.sensors;
    // CPU
    setText('ovCpuNum', String(Math.round(num0(cpu.pct))));
    setText('ovCpuNote', cpu.freq_mhz ? fmtNum(cpu.freq_mhz / 1000, 1) + ' GHz' : '');
    setText('ovCpuUser', fmtPct1(num0(cpu.user)));
    setText('ovCpuSys', fmtPct1(num0(cpu.system)));
    setText('ovCpuAvg', fmtPct1(num0(st.today_cpu_avg)));
    setText('ovCpuUptime', fmtUptimeShort(ctx.host.uptime));
    setText('ovBootAt', ctx.host.boot_time ? fmtDateTime(ctx.host.boot_time) : '—');
    setText('ovCpuObserved', fmtUptimeShort(ctx.totals.observed_runtime_seconds));

    // 内存
    setText('ovMemNum', fmtGB(num0(mem.used)));
    setText('ovMemUnit', 'GB');
    setText('ovMemNote', mem.total ? '共 ' + fmtBytes(mem.total) + ' · ' + fmtPct0(mem.pct) : '');
    var parts = mem.parts || {};
    setText('ovMemApp', fmtBytes(num0(parts.app)));
    setText('ovMemCache', fmtBytes(num0(parts.cache)));
    setText('ovMemShared', fmtBytes(num0(parts.shared)));
    setText('ovMemAvail', fmtBytes(num0(mem.available)));

    // 存储（容量口径与存储页一致：数据存储空间合计，不含系统盘）
    var ovPool = storagePoolUsage(st);
    var ovTot = ovPool.has ? ovPool.total : st.total;
    var ovUsed = ovPool.has ? ovPool.used : st.used;
    var ovAvail = ovPool.has ? ovPool.avail : st.avail;
    var ovPct = ovPool.has ? ovPool.pct : st.pct;
    var usedSplit = splitBytes(ovUsed);
    setText('ovDiskNum', usedSplit.num);
    setText('ovDiskUnit', usedSplit.unit);
    setText('ovDiskNote', ovTot ? '共 ' + fmtBytes(ovTot) + ' · ' + fmtPct0(ovPct) : '');
    setText('ovDiskRead', fmtRate(num0(st.read_mbps)));
    setText('ovDiskWrite', fmtRate(num0(st.write_mbps)));
    setText('ovDiskTodayWrite', fmtBytes(num0(st.today_write_bytes)));
    setText('ovDiskAvail', fmtBytes(num0(ovAvail)));
    var stackbar = byId('stackbar');
    if (stackbar) {
      var segs = $$('.segbar', stackbar);
      var segUsed = segs[0], segFree = segs[1];
      var lgs = $$('#stackLegend .lg');
      var lgUsed = lgs[0], lgFree = lgs[1];
      if (segUsed) {
        setStyleIf(segUsed, '--sc', 'var(--disk)');
        if (lgUsed) setStyleIf(lgUsed, '--sc', 'var(--disk)');
      }
      if (ovTot > 0 && ovUsed != null) {
        var u = Math.max(0, Number(ovUsed) || 0);
        var f = Math.max(0, Number(ovAvail) || 0);
        var sum = u + f || 1;
        if (segUsed) setStyleIf(segUsed, 'flex', ((u / sum) * 100).toFixed(2) + ' 1 0');
        if (segFree) setStyleIf(segFree, 'flex', ((f / sum) * 100).toFixed(2) + ' 1 0');
        if (lgUsed) setHTMLCachedEl(lgUsed, '<i></i>已用 ' + esc(fmtBytes(ovUsed)));
        if (lgFree) setHTMLCachedEl(lgFree, '<i></i>可用 ' + esc(fmtBytes(ovAvail)));
        setAttrIf(stackbar, 'aria-label', '存储容量：已用 ' + fmtBytes(ovUsed) + '，可用 ' + fmtBytes(ovAvail));
      } else {
        // 已用为 0 时不画橙色段，避免容量条显示「用了一半」和图例「已用 0 B」打架
        if (segUsed) setStyleIf(segUsed, 'flex', '0 1 0');
        if (segFree) setStyleIf(segFree, 'flex', '1 1 0');
        if (lgUsed) setHTMLCachedEl(lgUsed, '<i></i>已用 ' + esc(fmtBytes(num0(ovUsed))));
        if (lgFree) setHTMLCachedEl(lgFree, '<i></i>可用 ' + esc(fmtBytes(num0(ovAvail))));
      }
    }

    // 网络
    setText('ovNetNum', fmtRateNum(num0(net.rx_mbps)));
    setText('ovNetUpNum', fmtRateNum(num0(net.tx_mbps)));
    setText('ovNetNote', (num0(net.online_count)) + ' 个接口在线');
    setText('ovNetToday', fmtBytes(num0(net.today_rx_bytes) + num0(net.today_tx_bytes)));
    var week = net.week, month = net.month;
    setText('ovNetWeek', fmtBytes(num0(week && week.rx_bytes) + num0(week && week.tx_bytes)));
    setText('ovNetMonth', fmtBytes(num0(month && month.rx_bytes) + num0(month && month.tx_bytes)));
    var pif = primaryIface(net.interfaces);
    setText('ovNetLink', pif ? fmtLinkSpeed(pif) : '—');

    // 温度与风扇
    renderOvTemp(ctx);

    // GPU / NPU 概览卡（有硬件才显示）
    renderAccelOverview('gpu', ctx);
    renderAccelOverview('npu', ctx);
  }

  function ruleVisual(rule) {
    if (rule === 'temp_high' || rule === 'disk_temp') return { cls: 'c-temp', icon: 'i-temp' };
    if (rule === 'cpu_high') return { cls: 'c-cpu', icon: 'i-cpu' };
    if (rule === 'mem_low') return { cls: 'c-mem', icon: 'i-mem' };
    if (rule === 'disk_write') return { cls: 'c-disk', icon: 'i-disk' };
    if (rule === 'storage_cap') return { cls: 'c-disk', icon: 'i-rings' };
    if (rule === 'array_degraded') return { cls: 'c-disk', icon: 'i-server' };
    if (rule === 'disk_health') return { cls: 'c-disk', icon: 'i-shield' };
    if (rule === 'net_io') return { cls: 'c-net', icon: 'i-net' };
    return { cls: 'c-gray', icon: 'i-alert' };
  }
  function ruleShort(rule) {
    if (rule === 'temp_high') return '温度';
    if (rule === 'cpu_high') return 'CPU';
    if (rule === 'mem_low') return '内存';
    if (rule === 'disk_write') return '磁盘';
    if (rule === 'net_io') return '网络';
    if (rule === 'disk_temp') return '硬盘温度';
    if (rule === 'storage_cap') return '存储容量';
    if (rule === 'array_degraded') return '阵列';
    if (rule === 'disk_health') return '硬盘健康';
    return '告警';
  }
  // 告警类别标签：kind 是告警对象的类别（硬盘 / 存储空间 / 容器…）；
  // 磁盘写入量 / 网络流量按时间窗口累计、没有具体对象，旧版本曾把占位词
  // 「窗口」写进 kind，这里视为空并回退规则短名（磁盘 / 网络）。
  function alertKind(ev) {
    var k = String((ev && ev.kind) || '').trim();
    return (!k || k === '窗口') ? '' : k;
  }
  function alertKindLabel(ev) {
    return alertKind(ev) || ruleShort(ev && ev.rule);
  }
  // 记录筛选用类别：与记录表「类别」列口径一致（按规则分组）
  function ruleCategory(rule) {
    for (var i = 0; i < ALERT_CATEGORIES.length; i++) {
      if (ALERT_CATEGORIES[i].rules.indexOf(rule) !== -1) return ALERT_CATEGORIES[i];
    }
    return null;
  }
  function ruleCategoryLabel(rule) {
    var c = ruleCategory(rule);
    return c ? c.label : ruleShort(rule);
  }
  // 严重程度：故障 / 严重 / 警告
  var SEV_LABELS = { critical: '故障', severe: '严重', warning: '警告' };
  var MODE_LABELS = { call: '主动提醒', record: '仅记录', off: '停用' };
  function sevLabel(sev) {
    return SEV_LABELS[sev] || '警告';
  }
  function sevBadge(sev) {
    var key = SEV_LABELS[sev] ? sev : 'warning';
    return '<span class="sev sev-' + key + '"><i></i>' + esc(sevLabel(key)) + '</span>';
  }
  function sevDot(sev) {
    var key = SEV_LABELS[sev] ? sev : 'warning';
    return '<i class="sevdot sev-' + key + '" aria-hidden="true"></i>';
  }
  // 枚举型字段的中文标签（严重程度有语义标签，其余回落到原值）
  function enumLabel(v) {
    // 未知枚举不回显原值（可能是内部串），统一落到「其他」
    return SEV_LABELS[v] || MODE_LABELS[v] || '其他';
  }
  // 最高两级（故障 / 严重）才触发紧急提醒：与 0.1.3 的「critical」集合保持一致
  function isTopSeverity(sev) {
    return sev === 'critical' || sev === 'severe';
  }
  function alertFilterRules(cat) {
    var c = null;
    for (var i = 0; i < ALERT_CATEGORIES.length; i++) {
      if (ALERT_CATEGORIES[i].key === cat) { c = ALERT_CATEGORIES[i]; break; }
    }
    return c ? c.rules : [];
  }
  function currentRules() {
    if (state.alerts && state.alerts.rules) return state.alerts.rules;
    return FALLBACK_RULES;
  }
  function ruleNameById(id) {
    var rules = currentRules();
    for (var i = 0; i < rules.length; i++) if (rules[i].id === id) return rules[i].name;
    // 兜底用本地中文名表，绝不回显内部规则 id
    var local = (FALLBACK_RULES || []).filter(function (r) { return r && r.id === id; })[0];
    if (local && local.name) return local.name;
    return '告警';
  }

  function rulePage(rule) {
    if (rule === 'cpu_high') return 'cpu';
    if (rule === 'mem_low') return 'memory';
    if (rule === 'net_io') return 'network';
    if (rule === 'temp_high') return 'sensors';
    if (rule === 'disk_write' || rule === 'disk_temp' || rule === 'storage_cap' ||
      rule === 'array_degraded' || rule === 'disk_health') return 'storage';
    return 'overview';
  }

  function groupProcs(list, key) {
    var map = {}, order = [];
    (list || []).forEach(function (p) {
      if (!p || p[key] == null) return;
      var v = Number(p[key]);
      if (!isFinite(v)) return;
      var name = p.name || ('PID ' + p.pid);
      if (!map[name]) { map[name] = { name: name, v: 0, best: -1, pid: p.pid }; order.push(name); }
      var g = map[name];
      g.v += v;
      if (v > g.best) { g.best = v; g.pid = p.pid; }
    });
    return order.map(function (k) { return map[k]; });
  }

  function nowShades(base) {
    return [
      base,
      'color-mix(in srgb, ' + base + ' 76%, transparent)',
      'color-mix(in srgb, ' + base + ' 58%, transparent)',
      'color-mix(in srgb, ' + base + ' 42%, transparent)',
      'color-mix(in srgb, ' + base + ' 28%, transparent)'
    ];
  }

  function nowDonut(rows, ariaLabel) {
    var list = (rows || []).filter(function (r) {
      return r.v != null && isFinite(Number(r.v)) && Number(r.v) > 0;
    });
    var total = 0;
    list.forEach(function (r) { total += Number(r.v); });
    var r = 42, c = 2 * Math.PI * r, gap = list.length > 1 ? 2.2 : 0;
    var html = '<svg viewBox="0 0 100 100" role="img" aria-label="' + esc(ariaLabel) + '">' +
      '<circle class="dn-track" cx="50" cy="50" r="' + r + '"/>';
    if (total > 0) {
      var acc = 0;
      list.forEach(function (row, i) {
        var frac = Number(row.v) / total;
        var len = frac * c;
        var draw = Math.max(len - gap, Math.min(len, 1));
        html += '<circle class="dn-seg" data-seg="' + i + '" cx="50" cy="50" r="' + r + '" style="stroke:' + row.color + '"' +
          ' stroke-dasharray="' + draw.toFixed(2) + ' ' + (c - draw).toFixed(2) + '"' +
          ' stroke-dashoffset="' + (-(acc * c + gap / 2)).toFixed(2) + '"' +
          ' transform="rotate(-90 50 50)"/>';
        acc += frac;
      });
    }
    return html + '</svg>';
  }

  // 此刻面板：原地更新（结构只建一次，之后只写真的变了的属性 / 文本 / 弧段）
  function nowMemRowHtml(d, i) {
    return '<div class="nl-row nl-mem" data-memcat="' + d.id + '" data-memlabel="' + esc(d.label) + '"' +
      ' data-memval="' + esc(d.valTxt) + '" data-mempct="' + esc(d.pctTxt) + '" data-seg="' + i + '" tabindex="0" role="button"' +
      ' aria-label="' + esc(d.aria) + '">' +
      '<i class="nl-dot" style="background:' + d.color + '"></i>' +
      '<span class="nl-name">' + esc(d.label) + '</span>' +
      '<b class="nl-val">' + esc(d.valTxt) + '</b>' +
      '<em class="nl-pct">' + esc(d.pctTxt) + '</em></div>';
  }

  function nowRankRowHtml(d, idx) {
    var attrs = d.entity
      ? ' data-entity="' + esc(d.entity) + '" role="button" tabindex="0" aria-label="' + esc(d.aria) + '"'
      : '';
    return '<div class="nl-row" data-seg="' + idx + '"' + attrs + '>' +
      '<i class="nl-dot" style="background:' + d.color + '"></i>' +
      '<span class="nl-name">' + esc(d.name) + '</span><b class="nl-val">' + esc(d.valTxt) + '</b></div>';
  }

  function nowPatchDonut(svg, rows, ariaLabel) {
    if (!svg) return;
    setAttrIf(svg, 'aria-label', ariaLabel);
    var list = (rows || []).filter(function (r) {
      return r.v != null && isFinite(Number(r.v)) && Number(r.v) > 0;
    });
    var total = 0;
    list.forEach(function (r) { total += Number(r.v); });
    var r = 42, c = 2 * Math.PI * r, gap = list.length > 1 ? 2.2 : 0;
    var want = total > 0 ? list.length : 0;
    var segs = $$('.dn-seg', svg);
    if (segs.length !== want) {
      var html = nowDonut(rows, ariaLabel);
      if (svg._html === html) return;
      svg._html = html;
      svg.innerHTML = html.replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '');
      segs = $$('.dn-seg', svg);
    }
    if (total <= 0) return;
    var acc = 0;
    list.forEach(function (row, i) {
      var frac = Number(row.v) / total;
      var len = frac * c;
      var draw = Math.max(len - gap, Math.min(len, 1));
      var seg = segs[i];
      if (!seg) return;
      setAttrIf(seg, 'stroke-dasharray', draw.toFixed(2) + ' ' + (c - draw).toFixed(2));
      setAttrIf(seg, 'stroke-dashoffset', (-(acc * c + gap / 2)).toFixed(2));
      setStyleIf(seg, 'stroke', row.color);
      acc += frac;
    });
  }

  function nowPatchLegend(el, descs, emptyHtml) {
    if (!el) return;
    if (!descs.length) {
      if (el._nowKind === 'empty') return;
      if (setHTMLCachedEl(el, emptyHtml)) {
        el._nowRows = [];
        el._nowKind = 'empty';
      }
      return;
    }
    var prev = el._nowRows;
    var same = !!prev && el._nowKind !== 'empty' && prev.length === descs.length;
    if (same) {
      for (var k = 0; k < descs.length; k++) {
        if (prev[k].kind !== descs[k].kind || prev[k].id !== descs[k].id) { same = false; break; }
      }
    }
    if (!same) {
      var html = descs.map(function (d, i) {
        return d.kind === 'mem' ? nowMemRowHtml(d, i) : nowRankRowHtml(d, i);
      }).join('');
      if (el._html !== html) {
        el.innerHTML = html;
        el._html = html;
      }
      el._nowRows = descs.slice();
      el._nowKind = descs[0].kind;
      return;
    }
    var rows = el.children;
    for (var i = 0; i < descs.length; i++) {
      var d = descs[i], p = prev[i], row = rows[i];
      if (!row) {
        el._nowRows = null;
        return nowPatchLegend(el, descs, emptyHtml);
      }
      if (d.kind === 'mem') {
        if (p.valTxt !== d.valTxt) {
          setAttrIf(row, 'data-memval', d.valTxt);
          setTextEl($('.nl-val', row), d.valTxt);
        }
        if (p.pctTxt !== d.pctTxt) {
          setAttrIf(row, 'data-mempct', d.pctTxt);
          setTextEl($('.nl-pct', row), d.pctTxt);
        }
        if (p.aria !== d.aria) setAttrIf(row, 'aria-label', d.aria);
      } else {
        if (p.name !== d.name) setTextEl($('.nl-name', row), d.name);
        if (p.valTxt !== d.valTxt) setTextEl($('.nl-val', row), d.valTxt);
        if (p.color !== d.color) setStyleIf($('.nl-dot', row), 'background', d.color);
        if (p.entity !== d.entity) {
          if (d.entity) {
            setAttrIf(row, 'data-entity', d.entity);
            setAttrIf(row, 'role', 'button');
            setAttrIf(row, 'tabindex', '0');
          } else {
            if (row.hasAttribute('data-entity')) row.removeAttribute('data-entity');
            if (row.hasAttribute('role')) row.removeAttribute('role');
            if (row.hasAttribute('tabindex')) row.removeAttribute('tabindex');
          }
        }
        if (p.aria !== d.aria && d.entity) setAttrIf(row, 'aria-label', d.aria);
      }
      prev[i] = d;
    }
  }

  function nowInitParts(grid) {
    return $$('.nowcard', grid).map(function (card) {
      return {
        card: card,
        title: $('.nc-title', card),
        meta: $('.nc-meta', card),
        svg: $('.nc-donut svg', card),
        b: $('.nc-center b', card),
        em: $('.nc-center em', card),
        legend: $('.nc-legend', card)
      };
    });
  }

  function nowInitLegendCaches(grid, cards) {
    var legends = $$('.nc-legend', grid);
    cards.forEach(function (c, i) {
      var el = legends[i];
      if (!el) return;
      el._nowRows = c.legend.slice();
      el._nowKind = c.legend.length ? c.legend[0].kind : 'empty';
      el._html = c.legend.length ? c.legend.map(function (d, j) {
        return d.kind === 'mem' ? nowMemRowHtml(d, j) : nowRankRowHtml(d, j);
      }).join('') : c.empty;
    });
  }

  function nowPatchCards(parts, cards) {
    cards.forEach(function (c, i) {
      var p = parts[i];
      if (!p) return;
      setAttrIf(p.card, 'aria-label', c.label);
      setTextEl(p.title, c.title);
      setTextEl(p.meta, c.meta);
      setTextEl(p.b, c.center);
      setClassIf(p.b, 'is-sm', c.centerSm);
      setTextEl(p.em, c.centerEm);
      nowPatchDonut(p.svg, c.rows, c.aria);
      nowPatchLegend(p.legend, c.legend, c.empty);
    });
  }

  function nowUsageItems(useBox, runningBoxes, procs) {
    var cpuItems = [], memItems = [];
    if (useBox) {
      runningBoxes.forEach(function (c) {
        if (c.cpu_pct != null && Number(c.cpu_pct) > 0) {
          cpuItems.push({ name: entityLabelOf('container', c.id, c.name), v: Number(c.cpu_pct), entity: ent('container', c.id) });
        }
        if (c.mem_bytes != null && Number(c.mem_bytes) > 0) {
          memItems.push({ name: entityLabelOf('container', c.id, c.name), v: Number(c.mem_bytes), entity: ent('container', c.id) });
        }
      });
    } else {
      groupProcs(procs.top_cpu, 'cpu_pct').forEach(function (g) {
        if (g.v > 0) cpuItems.push({ name: g.name, v: g.v, entity: ent('process', g.pid) });
      });
      groupProcs(procs.top_mem, 'mem_bytes').forEach(function (g) {
        if (g.v > 0) memItems.push({ name: g.name, v: g.v, entity: ent('process', g.pid) });
      });
    }
    cpuItems.sort(function (a, b) { return b.v - a.v; });
    memItems.sort(function (a, b) { return b.v - a.v; });
    return { cpu: cpuItems, mem: memItems };
  }

  function nowMemCats(mem, mtotal) {
    var parts = mem.parts || {};
    var idleColor = 'color-mix(in srgb, var(--ink-3) 46%, transparent)';
    var cats = [
      { id: 'app', label: '应用', color: 'var(--mem)', v: numOrNull(parts.app) },
      { id: 'cache', label: '缓存', color: 'var(--cpu)', v: numOrNull(parts.cache) },
      { id: 'shared', label: '共享', color: 'var(--temp)', v: numOrNull(parts.shared) },
      { id: 'slab', label: '内核 Slab', color: 'var(--disk)', v: numOrNull(parts.slab) },
      { id: 'idle', label: '空闲', color: idleColor, v: numOrNull(parts.idle) }
    ];
    function pctOf(c) {
      return mtotal > 0 && c.v != null ? Math.round(Number(c.v) / mtotal * 100) + '%' : '—';
    }
    var rows = cats.map(function (c) { return { v: c.v, color: c.color }; });
    var aria = '内存构成环形图：' + cats.map(function (c) { return c.label + ' ' + pctOf(c); }).join('，');
    var descs = mtotal > 0 ? cats.map(function (c) {
      var valTxt = fmtBytes(c.v), pctTxt = pctOf(c);
      return {
        kind: 'mem', id: c.id, v: c.v, color: c.color, label: c.label,
        valTxt: valTxt, pctTxt: pctTxt,
        aria: c.label + ' ' + valTxt + ' ' + pctTxt + '，查看说明'
      };
    }) : [];
    return { rows: rows, aria: aria, descs: descs };
  }

  function renderNow(ctx) {
    var grid = byId('nowGrid');
    var all = byId('nowAll');
    if (!grid) return;
    var mem = ctx.mem || {}, cpu = ctx.cpu || {}, boxes = ctx.boxes || {}, procs = ctx.procs || {};

    // 多个运行中容器时按容器看，否则按进程看（单个容器成不了环形图）
    var runningBoxes = boxes.available ? (boxes.items || []).filter(function (c) {
      return c.state === 'running' && (c.cpu_pct != null || c.mem_bytes != null);
    }) : [];
    var useBox = boxes.available && runningBoxes.length >= 2;

    if (boxes.available) {
      if (all) {
        if (all.dataset.go !== 'containers') all.dataset.go = 'containers';
        setHTMLCachedEl(all, '全部 ' + (ctx.boxes.total || 0) + ' 个 <svg class="ic" aria-hidden="true"><use href="#i-chev"/></svg>');
      }
    } else if (all) {
      if (all.dataset.go !== 'cpu') all.dataset.go = 'cpu';
      setHTMLCachedEl(all, '进程 <svg class="ic" aria-hidden="true"><use href="#i-chev"/></svg>');
    }

    var mtotal = numOrNull(mem.total) || 0;
    if (!mtotal && !(procs.total || 0) && !runningBoxes.length) {
      setHTMLCached('nowGrid', emptyRow('正在采集进程与容器数据…'));
      grid._nowParts = null;
      return;
    }

    // ---- 1. 内存构成 ----
    var mc = nowMemCats(mem, mtotal);
    var memTypeRows = mc.rows, memTypeAria = mc.aria, memTypeDescs = mc.descs;

    // ---- 2/3. 占用排行（容器或进程） ----
    var usedBytes = numOrNull(mem.used) || 0;
    var cpuShades = nowShades('var(--cpu)'), memShades = nowShades('var(--mem)');
    var otherColor = 'color-mix(in srgb, var(--ink-3) 55%, transparent)';
    var usageItems = nowUsageItems(useBox, runningBoxes, procs);
    var cpuItems = usageItems.cpu, memItems = usageItems.mem;

    function nowRankDesc(r, valTxt, kindTxt, idx) {
      return {
        kind: 'rank', id: r.entity || ('rest:' + idx), v: r.v, color: r.color,
        entity: r.entity, name: r.name, valTxt: valTxt,
        aria: r.name + ' ' + kindTxt + ' ' + valTxt + '，查看详情'
      };
    }

    // CPU 卡
    var cpuTop = cpuItems.slice(0, 5), cpuRest = 0;
    cpuItems.slice(5).forEach(function (it) { cpuRest += it.v; });
    var cpuRows = cpuTop.map(function (it, i) {
      return { name: it.name, v: it.v, entity: it.entity, color: cpuShades[i] };
    });
    if (cpuRest > 0) cpuRows.push({ name: '其他', v: cpuRest, color: otherColor });
    var cpuAria = 'CPU 占用环形图：' + (cpuRows.length
      ? cpuRows.map(function (r) { return r.name + ' ' + fmtPct1(r.v); }).join('，')
      : '当前没有明显占用');
    var cpuDescs = cpuRows.map(function (r, i) {
      return nowRankDesc(r, fmtPct1(r.v), 'CPU', i);
    });

    // 内存占用卡
    var listedMem = 0;
    memItems.forEach(function (it) { listedMem += it.v; });
    var procMemTotal = numOrNull(procs.mem_total_bytes);
    var memUseTotal = 0, memCenterLabel = '进程占用';
    if (useBox) {
      memUseTotal = numOrNull(boxes.mem_bytes) || listedMem;
      memCenterLabel = '容器占用';
    } else if (procMemTotal != null && procMemTotal > 0) {
      memUseTotal = procMemTotal;
    } else if (listedMem > 0) {
      memUseTotal = listedMem;
    } else {
      memUseTotal = usedBytes;
      memCenterLabel = '已用内存';
    }
    var memTop = memItems.slice(0, 5), memTopSum = 0;
    memTop.forEach(function (it) { memTopSum += it.v; });
    var memOther = Math.max(0, memUseTotal - memTopSum);
    var memRows = memTop.map(function (it, i) {
      return { name: it.name, v: it.v, entity: it.entity, color: memShades[i] };
    });
    if (memOther > 0) memRows.push({ name: '其他', v: memOther, color: otherColor });
    var memCenterTxt = memUseTotal > 0
      ? (memCenterLabel === '已用内存' ? fmtGB(memUseTotal) + ' GB' : fmtBytes(memUseTotal))
      : '—';
    var memAria = '内存占用环形图：' + (memRows.length
      ? memRows.map(function (r) { return r.name + ' ' + fmtBytes(r.v); }).join('，')
      : '暂未获取进程内存数据');
    var memRankDescs = memRows.map(function (r, i) {
      return nowRankDesc(r, fmtBytes(r.v), '内存', i);
    });

    var cores = ctx.host.cores || cpu.logical || 0;
    var load0 = cpu.load && cpu.load[0] != null ? fmtNum(cpu.load[0], 2) : null;
    var cpuMeta = [cores ? cores + ' 核' : '', load0 != null ? '负载 ' + load0 : ''].filter(Boolean).join(' · ');
    var cpuTitle = useBox ? '各容器 CPU' : '各进程 CPU';
    var memTitle = useBox ? '各容器内存' : '各进程内存';
    var memMeta = useBox ? (runningBoxes.length + ' 个运行中') : ((procs.total || 0) + ' 个进程');

    var cards = [
      { label: '内存构成', title: '内存构成', chip: 'c-mem', icon: 'i-mem',
        meta: mtotal > 0 ? '共 ' + fmtBytes(mtotal) : '',
        center: fmtPct0(mem.pct), centerEm: '已用', centerSm: false,
        rows: memTypeRows, aria: memTypeAria,
        legend: memTypeDescs, empty: '<div class="nl-empty">正在读取内存数据…</div>' },
      { label: cpuTitle, title: cpuTitle, chip: 'c-cpu', icon: 'i-cpu',
        meta: cpuMeta, center: fmtPct0(cpu.pct), centerEm: '当前', centerSm: false,
        rows: cpuRows, aria: cpuAria,
        legend: cpuDescs, empty: '<div class="nl-empty">当前没有明显占用</div>' },
      { label: memTitle, title: memTitle, chip: 'c-mem', icon: 'i-mem',
        meta: memMeta, center: memCenterTxt, centerEm: memCenterLabel, centerSm: memCenterTxt.length > 5,
        rows: memRows, aria: memAria,
        legend: memRankDescs, empty: '<div class="nl-empty">暂未获取进程内存数据</div>' }
    ];
    if (!grid._nowParts || grid.children.length !== 3) {
      var html =
        '<article class="nowcard" data-nowcard="0" aria-label="内存构成">' +
          '<div class="nc-head"><span class="chip c-mem"><svg class="ic" aria-hidden="true"><use href="#i-mem"/></svg></span>' +
            '<h3 class="nc-title">内存构成</h3>' +
            '<span class="nc-meta">' + esc(mtotal > 0 ? '共 ' + fmtBytes(mtotal) : '') + '</span></div>' +
          '<div class="nc-body">' +
            '<div class="nc-donut">' + nowDonut(memTypeRows, memTypeAria) +
              '<span class="nc-center"><b>' + esc(fmtPct0(mem.pct)) + '</b><em>已用</em></span></div>' +
            '<div class="nc-legend">' + (memTypeDescs.length ? memTypeDescs.map(nowMemRowHtml).join('')
              : '<div class="nl-empty">正在读取内存数据…</div>') + '</div>' +
          '</div>' +
        '</article>' +
        '<article class="nowcard" data-nowcard="1" aria-label="' + esc(cpuTitle) + '">' +
          '<div class="nc-head"><span class="chip c-cpu"><svg class="ic" aria-hidden="true"><use href="#i-cpu"/></svg></span>' +
            '<h3 class="nc-title">' + esc(cpuTitle) + '</h3>' +
            '<span class="nc-meta">' + esc(cpuMeta) + '</span></div>' +
          '<div class="nc-body">' +
            '<div class="nc-donut">' + nowDonut(cpuRows, cpuAria) +
              '<span class="nc-center"><b>' + esc(fmtPct0(cpu.pct)) + '</b><em>当前</em></span></div>' +
            '<div class="nc-legend">' + (cpuDescs.length ? cpuDescs.map(nowRankRowHtml).join('')
              : '<div class="nl-empty">当前没有明显占用</div>') + '</div>' +
          '</div>' +
        '</article>' +
        '<article class="nowcard" data-nowcard="2" aria-label="' + esc(memTitle) + '">' +
          '<div class="nc-head"><span class="chip c-mem"><svg class="ic" aria-hidden="true"><use href="#i-mem"/></svg></span>' +
            '<h3 class="nc-title">' + esc(memTitle) + '</h3>' +
            '<span class="nc-meta">' + esc(memMeta) + '</span></div>' +
          '<div class="nc-body">' +
            '<div class="nc-donut">' + nowDonut(memRows, memAria) +
              '<span class="nc-center"><b' + (memCenterTxt.length > 5 ? ' class="is-sm"' : '') + '>' +
              esc(memCenterTxt) + '</b><em>' + esc(memCenterLabel) + '</em></span></div>' +
            '<div class="nc-legend">' + (memRankDescs.length ? memRankDescs.map(nowRankRowHtml).join('')
              : '<div class="nl-empty">暂未获取进程内存数据</div>') + '</div>' +
          '</div>' +
        '</article>';
      setHTMLCached('nowGrid', html);
      grid._nowParts = nowInitParts(grid);
      nowInitLegendCaches(grid, cards);
    }
    nowPatchCards(grid._nowParts, cards);
    // 重绘后把悬停 / 聚焦的高亮补回来
    applyNowHot();
  }

  // 此刻圆环：悬停 / 聚焦时凸显对应分段，并标记图例里对应的那一行
  // 高亮状态按「卡片序号 + 分段序号」保存（不用元素引用）：面板每次轮询会重绘，
  // 元素引用会失效，状态保留才能在重绘后继续凸显。
  var nowHot = null;
  function nowHotState(el) {
    if (!el || !el.getAttribute) return null;
    var seg = el.getAttribute('data-seg');
    var card = el.closest ? el.closest('.nowcard') : null;
    if (seg == null || !card) return null;
    var cid = card.getAttribute('data-nowcard');
    if (cid == null) return null;
    return { card: cid, seg: seg };
  }
  function applyNowHot() {
    var grid = byId('nowGrid');
    if (!grid) return;
    $$('.nowcard', grid).forEach(function (c) {
      var on = !!(nowHot && nowHot.card === c.getAttribute('data-nowcard'));
      setClassIf(c, 'is-hot', on);
      $$('.dn-seg', c).forEach(function (s) {
        var want = on && s.getAttribute('data-seg') === nowHot.seg;
        if (s.classList.contains('is-hot') !== want) s.classList.toggle('is-hot', on && s.getAttribute('data-seg') === nowHot.seg);
      });
      $$('.nl-row', c).forEach(function (r) {
        var wantR = on && r.getAttribute('data-seg') === nowHot.seg;
        if (r.classList.contains('is-hot') !== wantR) r.classList.toggle('is-hot', on && r.getAttribute('data-seg') === nowHot.seg);
      });
    });
  }
  function hotNowRing(el) {
    var st = nowHotState(el);
    var same = (!st && !nowHot) ||
      (!!st && !!nowHot && st.card === nowHot.card && st.seg === nowHot.seg);
    nowHot = st;
    if (same) return;
    applyNowHot();
  }

