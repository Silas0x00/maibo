  // ---------- 抽屉正文渲染与开合 ----------

  function renderDrawerBody(data) {
    var kind = data.kind;
    clearDrawerBody();
    if (kind === 'container') renderDrawerContainer(data);
    else if (kind === 'process') renderDrawerProcess(data);
    else if (kind === 'service') renderDrawerService(data);
    else if (kind === 'disk') renderDrawerDisk(data);
    else if (kind === 'alert') renderDrawerAlert(data);
    else if (kind === 'port') renderDrawerPort(data);
    else if (kind === 'iface') renderDrawerIface(data);
    else if (kind === 'gpu' || kind === 'npu') renderDrawerAccel(data, kind);
  }

  function renderDrawerContainer(data) {
    var it = data.item || {};
    var st = containerState(it.state);
    var cLabel = entityLabelOf('container', it.id, it.name || '容器');
    var cAlias = entityAliasOf('container', it.id);
    var cIconInfo = procIconInfo(it.name || cLabel, 'container', it.image || '');
    setDrawerHead('c-gray', cIconInfo.icon, cLabel, '容器 · ' + st + (cAlias ? ' · 原名 ' + (it.name || '') : ''));
    var pubPorts = [], privPorts = [];
    (it.ports || []).forEach(function (p) {
      if (p.public && pubPorts.indexOf(p.public) === -1) pubPorts.push(p.public);
      if (p.private && privPorts.indexOf(p.private) === -1) privPorts.push(p.private);
    });
    var portsSeen = {};
    var portsText = (it.ports || []).map(function (p) {
      return (p.public ? p.public + '→' + p.private : p.private) + '/' + p.type;
    }).filter(function (t) {
      if (!t) return false;
      if (portsSeen[t]) return false;
      portsSeen[t] = true;
      return true;
    }).join('，') || '无';
    var ms = splitBytes(it.mem_bytes);
    var sn = snapshotSizes();
    var memPct = (sn.memTotal > 0 && it.mem_bytes != null) ? (it.mem_bytes / sn.memTotal * 100) : null;
    setDrawerBlock('drawerHero',
      dheroHtml('内存', 'i-mem', 'c-mem', ms.num, ms.unit, memPct,
        memPct != null ? ('占总内存 ' + fmtPct1(memPct)) : '容器占用') +
      dheroHtml('CPU', 'i-cpu', 'c-cpu', it.cpu_pct != null ? fmtNum(it.cpu_pct, 1) : '—', it.cpu_pct != null ? '%' : '',
        cpuBarPct(it.cpu_pct, sn.cores), coreUseText(it.cpu_pct, sn.cores)));
    var portMini = pubPorts.length ? (String(pubPorts[0]) + (pubPorts.length > 1 ? ' 等' : ''))
      : (privPorts.length ? String(privPorts[0]) : '—');
    var netSum = (it.net_rx != null || it.net_tx != null) ? ((it.net_rx || 0) + (it.net_tx || 0)) : null;
    var cSec = toEpochSec(it.created_at);
    var createdTxt = cSec != null ? timeAgo(cSec, sn.now) : '—';
    setDrawerBlock('drawerMini',
      dminiHtml('i-rings', 'c-cpu', '线程', it.threads != null ? String(it.threads) : '—') +
      dminiHtml('i-sliders', 'c-gray', '端口', portMini) +
      dminiHtml('i-net', 'c-net', '累计流量', netSum != null ? fmtBytes(netSum) : '—', '',
        '↓ ' + fmtBytes(it.net_rx) + ' · ↑ ' + fmtBytes(it.net_tx), '',
        (it.net_rx != null || it.net_tx != null)
          ? '<span class="dm-dir dl">↓ ' + esc(fmtBytes(it.net_rx)) + '</span> · <span class="dm-dir ul">↑ ' + esc(fmtBytes(it.net_tx)) + '</span>'
          : '') +
      dminiHtml('i-pulse', 'c-gray', '创建于', createdTxt));
    renderDrawerCharts(data);
    var cInsp = data.inspect || null;
    var cMeta = dsecHtml('详细信息') + metaRows([
      ['类型', 'Docker 容器'],
      ['镜像', it.image || '—'],
      ['端口', portsText],
      ['状态', containerStatusLabel(it.status, it.state)],
      ['健康检查', containerHealthLabel(it.health)],
      ['重启次数', it.restart_count != null ? String(it.restart_count) : '—'],
      ['最近启动', it.started_at ? fmtDateValue(it.started_at) : '—'],
      ['退出码', it.exit_code != null ? String(it.exit_code) : '—'],
      ['OOM 终止', it.oom_killed == null ? '—' : (it.oom_killed ? '是' : '否')],
      ['重启策略', it.restart_policy
        ? (it.restart_policy + (it.restart_max_retries ? ' · 最多 ' + it.restart_max_retries + ' 次' : ''))
        : '—'],
      ['创建时间', it.created_at ? fmtDateValue(it.created_at) : '—'],
      ['累计网络', (it.net_rx != null || it.net_tx != null)
        ? ('↓ ' + fmtBytes(it.net_rx) + ' · ↑ ' + fmtBytes(it.net_tx))
        : '—'],
      ['磁盘读写', (it.disk_read_mbps != null || it.disk_write_mbps != null)
        ? ('读 ' + (it.disk_read_mbps != null ? fmtRate(it.disk_read_mbps) : '—') +
          ' · 写 ' + (it.disk_write_mbps != null ? fmtRate(it.disk_write_mbps) : '—'))
        : '—'],
      ['累计磁盘', (it.disk_read_bytes != null || it.disk_write_bytes != null)
        ? ('读 ' + fmtBytes(it.disk_read_bytes) + ' · 写 ' + fmtBytes(it.disk_write_bytes))
        : '—'],
      ['容器 ID', it.short_id || (it.id ? String(it.id).slice(0, 12) : '—')],
      ['采样来源', '容器引擎']
    ]);
    if (cInsp) {
      cMeta = drawerContainerInspectHtml(cMeta, cInsp);
    } else if (state.admin === false) {
      cMeta += '<p class="dnote">容器详细配置与最近日志仅管理员可见。</p>';
    }
    if (state.containerLogsLoading && String(state.containerLogsId) === String(it.id)) {
      cMeta += dsecHtml('最近日志') + '<div class="dlogs-empty">正在读取最近日志…</div>';
    } else if (state.containerLogs && String(state.containerLogs._cid) === String(it.id)) {
      cMeta += containerLogsHtml(state.containerLogs);
    }
    setHTML('drawerMeta', cMeta);
    var logLoaded = !!(state.containerLogs && String(state.containerLogs._cid) === String(it.id));
    var cActs = '';
    if (state.admin === false) {
      cActs += '<button type="button" class="dbtn" disabled title="仅管理员可以查看容器日志">查看最近日志</button>';
    } else {
      cActs += '<button type="button" class="dbtn' + (logLoaded ? '' : ' primary') + '" data-container-logs="' +
        esc(String(it.id)) + '">' + (logLoaded ? '刷新最近日志' : '查看最近日志') + '</button>';
    }
    cActs += entityManageButtons('container', it.id);
    setDrawerActions(cActs);
    return;
  }

  function drawerContainerInspectHtml(cMeta, cInsp) {
    var cfgRows = [];
    if (cInsp.platform) cfgRows.push(['平台', cInsp.platform]);
    if (cInsp.image_name) cfgRows.push(['镜像名称', cInsp.image_name]);
    if (cInsp.network_mode) cfgRows.push(['网络模式', cInsp.network_mode]);
    if (cInsp.memory_limit_bytes) cfgRows.push(['内存上限', fmtBytes(cInsp.memory_limit_bytes)]);
    if (cInsp.cpu_limit) {
      cfgRows.push(['CPU 上限', trimZeros(String(cInsp.cpu_limit)) + ' 核' +
        (cInsp.cpuset_cpus ? '（绑核 ' + cInsp.cpuset_cpus + '）' : '')]);
    } else if (cInsp.cpuset_cpus) {
      cfgRows.push(['CPU 绑核', cInsp.cpuset_cpus]);
    }
    if (cInsp.pids_limit) cfgRows.push(['PIDs 上限', String(cInsp.pids_limit)]);
    if (cInsp.readonly_rootfs != null) {
      cfgRows.push(['根文件系统', cInsp.readonly_rootfs ? '不可写（受限）' : '可写']);
    }
    if (cInsp.privileged != null) cfgRows.push(['特权模式', cInsp.privileged ? '已开启' : '未开启']);
    if (cInsp.mounts_count != null) cfgRows.push(['挂载数', String(cInsp.mounts_count)]);
    if (cInsp.networks_count != null) cfgRows.push(['网络数', String(cInsp.networks_count)]);
    if (cInsp.compose && (cInsp.compose.project || cInsp.compose.service)) {
      cfgRows.push(['Compose 项目', cInsp.compose.project || '—']);
      cfgRows.push(['Compose 服务', cInsp.compose.service || '—']);
    }
    if (cInsp.created) cfgRows.push(['引擎创建时间', fmtDateValue(cInsp.created)]);
    if (cfgRows.length) cMeta += dsecHtml('容器配置') + metaRows(cfgRows);
    var envRows = cInsp.env || [];
    if (envRows.length) {
      cMeta += dsecHtml('环境变量', envRows.length + ' 项' +
        (cInsp.env_masked_count ? ' · ' + cInsp.env_masked_count + ' 项已掩码' : ''));
      cMeta += '<div class="denv">' + envRows.slice(0, 40).map(function (e) {
        var ev = (e && e.value != null && e.value !== '') ? String(e.value) : '—';
        return '<div class="denv-row' + (e && e.masked ? ' is-masked' : '') + '"><span>' +
          esc((e && e.key) || '') + '</span><b>' + esc(ev) + '</b></div>';
      }).join('');
      if (envRows.length > 40) {
        cMeta += '<div class="denv-row is-rest"><span>…</span><b>仅显示前 40 项，共 ' + envRows.length + ' 项</b></div>';
      }
      cMeta += '</div>';
    }
    var cMounts = cInsp.mounts || [];
    if (cMounts.length) {
      cMeta += dsecHtml('挂载', cMounts.length + ' 项');
      cMeta += '<div class="dinspect-list">' + cMounts.map(function (m) {
        var modeTxt = (m.rw ? '可写' : '不可写') + (m.mode ? ' · ' + m.mode : '');
        return '<div class="dinspect-row"><em>' + esc(m.type || 'bind') + '</em>' +
          '<span>' + esc(m.source || '—') + ' → ' + esc(m.destination || '—') + '</span>' +
          '<b>' + esc(modeTxt) + '</b></div>';
      }).join('') + '</div>';
    }
    var cNets = cInsp.networks || [];
    if (cNets.length) {
      cMeta += dsecHtml('网络', cNets.length + ' 个');
      cMeta += '<div class="dinspect-list">' + cNets.map(function (n) {
        return '<div class="dinspect-row"><em>' + esc(n.name || '') + '</em>' +
          '<span>' + esc(n.ip_address || '未分配 IP') + '</span>' +
          '<b>' + esc(n.gateway || '—') + '</b></div>';
      }).join('') + '</div>';
    }
    return cMeta;
  }

  function renderDrawerProcess(data) {
    var p = data.process || {};
    var pState = procStateLabel(p.state || p.status);
    var pKeyId = p.pid != null ? String(p.pid) : '';
    var pLabel = entityLabelOf('process', pKeyId, p.name || ('PID ' + (p.pid || '')));
    var pAlias = entityAliasOf('process', pKeyId);
    var pIconInfo = procIconInfo(p.name || pLabel, 'process');
    setDrawerHead('c-gray', pIconInfo.icon, pLabel,
      '进程 · ' + pState + (pAlias ? ' · 原名 ' + (p.name || '') : ''));
    var pms = splitBytes(p.mem_bytes);
    var ps = snapshotSizes();
    var pMemPct = (ps.memTotal > 0 && p.mem_bytes != null) ? (p.mem_bytes / ps.memTotal * 100) : null;
    var pNow = data.now != null ? Number(data.now) : ps.now;
    var runTxt = p.started_at ? fmtUptimeShort(Math.max(0, pNow - p.started_at)) : '—';
    setDrawerBlock('drawerHero',
      dheroHtml('内存', 'i-mem', 'c-mem', pms.num, pms.unit, pMemPct,
        pMemPct != null ? ('占总内存 ' + fmtPct1(pMemPct)) : '常驻内存（RSS）') +
      dheroHtml('CPU', 'i-cpu', 'c-cpu', p.cpu_pct != null ? fmtNum(p.cpu_pct, 1) : '—', p.cpu_pct != null ? '%' : '',
        cpuBarPct(p.cpu_pct, ps.cores), coreUseText(p.cpu_pct, ps.cores)));
    var pHasParent = p.ppid != null && Number(p.ppid) > 0 && Number(p.ppid) !== Number(p.pid);
    var pParent = pHasParent
      ? ((p.parent_name ? p.parent_name + '（PID ' + p.ppid + '）' : 'PID ' + p.ppid))
      : '无';
    var pKids = p.children || [];
    var pKidCount = p.children_count != null ? Number(p.children_count) : pKids.length;
    var pKidTxt = '无';
    if (pKidCount > 0) {
      var kidNames = pKids.slice(0, 6).map(function (c) {
        return (c.name || '进程') + '（PID ' + c.pid + '）';
      });
      pKidTxt = pKidCount + ' 个：' + kidNames.join('、') + (pKidCount > kidNames.length ? ' 等' : '');
    }
    var pGroupTxt = procGroupLabelText(p);
    setDrawerBlock('drawerMini',
      dminiHtml('i-rings', 'c-cpu', '线程', p.threads != null ? String(p.threads) : '—') +
      dminiHtml('i-pin', 'c-gray', 'PID', p.pid != null ? String(p.pid) : '—') +
      dminiHtml('i-server', 'c-gray', '父进程', pHasParent ? (p.parent_name || ('PID ' + p.ppid)) : '—',
        '', pHasParent ? ('PID ' + p.ppid) : '无父进程') +
      dminiHtml('i-pulse', 'c-gray', '运行时长', runTxt));
    var pGrpRes = data.group_resources || null;
    var pGrpCount = pGrpRes && pGrpRes.processes != null ? Number(pGrpRes.processes) : 0;
    var pGrpHtml = '';
    if (pGrpRes && pGrpCount > 1) {
      var pgrMem = splitBytes(pGrpRes.mem_bytes);
      var pgrPct = (ps.memTotal > 0 && pGrpRes.mem_bytes != null)
        ? (pGrpRes.mem_bytes / ps.memTotal * 100) : null;
      var pgrCountTxt = pGrpCount + ' 个进程' + (pGrpRes.threads != null ? ' · ' + pGrpRes.threads + ' 线程' : '');
      pGrpHtml =
        '<div class="dsec"><span>分组资源</span><em>' + esc(pgrCountTxt) + '</em></div>' +
        '<div class="dmini">' +
        dminiHtml('i-mem', 'c-mem', '分组内存', pgrMem.num, pgrMem.unit,
          pgrPct != null ? ('占总内存 ' + fmtPct1(pgrPct)) : '分组内进程合计') +
        dminiHtml('i-cpu', 'c-cpu', '分组 CPU', pGrpRes.cpu_pct != null ? fmtNum(pGrpRes.cpu_pct, 1) : '—',
          pGrpRes.cpu_pct != null ? '%' : '',
          pGrpRes.cpu_pct != null ? coreUseText(pGrpRes.cpu_pct, ps.cores) : '分组内进程合计') +
        '</div>';
    }
    setDrawerBlock('drawerGroup', pGrpHtml);
    renderDrawerCharts(data);
    setHTML('drawerMeta', dsecHtml('详细信息') + metaRows([
      ['类型', '进程'],
      ['状态', pState],
      ['所属分组', pGroupTxt],
      ['父进程', pParent],
      ['子进程', pKidTxt],
      ['用户 UID', p.uid != null ? String(p.uid) : '—'],
      ['启动时间', p.started_at ? fmtDateTime(p.started_at) : '—'],
      ['命令行', (p.cmdline || '—') + (p.cmdline_restricted ? '（启动参数仅管理员可见）' : '')],
      ['采样来源', '系统进程信息']
    ]));
    var procActs = '';
    if (pHasParent) {
      procActs += '<button type="button" class="dbtn' + (procActs ? '' : ' primary') + '" data-entity="' +
        esc(ent('process', p.ppid)) + '">查看父进程 ' + esc(p.parent_name || ('PID ' + p.ppid)) +
        ' <svg class="ic" aria-hidden="true"><use href="#i-chev"/></svg></button>';
    }
    pKids.slice(0, 6).forEach(function (c) {
      procActs += '<button type="button" class="dbtn' + (procActs ? '' : ' primary') + '" data-entity="' +
        esc(ent('process', c.pid)) + '">子进程 ' + esc(c.name || '') + '（' + esc(c.pid) +
        '） <svg class="ic" aria-hidden="true"><use href="#i-chev"/></svg></button>';
    });
    setDrawerActions(procActs + entityManageButtons('process', pKeyId));
    return;
  }

  function renderDrawerService(data) {
    var sv = data.service || {};
    var svId = data.id != null ? String(data.id) : (sv.name || sv.unit || '');
    var svLabel = entityLabelOf('service', svId, sv.name || '系统服务');
    var svAlias = entityAliasOf('service', svId);
    var svFailed = sv.state === 'failed';
    var svIconInfo = procIconInfo(sv.name || svId, 'service');
    setDrawerHead('c-gray', svIconInfo.icon, svLabel,
      '系统服务 · ' + serviceStateLabel(sv.state) +
      (svAlias ? ' · 原名 ' + (sv.name || svId) : ''));
    var svActive = sv.state === 'active';
    var svRes = data.resources || null;
    var svSizes = snapshotSizes();
    var svMem = splitBytes(svRes ? svRes.mem_bytes : null);
    var svMemPct = (svSizes.memTotal > 0 && svRes && svRes.mem_bytes != null)
      ? (svRes.mem_bytes / svSizes.memTotal * 100) : null;
    var svHasCpu = !!(svRes && svRes.cpu_pct != null);
    var svResEmpty = '暂未获取分组占用';
    setDrawerBlock('drawerHero',
      dheroHtml('内存', 'i-mem', 'c-mem', svMem.num, svMem.unit, svMemPct,
        svMemPct != null ? ('占总内存 ' + fmtPct1(svMemPct)) : svResEmpty) +
      dheroHtml('CPU', 'i-cpu', 'c-cpu', svHasCpu ? fmtNum(svRes.cpu_pct, 1) : '—', svHasCpu ? '%' : '',
        svHasCpu ? cpuBarPct(svRes.cpu_pct, svSizes.cores) : null,
        svHasCpu ? coreUseText(svRes.cpu_pct, svSizes.cores) : svResEmpty));
    setDrawerBlock('drawerMini',
      dminiHtml('i-pulse', svFailed ? 'c-red' : (svActive ? 'c-ok' : 'c-gray'), '状态',
        serviceStateLabel(sv.state), '', '系统服务运行状态') +
      dminiHtml('i-proc', 'c-gray', '进程',
        svRes && svRes.processes != null ? String(svRes.processes) : '—',
        svRes && svRes.processes != null ? '个' : '', '服务单元进程组') +
      dminiHtml('i-rings', 'c-gray', '线程',
        svRes && svRes.threads != null ? String(svRes.threads) : '—',
        svRes && svRes.threads != null ? '个' : '', '组内线程合计') +
      dminiHtml('i-server', 'c-gray', '类型', '服务', '', '系统服务'));
    var svStateTxt = serviceStateLabel(sv.state);
    var svSubTxt = serviceSubLabel(sv.sub);
    var svStateLine = sv.state
      ? (svStateTxt + (sv.sub && svSubTxt !== svStateTxt ? ' / ' + svSubTxt : ''))
      : '—';
    var svMeta = [
      ['名称', sv.name || '—'],
      ['单元', sv.unit || '—'],
      ['描述', sv.desc || '—'],
      ['状态', svStateLine],
      ['采样来源', '系统服务信息']
    ];
    setHTML('drawerMeta', metaRows(svMeta));
    setDrawerActions(entityManageButtons('service', svId));
    return;
  }

  function renderDrawerDisk(data) {
    var d = data.disk || {};
    var arrs = data.arrays || [];
    var vols = data.volumes || [];
    var member = data.member || {};
    var arrTxt = arrs.length ? arrs.map(function (a) {
      // 单成员阵列不暴露内核阵列名、RAID 字样与同步状态词
      if (a.single_disk) return raidLabel(a) + ' · 无冗余';
      var bits = [a.name, raidLabel(a)];
      if (member.array === a.name && member.slot != null) bits.push('阵列槽位 ' + member.slot);
      if (member.array === a.name && member.state) bits.push(memberStateLabel(member.state));
      return bits.join(' · ');
    }).join('；') : (d.system ? '系统盘（不入阵列）' : '未入阵列');
    var volTxt = vols.length ? vols.map(function (v) {
      return (v.kind === 'system' ? '系统盘' : (v.label || v.mount)) + (v.mount ? '（' + v.mount + '）' : '');
    }).join('、') : '—';
    var dLabel = entityLabelOf('disk', d.name, d.name || '磁盘');
    var dAlias = entityAliasOf('disk', d.name);
    setDrawerHead('c-gray', 'i-disk', dLabel,
      '硬盘 · ' + (d.model || '—') + (d.system ? ' · 系统盘' : '') +
      (dAlias ? ' · 原名 ' + (d.name || '') : ''));
    var cap = splitBytes(d.size_bytes);
    var smart = data.smart || null;
    var sg = data.smart_global || {};
    var smartOk = !!(smart && smart.ok);
    var isNvme = /nvme/i.test(String(d.name || '') + ' ' + String(d.type || ''));
    var dAsleep = diskAsleep(d);
    var dSkipped = diskTempSkipped(d);
    var smartHealth = '—';
    var smartSummary = '—';
    if (smartOk) {
      smartHealth = smart.healthy === true ? '良好' : (smart.healthy === false ? '异常' : '—');
      var ss = [];
      if (smart.temp_c != null) ss.push('温度 ' + fmtTemp(smart.temp_c));
      if (smart.power_on_hours != null) ss.push('通电 ' + fmtPowerShort(smart.power_on_hours));
      if (smart.life_pct != null) ss.push('寿命 ' + fmtNum(smart.life_pct, 0) + '%');
      var badN = smartBadCount(smart);
      if (badN != null) ss.push('坏道计数 ' + badN);
      if (smart.media_errors != null) ss.push('介质错误 ' + smart.media_errors);
      if (smart.critical_warning != null) ss.push('严重警告 ' + smart.critical_warning);
      smartSummary = ss.join(' · ') || '—';
    } else if (dAsleep) {
      smartHealth = '已休眠';
      smartSummary = '已休眠，未主动读取 SMART';
    } else if (dSkipped) {
      smartHealth = '未读取';
      smartSummary = '为防止唤醒，未读取 SMART';
    } else if (smart && smart.ok === false) {
      smartHealth = '— · ' + (smart.error || '需要系统权限');
      smartSummary = '— · ' + (smart.error || '需要系统权限');
    } else if (sg.disabled) {
      smartHealth = '— · 已在设置中关闭';
      smartSummary = '—';
    } else if (sg.pending) {
      smartHealth = '— · 正在探测';
      smartSummary = '首次探测可能需要几秒';
    } else if (!sg.available) {
      smartHealth = '— · ' + (sg.reason || '不可用');
      smartSummary = '— · ' + (sg.reason || '需要系统权限');
    } else {
      smartHealth = '— · 等待探测结果';
      smartSummary = '—';
    }
    var smRows = drawerDiskSmartRows(smart, smartOk, isNvme, dAsleep, dSkipped, sg);
    var dst = diskState(d);
    var rdV = d.read_mbps != null ? fmtRateNum(d.read_mbps) : '—';
    var wrV = d.write_mbps != null ? fmtRateNum(d.write_mbps) : '—';
    var busyV = d.busy_pct != null ? fmtNum(d.busy_pct, 1) : '—';
    var discTier = diskTempTier(d);
    var discSub = d.temp_c != null
      ? (discTier ? (diskTempNote(d) + ' · 非 SMART') : '系统温度传感器')
      : (dAsleep ? '磁盘已休眠，未主动读取温度' : (dSkipped ? '未读取（防止唤醒）' : '暂未获取温度'));
    var discVal = d.temp_c != null ? fmtNum(d.temp_c, 1) : (dAsleep ? '已休眠' : (dSkipped ? '未读取' : '—'));
    var discUnit = d.temp_c != null ? '°C' : '';
    var discTh = diskTempThresholds(d);
    var discBarPct = (d.temp_c != null && discTh.crit > 0)
      ? clamp(Number(d.temp_c) / discTh.crit * 100, 0, 100) : null;
    var discStCls = dst.cls === 'bad' ? 'c-red'
      : (dst.cls === 'warn' ? 'c-temp' : (dst.cls === 'ok' ? 'c-ok' : 'c-gray'));
    var discStIcon = dst.cls === 'bad' ? 'i-alert' : 'i-shield';
    setDrawerBlock('drawerHero',
      dheroHtml('容量', 'i-disk', 'c-disk', cap.num, cap.unit, null,
        d.system ? '系统盘' : (d.type || '磁盘')) +
      dheroHtml('温度', 'i-temp', 'c-temp' + (discTier ? ' is-hot' : ''),
        discVal, discUnit, discBarPct, discSub));
    setDrawerBlock('drawerMini',
      dminiHtml('i-down', 'c-rx', '读取', rdV, rdV !== '—' ? 'MB/s' : '', '当前速率') +
      dminiHtml('i-up', 'c-tx', '写入', wrV, wrV !== '—' ? 'MB/s' : '', '当前速率') +
      dminiHtml('i-sliders', 'c-disk', '繁忙度', busyV, d.busy_pct != null ? '%' : '', '读写请求时间占比', 'pro-only') +
      dminiHtml(discStIcon, discStCls, '状态', dst.label, '',
        d.spare ? '热备盘' : (d.slot != null ? '阵列槽位 ' + d.slot : '磁盘状态')));
    setHTML('drawerMeta', metaRows([
      ['类型', d.type || '磁盘'],
      ['型号', d.model || '—'],
      ['序列号', d.serial || '—', null, 'pro-only'],
      ['固件', d.firmware || '—', null, 'pro-only'],
      ['链路速率', d.link || '—', 'link', 'pro-only'],
      ['所属阵列', arrTxt, 'raid_ft'],
      ['所属存储空间', volTxt],
      ['成员错误', d.member_errors != null ? String(d.member_errors) : '—', 'member_errors', 'pro-only'],
      ['SMART 健康', smartHealth, 'smart_health'],
      ['SMART 摘要', smartSummary]
    ].concat(dAlias ? [['磁盘名称', d.name || '—']] : []).concat(smRows).concat([
      ['采样来源', '系统设备信息与硬盘健康工具']
    ])));
    var dActs = '';
    if (!smartOk) {
      dActs += '<button type="button" class="dbtn" data-perm-info="1">如何获取 SMART 数据</button>';
    }
    dActs += entityManageButtons('disk', d.name);
    setDrawerActions(dActs);
    return;
  }

  function drawerDiskSmartRows(smart, smartOk, isNvme, dAsleep, dSkipped, sg) {
    var smartWhy = dAsleep ? '磁盘已休眠，未主动读取 SMART'
      : (dSkipped ? '为防止唤醒，未读取 SMART'
        : ((smart && smart.error) ? smart.error
          : (sg.disabled ? '已在设置中关闭'
            : (sg.pending ? '正在探测' : (sg.reason || '暂未获取')))));
    var smRows = [];
    smRows.push(['通电时长', smartOk && smart.power_on_hours != null ? fmtPowerHours(smart.power_on_hours) : '—', 'power_on', 'pro-only']);
    if (isNvme) {
      smRows.push(['寿命剩余', smartOk && smart.life_pct != null ? fmtNum(smart.life_pct, 1) + '%' : '—', 'life', 'pro-only']);
      smRows.push(['可用备用块', smartOk && smart.available_spare != null ? smart.available_spare + '%' : '—', 'available_spare', 'pro-only']);
      smRows.push(['介质错误', smartOk && smart.media_errors != null ? String(smart.media_errors) : '—', 'media_errors', 'pro-only']);
      smRows.push(['严重警告', smartOk && smart.critical_warning != null ? String(smart.critical_warning) : '—', 'critical_warning', 'pro-only']);
      smRows.push(['不安全断电', smartOk && smart.unsafe_shutdowns != null ? String(smart.unsafe_shutdowns) : '—', 'unsafe_shutdowns', 'pro-only']);
      smRows.push(['通电次数', smartOk && smart.power_cycles != null ? String(smart.power_cycles) : '—', 'power_cycles', 'pro-only']);
      smRows.push(['主机读取量', smartOk && smart.host_read_bytes != null ? fmtBytes(smart.host_read_bytes) : '—', 'host_rw', 'pro-only']);
      smRows.push(['主机写入量', smartOk && smart.host_write_bytes != null ? fmtBytes(smart.host_write_bytes) : '—', 'host_rw', 'pro-only']);
    } else {
      if (smartOk && smart.life_pct != null) {
        smRows.push(['寿命剩余', fmtNum(smart.life_pct, 1) + '%', 'life', 'pro-only']);
      }
      smRows.push(['重映射扇区', smartOk && smart.reallocated != null ? String(smart.reallocated) : '—', 'reallocated', 'pro-only']);
      smRows.push(['待映射扇区', smartOk && smart.pending != null ? String(smart.pending) : '—', 'pending', 'pro-only']);
      smRows.push(['离线不可修正', smartOk && smart.offline_uncorrectable != null ? String(smart.offline_uncorrectable) : '—', 'offline_unc', 'pro-only']);
      smRows.push(['报告不可修正', smartOk && smart.reported_uncorrectable != null ? String(smart.reported_uncorrectable) : '—', 'reported_unc', 'pro-only']);
      smRows.push(['CRC 错误', smartOk && smart.crc_errors != null ? String(smart.crc_errors) : '—', 'crc', 'pro-only']);
    }
    if (!smartOk) {
      smRows.push(['SMART 明细', '— · ' + smartWhy, 'smart_health', 'pro-only']);
    }
    return smRows;
  }

  function renderDrawerAlert(data) {
    var ev = data.event || {};
    var v = ruleVisual(ev.rule);
    var ongoing = ev.status === 'ongoing';
    var sev = ev.severity || 'warning';
    var disp = dispositionOf(ev);
    var dispLabel = DISPOSITION_LABELS[disp] || '待处理';
    var subBits = ['告警', sevLabel(sev), ongoing ? '持续中' : '已恢复'];
    if (ongoing && dispLabel) subBits.push(dispLabel);
    setDrawerHead(v.cls, v.icon, ev.title || '告警', subBits.join(' · '));
    var aNow = (state.snapshot && state.snapshot.ts) || Math.floor(Date.now() / 1000);
    var peakPct = (ev.peak != null && ev.threshold != null && !isNaN(ev.peak) && !isNaN(ev.threshold) && Number(ev.threshold) > 0)
      ? clamp(Number(ev.peak) / Number(ev.threshold) * 100, 0, 100) : null;
    setDrawerBlock('drawerHero',
      dheroHtml('峰值', v.icon, v.cls + (sev === 'critical' ? ' is-hot' : ''), fmtRuleVal(ev.peak, ev.unit), '', peakPct, ruleNameById(ev.rule)) +
      dheroHtml('阈值', 'i-sliders', 'c-gray', fmtRuleVal(ev.threshold, ev.unit), '', null, '规则阈值'));
    var lastMini = ongoing
      ? dminiHtml('i-shield', disp === 'handled' ? 'c-ok' : (disp === 'watching' ? 'c-temp' : 'c-gray'), '处置', dispLabel, '',
        disp === 'pending' ? '尚未处理'
          : (disp === 'watching' ? '保留在待办中'
            : (disp === 'handled' ? '不再提醒' : '条件已消失')))
      : dminiHtml('i-shield', 'c-gray', '结束', ev.ended_at ? timeAgo(ev.ended_at, aNow) : '—', '', '条件已消失');
    setDrawerBlock('drawerMini',
      dminiHtml('i-pulse', 'c-gray', '持续', fmtDurationShort(ev.duration_seconds), '', ongoing ? '仍在持续' : '') +
      lastMini +
      dminiHtml('i-alert', (sev === 'critical' || sev === 'severe') ? 'c-red' : 'c-temp', '严重程度', sevLabel(sev), '', '告警等级') +
      dminiHtml('i-gear', 'c-gray', '规则', ruleNameById(ev.rule), '', '触发规则'));
    var metaPairs = [
      ['规则', ruleNameById(ev.rule)],
      ['严重程度', sevLabel(sev)],
    ];
    if (ongoing) {
      metaPairs.push(['处置状态', dispLabel]);
      metaPairs.push(['提醒状态', ackStateLabel(ev)]);
    }
    metaPairs.push(
      ['开始时间', fmtDateTime(ev.started_at)],
      ['结束时间', ev.ended_at ? fmtDateTime(ev.ended_at) : '持续中'],
      ['对象', alertObjectText(ev)],
      ['详情', ev.detail || '—'],
      ['采样来源', '告警规则与记录']
    );
    setHTML('drawerMeta', metaRows(metaPairs));
    var ntfHtml = drawerAlertNotifyHtml(data.notify || null);
    setDrawerBlock('drawerGroup', ntfHtml);
    renderAlertDrawerContext(ev);
    var related = rulePage(ev.rule);
    var actions = '';
    var ackLock = state.admin === false ? ' disabled title="只有管理员可以处置告警"' : '';
    if (ev.id != null && ongoing) {
      // 四态处置：标记已处理 / 持续关注 / 恢复提醒；稍后提醒不改变状态
      if (disp === 'handled') {
        actions += '<button type="button" class="dbtn" data-alert-state="cleared" data-alert-id="' + esc(ev.id) + '"' + ackLock + '>恢复提醒</button>';
      } else if (disp === 'watching') {
        actions += '<button type="button" class="dbtn" data-alert-state="handled" data-alert-id="' + esc(ev.id) + '"' + ackLock + '>标记已处理</button>';
        actions += '<button type="button" class="dbtn" data-alert-state="cleared" data-alert-id="' + esc(ev.id) + '"' + ackLock + '>取消长期关注</button>';
      } else {
        actions += '<button type="button" class="dbtn" data-alert-state="handled" data-alert-id="' + esc(ev.id) + '"' + ackLock + '>标记已处理</button>';
        actions += '<button type="button" class="dbtn" data-alert-state="watching" data-alert-id="' + esc(ev.id) + '"' + ackLock + '>长期关注</button>';
      }
      actions += '<button type="button" class="dbtn" data-alert-snooze="30" data-alert-id="' + esc(ev.id) + '"' + ackLock + '>稍后提醒 30 分钟</button>';
      if (isSnoozed(ev)) {
        actions += '<button type="button" class="dbtn" data-alert-state="cleared" data-alert-id="' + esc(ev.id) + '"' + ackLock + '>取消稍后提醒</button>';
      }
    }
    if (state.currentPage !== 'alerts') {
      actions += '<button type="button" class="dbtn' + (actions ? '' : ' primary') + '" data-drawer-go="alerts">查看告警页 ' +
        '<svg class="ic" aria-hidden="true"><use href="#i-chev"/></svg></button>';
    }
    if (related && related !== state.currentPage) {
      actions += '<button type="button" class="dbtn' + (actions ? '' : ' primary') + '" data-drawer-go="' + esc(related) + '">前往' +
        esc(PAGE_TITLES[related] || '相关') + '页 <svg class="ic" aria-hidden="true"><use href="#i-chev"/></svg></button>';
    }
    setDrawerActions(actions);
    return;
  }

  function drawerAlertNotifyHtml(ntf) {
    if (!(ntf && ((ntf.items && ntf.items.length) || (ntf.pending && ntf.pending.length)))) return '';
    var ntfItems = ntf.items || [];
    var ntfPend = ntf.pending || [];
    var ntfOk = 0;
    ntfItems.forEach(function (x) { if (x.ok) ntfOk += 1; });
    var ntfFail = ntfItems.length - ntfOk;
    var ntfBits = [];
    if (ntfItems.length) ntfBits.push('已发送 ' + ntfOk + ' 条' + (ntfFail ? ' · 失败 ' + ntfFail + ' 次' : ''));
    if (ntfPend.length) ntfBits.push('等待发送 ' + ntfPend.length + ' 条');
    return '<div class="dsec"><span>外部通知</span><em>' + esc(ntfBits.join(' · ')) + '</em></div>' +
      '<div class="dnotif">' + ntfItems.map(function (n) {
        var ntfHead = (n.channel_label || notifyChannelLabel(n.channel)) +
          (n.action_label ? ' · ' + n.action_label : '') +
          (n.title ? ' · ' + n.title : '');
        var ntfDetail = [];
        if (n.subject) ntfDetail.push('对象：' + n.subject);
        if (n.error) ntfDetail.push(n.error);
        return '<div class="dnotif-row">' +
          '<span class="dnotif-st ' + (n.ok ? 'is-ok' : 'is-fail') + '">' + (n.ok ? '已发送' : '发送失败') + '</span>' +
          '<div class="dnotif-main"><b>' + esc(ntfHead) + '</b>' +
          (ntfDetail.length ? '<span>' + esc(ntfDetail.join(' · ')) + '</span>' : '') + '</div>' +
          '<span class="dnotif-time">' + esc(fmtDateTime(n.ts)) + '</span>' +
          '</div>';
      }).join('') + ntfPend.map(function (j) {
        var when = j.next_attempt_at ? ('下次 ' + fmtDateTime(j.next_attempt_at)) : '排队中';
        return '<div class="dnotif-row">' +
          '<span class="dnotif-st is-wait">等待发送</span>' +
          '<div class="dnotif-main"><b>' + esc(j.action_label || '通知') + '</b>' +
          (j.last_error ? '<span>' + esc(j.last_error) + '</span>' : '') + '</div>' +
          '<span class="dnotif-time">' + esc(when) + '</span>' +
          '</div>';
      }).join('') + '</div>';
  }

  function renderDrawerPort(data) {
    var pt = data || {};
    var pProto = String(pt.protocol || pt.proto || '').toUpperCase() || '—';
    var pAddrs = pt.addresses || [];
    var pOwner = portOwner(pt, null);
    var pUsage = pt.usage || portCommonUsage(pt.port);
    var pUsageNote = pt.usage_note || PORT_USAGE_NOTE;
    var pCat = portCategory(pt);
    var pOwnerHead = pOwner.kind === 'none' ? '未识别归属' : pOwner.label;
    var pOwnerSub = pOwner.kind === 'container' ? '来自容器端口映射'
      : (pOwner.kind === 'process' ? '来自系统进程表'
        : (pOwner.kind === 'unit' ? '来自系统服务端口映射'
          : (pOwner.kind === 'user' ? '来自连接表的系统账号' : '应用账号无权查看占用进程')));
    var pProcSub;
    if (pt.process) pProcSub = pt.pid != null ? ('PID ' + pt.pid) : '来自系统进程表';
    else if (pt.pid != null) pProcSub = 'PID ' + pt.pid;
    else if (pOwner.kind === 'container') pProcSub = '由容器 ' + pOwner.name + ' 的端口映射确定';
    else if (pOwner.kind === 'unit') pProcSub = '由系统服务 ' + (pt.unit || pOwner.name) + ' 的端口映射确定';
    else if (pOwner.kind === 'user') pProcSub = '系统账号 ' + pOwner.name + ' 的监听（应用账号无权查看进程名）';
    else pProcSub = '应用账号无权查看占用进程';
    if (pUsage === PORT_USAGE_UNKNOWN && pOwner.kind === 'none') pUsage = '未收录的端口，归属需查看占用进程';
    setDrawerHead('c-gray', 'i-net', '端口 ' + pt.port, pProto + ' · ' + pCat.label + ' · ' + pOwnerHead);
    var pAddrSum = pAddrs.length
      ? (pAddrs.length > 1 ? (pAddrs[0] + ' 等 ' + pAddrs.length + ' 个地址') : pAddrs[0])
      : '暂未获取地址';
    var pOwnerIcon = 'i-server';
    if (pOwner.kind === 'container') pOwnerIcon = procIconInfo(pOwner.name, 'container', containerImageOf(pOwner.name)).icon;
    else if (pOwner.kind === 'unit' || pOwner.kind === 'user') pOwnerIcon = procIconInfo(pt.unit || pOwner.name, 'service').icon;
    else if (pOwner.kind === 'process') pOwnerIcon = procIconInfo(pt.process || pOwner.name || '', 'process').icon;
    setDrawerBlock('drawerHero',
      dheroHtml('端口', 'i-net', 'c-net', pt.port != null ? String(pt.port) : '—', '', null, pProto + ' · ' + pCat.label) +
      dheroHtml('监听地址', 'i-pin', 'c-gray', pAddrs.length ? String(pAddrs.length) : '—', pAddrs.length ? '个' : '', null, pAddrSum));
    setDrawerBlock('drawerMini',
      dminiHtml(pOwnerIcon, 'c-gray', '归属', pOwnerHead, '', pOwnerSub) +
      dminiHtml('i-shield', 'c-gray', '系统账号', pt.user || (pt.uid != null ? 'UID ' + pt.uid : '—'), '',
        pt.uid != null ? ('UID ' + pt.uid) : '暂未获取账号') +
      dminiHtml('i-cpu', 'c-cpu', '使用进程', pt.process || (pOwner.kind === 'container' ? '容器端口映射'
        : (pOwner.kind === 'unit' ? '系统服务端口映射' : '—')), '', pProcSub) +
      dminiHtml('i-search', 'c-net', '常见用途', pUsage, '', pCat.label + ' · ' + pUsageNote));
    var pAcc = pt.user
      ? (pt.user + (pt.uid != null ? '（UID ' + pt.uid + '）' : ''))
      : (pt.uid != null ? ('UID ' + pt.uid) : '—');
    var pProc;
    if (pt.process) pProc = pt.process + (pt.pid != null ? '（PID ' + pt.pid + '）' : '');
    else if (pt.pid != null) pProc = 'PID ' + pt.pid;
    else if (pOwner.kind === 'container') pProc = '容器端口映射（' + pOwner.name + '）';
    else if (pOwner.kind === 'unit') pProc = '系统服务端口映射（' + (pt.unit || pOwner.name) + '）';
    else if (pOwner.kind === 'user') pProc = '系统账号 ' + pOwner.name + ' 的监听';
    else pProc = '—';
    setHTML('drawerMeta', metaRows([
      ['端口号', String(pt.port != null ? pt.port : '—')],
      ['协议', pProto],
      ['端口类别', pCat.label],
      ['常见用途', pUsage + ' · ' + pUsageNote],
      ['归属', pOwnerHead],
      ['关联容器', pt.container || '—'],
      ['systemd 单元', pt.unit || '—'],
      ['系统账号', pAcc],
      ['使用进程', pProc],
      ['监听地址', pAddrs.length ? pAddrs.join('、') : '—'],
      ['采样来源', '系统连接表、系统账号与 Docker 端口映射']
    ]));
    var pActs = '';
    if (pt.container_id && pt.container) {
      pActs += '<button type="button" class="dbtn" data-entity="' + esc(ent('container', pt.container_id)) +
        '">查看容器 ' + esc(pt.container) + ' <svg class="ic" aria-hidden="true"><use href="#i-chev"/></svg></button>';
    }
    if (pt.pid != null) {
      pActs += '<button type="button" class="dbtn' + (pActs ? '' : ' primary') + '" data-entity="' + esc(ent('process', pt.pid)) +
        '">查看进程 ' + esc(pt.process || ('PID ' + pt.pid)) + ' <svg class="ic" aria-hidden="true"><use href="#i-chev"/></svg></button>';
    }
    setDrawerActions(pActs);
    return;
  }

  function renderDrawerIface(data) {
    var ifc = data.iface || {};
    var connected = !!ifc.connected;
    var roleTxt = ifc.aggregate === false
      ? ('从属 · ' + (ifc.master || '聚合接口'))
      : ((ifc.slaves && ifc.slaves.length) ? ('聚合 · ' + ifc.slaves.length + ' 个成员') : '独立接口');
    setDrawerHead('c-gray', 'i-net', ifc.name || '网卡', '网卡 · ' + (connected ? '已连接' : '未连接') + ' · ' + roleTxt);
    var rxV = ifc.rx_mbps != null ? fmtRateNum(ifc.rx_mbps) : '—';
    var txV = ifc.tx_mbps != null ? fmtRateNum(ifc.tx_mbps) : '—';
    var errR = ifc.rx_errors != null ? ifc.rx_errors : null;
    var errT = ifc.tx_errors != null ? ifc.tx_errors : null;
    var dropR = ifc.rx_dropped != null ? ifc.rx_dropped : null;
    var dropT = ifc.tx_dropped != null ? ifc.tx_dropped : null;
    var errSum = (errR != null || errT != null) ? ((errR || 0) + (errT || 0)) : null;
    var dropSum = (dropR != null || dropT != null) ? ((dropR || 0) + (dropT || 0)) : null;
    var linkMBps = (ifc.speed_mbps != null && Number(ifc.speed_mbps) > 0) ? Number(ifc.speed_mbps) / 8 : null;
    var rxPct = (linkMBps && ifc.rx_mbps != null && !isNaN(ifc.rx_mbps))
      ? clamp(Number(ifc.rx_mbps) / linkMBps * 100, 0, 100) : null;
    var txPct = (linkMBps && ifc.tx_mbps != null && !isNaN(ifc.tx_mbps))
      ? clamp(Number(ifc.tx_mbps) / linkMBps * 100, 0, 100) : null;
    var rxSub = rxPct != null ? ('占链路带宽 ' + fmtPct1(rxPct)) : (connected ? '当前速率' : '未连接');
    var txSub = txPct != null ? ('占链路带宽 ' + fmtPct1(txPct)) : (connected ? '当前速率' : '未连接');
    var errCls = (errSum != null && errSum > 0) ? 'c-red' : (errSum == null ? 'c-gray' : 'c-ok');
    var dropCls = (dropSum != null && dropSum > 0) ? 'c-red' : (dropSum == null ? 'c-gray' : 'c-ok');
    setDrawerBlock('drawerHero',
      dheroHtml('下载', 'i-down', 'c-rx', rxV, rxV !== '—' ? 'MB/s' : '', rxPct, rxSub) +
      dheroHtml('上传', 'i-up', 'c-tx', txV, txV !== '—' ? 'MB/s' : '', txPct, txSub));
    setDrawerBlock('drawerMini',
      dminiHtml('i-down', 'c-rx', '自开机接收', ifc.rx_bytes != null ? fmtBytes(ifc.rx_bytes) : '—', '', '开机以来累计') +
      dminiHtml('i-up', 'c-tx', '自开机发送', ifc.tx_bytes != null ? fmtBytes(ifc.tx_bytes) : '—', '', '开机以来累计') +
      dminiHtml('i-alert', errCls, '错误', errSum != null ? String(errSum) : '—', '',
        '接收 ' + (errR != null ? errR : '—') + ' · 发送 ' + (errT != null ? errT : '—')) +
      dminiHtml('i-x', dropCls, '丢包', dropSum != null ? String(dropSum) : '—', '',
        '接收 ' + (dropR != null ? dropR : '—') + ' · 发送 ' + (dropT != null ? dropT : '—')));
    var stateTxt = ifc.state ? ('（' + ifc.state + '）') : '';
    setHTML('drawerMeta', metaRows([
      ['类型', '网卡'],
      ['接口名称', ifc.name || '—'],
      ['连接状态', (connected ? '已连接' : '未连接') + stateTxt],
      ['链路速率', fmtLinkSpeed(ifc)],
      ['MAC 地址', ifc.mac || '—'],
      ['IPv4', ifc.ipv4 || '—'],
      ['IPv6', ifc.ipv6 || '—'],
      ['聚合口径', ifc.aggregate === false
        ? ('从属成员口，不重复计入总速率与开机累计（主接口 ' + (ifc.master || '—') + '）')
        : ((ifc.slaves && ifc.slaves.length) ? ('聚合接口，包含 ' + ifc.slaves.length + ' 个成员口') : '独立接口，直接计入聚合总览')],
      ['成员接口', (ifc.slaves && ifc.slaves.length) ? ifc.slaves.join(' / ') : '—'],
      ['Wi-Fi 信号', (ifc.wireless && ifc.signal_dbm != null) ? (fmtNum(ifc.signal_dbm, 0) + ' dBm') : '—'],
      ['采样来源', '系统网络统计']
    ]));
    return;
  }

  function renderDrawerAccel(data, kind) {
    var isGpuDr = kind === 'gpu';
    var item = data.item || {};
    var acc = data.accel || {};
    var lbl = isGpuDr ? 'GPU' : 'NPU';
    var subBits = [lbl + ' 设备', '#' + (item.index != null ? item.index : '—')];
    if (item.pci) subBits.push(item.pci);
    setDrawerHead('c-gray', isGpuDr ? 'i-gpu' : 'i-npu', item.model || lbl, subBits.join(' · '));
    var busy = item.busy;
    var metricTxt = item.busy_metric ? (ACCEL_METRICS[item.busy_metric] || '驱动上报') : '驱动未提供读数';
    if (item.busy_estimated) metricTxt += '（估算）';
    var ramI = item.ram || {};
    var ramTxt = '—', ramSub = '当前驱动未提供读数';
    if (ramI.used != null && ramI.total != null) {
      ramTxt = fmtBytes(ramI.used) + ' / ' + fmtBytes(ramI.total);
      ramSub = '已用 ' + fmtPct0(ramI.total > 0 ? ramI.used / ramI.total * 100 : null) + ' · 共 ' + fmtBytes(ramI.total);
    } else if (ramI.used != null) {
      ramTxt = fmtBytes(ramI.used);
      ramSub = '已用（无总量）';
    } else if (ramI.total != null) {
      ramTxt = fmtBytes(ramI.total);
      ramSub = '总量（已用读数不可用）';
    }
    var freqTxt = item.freq_mhz != null ? fmtNum(item.freq_mhz, 0) : '—';
    var freqSub = item.freq_max_mhz != null
      ? ('上限 ' + fmtNum(item.freq_max_mhz, 0) + ' MHz')
      : (item.freq_mhz != null ? '驱动未上报上限' : '当前驱动未提供频率');
    var pwrTxt = powerStateLabel(item.power_state || item.state);
    var ramPct = (ramI.used != null && ramI.total != null && Number(ramI.total) > 0)
      ? clamp(Number(ramI.used) / Number(ramI.total) * 100, 0, 100) : null;
    var ramHero = splitBytes(ramI.used != null ? ramI.used : ramI.total);
    var pwrCls = /活跃|自动/.test(pwrTxt) ? 'c-ok' : (/休眠|低功耗/.test(pwrTxt) ? 'c-temp' : 'c-gray');
    var accelCls = isGpuDr ? 'c-gpu' : 'c-npu';
    setDrawerBlock('drawerHero',
      dheroHtml('利用率', isGpuDr ? 'i-gpu' : 'i-npu', accelCls, busy != null ? fmtNum(busy, 1) : '—', busy != null ? '%' : '',
        busy != null ? Number(busy) : null, metricTxt) +
      dheroHtml(isGpuDr ? '显存' : '内存', 'i-mem', 'c-mem', ramHero.num, ramHero.unit, ramPct, ramSub));
    setDrawerBlock('drawerMini',
      dminiHtml('i-temp', 'c-temp', '温度', item.temp_c != null ? fmtNum(item.temp_c, 1) : '—', item.temp_c != null ? '°C' : '',
        item.temp_c != null
          ? (coreTempOver(item.temp_c) ? ('超过阈值 ' + fmtNum(tempLimits().cpu.warn, 0) + '°C') : '来自温度传感器')
          : '暂未获取温度',
        coreTempOver(item.temp_c) ? 'is-hot' : '') +
      dminiHtml('i-cpu', 'c-cpu', '频率', freqTxt, freqTxt !== '—' ? 'MHz' : '', freqSub) +
      dminiHtml('i-box', 'c-gray', '设备数', String(acc.count != null ? acc.count : '—'), '', lbl) +
      dminiHtml('i-shield', pwrCls, '状态', pwrTxt, '', '设备电源状态'));
    setHTML('drawerMeta', metaRows([
      ['类型', lbl + ' 设备'],
      ['设备序号', item.index != null ? '#' + item.index : '—'],
      ['型号', item.model || '—'],
      ['驱动', item.driver || '—'],
      ['PCI 地址', item.pci || '—'],
      ['厂商', (item.vendor || '—') + (item.vendor_id ? ' · ' + item.vendor_id : '')],
      ['设备 ID', item.device_id || '—'],
      ['PCI ID', item.pci_id || '—'],
      ['设备类型', item.device_type || '—'],
      ['固件版本', item.fw_version || '—'],
      ['利用率口径', metricTxt],
      [isGpuDr ? '显存' : '内存', ramTxt],
      ['温度', item.temp_c != null ? fmtTemp(item.temp_c) : '—'],
      ['频率', item.freq_mhz != null
        ? (fmtNum(item.freq_mhz, 0) + ' MHz' + (item.freq_max_mhz != null ? ' / 上限 ' + fmtNum(item.freq_max_mhz, 0) + ' MHz' : ''))
        : '—'],
      ['备注', (item.notes && item.notes.length) ? item.notes.join('；') : '—'],
      ['采样来源', '系统设备信息']
    ]));
    return;
  }


  // 告警抽屉上下文：同一天的其它告警（可点开跳转）
  function renderAlertDrawerContext(ev) {
    var dateStr = alertDateStr(ev && ev.started_at);
    if (!dateStr || !ev || ev.id == null) return;
    api('api/alerts?days=365&limit=50&date=' + encodeURIComponent(dateStr)).then(function (data) {
      if (!drawerOpen || !lastDrawerData || lastDrawerData.kind !== 'alert') return;
      var cur = lastDrawerData.event || {};
      if (alertDateStr(cur.started_at) !== dateStr) return;
      var all = (data && data.events) || [];
      var items = all.filter(function (e) { return String(e.id) !== String(ev.id); });
      if (!items.length) return;
      var now = (data && data.now) || Math.floor(Date.now() / 1000);
      var html = '<div class="dctx"><div class="dctx-head">同一天的其它告警（' + items.length + ' 条）</div>' +
        '<div class="dctx-list">' + items.map(function (e) {
          return '<button type="button" class="dctx-item" data-alert-ev="' + esc(e.id) + '">' +
            sevDot(e.severity) +
            '<span class="dctx-t">' + esc(e.title || ruleNameById(e.rule)) + '</span>' +
            '<span class="dctx-m">' + esc(fmtAlertTime(e.started_at, now)) + '</span></button>';
        }).join('') + '</div></div>';
      var metaEl = byId('drawerMeta');
      if (metaEl && !metaEl.querySelector('.dctx')) metaEl.insertAdjacentHTML('beforeend', html);
    }).catch(function () {});
  }

  function kindLabel(kind) {
    if (kind === 'container') return '容器';
    if (kind === 'process') return '进程';
    if (kind === 'service') return '系统服务';
    if (kind === 'disk') return '硬盘';
    if (kind === 'alert') return '告警';
    if (kind === 'iface') return '网卡';
    if (kind === 'gpu') return 'GPU';
    if (kind === 'npu') return 'NPU';
    if (kind === 'port') return '端口';
    return '对象';
  }

  function refreshLayoutAfterPush() {
    syncMainWidth();
    requestAnimationFrame(function () {
      refreshAllLenses();
      drawMicroCharts(false);
      drawHeroCharts();
      syncMainWidth();
    });
  }

  // 指示块位置依赖按钮的真实几何：布局随宽度变化后必须重算，
  // 否则滑块停在旧坐标、跑到别的标签上（缩放后看起来像两个选中态）
  function refreshAllLenses() {
    allLenses.forEach(function (l) { if (l && l.refresh) l.refresh(); });
  }

  // 顶栏按主区实际宽度切换：抽屉打开会挤窄主区，只看视口宽度会把导航压扁
  // （body.main-narrow → 导航折到第二行；body.main-tight → 收起机器信息与搜索文字）
  var MAIN_NARROW = 1200;
  var MAIN_TIGHT = 700;
  var mainWidthLast = -1;
  function syncMainWidth() {
    var el = byId('appScroll');
    if (!el) return;
    var w = el.clientWidth;
    if (w !== mainWidthLast) {
      mainWidthLast = w;
      document.body.classList.toggle('main-narrow', w <= MAIN_NARROW);
      document.body.classList.toggle('main-tight', w <= MAIN_TIGHT);
      // 顶栏布局变了，导航按钮的位置与宽度随之改变：指示块按新几何重算
      refreshAllLenses();
    }
    // 通知面板锚定在顶栏上：抽屉推挤 / 窗口缩放时跟着顶栏重算位置
    if (state.notifOpen) placeNotifPanel();
  }

  function syncDrawerModal() {
    if (!drawerOpen || !drawerEl) return;
    var aside = $('.drawer', drawerEl);
    if (!aside) return;
    if (window.innerWidth < 900) aside.setAttribute('aria-modal', 'true');
    else aside.removeAttribute('aria-modal');
  }

  function showDrawerGone(kind, id) {
    drawerGone = true;
    lastDrawerData = null;
    drawerLastSig = '';
    clearDrawerBody();
    setDrawerHead('c-gray', 'i-alert', '该对象已不存在', kindLabel(kind) + ' · ' + String(id || '—'));
    setHTML('drawerMeta',
      '<div class="dgone"><b>该对象已不存在</b><span>可能已退出、断开或被清理。关闭详情后可从列表重新打开。</span></div>');
    setDrawerActions('<button type="button" class="dbtn primary" data-drawer-close-gone="1">关闭</button>');
  }

  // 抽屉打开期间随监测刷新：按全局轮询节奏节流重取当前对象，数据没变不重绘
  function refreshDrawerLive(force) {
    if (!drawerOpen || !drawerKey || drawerGone) return;
    if (drawerRefreshing) return;
    if (popEl && popEl.classList.contains('on')) return;
    var iv = Math.max(1, refreshIntervalSec()) * 1000;
    var t = Date.now();
    if (!force && t - drawerFetchedAt < iv * 0.5) return;
    var key = drawerKey;
    var token = drawerToken;
    drawerRefreshing = true;
    drawerFetchedAt = t;
    api('api/entity/' + encodeURIComponent(key.kind) + '/' + encodeURIComponent(key.id)).then(function (data) {
      drawerRefreshing = false;
      if (token !== drawerToken || !drawerOpen || !drawerKey) return;
      if (String(drawerKey.kind) !== String(key.kind) || String(drawerKey.id) !== String(key.id)) return;
      if (popEl && popEl.classList.contains('on')) return;
      renderDrawer(data, { live: true });
    }).catch(function (err) {
      drawerRefreshing = false;
      if (token !== drawerToken || !drawerOpen || !drawerKey) return;
      if (String(drawerKey.kind) !== String(key.kind) || String(drawerKey.id) !== String(key.id)) return;
      if (err && err.status === 404) showDrawerGone(key.kind, key.id);
    });
  }

  function openDrawer(kind, id) {
    if (!kind || !id || !drawerEl) return;
    var wasOpen = drawerOpen;
    if (state.conclOpen) closeConclModal();
    if (kind === 'alert') {
      if (state.notifOpen) closeNotifPanel();
      if (state.unreadCount > 0) markNotificationsRead([/^\d+$/.test(String(id)) ? Number(id) : id]);
    }
    if (!wasOpen) rememberFocus('drawer');
    var token = ++drawerToken;
    var sameDrawer = !!(drawerKey && String(drawerKey.kind) === String(kind) && String(drawerKey.id) === String(id));
    if (!sameDrawer) {
      state.containerLogs = null;
      state.containerLogsId = '';
      state.containerLogsLoading = false;
    }
    drawerOpen = true;
    drawerKey = { kind: kind, id: String(id) };
    drawerGone = false;
    drawerLastSig = '';
    drawerRefreshing = false;
    drawerFetchedAt = Date.now();
    var aside = $('.drawer', drawerEl);
    if (!wasOpen) {
      drawerEl.hidden = false;
      void drawerEl.offsetWidth;
      document.body.classList.add('drawer-open');
      drawerEl.classList.add('on');
    }
    if (aside) {
      syncDrawerModal();
      aside.scrollTop = 0;
    }
    if (aside && aside.focus) { try { aside.focus({ preventScroll: true }); } catch (e) {} }
    refreshLayoutAfterPush();
    setDrawerHead('c-gray', 'i-alert', '正在读取…', kindLabel(kind) + ' · 加载详情');
    clearDrawerBody();
    api('api/entity/' + encodeURIComponent(kind) + '/' + encodeURIComponent(id)).then(function (data) {
      if (token !== drawerToken || !drawerOpen) return;
      renderDrawer(data);
    }).catch(function (err) {
      if (token !== drawerToken) return;
      if (err && err.status === 404) {
        showDrawerGone(kind, id);
        return;
      }
      showFlash((err && err.message) || '未能读取详情');
      closeDrawer();
    });
  }

  function closeDrawer() {
    if (!drawerOpen) return;
    drawerOpen = false;
    lastDrawerData = null;
    drawerKey = null;
    drawerLastSig = '';
    drawerGone = false;
    drawerRefreshing = false;
    closePop(true);
    drawerToken++;
    document.body.classList.remove('drawer-open');
    if (!drawerEl) return;
    drawerEl.classList.remove('on');
    setTimeout(function () { if (!drawerOpen) drawerEl.hidden = true; }, 420);
    restoreFocus('drawer');
    refreshLayoutAfterPush();
  }

  function openEntity(str) {
    if (!str) return;
    var idx = str.indexOf(':');
    if (idx <= 0) return;
    openDrawer(str.slice(0, idx), str.slice(idx + 1));
  }

