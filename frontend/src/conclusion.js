  // ---------- 概览：「系统结论」弹框（首屏结论收进弹框，首页优先展示图表） ----------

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
    html += '<div class="hm-col"><h3>需要处理 <span>' + todo.length + '</span></h3>' +
      (todo.length ? todo.map(function (it) { return healthItemHtml(it, false); }).join('')
        : '<div class="hm-empty">暂时没有需要立刻处理的事项。</div>') + '</div>';
    var watch = h.watch || [];
    html += '<div class="hm-col"><h3>需留意 <span>' + watch.length + '</span></h3>' +
      (watch.length ? watch.map(function (it) { return healthItemHtml(it, true); }).join('')
        : '<div class="hm-empty">没有需要持续留意的项目。</div>') + '</div>';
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

