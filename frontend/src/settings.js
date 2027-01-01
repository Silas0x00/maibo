  // ---------- 设置 ----------

  function currentSettings() {
    if (state.settings) return state.settings;
    if (state.snapshot && state.snapshot.settings) return state.snapshot.settings;
    return {
      refresh_interval: 2,
      collect: { sensors: true, containers: true, smart: true, history: true, process_history: true, wake_hdd: false },
      watchlist: [], aliases: {}, ignored_services: []
    };
  }

  function refreshOptionsPopHtml() {
    var cur = currentSettings().refresh_interval || 2;
    return '<div class="pick-list dd-list">' + REFRESH_CHOICES.map(function (v) {
      var on = v === cur;
      return '<button type="button" class="dd-opt' + (on ? ' on' : '') + '" role="option" aria-selected="' +
        (on ? 'true' : 'false') + '" data-pick-val="' + v + '">' +
        '<span class="dd-opt-main"><b>每 ' + v + ' 秒</b><em>' + esc(REFRESH_HINTS[v] || '') + '</em></span>' +
        '<span class="dd-check" aria-hidden="true"><svg class="ic" aria-hidden="true"><use href="#i-check"/></svg></span>' +
        '</button>';
    }).join('') + '</div>';
  }

  var WATCH_KIND_LABELS = { disk: '磁盘', container: '容器', service: '服务', process: '进程' };

  function watchAliasDisplayName(kind, id) {
    var name = entityCurrentName(kind, id);
    if (kind === 'process' && (!name || name === id)) return 'PID ' + id;
    return name || id;
  }

  function renderWatchAliasBox() {
    var host = byId('watchAliasBox');
    if (!host) return;
    var s = currentSettings();
    var watch = (s && s.watchlist) || [];
    var aliasMap = (s && s.aliases) || {};
    var keys = [];
    function addKey(k) { if (k && keys.indexOf(k) === -1) keys.push(k); }
    watch.forEach(addKey);
    Object.keys(aliasMap).forEach(function (k) { if (aliasMap[k]) addKey(k); });
    var locked = state.admin === false;
    var lockAttr = locked ? ' disabled title="仅管理员可以修改关注与别名"' : '';
    var html = '';
    if (!keys.length) {
      html = '<div class="wal-empty">暂无关注对象与别名，可在容器、服务、磁盘或进程详情抽屉中设置</div>';
    } else {
      html = '<div class="wlist">' + keys.map(function (key) {
        var p = parseEntityKey(key);
        var kind = p ? p.kind : '';
        var id = p ? p.id : key;
        var kindLabel = WATCH_KIND_LABELS[kind] || kind || '对象';
        var alias = aliasMap[key] || '';
        var watched = watch.indexOf(key) !== -1;
        var curName = watchAliasDisplayName(kind, id);
        var title = alias || curName;
        var subBits = [kindLabel];
        if (alias && curName && curName !== alias) subBits.push('原名 ' + curName);
        var tags = (watched ? '<span class="tag is-watch">关注</span>' : '') +
          (alias ? '<span class="tag">别名</span>' : '');
        var acts = '<button type="button" class="sbtn" data-alias-edit="' + esc(key) + '"' + lockAttr + '>' +
          (alias ? '修改别名' : '设置别名') + '</button>';
        if (alias) {
          acts += '<button type="button" class="sbtn" data-alias-clear="' + esc(key) + '"' + lockAttr + '>清除别名</button>';
        }
        acts += '<button type="button" class="sbtn" data-watch-toggle="' + esc(key) + '"' + lockAttr + '>' +
          (watched ? '取消关注' : '关注') + '</button>';
        return '<div class="wal-row">' +
          '<div class="wal-main"><b>' + esc(title) + '<span class="wal-tags">' + tags + '</span></b>' +
          '<span>' + esc(subBits.join(' · ')) + '</span></div>' +
          '<div class="wal-acts">' + acts + '</div></div>';
      }).join('') + '</div>';
    }
    if (host._html !== html) {
      host._html = html;
      host.innerHTML = html;
    }
  }

  function renderIgnoredSvcBox() {
    var host = byId('ignoredSvcBox');
    if (!host) return;
    var s = currentSettings();
    var list = (s && s.ignored_services) || [];
    var locked = state.admin === false;
    var lockAttr = locked ? ' disabled title="仅管理员可以恢复失败服务显示"' : '';
    var html;
    if (!list.length) {
      html = '<div class="wal-empty">暂无已忽略的失败服务，可在系统结论或概览「值得关注」中忽略失败服务</div>';
    } else {
      html = '<div class="wlist">' + list.map(function (unit) {
        return '<div class="wal-row">' +
          '<div class="wal-main"><b>' + esc(unit) + '<span class="wal-tags"><span class="tag">已忽略</span></span></b>' +
          '<span>系统服务 · 不再出现在系统结论与概览「值得关注」中，服务页仍显示真实状态</span></div>' +
          '<div class="wal-acts"><button type="button" class="sbtn" data-service-ignore="' + esc(unit) + '"' +
          lockAttr + '>恢复显示</button></div></div>';
      }).join('') + '</div>';
    }
    if (host._html !== html) {
      host._html = html;
      host.innerHTML = html;
    }
  }

  function renderSettingsState() {
    // 设置弹层关闭时不重写隐藏控件；打开设置时由 openSettings 立即同步一次
    if (!settingsOpen) return;
    syncThemeControls();
    if (state.settingsPending) return;
    var s = currentSettings();
    var r = s.refresh_interval || 2;
    var admin = state.admin === false;
    var btn = byId('setRefresh');
    if (btn) {
      var txt = '每 ' + r + ' 秒';
      var val = byId('setRefreshVal');
      if (val) setTextEl(val, txt);
      else setTextEl(btn, txt);
      if (btn.disabled !== admin) btn.disabled = state.admin === false;
      var tip = admin ? '需要管理员权限' : '选择界面刷新频率（1 / 2 / 5 / 10 秒）';
      if (btn.title !== tip) btn.title = tip;
      if (btn.getAttribute('aria-label') !== '界面刷新频率：' + txt) btn.setAttribute('aria-label', '界面刷新频率：' + txt);
    }
    $$('.switch[data-collect]').forEach(function (sw) {
      var key = sw.dataset.collect;
      var on = key === 'wake_hdd'
        ? !!(s.collect && s.collect.wake_hdd)
        : !(s.collect && s.collect[key] === false);
      if (sw.classList.contains('on') !== on) sw.classList.toggle('on', on);
      setAttrIf(sw, 'aria-checked', on ? 'true' : 'false');
      if (sw.disabled !== admin) sw.disabled = admin;
      var swTip = admin ? '需要管理员权限才能修改' : '';
      if (sw.title !== swTip) sw.title = swTip;
    });
    $$('[data-clear]').forEach(function (btn) {
      var local = btn.dataset.clear === 'local';
      var dis = !local && admin;
      if (btn.disabled !== dis) btn.disabled = dis;
      var clearTip = (!local && admin) ? '需要管理员权限' : '';
      if (btn.title !== clearTip) btn.title = clearTip;
    });
    var prof = s.alert_profile === 'standard' ? 'standard' : 'quiet';
    var profGroup = byId('setProfile');
    if (profGroup) {
      $$('.rseg-btn', profGroup).forEach(function (b) {
        var on = (b.dataset.profile || 'quiet') === prof;
        if (b.classList.contains('on') !== on) b.classList.toggle('on', on);
        setAttrIf(b, 'aria-checked', on ? 'true' : 'false');
        if (b.disabled !== admin) b.disabled = admin;
        var bTip = admin ? '需要管理员权限才能修改' : '';
        if (b.title !== bTip) b.title = bTip;
      });
    }
    renderRuleEditor();
    renderWatchAliasBox();
    renderIgnoredSvcBox();
    if (state.settingsPane === 'notify' && state.notify) renderNotify();
  }

  // ---------- 设置 · 数据占用（统计） ----------

  function loadDataStats(force) {
    var now = Date.now();
    if (!force && state.dataStats && (now - state.dataStatsAt) < 10000) {
      renderDataStats();
      return;
    }
    if (state.dataStatsLoading) return;
    state.dataStatsLoading = true;
    state.dataStatsError = '';
    if (!state.dataStats) renderDataStats();
    api('api/data/stats').then(function (res) {
      state.dataStatsLoading = false;
      state.dataStats = res;
      state.dataStatsAt = Date.now();
      state.dataStatsError = '';
      renderDataStats();
    }).catch(function (err) {
      state.dataStatsLoading = false;
      state.dataStatsError = (err && err.message) || '请求失败';
      renderDataStats();
    });
  }

  function dataStatsGroup(groupKey) {
    var ds = state.dataStats;
    if (!ds || !ds.groups) return null;
    for (var i = 0; i < ds.groups.length; i++) if (ds.groups[i].key === groupKey) return ds.groups[i];
    return null;
  }

  function dataStatsTable(groupKey, tableKey) {
    var g = dataStatsGroup(groupKey);
    if (!g || !g.tables) return null;
    for (var i = 0; i < g.tables.length; i++) if (g.tables[i].key === tableKey) return g.tables[i];
    return null;
  }

  function dataSpanText(first, last) {
    if (first == null && last == null) return '';
    if (first == null || last == null || Number(first) === Number(last)) {
      return fmtDateTime(first != null ? first : last);
    }
    return fmtDateTime(first) + ' – ' + fmtDateTime(last);
  }

  function fmtRowCount(n) {
    var x = Number(n || 0);
    if (!isFinite(x)) return '0';
    try { return x.toLocaleString(); } catch (e) { return String(x); }
  }

  function renderDataStats() {
    var host = byId('dataStats');
    if (!host) return;
    var ds = state.dataStats;
    var html = '';
    if (!ds) {
      if (state.dataStatsError) {
        html = '<div class="data-err"><span>读取失败：' + esc(state.dataStatsError) + '</span>' +
          '<button type="button" class="sbtn" data-data-retry="1">重试</button></div>';
      } else {
        html = '<div class="gh-empty">正在读取本机数据占用…</div>';
      }
      if (host._html !== html) { host._html = html; host.innerHTML = html; }
      return;
    }
    var totals = ds.totals || {};
    var dbTotal = Number(totals.db_bytes || 0) + Number(totals.wal_bytes || 0) + Number(totals.shm_bytes || 0);
    var mode = String(ds.journal_mode || '').toUpperCase();
    var engine = (ds.engine || 'SQLite') + (mode ? ' · ' + mode : '');
    if (state.dataStatsError) {
      html += '<div class="data-err"><span>更新失败：' + esc(state.dataStatsError) + '，显示的是上一次读取结果</span>' +
        '<button type="button" class="sbtn" data-data-retry="1">重试</button></div>';
    }
    html += '<div class="dsum">' +
      '<span class="dsum-k">本机数据总占用</span>' +
      '<div class="dsum-v"><b>' + esc(fmtBytes(totals.bytes || 0)) + '</b><em>' + esc(engine) + '</em></div>' +
      '<div class="dsum-files">' +
        '<div class="dsum-file"><span>SQLite 数据库（主库 + WAL）</span><b>' + esc(fmtBytes(dbTotal)) + '</b></div>' +
        '<div class="dsum-file"><span>运行日志（' + Number(totals.log_files || 0) + ' 个文件）</span><b>' +
          esc(fmtBytes(totals.log_bytes || 0)) + '</b></div>' +
      '</div>' +
      '<p class="dsum-sub ssline"><span>主库 ' + esc(fmtBytes(totals.db_bytes || 0)) + ' · WAL ' +
        esc(fmtBytes(totals.wal_bytes || 0)) + '</span>' +
        '<span>只统计应用自己的数据库与日志，不含 NAS 上的其它数据</span></p>' +
      '</div>';
    (ds.groups || []).forEach(function (g) {
      var sum = fmtRowCount(g.rows) + ' 条';
      if (g.bytes != null) sum += ' · ' + fmtBytes(g.bytes);
      html += '<div class="datagroup">' +
        '<div class="dg-head"><b>' + esc(g.label || g.key) + '</b><span>' + esc(sum) + '</span></div>';
      (g.tables || []).forEach(function (t) {
        var meta = '<b>' + esc(fmtRowCount(t.rows)) + '</b> 条';
        if (t.bytes != null) meta += '<em>' + esc(fmtBytes(t.bytes)) + '</em>';
        var span = dataSpanText(t.first_ts, t.last_ts);
        var sub = t.retention || '';
        if (span) sub += (sub ? ' · ' : '') + '时间跨度 ' + span;
        else if (!t.rows) sub += (sub ? ' · ' : '') + '暂无数据';
        html += '<div class="dg-row">' +
          '<div class="dg-name"><b>' + esc(t.label || t.key) + '</b>' +
          (sub ? '<span>' + esc(sub) + '</span>' : '') + '</div>' +
          '<div class="dg-meta">' + meta + '</div>' +
          '</div>';
      });
      html += '</div>';
    });
    if (ds.dbstat === false) {
      html += '<p class="datanote">当前运行环境不支持按表统计大小，因此只显示条数与时间跨度，不估算</p>';
    } else {
      html += '<p class="datanote ssline"><span>表大小按 SQLite 页统计（含索引），与数据库文件总大小略有差异</span>' +
        '<span>条数为当前保留期内记录</span></p>';
    }
    if (host._html !== html) {
      host._html = html;
      host.innerHTML = html;
    }
  }

  function dataClearNote(scope) {
    var ds = state.dataStats;
    if (!ds) return '';
    if (scope === 'alerts') {
      var ev = dataStatsTable('alerts', 'alert_events');
      var g = dataStatsGroup('alerts');
      if (!ev) return '';
      var note = '当前有 ' + fmtRowCount(ev.rows) + ' 条告警记录';
      if (g && g.bytes != null) note += '（分类合计 ' + fmtBytes(g.bytes) + '）';
      return note;
    }
    if (scope === 'history') {
      var gh = dataStatsGroup('history');
      if (!gh) return '';
      var rows = 0;
      (gh.tables || []).forEach(function (t) {
        if (t.key !== 'meta') rows += Number(t.rows || 0);
      });
      var note2 = '当前有 ' + fmtRowCount(rows) + ' 条历史与聚合记录';
      if (gh.bytes != null) note2 += '（分类合计 ' + fmtBytes(gh.bytes) + '）';
      return note2;
    }
    if (scope === 'events') {
      var se = dataStatsTable('events', 'system_events');
      if (!se) return '';
      return '当前有 ' + fmtRowCount(se.rows) + ' 条系统事件';
    }
    if (scope === 'notify') {
      var nl = dataStatsTable('notify', 'notify_log');
      var nj = dataStatsTable('notify', 'notify_jobs');
      if (!nl && !nj) return '';
      return '当前有 ' + fmtRowCount(nl ? nl.rows : 0) + ' 条通知发送记录与 ' +
        fmtRowCount(nj ? nj.rows : 0) + ' 条通知任务';
    }
    return '';
  }

  function renderAbout(ctx) {
    setText('aboutVersion', ctx.snap.version || '0.6.35');
    var bits = [];
    if (ctx.host.cpu_model) bits.push(ctx.host.cpu_model);
    if (ctx.host.cores || ctx.host.threads) bits.push((ctx.host.cores || 0) + ' 核 ' + (ctx.host.threads || 0) + ' 线程');
    if (ctx.host.mem_total) bits.push(fmtBytes(ctx.host.mem_total));
    setText('aboutDevice', bits.length ? bits.join(' · ') : '—');
    setText('aboutOsVal', osDisplayName(ctx.host));
    var osSub = ctx.host.fnos_version
      ? ('fnOS ' + ctx.host.fnos_version + ' · 底层 ' + (ctx.host.os_name || '—'))
      : '暂未获取 fnOS 版本号';
    setText('aboutOs', osSub);
  }

  function putSettings(patch) {
    if (state.admin === false) return Promise.reject(new Error('需要管理员权限才能修改设置'));
    state.settingsPending = true;
    return api('api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch)
    }).then(function (res) {
      state.settingsPending = false;
      if (res && res.settings) {
        state.settings = res.settings;
        if (Date.now() < (state.themeGuardUntil || 0)) state.settings.theme = currentTheme();
        else adoptServerTheme(state.settings.theme);
      }
      state.settingsGuardUntil = Date.now() + 6000;
      if (res && res.admin !== undefined) state.admin = !!res.admin;
      renderSettingsState();
      nudgeSnapshot();
      return res;
    }, function (err) {
      state.settingsPending = false;
      if (err && err.status === 403) state.admin = false;
      renderSettingsState();
      throw err;
    });
  }

  // ---------- 通用弹框 / 权限说明 / 数据管理 ----------

  function openDialog(opts) {
    opts = opts || {};
    dialogEl = dialogEl || byId('dialog');
    if (!dialogEl) return;
    rememberFocus('dialog');
    confirmAction = typeof opts.onConfirm === 'function' ? opts.onConfirm : null;
    setText('dialogTitle', opts.title || '请确认');
    setHTML('dialogBody', opts.html || '');
    var actions = byId('dialogActions');
    if (actions) {
      var btns = [];
      if (opts.cancelLabel !== null) {
        btns.push('<button type="button" class="btn" data-dialog-cancel="1">' + esc(opts.cancelLabel || '取消') + '</button>');
      }
      btns.push('<button type="button" class="btn ' + (opts.danger ? 'danger' : 'primary') +
        '" data-dialog-confirm="1">' + esc(opts.confirmLabel || '确定') + '</button>');
      actions.innerHTML = btns.join('');
    }
    state.dialogOpen = true;
    dialogEl.hidden = false;
    requestAnimationFrame(function () { dialogEl.classList.add('on'); });
    focusInto(dialogEl);
  }

  function closeDialog() {
    if (!state.dialogOpen || !dialogEl) return;
    state.dialogOpen = false;
    confirmAction = null;
    dialogEl.classList.remove('on');
    setTimeout(function () { if (!state.dialogOpen && dialogEl) dialogEl.hidden = true; }, 240);
    restoreFocus('dialog');
  }

  function openPermInfo() {
    openDialog({
      title: '权限说明：可读取项与需系统权限项',
      html: '<p>Maibo 以普通应用账号运行，读取系统提供的信息，不申请 root 提权</p>' +
        '<ul>' +
        '<li><b>硬盘 SMART（健康 / 寿命 / 通电时长 / 坏道计数）</b>：读取硬盘 SMART 需要系统级权限，SATA 的 ATA 透传与 NVMe 管理命令都被系统内核限制为特权操作<br>' +
        'Maibo 以普通应用账号运行，不申请 root，也不通过 sudo / setuid 提权，因此当前无法读取；存储页与磁盘详情里对应项显示「— · 需要系统权限」，不会猜测或补 0<br>' +
        '温度来自系统温度传感器，读写与繁忙度来自系统磁盘统计，仍然可用</li>' +
        '<li><b>当前查看方式</b>：可在飞牛 fnOS 自带的存储管理中查看硬盘健康与通电信息（具体入口以你的系统版本为准）<br>' +
        '本页继续显示阵列、成员状态、每块磁盘的读写、温度与繁忙度</li>' +
        '<li><b>关于授权</b>：飞牛应用规范要求长期服务以普通应用账号运行（root 服务不能上架应用中心），界面里也没有单独开启它的开关<br>' +
        'Maibo 以普通应用账号运行、不提权；若平台以后提供可选的授权方式，会在本说明和存储页写明，并需要你确认后才会申请</li>' +
        '<li><b>应用磁盘读写</b>：通过系统分配的容器组查询容器引擎，存储页可显示运行中容器的读写速度<br>' +
        '逐进程 / 逐服务的磁盘读写需要系统权限，本版本不读取，因此系统侧只给出「系统与其它进程（估算）」这一行（按磁盘总量减去容器合计），不能定位到具体服务</li>' +
        '<li><b>风扇转速</b>：飞牛 fnOS 把风扇转速放在平台内部管理，系统接口里没有；应用不读取平台内部管理接口，所以显示「—」</li>' +
        '<li><b>受影响的功能</b>：「硬盘健康」告警在 SMART 无法读取时不触发、不误报，其余监控不受影响</li>' +
        '</ul>' +
        '<p class="dl-note">不申请 root 权限的原因：飞牛应用规范要求长期服务以普通应用账号运行，长期以 root 运行的服务无法上架应用中心；提高权限也会扩大可读取范围<br>因此当前不申请提权，无法读取的项如实显示「—」</p>',
      confirmLabel: '关闭',
      cancelLabel: null,
      onConfirm: null
    });
  }

  var CLEAR_CONFIRM = {
    alerts: {
      title: '清空告警记录', confirm: '清空告警记录', danger: true,
      html: '<p>将删除本机全部告警记录、每日计数、已读记录，以及处置状态（已处理 / 长期关注）与稍后提醒</p>' +
        '<p>不影响历史采样与实时读数；执行后无法恢复</p>'
    },
    history: {
      title: '清空历史采样', confirm: '清空历史采样', danger: true,
      html: '<p>将删除全部原始采样、分钟聚合、小时与日聚合、逐传感器温度历史、进程历史，以及容量趋势与历史图表数据；「今日」统计与累计观测会一并清零，进程历史曲线从头开始</p>' +
        '<p>实时读数不受影响；执行后无法恢复</p>'
    },
    events: {
      title: '清空系统事件', confirm: '清空系统事件', danger: true,
      html: '<p>将删除告警触发 / 升级 / 恢复、系统重启、阵列状态变化与容器事件（启动 / 停止 / 重启 / 内存耗尽 / 健康状态变化）的记录，「最近变化」会一并清空</p>' +
        '<p>不影响告警记录与历史采样；执行后无法恢复</p>'
    },
    notify: {
      title: '清空通知记录', confirm: '清空通知记录', danger: true,
      html: '<p>将删除本机全部通知发送记录与待发送 / 已完成的通知任务（待发送任务被删除后不会再推送）</p>' +
        '<p>不影响告警记录、系统事件与已保存的渠道设置；执行后无法恢复</p>'
    },
    reads: {
      title: '全部标为未读', confirm: '标为未读', danger: false,
      html: '<p>让通知中心与告警记录重新显示为未读状态，便于再次查看</p>'
    },
    local: {
      title: '重置本机显示偏好', confirm: '重置偏好', danger: false,
      html: '<p>存储页显示模式、告警范围、每页条数、传感曲线显隐与引导标记会恢复默认，随后页面重新加载</p>' +
        '<p>不影响服务端设置、告警记录与历史采样</p>'
    }
  };
  var defaultsPending = false;

  function openClearConfirm(scope) {
    var conf = CLEAR_CONFIRM[scope];
    if (!conf) return;
    if (scope !== 'local' && state.admin === false) {
      showFlash('需要管理员权限才能执行该操作');
      return;
    }
    var note = dataClearNote(scope);
    openDialog({
      title: conf.title,
      html: conf.html + (note ? '<p class="dl-note">' + esc(note) + '</p>' : ''),
      confirmLabel: conf.confirm,
      danger: conf.danger,
      onConfirm: function () {
        if (scope === 'local') clearLocalPrefs();
        else performDataClear(scope);
      }
    });
  }

  function markAllUnreadLocal() {
    function each(list) {
      if (!list || !list.length) return;
      list.forEach(function (it) {
        if (!it) return;
        it.read = false;
        it.read_at = null;
      });
    }
    each(state.notifs && state.notifs.items);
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
  }

  // 清理告警 / 系统事件 / 历史采样后，回看（与时段规律）缓存一并失效；
  // 概览可见时立即重读，避免清空后仍显示旧曲线与旧事件
  function invalidateBaselineCaches(includeProfile) {
    state.replay = null;
    state.replayAt = 0;
    state.replayError = '';
    state.replayLoading = false;
    state.replayCache = {};
    state.replayPending = '';
    if (includeProfile) {
      state.profile = null;
      state.profileAt = 0;
      state.profileError = '';
      state.profileLoading = false;
    }
    if (state.currentPage === 'overview') {
      renderBaseline();
      ensureBaselineData(true);
    }
  }

  function performDataClear(scope) {
    if (state.admin === false) {
      showFlash('需要管理员权限才能清理数据');
      return;
    }
    api('api/data/clear', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: scope })
    }).then(function (res) {
      if (scope === 'alerts') {
        state.alerts = null;
        state.alertsAt = 0;
        state.attention = [];
        state.heatmap = null;
        state.heatmapYear = null;
        state.heatmapAt = 0;
        state.heatLoading = false;
        heatToken++;
        state.popupShown = {};
        state.unreadCount = 0;
        state.unreadAt = Date.now();
        state.notifs = { items: [], total: 0, unread_count: 0, has_more: false };
        clearHTMLCache(['alertRows', 'alertRules']);
        if (state.snapshot && state.snapshot.alerts) {
          state.snapshot.alerts.attention = [];
          state.snapshot.alerts.worth = [];
          state.snapshot.alerts.recent = [];
          if (state.snapshot.alerts.summary) {
            state.snapshot.alerts.summary.total = 0;
            state.snapshot.alerts.summary.ongoing = 0;
            state.snapshot.alerts.summary.last_24h = 0;
            state.snapshot.alerts.summary.worth_count = 0;
            state.snapshot.alerts.summary.last_event_ts = null;
          }
        }
        updateBellUnread(0);
        alertsToken++;
        state.alertsLoading = false;
        maybeLoadAlerts(true);
        if (state.currentPage === 'alerts') loadHeatmap(null, true);
        invalidateBaselineCaches(false);
        nudgeSnapshot();
        showFlash('告警记录已清空');
      } else if (scope === 'history') {
        state.history = null;
        state.historyAt = 0;
        state.historyLoading = false;
        historyToken++;
        drawMicroCharts(false);
        drawHeroCharts();
        loadHistory(state.historyRange);
        invalidateBaselineCaches(true);
        nudgeSnapshot();
        showFlash('历史采样已清空，趋势图重新开始积累');
      } else if (scope === 'events') {
        if (state.snapshot && state.snapshot.judgment) state.snapshot.judgment.recent_changes = [];
        invalidateBaselineCaches(false);
        nudgeSnapshot();
        showFlash('系统事件已清空');
      } else if (scope === 'notify') {
        state.notifyLog = null;
        state.notifyLogAt = 0;
        state.notifyLogError = '';
        state.notifyLogPage = 1;
        if (state.notify) {
          state.notify.pending_jobs = 0;
          state.notify.total_jobs = 0;
        }
        if (settingsOpen && state.settingsPane === 'notify') {
          renderNotify();
          loadNotifyLog(true);
        }
        showFlash('通知记录已清空');
      } else if (scope === 'reads') {
        var un = (res && res.result && res.result.unread_count != null) ? Number(res.result.unread_count) : 0;
        state.unreadCount = Math.max(0, un);
        state.unreadAt = Date.now();
        markAllUnreadLocal();
        state.alerts = null;
        state.alertsAt = 0;
        if (state.notifs) state.notifs.unread_count = state.unreadCount;
        updateBellUnread(state.unreadCount);
        if (state.notifOpen) loadNotifications(true);
        alertsToken++;
        state.alertsLoading = false;
        maybeLoadAlerts(true);
        nudgeSnapshot();
        showFlash('已全部标为未读');
      }
      state.dataStatsAt = 0;
      if (state.dataStats && settingsOpen && state.settingsPane === 'data') loadDataStats(true);
    }).catch(function (err) {
      if (err && err.status === 403) state.admin = false;
      renderSettingsState();
      showFlash((err && err.message) || '清理失败');
    });
  }

  function clearLocalPrefs() {
    ['maibo-storage-mode', 'maibo-alert-range', 'maibo-alert-page-size', SENS_VIS_KEY, ONBOARD_KEY].forEach(function (k) {
      try { localStorage.removeItem(k); } catch (e) {}
    });
    showFlash('本机显示偏好已重置，正在重新加载…');
    setTimeout(function () { try { location.reload(); } catch (e) {} }, 450);
  }

  function restoreDefaults() {
    if (state.admin === false) {
      showFlash('需要管理员权限才能修改设置');
      return;
    }
    if (defaultsPending) return;
    defaultsPending = true;
    var defBtn = $('[data-clear="defaults"]');
    if (defBtn) defBtn.disabled = true;
    state.settingsPending = true;
    api('api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        refresh_interval: 2,
        alert_profile: 'quiet',
        theme: 'light',
        collect: { sensors: true, containers: true, smart: true, history: true, process_history: true, wake_hdd: false },
        watchlist: [],
        aliases: {},
        ignored_services: [],
        rule_overrides: {}
      })
    }).then(function (res) {
      defaultsPending = false;
      state.settingsPending = false;
      if (res && res.settings) state.settings = res.settings;
      state.settingsGuardUntil = Date.now() + 6000;
      if (res && res.settings) adoptServerTheme(res.settings.theme, { force: true });
      state.rulesDirty = false;
      state.rules = null;
      renderSettingsState();
      loadRulesMeta();
      nudgeSnapshot();
      showFlash('设置已恢复默认');
    }).catch(function (err) {
      defaultsPending = false;
      state.settingsPending = false;
      if (err && err.status === 403) state.admin = false;
      renderSettingsState();
      showFlash((err && err.message) || '恢复默认失败');
    });
  }

