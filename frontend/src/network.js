  // ---------- 网络页 ----------

  function ifaceDesc(i) {
    if (!i) return '—';
    var bits = [];
    if (i.connected) {
      var sp = fmtLinkSpeed(i);
      if (sp !== '—') bits.push(sp);
      bits.push('已连接');
    } else {
      bits.push('未连接');
    }
    if (i.wireless && i.signal_dbm != null) bits.push(fmtNum(i.signal_dbm, 0) + ' dBm');
    return bits.join(' · ');
  }

  var netBoxExpanded = {};
  var netProcCache = { at: 0, data: null, loading: false, error: '', token: 0 };

  function netBoxShortId(c) {
    return (c && (c.short_id || (c.id ? String(c.id).slice(0, 12) : ''))) || '';
  }

  function netProcGroupItems(shortId) {
    var data = netProcCache.data;
    if (!data) return null;
    var key = 'container:' + shortId;
    var out = [];
    (data.items || []).forEach(function (it) {
      if (it && it.group_key === key) out.push(it);
    });
    out.sort(function (a, b) {
      return (Number(b.cpu_pct) || 0) - (Number(a.cpu_pct) || 0) ||
        (Number(b.mem_bytes) || 0) - (Number(a.mem_bytes) || 0) ||
        (Number(a.pid) || 0) - (Number(b.pid) || 0);
    });
    return out;
  }

  function netBoxProcsMissing(shortId) {
    if (!netProcCache.data) return false;
    var items = netProcGroupItems(shortId);
    return !!(items && !items.length);
  }

  function netBoxSetBusiestEmpty(titleEl, subEl, btn) {
    var chip = byId('netBoxBusiestChip');
    if (chip) {
      chip.className = 'chip scchip is-entity';
      chip.style.removeProperty('--brand-l');
      chip.style.removeProperty('--brand-d');
      chip.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#i-box"/></svg>';
    }
    if (titleEl) { titleEl.textContent = '最忙的容器应用'; titleEl.title = '最忙的容器应用'; }
    if (btn) { btn.disabled = true; btn.dataset.entity = ''; }
    setText('netBoxBusiestVal', '—');
    if (subEl) { subEl.textContent = '暂无数据'; subEl.title = ''; }
  }

  function rerenderNetBoxes() {
    if (state.snapshot && !state.snapshot.loading) renderNetBoxes(snapCtx(state.snapshot));
  }

  function loadNetProcs() {
    var cache = netProcCache;
    if (cache.loading) return;
    cache.loading = true;
    cache.error = '';
    var token = ++cache.token;
    rerenderNetBoxes();
    api('api/processes?sort=cpu').then(function (res) {
      if (token !== cache.token) return;
      cache.loading = false;
      cache.at = Date.now();
      cache.data = res && typeof res === 'object' ? res : null;
      cache.error = '';
      rerenderNetBoxes();
    }).catch(function (err) {
      if (token !== cache.token) return;
      cache.loading = false;
      cache.error = (err && err.message) || '读取进程列表失败';
      rerenderNetBoxes();
    });
  }

  function toggleNetBoxGroup(shortId) {
    if (!shortId) return;
    if (netBoxExpanded[shortId]) {
      delete netBoxExpanded[shortId];
      rerenderNetBoxes();
      return;
    }
    netBoxExpanded[shortId] = true;
    if (!netProcCache.data || (Date.now() - netProcCache.at) > 5000) {
      if (netProcCache.loading) rerenderNetBoxes();
      else loadNetProcs();
    } else {
      rerenderNetBoxes();
    }
  }

  function renderNetBoxes(ctx) {
    var host = byId('netBoxRows');
    if (!host) return;
    var boxes = ctx.boxes || {};
    var metaEl = byId('netBoxMeta');
    var btn = byId('netBoxBusiestBtn');
    var titleEl = byId('netBoxBusiestTitle');
    var subEl = byId('netBoxBusiestSub');
    if (boxes.disabled) {
      if (metaEl) metaEl.textContent = '已在设置中关闭容器采集';
      netBoxSetBusiestEmpty(titleEl, subEl, btn);
      if (subEl) subEl.textContent = '容器采集已关闭';
      host.innerHTML = emptyRow('已在设置中关闭容器与服务采集。');
      return;
    }
    if (!boxes.available) {
      if (metaEl) metaEl.textContent = '容器引擎不可用';
      netBoxSetBusiestEmpty(titleEl, subEl, btn);
      if (subEl) subEl.textContent = '容器引擎不可用';
      host.innerHTML = emptyRow('未检测到可用的容器引擎，无法统计容器应用网络流量。');
      return;
    }
    var items = (boxes.items || []).filter(function (c) { return c && c.state === 'running'; });
    items.sort(function (a, b) {
      var ha = a.net_rx_mbps != null || a.net_tx_mbps != null;
      var hb = b.net_rx_mbps != null || b.net_tx_mbps != null;
      if (ha !== hb) return ha ? -1 : 1;
      var da = (Number(a.net_rx_mbps) || 0) + (Number(a.net_tx_mbps) || 0);
      var db = (Number(b.net_rx_mbps) || 0) + (Number(b.net_tx_mbps) || 0);
      if (db !== da) return db - da;
      return String(a.name || '').localeCompare(String(b.name || ''));
    });
    var withNet = items.filter(function (c) { return c.net_rx_mbps != null || c.net_tx_mbps != null; });
    var top = withNet[0] || null;
    if (top) {
      var topTotal = (Number(top.net_rx_mbps) || 0) + (Number(top.net_tx_mbps) || 0);
      if (btn) {
        btn.dataset.entity = top.id ? ent('container', top.id) : '';
        btn.disabled = !top.id;
        btn.title = '查看 ' + (top.name || '容器') + ' 详情';
      }
      if (titleEl) { titleEl.textContent = '最忙的容器应用'; titleEl.title = '最忙的容器应用'; }
      setHTML('netBoxBusiestVal', fmtRateHtml(topTotal));
      var chip = byId('netBoxBusiestChip');
      var ic = procIconInfo(top.name || '', 'container', top.image || '');
      if (chip) {
        chip.className = 'chip scchip is-entity' + (ic.brand ? ' is-brand' : '');
        if (ic.brand) {
          chip.style.setProperty('--brand-l', ic.color);
          chip.style.setProperty('--brand-d', ic.dark || ic.color);
        } else {
          chip.style.removeProperty('--brand-l');
          chip.style.removeProperty('--brand-d');
        }
        chip.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#' + esc(ic.icon) + '"/></svg>';
      }
      if (subEl) {
        var tbits = [top.name || '容器'];
        tbits.push('↓ ' + fmtRate(top.net_rx_mbps));
        tbits.push('↑ ' + fmtRate(top.net_tx_mbps));
        if (top.threads != null) tbits.push(String(top.threads) + ' 个进程');
        subEl.textContent = tbits.join(' · ');
        subEl.title = tbits.join(' · ');
      }
    } else {
      netBoxSetBusiestEmpty(titleEl, subEl, btn);
      if (subEl) subEl.textContent = items.length ? '暂无网络统计' : '暂无数据';
    }
    if (!items.length) {
      if (metaEl) metaEl.textContent = '暂无可统计的容器';
      host.innerHTML = emptyRow('当前没有运行中的容器，或暂未获取容器列表。');
      return;
    }
    var missing = items.length - withNet.length;
    if (metaEl) {
      if (!withNet.length) {
        metaEl.textContent = '容器引擎未返回网络统计 · 全部运行中的容器 · 不提供主机进程级流量';
      } else if (missing > 0) {
        metaEl.textContent = '按当前速率排序 · ' + missing + ' 个容器暂无网络统计（刚启动或容器引擎未返回）· 不提供主机进程级流量';
      } else {
        metaEl.textContent = '按当前速率排序 · 全部运行中的容器 · 多进程可展开 · 不提供主机进程级流量';
      }
    }
    var maxRx = 0;
    items.forEach(function (c) {
      var v = c.net_rx_mbps != null ? Number(c.net_rx_mbps) : 0;
      if (v > maxRx) maxRx = v;
    });
    var head = '<div class="trow t-th" aria-hidden="true"><span>容器应用</span><span class="tnum">↓ 下载</span><span class="tnum">↑ 上传</span><span class="tnum">CPU</span><span class="tnum">内存</span><span class="tnum">进程</span></div>';
    var rows = items.map(function (c) {
      var sid = netBoxShortId(c);
      var rx = c.net_rx_mbps != null ? Number(c.net_rx_mbps) : null;
      var tx = c.net_tx_mbps != null ? Number(c.net_tx_mbps) : null;
      var pct = (rx != null && maxRx > 0) ? clamp(rx / maxRx * 100, 0, 100) : 0;
      var open = !!(sid && netBoxExpanded[sid]);
      var canExpand = !!(sid && Number(c.threads) > 1 && !netBoxProcsMissing(sid));
      var caretHtml = canExpand
        ? '<button type="button" class="bnet-caret" data-netbox-toggle="' + esc(sid) + '" aria-expanded="' + (open ? 'true' : 'false') + '" aria-label="' +
          esc((open ? '收起 ' : '展开 ') + (c.name || '容器') + ' 的进程') + '" title="' + esc(open ? '收起进程' : '展开进程') + '">' +
          '<svg class="ic" aria-hidden="true"><use href="#i-chev"/></svg></button>'
        : '<span class="bnet-caret is-blank" aria-hidden="true"></span>';
      var rowHtml = '<div class="trow bnet-row' + (open ? ' is-open' : '') + '" data-entity="' + esc(ent('container', c.id)) + '" role="button" tabindex="0" title="查看 ' + esc(c.name || '') + ' 详情">' +
        '<span class="bnet-main">' + caretHtml + procAvatarHtml(c.name, 'container', c.image) +
          '<span class="bnet-idcol"><b>' + esc(c.name || '—') + '</b><em>' + esc(c.image || '—') + '</em></span></span>' +
        '<span class="bnet-dl tnum"><b>' + esc(fmtRate(rx)) + '</b><i><u style="width:' + pct.toFixed(1) + '%"></u></i></span>' +
        '<span class="tnum">' + esc(fmtRate(tx)) + '</span>' +
        '<span class="tnum">' + esc(c.cpu_pct != null ? fmtPct1(c.cpu_pct) : '—') + '</span>' +
        '<span class="tnum">' + esc(fmtBytes(c.mem_bytes)) + '</span>' +
        '<span class="tnum">' + esc(c.threads != null ? String(c.threads) : '—') + '</span></div>';
      if (!open) return rowHtml;
      var kids = '';
      var pitems = netProcGroupItems(sid);
      if (netProcCache.loading && !pitems) {
        kids = '<div class="bnet-subnote">正在读取进程…</div>';
      } else if (netProcCache.error && !netProcCache.data) {
        kids = '<div class="bnet-subnote">读取进程失败：' + esc(netProcCache.error) + '（收起后重新展开可重试）</div>';
      } else if (!pitems || !pitems.length) {
        kids = '<div class="bnet-subnote">暂未获取该容器的进程明细</div>';
      } else {
        kids = pitems.map(function (p) {
          return '<div class="bnet-child">' +
            '<span class="bnet-cname">' + procAvatarHtml(p.name, 'process') +
              '<span class="pl-pname">' + esc(p.name || '—') + '</span>' +
              '<span class="tag">PID ' + esc(p.pid != null ? p.pid : '—') + '</span></span>' +
            '<span class="tnum">' + esc(p.cpu_pct != null ? fmtPct1(p.cpu_pct) : '—') + '</span>' +
            '<span class="tnum">' + esc(fmtBytes(p.mem_bytes)) + '</span>' +
            '</div>';
        }).join('');
      }
      return rowHtml + kids;
    }).join('');
    replaceHTML(host, head + rows);
  }

  function renderNetwork(ctx) {
    var net = ctx.net;
    var ifs = net.interfaces || [];
    var aggs = ifs.filter(function (i) { return i.aggregate !== false; });
    var slaveCount = ifs.length - aggs.length;
    setText('netBig', fmtRateNum(net.rx_mbps));
    setText('netBigUp', fmtRateNum(net.tx_mbps));
    setText('netLegendDown', fmtRate(net.rx_mbps));
    setText('netLegendUp', fmtRate(net.tx_mbps));
    var sub;
    if (ifs.length) {
      sub = (net.online_count || 0) + ' 个接口在线';
      if (slaveCount) sub += ' · ' + slaveCount + ' 个成员口已并入聚合';
      sub += ' · 下载与上传分开统计（bond 成员口不重复计入）';
    } else {
      sub = '未检测到网络接口';
    }
    var netSubEl = byId('netSub');
    if (netSubEl) {
      netSubEl.textContent = '下载和上传';
      netSubEl.title = sub;
    }

    setText('netIfOnline', (net.online_count || 0) + ' 个已连接');
    var ifList = byId('netIfList');
    if (ifList) {
      if (!ifs.length) {
        ifList.innerHTML = '<div class="ifrow"><b>—</b><span>未检测到网络接口</span><em>—</em></div>';
      } else {
        var listAggs = aggs.length ? aggs : ifs;
        var shown = listAggs.slice(0, 6);
        var ih = shown.map(function (i) {
          var desc = ifaceDesc(i);
          if (i.slaves && i.slaves.length) desc += ' · 聚合 ' + i.slaves.length + ' 口';
          return '<div class="ifrow"><b>' + esc(i.name) + '</b><span>' + esc(desc) + '</span><em>' + esc(i.ipv4 || i.ipv6 || '—') + '</em></div>';
        }).join('');
        if (listAggs.length > shown.length) {
          ih += '<div class="ifrow"><b>…</b><span>另有 ' + (listAggs.length - shown.length) + ' 个接口</span><em></em></div>';
        }
        ifList.innerHTML = ih;
      }
    }
    var dnsList = byId('netDnsList');
    if (dnsList) {
      var dns = net.dns || [];
      var dnsTxt = dns.length ? (dns.slice(0, 2).join(', ') + (dns.length > 2 ? ' 等 ' + dns.length + ' 个' : '')) : '—';
      dnsList.innerHTML = '<div class="ifrow"><b>网关</b><span>默认路由</span><em>' + esc(net.gateway || '—') + '</em></div>' +
        '<div class="ifrow"><b>DNS</b><span>系统解析</span><em title="' + esc(dns.join(', ')) + '">' + esc(dnsTxt) + '</em></div>';
    }
    var onlineNames = aggs.filter(function (i) { return i.connected; }).map(function (i) { return i.name; });
    setText('netFoot', (onlineNames.length ? '在线：' + onlineNames.join(' / ') : '无在线接口') + ' · 聚合口径：bond 成员口不重复计入');

    setText('netTodayDown', fmtBytes(net.today_rx_bytes));
    setText('netTodayDownSub', '自开机以来 ' + fmtBytes(net.boot_rx_bytes));
    setText('netTodayUp', fmtBytes(net.today_tx_bytes));
    setText('netTodayUpSub', '自开机以来 ' + fmtBytes(net.boot_tx_bytes));
    var week = net.week, month = net.month;
    function periodSub(p) {
      if (!p) return '历史积累中';
      var bits = '↓ ' + fmtBytes(p.rx_bytes) + ' · ↑ ' + fmtBytes(p.tx_bytes);
      if (p.enough === false) return '历史积累中 · ' + bits;
      return bits;
    }
    var weekTotal = week ? ((week.rx_bytes || 0) + (week.tx_bytes || 0)) : null;
    var monthTotal = month ? ((month.rx_bytes || 0) + (month.tx_bytes || 0)) : null;
    setText('netWeekVal', week ? fmtBytes(weekTotal) : '—');
    var weekSub = periodSub(week) + ' · 近 30 天 ' + (month ? fmtBytes(monthTotal) : '历史积累中');
    setText('netWeekSub', weekSub);
    var weekCard = byId('netWeekCard');
    if (weekCard) {
      weekCard.title = '过去 7 天：' + periodSub(week) + '；近 30 天：' + periodSub(month);
    }

    var busiest = net.busiest;
    setText('netBusiestTitle', '最忙的接口' + (busiest ? ' · ' + busiest.name : ''));
    setHTML('netBusiestVal', busiest ? fmtRateHtml(busiest.mbps) : '—');
    var bsub = busiest ? ifaceDesc(busiest) : '暂无数据';
    setText('netBusiestSub', bsub);
    var busiestBtn = byId('netBusiestBtn');
    if (busiestBtn) {
      busiestBtn.dataset.entity = (busiest && busiest.name) ? ent('iface', busiest.name) : '';
      busiestBtn.disabled = !(busiest && busiest.name);
      busiestBtn.title = (busiest && busiest.name) ? '' : '暂无网络接口数据';
    }

    var cardsEl = byId('netCards');
    if (cardsEl) {
      if (!ifs.length) {
        cardsEl.innerHTML = emptyRow('未检测到网络接口。');
      } else {
        var sortedIfs = ifs.slice().sort(function (a, b) {
          var aa = a.aggregate === false ? 1 : 0, ba = b.aggregate === false ? 1 : 0;
          if (aa !== ba) return aa - ba;
          var ac = a.connected ? 0 : 1, bc = b.connected ? 0 : 1;
          if (ac !== bc) return ac - bc;
          return String(a.name).localeCompare(String(b.name));
        });
        replaceHTML(cardsEl, sortedIfs.map(function (i) {
          var tags = [];
          if (i.aggregate === false) {
            tags.push('<span class="tag">从属' + (i.master ? ' · ' + esc(i.master) : '') + '</span>');
          } else if (i.slaves && i.slaves.length) {
            tags.push('<span class="tag">聚合 · ' + i.slaves.length + ' 个成员</span>');
          } else {
            tags.push('<span class="tag">独立</span>');
          }
          tags.push(i.connected
            ? '<span class="pill ok"><i></i>已连接</span>'
            : '<span class="pill no"><i></i>未连接</span>');
          var metaBits = [fmtLinkSpeed(i)];
          if (i.ipv4 || i.ipv6) metaBits.push(i.ipv4 || i.ipv6);
          if (i.mac) metaBits.push(i.mac);
          var errN = (i.rx_errors || 0) + (i.tx_errors || 0);
          var dropN = (i.rx_dropped || 0) + (i.tx_dropped || 0);
          var cumTxt = (i.rx_bytes != null || i.tx_bytes != null)
            ? ('自开机 ↓ ' + fmtBytes(i.rx_bytes) + ' · ↑ ' + fmtBytes(i.tx_bytes))
            : '自开机累计 —';
          var warn = (errN > 0 || dropN > 0)
            ? '<span class="nc-warn">错误 ' + errN + ' · 丢包 ' + dropN + '</span>'
            : '';
          return '<button type="button" class="netcard" data-entity="' + esc(ent('iface', i.name)) + '">' +
            '<span class="nc-head">' +
              '<span class="nc-name"><span class="nc-dot' + (i.connected ? ' is-on' : '') + '" aria-hidden="true"></span><span>' + esc(i.name) + '</span></span>' +
              '<span class="nc-tags">' + tags.join('') + '</span>' +
            '</span>' +
            '<span class="nc-rates">' +
              '<span><em>下载</em><b>' + fmtRateHtml(i.rx_mbps) + '</b></span>' +
              '<span><em>上传</em><b>' + fmtRateHtml(i.tx_mbps) + '</b></span>' +
            '</span>' +
            '<span class="nc-meta">' + esc(metaBits.join(' · ')) + '</span>' +
            '<span class="nc-foot"><span>' + esc(cumTxt) + '</span>' + warn + '</span>' +
          '</button>';
        }).join(''));
      }
    }

    // 已开放的端口：按 (port, proto) 聚合监听地址，所有行（含未识别）都可点开端口抽屉
    var ports = ctx.ports || [];
    var agg = aggPortRows(ports);
    renderPortLegend('netPortLegend', agg.rows);
    setText('netOpenPortsMeta', ports.length
      ? (agg.rows.length + ' 个端口 · ' + ports.length + ' 条监听 · 点击行查看详情')
      : '暂无监听端口');
    var ph = '<div class="trow t-th" aria-hidden="true"><span>端口</span><span>监听地址</span><span>归属</span><span>协议</span>' +
      '<span title="' + esc(PORT_USAGE_NOTE) + '">常见用途</span><span>状态</span></div>';
    if (!ports.length) {
      ph += emptyRow('暂未获取监听端口。');
    } else {
      ph += agg.rows.map(function (g) {
        var owner = g.ownerInfo;
        var cat = portCategory(g);
        var title = '端口 ' + g.port + '/' + g.proto + ' · ' + cat.label + ' · ' + g.addressText + ' · ' + owner.label +
          ' · ' + g.usage + ' · ' + PORT_USAGE_NOTE + ' · 点击查看详情';
        return '<div class="trow ' + cat.cls + '" data-entity="' + esc(g.entity) + '" role="button" tabindex="0" title="' + esc(title) + '">' +
          '<span class="portnum"><i class="pcdot" aria-hidden="true"></i>' + esc(g.port) + '</span>' +
          '<span class="mono" title="' + esc(g.addresses.join('、')) + '">' + esc(g.addressText) + '</span>' +
          portOwnerCell(owner, g.owner) +
          '<span>' + esc(g.proto || '—') + '</span>' +
          '<span class="portuse" title="' + esc(PORT_USAGE_NOTE) + '">' + esc(g.usage) + '</span>' +
          '<span><span class="pill info"><i></i>监听</span></span></div>';
      }).join('');
    }
    setHTML('netOpenPorts', ph);
    renderNetBoxes(ctx);
  }

  var PORT_COMMON = {
    22: 'SSH（远程登录）', 53: 'DNS（域名解析）', 80: 'HTTP（网页服务）',
    111: 'rpcbind（NFS RPC）', 137: 'NetBIOS 名称服务', 138: 'NetBIOS 数据报服务',
    139: 'NetBIOS 会话服务', 443: 'HTTPS（加密网页）', 445: 'SMB（文件共享）',
    548: 'AFP（苹果文件共享）', 1900: 'UPnP / SSDP', 2049: 'NFS（网络文件系统）',
    3306: 'MySQL 数据库', 5353: 'mDNS（局域网服务发现）', 5432: 'PostgreSQL 数据库',
    5666: '飞牛 fnOS 系统入口', 6379: 'Redis 缓存'
  };
  var PORT_USAGE_NOTE = '常见用途，非占用者断言';
  var PORT_USAGE_UNKNOWN = '未收录的端口';
  function portCommonUsage(port) {
    var n = Number(port);
    if (!isFinite(n)) return PORT_USAGE_UNKNOWN;
    if (PORT_COMMON[n]) return PORT_COMMON[n];
    if (n >= 49152 && n <= 65535) return '动态 / 临时端口';
    return PORT_USAGE_UNKNOWN;
  }
  function portUsageOf(p) {
    return (p && p.usage) || portCommonUsage(p && p.port);
  }
  // 端口类别：颜色贯通侧栏气泡、类别图例、端口表与端口抽屉（仅作常见用途归类）
  var PORT_CATS = {
    remote: '远程管理', web: '网页服务', file: '文件共享', data: '数据库',
    infra: '系统与网络', container: '容器服务', other: '其它 / 动态'
  };
  var PORT_CAT_ORDER = ['remote', 'web', 'file', 'data', 'infra', 'container', 'other'];
  var PORT_CAT_OF = {
    22: 'remote', 80: 'web', 443: 'web',
    111: 'file', 137: 'file', 138: 'file', 139: 'file', 445: 'file', 548: 'file', 2049: 'file',
    3306: 'data', 5432: 'data', 6379: 'data',
    53: 'infra', 1900: 'infra', 5353: 'infra', 5666: 'infra'
  };
  function portCat(id) {
    var k = PORT_CATS[id] ? id : 'other';
    return { id: k, label: PORT_CATS[k], cls: 'pcat-' + k };
  }
  function portCategory(p) {
    var n = (p && typeof p === 'object') ? Number(p.port) : Number(p);
    if (isFinite(n) && PORT_CAT_OF[n]) return portCat(PORT_CAT_OF[n]);
    var isC = false;
    if (p && typeof p === 'object') {
      isC = !!(p.container || (p.ownerInfo && p.ownerInfo.kind === 'container') ||
        (p.owner && p.owner.container));
    }
    return portCat(isC ? 'container' : 'other');
  }
  function renderPortLegend(elId, rows) {
    var el = byId(elId);
    if (!el) return;
    var counts = {}, any = false;
    (rows || []).forEach(function (g) {
      var c = portCategory(g);
      counts[c.id] = (counts[c.id] || 0) + 1;
      any = true;
    });
    if (!any) { el.hidden = true; el.innerHTML = ''; return; }
    el.innerHTML = PORT_CAT_ORDER.filter(function (id) { return counts[id]; }).map(function (id) {
      var c = portCat(id);
      return '<span class="pcat-key ' + c.cls + '" title="端口类别：' + esc(c.label) + ' · ' + counts[id] + ' 个"><i aria-hidden="true"></i>' +
        esc(c.label) + ' <b>' + counts[id] + '</b></span>';
    }).join('');
    el.hidden = false;
  }
  function portRowEntity(port, proto) {
    return ent('port', String(proto || 'tcp').toLowerCase() + ':' + port);
  }
  function aggPortRows(ports) {
    var rows = [], byKey = {};
    (ports || []).forEach(function (p) {
      if (!p || p.port == null) return;
      var proto = String(p.proto || '').toUpperCase();
      var key = proto + ':' + p.port;
      var g = byKey[key];
      if (!g) {
        g = byKey[key] = { port: p.port, proto: proto, addresses: [], entries: [], owner: {} };
        rows.push(g);
      }
      g.entries.push(p);
      if (p.address && g.addresses.indexOf(p.address) === -1) g.addresses.push(p.address);
      if (!g.owner.container && p.container) g.owner.container = p.container;
      if (!g.owner.process && p.process) { g.owner.process = p.process; g.owner.pid = p.pid; }
      if (!g.owner.unit && p.unit) g.owner.unit = p.unit;
      if (!g.owner.user && p.user) g.owner.user = p.user;
      if (g.owner.uid == null && p.uid != null) g.owner.uid = p.uid;
      if (!g.usage) g.usage = portUsageOf(p);
    });
    rows.sort(function (a, b) { return (a.port - b.port) || String(a.proto).localeCompare(String(b.proto)); });
    rows.forEach(function (g) {
      g.usage = g.usage || portCommonUsage(g.port);
      g.entity = portRowEntity(g.port, g.proto);
      g.ownerInfo = portOwner(g.owner, null);
      g.addressText = g.addresses.length
        ? (g.addresses[0] + (g.addresses.length > 1 ? ' 等 ' + g.addresses.length + ' 个地址' : ''))
        : '—';
    });
    return { rows: rows, rawCount: (ports || []).length };
  }
  function portOwner(p, boxes) {
    if (!p) return { kind: 'none', name: '—', label: '未识别归属', cls: 'c-gray', short: '未识别' };
    if (p.container) {
      return { kind: 'container', name: p.container, label: p.container, cls: 'c-cpu', short: p.container };
    }
    if (p.process) {
      return { kind: 'process', name: p.process, label: p.process, cls: 'c-gray', short: p.process };
    }
    if (p.unit) {
      return { kind: 'unit', name: p.unit, label: p.unit, cls: 'c-gray', short: p.unit };
    }
    if (p.user) {
      return { kind: 'user', name: p.user, label: '系统服务 · ' + p.user, cls: 'c-gray', short: p.user };
    }
    if (p.uid != null) {
      return { kind: 'user', name: 'UID ' + p.uid, label: '系统服务 · UID ' + p.uid, cls: 'c-gray', short: 'UID ' + p.uid };
    }
    return { kind: 'none', name: '—', label: '未识别归属', cls: 'c-gray', short: '未识别' };
  }
  function portOwnerCell(owner, p) {
    if (owner.kind === 'container') {
      return '<span class="tname">' + procAvatarHtml(owner.name, 'container', containerImageOf(owner.name)) +
        '<span>' + esc(owner.name) + '</span><span class="tag">容器</span></span>';
    }
    if (owner.kind === 'process') {
      return '<span class="tname">' + procAvatarHtml(owner.name, 'process') + '<span>' + esc(owner.name) + '</span>' +
        (p && p.pid != null ? '<span class="tag">pid ' + esc(p.pid) + '</span>' : '') + '</span>';
    }
    if (owner.kind === 'unit') {
      return '<span class="tname">' + procAvatarHtml(owner.name, 'service') + '<span>' + esc(owner.name) +
        '</span><span class="tag">systemd</span></span>';
    }
    if (owner.kind === 'user') {
      return '<span class="tname">' + procAvatarHtml(owner.name, 'service') + '<span>' + esc(owner.label) + '</span></span>';
    }
    return '<span class="tname"><span class="tdot c-gray"></span><span>未识别归属</span></span>';
  }
  function boxLimit(name) {
    var n = boxLimits[name];
    return (n && n > 0) ? n : 100;
  }
  function boxMoreHtml(name, total, shown) {
    if (total <= shown) return '';
    return '<button type="button" class="tmore" data-box-more="' + esc(name) + '">显示更多（剩余 ' +
      (total - shown) + ' 条，每次 +50）</button>';
  }

