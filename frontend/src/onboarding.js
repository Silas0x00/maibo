  // ---------- 使用引导（页内分步聚焦） ----------

  function tourTargetFor(st) {
    if (!st || !st.targets) return null;
    for (var i = 0; i < st.targets.length; i++) {
      var el = $(st.targets[i]);
      if (!el || !el.getClientRects || !el.getClientRects().length) continue;
      var r = el.getBoundingClientRect();
      if (r.width > 1 && r.height > 1) return el;
    }
    return null;
  }

  function placeTourCard(card, rect) {
    var vw = window.innerWidth || 1280;
    var vh = window.innerHeight || 720;
    var gap = 14, margin = 12;
    var cw = card.offsetWidth || 340;
    var ch = card.offsetHeight || 220;
    var maxX = Math.max(margin, vw - cw - margin);
    var maxY = Math.max(margin, vh - ch - margin);
    var sBottom = vh - rect.bottom - gap - margin;
    var sTop = rect.top - gap - margin;
    var sRight = vw - rect.right - gap - margin;
    var sLeft = rect.left - gap - margin;
    var place;
    if (vw < 640) {
      // 窄屏优先放上下，避免说明卡被横向夹到偏离目标
      if (sBottom >= ch) place = 'bottom';
      else if (sTop >= ch) place = 'top';
      else place = sBottom >= sTop ? 'bottom' : 'top';
    } else if (sBottom >= ch) place = 'bottom';
    else if (sRight >= cw) place = 'right';
    else if (sLeft >= cw) place = 'left';
    else if (sTop >= ch) place = 'top';
    else {
      var sides = [['bottom', sBottom], ['top', sTop], ['right', sRight], ['left', sLeft]];
      sides.sort(function (a, b) { return b[1] - a[1]; });
      place = sides[0][0];
    }
    var x, y;
    if (place === 'bottom' || place === 'top') {
      x = rect.left + rect.width / 2 - cw / 2;
      y = place === 'bottom' ? rect.bottom + gap : rect.top - gap - ch;
    } else {
      x = place === 'right' ? rect.right + gap : rect.left - gap - cw;
      y = rect.top + rect.height / 2 - ch / 2;
    }
    x = clamp(x, margin, maxX);
    y = clamp(y, margin, maxY);
    card.style.transform = 'translate3d(' + Math.round(x) + 'px,' + Math.round(y) + 'px,0)';
  }

  function updateTourGeometry() {
    if (!state.tourOpen) return;
    tourEl = tourEl || byId('tour');
    if (!tourEl) return;
    var ring = byId('tourRing');
    var card = byId('tourCard');
    if (!ring || !card) return;
    var st = TOUR_STEPS[state.tourIndex];
    var target = tourTargetFor(st);
    var vw = window.innerWidth || 1280;
    var vh = window.innerHeight || 720;
    if (!target) {
      ring.hidden = true;
      var cw = card.offsetWidth || 340, ch = card.offsetHeight || 220;
      card.style.transform = 'translate3d(' + Math.round(Math.max(12, (vw - cw) / 2)) + 'px,' +
        Math.round(Math.max(12, (vh - ch) / 2)) + 'px,0)';
      return;
    }
    var r = target.getBoundingClientRect();
    var pad = target.classList && target.classList.contains('drv-row') ? 4 : 6;
    var x = Math.max(4, r.left - pad);
    var y = Math.max(4, r.top - pad);
    var w = Math.max(0, r.width + pad * 2);
    var h = Math.max(0, r.height + pad * 2);
    ring.hidden = false;
    ring.style.width = w.toFixed(1) + 'px';
    ring.style.height = h.toFixed(1) + 'px';
    ring.style.borderRadius = (target.classList && target.classList.contains('drv-row')) ? '16px' : '18px';
    ring.style.transform = 'translate3d(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px,0)';
    placeTourCard(card, r);
  }

  function scheduleTourGeometry() {
    if (!state.tourOpen || tourGeoRaf) return;
    tourGeoRaf = requestAnimationFrame(function () {
      tourGeoRaf = 0;
      updateTourGeometry();
    });
  }

  function renderTourCard() {
    var steps = TOUR_STEPS;
    var i = Math.max(0, Math.min(steps.length - 1, Number(state.tourIndex) || 0));
    var st = steps[i];
    state.tourIndex = i;
    setText('tourStep', (i + 1) + ' / ' + steps.length);
    setText('tourTitle', st.title);
    setText('tourText', st.text);
    var list = byId('tourList');
    if (list) list.innerHTML = (st.list || []).map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('');
    var dots = byId('tourDots');
    if (dots) dots.innerHTML = steps.map(function (_, idx) {
      return '<span class="tour-dot' + (idx === i ? ' on' : '') + '"></span>';
    }).join('');
    var prev = byId('tourPrev');
    if (prev) prev.disabled = i === 0;
    var next = byId('tourNext');
    if (next) next.textContent = i === steps.length - 1 ? '完成' : '下一步';
    var skip = byId('tourSkip');
    if (skip) skip.textContent = i === steps.length - 1 ? '关闭' : '跳过';
  }

  function showTourStep(index) {
    if (!state.tourOpen) return;
    var steps = TOUR_STEPS;
    var i = Math.max(0, Math.min(steps.length - 1, Number(index) || 0));
    var st = steps[i];
    state.tourIndex = i;
    renderTourCard();
    if (st.page && state.currentPage !== st.page) {
      showPage(st.page, { replace: true });
    }
    var target = tourTargetFor(st);
    if (target) {
      var reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
      try {
        target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
      } catch (e) { try { target.scrollIntoView(); } catch (scrollErr) {} }
    }
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        if (!state.tourOpen || state.tourIndex !== i) return;
        updateTourGeometry();
        setTimeout(function () {
          if (state.tourOpen && state.tourIndex === i) updateTourGeometry();
        }, 280);
      });
    });
  }

  function openTour(index) {
    tourEl = tourEl || byId('tour');
    if (!tourEl) return;
    if (!state.tourOpen) state.tourStartPage = state.currentPage || 'overview';
    if (state.dialogOpen) closeDialog();
    if (state.alertModalOpen) closeAlertModal();
    if (settingsOpen) closeSettings(true);
    if (paletteOpen) closePalette();
    if (state.notifOpen) closeNotifPanel();
    if (drawerOpen) closeDrawer();
    state.tourIndex = Math.max(0, Math.min(TOUR_STEPS.length - 1, Number(index) || 0));
    state.tourOpen = true;
    rememberFocus('tour');
    tourEl.hidden = false;
    renderTourCard();
    showTourStep(state.tourIndex);
    requestAnimationFrame(function () { if (state.tourOpen) tourEl.classList.add('on'); });
    var next = byId('tourNext');
    if (next) {
      try { next.focus({ preventScroll: true }); } catch (e) { try { next.focus(); } catch (focusErr) {} }
    }
  }

  function closeTour(mark) {
    if (!state.tourOpen || !tourEl) return;
    state.tourOpen = false;
    if (mark !== false) {
      state.onboardingSeen = true;
      try { localStorage.setItem(ONBOARD_KEY, '1'); } catch (e) {}
    }
    tourEl.classList.remove('on');
    var ring = byId('tourRing');
    if (ring) ring.hidden = true;
    setTimeout(function () { if (!state.tourOpen && tourEl) tourEl.hidden = true; }, 260);
    var back = state.tourStartPage;
    state.tourStartPage = '';
    if (back && back !== state.currentPage) showPage(back, { replace: true });
    restoreFocus('tour');
    setTimeout(function () {
      if (state.snapshot && state.snapshot.alerts) maybeShowAlertModal(state.snapshot.alerts);
    }, 320);
  }

  function nextTour() {
    if (!state.tourOpen) return;
    if (state.tourIndex >= TOUR_STEPS.length - 1) {
      closeTour(true);
      showFlash('引导已完成，可随时在 设置 → 通用 → 使用引导 中重新查看');
      return;
    }
    showTourStep(state.tourIndex + 1);
  }

  function prevTour() {
    if (!state.tourOpen || state.tourIndex <= 0) return;
    showTourStep(state.tourIndex - 1);
  }

  function maybeShowTour() {
    if (state.onboardingSeen || state.tourOpen) return;
    if (state.dialogOpen || state.alertModalOpen) return;
    if (settingsOpen || paletteOpen || drawerOpen) return;
    if (!state.snapshot || state.snapshot.loading) return;
    openTour(0);
  }

  // ---------- 30 秒首启卡（替代默认 7 步导览；导览保留在 设置 → 通用 → 使用引导） ----------

  function buildFirstRunBody(ctx) {
    var j = ctx.judgment || {};
    var rules = currentRules().filter(function (r) { return r && r.enabled !== false; });
    var profile = (state.settings && state.settings.alert_profile) ||
      (ctx.settings && ctx.settings.alert_profile) || 'quiet';
    var watchNames = rules.map(function (r) { return r.name || r.id; });
    if (ctx.boxes && ctx.boxes.available && !ctx.boxes.disabled) watchNames.push('容器状态');
    if (ctx.services && ctx.services.available && !ctx.services.disabled) watchNames.push('系统服务失败');
    if (!watchNames.length) watchNames = ['CPU、内存、存储、网络与温度'];
    var recRules = [];
    rules.forEach(function (r) {
      var m = r.mode || (profile === 'quiet' && (r.id === 'net_io' || r.id === 'disk_write') ? 'record' : 'call');
      if (m === 'record') recRules.push(r.name || r.id);
    });
    var whenText = profile === 'quiet'
      ? '当前为「安静」模式（默认）：磁盘写入与网络流量默认仅记录，其余规则主动提醒。'
      : '当前为「标准」模式：所有规则默认主动提醒，逐条修改以规则设置为准。';
    if (recRules.length) whenText += '当前仅记录、不提醒：' + recRules.join('、') + '。';
    whenText += '可在 设置 → 通用 切换提醒模式，或在 设置 → 告警规则 中逐条修改。';
    var blind = j.blind_spots || [];
    var blindHtml = blind.length
      ? '<ul>' + blind.map(function (b) {
        return '<li>' + esc(b.label || b.key) + (b.reason ? '：' + esc(b.reason) : '') + '</li>';
      }).join('') + '</ul>'
      : '<p>当前已接入的项目均可正常读取。后续若出现无法读取的项目（如硬盘 SMART 需要系统权限），会在此列出。</p>';
    var verdictHtml = j.label
      ? '<div class="fr-verdict" data-level="' + esc(j.level || 'ok') + '"><i aria-hidden="true"></i><span>' +
        esc(j.label) + ' · ' + esc(j.statement || '') + '</span></div>'
      : '<p>系统结论会在采集完成后显示。</p>';
    var histText;
    if (!j.first_sample_ts) {
      histText = '历史采样尚未开始：开始采样约 10 分钟后可估算容量趋势；运行满 24 小时后 1 小时 / 24 小时趋势完整；7 天与 30 天范围需继续运行累积。';
    } else if ((Number(j.monitored_seconds) || 0) < 86400) {
      histText = '已监测 ' + fmtUptimeLong(j.monitored_seconds) + '；24 小时后 1 小时 / 24 小时趋势与今日统计完整；7 天与 30 天范围需继续运行累积。';
    } else {
      histText = '已监测 ' + fmtUptimeLong(j.monitored_seconds) + '；可在各页切换 1 小时 / 24 小时 / 7 天 / 30 天查看趋势。';
    }
    var dataText = '默认仅本机运行，无需账号，也不做多机纳管；外部通知默认关闭，只有管理员在 设置 → 通知 开启后才会访问配置的渠道。历史数据保留：原始采样 48 小时、1 分钟聚合 30 天、小时与日聚合 1 年，可在 设置 → 数据 清理或导出。';
    return '<div class="fr-sec"><h3>监控范围</h3><p>' + esc(watchNames.join('、')) + '</p></div>' +
      '<div class="fr-sec"><h3>提醒条件</h3><p>' + esc(whenText) + '</p></div>' +
      '<div class="fr-sec"><h3>当前状态</h3>' + verdictHtml + '</div>' +
      '<div class="fr-sec"><h3>当前不可读取项</h3>' + blindHtml + '</div>' +
      '<div class="fr-sec"><h3>本机与数据</h3><p>' + esc(dataText) + '</p><p>' + esc(histText) + '</p></div>';
  }

  function openFirstRun() {
    firstRunEl = firstRunEl || byId('firstRun');
    if (!firstRunEl || state.firstRunOpen) return;
    var ctx = snapCtx(state.snapshot);
    var body = byId('firstRunBody');
    var sub = byId('firstRunSub');
    if (body) body.innerHTML = buildFirstRunBody(ctx);
    if (sub) sub.textContent = '监控范围、提醒条件、当前状态与本机数据；可随时开始分步导览';
    state.firstRunOpen = true;
    rememberFocus('firstRun');
    firstRunEl.hidden = false;
    requestAnimationFrame(function () { if (state.firstRunOpen && firstRunEl) firstRunEl.classList.add('on'); });
    var ok = byId('firstRunOk');
    if (ok) { try { ok.focus({ preventScroll: true }); } catch (e) { try { ok.focus(); } catch (focusErr) {} } }
  }

  function closeFirstRun() {
    if (!state.firstRunOpen || !firstRunEl) return;
    state.firstRunOpen = false;
    state.onboardingSeen = true;
    try { localStorage.setItem(ONBOARD_KEY, '1'); } catch (e) {}
    firstRunEl.classList.remove('on');
    setTimeout(function () { if (!state.firstRunOpen && firstRunEl) firstRunEl.hidden = true; }, 280);
    restoreFocus('firstRun');
    setTimeout(function () {
      if (!state.firstRunOpen && state.snapshot && state.snapshot.alerts) maybeShowAlertModal(state.snapshot.alerts);
    }, 320);
  }

  // 首启卡：只在从未看过导览 / 首启卡的设备出现一次；已有用户（ONBOARD_KEY=1）不再显示
  function maybeShowFirstRun() {
    if (state.onboardingSeen || state.firstRunOpen) return;
    if (state.dialogOpen || state.alertModalOpen || state.tourOpen) return;
    if (settingsOpen || paletteOpen || drawerOpen || state.notifOpen || state.shareOpen || state.moreOpen || state.conclOpen) return;
    if (!state.snapshot || state.snapshot.loading || !state.snapshot.judgment) return;
    openFirstRun();
  }

  // ---------- 移动端「更多」页面网格 ----------

  var MORE_PAGE_ICONS = {
    overview: 'i-pulse', cpu: 'i-cpu', memory: 'i-mem', storage: 'i-disk', network: 'i-net',
    gpu: 'i-gpu', npu: 'i-npu', sensors: 'i-temp', containers: 'i-box', alerts: 'i-alert'
  };

  function buildMoreGrid() {
    var grid = byId('moreGrid');
    if (!grid) return;
    var snap = state.snapshot || {};
    var items = [];
    PAGES.forEach(function (id) {
      if (id === 'containers' && containersHidden(snap)) return;
      items.push({ page: id, label: PAGE_TITLES[id] || id, icon: MORE_PAGE_ICONS[id] || 'i-pulse' });
    });
    items.push({ act: 'health', label: '一键体检', icon: 'i-shield' });
    items.push({ act: 'settings', label: '设置', icon: 'i-gear' });
    items.push({ act: 'palette', label: '搜索', icon: 'i-search' });
    var html = items.map(function (it) {
      var cur = it.page && it.page === state.currentPage;
      return '<button type="button" class="more-item' + (cur ? ' is-current' : '') + '"' +
        (it.page ? ' data-more-page="' + esc(it.page) + '"' : ' data-more-act="' + esc(it.act) + '"') +
        (cur ? ' aria-current="page"' : '') + '>' +
        '<svg class="ic" aria-hidden="true"><use href="#' + esc(it.icon) + '"/></svg>' +
        '<span>' + esc(it.label) + '</span></button>';
    }).join('');
    if (grid._html !== html) { grid._html = html; grid.innerHTML = html; }
  }

  function openMoreSheet() {
    moreEl = moreEl || byId('moreSheet');
    if (!moreEl) return;
    if (state.dialogOpen) closeDialog();
    if (state.alertModalOpen) closeAlertModal();
    if (state.shareOpen) closeShare();
    if (state.healthOpen) closeHealthCheck();
    if (state.conclOpen) closeConclModal();
    if (state.firstRunOpen) closeFirstRun();
    if (state.notifOpen) closeNotifPanel();
    buildMoreGrid();
    state.moreOpen = true;
    rememberFocus('more');
    moreEl.hidden = false;
    requestAnimationFrame(function () { if (state.moreOpen && moreEl) moreEl.classList.add('on'); });
    focusInto(moreEl);
  }

  function closeMoreSheet() {
    if (!state.moreOpen || !moreEl) return;
    state.moreOpen = false;
    moreEl.classList.remove('on');
    setTimeout(function () { if (!state.moreOpen && moreEl) moreEl.hidden = true; }, 280);
    restoreFocus('more');
  }

