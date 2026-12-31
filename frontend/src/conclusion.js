  // ---------- 概览：「系统结论」弹框与首屏答案层（首屏结论收进弹框，首页优先展示图表） ----------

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
    return name + (it.subject ? ' · ' + it.subject : '');
  }
  function answerItemHtml(it, isWatch) {
    var soul = '';
    if (it.source === 'service' && it.id) soul = ' data-answer-svc="' + esc(it.id) + '"';
    else if (it.id != null) soul = ' data-entity="' + esc(ent('alert', it.id)) + '"';
    var bits = answerDescBits(it);
    var act = '';
    if (it.source === 'service' && it.id) {
      var locked = state.admin === false;
      act = '<button type="button" class="ans-item-act ans-item-ign" data-service-ignore="' + esc(String(it.id)) + '"' +
        (locked ? ' disabled title="仅管理员可以忽略失败服务"'
          : ' title="不再在系统结论与值得关注中显示（可在设置 → 通用中恢复）"') +
        ' aria-label="忽略系统服务异常：' + esc(answerItemTitle(it)) + '">忽略</button>';
    } else if (!isWatch) {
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

  // 答案层盲区胶囊（只列相关项）
  function renderAnswerBlind(j, blindEl) {
    if (!blindEl) return;
    var spots = j.blind_spots || [];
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

  // 答案层「需要你做什么 / 留意」列表：列表最多 3 / 5 条，标题与「另有 N 项」按真实总数
  function renderAnswerLists(j, todo, todoWrap, todoEl, watchWrap, watchEl) {
    var todoTotal = Number(j.pending_count);
    if (!(todoTotal >= 0) || todoTotal < todo.length) todoTotal = todo.length;
    var todoCountEl = byId('answerTodoCount');
    if (todoCountEl) setTextEl(todoCountEl, todoTotal ? todoTotal + ' 项' : '');
    if (todoWrap && todoEl) {
      var todoMore = Math.max(0, todoTotal - Math.min(todo.length, 3));
      if (todo.length || todoTotal) {
        var todoHtml = todo.slice(0, 3).map(function (it) { return answerItemHtml(it, false); }).join('');
        if (todoMore > 0) {
          todoHtml += '<button type="button" class="ans-more-link" data-answer-go="alerts">另有 ' +
            todoMore + ' 项，查看全部告警</button>';
        }
        if (todoEl._ansHtml !== todoHtml) {
          todoEl.innerHTML = todoHtml;
          todoEl._ansHtml = todoHtml;
        }
        setHidden(todoWrap, false);
      } else {
        setHidden(todoWrap, true);
      }
    }
    var seenKey = {};
    todo.forEach(function (it) { if (it && it.key) seenKey[it.key] = true; });
    var watchAll = (j.watch || []).filter(function (it) {
      return it && !seenKey[it.key];
    });
    var watch = watchAll.slice(0, 5);
    var watchTotal = Number(j.watch_count);
    if (!(watchTotal >= 0) || watchTotal < watch.length) watchTotal = watch.length;
    var watchCountEl = byId('answerWatchCount');
    if (watchCountEl) setTextEl(watchCountEl, watchTotal ? watchTotal + ' 项' : '');
    if (watchWrap && watchEl) {
      var watchMore = Math.max(0, watchTotal - watch.length);
      if (watch.length || watchMore > 0) {
        var watchHtml = watch.map(function (it) { return answerItemHtml(it, true); }).join('');
        if (watchMore > 0) {
          watchHtml += '<button type="button" class="ans-more-link" data-answer-go="alerts">另有 ' +
            watchMore + ' 项，查看全部告警</button>';
        }
        if (watchEl._ansHtml !== watchHtml) {
          watchEl.innerHTML = watchHtml;
          watchEl._ansHtml = watchHtml;
        }
        setHidden(watchWrap, false);
      } else {
        setHidden(watchWrap, true);
      }
    }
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
    renderAnswerBlind(j, blindEl);
    // 需要你做什么 / 留意（列表条数有上限，标题与提示按真实总数）
    var todo = j.todo || [];
    renderAnswerLists(j, todo, todoWrap, todoEl, watchWrap, watchEl);
    // 最近变化（≤5）
    var recent = j.recent_changes || [];
    if (recentWrap && recentEl) {
      var recentHtml = recent.length
        ? recent.slice(0, 5).map(function (ev) { return answerRecentRow(ev, now); }).join('')
        : '<div class="ans-empty">近期没有记录到变化（告警触发 / 升级 / 恢复、系统重启、阵列状态变化与容器事件会出现在这里）。</div>';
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


  function openConclModal() {
    conclEl = conclEl || byId('conclModal');
    if (!conclEl) return;
    if (state.dialogOpen) closeDialog();
    if (state.alertModalOpen) closeAlertModal();
    if (state.shareOpen) closeShare();
    if (state.healthOpen) closeHealthCheck();
    if (state.moreOpen) closeMoreSheet();
    if (settingsOpen) closeSettings(true);
    if (paletteOpen) closePalette();
    if (state.notifOpen) closeNotifPanel();
    if (state.firstRunOpen) closeFirstRun();
    if (drawerOpen) closeDrawer();
    if (state.snapshot) {
      var ctx = snapCtx(state.snapshot);
      if (ctx && ctx.judgment) renderAnswer(ctx);
    }
    state.conclOpen = true;
    rememberFocus('concl');
    conclEl.hidden = false;
    requestAnimationFrame(function () {
      if (state.conclOpen && conclEl) conclEl.classList.add('on');
      var closeBtn = byId('conclClose');
      if (closeBtn) {
        try { closeBtn.focus({ preventScroll: true }); }
        catch (e) { try { closeBtn.focus(); } catch (closeFocusErr) {} }
      }
    });
    var btn = byId('ovStatBtn');
    if (btn && btn.setAttribute) btn.setAttribute('aria-expanded', 'true');
  }

  function closeConclModal() {
    if (!state.conclOpen || !conclEl) return;
    state.conclOpen = false;
    conclEl.classList.remove('on');
    setTimeout(function () { if (!state.conclOpen && conclEl) conclEl.hidden = true; }, 280);
    var btn = byId('ovStatBtn');
    if (btn && btn.setAttribute) btn.setAttribute('aria-expanded', 'false');
    restoreFocus('concl');
  }

  function openHealthCheck() {
    healthEl = healthEl || byId('healthModal');
    if (!healthEl) return;
    if (state.dialogOpen) closeDialog();
    if (state.alertModalOpen) closeAlertModal();
    if (state.conclOpen) closeConclModal();
    if (state.shareOpen) closeShare();
    if (state.moreOpen) closeMoreSheet();
    if (settingsOpen) closeSettings(true);
    if (paletteOpen) closePalette();
    if (state.notifOpen) closeNotifPanel();
    if (state.firstRunOpen) closeFirstRun();
    if (drawerOpen) closeDrawer();
    state.healthOpen = true;
    rememberFocus('health');
    healthEl.hidden = false;
    requestAnimationFrame(function () {
      if (state.healthOpen && healthEl) healthEl.classList.add('on');
      renderHealth();
      var hcClose = byId('healthClose');
      if (hcClose) {
        try { hcClose.focus({ preventScroll: true }); }
        catch (e) { try { hcClose.focus(); } catch (healthFocusErr) {} }
      }
    });
    loadHealthCheck();
  }

  function closeHealthCheck() {
    if (!state.healthOpen || !healthEl) return;
    state.healthOpen = false;
    healthToken++;
    healthEl.classList.remove('on');
    setTimeout(function () { if (!state.healthOpen && healthEl) healthEl.hidden = true; }, 260);
    restoreFocus('health');
  }

  function healthItemHtml(it, isWatch) {
    var title = it.subject
      ? ((it.rule_name || it.title || '事项') + ' · ' + it.subject)
      : (it.rule_name || it.title || '事项');
    var bits = [];
    if (it.detail) bits.push(it.detail);
    if (it.duration_seconds) bits.push('持续 ' + fmtDurationShort(it.duration_seconds));
    var soul = '';
    if (it.source === 'service' && it.id) soul = ' data-entity="' + esc(ent('service', it.id)) + '"';
    else if (it.id != null) soul = ' data-entity="' + esc(ent('alert', it.id)) + '"';
    var clickable = !!soul;
    return '<div class="hm-item' + (isWatch ? ' is-watch' : '') + (clickable ? ' is-link' : '') + '"' +
      (clickable ? ' role="button" tabindex="0"' : '') + soul + '>' +
      sevDot(it.severity) + '<span class="hm-item-main"><b>' + esc(title) + '</b>' +
      (bits.length ? '<span>' + esc(bits.join(' · ')) + '</span>' : '') + '</span></div>';
  }

  function renderHealth() {
    var body = byId('healthBody');
    if (!body) return;
    var h = state.health;
    var loading = !h || !!h.loading;
    var meta = byId('healthMeta');
    if (meta) {
      if (loading) {
        meta.textContent = (state.healthLoading || (h && h.loading)) ? '正在体检…' : '—';
      } else {
        meta.textContent = fmtDateTime(h.generated_at) + (state.healthLoading ? ' · 更新中…' : '');
      }
    }
    var copyBtn = byId('healthCopySummary');
    if (copyBtn) copyBtn.disabled = !(h && !h.loading && h.share_text);
    var html = '';
    if (loading) {
      if (state.healthError) {
        html = '<div class="data-err"><span>体检失败：' + esc(state.healthError) + '</span>' +
          '<button type="button" class="sbtn" data-health-retry="1">重试</button></div>';
      } else {
        html = '<div class="gh-empty">正在体检本机状态…</div>';
      }
      if (body._html !== html) { body._html = html; body.innerHTML = html; }
      return;
    }
    if (state.healthError) {
      html += '<div class="data-err"><span>更新失败：' + esc(state.healthError) + '</span>' +
        '<button type="button" class="sbtn" data-health-retry="1">重试</button></div>';
    }
    var lvl = healthLevelClass(h.level);
    html += '<div class="hm-concl is-' + lvl + '"><span class="hm-dot"></span><div>' +
      '<b>' + esc(h.label || '—') + '</b><p>' + esc(h.statement || '') + '</p></div></div>';
    var m = h.metrics || {};
    var mItems = [
      ['CPU', fmtPct1(m.cpu_pct)],
      ['内存', fmtPct1(m.mem_pct)],
      ['存储', fmtPct1(m.storage_pct)],
      ['CPU 温度', fmtTemp(m.temp_cpu)],
      ['容器', m.containers_total != null ? (Number(m.containers_running || 0) + ' / ' + Number(m.containers_total)) : '—'],
      ['系统服务', m.services_count != null ? (Number(m.services_count) + (m.services_failed ? ' · ' + m.services_failed + ' 失败' : '')) : '—']
    ];
    html += '<div class="hm-metrics">' + mItems.map(function (it) {
      return '<div class="hm-metric"><em>' + esc(it[0]) + '</em><b>' + esc(it[1]) + '</b></div>';
    }).join('') + '</div>';
    html += '<div class="hm-cols">';
    var todo = h.todo || [];
    var todoTotal = h.pending_count != null ? Number(h.pending_count) || 0 : todo.length;
    if (todoTotal < todo.length) todoTotal = todo.length;
    var todoMore = Math.max(0, todoTotal - todo.length);
    html += '<div class="hm-col"><h3>需要处理 <span>' + todoTotal + '</span></h3>' +
      (todo.length ? todo.map(function (it) { return healthItemHtml(it, false); }).join('')
        : '<div class="hm-empty">暂时没有需要立刻处理的事项。</div>') +
      (todoMore > 0 ? '<button type="button" class="hm-more" data-health-go="alerts">另有 ' + todoMore +
        ' 项，查看全部告警</button>' : '') + '</div>';
    var watch = h.watch || [];
    var watchTotal = h.watch_count != null ? Number(h.watch_count) || 0 : watch.length;
    if (watchTotal < watch.length) watchTotal = watch.length;
    var watchMore = Math.max(0, watchTotal - watch.length);
    html += '<div class="hm-col"><h3>需留意 <span>' + watchTotal + '</span></h3>' +
      (watch.length ? watch.map(function (it) { return healthItemHtml(it, true); }).join('')
        : '<div class="hm-empty">没有需要持续留意的项目。</div>') +
      (watchMore > 0 ? '<button type="button" class="hm-more" data-health-go="alerts">另有 ' + watchMore +
        ' 项，查看全部告警</button>' : '') + '</div>';
    html += '</div>';
    var blind = h.blind_spots || [];
    if (blind.length) {
      html += '<div class="hm-blind"><b>暂无法读取</b>' + blind.map(function (b) {
        return '<span>' + esc(b.label || b.key || '') + '</span>';
      }).join('') + '</div>';
    }
    var acts = h.actions || [];
    if (acts.length) {
      html += '<div class="hm-acts">' + acts.map(function (a) {
        if (a.page) {
          return '<button type="button" class="dbtn" data-health-go="' + esc(a.page) + '">' + esc(a.label || '查看') +
            ' <svg class="ic" aria-hidden="true"><use href="#i-chev"/></svg></button>';
        }
        if (a.settings) {
          return '<button type="button" class="dbtn" data-health-settings="' + esc(a.settings) + '">' + esc(a.label || '查看') + '</button>';
        }
        return '';
      }).join('') + '</div>';
    }
    if (body._html !== html) { body._html = html; body.innerHTML = html; }
  }

