  // ---------- GPU / NPU ----------

  function renderAccel(kind, ctx) {
    var isGpu = kind === 'gpu';
    var label = isGpu ? 'GPU' : 'NPU';
    var d = isGpu ? ctx.gpu : ctx.npu;
    var emptyEl = byId(kind + 'Empty');
    var contentEl = byId(kind + 'Content');
    var items = (d && d.available && d.items) ? d.items : [];
    var available = items.length > 0;
    if (emptyEl) emptyEl.hidden = available;
    if (contentEl) contentEl.hidden = !available;
    if (!available) {
      setText(kind + 'EmptyNote', isGpu
        ? '系统设备信息里没有检测到 GPU；接入后会自动出现在这里。'
        : '系统设备信息里没有检测到 NPU；接入后会自动出现在这里。');
      return;
    }
    var ram = d.ram || null;
    var busy = d.busy;
    var temp = d.temp_c;
    var freq = d.freq_mhz;
    var fmax = d.freq_max_mhz;
    var metric = null;
    items.some(function (it) {
      if (it.busy_metric) { metric = it.busy_metric; return true; }
      return false;
    });

    setText(kind + 'Big', busy != null ? String(Math.round(Number(busy))) : '—');
    var subParts = [items.length + ' 个设备'];
    if (items[0] && items[0].model) subParts.push(items[0].model);
    if (d.busy_max != null && items.length > 1) subParts.push('最高 ' + fmtPct0(d.busy_max));
    if (temp != null) subParts.push('温度 ' + fmtTemp(temp));
    setText(kind + 'Sub', subParts.join(' · '));
    setText(kind + 'Count', items.length + ' 个');

    var listEl = byId(kind + 'List');
    if (listEl) {
      replaceHTML(listEl, items.map(function (it) {
        var pct = it.busy != null ? clamp(it.busy, 0, 100) : 0;
        var meta = [
          it.driver,
          it.pci_id,
          it.temp_c != null ? fmtTemp(it.temp_c) : null,
          it.freq_mhz != null ? fmtNum(it.freq_mhz, 0) + ' MHz' : null
        ].filter(Boolean).join(' · ');
        return '<div class="accelrow" data-entity="' + esc(ent(kind, it.index)) + '" role="button" tabindex="0">' +
          '<div class="ar-top"><b>' + esc(it.model || label) + '</b><span>' +
            esc(it.busy != null ? fmtPct0(it.busy) : '—') + '</span></div>' +
          '<div class="ar-meta">' + esc(meta || it.driver || '—') + '</div>' +
          '<span class="ar-bar' + (it.busy == null ? ' is-na' : '') + '">' +
            '<i style="width:' + pct.toFixed(1) + '%"></i></span>' +
          '</div>';
      }).join(''));
    }
    var footEl = byId(kind + 'Foot');
    if (footEl) {
      footEl.textContent = '数据来自系统设备信息 · 实时采集';
    }

    var noticeEl = byId(kind + 'Notice');
    if (noticeEl) {
      var msg = '';
      var cls = 'accel-notice is-warn';
      if (!d.busy_supported) {
        msg = '已检测到 ' + label + '，但当前驱动没有提供无特权的利用率读数；利用率相关字段显示「—」。' +
          (items[0] && items[0].notes && items[0].notes.length ? '（' + items[0].notes[0] + '）' : '');
      } else if (busy == null) {
        cls = 'accel-notice';
        msg = '正在读取利用率，需要两个采样点（约 1 秒）；下一次刷新后显示。';
      }
      noticeEl.hidden = !msg;
      noticeEl.className = cls;
      noticeEl.textContent = msg;
    }

    setText(kind + 'StatBusy', busy != null ? fmtPct0(busy) : '—');
    setText(kind + 'StatBusySub', metric ? (ACCEL_METRICS[metric] || '驱动上报') : '当前驱动未提供读数');

    if (ram && ram.used != null) {
      setText(kind + 'StatMem', fmtBytes(ram.used));
      if (ram.total != null) {
        var memPct = ram.total > 0 ? clamp(ram.used / ram.total * 100, 0, 100) : null;
        setText(kind + 'StatMemSub', '共 ' + fmtBytes(ram.total) + (memPct != null ? ' · ' + fmtPct0(memPct) : ''));
      } else {
        setText(kind + 'StatMemSub', '驱动上报占用（无总量）');
      }
    } else if (ram && ram.total != null) {
      setText(kind + 'StatMem', fmtBytes(ram.total));
      setText(kind + 'StatMemSub', '总量 · 已用读数不可用');
    } else {
      setText(kind + 'StatMem', '—');
      setText(kind + 'StatMemSub', isGpu ? '当前驱动未提供显存读数' : '当前驱动未提供内存读数');
    }

    setText(kind + 'StatTemp', fmtTemp(temp));
    var stTempEl = byId(kind + 'StatTemp');
    var accelTempHot = coreTempOver(temp);
    if (stTempEl) {
      stTempEl.classList.toggle('is-hot', accelTempHot);
      stTempEl.title = accelTempHot ? ('超过温度阈值 ' + fmtNum(tempLimits().cpu.warn, 0) + '°C') : '';
    }
    setText(kind + 'StatTempSub', temp != null
      ? (accelTempHot ? ('超过阈值 ' + fmtNum(tempLimits().cpu.warn, 0) + '°C') : '来自温度传感器')
      : '暂未获取温度');
    setText(kind + 'StatFreq', freq != null ? fmtNum(freq, 0) + ' MHz' : '—');
    setText(kind + 'StatFreqSub', freq != null
      ? (fmax != null ? '上限 ' + fmtNum(fmax, 0) + ' MHz' : '驱动未上报上限')
      : '当前驱动未提供频率');
    setText(kind + 'StatDev', items.length + ' 个设备');
    var drivers = [];
    items.forEach(function (it) {
      if (it.driver && drivers.indexOf(it.driver) === -1) drivers.push(it.driver);
    });
    setText(kind + 'StatDevSub', drivers.length ? drivers.join(' / ') : '未识别驱动');

    var rowsEl = byId(kind + 'Rows');
    if (rowsEl) {
      var head = '<div class="trow t-th" aria-hidden="true"><span>设备</span><span class="tnum">利用率</span><span class="tnum">' +
        (isGpu ? '显存' : '内存') + '</span><span class="tnum">温度</span><span class="tnum">频率</span></div>';
      var body = items.map(function (it) {
        var busyCell = it.busy != null
          ? '<span class="tbar"><i><u style="width:' + clamp(it.busy, 0, 100).toFixed(1) + '%"></u></i><b title="' +
            esc(fmtPct0(it.busy)) + '">' + esc(fmtPct0(it.busy)) + '</b></span>'
          : '<span class="tnum">—</span>';
        var r = it.ram || {};
        var memTxt = r.used != null && r.total != null
          ? fmtBytes(r.used) + ' / ' + fmtBytes(r.total)
          : (r.used != null ? fmtBytes(r.used) : (r.total != null ? fmtBytes(r.total) : '—'));
        var extra = [];
        if (it.state) extra.push(String(it.state));
        if (it.fw_version) extra.push('固件 ' + it.fw_version);
        if (it.device_type) extra.push(String(it.device_type));
        var tip = [it.model, it.driver, it.pci_id, it.pci, extra.join(' · '), (it.notes || []).join('；')]
          .filter(Boolean).join(' · ');
        return '<div class="trow" data-entity="' + esc(ent(kind, it.index)) + '" role="button" tabindex="0" title="' + esc(tip) + '">' +
          '<span class="tname"><b>' + esc(it.model || label) + '</b><span class="tag">' +
            esc(it.driver || '—') + '</span></span>' +
          busyCell +
          '<span class="tnum">' + esc(memTxt) + '</span>' +
          '<span class="tnum' + (coreTempOver(it.temp_c) ? ' is-hot' : '') + '">' + esc(fmtTemp(it.temp_c)) + '</span>' +
          '<span class="tnum">' + esc(it.freq_mhz != null ? fmtNum(it.freq_mhz, 0) + ' MHz' : '—') + '</span>' +
          '</div>';
      }).join('');
      replaceHTML(rowsEl, head + body);
    }
  }

