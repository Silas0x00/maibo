  // ---------- 数据加载 ----------

  function refreshHistoryErrorUi() {
    if (state.snapshot && !state.snapshot.loading) updatePageHeader(snapCtx(state.snapshot));
    if (state.currentPage === 'overview') renderOvTrend();
    else if (state.currentPage === 'sensors' && state.snapshot && !state.snapshot.loading) {
      renderSensors(snapCtx(state.snapshot));
    }
  }

  function loadHistory(range) {
    if (state.historyLoading && state.historyRequestedRange === range) return;
    state.historyRequestedRange = range;
    state.historyLoading = true;
    var token = ++historyToken;
    api('api/history?range=' + encodeURIComponent(range)).then(function (data) {
      if (token !== historyToken) return;
      state.historyLoading = false;
      var hadError = !!state.historyError;
      state.historyError = '';
      if (state.historyRange !== range) return;
      // 数据指纹：忽略每次都会变的 now，只看会被页面消费的字段；未变时跳过重画
      var sig = JSON.stringify({
        range: data.range,
        times: data.times,
        series: data.series,
        sensor_series: data.sensor_series,
        enough: data.enough,
        coverage_seconds: data.coverage_seconds,
        range_seconds: data.range_seconds
      });
      var unchanged = !hadError && state.history && state.historySig === sig;
      state.history = data;
      state.historyAt = Date.now();
      state.historySig = sig;
      if (unchanged) return;
      drawMicroCharts(false);
      drawHeroCharts();
      if (state.currentPage === 'overview') renderOvTrend();
      else if (state.currentPage === 'sensors' && state.snapshot && !state.snapshot.loading) {
        renderSensors(snapCtx(state.snapshot));
      }
      if (state.snapshot && !state.snapshot.loading) updatePageHeader(snapCtx(state.snapshot));
      refreshDrawerLive(true);
    }).catch(function (err) {
      if (token !== historyToken) return;
      state.historyLoading = false;
      state.historyError = (err && err.message) || '请求失败';
      refreshHistoryErrorUi();
    });
  }

  function selectRange(range) {
    if (!range) return;
    var changed = state.historyRange !== range;
    state.historyRange = range;
    currentRange = range;
    state.history = null;
    state.historySig = '';
    state.historyError = '';
    historyToken++;
    state.historyLoading = false;
    state.historyAt = 0;
    syncRangeControls(false);
    drawMicroCharts(false);
    drawHeroCharts();
    if (state.currentPage === 'overview') {
      if (changed) swapTrendChart();
      renderOvTrend();
    }
    loadHistory(range);
  }

  function maybeLoadHistory(force) {
    if (state.historyLoading) return;
    if (force || !state.history || Date.now() - state.historyAt > 10000) loadHistory(state.historyRange);
  }

  function alertRangeText(days) {
    if (Number(days) === 7) return '近 7 天';
    if (Number(days) === 90) return '近 90 天';
    if (Number(days) === 180) return '近 180 天';
    if (Number(days) === 365) return '近 1 年';
    return '近 30 天';
  }

  function alertPageSizeValue(v) {
    var n = Number(v);
    return ALERT_PAGE_SIZES.indexOf(n) !== -1 ? n : 50;
  }

  function initAlertRange() {
    var saved = null;
    try { saved = Number(localStorage.getItem('maibo-alert-range')); } catch (e) {}
    if (ALERT_RANGES.indexOf(saved) !== -1) state.alertRange = saved;
    var savedSize = null;
    try { savedSize = Number(localStorage.getItem('maibo-alert-page-size')); } catch (e) {}
    if (ALERT_PAGE_SIZES.indexOf(savedSize) !== -1) state.alertPageSize = savedSize;
  }

  function setAlertPageSize(size) {
    size = alertPageSizeValue(size);
    if (size === state.alertPageSize) return;
    state.alertPageSize = size;
    try { localStorage.setItem('maibo-alert-page-size', String(size)); } catch (e) {}
  }

  function syncAlertRangeControls(immediate) {
    var seg = byId('alertRangeSeg');
    if (!seg) return;
    $$('.seg', seg).forEach(function (b) {
      b.classList.toggle('on', Number(b.dataset.arange) === state.alertRange);
    });
    if (alertRangeLens) {
      var active = $('.seg.on', seg);
      if (active) alertRangeLens.set(active, !immediate);
    }
  }

  function setAlertRange(days) {
    days = Number(days);
    if (ALERT_RANGES.indexOf(days) === -1 || days === state.alertRange) return;
    state.alertRange = days;
    try { localStorage.setItem('maibo-alert-range', String(days)); } catch (e) {}
    state.alertsAt = 0;
    state.alertPage = 1;
    alertsToken++;
    state.alertsLoading = false;
    syncAlertRangeControls(false);
    // 只更新记录区：总览固定近 30 天口径，日历与规则不随记录范围变化
    renderAlertRecords();
    if (state.currentPage === 'alerts' && state.snapshot && !state.snapshot.loading) {
      updatePageHeader(snapCtx(state.snapshot));
    }
    loadAlerts({ page: 1, limit: state.alertPageSize });
  }

  function loadAlerts(opts) {
    opts = opts || {};
    if (state.alertsLoading) return;
    var days = state.alertRange;
    var size = alertPageSizeValue(opts.limit != null ? opts.limit : state.alertPageSize);
    state.alertPageSize = size;
    var page = Math.max(1, Math.floor(Number(opts.page != null ? opts.page : state.alertPage) || 1));
    var offset = (page - 1) * size;
    state.alertsLoading = true;
    state.alertsLoadingAt = Date.now();
    state.alertsError = '';
    state.alertsErrorAt = 0;
    var token = ++alertsToken;
    renderAlertRecords();
    if (state.currentPage === 'alerts' && state.snapshot && !state.snapshot.loading) {
      updatePageHeader(snapCtx(state.snapshot));
    }
    var url = 'api/alerts?days=' + encodeURIComponent(days) + '&limit=' + size + '&offset=' + offset;
    var f = state.alertFilter || { cat: '', year: '', month: '' };
    if (f.month) url += '&month=' + encodeURIComponent(f.month);
    else if (f.year) url += '&year=' + encodeURIComponent(f.year);
    var fRules = alertFilterRules(f.cat);
    if (fRules.length) url += '&rule=' + encodeURIComponent(fRules.join(','));
    if (state.alertOnlyCall) url += '&call=1';
    api(url).then(function (data) {
      if (token !== alertsToken) return;
      if (state.alertRange !== days) return;
      state.alertsLoading = false;
      var total = (data.filtered_total != null)
        ? Number(data.filtered_total)
        : ((data.summary && data.summary.total != null)
          ? Number(data.summary.total) : ((data.events || []).length + offset));
      var pages = Math.max(1, Math.ceil(total / size));
      if (page > pages) {
        state.alertPage = pages;
        loadAlerts({ page: pages, limit: size });
        return;
      }
      state.alertPage = page;
      state.alerts = data;
      state.alertsAt = Date.now();
      state.alertsError = '';
      state.alertsErrorAt = 0;
      state.alertsFilterKey = alertFilterKey();
      if (data.unread_count != null) {
        state.unreadCount = Number(data.unread_count) || 0;
        state.unreadAt = Date.now();
        updateBellUnread(state.unreadCount);
      }
      if (data.pending_count != null) {
        state.pendingCount = Number(data.pending_count) || 0;
        updateBellPending(state.pendingCount);
      }
      // 规则与规则统计只在真的变化时重绘，避免筛选切换时整块闪动
      var rulesChanged = false;
      if (data.rules && data.rules.length) {
        var rsig = JSON.stringify(data.rules);
        if (rsig !== state.rulesSig) {
          state.rules = data.rules;
          state.rulesSig = rsig;
          rulesChanged = true;
        }
      }
      if (data.rule_stats) {
        var ssig = ruleStatsSig(data.rule_stats);
        if (ssig !== state.ruleStatsSig) {
          state.ruleStats = ruleStatsMap(data.rule_stats);
          state.ruleStatsSig = ssig;
          rulesChanged = true;
        }
      }
      if (rulesChanged) {
        if (state.currentPage === 'alerts') renderRules(state.rules || data.rules || FALLBACK_RULES);
        if (settingsOpen) renderRuleEditor();
      }
      renderAlertRecords();
      updateAlertBlink();
      if (state.currentPage === 'alerts' && state.snapshot && !state.snapshot.loading) {
        updatePageHeader(snapCtx(state.snapshot));
      }
    }).catch(function (err) {
      if (token !== alertsToken) return;
      state.alertsLoading = false;
      state.alertsError = (err && err.message) || '请求失败';
      state.alertsErrorAt = Date.now();
      renderAlertRecords();
      if (state.currentPage === 'alerts' && state.snapshot && !state.snapshot.loading) {
        updatePageHeader(snapCtx(state.snapshot));
      }
    });
  }

  function maybeLoadAlerts(force) {
    if (state.alertsLoading) return;
    if (!force && state.alertsError && state.alertsErrorAt && Date.now() - state.alertsErrorAt < 15000) return;
    var stale = !state.alerts || state.alerts.days !== state.alertRange ||
      state.alertsFilterKey !== alertFilterKey() || (Date.now() - state.alertsAt > 30000);
    if (force || stale) loadAlerts({ page: state.alertPage, limit: state.alertPageSize });
  }

  function loadRulesMeta() {
    return api('api/rules').then(function (res) {
      if (res && res.rules && res.rules.length) {
        state.rules = res.rules;
        if (state.currentPage === 'alerts') renderRules(state.rules);
        renderRuleEditor();
      }
      if (res && res.admin !== undefined) state.admin = !!res.admin;
      renderSettingsState();
      return res;
    }).catch(function () { return null; });
  }

  function loadHeatmap(year, force) {
    if (year == null) year = state.heatmapYear || (state.heatmap && state.heatmap.year) || null;
    if (!year) year = new Date().getFullYear();
    if (!force && state.heatmap && Number(state.heatmap.year) === Number(year) &&
        Date.now() - state.heatmapAt < 30000 && !state.heatLoading) {
      renderHeatmap();
      renderHeatYearBtn();
      return;
    }
    var token = ++heatToken;
    state.heatLoading = true;
    state.heatError = '';
    state.heatErrorAt = 0;
    state.heatmapYear = Number(year);
    renderHeatmap();
    renderHeatYearBtn();
    api('api/alerts/heatmap?year=' + encodeURIComponent(year)).then(function (data) {
      if (token !== heatToken) return;
      state.heatLoading = false;
      state.heatError = '';
      state.heatErrorAt = 0;
      state.heatmap = data;
      state.heatmapYear = data.year;
      state.heatYears = data.years || state.heatYears || null;
      state.heatmapAt = Date.now();
      renderHeatmap();
      renderHeatYearBtn();
    }).catch(function (err) {
      if (token !== heatToken) return;
      state.heatLoading = false;
      state.heatError = (err && err.message) || '请求失败';
      state.heatErrorAt = Date.now();
      renderHeatmap();
      renderHeatYearBtn();
    });
  }

  function maybeLoadHeatmap(force) {
    if (state.currentPage !== 'alerts') return;
    if (!force && state.heatError && state.heatErrorAt && Date.now() - state.heatErrorAt < 30000) return;
    var year = state.heatmapYear || (state.heatmap && state.heatmap.year) || new Date().getFullYear();
    if (force || !state.heatmap || state.heatmap.year !== year || Date.now() - state.heatmapAt > 60000) {
      loadHeatmap(year, force);
    }
  }

  function selectHeatYear(year) {
    year = Number(year);
    if (!year || year === Number(state.heatmapYear)) return;
    state.heatmapYear = year;
    state.heatmap = null;
    state.heatmapAt = 0;
    state.heatError = '';
    state.heatErrorAt = 0;
    heatToken++;
    state.heatLoading = false;
    renderHeatmap();
    renderHeatYearBtn();
    loadHeatmap(year, true);
  }

  function renderAlertPager(total, pageSize, page) {
    var el = byId('alertPager');
    if (!el) return;
    total = Math.max(0, Number(total) || 0);
    if (!total) {
      if (!el.hidden) el.hidden = true;
      if (el._html !== '') { el.innerHTML = ''; el._html = ''; }
      return;
    }
    pageSize = alertPageSizeValue(pageSize);
    var pages = Math.max(1, Math.ceil(total / pageSize));
    page = Math.max(1, Math.min(pages, Number(page) || 1));
    var from = (page - 1) * pageSize + 1;
    var to = Math.min(total, page * pageSize);
    var opts = ALERT_PAGE_SIZES.map(function (n) {
      return '<option value="' + n + '"' + (n === pageSize ? ' selected' : '') + '>' + n + ' 条</option>';
    }).join('');
    var html =
      '<span class="apg-info">第 ' + from + '–' + to + ' 条 · 共 ' + total + ' 条</span>' +
      '<label class="apg-size">每页 <select id="alertPageSize" aria-label="每页显示条数">' + opts + '</select></label>' +
      '<span class="apg-nav">' +
        '<button type="button" class="apg-btn" data-alert-page="1"' + (page <= 1 ? ' disabled' : '') + '>首页</button>' +
        '<button type="button" class="apg-btn" data-alert-page="' + (page - 1) + '"' + (page <= 1 ? ' disabled' : '') + '>上一页</button>' +
        '<span class="apg-cur">' + page + ' / ' + pages + ' 页</span>' +
        '<button type="button" class="apg-btn" data-alert-page="' + (page + 1) + '"' + (page >= pages ? ' disabled' : '') + '>下一页</button>' +
        '<button type="button" class="apg-btn" data-alert-page="' + pages + '"' + (page >= pages ? ' disabled' : '') + '>末页</button>' +
      '</span>';
    if (el._html === html) {
      if (el.hidden) el.hidden = false;
      return;
    }
    el._html = html;
    el.hidden = false;
    replaceHTML(el, html);
  }

  function loadSettingsMeta() {
    api('api/settings').then(function (res) {
      // 刚写入设置后的几秒内以本地为准，避免在途的旧响应把开关拨回去
      if (res && res.settings && !state.settingsPending && Date.now() > state.settingsGuardUntil) {
        state.settings = res.settings;
        if (Date.now() < (state.themeGuardUntil || 0)) state.settings.theme = currentTheme();
        else adoptServerTheme(state.settings.theme);
      }
      if (res && res.alert_profiles) state.alertProfiles = res.alert_profiles;
      if (res && res.admin !== undefined) state.admin = !!res.admin;
      renderSettingsState();
    }).catch(function () {});
  }

  function scheduleSnapshot(delay) {
    if (snapshotTimer) clearTimeout(snapshotTimer);
    snapshotTimer = setTimeout(pollSnapshot, delay);
  }

  function refreshIntervalSec() {
    var s = state.settings || (state.snapshot && state.snapshot.settings) || {};
    var v = s.refresh_interval;
    return REFRESH_CHOICES.indexOf(v) !== -1 ? v : 2;
  }

  // 数据新鲜度：断线后页面仍显示上一次的读数，必须显式标记「已过期」，否则会被误读成实时值
  function setStale(on) {
    var body = document.body;
    if (!body) return;
    body.classList.toggle('is-stale', !!on);
    var bar = byId('staleBar');
    if (bar) bar.hidden = !on;
  }

  function pollSnapshot() {
    if (state.hidden) return;
    if (state.polling) return;
    state.polling = true;
    api('api/snapshot').then(function (snap) {
      state.polling = false;
      if (state.hidden) return;
      var wasOffline = state.offline;
      state.offline = false;
      var staleAfter = Math.max(20, refreshIntervalSec() * 3);
      var snapStale = !snap.loading && snap.ts != null &&
        (Date.now() / 1000 - Number(snap.ts)) > staleAfter;
      if (snapStale && !state.stale && !wasOffline) {
        showFlash('数据未及时更新，正在重试');
      }
      state.stale = snapStale;
      if (snapStale) setStale(true);
      else setStale(false);
      state.snapshot = snap;
      if (snap.loading) {
        renderLoading();
        scheduleSnapshot(600);
        return;
      }
      if (snap.alerts && snap.alerts.rule_stats) state.ruleStats = ruleStatsMap(snap.alerts.rule_stats);
      if (!state.settingsPending && snap.settings && Date.now() > state.settingsGuardUntil) {
        state.settings = snap.settings;
        if (Date.now() < (state.themeGuardUntil || 0)) state.settings.theme = currentTheme();
        else adoptServerTheme(state.settings.theme);
      }
      renderSnapshot(snap);
      if (wasOffline) {
        showFlash('连接已恢复');
        // 断线期间的历史可能有缺口，恢复后强制重拉一次
        maybeLoadHistory(true);
        loadSettingsMeta();
        maybeLoadAlerts(true);
      }
      maybeLoadHistory(false);
      maybeLoadAlerts(false);
      refreshDrawerLive(false);
      if (state.currentPage === 'alerts') maybeLoadHeatmap(false);
      scheduleSnapshot(refreshIntervalSec() * 1000);
    }).catch(function () {
      state.polling = false;
      if (state.hidden) return;
      if (!state.offline) {
        state.offline = true;
        showFlash('与服务的连接中断，正在重试');
      }
      setStale(true);
      setText('brandSub', '连接中断 · 正在重试');
      scheduleSnapshot(Math.min(refreshIntervalSec(), 2) * 1000);
    });
  }

  function nudgeSnapshot() {
    if (snapshotTimer) clearTimeout(snapshotTimer);
    snapshotTimer = setTimeout(pollSnapshot, 200);
  }

  // ---------- 快照上下文 ----------

  function snapCtx(snap) {
    snap = snap || {};
    var alerts = snap.alerts || {};
    return {
      snap: snap,
      host: snap.host || {},
      cpu: snap.cpu || {},
      mem: snap.memory || {},
      storage: snap.storage || {},
      net: snap.network || {},
      sensors: snap.sensors || {},
      gpu: snap.gpu || {},
      npu: snap.npu || {},
      procs: snap.processes || {},
      boxes: snap.containers || {},
      services: snap.services || {},
      ports: snap.ports || [],
      alerts: alerts,
      summary: alerts.summary || {},
      worth: alerts.worth || [],
      recent: alerts.recent || [],
      daily: alerts.daily || [],
      caps: snap.capabilities || [],
      settings: snap.settings || {},
      totals: snap.totals || {},
      judgment: snap.judgment || null
    };
  }

  function containersHidden(snap) {
    if (!snap || snap.loading) return false;
    var c = snap.containers;
    if (!c) return false;
    if (c.available) return false;
    if (c.disabled) return false;
    var err = c.error || '';
    if (!err || err === '尚未读取') return false;
    return true;
  }

  function buildMeta(id, ctx) {
    var h = ctx.host, cpu = ctx.cpu, mem = ctx.mem, st = ctx.storage, net = ctx.net;
    var se = ctx.sensors, ct = ctx.boxes, sv = ctx.services, pr = ctx.procs, s = ctx.summary;
    var model = h.cpu_model || 'CPU';
    var cores = h.cores || 0, threads = h.threads || 0;
    if (id === 'overview') {
      var up = fmtUptimeLong(h.uptime);
      var obs = ctx.totals ? ctx.totals.observed_runtime_seconds : null;
      return [
        fmtDateTime(ctx.snap.ts || (Date.now() / 1000)),
        model,
        cores ? cores + ' 核' : '',
        h.mem_total ? fmtBytes(h.mem_total) : '',
        (up && up !== '—') ? '本次开机 ' + up : '',
        obs != null ? '累计观测 ' + fmtUptimeLong(obs) : ''
      ].filter(Boolean).join(' · ');
    }
    if (id === 'cpu') {
      var load0 = cpu.load && cpu.load[0] != null ? '负载 ' + Number(cpu.load[0]).toFixed(2) : '';
      var cpuUp = fmtUptimeLong(h.uptime);
      return [model, cores ? cores + ' 核 ' + threads + ' 线程' : '', '当前 ' + fmtPct0(cpu.pct), load0,
        (cpuUp && cpuUp !== '—') ? '本次开机 ' + cpuUp : ''].filter(Boolean).join(' · ');
    }
    if (id === 'memory') {
      return ['共 ' + fmtBytes(mem.total), '已用 ' + fmtBytes(mem.used), '可用 ' + fmtBytes(mem.available)].join(' · ');
    }
    if (id === 'storage') {
      var vols = (st.volumes || []).filter(function (v) { return v.kind !== 'system'; });
      var tot = 0, usd = 0;
      vols.forEach(function (v) { tot += v.total || 0; usd += v.used || 0; });
      var parts = [vols.length + ' 个存储空间'];
      if (tot > 0) parts.push('共 ' + fmtBytes(tot));
      if (tot > 0) parts.push('已用 ' + fmtPct1(usd / tot * 100));
      var arrs = st.arrays || [];
      var deg = arrs.filter(function (a) { return a.degraded; }).length;
      if (deg) parts.push(deg + ' 个阵列降级');
      var syncing = arrs.filter(function (a) { return a.sync && a.sync.action; });
      if (syncing.length) parts.push(syncing.length + ' 个' + syncLabel(syncing[0].sync.action));
      return parts.join(' · ');
    }
    if (id === 'network') {
      var ifs = net.interfaces || [];
      var aggs = ifs.filter(function (i) { return i.aggregate !== false; });
      var names = aggs.filter(function (i) { return i.connected; }).map(function (i) { return i.name; });
      var shown = names.slice(0, 3).join(' / ') + (names.length > 3 ? ' 等' : '');
      var cnt = net.interface_count != null ? net.interface_count : aggs.length;
      var partsNet = [
        (net.online_count || 0) + ' 个接口在线' + (shown ? '（' + shown + '）' : ''),
        '合计 ' + fmtRate(net.rx_mbps) + ' ↓'
      ];
      if (ifs.length > cnt) partsNet.push('共 ' + ifs.length + ' 张网卡');
      return partsNet.join(' · ');
    }
    if (id === 'sensors') {
      if (se.disabled) return '已在设置中关闭温度与风扇采集';
      var sm = buildSensModel(ctx);
      var parts = [];
      if (sm.entries.length) parts.push('核心 ' + sm.entries.length + ' 项');
      if (sm.drives.length) parts.push('硬盘 ' + sm.drives.length + ' 块');
      if ((se.fans || []).length) parts.push(se.fans.length + ' 个风扇');
      return parts.length ? parts.join(' · ') : '未检测到温度传感器';
    }
    if (id === 'gpu' || id === 'npu') {
      var acc = id === 'gpu' ? ctx.gpu : ctx.npu;
      var aname = id === 'gpu' ? 'GPU' : 'NPU';
      if (!acc || !acc.available) return '本机没有检测到 ' + aname;
      var aitems = acc.items || [];
      var ap = [aitems.length + ' 个设备'];
      if (aitems[0] && aitems[0].model) ap.push(aitems[0].model);
      if (acc.busy != null) ap.push('利用率 ' + fmtPct0(acc.busy));
      else if (acc.busy_supported) ap.push('利用率读取中');
      else ap.push('驱动未提供利用率');
      if (acc.temp_c != null) ap.push(fmtTemp(acc.temp_c));
      return ap.join(' · ');
    }
    if (id === 'containers') {
      if (ct.disabled) return '已在设置中关闭容器采集';
      return [(ct.running || 0) + ' 个容器运行中', (sv.count || 0) + ' 个系统服务', (pr.total || 0) + ' 个进程'].join(' · ');
    }
    if (id === 'alerts') {
      var arTxt = alertRangeText(state.alertRange);
      var fullA = (state.alerts && state.alerts.days === state.alertRange) ? state.alerts : null;
      var asum = fullA ? (fullA.summary || {}) : ((state.alertRange === 30 && ctx.alerts && ctx.alerts.summary) ? ctx.alerts.summary : null);
      if (asum) return ['持续中与近 24 小时 ' + (asum.worth_count || 0) + ' 条', arTxt + ' ' + (asum.total || 0) + ' 条'].join(' · ');
      return arTxt + ' · 正在读取告警记录…';
    }
    return '';
  }

