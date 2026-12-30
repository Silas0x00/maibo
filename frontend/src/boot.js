  // ---------- 启动 ----------

  function init() {
    state.hidden = !!document.hidden;
    try { state.onboardingSeen = localStorage.getItem(ONBOARD_KEY) === '1'; } catch (e) { state.onboardingSeen = false; }
    state.ovLastView = readLastView();
    markAnswerViewed(Date.now());
    initAlertRange();
    syncAlertRangeControls(true);
    initPlatformHints();
    initStaticInteractions();
    initStorageMode();
    initMicroCharts();
    initHeroCharts();
    initSensorInteractions();
    initDriveInteractions();
    renderRules(FALLBACK_RULES);
    renderSettingsState();

    var initialPage = pageFromUrl();
    showPage(initialPage, { replace: true });
    // 顶栏按主区宽度折叠：抽屉开合会改变主列宽度，用 ResizeObserver 跟随
    syncMainWidth();
    var scrollEl = byId('appScroll');
    if (scrollEl && window.ResizeObserver) {
      // 主列宽度变化（窗口缩放、抽屉开合）由 ResizeObserver 兜住
      new ResizeObserver(syncMainWidth).observe(scrollEl);
    }
    // 窗口缩放：主列宽度之外的变化（浏览器缩放级别、滚动条出现）同样要重算指示块位置
    var resizePending = false;
    window.addEventListener('resize', function () {
      if (resizePending) return;
      resizePending = true;
      requestAnimationFrame(function () {
        resizePending = false;
        syncMainWidth();
      });
    });
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        refreshAllLenses();
      });
    });

    loadHistory(state.historyRange);
    loadSettingsMeta();
    loadRulesMeta();
    maybeLoadAlerts(true);
    pollSnapshot();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
