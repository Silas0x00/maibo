  // ---------- 柱 / 圆点的跟随气泡（悬停、键盘聚焦与触屏点按都能看） ----------

  var basTipActive = null;

  function basTipHide() {
    if (basTipActive && basTipActive.classList) basTipActive.classList.remove('is-on');
    basTipActive = null;
    $$('#baselineBody .bas-tip.on').forEach(function (t) {
      t.classList.remove('on');
      t.style.left = '';
      t.style.top = '';
    });
  }

  function basTipShow(el) {
    var body = byId('baselineBody');
    if (!body || !el || !body.contains(el)) return;
    var wrap = el.closest('.bas-hourswrap, .bas-weekwrap');
    if (!wrap) return;
    var tip = wrap.querySelector('.bas-tip');
    var text = el.getAttribute('data-bas-tip') || '';
    if (!tip || !text) return;
    if (basTipActive && basTipActive !== el) basTipActive.classList.remove('is-on');
    basTipActive = el;
    el.classList.add('is-on');
    tip.textContent = text;
    tip.classList.add('on');
    var wr = wrap.getBoundingClientRect();
    var er = el.getBoundingClientRect();
    var cx = er.left + er.width / 2 - wr.left;
    var anchorY = er.top - wr.top + er.height / 2;
    var yPct = el.getAttribute('data-bas-y');
    if (yPct != null && yPct !== '') {
      anchorY = er.top - wr.top + er.height *
        (1 - Math.max(0, Math.min(100, Number(yPct))) / 100);
    }
    var tw = tip.offsetWidth || 180;
    var th = tip.offsetHeight || 30;
    var pad = 6;
    var maxLeft = Math.max(pad, wr.width - tw - pad);
    var left = Math.max(pad, Math.min(maxLeft, cx - tw / 2));
    var top = Math.max(0, anchorY - th - 8);
    tip.style.left = left.toFixed(1) + 'px';
    tip.style.top = top.toFixed(1) + 'px';
  }

  function initBaselineTips() {
    var body = byId('baselineBody');
    if (!body) return;
    body.addEventListener('pointerover', function (e) {
      if (e.pointerType === 'touch') return;
      var el = e.target && e.target.closest ? e.target.closest('[data-bas-tip]') : null;
      if (el && body.contains(el)) basTipShow(el);
    });
    body.addEventListener('pointerout', function (e) {
      if (e.pointerType === 'touch') return;
      var el = e.target && e.target.closest ? e.target.closest('[data-bas-tip]') : null;
      if (el && !(e.relatedTarget && el.contains(e.relatedTarget))) basTipHide();
    });
    body.addEventListener('focusin', function (e) {
      var el = e.target && e.target.closest ? e.target.closest('[data-bas-tip]') : null;
      if (el && body.contains(el)) basTipShow(el);
    });
    body.addEventListener('focusout', function (e) {
      var el = e.target && e.target.closest ? e.target.closest('[data-bas-tip]') : null;
      if (el) basTipHide();
    });
    body.addEventListener('click', function (e) {
      var el = e.target && e.target.closest ? e.target.closest('[data-bas-tip]') : null;
      if (!el || !body.contains(el)) return;
      if (basTipActive === el && el.classList.contains('is-on')) {
        // 桌面悬停时已经显示，点按不收起；触屏再次点按收起
        if (!window.matchMedia || !window.matchMedia('(hover: hover)').matches) basTipHide();
      } else {
        basTipShow(el);
      }
    });
    document.addEventListener('pointerdown', function (e) {
      if (!basTipActive) return;
      if (e.target && e.target.closest && e.target.closest('[data-bas-tip]')) return;
      basTipHide();
    });
  }

  function renderBaseline() {
    var body = byId('baselineBody');
    if (!body) return;
    syncBaselineControls();
    var sub = byId('baselineSub');
    if (sub) setTextEl(sub, baselineStateTitle());
    // 数据 / 视图未变时不重算整块 HTML（轮询每 2 秒都会走到这里）
    var sig = [state.baselineTab, state.baselineMetric || '', state.replayShowAll ? '1' : '0',
      state.replayPeriod || '', state.replay ? state.replayAt : '-',
      state.profile ? state.profileAt : '-', state.replayError || '', state.profileError || ''].join('|');
    if (body._basSig === sig) return;
    body._basSig = sig;
    var html = state.baselineTab === 'profile' ? baselineProfileHtml() : baselineReplayHtml();
    if (body._html !== html) {
      basTipHide();
      body._html = html;
      body.innerHTML = html;
    }
  }

  // 时间轴上的事件标记 → 定位到下面对应的事件行
  function focusBaselineEvent(idx) {
    var body = byId('baselineBody');
    if (!body || idx == null) return;
    var row = body.querySelector('[data-baseline-evrow="' + idx + '"]');
    // 目标事件不在默认的最近 5 条里：先展开全部事件列表再定位
    if (!row && state.replay && (state.replay.events || [])[Number(idx)] && !state.replayShowAll) {
      state.replayShowAll = true;
      renderBaseline();
      body = byId('baselineBody');
      row = body ? body.querySelector('[data-baseline-evrow="' + idx + '"]') : null;
    }
    if (!row) return;
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (row.scrollIntoView) {
      row.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
    }
    $$('#baselineBody .bas-ev.is-flash').forEach(function (el) { el.classList.remove('is-flash'); });
    row.classList.add('is-flash');
    setTimeout(function () { row.classList.remove('is-flash'); }, 1600);
  }

