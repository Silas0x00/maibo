  // ---------- 存储页 ----------

  var SYNC_LABELS = {
    resync: '同步中', recovery: '重建中', reshape: '迁移中',
    check: '校验中', repair: '修复中'
  };

  function syncLabel(action) { return SYNC_LABELS[action] || '同步中'; }
  function isCheckAction(action) { return action === 'check' || action === 'repair'; }

  function levelLabel(level) {
    level = String(level || '').toLowerCase();
    if (!level || level === 'single' || level === 'basic') return '单盘';
    if (/^raid\d+$/.test(level)) return 'RAID ' + level.slice(4);
    if (level === 'linear') return 'Linear';
    if (level === 'multipath') return 'Multipath';
    return '阵列';
  }

  // 单成员阵列（fnOS 把独立硬盘挂成单盘 mdadm）按「单盘」呈现，
  // 不显示 RAID 字样，也不暴露内核阵列名（md0）。
  function raidLabel(arr) {
    if (!arr) return '单盘';
    if (arr.raid_label) return arr.raid_label;
    return arr.single_disk ? '单盘' : levelLabel(arr.level);
  }

  function arrayStatus(arr) {
    if (!arr) return { label: '未检测到阵列', cls: 'no' };
    if (arr.state === 'offline') return { label: '离线', cls: 'bad' };
    var sa = arr.sync && arr.sync.action;
    if (sa) return { label: syncLabel(sa), cls: isCheckAction(sa) ? 'info' : 'warn' };
    if (arr.degraded) return { label: '降级', cls: 'bad' };
    if (arr.state === 'readonly') return { label: '写保护', cls: 'warn' };
    return { label: '正常', cls: 'ok' };
  }

  function capacityClass(pct) {
    if (pct == null || isNaN(pct)) return '';
    if (Number(pct) >= 95) return 'crit';
    if (Number(pct) >= 85) return 'warn';
    return '';
  }

  function memberStateLabel(st) {
    st = String(st || '');
    if (!st) return '—';
    if (st.indexOf('in_sync') !== -1 || st === 'active') return '同步正常';
    if (st.indexOf('faulty') !== -1) return '故障';
    if (st === 'spare') return '热备';
    if (st === 'write_mostly') return '写入偏主';
    if (st === 'recovery' || st === 'resync') return '重建中';
    if (st === 'delayed') return '延迟';
    return st;
  }

  function diskAsleep(d) {
    return !!(d && (d.asleep || d.power_state === 'sleeping'));
  }

  function diskTempSkipped(d) {
    return !!(d && d.temp_skipped && d.temp_c == null && !diskAsleep(d));
  }

  // 休眠相关展示统一口径：明确休眠显示「已休眠」，休眠保护跳过的未知 / 待机盘显示「休眠中」
  function diskSleepTxt(asleep, skipped) {
    if (asleep) return '已休眠';
    if (skipped) return '休眠中';
    return '';
  }

  function diskSleepLabel(d) {
    return diskSleepTxt(diskAsleep(d), diskTempSkipped(d));
  }

  function diskState(d) {
    if (d.faulty) return { label: '故障', cls: 'bad' };
    if (diskAsleep(d)) return { label: '已休眠', cls: 'no' };
    if (diskTempSkipped(d)) return { label: '休眠中', cls: 'no' };
    if (d.spare) return { label: '备用', cls: 'info' };
    if (d.member_state) {
      var st = String(d.member_state);
      if (st.indexOf('in_sync') !== -1 || st === 'active') return { label: '正常', cls: 'ok' };
      if (st.indexOf('faulty') !== -1) return { label: '故障', cls: 'bad' };
      return { label: memberStateLabel(st), cls: 'warn' };
    }
    if (d.system) return { label: '系统盘', cls: 'info' };
    return { label: '未入阵列', cls: 'no' };
  }

  // ---------- 温度阈值与超温判定（与服务端规则同源） ----------

  function tempRuleList() {
    if (state.rules && state.rules.length) return state.rules;
    if (state.alerts && state.alerts.rules && state.alerts.rules.length) return state.alerts.rules;
    var sr = state.snapshot && state.snapshot.alerts && state.snapshot.alerts.rules;
    return (sr && sr.length) ? sr : null;
  }

  function ruleValueNum(r, key, fallback) {
    if (!r) return fallback;
    if (r.values && r.values[key] != null && isFinite(Number(r.values[key]))) return Number(r.values[key]);
    if (r[key] != null && isFinite(Number(r[key]))) return Number(r[key]);
    if (r.defaults && r.defaults[key] != null && isFinite(Number(r.defaults[key]))) return Number(r.defaults[key]);
    return fallback;
  }

  function tempLimits() {
    var lim = {
      cpu: { warn: 90, crit: 90, duration: 3 },
      hdd: { warn: 45, crit: 55 },
      ssd: { warn: 60, crit: 70 },
      nvme: { warn: 70, crit: 80 }
    };
    (tempRuleList() || []).forEach(function (r) {
      if (!r) return;
      if (r.id === 'temp_high') {
        var th = ruleValueNum(r, 'threshold', 90);
        var dm = (r.values && r.values.duration_min != null)
          ? Number(r.values.duration_min)
          : (r.duration != null ? Number(r.duration) / 60 : 3);
        lim.cpu = { warn: th, crit: th, duration: isFinite(dm) ? dm : 3 };
      } else if (r.id === 'disk_temp') {
        lim.hdd = { warn: ruleValueNum(r, 'warn_hdd', 45), crit: ruleValueNum(r, 'crit_hdd', 55) };
        lim.ssd = { warn: ruleValueNum(r, 'warn_ssd', 60), crit: ruleValueNum(r, 'crit_ssd', 70) };
        lim.nvme = { warn: ruleValueNum(r, 'warn_nvme', 70), crit: ruleValueNum(r, 'crit_nvme', 80) };
      }
    });
    return lim;
  }

  function coreTempOver(t) {
    return t != null && !isNaN(t) && Number(t) >= tempLimits().cpu.warn;
  }

  function diskKindOf(d) {
    if (!d) return 'ssd';
    var name = String(d.name || '').toLowerCase();
    var ty = String(d.type || '');
    if (name.indexOf('nvme') !== -1 || /nvme/i.test(ty)) return 'nvme';
    if (d.rotational === true || ty === 'HDD' || /\bhdd\b/i.test(ty) || ty.indexOf('机械') !== -1) return 'hdd';
    return 'ssd';
  }

  function driveThresholds(type) {
    var lim = tempLimits();
    return lim[type] || lim.ssd;
  }

  function driveTier(temp, type) {
    if (temp == null || isNaN(temp)) return null;
    var th = driveThresholds(type);
    if (Number(temp) >= th.crit) return 'crit';
    if (Number(temp) >= th.warn) return 'warn';
    return null;
  }

  function diskTempThresholds(d) {
    return driveThresholds(diskKindOf(d));
  }

  function diskTempTier(d) {
    if (!d) return null;
    return driveTier(d.temp_c, diskKindOf(d));
  }

  function diskTempHot(d) { return !!diskTempTier(d); }

  function diskTempNote(d) {
    var tier = diskTempTier(d);
    if (!tier) return '';
    var th = diskTempThresholds(d);
    return (tier === 'crit' ? '达到告警阈值 ' : '超过留意阈值 ') +
      fmtNum(tier === 'crit' ? th.crit : th.warn, 0) + '°C';
  }

  function raidRiskSentence(arr) {
    if (!arr) return '未检测到 RAID 阵列；若为单盘或直通盘，没有冗余，盘坏即全部丢失。';
    var lvl = String(arr.level || '').toLowerCase();
    var rem = arr.remaining_fault_tolerance;
    if (arr.single_disk) {
      return '这个存储空间只有 1 块硬盘，没有镜像保护；盘坏即全部丢失，请确保有独立备份。';
    }
    if (lvl === 'raid0' || lvl === 'linear') {
      return 'RAID 0 无冗余，任一成员盘故障即全部丢失；没有重建机会，唯一保险是独立备份。';
    }
    if (lvl === 'raid5') {
      if (arr.state === 'offline') return '阵列已离线，存储空间不可用；先不要重建或初始化，优先排查成员盘与接线。';
      if (arr.degraded) return '已降级：剩余容错 0，再坏 1 块盘将丢失整个存储空间；优先备份并尽快更换故障盘。';
      return '可容忍 1 块盘故障；重建期间再掉 1 块盘即整池丢失，平时关注温度、成员掉线与一致性校验。';
    }
    if (lvl === 'raid6') {
      if (arr.degraded) {
        return rem > 0
          ? ('已降级：剩余容错 ' + rem + '，再坏 ' + rem + ' 块盘才会丢失；尽快更换故障盘。')
          : '已降级：剩余容错 0，再坏 1 块盘将丢失整个存储空间。';
      }
      return '可容忍 2 块盘故障；重建 / 降级期间避免再掉盘，写惩罚更大，关注温度与成员状态。';
    }
    if (lvl === 'raid1' || lvl === 'raid10') {
      if (arr.degraded) {
        return rem > 0 ? ('已降级：剩余容错 ' + rem + '，尽快更换故障盘。')
          : '已降级：剩余容错 0，再坏 1 块盘将丢失整个存储空间。';
      }
      return lvl === 'raid1'
        ? ('镜像可容忍至多 ' + arr.fault_tolerance + ' 块盘故障；关注降级状态与重建进度。')
        : '每组镜像可容忍 1 块盘故障；同组两块同时故障即丢失（取决于布局），重建较快。';
    }
    return arr.degraded ? '阵列处于降级状态，请优先备份并检查故障盘。'
      : '已获取阵列状态，但该级别无冗余或未确认容错；请确保有独立备份。';
  }

  function syncRiskText(arr) {
    var sa = arr.sync && arr.sync.action;
    var lvl = String(arr.level || '').toLowerCase();
    if (isCheckAction(sa)) {
      if (sa === 'repair') return '正在修复不一致的数据块；期间可正常使用，建议避开高负载与大写入。';
      return '一致性校验会读取全部成员盘，速度较慢；期间可正常使用，建议避开高峰。';
    }
    if (lvl === 'raid5') return 'RAID 5 重建 / 同步期间再掉 1 块盘会整池丢失；避免断电与大写入，关注其余成员温度。';
    if (lvl === 'raid6') return 'RAID 6 重建 / 同步期间再掉 2 块盘才会丢失；仍应避免断电与大写入，关注成员温度。';
    if (lvl === 'raid1' || lvl === 'raid10') return '镜像重建 / 同步期间避免断电、拔盘与高负载；关注另一份镜像的状态。';
    if (lvl === 'raid0' || lvl === 'linear') return '该阵列没有冗余，重建 / 同步期间避免断电与拔盘。';
    return '同步期间避免断电、拔盘与大写入，关注成员状态与温度。';
  }

  function storageSevRank(sev) { return sev === 'bad' ? 3 : (sev === 'warn' ? 2 : 1); }

  function renderStorageAlert(arrays, vols) {
    var host = byId('storageAlert');
    if (!host) return;
    var volByArr = {};
    (vols || []).forEach(function (v) {
      var an = v.array || (v.arrays && v.arrays[0]);
      if (an && v.kind !== 'system') volByArr[an] = v;
    });
    var rows = [];
    var worst = 'warn';
    (arrays || []).forEach(function (arr) {
      var sa = arr.sync && arr.sync.action;
      var offline = arr.state === 'offline';
      if (!offline && !arr.degraded && !sa) return;
      var label = sa ? syncLabel(sa) : (offline ? '离线' : '降级');
      var sev = offline ? 'bad' : (isCheckAction(sa) ? 'info' : (arr.degraded && !sa ? 'bad' : 'warn'));
      if (storageSevRank(sev) > storageSevRank(worst)) worst = sev;
      var v = volByArr[arr.name];
      var target = v ? (v.id || v.mount) : arr.name;
      var volTxt = v ? (v.label || v.mount) : ((arr.volumes || [])[0] || '');
      var subBits = [];
      if (!arr.single_disk && arr.raid_disks != null && arr.active_disks != null) {
        subBits.push(arr.raid_disks + ' 块成员 · ' + arr.active_disks + ' 块在线');
      }
      if (volTxt) subBits.push(volTxt);
      var p = sa ? arr.sync.pct : null;
      var pctValid = p != null && !isNaN(p);
      var arrTitle = arr.single_disk ? raidLabel(arr) : (arr.name + ' · ' + raidLabel(arr));
      var head = '<span class="st-alert-ic"><svg class="ic" aria-hidden="true"><use href="#i-disk"/></svg></span>' +
        '<b class="st-alert-title">' + esc(arrTitle + ' ' + label) + '</b>' +
        '<span class="st-alert-sub">' + esc(subBits.join(' · ')) + '</span>' +
        '<span class="st-alert-pct">' + esc(pctValid ? fmtPct1(p) : label) + '</span>';
      var bar = pctValid
        ? '<div class="st-alert-bar"><i style="width:' + clamp(p, 0, 100).toFixed(1) + '%"></i></div>' : '';
      var riskTxt = sa
        ? ((arr.degraded ? '已降级，剩余容错 ' + (arr.remaining_fault_tolerance || 0) + '：' : '') + syncRiskText(arr))
        : raidRiskSentence(arr);
      var metaBits = [];
      if (sa && arr.sync.speed_mbps != null) metaBits.push(fmtRate(arr.sync.speed_mbps));
      if (sa && arr.sync.eta_seconds != null) metaBits.push('预计剩余 ' + fmtDurationShort(arr.sync.eta_seconds));
      rows.push('<div class="st-alert-row" data-sev="' + sev + '">' +
        '<div class="st-alert-head">' + head + '</div>' + bar +
        '<div class="st-alert-foot"><span class="st-alert-risk">' + esc(riskTxt) + '</span>' +
        '<span class="st-alert-acts">' + (metaBits.length ? '<span>' + esc(metaBits.join(' · ')) + '</span>' : '') +
        '<button type="button" class="link" data-jump-pool="' + esc(target) + '">查看存储空间</button></span></div>' +
        '</div>');
    });
    if (!rows.length) {
      if (host.innerHTML !== '') host.innerHTML = '';
      if (!host.hidden) host.hidden = true;
      return;
    }
    host.dataset.sev = worst;
    replaceHTML(host, rows.join(''));
    host.hidden = false;
  }

  function renderStorageSummary(st, vols, disks, arrays) {
    var el = byId('diskSummary');
    if (!el) return;
    var dataVols = (vols || []).filter(function (v) { return v.kind !== 'system'; });
    var sysVols = (vols || []).filter(function (v) { return v.kind === 'system'; });
    // 单成员阵列（fnOS 的单盘卷）按单盘存储空间单独计数与统计异常，不混进 RAID 阵列
    var allArrays = arrays || [];
    var realArrays = allArrays.filter(function (a) { return !a.single_disk; });
    var singles = allArrays.filter(function (a) { return !!a.single_disk; });
    function pushIssues(list, prefix) {
      var offline = list.filter(function (a) { return a.state === 'offline'; });
      var degraded = list.filter(function (a) { return a.degraded && a.state !== 'offline'; });
      var readonly = list.filter(function (a) { return a.state === 'readonly' && !a.degraded; });
      var syncing = list.filter(function (a) { return a.sync && a.sync.action; });
      if (offline.length) parts.push('<span class="spill is-bad">' + offline.length + ' 个离线</span>');
      if (degraded.length) parts.push('<span class="spill is-bad">' + degraded.length + ' 个降级</span>');
      if (readonly.length) parts.push('<span class="spill is-warn">' + readonly.length + ' 个写保护</span>');
      if (syncing.length) parts.push('<span class="spill is-warn">' + syncing.length + ' 个' + syncLabel(syncing[0].sync.action) + '</span>');
      return !offline.length && !degraded.length && !readonly.length && !syncing.length;
    }
    var parts = [];
    parts.push('<span class="spill">' + (disks || []).length + ' 块磁盘</span>');
    parts.push('<span class="spill">' + dataVols.length + ' 个存储空间</span>');
    if (sysVols.length) parts.push('<span class="spill">' + sysVols.length + ' 块系统盘</span>');
    if (realArrays.length) {
      parts.push('<span class="spill">' + realArrays.length + ' 个 RAID 阵列</span>');
      if (pushIssues(realArrays, 'array')) parts.push('<span class="spill is-ok">阵列正常</span>');
    }
    if (singles.length) {
      parts.push('<span class="spill">' + singles.length + ' 个单盘存储空间</span>');
      if (pushIssues(singles, 'single') && !realArrays.length) parts.push('<span class="spill is-ok">全部正常</span>');
    }
    if (!allArrays.length) {
      parts.push('<span class="spill">未检测到 RAID 阵列</span>');
    }
    el.innerHTML = parts.join('');
  }

  var CAP_VOL_ROWS = 4;

  function volumeSum(list) {
    var total = 0, used = 0, avail = 0;
    (list || []).forEach(function (v) {
      total += Number(v.total) || 0;
      used += Number(v.used) || 0;
      avail += Number(v.avail) || 0;
    });
    return { total: total, used: used, avail: avail, pct: total > 0 ? (used / total * 100) : null };
  }

  function storagePoolUsage(st) {
    var vols = (st && st.volumes) || [];
    var dataVols = vols.filter(function (v) { return v.kind !== 'system'; });
    var pool = dataVols.length ? dataVols : vols;
    if (!pool.length) {
      return {
        has: !!(st && st.total > 0 && st.used != null),
        total: st ? st.total : null, used: st ? st.used : null,
        avail: st ? st.avail : null, pct: st ? st.pct : null
      };
    }
    var sum = volumeSum(pool);
    return {
      has: sum.total > 0,
      total: sum.total,
      used: sum.total > 0 ? sum.used : null,
      avail: sum.avail,
      pct: sum.pct
    };
  }

  function dcapSegHtml(v) {
    var p = v.pct != null && !isNaN(v.pct) ? clamp(v.pct, 0, 100) : 0;
    var cls = capacityClass(v.pct);
    var g = Math.max(1, Math.round(Number(v.total) || 1));
    var key = v.id || v.mount || '';
    var label = v.label || v.mount || '存储空间';
    var pctTxt = fmtPct1(v.pct);
    var usedTxt = fmtBytes(v.used);
    var totalTxt = fmtBytes(v.total);
    return '<span class="dcap-seg ' + cls + '" data-poolseg="' + esc(key) + '"' +
      ' data-poolseg-label="' + esc(label) + '"' +
      ' data-poolseg-mount="' + esc(v.mount || '—') + '"' +
      ' data-poolseg-used="' + esc(usedTxt) + '"' +
      ' data-poolseg-avail="' + esc(fmtBytes(v.avail)) + '"' +
      ' data-poolseg-total="' + esc(totalTxt) + '"' +
      ' data-poolseg-pct="' + esc(pctTxt) + '"' +
      ' role="button" tabindex="0" aria-describedby="infoPop" aria-expanded="false" aria-label="' +
      esc(label + ' 已用 ' + pctTxt + ' · ' + usedTxt + ' / ' + totalTxt + '，查看占比与可用空间') + '"' +
      ' style="flex:' + g + ' 1 0"><i style="width:' + p.toFixed(1) + '%"></i></span>';
  }

  function dcapRestSegHtml(rest) {
    var agg = volumeSum(rest);
    var cls = capacityClass(agg.pct);
    var n = rest.length;
    var name = '另有 ' + n + ' 个存储空间';
    var pctTxt = fmtPct1(agg.pct);
    var usedTxt = fmtBytes(agg.used);
    var totalTxt = fmtBytes(agg.total);
    var g = Math.max(1, Math.round(Number(agg.total) || 1));
    var pct = agg.pct != null && !isNaN(agg.pct) ? clamp(agg.pct, 0, 100) : 0;
    return '<span class="dcap-seg is-rest' + (cls ? ' ' + cls : '') + '" data-poolseg="__rest"' +
      ' data-poolseg-rest="1" data-poolseg-count="' + n + '"' +
      ' data-poolseg-label="' + esc(name) + '"' +
      ' data-poolseg-used="' + esc(usedTxt) + '"' +
      ' data-poolseg-avail="' + esc(fmtBytes(agg.avail)) + '"' +
      ' data-poolseg-total="' + esc(totalTxt) + '"' +
      ' data-poolseg-pct="' + esc(pctTxt) + '"' +
      ' role="button" tabindex="0" aria-describedby="infoPop" aria-expanded="false" aria-label="' +
      esc(name + ' 已用 ' + pctTxt + ' · ' + usedTxt + ' / ' + totalTxt + '，查看占比与可用空间') + '"' +
      ' style="flex:' + g + ' 1 0"><i style="width:' + pct.toFixed(1) + '%"></i></span>';
  }

  function dcapRowHtml(v) {
    return '<button type="button" class="dcap-row" data-jump-pool="' + esc(v.id || v.mount || '') + '" title="查看 ' + esc(v.label || v.mount || '') + (v.readonly ? '（只读挂载）' : '') + ' 详情">' +
      '<span class="dcap-dot"></span><b>' + esc(v.label || v.mount || '存储空间') + '</b>' +
      '<span class="dcap-mnt">' + esc((v.mount || '') + (v.readonly ? ' · 只读挂载' : '')) + '</span>' +
      '<span class="dcap-usage">' + esc(fmtBytes(v.used) + ' / ' + fmtBytes(v.total)) + '</span>' +
      '<span class="dcap-pct ' + capacityClass(v.pct) + '">' + esc(fmtPct1(v.pct)) + '</span>' +
      '<svg class="ic" aria-hidden="true"><use href="#i-chev"/></svg></button>';
  }

  function dcapSysRowHtml(v) {
    return '<button type="button" class="dcap-row is-sys" data-jump-pool="' + esc(v.id || v.mount || '') + '" title="查看' + esc(v.label || '系统盘') + '详情（不计入上方容量合计）' + (v.readonly ? ' · 只读挂载' : '') + '">' +
      '<span class="dcap-dot"></span><b>' + esc(v.label || '系统盘') + '</b>' +
      '<span class="dcap-mnt">' + esc((v.mount || '') + (v.readonly ? ' · 只读挂载' : '')) + '</span>' +
      '<span class="dcap-usage">' + esc(fmtBytes(v.used) + ' / ' + fmtBytes(v.total)) + '</span>' +
      '<span class="dcap-pct ' + capacityClass(v.pct) + '">' + esc(fmtPct1(v.pct)) + '</span>' +
      '<svg class="ic" aria-hidden="true"><use href="#i-chev"/></svg></button>';
  }

  function dcapRestRowHtml(rest, totalCount) {
    var agg = volumeSum(rest);
    var cls = capacityClass(agg.pct);
    var n = rest.length;
    var pctTxt = fmtPct1(agg.pct);
    return '<button type="button" class="dcap-row is-rest" data-vol-toggle="cap" data-poolseg-row="__rest"' +
      ' aria-expanded="false" aria-label="' + esc('另有 ' + n + ' 个存储空间，已用 ' + pctTxt + '，展开查看全部 ' + totalCount + ' 个存储空间') + '"' +
      ' title="' + esc('展开查看全部 ' + totalCount + ' 个存储空间') + '">' +
      '<span class="dcap-dot"></span><b>' + esc('另有 ' + n + ' 个存储空间') + '</b>' +
      '<span class="dcap-usage">' + esc(fmtBytes(agg.used) + ' / ' + fmtBytes(agg.total)) + '</span>' +
      '<span class="dcap-pct ' + cls + '">' + esc(pctTxt) + '</span>' +
      '<svg class="ic" aria-hidden="true"><use href="#i-chev"/></svg></button>';
  }

  function dcapMoreRowHtml() {
    var label = '收起，只看前 ' + CAP_VOL_ROWS + ' 个';
    return '<button type="button" class="dcap-row is-collapse" data-vol-toggle="cap" aria-expanded="true"' +
      ' aria-label="' + esc('收起存储空间列表，只看前 ' + CAP_VOL_ROWS + ' 个') + '" title="' + esc(label) + '">' +
      '<span class="dcap-more-txt">' + esc(label) + '</span>' +
      '<svg class="ic" aria-hidden="true"><use href="#i-chev"/></svg></button>';
  }

  function renderCapacityBar(bar, poolVols, shown, rest) {
    if (!bar) return;
    bar.hidden = !poolVols.length;
    var barHtml = shown.map(dcapSegHtml).join('') + (rest.length ? dcapRestSegHtml(rest) : '');
    var segCount = shown.length + (rest.length ? 1 : 0);
    bar.classList.toggle('is-dense', segCount > 8);
    if (bar._html !== barHtml) {
      replaceHTML(bar, barHtml);
      bar._html = barHtml;
    }
  }

  function renderCapacityList(list, shown, rest, sysVols, totalCount, open, collapse) {
    if (!list) return;
    var oldScroll = list.querySelector('.dcap-scroll');
    var prevTop = oldScroll ? oldScroll.scrollTop : 0;
    var rowsHtml = shown.map(dcapRowHtml).join('');
    var sysHtml = sysVols.map(dcapSysRowHtml).join('');
    var toggleHtml = rest.length ? dcapRestRowHtml(rest, totalCount)
      : (collapse ? dcapMoreRowHtml() : '');
    var html = '';
    if (shown.length || toggleHtml || sysHtml) {
      html = '<div class="dcap-scroll' + (open ? ' is-all' : '') + '">' + rowsHtml + '</div>' +
        toggleHtml + sysHtml;
    }
    if (list._html === html) return;
    replaceHTML(list, html);
    list._html = html;
    var newScroll = list.querySelector('.dcap-scroll');
    if (newScroll && prevTop > 0) newScroll.scrollTop = prevTop;
  }

  function toggleCapVols() {
    state.capVolsOpen = !state.capVolsOpen;
    var snap = state.snapshot;
    var st = (snap && snap.storage) || {};
    renderStorageCapacity(st, st.volumes || []);
    var btn = $('#diskCapList [data-vol-toggle="cap"]');
    if (btn) {
      if (btn.scrollIntoView) btn.scrollIntoView({ block: 'nearest' });
      try { btn.focus({ preventScroll: true }); } catch (e) { try { btn.focus(); } catch (e2) {} }
    }
  }

  function renderStorageCapacity(st, vols) {
    var dataVols = (vols || []).filter(function (v) { return v.kind !== 'system'; });
    var sysVols = (vols || []).filter(function (v) { return v.kind === 'system'; });
    var poolVols = dataVols.length ? dataVols : (vols || []);
    if (!dataVols.length) sysVols = [];
    var sum = volumeSum(poolVols);
    var tot = sum.total, used = sum.used, avail = sum.avail, pct = sum.pct;
    if (poolVols.length <= CAP_VOL_ROWS) state.capVolsOpen = false;
    var collapse = poolVols.length > CAP_VOL_ROWS;
    var open = collapse && !!state.capVolsOpen;
    var shown = collapse && !open ? poolVols.slice(0, CAP_VOL_ROWS) : poolVols;
    var rest = collapse && !open ? poolVols.slice(CAP_VOL_ROWS) : [];
    var usedSplit = splitBytes(tot > 0 ? used : null);
    setText('diskBig', tot > 0 ? usedSplit.num : '—');
    setText('diskUnit', tot > 0 ? usedSplit.unit : '');
    setText('diskSub', tot > 0
      ? ('已用 ' + fmtPct1(pct) + ' · 共 ' + fmtBytes(tot) + ' · 可用 ' + fmtBytes(avail))
      : '未检测到已挂载的存储空间');
    var bar = byId('diskCapBar');
    renderCapacityBar(bar, poolVols, shown, rest);
    renderCapacityList(byId('diskCapList'), shown, rest, sysVols, poolVols.length, open, collapse);
    if (activePoolSeg) highlightPoolSeg(activePoolSeg);
    if (popEl && popTrigger && popTrigger.hasAttribute && popTrigger.hasAttribute('data-poolseg') &&
        popEl.classList.contains('on')) {
      // 轮询可能替换色条节点：按 key 重新挂接，读数与位置保持最新
      var freshSeg = null;
      if (bar && activePoolSeg) {
        $$('.dcap-seg', bar).forEach(function (seg) {
          if (seg.dataset.poolseg === activePoolSeg) freshSeg = seg;
        });
      }
      if (freshSeg) {
        popTrigger = freshSeg;
        var freshPool = popContentFor(freshSeg);
        if (freshPool && popTitleEl && popBodyEl) {
          popTitleEl.textContent = freshPool.title;
          popBodyEl.innerHTML = freshPool.html;
          popEl.dataset.kind = freshPool.kind;
          positionPop(freshSeg);
        }
      } else {
        closePop(true);
      }
    }
    var trEl = byId('diskTrend');
    if (!trEl) return;
    var tr = st.trend;
    if (!tr) { trEl.textContent = '容量趋势 · 数据积累中'; return; }
    if (tr.reason) {
      trEl.textContent = '容量趋势 · ' + tr.reason + '（至少 10 分钟）';
      return;
    }
    var perDay = tr.growth_bytes_per_day;
    if (perDay == null) {
      trEl.textContent = '容量趋势 · 数据积累中';
      return;
    }
    var sign = perDay > 0 ? '+' : (perDay < 0 ? '−' : '');
    var span = tr.span_seconds || 0;
    var winTxt = span >= 3600
      ? ('近 ' + trimZeros((span / 3600).toFixed(1)) + ' 小时')
      : ('近 ' + Math.max(1, Math.round(span / 60)) + ' 分钟');
    var head = '容量趋势（' + winTxt + '）· ' + sign + fmtBytes(Math.abs(perDay)) + '/天';
    if (perDay > 0 && tr.days_to_full != null && tr.days_to_full > 0) {
      var dtext = tr.days_to_full >= 365
        ? ('约 ' + trimZeros((tr.days_to_full / 365).toFixed(1)) + ' 年')
        : ('约 ' + fmtDurationShort(tr.days_to_full * 86400));
      trEl.textContent = head + ' · 预计' + dtext + '后写满';
    } else if (perDay > 0) {
      trEl.textContent = head + ' · 按当前总量估算';
    } else {
      trEl.textContent = head;
    }
  }

  function smartBadCount(s) {
    if (!s || !s.ok) return null;
    var v = 0, any = false;
    ['reallocated', 'pending', 'offline_uncorrectable', 'reported_uncorrectable', 'media_errors']
      .forEach(function (k) {
        if (s[k] != null) {
          any = true;
          v += Math.max(0, Number(s[k]) || 0);
        }
      });
    return any ? v : null;
  }

  function smartHealthShort(s) {
    if (!s || !s.ok) return { text: '—', cls: '' };
    if (s.healthy === false || (s.critical_warning || 0) > 0 || (s.media_errors || 0) > 0) {
      return { text: '异常', cls: 't-smart-bad' };
    }
    if ((smartBadCount(s) || 0) > 0) return { text: '留意', cls: 't-smart-warn' };
    if (s.healthy === true) return { text: '良好', cls: 't-smart-ok' };
    return { text: '—', cls: '' };
  }

  function diskSmartCells(d, sm, smartAny) {
    if (!smartAny) return '';
    var asleep = diskAsleep(d) || !!(sm && sm.skipped && sm.asleep);
    var skipped = !asleep && (diskTempSkipped(d) || !!(sm && sm.skipped));
    var info = smartHealthShort(sm);
    var txt = asleep ? '已休眠' : (skipped ? '休眠中' : info.text);
    var title = asleep ? '已休眠，未主动读取 SMART'
      : (skipped ? '休眠中，为避免唤醒未读取 SMART' : ((sm && sm.error) ? sm.error : ''));
    var ok = !!(sm && sm.ok);
    return '<span class="tcell-pill pro-only"><span class="tcell-main ' + (asleep || skipped ? 'is-muted' : info.cls) + '"' +
      (title ? ' title="' + esc(title) + '"' : '') + '>' + esc(txt) + '</span></span>' +
      '<span class="tnum tcell-main pro-only"' + (ok && sm.power_on_hours != null ? ' title="' + esc('通电 ' + fmtPowerHours(sm.power_on_hours)) + '"' : '') + '>' +
      esc(ok && sm.power_on_hours != null ? fmtPowerShort(sm.power_on_hours) : '—') + '</span>';
  }

  function renderDiskTable(st, vols, arrays, disks) {
    var host = byId('diskTable');
    if (!host) return;
    var smartMap = (st && st.smart && st.smart.disks) || {};
    var volLabel = {};
    var volRo = {};
    var sysFstype = '';
    (vols || []).forEach(function (v) {
      volLabel[v.mount] = v.kind === 'system' ? '系统盘' : (v.label || v.mount);
      if (v.readonly) volRo[v.mount] = true;
      if (v.kind === 'system' && v.fstype) sysFstype = v.fstype;
    });
    var arrMap = {};
    (arrays || []).forEach(function (a) { arrMap[a.name] = a; });
    var countEl = byId('diskCount');
    if (countEl) countEl.textContent = (disks || []).length + ' 块';
    var smartOkCount = 0;
    (disks || []).forEach(function (d) {
      var sm = smartMap[d.name];
      if (sm && sm.ok) smartOkCount++;
    });
    var smartAny = smartOkCount > 0;
    host.classList.toggle('has-smart', smartAny);
    var permBtn = byId('smartPermBtn');
    if (permBtn) {
      var btnTxt = smartAny ? 'SMART 权限说明' : 'SMART 需系统权限 · 如何获取';
      if (permBtn.textContent !== btnTxt) permBtn.textContent = btnTxt;
      permBtn.title = smartAny
        ? '查看 SMART 与系统权限说明'
        : '健康、寿命、通电时长与坏道计数需要系统权限；点击查看原因与获取方式';
    }
    var noteEl = byId('diskSmartNote');
    if (noteEl) {
      var skipN = (disks || []).filter(function (d) { return diskAsleep(d) || diskTempSkipped(d); }).length;
      if (!(disks || []).length) {
        noteEl.innerHTML = '';
      } else if (!smartAny) {
        noteEl.innerHTML = '<span><b>健康、寿命、通电时长与坏道计数</b> 需要系统权限，当前未能读取，因此不显示这些列；</span>' +
          '<button type="button" class="link" data-perm-info="1">无法读取的原因与获取方式</button>';
      } else if (smartOkCount < disks.length) {
        noteEl.innerHTML = '<span>已读取 <b>' + smartOkCount + ' / ' + disks.length + '</b> 块磁盘的 SMART；其余不可用项显示「—」' +
          (skipN ? '（其中 ' + skipN + ' 块休眠中）' : '') + '。</span>';
      } else {
        noteEl.innerHTML = '<span><b>SMART 已读取</b> · 健康、寿命与通电时长来自系统健康信息。</span>';
      }
    }
    var envEl = byId('diskEnvSummary');
    if (!disks || !disks.length) {
      host.innerHTML = '<div class="pool-empty">未检测到磁盘信息</div>';
      if (envEl) envEl.textContent = '—';
      return;
    }
    var tempMax = null, tempDisk = null, busyMax = null, busyDisk = null;
    disks.forEach(function (d) {
      if (d.temp_c != null && !isNaN(d.temp_c) && (tempMax == null || d.temp_c > tempMax)) { tempMax = d.temp_c; tempDisk = d; }
      if (d.busy_pct != null && !isNaN(d.busy_pct) && (busyMax == null || d.busy_pct > busyMax)) { busyMax = d.busy_pct; busyDisk = d; }
    });
    if (envEl) {
      var tempHot = tempDisk && diskTempTier(tempDisk);
      var tempTxt = tempDisk ? (fmtTemp(tempMax) + '（' + tempDisk.name + '）' +
        (tempHot ? ' · ' + diskTempNote(tempDisk) : '')) : '—';
      envEl.innerHTML = '<span' + (tempHot ? ' class="is-hot"' : '') + '>最高温度 ' + esc(tempTxt) + '</span>' +
        '<span class="pro-only"> · 最高繁忙 ' + esc(busyDisk ? (fmtPct1(busyMax) + '（' + busyDisk.name + '）') : '—') + '</span>';
    }
    var head = '<div class="trow t-th">' +
      '<span>磁盘 / 型号</span><span class="tnum">容量</span><span class="tnum">温度</span><span>状态</span><span>所属</span>' +
      '<span class="tnum">读取</span><span class="tnum">写入</span><span class="tnum pro-only">繁忙度' + infoBtn('busy') + '</span>' +
      (smartAny ? '<span class="pro-only">健康</span><span class="tnum pro-only">通电时长</span>' : '') +
      '</div>';
    var rows = disks.map(function (d) {
      var stt = diskState(d);
      var hot = diskTempHot(d);
      var ownVols = [];
      var ownRo = false;
      (d.volumes || []).forEach(function (m) {
        var lb = volLabel[m] || m;
        if (ownVols.indexOf(lb) === -1) ownVols.push(lb);
        if (volRo[m]) ownRo = true;
      });
      var arrNames = d.arrays && d.arrays.length ? d.arrays : (d.array ? [d.array] : []);
      var arr = arrNames.length ? arrMap[arrNames[0]] : null;
      var lvl = arr ? raidLabel(arr) : '';
      var ownTop, ownSubBits = [];
      if (ownVols.length) {
        ownTop = ownVols.join('、');
        // 单盘卷不显示 RAID 字样与内核阵列名，只说明「单盘 · 无冗余」
        if (arr && arr.single_disk) ownSubBits.push('单盘 · 无冗余');
        else if (lvl) ownSubBits.push(lvl);
        if (ownRo) ownSubBits.push('只读挂载');
        if (d.system && sysFstype) ownSubBits.push(sysFstype);
      } else if (arr) {
        ownTop = lvl || '阵列';
        if (d.system) ownSubBits.push('系统盘');
      } else {
        ownTop = d.system ? '系统盘' : '未分配';
        if (d.system && sysFstype) ownSubBits.push(sysFstype);
        if (d.system) ownSubBits.push('不入阵列');
      }
      var slotHtml = d.slot != null ? '<span class="tslot pro-only">阵列槽位 ' + esc(String(d.slot)) + '</span>' : '';
      var busy = d.busy_pct != null && !isNaN(d.busy_pct) ? clamp(d.busy_pct, 0, 100) : 0;
      var smartCells = diskSmartCells(d, smartMap[d.name] || null, smartAny);
      var dAsleep = diskAsleep(d);
      var dSkipped = diskTempSkipped(d);
      var tempTxt = d.temp_c != null && !isNaN(d.temp_c) ? fmtTemp(d.temp_c) : (diskSleepLabel(d) || '—');
      var tempCls = d.temp_c != null ? (hot ? ' is-hot' : '') : ((dAsleep || dSkipped) ? ' is-muted' : '');
      var tempTitle = d.temp_c != null ? (hot ? diskTempNote(d) : '') : (dAsleep ? '磁盘已休眠，未主动读取温度' : (dSkipped ? '磁盘休眠中，已跳过温度读取以免唤醒；可在 设置 → 采集 中允许唤醒' : ''));
      return '<div class="trow" data-entity="' + esc(ent('disk', d.name)) + '" role="button" tabindex="0" title="查看 ' + esc(d.name) + ' 详情">' +
        '<span class="tdisk">' + procAvatarHtml(d.name || '', 'disk') +
        '<span class="tdisk-col"><b>' + esc(entityLabelOf('disk', d.name, d.name)) + slotHtml + watchTagHtml('disk', d.name) + '</b><em>' + esc(d.model || '—') + '</em></span></span>' +
        '<span class="tnum">' + esc(fmtBytes(d.size_bytes)) + '</span>' +
        '<span class="tnum tcell-main' + tempCls + '"' +
          (tempTitle ? ' title="' + esc(tempTitle) + '"' : '') + '>' + esc(tempTxt) + '</span>' +
        '<span class="tcell-pill"><span class="pill ' + stt.cls + '"><i></i>' + esc(stt.label) + '</span></span>' +
        '<span class="t-own"><b>' + esc(ownTop) + '</b><span>' + esc(ownSubBits.join(' · ')) + '</span></span>' +
        '<span class="tnum">' + esc(fmtRate(d.read_mbps)) + '</span>' +
        '<span class="tnum">' + esc(fmtRate(d.write_mbps)) + '</span>' +
        '<span class="tnum tbar pro-only c-disk"><i><u style="width:' + busy.toFixed(1) + '%"></u></i><b title="' + esc(fmtPct1(d.busy_pct)) + '">' + esc(fmtPct1(d.busy_pct)) + '</b></span>' +
        smartCells +
        '</div>';
    }).join('');
    replaceHTML(host, head + rows);
  }

  function renderStorageApps(ctx) {
    var host = byId('storageApps');
    if (!host) return;
    var srcEl = byId('storageAppsSrc');
    var topEl = byId('storageTopWriter');
    if (topEl) topEl.hidden = true;
    var boxes = ctx.boxes || {};
    var items = (boxes.items || []).filter(function (c) { return c && c.state === 'running'; });
    var hasData = items.some(function (c) {
      return c.disk_read_bytes != null || c.disk_write_bytes != null ||
        c.disk_read_mbps != null || c.disk_write_mbps != null;
    });
    if (!boxes.available || !items.length) {
      if (srcEl) srcEl.textContent = '容器引擎不可用';
      host.innerHTML = '<div class="t-apps-empty"><b>未检测到可用的容器引擎</b>' +
        '容器应用的读写速度需要容器引擎提供；宿主机进程的逐应用读写需要系统权限，当前版本不读取。磁盘整体与每块盘的读写显示在上方。</div>';
      return;
    }
    if (!hasData) {
      if (srcEl) srcEl.textContent = '容器引擎未提供磁盘统计';
      host.innerHTML = '<div class="t-apps-empty"><b>当前容器环境没有提供磁盘读写统计</b>' +
        '容器引擎运行正常，但没有返回块设备读写数据（部分内核或存储驱动不支持）。宿主机进程级读写需要系统权限，当前版本不读取。</div>';
      return;
    }
    // 写入最多的容器应用：按当前写入速率，速率缺失时退回累计写入量
    var topW = null;
    items.forEach(function (c) {
      if (c.disk_write_mbps == null && c.disk_write_bytes == null) return;
      if (!topW) { topW = c; return; }
      var aw = c.disk_write_mbps != null ? Number(c.disk_write_mbps) : -1;
      var bw = topW.disk_write_mbps != null ? Number(topW.disk_write_mbps) : -1;
      if (aw !== bw) { if (aw > bw) topW = c; return; }
      if ((Number(c.disk_write_bytes) || 0) > (Number(topW.disk_write_bytes) || 0)) topW = c;
    });
    if (topEl && topW) {
      topEl.innerHTML = '写入最多的容器应用：<b>' + esc(topW.name || '—') + '</b> · ' +
        esc(topW.disk_write_mbps != null ? fmtRate(topW.disk_write_mbps) : '速率 —') +
        '<em>累计写入 ' + esc(topW.disk_write_bytes != null ? fmtBytes(topW.disk_write_bytes) : '—') + '</em>';
      topEl.hidden = false;
    }
    // 「系统与其它进程」估算由后端统一口径计算（磁盘总量 − 容器合计，单位已对齐）
    var st = ctx.storage || {};
    var sysIo = st.system_io || {};
    var sysR = sysIo.read_mbps != null ? Number(sysIo.read_mbps) : null;
    var sysW = sysIo.write_mbps != null ? Number(sysIo.write_mbps) : null;
    var sysNote = sysIo.note || 'unavailable';
    var sysTitle = sysNote === 'unreliable'
      ? '容器块设备统计可能重复计入阵列层，无法可靠拆分，读写归属以「磁盘读写」卡总量为准'
      : (sysNote === 'no_container_data'
        ? '当前没有可用的容器读写统计，这一行近似等于全部物理盘的读写总量'
        : '全部物理盘读写减去容器合计后的差额，含系统服务、平台进程与未统计进程，仅为估算');
    var maxRate = 0;
    items.forEach(function (c) {
      var w = c.disk_write_mbps != null ? Number(c.disk_write_mbps) : 0;
      var r = c.disk_read_mbps != null ? Number(c.disk_read_mbps) : 0;
      if (w > maxRate) maxRate = w;
      if (r > maxRate) maxRate = r;
    });
    if (sysW != null && sysW > maxRate) maxRate = sysW;
    if (sysR != null && sysR > maxRate) maxRate = sysR;
    function rateOf(c) {
      if (c.disk_write_mbps == null && c.disk_read_mbps == null) return -1;
      return (Number(c.disk_write_mbps) || 0) + (Number(c.disk_read_mbps) || 0);
    }
    var ranked = items.slice().sort(function (a, b) {
      var d = rateOf(b) - rateOf(a);
      if (d) return d;
      var wa = Number(a.disk_write_bytes) || 0, wb = Number(b.disk_write_bytes) || 0;
      if (wb !== wa) return wb - wa;
      return String(a.name || '').localeCompare(String(b.name || ''));
    });
    var shown = ranked.slice(0, 6);
    if (srcEl) srcEl.textContent = '容器引擎统计 + 磁盘总量差额估算 · 每 5 秒更新';
    var rows = shown.map(function (c) {
      var wv = c.disk_write_mbps != null ? fmtRate(c.disk_write_mbps) : '—';
      var rv = c.disk_read_mbps != null ? fmtRate(c.disk_read_mbps) : '—';
      var wp = (maxRate > 0 && c.disk_write_mbps != null) ? clamp(Number(c.disk_write_mbps) / maxRate * 100, 0, 100) : 0;
      var rp = (maxRate > 0 && c.disk_read_mbps != null) ? clamp(Number(c.disk_read_mbps) / maxRate * 100, 0, 100) : 0;
      var cum = c.disk_write_bytes != null ? fmtBytes(c.disk_write_bytes) : '—';
      var img = c.image ? String(c.image).split(':')[0].split('/').pop() : '';
      return '<div class="trow" data-entity="' + esc(ent('container', c.id)) + '" role="button" tabindex="0" title="查看 ' + esc(c.name || '') + ' 详情">' +
        '<span class="tapp">' + procAvatarHtml(c.name, 'container', c.image) + '<span class="tname"><span>' + esc(c.name || '—') + '</span>' +
        (img ? '<em>' + esc(img) + '</em>' : '') + '</span></span>' +
        '<span class="tnum tbar c-tx"><i><u style="width:' + wp.toFixed(1) + '%"></u></i><b title="' + esc(wv) + '">' + esc(wv) + '</b></span>' +
        '<span class="tnum tbar c-rx"><i><u style="width:' + rp.toFixed(1) + '%"></u></i><b title="' + esc(rv) + '">' + esc(rv) + '</b></span>' +
        '<span class="tsub">' + esc(cum) + '</span></div>';
    }).join('');
    var sysRow = '';
    if (sysNote === 'unreliable') {
      sysRow = '<div class="trow is-sys" title="' + esc(sysTitle) + '">' +
        '<span class="tapp"><span class="tname"><span>系统与其它进程（估算）</span><em>无法可靠拆分</em></span></span>' +
        '<span class="tnum">—</span><span class="tnum">—</span><span class="tsub">—</span></div>';
    } else if (sysR != null || sysW != null) {
      var swv = sysW != null ? fmtRate(sysW) : '—';
      var srv = sysR != null ? fmtRate(sysR) : '—';
      var swp = (maxRate > 0 && sysW != null) ? clamp(sysW / maxRate * 100, 0, 100) : 0;
      var srp = (maxRate > 0 && sysR != null) ? clamp(sysR / maxRate * 100, 0, 100) : 0;
      sysRow = '<div class="trow is-sys" title="' + esc(sysTitle) + '">' +
        '<span class="tapp"><span class="tname"><span>系统与其它进程（估算）</span><em>不含容器</em></span></span>' +
        '<span class="tnum tbar c-tx"><i><u style="width:' + swp.toFixed(1) + '%"></u></i><b title="' + esc(swv) + '">' + esc(swv) + '</b></span>' +
        '<span class="tnum tbar c-rx"><i><u style="width:' + srp.toFixed(1) + '%"></u></i><b title="' + esc(srv) + '">' + esc(srv) + '</b></span>' +
        '<span class="tsub">—</span></div>';
    }
    var head = '<div class="trow t-th" aria-hidden="true"><span>应用</span><span class="tnum">写入速度</span><span class="tnum">读取速度</span><span class="tnum">累计写入</span></div>';
    var more = ranked.length > shown.length
      ? '<div class="t-apps-empty">另有 ' + (ranked.length - shown.length) + ' 个运行中容器，可在容器与服务页查看全部。</div>' : '';
    replaceHTML(host, head + rows + sysRow + more);
  }

  function memberChip(disk, arr, opts) {
    var pro = !opts || opts.pro !== false;
    var stt = diskState(disk);
    var hot = diskTempHot(disk);
    var label = stt.label;
    var pillCls = stt.cls;
    var cls = 'membtn';
    if (disk.faulty) {
      label = '故障';
      cls += ' is-faulty';
    } else if (disk.spare) {
      label = '热备';
      if (arr && arr.sync && arr.sync.action && !isCheckAction(arr.sync.action)) {
        label += ' · 重建中';
        pillCls = 'warn';
      }
      cls += ' is-spare';
    } else if (disk.member_state && (String(disk.member_state).indexOf('in_sync') !== -1 || disk.member_state === 'active')
        && !diskAsleep(disk) && !diskTempSkipped(disk)) {
      label = (arr && arr.single_disk) ? '正常' : '成员 · 正常';
    }
    if (pro && disk.member_errors != null && disk.member_errors > 0) label += ' · 错误 ' + disk.member_errors;
    var metaBits = [fmtBytes(disk.size_bytes), disk.type || '磁盘'];
    // 槽位只是阵列内编号（不是硬盘背板物理槽位），仅多成员阵列才显示
    if (pro && disk.slot != null) metaBits.push('阵列槽位 ' + disk.slot);
    var mAsleep = diskAsleep(disk);
    var mSkipped = diskTempSkipped(disk);
    var mTempTxt = disk.temp_c != null ? fmtTemp(disk.temp_c) : (diskSleepLabel(disk) || '—');
    var memberTitle = (disk.model || disk.name) +
      (hot ? ' · ' + diskTempNote(disk)
        : (mAsleep ? ' · 已休眠，未主动读取温度' : (mSkipped ? ' · 休眠中，已跳过温度读取以免唤醒' : ''))) +
      ' · 点击查看磁盘详情';
    return '<button type="button" class="' + cls + '" data-entity="' + esc(ent('disk', disk.name)) +
      '" title="' + esc(memberTitle) + '">' +
      '<span class="mb-top"><b>' + esc(disk.name) + '</b>' +
      '<span class="mb-temp' + (hot ? ' is-hot' : (mAsleep || mSkipped ? ' is-muted' : '')) + '">' + esc(mTempTxt) + '</span></span>' +
      '<span class="mb-meta">' + esc(metaBits.join(' · ')) + '</span>' +
      '<span class="mb-state pill ' + pillCls + '"><i></i>' + esc(label) + '</span>' +
      '</button>';
  }

  function missingChip(m, arr) {
    var showSlot = !!(m && m.slot != null && !(arr && arr.single_disk));
    return '<span class="membtn is-missing">' +
      '<span class="mb-top"><b>' + esc((m && m.name) || '缺失成员') + '</b><span class="mb-temp">—</span></span>' +
      '<span class="mb-meta">' + esc((m && m.disk) || '未检测到磁盘') +
      (showSlot ? ' · 阵列槽位 ' + esc(String(m.slot)) : '') + '</span>' +
      '<span class="mb-state pill bad"><i></i>缺失 / 未检测到</span></span>';
  }

  function buildPoolCard(opts) {
    var arr = opts.array || null;
    var v = opts.volume || null;
    var disksMap = opts.disksMap || {};
    var pro = state.storageMode !== 'simple';
    var isSys = !!(v && v.kind === 'system');
    var status = arr ? arrayStatus(arr) : { label: isSys ? '系统盘' : '已挂载', cls: isSys ? 'info' : 'ok' };
    var levelTxt = raidLabel(arr);
    var badgeCls = (arr && !arr.single_disk) ? ('is-' + String(arr.level || 'single').toLowerCase()) : 'is-single';
    var badges = '<span class="raidbadge ' + esc(badgeCls) + '">' + esc(levelTxt) + '</span>';
    if (arr) {
      if (arr.single_disk) {
        badges += '<span class="pill bad"><i></i>无冗余</span>';
      } else if (arr.remaining_fault_tolerance > 0) {
        badges += '<span class="pill ok"><i></i>可容忍 ' + arr.remaining_fault_tolerance + ' 块盘故障</span>';
      } else {
        badges += '<span class="pill bad"><i></i>' + (arr.fault_tolerance > 0 ? '剩余容错 0' : '无冗余') + '</span>';
      }
      badges += '<span class="pill ' + status.cls + '"><i></i>' + esc(status.label) + '</span>';
      var memErrN = (arr.members || []).filter(function (m) { return m && m.errors != null && Number(m.errors) > 0; }).length;
      if (memErrN > 0) badges += '<span class="pill warn"><i></i>' + memErrN + ' 块成员有读取错误</span>';
      if (arr.mismatch_cnt != null && Number(arr.mismatch_cnt) > 0) {
        badges += '<span class="pill warn"><i></i>一致性差异 ' + esc(String(arr.mismatch_cnt)) + '</span>';
      }
      if (v && v.readonly) badges += '<span class="pill warn"><i></i>只读挂载</span>';
    } else {
      badges += isSys
        ? '<span class="pill info"><i></i>系统盘 · 不入阵列</span>'
        : '<span class="pill no"><i></i>未检测到阵列</span>';
      badges += '<span class="pill ok"><i></i>正常</span>';
    }

    var capHtml = '';
    var inodeHtml = '';
    if (v && !arr && v.readonly) badges += '<span class="pill warn"><i></i>只读挂载</span>';
    if (v) {
      var pct = v.pct;
      var capCls = capacityClass(pct);
      var pctTxt = pct != null ? fmtPct1(pct) : '—';
      var w = pct != null ? clamp(pct, 0, 100) : 0;
      capHtml =
        '<div class="pool-caprow">' +
          '<div class="pool-captext"><b class="cap-pct ' + capCls + '">' + esc(pctTxt) + '</b>' +
          '<span>' + esc(fmtBytes(v.used) + ' / ' + fmtBytes(v.total) + ' · 可用 ' + fmtBytes(v.avail)) + '</span></div>' +
          '<div class="capbar ' + capCls + '"><i style="width:' + w.toFixed(1) + '%"></i></div>' +
        '</div>';
      var inCls = v.inode_pct != null && v.inode_pct >= 95 ? ' is-bad' : (v.inode_pct != null && v.inode_pct >= 85 ? ' is-warn' : '');
      inodeHtml = '<div class="pool-inode pro-only"><span>inode 已用 <b class="' + inCls + '">' +
        esc(v.inode_pct != null ? fmtPct1(v.inode_pct) : '—') + '</b></span>' + infoBtn('inode') + '</div>';
    }

    var arrHtml = '';
    if (arr && !arr.single_disk) {
      var sa = arr.sync && arr.sync.action;
      var metaBits = [];
      if (arr.raid_disks != null) metaBits.push(arr.raid_disks + ' 块成员');
      if (arr.active_disks != null) metaBits.push(arr.active_disks + ' 块在线');
      if (pro && arr.mismatch_cnt) metaBits.push('差异 ' + arr.mismatch_cnt);
      var syncHtml = '';
      if (sa) {
        var p = arr.sync.pct;
        var pctValid = p != null && !isNaN(p);
        var pv = pctValid ? clamp(p, 0, 100) : 0;
        var stats = ['<b>' + (pctValid ? esc(fmtPct1(p)) : '进度未知') + '</b>'];
        if (pro && arr.sync.speed_mbps != null) stats.push('<span>' + esc(fmtRate(arr.sync.speed_mbps)) + '</span>');
        if (pro && arr.sync.elapsed_seconds != null) stats.push('<span>已观测 ' + esc(fmtDurationShort(arr.sync.elapsed_seconds)) + '</span>');
        if (arr.sync.eta_seconds != null) stats.push('<span>预计剩余 ' + esc(fmtDurationShort(arr.sync.eta_seconds)) + '</span>');
        syncHtml = '<div class="pa-sync">' +
          '<div class="pa-prog' + (pctValid ? '' : ' is-unknown') + '"><i style="width:' + pv.toFixed(1) + '%"></i></div>' +
          '<div class="pa-stats">' + stats.join('') + '</div></div>';
      }
      arrHtml = '<div class="pool-array"' + (sa ? ' data-action="' + esc(sa) + '"' : '') + '>' +
        '<div class="pa-head"><b class="pa-name">' + esc(arr.name) + '</b>' +
        '<span class="pa-meta">' + esc(metaBits.join(' · ')) + '</span>' + (sa ? infoBtn('sync') : '') + '</div>' + syncHtml + '</div>';
    } else if (!arr && !isSys) {
      arrHtml = '<div class="pool-array is-plain"><div class="pa-head">' +
        '<span class="raidbadge">单盘</span>' +
        '<span class="pa-meta">未检测到 RAID 阵列</span>' +
        (v && v.fstype ? '<span class="pa-pills"><span class="pill no"><i></i>' + esc(v.fstype) + '</span></span>' : '') +
        '</div></div>';
    }

    var membersHtml = '';
    if (arr) {
      var mems = (arr.members || []).map(function (m) {
        var d = disksMap[m.disk];
        return d ? memberChip(d, arr, { pro: pro }) : missingChip(m, arr);
      }).join('');
      var missingExtra = Math.max(0, (arr.raid_disks || 0) - (arr.members || []).length);
      if (missingExtra > 0) {
        mems += '<span class="membtn is-missing"><span class="mb-top"><b>缺失 ' + missingExtra + ' 块</b>' +
          '<span class="mb-temp">—</span></span><span class="mb-meta">' +
          esc(arr.single_disk ? '未检测到磁盘' : ('RAID 成员数 ' + arr.raid_disks)) + '</span>' +
          '<span class="mb-state pill bad"><i></i>未检测到</span></span>';
      }
      var memLabel = arr.single_disk ? '所在磁盘' : '成员磁盘';
      var memInfo = arr.single_disk ? '' : infoBtn('member_errors');
      membersHtml = '<div class="pool-seclabel"><span>' + memLabel + '</span>' + memInfo + '</div>' +
        '<div class="pool-members">' + mems + '</div>';
    } else {
      var dlist = (opts.diskNames || []).map(function (n) { return disksMap[n]; }).filter(Boolean);
      if (dlist.length) {
        membersHtml = '<div class="pool-seclabel"><span>所在磁盘</span></div>' +
          '<div class="pool-members">' + dlist.map(function (d) { return memberChip(d, null, { pro: pro }); }).join('') + '</div>';
      }
    }

    var riskTxt;
    if (arr) riskTxt = raidRiskSentence(arr);
    else if (isSys) riskTxt = '系统盘为单盘直通，没有冗余；系统与配置建议单独备份，重要数据不要只放系统盘。';
    else riskTxt = '未检测到 RAID 阵列；若为单盘或直通盘，没有冗余，盘坏即全部丢失。';

    return '<article class="poolcard' + (arr && arr.degraded ? ' is-degraded' : '') + '" data-pool-id="' + esc(opts.poolId || '') + '">' +
      '<div class="pool-head">' +
        '<div class="pool-title">' +
          '<h3>' + esc(opts.title) + (opts.mountTxt ? ' <span class="pool-mount">' + esc(opts.mountTxt) + '</span>' : '') + '</h3>' +
          '<div class="pool-badges">' + badges + '</div>' +
        '</div>' +
        (arr ? infoBtn('raid_ft', 'RAID 级别与容错说明') : '') +
      '</div>' +
      capHtml +
      inodeHtml +
      arrHtml +
      membersHtml +
      '<p class="pool-risk">' + esc(riskTxt) + '</p>' +
      '</article>';
  }

  function renderStoragePools(st, vols, arrays) {
    var host = byId('storagePools');
    if (!host) return;
    var disksMap = {};
    (st.disks || []).forEach(function (d) { disksMap[d.name] = d; });
    var arraysByName = {};
    (arrays || []).forEach(function (a) { arraysByName[a.name] = a; });
    var usedArrays = {};
    var html = '';
    (vols || []).forEach(function (v) {
      var an = v.array || (v.arrays && v.arrays[0]);
      var arr = an ? arraysByName[an] : null;
      if (arr) usedArrays[arr.name] = true;
      var title = v.kind === 'system' ? '系统盘' : (v.label || v.mount || '存储空间');
      var mountTxt = (v.mount || '') + (v.fstype ? ' · ' + v.fstype : '');
      html += buildPoolCard({
        array: arr, volume: v, disksMap: disksMap,
        title: title, mountTxt: mountTxt, diskNames: v.disks || [],
        poolId: v.id || v.mount || ''
      });
    });
    (arrays || []).forEach(function (arr) {
      if (usedArrays[arr.name]) return;
      var volNames = (arr.volumes || []).join('、');
      html += buildPoolCard({
        array: arr, volume: null, disksMap: disksMap,
        title: arr.name,
        mountTxt: volNames ? ('未挂载到已解析卷（' + volNames + '）') : '未挂载到存储空间',
        poolId: arr.name
      });
    });
    if (!html) html = '<div class="pool-empty">未检测到存储空间或 RAID 阵列信息。</div>';
    replaceHTML(host, html);
  }

  // 存储拓扑图（0.6.28）的布局与渲染见 storage-topology.js

  function renderStorage(ctx) {
    var st = ctx.storage || {};
    var vols = st.volumes || [];
    var disks = st.disks || [];
    var arrays = st.arrays || [];
    renderStorageAlert(arrays, vols);
    renderStorageSummary(st, vols, disks, arrays);
    renderStorageCapacity(st, vols);
    renderDiskTable(st, vols, arrays, disks);
    renderStoragePools(st, vols, arrays);
    renderStorageTopology(ctx);
    renderStorageApps(ctx);
    setHTML('diskReadVal', fmtRateHtml(st.read_mbps));
    setHTML('diskWriteVal', fmtRateHtml(st.write_mbps));
    setText('diskTodayRead', fmtBytes(st.today_read_bytes));
    setText('diskTodayWrite', fmtBytes(st.today_write_bytes));
  }

  function jumpToPool(id) {
    var cards = $$('#storagePools .poolcard');
    var target = null;
    cards.forEach(function (c) {
      if (c.dataset.poolId === String(id)) target = c;
    });
    if (!target) target = cards[0] || null;
    if (!target || !target.scrollIntoView) return;
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
    target.classList.add('is-flash');
    setTimeout(function () { target.classList.remove('is-flash'); }, 1400);
  }

