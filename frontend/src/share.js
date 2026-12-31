  // ---------- 截图与分享（状态图 Canvas 自绘 + 页面截图 DOM→foreignObject→canvas） ----------

  var SHARE_FONT = '"Noto Sans SC", "Nunito", system-ui, sans-serif';
  var shareFontsPromise = null;

  function ensureShareFonts(cb) {
    if (!document.fonts || !document.fonts.load) { cb(); return; }
    if (!shareFontsPromise) {
      shareFontsPromise = Promise.all([
        document.fonts.load('600 26px "Nunito"', '0'),
        document.fonts.load('600 26px "Noto Sans SC"', '脉搏')
      ]);
    }
    shareFontsPromise.then(function () { cb(); }, function () { cb(); });
  }

  function statusPalette() {
    var dark = root.dataset.theme === 'dark';
    if (dark) {
      return {
        bg: '#16171B', ink: '#F2F3F5', ink2: 'rgba(235,235,245,.82)', ink3: 'rgba(235,235,245,.62)',
        hair: 'rgba(235,235,245,.14)', track: 'rgba(235,235,245,.10)',
        ok: '#30D158', warn: '#FFD60A', red: '#FF453A',
        okInk: '#30D158', warnInk: '#FFD60A', redInk: '#FF453A',
        cpu: '#0A84FF', mem: '#BF5AF2', disk: '#FF9F0A', net: '#30D158', temp: '#40C8E0'
      };
    }
    return {
      bg: '#FFFFFF', ink: '#1C1C1E', ink2: 'rgba(60,60,67,.82)', ink3: 'rgba(60,60,67,.62)',
      hair: 'rgba(60,60,67,.12)', track: 'rgba(60,60,67,.08)',
      ok: '#34C759', warn: '#FF9500', red: '#FF3B30',
      okInk: '#197A32', warnInk: '#A04D00', redInk: '#D70015',
      cpu: '#007AFF', mem: '#AF52DE', disk: '#FF9500', net: '#34C759', temp: '#30B0C7'
    };
  }

  function wrapCanvasText(c, text, maxWidth, maxLines) {
    var s = String(text == null ? '' : text);
    var lines = [], cur = '';
    var truncated = false;
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (ch === '\n') {
        lines.push(cur); cur = '';
        if (maxLines && lines.length >= maxLines) { truncated = true; break; }
        continue;
      }
      var test = cur + ch;
      if (cur && c.measureText(test).width > maxWidth) {
        lines.push(cur);
        cur = ch;
        if (maxLines && lines.length >= maxLines) { truncated = true; break; }
      } else {
        cur = test;
      }
    }
    if (!truncated && cur) lines.push(cur);
    if (!lines.length) lines.push('');
    if (truncated && lines.length) {
      var last = lines[lines.length - 1];
      while (last.length > 1 && c.measureText(last + '…').width > maxWidth) last = last.slice(0, -1);
      lines[lines.length - 1] = last + '…';
    }
    return lines;
  }

  function statusCardMetrics(ctx) {
    var cpu = ctx.cpu, mem = ctx.mem, st = ctx.storage, net = ctx.net, se = ctx.sensors;
    var boxes = ctx.boxes, svc = ctx.services;
    var ovPool = storagePoolUsage(st);
    var cpuTemp = se.cpu_package != null ? se.cpu_package : se.cpu_max;
    var diskMax = se.disk_max;
    (st.disks || []).forEach(function (d) {
      if (d.temp_c != null && !isNaN(d.temp_c) && (diskMax == null || Number(d.temp_c) > Number(diskMax))) {
        diskMax = d.temp_c;
      }
    });
    var mon = ctx.totals && ctx.totals.observed_runtime_seconds;
    return [
      { k: 'CPU', v: fmtPct0(cpu.pct), s: (ctx.host.cores || '—') + ' 核' },
      { k: '内存', v: fmtPct0(mem.pct), s: mem.total ? '可用 ' + fmtBytes(mem.available) : '—' },
      { k: '存储', v: fmtPct1(ovPool.has ? ovPool.pct : st.pct),
        s: ovPool.has ? (fmtBytes(ovPool.used) + ' / ' + fmtBytes(ovPool.total)) : '—' },
      { k: '网络', v: '↓ ' + fmtRateNum(net.rx_mbps), s: '↑ ' + fmtRate(net.tx_mbps) },
      { k: 'CPU 温度', v: fmtTemp(cpuTemp), s: '硬盘最高 ' + fmtTemp(diskMax) },
      { k: '容器', v: boxes.available ? ((boxes.running || 0) + ' / ' + (boxes.total || 0)) : '—',
        s: boxes.available ? '运行 / 全部' : (boxes.disabled ? '采集已关闭' : '不可用') },
      { k: '系统服务', v: svc.available ? String(svc.count || 0) : '—',
        s: svc.available ? (svc.failed_count ? svc.failed_count + ' 个失败' : '无失败单元') : '不可用' },
      { k: '本次开机', v: fmtUptimeShort(ctx.host.uptime),
        s: mon != null ? ('已监测 ' + fmtUptimeShort(mon)) : '—' }
    ];
  }

  function drawCardSpark(c, x, y, w, h, series, maxV, p) {
    c.strokeStyle = p.hair;
    c.lineWidth = 1;
    c.beginPath();
    c.moveTo(x, y + h + 0.5);
    c.lineTo(x + w, y + h + 0.5);
    c.stroke();
    if (!maxV || !series || !series.length) return false;
    var any = false;
    series.forEach(function (sr) {
      var vals = sr.vals || [];
      var n = vals.length;
      if (!n) return;
      c.strokeStyle = sr.color;
      c.lineWidth = 1.7;
      c.lineJoin = 'round';
      c.lineCap = 'round';
      c.beginPath();
      var started = false;
      for (var i = 0; i < n; i++) {
        var v = vals[i];
        if (v == null || isNaN(v)) { started = false; continue; }
        var px = x + (n === 1 ? 0 : (i / (n - 1)) * w);
        var py = y + h - clamp(Number(v) / maxV, 0, 1) * h;
        if (!started) { c.moveTo(px, py); started = true; }
        else c.lineTo(px, py);
        any = true;
      }
      c.stroke();
    });
    return any;
  }

  function drawStatusCard(canvas) {
    if (!canvas || !state.snapshot) return;
    var ctx = snapCtx(state.snapshot);
    var j = ctx.judgment || { level: 'ok', label: '已采集', statement: '' };
    var p = statusPalette();
    var W = 720, H = 420, pad = 30;
    var c = canvas.getContext('2d');
    canvas.width = W;
    canvas.height = H;
    c.clearRect(0, 0, W, H);
    c.fillStyle = p.bg;
    c.fillRect(0, 0, W, H);
    c.textBaseline = 'alphabetic';
    // 头部
    c.textAlign = 'left';
    c.fillStyle = p.ink3;
    c.font = '700 11.5px ' + SHARE_FONT;
    c.fillText('脉搏 Maibo · 系统状态', pad, 38);
    var now = ctx.snap.ts || Math.floor(Date.now() / 1000);
    var dd = new Date(now * 1000);
    var stamp = dd.getFullYear() + '年' + (dd.getMonth() + 1) + '月' + dd.getDate() + '日 ' +
      pad2(dd.getHours()) + ':' + pad2(dd.getMinutes());
    c.textAlign = 'right';
    c.fillText(stamp, W - pad, 38);
    c.textAlign = 'left';
    // 可选敏感信息行（默认隐藏）
    var hostLine = '';
    if (!state.shareHide) {
      var host = ctx.host || {};
      var bits = [];
      if (host.hostname) bits.push(host.hostname);
      if (host.cpu_model) bits.push(host.cpu_model);
      if (host.fnos_version) bits.push('fnOS ' + host.fnos_version);
      var pif = primaryIface((ctx.net || {}).interfaces);
      if (pif && (pif.ipv4 || pif.ipv6)) bits.push(pif.ipv4 || pif.ipv6);
      var sd = (ctx.storage.disks || []).filter(function (d) { return d.serial; })[0];
      if (sd) bits.push('序列号 ' + sd.serial);
      hostLine = bits.join(' · ');
    }
    if (hostLine) {
      c.fillStyle = p.ink2;
      c.font = '600 11.5px ' + SHARE_FONT;
      var hostLines = wrapCanvasText(c, hostLine, W - pad * 2, 1);
      c.fillText(hostLines[0] || '', pad, 58);
    }
    var mainY = hostLine ? 84 : 72;
    var level = j.level || 'ok';
    var lvColor = level === 'action' ? p.red : (level === 'notice' ? p.warn : p.ok);
    var lvInk = level === 'action' ? p.redInk : (level === 'notice' ? p.warnInk : p.okInk);
    c.fillStyle = lvColor;
    c.beginPath();
    c.arc(pad + 6, mainY - 8, 5.5, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = lvInk;
    c.font = '700 26px ' + SHARE_FONT;
    c.fillText(String(j.label || '—'), pad + 20, mainY);
    c.fillStyle = p.ink2;
    c.font = '500 13.5px ' + SHARE_FONT;
    var stmtLines = wrapCanvasText(c, j.statement || '', W - pad * 2, 2);
    stmtLines.forEach(function (ln, i) { c.fillText(ln, pad, mainY + 26 + i * 20); });
    // 分隔线
    var divY = mainY + 76;
    c.strokeStyle = p.hair;
    c.lineWidth = 1;
    c.beginPath();
    c.moveTo(pad, divY + 0.5);
    c.lineTo(W - pad, divY + 0.5);
    c.stroke();
    // 指标 4 × 2
    var metrics = statusCardMetrics(ctx);
    var colW = (W - pad * 2) / 4;
    var metricsY = divY + 22;
    metrics.forEach(function (m, idx) {
      var col = idx % 4, row = Math.floor(idx / 4);
      var mx = pad + col * colW;
      var my = metricsY + row * 60;
      c.fillStyle = p.ink3;
      c.font = '700 10.5px ' + SHARE_FONT;
      c.fillText(m.k, mx, my);
      c.fillStyle = p.ink;
      c.font = '700 18px ' + SHARE_FONT;
      c.fillText(String(m.v || '—').slice(0, 16), mx, my + 23);
      c.fillStyle = p.ink3;
      c.font = '500 10.5px ' + SHARE_FONT;
      c.fillText(String(m.s || '').slice(0, 22), mx, my + 39);
    });
    // 迷你趋势
    var sparkY = metricsY + 132;
    var gap = 18;
    var pw = (W - pad * 2 - gap) / 2;
    var cpuVals = histValues('cpu');
    var cpuMax = niceMax(Math.max(10, maxVals([cpuVals]) * 1.1));
    c.fillStyle = p.ink3;
    c.font = '700 10.5px ' + SHARE_FONT;
    c.fillText('CPU 使用率', pad, sparkY);
    if (!drawCardSpark(c, pad, sparkY + 8, pw, 56, [{ color: p.cpu, vals: cpuVals }], cpuMax, p)) {
      c.fillStyle = p.ink3;
      c.font = '500 11px ' + SHARE_FONT;
      c.fillText('历史数据积累中', pad, sparkY + 40);
    }
    var rxVals = histValues('netRx');
    var txVals = histValues('netTx');
    var netMax = niceMax(Math.max(0.5, maxVals([rxVals, txVals]) * 1.1));
    var rx2 = pad + pw + gap;
    c.fillStyle = p.ink3;
    c.font = '700 10.5px ' + SHARE_FONT;
    c.fillText('网络  ↓ 下载  ↑ 上传', rx2, sparkY);
    // 图例
    c.fillStyle = p.net;
    c.fillRect(rx2 + pw - 78, sparkY - 7, 8, 3);
    c.fillStyle = p.ink3;
    c.font = '500 10px ' + SHARE_FONT;
    c.fillText('↓', rx2 + pw - 68, sparkY);
    c.fillStyle = p.cpu;
    c.fillRect(rx2 + pw - 44, sparkY - 7, 8, 3);
    c.fillStyle = p.ink3;
    c.fillText('↑', rx2 + pw - 34, sparkY);
    if (!drawCardSpark(c, rx2, sparkY + 8, pw, 56,
      [{ color: p.net, vals: rxVals }, { color: p.cpu, vals: txVals }], netMax, p)) {
      c.fillStyle = p.ink3;
      c.font = '500 11px ' + SHARE_FONT;
      c.fillText('历史数据积累中', rx2, sparkY + 40);
    }
    // 页脚
    c.fillStyle = p.ink3;
    c.font = '500 10.5px ' + SHARE_FONT;
    c.textAlign = 'left';
    c.fillText('由 脉搏 Maibo 在本机生成 · 数据截至 ' + clockLabel(now), pad, H - 16);
    c.textAlign = 'right';
    c.fillText('maibo · 系统监控', W - pad, H - 16);
    c.textAlign = 'left';
  }

  function shareFileStamp() {
    var d = new Date();
    return d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '-' +
      pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
  }

  function shareFileName(kind) {
    return 'maibo-' + (kind === 'page' ? 'page' : 'status') + '-' + shareFileStamp() + '.png';
  }

  function clearShareCanvas() {
    var cv = byId('shareCanvas');
    if (!cv) return;
    cv.width = 720;
    cv.height = 420;
    var c = cv.getContext('2d');
    if (!c) return;
    c.clearRect(0, 0, 720, 420);
    c.fillStyle = statusPalette().bg;
    c.fillRect(0, 0, 720, 420);
  }

  function waitPageReady(timeoutMs) {
    return new Promise(function (resolve) {
      var t0 = Date.now();
      (function tick() {
        var sec = byId('page-' + (state.currentPage || 'overview'));
        var meta = byId('pageMeta');
        var ok = !!(sec && !sec.hidden && meta && !/正在读取/.test(meta.textContent || '')) &&
          !state.offline && state.snapshot && !state.snapshot.loading;
        if (ok || Date.now() - t0 >= (timeoutMs || 6000)) { resolve(ok); return; }
        setTimeout(tick, 200);
      })();
    });
  }

  function fetchPageShotCss() {
    if (pageShotCss) return Promise.resolve(pageShotCss);
    return fetch(apiUrl('maibo.css'), { credentials: 'same-origin', cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('读取界面样式失败');
      return r.text();
    }).then(function (txt) { pageShotCss = txt; return txt; });
  }

  function fetchImgDataUrl(url) {
    return fetch(url, { credentials: 'same-origin' }).then(function (r) {
      if (!r.ok) throw new Error('读取图片失败');
      return r.blob();
    }).then(function (b) {
      return new Promise(function (resolve, reject) {
        var fr = new FileReader();
        fr.onload = function () { resolve(fr.result); };
        fr.onerror = function () { reject(new Error('读取图片失败')); };
        fr.readAsDataURL(b);
      });
    });
  }

  function utf8Base64(str) {
    var bin = '';
    if (typeof TextEncoder !== 'undefined') {
      var bytes = new TextEncoder().encode(str);
      var chunk = 0x8000;
      for (var i = 0; i < bytes.length; i += chunk) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
      }
    } else {
      bin = unescape(encodeURIComponent(str));
    }
    return btoa(bin);
  }

  // 页面截图：克隆文档 → 内联样式（关 backdrop-filter / 处理滚动）→ SVG foreignObject → canvas
  function capturePagePng() {
    return fetchPageShotCss().then(function (css) {
      var scrollEl = byId('appScroll');
      var vw = Math.max(320, Math.min(2000, Math.round((scrollEl && scrollEl.clientWidth) || window.innerWidth || 1280)));
      var vh = Math.max(240, Math.min(2000, Math.round((scrollEl && scrollEl.clientHeight) || window.innerHeight || 720)));
      var scrollTop = scrollEl ? Math.max(0, Math.round(scrollEl.scrollTop || 0)) : 0;
      var dark = root.dataset.theme === 'dark';
      var bg = dark ? '#07080B' : '#EFEFF4';
      var clone = document.documentElement.cloneNode(true);
      clone.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
      $$('script', clone).forEach(function (n) { if (n.parentNode) n.parentNode.removeChild(n); });
      $$('base', clone).forEach(function (n) { if (n.parentNode) n.parentNode.removeChild(n); });
      $$('link[rel="stylesheet"]', clone).forEach(function (n) { if (n.parentNode) n.parentNode.removeChild(n); });
      var head = $('head', clone) || clone;
      var st = document.createElement('style');
      st.textContent = css +
        '\nhtml,body{overflow:hidden!important;background:' + bg + '!important}' +
        '\n*,*::before,*::after{backdrop-filter:none!important;-webkit-backdrop-filter:none!important;' +
        'animation:none!important;transition:none!important}' +
        '\n::-webkit-scrollbar{width:0!important;height:0!important;display:none!important}' +
        '\n#shareModal,#firstRun,#moreSheet,#undoBar,#flash,#tour,#dialog,#alertModal,#conclModal,#healthModal,#notifPanel,' +
        '#palette,#settings,#drawer,.infopop,.pick-pop{display:none!important}' +
        (scrollTop > 0
          ? '\n.app-scroll{overflow:hidden!important}' +
            '\n.app > *:not(.topbar){transform:translateY(-' + scrollTop + 'px)!important}' +
            '\n.topbar{background:var(--glass-bg-strong)!important}'
          : '') +
        '\nhtml{width:' + vw + 'px!important;height:' + vh + 'px!important}' +
        '\nbody{width:' + vw + 'px!important;height:' + vh + 'px!important}' +
        '\n.app-scroll{width:' + vw + 'px!important;height:' + vh + 'px!important}';
      head.appendChild(st);
      // 内联图片资源（SVG image 不加载外部资源）
      var imgs = $$('img[src]', clone);
      var tasks = imgs.map(function (im) {
        var src = im.getAttribute('src') || '';
        if (!src || src.indexOf('data:') === 0) return Promise.resolve();
        var abs = src.charAt(0) === '/' ? src : apiUrl(src);
        return fetchImgDataUrl(abs).then(function (data) {
          im.setAttribute('src', data);
        }).catch(function () {});
      });
      return Promise.all(tasks).then(function () {
        var html = new XMLSerializer().serializeToString(clone);
        var inner = '<foreignObject x="0" y="0" width="' + vw + '" height="' + vh + '">' + html + '</foreignObject>';
        var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + vw + '" height="' + vh +
          '" viewBox="0 0 ' + vw + ' ' + vh + '">' + inner + '</svg>';
        var dataUrl = 'data:image/svg+xml;base64,' + utf8Base64(svg);
        return new Promise(function (resolve, reject) {
          var img = new Image();
          img.onload = function () {
            try {
              var c = document.createElement('canvas');
              c.width = vw;
              c.height = vh;
              var g = c.getContext('2d');
              g.fillStyle = bg;
              g.fillRect(0, 0, vw, vh);
              g.drawImage(img, 0, 0, vw, vh);
              c.toBlob(function (blob) {
                if (blob) resolve({ blob: blob, width: vw, height: vh });
                else reject(new Error('生成页面截图失败'));
              }, 'image/png');
            } catch (e) { reject(new Error('生成页面截图失败')); }
          };
          img.onerror = function () { reject(new Error('页面截图栅格化失败，请重试或改用状态图')); };
          img.src = dataUrl;
        });
      });
    });
  }

  function showShareBlob(tab) {
    var cv = byId('shareCanvas');
    var meta = byId('shareMeta');
    var loading = byId('shareLoading');
    if (loading) loading.hidden = true;
    if (!cv) return;
    var file = shareFiles[tab];
    if (!file || !file.blob) return;
    // 用 data URL 预览：CSP 的 img-src 只有 'self' data:，不放宽到 blob:
    var fr = new FileReader();
    fr.onload = function () {
      var img = new Image();
      img.onload = function () {
        cv.width = 720;
        cv.height = 420;
        var c = cv.getContext('2d');
        if (!c) return;
        var p = statusPalette();
        c.fillStyle = p.bg;
        c.fillRect(0, 0, 720, 420);
        var sc = Math.min(720 / img.width, 420 / img.height);
        var dw = img.width * sc, dh = img.height * sc;
        c.drawImage(img, (720 - dw) / 2, (420 - dh) / 2, dw, dh);
      };
      img.onerror = function () { clearShareCanvas(); };
      img.src = String(fr.result || '');
    };
    fr.onerror = function () { clearShareCanvas(); };
    fr.readAsDataURL(file.blob);
    if (meta) {
      meta.textContent = '页面截图 · ' + file.width + ' × ' + file.height + ' · ' +
        Math.max(1, Math.round(file.blob.size / 1024)) + ' KB · 当前可见区域 · 原样截取，可能包含主机名 / IP / 序列号';
    }
  }

  function syncShareHideOpt() {
    var opt = byId('shareHideOpt');
    var btn = byId('shareHide');
    if (opt) opt.hidden = state.shareTab === 'page';
    if (btn) {
      var on = !!state.shareHide;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-checked', on ? 'true' : 'false');
    }
  }

  function renderShareView(force) {
    if (!state.shareOpen) return;
    var loading = byId('shareLoading');
    var meta = byId('shareMeta');
    syncShareHideOpt();
    if (state.shareTab === 'page') {
      if (shareFiles.page && !force) { showShareBlob('page'); return; }
      shareFiles.page = null;
      var token = ++shareToken;
      state.shareBusy = true;
      if (loading) { loading.hidden = false; loading.textContent = '正在生成页面截图…'; }
      if (meta) meta.textContent = '正在生成页面截图…';
      waitPageReady(6000).then(function (ok) {
        if (token !== shareToken) return null;
        if (!ok) throw new Error('当前页还在读取数据，请稍候重试');
        return capturePagePng();
      }).then(function (res) {
        if (!res || token !== shareToken) return;
        shareFiles.page = res;
        state.shareBusy = false;
        showShareBlob('page');
      }).catch(function (err) {
        if (token !== shareToken) return;
        state.shareBusy = false;
        if (loading) loading.hidden = true;
        if (meta) meta.textContent = (err && err.message) || '页面截图失败，请重试或改用状态图';
        clearShareCanvas();
      });
      return;
    }
    // 状态图：Canvas 自绘
    state.shareBusy = false;
    var statusToken = ++shareToken;
    if (loading) loading.hidden = true;
    drawStatusCard(byId('shareCanvas'));
    ensureShareFonts(function () {
      if (state.shareOpen && state.shareTab !== 'page' && statusToken === shareToken) {
        drawStatusCard(byId('shareCanvas'));
      }
    });
    if (meta) {
      meta.textContent = '状态图 · 720 × 420 PNG' +
        (state.shareHide ? ' · 已隐藏主机名 / IP / 序列号' : ' · 含主机名 / IP / 序列号');
    }
  }

  function getShareBlob(cb) {
    if (state.shareTab === 'page') {
      if (shareFiles.page && shareFiles.page.blob) cb(shareFiles.page.blob, shareFileName('page'));
      else showFlash('页面截图还没生成完成');
      return;
    }
    var cv = byId('shareCanvas');
    if (!cv || !state.snapshot) { showFlash('暂无可用数据'); return; }
    ensureShareFonts(function () {
      drawStatusCard(cv);
      if (cv.toBlob) {
        cv.toBlob(function (blob) { cb(blob, shareFileName('status')); }, 'image/png');
      } else {
        showFlash('当前浏览器不支持导出图片');
      }
    });
  }

  function openShare() {
    shareEl = shareEl || byId('shareModal');
    if (!shareEl) return;
    if (state.dialogOpen) closeDialog();
    if (state.alertModalOpen) closeAlertModal();
    if (state.healthOpen) closeHealthCheck();
    if (state.conclOpen) closeConclModal();
    if (settingsOpen) closeSettings(true);
    if (paletteOpen) closePalette();
    if (state.notifOpen) closeNotifPanel();
    if (state.firstRunOpen) closeFirstRun();
    if (drawerOpen) closeDrawer();
    state.shareOpen = true;
    state.shareTab = 'status';
    shareToken++;
    shareFiles = { status: null, page: null };
    var hideBtn = byId('shareHide');
    if (hideBtn) {
      hideBtn.classList.toggle('on', state.shareHide);
      hideBtn.setAttribute('aria-checked', state.shareHide ? 'true' : 'false');
    }
    if (shareLens) {
      var statusBtn = $('.seg[data-share="status"]', shareEl);
      if (statusBtn) shareLens.set(statusBtn, false);
    }
    rememberFocus('share');
    shareEl.hidden = false;
    requestAnimationFrame(function () {
      if (state.shareOpen && shareEl) shareEl.classList.add('on');
      if (shareLens) shareLens.refresh();
      renderShareView(false);
    });
    var closeBtn = byId('shareClose');
    if (closeBtn) { try { closeBtn.focus({ preventScroll: true }); } catch (e) { try { closeBtn.focus(); } catch (focusErr) {} } }
  }

  function closeShare() {
    if (!state.shareOpen || !shareEl) return;
    state.shareOpen = false;
    state.shareBusy = false;
    shareToken++;
    shareEl.classList.remove('on');
    setTimeout(function () { if (!state.shareOpen && shareEl) shareEl.hidden = true; }, 280);
    restoreFocus('share');
  }

  function setShareTab(tab) {
    if (tab !== 'page') tab = 'status';
    state.shareTab = tab;
    renderShareView(false);
  }

  function toggleShareHide() {
    if (state.shareTab !== 'status') return;
    state.shareHide = !state.shareHide;
    syncShareHideOpt();
    renderShareView(false);
  }

  function initLens(container, onPick) {
    if (!container) return null;
    var lens = $('.lens', container);
    var btns = $$('.seg', container);
    if (!lens || !btns.length) return null;
    var active = btns.filter(function (b) { return b.classList.contains('on'); })[0] || btns[0];
    function place(btn, animate) {
      if (!btn) return;
      active = btn;
      btns.forEach(function (b) {
        var on = b === btn;
        if (b.classList.contains('on') !== on) b.classList.toggle('on', on);
        if (container.id !== 'mainNav') {
          var pressed = on ? 'true' : 'false';
          if (b.getAttribute('aria-pressed') !== pressed) b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
        }
      });
      if (btn.dataset.page && container.dataset.active !== btn.dataset.page) container.dataset.active = btn.dataset.page;
      var firstTop = null, wrapped = false;
      btns.forEach(function (b) {
        if (!b.getClientRects().length) return;
        if (firstTop === null) firstTop = b.offsetTop;
        else if (Math.abs(b.offsetTop - firstTop) > 2) wrapped = true;
      });
      if (container.classList.contains('is-wrapped') !== wrapped) container.classList.toggle('is-wrapped', wrapped);
      if (wrapped) return;
      // 容器还没渲染 / 被隐藏时不动几何：否则会把指示块宽度写成 0
      if (!btn.getClientRects().length || !btn.offsetWidth) return;
      var w = btn.offsetWidth + 'px';
      var t = 'translateX(' + btn.offsetLeft + 'px)';
      // 位置没变就不重写样式：否则会把正在进行的滑动过渡打断成瞬移
      if (lens.style.width === w && lens.style.transform === t) return;
      if (animate === false) lens.style.transition = 'none';
      lens.style.width = w;
      lens.style.transform = t;
      if (animate === false) {
        void lens.offsetWidth;
        lens.style.transition = '';
      }
    }
    btns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (btn === active) return;
        place(btn, true);
        if (onPick) onPick(btn);
      });
    });
    requestAnimationFrame(function () { place(active, false); });
    return {
      refresh: function () { place(active, false); },
      set: function (btn, animate) { if (btn) place(btn, animate !== false); },
      current: function () { return active; }
    };
  }

