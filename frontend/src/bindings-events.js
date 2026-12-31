  // ---------- 事件委托与全局交互 ----------

  function bindStaticDelegation() {
    document.addEventListener('click', handleStaticClick);
    document.addEventListener('change', handleNotifyChange);
    document.addEventListener('input', handleNotifyInput);
    document.addEventListener('keydown', handleNotifyEnter);
    document.addEventListener('keydown', handleRoleKeydown);
    $$('[data-go]').forEach(function (el) {
      if (el.tagName === 'BUTTON') return;
      el.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); showPage(el.dataset.go); }
      });
    });
  }

  function handleStaticClick(e) {
    var t = e.target;
    if (!t || !t.closest) return;
    if (handleStaticClickPalette(t, e) !== false) return;
    if (popEl && popEl.contains(t)) return;
    if (popEl && popEl.classList.contains('on')) closePop(true);
    if (handleStaticClickEmpty(t, e) !== false) return;
    if (handleStaticClickAlert(t, e) !== false) return;
    if (handleStaticClickRuleSwitch(t, e) !== false) return;
    if (handleStaticClickRetry(t, e) !== false) return;
    if (handleStaticClickNotifyControls(t, e) !== false) return;
    if (handleStaticClickNotifyAuth(t, e) !== false) return;
    if (handleStaticClickNotifyLog(t, e) !== false) return;
    if (handleStaticClickEntity(t, e) !== false) return;
    if (handleStaticClickReplayHealth(t, e) !== false) return;
    if (handleStaticClickNav(t, e) !== false) return;
    if (handleStaticClickProc(t, e) !== false) return;
    handleStaticClickTabs(t, e);
  }

  function handleStaticClickPalette(t, e) {
    var palGo = t.closest('[data-palette-go]');
    if (palGo) {
      e.preventDefault();
      closePalette();
      var palPage = palGo.dataset.paletteGo;
      if (PAGES.indexOf(palPage) !== -1) showPage(palPage);
      return;
    }
    var palSet = t.closest('[data-palette-settings]');
    if (palSet) {
      e.preventDefault();
      closePalette();
      openSettings('general');
      return;
    }
    var infoEl = t.closest(POP_SELECTOR);
    if (infoEl) {
      e.preventDefault();
      if (popPinned && popTrigger === infoEl) closePop(true);
      else openPopFor(infoEl, true);
      return;
    }
    return false;
  }

  function handleStaticClickEmpty(t, e) {
    var emptyAct = t.closest('[data-empty-act]');
    if (emptyAct) {
      e.preventDefault();
      var act = emptyAct.dataset.emptyAct;
      if (act === 'calendar') scrollToId('heatTitle');
      else if (act === 'rules') scrollToId('rulesTitle');
      else if (act === 'clear') clearAlertFilter();
      else if (act === 'retry-alerts') loadAlerts({ page: state.alertPage, limit: state.alertPageSize });
      else if (act === 'retry-heat') loadHeatmap(state.heatmapYear || null, true);
      return;
    }
    var retryHistoryEl = t.closest('[data-retry-history]');
    if (retryHistoryEl) {
      e.preventDefault();
      loadHistory(state.historyRange);
      return;
    }
    var notifRetryEl = t.closest('[data-notif-retry]');
    if (notifRetryEl) {
      e.preventDefault();
      e.stopPropagation();
      loadNotifications(true);
      return;
    }
    var notifReadEl = t.closest('[data-notif-read]');
    if (notifReadEl) {
      e.preventDefault();
      e.stopPropagation();
      markNotificationsRead([notifReadEl.dataset.notifRead]);
      return;
    }
    return false;
  }

  function handleStaticClickAlert(t, e) {
    var alertStateEl = t.closest('[data-alert-state]');
    if (alertStateEl) {
      e.preventDefault();
      if (alertStateEl.disabled) return;
      setAlertState(Number(alertStateEl.dataset.alertId), alertStateEl.dataset.alertState);
      return;
    }
    var alertSnoozeEl = t.closest('[data-alert-snooze]');
    if (alertSnoozeEl) {
      e.preventDefault();
      if (alertSnoozeEl.disabled) return;
      setAlertState(Number(alertSnoozeEl.dataset.alertId), 'snoozed',
        { minutes: Number(alertSnoozeEl.dataset.alertSnooze) || 30 });
      return;
    }
    var dialogConfirm = t.closest('[data-dialog-confirm]');
    if (dialogConfirm) {
      e.preventDefault();
      var fn = confirmAction;
      closeDialog();
      if (fn) fn();
      return;
    }
    var dialogCancel = t.closest('[data-dialog-cancel]');
    if (dialogCancel) {
      e.preventDefault();
      closeDialog();
      return;
    }
    var heatDayItem = t.closest('[data-alert-ev]');
    if (heatDayItem) {
      e.preventDefault();
      var evId = heatDayItem.dataset.alertEv;
      closeDialog();
      if (evId) openEntity(ent('alert', evId));
      return;
    }
    return false;
  }

  function handleStaticClickRuleSwitch(t, e) {
    var ruleSwitch = t.closest('[data-rule-enabled]');
    if (ruleSwitch) {
      e.preventDefault();
      if (ruleSwitch.disabled || state.admin === false) {
        showFlash('需要管理员权限才能修改规则');
        return;
      }
      var on = !ruleSwitch.classList.contains('on');
      var rcard = ruleSwitch.closest('.rulecard');
      var rrule = rcard ? ruleById(rcard.dataset.rule) : null;
      setRuleSwitchState(rcard, on);
      if (rrule && rcard) {
        if (!on) {
          // 停用规则与提醒方式「停用」是同一状态，保持两个控件一致
          setRuleEnumSelection(rcard, 'mode', 'off');
        } else {
          var modeGrp = $('[data-rule-enum="mode"]', rcard);
          var modeOn = modeGrp ? modeGrp.querySelector('.rseg-btn.on') : null;
          if (modeOn && modeOn.getAttribute('data-rule-enum-val') === 'off') {
            var defMode = (rrule.defaults && rrule.defaults.mode) || 'call';
            setRuleEnumSelection(rcard, 'mode', defMode);
          }
        }
        refreshRuleCard(rrule, rcard);
      }
      updateRulesStatus();
      scheduleRulesSave(0);
      return;
    }
    return false;
  }

  function handleStaticClickRetry(t, e) {
    var dataRetry = t.closest('[data-data-retry]');
    if (dataRetry) {
      e.preventDefault();
      loadDataStats(true);
      return;
    }
    var notifyRetry = t.closest('[data-notify-retry]');
    if (notifyRetry) {
      e.preventDefault();
      state.notify = null;
      state.notifyError = '';
      state.notifyDraft = null;
      state.notifyDirty = false;
      loadNotify(true);
      return;
    }
    return false;
  }

  function handleStaticClickNotifyControls(t, e) {
    var notifyDdTrigger = t.closest('[data-notify-dd-trigger]');
    if (notifyDdTrigger) {
      e.preventDefault();
      var ddKind = notifyDdTrigger.dataset.notifyDdTrigger;
      openPickPop(notifyDdTrigger, ddKind === 'preset' ? notifyPresetPopHtml : notifySecurityPopHtml, function (val) {
        if (ddKind === 'preset') {
          applyEmailPreset(val);
          return;
        }
        applyFormToDraft();
        var dd = notifyDraft();
        if (!dd.channels.email) dd.channels.email = {};
        dd.channels.email.security = val === 'starttls' ? 'starttls' : 'ssl';
        markNotifyDirty();
        renderNotify(true);
        saveNotify();
      }, { className: 'dd-pop dd-pop-left' });
      return;
    }
    var notifySev = t.closest('[data-notify-sev]');
    if (notifySev) {
      e.preventDefault();
      if (notifySev.disabled) return;
      var ngrp = notifySev.closest('#notifySev');
      if (ngrp) {
        $$('.rseg-btn', ngrp).forEach(function (b) {
          var on = b === notifySev;
          b.classList.toggle('on', on);
          b.setAttribute('aria-checked', on ? 'true' : 'false');
        });
      }
      applyFormToDraft();
      markNotifyDirty();
      saveNotify();
      return;
    }
    var notifyEnabled = t.closest('[data-notify-enabled]');
    if (notifyEnabled) {
      e.preventDefault();
      if (notifyEnabled.disabled) return;
      var chOn = !notifyEnabled.classList.contains('on');
      notifyEnabled.classList.toggle('on', chOn);
      notifyEnabled.setAttribute('aria-checked', chOn ? 'true' : 'false');
      var ncard = notifyEnabled.closest('.ncard');
      if (ncard) ncard.classList.toggle('is-off', !chOn);
      applyFormToDraft();
      markNotifyDirty();
      saveNotify({ rollback: true });
      return;
    }
    var notifyRecovered = t.closest('[data-notify-recovered]');
    if (notifyRecovered) {
      e.preventDefault();
      if (notifyRecovered.disabled) return;
      var recOn = !notifyRecovered.classList.contains('on');
      notifyRecovered.classList.toggle('on', recOn);
      notifyRecovered.setAttribute('aria-checked', recOn ? 'true' : 'false');
      applyFormToDraft();
      markNotifyDirty();
      saveNotify();
      return;
    }
    return false;
  }

  function handleStaticClickNotifyAuth(t, e) {
    var feishuAuthStart = t.closest('[data-feishu-auth-start]');
    if (feishuAuthStart) {
      e.preventDefault();
      if (feishuAuthStart.disabled) return;
      startFeishuAuth();
      return;
    }
    var feishuAuthCopy = t.closest('[data-feishu-auth-copy]');
    if (feishuAuthCopy) {
      e.preventDefault();
      var faCur = state.feishuAuth || {};
      if (faCur.verification_uri_complete) {
        copyText(faCur.verification_uri_complete).then(function () {
          showFlash('授权链接已复制');
        }).catch(function () {
          showFlash('复制失败，请点「打开飞书授权页」或手动复制链接');
        });
      }
      return;
    }
    var feishuAuthCancel = t.closest('[data-feishu-auth-cancel]');
    if (feishuAuthCancel) {
      e.preventDefault();
      cancelFeishuAuth();
      return;
    }
    var notifyTestBtn = t.closest('[data-notify-test]');
    if (notifyTestBtn) {
      e.preventDefault();
      if (notifyTestBtn.disabled) return;
      testNotify(notifyTestBtn, notifyTestBtn.dataset.notifyTest);
      return;
    }
    var notifyClearBtn = t.closest('[data-notify-clear-secret]');
    if (notifyClearBtn) {
      e.preventDefault();
      if (notifyClearBtn.disabled) return;
      clearNotifySecret(notifyClearBtn.dataset.notifyClearSecret);
      return;
    }
    return false;
  }

  function handleStaticClickNotifyLog(t, e) {
    var notifyLogBtn = t.closest('[data-notify-log-refresh]');
    if (notifyLogBtn) {
      e.preventDefault();
      loadNotifyLog(true);
      return;
    }
    var notifyLogPageBtn = t.closest('[data-notify-log-page]');
    if (notifyLogPageBtn) {
      e.preventDefault();
      if (notifyLogPageBtn.disabled) return;
      var lgNow = state.notifyLog || {};
      var totalNow = Number(lgNow.total || 0);
      var pagesNow = Math.max(1, Math.ceil(totalNow / NOTIFY_LOG_PAGE));
      var curPage = Math.max(1, Number(state.notifyLogPage) || 1);
      var nextPage = curPage + (notifyLogPageBtn.dataset.notifyLogPage === 'prev' ? -1 : 1);
      nextPage = Math.max(1, Math.min(pagesNow, nextPage));
      if (nextPage === curPage) return;
      state.notifyLogPage = nextPage;
      loadNotifyLog(true);
      return;
    }
    var notifyLogCh = t.closest('[data-notify-log-channel]');
    if (notifyLogCh) {
      e.preventDefault();
      var chVal = notifyLogCh.dataset.notifyLogChannel || 'all';
      if ((state.notifyLogChannel || 'all') === chVal) return;
      state.notifyLogChannel = chVal;
      state.notifyLogPage = 1;
      loadNotifyLog(true);
      return;
    }
    var notifyLogRes = t.closest('[data-notify-log-result]');
    if (notifyLogRes) {
      e.preventDefault();
      var resVal = notifyLogRes.dataset.notifyLogResult || 'all';
      if ((state.notifyLogResult || 'all') === resVal) return;
      state.notifyLogResult = resVal;
      state.notifyLogPage = 1;
      loadNotifyLog(true);
      return;
    }
    var notifyLogClear = t.closest('[data-notify-log-clear-filter]');
    if (notifyLogClear) {
      e.preventDefault();
      state.notifyLogChannel = 'all';
      state.notifyLogResult = 'all';
      state.notifyLogPage = 1;
      loadNotifyLog(true);
      return;
    }
    var notifyLogEv = t.closest('[data-notify-log-event]');
    if (notifyLogEv) {
      e.preventDefault();
      var lgEvId = notifyLogEv.dataset.notifyLogEvent;
      if (lgEvId) {
        if (settingsOpen) closeSettings(true);
        openEntity(ent('alert', lgEvId));
      }
      return;
    }
    return false;
  }

  function handleStaticClickEntity(t, e) {
    var clearBtn = t.closest('[data-clear]');
    if (clearBtn) {
      e.preventDefault();
      if (clearBtn.disabled) return;
      if (clearBtn.dataset.clear === 'defaults') restoreDefaults();
      else openClearConfirm(clearBtn.dataset.clear);
      return;
    }
    var permBtn = t.closest('[data-perm-info]');
    if (permBtn) {
      e.preventDefault();
      openPermInfo();
      return;
    }
    var svcIgnoreEl = t.closest('[data-service-ignore]');
    if (svcIgnoreEl) {
      e.preventDefault();
      if (svcIgnoreEl.disabled) return;
      toggleServiceIgnored(svcIgnoreEl.dataset.serviceIgnore);
      return;
    }
    var aliasEditEl = t.closest('[data-alias-edit]');
    if (aliasEditEl) {
      e.preventDefault();
      if (aliasEditEl.disabled) return;
      var ap = parseEntityKey(aliasEditEl.dataset.aliasEdit);
      if (ap) openAliasDialog(ap.kind, ap.id, entityCurrentName(ap.kind, ap.id));
      return;
    }
    var aliasClearEl = t.closest('[data-alias-clear]');
    if (aliasClearEl) {
      e.preventDefault();
      if (aliasClearEl.disabled) return;
      var acp = parseEntityKey(aliasClearEl.dataset.aliasClear);
      if (acp) saveEntityAlias(acp.kind, acp.id, '');
      return;
    }
    var watchToggleEl = t.closest('[data-watch-toggle]');
    if (watchToggleEl) {
      e.preventDefault();
      if (watchToggleEl.disabled) return;
      var wp = parseEntityKey(watchToggleEl.dataset.watchToggle);
      if (wp) toggleEntityWatch(wp.kind, wp.id);
      return;
    }
    var containerLogsBtn = t.closest('[data-container-logs]');
    if (containerLogsBtn) {
      e.preventDefault();
      if (containerLogsBtn.disabled) return;
      loadContainerLogs(containerLogsBtn.dataset.containerLogs, 100);
      return;
    }
    var catalogRetry = t.closest('[data-catalog-retry]');
    if (catalogRetry) {
      e.preventDefault();
      loadCatalog(true);
      return;
    }
    return false;
  }

  function handleStaticClickReplayHealth(t, e) {
    var replayRetry = t.closest('[data-replay-retry]');
    if (replayRetry) {
      e.preventDefault();
      loadReplay(state.replayPeriod, true);
      return;
    }
    var profileRetry = t.closest('[data-profile-retry]');
    if (profileRetry) {
      e.preventDefault();
      loadProfile(true);
      return;
    }
    var basRetry = t.closest('[data-baseline-retry]');
    if (basRetry) {
      e.preventDefault();
      if (state.baselineTab === 'profile') loadProfile(true);
      else loadReplay(state.replayPeriod, true);
      return;
    }
    var baselineShowAll = t.closest('[data-baseline-showall]');
    if (baselineShowAll) {
      e.preventDefault();
      state.replayShowAll = !state.replayShowAll;
      renderBaseline();
      var basBody = byId('baselineBody');
      var basToggle = basBody ? basBody.querySelector('[data-baseline-showall]') : null;
      if (basToggle) {
        // 展开 / 收起后重新渲染会替换按钮节点，焦点落回新按钮避免键盘用户丢失位置
        if (basToggle.scrollIntoView) basToggle.scrollIntoView({ block: 'nearest' });
        basToggle.focus({ preventScroll: true });
      }
      return;
    }
    var baselineMark = t.closest('[data-baseline-ev]');
    if (baselineMark) {
      e.preventDefault();
      focusBaselineEvent(baselineMark.dataset.baselineEv);
      return;
    }
    var healthRetry = t.closest('[data-health-retry]');
    if (healthRetry) {
      e.preventDefault();
      loadHealthCheck();
      return;
    }
    var healthGo = t.closest('[data-health-go]');
    if (healthGo) {
      e.preventDefault();
      var hPage = healthGo.dataset.healthGo;
      closeHealthCheck();
      if (PAGES.indexOf(hPage) !== -1) showPage(hPage);
      return;
    }
    var healthSettings = t.closest('[data-health-settings]');
    if (healthSettings) {
      e.preventDefault();
      var hPane = healthSettings.dataset.healthSettings;
      closeHealthCheck();
      openSettings(hPane || 'general');
      return;
    }
    return false;
  }

  function handleStaticClickNav(t, e) {
    var apBtn = t.closest('[data-alert-page]');
    if (apBtn) {
      e.preventDefault();
      if (apBtn.disabled) return;
      var wantPage = Number(apBtn.dataset.alertPage);
      if (wantPage && wantPage !== state.alertPage) loadAlerts({ page: wantPage, limit: state.alertPageSize });
      return;
    }
    var volToggle = t.closest('[data-vol-toggle]');
    if (volToggle) {
      e.preventDefault();
      toggleCapVols();
      return;
    }
    var drawerGo = t.closest('[data-drawer-go]');
    if (drawerGo) {
      e.preventDefault();
      var dest = drawerGo.dataset.drawerGo;
      closeDrawer();
      if (PAGES.indexOf(dest) !== -1) showPage(dest);
      return;
    }
    var goneClose = t.closest('[data-drawer-close-gone]');
    if (goneClose) {
      e.preventDefault();
      closeDrawer();
      return;
    }
    var jumpEl = t.closest('[data-jump-pool]');
    if (jumpEl) {
      e.preventDefault();
      jumpToPool(jumpEl.dataset.jumpPool);
      return;
    }
    var ansGo = t.closest('[data-answer-go]');
    if (ansGo) {
      e.preventDefault();
      var destPage = ansGo.dataset.answerGo;
      if (state.conclOpen) closeConclModal();
      if (PAGES.indexOf(destPage) !== -1) showPage(destPage);
      if (ansGo.dataset.answerTab) switchBoxTab(ansGo.dataset.answerTab);
      if (ansGo.dataset.answerAnchor) setTimeout(function () { scrollToId(ansGo.dataset.answerAnchor); }, 60);
      return;
    }
    var ansSvc = t.closest('[data-answer-svc]');
    if (ansSvc) {
      e.preventDefault();
      if (ansSvc.dataset.answerSvc) openEntity(ent('service', ansSvc.dataset.answerSvc));
      return;
    }
    return false;
  }

  function handleStaticClickProc(t, e) {
    var netBoxToggle = t.closest('[data-netbox-toggle]');
    if (netBoxToggle) {
      e.preventDefault();
      toggleNetBoxGroup(netBoxToggle.dataset.netboxToggle);
      return;
    }
    var procToggle = t.closest('[data-proc-toggle]');
    if (procToggle) {
      e.preventDefault();
      toggleProcGroup(procToggle.dataset.procToggle);
      return;
    }
    var procRetry = t.closest('[data-proc-retry]');
    if (procRetry) {
      e.preventDefault();
      loadProcesses(true);
      return;
    }
    var procExpand = t.closest('[data-proc-expand]');
    if (procExpand) {
      e.preventDefault();
      toggleProcExpandAll();
      return;
    }
    var entEl = t.closest('[data-entity]');
    if (entEl) {
      var v = entEl.dataset.entity;
      if (v) {
        e.preventDefault();
        if (state.healthOpen) closeHealthCheck();
        if (state.conclOpen) closeConclModal();
        openEntity(v);
        return;
      }
    }
    var portToggleEl = t.closest('[data-port-toggle]');
    if (portToggleEl) {
      e.preventDefault();
      portChipsExpanded = !portChipsExpanded;
      if (state.snapshot && !state.snapshot.loading) renderContainers(snapCtx(state.snapshot));
      var nextPortToggle = document.querySelector('#portsFoot [data-port-toggle]');
      if (nextPortToggle && nextPortToggle.focus) {
        try { nextPortToggle.focus({ preventScroll: true }); } catch (focusErr) { try { nextPortToggle.focus(); } catch (focusRetryErr) {} }
      }
      return;
    }
    return false;
  }

  function handleStaticClickTabs(t, e) {
    var tabEl = t.closest('[data-open-tab]');
    if (tabEl) {
      e.preventDefault();
      switchBoxTab(tabEl.dataset.openTab);
      // 跳到整张明细卡（含表头与页签），而不是只把页签行贴到视口底边
      var tableCard = byId('boxTableCard');
      if (tableCard && tableCard.scrollIntoView) {
        try { tableCard.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
        catch (scrollErr) { tableCard.scrollIntoView(); }
      }
      // 键盘触发时把焦点带到目标页签；鼠标点击不抢焦点、不显示焦点环
      var activeSeg = document.querySelector('#boxTabs .seg.on');
      if (e.detail === 0 && activeSeg && activeSeg.focus) {
        try { activeSeg.focus({ preventScroll: true }); } catch (focusErr) { try { activeSeg.focus(); } catch (focusRetryErr) {} }
      }
      return;
    }
    var moreEl = t.closest('[data-box-more]');
    if (moreEl) {
      e.preventDefault();
      var mk = moreEl.dataset.boxMore;
      boxLimits[mk] = boxLimit(mk) + 50;
      if (state.snapshot && !state.snapshot.loading) renderContainers(snapCtx(state.snapshot));
      return;
    }
    var sensToggleEl = t.closest('[data-sens-toggle]');
    if (sensToggleEl) {
      e.preventDefault();
      toggleSens(sensToggleEl.dataset.sensToggle);
      return;
    }
    var sensCatEl = t.closest('[data-sens-cat]');
    if (sensCatEl) {
      e.preventDefault();
      toggleSensCat(sensCatEl.dataset.sensCat);
      return;
    }
    var goEl = t.closest('[data-go]');
    if (goEl) {
      e.preventDefault();
      if (drawerOpen && drawerEl && drawerEl.contains(goEl)) closeDrawer();
      if (state.conclOpen) closeConclModal();
      showPage(goEl.dataset.go);
      return;
    }
    var setEl = t.closest('[data-open-settings]');
    if (setEl) {
      e.preventDefault(); e.stopPropagation();
      openSettings(setEl.dataset.openSettings, setEl.dataset.ruleFocus || null);
      return;
    }
    return false;
  }

  function handleNotifyChange(e) {
    var nt = e.target;
    if (nt && nt.dataset && nt.dataset.notifyInput) {
      applyFormToDraft();
      markNotifyDirty();
      saveNotify();
      return;
    }
    var sel = e.target && e.target.id === 'alertPageSize' ? e.target : null;
    if (!sel) return;
    var size = alertPageSizeValue(sel.value);
    if (size === state.alertPageSize) return;
    setAlertPageSize(size);
    state.alertPage = 1;
    loadAlerts({ page: 1, limit: size });
  }

  function handleNotifyInput(e) {
    var nt = e.target;
    if (nt && (nt.id === 'procSearch' || nt.id === 'memProcSearch')) {
      var pkey = nt.id === 'memProcSearch' ? 'memory' : 'cpu';
      procPanelState(pkey).query = nt.value || '';
      renderProcPanel(pkey);
      return;
    }
    if (!nt || !nt.dataset || !nt.dataset.notifyInput) return;
    applyFormToDraft();
    markNotifyDirty();
  }

  function handleNotifyEnter(e) {
    if (e.key !== 'Enter') return;
    var t = e.target;
    if (!t || !t.dataset || !t.dataset.notifyInput) return;
    e.preventDefault();
    applyFormToDraft();
    markNotifyDirty();
    saveNotify();
  }

  function handleRoleKeydown(e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    var t = e.target;
    if (!t || !t.dataset) return;
    if (t.dataset.memcat && t.getAttribute('role') === 'button') {
      e.preventDefault();
      if (popPinned && popTrigger === t) closePop(true);
      else openPopFor(t, true);
      return;
    }
    if (t.hasAttribute && t.hasAttribute('data-poolseg') && t.getAttribute('role') === 'button') {
      e.preventDefault();
      if (popPinned && popTrigger === t) closePop(true);
      else openPopFor(t, true);
      return;
    }
    if (t.dataset.jumpPool && t.tagName !== 'BUTTON' && t.getAttribute('role') === 'button') {
      e.preventDefault();
      jumpToPool(t.dataset.jumpPool);
      return;
    }
    if (t.dataset.entity && t.tagName !== 'BUTTON' && t.getAttribute('role') === 'button') {
      e.preventDefault();
      if (state.healthOpen) closeHealthCheck();
      openEntity(t.dataset.entity);
      return;
    }
    if (t.dataset.answerSvc && t.tagName !== 'BUTTON' && t.getAttribute('role') === 'button') {
      e.preventDefault();
      openEntity(ent('service', t.dataset.answerSvc));
      return;
    }
    if (t.dataset.alertEv && t.tagName !== 'BUTTON' && t.getAttribute('role') === 'button') {
      e.preventDefault();
      var hdEvId = t.dataset.alertEv;
      if (state.dialogOpen) closeDialog();
      if (hdEvId) openEntity(ent('alert', hdEvId));
    }
  }

  function bindMobileTabs() {
    // 移动底栏
    $$('.mtab').forEach(function (tab) {
      tab.addEventListener('click', function () {
        if (tab.dataset.goto === 'more') { openMoreSheet(); return; }
        if (tab.dataset.page) showPage(tab.dataset.page);
      });
    });
  }

  function bindPalette() {
    // 命令面板
    var palette = byId('palette');
    var paletteInput = byId('paletteInput');
    var paletteScrim = byId('paletteScrim');
    if (paletteInput) {
      paletteInput.addEventListener('input', function () { paletteIndex = 0; filterPalette(); });
      paletteInput.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          var vis = visiblePaletteItems();
          if (!vis.length) return;
          paletteIndex = (paletteIndex + (e.key === 'ArrowDown' ? 1 : -1) + vis.length) % vis.length;
          setPaletteSelection();
        } else if (e.key === 'Enter') {
          e.preventDefault();
          var cur = visiblePaletteItems()[paletteIndex];
          if (cur) cur.btn.click();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          closePalette();
        }
      });
    }
    var openPal = byId('openPalette');
    if (openPal) openPal.addEventListener('click', function () { buildPalette(); openPalette(); });
    if (paletteScrim) paletteScrim.addEventListener('click', closePalette);
  }

  function bindGlobalKeys() {
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Tab') {
        if (topModalEl()) trapTab(e);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) {
        if (state.dialogOpen || state.alertModalOpen || state.tourOpen) return;
        e.preventDefault();
        if (paletteOpen) closePalette();
        else { buildPalette(); openPalette(); }
        return;
      }
      if (e.key === 'Escape') {
        if (state.dialogOpen) { e.preventDefault(); closeDialog(); return; }
        if (state.alertModalOpen) {
          e.preventDefault();
          var modalEv = state.alertModalEvent;
          closeAlertModal();
          if (modalEv && modalEv.id != null) setAlertState(modalEv.id, 'snoozed', { minutes: 30 });
          return;
        }
        if (state.firstRunOpen) { e.preventDefault(); closeFirstRun(); return; }
        if (state.shareOpen) { e.preventDefault(); closeShare(); return; }
        if (state.healthOpen) { e.preventDefault(); closeHealthCheck(); return; }
        if (state.conclOpen) { e.preventDefault(); closeConclModal(); return; }
        if (state.moreOpen) { e.preventDefault(); closeMoreSheet(); return; }
        if (state.tourOpen) { e.preventDefault(); closeTour(true); return; }
        if (paletteOpen) { e.preventDefault(); closePalette(); return; }
        if (settingsOpen) { e.preventDefault(); closeSettings(); return; }
        if (state.notifOpen) { e.preventDefault(); closeNotifPanel(); return; }
        if (drawerOpen) { e.preventDefault(); closeDrawer(); return; }
        return;
      }
      if (state.tourOpen) {
        if (e.key === 'ArrowRight') { e.preventDefault(); nextTour(); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); prevTour(); }
      }
    });
  }

  function bindDrawer() {
    // 抽屉
    drawerEl = byId('drawer');
    var drawerClose = byId('drawerClose');
    if (drawerClose) drawerClose.addEventListener('click', closeDrawer);
    if (drawerEl) drawerEl.addEventListener('transitionend', function (e) {
      if (e.target === drawerEl && e.propertyName === 'width') refreshLayoutAfterPush();
    });
  }

  function bindSettingsEntry() {
    // 设置
    settingsEl = byId('settings');
    var settingsScrim = byId('settingsScrim');
    var openSettingsBtn = byId('openSettings');
    if (openSettingsBtn) openSettingsBtn.addEventListener('click', function () { openSettings('general'); });
    if (settingsScrim) settingsScrim.addEventListener('click', closeSettings);
    $$('.snav').forEach(function (b) {
      b.addEventListener('click', function () { setSettingsPane(b.dataset.spane); });
    });
    $$('[data-open-settings]').forEach(function (el) {
      el.addEventListener('click', function (e) {
        e.stopPropagation();
        openSettings(el.dataset.openSettings, el.dataset.ruleFocus || null);
      });
    });
  }

  function bindSettingsControls() {
    var refreshBtn = byId('setRefresh');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', function () {
        if (state.admin === false) {
          showFlash('需要管理员权限才能修改设置');
          return;
        }
        openPickPop(refreshBtn, refreshOptionsPopHtml, function (val) {
          var next = Number(val);
          var cur = currentSettings().refresh_interval || 2;
          if (REFRESH_CHOICES.indexOf(next) === -1 || next === cur) return;
          putSettings({ refresh_interval: next }).then(function () {
            showFlash('刷新频率已设为每 ' + next + ' 秒');
            nudgeSnapshot();
          }).catch(function (err) {
            showFlash((err && err.message) || '保存失败');
          });
        }, { className: 'dd-pop' });
      });
    }
    $$('.switch[data-collect]').forEach(function (sw) {
      sw.addEventListener('click', function () {
        if (state.admin === false) {
          showFlash('需要管理员权限才能修改设置');
          return;
        }
        var key = sw.dataset.collect;
        var nextOn = !sw.classList.contains('on');
        sw.classList.toggle('on', nextOn);
        sw.setAttribute('aria-checked', nextOn ? 'true' : 'false');
        var patch = { collect: {} };
        patch.collect[key] = nextOn;
        putSettings(patch).then(function () {
          var extraLabels = { process_history: '记录进程历史' };
          showFlash((nextOn ? '已开启：' : '已关闭：') + (COLLECT_LABELS[key] || extraLabels[key] || key));
          nudgeSnapshot();
        }).catch(function (err) {
          sw.classList.toggle('on', !nextOn);
          sw.setAttribute('aria-checked', !nextOn ? 'true' : 'false');
          showFlash((err && err.message) || '保存失败');
        });
      });
    });
  }

  function bindSettingsRules() {
    // 设置：关闭按钮、头部滚动分隔线、规则编辑、使用引导重开
    var settingsMainEl = $('.settings-main');
    var settingsHeadEl = byId('settingsHead');
    if (settingsMainEl && settingsHeadEl) {
      settingsMainEl.addEventListener('scroll', function () {
        settingsHeadEl.classList.toggle('is-scrolled', settingsMainEl.scrollTop > 2);
      }, { passive: true });
    }
    var settingsClose = byId('settingsClose');
    if (settingsClose) settingsClose.addEventListener('click', closeSettings);
    var reopenOnboard = byId('reopenOnboard');
    if (reopenOnboard) reopenOnboard.addEventListener('click', function () {
      closeSettings(true);
      setTimeout(function () { openTour(0); }, 200);
    });
    var settingsRulesEl = byId('settingsRules');
    if (settingsRulesEl) {
      settingsRulesEl.addEventListener('input', function (e) {
        var t = e.target;
        if (!t || !t.matches || !t.matches('[data-rule-field]')) return;
        if (state.admin === false) return;
        var card = t.closest('.rulecard');
        var rule = card ? ruleById(card.dataset.rule) : null;
        if (rule) refreshRuleCard(rule, card);
        updateRulesStatus();
      });
      settingsRulesEl.addEventListener('change', function (e) {
        var t = e.target;
        if (!t || !t.matches || !t.matches('[data-rule-field]')) return;
        if (state.admin === false) return;
        var card = t.closest('.rulecard');
        var rule = card ? ruleById(card.dataset.rule) : null;
        if (rule) refreshRuleCard(rule, card);
        updateRulesStatus();
        scheduleRulesSave(0);
      });
      settingsRulesEl.addEventListener('keydown', function (e) {
        if (e.key !== 'Enter') return;
        var t = e.target;
        if (!t || !t.matches || !t.matches('[data-rule-field]')) return;
        e.preventDefault();
        scheduleRulesSave(0);
      });
      // 每卡恢复默认 / 枚举型字段（严重程度）分段选择
      settingsRulesEl.addEventListener('click', function (e) {
        var revert = e.target && e.target.closest ? e.target.closest('[data-rule-revert]') : null;
        if (revert && settingsRulesEl.contains(revert)) {
          if (revert.disabled || state.admin === false) return;
          var rcard = revert.closest('.rulecard');
          var rrule = rcard ? ruleById(rcard.dataset.rule) : null;
          if (rrule) {
            applyRuleDefaults(rrule, rcard);
            updateRulesStatus();
            scheduleRulesSave(0);
          }
          return;
        }
        var btn = e.target && e.target.closest ? e.target.closest('.rseg-btn') : null;
        if (!btn || !settingsRulesEl.contains(btn)) return;
        if (btn.disabled || state.admin === false) return;
        var grp = btn.closest('[data-rule-enum]');
        if (!grp) return;
        $$('.rseg-btn', grp).forEach(function (b) {
          var on = b === btn;
          b.classList.toggle('on', on);
          b.setAttribute('aria-checked', on ? 'true' : 'false');
        });
        var card = btn.closest('.rulecard');
        var rule = card ? ruleById(card.dataset.rule) : null;
        if (rule && grp.dataset.ruleEnum === 'mode') {
          setRuleSwitchState(card, btn.getAttribute('data-rule-enum-val') !== 'off');
        }
        if (rule) refreshRuleCard(rule, card);
        updateRulesStatus();
        scheduleRulesSave(0);
      });
    }
  }

  function bindAlertModal() {
    // 紧急告警弹框
    alertModalEl = byId('alertModal');
    var alertScrim = byId('alertModalScrim');
    var alertClose = byId('alertModalClose');
    var alertDismiss = byId('alertModalDismiss');
    var alertSnooze = byId('alertModalSnooze');
    var alertGo = byId('alertModalGo');
    if (alertScrim) alertScrim.addEventListener('click', function () { snoozeFromModal(30); });
    if (alertClose) alertClose.addEventListener('click', function () { snoozeFromModal(30); });
    if (alertDismiss) alertDismiss.addEventListener('click', function () {
      var ev = state.alertModalEvent;
      closeAlertModal();
      if (ev && ev.id != null) setAlertState(ev.id, 'handled');
    });
    if (alertSnooze) alertSnooze.addEventListener('click', function (e) {
      e.preventDefault();
      var trigger = e.currentTarget;
      var ev = state.alertModalEvent;
      if (!ev || ev.id == null) return;
      openPickPop(trigger, function () {
        return '<div class="pick-list">' + SNOOZE_OPTIONS.map(function (o) {
          return '<button type="button" class="pick-opt" role="option" aria-selected="false" data-pick-val="' +
            o.minutes + '"><span class="po-main"><span class="po-year">' + esc(o.label) +
            '再提醒</span></span></button>';
        }).join('') + '</div>';
      }, function (val) {
        closeAlertModal();
        setAlertState(ev.id, 'snoozed', { minutes: Number(val) || 30 });
      });
    });
    if (alertGo) alertGo.addEventListener('click', function () {
      var ev = state.alertModalEvent;
      if (!ev) return;
      closeAlertModal();
      goToAlertTarget(ev);
    });
  }

  // 关闭（× / 遮罩 / Esc）等价于「稍后提醒 30 分钟」：不改处置状态，只推迟下一次打断
  function snoozeFromModal(minutes) {
    var ev = state.alertModalEvent;
    closeAlertModal();
    if (ev && ev.id != null) setAlertState(ev.id, 'snoozed', { minutes: minutes || 30 });
  }

  function bindDialog() {
    // 通用确认弹框
    dialogEl = byId('dialog');
    var dialogScrim = byId('dialogScrim');
    var dialogClose = byId('dialogClose');
    if (dialogScrim) dialogScrim.addEventListener('click', closeDialog);
    if (dialogClose) dialogClose.addEventListener('click', closeDialog);
  }

  function bindFirstRun() {
    // 30 秒首启卡
    firstRunEl = byId('firstRun');
    var firstRunOk = byId('firstRunOk');
    var firstRunTour = byId('firstRunTour');
    var firstRunScrim = byId('firstRunScrim');
    if (firstRunOk) firstRunOk.addEventListener('click', closeFirstRun);
    if (firstRunTour) firstRunTour.addEventListener('click', function () {
      closeFirstRun();
      setTimeout(function () { openTour(0); }, 220);
    });
    if (firstRunScrim) firstRunScrim.addEventListener('click', closeFirstRun);
  }

  function bindTour() {
    // 使用引导（页内分步聚焦）
    tourEl = byId('tour');
    var tourSkip = byId('tourSkip');
    var tourPrev = byId('tourPrev');
    var tourNext = byId('tourNext');
    if (tourSkip) tourSkip.addEventListener('click', function () { closeTour(true); });
    if (tourPrev) tourPrev.addEventListener('click', prevTour);
    if (tourNext) tourNext.addEventListener('click', nextTour);
    var tourScrollHost = byId('appScroll');
    if (tourScrollHost) tourScrollHost.addEventListener('scroll', scheduleTourGeometry, { passive: true });
    window.addEventListener('resize', scheduleTourGeometry);
  }

  function bindVisibility() {
    // 标签页可见性：隐藏时暂停轮询，恢复时立即刷新
    document.addEventListener('visibilitychange', function () {
      state.hidden = !!document.hidden;
      if (state.hidden) {
        if (snapshotTimer) { clearTimeout(snapshotTimer); snapshotTimer = null; }
      } else if (!state.polling) {
        pollSnapshot();
      } else {
        scheduleSnapshot(120);
      }
    });
  }

  function bindStorageSync() {
    // 多标签页显示偏好同步
    window.addEventListener('storage', function (e) {
      if (!e || !e.key) return;
      if (e.key === 'maibo-theme') {
        if (e.newValue === 'dark' || e.newValue === 'light') setTheme(e.newValue, false);
      } else if (e.key === 'maibo-storage-mode') {
        setStorageMode(e.newValue === 'simple' ? 'simple' : 'pro', false);
      } else if (e.key === 'maibo-alert-range') {
        var d = Number(e.newValue);
        if (ALERT_RANGES.indexOf(d) !== -1 && d !== state.alertRange) {
          state.alertRange = d;
          syncAlertRangeControls(true);
          state.alertsAt = 0;
          state.alertPage = 1;
          alertsToken++;
          state.alertsLoading = false;
          renderAlertRecords();
          loadAlerts({ page: 1, limit: state.alertPageSize });
        }
      } else if (e.key === 'maibo-alert-page-size') {
        var sz = alertPageSizeValue(e.newValue);
        if (sz !== state.alertPageSize) {
          state.alertPageSize = sz;
          state.alertPage = 1;
          loadAlerts({ page: 1, limit: sz });
        }
      } else if (e.key === SENS_VIS_KEY) {
        state.sensVis = null;
        rerenderSensors();
      }
    });
  }

  function bindPopState() {
    // 浏览器前进 / 后退同步页面
    window.addEventListener('popstate', function () {
      showPage(pageFromUrl(), { silent: true });
    });
  }


  function stackHover(key) {
    var bar = byId('stackbar');
    if (!bar) return;
    bar.classList.toggle('hovering', !!key);
    $$('.segbar', bar).forEach(function (s) { s.classList.toggle('hot', s.dataset.key === key); });
    $$('#stackLegend .lg').forEach(function (l) { l.classList.toggle('hot', l.dataset.key === key); });
  }

