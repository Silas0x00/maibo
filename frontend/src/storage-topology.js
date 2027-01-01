  // ---------- 存储拓扑图（0.6.28） ----------
  // 以「本机存储 → 存储空间 → 阵列 → 成员磁盘」层级绘制响应式内联 SVG：
  // 多块磁盘用磁盘仓分区收纳并按宽度换行；结构 / 状态签名变化时才重建 DOM，
  // 温度、容量、同步进度与磁盘活动等高频读数原位更新，避免流动动画反复重启。

  var TOPO_NODE_R = 10;

  function topoMeasure(str, size) {
    str = String(str == null ? '' : str);
    var w = 0;
    for (var i = 0; i < str.length; i++) {
      var code = str.charCodeAt(i);
      if (code > 0x2E80 || code === 0x2103 || code === 0xFF05 || code === 0x2014 || code === 0x2026) {
        w += size;
      } else if (code === 0xB7) {
        w += size * 0.45;
      } else {
        w += size * 0.58;
      }
    }
    return w;
  }

  function topoTrunc(str, maxPx, size) {
    str = String(str == null ? '' : str);
    if (!str) return '';
    if (topoMeasure(str, size) <= maxPx) return str;
    var ell = size * 0.95;
    var out = '';
    var w = 0;
    for (var i = 0; i < str.length; i++) {
      var ch = str.charAt(i);
      var cw = topoMeasure(ch, size);
      if (w + cw + ell > maxPx) break;
      out += ch;
      w += cw;
    }
    return (out || str.charAt(0)) + '…';
  }

  // 圆角折线路径：用于主干、分支与阵列 / 磁盘仓连线
  function topoOrth(points, r) {
    if (!points || !points.length) return '';
    function sgn(v) { return v > 0 ? 1 : (v < 0 ? -1 : 0); }
    var d = 'M ' + points[0][0].toFixed(1) + ' ' + points[0][1].toFixed(1);
    for (var i = 1; i < points.length; i++) {
      var p = points[i];
      if (i < points.length - 1) {
        var pv = points[i - 1];
        var n = points[i + 1];
        var dx1 = p[0] - pv[0], dy1 = p[1] - pv[1];
        var dx2 = n[0] - p[0], dy2 = n[1] - p[1];
        var l1 = Math.abs(dx1) + Math.abs(dy1);
        var l2 = Math.abs(dx2) + Math.abs(dy2);
        var rr = Math.min(r || 0, l1 / 2, l2 / 2);
        if (rr > 0.5) {
          var ax = p[0] - sgn(dx1) * rr;
          var ay = p[1] - sgn(dy1) * rr;
          var bx = p[0] + sgn(dx2) * rr;
          var by = p[1] + sgn(dy2) * rr;
          d += ' L ' + ax.toFixed(1) + ' ' + ay.toFixed(1) +
            ' Q ' + p[0].toFixed(1) + ' ' + p[1].toFixed(1) + ' ' + bx.toFixed(1) + ' ' + by.toFixed(1);
          continue;
        }
      }
      d += ' L ' + p[0].toFixed(1) + ' ' + p[1].toFixed(1);
    }
    return d;
  }

  function topoItems(names, diskMap) {
    if (!names.length) return [{ name: '', disk: null, missing: true, empty: true }];
    return names.map(function (n) {
      var d = diskMap[n];
      return { name: n, disk: d || null, missing: !d };
    });
  }

  function topoLaneStatus(v, arr, names, diskMap) {
    var level = 'ok';
    function bump(lv) {
      if (lv === 'bad' || (lv === 'warn' && level === 'ok')) level = lv;
    }
    if (v && v.readonly) bump('warn');
    if (arr) {
      if (arr.state === 'offline' || arr.degraded) bump('bad');
      else if (arr.state === 'readonly' || (arr.sync && arr.sync.action) || Number(arr.mismatch_cnt) > 0) bump('warn');
    }
    names.forEach(function (n) {
      var d = diskMap[n];
      if (!d) { bump('bad'); return; }
      if (d.faulty) { bump('bad'); return; }
      if (Number(d.member_errors) > 0) { bump('warn'); return; }
      if (d.member_state) {
        var ms = String(d.member_state);
        if (ms.indexOf('in_sync') === -1 && ms !== 'active' && !d.spare) bump('warn');
      }
    });
    return {
      level: level,
      label: level === 'bad' ? '存在异常' : (level === 'warn' ? '需要留意' : '运行正常')
    };
  }

  function topoModel(ctx) {
    var st = (ctx && ctx.storage) || {};
    var vols = st.volumes || [];
    var arrays = st.arrays || [];
    var disks = st.disks || [];
    var diskMap = {};
    disks.forEach(function (d) { if (d && d.name) diskMap[d.name] = d; });
    var arrByName = {};
    arrays.forEach(function (a) { if (a && a.name) arrByName[a.name] = a; });
    var lanes = [];
    var usedArr = {};
    var usedDisks = {};
    function mark(names) {
      names.forEach(function (n) { if (n) usedDisks[n] = true; });
    }
    vols.forEach(function (v) {
      var an = v.array || (v.arrays && v.arrays[0]);
      var arr = an ? arrByName[an] : null;
      if (arr) usedArr[arr.name] = true;
      var names = (v.disks || []).slice();
      if (arr) {
        (arr.members || []).forEach(function (m) {
          if (m && m.disk && names.indexOf(m.disk) === -1) names.push(m.disk);
        });
      }
      mark(names);
      lanes.push({
        kind: v.kind === 'system' ? 'sys' : 'vol',
        id: v.id || v.mount || '',
        title: v.kind === 'system' ? '系统盘' : (v.label || v.mount || '存储空间'),
        mount: v.mount || '', fstype: v.fstype || '',
        volume: v, array: arr,
        items: topoItems(names, diskMap),
        status: topoLaneStatus(v, arr, names, diskMap)
      });
    });
    arrays.forEach(function (arr) {
      if (usedArr[arr.name]) return;
      var names = [];
      (arr.members || []).forEach(function (m) {
        if (m && m.disk && names.indexOf(m.disk) === -1) names.push(m.disk);
      });
      mark(names);
      lanes.push({
        kind: 'orphan', id: arr.name, title: '未挂载到存储空间',
        mount: '', fstype: '', volume: null, array: arr,
        items: topoItems(names, diskMap),
        status: topoLaneStatus(null, arr, names, diskMap)
      });
    });
    var freeNames = [];
    disks.forEach(function (d) {
      if (d && d.name && !usedDisks[d.name]) freeNames.push(d.name);
    });
    if (freeNames.length) {
      lanes.push({
        kind: 'free', id: '__free', title: '未分配磁盘',
        mount: '', fstype: '', volume: null, array: null,
        items: topoItems(freeNames, diskMap),
        status: { level: 'ok', label: '未使用' }
      });
    }
    var dataVols = vols.filter(function (v) { return v && v.kind !== 'system'; });
    var sysVols = vols.filter(function (v) { return v && v.kind === 'system'; });
    var orphanN = 0;
    var worst = 'ok';
    lanes.forEach(function (ln) {
      if (ln.status.level === 'bad') worst = 'bad';
      else if (ln.status.level === 'warn' && worst === 'ok') worst = 'warn';
      if (ln.kind === 'orphan') orphanN++;
    });
    var bits = [disks.length + ' 块磁盘'];
    if (dataVols.length) bits.push(dataVols.length + ' 个存储空间');
    if (sysVols.length) bits.push(sysVols.length + ' 块系统盘');
    if (orphanN) bits.push(orphanN + ' 个未挂载阵列');
    return {
      lanes: lanes, diskMap: diskMap, disks: disks, volumes: vols, arrays: arrays,
      root: {
        level: worst,
        label: worst === 'bad' ? '存在异常' : (worst === 'warn' ? '需要留意' : '运行正常'),
        sub: bits.join(' · ')
      }
    };
  }

  function topoGeom(W) {
    if (W < 560) {
      return {
        wide: false, W: W, pad: 10, diskGap: 10, diskBayPad: 8,
        diskH: 80, volH: 80, arrH: 58, diskMin: 128, diskMax: 280
      };
    }
    var pad = W >= 820 ? 14 : (W >= 640 ? 12 : 10);
    return {
      wide: true, W: W, pad: pad, diskGap: 10,
      diskBayPad: 8, diskH: 80, volH: 80, arrH: 58, diskMin: W >= 820 ? 150 : 130,
      diskMax: W >= 820 ? 220 : 205,
      volW: W >= 820 ? 190 : (W >= 640 ? 176 : 168),
      arrW: W >= 820 ? 148 : (W >= 640 ? 134 : 120),
      g1: W >= 820 ? 28 : (W >= 640 ? 24 : 18),
      g2: W >= 820 ? 24 : (W >= 640 ? 20 : 16)
    };
  }

  function topoDiskGrid(items, innerX, innerW, top, geo, multi, gap) {
    var n = items.length;
    var bayPad = multi ? geo.diskBayPad : 0;
    var avail = innerW - bayPad * 2;
    var cols = 1;
    if (multi) {
      cols = avail >= 2 * 128 + gap ? 2 : 1;
      if (geo.wide) {
        cols = Math.max(1, Math.min(n, Math.floor((avail + gap) / (geo.diskMin + gap))));
      }
    }
    var dw = Math.floor((avail - (cols - 1) * gap) / cols);
    if (geo.wide) {
      dw = Math.max(112, Math.min(geo.diskMax, dw));
    } else if (cols === 2) {
      dw = Math.min(dw, geo.diskMax);
    }
    dw = Math.max(96, dw);
    var rows = Math.ceil(n / cols);
    var gridW = cols * dw + (cols - 1) * gap;
    var gridH = rows * geo.diskH + (rows - 1) * gap;
    var bayW = gridW + bayPad * 2;
    var bayH = gridH + bayPad * 2;
    var nodes = [];
    for (var r = 0; r < rows; r++) {
      for (var c = 0; c < cols; c++) {
        var ii = r * cols + c;
        if (ii >= n) break;
        nodes.push({
          item: items[ii],
          x: innerX + bayPad + c * (dw + gap),
          y: top + bayPad + r * (geo.diskH + gap),
          w: dw, h: geo.diskH
        });
      }
    }
    return {
      cols: cols, rows: rows, gridW: gridW, gridH: gridH,
      bayW: bayW, bayH: bayH, bayPad: bayPad, nodes: nodes
    };
  }

  function topoPlanWide(lane, top, geo, laneX, laneRight) {
    var pad = geo.pad;
    var innerX = laneX + pad;
    var innerRight = laneRight - pad;
    var volX = innerX, volY = top + pad;
    var volW = geo.volW, volH = geo.volH;
    var arrX = volX + volW + geo.g1;
    var arrW = geo.arrW, arrH = geo.arrH;
    var arrY = volY + Math.round((volH - arrH) / 2);
    var diskX = arrX + arrW + geo.g2;
    var diskArea = Math.max(112, innerRight - diskX);
    var multi = lane.items.length > 1;
    var grid = topoDiskGrid(lane.items, diskX, diskArea, 0, geo, multi, geo.diskGap);
    var shift = Math.max(0, diskArea - grid.bayW);
    var gridX = diskX + shift;
    var contentH = Math.max(volH, grid.bayH);
    var height = pad * 2 + contentH;
    var bayTop = volY + Math.round((contentH - grid.bayH) / 2);
    var bay = multi ? { x: gridX, y: bayTop, w: grid.bayW, h: grid.bayH } : null;
    var nodes = grid.nodes.map(function (nd) {
      return { item: nd.item, x: gridX + (nd.x - diskX), y: bayTop + nd.y, w: nd.w, h: nd.h };
    });
    var volCy = volY + volH / 2;
    var arrCy = arrY + arrH / 2;
    var vol = { x: volX, y: volY, w: volW, h: volH };
    var arr = { x: arrX, y: arrY, w: arrW, h: arrH };
    var targetX = multi ? bay.x : nodes[0].x;
    return {
      lane: lane, top: top, height: height, laneX: laneX, laneRight: laneRight,
      pad: pad, laneR: TOPO_NODE_R + pad, compact: false,
      vol: vol, arr: arr, bay: bay, nodes: nodes,
      branchY: volCy,
      linkA: topoOrth([[volX + volW, volCy], [arrX, arrCy]], 0),
      linkB: topoOrth([[arrX + arrW, arrCy], [targetX, arrCy]], 0)
    };
  }

  function topoPlanCompact(lane, top, geo, laneX, laneRight) {
    var pad = geo.pad;
    var innerX = laneX + pad;
    var innerRight = laneRight - pad;
    var innerW = innerRight - innerX;
    var narrow = innerW < 268;
    var volX = innerX, volY = top + pad, volH = geo.volH;
    var arrH = geo.arrH, arrW, volW, arrX, arrY, bayTop;
    if (narrow) {
      var volCx = volX + innerW / 2;
      volW = innerW;
      arrW = Math.min(150, Math.max(110, Math.round(innerW * 0.52)));
      arrX = Math.round(volCx - arrW / 2);
      arrY = volY + volH + 12;
      bayTop = arrY + arrH + 14;
    } else {
      arrW = Math.min(120, Math.max(110, Math.round(innerW * 0.34)));
      volW = Math.max(120, innerW - arrW - 12);
      arrX = volX + volW + 12;
      arrY = volY + Math.round((volH - arrH) / 2);
      bayTop = volY + volH + 14;
    }
    var multi = lane.items.length > 1;
    var grid = topoDiskGrid(lane.items, innerX, innerW, bayTop, geo, multi, geo.diskGap);
    var height = bayTop + grid.bayH + pad - top;
    var bay = multi ? { x: innerX, y: bayTop, w: grid.bayW, h: grid.bayH } : null;
    var nodes = grid.nodes.map(function (nd) {
      return { item: nd.item, x: nd.x, y: nd.y, w: nd.w, h: nd.h };
    });
    var volCy = volY + volH / 2;
    var arrCy = arrY + arrH / 2;
    var arrCx = arrX + arrW / 2;
    var linkA = narrow
      ? topoOrth([[volX + volW / 2, volY + volH], [arrCx, arrY]], 0)
      : topoOrth([[volX + volW, volCy], [arrX, arrCy]], 0);
    return {
      lane: lane, top: top, height: height, laneX: laneX, laneRight: laneRight,
      pad: pad, laneR: TOPO_NODE_R + pad, compact: true,
      vol: { x: volX, y: volY, w: volW, h: volH },
      arr: { x: arrX, y: arrY, w: arrW, h: arrH },
      bay: bay, nodes: nodes,
      branchY: volCy,
      linkA: linkA,
      linkB: topoOrth([[arrCx, arrY + arrH], [arrCx, bayTop]], 0)
    };
  }

  function topoPlan(model, W) {
    var geo = topoGeom(W);
    var rootW = Math.min(400, Math.max(200, W - 40));
    var rootX = Math.round((W - rootW) / 2);
    var rootY = 4, rootH = 64;
    var rootBottom = rootY + rootH;
    var busY = rootBottom + 16;
    var spineX = 12;
    var laneX = spineX + 14;
    var laneRight = W - 6;
    var laneTop = busY + 16;
    var laneGap = geo.wide ? 16 : 12;
    var plans = [];
    model.lanes.forEach(function (lane) {
      var p = geo.wide
        ? topoPlanWide(lane, laneTop, geo, laneX, laneRight)
        : topoPlanCompact(lane, laneTop, geo, laneX, laneRight);
      plans.push(p);
      laneTop = p.top + p.height + laneGap;
    });
    var last = plans.length ? plans[plans.length - 1] : null;
    var bottom = last ? last.top + last.height : busY + 16;
    var lastBranchY = last ? last.branchY : busY + 16;
    var cx = rootX + rootW / 2;
    return {
      W: W, H: bottom + 8, geo: geo, spineX: spineX,
      spinePath: topoOrth([[cx, rootBottom], [cx, busY], [spineX, busY], [spineX, lastBranchY]], 10),
      root: { x: rootX, y: rootY, w: rootW, h: rootH },
      lanes: plans
    };
  }

  function topoIconTile(x, y, size, icon) {
    var ic = Math.round(size * 0.6);
    var off = Math.round((size - ic) / 2);
    return '<rect class="tpo-ictile" x="' + x + '" y="' + y + '" width="' + size + '" height="' + size +
      '" rx="' + Math.round(size * 0.28) + '"/>' +
      '<use href="#' + icon + '" class="tpo-ig" x="' + (x + off) + '" y="' + (y + off) +
      '" width="' + ic + '" height="' + ic + '"/>';
  }

  function topoRootNode(plan, model) {
    var r = plan.root;
    var pad = 14;
    var iconS = 32;
    var tx = r.x + pad + iconS + 10;
    var root = model.root;
    var stW = topoMeasure(root.label, 10.5);
    var stX = r.x + r.w - pad - stW;
    var titleW = Math.max(50, stX - 8 - tx);
    var title = topoTrunc('本机存储', titleW, 14);
    var sub = topoTrunc(root.sub, r.x + r.w - pad - tx, 10.5);
    var stCls = root.level === 'bad' ? 'is-bad' : (root.level === 'warn' ? 'is-warn' : 'is-ok');
    return '<g class="tpo-root tpo-anim" style="--tpo-accent:var(--disk);--tpo-ink:var(--warn-ink)">' +
      '<title>' + esc('本机存储 · ' + root.sub + ' · ' + root.label) + '</title>' +
      '<rect class="tpo-root-bg" x="' + r.x + '" y="' + r.y + '" width="' + r.w + '" height="' + r.h + '" rx="14"/>' +
      topoIconTile(r.x + pad, r.y + 16, iconS, 'i-server') +
      '<text class="tpo-title" x="' + tx + '" y="' + (r.y + 29) + '">' + esc(title) + '</text>' +
      '<circle class="tpo-stdot ' + stCls + '" cx="' + (stX - 9) + '" cy="' + (r.y + 25) + '" r="3"/>' +
      '<text class="tpo-state ' + stCls + '" x="' + (r.x + r.w - pad) + '" y="' + (r.y + 29) + '" text-anchor="end">' +
        esc(root.label) + '</text>' +
      '<text class="tpo-sub" x="' + tx + '" y="' + (r.y + 49) + '">' + esc(sub) + '</text>' +
      '</g>';
  }

  function topoVolNode(p) {
    var v = p.vol, lane = p.lane, vol = lane.volume;
    if (!vol) {
      var isFree = lane.kind === 'free';
      var subTxt = isFree ? '未加入阵列或存储空间'
        : (lane.array ? ('阵列 ' + lane.array.name + ' 未挂载') : '未挂载到存储空间');
      var titleV = topoTrunc(lane.title, v.w - 24, 12.5);
      var subV = topoTrunc(subTxt, v.w - 24, 10);
      return '<g class="tpo-node tpo-vol is-virtual" data-topo-vol-node="' + esc(lane.id) + '">' +
        '<title>' + esc(lane.title + ' · ' + subTxt) + '</title>' +
        '<rect class="tpo-node-bg" x="' + v.x + '" y="' + v.y + '" width="' + v.w + '" height="' + v.h + '" rx="' + TOPO_NODE_R + '"/>' +
        topoIconTile(v.x + 12, v.y + 14, 24, isFree ? 'i-disk' : 'i-rings') +
        '<text class="tpo-title" x="' + (v.x + 44) + '" y="' + (v.y + 30) + '">' + esc(titleV) + '</text>' +
        '<text class="tpo-sub" x="' + (v.x + 12) + '" y="' + (v.y + 48) + '">' + esc(subV) + '</text>' +
        '<text class="tpo-sub is-muted" x="' + (v.x + 12) + '" y="' + (v.y + 71) + '">' +
          esc(isFree ? '等待分配使用' : '未检测到已挂载卷') + '</text>' +
        '</g>';
    }
    var qid = lane.id;
    var cls = capacityClass(vol.pct);
    var pctTxt = fmtPct1(vol.pct);
    var pctW = Math.ceil(topoMeasure(pctTxt, 12.5)) + 2;
    var showTile = !p.compact || v.w >= 160;
    var tilePad = showTile ? (p.compact ? 36 : 44) : 12;
    var title = topoTrunc(lane.title, Math.max(30, v.w - tilePad - 12 - pctW - 8), 12.5);
    var mountTxt = (lane.mount || '') +
      (vol.fstype ? ((lane.mount ? ' · ' : '') + vol.fstype) : '') +
      (vol.readonly ? ' · 只读挂载' : '');
    mountTxt = topoTrunc(mountTxt || '—', v.w - 24, 10);
    var usedTxt = topoTrunc(fmtBytes(vol.used) + ' / ' + fmtBytes(vol.total), v.w - 24, 10);
    var pct = vol.pct != null && !isNaN(vol.pct) ? clamp(vol.pct, 0, 100) : 0;
    var barX = v.x + 12, barY = v.y + 56, barW = v.w - 24;
    var fillW = Math.max(0, Math.min(barW, barW * pct / 100));
    var tip = lane.title + '（' + (lane.mount || '—') + '）已用 ' + fmtBytes(vol.used) +
      ' / 共 ' + fmtBytes(vol.total) + ' · 可用 ' + fmtBytes(vol.avail) + ' · ' + pctTxt +
      (vol.readonly ? ' · 只读挂载' : '');
    return '<g class="tpo-node tpo-vol is-link" data-jump-pool="' + esc(qid) +
      '" data-topo-vol-node="' + esc(qid) + '" role="button" tabindex="0" aria-label="' + esc(tip + '，点击查看存储空间详情') + '">' +
      '<title data-topo-vtitle="' + esc(qid) + '">' + esc(tip) + '</title>' +
      '<rect class="tpo-node-bg" x="' + v.x + '" y="' + v.y + '" width="' + v.w + '" height="' + v.h + '" rx="' + TOPO_NODE_R + '"/>' +
      (showTile ? topoIconTile(v.x + (p.compact ? 10 : 12), v.y + (p.compact ? 17 : 14), p.compact ? 20 : 24, 'i-disk') : '') +
      '<text class="tpo-title" x="' + (v.x + tilePad) + '" y="' + (v.y + 30) + '">' + esc(title) + '</text>' +
      '<text class="tpo-val' + (cls ? ' is-' + cls : '') + '" data-topo-vpct="' + esc(qid) +
        '" x="' + (v.x + v.w - 12) + '" y="' + (v.y + 30) + '" text-anchor="end">' + esc(pctTxt) + '</text>' +
      '<text class="tpo-sub" x="' + (v.x + 12) + '" y="' + (v.y + 48) + '">' + esc(mountTxt) + '</text>' +
      '<rect class="tpo-bar-track" x="' + barX + '" y="' + barY + '" width="' + barW + '" height="5" rx="2.5"/>' +
      '<rect class="tpo-bar-fill' + (cls ? ' is-' + cls : '') + '" data-topo-vbar="' + esc(qid) +
        '" data-w="' + barW + '" x="' + barX + '" y="' + barY + '" width="' + fillW.toFixed(1) +
        '" height="5" rx="2.5"/>' +
      '<text class="tpo-sub" data-topo-vused="' + esc(qid) + '" x="' + (v.x + 12) + '" y="' + (v.y + 71) + '">' +
        esc(usedTxt) + '</text>' +
      '</g>';
  }

  function topoArrMeta(arr) {
    var bits = [];
    var st = arrayStatus(arr);
    var status = st.label, cls = st.cls;
    var extra = [];
    if (Number(arr.mismatch_cnt) > 0) {
      extra.push('一致性差异 ' + arr.mismatch_cnt);
      cls = 'warn';
    }
    var errN = (arr.members || []).filter(function (m) {
      return m && m.errors != null && Number(m.errors) > 0;
    }).length;
    if (errN > 0) {
      extra.push(errN + ' 块成员有读取错误');
      cls = 'warn';
    }
    var syncAction = arr.sync && arr.sync.action ? arr.sync.action : null;
    var syncPct = null;
    var syncPctTxt = '';
    if (syncAction) {
      var sp = arr.sync.pct;
      if (sp != null && !isNaN(sp)) {
        syncPct = clamp(sp, 0, 100);
        syncPctTxt = fmtPct1(sp);
      } else {
        syncPctTxt = '—';
      }
      status = syncLabel(syncAction);
      cls = isCheckAction(syncAction) ? 'info' : 'warn';
    }
    var sub = arr.single_disk ? '无冗余'
      : ((arr.raid_disks != null ? arr.raid_disks : (arr.members || []).length) + ' 块成员');
    var tip = [arr.name || '阵列', raidLabel(arr), st.label];
    if (arr.raid_disks != null && !arr.single_disk) tip.push(arr.raid_disks + ' 块成员');
    if (syncAction) tip.push(syncLabel(syncAction) + (syncPct != null ? ' ' + syncPctTxt : ''));
    extra.forEach(function (x) { tip.push(x); });
    tip.push(raidRiskSentence(arr));
    return {
      top: raidLabel(arr), status: status, cls: cls, sub: sub,
      extra: extra, syncAction: syncAction, syncPct: syncPct, syncPctTxt: syncPctTxt,
      tip: tip.join(' · ')
    };
  }

  function topoArrNode(p) {
    var a = p.arr, lane = p.lane, arr = lane.array, vol = lane.volume;
    var top, status, sub, cls, syncAction = null, syncPct = null, syncPctTxt = '', tip;
    if (arr) {
      var meta = topoArrMeta(arr);
      top = meta.top; status = meta.status; sub = meta.sub; cls = meta.cls;
      syncAction = meta.syncAction; syncPct = meta.syncPct; syncPctTxt = meta.syncPctTxt;
      tip = meta.tip;
      if (!syncAction && meta.extra.length) sub = meta.extra.join(' · ');
      else if (!syncAction && meta.extra.length === 0 && meta.sub) sub = meta.sub;
    } else if (lane.kind === 'sys') {
      top = '直通'; status = vol && vol.readonly ? '只读挂载' : '正常';
      cls = vol && vol.readonly ? 'warn' : 'ok';
      sub = p.compact ? '系统盘' : '系统盘 · 不入阵列';
      tip = '系统盘直通 · 不入阵列' + (vol && vol.readonly ? ' · 只读挂载' : '');
    } else if (lane.kind === 'free') {
      top = '直通'; status = '未使用'; cls = 'no'; sub = '未加入阵列';
      tip = '未分配磁盘 · 未加入阵列';
    } else {
      top = '直通'; status = vol && vol.readonly ? '只读挂载' : '正常';
      cls = vol && vol.readonly ? 'warn' : 'ok';
      sub = '未检测到阵列';
      tip = '存储空间直通 · 未检测到阵列' + (vol && vol.readonly ? ' · 只读挂载' : '');
    }
    var stW = topoMeasure(status, 10);
    var topTxt = topoTrunc(top, Math.max(18, a.w - 20 - stW - 14), 12);
    var dotX = a.x + a.w - 10 - stW - 8;
    var pctW = syncAction ? topoMeasure(syncPctTxt, 10.5) : 0;
    var subMax = a.w - 20 - (syncAction ? pctW + 8 : 0);
    var subTxt = topoTrunc(sub || '', Math.max(16, subMax), 10);
    var html = '<g class="tpo-node tpo-arr">' +
      '<title>' + esc(tip) + '</title>' +
      '<rect class="tpo-node-bg" x="' + a.x + '" y="' + a.y + '" width="' + a.w + '" height="' + a.h + '" rx="' + TOPO_NODE_R + '"/>' +
      '<text class="tpo-title" x="' + (a.x + 10) + '" y="' + (a.y + 22) + '">' + esc(topTxt) + '</text>' +
      '<circle class="tpo-stdot is-' + esc(cls) + '" cx="' + dotX + '" cy="' + (a.y + 18) + '" r="2.6"/>' +
      '<text class="tpo-state is-' + esc(cls) + '" x="' + (a.x + a.w - 10) + '" y="' + (a.y + 22) + '" text-anchor="end">' +
        esc(status) + '</text>' +
      '<text class="tpo-sub" x="' + (a.x + 10) + '" y="' + (a.y + 39) + '">' + esc(subTxt) + '</text>';
    if (syncAction) {
      var trackX = a.x + 10, trackY = a.y + 46, trackW = a.w - 20;
      var fw = syncPct == null ? 0 : trackW * syncPct / 100;
      html += '<text class="tpo-val is-warn" data-topo-arrpct="' + esc(arr.name) + '" x="' + (a.x + a.w - 10) +
        '" y="' + (a.y + 39) + '" text-anchor="end">' + esc(syncPctTxt) + '</text>' +
        '<rect class="tpo-bar-track" x="' + trackX + '" y="' + trackY + '" width="' + trackW + '" height="4" rx="2"/>' +
        '<rect class="tpo-bar-fill is-warn" data-topo-syncbar="' + esc(arr.name) + '" data-w="' + trackW +
        '" x="' + trackX + '" y="' + trackY + '" width="' + fw.toFixed(1) + '" height="4" rx="2"/>';
    }
    return html + '</g>';
  }

  function topoDiskRwInfo(d) {
    if (diskSleepLabel(d)) return { text: '读写 —', muted: true, tip: null };
    if (d.read_mbps == null && d.write_mbps == null) {
      return { text: '读写 —', muted: true, tip: '—' };
    }
    var r = d.read_mbps == null ? null : Number(d.read_mbps);
    var w = d.write_mbps == null ? null : Number(d.write_mbps);
    if (r != null && w != null && r <= 0 && w <= 0) {
      return { text: '空闲', muted: true, tip: '空闲' };
    }
    var text = '读 ' + (r != null ? fmtRateNum(r) : '—') +
      ' · 写 ' + (w != null ? fmtRateNum(w) : '—') + ' MB/s';
    var tip = '读 ' + (r != null ? fmtRate(r) : '—') +
      ' · 写 ' + (w != null ? fmtRate(w) : '—');
    return { text: text, muted: false, tip: tip };
  }

  function topoDiskTip(d) {
    var tempTxt = d.temp_c != null && !isNaN(d.temp_c) ? fmtTemp(d.temp_c)
      : (diskAsleep(d) ? '已休眠' : (diskTempSkipped(d) ? '休眠中' : '—'));
    var sleepTxt = diskSleepLabel(d);
    var rw = topoDiskRwInfo(d);
    var bits = [d.name, d.model || '—', fmtBytes(d.size_bytes), d.type || '',
      '温度 ' + tempTxt];
    if (rw.tip) bits.push('读写：' + rw.tip);
    if (!sleepTxt && d.busy_pct != null && !isNaN(d.busy_pct)) {
      bits.push('繁忙度 ' + fmtPct1(d.busy_pct));
    }
    bits.push(diskState(d).label, '点击查看详情');
    return bits.join(' · ');
  }

  function topoDiskNode(node) {
    var item = node.item, x = node.x, y = node.y, w = node.w, h = node.h;
    if (item.missing) {
      var nm = item.name ? item.name : '未检测到成员盘';
      var meta = item.name ? '未在磁盘列表中找到该成员' : '没有可用的成员盘信息';
      return '<g class="tpo-node tpo-disk is-missing">' +
        '<title>' + esc(nm + ' · ' + meta) + '</title>' +
        '<rect class="tpo-node-bg" x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="' + TOPO_NODE_R + '"/>' +
        '<text class="tpo-dev" x="' + (x + 10) + '" y="' + (y + 29) + '">' + esc(topoTrunc(nm, w - 20, 11.5)) + '</text>' +
        '<text class="tpo-sub" x="' + (x + 10) + '" y="' + (y + 49) + '">' + esc(topoTrunc(meta, w - 20, 10)) + '</text>' +
        '<text class="tpo-state is-bad" x="' + (x + 10) + '" y="' + (y + 68) + '">未检测到</text>' +
        '</g>';
    }
    var d = item.disk;
    var stt = diskState(d);
    var tempTxt = d.temp_c != null && !isNaN(d.temp_c) ? fmtTemp(d.temp_c) : '—';
    var tempCls = diskTempTier(d) ? ' is-hot' : ((diskAsleep(d) || diskTempSkipped(d)) ? ' is-muted' : '');
    var kind = diskKindOf(d);
    var typeShort = kind === 'nvme' ? 'NVMe' : (kind === 'hdd' ? 'HDD' : 'SSD');
    var tempW = topoMeasure(tempTxt, 10.5);
    var devMax = Math.max(24, w - 30 - 8 - tempW - 6);
    var devTxt = topoTrunc(entityLabelOf('disk', d.name, d.name), devMax, 11.5);
    var modelTxt = topoTrunc(d.model || '—', w - 16, 10);
    var stateW = topoMeasure(stt.label, 10);
    var capTxt = topoTrunc(fmtBytes(d.size_bytes) + ' · ' + typeShort, Math.max(20, w - 16 - stateW - 6), 10);
    var rw = topoDiskRwInfo(d);
    var rwMax = Math.max(24, w - 16);
    var rwTxt = topoTrunc(rw.text, rwMax, 10);
    var aria = '查看 ' + d.name + ' 详情：' + (d.model || '—') + '，' + fmtBytes(d.size_bytes) + '，' + stt.label;
    return '<g class="tpo-node tpo-disk is-link" data-entity="' + esc(ent('disk', d.name)) +
      '" data-topo-disk="' + esc(d.name) + '" role="button" tabindex="0" aria-label="' + esc(aria) + '">' +
      '<title data-topo-dtitle="' + esc(d.name) + '">' + esc(topoDiskTip(d)) + '</title>' +
      '<rect class="tpo-node-bg" x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="' + TOPO_NODE_R + '"/>' +
      topoIconTile(x + 8, y + 9, 18, 'i-disk') +
      '<circle class="tpo-led" data-topo-led="' + esc(d.name) + '" cx="' + (x + 24) + '" cy="' + (y + 11) + '" r="2.2"/>' +
      '<text class="tpo-dev" x="' + (x + 30) + '" y="' + (y + 24) + '">' + esc(devTxt) + '</text>' +
      '<text class="tpo-temp' + tempCls + '" data-topo-temp="' + esc(d.name) + '" x="' + (x + w - 8) +
        '" y="' + (y + 24) + '" text-anchor="end">' + esc(tempTxt) + '</text>' +
      '<text class="tpo-sub" x="' + (x + 8) + '" y="' + (y + 41) + '">' + esc(modelTxt) + '</text>' +
      '<text class="tpo-sub" x="' + (x + 8) + '" y="' + (y + 57) + '">' + esc(capTxt) + '</text>' +
      '<text class="tpo-state is-' + esc(stt.cls) + '" data-topo-state="' + esc(d.name) + '" x="' + (x + w - 8) +
        '" y="' + (y + 57) + '" text-anchor="end">' + esc(stt.label) + '</text>' +
      '<text class="tpo-rw' + (rw.muted ? ' is-muted' : '') + '" data-topo-rw="' + esc(d.name) +
        '" data-topo-rw-w="' + rwMax + '" x="' + (x + 8) + '" y="' + (y + 73) + '">' + esc(rwTxt) + '</text>' +
      '</g>';
  }

  function topoLink(pathD) {
    return '<path class="tpo-link" d="' + pathD + '"/>' +
      '<path class="tpo-flow" d="' + pathD + '"/>';
  }

  function topoRenderLane(plan, idx, spineX, animate) {
    var lane = plan.lane;
    var isSync = !!(lane.array && lane.array.sync && lane.array.sync.action);
    var cls = 'tpo-lane is-' + lane.kind + (isSync ? ' is-sync' : '') + (animate ? ' tpo-anim' : '');
    var delay = animate ? ' style="animation-delay:' + (40 + idx * 55) + 'ms"' : '';
    var branch = topoOrth([[spineX, plan.branchY], [plan.vol.x, plan.branchY]], 0);
    var parts = [];
    parts.push('<g class="' + cls + '"' + delay + ' data-topo-lane="' + esc(lane.id) + '">');
    parts.push('<rect class="tpo-lane-bg" x="' + plan.laneX + '" y="' + plan.top + '" width="' +
      (plan.laneRight - plan.laneX) + '" height="' + plan.height + '" rx="' + plan.laneR + '"/>');
    if (plan.bay) {
      parts.push('<rect class="tpo-bay" x="' + plan.bay.x + '" y="' + plan.bay.y + '" width="' +
        plan.bay.w + '" height="' + plan.bay.h + '" rx="' + (TOPO_NODE_R + 8) + '"/>');
    }
    parts.push(topoLink(branch));
    parts.push(topoLink(plan.linkA));
    parts.push(topoLink(plan.linkB));
    parts.push(topoVolNode(plan));
    parts.push(topoArrNode(plan));
    plan.nodes.forEach(function (nd) { parts.push(topoDiskNode(nd)); });
    parts.push('</g>');
    return parts.join('');
  }

  function topoBuildSvg(model, W, animate) {
    var plan = topoPlan(model, W);
    var aria = '存储拓扑图：' + model.root.sub + ' · ' + model.root.label;
    var parts = ['<svg class="tpo-svg" viewBox="0 0 ' + W + ' ' + plan.H + '" role="group" aria-label="' + esc(aria) + '">'];
    parts.push(topoRootNode(plan, model));
    parts.push('<g class="tpo-spine">' + topoLink(plan.spinePath) + '</g>');
    plan.lanes.forEach(function (p, idx) {
      parts.push(topoRenderLane(p, idx, plan.spineX, animate));
    });
    parts.push('</svg>');
    return parts.join('');
  }

  function topoSig(model, W) {
    var parts = ['w:' + W, 'd:' + model.disks.length, 'v:' + model.volumes.length,
      'a:' + model.arrays.length, 'r:' + model.root.level + '|' + model.root.sub];
    model.lanes.forEach(function (ln) {
      parts.push('L|' + ln.kind + '|' + ln.id + '|' + ln.title + '|' + ln.mount + '|' + ln.fstype +
        '|' + (ln.volume && ln.volume.readonly ? 'ro' : '') + '|' + ln.status.level + '|' +
        ln.items.map(function (it) {
          if (!it.disk) return 'm:' + it.name;
          var d = it.disk;
          var dst = diskState(d);
          return [d.name, dst.label, dst.cls, d.model || '', d.size_bytes || 0, d.system ? 1 : 0,
            d.faulty ? 1 : 0, d.spare ? 1 : 0, diskAsleep(d) ? 1 : 0, diskTempSkipped(d) ? 1 : 0,
            d.member_state || '', d.member_errors || 0].join('~');
        }).join(','));
      if (ln.array) {
        var arr = ln.array;
        var errN = (arr.members || []).filter(function (m) {
          return m && m.errors != null && Number(m.errors) > 0;
        }).length;
        parts.push('A|' + [arr.name, arr.state || '', arr.degraded ? 1 : 0, arr.raid_disks || 0,
          arr.active_disks || 0, arr.single_disk ? 1 : 0, arr.remaining_fault_tolerance || 0,
          arr.mismatch_cnt || 0, arr.sync && arr.sync.action ? arr.sync.action : '', errN].join('|'));
      }
    });
    return parts.join('\n');
  }

  function topoStructSig(model) {
    return model.lanes.map(function (ln) {
      return ln.kind + '|' + ln.id + '|' + ln.items.map(function (it) {
        return it.disk ? it.disk.name : 'm:' + it.name;
      }).join(',');
    }).join('\n');
  }

  function topoIndexLive(host) {
    var map = {
      vpct: {}, vbar: {}, vused: {}, vtitle: {},
      temp: {}, state: {}, led: {}, rw: {}, dtitle: {}, arrpct: {}, syncbar: {}
    };
    function collect(sel, bucket, attr) {
      $$(sel, host).forEach(function (el) {
        var k = el.getAttribute(attr);
        if (k != null) bucket[k] = el;
      });
    }
    collect('[data-topo-vpct]', map.vpct, 'data-topo-vpct');
    collect('[data-topo-vbar]', map.vbar, 'data-topo-vbar');
    collect('[data-topo-vused]', map.vused, 'data-topo-vused');
    collect('[data-topo-vtitle]', map.vtitle, 'data-topo-vtitle');
    collect('[data-topo-temp]', map.temp, 'data-topo-temp');
    collect('[data-topo-state]', map.state, 'data-topo-state');
    collect('[data-topo-led]', map.led, 'data-topo-led');
    collect('[data-topo-rw]', map.rw, 'data-topo-rw');
    collect('[data-topo-dtitle]', map.dtitle, 'data-topo-dtitle');
    collect('[data-topo-arrpct]', map.arrpct, 'data-topo-arrpct');
    collect('[data-topo-syncbar]', map.syncbar, 'data-topo-syncbar');
    host._topoLive = map;
  }

  function topoSetText(el, txt) { if (el && el.textContent !== txt) el.textContent = txt; }
  function topoSetAttr(el, key, val) { if (el && el.getAttribute(key) !== val) el.setAttribute(key, val); }
  function topoSetClass(el, cls) { if (el && el.getAttribute('class') !== cls) el.setAttribute('class', cls); }

  function topoLiveVols(map, st) {
    (st.volumes || []).forEach(function (v) {
      var id = v.id || v.mount || '';
      if (!map.vpct[id] && !map.vbar[id] && !map.vused[id] && !map.vtitle[id]) return;
      var pct = v.pct != null && !isNaN(v.pct) ? clamp(v.pct, 0, 100) : 0;
      var cls = capacityClass(v.pct);
      var pctTxt = fmtPct1(v.pct);
      topoSetText(map.vpct[id], pctTxt);
      topoSetClass(map.vpct[id], 'tpo-val' + (cls ? ' is-' + cls : ''));
      var bar = map.vbar[id];
      if (bar) {
        var max = Number(bar.getAttribute('data-w')) || 0;
        topoSetAttr(bar, 'width', Math.max(0, Math.min(max, max * pct / 100)).toFixed(1));
        topoSetClass(bar, 'tpo-bar-fill' + (cls ? ' is-' + cls : ''));
      }
      topoSetText(map.vused[id], fmtBytes(v.used) + ' / ' + fmtBytes(v.total));
      var label = v.kind === 'system' ? '系统盘' : (v.label || v.mount || '存储空间');
      topoSetText(map.vtitle[id], label + '（' + (v.mount || '—') + '）已用 ' + fmtBytes(v.used) +
        ' / 共 ' + fmtBytes(v.total) + ' · 可用 ' + fmtBytes(v.avail) + ' · ' + pctTxt +
        (v.readonly ? ' · 只读挂载' : ''));
    });
  }

  function topoLiveArrays(map, st) {
    (st.arrays || []).forEach(function (arr) {
      if (!arr || !arr.name) return;
      var pctEl = map.arrpct[arr.name];
      var bar = map.syncbar[arr.name];
      if (!pctEl && !bar) return;
      var sp = arr.sync && arr.sync.pct;
      var valid = sp != null && !isNaN(sp);
      var pctTxt = valid ? fmtPct1(sp) : '—';
      topoSetText(pctEl, pctTxt);
      if (bar) {
        var max = Number(bar.getAttribute('data-w')) || 0;
        var pct = valid ? clamp(sp, 0, 100) : 0;
        topoSetAttr(bar, 'width', Math.max(0, Math.min(max, max * pct / 100)).toFixed(1));
      }
    });
  }

  function topoLiveDisks(map, st) {
    (st.disks || []).forEach(function (d) {
      if (!d || !d.name) return;
      var tempEl = map.temp[d.name];
      var ledEl = map.led[d.name];
      var stateEl = map.state[d.name];
      var rwEl = map.rw[d.name];
      var titleEl = map.dtitle[d.name];
      if (!tempEl && !ledEl && !stateEl && !titleEl && !rwEl) return;
      var tempTxt = d.temp_c != null && !isNaN(d.temp_c) ? fmtTemp(d.temp_c) : '—';
      var tempCls = 'tpo-temp' + (diskTempTier(d) ? ' is-hot'
        : ((diskAsleep(d) || diskTempSkipped(d)) ? ' is-muted' : ''));
      topoSetText(tempEl, tempTxt);
      topoSetClass(tempEl, tempCls);
      var stt = diskState(d);
      topoSetText(stateEl, stt.label);
      topoSetClass(stateEl, 'tpo-state is-' + stt.cls);
      if (rwEl) {
        var rw = topoDiskRwInfo(d);
        var rwMax = Number(rwEl.getAttribute('data-topo-rw-w')) || 96;
        topoSetText(rwEl, topoTrunc(rw.text, rwMax, 10));
        topoSetClass(rwEl, 'tpo-rw' + (rw.muted ? ' is-muted' : ''));
      }
      var busy = d.busy_pct != null && !isNaN(d.busy_pct) ? Number(d.busy_pct) : 0;
      var active = !diskAsleep(d) && !diskTempSkipped(d) && !d.faulty &&
        (busy > 1.5 || Number(d.read_mbps) > 0.2 || Number(d.write_mbps) > 0.2);
      topoSetClass(ledEl, 'tpo-led' + (active ? ' is-busy' : ''));
      topoSetText(titleEl, topoDiskTip(d));
    });
  }

  function topoLiveUpdate(host, ctx) {
    var map = host._topoLive;
    if (!map) return;
    var st = (ctx && ctx.storage) || {};
    topoLiveVols(map, st);
    topoLiveArrays(map, st);
    topoLiveDisks(map, st);
  }

  function ensureTopoResize(host) {
    if (host._tpoResizeBound) return;
    host._tpoResizeBound = true;
    var timer = null;
    function check() {
      if (!state.snapshot || state.currentPage !== 'storage') return;
      var raw = Math.round(host.clientWidth || 0);
      if (!raw || (host._topoW && Math.abs(raw - host._topoW) < 4)) return;
      renderStorageTopology(snapCtx(state.snapshot));
    }
    function schedule() {
      if (timer) clearTimeout(timer);
      timer = setTimeout(check, 140);
    }
    if (typeof ResizeObserver !== 'undefined') {
      host._tpoRO = new ResizeObserver(schedule);
      host._tpoRO.observe(host);
    }
    window.addEventListener('resize', schedule);
  }

  function renderStorageTopology(ctx) {
    var host = byId('storageTopo');
    if (!host) return;
    ensureTopoResize(host);
    var model = topoModel(ctx);
    if (!model.lanes.length) {
      if (host._topoSig !== 'empty') {
        replaceHTML(host, '<div class="pool-empty">未检测到存储空间或阵列信息。</div>');
        host._topoSig = 'empty';
        host._topoLive = null;
        host._topoStruct = '';
      }
      return;
    }
    var rawW = Math.round(host.clientWidth || 0);
    if (rawW < 200) rawW = 880;
    var W = Math.round(rawW / 4) * 4;
    var sig = topoSig(model, W);
    if (host._topoSig === sig) {
      host._topoW = rawW;
      topoLiveUpdate(host, ctx);
      return;
    }
    var structSig = topoStructSig(model);
    var animate = host._topoStruct === undefined || host._topoStruct !== structSig;
    replaceHTML(host, topoBuildSvg(model, W, animate));
    host._topoSig = sig;
    host._topoStruct = structSig;
    host._topoW = rawW;
    topoIndexLive(host);
    topoLiveUpdate(host, ctx);
  }
