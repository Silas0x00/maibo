  // ---------- 容器与服务页 ----------

  function containerState(st) {
    if (st === 'running') return '运行中';
    if (st === 'exited') return '已停止';
    if (st === 'paused') return '已暂停';
    if (st === 'restarting') return '重启中';
    if (st === 'created') return '已创建';
    if (st === 'dead') return '异常';
    return st || '未知';
  }
  function containerStatusLabel(status, state) {
    var s = String(status || '').trim();
    var low = s.toLowerCase();
    if (low.indexOf('up') === 0) {
      if (low.indexOf('(healthy)') !== -1) return '运行中（健康）';
      if (low.indexOf('(unhealthy)') !== -1) return '运行中（异常）';
      if (low.indexOf('health: starting') !== -1) return '运行中（健康检查中）';
      return '运行中';
    }
    if (low.indexOf('exited') === 0) {
      var m = s.match(/\((\d+)\)/);
      return m ? ('已停止（退出码 ' + m[1] + '）') : '已停止';
    }
    if (low.indexOf('created') === 0) return '已创建';
    if (low.indexOf('paused') === 0) return '已暂停';
    if (low.indexOf('restarting') === 0) return '重启中';
    if (low.indexOf('dead') === 0) return '异常';
    if (low.indexOf('removal in progress') !== -1) return '删除中';
    if (state) return containerState(state);
    return s || '—';
  }
  function containerHealthLabel(h) {
    var s = String(h || '').toLowerCase();
    if (s === 'healthy') return '健康';
    if (s === 'unhealthy') return '异常';
    if (s === 'starting') return '检查中';
    if (!s) return '—';
    return h;
  }
  // 容器诊断最小集：OOM 终止 / 重启次数 / 健康检查异常（来自容器 inspect 白名单字段）
  function containerDiagTags(c) {
    if (!c) return '';
    var out = '';
    if (c.oom_killed === true) out += '<span class="tag c-diag" title="容器曾被内核 OOM 终止">OOM 终止</span>';
    if (c.restart_count != null && Number(c.restart_count) > 0) {
      out += '<span class="tag c-diag-warn" title="Docker 记录的重启次数">重启 ' + esc(String(c.restart_count)) + ' 次</span>';
    }
    var h = String(c.health || '').toLowerCase();
    if (h === 'unhealthy') out += '<span class="tag c-diag" title="健康检查未通过">健康异常</span>';
    else if (h === 'starting') out += '<span class="tag c-diag-warn" title="健康检查启动中">检查中</span>';
    return out ? '<span class="c-diags">' + out + '</span>' : '';
  }
  function powerStateLabel(v) {
    var s = String(v || '').trim();
    if (!s) return '—';
    if (/[\u4e00-\u9fff]/.test(s)) return s;
    var low = s.toLowerCase();
    if (low === 'active' || low === 'd0' || low === 'runtime-active' || low === 'on' || low === 'running') return '活跃';
    if (low === 'suspended' || low === 'd3' || low === 'd3cold' || low === 'runtime-suspended' || low === 'sleep' || low === 'sleeping') return '休眠';
    if (low === 'd3hot' || low === 'd1' || low === 'd2' || low === 'low-power' || low === 'low power') return '低功耗';
    if (low === 'unknown' || low === 'n/a') return '未知';
    if (low === 'unsupported') return '不支持';
    if (low === 'auto') return '自动';
    if (low === 'off' || low === 'disabled') return '关闭';
    if (low.indexOf('suspend') !== -1) return '休眠';
    if (low.indexOf('active') !== -1) return '活跃';
    return '未知';
  }
  function statePill(st) {
    if (st === 'running') return '<span class="pill ok"><i></i>运行中</span>';
    if (st === 'exited' || st === 'created' || st === 'dead') {
      return '<span class="pill no"><i></i>' + esc(containerState(st)) + '</span>';
    }
    return '<span class="pill warn"><i></i>' + esc(containerState(st)) + '</span>';
  }

  // 系统服务状态：按 systemd 的实际状态分别措辞，不一律写成「已暂停」
  function serviceStateLabel(st) {
    var s = String(st || '').toLowerCase();
    if (s === 'active' || s === 'running') return '运行中';
    if (s === 'failed') return '失败';
    if (s === 'activating') return '启动中';
    if (s === 'deactivating') return '停止中';
    if (s === 'inactive' || s === 'dead') return '已停止';
    return s ? String(st) : '—';
  }
  function serviceSubLabel(sub) {
    var s = String(sub || '').toLowerCase();
    if (s === 'running') return '运行中';
    if (s === 'failed') return '失败';
    if (s === 'exited') return '已退出';
    if (s === 'dead') return '已停止';
    if (s === 'auto-restart') return '自动重启中';
    if (s === 'start-limit-hit') return '启动次数超限';
    if (s === 'waiting') return '等待中';
    return s ? String(sub) : '—';
  }
  function serviceStatePill(st) {
    var s = String(st || '').toLowerCase();
    if (s === 'active') return '<span class="pill ok"><i></i>运行中</span>';
    if (s === 'failed') return '<span class="pill bad"><i></i>异常</span>';
    if (s === 'activating') return '<span class="pill warn"><i></i>启动中</span>';
    if (s === 'deactivating') return '<span class="pill warn"><i></i>停止中</span>';
    if (s === 'inactive' || s === 'dead') return '<span class="pill no"><i></i>已停止</span>';
    if (!s) return '<span class="pill no"><i></i>未知</span>';
    return '<span class="pill warn"><i></i>' + esc(s) + '</span>';
  }

  function applyBoxPanels() {
    $$('[data-boxpanel]').forEach(function (el) {
      el.hidden = el.dataset.boxpanel !== currentBoxTab;
    });
  }

  function switchBoxTab(name) {
    if (name === 'services' && !(state.snapshot && state.snapshot.services && state.snapshot.services.available)) {
      name = 'containers';
    }
    currentBoxTab = name;
    applyBoxPanels();
    if (name === 'catalog') loadCatalog(false);
    if (boxLens) {
      var activeBtn = document.querySelector('#boxTabs .seg[data-box="' + name + '"]');
      if (activeBtn) boxLens.set(activeBtn, true);
      else boxLens.refresh();
    }
  }

  function updateBoxTabs(ctx) {
    var boxAgg = aggPortRows(ctx.ports || []);
    var failedN = (ctx.services && ctx.services.failed_count) || 0;
    var catWarn = state.catalog && state.catalog.summary ? Number(state.catalog.summary.warn || 0) : 0;
    var labels = {
      boxTabContainers: '容器 ' + ((ctx.boxes && ctx.boxes.total) || ((ctx.boxes && ctx.boxes.items) || []).length),
      boxTabServices: '服务 ' + (ctx.services.count || 0) + (failedN ? ' · ' + failedN + ' 失败' : ''),
      boxTabPorts: '端口 ' + boxAgg.rows.length,
      boxTabCatalog: '目录' + (catWarn ? ' · ' + catWarn + ' 项留意' : '')
    };
    var changed = false;
    Object.keys(labels).forEach(function (id) {
      var el = byId(id);
      if (el && el.textContent !== labels[id]) { el.textContent = labels[id]; changed = true; }
    });
    var svcBtn = byId('boxTabServices');
    var svcAvail = !!ctx.services.available;
    if (svcBtn && svcBtn.hidden !== !svcAvail) {
      svcBtn.hidden = !svcAvail;
      changed = true;
      if (!svcAvail && currentBoxTab === 'services') {
        currentBoxTab = 'containers';
        applyBoxPanels();
        if (boxLens) boxLens.set(byId('boxTabContainers'), false);
      }
    }
    if (changed && boxLens) boxLens.refresh();
  }

  function renderContainers(ctx) {
    var ct = ctx.boxes, sv = ctx.services, ports = ctx.ports || [];
    var logical = ctx.host.threads || 1;
    setText('boxRunning', ct.available ? String(ct.running != null ? ct.running : 0) : '—');
    setText('boxSub', ct.available
      ? (ct.stopped ? ('另有 ' + ct.stopped + ' 个已停止') : ((ct.running || 0) ? '全部在运行' : '暂无容器'))
      : (ct.disabled ? '已在设置中关闭容器采集' : (ct.error || '容器读取不可用')));
    var failedSvc = sv.available ? (sv.failed_items || []) : [];
    setText('boxHeroSvc', sv.available ? String(sv.count || 0) : '—');
    setText('boxHeroSvcSub', sv.available
      ? (failedSvc.length ? ('系统服务 · ' + failedSvc.length + ' 个失败') : '运行中的系统服务')
      : '系统服务不可用');
    setText('boxLegendLimit', '容器合计 CPU（仅容器） · ' + logical + ' 核上限 ' + (logical * 100) + '%');
    var srcPill = byId('boxSrcPill');
    if (srcPill) {
      srcPill.className = 'pill ' + (ct.available ? 'ok' : (ct.disabled ? 'no' : 'warn'));
      srcPill.innerHTML = '<i></i>' + (ct.available ? '可用' : (ct.disabled ? '已关闭' : '不可用'));
    }

    // 侧栏端口：按 (port, proto) 聚合气泡，全部可点开端口抽屉（含未识别）
    var portAgg = aggPortRows(ports);
    var byPort = portAgg.rows;
    setText('boxHeroPorts', String(byPort.length));
    setText('boxHeroPortsSub', ports.length ? (ports.length + ' 条监听') : '暂未获取监听端口');
    setText('portsCount', byPort.length + ' 个端口');
    renderPortLegend('portCatLegend', byPort);
    var chips = byId('portChips');
    if (chips) {
      var portDup = {};
      byPort.forEach(function (g) {
        var k = String(g.port);
        portDup[k] = (portDup[k] || 0) + 1;
      });
      var chipHtml;
      if (!byPort.length) {
        chipHtml = '<span class="portbubble is-none">暂无监听端口</span>';
      } else {
        var overLimit = byPort.length > PORT_CHIPS_LIMIT && !portChipsExpanded;
        var shownP = overLimit ? byPort.slice(0, PORT_CHIPS_LIMIT) : byPort;
        chipHtml = shownP.map(function (g) {
          var owner = g.ownerInfo;
          var cat = portCategory(g);
          var title = cat.label + ' · ' + g.port + '/' + (g.proto || '') + ' ' + g.addressText + ' · ' + owner.label +
            ' · ' + g.usage + '（' + PORT_USAGE_NOTE + '）';
          var protoTag = portDup[String(g.port)] > 1
            ? '<em class="pb-proto">' + esc(String(g.proto || '').toLowerCase()) + '</em>' : '';
          var inner = '<b>' + esc(g.port) + protoTag + '</b><span>' + esc(owner.short) + '</span>';
          return '<button type="button" class="portbubble ' + cat.cls + '" data-entity="' + esc(g.entity) +
            '" title="' + esc(title + ' · 点击查看详情') + '">' + inner + '</button>';
        }).join('');
      }
      // 轮询内容未变时不重建气泡节点：避免按下 / 抬起跨重绘导致点击丢失
      if (chips._html !== chipHtml) {
        replaceHTML(chips, chipHtml);
        chips._html = chipHtml;
      }
    }
    var portToggleHtml = '';
    if (byPort.length > PORT_CHIPS_LIMIT) {
      var hiddenP = byPort.length - PORT_CHIPS_LIMIT;
      portToggleHtml = portChipsExpanded
        ? '<button type="button" class="link" data-port-toggle="1" aria-expanded="true" aria-controls="portChips">收起端口</button>'
        : '<button type="button" class="link" data-port-toggle="1" aria-expanded="false" aria-controls="portChips">展开其余 ' + hiddenP + ' 个端口</button>';
    }
    // 脚注：提示为纯文本，操作另起一组并指向下方明细卡；内容不变不重建节点
    setHTMLCached('portsFoot',
      '<span class="sf-meta">' + esc(portAgg.rows.length) + ' 个端口 · ' + esc(ports.length) + ' 条监听</span>' +
      '<div class="sf-row">' +
        '<span class="sf-hint">点击气泡查看详情</span>' +
        '<span class="sf-acts">' + portToggleHtml +
          '<button type="button" class="link sf-link" data-open-tab="ports" aria-controls="boxTableCard">查看端口明细' +
            '<svg class="ic" aria-hidden="true"><use href="#i-chev"/></svg></button>' +
        '</span>' +
      '</div>');

    // 指标
    setText('boxStatCpu', ct.available ? fmtPct1(ct.cpu_pct) : '—');
    setText('boxStatCpuSub', '单核 100% 口径 · ' + logical + ' 核上限 ' + (logical * 100) + '%');
    setText('boxStatMem', ct.available ? fmtBytes(ct.mem_bytes) : '—');
    var memTotal = ctx.host.mem_total || ctx.mem.total || 0;
    setText('boxStatMemSub', (ct.available && memTotal > 0 && ct.mem_bytes != null)
      ? ('占总 ' + fmtPct0(ct.mem_bytes / memTotal * 100)) : '—');

    // 最忙容器
    var top = null;
    if (ct.available) {
      (ct.items || []).forEach(function (c) {
        if (c.state !== 'running' || c.cpu_pct == null) return;
        if (!top || c.cpu_pct > top.cpu_pct) top = c;
      });
    }
    var topBtn = byId('boxTopBtn');
    if (top) {
      setText('boxTopTitle', 'CPU 最忙 · ' + top.name);
      setText('boxTopVal', fmtPct1(top.cpu_pct));
      setText('boxTopSub', '内存占用 ' + fmtBytes(top.mem_bytes) + (top.threads != null ? ' · ' + top.threads + ' 线程' : ''));
      if (topBtn) {
        topBtn.dataset.entity = ent('container', top.id);
        topBtn.disabled = false;
        topBtn.title = '';
      }
    } else {
      setText('boxTopTitle', '最忙');
      setText('boxTopVal', '—');
      setText('boxTopSub', ct.disabled ? '已关闭容器采集' : '暂无数据');
      if (topBtn) {
        topBtn.dataset.entity = '';
        topBtn.disabled = true;
        topBtn.title = ct.disabled ? '已在设置中关闭容器采集' : '暂无运行中的容器';
      }
    }

    // 详情面板：容器
    var boxEl = byId('boxContainers');
    if (boxEl) {
      var html = '<div class="trow t-th" aria-hidden="true"><span>名称</span><span class="tnum">CPU</span><span class="tnum">内存</span><span class="tnum">端口</span><span>状态</span></div>';
      var items = ct.available ? (ct.items || []) : [];
      if (!ct.available) {
        html += emptyRow(ct.disabled ? '已在设置中关闭容器采集。' : ('容器读取不可用：' + (ct.error || '未检测到 Docker 引擎')));
      } else if (!items.length) {
        html += emptyRow('Docker 引擎未返回容器。');
      } else {
        var cShown = items.slice(0, boxLimit('containers'));
        html += cShown.map(function (c) {
          var pub = [];
          (c.ports || []).forEach(function (p) { if (p.public && pub.indexOf(p.public) === -1) pub.push(p.public); });
          var cpuTxt = c.state === 'running' ? fmtPct1(c.cpu_pct) : '—';
          var w = c.state === 'running' && c.cpu_pct != null ? cpuBarPct(c.cpu_pct, logical) : 0;
          return '<div class="trow" data-entity="' + esc(ent('container', c.id)) + '" role="button" tabindex="0" title="' + esc(c.image || '') + '">' +
            '<span class="tname">' + procAvatarHtml(c.name, 'container', c.image) + entityDisplayHtml('container', c.id, c.name) + watchTagHtml('container', c.id) + '</span>' +
            '<span class="tnum tbar c-cpu"><i><u style="width:' + w.toFixed(1) + '%"></u></i><b title="' + esc(cpuTxt) + '">' + esc(cpuTxt) + '</b></span>' +
            '<span class="tnum">' + esc(c.state === 'running' || c.mem_bytes != null ? fmtBytes(c.mem_bytes) : '—') + '</span>' +
            '<span class="tnum">' + esc(pub.length ? pub.join(', ') : '—') + '</span>' +
            '<span>' + statePill(c.state) + containerDiagTags(c) + '</span></div>';
        }).join('');
        html += boxMoreHtml('containers', items.length, cShown.length);
      }
      replaceHTML(boxEl, html);
    }

    // 详情面板：服务（failed 单元置顶，即使不在运行列表中）
    var svcEl = byId('boxServices');
    if (svcEl) {
      var sh = '<div class="trow t-th" aria-hidden="true"><span>名称</span><span class="tnum">服务单元</span><span class="tnum">状态</span><span>说明</span></div>';
      var svcs = sv.available ? (sv.items || []) : [];
      if (!sv.available) {
        sh += emptyRow('系统服务列表不可用或无权查询。');
      } else {
        if (failedSvc.length) {
          sh += failedSvc.map(function (f) {
            var fnm = f.name || String(f.unit || '').replace(/\.service$/, '');
            return '<div class="trow is-failed" data-entity="' + esc(ent('service', fnm)) + '" role="button" tabindex="0">' +
              '<span class="tname">' + procAvatarHtml(fnm, 'service') + entityDisplayHtml('service', fnm, fnm) +
              watchTagHtml('service', fnm) + '<span class="tag c-diag">失败</span></span>' +
              '<span class="tnum" style="overflow:hidden;text-overflow:ellipsis">' + esc(f.unit || '—') + '</span>' +
              '<span class="tnum">' + serviceStatePill('failed') + '</span>' +
              '<span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="' + esc(f.desc || '') + '">' +
              esc(f.desc || 'systemd 报告该服务处于失败状态') + '</span></div>';
          }).join('');
        }
        if (!svcs.length && !failedSvc.length) {
          sh += emptyRow('没有正在运行的系统服务。');
        } else if (svcs.length) {
          var sShown = svcs.slice(0, boxLimit('services'));
          sh += sShown.map(function (s) {
            return '<div class="trow" data-entity="' + esc(ent('service', s.name)) + '" role="button" tabindex="0">' +
              '<span class="tname">' + procAvatarHtml(s.name, 'service') + entityDisplayHtml('service', s.name, s.name) +
              watchTagHtml('service', s.name) + '<span class="tag">系统服务</span></span>' +
              '<span class="tnum" style="overflow:hidden;text-overflow:ellipsis">' + esc(s.unit || '—') + '</span>' +
              '<span class="tnum">' + serviceStatePill(s.state) + '</span>' +
              '<span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="' + esc(s.desc || '') + '">' + esc(s.desc || '—') + '</span></div>';
          }).join('');
          sh += boxMoreHtml('services', svcs.length, sShown.length);
        }
      }
      replaceHTML(svcEl, sh);
    }

    // 详情面板：端口（按 (port, proto) 聚合监听地址，所有行可直接打开端口抽屉）
    var portEl = byId('boxPorts');
    if (portEl) {
      var ph = '<div class="trow t-th" aria-hidden="true"><span>端口</span><span>监听地址</span><span>归属</span><span>协议</span>' +
        '<span title="' + esc(PORT_USAGE_NOTE) + '">常见用途</span><span>状态</span></div>';
      if (!ports.length) {
        ph += emptyRow('暂未获取监听端口。');
      } else {
        ph += portAgg.rows.map(function (g) {
          var owner = g.ownerInfo;
          var cat = portCategory(g);
          var title = '端口 ' + g.port + '/' + g.proto + ' · ' + cat.label + ' · ' + g.addresses.join('、') + ' · ' +
            owner.label + ' · ' + g.usage + ' · ' + PORT_USAGE_NOTE + ' · 点击查看详情';
          return '<div class="trow ' + cat.cls + '" data-entity="' + esc(g.entity) + '" role="button" tabindex="0" title="' + esc(title) + '">' +
            '<span class="portnum"><i class="pcdot" aria-hidden="true"></i>' + esc(g.port) + '</span>' +
            '<span class="mono" title="' + esc(g.addresses.join('、')) + '">' + esc(g.addressText) + '</span>' +
            portOwnerCell(owner, g.owner) +
            '<span>' + esc(g.proto || '—') + '</span>' +
            '<span class="portuse" title="' + esc(PORT_USAGE_NOTE) + '">' + esc(g.usage) + '</span>' +
            '<span><span class="pill info"><i></i>监听</span></span></div>';
        }).join('');
      }
      replaceHTML(portEl, ph);
    }

    renderCatalogPanel();
    loadCatalog(false);
    updateBoxTabs(ctx);
    applyBoxPanels();
  }

  // ---------- 服务目录与配置体检（0.4.0） ----------

  function loadCatalog(force) {
    var now = Date.now();
    if (!force && state.catalog && (now - state.catalogAt) < 30000) {
      if (state.currentPage === 'containers') renderCatalogPanel();
      return;
    }
    if (state.catalogLoading && !force) return;
    state.catalogLoading = true;
    state.catalogError = '';
    var token = ++catalogToken;
    if (!state.catalog) renderCatalogPanel();
    api('api/catalog?df=1', { timeout: 20000 }).then(function (res) {
      if (token !== catalogToken) return;
      state.catalogLoading = false;
      state.catalog = res;
      state.catalogAt = Date.now();
      state.catalogError = '';
      if (state.currentPage === 'containers' && state.snapshot && !state.snapshot.loading) {
        renderCatalogPanel();
        updateBoxTabs(snapCtx(state.snapshot));
      }
    }).catch(function (err) {
      if (token !== catalogToken) return;
      state.catalogLoading = false;
      state.catalogError = (err && err.message) || '请求失败';
      if (state.currentPage === 'containers') renderCatalogPanel();
    });
  }

  function catalogFindingHtml(f) {
    var sev = f.severity === 'warn' ? 'warn' : 'info';
    var key = f.entity_key || '';
    var inner = '<span class="cat-fsev ' + sev + '"></span>' +
      '<span class="cat-fmain"><b>' + esc(f.name || '对象') + '</b><span>' + esc(f.label || '') + '</span></span>' +
      '<span class="cat-fkind">' + esc(f.scope === 'service' ? '服务' : '容器') + '</span>';
    if (key.indexOf('container:') === 0 || key.indexOf('service:') === 0) {
      return '<button type="button" class="cat-find is-' + sev + '" data-entity="' + esc(key) + '">' + inner + '</button>';
    }
    return '<div class="cat-find is-' + sev + '">' + inner + '</div>';
  }

  function catalogContainerRowHtml(c) {
    var cid = c.id;
    var label = entityLabelOf('container', cid, c.name || '');
    var shortImage = String(c.image || '').split('/').pop();
    var tags = watchTagHtml('container', cid);
    (c.issues || []).slice(0, 3).forEach(function (is) {
      tags += '<span class="tag ' + (is.severity === 'warn' ? 'c-diag' : 'c-diag-warn') + '">' + esc(is.label || '') + '</span>';
    });
    var cpu = c.state === 'running' && c.cpu_pct != null ? fmtPct1(c.cpu_pct) : '—';
    var mem = c.mem_bytes != null ? fmtBytes(c.mem_bytes) : '—';
    return '<button type="button" class="cat-row" data-entity="' + esc(ent('container', cid)) + '">' +
      '<span class="cat-row-name">' + procAvatarHtml(c.name || label, 'container', c.image || '') + '<b>' + esc(label) + '</b>' +
      (shortImage ? '<span class="tag" title="' + esc(c.image || '') + '">' + esc(shortImage) + '</span>' : '') +
      tags + '</span>' +
      '<span class="cat-row-meta">' + statePill(c.state) + '</span>' +
      '<span class="cat-row-num">' + esc(cpu) + ' · ' + esc(mem) + '</span></button>';
  }

  function catalogProjectHtml(g) {
    var heads = [];
    heads.push(esc(String(Number(g.running || 0)) + ' 运行'));
    if (g.stopped) heads.push(String(Number(g.stopped)) + ' 停止');
    if (g.cpu_pct) heads.push('CPU ' + fmtPct1(g.cpu_pct));
    if (g.mem_bytes) heads.push('内存 ' + fmtBytes(g.mem_bytes));
    var containers = g.containers || [];
    return '<div class="cat-proj">' +
      '<div class="cat-proj-head"><b>' + esc(g.label || '独立容器') + '</b><span>' + esc(heads.join(' · ')) + '</span></div>' +
      (containers.length ? containers.map(catalogContainerRowHtml).join('') : '<div class="cat-empty">没有容器。</div>') +
      '</div>';
  }

  function catalogServiceRowHtml(s) {
    var name = s.name || String(s.unit || '').replace(/\.service$/, '');
    var label = entityLabelOf('service', name, name);
    var res = s.resources || null;
    var resTxt = res
      ? ('CPU ' + fmtPct1(res.cpu_pct) + ' · 内存 ' + fmtBytes(res.mem_bytes) + ' · ' + Number(res.processes || 0) + ' 个进程')
      : '资源暂未获取';
    return '<button type="button" class="cat-row" data-entity="' + esc(ent('service', name)) + '">' +
      '<span class="cat-row-name">' + procAvatarHtml(name, 'service') + '<b>' + esc(label) + '</b><span class="tag">' + esc(s.unit || '—') + '</span>' +
      watchTagHtml('service', name) + '</span>' +
      '<span class="cat-row-meta">' + serviceStatePill(s.state) + '</span>' +
      '<span class="cat-row-num">' + esc(resTxt) + '</span></button>';
  }

  function catalogDfHtml(df) {
    if (!df || !df.available) return '';
    return '<div class="cat-df">' +
      '<div class="cat-df-head"><b>容器引擎占用</b><span>来自容器引擎统计</span></div>' +
      '<div class="cat-df-grid">' +
        '<span><em>镜像</em><b>' + Number(df.images_count || 0) + ' 个 · ' + esc(fmtBytes(df.images_bytes || 0)) + '</b></span>' +
        '<span><em>容器写入</em><b>' + Number(df.containers_count || 0) + ' 个 · ' + esc(fmtBytes(df.containers_bytes || 0)) + '</b></span>' +
        '<span><em>卷</em><b>' + Number(df.volumes_count || 0) + ' 个 · ' + esc(fmtBytes(df.volumes_bytes || 0)) + '</b></span>' +
        '<span><em>构建缓存</em><b>' + esc(fmtBytes(df.build_cache_bytes || 0)) + '</b></span>' +
      '</div>' +
      '<p class="cat-df-total">合计占用 <b>' + esc(fmtBytes(df.total_bytes || 0)) + '</b></p>' +
      '</div>';
  }

  function catalogFullHtml(cat) {
    var sum = cat.summary || {};
    var findings = cat.findings || [];
    var projects = cat.projects || [];
    var services = cat.services || [];
    var html = '<div class="cat-sum">' +
      '<div class="cat-stat"><em>Compose 项目</em><b>' + Number(sum.projects || 0) + '</b></div>' +
      '<div class="cat-stat"><em>容器</em><b>' + Number(sum.containers || 0) + '</b></div>' +
      '<div class="cat-stat"><em>系统服务</em><b>' + Number(sum.services || 0) + '</b></div>' +
      '<div class="cat-stat"><em>配置留意</em><b>' + Number(sum.warn || 0) + ' 项</b></div>' +
      '</div>';
    if (!cat.docker_available) {
      html += '<div class="cat-note">容器引擎不可用：' + esc(cat.docker_error || '未检测到 Docker 引擎') + '。下面只列出系统服务与配置检查结果。</div>';
    }
    html += catalogDfHtml(cat.docker_df);
    html += '<div class="cat-sec"><div class="cat-sec-head"><b>配置体检</b><span>' +
      Number(sum.warn || 0) + ' 项留意 · ' + Number(sum.info || 0) + ' 项建议</span></div>';
    if (!findings.length) {
      html += '<div class="cat-empty">没有发现明显的容器配置问题。</div>';
    } else {
      html += '<div class="cat-finds">' + findings.slice(0, 20).map(catalogFindingHtml).join('') + '</div>';
      if (findings.length > 20) html += '<p class="cat-note">仅显示前 20 项，共 ' + findings.length + ' 项。</p>';
    }
    html += '</div>';
    if (cat.docker_available && projects.length) {
      html += '<div class="cat-sec"><div class="cat-sec-head"><b>容器项目</b><span>' +
        Number(sum.containers || 0) + ' 个容器 · ' + Number(sum.cpu_pct || 0).toFixed(1) + '% CPU · ' +
        esc(fmtBytes(sum.mem_bytes || 0)) + '</span></div>' +
        projects.map(catalogProjectHtml).join('') + '</div>';
    }
    if (cat.services_available === false) {
      html += '<div class="cat-note">系统服务列表不可用或无权查询。</div>';
    } else if (services.length) {
      html += '<div class="cat-sec"><div class="cat-sec-head"><b>系统服务与资源</b><span>' +
        services.length + ' 个 · 资源按服务进程组汇总</span></div>' +
        '<div class="cat-proj">' + services.slice(0, 60).map(catalogServiceRowHtml).join('') + '</div></div>';
      if (services.length > 60) html += '<p class="cat-note">仅显示前 60 个服务，共 ' + services.length + ' 个。</p>';
    }
    return html;
  }

  function renderCatalogPanel() {
    var host = byId('boxCatalog');
    if (!host) return;
    var html = '';
    var cat = state.catalog;
    if (!cat) {
      if (state.catalogError) {
        html = '<div class="data-err"><span>读取失败：' + esc(state.catalogError) + '</span>' +
          '<button type="button" class="sbtn" data-catalog-retry="1">重试</button></div>';
      } else {
        html = '<div class="gh-empty">正在整理服务目录与配置体检…</div>';
      }
    } else {
      if (state.catalogError) {
        html += '<div class="data-err"><span>更新失败：' + esc(state.catalogError) + '，显示的是上一次读取结果</span>' +
          '<button type="button" class="sbtn" data-catalog-retry="1">重试</button></div>';
      }
      html += catalogFullHtml(cat);
    }
    if (host._html !== html) { host._html = html; host.innerHTML = html; }
  }

