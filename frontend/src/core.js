/* 脉搏 Maibo · 前端（零依赖、零构建）
 * 源码分片：frontend/src/*.js 按 frontend/manifest.json 的顺序拼接；package/app/www/maibo.js 是生成产物，
 * 改前端请改分片后运行 `python3 scripts/build_frontend.py` 重建，勿直接改产物。
 * 数据来源：同源 /api/snapshot、/api/history、/api/alerts、/api/notifications、/api/settings、/api/entity/*
 * 约定：无法读取的字段显示「—」；GPU / NPU 页常驻，无硬件或无法读取时明确提示不支持；
 * 其余没有硬件的整页 / 整卡不出现。
 */
(function () {
  'use strict';

  // 容量统一按十进制换算（1 KB = 1000 B）：内存 MemTotal 与硬盘标称容量都按厂商口径显示
  var GB = 1000 * 1000 * 1000;
  var PAGES = ['overview', 'cpu', 'memory', 'storage', 'network', 'gpu', 'npu', 'sensors', 'containers', 'alerts'];
  var PAGE_TITLES = {
    overview: '概览', cpu: 'CPU', memory: '内存', storage: '存储',
    network: '网络', gpu: 'GPU', npu: 'NPU', sensors: '传感',
    containers: '容器与服务', alerts: '告警'
  };
  var ACCEL_METRICS = {
    gpu_busy_percent: '驱动直报',
    rc6_residency: '空闲驻留差分估算',
    gt_idle_residency: '空闲驻留差分估算',
    freq_ratio: '频率占比估算',
    npu_busy_time_us: '累计忙碌时间差分',
    npu_busy_percent: '驱动直报',
    busy_percent: '驱动直报',
    npu_utilization: '驱动直报',
    utilization: '驱动直报'
  };
  var REFRESH_CHOICES = [1, 2, 5, 10];
  var REFRESH_HINTS = { 1: '最实时', 2: '默认', 5: '较省资源', 10: '最省资源' };
  var ALERT_RANGES = [7, 30, 90, 180, 365];
  var ALERT_PAGE_SIZES = [50, 100, 200];
  // 记录筛选类别（按规则分组，与记录表「类别」列口径一致）
  var ALERT_CATEGORIES = [
    { key: 'temp', label: '温度', rules: ['temp_high', 'disk_temp'] },
    { key: 'cpu', label: 'CPU', rules: ['cpu_high'] },
    { key: 'mem', label: '内存', rules: ['mem_low'] },
    { key: 'disk', label: '磁盘', rules: ['disk_write', 'storage_cap', 'array_degraded', 'disk_health'] },
    { key: 'net', label: '网络', rules: ['net_io'] }
  ];
  var COLLECT_LABELS = { sensors: '读取温度与风扇', containers: '读取容器与服务', history: '记录历史与聚合', wake_hdd: '允许唤醒休眠硬盘' };
  var FALLBACK_RULES = [
    { id: 'temp_high', name: 'CPU 温度过高', desc: 'CPU 封装温度持续超过阈值；GPU / NPU 温度按同一上限标红提示', text: 'CPU 封装超过 90°C · 持续 3 分钟', enabled: true },
    { id: 'disk_temp', name: '硬盘温度', desc: '单块机械硬盘 / 固态硬盘温度达到留意或告警阈值', text: '机械硬盘 ≥45°C / ≥55°C · SATA 固态 ≥60°C / ≥70°C · NVMe ≥70°C / ≥80°C（留意 / 告警）· 持续 5 分钟', enabled: true },
    { id: 'cpu_high', name: 'CPU 占用超过', desc: '单个容器或进程持续高占用', text: '单容器 / 进程 ≥ 1 核（100%）· 持续 10 分钟', enabled: true },
    { id: 'mem_low', name: '内存不足', desc: '可用内存持续低于阈值', text: '可用 < 5% · 持续 5 分钟', enabled: true },
    { id: 'disk_write', name: '磁盘写入量', desc: '统计窗口内磁盘写入量超过阈值', text: '每 10 分钟 5 GB', enabled: true },
    { id: 'net_io', name: '网络流量', desc: '统计窗口内发送或接收量超过阈值', text: '每 10 分钟 1 GB', enabled: true },
    { id: 'storage_cap', name: '存储空间容量', desc: '存储空间已用占比超过留意 / 告警阈值', text: '≥85% 留意 / ≥95% 告警 · 持续 5 分钟', enabled: true },
    { id: 'array_degraded', name: '阵列降级', desc: 'RAID 阵列降级或成员故障', text: '成员掉线即记录', enabled: true },
    { id: 'disk_health', name: '硬盘健康', desc: '硬盘 SMART 健康异常或坏道相关计数大于 0', text: '健康失败 / 坏道计数 > 0 · 立即记录（SMART 可读时）', enabled: true }
  ];
  var PROC_STATES = {
    R: '运行中', S: '睡眠', D: '磁盘等待', Z: '僵尸', T: '已停止', t: '跟踪',
    I: '空闲', W: '换页', P: '暂停', X: '已结束', K: '可回收', x: '已结束'
  };
  var ONBOARD_KEY = 'maibo-onboarded-v1';
  var TOUR_STEPS = [
    {
      page: 'overview',
      targets: ['#mainNav', '.mobilebar'],
      title: '页面导航与搜索',
      text: '顶栏（窄屏在底部）按「概览 → CPU / 内存 / 存储 / 网络 / GPU / NPU → 传感 → 容器与服务 → 告警」划分；右上角搜索可直达页面、磁盘、容器、进程或操作。',
      list: [
        '概览查看全局与异常；细分页查看趋势、每核、每盘或每个容器。',
        '齿轮进入设置，月亮 / 太阳切换深浅色，铃铛显示「需要处理 N」计数徽标（红色闪烁表示有紧急告警）。'
      ]
    },
    {
      page: 'cpu',
      targets: ['#rangeSeg'],
      title: '时间范围：控制趋势时长',
      text: '细分页右上角这组时间范围（1 小时 / 24 小时 / 7 天 / 30 天）决定趋势图与区间统计的时间跨度。',
      list: [
        '查看近期波动选「1 小时」，查看全天起伏选「24 小时」，查看长期趋势选 7 天或 30 天。',
        '切换后，概览、CPU、内存等页面的趋势与峰值同步更新。'
      ]
    },
    {
      page: 'overview',
      targets: ['#cpu', '#overview'],
      title: '指标卡与详情抽屉',
      text: '每张卡片按「当前值 → 分项 → 趋势」排列：大数字是最新读数，下方是用户 / 系统、应用 / 缓存等拆分，最后是走势小图。',
      list: [
        '点击卡片右上角箭头进入该分区的完整页面；概览卡片本身不打开抽屉。',
        '带详情的数据行与卡片（如磁盘行、容器行、进程行与存储空间卡）点击后，右侧滑出详情面板，两侧可分别滚动。'
      ]
    },
    {
      page: 'overview',
      targets: ['#ovStatBtn'],
      title: '系统结论与一键体检',
      text: '首页优先查看图表；标题旁的状态按钮对应「系统结论」：有需要处理或需留意的事项会直接写明，点击可查看结论、依据、需要处理、留意、最近变化、最近恢复与盲区，并进入一键体检。',
      list: [
        '状态点绿 / 橙 / 红分别对应正常 / 留意 / 需要处理；一切正常时显示「一切正常」，有盲区时显示「暂无异常」。',
        '右上角铃铛是通知中心（告警消息与未读状态）；结论按钮看当前状态、待办与体检，两者分工不同。',
        '告警页列出正在持续与近 24 小时内发生的事件（含已恢复）；年度告警日历按自然年显示，每格一天，悬停可看日期与条数。'
      ]
    },
    {
      page: 'overview',
      targets: ['#baselinePanel', '#baselineTabs'],
      title: '回看：历史回放与时段规律',
      text: '历史回放给出指定时段的结论、CPU 负载曲线、事件打点与整段汇总；时段规律按小时和星期对比当前状态与日常区间。',
      list: [
        '默认查看过去 24 小时，可切换到夜间、今日或过去 7 天；事件圆点可定位到下方事件行并打开对应告警。',
        '时段规律使用中位数基线与日常波动范围；历史覆盖不足 7 天时不绘制每周规律。'
      ]
    },
    {
      page: 'sensors',
      targets: ['#diskTempGrid .drv-row', '#diskTempCard', '#sensMain'],
      title: '传感与硬盘温度',
      text: '大数字是当前最高的温度传感器；下方分类卡汇总 CPU、GPU、主板等各类最高温，硬盘温度卡逐盘显示走势、当前温度与留意阈值。',
      list: [
        '休眠或状态未知的机械硬盘默认跳过读取，显示「已休眠 / 休眠中」，不计入最高温度与硬盘温度告警。',
        '「核心温度走势」可悬停或点击查看各时刻读数；曲线开关胶囊可单独控制显隐。',
        '点击任意磁盘行打开详情抽屉；温度阈值在 设置 → 告警规则 中调整。'
      ]
    },
    {
      page: 'containers',
      targets: ['#boxTabs', '#boxTableCard'],
      title: '容器与服务：明细、目录与端口',
      text: '容器与服务页分「容器 / 服务 / 端口 / 目录」四个页签；目录按 Compose 项目分组并给出配置体检，端口标出监听地址与归属。',
      list: [
        '点击容器或服务行打开详情抽屉；容器日志与配置详情仅管理员可查看。',
        '目录页签显示配置体检、容器引擎占用与系统服务资源。',
        '端口气泡与端口行可打开端口详情。'
      ]
    },
    {
      page: 'overview',
      targets: ['#bellBtn', '#openSettings'],
      title: '通知中心与外部通知',
      text: '右上角铃铛打开通知中心，显示未读与待处理消息；外部通知默认关闭，只有管理员在 设置 → 通知 配置并开启后，Maibo 才会向对应渠道发送告警。',
      list: [
        '铃铛是通知中心，系统结论按钮看当前状态、待办与体检。',
        '外部通知支持飞书一键授权、邮件与通用 Webhook；凭据只保存在本机。',
        '发送记录可在 设置 → 通知 → 最近发送 中查看。'
      ]
    },
    {
      page: 'overview',
      targets: ['#openSettings'],
      title: '设置与开始使用',
      text: '可在设置中调整刷新频率、采集开关、告警规则、通知与数据清理 / 导出；如需重新查看本引导，请到 设置 → 通用 → 使用引导 点击「开始引导」。',
      list: [
        '按 ⌘K（Windows 为 Ctrl K）打开搜索，快速跳转页面、容器、磁盘或操作。',
        '权限边界：不需要账号、不申请 root；硬盘 SMART 等需要系统权限的项目无法读取时会写明原因；风扇转速由飞牛平台内部管理，因此通常显示「—」。'
      ]
    }
  ];

  // 指标说明词典（INFO）见分片 info-dict.js
  var state = {
    snapshot: null,
    history: null,
    historyRange: '1h',
    historyAt: 0,
    historyLoading: false,
    historyError: '',
    sensVis: null,
    sensHover: null,
    sensHoverCat: null,
    settingsFocusRule: null,
    ovTrend: 'cpu',
    alerts: null,
    alertsAt: 0,
    alertsLoading: false,
    alertsLoadingAt: 0,
    alertsError: '',
    alertsErrorAt: 0,
    alertRange: 30,
    alertPage: 1,
    alertPageSize: 50,
    alertFilter: { cat: '', year: '', month: '' },
    alertsFilterKey: '',
    heatFocusDate: null,
    heatFocusMonth: null,
    alertFocusDate: null,
    ruleStats: null,
    ruleStatsSig: '',
    rulesSig: '',
    attention: [],
    heatmap: null,
    heatmapYear: null,
    heatYears: null,
    heatmapAt: 0,
    heatLoading: false,
    heatError: '',
    heatErrorAt: 0,
    rules: null,
    rulesDirty: false,
    notifs: { items: [], total: 0, unread_count: 0, has_more: false },
    notifLoading: false,
    notifError: '',
    notifOpen: false,
    unreadCount: 0,
    unreadAt: 0,
    settings: null,
    settingsPending: false,
    settingsGuardUntil: 0,
    themeGuardUntil: 0,
    settingsPane: 'general',
    dataStats: null,
    dataStatsAt: 0,
    dataStatsLoading: false,
    dataStatsError: '',
    notify: null,
    notifyAt: 0,
    notifyLoading: false,
    notifyError: '',
    notifySaving: false,
    notifyDirty: false,
    notifyDraft: null,
    notifyLog: null,
    notifyLogAt: 0,
    notifyLogLoading: false,
    notifyLogError: '',
    notifyLogPage: 1,
    notifyLogChannel: 'all',
    notifyLogResult: 'all',
    notifyLogOpen: false,
    admin: null,
    offline: false,
    stale: false,
    currentPage: 'overview',
    heroKey: '',
    storageMode: 'pro',
    capVolsOpen: false,
    polling: false,
    hidden: false,
    onboardingSeen: false,
    tourOpen: false,
    tourIndex: 0,
    tourStartPage: '',
    dialogOpen: false,
    alertModalOpen: false,
    alertModalEvent: null,
    popupShown: {},
    pendingCount: 0,
    recoveredSeen: {},
    recoveredInit: false,
    ovLastView: 0,
    answerOpen: false,
    alertOnlyCall: false,
    firstRunOpen: false,
    moreOpen: false,
    shareOpen: false,
    shareTab: 'status',
    shareHide: true,
    shareBusy: false,
    procPanels: {
      cpu: { sort: 'cpu', data: null, at: 0, loading: false, error: '', expanded: {}, query: '', token: 0 },
      memory: { sort: 'mem', data: null, at: 0, loading: false, error: '', expanded: {}, query: '', token: 0 }
    },
    feishuAuth: null,
    feishuBusy: false,
    catalog: null,
    catalogAt: 0,
    catalogLoading: false,
    catalogError: '',
    health: null,
    healthAt: 0,
    healthLoading: false,
    healthError: '',
    healthOpen: false,
    conclOpen: false,
    replay: null,
    replayAt: 0,
    replayLoading: false,
    replayError: '',
    replayPeriod: '24h',
    replayShowAll: false,
    replayCache: {},
    replayPending: '',
    profile: null,
    profileAt: 0,
    profileLoading: false,
    profileError: '',
    baselineTab: 'replay',
    baselineMetric: 'cpu',
    containerLogs: null,
    containerLogsId: '',
    containerLogsLoading: false
  };

  var historyToken = 0;
  var alertsToken = 0;
  var notifToken = 0;
  var catalogToken = 0;
  var healthToken = 0;
  var replayToken = 0;
  var profileToken = 0;
  var drawerToken = 0;
  var feishuPollTimer = 0;
  var feishuPollToken = 0;
  var notifySaveBusy = false;
  var notifySaveQueued = false;
  var notifySaveRollback = false;
  var notifySaveWaiters = [];
  var notifySaveRev = 0;
  var notifyStateTimer = 0;
  var heatToken = 0;
  var snapshotTimer = null;
  var flashTimer = null;
  var currentBoxTab = 'containers';
  var boxLimits = { containers: 100, services: 100 };
  var portChipsExpanded = false;
  var PORT_CHIPS_LIMIT = 48;
  var boxLens = null;
  var navLens = null;
  var procSortLens = null;
  var memProcSortLens = null;
  var rangeLens = null;
  var trendTabsLens = null;
  var trendRangeLens = null;
  var alertRangeLens = null;
  var alertCatLens = null;
  var allLenses = [];
  var storageModeLenses = {};
  var PROC_PANEL_IDS = {
    cpu: { list: 'procList', meta: 'procAllMeta', search: 'procSearch', seg: 'procSortSeg', expand: 'procExpandAll', error: 'procError' },
    memory: { list: 'memProcList', meta: 'memProcAllMeta', search: 'memProcSearch', seg: 'memProcSortSeg', expand: 'memProcExpandAll', error: 'memProcError' }
  };
  var lastDrawerData = null;
  var drawerKey = null;
  var drawerLastSig = '';
  var drawerFetchedAt = 0;
  var drawerRefreshing = false;
  var drawerGone = false;
  var currentRange = '1h';
  var charts = {};
  var heroCharts = {};
  var paletteOpen = false;
  var paletteIndex = 0;
  var pGroups = [];
  var pItems = [];
  var drawerOpen = false;
  var settingsOpen = false;
  var settingsEl = null;
  var drawerEl = null;
  var notifEl = null;
  var heatYearLens = null;
  var heatTipEl = null;
  var alertTrendTipEl = null;
  var sensTipEl = null;
  var sensTipKind = '';
  var sensTipKey = '';
  var heatPinned = null;
  var heatFx = null;
  var dialogEl = null;
  var alertModalEl = null;
  var tourEl = null;
  var tourGeoRaf = 0;
  var modalReturnFocus = {};
  var confirmAction = null;
  var rulesSaving = false;
  var rulesSaveTimer = 0;
  var rulesStateTimer = 0;
  var rulesSaveQueued = false;
  var VIEW_KEY = 'maibo-ov-viewed';
  var firstRunEl = null;
  var moreEl = null;
  var shareEl = null;
  var shareLens = null;
  var healthEl = null;
  var conclEl = null;
  var baselineLens = null;
  var baselinePeriodLens = null;
  var baselineMetricLens = null;
  var shareToken = 0;
  var shareFiles = { status: null, page: null };
  var shareMetaText = '';
  var pageShotCss = '';
  var undoTimer = 0;
  var undoAction = null;

  // ---------- 基础工具 ----------

  function $(sel, el) { return (el || document).querySelector(sel); }
  function $$(sel, el) { return Array.prototype.slice.call((el || document).querySelectorAll(sel)); }
  function byId(id) { return document.getElementById(id); }
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function clamp(v, lo, hi) {
    v = Number(v);
    if (!isFinite(v)) return lo;
    return Math.max(lo, Math.min(hi, v));
  }
  // CPU 条宽按「逻辑核数 × 100%」为满格（单核 100% 口径下多核进程可 >100%）
  function cpuBarPct(cpuPct, cores) {
    if (cpuPct == null || isNaN(cpuPct)) return 0;
    var n = Number(cores) || 0;
    var cap = Math.max(100, n * 100);
    return clamp(Number(cpuPct), 0, cap) / cap * 100;
  }
  function numOrNull(v) {
    if (v == null || v === '' || isNaN(v)) return null;
    var x = Number(v);
    return isFinite(x) ? x : null;
  }
  function trimZeros(s) {
    return String(s).indexOf('.') === -1 ? String(s) : String(s).replace(/0+$/, '').replace(/\.$/, '');
  }
  function fmtNum(v, digits) {
    if (v == null || v === '' || isNaN(v)) return '—';
    var x = Number(v);
    if (!isFinite(x)) return '—';
    return trimZeros(x.toFixed(digits == null ? 1 : digits));
  }
  function fmtPct0(v) { return v == null || isNaN(v) ? '—' : Math.round(Number(v)) + '%'; }
  function fmtPct1(v) { return v == null || isNaN(v) ? '—' : trimZeros(Number(v).toFixed(1)) + '%'; }
  function fmtTemp(v) { return v == null || isNaN(v) ? '—' : fmtNum(v, 1) + '°C'; }
  function fmtBytes(b) {
    if (b == null || isNaN(b)) return '—';
    var x = Number(b);
    if (x === 0) return '0 B';
    var sign = x < 0 ? '-' : '';
    x = Math.abs(x);
    var units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
    var i = 0;
    while (x >= 1000 && i < units.length - 1) { x /= 1000; i++; }
    var s;
    if (i === 0) s = String(Math.round(x));
    else if (x >= 100) s = x.toFixed(0);
    else if (x >= 10) s = x.toFixed(1);
    else s = x.toFixed(2);
    return sign + trimZeros(s) + ' ' + units[i];
  }
  function splitBytes(b) {
    if (b == null || isNaN(b)) return { num: '—', unit: '' };
    var x = Number(b);
    if (x === 0) return { num: '0', unit: 'B' };
    var sign = x < 0 ? '-' : '';
    x = Math.abs(x);
    var units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
    var i = 0;
    while (x >= 1000 && i < units.length - 1) { x /= 1000; i++; }
    var s;
    if (i === 0) s = String(Math.round(x));
    else if (x >= 100) s = x.toFixed(0);
    else if (x >= 10) s = x.toFixed(1);
    else s = x.toFixed(2);
    return { num: sign + trimZeros(s), unit: units[i] };
  }
  // 可计量指标（用量 / 速率 / 累计 / 容量 / 个数）的显示口径：无法读取也按 0 显示。
  // 「没有这项用量」和「这项是 0」在用户眼里是同一件事，横杠只留给设备依赖类
  // （温度、风扇、SMART、型号、链速、启动时间），见 docs/ui-spec.md 的数值口径表。
  function num0(v) { return (v == null || v === '' || isNaN(v)) ? 0 : Number(v); }
  function fmtGB(bytes) {
    if (bytes == null || isNaN(bytes)) return '—';
    return trimZeros((Number(bytes) / GB).toFixed(2));
  }
  function fmtRateNum(v) {
    if (v == null || v === '' || isNaN(v)) return '—';
    var x = Number(v);
    if (x >= 100) return x.toFixed(0);
    if (x >= 10) return trimZeros(x.toFixed(1));
    return trimZeros(x.toFixed(2));
  }
  function fmtRate(v) { return v == null || isNaN(v) ? '—' : fmtRateNum(v) + ' MB/s'; }
  function fmtRateHtml(v) { return v == null || isNaN(v) ? '—' : fmtRateNum(v) + ' <small>MB/s</small>'; }
  function fmtRateAxis(v) { return fmtRateNum(v) + ' MB/s'; }
  function fmtLinkSpeed(iface) {
    if (!iface) return '—';
    if (iface.speed_mbps != null && Number(iface.speed_mbps) > 0) {
      var s = Number(iface.speed_mbps);
      if (s >= 1000) return trimZeros((s / 1000).toFixed(1)) + ' GbE';
      return trimZeros(s.toFixed(0)) + ' Mbps';
    }
    if (iface.wireless) return 'Wi-Fi';
    return '—';
  }
  function pad2(v) { return (v < 10 ? '0' : '') + v; }
  function fmtDateTime(ts) {
    if (ts == null || isNaN(ts)) return '—';
    var d = new Date(Number(ts) * 1000);
    var sameY = d.getFullYear() === new Date().getFullYear();
    return (sameY ? '' : d.getFullYear() + '年') +
      (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function clockLabel(ts) {
    if (ts == null || isNaN(ts)) return '—';
    var d = new Date(Number(ts) * 1000);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }
  function fmtDateValue(v) {
    if (v == null || v === '') return '—';
    if (typeof v === 'number') return fmtDateTime(v);
    var d = new Date(v);
    if (isNaN(d.getTime())) return String(v);
    var sameY = d.getFullYear() === new Date().getFullYear();
    return (sameY ? '' : d.getFullYear() + '年') +
      (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function timeLabel(range, ts) {
    var d = new Date(Number(ts) * 1000);
    if (range === '1h' || range === '24h') return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    var sameY = d.getFullYear() === new Date().getFullYear();
    return (sameY ? '' : d.getFullYear() + '年') + (d.getMonth() + 1) + '月' + d.getDate() + '日';
  }
  function fmtUptimeShort(sec) {
    if (sec == null || isNaN(sec)) return '—';
    sec = Math.max(0, Math.floor(Number(sec)));
    var d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
    if (d > 0) return d + ' 天' + (h > 0 ? ' ' + h + ' 小时' : '');
    if (h > 0) return h + ' 小时' + (m > 0 ? ' ' + m + ' 分钟' : '');
    if (m > 0) return m + ' 分钟';
    return sec + ' 秒';
  }
  function fmtPowerHours(h) {
    if (h == null || isNaN(h)) return '—';
    var x = Math.max(0, Math.round(Number(h)));
    var days = x / 24;
    if (days >= 365) return x + ' 小时（约 ' + trimZeros((x / 8760).toFixed(1)) + ' 年）';
    if (days >= 30) return x + ' 小时（约 ' + trimZeros((x / 720).toFixed(1)) + ' 个月）';
    if (days >= 2) return x + ' 小时（约 ' + trimZeros((x / 24).toFixed(1)) + ' 天）';
    return x + ' 小时';
  }
  function fmtPowerShort(h) {
    if (h == null || isNaN(h)) return '—';
    var x = Math.max(0, Number(h));
    if (x >= 8760) return trimZeros((x / 8760).toFixed(1)) + ' 年';
    if (x >= 720) return trimZeros((x / 720).toFixed(1)) + ' 个月';
    if (x >= 48) return trimZeros((x / 24).toFixed(1)) + ' 天';
    return Math.round(x) + ' 小时';
  }
  function fmtUptimeLong(sec) {
    if (sec == null || isNaN(sec)) return '—';
    sec = Math.max(0, Math.floor(Number(sec)));
    var d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
    if (d > 0) return d + ' 天' + (h > 0 ? ' ' + h + ' 小时' : '');
    if (h > 0) return h + ' 小时' + (m > 0 ? ' ' + m + ' 分钟' : '');
    if (m > 0) return m + ' 分钟';
    return sec + ' 秒';
  }
  function fmtDurationShort(sec) {
    sec = Math.max(0, Number(sec) || 0);
    if (sec < 60) return '不到 1 分钟';
    if (sec < 3600) return Math.round(sec / 60) + ' 分钟';
    if (sec < 86400) return trimZeros((sec / 3600).toFixed(1)) + ' 小时';
    return trimZeros((sec / 86400).toFixed(1)) + ' 天';
  }
  function toEpochSec(v) {
    if (v == null || v === '') return null;
    if (typeof v === 'number') return isFinite(v) ? v : null;
    var t = new Date(v).getTime();
    return isNaN(t) ? null : t / 1000;
  }
  function timeAgo(ts, now) {
    if (ts == null || isNaN(ts)) return '—';
    var n = (now != null) ? now : Math.floor(Date.now() / 1000);
    var diff = Math.max(0, n - Number(ts));
    if (diff < 60) return '刚刚';
    if (diff < 3600) return Math.floor(diff / 60) + ' 分钟前';
    if (diff < 86400) return Math.floor(diff / 3600) + ' 小时前';
    if (diff < 172800) return '昨天';
    return Math.floor(diff / 86400) + ' 天前';
  }
  function fmtRuleVal(v, unit) {
    if (v == null || isNaN(v)) return '—';
    if (unit === '°C') return fmtTemp(v);
    if (unit === '%' || unit === 'CPU %') return fmtNum(v, 1) + '%';
    if (unit === 'GB') return fmtNum(v, 2) + ' GB';
    if (unit === '个成员' || unit === '项异常') return fmtNum(v, 0) + ' ' + unit;
    return fmtNum(v, 1) + (unit ? ' ' + unit : '');
  }
  function niceMax(v) {
    if (!(v > 0)) return 1;
    var exp = Math.pow(10, Math.floor(Math.log(v) / Math.LN10));
    var f = v / exp;
    var m = f <= 1 ? 1 : (f <= 2 ? 2 : (f <= 2.5 ? 2.5 : (f <= 5 ? 5 : 10)));
    return m * exp;
  }
  // 大号读数变化时的克制微闪：只闪一次、只动 opacity、不做位移（避免整页 2s 一次的高频闪烁抢注意力）
  var TICK_SEL = 'hnum,num,tk-val,al-bignum,tnum';
  var reduceMotion = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  function tickNum(el) {
    if (!el.animate) return;
    if (reduceMotion && reduceMotion.matches) return;
    // 数字微闪节制：同一个读数 3 秒内最多闪一次，避免 2 秒一轮的持续闪烁抢注意力
    var now = Date.now();
    if (el._tickAt && now - el._tickAt < 3000) return;
    el._tickAt = now;
    try {
      if (el._tickAnim) el._tickAnim.cancel();
      el._tickAnim = el.animate(
        [{ opacity: .55 }, { opacity: 1 }],
        { duration: 360, easing: 'cubic-bezier(.22,1,.36,1)' }
      );
    } catch (e) { /* 老浏览器没有 WAAPI 就静默跳过 */ }
  }
  function setText(id, text) {
    var el = byId(id);
    if (!el) return;
    var s = text == null ? '' : String(text);
    if (el.textContent === s) return;
    el.textContent = s;
    if (el.matches && el.matches(TICK_SEL)) tickNum(el);
  }
  // 轮询重建列表时保留键盘焦点：按稳定 data-* 标识在重建后找回原控件
  var FOCUS_KEY_ATTRS = ['data-entity', 'data-alert-ev', 'data-memcat', 'data-info', 'data-core',
    'data-rule-id', 'data-jump-pool', 'data-empty-act', 'data-sens-cat', 'data-sens-toggle',
    'data-sens-chip-cat', 'data-poolseg',
    'data-notif-id', 'data-notif-read', 'data-alert-page', 'data-open-tab', 'data-port-toggle',
    'data-proc-toggle', 'data-drv-label', 'data-date', 'data-alias-edit', 'data-watch-toggle', 'data-container-logs',
    'data-notify-log-channel', 'data-notify-log-result', 'data-notify-log-page', 'data-notify-log-event',
    'data-notify-input', 'data-notify-enabled', 'data-notify-sev', 'data-notify-recovered', 'data-notify-test',
    'data-notify-clear-secret', 'data-notify-retry', 'data-notify-log-refresh', 'data-notify-log-clear-filter',
    'data-notify-dd-trigger', 'data-feishu-auth-start', 'data-feishu-auth-copy', 'data-feishu-auth-cancel',
    'data-netbox-toggle'];
  function focusSigOf(el) {
    if (!el || !el.tagName) return '';
    var parts = [el.tagName];
    for (var i = 0; i < FOCUS_KEY_ATTRS.length; i++) {
      var a = FOCUS_KEY_ATTRS[i];
      if (el.hasAttribute(a)) parts.push(a + '=' + el.getAttribute(a));
    }
    return parts.join('|');
  }
  function captureFocusIn(root) {
    var active = document.activeElement;
    if (!root || !active || active === root || !root.contains(active)) return null;
    var sig = focusSigOf(active);
    var hasKey = sig.indexOf('|') !== -1;
    if (!active.id && !hasKey) return null;
    var fp = { id: active.id || '', sig: sig, tag: active.tagName, order: 0 };
    if (hasKey) {
      var all = root.querySelectorAll(active.tagName);
      var n = 0;
      for (var i = 0; i < all.length; i++) {
        if (focusSigOf(all[i]) === sig) {
          if (all[i] === active) { fp.order = n; break; }
          n++;
        }
      }
    }
    return fp;
  }
  function restoreFocusIn(root, fp) {
    if (!root || !fp) return;
    var target = null;
    if (fp.id) {
      var idEl = document.getElementById(fp.id);
      if (idEl && root.contains(idEl)) target = idEl;
    }
    if (!target && fp.sig && fp.sig.indexOf('|') !== -1) {
      var all = root.querySelectorAll(fp.tag || '*');
      var n = 0;
      for (var i = 0; i < all.length; i++) {
        if (focusSigOf(all[i]) === fp.sig) {
          if (n === fp.order) { target = all[i]; break; }
          n++;
        }
      }
    }
    if (target && target !== document.activeElement && target.focus) {
      try { target.focus({ preventScroll: true }); } catch (e) { try { target.focus(); } catch (focusErr) {} }
    }
  }
  function replaceHTML(el, html) {
    if (!el) return;
    var fp = captureFocusIn(el);
    el.innerHTML = html;
    if (fp) restoreFocusIn(el, fp);
  }
  function setHTML(id, html) {
    var el = byId(id);
    if (el) replaceHTML(el, html);
  }
  function infoBtn(key, label) {
    var item = INFO[key];
    var labelTxt = label || ((item && item.title) || '参数') + '说明';
    return '<button type="button" class="infoi" data-info="' + esc(key) + '" aria-label="' + esc(labelTxt) +
      '" aria-describedby="infoPop" aria-expanded="false"><svg class="ic" aria-hidden="true"><use href="#i-info"/></svg></button>';
  }
  function emptyRow(msg) {
    return '<div style="padding:14px 8px;font-size:12px;color:var(--ink-3);line-height:1.5">' + esc(msg) + '</div>';
  }
  // 统一空态：图标 + 一句结论 + 出口（分布 / 日历 / 记录三处共用）
  function emptyStateHtml(title, sub, acts) {
    return '<div class="al-empty">' +
      '<span class="al-empty-ic"><svg class="ic" aria-hidden="true"><use href="#i-alert"/></svg></span>' +
      '<span class="al-empty-main"><span class="al-empty-title">' + esc(title) + '</span>' +
      (sub ? '<span class="al-empty-sub">' + esc(sub) + '</span>' : '') + '</span>' +
      (acts || '') + '</div>';
  }
  function rulesCountText() {
    var n = (state.rules && state.rules.length) ? state.rules.length : 9;
    return '查看 ' + n + ' 条规则';
  }
  function ent(kind, id) { return kind + ':' + id; }

  // ---------- 关注对象与别名（0.4.0） ----------

  function entityKeyOf(kind, id) { return String(kind || '') + ':' + String(id == null ? '' : id); }
  function parseEntityKey(key) {
    var s = String(key || '');
    var i = s.indexOf(':');
    if (i <= 0 || i === s.length - 1) return null;
    return { kind: s.slice(0, i), id: s.slice(i + 1) };
  }
  function entityAliasOf(kind, id) {
    var s = currentSettings();
    var map = (s && s.aliases) || {};
    var v = map[entityKeyOf(kind, id)];
    return (typeof v === 'string' && v) ? v : '';
  }
  function entityLabelOf(kind, id, fallback) {
    return entityAliasOf(kind, id) || (fallback == null ? '' : String(fallback));
  }
  function entityWatchedOf(kind, id) {
    var s = currentSettings();
    var list = (s && s.watchlist) || [];
    return list.indexOf(entityKeyOf(kind, id)) !== -1;
  }
  function watchTagHtml(kind, id) {
    return entityWatchedOf(kind, id) ? '<span class="tag is-watch" title="已关注的监控对象">关注</span>' : '';
  }
  function entityDisplayHtml(kind, id, name) {
    var alias = entityAliasOf(kind, id);
    if (!alias) return '<span>' + esc(name || '') + '</span>';
    return '<span title="原名 ' + esc(name || '') + '">' + esc(alias) + '</span>';
  }
  function entityCurrentName(kind, id) {
    var sid = String(id == null ? '' : id);
    var name = '';
    if (drawerOpen && lastDrawerData && String(lastDrawerData.id == null ? '' : lastDrawerData.id) === sid) {
      var d = lastDrawerData;
      if (kind === 'container' && d.item) name = d.item.name || '';
      else if (kind === 'process' && d.process) name = d.process.name || '';
      else if (kind === 'service' && d.service) name = d.service.name || d.service.unit || '';
      else if (kind === 'disk' && d.disk) name = d.disk.name || '';
    }
    if (!name && state.snapshot) {
      var snap = state.snapshot;
      var items = [];
      if (kind === 'container') items = (snap.containers && snap.containers.items) || [];
      else if (kind === 'process') {
        items = ((snap.processes && snap.processes.items) || [])
          .concat((snap.processes && snap.processes.top_cpu) || [])
          .concat((snap.processes && snap.processes.top_mem) || []);
      }
      else if (kind === 'service') {
        items = ((snap.services && snap.services.items) || []).concat(
          (snap.services && snap.services.failed_items) || []);
      }
      else if (kind === 'disk') items = (snap.storage && snap.storage.disks) || [];
      for (var i = 0; i < items.length; i++) {
        var it = items[i] || {};
        var iid = kind === 'process' ? it.pid : (kind === 'disk' ? (it.name || it.id) : (it.id || it.name));
        if (String(iid) === sid || (kind === 'service' && (it.name === id || it.unit === id))) {
          name = it.name || it.unit || it.id || '';
          if (name) break;
        }
      }
    }
    return name || entityLabelOf(kind, id, id);
  }
  function entityManageButtons(kind, id) {
    if (kind !== 'container' && kind !== 'service' && kind !== 'disk' && kind !== 'process') return '';
    var locked = state.admin === false;
    var key = entityKeyOf(kind, id);
    var watched = entityWatchedOf(kind, id);
    var alias = entityAliasOf(kind, id);
    var lockAttr = locked ? ' disabled title="仅管理员可以修改关注与别名"' : '';
    return '<button type="button" class="dbtn" data-alias-edit="' + esc(key) + '"' + lockAttr + '>' +
      (alias ? '修改别名' : '设置别名') + '</button>' +
      '<button type="button" class="dbtn" data-watch-toggle="' + esc(key) + '"' + lockAttr + '>' +
      (watched ? '取消关注' : '关注') + '</button>';
  }
  function afterEntityPrefsChanged() {
    if (state.snapshot && !state.snapshot.loading) {
      var ctx = snapCtx(state.snapshot);
      if (PAGES.indexOf(state.currentPage) !== -1) renderPage(ctx, state.currentPage);
    }
    if (state.currentPage === 'containers') loadCatalog(true);
    if (drawerOpen && lastDrawerData) renderDrawer(lastDrawerData);
    if (typeof renderWatchAliasBox === 'function') renderWatchAliasBox();
    if (typeof renderIgnoredSvcBox === 'function') renderIgnoredSvcBox();
  }
  function saveEntityAlias(kind, id, value) {
    if (state.admin === false) { showFlash('仅管理员可以修改关注与别名'); return; }
    var s = currentSettings();
    var old = (s && s.aliases) || {};
    var next = {};
    Object.keys(old).forEach(function (k) { if (old[k]) next[k] = old[k]; });
    var key = entityKeyOf(kind, id);
    if (value) next[key] = value; else delete next[key];
    putSettings({ aliases: next }).then(function () {
      showFlash(value ? '别名已保存' : '别名已清除');
      afterEntityPrefsChanged();
    }).catch(function (err) {
      showFlash((err && err.message) || '保存失败');
    });
  }
  function openAliasDialog(kind, id, currentName) {
    if (state.admin === false) { showFlash('仅管理员可以修改关注与别名'); return; }
    var cur = entityAliasOf(kind, id);
    openDialog({
      title: '设置别名',
      html: '<p>为「' + esc(currentName || id) + '」设置更易识别的名称（最多 32 个字符）；留空保存即取消别名。</p>' +
        '<input type="text" class="alias-input" id="aliasInput" maxlength="32" autocomplete="off" placeholder="例如：公司数据盘" value="' + esc(cur) + '">' +
        '<p class="dl-note">别名只用于本机展示，不影响实际对象名称与系统配置。</p>',
      confirmLabel: '保存别名',
      cancelLabel: '取消',
      onConfirm: function () {
        var inp = byId('aliasInput');
        var val = inp ? String(inp.value || '').trim().slice(0, 32) : '';
        saveEntityAlias(kind, id, val);
      }
    });
    setTimeout(function () {
      var inp = byId('aliasInput');
      if (inp && inp.focus) { try { inp.focus(); } catch (e) {} }
    }, 60);
  }
  function toggleEntityWatch(kind, id) {
    if (state.admin === false) { showFlash('仅管理员可以修改关注与别名'); return; }
    var s = currentSettings();
    var list = ((s && s.watchlist) || []).slice();
    var key = entityKeyOf(kind, id);
    var idx = list.indexOf(key);
    var added = false;
    if (idx === -1) {
      if (list.length >= 100) { showFlash('关注对象最多 100 个'); return; }
      list.push(key);
      added = true;
    } else {
      list.splice(idx, 1);
    }
    putSettings({ watchlist: list }).then(function () {
      showFlash(added ? '已加入关注' : '已取消关注');
      afterEntityPrefsChanged();
    }).catch(function (err) {
      showFlash((err && err.message) || '保存失败');
    });
  }

  function toggleServiceIgnored(unit) {
    if (state.admin === false) { showFlash('仅管理员可以忽略失败服务'); return; }
    var u = String(unit || '');
    if (!u) return;
    var s = currentSettings();
    var list = ((s && s.ignored_services) || []).slice();
    var idx = list.indexOf(u);
    var added = false;
    if (idx === -1) {
      if (list.length >= 100) { showFlash('忽略的服务最多 100 个'); return; }
      list.push(u);
      added = true;
    } else {
      list.splice(idx, 1);
    }
    putSettings({ ignored_services: list }).then(function () {
      showFlash(added ? '已忽略该失败服务，可在设置 → 通用中恢复' : '已恢复显示该失败服务');
      afterEntityPrefsChanged();
    }).catch(function (err) {
      showFlash((err && err.message) || '保存失败');
    });
  }

  function scrollToId(id) {
    var el = byId(id);
    if (!el || !el.scrollIntoView) return;
    try { el.scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch (e) { el.scrollIntoView(); }
  }
  function procStateLabel(st) {
    if (!st) return '—';
    var s = String(st).trim();
    if (PROC_STATES[s]) return PROC_STATES[s];
    if (s.length > 1 && s.charAt(1) === ' ' && PROC_STATES[s.charAt(0)]) return PROC_STATES[s.charAt(0)];
    var low = s.toLowerCase();
    if (low.indexOf('running') !== -1) return '运行中';
    if (low.indexOf('sleeping') !== -1) return '睡眠';
    if (low.indexOf('zombie') !== -1) return '僵尸';
    if (low.indexOf('disk sleep') !== -1) return '磁盘等待';
    if (low.indexOf('tracing stop') !== -1) return '跟踪';
    if (low.indexOf('stopped') !== -1) return '已停止';
    if (low.indexOf('idle') !== -1) return '空闲';
    return '其他';
  }
  function setHTMLCached(id, html) {
    var el = byId(id);
    if (!el) return false;
    if (el._html === html) return false;
    replaceHTML(el, html);
    el._html = html;
    return true;
  }
  function clearHTMLCache(ids) {
    (ids || []).forEach(function (id) {
      var el = byId(id);
      if (el) el._html = null;
    });
  }

  // ---------- 弹层焦点管理 ----------

  function focusables(el) {
    if (!el) return [];
    return $$('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])', el)
      .filter(function (n) { return n.getClientRects().length > 0 || n === document.activeElement; });
  }
  function rememberFocus(key) {
    var active = document.activeElement;
    if (!active || active === document.body) { modalReturnFocus[key] = null; return; }
    modalReturnFocus[key] = {
      el: active,
      id: active.id || '',
      sig: focusSigOf(active),
      tag: active.tagName || ''
    };
  }
  function restoreFocus(key) {
    var rec = modalReturnFocus[key];
    modalReturnFocus[key] = null;
    if (!rec) return;
    var el = rec.el;
    // 轮询会重建列表行：原节点失效时按稳定标识在当前 DOM 重新查找
    if (!(el && el.focus && el.isConnected && el.getClientRects().length > 0)) {
      el = null;
      if (rec.id) {
        var byIdEl = document.getElementById(rec.id);
        if (byIdEl && byIdEl.getClientRects().length > 0) el = byIdEl;
      }
      if (!el && rec.sig && rec.sig.indexOf('|') !== -1) {
        var cands = document.querySelectorAll(rec.tag || '*');
        for (var i = 0; i < cands.length; i++) {
          if (focusSigOf(cands[i]) === rec.sig && cands[i].getClientRects().length > 0) {
            el = cands[i];
            break;
          }
        }
      }
    }
    if (el && el.focus) {
      try { el.focus({ preventScroll: true }); } catch (e) { try { el.focus(); } catch (focusErr) {} }
    }
  }
  function topModalEl() {
    if (state.dialogOpen && dialogEl) return dialogEl;
    if (state.alertModalOpen && alertModalEl) return alertModalEl;
    if (state.tourOpen && tourEl) return tourEl;
    if (state.firstRunOpen && firstRunEl) return firstRunEl;
    if (state.healthOpen && healthEl) return healthEl;
    if (state.conclOpen && conclEl) return conclEl;
    if (state.shareOpen && shareEl) return shareEl;
    if (state.moreOpen && moreEl) return moreEl;
    if (settingsOpen && settingsEl) return settingsEl;
    if (paletteOpen) return byId('palette');
    if (drawerOpen && drawerEl) return (window.innerWidth < 900) ? drawerEl : null;
    if (state.notifOpen && notifEl) return notifEl;
    return null;
  }
  function trapTab(e) {
    var top = topModalEl();
    if (!top) return;
    var list = focusables(top);
    if (!list.length) { e.preventDefault(); if (top.focus) top.focus(); return; }
    var first = list[0], last = list[list.length - 1];
    var active = document.activeElement;
    if (!top.contains(active)) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
      return;
    }
    if (e.shiftKey && active === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
  }
  function focusInto(el) {
    if (!el) return;
    var list = focusables(el);
    var target = list.length ? list[0] : el;
    if (target && target.focus) { try { target.focus({ preventScroll: true }); } catch (e) { target.focus(); } }
  }

