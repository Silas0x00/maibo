  // ---------- 初始化交互 ----------

  function initPlatformHints() {
    var platform = (navigator.platform || '') + ' ' + (navigator.userAgent || '');
    var mac = /Mac|iPhone|iPad|iPod/i.test(platform);
    var keyTxt = mac ? '⌘K' : 'Ctrl K';
    var kbd = byId('searchKbd');
    if (kbd) kbd.textContent = keyTxt;
    var btn = byId('openPalette');
    if (btn) {
      btn.setAttribute('data-tip', '搜索页面、磁盘、容器、服务或操作（' + keyTxt + '）');
      btn.setAttribute('aria-label', '打开搜索（' + keyTxt + '）');
    }
  }

  function initStaticInteractions() {
    initInfoPopover();
    bindAnswerControls();
    bindLenses();
    bindModeControls();
    bindShare();
    bindHealthAndIssues();
    bindMoreSheet();
    finalizeLenses();
    bindOverviewHints();
    bindAlertTrendHover();
    bindHeatmap();
    bindHeatScroll();
    bindPickPops();
    bindAlertFiltersAndExport();
    bindNotificationCenter();
    bindBrandHome();
    bindStaticDelegation();
    bindMobileTabs();
    bindPalette();
    bindGlobalKeys();
    bindDrawer();
    bindSettingsEntry();
    bindSettingsControls();
    bindSettingsRules();
    bindAlertModal();
    bindDialog();
    bindFirstRun();
    bindTour();
    bindVisibility();
    bindStorageSync();
    bindPopState();
  }

  function bindAnswerControls() {
    var ansReasonsBtn = byId('answerReasonsBtn');
    if (ansReasonsBtn) ansReasonsBtn.addEventListener('click', function () {
      state.answerOpen = !state.answerOpen;
      ansReasonsBtn.setAttribute('aria-expanded', state.answerOpen ? 'true' : 'false');
      var box = byId('answerReasons');
      // 面板折叠时 renderAnswer 只隐藏不写入依据 HTML；首次点开时按当前快照立即补渲染，
      // 不等到下一轮刷新（loading 快照没有 judgment，此时保持空态等快照到达）
      if (box && state.answerOpen && state.snapshot && state.snapshot.judgment) {
        renderAnswer(snapCtx(state.snapshot));
        box = byId('answerReasons');
      }
      if (box) box.hidden = !(state.answerOpen && box.innerHTML);
    });
    var ovStatBtn = byId('ovStatBtn');
    if (ovStatBtn) ovStatBtn.addEventListener('click', openConclModal);
    var conclClose = byId('conclClose');
    if (conclClose) conclClose.addEventListener('click', closeConclModal);
    var conclScrim = byId('conclScrim');
    if (conclScrim) conclScrim.addEventListener('click', closeConclModal);
    var undoBtn = byId('undoBtn');
    if (undoBtn) undoBtn.addEventListener('click', runUndo);
  }

  function bindLenses() {
    navLens = initLens(byId('mainNav'), function (btn) { showPage(btn.dataset.page); });
    rangeLens = initLens(byId('rangeSeg'), function (btn) { selectRange(btn.dataset.range); });
    trendTabsLens = initLens(byId('trendTabs'), function (btn) { applyOvTrend(btn.dataset.ovtrend); });
    trendRangeLens = initLens(byId('ovRangeSeg'), function (btn) { selectRange(btn.dataset.range); });
    alertRangeLens = initLens(byId('alertRangeSeg'), function (btn) { setAlertRange(Number(btn.dataset.arange)); });
    // 类别筛选与时间范围共用同一套分段胶囊（同一指示块与同一时长）
    alertCatLens = initLens(byId('alertFilterCats'), function (btn) { setAlertFilter({ cat: btn.dataset.afCat || '' }); });
    boxLens = initLens(byId('boxTabs'), function (btn) { switchBoxTab(btn.dataset.box); });
    baselineLens = initLens(byId('baselineTabs'), function (btn) { setBaselineTab(btn.dataset.baseline); });
    baselinePeriodLens = initLens(byId('baselinePeriods'), function (btn) { setReplayPeriod(btn.dataset.replayPeriod); });
    baselineMetricLens = initLens(byId('baselineMetrics'), function (btn) { setBaselineMetric(btn.dataset.baselineMetric); });
    initBaselineTips();
    procSortLens = initLens(byId('procSortSeg'), function (btn) { setProcSort(btn.dataset.procSort); });
    memProcSortLens = initLens(byId('memProcSortSeg'), function (btn) { setProcSort(btn.dataset.procSort); });
    var storageModeSeg = byId('storageModeSeg');
    if (storageModeSeg) {
      var sml = initLens(storageModeSeg, function (btn) { setStorageMode(btn.dataset.smode); });
      if (sml) storageModeLenses.storageModeSeg = sml;
    }
  }

  function bindModeControls() {
    // 外观主题：与顶栏月亮 / 太阳按钮共用同一写入入口，所有登录用户可切换
    var themeSeg = byId('setTheme');
    if (themeSeg) {
      themeSeg.addEventListener('click', function (e) {
        var btn = e.target && e.target.closest ? e.target.closest('.rseg-btn') : null;
        if (!btn || !themeSeg.contains(btn) || btn.disabled) return;
        var next = btn.dataset.themeOpt === 'dark' ? 'dark' : 'light';
        if (next === currentTheme() && !themeUrlOverride) return;
        putThemeSetting(next, { flash: true }).catch(function (err) {
          showFlash((err && err.message) || '保存失败');
        });
      });
    }

    var settingsModeSeg = byId('setStorageMode');
    if (settingsModeSeg) {
      settingsModeSeg.addEventListener('click', function (e) {
        var btn = e.target && e.target.closest ? e.target.closest('.rseg-btn') : null;
        if (!btn || !settingsModeSeg.contains(btn)) return;
        setStorageMode(btn.dataset.smode);
      });
    }

    // 提醒模式：安静（默认）/ 标准（统一分段控件，不再使用滑动镜头）
    var profileGroup = byId('setProfile');
    if (profileGroup) {
      profileGroup.addEventListener('click', function (e) {
        var btn = e.target && e.target.closest ? e.target.closest('.rseg-btn') : null;
        if (!btn || !profileGroup.contains(btn) || btn.disabled) return;
        var p = btn.dataset.profile === 'standard' ? 'standard' : 'quiet';
        if (state.admin === false) {
          showFlash('需要管理员权限才能修改设置');
          renderSettingsState();
          return;
        }
        if ((currentSettings().alert_profile || 'quiet') === p) return;
        putSettings({ alert_profile: p }).then(function () {
          showFlash(p === 'quiet' ? '已切换到安静模式：磁盘写入与网络流量默认仅记录' : '已切换到标准模式：所有规则默认主动提醒');
          loadRulesMeta();
        }).catch(function (err) {
          showFlash((err && err.message) || '保存失败');
        });
      });
    }
  }

  function bindShare() {
    // 截图与分享：统一入口 + 状态图 / 页面截图页签 + 隐藏敏感信息开关
    shareEl = byId('shareModal');
    shareLens = initLens(byId('shareTabs'), function (btn) { setShareTab(btn.dataset.share); });
    var shareBtn = byId('shareBtn');
    if (shareBtn) shareBtn.addEventListener('click', openShare);
    var shareCloseEl = byId('shareClose');
    if (shareCloseEl) shareCloseEl.addEventListener('click', closeShare);
    var shareScrimEl = byId('shareScrim');
    if (shareScrimEl) shareScrimEl.addEventListener('click', closeShare);
    var shareHideEl = byId('shareHide');
    if (shareHideEl) shareHideEl.addEventListener('click', toggleShareHide);
    var shareDownloadEl = byId('shareDownload');
    if (shareDownloadEl) shareDownloadEl.addEventListener('click', function () {
      getShareBlob(function (blob, filename) {
        if (!blob) return;
        downloadBlob(blob, filename);
        doneMark(shareDownloadEl, '已开始下载');
      });
    });
    var shareCopyImgEl = byId('shareCopyImg');
    if (shareCopyImgEl) shareCopyImgEl.addEventListener('click', function () {
      if (!navigator.clipboard || !window.ClipboardItem) {
        showFlash('当前浏览器不支持复制图片，可下载 PNG 或复制摘要');
        return;
      }
      getShareBlob(function (blob) {
        if (!blob) return;
        var item = new window.ClipboardItem({ 'image/png': blob });
        navigator.clipboard.write([item]).then(function () {
          doneMark(shareCopyImgEl, '已复制图片');
        }).catch(function () {
          showFlash('宿主页面不允许写入剪贴板，请改用下载 PNG 或复制摘要');
        });
      });
    });
    var shareCopySummaryEl = byId('shareCopySummary');
    if (shareCopySummaryEl) shareCopySummaryEl.addEventListener('click', function () {
      copySummaryWith(shareCopySummaryEl);
    });
  }

  function bindHealthAndIssues() {
    // 一键体检弹层（0.4.0）
    healthEl = byId('healthModal');
    var healthBtnEl = byId('healthBtn');
    if (healthBtnEl) healthBtnEl.addEventListener('click', openHealthCheck);
    var healthCloseEl = byId('healthClose');
    if (healthCloseEl) healthCloseEl.addEventListener('click', closeHealthCheck);
    var healthScrimEl = byId('healthScrim');
    if (healthScrimEl) healthScrimEl.addEventListener('click', closeHealthCheck);
    var healthCopySummaryEl = byId('healthCopySummary');
    if (healthCopySummaryEl) healthCopySummaryEl.addEventListener('click', function () {
      var txt = (state.health && state.health.share_text) || '';
      if (!txt) { showFlash('体检摘要还没生成'); return; }
      copyText(txt).then(function () {
        doneMark(healthCopySummaryEl, '已复制摘要');
      }).catch(function () {
        showFlash('复制失败，请长按或手动选择文本');
      });
    });
    var copySummaryBtn = byId('copySummaryBtn');
    if (copySummaryBtn) copySummaryBtn.addEventListener('click', function () {
      copySummaryWith(copySummaryBtn);
    });
    var issuesLink = byId('issuesLink');
    if (issuesLink) issuesLink.addEventListener('click', function (e) {
      e.preventDefault();
      var href = issuesLink.href || issuesLink.getAttribute('href') || '';
      if (!href) return;
      var win = null;
      try { win = window.open(href, '_blank', 'noopener'); } catch (err) { win = null; }
      if (win) {
        try { win.opener = null; } catch (openerErr) {}
        return;
      }
      copyText(href).then(function () {
        showFlash('新窗口被拦截，已复制 Issues 链接');
      }).catch(function () {
        showFlash('新窗口被拦截，请手动访问：' + href);
      });
    });
  }

  function bindMoreSheet() {
    // 移动端「更多」页面网格
    moreEl = byId('moreSheet');
    var moreCloseEl = byId('moreClose');
    if (moreCloseEl) moreCloseEl.addEventListener('click', closeMoreSheet);
    var moreScrimEl = byId('moreScrim');
    if (moreScrimEl) moreScrimEl.addEventListener('click', closeMoreSheet);
    var moreGridEl = byId('moreGrid');
    if (moreGridEl) moreGridEl.addEventListener('click', function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      var pageBtn = t.closest('[data-more-page]');
      if (pageBtn) {
        var pid = pageBtn.dataset.morePage;
        closeMoreSheet();
        if (PAGES.indexOf(pid) !== -1) showPage(pid);
        return;
      }
      var actBtn = t.closest('[data-more-act]');
      if (actBtn) {
        var act = actBtn.dataset.moreAct;
        closeMoreSheet();
        if (act === 'settings') openSettings('general');
        else if (act === 'palette') { buildPalette(); openPalette(); }
        else if (act === 'health') openHealthCheck();
      }
    });
  }

  function finalizeLenses() {
    allLenses = [navLens, rangeLens, trendTabsLens, trendRangeLens, alertRangeLens, alertCatLens, boxLens, baselineLens, baselinePeriodLens, baselineMetricLens, procSortLens, memProcSortLens, storageModeLenses.storageModeSeg, shareLens].filter(Boolean);
    syncRangeControls(false);
    if (alertRangeLens) {
      var arActive = $('.seg.on', byId('alertRangeSeg'));
      if (arActive) alertRangeLens.set(arActive, false);
    }
    window.addEventListener('resize', function () {
      syncDrawerModal();
      allLenses.forEach(function (l) { if (l) l.refresh(); });
    });
  }

  function bindOverviewHints() {
    // 此刻圆环：悬停 / 聚焦时凸显对应分段，并标记图例对应行
    var nowGridEl = byId('nowGrid');
    if (nowGridEl) {
      nowGridEl.addEventListener('pointerover', function (e) {
        var el = e.target && e.target.closest ? e.target.closest('[data-seg]') : null;
        hotNowRing(el);
      });
      nowGridEl.addEventListener('pointerleave', function () { hotNowRing(null); });
      nowGridEl.addEventListener('focusin', function (e) {
        var el = e.target && e.target.closest ? e.target.closest('[data-seg]') : null;
        hotNowRing(el);
      });
      nowGridEl.addEventListener('focusout', function () { hotNowRing(null); });
    }

    // 数值范围提示（存储条随快照重绘，事件委托到容器）
    [byId('stackbar'), byId('stackLegend')].forEach(function (host) {
      if (!host) return;
      host.addEventListener('pointerover', function (e) {
        var el = e.target && e.target.closest ? e.target.closest('[data-key]') : null;
        stackHover(el ? el.dataset.key : null);
      });
      host.addEventListener('pointerleave', function () { stackHover(null); });
    });
  }

  function bindAlertTrendHover() {
    // 每日分布柱悬停提示
    alertTrendTipEl = byId('alertTrendTip');
    var trendBarsEl = byId('alertTrendBars');
    if (trendBarsEl) {
      var trendBarOf = function (target) {
        return target && target.closest ? target.closest('.al-tbar[data-date]') : null;
      };
      var setTrendHot = function (bar) {
        trendBarsEl.classList.toggle('hovering', !!bar);
        $$('.al-tbar', trendBarsEl).forEach(function (b) { b.classList.toggle('hot', b === bar); });
      };
      trendBarsEl.addEventListener('pointerover', function (e) {
        var bar = trendBarOf(e.target);
        if (!bar) return;
        setTrendHot(bar);
        showAlertTrendTip(bar, e);
      });
      trendBarsEl.addEventListener('pointermove', function (e) {
        if (alertTrendTipEl && alertTrendTipEl.classList.contains('on')) positionAlertTrendTip(e);
      });
      trendBarsEl.addEventListener('pointerout', function (e) {
        var bar = trendBarOf(e.target);
        if (!bar) return;
        var to = trendBarOf(e.relatedTarget);
        if (!to) { setTrendHot(null); hideAlertTrendTip(); }
      });
      trendBarsEl.addEventListener('pointerleave', function () {
        setTrendHot(null);
        hideAlertTrendTip();
      });
      trendBarsEl.addEventListener('pointerdown', function (e) {
        var bar = trendBarOf(e.target);
        if (!bar) return;
        setTrendHot(bar);
        showAlertTrendTip(bar, e);
      });
    }
  }

  function bindHeatmap() {
    // 热力图悬停提示
    heatTipEl = byId('heatTip');
    var heatGrid = byId('heatGrid');
    if (heatGrid) {
      var toggleHeatPin = function (cell) {
        if (!cell) return;
        if (heatPinned === cell) {
          heatPinned = null;
          heatFxSetLocked(false);
          heatFxTarget(cell);
          hideHeatTip(true);
          return;
        }
        heatPinned = cell;
        heatFxTarget(cell);
        heatFxSetLocked(true);
        showHeatTip(cell, null);
      };
      heatGrid.addEventListener('pointerenter', function () {
        if (heatFx) heatFx.pointerIn = true;
      });
      heatGrid.addEventListener('pointerover', function (e) {
        var cell = heatCellOf(e.target);
        if (!cell) return;
        if (heatPinned) return;
        heatFxTarget(cell);
        showHeatTip(cell, e);
      });
      heatGrid.addEventListener('pointerdown', function (e) {
        var cell = heatCellOf(e.target);
        if (!cell) return;
        heatFxTarget(cell);
        heatFxPulse();
      });
      heatGrid.addEventListener('pointermove', function (e) {
        if (!heatPinned && heatTipEl && heatTipEl.classList.contains('on')) positionHeatTip(e);
      });
      heatGrid.addEventListener('pointerout', function (e) {
        if (heatPinned) return;
        var cell = heatCellOf(e.target);
        if (!cell) return;
        var to = heatCellOf(e.relatedTarget);
        if (!to) hideHeatTip(false);
      });
      heatGrid.addEventListener('pointerleave', function () {
        if (heatFx) heatFx.pointerIn = false;
        hideHeatTip(false);
        heatFxRelease();
      });
      heatGrid.addEventListener('focusin', function (e) {
        var cell = heatCellOf(e.target);
        if (cell) {
          if (heatPinned && heatPinned !== cell) {
            heatPinned = null;
            heatFxSetLocked(false);
          }
          var cells = heatCells();
          var ci = cells.indexOf(cell);
          if (ci >= 0) cells.forEach(function (c, i) { c.tabIndex = i === ci ? 0 : -1; });
          heatFxTarget(cell);
          showHeatTip(cell, null);
        }
      });
      heatGrid.addEventListener('focusout', function (e) {
        var cell = heatCellOf(e.target);
        if (!cell) return;
        var to = heatCellOf(e.relatedTarget);
        if (!to) {
          heatPinned = null;
          heatFxSetLocked(false);
          hideHeatTip(true);
          setTimeout(heatFxRelease, 0);
        }
      });
      heatGrid.addEventListener('click', function (e) {
        var cell = heatCellOf(e.target);
        if (!cell) return;
        e.preventDefault();
        var cnt = Number(cell.dataset.count) || 0;
        heatFxTarget(cell);
        heatFxPulse();
        // 有告警的一天：直接列出当天记录；没有告警的一天：固定日期提示
        if (cnt > 0) {
          heatPinned = null;
          heatFxSetLocked(false);
          hideHeatTip(true);
          openHeatDay(cell.dataset.date, cnt);
          return;
        }
        toggleHeatPin(cell);
      });
      heatGrid.addEventListener('keydown', function (e) {
        var cell = heatCellOf(e.target);
        if (!cell) return;
        handleHeatmapKey(e, cell, toggleHeatPin);
      });
      document.addEventListener('click', function (e) {
        if (!heatPinned) return;
        if (heatCellOf(e.target)) return;
        heatPinned = null;
        heatFxSetLocked(false);
        hideHeatTip(true);
        heatFxRelease();
      });
    }
  }

  function heatCellOf(target) {
    return target && target.closest ? target.closest('.gh-cell[data-date]') : null;
  }

  function heatCells() {
    var grid = byId('heatGrid');
    if (!grid) return [];
    var list = Array.prototype.slice.call(grid.querySelectorAll('.gh-cell[data-date]'));
    // DOM 按行语义排列，方向键逻辑仍按日期顺序索引
    list.sort(function (a, b) { return Number(a.dataset.idx) - Number(b.dataset.idx); });
    return list;
  }

  function moveHeatFocus(cells, idx) {
    if (idx < 0 || idx >= cells.length) return;
    cells.forEach(function (c, i) { c.tabIndex = i === idx ? 0 : -1; });
    cells[idx].focus();
  }

  // 焦点环是否仍有理由停留：固定提示 / 指针在网格内 / 键盘焦点可见
  function heatRingHeld() {
    if (heatPinned) return true;
    if (heatFx && heatFx.pointerIn) return true;
    var ae = document.activeElement;
    var grid = byId('heatGrid');
    if (ae && grid && grid.contains(ae)) {
      try { return ae.matches(':focus-visible'); } catch (err) { return true; }
    }
    return false;
  }

  function heatFxRelease() {
    if (heatRingHeld()) return;
    heatFxHide();
  }

  function handleHeatmapKey(e, cell, toggleHeatPin) {
    var cells = heatCells();
    var idx = cells.indexOf(cell);
    if (idx < 0) return;
    var next = -1;
    if (e.key === 'ArrowRight') next = idx + 7;
    else if (e.key === 'ArrowLeft') next = idx - 7;
    else if (e.key === 'ArrowDown') next = idx + 1;
    else if (e.key === 'ArrowUp') next = idx - 1;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = cells.length - 1;
    else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      var keyCnt = Number(cell.dataset.count) || 0;
      heatFxTarget(cell);
      heatFxPulse();
      if (keyCnt > 0) {
        heatPinned = null;
        heatFxSetLocked(false);
        hideHeatTip(true);
        openHeatDay(cell.dataset.date, keyCnt);
      } else {
        toggleHeatPin(cell);
      }
      return;
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      var wasLocked = !!heatPinned;
      heatPinned = null;
      heatFxSetLocked(false);
      hideHeatTip(true);
      if (wasLocked) heatFxTarget(cell);
      heatFxRelease();
      return;
    }
    if (next >= 0) {
      e.preventDefault();
      moveHeatFocus(cells, next);
    }
  }

  function bindHeatScroll() {
    var heatScroll = byId('heatScroll');
    if (heatScroll) heatScroll.addEventListener('scroll', function () {
      if (heatPinned && heatPinned.isConnected) {
        showHeatTip(heatPinned, null);
        return;
      }
      heatPinned = null;
      heatFxSetLocked(false);
      hideHeatTip(true);
    });
  }

  function bindPickPops() {
    // 自绘选择器：日历年份 / 记录年份 / 记录月份（浮层卡 + 键盘 ↑↓/Enter/Esc + 焦点归还）
    var heatYearBtn = byId('heatYearBtn');
    if (heatYearBtn) {
      heatYearBtn.addEventListener('click', function () {
        openPickPop(heatYearBtn, heatYearPopHtml, function (val) {
          selectHeatYear(Number(val));
        });
      });
    }
    var alertYearBtn = byId('alertYearBtn');
    if (alertYearBtn) {
      alertYearBtn.addEventListener('click', function () {
        openPickPop(alertYearBtn, recordYearPopHtml, function (val) {
          setAlertFilter({ year: val || '' });
        });
      });
    }
    var alertMonthBtn = byId('alertMonthBtn');
    if (alertMonthBtn) {
      alertMonthBtn.addEventListener('click', function () {
        openPickPop(alertMonthBtn, recordMonthPopHtml, function (val) {
          if (!val) { setAlertFilter({ month: '' }); return; }
          var f = state.alertFilter || {};
          var year = String(f.year || state.heatmapYear || new Date().getFullYear());
          setAlertFilter({ year: year, month: year + '-' + pad2(Number(val)) });
        });
      });
    }
    // 点击浮层外部收起
    document.addEventListener('click', function (e) {
      if (!pickPop) return;
      var t = e.target;
      if (!t || !t.closest) return;
      if (pickTrigger && pickTrigger.contains(t)) return;
      if (t.closest('.pick-pop')) return;
      closePickPop(false);
    }, true);
    // 页面滚动 / 窗口缩放时浮层跟随触发器
    window.addEventListener('scroll', function () {
      if (pickPop) positionPickPop(pickTrigger, pickPop);
    }, true);
    window.addEventListener('resize', function () {
      if (pickPop) positionPickPop(pickTrigger, pickPop);
    });
    document.addEventListener('keydown', function (e) {
      if (!pickPop) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        closePickPop(true);
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        closePickPop(true);
        return;
      }
      if (!pickPop.contains(document.activeElement)) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (!pickItems.length) return;
        pickIndex = (pickIndex + (e.key === 'ArrowDown' ? 1 : -1) + pickItems.length) % pickItems.length;
        pickItems.forEach(function (el, i) { el.classList.toggle('is-kbd', i === pickIndex); });
        if (pickItems[pickIndex].focus) pickItems[pickIndex].focus();
        return;
      }
      if (e.key === 'Enter' || e.key === ' ') {
        var cur = pickItems[pickIndex];
        if (cur) { e.preventDefault(); cur.click(); }
      }
    });
  }

  function bindAlertFiltersAndExport() {
    // 告警记录筛选：类别芯片 + 年月 + 清除
    var afGroup = byId('alertFilters');
    if (afGroup) {
      afGroup.addEventListener('click', function (e) {
        var chip = e.target && e.target.closest ? e.target.closest('[data-af-cat]') : null;
        if (chip) {
          e.preventDefault();
          setAlertFilter({ cat: chip.dataset.afCat || '' });
          return;
        }
        var clear = e.target && e.target.closest ? e.target.closest('#alertFilterClear') : null;
        if (clear) {
          e.preventDefault();
          clearAlertFilter();
        }
      });
    }
    var alertOnlyBtn = byId('alertOnlyCall');
    if (alertOnlyBtn) alertOnlyBtn.addEventListener('click', function () {
      state.alertOnlyCall = !state.alertOnlyCall;
      alertOnlyBtn.setAttribute('aria-pressed', state.alertOnlyCall ? 'true' : 'false');
      alertOnlyBtn.classList.toggle('on', state.alertOnlyCall);
      state.alertPage = 1;
      state.alertsAt = 0;
      alertsToken++;
      state.alertsLoading = false;
      renderAlertFilters();
      renderAlertRecords();
      loadAlerts({ page: 1, limit: state.alertPageSize });
    });
    var alertExportBtn = byId('alertExportBtn');
    if (alertExportBtn) alertExportBtn.addEventListener('click', function () {
      if (alertExportBtn.disabled) return;
      var url = 'api/alerts/export?days=' + encodeURIComponent(state.alertRange);
      var f = state.alertFilter || { cat: '', year: '', month: '' };
      if (f.month) url += '&month=' + encodeURIComponent(f.month);
      else if (f.year) url += '&year=' + encodeURIComponent(f.year);
      var fRules = alertFilterRules(f.cat);
      if (fRules.length) url += '&rule=' + encodeURIComponent(fRules.join(','));
      if (state.alertOnlyCall) url += '&call=1';
      alertExportBtn.disabled = true;
      fetchCsv(url).then(function (res) {
        alertExportBtn.disabled = false;
        downloadBlob(res.blob, res.filename);
        doneMark(alertExportBtn, '已导出');
        showFlash(res.truncated ? ('已导出前 ' + res.rows + ' 条（达到上限）')
          : ('已导出 ' + res.rows + ' 条告警记录（含范围、条数与时区）'));
      }).catch(function (err) {
        alertExportBtn.disabled = false;
        if (err && err.status === 403) state.admin = false;
        showFlash((err && err.message) || '导出失败');
      });
    });
    // 设置 → 数据：导出历史聚合（先选粒度，再点导出 CSV）
    var grainSeg = byId('exportGrain');
    var exportHistoryBtn = byId('exportHistoryBtn');
    var exportGrain = 'hour';
    if (grainSeg) {
      var grainOn = $('.rseg-btn.on', grainSeg);
      if (grainOn && grainOn.dataset.exportGrain) exportGrain = grainOn.dataset.exportGrain;
      grainSeg.addEventListener('click', function (e) {
        var btn = e.target && e.target.closest ? e.target.closest('.rseg-btn') : null;
        if (!btn || !grainSeg.contains(btn) || btn.disabled) return;
        var g = btn.dataset.exportGrain;
        if (g !== 'minute' && g !== 'hour' && g !== 'day') return;
        exportGrain = g;
        $$('.rseg-btn', grainSeg).forEach(function (b) {
          var on = b === btn;
          if (b.classList.contains('on') !== on) b.classList.toggle('on', on);
          b.setAttribute('aria-checked', on ? 'true' : 'false');
        });
      });
    }
    if (exportHistoryBtn) {
      exportHistoryBtn.addEventListener('click', function () {
        if (exportHistoryBtn.disabled) return;
        var g = exportGrain;
        var gLabel = g === 'minute' ? '分钟聚合' : (g === 'day' ? '日聚合' : '小时聚合');
        exportHistoryBtn.disabled = true;
        fetchCsv('api/history/export?granularity=' + encodeURIComponent(g)).then(function (res) {
          exportHistoryBtn.disabled = false;
          downloadBlob(res.blob, res.filename);
          doneMark(exportHistoryBtn, '已导出');
          showFlash(res.truncated ? ('已导出前 ' + res.rows + ' 行（达到上限）')
            : ('已导出 ' + res.rows + ' 行' + gLabel));
        }).catch(function (err) {
          exportHistoryBtn.disabled = false;
          showFlash((err && err.message) || '导出失败');
        });
      });
    }
  }

  function bindNotificationCenter() {
    // 通知中心
    notifEl = byId('notifPanel');
    var notifScrim = byId('notifScrim');
    var notifClose = byId('notifClose');
    var notifReadAll = byId('notifReadAll');
    var notifMore = byId('notifMore');
    var notifAll = byId('notifAll');
    if (notifScrim) notifScrim.addEventListener('click', closeNotifPanel);
    if (notifClose) notifClose.addEventListener('click', closeNotifPanel);
    if (notifReadAll) notifReadAll.addEventListener('click', function () { markNotificationsRead(null, true); });
    if (notifMore) notifMore.addEventListener('click', function () { loadNotifications(false); });
    if (notifAll) notifAll.addEventListener('click', function () { closeNotifPanel(); showPage('alerts'); });
    var bell = byId('bellBtn');
    if (bell) bell.addEventListener('click', function () {
      if (state.notifOpen) closeNotifPanel();
      else openNotifPanel();
    });
    updateBellUnread(state.unreadCount);
  }

  function bindBrandHome() {
    // 品牌回到概览
    var brand = byId('brandHome');
    if (brand) brand.addEventListener('click', function (e) { e.preventDefault(); showPage('overview'); });
  }

