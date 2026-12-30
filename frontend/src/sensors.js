  // ---------- 传感页 ----------

  var SENS_CATS = [
    { id: 'cpu', name: 'CPU' },
    { id: 'gpu', name: 'GPU' },
    { id: 'board', name: '主板' },
    { id: 'other', name: '其它' }
  ];
  var SENS_CAT_ORDER = {};
  SENS_CATS.forEach(function (c, i) { SENS_CAT_ORDER[c.id] = i; });
  var SENS_CAT_COLORS = {
    cpu: 'var(--temp)', gpu: 'var(--gpu)', board: 'var(--sys)', other: 'var(--disk)'
  };
  var SENS_DRIVE_COLORS = { hdd: 'var(--disk)', ssd: 'var(--net)', nvme: 'var(--mem)' };
  var SENS_PALETTE = [
    'var(--sens-1)', 'var(--sens-2)', 'var(--sens-3)', 'var(--sens-4)', 'var(--sens-5)',
    'var(--sens-6)', 'var(--sens-7)', 'var(--sens-8)', 'var(--sens-9)', 'var(--sens-10)'
  ];
  var SENS_AUX_RE = /\s*·\s*传感器\s*\d+$/;
  var SENS_VIS_KEY = 'maibo-sensor-vis';

  function loadSensVis() {
    if (state.sensVis) return state.sensVis;
    var map = {};
    try {
      var raw = localStorage.getItem(SENS_VIS_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          Object.keys(parsed).forEach(function (k) {
            if (typeof parsed[k] === 'boolean') map[k] = parsed[k];
          });
        }
      }
    } catch (e) {}
    state.sensVis = map;
    return map;
  }
  function saveSensVis() {
    try { localStorage.setItem(SENS_VIS_KEY, JSON.stringify(state.sensVis || {})); } catch (e) {}
  }
  function sensCatOf(it) {
    var kind = (it && it.kind) || '';
    var label = (it && it.label) || '';
    // ACPI 温区（「系统」「主板 N」）与旧历史里的残留标签不进入展示
    if (kind === 'system') return 'ignore';
    if (kind === 'cpu' || kind === 'core') return 'cpu';
    if (kind === 'disk' || kind === 'nvme') return 'drive';
    if (kind === 'gpu') return 'gpu';
    if (kind === 'board') return 'board';
    if (kind === 'other') return 'other';
    if (/^(系统|主板\s*\d+)$/.test(label)) return 'ignore';
    if (/^NVMe|^硬盘/.test(label)) return 'drive';
    if (/^(CPU|CCD|核心)/.test(label)) return 'cpu';
    if (/^GPU/.test(label)) return 'gpu';
    if (/^主板/.test(label)) return 'board';
    return 'other';
  }
  function sensFallbackName(label, kind) {
    // 0.1.22 及更早的旧历史 key / 旧快照没有 display_label，按同一规则兜底翻译
    var l = String(label || '');
    if (/^(mt79\d|mt76)/i.test(l)) return '无线网卡';
    if (/^(r8169|r8125|igc|igb|e1000)/i.test(l)) return '有线网卡';
    if (/^spd5118/i.test(l)) return '内存条';
    if (kind === 'other') return '其它温度传感器';
    return l;
  }
  function sensCmpLabel(a, b) {
    var la = String(a.label || ''), lb = String(b.label || '');
    if (a.cat === 'cpu' && b.cat === 'cpu') {
      var pa = la.indexOf('封装') !== -1 ? 0 : 1;
      var pb = lb.indexOf('封装') !== -1 ? 0 : 1;
      if (pa !== pb) return pa - pb;
    }
    try { return la.localeCompare(lb, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' }); }
    catch (e) { return la < lb ? -1 : (la > lb ? 1 : 0); }
  }
  function sensIsPrimary(it, peers) {
    var cat = it.cat;
    var label = it.label || '';
    if (cat === 'cpu') {
      var hasPkg = peers.some(function (p) { return p.label.indexOf('封装') !== -1; });
      if (hasPkg) return label.indexOf('封装') !== -1;
      return peers.indexOf(it) === 0;
    }
    if (cat === 'gpu') {
      if (peers.some(function (p) { return p.label === 'GPU 温度'; })) return label === 'GPU 温度';
      return peers.indexOf(it) === 0;
    }
    if (cat === 'board' || cat === 'other') {
      // 磁贴取该类当前最高温，默认可见曲线也选同一项，保证读数与曲线同源
      var best = null;
      peers.forEach(function (p) {
        if (p.temp_c == null || isNaN(p.temp_c)) return;
        if (!best || Number(p.temp_c) > Number(best.temp_c)) best = p;
      });
      if (best) return best === it;
    }
    return peers.indexOf(it) === 0;
  }
  function sensDriveInfo(e, ctx) {
    var name = e.disk || '';
    var label = e.label || '';
    if (!name) {
      var m = label.match(/^硬盘\s*·\s*(.+)$/);
      if (!m) m = label.match(/^NVMe\s*·\s*([^·]+?)(?:\s*·|$)/);
      if (m) name = String(m[1]).trim();
    }
    var meta = null;
    var disks = (ctx && ctx.storage && ctx.storage.disks) || [];
    disks.forEach(function (d) {
      if (!meta && d && String(d.name || '') === name) meta = d;
    });
    var type;
    if (meta) type = diskKindOf(meta);
    else if (e.kind === 'nvme' || /^NVMe/.test(label) || /nvme/i.test(name)) type = 'nvme';
    else if (e.kind === 'disk') type = 'hdd';
    else type = 'ssd';
    var typeName = type === 'hdd' ? '机械硬盘' : (type === 'nvme' ? 'NVMe 固态' : '固态硬盘');
    var arrName = (meta && meta.array) || null;
    var arrLevel = '';
    var arrSingle = false;
    var arrLabel = '';
    if (arrName) {
      var arrays = (ctx && ctx.storage && ctx.storage.arrays) || [];
      arrays.forEach(function (a) {
        if (!a || String(a.name || '') !== String(arrName)) return;
        arrLevel = String(a.level || '');
        arrSingle = !!a.single_disk;
        arrLabel = String(a.raid_label || '');
      });
    }
    return {
      name: name,
      device: (meta && meta.device) || (name ? '/dev/' + name : ''),
      displayName: name || label.replace(/^(硬盘|NVMe)\s*·\s*/, '') || label,
      type: type,
      typeName: typeName,
      model: (meta && meta.model) ? String(meta.model) : '',
      sizeBytes: (meta && meta.size_bytes) ? Number(meta.size_bytes) : null,
      array: arrName,
      arrayLevel: arrLevel,
      arraySingle: arrSingle,
      arrayLabel: arrLabel,
      slot: (meta && meta.slot != null) ? meta.slot : null,
      system: !!(meta && meta.system),
      memberState: (meta && meta.member_state) ? String(meta.member_state) : '',
      faulty: !!(meta && meta.faulty),
      spare: !!(meta && meta.spare),
      asleep: diskAsleep(meta),
      tempSkipped: diskTempSkipped(meta),
      powerState: (meta && meta.power_state) ? String(meta.power_state) : ''
    };
  }
  function buildSensModel(ctx) {
    ctx = ctx || (state.snapshot && !state.snapshot.loading ? snapCtx(state.snapshot) : null);
    var se = (ctx && ctx.sensors) || {};
    var hist = state.history;
    var hasHist = !!(hist && hist.range === state.historyRange && hist.sensor_series);
    var map = {};
    (se.items || []).forEach(function (it) {
      if (!it || !it.label) return;
      if (SENS_AUX_RE.test(it.label)) return;
      var prev = map[it.label];
      if (!prev || (it.temp_c != null && (prev.temp_c == null || Number(it.temp_c) > Number(prev.temp_c)))) {
        map[it.label] = {
          label: it.label, display: it.display_label || '',
          kind: it.kind || '', temp_c: it.temp_c,
          disk: it.disk || null
        };
      }
    });
    if (hasHist) {
      Object.keys(hist.sensor_series).forEach(function (label) {
        if (SENS_AUX_RE.test(label)) return;
        if (!map[label]) {
          map[label] = {
            label: label, display: '',
            kind: hist.sensor_series[label].kind || '',
            temp_c: null, disk: null
          };
        }
      });
    }
    var coreMap = {}, driveMap = {};
    Object.keys(map).forEach(function (label) {
      var e = map[label];
      e.cat = sensCatOf(e);
      if (e.cat === 'ignore') return;
      if (!e.display) e.display = sensFallbackName(e.label, e.kind);
      e.hist = hasHist ? hist.sensor_series[e.label] : null;
      e.visible = false;
      if (e.cat === 'drive') driveMap[e.disk || label] = e;
      else coreMap[label] = e;
    });
    var entries = Object.keys(coreMap).map(function (k) { return coreMap[k]; });
    entries.sort(function (a, b) {
      var ca = SENS_CAT_ORDER[a.cat], cb = SENS_CAT_ORDER[b.cat];
      if (ca !== cb) return ca - cb;
      return sensCmpLabel(a, b);
    });
    var groups = {};
    entries.forEach(function (e) { (groups[e.cat] = groups[e.cat] || []).push(e); });
    var colorCursor = 0;
    Object.keys(groups).forEach(function (cid) {
      var peers = groups[cid];
      var nameCount = {};
      peers.forEach(function (e) {
        if (!e.display) e.display = sensFallbackName(e.label, e.kind);
        nameCount[e.display] = (nameCount[e.display] || 0) + 1;
      });
      var nameUsed = {};
      peers.forEach(function (e) {
        if (nameCount[e.display] > 1) {
          nameUsed[e.display] = (nameUsed[e.display] || 0) + 1;
          e.display = e.display + ' ' + nameUsed[e.display];
        }
      });
      peers.forEach(function (e, idx) {
        e.catIndex = idx;
        // 按稳定排序逐条取色：温度变化不会换色，同屏曲线彼此可区分
        e.color = SENS_PALETTE[colorCursor % SENS_PALETTE.length];
        colorCursor++;
      });
      peers.forEach(function (e) { e.primary = sensIsPrimary(e, peers); });
    });
    var visMap = loadSensVis();
    entries.forEach(function (e) {
      e.visible = (typeof visMap[e.label] === 'boolean') ? visMap[e.label] : e.primary;
    });
    var cats = [];
    SENS_CATS.forEach(function (c) {
      var items = groups[c.id] || [];
      if (!items.length) return;
      var maxItem = null, primaryItem = null;
      items.forEach(function (e) {
        if (e.primary) primaryItem = e;
        if (e.temp_c == null || isNaN(e.temp_c)) return;
        if (!maxItem || Number(e.temp_c) > Number(maxItem.temp_c)) maxItem = e;
      });
      var leadItem = primaryItem || items[0];
      cats.push({
        id: c.id, name: c.name,
        color: (leadItem && leadItem.color) || SENS_CAT_COLORS[c.id] || 'var(--ink-3)',
        items: items, maxItem: maxItem,
        on: items.some(function (e) { return e.visible; })
      });
    });
    var drives = Object.keys(driveMap).map(function (k) {
      var e = driveMap[k];
      var info = sensDriveInfo(e, ctx);
      e.driveType = info.type;
      e.typeName = info.typeName;
      e.diskName = info.displayName;
      e.diskMeta = info.name;
      e.diskDevice = info.device;
      e.diskModel = info.model;
      e.diskSize = info.sizeBytes;
      e.diskArray = info.array;
      e.diskArrayLevel = info.arrayLevel;
      e.diskArraySingle = info.arraySingle;
      e.diskArrayLabel = info.arrayLabel;
      e.diskSlot = info.slot;
      e.diskSystem = info.system;
      e.diskMemberState = info.memberState;
      e.diskFaulty = info.faulty;
      e.diskSpare = info.spare;
      e.diskAsleep = info.asleep;
      e.diskTempSkipped = info.tempSkipped;
      e.diskPowerState = info.powerState;
      e.display = e.label;
      e.driveColor = SENS_DRIVE_COLORS[info.type] || 'var(--disk)';
      e.color = e.driveColor;
      e.tier = driveTier(e.temp_c, info.type);
      e.thresholds = driveThresholds(info.type);
      return e;
    });
    drives.sort(function (a, b) {
      try { return String(a.diskName).localeCompare(String(b.diskName), 'zh-Hans-CN', { numeric: true, sensitivity: 'base' }); }
      catch (e) { return a.diskName < b.diskName ? -1 : (a.diskName > b.diskName ? 1 : 0); }
    });
    return {
      entries: entries, cats: cats, drives: drives,
      all: entries.concat(drives), hasHist: hasHist
    };
  }
  function sensEntryTier(e) {
    if (!e) return null;
    if (e.driveType) return e.tier || null;
    if (e.cat === 'cpu' || e.cat === 'gpu') return coreTempOver(e.temp_c) ? 'crit' : null;
    return null;
  }
  function sensRangeLabel() {
    return OV_RANGE_TXT[state.historyRange] || '';
  }
  function sensCatName(id) {
    for (var i = 0; i < SENS_CATS.length; i++) {
      if (SENS_CATS[i].id === id) return SENS_CATS[i].name;
    }
    return id || '';
  }
  function renderSensCats(model) {
    var host = byId('sensCats');
    if (!host) return;
    var cats = model.cats;
    var sig = cats.map(function (c) { return c.id + ':' + c.items.length; }).join('|');
    if (host.dataset.sig !== sig) {
      host.dataset.sig = sig;
      replaceHTML(host, cats.map(function (c) {
        return '<button type="button" class="tcat" data-sens-cat="' + esc(c.id) + '" style="--sc:' + c.color + '" aria-pressed="true">' +
          '<span class="tcat-k"><i></i>' + esc(c.name) + '</span>' +
          '<b class="tcat-v">—</b>' +
          '<span class="tcat-s">—</span>' +
          '</button>';
      }).join(''));
    }
    var byCat = {};
    cats.forEach(function (c) { byCat[c.id] = c; });
    $$('.tcat', host).forEach(function (btn) {
      var c = byCat[btn.dataset.sensCat];
      if (!c) return;
      btn.style.setProperty('--sc', c.color);
      var val = btn.querySelector('.tcat-v');
      var sub = btn.querySelector('.tcat-s');
      if (val) {
        val.textContent = c.maxItem ? fmtTemp(c.maxItem.temp_c) : '—';
        val.classList.toggle('is-hot', !!(c.maxItem && sensEntryTier(c.maxItem)));
      }
      if (sub) sub.textContent = c.maxItem ? String(c.maxItem.display || c.maxItem.label).replace(/^GPU\s*/, 'GPU ') : (c.items.length + ' 项');
      btn.classList.toggle('is-off', !c.on);
      btn.setAttribute('aria-pressed', c.on ? 'true' : 'false');
      btn.setAttribute('aria-label', (c.on ? '隐藏 ' : '显示 ') + c.name + ' 曲线 · ' + c.items.length + ' 个传感器');
    });
  }
  function renderSensChips(model) {
    var host = byId('sensChips');
    if (!host) return;
    var sig = model.entries.map(function (e) { return e.label + '@' + e.color + '@' + (e.display || ''); }).join('|');
    if (host.dataset.sig !== sig) {
      host.dataset.sig = sig;
      replaceHTML(host, model.entries.map(function (e) {
        return '<button type="button" class="sens-chip is-off" data-sens-toggle="' + esc(e.label) + '" data-sens-chip-cat="' + esc(e.cat || '') + '" style="--sc:' + e.color + '" aria-pressed="false">' +
          '<i class="sc-dot" aria-hidden="true"></i>' +
          '<span class="sc-name">' + esc(e.display || e.label) + '</span>' +
          '<b class="sc-val">—</b>' +
          '</button>';
      }).join(''));
    }
  }
  function syncSensChips(model) {
    var host = byId('sensChips');
    if (!host) return;
    var byLabel = {};
    model.entries.forEach(function (e) { byLabel[e.label] = e; });
    $$('.sens-chip', host).forEach(function (btn) {
      var e = byLabel[btn.dataset.sensToggle];
      if (!e) return;
      btn.classList.toggle('is-on', e.visible);
      btn.classList.toggle('is-off', !e.visible);
      btn.setAttribute('aria-pressed', e.visible ? 'true' : 'false');
      btn.dataset.sensChipCat = e.cat || '';
      btn.classList.toggle('is-hover', state.sensHover === e.label ||
        (!!state.sensHoverCat && e.cat === state.sensHoverCat));
      var val = btn.querySelector('.sc-val');
      if (val) {
        val.textContent = (e.temp_c != null && !isNaN(e.temp_c)) ? fmtTemp(e.temp_c) : '—';
        val.classList.toggle('is-hot', !!sensEntryTier(e));
      }
      var hint = e.visible ? '点击隐藏曲线' : '点击显示曲线';
      if (e.hist && e.hist.stats && e.hist.stats.points && e.hist.stats.avg != null) {
        var s = e.hist.stats;
        hint = sensRangeLabel() + ' 均 ' + fmtNum(s.avg, 1) + '°C · 峰 ' + fmtNum(s.max, 1) + '°C · 低 ' +
          fmtNum(s.min, 1) + '°C · ' + hint;
      } else if (state.history) {
        hint += ' · 历史积累中';
      } else if (state.historyError) {
        hint += ' · 历史读取失败';
      }
      btn.setAttribute('aria-label', (e.display || e.label) + ' · ' + hint);
    });
  }
