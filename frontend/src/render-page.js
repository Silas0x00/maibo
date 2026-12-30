  // ---------- 整体渲染 ----------

  function renderPage(ctx, page) {
    switch (page) {
      case 'cpu': renderCpu(ctx); break;
      case 'memory': renderMemory(ctx); break;
      case 'storage': renderStorage(ctx); break;
      case 'network': renderNetwork(ctx); break;
      case 'gpu': renderAccel('gpu', ctx); break;
      case 'npu': renderAccel('npu', ctx); break;
      case 'sensors': renderSensors(ctx); break;
      case 'containers': renderContainers(ctx); break;
      case 'alerts': renderAlertsPage(); break;
      case 'overview':
      default:
        renderOverview(ctx);
        renderNow(ctx);
        renderOvTrend(ctx);
        renderBaseline();
        ensureBaselineData(false);
        break;
    }
  }

  function renderSnapshot(snap) {
    var ctx = snapCtx(snap);
    var page = state.currentPage || 'overview';
    renderChrome(ctx);
    // 只重绘当前可见页面，隐藏页切过去时再渲染（见 showPage），避免每次轮询写满全部页面 DOM
    renderPage(ctx, page);
    renderCaps(ctx);
    renderAbout(ctx);
    renderSettingsState();
    syncRangeVisibility(page);

    var hk = ((ctx.host.mem_total || 0) + '|' + (ctx.host.threads || 0));
    if (hk !== state.heroKey) {
      state.heroKey = hk;
      drawHeroCharts();
    }
    if (state.tourOpen) scheduleTourGeometry();
    else maybeShowFirstRun();
  }

