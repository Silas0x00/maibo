  // ---------- 抽屉详情 ----------

  function setDrawerHead(cls, iconId, title, sub) {
    var chip = byId('drawerChip');
    if (chip) {
      var brand = entityBrandByIcon(iconId);
      chip.className = 'chip ' + cls + (brand ? ' is-brand' : '');
      if (brand) {
        chip.style.setProperty('--brand-l', brand.color);
        chip.style.setProperty('--brand-d', brand.dark || brand.color);
      } else {
        chip.style.removeProperty('--brand-l');
        chip.style.removeProperty('--brand-d');
      }
      chip.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#' + esc(iconId) + '"/></svg>';
    }
    setText('drawerTitle', title);
    setText('drawerSub', sub);
  }
  function tileHtml(label, value, unit, sub, extraStyle, cls) {
    return '<div class="dtile' + (cls ? ' ' + cls : '') + '"><em>' + esc(label) + '</em><b' + (extraStyle ? ' style="' + extraStyle + '"' : '') + '>' +
      esc(value) + (unit ? '<small>' + esc(unit) + '</small>' : '') + '</b>' +
      '<span>' + esc(sub || '') + '</span></div>';
  }
  function metaRows(pairs) {
    return pairs.map(function (p) {
      var v = (p[1] == null || p[1] === '') ? '—' : p[1];
      var info = p[2] ? infoBtn(p[2]) : '';
      var cls = p[3] ? ' ' + p[3] : '';
      return '<div class="dmrow' + cls + '"><span>' + esc(p[0]) + info + '</span><b>' + esc(v) + '</b></div>';
    }).join('');
  }
  // 共享图标库（0.6.1）：图标只表达对象身份——命中品牌用官方主色单色图形，
  // 没有品牌的 fnOS 系统服务用中性角色图形，未知对象回退中性类型图标。
  var ENTITY_BRANDS = [
    { key: 'docker', icon: 'i-b-docker', color: '#2490E3', dark: '#2496ED', re: /(^|-)docker(-|$)|^dockerd$/ },
    { key: 'mariadb', icon: 'i-b-mariadb', color: '#003545', dark: '#62828C', re: /(^|-)mariadb(-|$)|^mariadbd$/ },
    { key: 'mysql', icon: 'i-b-mysql', color: '#4479A1', dark: '#4D7FA5', re: /(^|-)mysql(-|$)|^mysqld$/ },
    { key: 'postgresql', icon: 'i-b-postgresql', color: '#4169E1', dark: '#5377E3', re: /(^|-)postgres(ql)?(-|$)|^pgsql$/ },
    { key: 'redis', icon: 'i-b-redis', color: '#FF4438', dark: '#FF4438', re: /(^|-)redis(-|$)/ },
    { key: 'mongodb', icon: 'i-b-mongodb', color: '#459B46', dark: '#47A248', re: /(^|-)mongo(db)?(-|$)|^mongod$/ },
    { key: 'nginx', icon: 'i-b-nginx', color: '#009639', dark: '#009639', re: /(^|-)nginx(-|$)|^openresty$/ },
    { key: 'apache', icon: 'i-b-apache', color: '#7C297D', dark: '#A066A2', re: /(^|-)apache(-|$)|^httpd$/ },
    { key: 'caddy', icon: 'i-b-caddy', color: '#1F88C0', dark: '#1F88C0', re: /(^|-)caddy(-|$)/ },
    { key: 'homeassistant', icon: 'i-b-homeassistant', color: '#1994BD', dark: '#18BCF2', re: /home-?assistant|^hass$/ },
    { key: 'jellyfin', icon: 'i-b-jellyfin', color: '#0490C0', dark: '#00A4DC', re: /jellyfin/ },
    { key: 'qbittorrent', icon: 'i-b-qbittorrent', color: '#2F67BA', dark: '#4D7CC3', re: /qbit/ },
    { key: 'tailscale', icon: 'i-b-tailscale', color: '#242424', dark: '#828283', re: /tailscale/ },
    { key: 'nextcloud', icon: 'i-b-nextcloud', color: '#0082C9', dark: '#0082C9', re: /nextcloud/ },
    { key: 'plex', icon: 'i-b-plex', color: '#AD8309', dark: '#EBAF00', re: /(^|-)plex(-|$)|^plexmediaserver$/ },
    { key: 'prometheus', icon: 'i-b-prometheus', color: '#E6522C', dark: '#E6522C', re: /prometheus/ },
    { key: 'portainer', icon: 'i-b-portainer', color: '#1596C2', dark: '#13BEF9', re: /portainer/ },
    { key: 'syncthing', icon: 'i-b-syncthing', color: '#0891D1', dark: '#0891D1', re: /syncthing/ },
    { key: 'transmission', icon: 'i-b-transmission', color: '#D70008', dark: '#DE3D44', re: /transmission/ },
    { key: 'emby', icon: 'i-b-emby', color: '#479642', dark: '#52B54B', re: /(^|-)emby(-|$)/ },
    { key: 'immich', icon: 'i-b-immich', color: '#4250AF', dark: '#6F79C1', re: /immich/ },
    { key: 'zerotier', icon: 'i-b-zerotier', color: '#B07F35', dark: '#FFB441', re: /zerotier/ }
  ];
  var ENTITY_GLYPHS = [
    { key: 'appcenter', icon: 'i-role-appcenter', re: /^trim-app-?center$/ },
    { key: 'gateway', icon: 'i-role-gateway', re: /^trim-http-cgi$/ },
    { key: 'media', icon: 'i-role-media', re: /^trim-media(-server)?$/ },
    { key: 'photos', icon: 'i-role-photos', re: /^trim-photos$/ },
    { key: 'filemon', icon: 'i-role-file', re: /^trim-file(-monitor|-manager)?$/ },
    { key: 'resmon', icon: 'i-pulse', re: /^resmon-service$/ },
    { key: 'tfa', icon: 'i-shield', re: /^trim-tfa$/ },
    { key: 'containerd', icon: 'i-box', re: /^containerd$/ },
    { key: 'samba', icon: 'i-share', re: /(^|-)samba(-|$)|^smbd$|^nmbd$/ },
    { key: 'ssh', icon: 'i-key', re: /^sshd$|^openssh$|^ssh$/ },
    { key: 'cron', icon: 'i-clock', re: /^cron(d)?$/ },
    { key: 'avahi', icon: 'i-broadcast', re: /^avahi(-daemon)?$/ }
  ];
  var ENTITY_BRAND_BY_ICON = {};
  ENTITY_BRANDS.forEach(function (b) { ENTITY_BRAND_BY_ICON[b.icon] = b; });
  var ENTITY_BRAND_EXCL = /(^|-)(exporter|cli|client|test|tests)(-|$)/;
  function entityNorm(s) {
    var t = String(s || '').toLowerCase().trim();
    if (t.length > 8 && t.slice(-8) === '.service') t = t.slice(0, -8);
    t = t.split('/').pop();
    return t.replace(/[_ .]+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '');
  }
  function procMatchText(name, image) {
    var n = entityNorm(name);
    var rawImg = String(image || '').toLowerCase().trim().split('@')[0];
    rawImg = rawImg.split('/').pop().split(':')[0];
    var img = entityNorm(rawImg);
    return { name: n, img: img, all: (n + ' ' + img).trim() };
  }
  function entityTokens(m) {
    if (!m.name) return m.img ? [m.img] : [];
    if (!m.img || m.img === m.name) return [m.name];
    return [m.name, m.img];
  }
  function entityBrandByIcon(iconId) {
    var k = String(iconId || '');
    return Object.prototype.hasOwnProperty.call(ENTITY_BRAND_BY_ICON, k) ? ENTITY_BRAND_BY_ICON[k] : null;
  }
  function procBrandOf(name, image) {
    var m = procMatchText(name, image);
    if (!m.name && !m.img) return null;
    if ((m.name && ENTITY_BRAND_EXCL.test(m.name)) || (m.img && ENTITY_BRAND_EXCL.test(m.img))) return null;
    var tokens = entityTokens(m);
    for (var i = 0; i < ENTITY_BRANDS.length; i++) {
      var b = ENTITY_BRANDS[i];
      for (var j = 0; j < tokens.length; j++) {
        if (b.re.test(tokens[j])) {
          return { key: b.key, icon: b.icon, brand: true, color: b.color, dark: b.dark || b.color };
        }
      }
    }
    return null;
  }
  function entityGlyphOf(name, image) {
    var m = procMatchText(name, image);
    var tokens = entityTokens(m);
    for (var i = 0; i < ENTITY_GLYPHS.length; i++) {
      for (var j = 0; j < tokens.length; j++) {
        if (ENTITY_GLYPHS[i].re.test(tokens[j])) return ENTITY_GLYPHS[i];
      }
    }
    return null;
  }
  function procKindFallback(kind) {
    if (kind === 'container') return 'i-box';
    if (kind === 'service') return 'i-gear';
    if (kind === 'app') return 'i-app';
    if (kind === 'kernel') return 'i-cpu';
    if (kind === 'disk') return 'i-disk';
    if (kind === 'net') return 'i-net';
    if (kind === 'gpu') return 'i-gpu';
    if (kind === 'npu') return 'i-npu';
    return 'i-proc';
  }
  function procIconInfo(name, kind, image) {
    kind = kind || 'process';
    if (kind === 'kernel') return { icon: 'i-cpu', brand: false };
    var b = procBrandOf(name, image);
    if (b) return b;
    var g = entityGlyphOf(name, image);
    if (g) return { key: g.key, icon: g.icon, brand: false };
    return { icon: procKindFallback(kind), brand: false };
  }
  function procAvatarHtml(name, kindOrIsContainer, image) {
    var kind = kindOrIsContainer === true ? 'container'
      : (kindOrIsContainer === false || !kindOrIsContainer ? 'process' : String(kindOrIsContainer));
    var info = procIconInfo(name, kind, image);
    var style = info.brand && info.color
      ? ' style="--brand-l:' + esc(info.color) + ';--brand-d:' + esc(info.dark || info.color) + '"'
      : '';
    return '<span class="tavatar is-entity' + (info.brand ? ' is-brand' : '') + '"' + style +
      ' aria-hidden="true"><svg class="ic" aria-hidden="true"><use href="#' + esc(info.icon) + '"/></svg></span>';
  }
  function containerByRef(ref) {
    var items = (state.snapshot && state.snapshot.containers && state.snapshot.containers.items) || [];
    var target = String(ref || '');
    if (!target) return null;
    for (var i = 0; i < items.length; i++) {
      var c = items[i] || {};
      if (c.name === target || c.short_id === target || c.id === target ||
          (c.id && String(c.id).slice(0, 12) === target)) return c;
    }
    return null;
  }
  function containerImageOf(ref) {
    var c = containerByRef(ref);
    return c ? (c.image || '') : '';
  }
  function setDrawerBlock(id, html) {
    var el = byId(id);
    if (!el) return;
    el.innerHTML = html || '';
    el.hidden = !html;
  }
  function setDrawerTiles(html) { setDrawerBlock('drawerTiles', html); }
  function clearDrawerBody() {
    setDrawerTiles('');
    setDrawerBlock('drawerHero', '');
    setDrawerBlock('drawerMini', '');
    setDrawerBlock('drawerGroup', '');
    setHTML('drawerCharts', '');
    setHTML('drawerMeta', '');
    setDrawerActions('');
  }
  function dheroHtml(label, iconId, cls, value, unit, barPct, sub) {
    var hasBar = barPct != null && !isNaN(Number(barPct));
    var pct = hasBar ? clamp(Number(barPct), 0, 100) : 0;
    return '<div class="dhero-card ' + cls + '">' +
      '<div class="dh-top"><span class="chip dh-chip"><svg class="ic" aria-hidden="true"><use href="#' + iconId + '"/></svg></span><em>' + esc(label) + '</em></div>' +
      '<b class="dh-val">' + esc(value) + (unit ? '<small>' + esc(unit) + '</small>' : '') + '</b>' +
      (hasBar ? '<div class="dh-bar"><i style="width:' + pct.toFixed(1) + '%"></i></div>' : '') +
      '<span class="dh-sub">' + esc(sub) + '</span></div>';
  }
  function dminiHtml(iconId, cls, label, value, unit, sub, extraCls, subHtml) {
    var brand = entityBrandByIcon(iconId);
    var brandStyle = brand
      ? ' style="--brand-l:' + esc(brand.color) + ';--brand-d:' + esc(brand.dark || brand.color) + '"'
      : '';
    return '<div class="dmini-card ' + cls + (extraCls ? ' ' + extraCls : '') + '">' +
      '<div class="dm-top"><span class="dm-ic' + (brand ? ' is-brand' : '') + '"' + brandStyle + '><svg class="ic" aria-hidden="true"><use href="#' + esc(iconId) + '"/></svg></span><em>' + esc(label) + '</em></div>' +
      '<b>' + esc(value) + (unit ? '<small>' + esc(unit) + '</small>' : '') + '</b>' +
      (subHtml ? '<span class="dm-sub">' + subHtml + '</span>' : (sub ? '<span class="dm-sub">' + esc(sub) + '</span>' : '')) + '</div>';
  }
  function dsecHtml(title, extra) {
    return '<div class="dsec"><span>' + esc(title) + '</span>' + (extra ? '<em>' + esc(extra) + '</em>' : '') + '</div>';
  }
  var dchartSeq = 0;
  function dchartHtml(title, cls, values, fmt, mode, now) {
    var pts = [];
    (values || []).forEach(function (v, i) {
      if (v != null && !isNaN(v)) pts.push({ i: i, v: Number(v) });
    });
    if (pts.length < 2) {
      return '<div class="dchart ' + cls + '">' +
        '<div class="dch-head"><div class="dch-name"><i></i>' + esc(title) + '</div></div>' +
        '<span class="dch-empty">' + (state.historyError ? '历史数据读取失败' : '历史积累中…') + '</span></div>';
    }
    var minV = Infinity, maxV = -Infinity, sum = 0;
    pts.forEach(function (p) { if (p.v < minV) minV = p.v; if (p.v > maxV) maxV = p.v; sum += p.v; });
    var stats = (mode === 'zero')
      ? ('平均 ' + fmt(sum / pts.length) + ' · 峰值 ' + fmt(maxV))
      : ('最低 ' + fmt(minV) + ' · 峰值 ' + fmt(maxV));
    var yMin, yMax;
    if (mode === 'zero') {
      yMin = 0;
      yMax = niceMax(Math.max(10, maxV * 1.15));
    } else if (maxV === minV) {
      var pad0 = Math.max(1, Math.abs(maxV) * 0.05);
      yMin = Math.max(0, minV - pad0);
      yMax = maxV + pad0;
    } else {
      var pad = (maxV - minV) * 0.18;
      yMin = Math.max(0, minV - pad);
      yMax = maxV + pad;
    }
    var firstI = pts[0].i, lastI = pts[pts.length - 1].i;
    var span = Math.max(1, lastI - firstI);
    function px(i) { return ((i - firstI) / span * 300).toFixed(1); }
    function py(v) { return (60 - (v - yMin) / (yMax - yMin) * 54).toFixed(1); }
    // 缺测处断线（与主曲线同一口径）：不把「没数据」连成「指标平稳」
    var segs = [], cur = [];
    (values || []).forEach(function (v, i) {
      if (v == null || isNaN(v)) {
        if (cur.length) { segs.push(cur); cur = []; }
        return;
      }
      cur.push({ i: i, v: Number(v) });
    });
    if (cur.length) segs.push(cur);
    var gid = 'dch-g-' + (++dchartSeq);
    var body = '';
    segs.forEach(function (sg) {
      var d = sg.map(function (p, idx) { return (idx ? 'L' : 'M') + px(p.i) + ' ' + py(p.v); }).join(' ');
      body += '<path class="dch-area" fill="url(#' + gid + ')" d="' + d +
        ' L' + px(sg[sg.length - 1].i) + ' 60 L' + px(sg[0].i) + ' 60 Z"/>' +
        '<path class="dch-line" d="' + d + '"/>';
    });
    var n = Math.max((values || []).length, 1);
    var dur = 3600 / n;
    var t0 = now - 3600 + firstI * dur;
    var t1 = Math.min(now, now - 3600 + (lastI + 1) * dur);
    var tm = (t0 + t1) / 2;
    var alt = title + ' 近 1 小时走势，最低 ' + fmt(minV) + '，峰值 ' + fmt(maxV);
    return '<div class="dchart ' + cls + '"><div class="dch-head"><div class="dch-name"><i></i>' + esc(title) + '</div>' +
      '<div class="dch-stats">' + esc(stats) + '</div></div>' +
      '<div class="dch-body"><div class="dch-plot">' +
      '<svg viewBox="0 0 300 64" preserveAspectRatio="none" role="img" aria-label="' + esc(alt) + '">' +
      '<title>' + esc(alt) + '</title>' +
      '<defs><linearGradient id="' + gid + '" x1="0" y1="0" x2="0" y2="1">' +
      '<stop class="dch-grad-top" offset="0"/>' +
      '<stop class="dch-grad-bot" offset="1"/></linearGradient></defs>' +
      '<line class="dch-grid" x1="0" y1="6" x2="300" y2="6"/>' +
      '<line class="dch-grid" x1="0" y1="33" x2="300" y2="33"/>' +
      '<line class="dch-grid" x1="0" y1="60" x2="300" y2="60"/>' +
      body + '</svg>' +
      '</div><div class="dch-y"><span>' + esc(fmt(yMax)) + '</span><span>' + esc(fmt(yMin)) + '</span></div></div>' +
      '<div class="dch-x"><span>' + esc(timeLabel('1h', t0)) + '</span><span>' + esc(timeLabel('1h', tm)) + '</span><span>' + esc(timeLabel('1h', t1)) + '</span></div></div>';
  }
  function dchartTsHtml(title, cls, points, valIdx, fmt, mode, startTs, endTs) {
    var raw = [];
    (points || []).forEach(function (p) {
      if (!p || p.length <= valIdx) return;
      var ts = Number(p[0]);
      if (!isFinite(ts)) return;
      var v = p[valIdx];
      raw.push({ ts: ts, v: (v == null || isNaN(v)) ? null : Number(v) });
    });
    var valid = raw.filter(function (p) { return p.v != null; });
    if (valid.length < 2) {
      return '<div class="dchart ' + cls + '">' +
        '<div class="dch-head"><div class="dch-name"><i></i>' + esc(title) + '</div></div>' +
        '<span class="dch-empty">' + (state.historyError ? '历史数据读取失败' : '进程历史积累中…') + '</span></div>';
    }
    var minV = Infinity, maxV = -Infinity, sum = 0;
    valid.forEach(function (p) { if (p.v < minV) minV = p.v; if (p.v > maxV) maxV = p.v; sum += p.v; });
    var stats = (mode === 'zero')
      ? ('平均 ' + fmt(sum / valid.length) + ' · 峰值 ' + fmt(maxV))
      : ('最低 ' + fmt(minV) + ' · 峰值 ' + fmt(maxV));
    var yMin, yMax;
    if (mode === 'zero') {
      yMin = 0;
      yMax = niceMax(Math.max(10, maxV * 1.15));
    } else if (maxV === minV) {
      var pad0 = Math.max(1, Math.abs(maxV) * 0.05);
      yMin = Math.max(0, minV - pad0);
      yMax = maxV + pad0;
    } else {
      var pad = (maxV - minV) * 0.18;
      yMin = Math.max(0, minV - pad);
      yMax = maxV + pad;
    }
    var t0 = Number(startTs), t1 = Number(endTs);
    if (!isFinite(t0) || !t0) t0 = raw.length ? raw[0].ts : (isFinite(t1) ? t1 - 86400 : 0);
    if (!isFinite(t1) || !t1) t1 = raw.length ? raw[raw.length - 1].ts : t0 + 86400;
    if (t1 <= t0) t1 = t0 + 1;
    var span = t1 - t0;
    function px(ts) { return clamp((ts - t0) / span * 300, 0, 300).toFixed(1); }
    function py(v) { return (60 - (v - yMin) / (yMax - yMin) * 54).toFixed(1); }
    // 超过 30 分钟视为缺测，断开不连线（与后端每 30 秒记录一次的口径一致）
    var segs = [], cur = [], prevTs = null;
    raw.forEach(function (p) {
      if (p.v == null) {
        if (cur.length) { segs.push(cur); cur = []; }
        prevTs = null;
        return;
      }
      if (prevTs != null && p.ts - prevTs > 1800) {
        if (cur.length) { segs.push(cur); cur = []; }
      }
      cur.push(p);
      prevTs = p.ts;
    });
    if (cur.length) segs.push(cur);
    var gid = 'dch-g-' + (++dchartSeq);
    var body = '';
    segs.forEach(function (sg) {
      if (sg.length === 1) {
        body += '<circle class="dch-dot" cx="' + px(sg[0].ts) + '" cy="' + py(sg[0].v) + '" r="1.8"/>';
        return;
      }
      var d = sg.map(function (p, idx) { return (idx ? 'L' : 'M') + px(p.ts) + ' ' + py(p.v); }).join(' ');
      body += '<path class="dch-area" fill="url(#' + gid + ')" d="' + d +
        ' L' + px(sg[sg.length - 1].ts) + ' 60 L' + px(sg[0].ts) + ' 60 Z"/>' +
        '<path class="dch-line" d="' + d + '"/>';
    });
    var tm = (t0 + t1) / 2;
    var alt = title + ' 近 24 小时走势，最低 ' + fmt(minV) + '，峰值 ' + fmt(maxV);
    return '<div class="dchart ' + cls + '"><div class="dch-head"><div class="dch-name"><i></i>' + esc(title) + '</div>' +
      '<div class="dch-stats">' + esc(stats) + '</div></div>' +
      '<div class="dch-body"><div class="dch-plot">' +
      '<svg viewBox="0 0 300 64" preserveAspectRatio="none" role="img" aria-label="' + esc(alt) + '">' +
      '<title>' + esc(alt) + '</title>' +
      '<defs><linearGradient id="' + gid + '" x1="0" y1="0" x2="0" y2="1">' +
      '<stop class="dch-grad-top" offset="0"/>' +
      '<stop class="dch-grad-bot" offset="1"/></linearGradient></defs>' +
      '<line class="dch-grid" x1="0" y1="6" x2="300" y2="6"/>' +
      '<line class="dch-grid" x1="0" y1="33" x2="300" y2="33"/>' +
      '<line class="dch-grid" x1="0" y1="60" x2="300" y2="60"/>' +
      body + '</svg>' +
      '</div><div class="dch-y"><span>' + esc(fmt(yMax)) + '</span><span>' + esc(fmt(yMin)) + '</span></div></div>' +
      '<div class="dch-x"><span>' + esc(timeLabel('24h', t0)) + '</span><span>' + esc(timeLabel('24h', tm)) + '</span><span>' + esc(timeLabel('24h', t1)) + '</span></div></div>';
  }
  function snapshotSizes() {
    var snap = state.snapshot || {};
    var host = snap.host || {};
    var memTotal = (snap.memory && snap.memory.total) || host.mem_total || 0;
    var cores = host.threads || host.cores || (snap.cpu && snap.cpu.logical) || 0;
    return { memTotal: memTotal, cores: cores, now: snap.ts || Math.floor(Date.now() / 1000) };
  }
  function coreUseText(cpuPct, cores) {
    if (cpuPct == null || isNaN(cpuPct) || !cores) return '单核 100% 口径';
    var v = Number(cpuPct) / 100;
    var txt = (v > 0 && v < 0.05) ? '不到 0.1' : fmtNum(v, 1);
    return txt + ' 个内核（共 ' + cores + ' 个）';
  }
  function renderDrawerCharts(data) {
    var el = byId('drawerCharts');
    if (!el) return;
    var kind = data.kind;
    if (kind !== 'process' && kind !== 'container') { el.innerHTML = ''; return; }
    var cpuVals = data.spark || [];
    var memVals = data.spark_mem || [];
    var hasCpu = cpuVals.some(function (v) { return v != null; });
    var hasMem = memVals.some(function (v) { return v != null; });
    var hist = (kind === 'process' && data.history) ? data.history : null;
    var hp = (hist && hist.points) || [];
    var hasHist = hp.length > 0;
    if (!hasCpu && !hasMem && !hasHist) { el.innerHTML = ''; return; }
    var now = data.now != null ? Number(data.now) : ((state.snapshot && state.snapshot.ts) || Math.floor(Date.now() / 1000));
    var pctFmt = function (v) { return fmtNum(v, 1) + '%'; };
    var html = '';
    if (hasCpu || hasMem) {
      html += dsecHtml('历史记录', '近 1 小时') +
        dchartHtml('内存', 'c-mem', memVals, fmtBytes, 'auto', now) +
        dchartHtml('CPU', 'c-cpu', cpuVals, pctFmt, 'zero', now);
    }
    if (kind === 'process') {
      var hrs = (hist && hist.hours) || 24;
      var hEnd = now;
      var hStart = hEnd - hrs * 3600;
      html += dsecHtml('24 小时进程历史', hasHist ? (hp.length + ' 个采样点 · 保留 7 天') : '积累中') +
        dchartTsHtml('内存', 'c-mem', hp, 2, fmtBytes, 'auto', hStart, hEnd) +
        dchartTsHtml('CPU', 'c-cpu', hp, 1, pctFmt, 'zero', hStart, hEnd);
    }
    el.innerHTML = html;
  }

  function containerLogsHtml(cl) {
    if (!cl) return '';
    var bits = [];
    if (cl.count != null) bits.push(cl.count + ' 行');
    if (cl.masked) bits.push(cl.masked + ' 行已掩码');
    if (cl.truncated) bits.push('仅显示最近部分');
    var head = dsecHtml('最近日志', bits.join(' · '));
    if (cl.available === false || cl.error) {
      return head + '<div class="dlogs-empty">' + esc(cl.error || '日志读取失败') + '</div>';
    }
    var lines = cl.lines || [];
    if (!lines.length) return head + '<div class="dlogs-empty">最近没有日志输出。</div>';
    return head + '<div class="dlogs" role="log" aria-label="最近日志">' + lines.map(function (ln) {
      return '<div class="dlog-line">' + esc(String(ln == null ? '' : ln)) + '</div>';
    }).join('') + '</div>';
  }
  function loadContainerLogs(id, tail) {
    var cid = String(id || '');
    if (!cid) return;
    if (state.admin === false) { showFlash('仅管理员可以查看容器日志'); return; }
    var wantTail = Number(tail) || 100;
    state.containerLogsId = cid;
    state.containerLogsLoading = true;
    if (drawerOpen && lastDrawerData && lastDrawerData.kind === 'container') renderDrawer(lastDrawerData);
    api('api/container/logs?id=' + encodeURIComponent(cid) + '&tail=' + encodeURIComponent(String(wantTail)), { timeout: 20000 })
      .then(function (res) {
        if (state.containerLogsId !== cid) return;
        res = res || {};
        res._cid = cid;
        state.containerLogs = res;
        state.containerLogsLoading = false;
        if (drawerOpen && lastDrawerData && lastDrawerData.kind === 'container') renderDrawer(lastDrawerData);
      }).catch(function (err) {
        if (state.containerLogsId !== cid) return;
        state.containerLogsLoading = false;
        if (err && err.status === 403) {
          state.admin = false;
          showFlash('仅管理员可以查看容器日志');
        } else {
          showFlash((err && err.message) || '读取容器日志失败');
        }
        if (drawerOpen && lastDrawerData && lastDrawerData.kind === 'container') renderDrawer(lastDrawerData);
      });
  }

  function setDrawerActions(html) {
    var act = byId('drawerActions');
    if (!act) return;
    if (html) {
      act.innerHTML = html;
      act.hidden = false;
    } else {
      act.innerHTML = '';
      act.hidden = true;
    }
  }

  function drawerDataSig(data) {
    try {
      var out = {};
      for (var k in data) {
        if (!Object.prototype.hasOwnProperty.call(data, k) || k === 'now') continue;
        out[k] = data[k];
      }
      return JSON.stringify(out);
    } catch (e) { return ''; }
  }
  function renderDrawer(data, opts) {
    if (!data) return;
    var aside = drawerEl ? $('.drawer', drawerEl) : null;
    var fp = aside ? captureFocusIn(aside) : null;
    var sc = aside ? aside.scrollTop : 0;
    var sig = drawerDataSig(data);
    if (opts && opts.live && sig && sig === drawerLastSig && lastDrawerData) {
      lastDrawerData = data;
      return;
    }
    lastDrawerData = data;
    drawerLastSig = sig;
    renderDrawerBody(data);
    if (aside) {
      if (fp) restoreFocusIn(aside, fp);
      aside.scrollTop = sc;
    }
  }

