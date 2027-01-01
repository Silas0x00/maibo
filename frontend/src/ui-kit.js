  // ---------- 轻量 DOM 写入守卫（轮询只写真的变了的节点） ----------

  function setTextEl(el, text) {
    if (!el) return false;
    var s = text == null ? '' : String(text);
    if (el.textContent === s) return false;
    el.textContent = s;
    return true;
  }
  function setAttrIf(el, name, val) {
    if (!el) return false;
    var v = val == null ? '' : String(val);
    if (el.getAttribute(name) === v) return false;
    el.setAttribute(name, v);
    return true;
  }
  function setClassIf(el, cls, on) {
    if (!el) return false;
    on = !!on;
    if (el.classList.contains(cls) === on) return false;
    el.classList.toggle(cls, on);
    return true;
  }
  function setHidden(el, hidden) {
    if (!el || el.hidden === !!hidden) return false;
    el.hidden = !!hidden;
    return true;
  }
  function setStyleIf(el, prop, val) {
    if (!el) return false;
    var cache = el._styleCache || (el._styleCache = {});
    if (cache[prop] === val) return false;
    cache[prop] = val;
    if (prop.charAt(0) === '-' && prop.charAt(1) === '-') el.style.setProperty(prop, val);
    else el.style[prop] = val;
    return true;
  }
  function setHTMLCachedEl(el, html) {
    if (!el || el._html === html) return false;
    el.innerHTML = html;
    el._html = html;
    return true;
  }

  // ---------- API ----------

  var API_BASE = (function () {
    var b = document.querySelector('base');
    return b && b.href ? b.href : location.href;
  })();

  function apiUrl(path) {
    try { return new URL(path, API_BASE).href; } catch (e) { return path; }
  }

  function api(path, opts) {
    opts = opts || {};
    var headers = opts.headers || {};
    headers['Accept'] = 'application/json';
    opts.headers = headers;
    opts.cache = 'no-store';
    if (opts.credentials === undefined) opts.credentials = 'same-origin';
    var timeoutMs = opts.timeout != null ? Number(opts.timeout) : 12000;
    var ctrl = null;
    var timer = 0;
    if (timeoutMs > 0 && typeof AbortController !== 'undefined') {
      ctrl = new AbortController();
      if (!opts.signal) opts.signal = ctrl.signal;
      timer = setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, timeoutMs);
    }
    function clearTimer() {
      if (timer) { clearTimeout(timer); timer = 0; }
    }
    function normApiError(err) {
      if (err && (err.name === 'AbortError' || err.code === 20)) {
        return new Error('请求超时，请检查与服务的连接');
      }
      return err;
    }
    return fetch(apiUrl(path), opts).then(function (res) {
      return res.text().then(function (text) {
        clearTimer();
        var data = null;
        try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
        if (!res.ok) {
          var msg = (data && data.error) ? data.error : ('请求失败（' + res.status + '）');
          var err = new Error(msg);
          err.status = res.status;
          err.data = data;
          throw err;
        }
        if (data === null) throw new Error('服务返回了无法解析的数据');
        return data;
      }, function (err) {
        clearTimer();
        throw normApiError(err);
      });
    }, function (err) {
      clearTimer();
      throw normApiError(err);
    });
  }

  // ---------- 主题 / 提示 / 分段控件 ----------

  var root = document.documentElement;
  var params = new URLSearchParams(location.search);
  var themeBtn = byId('themeBtn');
  var THEME_CACHE_KEY = 'maibo-theme';
  var THEME_SYNC_KEY = 'maibo-theme-synced';
  var themeSaveSeq = 0;
  var themeConfirmed = 'light';
  var themeSynced = false;
  var hadStoredTheme = false;
  var themeUrlOverride = false;

  function isThemeValue(v) {
    return v === 'light' || v === 'dark';
  }

  function currentTheme() {
    return root.dataset.theme === 'dark' ? 'dark' : 'light';
  }

  function markThemeSynced() {
    if (themeSynced) return;
    themeSynced = true;
    try { localStorage.setItem(THEME_SYNC_KEY, '1'); } catch (e) {}
  }

  function rememberThemeCache(theme) {
    try { localStorage.setItem(THEME_CACHE_KEY, theme); } catch (e) {}
  }

  function syncThemeControls() {
    var seg = byId('setTheme');
    if (!seg) return;
    var cur = currentTheme();
    $$('.rseg-btn', seg).forEach(function (b) {
      var on = (b.dataset.themeOpt || 'light') === cur;
      if (b.classList.contains('on') !== on) b.classList.toggle('on', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
  }

  function setTheme(theme, persist) {
    root.dataset.theme = theme === 'dark' ? 'dark' : 'light';
    var metaTheme = byId('themeColor');
    if (metaTheme) metaTheme.setAttribute('content', root.dataset.theme === 'dark' ? '#07080B' : '#EFEFF4');
    var label = root.dataset.theme === 'dark' ? '切换到浅色模式' : '切换到深色模式';
    if (themeBtn) {
      themeBtn.setAttribute('aria-label', label);
      themeBtn.setAttribute('data-tip', label);
    }
    if (persist !== false) {
      try { localStorage.setItem('maibo-theme', root.dataset.theme); } catch (e) {}
      try {
        var u = new URL(location.href);
        u.searchParams.set('theme', root.dataset.theme);
        history.replaceState(history.state, '', u.pathname + u.search + u.hash);
      } catch (e) {}
    }
    syncThemeControls();
  }

  function putThemeSetting(theme, opts) {
    opts = opts || {};
    var next = isThemeValue(theme) ? theme : 'light';
    if (!opts.force && next === currentTheme() && !themeUrlOverride) {
      syncThemeControls();
      return Promise.resolve(next);
    }
    var seq = ++themeSaveSeq;
    setTheme(next, true);
    themeUrlOverride = false;
    if (state) {
      if (state.settings) state.settings.theme = next;
      state.themeGuardUntil = Date.now() + 6000;
    }
    var req = api('api/settings/theme', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ theme: next })
    }).then(function (res) {
      var saved = isThemeValue(res && res.theme) ? res.theme : next;
      if (seq !== themeSaveSeq) return saved;
      themeConfirmed = saved;
      if (state) {
        if (state.settings) state.settings.theme = saved;
        state.themeGuardUntil = Date.now() + 6000;
      }
      if (saved !== currentTheme()) setTheme(saved, true);
      if (opts.flash) {
        showFlash(saved === 'dark' ? '已切换到深色模式' : '已切换到浅色模式');
      }
      return saved;
    }, function (err) {
      if (seq !== themeSaveSeq) return currentTheme();
      setTheme(themeConfirmed, true);
      if (state) {
        if (state.settings) state.settings.theme = themeConfirmed;
        state.themeGuardUntil = Date.now() + 6000;
      }
      throw err;
    });
    return req;
  }

  function adoptServerTheme(theme, opts) {
    opts = opts || {};
    if (!isThemeValue(theme)) return false;
    if (!opts.force && Date.now() < (state.themeGuardUntil || 0)) return false;
    var next = theme;
    if (themeUrlOverride) {
      if (next === currentTheme()) {
        themeUrlOverride = false;
        markThemeSynced();
        rememberThemeCache(next);
        syncThemeControls();
      } else if (!opts.force) {
        return false;
      } else {
        themeUrlOverride = false;
      }
    }
    if (!themeSynced && !opts.force && hadStoredTheme
        && currentTheme() === 'dark' && next === 'light') {
      // 旧版只把主题存在浏览器里：首次同步时若本地明确是深色，迁入应用设置
      putThemeSetting('dark', { force: true }).then(function () {
        markThemeSynced();
      }, function () {
        // 迁移失败保持本地深色，保护窗口结束后下次同步再试
      });
      return true;
    }
    themeConfirmed = next;
    if (state.settings) state.settings.theme = next;
    if (!themeSynced) markThemeSynced();
    if (next === currentTheme()) {
      rememberThemeCache(next);
      syncThemeControls();
      return false;
    }
    setTheme(next, true);
    return true;
  }

  function syncThemeFromStorage(theme) {
    if (!isThemeValue(theme)) return;
    themeConfirmed = theme;
    themeUrlOverride = false;
    if (state) {
      if (state.settings) state.settings.theme = theme;
      state.themeGuardUntil = Date.now() + 6000;
    }
    setTheme(theme, true);
  }

  (function initTheme() {
    var saved = null;
    try { saved = localStorage.getItem(THEME_CACHE_KEY); } catch (e) {}
    hadStoredTheme = isThemeValue(saved);
    try { themeSynced = localStorage.getItem(THEME_SYNC_KEY) === '1'; } catch (e) {}
    var urlTheme = params.get('theme');
    if (isThemeValue(urlTheme)) {
      // 应用切换会把 ?theme= 写进 URL；与首屏缓存一致时视为应用写入，不作为显式预览阻止服务端同步
      if (!(isThemeValue(saved) && saved === urlTheme)) themeUrlOverride = true;
      setTheme(urlTheme, false);
    } else {
      setTheme(saved === 'dark' ? 'dark' : 'light', false);
    }
    themeConfirmed = currentTheme();
    if (themeBtn) {
      themeBtn.addEventListener('click', function () {
        var next = root.dataset.theme === 'dark' ? 'light' : 'dark';
        putThemeSetting(next, { flash: true }).catch(function (err) {
          showFlash((err && err.message) || '保存失败');
        });
      });
    }
  })();

  function showFlash(msg) {
    var el = byId('flash');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    if (flashTimer) clearTimeout(flashTimer);
    flashTimer = setTimeout(function () { el.classList.remove('show'); }, 2300);
  }

  // ---------- 复制 / 下载 / 就地对勾 / 撤销条 ----------

  function legacyCopyText(text) {
    return new Promise(function (resolve, reject) {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      ta.style.top = '0';
      document.body.appendChild(ta);
      var ok = false;
      try { ta.select(); ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      if (ok) resolve(); else reject(new Error('复制失败，请手动选择文本复制'));
    });
  }
  // 复制文本：优先 navigator.clipboard，宿主 iframe 拒绝时回退到 execCommand
  function copyText(text) {
    var s = String(text == null ? '' : text);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(s).catch(function () { return legacyCopyText(s); });
    }
    return Promise.resolve().then(function () { return legacyCopyText(s); });
  }

  function downloadBlob(blob, filename) {
    if (!blob) return;
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename || 'maibo';
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    try { a.click(); } catch (e) { /* 宿主 iframe 拦截下载时由调用方提示 */ }
    setTimeout(function () {
      if (a.parentNode) a.parentNode.removeChild(a);
      try { URL.revokeObjectURL(url); } catch (e) {}
    }, 1500);
  }

  // CSV 下载：统一处理错误文案、X-Maibo-Rows / X-Maibo-Truncated 与文件名
  function fetchCsv(url) {
    return fetch(apiUrl(url), {
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Accept': 'text/csv' }
    }).then(function (res) {
      if (!res.ok) {
        return res.text().then(function (text) {
          var data = null;
          try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
          var err = new Error((data && data.error) ? data.error : ('导出失败（' + res.status + '）'));
          err.status = res.status;
          throw err;
        });
      }
      var rows = Number(res.headers.get('X-Maibo-Rows') || 0);
      var truncated = res.headers.get('X-Maibo-Truncated') === '1';
      var cd = res.headers.get('Content-Disposition') || '';
      var m = /filename="?([^";]+)"?/i.exec(cd);
      var filename = 'maibo-export.csv';
      if (m && m[1]) {
        try { filename = decodeURIComponent(m[1]); } catch (decodeErr) { filename = m[1]; }
      }
      return res.blob().then(function (blob) {
        return { blob: blob, rows: rows, truncated: truncated, filename: filename };
      });
    });
  }

  // 就地换对勾 2 秒：复制 / 保存 / 导出 / 发送测试成功后的统一反馈（不弹整屏提示）
  function doneMark(btn, text, ms) {
    if (!btn) return;
    if (!btn._doneOrig) btn._doneOrig = btn.innerHTML;
    if (btn._doneTimer) clearTimeout(btn._doneTimer);
    btn.classList.add('is-done');
    btn.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#i-check"/></svg>' + esc(text || '已完成');
    btn._doneTimer = setTimeout(function () {
      btn.classList.remove('is-done');
      if (btn._doneOrig) btn.innerHTML = btn._doneOrig;
      btn._doneOrig = '';
      btn._doneTimer = 0;
    }, ms || 2000);
  }

  function showUndo(msg, fn, ms) {
    var bar = byId('undoBar');
    var txt = byId('undoText');
    if (!bar) { if (fn) fn(); return; }
    if (txt) txt.textContent = msg || '已完成';
    undoAction = fn || null;
    bar.hidden = false;
    if (undoTimer) clearTimeout(undoTimer);
    requestAnimationFrame(function () { bar.classList.add('on'); });
    undoTimer = setTimeout(hideUndo, ms || 5000);
  }
  function hideUndo() {
    if (undoTimer) { clearTimeout(undoTimer); undoTimer = 0; }
    undoAction = null;
    var bar = byId('undoBar');
    if (!bar) return;
    bar.classList.remove('on');
    setTimeout(function () { if (!undoAction && bar) bar.hidden = true; }, 280);
  }
  function runUndo() {
    var fn = undoAction;
    hideUndo();
    if (fn) fn();
  }

  function readLastView() {
    try {
      var v = Number(localStorage.getItem(VIEW_KEY));
      return isFinite(v) && v > 0 ? v : 0;
    } catch (e) { return 0; }
  }
  function markAnswerViewed(ms) {
    try { localStorage.setItem(VIEW_KEY, String(ms || Date.now())); } catch (e) {}
  }
  function noteOverviewViewed() {
    state.ovLastView = readLastView();
    markAnswerViewed(Date.now());
  }

  // 当前本机摘要（供复制 / 分享 / Issue 附带）：不含主机名、IP 与序列号
  function buildSummaryText() {
    var snap = state.snapshot;
    if (!snap) return '脉搏 Maibo 本机摘要\n（正在读取本机数据…）';
    var host = snap.host || {};
    var cpu = snap.cpu || {};
    var mem = snap.memory || {};
    var st = snap.storage || {};
    var net = snap.network || {};
    var boxes = snap.containers || {};
    var svc = snap.services || {};
    var j = snap.judgment || null;
    var now = snap.ts || Math.floor(Date.now() / 1000);
    var lines = [];
    lines.push('脉搏 Maibo 本机摘要');
    lines.push('版本：' + (snap.version || '—'));
    lines.push('系统：' + osDisplayName(host) + (host.kernel ? ' · 内核 ' + String(host.kernel).slice(0, 60) : ''));
    lines.push('数据时间：' + fmtDateTime(now));
    if (j) {
      lines.push('总体结论：' + (j.label || '') + (j.statement ? ' · ' + j.statement : ''));
      lines.push('需要处理：' + (j.pending_count || 0) + ' 项 · 需留意：' + (j.watch_count || 0) + ' 项');
    }
    lines.push('CPU：' + fmtPct1(cpu.pct) + '（' + (host.cores || '—') + ' 核）');
    if (mem.total) {
      lines.push('内存：已用 ' + fmtBytes(mem.used) + ' / ' + fmtBytes(mem.total) + '（' + fmtPct0(mem.pct) + '），可用 ' + fmtBytes(mem.available));
    }
    var vols = (st.volumes || []).filter(function (v) { return v.kind !== 'system'; });
    var arrs = st.arrays || [];
    var deg = arrs.filter(function (a) { return a.degraded; }).length;
    lines.push('存储：' + vols.length + ' 个存储空间' +
      (st.pct != null ? ' · 已用 ' + fmtPct1(st.pct) : '') +
      ' · 阵列降级 ' + deg + ' 个' +
      (vols.some(function (v) { return v.readonly; }) ? ' · 有只读挂载' : ''));
    lines.push('网络：' + (net.online_count || 0) + ' 个接口在线 · 下载 ' + fmtRate(net.rx_mbps) + ' · 上传 ' + fmtRate(net.tx_mbps));
    if (boxes.available) {
      lines.push('容器：运行 ' + (boxes.running || 0) + ' / 共 ' + (boxes.total || (boxes.items || []).length) + ' 个');
    } else if (boxes.disabled) {
      lines.push('容器：已在设置中关闭读取');
    }
    if (svc.available) {
      lines.push('系统服务：' + (svc.count || 0) + ' 个' +
        (svc.failed_count ? ' · 失败 ' + svc.failed_count + ' 个' : ''));
    }
    if (j && (j.blind_spots || []).length) {
      lines.push('暂无法读取：' + j.blind_spots.map(function (b) { return b.label || b.key; }).join('、'));
    }
    lines.push('（摘要不含主机名、IP 与序列号）');
    return lines.join('\n');
  }

  function copySummaryWith(btn) {
    copyText(buildSummaryText()).then(function () {
      if (btn) doneMark(btn, '已复制摘要');
      else showFlash('已复制本机摘要（不含主机名、IP 与序列号）');
    }).catch(function (err) {
      showFlash((err && err.message) || '复制失败');
    });
  }

