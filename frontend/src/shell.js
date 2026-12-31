  // ---------- 页面切换 ----------

  function syncRangeVisibility(id) {
    var statBtn = byId('ovStatBtn');
    if (statBtn) statBtn.hidden = (id !== 'overview');
    var rangeEl = byId('rangeSeg');
    var actions = document.querySelector('.status-actions');
    if (!rangeEl) {
      if (actions) actions.hidden = true;
      return;
    }
    var hide = (id === 'alerts' || id === 'overview');
    if (id === 'gpu' || id === 'npu') {
      var acc = state.snapshot && state.snapshot[id];
      hide = !(acc && acc.available);
    }
    if (actions) actions.hidden = hide;
    var changed = rangeEl.hidden !== hide;
    rangeEl.hidden = hide;
    if (changed && rangeLens) {
      requestAnimationFrame(function () { rangeLens.refresh(); });
    }
  }

  function pageFromUrl() {
    try {
      var p = new URLSearchParams(location.search).get('page');
      return PAGES.indexOf(p) !== -1 ? p : 'overview';
    } catch (e) { return 'overview'; }
  }

  function setPageUrl(id, replace) {
    try {
      var u = new URL(location.href);
      if (id && id !== 'overview') u.searchParams.set('page', id);
      else u.searchParams.delete('page');
      var next = u.pathname + u.search + u.hash;
      if (replace) history.replaceState({ page: id }, '', next);
      else if (next !== (location.pathname + location.search + location.hash)) history.pushState({ page: id }, '', next);
    } catch (e) {}
  }

  function showPage(id, opts) {
    opts = opts || {};
    if (PAGES.indexOf(id) === -1) id = 'overview';
    if (id === 'containers' && containersHidden(state.snapshot)) id = 'overview';
    var prev = state.currentPage;
    var changed = prev !== id;
    state.currentPage = id;
    if (id !== 'alerts') {
      heatPinned = null;
      hideHeatTip(true);
      heatFxHide();
    }
    $$('.page').forEach(function (p) { p.hidden = p.dataset.page !== id; });
    var ctx = state.snapshot && !state.snapshot.loading ? snapCtx(state.snapshot) : null;
    updatePageHeader(ctx);
    var navBtn = $('.seg[data-page="' + id + '"]', byId('mainNav'));
    if (navLens && navBtn) navLens.set(navBtn, true);
    var mobilePrimary = (id === 'overview' || id === 'cpu' || id === 'storage' || id === 'alerts');
    $$('.mtab').forEach(function (t) {
      var on = false;
      if (t.dataset.page) on = t.dataset.page === id;
      else if (t.dataset.goto === 'more') on = !mobilePrimary;
      t.classList.toggle('on', on);
      if (on) t.setAttribute('aria-current', 'page');
      else t.removeAttribute('aria-current');
    });
    // 当前页在导航上明确标记（读屏用户能知道自己在哪一页）
    $$('.seg[data-page]', byId('mainNav')).forEach(function (b) {
      if (b.dataset.page === id) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
    syncRangeVisibility(id);
    if (changed) {
      var sc = byId('appScroll');
      if (sc) sc.scrollTop = 0; else window.scrollTo(0, 0);
    }
    if (changed && ctx) renderPage(ctx, id);
    if (changed) {
      if (id === 'sensors' && ctx) renderCaps(ctx);
      flushVisibleCharts();
    }
    if (id === 'overview' && prev !== 'overview') noteOverviewViewed();
    requestAnimationFrame(function () {
      allLenses.forEach(function (l) { if (l && l !== navLens) l.refresh(); });
    });
    if (!opts.silent) setPageUrl(id, !!opts.replace);
    if (id === 'alerts') {
      maybeLoadAlerts(false);
      maybeLoadHeatmap(false);
    }
    if (id === 'containers') loadCatalog(false);
    if (changed && drawerOpen) closeDrawer();
    updateAlertBlink();
  }

  // ---------- 命令面板 ----------

  function paletteGroupsData() {
    var snap = state.snapshot || {};
    var hidden = containersHidden(snap);
    function accelDesc(acc) {
      if (!acc || !acc.available) return '本机没有检测到设备';
      var count = (acc.items || []).length + ' 个设备';
      if (acc.busy != null) return count + ' · ' + fmtPct0(acc.busy);
      return count + (acc.busy_supported ? ' · 读取中' : ' · 读数不可用');
    }
    var pageItems = [
      { icon: 'i-pulse', label: '概览', desc: '系统总览', go: 'overview' },
      { icon: 'i-cpu', label: 'CPU', desc: '使用率 · 每核 · 负载', go: 'cpu' },
      { icon: 'i-mem', label: '内存', desc: '占用 · 缓存 · 交换空间', go: 'memory' },
      { icon: 'i-disk', label: '存储', desc: '存储空间 · 磁盘', go: 'storage' },
      { icon: 'i-net', label: '网络', desc: '吞吐 · 接口 · 已开放端口', go: 'network' },
      { icon: 'i-gpu', label: 'GPU', desc: accelDesc(snap.gpu), go: 'gpu' },
      { icon: 'i-npu', label: 'NPU', desc: accelDesc(snap.npu), go: 'npu' },
      { icon: 'i-temp', label: '传感', desc: '温度 · 风扇 · 能力', go: 'sensors' },
      { icon: 'i-alert', label: '告警', desc: '规则 · 年度日历 · 记录', go: 'alerts' }
    ];
    if (!hidden) pageItems.splice(8, 0, { icon: 'i-box', label: '容器与服务', desc: '容器 · 系统服务 · 端口', go: 'containers' });
    var groups = [{ group: '页面', items: pageItems }];
    var ents = [];
    var containerCount = 0;
    var serviceCount = 0;
    if (snap.containers && snap.containers.available) {
      (snap.containers.items || []).filter(function (c) { return c.state === 'running'; }).forEach(function (c) {
        var extra = containerCount >= 8;
        containerCount++;
        ents.push({ icon: 'i-box', label: entityLabelOf('container', c.id, c.name), desc: '容器 · ' + fmtPct1(c.cpu_pct) + ' CPU', entity: ent('container', c.id), goFirst: 'containers', extra: extra });
      });
    }
    if (snap.services && snap.services.available) {
      (snap.services.items || []).forEach(function (s) {
        var extra = serviceCount >= 5;
        serviceCount++;
        ents.push({ icon: 'i-server', label: entityLabelOf('service', s.name, s.name), desc: '系统服务', entity: ent('service', s.name), goFirst: 'containers', extra: extra });
      });
    }
    if (ents.length) {
      var entCaps = [];
      if (containerCount > 8) entCaps.push('前 8 个容器');
      if (serviceCount > 5) entCaps.push('前 5 个服务');
      groups.push({
        group: '容器与服务',
        items: ents,
        hint: entCaps.length ? ('仅显示' + entCaps.join('、') + '，输入关键字可查找全部') : ''
      });
    }
    var dstorage = snap.storage || {};
    if ((dstorage.disks || []).length) {
      var diskEnts = dstorage.disks.map(function (d, idx) {
        var bits = ['硬盘', fmtBytes(d.size_bytes), d.type || '磁盘'];
        if (d.temp_c != null) bits.push(fmtTemp(d.temp_c));
        return {
          icon: 'i-disk', label: entityLabelOf('disk', d.name, d.name),
          desc: bits.join(' · '),
          entity: ent('disk', d.name), goFirst: 'storage',
          extra: idx >= 8
        };
      });
      groups.push({
        group: '磁盘',
        items: diskEnts,
        hint: dstorage.disks.length > 8 ? '仅显示前 8 个硬盘，输入关键字可查找全部' : ''
      });
    }
    var procs = snap.processes || {};
    var procSeen = {};
    var procItems = [];
    (procs.top_cpu || []).concat(procs.top_mem || []).forEach(function (p) {
      if (!p || p.pid == null || procSeen[p.pid]) return;
      procSeen[p.pid] = true;
      var pbits = [];
      if (p.cpu_pct != null) pbits.push('CPU ' + fmtPct1(p.cpu_pct));
      if (p.mem_bytes != null) pbits.push('内存 ' + fmtBytes(p.mem_bytes));
      procItems.push({
        icon: 'i-proc',
        label: entityLabelOf('process', p.pid, p.name || ('PID ' + p.pid)),
        desc: '进程' + (pbits.length ? ' · ' + pbits.join(' · ') : ''),
        entity: ent('process', p.pid), goFirst: 'cpu',
        extra: procItems.length >= 8
      });
    });
    if (procItems.length) {
      groups.push({
        group: '进程',
        items: procItems,
        hint: procItems.length > 8 ? '仅列出占用较高的前 8 个进程，输入进程名或 PID 可再筛选' : ''
      });
    }
    var unread = state.unreadCount || 0;
    groups.push({
      group: '操作',
      items: [
        { icon: 'i-shield', label: '一键体检', desc: '检查本机当前状态', act: 'health' },
        { icon: 'i-gear', label: '设置', desc: '通用 · 规则 · 采集', act: 'settings' },
        { icon: 'i-alert', label: '告警规则', desc: '设置 · 提醒模式与规则', act: 'settings', pane: 'rules' },
        { icon: 'i-bell', label: '通知设置', desc: '设置 · 外部渠道与推送', act: 'settings', pane: 'notify' },
        { icon: 'i-sliders', label: '采集设置', desc: '设置 · 采集项与硬盘休眠', act: 'settings', pane: 'collect' },
        { icon: 'i-disk', label: '数据与清理', desc: '设置 · 存储占用与清空', act: 'settings', pane: 'data' },
        { icon: 'i-moon', label: '切换深色 / 浅色模式', desc: '外观', act: 'theme' },
        { icon: 'i-bell', label: '通知中心', desc: unread > 0 ? unread + ' 条未读' : '暂无未读', act: 'notifs' }
      ]
    });
    return groups;
  }

  function buildPalette() {
    var list = byId('paletteList');
    if (!list) return;
    list.innerHTML = '';
    pGroups = [];
    pItems = [];
    paletteGroupsData().forEach(function (group) {
      var head = document.createElement('div');
      head.className = 'pgroup';
      head.textContent = group.group;
      list.appendChild(head);
      var grp = { el: head, hintEl: null, count: 0 };
      pGroups.push(grp);
      group.items.forEach(function (it) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'pitem';
        btn.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#' + esc(it.icon) + '"/></svg><span>' + esc(it.label) + '</span>' +
          (it.desc ? '<span class="pdesc">' + esc(it.desc) + '</span>' : '');
        btn.addEventListener('click', function () { runPaletteItem(it); closePalette(); });
        list.appendChild(btn);
        pItems.push({
          btn: btn, item: it, groupEl: head,
          search: (it.label + ' ' + (it.desc || '')).toLowerCase()
        });
      });
      if (group.hint) {
        var hintEl = document.createElement('div');
        hintEl.className = 'pmore';
        hintEl.textContent = group.hint;
        list.appendChild(hintEl);
        grp.hintEl = hintEl;
      }
    });
  }

  function runPaletteItem(it) {
    if (it.go) {
      showPage(it.go);
    } else if (it.entity) {
      if (it.goFirst) showPage(it.goFirst);
      openEntity(it.entity);
    } else if (it.act === 'settings') {
      openSettings(it.pane || 'general');
    } else if (it.act === 'health') {
      openHealthCheck();
    } else if (it.act === 'theme') {
      if (themeBtn) themeBtn.click();
    } else if (it.act === 'notifs') {
      openNotifPanel();
    }
  }

  function visiblePaletteItems() {
    return pItems.filter(function (p) { return !p.btn.hidden; });
  }

  function setPaletteSelection() {
    var vis = visiblePaletteItems();
    if (!vis.length) return;
    paletteIndex = Math.max(0, Math.min(paletteIndex, vis.length - 1));
    vis.forEach(function (p, idx) { p.btn.classList.toggle('sel', idx === paletteIndex); });
    var sel = vis[paletteIndex];
    if (sel && sel.btn.scrollIntoView) sel.btn.scrollIntoView({ block: 'nearest' });
  }

  function filterPalette() {
    var input = byId('paletteInput');
    var list = byId('paletteList');
    if (!input || !list) return;
    var q = input.value.trim().toLowerCase();
    var visible = 0;
    var groupCounts = {};
    pItems.forEach(function (p) {
      // 空输入时只展示每组前 N 项，输入关键字后可在全部条目中搜索
      var show = q ? p.search.indexOf(q) !== -1 : !p.item.extra;
      p.btn.hidden = !show;
      if (show) {
        visible++;
        groupCounts[p.groupEl.textContent] = (groupCounts[p.groupEl.textContent] || 0) + 1;
      }
    });
    pGroups.forEach(function (g) {
      var has = groupCounts[g.el.textContent] > 0;
      g.el.hidden = !has;
      if (g.hintEl) g.hintEl.hidden = !!q || !has;
    });
    var empty = $('.pempty', list);
    if (!visible) {
      if (!empty) {
        empty = document.createElement('div');
        empty.className = 'pempty';
        empty.innerHTML = '<span>没有匹配的结果</span>' +
          '<span class="pempty-acts">' +
            '<button type="button" class="btn" data-palette-go="overview">回概览</button>' +
            '<button type="button" class="btn" data-palette-go="alerts">打开告警</button>' +
            '<button type="button" class="btn" data-palette-settings="1">打开设置</button>' +
          '</span>';
        list.appendChild(empty);
      }
    } else if (empty) {
      empty.parentNode.removeChild(empty);
    }
    setPaletteSelection();
  }

  function openPalette() {
    var palette = byId('palette');
    var input = byId('paletteInput');
    if (!palette || !input) return;
    if (state.notifOpen) closeNotifPanel();
    if (state.healthOpen) closeHealthCheck();
    if (state.conclOpen) closeConclModal();
    rememberFocus('palette');
    paletteOpen = true;
    palette.hidden = false;
    paletteIndex = 0;
    input.value = '';
    filterPalette();
    requestAnimationFrame(function () {
      palette.classList.add('on');
      input.focus();
    });
  }

  function closePalette() {
    var palette = byId('palette');
    if (!palette) return;
    paletteOpen = false;
    palette.classList.remove('on');
    setTimeout(function () { if (!paletteOpen) palette.hidden = true; }, 220);
    restoreFocus('palette');
  }

  // ---------- 设置面板 ----------

  function flushSettingsSaves() {
    if (state.admin === false) return;
    if (rulesSaveTimer) flushRuleSaveTimer();
    else if (state.rulesDirty && !rulesSaving) autoSaveRules();
    if (state.notifyDirty || notifySaveBusy || notifySaveQueued) {
      ensureNotifySaved().catch(function () {});
    }
  }

  function setSettingsPane(name) {
    if (pickPop) closePickPop(false);
    if (name !== 'notify') stopFeishuPolling();
    if (state.settingsPane && state.settingsPane !== name) flushSettingsSaves();
    state.settingsPane = name;
    $$('.snav').forEach(function (b) { b.classList.toggle('on', b.dataset.spane === name); });
    $$('.spane').forEach(function (p) { p.hidden = p.dataset.sbody !== name; });
    var titles = { general: '通用', rules: '告警规则', notify: '通知', collect: '采集', caps: '传感支持', data: '数据', about: '关于' };
    var titleEl = byId('settingsTitle');
    if (titleEl) titleEl.textContent = titles[name] || '设置';
    var head = byId('settingsHead');
    if (head) head.classList.remove('is-scrolled');
    var main = $('.settings-main');
    if (main) main.scrollTop = 0;
    if (name === 'rules') {
      if (!state.rulesDirty) renderRuleEditor(true);
      loadRulesMeta();
    } else if (name === 'notify') {
      loadNotify();
      if (state.feishuAuth && state.feishuAuth.status === 'pending') startFeishuPolling();
    } else if (name === 'data') {
      loadDataStats();
    } else if (name === 'general') {
      renderWatchAliasBox();
    }
  }
  function openSettings(pane, focusRule) {
    if (!settingsEl) return;
    if (state.notifOpen) closeNotifPanel();
    if (paletteOpen) closePalette();
    if (state.healthOpen) closeHealthCheck();
    if (state.conclOpen) closeConclModal();
    if (!settingsOpen) rememberFocus('settings');
    state.settingsFocusRule = focusRule || null;
    setSettingsPane(pane || 'general');
    settingsOpen = true;
    settingsEl.hidden = false;
    if (state.snapshot && !state.snapshot.loading) {
      var ctx = snapCtx(state.snapshot);
      renderCaps(ctx);
      renderSettingsState();
    }
    loadSettingsMeta();
    requestAnimationFrame(function () {
      settingsEl.classList.add('on');
      focusInto(settingsEl);
      if (focusRule) maybeFocusRuleCard();
    });
  }
  function closeSettings(force) {
    if (!settingsOpen || !settingsEl) return;
    if (pickPop) closePickPop(false);
    flushSettingsSaves();
    if (!rulesSaving && state.rulesDirty && $$('#settingsRules .rulecard.has-err').length) {
      state.rulesDirty = false;
      renderRuleEditor(true);
      setRulesState('', false);
    }
    settingsOpen = false;
    stopFeishuPolling();
    state.feishuAuth = null;
    state.feishuBusy = false;
    state.notifyLogOpen = false;
    settingsEl.classList.remove('on');
    setTimeout(function () { if (!settingsOpen) settingsEl.hidden = true; }, 300);
    restoreFocus('settings');
  }

