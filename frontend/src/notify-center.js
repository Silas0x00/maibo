  // ---------- 通知中心 ----------

  // 铃铛口径 = 需要处理 N（持续中 + 未处置 + 未稍后提醒）；通知中心内部仍是未读数
  function updateBellPending(n) {
    n = Math.max(0, Number(n) || 0);
    state.pendingCount = n;
    var dot = byId('bellDot');
    if (dot) {
      if (dot.hidden !== (n <= 0)) dot.hidden = n <= 0;
      setTextEl(dot, n > 99 ? '99+' : String(n));
      if (dot.classList.contains('is-count') !== (n > 0)) dot.classList.toggle('is-count', n > 0);
    }
    var bell = byId('bellBtn');
    if (bell) {
      setAttrIf(bell, 'data-tip', n > 0 ? ('需要处理 · ' + n + ' 条') : '没有需要处理的告警');
      setAttrIf(bell, 'aria-label', n > 0 ? ('查看通知，' + n + ' 条待处理') : '查看通知');
    }
    var pend = byId('notifPending');
    if (pend) {
      setTextEl(pend, n > 0 ? ('待处理 ' + n) : '');
      setClassIf(pend, 'is-unread', n > 0);
    }
    updateAlertBlink();
  }

  function updateBellUnread(n) {
    n = Math.max(0, Number(n) || 0);
    var un = byId('notifUnread');
    if (un) {
      setTextEl(un, n > 0 ? (n + ' 条未读') : '全部已读');
      setClassIf(un, 'is-unread', n > 0);
    }
    var readAll = byId('notifReadAll');
    if (readAll && readAll.disabled !== (n <= 0)) readAll.disabled = n <= 0;
  }

  function notifNow() {
    var snap = state.snapshot;
    return (snap && snap.ts) ? snap.ts : Math.floor(Date.now() / 1000);
  }

  function renderNotifications() {
    var list = byId('notifList');
    if (!list) return;
    var items = state.notifs.items || [];
    updateBellUnread(state.unreadCount);
    var moreBtn = byId('notifMore');
    if (moreBtn) {
      var moreErr = !!state.notifError && items.length > 0 && !state.notifLoading;
      moreBtn.hidden = !state.notifs.has_more && !moreErr;
      moreBtn.disabled = !!state.notifLoading;
      var remain = Math.max(0, (state.notifs.total || 0) - items.length);
      moreBtn.textContent = state.notifLoading ? '正在读取…'
        : (moreErr ? '加载失败，点击重试' : ('加载更多' + (remain > 0 ? '（还有 ' + remain + ' 条）' : '')));
    }
    if (!items.length) {
      if (state.notifError && !state.notifLoading) {
        replaceHTML(list, '<div class="notif-empty">通知读取失败：' + esc(state.notifError) +
          '<br><button type="button" class="link" data-notif-retry>重试</button></div>');
      } else {
        replaceHTML(list, '<div class="notif-empty">' + (state.notifLoading
          ? '正在读取通知…'
          : '暂无通知。告警触发后会出现在这里，可查看详情并标记已读。') + '</div>');
      }
      return;
    }
    var now = notifNow();
    var errBar = (state.notifError && !state.notifLoading)
      ? '<div class="notif-err" role="status">通知更新失败：' + esc(state.notifError) +
        ' <button type="button" class="link" data-notif-retry>重试</button></div>'
      : '';
    replaceHTML(list, errBar + items.map(function (ev) {
      var v = ruleVisual(ev.rule);
      var unread = !ev.read;
      var ongoing = ev.status === 'ongoing';
      var bits = [timeAgo(ev.started_at, now)];
      if (ongoing) bits.push('持续中');
      if (ev.peak != null) bits.push('峰值 ' + fmtRuleVal(ev.peak, ev.unit));
      var metaHtml = bits.map(function (b) { return '<span>' + esc(b) + '</span>'; }).join('<span>·</span>');
      return '<div class="notif-item' + (unread ? ' is-unread' : '') + '" data-notif-id="' + esc(ev.id) + '">' +
        '<button type="button" class="notif-open" data-entity="' + esc(ent('alert', ev.id)) + '"' +
        ' aria-label="' + esc('查看告警详情：' + (ev.title || ruleNameById(ev.rule)) + '，' + (unread ? '未读' : '已读')) + '">' +
        '<span class="n-dot" aria-hidden="true"></span>' +
        '<span class="chip ' + v.cls + '"><svg class="ic" aria-hidden="true"><use href="#' + v.icon + '"/></svg></span>' +
        '<span class="ni-main">' +
          '<span class="ni-top">' + sevDot(ev.severity) +
          '<span class="ni-title">' + esc(ev.title || ruleNameById(ev.rule)) + '</span>' +
            '<span class="tag">' + esc(alertKindLabel(ev)) + '</span>' +
            ackBadgeHtml(ev) + '</span>' +
          (ev.detail ? '<span class="ni-desc">' + esc(ev.detail) + '</span>' : '') +
          '<span class="ni-meta">' + metaHtml + '</span>' +
        '</span>' +
        '</button>' +
        (unread ? '<button type="button" class="ni-read" data-notif-read="' + esc(ev.id) + '" title="标为已读">标为已读</button>' : '') +
      '</div>';
    }).join(''));
  }

  function loadNotifications(reset) {
    if (state.notifLoading) return;
    state.notifLoading = true;
    state.notifError = '';
    var token = ++notifToken;
    var keep = state.notifs.items || [];
    var offset = reset ? 0 : keep.length;
    renderNotifications();
    api('api/notifications?limit=50&offset=' + offset).then(function (data) {
      if (token !== notifToken) return;
      state.notifLoading = false;
      var items = (data.items || []).slice();
      if (!reset) {
        var merged = keep.slice();
        var seen = {};
        merged.forEach(function (it) { seen[it.id] = true; });
        items.forEach(function (it) { if (!seen[it.id]) { seen[it.id] = true; merged.push(it); } });
        items = merged;
      }
      state.notifs = {
        items: items,
        total: data.total != null ? data.total : items.length,
        unread_count: data.unread_count != null ? Number(data.unread_count) : state.unreadCount,
        has_more: !!data.has_more
      };
      state.unreadCount = Number(state.notifs.unread_count) || 0;
      state.unreadAt = Date.now();
      renderNotifications();
    }).catch(function (err) {
      if (token !== notifToken) return;
      state.notifLoading = false;
      state.notifError = (err && err.message) || '请求失败';
      renderNotifications();
    });
  }

  function markNotificationsRead(ids, all) {
    if (!all) {
      if (!ids || !ids.length) return Promise.resolve(null);
      if (state.unreadCount <= 0) return Promise.resolve(null);
    }
    var body = all ? { all: true } : { ids: ids };
    return api('api/notifications/read', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then(function (res) {
      var unread = (res && res.unread_count != null) ? Number(res.unread_count) : state.unreadCount;
      state.unreadCount = Math.max(0, unread);
      state.unreadAt = Date.now();
      var idMap = {};
      if (!all) (ids || []).forEach(function (id) { idMap[String(id)] = true; });
      var stamp = Math.floor(Date.now() / 1000);
      (state.notifs.items || []).forEach(function (it) {
        if (all || idMap[String(it.id)]) { it.read = true; it.read_at = it.read_at || stamp; }
      });
      state.notifs.unread_count = state.unreadCount;
      if (state.alerts) {
        state.alerts.unread_count = state.unreadCount;
        if (state.alerts.events) {
          state.alerts.events.forEach(function (ev) {
            if (all || idMap[String(ev.id)]) { ev.read = true; ev.read_at = ev.read_at || stamp; }
          });
        }
      }
      if (state.snapshot && state.snapshot.alerts) state.snapshot.alerts.unread_count = state.unreadCount;
      if (state.notifOpen) renderNotifications();
      else updateBellUnread(state.unreadCount);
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

  // 通知面板跟着顶栏走：上缘贴顶栏底部，右缘与顶栏右缘对齐。
  // 抽屉打开会挤窄主列（顶栏随之收窄、必要时折两行），只按视口右上角定位会盖住抽屉/压住导航。
  function placeNotifPanel() {
    if (!notifEl) return;
    var panel = $('.notif', notifEl);
    if (!panel) return;
    var mobile = window.innerWidth <= 760;
    var bar = $('.topbar');
    var r = (bar && bar.getBoundingClientRect) ? bar.getBoundingClientRect() : null;
    // 无论桌面还是移动端都按顶栏实际底部定位：触屏工具按钮变大、顶栏折两行时也不会被盖住
    var top = r ? Math.max(8, Math.round(r.bottom + 8)) : (mobile ? 64 : 66);
    panel.style.top = top + 'px';
    if (mobile) {
      // 移动端保持左右留白的整宽布局，只接管纵向位置与最大高度
      panel.style.right = '';
      panel.style.left = '';
      panel.style.maxHeight = 'calc(100vh - ' + (top + 16) + 'px)';
    } else {
      var right = r ? Math.max(12, Math.round(window.innerWidth - r.right)) : 24;
      panel.style.right = right + 'px';
      panel.style.left = 'auto';
      panel.style.maxHeight = 'min(72vh, 620px, calc(100vh - ' + (top + 16) + 'px))';
    }
  }

  function openNotifPanel() {
    if (!notifEl) return;
    rememberFocus('notif');
    state.notifOpen = true;
    notifEl.hidden = false;
    placeNotifPanel();
    renderNotifications();
    requestAnimationFrame(function () {
      notifEl.classList.add('on');
      var panel = $('.notif', notifEl);
      if (panel && panel.focus) { try { panel.focus({ preventScroll: true }); } catch (e) {} }
    });
    var bell = byId('bellBtn');
    if (bell && bell.setAttribute) bell.setAttribute('aria-expanded', 'true');
    loadNotifications(true);
  }

  function closeNotifPanel() {
    if (!notifEl || !state.notifOpen) return;
    state.notifOpen = false;
    notifEl.classList.remove('on');
    var bell = byId('bellBtn');
    if (bell && bell.setAttribute) bell.setAttribute('aria-expanded', 'false');
    setTimeout(function () { if (!state.notifOpen && notifEl) notifEl.hidden = true; }, 300);
    restoreFocus('notif');
  }

