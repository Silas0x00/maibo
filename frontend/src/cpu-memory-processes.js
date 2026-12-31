  // ---------- CPU 页 ----------

  var GOVERNOR_LABELS = {
    powersave: '节能（动态调频）',
    performance: '性能',
    schedutil: '调度调速',
    ondemand: '按需',
    conservative: '保守',
    userspace: '用户态'
  };
  var CORE_TYPE_LABELS = { performance: '性能核', efficiency: '能效核' };

  function govLabel(g) {
    if (!g) return '—';
    return GOVERNOR_LABELS[g] || g;
  }

  function coreTypeLabel(t) {
    return CORE_TYPE_LABELS[t] || '';
  }

  function coreIdRange(ids) {
    var list = ids.slice().sort(function (a, b) { return a - b; });
    if (!list.length) return '';
    var out = [];
    var start = list[0], prev = list[0];
    for (var i = 1; i < list.length; i++) {
      if (list[i] === prev + 1) { prev = list[i]; continue; }
      out.push(start === prev ? String(start) : start + '–' + prev);
      start = prev = list[i];
    }
    out.push(start === prev ? String(start) : start + '–' + prev);
    return out.join('、');
  }

  function coreGovGroups(cores) {
    var byGov = {};
    var order = [];
    cores.forEach(function (c) {
      if (!c.governor) return;
      if (!byGov[c.governor]) { byGov[c.governor] = []; order.push(c.governor); }
      byGov[c.governor].push(Number(c.id));
    });
    var groups = order.map(function (g) { return { governor: g, ids: byGov[g] }; });
    groups.sort(function (a, b) { return Math.min.apply(null, a.ids) - Math.min.apply(null, b.ids); });
    return groups;
  }

  function renderCoreMeta(cores) {
    var meta = byId('cpuCoreMeta');
    if (!meta) return;
    var groups = coreGovGroups(cores || []);
    var govText = '';
    var govTitle = '';
    if (groups.length === 1) {
      govText = '调频策略：' + govLabel(groups[0].governor);
      govTitle = '策略标识：' + groups[0].governor;
    } else if (groups.length > 1) {
      govText = '调频策略：' + groups.map(function (g) {
        return '核 ' + coreIdRange(g.ids) + ' ' + govLabel(g.governor);
      }).join('；');
      govTitle = groups.map(function (g) {
        return '核 ' + coreIdRange(g.ids) + '：' + g.governor;
      }).join('；');
    }
    var hasType = (cores || []).some(function (c) {
      return c.core_type === 'performance' || c.core_type === 'efficiency';
    });
    var html = '';
    if (govText) {
      html += '<span class="coregov" title="' + esc(govTitle) + '"><span class="coregov-t">' + esc(govText) + '</span>' +
        '<button type="button" class="infoi" data-info="cpu_governor" aria-label="调频策略说明" aria-describedby="infoPop" aria-expanded="false"><svg class="ic" aria-hidden="true"><use href="#i-info"/></svg></button></span>';
    }
    if (hasType) {
      html += '<span class="corelegend" aria-label="核心类型图例">' +
        '<span class="ct ct-perf"><i></i>性能核</span>' +
        '<span class="ct ct-eff"><i></i>能效核</span></span>';
    }
    meta.hidden = !html;
    if (meta._html !== html) {
      meta._html = html;
      meta.innerHTML = html;
    }
  }

  function renderCoreBars(cores) {
    var host = byId('cpuCores');
    if (!host) return;
    var n = cores.length;
    if (!n) {
      host.innerHTML = '';
      host.removeAttribute('data-cols');
      host.dataset.sig = '';
      host.style.gridTemplateColumns = '';
      host.classList.remove('is-dense');
      return;
    }
    var cols = n <= 4 ? 4 : (n <= 8 ? 8 : 16);
    host.style.gridTemplateColumns = 'repeat(' + cols + ', minmax(0, 1fr))';
    host.dataset.cols = String(cols);
    host.classList.toggle('is-dense', n > 16);
    var sig = cores.map(function (c) { return String(c.id); }).join(',');
    if (host.dataset.sig !== sig) {
      if (popTrigger && popTrigger.classList && popTrigger.classList.contains('corecell')) closePop(true);
      replaceHTML(host, cores.map(function (c, idx) {
        var bits = ['核 ' + c.id];
        if (c.freq_mhz) bits.push(fmtNum(c.freq_mhz, 0) + ' MHz');
        if (c.governor) bits.push(govLabel(c.governor));
        if (c.physical_core != null) bits.push('物理核 ' + c.physical_core);
        if (c.core_type) bits.push(coreTypeLabel(c.core_type));
        return '<button type="button" class="corecell" data-core="' + esc(c.id) +
          '" data-core-id="' + esc(c.id) + '" data-freq="' + esc(c.freq_mhz != null ? c.freq_mhz : '') +
          '" data-gov="' + esc(c.governor || '') + '"' +
          (c.physical_core != null ? ' data-physical-core="' + esc(c.physical_core) + '"' : '') +
          (c.core_type ? ' data-core-type="' + esc(c.core_type) + '"' : '') +
          ' data-sib="' + esc((c.siblings || []).join(',')) + '"' +
          ' style="--i:' + Math.min(idx, 15) + '" aria-describedby="infoPop" aria-expanded="false" aria-label="' + esc(bits.join(' · ')) + '">' +
          '<span class="coreval">—</span>' +
          '<span class="coreplot" aria-hidden="true"><i></i></span>' +
          '<span class="coreid">' + (n > 8 ? esc(c.id) : '核 ' + esc(c.id)) + '</span>' +
          '</button>';
      }).join(''));
      host.dataset.sig = sig;
    }
    var maxP = null;
    cores.forEach(function (c) {
      if (c.pct != null && (maxP == null || c.pct > maxP)) maxP = c.pct;
    });
    var cells = $$('.corecell', host);
    cores.forEach(function (c, idx) {
      var cell = cells[idx];
      if (!cell) return;
      var p = c.pct != null ? clamp(c.pct, 0, 100) : null;
      var pTxt = p == null ? '—' : Math.round(p) + '%';
      cell.style.setProperty('--h', (p == null ? 0 : (p > 0 ? Math.max(p, 1.5) : 0)).toFixed(1) + '%');
      cell.dataset.pct = p == null ? '' : p.toFixed(1);
      cell.dataset.freq = c.freq_mhz != null ? String(c.freq_mhz) : '';
      cell.dataset.gov = c.governor || '';
      if (c.physical_core != null) cell.dataset.physicalCore = String(c.physical_core);
      else delete cell.dataset.physicalCore;
      cell.dataset.sib = (c.siblings || []).join(',');
      if (c.core_type) cell.dataset.coreType = String(c.core_type);
      else delete cell.dataset.coreType;
      cell.classList.toggle('is-max', p != null && maxP != null && p === maxP);
      cell.classList.toggle('is-na', p == null);
      var v = $('.coreval', cell);
      if (v) v.textContent = pTxt;
      var al = '核 ' + c.id + ' · ' + (p == null ? '—' : fmtPct1(p));
      if (c.freq_mhz) al += ' · ' + fmtNum(c.freq_mhz, 0) + ' MHz';
      if (c.governor) al += ' · ' + govLabel(c.governor);
      if (c.physical_core != null) al += ' · 物理核 ' + c.physical_core;
      if (c.core_type) al += ' · ' + coreTypeLabel(c.core_type);
      cell.setAttribute('aria-label', al);
    });
    if (popEl && popTrigger && popTrigger.classList && popTrigger.classList.contains('corecell') &&
        cells.indexOf(popTrigger) !== -1 && popEl.classList.contains('on')) {
      // 保持打开中的读数与最新采样同步
      var fresh = popContentFor(popTrigger);
      if (fresh && popTitleEl && popBodyEl) {
        popTitleEl.textContent = fresh.title;
        popBodyEl.innerHTML = fresh.html;
        positionPop(popTrigger);
      }
    }
  }

  function renderCpu(ctx) {
    var cpu = ctx.cpu, h = ctx.host, procs = ctx.procs, boxes = ctx.boxes, sv = ctx.services;
    setText('cpuBig', cpu.pct != null ? String(Math.round(cpu.pct)) : '—');
    var load = cpu.load || [null, null, null];
    var sub = esc(h.cpu_model || 'CPU');
    if (h.cores) sub += ' · ' + h.cores + ' 核 ' + (h.threads || h.cores) + ' 线程';
    sub += ' · 当前负载 <b>' + esc(load[0] != null ? Number(load[0]).toFixed(2) : '—') + '</b>';
    if (cpu.iowait != null) sub += ' · IO 等待 <b>' + esc(fmtPct1(cpu.iowait)) + '</b>';
    setHTML('cpuSub', sub);

    var cores = cpu.cores || [];
    var n = cores.length;
    setText('cpuCoreCount', n ? n + ' 个逻辑核' : '—');
    renderCoreMeta(cores);
    renderCoreBars(cores);
    setText('cpuUptime', fmtUptimeShort(h.uptime));
    setText('cpuObserved', fmtUptimeShort(ctx.totals.observed_runtime_seconds));
    setText('cpuBootAt', h.boot_time ? fmtDateTime(h.boot_time) : '—');
    var freqVals = [];
    cores.forEach(function (c) {
      if (c.freq_mhz != null && !isNaN(c.freq_mhz)) freqVals.push(Number(c.freq_mhz));
    });
    var footTxt = '—';
    if (freqVals.length) {
      var fmin = Math.min.apply(null, freqVals);
      var fmax = Math.max.apply(null, freqVals);
      footTxt = (fmax - fmin >= 1)
        ? ('各核频率 ' + fmtNum(fmin, 0) + '–' + fmtNum(fmax, 0) + ' MHz')
        : ('当前频率 ' + fmtNum(fmin, 0) + ' MHz');
    } else if (cpu.freq_mhz) {
      footTxt = '当前频率 ' + fmtNum(cpu.freq_mhz, 0) + ' MHz';
    }
    setText('cpuCoresFoot', footTxt);

    setText('cpuUser', fmtPct1(cpu.user));
    setText('cpuSys', fmtPct1(cpu.system));
    setText('cpuLoad', load[0] != null ? Number(load[0]).toFixed(2) : '—');
    setText('cpuLoadSub', (load[1] != null || load[2] != null)
      ? ('5 分钟 ' + fmtNum(load[1], 2) + ' · 15 分钟 ' + fmtNum(load[2], 2))
      : '1 / 5 / 15 分钟');
    var cpuTemp = ctx.sensors.cpu_package != null ? ctx.sensors.cpu_package : ctx.sensors.cpu_max;
    setText('cpuTemp', fmtTemp(cpuTemp));
    setText('cpuProcCount', procs.total != null ? String(procs.total) : '—');
    var psub = [];
    if (boxes.available) psub.push((boxes.running || 0) + ' 容器');
    if (sv.available) psub.push((sv.count || 0) + ' 服务');
    setText('cpuProcSub', psub.length ? psub.join(' · ') : '—');

    // 最忙
    var best = null;
    if (boxes.available) {
      (boxes.items || []).forEach(function (c) {
        if (c.state !== 'running' || c.cpu_pct == null) return;
        if (!best || c.cpu_pct > best.cpu) best = { type: 'container', name: c.name, cpu: c.cpu_pct, mem: c.mem_bytes, threads: c.threads, id: c.id };
      });
    }
    (procs.top_cpu || []).forEach(function (p) {
      if (p.cpu_pct == null) return;
      if (!best || p.cpu_pct > best.cpu) best = { type: 'process', name: p.name, cpu: p.cpu_pct, mem: p.mem_bytes, threads: p.threads, id: p.pid };
    });
    var busiest = byId('cpuBusiest');
    if (best) {
      setText('cpuBusiestTitle', 'CPU 最忙 · ' + best.name);
      setText('cpuBusiestVal', fmtPct1(best.cpu));
      setText('cpuBusiestSub', '内存占用 ' + fmtBytes(best.mem) + (best.threads != null ? ' · ' + best.threads + ' 线程' : ''));
      if (busiest) {
        busiest.dataset.entity = best.type === 'container' ? ent('container', best.id) : ent('process', best.id);
        busiest.disabled = false;
        busiest.title = '';
      }
    } else {
      setText('cpuBusiestTitle', '最忙');
      setText('cpuBusiestVal', '—');
      setText('cpuBusiestSub', '—');
      if (busiest) {
        busiest.dataset.entity = '';
        busiest.disabled = true;
        busiest.title = '暂无进程或容器 CPU 数据';
      }
    }

    loadProcesses(false);
  }

  // ---------- 全部进程（按应用 / 程序分组，可展开子进程；CPU 页与内存页共用） ----------

  function procPanelKey() {
    return state.currentPage === 'memory' ? 'memory' : 'cpu';
  }

  function procPanelState(key) {
    var panels = state.procPanels || (state.procPanels = {});
    var k = key === 'memory' ? 'memory' : 'cpu';
    if (!panels[k]) {
      panels[k] = {
        sort: k === 'memory' ? 'mem' : 'cpu',
        data: null, at: 0, loading: false, error: '', expanded: {}, query: '', token: 0
      };
    }
    return panels[k];
  }

  function procCompare(a, b, sort) {
    sort = sort || procPanelState(procPanelKey()).sort || 'cpu';
    if (sort === 'mem') {
      return (b.mem_bytes || 0) - (a.mem_bytes || 0) ||
        (b.cpu_pct || 0) - (a.cpu_pct || 0) || (a.pid || 0) - (b.pid || 0);
    }
    if (sort === 'name') {
      var na = String(a.name || '').toLowerCase(), nb = String(b.name || '').toLowerCase();
      if (na < nb) return -1;
      if (na > nb) return 1;
      return (a.pid || 0) - (b.pid || 0);
    }
    return (b.cpu_pct || 0) - (a.cpu_pct || 0) ||
      (b.mem_bytes || 0) - (a.mem_bytes || 0) || (a.pid || 0) - (b.pid || 0);
  }

  function procGroupTree(items, sort) {
    var byPid = {}, children = {}, roots = [], seen = {}, out = [];
    (items || []).forEach(function (it) {
      if (it && it.pid != null) byPid[it.pid] = it;
    });
    (items || []).forEach(function (it) {
      if (!it || it.pid == null) return;
      var pp = it.ppid;
      if (pp && pp !== it.pid && byPid[pp]) {
        (children[pp] = children[pp] || []).push(it);
      } else {
        roots.push(it);
      }
    });
    var cmp = function (a, b) { return procCompare(a, b, sort); };
    roots.sort(cmp);
    Object.keys(children).forEach(function (k) { children[k].sort(cmp); });
    function walk(it, depth) {
      if (!it || seen[it.pid] || depth > 12) return;
      seen[it.pid] = true;
      var copy = {};
      for (var k in it) if (Object.prototype.hasOwnProperty.call(it, k)) copy[k] = it[k];
      copy._depth = depth;
      out.push(copy);
      (children[it.pid] || []).forEach(function (c) { walk(c, depth + 1); });
    }
    roots.forEach(function (r) { walk(r, 0); });
    (items || []).forEach(function (it) { if (it && !seen[it.pid]) walk(it, 0); });
    return out;
  }

  function procMultiGroups(data) {
    var groups = (data && data.groups) || [];
    var counts = {};
    ((data && data.items) || []).forEach(function (it) {
      var k = (it && it.group_key) || '';
      counts[k] = (counts[k] || 0) + 1;
    });
    return groups.filter(function (g) {
      var n = Object.prototype.hasOwnProperty.call(counts, g.key) ? counts[g.key] : Number(g.count || 0);
      return n > 1;
    });
  }

  function procGroupIconHtml(g) {
    var kind = (g && g.kind) || 'app';
    var label = (g && g.label) || '';
    var ref = (g && g.ref) || label;
    if (kind === 'container') {
      var c = containerByRef(ref);
      return procAvatarHtml(label, 'container', c ? (c.image || '') : '');
    }
    if (kind === 'service') return procAvatarHtml(ref, 'service');
    if (kind === 'kernel') return procAvatarHtml(label, 'kernel');
    return procAvatarHtml(ref || label, 'app');
  }

  function procGroupRootPid(items, sort) {
    var tree = procGroupTree(items || [], sort || 'cpu');
    for (var i = 0; i < tree.length; i++) {
      if ((tree[i]._depth || 0) === 0 && tree[i].pid != null) return tree[i].pid;
    }
    return (items && items.length) ? items[0].pid : null;
  }

  function procGroupEntity(g, items, sort) {
    if (!g) return '';
    var kind = g.kind || 'app';
    var label = String(g.label || '');
    var ref = String(g.ref || '');
    if (kind === 'container') {
      var c = containerByRef(ref) || containerByRef(label);
      return ent('container', (c && (c.id || c.short_id)) || ref || label);
    }
    if (kind === 'service') {
      var svc = (state.snapshot && state.snapshot.services) || {};
      var list = (svc.items || []).concat(svc.failed_items || []);
      for (var i = 0; i < list.length; i++) {
        var s = list[i] || {};
        var nm = String(s.name || '');
        var un = String(s.unit || '');
        if ((ref && (un === ref || nm === ref)) ||
            (label && (un === label || nm === label)) ||
            (ref && un && un === ref + '.service') ||
            (label && un && un === label + '.service')) {
          return ent('service', nm || un || ref || label);
        }
      }
    }
    var pid = procGroupRootPid(items, sort);
    return pid != null ? ent('process', pid) : '';
  }

  function procGroupLabelText(p) {
    var kind = (p && p.group_kind) || '';
    var raw = String((p && p.group_label) || '').trim();
    if (kind === 'kernel') return '内核线程';
    if (!raw) return '—';
    if (kind === 'container') {
      var m = raw.match(/^容器\s*(?:·\s*)?(.*)$/);
      var idOrName = (m && m[1]) ? m[1].trim() : '';
      if (!idOrName) return '容器';
      var c = containerByRef(idOrName) || containerByRef(raw);
      return '容器 · ' + ((c && c.name) ? c.name : idOrName);
    }
    if (kind === 'service') return '服务 · ' + raw.replace(/^服务\s*·\s*/, '');
    if (kind === 'app') return '应用 · ' + raw.replace(/^应用\s*·\s*/, '');
    return raw;
  }

  function procGroupsAllExpanded(ps, data) {
    var multi = procMultiGroups(data);
    var expanded = (ps && ps.expanded) || {};
    if (!multi.length) return false;
    for (var i = 0; i < multi.length; i++) {
      if (!expanded[multi[i].key]) return false;
    }
    return true;
  }

  function loadProcesses(force) {
    var key = procPanelKey();
    var ps = procPanelState(key);
    if (!force && ps.data && (Date.now() - ps.at) < 5000) {
      renderProcPanel(key);
      return;
    }
    if (ps.loading && !force) return;
    ps.loading = true;
    var token = ++ps.token;
    var sort = ps.sort || (key === 'memory' ? 'mem' : 'cpu');
    api('api/processes?sort=' + encodeURIComponent(sort)).then(function (res) {
      if (token !== ps.token) return;
      ps.loading = false;
      ps.data = res && typeof res === 'object' ? res : null;
      ps.at = Date.now();
      ps.error = '';
      renderProcPanel(key);
    }).catch(function (err) {
      if (token !== ps.token) return;
      ps.loading = false;
      ps.error = (err && err.message) || '读取进程列表失败';
      renderProcPanel(key);
    });
  }

  function setProcError(text, key) {
    var els = PROC_PANEL_IDS[key === 'memory' ? 'memory' : 'cpu'];
    var el = byId(els.error);
    if (!el) return;
    if (!text) {
      el.hidden = true;
      el.innerHTML = '';
      return;
    }
    var html = '<span>' + esc(text) + '</span><button type="button" class="sbtn" data-proc-retry="1">重试</button>';
    if (el._html !== html) { el._html = html; el.innerHTML = html; }
    el.hidden = false;
  }

  function renderProcList() {
    renderProcPanel(procPanelKey());
  }

  function renderProcPanel(key) {
    var pkey = key === 'memory' ? 'memory' : 'cpu';
    var ps = procPanelState(pkey);
    var els = PROC_PANEL_IDS[pkey];
    var host = byId(els.list);
    if (!host) return;
    setProcError(ps.error || '', pkey);
    var data = ps.data;
    if (!data) {
      var waitTxt = ps.error ? '读取进程列表失败，请重试' : '正在读取进程列表…';
      setHTMLCached(els.list, '<div class="gh-empty">' + esc(waitTxt) + '</div>');
      return;
    }
    var metaEl = byId(els.meta);
    var allItems = data.items || [];
    var groups = data.groups || [];
    var q = String(ps.query || '').trim().toLowerCase();
    var byGroup = {};
    allItems.forEach(function (it) {
      var k = it.group_key || '';
      (byGroup[k] = byGroup[k] || []).push(it);
    });
    var shownGroups = [];
    var shownCount = 0;
    groups.forEach(function (g) {
      var items = byGroup[g.key] || [];
      var labelHit = !q || String(g.label || '').toLowerCase().indexOf(q) !== -1;
      var visItems = items;
      if (q && !labelHit) {
        visItems = items.filter(function (it) {
          var nm = String(it.name || '').toLowerCase();
          if (nm.indexOf(q) !== -1) return true;
          var al = String(entityAliasOf('process', it.pid) || '').toLowerCase();
          if (al && al.indexOf(q) !== -1) return true;
          var pidTxt = String(it.pid);
          if (pidTxt === q || (q.length >= 2 && pidTxt.indexOf(q) === 0)) return true;
          return false;
        });
      }
      if (q && !labelHit && !visItems.length) return;
      shownGroups.push({ g: g, items: visItems });
      shownCount += visItems.length;
    });
    if (metaEl) {
      var totalTxt = data.total != null ? data.total : allItems.length;
      var sortTxt = ps.sort === 'mem' ? '按内存排序' : (ps.sort === 'name' ? '按名称排序' : '按 CPU 排序');
      metaEl.textContent = '按应用 / 程序分组 · 共 ' + totalTxt + ' 个进程' +
        (q ? ' · 匹配 ' + shownCount + ' 个' : '') + ' · ' + sortTxt + ' · 点箭头展开子进程';
    }
    var expandBtn = byId(els.expand);
    if (expandBtn) {
      var multiGroups = procMultiGroups(data);
      var allOpen = procGroupsAllExpanded(ps, data);
      var btnTxt = allOpen ? '全部收起' : '全部展开';
      if (expandBtn.textContent !== btnTxt) expandBtn.textContent = btnTxt;
      expandBtn.disabled = !multiGroups.length;
      expandBtn.setAttribute('aria-pressed', allOpen ? 'true' : 'false');
    }
    if (!shownGroups.length) {
      var empty = q ? '没有匹配的进程或应用' : (allItems.length ? '没有可显示的进程' : '暂未获取进程列表');
      setHTMLCached(els.list, '<div class="gh-empty">' + esc(empty) + '</div>');
      return;
    }
    var cores = (state.snapshot && state.snapshot.host) ? (state.snapshot.host.threads || state.snapshot.host.cores) : null;
    var primaryMem = ps.sort === 'mem' || (ps.sort === 'name' && pkey === 'memory');
    var maxGroupMem = 0, maxItemMem = 0;
    if (primaryMem) {
      groups.forEach(function (g) { maxGroupMem = Math.max(maxGroupMem, Number(g.mem_bytes) || 0); });
      allItems.forEach(function (it) { maxItemMem = Math.max(maxItemMem, Number(it.mem_bytes) || 0); });
    }
    var firstHead = primaryMem ? '内存' : 'CPU';
    var secondHead = primaryMem ? 'CPU' : '内存';
    var html = '<div class="pl-head" aria-hidden="true"><span>应用 / 进程</span><span class="pl-num">' + firstHead + '</span><span class="pl-num">' + secondHead + '</span><span class="pl-num">线程</span></div>';
    shownGroups.forEach(function (pair) {
      var g = pair.g, items = pair.items;
      var rawItems = byGroup[g.key] || [];
      var rawCount = rawItems.length || Number(g.count || 0);
      var groupIcon = procGroupIconHtml(g);
      var groupThreads = g.threads != null ? Number(g.threads) : 0;
      if (g.threads == null) {
        rawItems.forEach(function (it) { groupThreads += Number(it.threads) || 0; });
      }
      var gCpuW = g.cpu_pct != null ? cpuBarPct(g.cpu_pct, cores) : 0;
      var gMemW = maxGroupMem > 0 ? clamp((Number(g.mem_bytes) || 0) / maxGroupMem * 100, 0, 100) : 0;
      var gCells;
      if (primaryMem) {
        gCells = '<span class="pg-num tbar c-mem"><i><u style="width:' + gMemW.toFixed(1) + '%"></u></i><b>' + esc(fmtBytes(g.mem_bytes)) + '</b></span>' +
          '<span class="pg-num c-cpu">' + esc(g.cpu_pct != null ? fmtPct1(g.cpu_pct) : '—') + '</span>';
      } else {
        gCells = '<span class="pg-num tbar c-cpu"><i><u style="width:' + gCpuW.toFixed(1) + '%"></u></i><b>' + esc(g.cpu_pct != null ? fmtPct1(g.cpu_pct) : '—') + '</b></span>' +
          '<span class="pg-num">' + esc(fmtBytes(g.mem_bytes)) + '</span>';
      }
      gCells += '<span class="pg-num pg-n" title="组内线程合计">' + esc(String(groupThreads)) + '</span>';
      if (rawItems.length === 1) {
        var p0 = rawItems[0];
        var flatLabel = entityLabelOf('process', p0.pid, g.label || p0.name || '');
        html += '<div class="pg-row is-flat" data-entity="' + esc(ent('process', p0.pid)) + '" role="button" tabindex="0" aria-label="' +
          esc(flatLabel + ' PID ' + p0.pid + '，查看详情') + '">' +
          '<span class="pg-caret is-blank" aria-hidden="true"></span>' +
          groupIcon +
          '<span class="pg-name"><b>' + esc(flatLabel) + '</b>' +
          '<span class="pg-pid">PID ' + esc(p0.pid) + '</span>' +
          watchTagHtml('process', p0.pid) +
          '</span>' +
          gCells +
          '</div>';
        return;
      }
      var open = !!ps.expanded[g.key];
      var groupCount = rawCount || items.length;
      if (rawCount <= 1) {
        html += '<div class="pgroup-item" data-pgroup="' + esc(g.key) + '">' +
          '<div class="pg-row is-static">' +
          '<span class="pg-caret is-blank" aria-hidden="true"></span>' +
          groupIcon +
          '<span class="pg-name"><b>' + esc(g.label || g.key) + '</b>' +
          '<span class="pg-count">' + groupCount + ' 个进程</span></span>' +
          gCells +
          '</div></div>';
        return;
      }
      var groupLabel = g.label || g.key;
      var groupEntity = procGroupEntity(g, rawItems, ps.sort || 'cpu');
      var rowAttrs = groupEntity
        ? ' data-entity="' + esc(groupEntity) + '" role="button" tabindex="0" aria-label="' + esc('查看 ' + groupLabel + ' 详情') + '"'
        : '';
      html += '<div class="pgroup-item' + (open ? ' is-open' : '') + '" data-pgroup="' + esc(g.key) + '">';
      html += '<div class="pg-row"' + rowAttrs + '>' +
        '<button type="button" class="pg-caret" data-proc-toggle="' + esc(g.key) + '" aria-expanded="' + (open ? 'true' : 'false') + '" aria-label="' +
        esc((open ? '收起 ' : '展开 ') + groupLabel + ' 的 ' + groupCount + ' 个进程') + '" title="' + esc(open ? '收起子进程' : '展开子进程') + '">' +
        '<svg class="ic" aria-hidden="true"><use href="#i-chev"/></svg></button>' +
        groupIcon +
        '<span class="pg-name"><b>' + esc(groupLabel) + '</b>' +
        '<span class="pg-count">' + groupCount + ' 个进程</span></span>' +
        gCells +
        '</div>';
      if (open) {
        var tree = procGroupTree(items, ps.sort || 'cpu');
        var gl = String(g.label || '').trim().toLowerCase();
        var mainPid = null;
        for (var ti = 0; ti < tree.length; ti++) {
          var tp = tree[ti];
          if ((tp._depth || 0) !== 0 || tp.pid == null) continue;
          if (!gl || String(tp.name || '').trim().toLowerCase() !== gl) continue;
          if (mainPid == null || Number(tp.pid) < Number(mainPid)) mainPid = tp.pid;
        }
        html += '<div class="pl-sub">' + tree.map(function (p) {
          var depth = p._depth || 0;
          var w = p.cpu_pct != null ? cpuBarPct(p.cpu_pct, cores) : 0;
          var mw = maxItemMem > 0 ? clamp((Number(p.mem_bytes) || 0) / maxItemMem * 100, 0, 100) : 0;
          var pCells;
          if (primaryMem) {
            pCells = '<span class="pl-num tbar c-mem"><i><u style="width:' + mw.toFixed(1) + '%"></u></i><b>' + esc(fmtBytes(p.mem_bytes)) + '</b></span>' +
              '<span class="pl-num">' + esc(p.cpu_pct != null ? fmtPct1(p.cpu_pct) : '—') + '</span>';
          } else {
            pCells = '<span class="pl-num tbar c-cpu"><i><u style="width:' + w.toFixed(1) + '%"></u></i><b>' + esc(p.cpu_pct != null ? fmtPct1(p.cpu_pct) : '—') + '</b></span>' +
              '<span class="pl-num">' + esc(fmtBytes(p.mem_bytes)) + '</span>';
          }
          pCells += '<span class="pl-num">' + esc(p.threads != null ? String(p.threads) : '—') + '</span>';
          var sameName = mainPid != null && !!gl && String(p.name || '').trim().toLowerCase() === gl;
          var pName = sameName
            ? (p.pid === mainPid ? '主进程' : '子进程')
            : entityLabelOf('process', p.pid, p.name || '');
          return '<div class="pl-row" data-entity="' + esc(ent('process', p.pid)) + '" role="button" tabindex="0" style="--depth:' + depth + '" aria-label="' +
            esc(pName + ' PID ' + p.pid + '，查看详情') + '">' +
            '<span class="pl-name">' +
            (depth ? '<span class="pl-branch" aria-hidden="true">↳</span>' : '') +
            procAvatarHtml(p.name, false) +
            '<span class="pl-pname">' + esc(pName) + '</span>' +
            '<span class="tag">PID ' + esc(p.pid) + '</span>' +
            watchTagHtml('process', p.pid) +
            (!sameName && depth ? '<span class="pl-childtag">子进程</span>' : '') +
            '</span>' +
            pCells +
            '</div>';
        }).join('') + '</div>';
      }
      html += '</div>';
    });
    html += '<p class="proc-note">点击分组行查看服务 / 容器 / 主进程详情；点击左侧箭头展开 / 收起子进程；单进程应用与子进程直接点击查看详情。</p>';
    setHTMLCached(els.list, html);
  }

  function toggleProcGroup(key) {
    if (!key) return;
    var ps = procPanelState(procPanelKey());
    ps.expanded[key] = !ps.expanded[key];
    renderProcList();
  }

  function toggleProcExpandAll() {
    var ps = procPanelState(procPanelKey());
    var data = ps.data;
    if (!data) return;
    var multi = procMultiGroups(data);
    if (!multi.length) return;
    if (procGroupsAllExpanded(ps, data)) {
      ps.expanded = {};
    } else {
      var map = {};
      multi.forEach(function (g) { map[g.key] = true; });
      ps.expanded = map;
    }
    renderProcList();
  }

  function setProcSort(sort) {
    var key = procPanelKey();
    var ps = procPanelState(key);
    if (ps.sort === sort) return;
    ps.sort = sort;
    var seg = byId(PROC_PANEL_IDS[key].seg);
    if (seg) {
      $$('.seg', seg).forEach(function (b) {
        var on = b.dataset.procSort === sort;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      var lens = key === 'memory' ? memProcSortLens : procSortLens;
      if (lens) {
        var act = $('.seg.on', seg);
        if (act) lens.set(act, false);
      }
    }
    ps.expanded = {};
    loadProcesses(true);
  }

  // ---------- 内存页 ----------

  function renderMemory(ctx) {
    var mem = ctx.mem, parts = mem.parts || {}, total = mem.total || 0;
    setText('memBig', fmtGB(mem.used));
    var subTxt = '已使用，共 ' + fmtBytes(mem.total) + ' · <b>' + fmtPct0(mem.pct) + '</b>';
    setHTML('memSub', subTxt);
    setText('memTotalSmall', '共 ' + fmtBytes(mem.total));

    var stack = byId('memStack');
    var legend = byId('memLegend');
    var cats = [
      { id: 'app', label: '应用', color: 'var(--mem)', v: parts.app },
      { id: 'cache', label: '缓存', color: 'var(--cpu)', v: parts.cache },
      { id: 'shared', label: '共享', color: 'var(--temp)', v: parts.shared },
      { id: 'slab', label: '内核 Slab', color: 'var(--disk)', v: parts.slab },
      { id: 'idle', label: '空闲', color: 'var(--ring-track)', v: parts.idle }
    ];
    function memPctText(c) {
      return total > 0 && c.v != null ? Math.round(Number(c.v) / total * 100) + '%' : '—';
    }
    function memAttrs(c) {
      var valTxt = fmtBytes(c.v);
      var pctTxt = memPctText(c);
      return ' data-memcat="' + c.id + '" data-memlabel="' + esc(c.label) + '"' +
        ' data-memval="' + esc(valTxt) + '" data-mempct="' + esc(pctTxt) + '"' +
        ' tabindex="0" role="button" aria-describedby="infoPop" aria-expanded="false" aria-label="' + esc(c.label + ' ' + valTxt + ' ' + pctTxt + '，查看说明') + '"';
    }
    if (stack) {
      if (total > 0) {
        replaceHTML(stack, cats.map(function (c) {
          var flex = c.v != null ? Math.max(0, Number(c.v)) / GB : 0;
          var bg = c.id === 'idle' ? c.color
            : 'linear-gradient(90deg,color-mix(in srgb,' + c.color + ' 42%,transparent),' + c.color + ')';
          return '<i' + memAttrs(c) + ' style="flex:' + flex.toFixed(3) + ' 1 0;background:' + bg + '"></i>';
        }).join(''));
      } else {
        replaceHTML(stack, '');
      }
    }
    if (legend) {
      if (total > 0) {
        replaceHTML(legend, cats.map(function (c) {
          var pctTxt = memPctText(c);
          return '<div class="tlrow"' + memAttrs(c) + '><i style="--tc:' + c.color + '"></i><span>' + esc(c.label) + '</span>' +
            '<b>' + esc(fmtBytes(c.v)) + '</b><em>' + esc(pctTxt) + '</em></div>';
        }).join(''));
      } else {
        replaceHTML(legend, '');
      }
    }
    if (activeMemCat) highlightMemCat(activeMemCat);

    var psi = mem.psi || {};
    var psiEl = byId('memPsiVal');
    if (psiEl) {
      psiEl.textContent = psi.status || '—';
      psiEl.classList.toggle('ok', psi.status === '正常');
    }
    var psiSub = psi.available
      ? ('压力值 ' + fmtNum(psi.some10, 2) + '%')
      : ('按可用内存估算（' + (psi.status || '—') + '）');
    setText('memPsiSub', psiSub);
    var pill = byId('memPsiPill');
    if (pill) {
      pill.className = 'pill ' + (psi.available ? 'ok' : 'warn');
      pill.innerHTML = '<i></i>' + (psi.available ? '系统直报' : '按可用内存估算');
    }
    setText('memPsiNote', psi.available
      ? '内存压力 · 由系统直接提供'
      : '内存压力 · 系统未提供，按可用内存估算');

    setText('memAvailVal', fmtBytes(mem.available));
    setText('memAvailSub', total ? '占总 ' + fmtPct0((mem.available || 0) / total * 100) : '—');
    setText('memSwapVal', mem.swap_used ? fmtBytes(mem.swap_used) : '0 B');
    setText('memSwapSub', mem.swap_total
      ? ('共 ' + fmtBytes(mem.swap_total) + ' · ' + fmtPct0((mem.swap_used || 0) / mem.swap_total * 100))
      : '未配置交换空间');

    // 占用最多
    var best = null;
    if (ctx.boxes.available) {
      (ctx.boxes.items || []).forEach(function (c) {
        if (c.state !== 'running' || c.mem_bytes == null) return;
        if (!best || c.mem_bytes > best.mem) best = { type: 'container', name: c.name, mem: c.mem_bytes, threads: c.threads, cpu: c.cpu_pct, id: c.id };
      });
    }
    (ctx.procs.top_mem || []).forEach(function (p) {
      if (p.mem_bytes == null) return;
      if (!best || p.mem_bytes > best.mem) best = { type: 'process', name: p.name, mem: p.mem_bytes, threads: p.threads, cpu: p.cpu_pct, id: p.pid };
    });
    var topBtn = byId('memTopBtn');
    if (best) {
      setText('memTopTitle', '占用最多 · ' + best.name);
      setText('memTopVal', fmtBytes(best.mem));
      setText('memTopSub', (best.threads != null ? best.threads + ' 线程 · ' : '') + '打开详情');
      if (topBtn) {
        topBtn.dataset.entity = best.type === 'container' ? ent('container', best.id) : ent('process', best.id);
        topBtn.disabled = false;
        topBtn.title = '';
      }
    } else {
      setText('memTopTitle', '占用最多');
      setText('memTopVal', '—');
      setText('memTopSub', '暂无数据');
      if (topBtn) {
        topBtn.dataset.entity = '';
        topBtn.disabled = true;
        topBtn.title = '暂无进程或容器内存数据';
      }
    }

    loadProcesses(false);
  }

