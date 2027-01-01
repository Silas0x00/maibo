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

  // 参数说明字典：标题 + 定义（what）+「参考意义」（why）+「判读方式」（how）
  var INFO = {
    observed_runtime: {
      title: '本次开机与累计观测',
      what: '「本次开机」是 NAS 从这次开机到现在的时长；「累计观测」是 Maibo 连续运行时记录到的时间。',
      why: '用于判断机器是否意外重启，以及 Maibo 已记录运行数据的时间。累计观测不等于机器总通电时间。',
      how: '本次开机时长突然变小，说明机器重启过。累计观测只在采样连续（间隔不超过 5 秒）时累加，停机不计入；在 设置 → 采集 中关闭「记录历史与聚合」后不再更新。'
    },
    load_avg: {
      title: '系统负载',
      what: '过去 1 / 5 / 15 分钟内，正在运行或等待 I/O 的进程平均数。',
      why: '持续高于逻辑核数，说明 CPU 或磁盘可能成为瓶颈。',
      how: '与逻辑核数对比：8 核机器负载长期高于 8 才需关注，短时升高属正常。'
    },
    cpu_cores: {
      title: '每内核使用率',
      what: '每个逻辑核（含超线程）在采样周期内忙碌时间的占比。',
      why: '单核满载会拖慢仅能单线程运行的服务，即使总利用率不高。',
      how: '悬停或点击柱体查看核号、使用率、频率与调频策略；同一时间只显示并高亮当前查看的柱体。存在性能核 / 能效核差异时，柱体用两种颜色区分并在上方给出图例。'
    },
    cpu_governor: {
      title: '调频策略',
      what: 'Linux 内核调节 CPU 频率所采用的策略，按每个逻辑核读取，约 60 秒更新一次。',
      why: '策略决定频率如何随负载变化；多数设备各核使用同一策略。',
      how: '各核一致时只显示一次，不一致时按核号分组列出。节能策略的行为取决于驱动：amd-pstate 与 intel_pstate 下通常仍随负载调频，acpi-cpufreq 下固定在最低频率。点击柱体可查看该核频率与策略。'
    },
    mem_psi: {
      title: '内存压力',
      what: '最近 10 秒内，至少有一个任务因等待内存而停顿的时间占比。',
      why: '可在可用内存仍充足时提前发现内存压力；缓存占用高不等于内存紧张。',
      how: '系统提供压力数据时：低于 10% 为正常，10%–30% 为略紧，30% 及以上为紧张。未提供时按可用内存估算（低于 20% 为略紧、低于 10% 为紧张），并在卡片上标注。'
    },
    mem_available: {
      title: '可用内存',
      what: '系统当前可分配给新任务的内存，包含空闲内存与可回收的缓存。',
      why: '直接反映还能拿出多少内存；比只看已用内存更接近真实余量。',
      how: '可用内存低于总内存的 5% 并持续 5 分钟会触发「内存不足」告警（默认阈值，可在设置中调整）；是否紧张可结合「内存压力」判断。'
    },
    swap: {
      title: '交换空间',
      what: '磁盘上用作内存补充的交换空间（Swap）的已用容量与总容量。',
      why: '内存不足时系统会把不常用的内存页换出到交换空间；频繁使用会降低响应速度。',
      how: '少量使用属正常；持续增长或接近用满时，说明内存可能不足。未配置交换空间时显示「未配置交换空间」。'
    },
    gpu_util: {
      title: 'GPU 利用率',
      what: 'GPU 在采样周期内的忙碌占比，由驱动上报；部分平台按空闲驻留或频率变化估算。',
      why: '用于判断 GPU 负载高低，以及是否存在算力瓶颈。',
      how: '读数下方会标出读数来源，例如「驱动直报」「空闲驻留差分估算」「频率占比估算」。估算值仅作参考；无法读取时显示「—」。'
    },
    npu_util: {
      title: 'NPU 利用率',
      what: 'NPU 在采样周期内的忙碌占比，由驱动上报或按累计忙碌时间换算。',
      why: '判断 NPU 是否在工作，以及模型推理负载是否集中。',
      how: '读数下方会标出「驱动直报」或「累计忙碌时间差分」；无法读取时显示「—」。'
    },
    accel_metrics: {
      title: 'GPU / NPU 设备读数',
      what: 'GPU 或 NPU 的显存（内存）占用、温度与频率，读取自系统设备信息与驱动。',
      why: '用于判断显存是否接近上限、散热是否正常，以及设备是否因温度或功耗限制降低频率。',
      how: '驱动或平台未提供的字段显示「—」；不同设备可读取的项目不同，以页面上的来源说明为准。'
    },
    net_totals: {
      title: '流量统计范围',
      what: '「今日」从本地时间零点算起；「过去 7 天」与「近 30 天」按小时数据汇总；「自开机以来」为本次开机后的累计。',
      why: '分清时间范围，避免把开机以来的累计当作今日流量。',
      how: 'Maibo 需持续运行才能累积完整数据，新装或数据不足时显示「历史积累中」属正常。多网卡时，总数仅统计聚合主接口与独立网卡，成员接口不重复计入；每张网卡另列自身速率与累计。'
    },
    net_ifaces: {
      title: '每张网卡',
      what: '列出每张网络接口的当前下载 / 上传速率与自开机以来的累计流量。',
      why: '用于确认哪张网卡在收发数据，以及聚合网卡与成员接口的关系。',
      how: '聚合网卡的成员接口不重复计入总数；点击任意网卡可查看详情。接口未连接或已关闭时显示对应状态。'
    },
    net_ports: {
      title: '已开放的端口',
      what: '系统当前正在监听的 TCP / UDP 端口及其归属。',
      why: '用于核对哪些服务对外开放，或排查端口被哪个容器、进程占用。',
      how: '端口归属来自系统连接表与容器端口映射；常见用途仅为解释，不代表占用者。点击任意端口行可查看监听地址与详情。'
    },
    trend: {
      title: '容量趋势',
      what: '根据近 48 小时的已用容量变化，估算每天的增量，并推算多久写满。',
      why: '提前安排清理或扩容，避免写满影响服务与 RAID 重建。',
      how: '至少累积约 10 分钟数据才开始估算；增量为负表示正在释放空间；估算仅作趋势参考。'
    },
    pool: {
      title: '存储空间与阵列',
      what: '每张卡片对应一个存储空间或系统盘，显示容量占用、阵列状态与重建进度、成员磁盘；专业模式另显示 inode 使用率。',
      why: '阵列级别不等于容错能力：只有 1 块硬盘的存储空间不具备冗余，已降级的阵列再发生 1 块硬盘故障，可能导致整个存储空间丢失。',
      how: '先查看状态与容错徽标，再查看重建进度及成员磁盘的温度和状态。容量达到 85% 需留意、95% 会告警（默认阈值，可在设置中调整）。概览的存储容量与存储页容量卡口径一致，均按数据存储空间合计、不含系统盘；系统盘在存储页单独列出，概览存储卡明细末行也会显示系统盘占用。数据存储空间较多时，概览明细列前 3 个、存储容量卡列前 4 个，其余合并为「另有 N 个存储空间」并计入合计；容量卡点击该行可展开全部，展开后的列表限高滚动。'
    },
    storage_mode: {
      title: '存储显示模式',
      what: '「专业」额外显示容量趋势、inode 使用率、RAID 风险速查，以及每块磁盘的繁忙度、健康列、通电时长、序列号、固件、链路速率与成员错误；「简约」隐藏上述专业项。读写速度、应用磁盘读写与存储拓扑在两种模式下均显示。',
      why: '日常巡检可使用简约；排查故障或评估磁盘健康时切换到专业。',
      how: '只影响当前浏览器的存储页与磁盘详情显示，不改变采集与告警；与 设置 → 通用 →「存储页显示」保持同步。'
    },
    storage_topo: {
      title: '存储拓扑',
      what: '以「本机存储 → 存储空间 → 阵列 → 成员磁盘」层级绘制拓扑图，展示各存储空间与系统盘、阵列状态及成员磁盘。',
      why: '用于快速确认某个存储空间由哪些硬盘组成、系统盘位于哪块硬盘，以及阵列成员状态。',
      how: '悬停可查看数据通路、读写速率、繁忙度与节点详情，点击存储空间会跳到下方对应详情卡，点击磁盘打开磁盘抽屉；多块磁盘收纳在磁盘仓分区中并按可用宽度自动换行。磁盘节点右上角显示温度，底部一行显示实时读写（空闲显示「空闲」，休眠或未读取显示「读写 —」）。系统盘为直通，标注「系统盘 · 不入阵列」。只读挂载、阵列一致性差异与成员读取错误会在对应节点标注；阵列同步或校验时显示进度并加快流动。成员编号是阵列内部编号，不代表机箱背板的物理槽位。'
    },
    container_totals: {
      title: '容器合计资源',
      what: '容器合计 CPU 为所有运行中容器在采样周期内的 CPU 使用率之和；合计内存为运行中容器的内存占用之和。',
      why: '用于判断容器的整体资源开销；「仅容器」表示不包含系统服务与宿主机其他进程。',
      how: 'CPU 按单核 100% 口径计，N 核机器的上限为 N × 100%。单个容器的占用可在容器列表中查看。'
    },
    raid_ft: {
      title: '级别与实际容错',
      what: 'RAID 级别只是布局名称；实际容错是当前还能承受的整盘故障数量。只有 1 块硬盘的存储空间按「单盘」呈现，不显示级别。',
      why: '单盘存储空间或已降级的阵列容错为 0，再损坏一块硬盘可能导致整个存储空间丢失。',
      how: '需结合级别与「可容忍 N 块盘故障」判断；剩余容错为 0 时应先备份。界面中的「阵列槽位」仅指阵列内部的成员编号，硬盘背板的物理槽位请在飞牛存储管理中查看。'
    },
    throughput: {
      title: '读写速度',
      what: '上方「磁盘读写」卡片是全部磁盘在采样周期内读写速度的总和；下方物理磁盘表列出每块盘当前的读取与写入速度。',
      why: '判断存储当前是否繁忙、是否存在异常的大量读写。',
      how: '查看当前值、峰值与趋势；繁忙度为专业模式列，可结合应用磁盘读写与磁盘状态排查。'
    },
    app_io: {
      title: '应用磁盘读写',
      what: '列出运行中容器应用当前的磁盘读写速度与自容器启动以来的累计写入量；末行「系统与其它进程（估算）」为全部物理磁盘读写减去容器合计的差额。',
      why: '用于识别写入量较大的容器应用；非容器进程的读写无法归属到具体服务，仅能给出合计估算。',
      how: '按读写速度之和从高到低排序，最多显示 6 个；其余容器可在容器与服务页查看。首次采样前几秒速度显示「—」；容器引擎未提供统计时会显示说明。差额含系统服务、平台进程与未统计进程，可能与「磁盘读写」总量略有出入。'
    },
    busy: {
      title: '繁忙度',
      what: '采样周期内，磁盘有读写请求的时间占比。',
      why: '接近 100% 表示磁盘几乎一直在处理请求，可能成为瓶颈。',
      how: '日常波动属正常；持续接近 100% 且响应变慢时需关注。'
    },
    today_io: {
      title: '今日读写量',
      what: '从本地时间零点起，累计读写的数据量。',
      why: '看一天的写入规模，配合「磁盘写入量」告警判断是否有异常刷盘。',
      how: '需 Maibo 持续运行才能累积；刚安装或刚过零点时数值偏小属正常。'
    },
    disk_temp: {
      title: '硬盘温度',
      what: '来自系统温度传感器的硬盘温度，不是 SMART 温度。休眠或状态未知的机械硬盘默认跳过读取，显示「已休眠」或「休眠中」，不计入最高温度与硬盘温度告警。',
      why: '高温会加速老化；机械硬盘、SATA 固态与 NVMe 的安全范围不同。',
      how: '默认留意阈值：机械硬盘 45°C、SATA 固态 60°C、NVMe 70°C；告警阈值分别为 55°C、70°C、80°C。达到留意阈值及以上的读数在概览、存储、传感与详情中标红；达到阈值并持续默认 5 分钟后触发（可在 设置 → 告警规则 中调整）。'
    },
    smart_health: {
      title: 'SMART 健康',
      what: '硬盘通过 SMART 自检报告的整体健康状态。',
      why: '显示「异常」表示自检未通过或已上报严重故障，需要立即备份并准备更换。',
      how: '显示「良好」表示通过；显示「异常」需立即检查；无法读取时显示「—」及原因，通常为缺少系统权限。默认跳过休眠或状态未知的机械硬盘，显示「已休眠」或「休眠中」；开启「允许唤醒休眠硬盘」后才会读取并可能唤醒。'
    },
    power_on: {
      title: '通电时长',
      what: '硬盘累计通电的小时数。',
      why: '结合购买时间与保修，判断硬盘使用时长与老化程度。',
      how: '数值只增不减；新盘数值异常偏高，或与使用时间明显不符时需留意。'
    },
    life: {
      title: '寿命剩余',
      what: 'NVMe 硬盘按已用寿命换算出的剩余寿命（100% − 已用百分比）。',
      why: 'SSD 和 NVMe 的闪存写入次数有限，寿命过低时应安排更换。',
      how: '100% 表示新盘；低于 10% 建议准备更换。SATA 硬盘通常无法读取该项，会显示「—」。'
    },
    reallocated: {
      title: '重映射扇区',
      what: '已经用备用区域替换掉的坏扇区数量。',
      why: '大于 0 说明盘面出现过坏道；持续增长是盘体老化的危险信号。',
      how: '0 为正常；大于 0 或持续增长时，应备份并考虑更换。'
    },
    pending: {
      title: '待映射扇区',
      what: '等待被重新映射的扇区数量。',
      why: '往往是坏道的早期信号，读取这些扇区时可能出错。',
      how: '0 为正常；大于 0 时建议立即备份，并观察是否继续增加。'
    },
    offline_unc: {
      title: '离线不可修正',
      what: '离线扫描也无法修正的扇区数量。',
      why: '表示盘面已出现确认无法修复的坏道。',
      how: '0 为正常；大于 0 表示已有不可修复的坏块，应优先备份并更换硬盘。'
    },
    reported_unc: {
      title: '报告不可修正',
      what: '硬盘报告的不可修正错误次数。',
      why: '用来辅助判断盘体的读写错误和完整性风险。',
      how: '0 为正常；大于 0 时需结合「待映射扇区」与「离线不可修正」判断，并尽快备份。'
    },
    crc: {
      title: 'CRC 错误',
      what: 'SATA 接口传输数据时的校验错误次数。',
      why: '多数是数据线、背板或供电接触不良引起的，不代表盘面有坏道。',
      how: '偶尔增加时先检查线缆与接口；若同时出现重映射或待映射扇区，再排查盘体。'
    },
    media_errors: {
      title: '介质错误',
      what: 'NVMe 硬盘报告的数据完整性错误次数。',
      why: '相当于 NVMe 的坏块或不可恢复的读写错误信号。',
      how: '0 为正常；大于 0 时应备份并检查硬盘健康。'
    },
    critical_warning: {
      title: '严重警告',
      what: 'NVMe 硬盘的严重警告标记，以位标记记录多项严重状态；非 0 表示至少有一项成立。',
      why: '可能涉及温度、可靠性、写保护模式或备用电源等严重状态。',
      how: '0 为正常；非 0 时优先备份，并查看硬盘健康的详细信息。'
    },
    available_spare: {
      title: '可用备用块',
      what: 'NVMe 硬盘剩余的备用闪存块比例。',
      why: '备用块耗尽后写入会失败，是闪存寿命的重要指标。',
      how: '通常接近 100%；持续下降或低于 10% 时需准备更换。'
    },
    host_rw: {
      title: '主机读写量',
      what: 'NVMe 硬盘累计的主机读取量和写入量。',
      why: '用于判断写放大和磨损速度，可结合寿命剩余评估磨损程度。',
      how: '数值随使用增长；写入量远大于实际新增数据时，需关注写放大。'
    },
    unsafe_shutdowns: {
      title: '不安全断电',
      what: 'NVMe 硬盘记录的非正常断电次数。',
      why: '过高说明供电不稳或没有 UPS，可能导致数据损坏。',
      how: '偶发一次影响有限；持续增长时检查电源与 UPS。'
    },
    power_cycles: {
      title: '通电次数',
      what: 'NVMe 硬盘记录的上电次数。',
      why: '辅助判断设备的使用频率和开关机习惯。',
      how: '与通电时长结合查看即可，无绝对阈值。'
    },
    link: {
      title: '链路速率',
      what: '硬盘和主机之间协商的接口速率（SATA 或 PCIe 链路）。',
      why: '无法达到标称速率或速率骤降，常见原因为线缆、接口或背板接触不良。',
      how: '与硬盘标称接口速率对比；明显偏低时检查线缆与插槽。'
    },
    member_errors: {
      title: '成员错误',
      what: 'RAID 阵列记录的这块成员盘的读写错误数。',
      why: '非 0 或持续增长，可能表示硬盘或链路故障；继续增长会影响阵列稳定性。',
      how: '0 为正常；大于 0 时应先备份，再结合 SMART 与线缆检查。'
    },
    sync: {
      title: '阵列同步 / 重建',
      what: 'RAID 正在进行的同步、重建、迁移或一致性检查的进度、速度与预计剩余时间。',
      why: '重建期间阵列容错下降，是风险最高的时段。',
      how: '关注进度是否推进、速度是否过低、预计剩余时间是否变长；差异数非 0 提示一致性风险。'
    },
    inode: {
      title: 'inode 使用率',
      what: '文件系统用来记录文件位置和属性的索引节点（inode）已被占用的比例。',
      why: '小文件数量过多时，即使容量未满，inode 耗尽后也无法新建文件。',
      how: '接近 100% 时清理小文件；部分文件系统无此项数据，无法读取时显示「—」。'
    },
    fan_rpm: {
      title: '风扇转速',
      what: '系统风扇传感器的转速，单位为 RPM（转/分钟）。',
      why: '判断散热是否正常、风扇是否停转；温度偏高时可结合转速检查风道。',
      how: '风扇转速由飞牛 fnOS 平台内部管理，未向应用提供读数，因此通常显示「—」；平台提供读数时会显示 RPM。'
    },
    mem_types: {
      title: '内存构成',
      what: '把系统内存归为应用、缓存、共享、内核 Slab 和空闲五类，五项合计等于总内存。',
      why: '各类别可回收性不同：缓存在内存紧张时可释放，共享内存与内核 Slab 不可随意回收。',
      how: '悬停或点击构成条与图例可查看每一类说明。应用 = 已用 − 共享 − 不可回收 Slab；缓存 = 缓冲区 + 系统缓存 + 可回收 Slab，且不超过可用内存；空闲 = 可用内存 − 可回收缓存。'
    },
    mem_type_app: {
      title: '内存构成 · 应用',
      what: '已用内存扣除共享内存和不可回收的内核 Slab 后剩下的部分，主要是进程和页表占用。',
      why: '最直接反映容器和进程的内存需求；持续上升可能是内存泄漏或新增了负载。',
      how: '应用 = 已用 − 共享 − 不可回收 Slab，结果不低于 0。'
    },
    mem_type_cache: {
      title: '内存构成 · 缓存',
      what: '缓冲区、系统缓存与可回收 Slab 的合计，最多不超过可用内存。',
      why: '内存紧张时缓存会被系统回收，占用高不等于内存不足。',
      how: '可用内存充足时缓存偏高属正常；是否紧张以内存压力为准。'
    },
    mem_type_shared: {
      title: '内存构成 · 共享',
      what: '共享内存、tmpfs 和匿名共享映射占用的内存。',
      why: '这部分不能像页缓存一样随时丢弃，持续增长会挤压可用内存。',
      how: '结合容器和 tmpfs 的占用情况排查。'
    },
    mem_type_slab: {
      title: '内存构成 · 内核 Slab',
      what: '内核对象和内核缓存占用的、不可回收的那部分 Slab 内存。',
      why: '内核模块或异常负载可能让它持续增长。',
      how: '可回收的 Slab 已经算在缓存里。'
    },
    mem_type_idle: {
      title: '内存构成 · 空闲',
      what: '可用内存扣除可回收缓存后剩余的部分，约等于无需回收缓存即可直接分配的内存。',
      why: '比单纯看系统空闲内存更准确，代表现在就能直接使用的内存。',
      how: '空闲 = 可用内存 − 可回收缓存，结果不低于 0。'
    }
  };
  // ---------- 轻量 DOM 写入守卫（轮询只写真的变了的节点） ----------

  function setTextEl(el, text) {
    if (!el) return false;
    var s = text == null ? '' : String(text);
    if (el.textContent === s) return false;
    el.textContent = s;
    return true;
  }
  function setAttrIf(el, name, val) {
    if (!el) return false;
    var v = val == null ? '' : String(val);
    if (el.getAttribute(name) === v) return false;
    el.setAttribute(name, v);
    return true;
  }
  function setClassIf(el, cls, on) {
    if (!el) return false;
    on = !!on;
    if (el.classList.contains(cls) === on) return false;
    el.classList.toggle(cls, on);
    return true;
  }
  function setHidden(el, hidden) {
    if (!el || el.hidden === !!hidden) return false;
    el.hidden = !!hidden;
    return true;
  }
  function setStyleIf(el, prop, val) {
    if (!el) return false;
    var cache = el._styleCache || (el._styleCache = {});
    if (cache[prop] === val) return false;
    cache[prop] = val;
    if (prop.charAt(0) === '-' && prop.charAt(1) === '-') el.style.setProperty(prop, val);
    else el.style[prop] = val;
    return true;
  }
  function setHTMLCachedEl(el, html) {
    if (!el || el._html === html) return false;
    el.innerHTML = html;
    el._html = html;
    return true;
  }

  // ---------- API ----------

  var API_BASE = (function () {
    var b = document.querySelector('base');
    return b && b.href ? b.href : location.href;
  })();

  function apiUrl(path) {
    try { return new URL(path, API_BASE).href; } catch (e) { return path; }
  }

  function api(path, opts) {
    opts = opts || {};
    var headers = opts.headers || {};
    headers['Accept'] = 'application/json';
    opts.headers = headers;
    opts.cache = 'no-store';
    if (opts.credentials === undefined) opts.credentials = 'same-origin';
    var timeoutMs = opts.timeout != null ? Number(opts.timeout) : 12000;
    var ctrl = null;
    var timer = 0;
    if (timeoutMs > 0 && typeof AbortController !== 'undefined') {
      ctrl = new AbortController();
      if (!opts.signal) opts.signal = ctrl.signal;
      timer = setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, timeoutMs);
    }
    function clearTimer() {
      if (timer) { clearTimeout(timer); timer = 0; }
    }
    function normApiError(err) {
      if (err && (err.name === 'AbortError' || err.code === 20)) {
        return new Error('请求超时，请检查与服务的连接');
      }
      return err;
    }
    return fetch(apiUrl(path), opts).then(function (res) {
      return res.text().then(function (text) {
        clearTimer();
        var data = null;
        try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
        if (!res.ok) {
          var msg = (data && data.error) ? data.error : ('请求失败（' + res.status + '）');
          var err = new Error(msg);
          err.status = res.status;
          err.data = data;
          throw err;
        }
        if (data === null) throw new Error('服务返回了无法解析的数据');
        return data;
      }, function (err) {
        clearTimer();
        throw normApiError(err);
      });
    }, function (err) {
      clearTimer();
      throw normApiError(err);
    });
  }

  // ---------- 主题 / 提示 / 分段控件 ----------

  var root = document.documentElement;
  var params = new URLSearchParams(location.search);
  var themeBtn = byId('themeBtn');
  var THEME_CACHE_KEY = 'maibo-theme';
  var THEME_SYNC_KEY = 'maibo-theme-synced';
  var themeSaveSeq = 0;
  var themeConfirmed = 'light';
  var themeSynced = false;
  var hadStoredTheme = false;
  var themeUrlOverride = false;

  function isThemeValue(v) {
    return v === 'light' || v === 'dark';
  }

  function currentTheme() {
    return root.dataset.theme === 'dark' ? 'dark' : 'light';
  }

  function markThemeSynced() {
    if (themeSynced) return;
    themeSynced = true;
    try { localStorage.setItem(THEME_SYNC_KEY, '1'); } catch (e) {}
  }

  function rememberThemeCache(theme) {
    try { localStorage.setItem(THEME_CACHE_KEY, theme); } catch (e) {}
  }

  function syncThemeControls() {
    var seg = byId('setTheme');
    if (!seg) return;
    var cur = currentTheme();
    $$('.rseg-btn', seg).forEach(function (b) {
      var on = (b.dataset.themeOpt || 'light') === cur;
      if (b.classList.contains('on') !== on) b.classList.toggle('on', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
  }

  function setTheme(theme, persist) {
    root.dataset.theme = theme === 'dark' ? 'dark' : 'light';
    var metaTheme = byId('themeColor');
    if (metaTheme) metaTheme.setAttribute('content', root.dataset.theme === 'dark' ? '#07080B' : '#EFEFF4');
    var label = root.dataset.theme === 'dark' ? '切换到浅色模式' : '切换到深色模式';
    if (themeBtn) {
      themeBtn.setAttribute('aria-label', label);
      themeBtn.setAttribute('data-tip', label);
    }
    if (persist !== false) {
      try { localStorage.setItem('maibo-theme', root.dataset.theme); } catch (e) {}
      try {
        var u = new URL(location.href);
        u.searchParams.set('theme', root.dataset.theme);
        history.replaceState(history.state, '', u.pathname + u.search + u.hash);
      } catch (e) {}
    }
    syncThemeControls();
  }

  function putThemeSetting(theme, opts) {
    opts = opts || {};
    var next = isThemeValue(theme) ? theme : 'light';
    if (!opts.force && next === currentTheme() && !themeUrlOverride) {
      syncThemeControls();
      return Promise.resolve(next);
    }
    var seq = ++themeSaveSeq;
    setTheme(next, true);
    themeUrlOverride = false;
    if (state) {
      if (state.settings) state.settings.theme = next;
      state.themeGuardUntil = Date.now() + 6000;
    }
    var req = api('api/settings/theme', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ theme: next })
    }).then(function (res) {
      var saved = isThemeValue(res && res.theme) ? res.theme : next;
      if (seq !== themeSaveSeq) return saved;
      themeConfirmed = saved;
      if (state) {
        if (state.settings) state.settings.theme = saved;
        state.themeGuardUntil = Date.now() + 6000;
      }
      if (saved !== currentTheme()) setTheme(saved, true);
      if (opts.flash) {
        showFlash(saved === 'dark' ? '已切换到深色模式' : '已切换到浅色模式');
      }
      return saved;
    }, function (err) {
      if (seq !== themeSaveSeq) return currentTheme();
      setTheme(themeConfirmed, true);
      if (state) {
        if (state.settings) state.settings.theme = themeConfirmed;
        state.themeGuardUntil = Date.now() + 6000;
      }
      throw err;
    });
    return req;
  }

  function adoptServerTheme(theme, opts) {
    opts = opts || {};
    if (!isThemeValue(theme)) return false;
    if (!opts.force && Date.now() < (state.themeGuardUntil || 0)) return false;
    var next = theme;
    if (themeUrlOverride) {
      if (next === currentTheme()) {
        themeUrlOverride = false;
        markThemeSynced();
        rememberThemeCache(next);
        syncThemeControls();
      } else if (!opts.force) {
        return false;
      } else {
        themeUrlOverride = false;
      }
    }
    if (!themeSynced && !opts.force && hadStoredTheme
        && currentTheme() === 'dark' && next === 'light') {
      // 旧版只把主题存在浏览器里：首次同步时若本地明确是深色，迁入应用设置
      putThemeSetting('dark', { force: true }).then(function () {
        markThemeSynced();
      }, function () {
        // 迁移失败保持本地深色，保护窗口结束后下次同步再试
      });
      return true;
    }
    themeConfirmed = next;
    if (state.settings) state.settings.theme = next;
    if (!themeSynced) markThemeSynced();
    if (next === currentTheme()) {
      rememberThemeCache(next);
      syncThemeControls();
      return false;
    }
    setTheme(next, true);
    return true;
  }

  function syncThemeFromStorage(theme) {
    if (!isThemeValue(theme)) return;
    themeConfirmed = theme;
    themeUrlOverride = false;
    if (state) {
      if (state.settings) state.settings.theme = theme;
      state.themeGuardUntil = Date.now() + 6000;
    }
    setTheme(theme, true);
  }

  (function initTheme() {
    var saved = null;
    try { saved = localStorage.getItem(THEME_CACHE_KEY); } catch (e) {}
    hadStoredTheme = isThemeValue(saved);
    try { themeSynced = localStorage.getItem(THEME_SYNC_KEY) === '1'; } catch (e) {}
    var urlTheme = params.get('theme');
    if (isThemeValue(urlTheme)) {
      // 应用切换会把 ?theme= 写进 URL；与首屏缓存一致时视为应用写入，不作为显式预览阻止服务端同步
      if (!(isThemeValue(saved) && saved === urlTheme)) themeUrlOverride = true;
      setTheme(urlTheme, false);
    } else {
      setTheme(saved === 'dark' ? 'dark' : 'light', false);
    }
    themeConfirmed = currentTheme();
    if (themeBtn) {
      themeBtn.addEventListener('click', function () {
        var next = root.dataset.theme === 'dark' ? 'light' : 'dark';
        putThemeSetting(next, { flash: true }).catch(function (err) {
          showFlash((err && err.message) || '保存失败');
        });
      });
    }
  })();

  function showFlash(msg) {
    var el = byId('flash');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    if (flashTimer) clearTimeout(flashTimer);
    flashTimer = setTimeout(function () { el.classList.remove('show'); }, 2300);
  }

  // ---------- 复制 / 下载 / 就地对勾 / 撤销条 ----------

  function legacyCopyText(text) {
    return new Promise(function (resolve, reject) {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      ta.style.top = '0';
      document.body.appendChild(ta);
      var ok = false;
      try { ta.select(); ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      if (ok) resolve(); else reject(new Error('复制失败，请手动选择文本复制'));
    });
  }
  // 复制文本：优先 navigator.clipboard，宿主 iframe 拒绝时回退到 execCommand
  function copyText(text) {
    var s = String(text == null ? '' : text);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(s).catch(function () { return legacyCopyText(s); });
    }
    return Promise.resolve().then(function () { return legacyCopyText(s); });
  }

  function downloadBlob(blob, filename) {
    if (!blob) return;
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename || 'maibo';
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    try { a.click(); } catch (e) { /* 宿主 iframe 拦截下载时由调用方提示 */ }
    setTimeout(function () {
      if (a.parentNode) a.parentNode.removeChild(a);
      try { URL.revokeObjectURL(url); } catch (e) {}
    }, 1500);
  }

  // CSV 下载：统一处理错误文案、X-Maibo-Rows / X-Maibo-Truncated 与文件名
  function fetchCsv(url) {
    return fetch(apiUrl(url), {
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Accept': 'text/csv' }
    }).then(function (res) {
      if (!res.ok) {
        return res.text().then(function (text) {
          var data = null;
          try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
          var err = new Error((data && data.error) ? data.error : ('导出失败（' + res.status + '）'));
          err.status = res.status;
          throw err;
        });
      }
      var rows = Number(res.headers.get('X-Maibo-Rows') || 0);
      var truncated = res.headers.get('X-Maibo-Truncated') === '1';
      var cd = res.headers.get('Content-Disposition') || '';
      var m = /filename="?([^";]+)"?/i.exec(cd);
      var filename = 'maibo-export.csv';
      if (m && m[1]) {
        try { filename = decodeURIComponent(m[1]); } catch (decodeErr) { filename = m[1]; }
      }
      return res.blob().then(function (blob) {
        return { blob: blob, rows: rows, truncated: truncated, filename: filename };
      });
    });
  }

  // 就地换对勾 2 秒：复制 / 保存 / 导出 / 发送测试成功后的统一反馈（不弹整屏提示）
  function doneMark(btn, text, ms) {
    if (!btn) return;
    if (!btn._doneOrig) btn._doneOrig = btn.innerHTML;
    if (btn._doneTimer) clearTimeout(btn._doneTimer);
    btn.classList.add('is-done');
    btn.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#i-check"/></svg>' + esc(text || '已完成');
    btn._doneTimer = setTimeout(function () {
      btn.classList.remove('is-done');
      if (btn._doneOrig) btn.innerHTML = btn._doneOrig;
      btn._doneOrig = '';
      btn._doneTimer = 0;
    }, ms || 2000);
  }

  function showUndo(msg, fn, ms) {
    var bar = byId('undoBar');
    var txt = byId('undoText');
    if (!bar) { if (fn) fn(); return; }
    if (txt) txt.textContent = msg || '已完成';
    undoAction = fn || null;
    bar.hidden = false;
    if (undoTimer) clearTimeout(undoTimer);
    requestAnimationFrame(function () { bar.classList.add('on'); });
    undoTimer = setTimeout(hideUndo, ms || 5000);
  }
  function hideUndo() {
    if (undoTimer) { clearTimeout(undoTimer); undoTimer = 0; }
    undoAction = null;
    var bar = byId('undoBar');
    if (!bar) return;
    bar.classList.remove('on');
    setTimeout(function () { if (!undoAction && bar) bar.hidden = true; }, 280);
  }
  function runUndo() {
    var fn = undoAction;
    hideUndo();
    if (fn) fn();
  }

  function readLastView() {
    try {
      var v = Number(localStorage.getItem(VIEW_KEY));
      return isFinite(v) && v > 0 ? v : 0;
    } catch (e) { return 0; }
  }
  function markAnswerViewed(ms) {
    try { localStorage.setItem(VIEW_KEY, String(ms || Date.now())); } catch (e) {}
  }
  function noteOverviewViewed() {
    state.ovLastView = readLastView();
    markAnswerViewed(Date.now());
  }

  // 当前本机摘要（供复制 / 分享 / Issue 附带）：不含主机名、IP 与序列号
  function buildSummaryText() {
    var snap = state.snapshot;
    if (!snap) return '脉搏 Maibo 本机摘要\n（正在读取本机数据…）';
    var host = snap.host || {};
    var cpu = snap.cpu || {};
    var mem = snap.memory || {};
    var st = snap.storage || {};
    var net = snap.network || {};
    var boxes = snap.containers || {};
    var svc = snap.services || {};
    var j = snap.judgment || null;
    var now = snap.ts || Math.floor(Date.now() / 1000);
    var lines = [];
    lines.push('脉搏 Maibo 本机摘要');
    lines.push('版本：' + (snap.version || '—'));
    lines.push('系统：' + osDisplayName(host) + (host.kernel ? ' · 内核 ' + String(host.kernel).slice(0, 60) : ''));
    lines.push('数据时间：' + fmtDateTime(now));
    if (j) {
      lines.push('总体结论：' + (j.label || '') + (j.statement ? ' · ' + j.statement : ''));
      lines.push('需要处理：' + (j.pending_count || 0) + ' 项 · 需留意：' + (j.watch_count || 0) + ' 项');
    }
    lines.push('CPU：' + fmtPct1(cpu.pct) + '（' + (host.cores || '—') + ' 核）');
    if (mem.total) {
      lines.push('内存：已用 ' + fmtBytes(mem.used) + ' / ' + fmtBytes(mem.total) + '（' + fmtPct0(mem.pct) + '），可用 ' + fmtBytes(mem.available));
    }
    var vols = (st.volumes || []).filter(function (v) { return v.kind !== 'system'; });
    var arrs = st.arrays || [];
    var deg = arrs.filter(function (a) { return a.degraded; }).length;
    lines.push('存储：' + vols.length + ' 个存储空间' +
      (st.pct != null ? ' · 已用 ' + fmtPct1(st.pct) : '') +
      ' · 阵列降级 ' + deg + ' 个' +
      (vols.some(function (v) { return v.readonly; }) ? ' · 有只读挂载' : ''));
    lines.push('网络：' + (net.online_count || 0) + ' 个接口在线 · 下载 ' + fmtRate(net.rx_mbps) + ' · 上传 ' + fmtRate(net.tx_mbps));
    if (boxes.available) {
      lines.push('容器：运行 ' + (boxes.running || 0) + ' / 共 ' + (boxes.total || (boxes.items || []).length) + ' 个');
    } else if (boxes.disabled) {
      lines.push('容器：已在设置中关闭读取');
    }
    if (svc.available) {
      lines.push('系统服务：' + (svc.count || 0) + ' 个' +
        (svc.failed_count ? ' · 失败 ' + svc.failed_count + ' 个' : ''));
    }
    if (j && (j.blind_spots || []).length) {
      lines.push('暂无法读取：' + j.blind_spots.map(function (b) { return b.label || b.key; }).join('、'));
    }
    lines.push('（摘要不含主机名、IP 与序列号）');
    return lines.join('\n');
  }

  function copySummaryWith(btn) {
    copyText(buildSummaryText()).then(function () {
      if (btn) doneMark(btn, '已复制摘要');
      else showFlash('已复制本机摘要（不含主机名、IP 与序列号）');
    }).catch(function (err) {
      showFlash((err && err.message) || '复制失败');
    });
  }

  // ---------- 截图与分享（状态图 Canvas 自绘 + 页面截图 DOM→foreignObject→canvas） ----------

  var SHARE_FONT = '"Noto Sans SC", "Nunito", system-ui, sans-serif';
  var shareFontsPromise = null;

  function ensureShareFonts(cb) {
    if (!document.fonts || !document.fonts.load) { cb(); return; }
    if (!shareFontsPromise) {
      shareFontsPromise = Promise.all([
        document.fonts.load('600 26px "Nunito"', '0'),
        document.fonts.load('600 26px "Noto Sans SC"', '脉搏')
      ]);
    }
    shareFontsPromise.then(function () { cb(); }, function () { cb(); });
  }

  function statusPalette() {
    var dark = root.dataset.theme === 'dark';
    if (dark) {
      return {
        bg: '#16171B', ink: '#F2F3F5', ink2: 'rgba(235,235,245,.82)', ink3: 'rgba(235,235,245,.62)',
        hair: 'rgba(235,235,245,.14)', track: 'rgba(235,235,245,.10)',
        ok: '#30D158', warn: '#FFD60A', red: '#FF453A',
        okInk: '#30D158', warnInk: '#FFD60A', redInk: '#FF453A',
        cpu: '#0A84FF', mem: '#BF5AF2', disk: '#FF9F0A', net: '#30D158', temp: '#40C8E0'
      };
    }
    return {
      bg: '#FFFFFF', ink: '#1C1C1E', ink2: 'rgba(60,60,67,.82)', ink3: 'rgba(60,60,67,.62)',
      hair: 'rgba(60,60,67,.12)', track: 'rgba(60,60,67,.08)',
      ok: '#34C759', warn: '#FF9500', red: '#FF3B30',
      okInk: '#197A32', warnInk: '#A04D00', redInk: '#D70015',
      cpu: '#007AFF', mem: '#AF52DE', disk: '#FF9500', net: '#34C759', temp: '#30B0C7'
    };
  }

  function wrapCanvasText(c, text, maxWidth, maxLines) {
    var s = String(text == null ? '' : text);
    var lines = [], cur = '';
    var truncated = false;
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (ch === '\n') {
        lines.push(cur); cur = '';
        if (maxLines && lines.length >= maxLines) { truncated = true; break; }
        continue;
      }
      var test = cur + ch;
      if (cur && c.measureText(test).width > maxWidth) {
        lines.push(cur);
        cur = ch;
        if (maxLines && lines.length >= maxLines) { truncated = true; break; }
      } else {
        cur = test;
      }
    }
    if (!truncated && cur) lines.push(cur);
    if (!lines.length) lines.push('');
    if (truncated && lines.length) {
      var last = lines[lines.length - 1];
      while (last.length > 1 && c.measureText(last + '…').width > maxWidth) last = last.slice(0, -1);
      lines[lines.length - 1] = last + '…';
    }
    return lines;
  }

  function statusCardMetrics(ctx) {
    var cpu = ctx.cpu, mem = ctx.mem, st = ctx.storage, net = ctx.net, se = ctx.sensors;
    var boxes = ctx.boxes, svc = ctx.services;
    var ovPool = storagePoolUsage(st);
    var cpuTemp = se.cpu_package != null ? se.cpu_package : se.cpu_max;
    var diskMax = se.disk_max;
    (st.disks || []).forEach(function (d) {
      if (d.temp_c != null && !isNaN(d.temp_c) && (diskMax == null || Number(d.temp_c) > Number(diskMax))) {
        diskMax = d.temp_c;
      }
    });
    var mon = ctx.totals && ctx.totals.observed_runtime_seconds;
    return [
      { k: 'CPU', v: fmtPct0(cpu.pct), s: (ctx.host.cores || '—') + ' 核' },
      { k: '内存', v: fmtPct0(mem.pct), s: mem.total ? '可用 ' + fmtBytes(mem.available) : '—' },
      { k: '存储', v: fmtPct1(ovPool.has ? ovPool.pct : st.pct),
        s: ovPool.has ? (fmtBytes(ovPool.used) + ' / ' + fmtBytes(ovPool.total)) : '—' },
      { k: '网络', v: '↓ ' + fmtRateNum(net.rx_mbps), s: '↑ ' + fmtRate(net.tx_mbps) },
      { k: 'CPU 温度', v: fmtTemp(cpuTemp), s: '硬盘最高 ' + fmtTemp(diskMax) },
      { k: '容器', v: boxes.available ? ((boxes.running || 0) + ' / ' + (boxes.total || 0)) : '—',
        s: boxes.available ? '运行 / 全部' : (boxes.disabled ? '采集已关闭' : '不可用') },
      { k: '系统服务', v: svc.available ? String(svc.count || 0) : '—',
        s: svc.available ? (svc.failed_count ? svc.failed_count + ' 个失败' : '无失败单元') : '不可用' },
      { k: '本次开机', v: fmtUptimeShort(ctx.host.uptime),
        s: mon != null ? ('已监测 ' + fmtUptimeShort(mon)) : '—' }
    ];
  }

  function drawCardSpark(c, x, y, w, h, series, maxV, p) {
    c.strokeStyle = p.hair;
    c.lineWidth = 1;
    c.beginPath();
    c.moveTo(x, y + h + 0.5);
    c.lineTo(x + w, y + h + 0.5);
    c.stroke();
    if (!maxV || !series || !series.length) return false;
    var any = false;
    series.forEach(function (sr) {
      var vals = sr.vals || [];
      var n = vals.length;
      if (!n) return;
      c.strokeStyle = sr.color;
      c.lineWidth = 1.7;
      c.lineJoin = 'round';
      c.lineCap = 'round';
      c.beginPath();
      var started = false;
      for (var i = 0; i < n; i++) {
        var v = vals[i];
        if (v == null || isNaN(v)) { started = false; continue; }
        var px = x + (n === 1 ? 0 : (i / (n - 1)) * w);
        var py = y + h - clamp(Number(v) / maxV, 0, 1) * h;
        if (!started) { c.moveTo(px, py); started = true; }
        else c.lineTo(px, py);
        any = true;
      }
      c.stroke();
    });
    return any;
  }

  function drawStatusCard(canvas) {
    if (!canvas || !state.snapshot) return;
    var ctx = snapCtx(state.snapshot);
    var j = ctx.judgment || { level: 'ok', label: '已采集', statement: '' };
    var p = statusPalette();
    var W = 720, H = 420, pad = 30;
    var c = canvas.getContext('2d');
    canvas.width = W;
    canvas.height = H;
    c.clearRect(0, 0, W, H);
    c.fillStyle = p.bg;
    c.fillRect(0, 0, W, H);
    c.textBaseline = 'alphabetic';
    // 头部
    c.textAlign = 'left';
    c.fillStyle = p.ink3;
    c.font = '700 11.5px ' + SHARE_FONT;
    c.fillText('脉搏 Maibo · 系统状态', pad, 38);
    var now = ctx.snap.ts || Math.floor(Date.now() / 1000);
    var dd = new Date(now * 1000);
    var stamp = dd.getFullYear() + '年' + (dd.getMonth() + 1) + '月' + dd.getDate() + '日 ' +
      pad2(dd.getHours()) + ':' + pad2(dd.getMinutes());
    c.textAlign = 'right';
    c.fillText(stamp, W - pad, 38);
    c.textAlign = 'left';
    // 可选敏感信息行（默认隐藏）
    var hostLine = '';
    if (!state.shareHide) {
      var host = ctx.host || {};
      var bits = [];
      if (host.hostname) bits.push(host.hostname);
      if (host.cpu_model) bits.push(host.cpu_model);
      if (host.fnos_version) bits.push('fnOS ' + host.fnos_version);
      var pif = primaryIface((ctx.net || {}).interfaces);
      if (pif && (pif.ipv4 || pif.ipv6)) bits.push(pif.ipv4 || pif.ipv6);
      var sd = (ctx.storage.disks || []).filter(function (d) { return d.serial; })[0];
      if (sd) bits.push('序列号 ' + sd.serial);
      hostLine = bits.join(' · ');
    }
    if (hostLine) {
      c.fillStyle = p.ink2;
      c.font = '600 11.5px ' + SHARE_FONT;
      var hostLines = wrapCanvasText(c, hostLine, W - pad * 2, 1);
      c.fillText(hostLines[0] || '', pad, 58);
    }
    var mainY = hostLine ? 84 : 72;
    var level = j.level || 'ok';
    var lvColor = level === 'action' ? p.red : (level === 'notice' ? p.warn : p.ok);
    var lvInk = level === 'action' ? p.redInk : (level === 'notice' ? p.warnInk : p.okInk);
    c.fillStyle = lvColor;
    c.beginPath();
    c.arc(pad + 6, mainY - 8, 5.5, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = lvInk;
    c.font = '700 26px ' + SHARE_FONT;
    c.fillText(String(j.label || '—'), pad + 20, mainY);
    c.fillStyle = p.ink2;
    c.font = '500 13.5px ' + SHARE_FONT;
    var stmtLines = wrapCanvasText(c, j.statement || '', W - pad * 2, 2);
    stmtLines.forEach(function (ln, i) { c.fillText(ln, pad, mainY + 26 + i * 20); });
    // 分隔线
    var divY = mainY + 76;
    c.strokeStyle = p.hair;
    c.lineWidth = 1;
    c.beginPath();
    c.moveTo(pad, divY + 0.5);
    c.lineTo(W - pad, divY + 0.5);
    c.stroke();
    // 指标 4 × 2
    var metrics = statusCardMetrics(ctx);
    var colW = (W - pad * 2) / 4;
    var metricsY = divY + 22;
    metrics.forEach(function (m, idx) {
      var col = idx % 4, row = Math.floor(idx / 4);
      var mx = pad + col * colW;
      var my = metricsY + row * 60;
      c.fillStyle = p.ink3;
      c.font = '700 10.5px ' + SHARE_FONT;
      c.fillText(m.k, mx, my);
      c.fillStyle = p.ink;
      c.font = '700 18px ' + SHARE_FONT;
      c.fillText(String(m.v || '—').slice(0, 16), mx, my + 23);
      c.fillStyle = p.ink3;
      c.font = '500 10.5px ' + SHARE_FONT;
      c.fillText(String(m.s || '').slice(0, 22), mx, my + 39);
    });
    // 迷你趋势
    var sparkY = metricsY + 132;
    var gap = 18;
    var pw = (W - pad * 2 - gap) / 2;
    var cpuVals = histValues('cpu');
    var cpuMax = niceMax(Math.max(10, maxVals([cpuVals]) * 1.1));
    c.fillStyle = p.ink3;
    c.font = '700 10.5px ' + SHARE_FONT;
    c.fillText('CPU 使用率', pad, sparkY);
    if (!drawCardSpark(c, pad, sparkY + 8, pw, 56, [{ color: p.cpu, vals: cpuVals }], cpuMax, p)) {
      c.fillStyle = p.ink3;
      c.font = '500 11px ' + SHARE_FONT;
      c.fillText('历史数据积累中', pad, sparkY + 40);
    }
    var rxVals = histValues('netRx');
    var txVals = histValues('netTx');
    var netMax = niceMax(Math.max(0.5, maxVals([rxVals, txVals]) * 1.1));
    var rx2 = pad + pw + gap;
    c.fillStyle = p.ink3;
    c.font = '700 10.5px ' + SHARE_FONT;
    c.fillText('网络  ↓ 下载  ↑ 上传', rx2, sparkY);
    // 图例
    c.fillStyle = p.net;
    c.fillRect(rx2 + pw - 78, sparkY - 7, 8, 3);
    c.fillStyle = p.ink3;
    c.font = '500 10px ' + SHARE_FONT;
    c.fillText('↓', rx2 + pw - 68, sparkY);
    c.fillStyle = p.cpu;
    c.fillRect(rx2 + pw - 44, sparkY - 7, 8, 3);
    c.fillStyle = p.ink3;
    c.fillText('↑', rx2 + pw - 34, sparkY);
    if (!drawCardSpark(c, rx2, sparkY + 8, pw, 56,
      [{ color: p.net, vals: rxVals }, { color: p.cpu, vals: txVals }], netMax, p)) {
      c.fillStyle = p.ink3;
      c.font = '500 11px ' + SHARE_FONT;
      c.fillText('历史数据积累中', rx2, sparkY + 40);
    }
    // 页脚
    c.fillStyle = p.ink3;
    c.font = '500 10.5px ' + SHARE_FONT;
    c.textAlign = 'left';
    c.fillText('由 脉搏 Maibo 在本机生成 · 数据截至 ' + clockLabel(now), pad, H - 16);
    c.textAlign = 'right';
    c.fillText('maibo · 系统监控', W - pad, H - 16);
    c.textAlign = 'left';
  }

  function shareFileStamp() {
    var d = new Date();
    return d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '-' +
      pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
  }

  function shareFileName(kind) {
    return 'maibo-' + (kind === 'page' ? 'page' : 'status') + '-' + shareFileStamp() + '.png';
  }

  function clearShareCanvas() {
    var cv = byId('shareCanvas');
    if (!cv) return;
    cv.width = 720;
    cv.height = 420;
    var c = cv.getContext('2d');
    if (!c) return;
    c.clearRect(0, 0, 720, 420);
    c.fillStyle = statusPalette().bg;
    c.fillRect(0, 0, 720, 420);
  }

  function waitPageReady(timeoutMs) {
    return new Promise(function (resolve) {
      var t0 = Date.now();
      (function tick() {
        var sec = byId('page-' + (state.currentPage || 'overview'));
        var meta = byId('pageMeta');
        var ok = !!(sec && !sec.hidden && meta && !/正在读取/.test(meta.textContent || '')) &&
          !state.offline && state.snapshot && !state.snapshot.loading;
        if (ok || Date.now() - t0 >= (timeoutMs || 6000)) { resolve(ok); return; }
        setTimeout(tick, 200);
      })();
    });
  }

  function fetchPageShotCss() {
    if (pageShotCss) return Promise.resolve(pageShotCss);
    return fetch(apiUrl('maibo.css'), { credentials: 'same-origin', cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('读取界面样式失败');
      return r.text();
    }).then(function (txt) { pageShotCss = txt; return txt; });
  }

  function fetchImgDataUrl(url) {
    return fetch(url, { credentials: 'same-origin' }).then(function (r) {
      if (!r.ok) throw new Error('读取图片失败');
      return r.blob();
    }).then(function (b) {
      return new Promise(function (resolve, reject) {
        var fr = new FileReader();
        fr.onload = function () { resolve(fr.result); };
        fr.onerror = function () { reject(new Error('读取图片失败')); };
        fr.readAsDataURL(b);
      });
    });
  }

  function utf8Base64(str) {
    var bin = '';
    if (typeof TextEncoder !== 'undefined') {
      var bytes = new TextEncoder().encode(str);
      var chunk = 0x8000;
      for (var i = 0; i < bytes.length; i += chunk) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
      }
    } else {
      bin = unescape(encodeURIComponent(str));
    }
    return btoa(bin);
  }

  // 页面截图：克隆文档 → 内联样式（关 backdrop-filter / 处理滚动）→ SVG foreignObject → canvas
  function capturePagePng() {
    return fetchPageShotCss().then(function (css) {
      var scrollEl = byId('appScroll');
      var vw = Math.max(320, Math.min(2000, Math.round((scrollEl && scrollEl.clientWidth) || window.innerWidth || 1280)));
      var vh = Math.max(240, Math.min(2000, Math.round((scrollEl && scrollEl.clientHeight) || window.innerHeight || 720)));
      var scrollTop = scrollEl ? Math.max(0, Math.round(scrollEl.scrollTop || 0)) : 0;
      var dark = root.dataset.theme === 'dark';
      var bg = dark ? '#07080B' : '#EFEFF4';
      var clone = document.documentElement.cloneNode(true);
      clone.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
      $$('script', clone).forEach(function (n) { if (n.parentNode) n.parentNode.removeChild(n); });
      $$('base', clone).forEach(function (n) { if (n.parentNode) n.parentNode.removeChild(n); });
      $$('link[rel="stylesheet"]', clone).forEach(function (n) { if (n.parentNode) n.parentNode.removeChild(n); });
      var head = $('head', clone) || clone;
      var st = document.createElement('style');
      st.textContent = css +
        '\nhtml,body{overflow:hidden!important;background:' + bg + '!important}' +
        '\n*,*::before,*::after{backdrop-filter:none!important;-webkit-backdrop-filter:none!important;' +
        'animation:none!important;transition:none!important}' +
        '\n::-webkit-scrollbar{width:0!important;height:0!important;display:none!important}' +
        '\n#shareModal,#firstRun,#moreSheet,#undoBar,#flash,#tour,#dialog,#alertModal,#conclModal,#healthModal,#notifPanel,' +
        '#palette,#settings,#drawer,.infopop,.pick-pop{display:none!important}' +
        (scrollTop > 0
          ? '\n.app-scroll{overflow:hidden!important}' +
            '\n.app > *:not(.topbar){transform:translateY(-' + scrollTop + 'px)!important}' +
            '\n.topbar{background:var(--glass-bg-strong)!important}'
          : '') +
        '\nhtml{width:' + vw + 'px!important;height:' + vh + 'px!important}' +
        '\nbody{width:' + vw + 'px!important;height:' + vh + 'px!important}' +
        '\n.app-scroll{width:' + vw + 'px!important;height:' + vh + 'px!important}';
      head.appendChild(st);
      // 内联图片资源（SVG image 不加载外部资源）
      var imgs = $$('img[src]', clone);
      var tasks = imgs.map(function (im) {
        var src = im.getAttribute('src') || '';
        if (!src || src.indexOf('data:') === 0) return Promise.resolve();
        var abs = src.charAt(0) === '/' ? src : apiUrl(src);
        return fetchImgDataUrl(abs).then(function (data) {
          im.setAttribute('src', data);
        }).catch(function () {});
      });
      return Promise.all(tasks).then(function () {
        var html = new XMLSerializer().serializeToString(clone);
        var inner = '<foreignObject x="0" y="0" width="' + vw + '" height="' + vh + '">' + html + '</foreignObject>';
        var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + vw + '" height="' + vh +
          '" viewBox="0 0 ' + vw + ' ' + vh + '">' + inner + '</svg>';
        var dataUrl = 'data:image/svg+xml;base64,' + utf8Base64(svg);
        return new Promise(function (resolve, reject) {
          var img = new Image();
          img.onload = function () {
            try {
              var c = document.createElement('canvas');
              c.width = vw;
              c.height = vh;
              var g = c.getContext('2d');
              g.fillStyle = bg;
              g.fillRect(0, 0, vw, vh);
              g.drawImage(img, 0, 0, vw, vh);
              c.toBlob(function (blob) {
                if (blob) resolve({ blob: blob, width: vw, height: vh });
                else reject(new Error('生成页面截图失败'));
              }, 'image/png');
            } catch (e) { reject(new Error('生成页面截图失败')); }
          };
          img.onerror = function () { reject(new Error('页面截图栅格化失败，请重试或改用状态图')); };
          img.src = dataUrl;
        });
      });
    });
  }

  function showShareBlob(tab) {
    var cv = byId('shareCanvas');
    var meta = byId('shareMeta');
    var loading = byId('shareLoading');
    if (loading) loading.hidden = true;
    if (!cv) return;
    var file = shareFiles[tab];
    if (!file || !file.blob) return;
    // 用 data URL 预览：CSP 的 img-src 只有 'self' data:，不放宽到 blob:
    var fr = new FileReader();
    fr.onload = function () {
      var img = new Image();
      img.onload = function () {
        cv.width = 720;
        cv.height = 420;
        var c = cv.getContext('2d');
        if (!c) return;
        var p = statusPalette();
        c.fillStyle = p.bg;
        c.fillRect(0, 0, 720, 420);
        var sc = Math.min(720 / img.width, 420 / img.height);
        var dw = img.width * sc, dh = img.height * sc;
        c.drawImage(img, (720 - dw) / 2, (420 - dh) / 2, dw, dh);
      };
      img.onerror = function () { clearShareCanvas(); };
      img.src = String(fr.result || '');
    };
    fr.onerror = function () { clearShareCanvas(); };
    fr.readAsDataURL(file.blob);
    if (meta) {
      meta.textContent = '页面截图 · ' + file.width + ' × ' + file.height + ' · ' +
        Math.max(1, Math.round(file.blob.size / 1024)) + ' KB · 当前可见区域 · 原样截取，可能包含主机名 / IP / 序列号';
    }
  }

  function syncShareHideOpt() {
    var opt = byId('shareHideOpt');
    var btn = byId('shareHide');
    if (opt) opt.hidden = state.shareTab === 'page';
    if (btn) {
      var on = !!state.shareHide;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-checked', on ? 'true' : 'false');
    }
  }

  function renderShareView(force) {
    if (!state.shareOpen) return;
    var loading = byId('shareLoading');
    var meta = byId('shareMeta');
    syncShareHideOpt();
    if (state.shareTab === 'page') {
      if (shareFiles.page && !force) { showShareBlob('page'); return; }
      shareFiles.page = null;
      var token = ++shareToken;
      state.shareBusy = true;
      if (loading) { loading.hidden = false; loading.textContent = '正在生成页面截图…'; }
      if (meta) meta.textContent = '正在生成页面截图…';
      waitPageReady(6000).then(function (ok) {
        if (token !== shareToken) return null;
        if (!ok) throw new Error('当前页还在读取数据，请稍候重试');
        return capturePagePng();
      }).then(function (res) {
        if (!res || token !== shareToken) return;
        shareFiles.page = res;
        state.shareBusy = false;
        showShareBlob('page');
      }).catch(function (err) {
        if (token !== shareToken) return;
        state.shareBusy = false;
        if (loading) loading.hidden = true;
        if (meta) meta.textContent = (err && err.message) || '页面截图失败，请重试或改用状态图';
        clearShareCanvas();
      });
      return;
    }
    // 状态图：Canvas 自绘
    state.shareBusy = false;
    var statusToken = ++shareToken;
    if (loading) loading.hidden = true;
    drawStatusCard(byId('shareCanvas'));
    ensureShareFonts(function () {
      if (state.shareOpen && state.shareTab !== 'page' && statusToken === shareToken) {
        drawStatusCard(byId('shareCanvas'));
      }
    });
    if (meta) {
      meta.textContent = '状态图 · 720 × 420 PNG' +
        (state.shareHide ? ' · 已隐藏主机名 / IP / 序列号' : ' · 含主机名 / IP / 序列号');
    }
  }

  function getShareBlob(cb) {
    if (state.shareTab === 'page') {
      if (shareFiles.page && shareFiles.page.blob) cb(shareFiles.page.blob, shareFileName('page'));
      else showFlash('页面截图还没生成完成');
      return;
    }
    var cv = byId('shareCanvas');
    if (!cv || !state.snapshot) { showFlash('暂无可用数据'); return; }
    ensureShareFonts(function () {
      drawStatusCard(cv);
      if (cv.toBlob) {
        cv.toBlob(function (blob) { cb(blob, shareFileName('status')); }, 'image/png');
      } else {
        showFlash('当前浏览器不支持导出图片');
      }
    });
  }

  function openShare() {
    shareEl = shareEl || byId('shareModal');
    if (!shareEl) return;
    if (state.dialogOpen) closeDialog();
    if (state.alertModalOpen) closeAlertModal();
    if (state.healthOpen) closeHealthCheck();
    if (state.conclOpen) closeConclModal();
    if (settingsOpen) closeSettings(true);
    if (paletteOpen) closePalette();
    if (state.notifOpen) closeNotifPanel();
    if (state.firstRunOpen) closeFirstRun();
    if (drawerOpen) closeDrawer();
    state.shareOpen = true;
    state.shareTab = 'status';
    shareToken++;
    shareFiles = { status: null, page: null };
    var hideBtn = byId('shareHide');
    if (hideBtn) {
      hideBtn.classList.toggle('on', state.shareHide);
      hideBtn.setAttribute('aria-checked', state.shareHide ? 'true' : 'false');
    }
    if (shareLens) {
      var statusBtn = $('.seg[data-share="status"]', shareEl);
      if (statusBtn) shareLens.set(statusBtn, false);
    }
    rememberFocus('share');
    shareEl.hidden = false;
    requestAnimationFrame(function () {
      if (state.shareOpen && shareEl) shareEl.classList.add('on');
      if (shareLens) shareLens.refresh();
      renderShareView(false);
    });
    var closeBtn = byId('shareClose');
    if (closeBtn) { try { closeBtn.focus({ preventScroll: true }); } catch (e) { try { closeBtn.focus(); } catch (focusErr) {} } }
  }

  function closeShare() {
    if (!state.shareOpen || !shareEl) return;
    state.shareOpen = false;
    state.shareBusy = false;
    shareToken++;
    shareEl.classList.remove('on');
    setTimeout(function () { if (!state.shareOpen && shareEl) shareEl.hidden = true; }, 280);
    restoreFocus('share');
  }

  function setShareTab(tab) {
    if (tab !== 'page') tab = 'status';
    state.shareTab = tab;
    renderShareView(false);
  }

  function toggleShareHide() {
    if (state.shareTab !== 'status') return;
    state.shareHide = !state.shareHide;
    syncShareHideOpt();
    renderShareView(false);
  }

  function initLens(container, onPick) {
    if (!container) return null;
    var lens = $('.lens', container);
    var btns = $$('.seg', container);
    if (!lens || !btns.length) return null;
    var active = btns.filter(function (b) { return b.classList.contains('on'); })[0] || btns[0];
    function place(btn, animate) {
      if (!btn) return;
      active = btn;
      btns.forEach(function (b) {
        var on = b === btn;
        if (b.classList.contains('on') !== on) b.classList.toggle('on', on);
        if (container.id !== 'mainNav') {
          var pressed = on ? 'true' : 'false';
          if (b.getAttribute('aria-pressed') !== pressed) b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
        }
      });
      if (btn.dataset.page && container.dataset.active !== btn.dataset.page) container.dataset.active = btn.dataset.page;
      var firstTop = null, wrapped = false;
      btns.forEach(function (b) {
        if (!b.getClientRects().length) return;
        if (firstTop === null) firstTop = b.offsetTop;
        else if (Math.abs(b.offsetTop - firstTop) > 2) wrapped = true;
      });
      if (container.classList.contains('is-wrapped') !== wrapped) container.classList.toggle('is-wrapped', wrapped);
      if (wrapped) return;
      // 容器还没渲染 / 被隐藏时不动几何：否则会把指示块宽度写成 0
      if (!btn.getClientRects().length || !btn.offsetWidth) return;
      var w = btn.offsetWidth + 'px';
      var t = 'translateX(' + btn.offsetLeft + 'px)';
      // 位置没变就不重写样式：否则会把正在进行的滑动过渡打断成瞬移
      if (lens.style.width === w && lens.style.transform === t) return;
      if (animate === false) lens.style.transition = 'none';
      lens.style.width = w;
      lens.style.transform = t;
      if (animate === false) {
        void lens.offsetWidth;
        lens.style.transition = '';
      }
    }
    btns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (btn === active) return;
        place(btn, true);
        if (onPick) onPick(btn);
      });
    });
    requestAnimationFrame(function () { place(active, false); });
    return {
      refresh: function () { place(active, false); },
      set: function (btn, animate) { if (btn) place(btn, animate !== false); },
      current: function () { return active; }
    };
  }

  // ---------- 存储显示模式（简约 / 专业） ----------

  var heroDirty = {};
  var microDirty = false;

  function syncStorageModeControls(immediate) {
    [byId('storageModeSeg'), byId('setStorageMode')].forEach(function (seg) {
      if (!seg) return;
      $$('.seg, .rseg-btn', seg).forEach(function (b) {
        var on = b.dataset.smode === state.storageMode;
        b.classList.toggle('on', on);
        if (b.classList.contains('rseg-btn')) b.setAttribute('aria-checked', on ? 'true' : 'false');
      });
    });
    Object.keys(storageModeLenses).forEach(function (id) {
      var seg = byId(id), lens = storageModeLenses[id];
      if (!seg || !lens) return;
      var active = $('.seg.on', seg);
      if (active) lens.set(active, !immediate);
    });
  }

  function storageModeHintText(mode) {
    return mode === 'simple' ? '简约：容量、温度与风险' : '专业：容量趋势 · SMART · 成员明细';
  }

  function setStorageMode(mode, persist) {
    mode = mode === 'simple' ? 'simple' : 'pro';
    var changed = state.storageMode !== mode;
    state.storageMode = mode;
    root.dataset.storageMode = mode;
    var modeSeg = byId('storageModeSeg');
    if (modeSeg) {
      modeSeg.title = storageModeHintText(mode);
      modeSeg.setAttribute('aria-label', '存储显示模式 · ' + storageModeHintText(mode));
    }
    syncStorageModeControls(false);
    if (persist !== false) {
      try { localStorage.setItem('maibo-storage-mode', mode); } catch (e) {}
    }
    if (changed && state.snapshot && !state.snapshot.loading) {
      renderStorage(snapCtx(state.snapshot));
      if (drawerOpen && lastDrawerData && lastDrawerData.kind === 'disk') renderDrawer(lastDrawerData);
      showFlash(mode === 'simple' ? '存储页已切到简约模式' : '存储页已切到专业模式');
    }
  }

  function initStorageMode() {
    var saved = null;
    try { saved = localStorage.getItem('maibo-storage-mode'); } catch (e) {}
    state.storageMode = saved === 'simple' ? 'simple' : 'pro';
    root.dataset.storageMode = state.storageMode;
    var modeSeg = byId('storageModeSeg');
    if (modeSeg) {
      modeSeg.title = storageModeHintText(state.storageMode);
      modeSeg.setAttribute('aria-label', '存储显示模式 · ' + storageModeHintText(state.storageMode));
    }
    syncStorageModeControls(true);
  }

  // ---------- 共享参数气泡 ----------

  var popEl = null, popTitleEl = null, popBodyEl = null;
  var popTrigger = null;
  var popPinned = false;
  var popHideTimer = null;
  var activeMemCat = null;
  var activePoolSeg = null;

  var POP_SELECTOR = '.infoi[data-info], .corecell, [data-memcat], [data-poolseg]';

  function infoRowsHtml(item) {
    return '<p class="ip-def">' + esc(item.what) + '</p>' +
      '<div class="ip-row"><em>参考意义</em><span>' + esc(item.why) + '</span></div>' +
      '<div class="ip-row"><em>判读方式</em><span>' + esc(item.how) + '</span></div>';
  }

  function setPopTriggerExpanded(t, on) {
    if (!t || !t.setAttribute) return;
    if ((t.hasAttribute && (t.hasAttribute('data-info') || t.hasAttribute('data-memcat') ||
        t.hasAttribute('data-poolseg'))) || (t.classList && t.classList.contains('corecell'))) {
      t.setAttribute('aria-expanded', on ? 'true' : 'false');
      if (!t.hasAttribute('aria-describedby')) t.setAttribute('aria-describedby', 'infoPop');
    }
  }

  function memContentFor(t) {
    var cat = t.dataset.memcat;
    var item = INFO['mem_type_' + cat];
    if (!item) return null;
    var val = t.dataset.memval || '—';
    var pct = t.dataset.mempct || '—';
    var label = t.dataset.memlabel || '';
    return {
      kind: 'mem',
      title: item.title,
      html: '<div class="ip-core"><b>' + esc(val) + '</b><span>' + esc(label + ' · ' + pct) + '</span></div>' +
        infoRowsHtml(item)
    };
  }

  function highlightMemCat(cat) {
    activeMemCat = cat || null;
    var stack = byId('memStack');
    if (stack) stack.classList.toggle('hovering', !!activeMemCat);
    $$('#memStack [data-memcat], #memLegend [data-memcat], #nowGrid [data-memcat]').forEach(function (el) {
      el.classList.toggle('hot', !!activeMemCat && el.dataset.memcat === activeMemCat);
    });
  }

  function poolContentFor(t) {
    var d = t.dataset || {};
    var usedTxt = d.poolsegUsed || '—';
    var totalTxt = d.poolsegTotal || '—';
    var availTxt = d.poolsegAvail || '—';
    var pctTxt = d.poolsegPct || '—';
    var mountTxt = d.poolsegMount || '—';
    if (d.poolsegRest) {
      return {
        kind: 'tip',
        title: d.poolsegLabel || '其他存储空间',
        html: '<div class="ip-core"><b>' + esc(usedTxt) + '</b><span>已用 ' + esc(pctTxt) + ' · 共 ' + esc(totalTxt) + '</span></div>' +
          '<div class="ip-row"><em>可用</em><span>' + esc(availTxt) + '</span></div>' +
          '<div class="ip-row"><em>包含</em><span>' + esc((d.poolsegCount || '') + ' 个存储空间') + '</span></div>' +
          '<p class="ip-def">已计入上方容量合计；点击下方「另有…」可展开全部存储空间</p>'
      };
    }
    return {
      kind: 'tip',
      title: d.poolsegLabel || '存储空间',
      html: '<div class="ip-core"><b>' + esc(usedTxt) + '</b><span>已用 ' + esc(pctTxt) + ' · 共 ' + esc(totalTxt) + '</span></div>' +
        '<div class="ip-row"><em>可用</em><span>' + esc(availTxt) + '</span></div>' +
        '<div class="ip-row"><em>挂载点</em><span>' + esc(mountTxt) + '</span></div>' +
        '<p class="ip-def">点击下方列表行可定位到对应的存储空间卡片</p>'
    };
  }

  function highlightPoolSeg(key) {
    activePoolSeg = key || null;
    var bar = byId('diskCapBar');
    if (bar) {
      bar.classList.toggle('hovering', !!activePoolSeg);
      $$('.dcap-seg', bar).forEach(function (seg) {
        seg.classList.toggle('hot', !!activePoolSeg && seg.dataset.poolseg === activePoolSeg);
      });
    }
    var list = byId('diskCapList');
    if (list) {
      $$('.dcap-row', list).forEach(function (row) {
        var rowKey = row.dataset.poolsegRow || row.dataset.jumpPool;
        row.classList.toggle('hot', !!activePoolSeg && rowKey === activePoolSeg);
      });
    }
  }

  function popContentFor(t) {
    if (t.hasAttribute && t.hasAttribute('data-poolseg')) return poolContentFor(t);
    if (t.classList.contains('corecell')) {
      var id = t.dataset.coreId || t.dataset.core;
      var pct = t.dataset.pct;
      var val = (pct == null || pct === '') ? '—' : fmtPct1(Number(pct));
      var freq = t.dataset.freq ? fmtNum(Number(t.dataset.freq), 0) + ' MHz' : '—';
      var rawGov = t.dataset.gov || '';
      var govTxt = rawGov ? govLabel(rawGov) : '—';
      var govAttr = rawGov ? ' title="策略标识：' + esc(rawGov) + '"' : '';
      var extra = '';
      if (t.dataset.physicalCore) {
        var sibIds = (t.dataset.sib || '').split(',').filter(Boolean);
        var pcTxt = '物理核 ' + t.dataset.physicalCore +
          (sibIds.length > 1 ? ' · 线程 ' + sibIds.join(' / ') : '');
        extra += '<div><em>所属物理核</em><b>' + esc(pcTxt) + '</b></div>';
      }
      if (t.dataset.coreType) {
        extra += '<div><em>核心类型</em><b>' + esc(coreTypeLabel(t.dataset.coreType)) + '</b></div>';
      }
      return {
        kind: 'tip',
        title: '核 ' + id,
        html: '<div class="ip-core"><b>' + esc(val) + '</b><span>当前使用率</span></div>' +
          '<div class="ip-kv">' +
          '<div><em>频率</em><b>' + esc(freq) + '</b></div>' +
          '<div><em>调频策略</em><b' + govAttr + '>' + esc(govTxt) + '</b></div>' + extra +
          '</div>'
      };
    }
    if (t.dataset && t.dataset.memcat) return memContentFor(t);
    var key = t.dataset.info;
    var item = INFO[key];
    if (!item) return null;
    return {
      kind: 'info',
      title: item.title,
      html: infoRowsHtml(item)
    };
  }

  function positionPop(t) {
    if (!popEl || !t) return;
    var r = t.getBoundingClientRect();
    var vw = window.innerWidth, vh = window.innerHeight;
    var w = popEl.offsetWidth;
    var h = popEl.offsetHeight;
    var cx = r.left + r.width / 2;
    var left = clamp(cx - w / 2, 8, Math.max(8, vw - w - 8));
    var top = r.top - h - 10;
    var side = 'top';
    if (top < 8) {
      top = r.bottom + 10;
      side = 'bottom';
    }
    if (top + h > vh - 8) top = Math.max(8, vh - h - 8);
    popEl.dataset.side = side;
    popEl.style.left = left.toFixed(1) + 'px';
    popEl.style.top = top.toFixed(1) + 'px';
    popEl.style.setProperty('--ax', clamp(cx - left, 14, Math.max(14, w - 14)).toFixed(1) + 'px');
  }

  function openPopFor(t, pinned) {
    if (!popEl) {
      popEl = byId('infoPop');
      popTitleEl = byId('infoPopTitle');
      popBodyEl = byId('infoPopBody');
    }
    if (!popEl || !t) return;
    var content = popContentFor(t);
    if (!content) return;
    if (popHideTimer) { clearTimeout(popHideTimer); popHideTimer = null; }
    highlightMemCat((t.dataset && t.dataset.memcat) ? t.dataset.memcat : null);
    highlightPoolSeg((t.hasAttribute && t.hasAttribute('data-poolseg')) ? t.dataset.poolseg : null);
    var same = popTrigger === t && popEl.classList.contains('on');
    var wasOn = popEl.classList.contains('on');
    if (!same) {
      popTitleEl.textContent = content.title;
      popBodyEl.innerHTML = content.html;
      popEl.dataset.kind = content.kind;
      if (popBodyEl.scrollTop) popBodyEl.scrollTop = 0;
    }
    if (popTrigger && popTrigger !== t) setPopTriggerExpanded(popTrigger, false);
    popTrigger = t;
    if (pinned != null) popPinned = !!pinned;
    popEl.dataset.pinned = popPinned ? 'true' : 'false';
    setPopTriggerExpanded(t, true);
    if (!wasOn) {
      positionPop(t);
      popEl.classList.add('on');
      popEl.setAttribute('aria-hidden', 'false');
    } else {
      popEl.setAttribute('aria-hidden', 'false');
      positionPop(t);
    }
  }

  function closePop(force) {
    if (!popEl) return;
    if (popPinned && !force) return;
    if (force) popPinned = false;
    if (popHideTimer) { clearTimeout(popHideTimer); popHideTimer = null; }
    popEl.classList.remove('on');
    popEl.setAttribute('aria-hidden', 'true');
    popEl.dataset.pinned = 'false';
    if (popTrigger) setPopTriggerExpanded(popTrigger, false);
    popTrigger = null;
    highlightMemCat(null);
    highlightPoolSeg(null);
  }

  function schedulePopClose(t) {
    if (popPinned) return;
    if (popHideTimer) clearTimeout(popHideTimer);
    popHideTimer = setTimeout(function () {
      if (!popPinned && popTrigger === t) closePop(true);
    }, 120);
  }

  function initInfoPopover() {
    $$('.infoi[data-info]').forEach(function (b) {
      if (!b.hasAttribute('aria-describedby')) b.setAttribute('aria-describedby', 'infoPop');
      if (!b.hasAttribute('aria-expanded')) b.setAttribute('aria-expanded', 'false');
    });
    document.addEventListener('mouseover', function (e) {
      if (popPinned) return;
      var t = e.target && e.target.closest ? e.target.closest(POP_SELECTOR) : null;
      if (!t || popTrigger === t) return;
      openPopFor(t, false);
    });
    document.addEventListener('mouseout', function (e) {
      if (popPinned) return;
      var t = e.target && e.target.closest ? e.target.closest(POP_SELECTOR) : null;
      if (!t) return;
      if (e.relatedTarget && t.contains(e.relatedTarget)) return;
      schedulePopClose(t);
    });
    document.addEventListener('focusin', function (e) {
      var t = e.target && e.target.closest ? e.target.closest(POP_SELECTOR) : null;
      if (!t || popPinned) return;
      openPopFor(t, false);
    });
    document.addEventListener('focusout', function (e) {
      var t = e.target && e.target.closest ? e.target.closest(POP_SELECTOR) : null;
      if (!t || popPinned) return;
      schedulePopClose(t);
    });
    window.addEventListener('scroll', function (e) {
      if (popEl && e && e.target && (e.target === popEl || popEl.contains(e.target))) return;
      closePop(true);
    }, true);
    window.addEventListener('resize', function () { closePop(true); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && popEl && popEl.classList.contains('on')) closePop(true);
    });
  }

  // ---------- 历史数据访问 ----------

  function histValues(key) {
    var h = state.history;
    if (!h || h.range !== state.historyRange) return null;
    if (key.indexOf('sensor:') === 0) {
      var ss = h.sensor_series && h.sensor_series[key.slice(7)];
      return (ss && ss.values) ? ss.values : null;
    }
    if (!h.series) return null;
    var s = h.series[key];
    return (s && s.values) ? s.values : null;
  }
  function histStats(key) {
    var h = state.history;
    if (h && h.range === state.historyRange) {
      if (key.indexOf('sensor:') === 0) {
        var ss = h.sensor_series && h.sensor_series[key.slice(7)];
        if (ss && ss.stats) {
          return {
            avg: ss.stats.avg == null ? null : ss.stats.avg,
            max: ss.stats.max == null ? null : ss.stats.max,
            max_ts: ss.stats.max_ts == null ? null : ss.stats.max_ts,
            min: ss.stats.min == null ? null : ss.stats.min
          };
        }
        return { avg: null, max: null, max_ts: null, min: null };
      }
      if (h.series && h.series[key] && h.series[key].stats) {
        var st = h.series[key].stats;
        return {
          avg: st.avg == null ? null : st.avg,
          max: st.max == null ? null : st.max,
          max_ts: st.max_ts == null ? null : st.max_ts,
          min: st.min == null ? null : st.min
        };
      }
    }
    return { avg: null, max: null, max_ts: null, min: null };
  }
  function histTimes() {
    var h = state.history;
    if (!h || h.range !== state.historyRange) return null;
    return h.times || null;
  }
  function maxVals(list) {
    var m = 0;
    (list || []).forEach(function (arr) {
      if (!arr) return;
      arr.forEach(function (v) { if (v != null && !isNaN(v) && Number(v) > m) m = Number(v); });
    });
    return m;
  }

  // ---------- 微型柱状图 ----------

  var chartHistKey = { cpu: 'cpu', mem: 'mem', net: 'netRx', gpu: 'gpuUtil', npu: 'npuUtil' };

  var OV_TREND = {
    cpu: { label: '平均 CPU 使用率', sideTitle: 'CPU 占用最高', color: 'var(--cpu)' },
    mem: { label: '平均内存占用', sideTitle: '内存占用最高', color: 'var(--mem)' },
    net: { label: '平均网络吞吐', sideTitle: '各网卡当前速率', color: 'var(--net)' },
    disk: { label: '平均磁盘吞吐', sideTitle: '各磁盘当前吞吐', color: 'var(--disk)' },
    temp: { label: '平均 CPU 温度', sideTitle: '传感器当前温度', color: 'var(--temp)' },
    gpu: { label: '平均 GPU 使用率', sideTitle: 'GPU 当前状态', color: 'var(--gpu)' },
    npu: { label: '平均 NPU 使用率', sideTitle: 'NPU 当前状态', color: 'var(--npu)' }
  };
  var OV_RANGE_TXT = { '1h': '最近 1 小时', '24h': '最近 24 小时', '7d': '最近 7 天', '30d': '最近 30 天' };

  function hideChartTip(el) {
    if (el._hot >= 0 && el._bars[el._hot]) el._bars[el._hot].classList.remove('hot');
    el._hot = -1;
    var tip = $('.tip', el);
    var cursor = $('.cursor', el);
    if (tip) tip.classList.remove('show');
    if (cursor) cursor.classList.remove('show');
  }

  function initMicroCharts() {
    var NS = 'http://www.w3.org/2000/svg';
    $$('.chart[data-chart]').forEach(function (el) {
      var key = el.dataset.chart;
      var svg = $('svg', el);
      if (!svg) return;
      var bars = [];
      var n = 40, stride = 240 / n, bw = stride - 1.6;
      for (var i = 0; i < n; i++) {
        var x = (i * stride + 0.3).toFixed(2);
        var track = document.createElementNS(NS, 'rect');
        track.setAttribute('x', x);
        track.setAttribute('y', '4');
        track.setAttribute('width', bw.toFixed(2));
        track.setAttribute('height', '28');
        track.setAttribute('rx', '0');
        track.setAttribute('class', 'track');
        svg.appendChild(track);
        var bar = document.createElementNS(NS, 'rect');
        bar.setAttribute('x', x);
        bar.setAttribute('y', '4');
        bar.setAttribute('width', bw.toFixed(2));
        bar.setAttribute('height', '28');
        bar.setAttribute('rx', '1.4');
        bar.setAttribute('class', 'bar');
        bar.style.transform = 'scaleY(0.03)';
        svg.appendChild(bar);
        bars.push(bar);
      }
      el._bars = bars;
      // 网络微图：同一时间格内叠加「上传」细柱，与下载读取同一纵轴
      if (key === 'net') {
        var barsTx = [];
        for (var j = 0; j < n; j++) {
          var x2 = (j * stride + 0.3 + bw * 0.55).toFixed(2);
          var barUp = document.createElementNS(NS, 'rect');
          barUp.setAttribute('x', x2);
          barUp.setAttribute('y', '4');
          barUp.setAttribute('width', (bw * 0.45).toFixed(2));
          barUp.setAttribute('height', '28');
          barUp.setAttribute('rx', '1');
          barUp.setAttribute('class', 'bar bar-up');
          barUp.style.transform = 'scaleY(0.03)';
          svg.appendChild(barUp);
          barsTx.push(barUp);
        }
        el._barsTx = barsTx;
      }
      el._hot = -1;
      charts[key] = el;
      bindScrub(el, key);
    });
  }

  function drawMicroCharts(animate) {
    if (state.currentPage !== 'overview') {
      microDirty = true;
      return;
    }
    microDirty = false;
    Object.keys(charts).forEach(function (key) {
      var el = charts[key];
      var vals = histValues(chartHistKey[key]);
      var valsTx = key === 'net' ? histValues('netTx') : null;
      var scale = 100;
      if (key === 'net') {
        var mx = maxVals([vals, valsTx]);
        scale = niceMax(Math.max(0.5, mx * 1.1));
      }
      el._bars.forEach(function (bar, i) {
        var v = vals ? vals[i] : null;
        var frac = (v == null || isNaN(v)) ? 0 : clamp(Number(v) / scale, 0, 1);
        bar.style.transitionDelay = animate ? (i * 5) + 'ms' : '0ms';
        bar.style.transform = 'scaleY(' + Math.max(0.04, frac).toFixed(3) + ')';
      });
      if (el._barsTx) {
        el._barsTx.forEach(function (bar, i) {
          var tv = valsTx ? valsTx[i] : null;
          var tfrac = (tv == null || isNaN(tv)) ? 0 : clamp(Number(tv) / scale, 0, 1);
          bar.style.transitionDelay = animate ? (i * 5) + 'ms' : '0ms';
          bar.style.transform = 'scaleY(' + Math.max(0.04, tfrac).toFixed(3) + ')';
        });
      }
      hideChartTip(el);
    });
  }

  function bindScrub(el, key) {
    var tip = $('.tip', el);
    var cursor = $('.cursor', el);
    el.addEventListener('pointermove', function (e) {
      var vals = histValues(chartHistKey[key]);
      if (!vals) return;
      var rect = el.getBoundingClientRect();
      var rel = clamp((e.clientX - rect.left) / (rect.width || 1), 0, 1);
      var i = Math.min(39, Math.floor(rel * 40));
      if (i !== el._hot) {
        if (el._hot >= 0 && el._bars[el._hot]) el._bars[el._hot].classList.remove('hot');
        if (el._bars[i]) el._bars[i].classList.add('hot');
        el._hot = i;
        var pct = ((i + 0.5) / 40) * 100;
        var times = histTimes();
        var ts = times && times[i] != null ? times[i] : null;
        var v = vals[i];
        var valTxt = fmtPct0(v);
        if (key === 'net') {
          var valsTx = histValues('netTx');
          valTxt = '↓ ' + fmtRate(v) + ' · ↑ ' + fmtRate(valsTx ? valsTx[i] : null);
        }
        if (tip) {
          tip.innerHTML = '<b>' + esc(valTxt) + '</b> · ' + esc(ts != null ? timeLabel(state.historyRange, ts) : '—');
          tip.style.left = Math.min(86, Math.max(14, pct)) + '%';
        }
        if (cursor) cursor.style.left = pct + '%';
      }
      if (tip) tip.classList.add('show');
      if (cursor) cursor.classList.add('show');
    });
    el.addEventListener('pointerleave', function () { hideChartTip(el); });
  }

  // ---------- 主折线图（详情页） ----------

  function tempAxisRange(values) {
    // 纵轴跟随当前范围数据（限制在 20–90°C，最小跨度 10°C）：
    // 固定 20–90 会把 30–55°C 的日常读数压在中间一条线上，看不出波动
    var tMin = 20, tMax = 90;
    if (values.length) {
      var tvMin = Math.min.apply(null, values);
      var tvMax = Math.max.apply(null, values);
      var tPad = Math.max(2, (tvMax - tvMin) * 0.06);
      tMin = Math.floor((tvMin - tPad) / 5) * 5;
      tMax = Math.ceil((tvMax + tPad) / 5) * 5;
      if (tMax - tMin < 10) tMax = tMin + 10;
      if ((tMax - tMin) % 10 !== 0) tMax += 10 - ((tMax - tMin) % 10);
      if (tMin < 20) { tMax += 20 - tMin; tMin = 20; }
      if (tMax > 90) { tMin -= tMax - 90; tMax = 90; }
      if (tMin < 20) tMin = 20;
      if (tMax - tMin < 10) { if (tMin === 20) tMax = 30; else if (tMax === 90) tMin = 80; else tMax = tMin + 10; }
    }
    return {
      min: tMin, max: tMax,
      axis: [fmtNum(tMax, 0) + '°C', fmtNum((tMin + tMax) / 2, 0) + '°C', fmtNum(tMin, 0) + '°C']
    };
  }

  // ---------- 统一图表口径 ----------
  // 全站折线图共用三件事：缺测处断线、面积一律自上而下渐隐、SVG 带 title/desc。
  // 缺测断线是硬要求：把 null 直接连成直线，会把「没有数据」画成「指标平稳」。

  function chartSegments(vals, count, mapper) {
    // 含 null 的序列切成若干连续段，每段至少 1 点
    var segs = [], cur = [];
    for (var i = 0; i < count; i++) {
      var v = vals ? vals[i] : null;
      if (v == null || v === '' || isNaN(v)) {
        if (cur.length) { segs.push(cur); cur = []; }
        continue;
      }
      cur.push(mapper(Number(v), i));
    }
    if (cur.length) segs.push(cur);
    return segs;
  }
  function segPathD(pts) {
    return pts.map(function (p, i) {
      return (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1);
    }).join(' ');
  }
  function segAreaD(pts, baseY) {
    return segPathD(pts) + ' L' + pts[pts.length - 1][0].toFixed(1) + ' ' + baseY +
      ' L' + pts[0][0].toFixed(1) + ' ' + baseY + ' Z';
  }
  function svgTitle(svg, text, desc) {
    if (!svg) return;
    var NS = 'http://www.w3.org/2000/svg';
    var t = document.createElementNS(NS, 'title');
    t.textContent = text;
    svg.appendChild(t);
    if (desc) {
      var d = document.createElementNS(NS, 'desc');
      d.textContent = desc;
      svg.appendChild(d);
    }
  }
  function svgGradient(defs, id, color, topAlpha) {
    var NS = 'http://www.w3.org/2000/svg';
    var lg = document.createElementNS(NS, 'linearGradient');
    lg.setAttribute('id', id);
    lg.setAttribute('x1', '0'); lg.setAttribute('y1', '0');
    lg.setAttribute('x2', '0'); lg.setAttribute('y2', '1');
    var s1 = document.createElementNS(NS, 'stop');
    s1.setAttribute('offset', '0');
    s1.style.stopColor = color;
    s1.style.stopOpacity = String(topAlpha == null ? .22 : topAlpha);
    var s2 = document.createElementNS(NS, 'stop');
    s2.setAttribute('offset', '1');
    s2.style.stopColor = color;
    s2.style.stopOpacity = '0';
    lg.appendChild(s1); lg.appendChild(s2);
    defs.appendChild(lg);
    return id;
  }

  function heroConf(name) {
    var snap = state.snapshot || {};
    var memTotal = (snap.host && snap.host.mem_total) || (snap.memory && snap.memory.total) || 0;
    if (name === 'ovTrend') return heroConf(OV_TREND[state.ovTrend] ? state.ovTrend : 'cpu');
    if (name === 'cpu') {
      return {
        label: 'CPU 使用率走势',
        min: 0, max: 100, axis: ['100%', '50%', '0%'], fill: true,
        fmt: function (v) { return fmtPct0(v); },
        series: [{ hist: 'cpu', name: 'CPU', color: 'var(--cpu)' }]
      };
    }
    if (name === 'mem') {
      var gb = memTotal / GB;
      return {
        label: '内存占用走势',
        min: 0, max: 100,
        axis: [fmtNum(gb, 1) + ' GB', fmtNum(gb / 2, 1) + ' GB', '0 GB'], fill: true,
        fmt: function (v) { return fmtNum((v / 100) * gb, 1) + ' GB'; },
        series: [{ hist: 'mem', name: '已使用', color: 'var(--mem)' }]
      };
    }
    if (name === 'disk') {
      var md = maxVals([histValues('diskR'), histValues('diskW')]);
      var upd = niceMax(Math.max(10, md * 1.15));
      return {
        label: '磁盘吞吐走势',
        min: 0, max: upd,
        axis: [fmtRateAxis(upd), fmtRateAxis(upd / 2), '0 MB/s'], fill: true,
        fmt: function (v) { return fmtRate(v); },
        series: [
          { hist: 'diskR', name: '读取', color: 'var(--rx)' },
          { hist: 'diskW', name: '写入', color: 'var(--tx)' }
        ]
      };
    }
    if (name === 'net') {
      var mn = maxVals([histValues('netRx'), histValues('netTx')]);
      var upn = niceMax(Math.max(1, mn * 1.15));
      return {
        label: '网络吞吐走势',
        min: 0, max: upn,
        axis: [fmtRateAxis(upn), fmtRateAxis(upn / 2), '0 MB/s'], fill: false,
        fmt: function (v) { return fmtRate(v); },
        series: [
          { hist: 'netRx', name: '下载', color: 'var(--rx)' },
          { hist: 'netTx', name: '上传', color: 'var(--tx)' }
        ]
      };
    }
    if (name === 'temp') {
      var tv = [];
      ['tempCpu', 'tempDisk'].forEach(function (k) {
        (histValues(k) || []).forEach(function (v) { if (v != null && !isNaN(v)) tv.push(Number(v)); });
      });
      var ta = tempAxisRange(tv);
      // CPU 留意阈值画成虚线，让「还剩多少余量」一眼可见（硬盘阈值按盘型不同，另在硬盘页给出）
      var cpuWarn = tempLimits().cpu.warn;
      return {
        label: '温度走势',
        min: ta.min, max: ta.max, axis: ta.axis, fill: false,
        warnLine: (cpuWarn != null && isFinite(cpuWarn))
          ? { v: Number(cpuWarn), label: 'CPU 留意 ' + fmtNum(cpuWarn, 0) + '°C' }
          : null,
        fmt: function (v) { return fmtTemp(v); },
        series: [
          { hist: 'tempCpu', name: 'CPU 封装', color: 'var(--temp)' },
          { hist: 'tempDisk', name: '硬盘最高', color: 'var(--disk)' }
        ]
      };
    }
    if (name === 'sensTemp') {
      var model = buildSensModel();
      var vals = [];
      var series = [];
      model.entries.forEach(function (e) {
        if (!e.visible) return;
        if (e.hist && e.hist.values) {
          e.hist.values.forEach(function (v) { if (v != null && !isNaN(v)) vals.push(Number(v)); });
        }
        if (e.temp_c != null && !isNaN(e.temp_c)) vals.push(Number(e.temp_c));
        series.push({
          hist: 'sensor:' + e.label,
          name: e.display || e.label,
          color: e.color,
          sensorLabel: e.label,
          sensorCat: e.cat || ''
        });
      });
      var sa = tempAxisRange(vals);
      return {
        label: '核心温度走势',
        min: sa.min, max: sa.max, axis: sa.axis,
        fill: 'all', live: true,
        fmt: function (v) { return fmtTemp(v); },
        series: series
      };
    }
    if (name === 'cpuTotal') {
      var mc = maxVals([histValues('dcpu')]);
      var threads = (snap.host && snap.host.threads) || 1;
      var cap = Math.max(100, threads * 100);
      var base = mc > 0 ? mc * 1.15 : Math.min(cap, 400);
      var upc = niceMax(Math.max(100, base));
      return {
        label: '容器合计 CPU 走势（仅容器）',
        min: 0, max: upc, axis: [fmtPct0(upc), fmtPct0(upc / 2), '0%'], fill: true,
        fmt: function (v) { return fmtPct0(v); },
        series: [{ hist: 'dcpu', name: '容器合计 CPU', color: 'var(--cpu)' }]
      };
    }
    if (name === 'gpu' || name === 'npu') {
      var isGpu = name === 'gpu';
      return {
        label: (isGpu ? 'GPU' : 'NPU') + ' 使用率走势',
        min: 0, max: 100, axis: ['100%', '50%', '0%'], fill: true,
        fmt: function (v) { return fmtPct0(v); },
        series: [{
          hist: isGpu ? 'gpuUtil' : 'npuUtil',
          name: (isGpu ? 'GPU' : 'NPU') + ' 使用率',
          color: isGpu ? 'var(--gpu)' : 'var(--npu)'
        }]
      };
    }
    return null;
  }

  function initHeroCharts() {
    $$('.herochart[data-hero]').forEach(function (hc) {
      var name = hc.dataset.hero;
      heroCharts[name] = hc;
      hc.addEventListener('pointermove', function (e) {
        var conf = heroConf(name);
        var rows = hc._rows;
        if (!conf || !rows) return;
        var plot = $('.hc-plot', hc);
        if (!plot) return;
        var rect = plot.getBoundingClientRect();
        var rel = clamp((e.clientX - rect.left) / (rect.width || 1), 0, 1);
        var i = Math.min(39, Math.floor(rel * 40));
        // 缺测点不展示：吸附到最近的「有值」采样点，避免提示框出现「—」
        function hasData(idx) {
          for (var k = 0; k < rows.length; k++) {
            var v = rows[k] ? rows[k][idx] : null;
            if (v != null && !isNaN(v)) return true;
          }
          return false;
        }
        if (!hasData(i)) {
          var found = -1;
          for (var dist = 1; dist < 40 && found < 0; dist++) {
            if (i - dist >= 0 && hasData(i - dist)) found = i - dist;
            else if (i + dist < 40 && hasData(i + dist)) found = i + dist;
          }
          if (found < 0) return;
          i = found;
        }
        var pct = ((i + 0.5) / 40) * 100;
        var cursor = $('.hc-cursor', hc);
        var tip = $('.hc-tip', hc);
        if (cursor) { cursor.style.left = pct + '%'; cursor.classList.add('on'); }
        var times = histTimes();
        var html = '<span class="ht-t">' + esc(times && times[i] != null ? timeLabel(state.historyRange, times[i]) : '—') + '</span>';
        conf.series.forEach(function (s, idx) {
          var v = rows[idx] ? rows[idx][i] : null;
          html += '<span class="ht-r"><i style="background:' + s.color + '"></i>' + esc(s.name) +
            '<b>' + esc(v == null ? '—' : conf.fmt(v)) + '</b></span>';
        });
        if (tip) {
          tip.innerHTML = html;
          tip.classList.toggle('is-wide', conf.series.length > 5);
          tip.classList.add('on');
          // 按实际提示框宽度夹在绘图区内；两列放不下时退回单列，避免右侧溢出
          var pw = plot.clientWidth || rect.width || 1;
          var tw = tip.offsetWidth || 0;
          if (tip.classList.contains('is-wide') && tw > pw - 8) {
            tip.classList.remove('is-wide');
            tw = tip.offsetWidth || 0;
          }
          var center = (pct / 100) * pw;
          if (tw) {
            if (tw > pw - 8) center = pw / 2;
            else center = Math.max(tw / 2 + 4, Math.min(pw - tw / 2 - 4, center));
          }
          tip.style.left = center + 'px';
        }
      });
      hc.addEventListener('pointerleave', function () {
        var c = $('.hc-cursor', hc);
        var t = $('.hc-tip', hc);
        if (c) c.classList.remove('on');
        if (t) t.classList.remove('on');
      });
    });
  }

  function drawHeroCharts(only) {
    var NS = 'http://www.w3.org/2000/svg';
    Object.keys(heroCharts).forEach(function (name) {
      if (only && name !== only) return;
      var hc = heroCharts[name];
      var pageEl = hc && hc.closest ? hc.closest('.page') : null;
      if (pageEl && pageEl.hidden) {
        heroDirty[name] = true;
        return;
      }
      heroDirty[name] = false;
      var conf = heroConf(name);
      var svg = $('svg', hc);
      if (!conf || !svg) return;
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      // 可访问性：图名 / 范围 / 序列写进 <title> 与 <desc>，aria-label 由同一份口径生成
      var chartLabel = conf.label || '趋势走势';
      var rangeTxt0 = OV_RANGE_TXT[state.historyRange] || '';
      var seriesTxt0 = conf.series.length
        ? conf.series.map(function (s) { return s.name; }).join('、')
        : '未选择曲线';
      svgTitle(svg, chartLabel + '（' + rangeTxt0 + '）',
        '序列：' + seriesTxt0 + '；纵轴自下而上 ' + (conf.axis[2] || '') + ' 至 ' + (conf.axis[0] || ''));
      [5, 75, 145].forEach(function (y) {
        var g = document.createElementNS(NS, 'line');
        g.setAttribute('x1', '0');
        g.setAttribute('x2', '600');
        g.setAttribute('y1', String(y));
        g.setAttribute('y2', String(y));
        g.setAttribute('class', 'hc-grid');
        svg.appendChild(g);
      });
      var rows = conf.series.map(function (s) {
        var vals = histValues(s.hist);
        var arr = [];
        for (var i = 0; i < 40; i++) {
          var v = vals && vals[i] != null && !isNaN(vals[i]) ? Number(vals[i]) : null;
          arr.push(v);
        }
        return arr;
      });
      hc._rows = rows;
      var lo = conf.min, hi = conf.max;
      function pointAt(v, i) {
        var vv = Math.max(lo, Math.min(hi, v));
        var x = (i / 39) * 600;
        var y = 145 - ((vv - lo) / (hi - lo)) * 140;
        return [x, Math.max(5, Math.min(145, y))];
      }
      var lineSegs = rows.map(function (vals) {
        return chartSegments(vals, 40, function (v, i) { return pointAt(v, i); });
      });
      var areaMode = conf.fill === 'all' ? 'all' : (conf.fill ? 'first' : 'none');
      var areaDefs = null;
      if (areaMode !== 'none') {
        areaDefs = document.createElementNS(NS, 'defs');
        svg.appendChild(areaDefs);
      }
      // 阈值虚线：与硬盘行同一套写法（HTML 覆盖层，避免 preserveAspectRatio=none 把文字拉变形）
      var plotEl = $('.hc-plot', hc);
      var thrEl = plotEl ? $('.hc-thr', plotEl) : null;
      if (conf.warnLine && conf.warnLine.v != null && isFinite(conf.warnLine.v)) {
        var wl = Math.max(lo, Math.min(hi, Number(conf.warnLine.v)));
        var wy = Math.max(5, Math.min(145, 145 - ((wl - lo) / (hi - lo || 1)) * 140));
        var pctTop = (wy / 150) * 100;
        if (!thrEl && plotEl) {
          thrEl = document.createElement('div');
          thrEl.className = 'hc-thr';
          thrEl.innerHTML = '<i></i>';
          plotEl.appendChild(thrEl);
        }
        if (thrEl) {
          thrEl.hidden = false;
          thrEl.style.top = pctTop.toFixed(2) + '%';
          thrEl.classList.toggle('is-low', pctTop < 26);
          var wl2 = thrEl.querySelector('i');
          if (wl2) wl2.textContent = conf.warnLine.label;
        }
      } else if (thrEl) {
        thrEl.hidden = true;
      }
      // 先画全部面积、再画线，避免后一条曲线的面积压住前一条线
      // 面积一律用自上而下渐隐的渐变（与硬盘行、传感页同一口径），不再平涂
      lineSegs.forEach(function (segs, idx) {
        if (!segs.length) return;
        if (areaMode === 'none' || (areaMode === 'first' && idx > 0)) return;
        var s = conf.series[idx];
        var gid = 'hc-g-' + name + '-' + idx;
        svgGradient(areaDefs, gid, s.color, s.sensorLabel ? .20 : .22);
        segs.forEach(function (pts) {
          var area = document.createElementNS(NS, 'path');
          area.setAttribute('d', segAreaD(pts, 145));
          area.setAttribute('class', 'hc-area' + (s.sensorLabel ? ' is-sens' : ''));
          area.setAttribute('fill', 'url(#' + gid + ')');
          if (s.sensorLabel) area.setAttribute('data-sens-label', s.sensorLabel);
          if (s.sensorCat) area.setAttribute('data-sens-series-cat', s.sensorCat);
          svg.appendChild(area);
        });
      });
      lineSegs.forEach(function (segs, idx) {
        var s = conf.series[idx];
        segs.forEach(function (pts) {
          var line = document.createElementNS(NS, 'path');
          line.setAttribute('d', segPathD(pts));
          line.setAttribute('class', 'hc-line');
          line.style.stroke = s.color;
          if (s.sensorLabel) line.setAttribute('data-sens-label', s.sensorLabel);
          if (s.sensorCat) line.setAttribute('data-sens-series-cat', s.sensorCat);
          svg.appendChild(line);
          if (pts.length === 1) {
            var dot = document.createElementNS(NS, 'circle');
            dot.setAttribute('cx', pts[0][0].toFixed(1));
            dot.setAttribute('cy', pts[0][1].toFixed(1));
            dot.setAttribute('r', '3');
            dot.style.fill = s.color;
            if (s.sensorLabel) dot.setAttribute('data-sens-label', s.sensorLabel);
            if (s.sensorCat) dot.setAttribute('data-sens-series-cat', s.sensorCat);
            svg.appendChild(dot);
          }
        });
      });
      // 传感页：曲线止于最后一个采样点，不画右端实时点 / 脉冲环（与概览、CPU 等折线图一致）
      $$('.hc-y span', hc).forEach(function (sp, i) {
        if (conf.axis[i] != null) sp.textContent = conf.axis[i];
      });
      var times = histTimes();
      $$('.hc-x span', hc).forEach(function (sp, i) {
        var idx = i === 0 ? 0 : (i === 1 ? 19 : 39);
        if (conf.live && i === 2) sp.textContent = '此刻';
        else sp.textContent = (times && times[idx] != null) ? timeLabel(state.historyRange, times[idx]) : '—';
      });
      // 传感页：无数据 / 全部隐藏时的空态提示与高亮延续
      if (conf.live) updateSensChartEmpty(conf);
      // aria-label 与 <title> 同源：图名 + 时间范围 + 序列清单
      if (hc.getAttribute('role') !== 'img') hc.setAttribute('role', 'img');
      var hcAria = chartLabel + '，' + rangeTxt0 + '，' + seriesTxt0;
      if (hc.getAttribute('aria-label') !== hcAria) hc.setAttribute('aria-label', chartLabel + '，' + rangeTxt0 + '，' + seriesTxt0);
      updateHeroStats(hc, conf, conf.series.map(function (s) { return histStats(s.hist); }));
    });
  }

  function updateSensChartEmpty(conf) {
    var emptyEl = byId('sensChartEmpty');
    if (!emptyEl) return;
    var sModel = buildSensModel();
    if (!sModel.all.length) {
      var sensOff = !!(state.snapshot && state.snapshot.sensors && state.snapshot.sensors.disabled);
      setTextEl(emptyEl, sensOff ? '已在设置中关闭温度与风扇采集' : '本机没有可读的温度传感器');
      if (emptyEl.hidden) emptyEl.hidden = false;
    } else if (!sModel.entries.length) {
      if (!emptyEl.hidden) emptyEl.hidden = true;
    } else if (!conf.series.length) {
      setTextEl(emptyEl, '已隐藏全部曲线，在下方重新点选');
      if (emptyEl.hidden) emptyEl.hidden = false;
    } else if (!emptyEl.hidden) {
      emptyEl.hidden = true;
    }
    applySensHi();
  }

  function updateHeroStats(hc, conf, stats) {
    var pageEl = hc.closest ? hc.closest('.page') : null;
    var scope = pageEl || document;
    $$('[data-stat]', scope).forEach(function (el) {
      var which = el.dataset.stat;
      var val = null;
      if (which === 'min') val = stats[0] ? stats[0].min : null;
      else if (which === 'avg') val = stats[0] ? stats[0].avg : null;
      else if (which === 'avg1') val = stats[1] ? stats[1].avg : null;
      else if (which === 'peak') val = stats[0] ? stats[0].max : null;
      else if (which === 'peak1') val = stats[1] ? stats[1].max : null;
      setTextEl(el, (val == null) ? '—' : conf.fmt(val));
    });
  }

  function flushVisibleCharts() {
    Object.keys(heroCharts).forEach(function (name) {
      if (!heroDirty[name]) return;
      var hc = heroCharts[name];
      var pageEl = hc && hc.closest ? hc.closest('.page') : null;
      if (!pageEl || pageEl.dataset.page === state.currentPage) drawHeroCharts(name);
    });
    if (microDirty && state.currentPage === 'overview') drawMicroCharts(false);
  }

  // ---------- 数据加载 ----------

  function refreshHistoryErrorUi() {
    if (state.snapshot && !state.snapshot.loading) updatePageHeader(snapCtx(state.snapshot));
    if (state.currentPage === 'overview') renderOvTrend();
    else if (state.currentPage === 'sensors' && state.snapshot && !state.snapshot.loading) {
      renderSensors(snapCtx(state.snapshot));
    }
  }

  function loadHistory(range) {
    if (state.historyLoading && state.historyRequestedRange === range) return;
    state.historyRequestedRange = range;
    state.historyLoading = true;
    var token = ++historyToken;
    api('api/history?range=' + encodeURIComponent(range)).then(function (data) {
      if (token !== historyToken) return;
      state.historyLoading = false;
      var hadError = !!state.historyError;
      state.historyError = '';
      if (state.historyRange !== range) return;
      // 数据指纹：忽略每次都会变的 now，只看会被页面消费的字段；未变时跳过重画
      var sig = JSON.stringify({
        range: data.range,
        times: data.times,
        series: data.series,
        sensor_series: data.sensor_series,
        enough: data.enough,
        coverage_seconds: data.coverage_seconds,
        range_seconds: data.range_seconds
      });
      var unchanged = !hadError && state.history && state.historySig === sig;
      state.history = data;
      state.historyAt = Date.now();
      state.historySig = sig;
      if (unchanged) return;
      drawMicroCharts(false);
      drawHeroCharts();
      if (state.currentPage === 'overview') renderOvTrend();
      else if (state.currentPage === 'sensors' && state.snapshot && !state.snapshot.loading) {
        renderSensors(snapCtx(state.snapshot));
      }
      if (state.snapshot && !state.snapshot.loading) updatePageHeader(snapCtx(state.snapshot));
      refreshDrawerLive(true);
    }).catch(function (err) {
      if (token !== historyToken) return;
      state.historyLoading = false;
      state.historyError = (err && err.message) || '请求失败';
      refreshHistoryErrorUi();
    });
  }

  function selectRange(range) {
    if (!range) return;
    var changed = state.historyRange !== range;
    state.historyRange = range;
    currentRange = range;
    state.history = null;
    state.historySig = '';
    state.historyError = '';
    historyToken++;
    state.historyLoading = false;
    state.historyAt = 0;
    syncRangeControls(false);
    drawMicroCharts(false);
    drawHeroCharts();
    if (state.currentPage === 'overview') {
      if (changed) swapTrendChart();
      renderOvTrend();
    }
    loadHistory(range);
  }

  function maybeLoadHistory(force) {
    if (state.historyLoading) return;
    if (force || !state.history || Date.now() - state.historyAt > 10000) loadHistory(state.historyRange);
  }

  function alertRangeText(days) {
    if (Number(days) === 7) return '近 7 天';
    if (Number(days) === 90) return '近 90 天';
    if (Number(days) === 180) return '近 180 天';
    if (Number(days) === 365) return '近 1 年';
    return '近 30 天';
  }

  function alertPageSizeValue(v) {
    var n = Number(v);
    return ALERT_PAGE_SIZES.indexOf(n) !== -1 ? n : 50;
  }

  function initAlertRange() {
    var saved = null;
    try { saved = Number(localStorage.getItem('maibo-alert-range')); } catch (e) {}
    if (ALERT_RANGES.indexOf(saved) !== -1) state.alertRange = saved;
    var savedSize = null;
    try { savedSize = Number(localStorage.getItem('maibo-alert-page-size')); } catch (e) {}
    if (ALERT_PAGE_SIZES.indexOf(savedSize) !== -1) state.alertPageSize = savedSize;
  }

  function setAlertPageSize(size) {
    size = alertPageSizeValue(size);
    if (size === state.alertPageSize) return;
    state.alertPageSize = size;
    try { localStorage.setItem('maibo-alert-page-size', String(size)); } catch (e) {}
  }

  function syncAlertRangeControls(immediate) {
    var seg = byId('alertRangeSeg');
    if (!seg) return;
    $$('.seg', seg).forEach(function (b) {
      b.classList.toggle('on', Number(b.dataset.arange) === state.alertRange);
    });
    if (alertRangeLens) {
      var active = $('.seg.on', seg);
      if (active) alertRangeLens.set(active, !immediate);
    }
  }

  function setAlertRange(days) {
    days = Number(days);
    if (ALERT_RANGES.indexOf(days) === -1 || days === state.alertRange) return;
    state.alertRange = days;
    try { localStorage.setItem('maibo-alert-range', String(days)); } catch (e) {}
    state.alertsAt = 0;
    state.alertPage = 1;
    alertsToken++;
    state.alertsLoading = false;
    syncAlertRangeControls(false);
    // 只更新记录区：总览固定近 30 天口径，日历与规则不随记录范围变化
    renderAlertRecords();
    if (state.currentPage === 'alerts' && state.snapshot && !state.snapshot.loading) {
      updatePageHeader(snapCtx(state.snapshot));
    }
    loadAlerts({ page: 1, limit: state.alertPageSize });
  }

  function loadAlerts(opts) {
    opts = opts || {};
    if (state.alertsLoading) return;
    var days = state.alertRange;
    var size = alertPageSizeValue(opts.limit != null ? opts.limit : state.alertPageSize);
    state.alertPageSize = size;
    var page = Math.max(1, Math.floor(Number(opts.page != null ? opts.page : state.alertPage) || 1));
    var offset = (page - 1) * size;
    state.alertsLoading = true;
    state.alertsLoadingAt = Date.now();
    state.alertsError = '';
    state.alertsErrorAt = 0;
    var token = ++alertsToken;
    renderAlertRecords();
    if (state.currentPage === 'alerts' && state.snapshot && !state.snapshot.loading) {
      updatePageHeader(snapCtx(state.snapshot));
    }
    var url = 'api/alerts?days=' + encodeURIComponent(days) + '&limit=' + size + '&offset=' + offset;
    var f = state.alertFilter || { cat: '', year: '', month: '' };
    if (f.month) url += '&month=' + encodeURIComponent(f.month);
    else if (f.year) url += '&year=' + encodeURIComponent(f.year);
    var fRules = alertFilterRules(f.cat);
    if (fRules.length) url += '&rule=' + encodeURIComponent(fRules.join(','));
    if (state.alertOnlyCall) url += '&call=1';
    api(url).then(function (data) {
      if (token !== alertsToken) return;
      if (state.alertRange !== days) return;
      state.alertsLoading = false;
      var total = (data.filtered_total != null)
        ? Number(data.filtered_total)
        : ((data.summary && data.summary.total != null)
          ? Number(data.summary.total) : ((data.events || []).length + offset));
      var pages = Math.max(1, Math.ceil(total / size));
      if (page > pages) {
        state.alertPage = pages;
        loadAlerts({ page: pages, limit: size });
        return;
      }
      state.alertPage = page;
      state.alerts = data;
      state.alertsAt = Date.now();
      state.alertsError = '';
      state.alertsErrorAt = 0;
      state.alertsFilterKey = alertFilterKey();
      if (data.unread_count != null) {
        state.unreadCount = Number(data.unread_count) || 0;
        state.unreadAt = Date.now();
        updateBellUnread(state.unreadCount);
      }
      if (data.pending_count != null) {
        state.pendingCount = Number(data.pending_count) || 0;
        updateBellPending(state.pendingCount);
      }
      // 规则与规则统计只在真的变化时重绘，避免筛选切换时整块闪动
      var rulesChanged = false;
      if (data.rules && data.rules.length) {
        var rsig = JSON.stringify(data.rules);
        if (rsig !== state.rulesSig) {
          state.rules = data.rules;
          state.rulesSig = rsig;
          rulesChanged = true;
        }
      }
      if (data.rule_stats) {
        var ssig = ruleStatsSig(data.rule_stats);
        if (ssig !== state.ruleStatsSig) {
          state.ruleStats = ruleStatsMap(data.rule_stats);
          state.ruleStatsSig = ssig;
          rulesChanged = true;
        }
      }
      if (rulesChanged) {
        if (state.currentPage === 'alerts') renderRules(state.rules || data.rules || FALLBACK_RULES);
        if (settingsOpen) renderRuleEditor();
      }
      renderAlertRecords();
      updateAlertBlink();
      if (state.currentPage === 'alerts' && state.snapshot && !state.snapshot.loading) {
        updatePageHeader(snapCtx(state.snapshot));
      }
    }).catch(function (err) {
      if (token !== alertsToken) return;
      state.alertsLoading = false;
      state.alertsError = (err && err.message) || '请求失败';
      state.alertsErrorAt = Date.now();
      renderAlertRecords();
      if (state.currentPage === 'alerts' && state.snapshot && !state.snapshot.loading) {
        updatePageHeader(snapCtx(state.snapshot));
      }
    });
  }

  function maybeLoadAlerts(force) {
    if (state.alertsLoading) return;
    if (!force && state.alertsError && state.alertsErrorAt && Date.now() - state.alertsErrorAt < 15000) return;
    var stale = !state.alerts || state.alerts.days !== state.alertRange ||
      state.alertsFilterKey !== alertFilterKey() || (Date.now() - state.alertsAt > 30000);
    if (force || stale) loadAlerts({ page: state.alertPage, limit: state.alertPageSize });
  }

  function loadRulesMeta() {
    return api('api/rules').then(function (res) {
      if (res && res.rules && res.rules.length) {
        state.rules = res.rules;
        if (state.currentPage === 'alerts') renderRules(state.rules);
        renderRuleEditor();
      }
      if (res && res.admin !== undefined) state.admin = !!res.admin;
      renderSettingsState();
      return res;
    }).catch(function () { return null; });
  }

  function loadHeatmap(year, force) {
    if (year == null) year = state.heatmapYear || (state.heatmap && state.heatmap.year) || null;
    if (!year) year = new Date().getFullYear();
    if (!force && state.heatmap && Number(state.heatmap.year) === Number(year) &&
        Date.now() - state.heatmapAt < 30000 && !state.heatLoading) {
      renderHeatmap();
      renderHeatYearBtn();
      return;
    }
    var token = ++heatToken;
    state.heatLoading = true;
    state.heatError = '';
    state.heatErrorAt = 0;
    state.heatmapYear = Number(year);
    renderHeatmap();
    renderHeatYearBtn();
    api('api/alerts/heatmap?year=' + encodeURIComponent(year)).then(function (data) {
      if (token !== heatToken) return;
      state.heatLoading = false;
      state.heatError = '';
      state.heatErrorAt = 0;
      state.heatmap = data;
      state.heatmapYear = data.year;
      state.heatYears = data.years || state.heatYears || null;
      state.heatmapAt = Date.now();
      renderHeatmap();
      renderHeatYearBtn();
    }).catch(function (err) {
      if (token !== heatToken) return;
      state.heatLoading = false;
      state.heatError = (err && err.message) || '请求失败';
      state.heatErrorAt = Date.now();
      renderHeatmap();
      renderHeatYearBtn();
    });
  }

  function maybeLoadHeatmap(force) {
    if (state.currentPage !== 'alerts') return;
    if (!force && state.heatError && state.heatErrorAt && Date.now() - state.heatErrorAt < 30000) return;
    var year = state.heatmapYear || (state.heatmap && state.heatmap.year) || new Date().getFullYear();
    if (force || !state.heatmap || state.heatmap.year !== year || Date.now() - state.heatmapAt > 60000) {
      loadHeatmap(year, force);
    }
  }

  function selectHeatYear(year) {
    year = Number(year);
    if (!year || year === Number(state.heatmapYear)) return;
    state.heatmapYear = year;
    state.heatmap = null;
    state.heatmapAt = 0;
    state.heatError = '';
    state.heatErrorAt = 0;
    heatToken++;
    state.heatLoading = false;
    renderHeatmap();
    renderHeatYearBtn();
    loadHeatmap(year, true);
  }

  function renderAlertPager(total, pageSize, page) {
    var el = byId('alertPager');
    if (!el) return;
    total = Math.max(0, Number(total) || 0);
    if (!total) {
      if (!el.hidden) el.hidden = true;
      if (el._html !== '') { el.innerHTML = ''; el._html = ''; }
      return;
    }
    pageSize = alertPageSizeValue(pageSize);
    var pages = Math.max(1, Math.ceil(total / pageSize));
    page = Math.max(1, Math.min(pages, Number(page) || 1));
    var from = (page - 1) * pageSize + 1;
    var to = Math.min(total, page * pageSize);
    var opts = ALERT_PAGE_SIZES.map(function (n) {
      return '<option value="' + n + '"' + (n === pageSize ? ' selected' : '') + '>' + n + ' 条</option>';
    }).join('');
    var html =
      '<span class="apg-info">第 ' + from + '–' + to + ' 条 · 共 ' + total + ' 条</span>' +
      '<label class="apg-size">每页 <select id="alertPageSize" aria-label="每页显示条数">' + opts + '</select></label>' +
      '<span class="apg-nav">' +
        '<button type="button" class="apg-btn" data-alert-page="1"' + (page <= 1 ? ' disabled' : '') + '>首页</button>' +
        '<button type="button" class="apg-btn" data-alert-page="' + (page - 1) + '"' + (page <= 1 ? ' disabled' : '') + '>上一页</button>' +
        '<span class="apg-cur">' + page + ' / ' + pages + ' 页</span>' +
        '<button type="button" class="apg-btn" data-alert-page="' + (page + 1) + '"' + (page >= pages ? ' disabled' : '') + '>下一页</button>' +
        '<button type="button" class="apg-btn" data-alert-page="' + pages + '"' + (page >= pages ? ' disabled' : '') + '>末页</button>' +
      '</span>';
    if (el._html === html) {
      if (el.hidden) el.hidden = false;
      return;
    }
    el._html = html;
    el.hidden = false;
    replaceHTML(el, html);
  }

  function loadSettingsMeta() {
    api('api/settings').then(function (res) {
      // 刚写入设置后的几秒内以本地为准，避免在途的旧响应把开关拨回去
      if (res && res.settings && !state.settingsPending && Date.now() > state.settingsGuardUntil) {
        state.settings = res.settings;
        if (Date.now() < (state.themeGuardUntil || 0)) state.settings.theme = currentTheme();
        else adoptServerTheme(state.settings.theme);
      }
      if (res && res.alert_profiles) state.alertProfiles = res.alert_profiles;
      if (res && res.admin !== undefined) state.admin = !!res.admin;
      renderSettingsState();
    }).catch(function () {});
  }

  function scheduleSnapshot(delay) {
    if (snapshotTimer) clearTimeout(snapshotTimer);
    snapshotTimer = setTimeout(pollSnapshot, delay);
  }

  function refreshIntervalSec() {
    var s = state.settings || (state.snapshot && state.snapshot.settings) || {};
    var v = s.refresh_interval;
    return REFRESH_CHOICES.indexOf(v) !== -1 ? v : 2;
  }

  // 数据新鲜度：断线后页面仍显示上一次的读数，必须显式标记「已过期」，否则会被误读成实时值
  function setStale(on) {
    var body = document.body;
    if (!body) return;
    body.classList.toggle('is-stale', !!on);
    var bar = byId('staleBar');
    if (bar) bar.hidden = !on;
  }

  function pollSnapshot() {
    if (state.hidden) return;
    if (state.polling) return;
    state.polling = true;
    api('api/snapshot').then(function (snap) {
      state.polling = false;
      if (state.hidden) return;
      var wasOffline = state.offline;
      state.offline = false;
      var staleAfter = Math.max(20, refreshIntervalSec() * 3);
      var snapStale = !snap.loading && snap.ts != null &&
        (Date.now() / 1000 - Number(snap.ts)) > staleAfter;
      if (snapStale && !state.stale && !wasOffline) {
        showFlash('数据未及时更新，正在重试');
      }
      state.stale = snapStale;
      if (snapStale) setStale(true);
      else setStale(false);
      state.snapshot = snap;
      if (snap.loading) {
        renderLoading();
        scheduleSnapshot(600);
        return;
      }
      if (snap.alerts && snap.alerts.rule_stats) state.ruleStats = ruleStatsMap(snap.alerts.rule_stats);
      if (!state.settingsPending && snap.settings && Date.now() > state.settingsGuardUntil) {
        state.settings = snap.settings;
        if (Date.now() < (state.themeGuardUntil || 0)) state.settings.theme = currentTheme();
        else adoptServerTheme(state.settings.theme);
      }
      renderSnapshot(snap);
      if (wasOffline) {
        showFlash('连接已恢复');
        // 断线期间的历史可能有缺口，恢复后强制重拉一次
        maybeLoadHistory(true);
        loadSettingsMeta();
        maybeLoadAlerts(true);
      }
      maybeLoadHistory(false);
      maybeLoadAlerts(false);
      refreshDrawerLive(false);
      if (state.currentPage === 'alerts') maybeLoadHeatmap(false);
      scheduleSnapshot(refreshIntervalSec() * 1000);
    }).catch(function () {
      state.polling = false;
      if (state.hidden) return;
      if (!state.offline) {
        state.offline = true;
        showFlash('与服务的连接中断，正在重试');
      }
      setStale(true);
      setText('brandSub', '连接中断 · 正在重试');
      scheduleSnapshot(Math.min(refreshIntervalSec(), 2) * 1000);
    });
  }

  function nudgeSnapshot() {
    if (snapshotTimer) clearTimeout(snapshotTimer);
    snapshotTimer = setTimeout(pollSnapshot, 200);
  }

  // ---------- 快照上下文 ----------

  function snapCtx(snap) {
    snap = snap || {};
    var alerts = snap.alerts || {};
    return {
      snap: snap,
      host: snap.host || {},
      cpu: snap.cpu || {},
      mem: snap.memory || {},
      storage: snap.storage || {},
      net: snap.network || {},
      sensors: snap.sensors || {},
      gpu: snap.gpu || {},
      npu: snap.npu || {},
      procs: snap.processes || {},
      boxes: snap.containers || {},
      services: snap.services || {},
      ports: snap.ports || [],
      alerts: alerts,
      summary: alerts.summary || {},
      worth: alerts.worth || [],
      recent: alerts.recent || [],
      daily: alerts.daily || [],
      caps: snap.capabilities || [],
      settings: snap.settings || {},
      totals: snap.totals || {},
      judgment: snap.judgment || null
    };
  }

  function containersHidden(snap) {
    if (!snap || snap.loading) return false;
    var c = snap.containers;
    if (!c) return false;
    if (c.available) return false;
    if (c.disabled) return false;
    var err = c.error || '';
    if (!err || err === '尚未读取') return false;
    return true;
  }

  function buildMeta(id, ctx) {
    var h = ctx.host, cpu = ctx.cpu, mem = ctx.mem, st = ctx.storage, net = ctx.net;
    var se = ctx.sensors, ct = ctx.boxes, sv = ctx.services, pr = ctx.procs, s = ctx.summary;
    var model = h.cpu_model || 'CPU';
    var cores = h.cores || 0, threads = h.threads || 0;
    if (id === 'overview') {
      var up = fmtUptimeLong(h.uptime);
      var obs = ctx.totals ? ctx.totals.observed_runtime_seconds : null;
      return [
        fmtDateTime(ctx.snap.ts || (Date.now() / 1000)),
        model,
        cores ? cores + ' 核' : '',
        h.mem_total ? fmtBytes(h.mem_total) : '',
        (up && up !== '—') ? '本次开机 ' + up : '',
        obs != null ? '累计观测 ' + fmtUptimeLong(obs) : ''
      ].filter(Boolean).join(' · ');
    }
    if (id === 'cpu') {
      var load0 = cpu.load && cpu.load[0] != null ? '负载 ' + Number(cpu.load[0]).toFixed(2) : '';
      var cpuUp = fmtUptimeLong(h.uptime);
      return [model, cores ? cores + ' 核 ' + threads + ' 线程' : '', '当前 ' + fmtPct0(cpu.pct), load0,
        (cpuUp && cpuUp !== '—') ? '本次开机 ' + cpuUp : ''].filter(Boolean).join(' · ');
    }
    if (id === 'memory') {
      return ['共 ' + fmtBytes(mem.total), '已用 ' + fmtBytes(mem.used), '可用 ' + fmtBytes(mem.available)].join(' · ');
    }
    if (id === 'storage') {
      var vols = (st.volumes || []).filter(function (v) { return v.kind !== 'system'; });
      var tot = 0, usd = 0;
      vols.forEach(function (v) { tot += v.total || 0; usd += v.used || 0; });
      var parts = [vols.length + ' 个存储空间'];
      if (tot > 0) parts.push('共 ' + fmtBytes(tot));
      if (tot > 0) parts.push('已用 ' + fmtPct1(usd / tot * 100));
      var arrs = st.arrays || [];
      var deg = arrs.filter(function (a) { return a.degraded; }).length;
      if (deg) parts.push(deg + ' 个阵列降级');
      var syncing = arrs.filter(function (a) { return a.sync && a.sync.action; });
      if (syncing.length) parts.push(syncing.length + ' 个' + syncLabel(syncing[0].sync.action));
      return parts.join(' · ');
    }
    if (id === 'network') {
      var ifs = net.interfaces || [];
      var aggs = ifs.filter(function (i) { return i.aggregate !== false; });
      var names = aggs.filter(function (i) { return i.connected; }).map(function (i) { return i.name; });
      var shown = names.slice(0, 3).join(' / ') + (names.length > 3 ? ' 等' : '');
      var cnt = net.interface_count != null ? net.interface_count : aggs.length;
      var partsNet = [
        (net.online_count || 0) + ' 个接口在线' + (shown ? '（' + shown + '）' : ''),
        '合计 ' + fmtRate(net.rx_mbps) + ' ↓'
      ];
      if (ifs.length > cnt) partsNet.push('共 ' + ifs.length + ' 张网卡');
      return partsNet.join(' · ');
    }
    if (id === 'sensors') {
      if (se.disabled) return '已在设置中关闭温度与风扇采集';
      var sm = buildSensModel(ctx);
      var parts = [];
      if (sm.entries.length) parts.push('核心 ' + sm.entries.length + ' 项');
      if (sm.drives.length) parts.push('硬盘 ' + sm.drives.length + ' 块');
      if ((se.fans || []).length) parts.push(se.fans.length + ' 个风扇');
      return parts.length ? parts.join(' · ') : '未检测到温度传感器';
    }
    if (id === 'gpu' || id === 'npu') {
      var acc = id === 'gpu' ? ctx.gpu : ctx.npu;
      var aname = id === 'gpu' ? 'GPU' : 'NPU';
      if (!acc || !acc.available) return '本机没有检测到 ' + aname;
      var aitems = acc.items || [];
      var ap = [aitems.length + ' 个设备'];
      if (aitems[0] && aitems[0].model) ap.push(aitems[0].model);
      if (acc.busy != null) ap.push('利用率 ' + fmtPct0(acc.busy));
      else if (acc.busy_supported) ap.push('利用率读取中');
      else ap.push('驱动未提供利用率');
      if (acc.temp_c != null) ap.push(fmtTemp(acc.temp_c));
      return ap.join(' · ');
    }
    if (id === 'containers') {
      if (ct.disabled) return '已在设置中关闭容器采集';
      return [(ct.running || 0) + ' 个容器运行中', (sv.count || 0) + ' 个系统服务', (pr.total || 0) + ' 个进程'].join(' · ');
    }
    if (id === 'alerts') {
      var arTxt = alertRangeText(state.alertRange);
      var fullA = (state.alerts && state.alerts.days === state.alertRange) ? state.alerts : null;
      var asum = fullA ? (fullA.summary || {}) : ((state.alertRange === 30 && ctx.alerts && ctx.alerts.summary) ? ctx.alerts.summary : null);
      if (asum) return ['持续中与近 24 小时 ' + (asum.worth_count || 0) + ' 条', arTxt + ' ' + (asum.total || 0) + ' 条'].join(' · ');
      return arTxt + ' · 正在读取告警记录…';
    }
    return '';
  }

  // ---------- 全局框架渲染 ----------

  function renderLoading() {
    setText('brandSub', '正在读取本机数据…');
    setText('pageMeta', '正在读取本机数据…');
  }

  function updateNav(ctx) {
    var hidden = containersHidden(ctx.snap);
    var cbtn = byId('navContainers');
    var changed = false;
    if (cbtn && cbtn.hidden !== hidden) { cbtn.hidden = hidden; changed = true; }
    if (hidden && state.currentPage === 'containers') {
      showPage('overview');
      return;
    }
    if (changed && navLens) navLens.refresh();
  }

  function osDisplayName(h) {
    h = h || {};
    if (h.fnos_version) return 'fnOS ' + h.fnos_version;
    return h.os_name || 'fnOS';
  }

  function renderChrome(ctx) {
    var h = ctx.host;
    if (h && h.cpu_model) {
      setText('brandSub', [
        (h.cores ? h.cores + ' 核 ' + (h.threads || h.cores) + ' 线程' : ''),
        h.mem_total ? fmtBytes(h.mem_total) : '',
        osDisplayName(h)
      ].filter(Boolean).join(' · '));
    }
    updateNav(ctx);
    syncMainWidth();

    if (ctx.alerts && ctx.alerts.unread_count != null) {
      // 刚操作过已读时以本地为准，避免在途旧快照把未读数拨回去
      if (Date.now() - state.unreadAt > 3000) {
        state.unreadCount = Number(ctx.alerts.unread_count) || 0;
      }
    }
    if (ctx.alerts && ctx.alerts.pending_count != null) {
      state.pendingCount = Number(ctx.alerts.pending_count) || 0;
    }
    updateBellPending(state.pendingCount);
    updateBellUnread(state.unreadCount);
    updateAlertBlink();
    handleRecovered(ctx.alerts);
    maybeShowAlertModal(ctx.alerts);

    // 页脚
    var foot = [];
    if (ctx.boxes.available) foot.push((ctx.boxes.running || 0) + ' 个容器');
    foot.push((ctx.procs.total || 0) + ' 个进程');
    if (ctx.services.available) foot.push((ctx.services.count || 0) + ' 个系统服务');
    setText('footLeft', foot.join(' · '));

    updatePageHeader(ctx);
  }

  function updatePageHeader(ctx) {
    var id = state.currentPage;
    setText('pageTitle', PAGE_TITLES[id] || '概览');
    var meta = ctx && ctx.snap && !ctx.snap.loading ? buildMeta(id, ctx) : '正在读取本机数据…';
    var metaEl = byId('pageMeta');
    if (metaEl && state.historyError && id !== 'alerts' && ctx && ctx.snap && !ctx.snap.loading) {
      var metaHtml = esc(meta) + ' · <span class="meta-err">历史数据读取失败：' + esc(state.historyError) +
        '</span> <button type="button" class="link" data-retry-history>重试</button>';
      if (metaEl._metaHtml !== metaHtml) {
        metaEl._metaHtml = metaHtml;
        replaceHTML(metaEl, metaHtml);
      }
    } else {
      if (metaEl) metaEl._metaHtml = '';
      setText('pageMeta', meta);
    }
    document.title = (PAGE_TITLES[id] || '概览') + ' · 脉搏 Maibo';
  }

  // ---------- 概览页 ----------

  function tempPos(v) {
    if (v == null || isNaN(v)) return null;
    return clamp((Number(v) - 20) / 70 * 100, 0, 100);
  }

  function renderTempBand(ids, cur, min, max) {
    var trackEl = byId(ids.track);
    var rangeEl = byId(ids.range);
    var curEl = byId(ids.cur);
    var txtEl = byId(ids.rangeTxt);
    var hasCur = cur != null && !isNaN(cur);
    var hasMin = min != null && !isNaN(min);
    var hasMax = max != null && !isNaN(max);
    var hasRange = hasMin && hasMax;
    var alarm = tempLimits().cpu.warn;
    if (curEl) {
      if (hasCur) {
        setHidden(curEl, false);
        setStyleIf(curEl, 'left', tempPos(cur).toFixed(2) + '%');
      } else {
        setHidden(curEl, true);
      }
      var curHot = hasCur && Number(cur) >= alarm;
      if (curEl.classList.contains('is-hot') !== curHot) curEl.classList.toggle('is-hot', hasCur && Number(cur) >= alarm);
    }
    if (rangeEl) {
      if (hasRange) {
        var lo = Math.min(Number(min), Number(max));
        var hi = Math.max(Number(min), Number(max));
        var l = tempPos(lo);
        var r = tempPos(hi);
        setHidden(rangeEl, false);
        setStyleIf(rangeEl, 'left', l.toFixed(2) + '%');
        setStyleIf(rangeEl, 'width', Math.max(1.5, r - l).toFixed(2) + '%');
      } else {
        setHidden(rangeEl, true);
      }
    }
    if (txtEl) {
      if (hasRange) {
        var tLo = Math.min(Number(min), Number(max));
        var tHi = Math.max(Number(min), Number(max));
        setTextEl(txtEl, Math.abs(tHi - tLo) < 0.05
          ? ('今日区间 ' + fmtTemp(tLo) + ' · 暂无波动')
          : ('今日区间 ' + fmtTemp(tLo) + ' – ' + fmtTemp(tHi)));
      } else {
        setTextEl(txtEl, '今日区间 · 数据积累中');
      }
    }
    var alarmTxt = byId('tbAlarmTxt');
    var alarmTxtVal = fmtNum(alarm, 0) + '°C 告警';
    if (alarmTxt && alarmTxt.textContent !== alarmTxtVal) { if (alarmTxt) alarmTxt.textContent = fmtNum(alarm, 0) + '°C 告警'; }
    var alarmEl = byId('tbAlarm');
    if (alarmEl) {
      var ap = tempPos(alarm);
      var alarmRight = (ap == null ? 0 : Math.max(0, 100 - ap)).toFixed(2) + '%';
      var acache = alarmEl._styleCache || (alarmEl._styleCache = {});
      if (acache.right !== alarmRight) { acache.right = alarmRight; alarmEl.style.right = alarmRight; }
    }
    if (trackEl) {
      var bits = [];
      if (hasCur) bits.push('当前 ' + fmtTemp(cur));
      if (hasRange) bits.push('今日区间 ' + fmtTemp(Math.min(Number(min), Number(max))) + ' 至 ' + fmtTemp(Math.max(Number(min), Number(max))));
      bits.push('告警线 ' + fmtNum(alarm, 0) + ' 摄氏度，范围 20 至 90 摄氏度');
      setAttrIf(trackEl, 'aria-label', 'CPU 温度：' + bits.join('，'));
    }
  }

  function primaryIface(ifs) {
    if (!ifs || !ifs.length) return null;
    var list = ifs.filter(function (i) { return i.aggregate !== false; });
    if (!list.length) list = ifs.slice();
    var sorted = list.sort(function (a, b) {
      var ca = a.connected ? 1 : 0, cb = b.connected ? 1 : 0;
      if (ca !== cb) return cb - ca;
      var sa = a.speed_mbps || 0, sb = b.speed_mbps || 0;
      if (sa !== sb) return sb - sa;
      return ((b.rx_mbps || 0) + (b.tx_mbps || 0)) - ((a.rx_mbps || 0) + (a.tx_mbps || 0));
    });
    return sorted[0];
  }

  function renderAccelOverview(kind, ctx) {
    var isGpu = kind === 'gpu';
    var card = byId(isGpu ? 'ovGpuCard' : 'ovNpuCard');
    if (!card) return;
    var acc = isGpu ? ctx.gpu : ctx.npu;
    var items = (acc && acc.available && acc.items) ? acc.items : [];
    setHidden(card, !items.length);
    if (!items.length) return;
    var pre = isGpu ? 'ovGpu' : 'ovNpu';
    var busy = acc.busy;
    setText(pre + 'Num', String(Math.round(num0(busy))));
    var noteBits = [];
    if (items.length > 1) noteBits.push(items.length + ' 个设备');
    if (items[0] && items[0].model) noteBits.push(items[0].model);
    setText(pre + 'Note', noteBits.join(' · '));
    var ram = acc.ram || {};
    var memTxt = ram.used != null ? fmtBytes(ram.used)
      : (ram.total != null ? fmtBytes(ram.total) : fmtBytes(0));
    setText(pre + 'Mem', memTxt);
    var memEl = byId(pre + 'Mem');
    if (memEl) {
      setAttrIf(memEl, 'title', (ram.used != null && ram.total != null)
        ? ('已用 ' + fmtBytes(ram.used) + ' / 共 ' + fmtBytes(ram.total))
        : '驱动未提供完整读数');
    }
    setText(pre + 'Temp', fmtTemp(acc.temp_c));
    var ovTempEl = byId(pre + 'Temp');
    if (ovTempEl) {
      var ovTempHot = coreTempOver(acc.temp_c);
      if (ovTempEl.classList.contains('is-hot') !== ovTempHot) ovTempEl.classList.toggle('is-hot', ovTempHot);
      setAttrIf(ovTempEl, 'title', ovTempHot ? ('超过温度阈值 ' + fmtNum(tempLimits().cpu.warn, 0) + '°C') : '');
    }
    setText(pre + 'Freq', acc.freq_mhz != null ? fmtNum(acc.freq_mhz, 0) + ' MHz' : '—');
    setText(pre + 'Dev', items.length + ' 个');
  }

  // 系统结论里的失败服务（仅 source=service）也属于「值得关注」，
  // 避免上方显示 N 项留意、下方却说暂无值得关注
  function worthServiceItems(ctx) {
    var j = ctx.judgment || {};
    return (j.watch || []).filter(function (it) {
      return it && it.source === 'service' && it.id;
    });
  }

  function worthServiceRowHtml(it) {
    var unit = it.subject || it.id || '';
    var title = it.title || it.rule_name || '系统服务异常';
    var desc = it.detail || unit;
    var locked = state.admin === false;
    var ign = '<button type="button" class="row-ign" data-service-ignore="' + esc(String(it.id)) + '"' +
      (locked ? ' disabled title="仅管理员可以忽略失败服务"'
        : ' title="不再在系统结论与值得关注中显示（可在设置 → 通用中恢复）"') +
      ' aria-label="忽略系统服务异常：' + esc(unit) + '">忽略</button>';
    return '<div class="row" role="button" tabindex="0" data-answer-svc="' + esc(String(it.id)) + '"' +
      ' aria-label="' + esc(title + (desc ? ' ' + desc : '') + '，查看服务详情') + '">' +
      '<span class="chip c-gray"><svg class="ic" aria-hidden="true"><use href="#i-gear"/></svg></span>' +
      '<span class="rt"><span class="rtitle">' + esc(title) + '</span>' +
      (desc ? '<span class="rdesc">' + esc(desc) + '</span>' : '') + '</span>' +
      '<span class="rside"><span class="tag">系统服务</span>' + ign + '</span></div>';
  }

  // 概览「值得关注」：持续中与近 24 小时的告警事件 + 系统结论里的失败服务（最多 4 条）
  function renderWorth(ctx) {
    var s = ctx.summary || {};
    var worth = ctx.worth || [];
    var svcWorth = worthServiceItems(ctx);
    var allBtn = byId('worthAll');
    if (allBtn) {
      setHTMLCachedEl(allBtn, '查看全部' + ((s.total || 0) > 0 ? ' ' + (s.total || 0) + ' 条' : '') +
        ' <svg class="ic" aria-hidden="true"><use href="#i-chev"/></svg>');
    }
    var rows = byId('worthRows');
    if (!rows) return;
    if (!worth.length && !svcWorth.length) {
      setHTMLCached('worthRows', '<div class="row" style="cursor:default">' +
        '<span class="chip c-gray"><svg class="ic" aria-hidden="true"><use href="#i-rings"/></svg></span>' +
        '<span class="rt"><span class="rtitle">暂无值得关注的事件</span>' +
        '<span class="rdesc">系统平稳。' + currentRules().length + ' 条内置规则达到阈值后会出现在这里。</span></span></div>');
      return;
    }
    var now = ctx.snap.ts || Math.floor(Date.now() / 1000);
    var worthHtml = worth.slice(0, 4).map(function (ev) {
      var v = ruleVisual(ev.rule);
      var ongoing = ev.status === 'ongoing';
      var badge = ongoing ? '持续中' : fmtDurationShort(ev.duration_seconds);
      return '<div class="row" role="button" tabindex="0" data-entity="' + esc(ent('alert', ev.id)) + '">' +
        '<span class="chip ' + v.cls + '"><svg class="ic" aria-hidden="true"><use href="#' + v.icon + '"/></svg></span>' +
        '<span class="rt"><span class="rtitle">' + esc(ev.title || ruleNameById(ev.rule)) +
        ' <span class="count">' + esc(badge) + '</span>' + ackBadgeHtml(ev) + '</span>' +
        '<span class="rdesc">' + esc(ev.detail || '') + '</span></span>' +
        '<span class="rside"><span class="nowv">峰值 ' + esc(fmtRuleVal(ev.peak, ev.unit)) + '</span>' +
        '<span class="tag">' + esc(alertKindLabel(ev)) + '</span>' +
        '<span class="time">' + esc(timeAgo(ev.started_at, now)) + '</span></span></div>';
    }).join('');
    if (worth.length < 4 && svcWorth.length) {
      worthHtml += svcWorth.slice(0, 4 - worth.length).map(worthServiceRowHtml).join('');
    }
    setHTMLCached('worthRows', worthHtml);
  }

  function renderOvTemp(ctx) {
    var se = ctx.sensors, st = ctx.storage;
    // 温度与风扇
    var lim = tempLimits();
    var cpuTemp = se.cpu_package != null ? se.cpu_package : se.cpu_max;
    setText('ovTempNum', cpuTemp != null ? String(Math.round(cpuTemp)) : '—');
    var ovNum = byId('ovTempNum');
    if (ovNum) {
      var cpuHot = cpuTemp != null && Number(cpuTemp) >= lim.cpu.warn;
      if (ovNum.classList.contains('is-hot') !== cpuHot) ovNum.classList.toggle('is-hot', cpuHot);
      var cpuTip = cpuHot ? ('超过温度阈值 ' + fmtNum(lim.cpu.warn, 0) + '°C')
        : (se.disabled ? '已在设置中关闭温度与风扇采集' : '');
      if (ovNum.title !== cpuTip) {
        ovNum.title = cpuHot ? ('超过温度阈值 ' + fmtNum(lim.cpu.warn, 0) + '°C')
        : (se.disabled ? '已在设置中关闭温度与风扇采集' : '');
      }
    }
    var disks = (ctx.storage && ctx.storage.disks) || [];
    var diskMax = se.disk_max, diskAlert = false;
    disks.forEach(function (d) {
      if (d.temp_c != null && !isNaN(d.temp_c) && (diskMax == null || Number(d.temp_c) > Number(diskMax))) {
        diskMax = d.temp_c;
      }
      if (diskTempTier(d)) diskAlert = true;
    });
    if (!disks.length) {
      (se.items || []).forEach(function (it) {
        if (!it || (it.kind !== 'disk' && it.kind !== 'nvme')) return;
        var fd = { name: it.disk || it.label || '', temp_c: it.temp_c, rotational: it.kind === 'disk' };
        if (diskTempTier(fd)) diskAlert = true;
      });
    }
    setText('ovTempDisk', fmtTemp(diskMax));
    var ovDisk = byId('ovTempDisk');
    if (ovDisk) {
      if (ovDisk.classList.contains('is-hot') !== diskAlert) ovDisk.classList.toggle('is-hot', diskAlert);
      setAttrIf(ovDisk, 'title', diskAlert ? '有硬盘温度超过阈值，详见存储页或传感页' : '');
    }
    setText('ovTempPeak', fmtTemp(st.today_temp_max));
    var ovPeak = byId('ovTempPeak');
    if (ovPeak) {
      var peakHot = st.today_temp_max != null && Number(st.today_temp_max) >= lim.cpu.warn;
      if (ovPeak.classList.contains('is-hot') !== peakHot) ovPeak.classList.toggle('is-hot', peakHot);
      setAttrIf(ovPeak, 'title', peakHot ? ('今日峰值达到温度阈值 ' + fmtNum(lim.cpu.warn, 0) + '°C') : '');
    }
    var hasFan = se.fan_max != null;
    var fanEl = byId('ovTempFan');
    setText('ovTempFan', hasFan ? se.fan_max + ' RPM' : '—');
    var fanTip = hasFan ? '来自温度传感器' : (se.disabled ? '已在设置中关闭温度与风扇采集'
      : '飞牛平台风扇转速由系统内部管理，应用不接入内部接口；读取成功后显示');
    if (fanEl && fanEl.title !== fanTip) {
      if (fanEl) fanEl.title = hasFan ? '来自温度传感器' : (se.disabled ? '已在设置中关闭温度与风扇采集'
        : '飞牛平台风扇转速由系统内部管理，应用不接入内部接口；读取成功后显示');
    }
    renderTempBand({ track: 'tbTrack', range: 'tbRange', cur: 'tbCur', rangeTxt: 'tbRangeTxt' },
      cpuTemp, st.today_temp_min, st.today_temp_max);
  }

  // 概览存储容量条：优先按各数据存储空间展示（总量占比分段 + 每卷已用 / 总量 / 占比），
  // 数据卷较多时只列前几个，其余合并为「另有 N 个存储空间」；无卷数据时回退聚合已用 / 可用
  var OV_VOL_ROWS = 3;

  function ovVolHtml(v) {
    var key = v.id || v.mount || v.label || '';
    var label = v.label || v.mount || '存储空间';
    var pct = v.pct != null && !isNaN(v.pct) ? clamp(v.pct, 0, 100) : 0;
    var cls = capacityClass(v.pct);
    var g = Math.max(1, Math.round((Number(v.total) || 1) / GB));
    var pctTxt = fmtPct1(v.pct);
    var usedTxt = fmtBytes(v.used);
    var totalTxt = fmtBytes(v.total);
    return {
      seg: '<span class="segbar is-vol' + (cls ? ' is-' + cls : '') + '" data-key="' + esc(key) + '"' +
        ' style="flex:' + g + ' 1 0" title="' +
        esc(label + ' 已用 ' + usedTxt + ' / 共 ' + totalTxt + ' · ' + pctTxt) + '">' +
        '<i style="width:' + pct.toFixed(1) + '%"></i></span>',
      row: '<span class="lg volrow" data-key="' + esc(key) + '" title="' +
        esc(label + '（' + (v.mount || '—') + '）已用 ' + usedTxt + ' / 共 ' + totalTxt +
          ' · 可用 ' + fmtBytes(v.avail)) + '">' +
        '<i></i><span class="vol-name">' + esc(label) + '</span>' +
        '<span class="vol-usage">' + esc(usedTxt + ' / ' + totalTxt) + '</span>' +
        '<b class="vol-pct' + (cls ? ' ' + cls : '') + '">' + esc(pctTxt) + '</b></span>',
      aria: label + ' ' + pctTxt
    };
  }

  function ovRestHtml(rest) {
    var agg = volumeSum(rest);
    var cls = capacityClass(agg.pct);
    var pct = agg.pct != null && !isNaN(agg.pct) ? clamp(agg.pct, 0, 100) : 0;
    var g = Math.max(1, Math.round((Number(agg.total) || 1) / GB));
    var name = '另有 ' + rest.length + ' 个存储空间';
    var pctTxt = fmtPct1(agg.pct);
    var usedTxt = fmtBytes(agg.used);
    var totalTxt = fmtBytes(agg.total);
    var detail = rest.slice(0, 5).map(function (v) {
      return (v.label || v.mount || '存储空间') + ' 已用 ' + fmtBytes(v.used) +
        ' / 共 ' + fmtBytes(v.total) + ' · ' + fmtPct1(v.pct);
    }).join('；') + (rest.length > 5 ? ' 等' : '');
    var title = name + '（已计入上方合计）：' + detail + '；点击卡片进入存储页查看全部';
    return {
      seg: '<span class="segbar is-vol is-rest' + (cls ? ' is-' + cls : '') + '" data-key="__rest"' +
        ' style="flex:' + g + ' 1 0" title="' +
        esc(name + ' 已用 ' + usedTxt + ' / 共 ' + totalTxt + ' · ' + pctTxt) + '">' +
        '<i style="width:' + pct.toFixed(1) + '%"></i></span>',
      row: '<span class="lg volrow is-rest" data-key="__rest" title="' + esc(title) + '">' +
        '<i></i><span class="vol-name">' + esc(name) + '</span>' +
        '<span class="vol-usage">' + esc(usedTxt + ' / ' + totalTxt) + '</span>' +
        '<b class="vol-pct' + (cls ? ' ' + cls : '') + '">' + esc(pctTxt) + '</b></span>',
      aria: name + ' ' + pctTxt
    };
  }

  function renderOverviewStorage(st, ovUsed, ovAvail, ovTot) {
    var stackbar = byId('stackbar');
    var legend = byId('stackLegend');
    if (!stackbar || !legend) return;
    var vols = (st.volumes || []).filter(function (v) { return v && v.kind !== 'system'; });
    var sysVols = (st.volumes || []).filter(function (v) { return v && v.kind === 'system'; });
    if (vols.length) {
      var segHtml = '', lgHtml = '', labels = [];
      vols.slice(0, OV_VOL_ROWS).forEach(function (v) {
        var h = ovVolHtml(v);
        segHtml += h.seg;
        lgHtml += h.row;
        labels.push(h.aria);
      });
      if (vols.length > OV_VOL_ROWS) {
        var rest = ovRestHtml(vols.slice(OV_VOL_ROWS));
        segHtml += rest.seg;
        lgHtml += rest.row;
        labels.push(rest.aria);
      }
      // 系统盘不作为数据卷计入上方合计，在明细末尾单独列出，避免首页看不到系统盘
      sysVols.forEach(function (v) {
        var label = v.label || '系统盘';
        var pct = v.pct != null && !isNaN(v.pct) ? clamp(v.pct, 0, 100) : 0;
        var cls = capacityClass(v.pct);
        var pctTxt = fmtPct1(v.pct);
        var usedTxt = fmtBytes(v.used);
        var totalTxt = fmtBytes(v.total);
        labels.push(label + ' ' + pctTxt + '（单独列出，不计入合计）');
        lgHtml += '<span class="lg volrow is-sys" title="' +
          esc(label + '（' + (v.mount || '/') + '）已用 ' + usedTxt + ' / 共 ' + totalTxt +
            ' · 可用 ' + fmtBytes(v.avail) + '；系统盘单独列出，不计入数据存储空间合计') + '">' +
          '<i></i><span class="vol-name">' + esc(label) + '</span>' +
          '<span class="vol-usage">' + esc(usedTxt + ' / ' + totalTxt) + '</span>' +
          '<b class="vol-pct' + (cls ? ' ' + cls : '') + '">' + esc(pctTxt) + '</b></span>';
      });
      stackbar.classList.add('is-vols');
      legend.classList.add('is-vols');
      setHTMLCachedEl(stackbar, segHtml);
      setHTMLCachedEl(legend, lgHtml);
      setAttrIf(stackbar, 'aria-label', '存储空间容量：' + labels.join('，'));
      return;
    }
    stackbar.classList.remove('is-vols');
    legend.classList.remove('is-vols');
    var usedFlex = '0 1 0', freeFlex = '1 1 0';
    if (ovTot > 0 && ovUsed != null) {
      var u = Math.max(0, Number(ovUsed) || 0);
      var f = Math.max(0, Number(ovAvail) || 0);
      var sum = u + f || 1;
      usedFlex = ((u / sum) * 100).toFixed(2) + ' 1 0';
      freeFlex = ((f / sum) * 100).toFixed(2) + ' 1 0';
    }
    setHTMLCachedEl(stackbar,
      '<span class="segbar" data-key="used" style="flex:' + usedFlex + '"></span>' +
      '<span class="segbar" data-key="free" style="flex:' + freeFlex + '"></span>');
    setHTMLCachedEl(legend,
      '<span class="lg" data-key="used"><i></i>已用 ' + esc(fmtBytes(num0(ovUsed))) + '</span>' +
      '<span class="lg" data-key="free"><i></i>可用 ' + esc(fmtBytes(num0(ovAvail))) + '</span>');
    if (ovTot > 0 && ovUsed != null) {
      setAttrIf(stackbar, 'aria-label', '存储容量：已用 ' + fmtBytes(ovUsed) + '，可用 ' + fmtBytes(ovAvail));
    }
  }

  function renderOverview(ctx) {
    renderWorth(ctx);
    renderAnswer(ctx);
    var cpu = ctx.cpu, mem = ctx.mem, st = ctx.storage, net = ctx.net, se = ctx.sensors;
    // CPU
    setText('ovCpuNum', String(Math.round(num0(cpu.pct))));
    setText('ovCpuNote', cpu.freq_mhz ? fmtNum(cpu.freq_mhz / 1000, 1) + ' GHz' : '');
    setText('ovCpuUser', fmtPct1(num0(cpu.user)));
    setText('ovCpuSys', fmtPct1(num0(cpu.system)));
    setText('ovCpuAvg', fmtPct1(num0(st.today_cpu_avg)));
    setText('ovCpuUptime', fmtUptimeShort(ctx.host.uptime));
    setText('ovBootAt', ctx.host.boot_time ? fmtDateTime(ctx.host.boot_time) : '—');
    setText('ovCpuObserved', fmtUptimeShort(ctx.totals.observed_runtime_seconds));

    // 内存
    setText('ovMemNum', fmtGB(num0(mem.used)));
    setText('ovMemUnit', 'GB');
    setText('ovMemNote', mem.total ? '共 ' + fmtBytes(mem.total) + ' · ' + fmtPct0(mem.pct) : '');
    var parts = mem.parts || {};
    setText('ovMemApp', fmtBytes(num0(parts.app)));
    setText('ovMemCache', fmtBytes(num0(parts.cache)));
    setText('ovMemShared', fmtBytes(num0(parts.shared)));
    setText('ovMemAvail', fmtBytes(num0(mem.available)));

    // 存储（容量口径与存储页一致：数据存储空间合计，不含系统盘）
    var ovPool = storagePoolUsage(st);
    var ovTot = ovPool.has ? ovPool.total : st.total;
    var ovUsed = ovPool.has ? ovPool.used : st.used;
    var ovAvail = ovPool.has ? ovPool.avail : st.avail;
    var ovPct = ovPool.has ? ovPool.pct : st.pct;
    var usedSplit = splitBytes(ovUsed);
    setText('ovDiskNum', usedSplit.num);
    setText('ovDiskUnit', usedSplit.unit);
    setText('ovDiskNote', ovTot ? '共 ' + fmtBytes(ovTot) + ' · ' + fmtPct0(ovPct) : '');
    setText('ovDiskRead', fmtRate(num0(st.read_mbps)));
    setText('ovDiskWrite', fmtRate(num0(st.write_mbps)));
    setText('ovDiskTodayWrite', fmtBytes(num0(st.today_write_bytes)));
    setText('ovDiskAvail', fmtBytes(num0(ovAvail)));
    renderOverviewStorage(st, ovUsed, ovAvail, ovTot);

    // 网络
    setText('ovNetNum', fmtRateNum(num0(net.rx_mbps)));
    setText('ovNetUpNum', fmtRateNum(num0(net.tx_mbps)));
    setText('ovNetNote', (num0(net.online_count)) + ' 个接口在线');
    setText('ovNetToday', fmtBytes(num0(net.today_rx_bytes) + num0(net.today_tx_bytes)));
    var week = net.week, month = net.month;
    setText('ovNetWeek', fmtBytes(num0(week && week.rx_bytes) + num0(week && week.tx_bytes)));
    setText('ovNetMonth', fmtBytes(num0(month && month.rx_bytes) + num0(month && month.tx_bytes)));
    var pif = primaryIface(net.interfaces);
    setText('ovNetLink', pif ? fmtLinkSpeed(pif) : '—');

    // 温度与风扇
    renderOvTemp(ctx);

    // GPU / NPU 概览卡（有硬件才显示）
    renderAccelOverview('gpu', ctx);
    renderAccelOverview('npu', ctx);
    syncOverviewGrid();
  }

  // 温度卡补位按当前可见卡片数（5 / 6 / 7）决定，不按 DOM 子元素序号
  function syncOverviewGrid() {
    var grid = byId('overview');
    if (!grid) return;
    var n = 0;
    $$('.card', grid).forEach(function (c) { if (!c.hidden) n++; });
    var val = String(n);
    if (grid.dataset.cards !== val) grid.dataset.cards = val;
  }

  function ruleVisual(rule) {
    if (rule === 'temp_high' || rule === 'disk_temp') return { cls: 'c-temp', icon: 'i-temp' };
    if (rule === 'cpu_high') return { cls: 'c-cpu', icon: 'i-cpu' };
    if (rule === 'mem_low') return { cls: 'c-mem', icon: 'i-mem' };
    if (rule === 'disk_write') return { cls: 'c-disk', icon: 'i-disk' };
    if (rule === 'storage_cap') return { cls: 'c-disk', icon: 'i-rings' };
    if (rule === 'array_degraded') return { cls: 'c-disk', icon: 'i-server' };
    if (rule === 'disk_health') return { cls: 'c-disk', icon: 'i-shield' };
    if (rule === 'net_io') return { cls: 'c-net', icon: 'i-net' };
    return { cls: 'c-gray', icon: 'i-alert' };
  }
  function ruleShort(rule) {
    if (rule === 'temp_high') return '温度';
    if (rule === 'cpu_high') return 'CPU';
    if (rule === 'mem_low') return '内存';
    if (rule === 'disk_write') return '磁盘';
    if (rule === 'net_io') return '网络';
    if (rule === 'disk_temp') return '硬盘温度';
    if (rule === 'storage_cap') return '存储容量';
    if (rule === 'array_degraded') return '阵列';
    if (rule === 'disk_health') return '硬盘健康';
    return '告警';
  }
  // 告警类别标签：kind 是告警对象的类别（硬盘 / 存储空间 / 容器…）；
  // 磁盘写入量 / 网络流量按时间窗口累计、没有具体对象，旧版本曾把占位词
  // 「窗口」写进 kind，这里视为空并回退规则短名（磁盘 / 网络）。
  function alertKind(ev) {
    var k = String((ev && ev.kind) || '').trim();
    return (!k || k === '窗口') ? '' : k;
  }
  function alertKindLabel(ev) {
    return alertKind(ev) || ruleShort(ev && ev.rule);
  }
  // 记录筛选用类别：与记录表「类别」列口径一致（按规则分组）
  function ruleCategory(rule) {
    for (var i = 0; i < ALERT_CATEGORIES.length; i++) {
      if (ALERT_CATEGORIES[i].rules.indexOf(rule) !== -1) return ALERT_CATEGORIES[i];
    }
    return null;
  }
  function ruleCategoryLabel(rule) {
    var c = ruleCategory(rule);
    return c ? c.label : ruleShort(rule);
  }
  // 严重程度：故障 / 严重 / 警告
  var SEV_LABELS = { critical: '故障', severe: '严重', warning: '警告' };
  var MODE_LABELS = { call: '主动提醒', record: '仅记录', off: '停用' };
  function sevLabel(sev) {
    return SEV_LABELS[sev] || '警告';
  }
  function sevBadge(sev) {
    var key = SEV_LABELS[sev] ? sev : 'warning';
    return '<span class="sev sev-' + key + '"><i></i>' + esc(sevLabel(key)) + '</span>';
  }
  function sevDot(sev) {
    var key = SEV_LABELS[sev] ? sev : 'warning';
    return '<i class="sevdot sev-' + key + '" aria-hidden="true"></i>';
  }
  // 枚举型字段的中文标签（严重程度有语义标签，其余回落到原值）
  function enumLabel(v) {
    // 未知枚举不回显原值（可能是内部串），统一落到「其他」
    return SEV_LABELS[v] || MODE_LABELS[v] || '其他';
  }
  // 最高两级（故障 / 严重）才触发紧急提醒：与 0.1.3 的「critical」集合保持一致
  function isTopSeverity(sev) {
    return sev === 'critical' || sev === 'severe';
  }
  function alertFilterRules(cat) {
    var c = null;
    for (var i = 0; i < ALERT_CATEGORIES.length; i++) {
      if (ALERT_CATEGORIES[i].key === cat) { c = ALERT_CATEGORIES[i]; break; }
    }
    return c ? c.rules : [];
  }
  function currentRules() {
    if (state.alerts && state.alerts.rules) return state.alerts.rules;
    return FALLBACK_RULES;
  }
  function ruleNameById(id) {
    var rules = currentRules();
    for (var i = 0; i < rules.length; i++) if (rules[i].id === id) return rules[i].name;
    // 兜底用本地中文名表，绝不回显内部规则 id
    var local = (FALLBACK_RULES || []).filter(function (r) { return r && r.id === id; })[0];
    if (local && local.name) return local.name;
    return '告警';
  }

  function rulePage(rule) {
    if (rule === 'cpu_high') return 'cpu';
    if (rule === 'mem_low') return 'memory';
    if (rule === 'net_io') return 'network';
    if (rule === 'temp_high') return 'sensors';
    if (rule === 'disk_write' || rule === 'disk_temp' || rule === 'storage_cap' ||
      rule === 'array_degraded' || rule === 'disk_health') return 'storage';
    return 'overview';
  }

  function groupProcs(list, key) {
    var map = {}, order = [];
    (list || []).forEach(function (p) {
      if (!p || p[key] == null) return;
      var v = Number(p[key]);
      if (!isFinite(v)) return;
      var name = p.name || ('PID ' + p.pid);
      if (!map[name]) { map[name] = { name: name, v: 0, best: -1, pid: p.pid }; order.push(name); }
      var g = map[name];
      g.v += v;
      if (v > g.best) { g.best = v; g.pid = p.pid; }
    });
    return order.map(function (k) { return map[k]; });
  }

  function nowShades(base) {
    return [
      base,
      'color-mix(in srgb, ' + base + ' 76%, transparent)',
      'color-mix(in srgb, ' + base + ' 58%, transparent)',
      'color-mix(in srgb, ' + base + ' 42%, transparent)',
      'color-mix(in srgb, ' + base + ' 28%, transparent)'
    ];
  }

  function nowDonut(rows, ariaLabel) {
    var list = (rows || []).filter(function (r) {
      return r.v != null && isFinite(Number(r.v)) && Number(r.v) > 0;
    });
    var total = 0;
    list.forEach(function (r) { total += Number(r.v); });
    var r = 42, c = 2 * Math.PI * r, gap = list.length > 1 ? 2.2 : 0;
    var html = '<svg viewBox="0 0 100 100" role="img" aria-label="' + esc(ariaLabel) + '">' +
      '<circle class="dn-track" cx="50" cy="50" r="' + r + '"/>';
    if (total > 0) {
      var acc = 0;
      list.forEach(function (row, i) {
        var frac = Number(row.v) / total;
        var len = frac * c;
        var draw = Math.max(len - gap, Math.min(len, 1));
        html += '<circle class="dn-seg" data-seg="' + i + '" cx="50" cy="50" r="' + r + '" style="stroke:' + row.color + '"' +
          ' stroke-dasharray="' + draw.toFixed(2) + ' ' + (c - draw).toFixed(2) + '"' +
          ' stroke-dashoffset="' + (-(acc * c + gap / 2)).toFixed(2) + '"' +
          ' transform="rotate(-90 50 50)"/>';
        acc += frac;
      });
    }
    return html + '</svg>';
  }

  // 此刻面板：原地更新（结构只建一次，之后只写真的变了的属性 / 文本 / 弧段）
  function nowMemRowHtml(d, i) {
    return '<div class="nl-row nl-mem" data-memcat="' + d.id + '" data-memlabel="' + esc(d.label) + '"' +
      ' data-memval="' + esc(d.valTxt) + '" data-mempct="' + esc(d.pctTxt) + '" data-seg="' + i + '" tabindex="0" role="button" aria-describedby="infoPop" aria-expanded="false"' +
      ' aria-label="' + esc(d.aria) + '">' +
      '<i class="nl-dot" style="background:' + d.color + '"></i>' +
      '<span class="nl-name">' + esc(d.label) + '</span>' +
      '<b class="nl-val">' + esc(d.valTxt) + '</b>' +
      '<em class="nl-pct">' + esc(d.pctTxt) + '</em></div>';
  }

  function nowRankRowHtml(d, idx) {
    var attrs = d.entity
      ? ' data-entity="' + esc(d.entity) + '" role="button" tabindex="0" aria-label="' + esc(d.aria) + '"'
      : '';
    return '<div class="nl-row" data-seg="' + idx + '"' + attrs + '>' +
      '<i class="nl-dot" style="background:' + d.color + '"></i>' +
      '<span class="nl-name">' + esc(d.name) + '</span><b class="nl-val">' + esc(d.valTxt) + '</b></div>';
  }

  function nowPatchDonut(svg, rows, ariaLabel) {
    if (!svg) return;
    setAttrIf(svg, 'aria-label', ariaLabel);
    var list = (rows || []).filter(function (r) {
      return r.v != null && isFinite(Number(r.v)) && Number(r.v) > 0;
    });
    var total = 0;
    list.forEach(function (r) { total += Number(r.v); });
    var r = 42, c = 2 * Math.PI * r, gap = list.length > 1 ? 2.2 : 0;
    var want = total > 0 ? list.length : 0;
    var segs = $$('.dn-seg', svg);
    if (segs.length !== want) {
      var html = nowDonut(rows, ariaLabel);
      if (svg._html === html) return;
      svg._html = html;
      svg.innerHTML = html.replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '');
      segs = $$('.dn-seg', svg);
    }
    if (total <= 0) return;
    var acc = 0;
    list.forEach(function (row, i) {
      var frac = Number(row.v) / total;
      var len = frac * c;
      var draw = Math.max(len - gap, Math.min(len, 1));
      var seg = segs[i];
      if (!seg) return;
      setAttrIf(seg, 'stroke-dasharray', draw.toFixed(2) + ' ' + (c - draw).toFixed(2));
      setAttrIf(seg, 'stroke-dashoffset', (-(acc * c + gap / 2)).toFixed(2));
      setStyleIf(seg, 'stroke', row.color);
      acc += frac;
    });
  }

  function nowPatchLegend(el, descs, emptyHtml) {
    if (!el) return;
    if (!descs.length) {
      if (el._nowKind === 'empty') return;
      if (setHTMLCachedEl(el, emptyHtml)) {
        el._nowRows = [];
        el._nowKind = 'empty';
      }
      return;
    }
    var prev = el._nowRows;
    var same = !!prev && el._nowKind !== 'empty' && prev.length === descs.length;
    if (same) {
      for (var k = 0; k < descs.length; k++) {
        if (prev[k].kind !== descs[k].kind || prev[k].id !== descs[k].id) { same = false; break; }
      }
    }
    if (!same) {
      var html = descs.map(function (d, i) {
        return d.kind === 'mem' ? nowMemRowHtml(d, i) : nowRankRowHtml(d, i);
      }).join('');
      if (el._html !== html) {
        el.innerHTML = html;
        el._html = html;
      }
      el._nowRows = descs.slice();
      el._nowKind = descs[0].kind;
      return;
    }
    var rows = el.children;
    for (var i = 0; i < descs.length; i++) {
      var d = descs[i], p = prev[i], row = rows[i];
      if (!row) {
        el._nowRows = null;
        return nowPatchLegend(el, descs, emptyHtml);
      }
      if (d.kind === 'mem') {
        if (p.valTxt !== d.valTxt) {
          setAttrIf(row, 'data-memval', d.valTxt);
          setTextEl($('.nl-val', row), d.valTxt);
        }
        if (p.pctTxt !== d.pctTxt) {
          setAttrIf(row, 'data-mempct', d.pctTxt);
          setTextEl($('.nl-pct', row), d.pctTxt);
        }
        if (p.aria !== d.aria) setAttrIf(row, 'aria-label', d.aria);
      } else {
        if (p.name !== d.name) setTextEl($('.nl-name', row), d.name);
        if (p.valTxt !== d.valTxt) setTextEl($('.nl-val', row), d.valTxt);
        if (p.color !== d.color) setStyleIf($('.nl-dot', row), 'background', d.color);
        if (p.entity !== d.entity) {
          if (d.entity) {
            setAttrIf(row, 'data-entity', d.entity);
            setAttrIf(row, 'role', 'button');
            setAttrIf(row, 'tabindex', '0');
          } else {
            if (row.hasAttribute('data-entity')) row.removeAttribute('data-entity');
            if (row.hasAttribute('role')) row.removeAttribute('role');
            if (row.hasAttribute('tabindex')) row.removeAttribute('tabindex');
          }
        }
        if (p.aria !== d.aria && d.entity) setAttrIf(row, 'aria-label', d.aria);
      }
      prev[i] = d;
    }
  }

  function nowInitParts(grid) {
    return $$('.nowcard', grid).map(function (card) {
      return {
        card: card,
        title: $('.nc-title', card),
        meta: $('.nc-meta', card),
        svg: $('.nc-donut svg', card),
        b: $('.nc-center b', card),
        em: $('.nc-center em', card),
        legend: $('.nc-legend', card)
      };
    });
  }

  function nowInitLegendCaches(grid, cards) {
    var legends = $$('.nc-legend', grid);
    cards.forEach(function (c, i) {
      var el = legends[i];
      if (!el) return;
      el._nowRows = c.legend.slice();
      el._nowKind = c.legend.length ? c.legend[0].kind : 'empty';
      el._html = c.legend.length ? c.legend.map(function (d, j) {
        return d.kind === 'mem' ? nowMemRowHtml(d, j) : nowRankRowHtml(d, j);
      }).join('') : c.empty;
    });
  }

  function nowPatchCards(parts, cards) {
    cards.forEach(function (c, i) {
      var p = parts[i];
      if (!p) return;
      setAttrIf(p.card, 'aria-label', c.label);
      setTextEl(p.title, c.title);
      setTextEl(p.meta, c.meta);
      setTextEl(p.b, c.center);
      setClassIf(p.b, 'is-sm', c.centerSm);
      setTextEl(p.em, c.centerEm);
      nowPatchDonut(p.svg, c.rows, c.aria);
      nowPatchLegend(p.legend, c.legend, c.empty);
    });
  }

  function nowUsageItems(useBox, runningBoxes, procs) {
    var cpuItems = [], memItems = [];
    if (useBox) {
      runningBoxes.forEach(function (c) {
        if (c.cpu_pct != null && Number(c.cpu_pct) > 0) {
          cpuItems.push({ name: entityLabelOf('container', c.id, c.name), v: Number(c.cpu_pct), entity: ent('container', c.id) });
        }
        if (c.mem_bytes != null && Number(c.mem_bytes) > 0) {
          memItems.push({ name: entityLabelOf('container', c.id, c.name), v: Number(c.mem_bytes), entity: ent('container', c.id) });
        }
      });
    } else {
      groupProcs(procs.top_cpu, 'cpu_pct').forEach(function (g) {
        if (g.v > 0) cpuItems.push({ name: g.name, v: g.v, entity: ent('process', g.pid) });
      });
      groupProcs(procs.top_mem, 'mem_bytes').forEach(function (g) {
        if (g.v > 0) memItems.push({ name: g.name, v: g.v, entity: ent('process', g.pid) });
      });
    }
    cpuItems.sort(function (a, b) { return b.v - a.v; });
    memItems.sort(function (a, b) { return b.v - a.v; });
    return { cpu: cpuItems, mem: memItems };
  }

  function nowMemCats(mem, mtotal) {
    var parts = mem.parts || {};
    var idleColor = 'color-mix(in srgb, var(--ink-3) 46%, transparent)';
    var cats = [
      { id: 'app', label: '应用', color: 'var(--mem)', v: numOrNull(parts.app) },
      { id: 'cache', label: '缓存', color: 'var(--cpu)', v: numOrNull(parts.cache) },
      { id: 'shared', label: '共享', color: 'var(--temp)', v: numOrNull(parts.shared) },
      { id: 'slab', label: '内核 Slab', color: 'var(--disk)', v: numOrNull(parts.slab) },
      { id: 'idle', label: '空闲', color: idleColor, v: numOrNull(parts.idle) }
    ];
    function pctOf(c) {
      return mtotal > 0 && c.v != null ? Math.round(Number(c.v) / mtotal * 100) + '%' : '—';
    }
    var rows = cats.map(function (c) { return { v: c.v, color: c.color }; });
    var aria = '内存构成环形图：' + cats.map(function (c) { return c.label + ' ' + pctOf(c); }).join('，');
    var descs = mtotal > 0 ? cats.map(function (c) {
      var valTxt = fmtBytes(c.v), pctTxt = pctOf(c);
      return {
        kind: 'mem', id: c.id, v: c.v, color: c.color, label: c.label,
        valTxt: valTxt, pctTxt: pctTxt,
        aria: c.label + ' ' + valTxt + ' ' + pctTxt + '，查看说明'
      };
    }) : [];
    return { rows: rows, aria: aria, descs: descs };
  }

  function renderNow(ctx) {
    var grid = byId('nowGrid');
    var all = byId('nowAll');
    if (!grid) return;
    var mem = ctx.mem || {}, cpu = ctx.cpu || {}, boxes = ctx.boxes || {}, procs = ctx.procs || {};

    // 多个运行中容器时按容器看，否则按进程看（单个容器成不了环形图）
    var runningBoxes = boxes.available ? (boxes.items || []).filter(function (c) {
      return c.state === 'running' && (c.cpu_pct != null || c.mem_bytes != null);
    }) : [];
    var useBox = boxes.available && runningBoxes.length >= 2;

    if (boxes.available) {
      if (all) {
        if (all.dataset.go !== 'containers') all.dataset.go = 'containers';
        setHTMLCachedEl(all, '全部 ' + (ctx.boxes.total || 0) + ' 个 <svg class="ic" aria-hidden="true"><use href="#i-chev"/></svg>');
      }
    } else if (all) {
      if (all.dataset.go !== 'cpu') all.dataset.go = 'cpu';
      setHTMLCachedEl(all, '进程 <svg class="ic" aria-hidden="true"><use href="#i-chev"/></svg>');
    }

    var mtotal = numOrNull(mem.total) || 0;
    if (!mtotal && !(procs.total || 0) && !runningBoxes.length) {
      setHTMLCached('nowGrid', emptyRow('正在采集进程与容器数据…'));
      grid._nowParts = null;
      return;
    }

    // ---- 1. 内存构成 ----
    var mc = nowMemCats(mem, mtotal);
    var memTypeRows = mc.rows, memTypeAria = mc.aria, memTypeDescs = mc.descs;

    // ---- 2/3. 占用排行（容器或进程） ----
    var usedBytes = numOrNull(mem.used) || 0;
    var cpuShades = nowShades('var(--cpu)'), memShades = nowShades('var(--mem)');
    var otherColor = 'color-mix(in srgb, var(--ink-3) 55%, transparent)';
    var usageItems = nowUsageItems(useBox, runningBoxes, procs);
    var cpuItems = usageItems.cpu, memItems = usageItems.mem;

    function nowRankDesc(r, valTxt, kindTxt, idx) {
      return {
        kind: 'rank', id: r.entity || ('rest:' + idx), v: r.v, color: r.color,
        entity: r.entity, name: r.name, valTxt: valTxt,
        aria: r.name + ' ' + kindTxt + ' ' + valTxt + '，查看详情'
      };
    }

    // CPU 卡
    var cpuTop = cpuItems.slice(0, 5), cpuRest = 0;
    cpuItems.slice(5).forEach(function (it) { cpuRest += it.v; });
    var cpuRows = cpuTop.map(function (it, i) {
      return { name: it.name, v: it.v, entity: it.entity, color: cpuShades[i] };
    });
    if (cpuRest > 0) cpuRows.push({ name: '其他', v: cpuRest, color: otherColor });
    var cpuAria = 'CPU 占用环形图：' + (cpuRows.length
      ? cpuRows.map(function (r) { return r.name + ' ' + fmtPct1(r.v); }).join('，')
      : '当前没有明显占用');
    var cpuDescs = cpuRows.map(function (r, i) {
      return nowRankDesc(r, fmtPct1(r.v), 'CPU', i);
    });

    // 内存占用卡
    var listedMem = 0;
    memItems.forEach(function (it) { listedMem += it.v; });
    var procMemTotal = numOrNull(procs.mem_total_bytes);
    var memUseTotal = 0, memCenterLabel = '进程占用';
    if (useBox) {
      memUseTotal = numOrNull(boxes.mem_bytes) || listedMem;
      memCenterLabel = '容器占用';
    } else if (procMemTotal != null && procMemTotal > 0) {
      memUseTotal = procMemTotal;
    } else if (listedMem > 0) {
      memUseTotal = listedMem;
    } else {
      memUseTotal = usedBytes;
      memCenterLabel = '已用内存';
    }
    var memTop = memItems.slice(0, 5), memTopSum = 0;
    memTop.forEach(function (it) { memTopSum += it.v; });
    var memOther = Math.max(0, memUseTotal - memTopSum);
    var memRows = memTop.map(function (it, i) {
      return { name: it.name, v: it.v, entity: it.entity, color: memShades[i] };
    });
    if (memOther > 0) memRows.push({ name: '其他', v: memOther, color: otherColor });
    var memCenterTxt = memUseTotal > 0
      ? (memCenterLabel === '已用内存' ? fmtGB(memUseTotal) + ' GB' : fmtBytes(memUseTotal))
      : '—';
    var memAria = '内存占用环形图：' + (memRows.length
      ? memRows.map(function (r) { return r.name + ' ' + fmtBytes(r.v); }).join('，')
      : '暂未获取进程内存数据');
    var memRankDescs = memRows.map(function (r, i) {
      return nowRankDesc(r, fmtBytes(r.v), '内存', i);
    });

    var cores = ctx.host.cores || cpu.logical || 0;
    var load0 = cpu.load && cpu.load[0] != null ? fmtNum(cpu.load[0], 2) : null;
    var cpuMeta = [cores ? cores + ' 核' : '', load0 != null ? '负载 ' + load0 : ''].filter(Boolean).join(' · ');
    var cpuTitle = useBox ? '各容器 CPU' : '各进程 CPU';
    var memTitle = useBox ? '各容器内存' : '各进程内存';
    var memMeta = useBox ? (runningBoxes.length + ' 个运行中') : ((procs.total || 0) + ' 个进程');

    var cards = [
      { label: '内存构成', title: '内存构成', chip: 'c-mem', icon: 'i-mem',
        meta: mtotal > 0 ? '共 ' + fmtBytes(mtotal) : '',
        center: fmtPct0(mem.pct), centerEm: '已用', centerSm: false,
        rows: memTypeRows, aria: memTypeAria,
        legend: memTypeDescs, empty: '<div class="nl-empty">正在读取内存数据…</div>' },
      { label: cpuTitle, title: cpuTitle, chip: 'c-cpu', icon: 'i-cpu',
        meta: cpuMeta, center: fmtPct0(cpu.pct), centerEm: '当前', centerSm: false,
        rows: cpuRows, aria: cpuAria,
        legend: cpuDescs, empty: '<div class="nl-empty">当前没有明显占用</div>' },
      { label: memTitle, title: memTitle, chip: 'c-mem', icon: 'i-mem',
        meta: memMeta, center: memCenterTxt, centerEm: memCenterLabel, centerSm: memCenterTxt.length > 5,
        rows: memRows, aria: memAria,
        legend: memRankDescs, empty: '<div class="nl-empty">暂未获取进程内存数据</div>' }
    ];
    if (!grid._nowParts || grid.children.length !== 3) {
      var html =
        '<article class="nowcard" data-nowcard="0" aria-label="内存构成">' +
          '<div class="nc-head"><span class="chip c-mem"><svg class="ic" aria-hidden="true"><use href="#i-mem"/></svg></span>' +
            '<h3 class="nc-title">内存构成</h3>' +
            '<span class="nc-meta">' + esc(mtotal > 0 ? '共 ' + fmtBytes(mtotal) : '') + '</span></div>' +
          '<div class="nc-body">' +
            '<div class="nc-donut">' + nowDonut(memTypeRows, memTypeAria) +
              '<span class="nc-center"><b>' + esc(fmtPct0(mem.pct)) + '</b><em>已用</em></span></div>' +
            '<div class="nc-legend">' + (memTypeDescs.length ? memTypeDescs.map(nowMemRowHtml).join('')
              : '<div class="nl-empty">正在读取内存数据…</div>') + '</div>' +
          '</div>' +
        '</article>' +
        '<article class="nowcard" data-nowcard="1" aria-label="' + esc(cpuTitle) + '">' +
          '<div class="nc-head"><span class="chip c-cpu"><svg class="ic" aria-hidden="true"><use href="#i-cpu"/></svg></span>' +
            '<h3 class="nc-title">' + esc(cpuTitle) + '</h3>' +
            '<span class="nc-meta">' + esc(cpuMeta) + '</span></div>' +
          '<div class="nc-body">' +
            '<div class="nc-donut">' + nowDonut(cpuRows, cpuAria) +
              '<span class="nc-center"><b>' + esc(fmtPct0(cpu.pct)) + '</b><em>当前</em></span></div>' +
            '<div class="nc-legend">' + (cpuDescs.length ? cpuDescs.map(nowRankRowHtml).join('')
              : '<div class="nl-empty">当前没有明显占用</div>') + '</div>' +
          '</div>' +
        '</article>' +
        '<article class="nowcard" data-nowcard="2" aria-label="' + esc(memTitle) + '">' +
          '<div class="nc-head"><span class="chip c-mem"><svg class="ic" aria-hidden="true"><use href="#i-mem"/></svg></span>' +
            '<h3 class="nc-title">' + esc(memTitle) + '</h3>' +
            '<span class="nc-meta">' + esc(memMeta) + '</span></div>' +
          '<div class="nc-body">' +
            '<div class="nc-donut">' + nowDonut(memRows, memAria) +
              '<span class="nc-center"><b' + (memCenterTxt.length > 5 ? ' class="is-sm"' : '') + '>' +
              esc(memCenterTxt) + '</b><em>' + esc(memCenterLabel) + '</em></span></div>' +
            '<div class="nc-legend">' + (memRankDescs.length ? memRankDescs.map(nowRankRowHtml).join('')
              : '<div class="nl-empty">暂未获取进程内存数据</div>') + '</div>' +
          '</div>' +
        '</article>';
      setHTMLCached('nowGrid', html);
      grid._nowParts = nowInitParts(grid);
      nowInitLegendCaches(grid, cards);
    }
    nowPatchCards(grid._nowParts, cards);
    // 重绘后把悬停 / 聚焦的高亮补回来
    applyNowHot();
  }

  // 此刻圆环：悬停 / 聚焦时凸显对应分段，并标记图例里对应的那一行
  // 高亮状态按「卡片序号 + 分段序号」保存（不用元素引用）：面板每次轮询会重绘，
  // 元素引用会失效，状态保留才能在重绘后继续凸显。
  var nowHot = null;
  function nowHotState(el) {
    if (!el || !el.getAttribute) return null;
    var seg = el.getAttribute('data-seg');
    var card = el.closest ? el.closest('.nowcard') : null;
    if (seg == null || !card) return null;
    var cid = card.getAttribute('data-nowcard');
    if (cid == null) return null;
    return { card: cid, seg: seg };
  }
  function applyNowHot() {
    var grid = byId('nowGrid');
    if (!grid) return;
    $$('.nowcard', grid).forEach(function (c) {
      var on = !!(nowHot && nowHot.card === c.getAttribute('data-nowcard'));
      setClassIf(c, 'is-hot', on);
      $$('.dn-seg', c).forEach(function (s) {
        var want = on && s.getAttribute('data-seg') === nowHot.seg;
        if (s.classList.contains('is-hot') !== want) s.classList.toggle('is-hot', on && s.getAttribute('data-seg') === nowHot.seg);
      });
      $$('.nl-row', c).forEach(function (r) {
        var wantR = on && r.getAttribute('data-seg') === nowHot.seg;
        if (r.classList.contains('is-hot') !== wantR) r.classList.toggle('is-hot', on && r.getAttribute('data-seg') === nowHot.seg);
      });
    });
  }
  function hotNowRing(el) {
    var st = nowHotState(el);
    var same = (!st && !nowHot) ||
      (!!st && !!nowHot && st.card === nowHot.card && st.seg === nowHot.seg);
    nowHot = st;
    if (same) return;
    applyNowHot();
  }

  // ---------- 概览 · 随时间变化 ----------

  // 区间峰值统一取瞬时峰值（后端 stats.max）与出现时刻（stats.max_ts），
  // 不再用 40 段桶均值去取峰值（那样会抹平尖峰、与结论口径对不上）
  function histPeak(key) {
    var st = histStats(key);
    return {
      v: st.max == null ? null : st.max,
      ts: st.max_ts == null ? null : st.max_ts
    };
  }

  function ovFmt(metric, v) {
    if (v == null || isNaN(v)) return '—';
    if (metric === 'mem') {
      var snap = state.snapshot || {};
      var total = (snap.host && snap.host.mem_total) || (snap.memory && snap.memory.total) || 0;
      return total > 0 ? fmtNum((Number(v) / 100) * (total / GB), 1) + ' GB' : fmtPct0(v);
    }
    if (metric === 'cpu' || metric === 'gpu' || metric === 'npu') return fmtPct0(v);
    if (metric === 'temp') return fmtTemp(v);
    return fmtRate(v);
  }

  function ovSideData(ctx, metric) {
    var procs = ctx.procs || {}, net = ctx.net || {}, storage = ctx.storage || {}, sensors = ctx.sensors || {};
    function procRows(list, key, fmtVal) {
      var items = groupProcs(list, key).filter(function (g) { return g.v > 0; });
      items.sort(function (a, b) { return b.v - a.v; });
      var top = items.slice(0, 10);
      var max = top.length ? top[0].v : 0;
      return top.map(function (g) {
        return {
          name: g.name, val: fmtVal(g.v), frac: max > 0 ? g.v / max : 0,
          entity: ent('process', g.pid), aria: g.name + ' ' + fmtVal(g.v)
        };
      });
    }
    if (metric === 'cpu') {
      var rows = procRows(procs.top_cpu, 'cpu_pct', fmtPct1);
      return { title: 'CPU 占用最高', meta: rows.length ? (procs.total || rows.length) + ' 个进程' : '进程', color: 'var(--cpu)', rows: rows, empty: '当前没有明显占用' };
    }
    if (metric === 'mem') {
      var rows = procRows(procs.top_mem, 'mem_bytes', fmtBytes);
      return { title: '内存占用最高', meta: rows.length ? (procs.total || rows.length) + ' 个进程' : '进程', color: 'var(--mem)', rows: rows, empty: '暂未获取进程内存数据' };
    }
    if (metric === 'net') {
      var ifs = (net.interfaces || []).filter(function (i) { return i.aggregate !== false; });
      var items = ifs.map(function (i) {
        var v = (Number(i.rx_mbps) || 0) + (Number(i.tx_mbps) || 0);
        return { name: i.name, v: v, rx: i.rx_mbps, tx: i.tx_mbps, entity: ent('iface', i.name) };
      }).sort(function (a, b) { return b.v - a.v; }).slice(0, 10);
      var max = items.length ? items[0].v : 0;
      var rows = items.map(function (r) {
        return {
          name: r.name, val: fmtRate(r.v), frac: max > 0 ? r.v / max : 0, entity: r.entity,
          aria: r.name + ' 下载 ' + fmtRate(r.rx) + ' 上传 ' + fmtRate(r.tx)
        };
      });
      return { title: '各网卡当前速率', meta: ifs.length ? ifs.length + ' 个接口' : '接口', color: 'var(--net)', rows: rows, empty: '未检测到网络接口' };
    }
    if (metric === 'disk') {
      var disks = storage.disks || [];
      var items = disks.map(function (d) {
        var v = (Number(d.read_mbps) || 0) + (Number(d.write_mbps) || 0);
        return { name: d.name, v: v, r: d.read_mbps, w: d.write_mbps, entity: ent('disk', d.name) };
      }).sort(function (a, b) { return b.v - a.v; }).slice(0, 10);
      var max = items.length ? items[0].v : 0;
      var rows = items.map(function (r) {
        return {
          name: r.name, val: fmtRate(r.v), frac: max > 0 ? r.v / max : 0, entity: r.entity,
          aria: r.name + ' 读取 ' + fmtRate(r.r) + ' 写入 ' + fmtRate(r.w)
        };
      });
      return { title: '各磁盘当前吞吐', meta: disks.length ? disks.length + ' 块磁盘' : '磁盘', color: 'var(--disk)', rows: rows, empty: '暂未获取磁盘吞吐数据' };
    }
    if (metric === 'temp') {
      var items = (sensors.items || []).filter(function (it) { return it && it.temp_c != null && !isNaN(it.temp_c); });
      items.sort(function (a, b) { return Number(b.temp_c) - Number(a.temp_c); });
      var rows = items.slice(0, 10).map(function (it) {
        var label = it.display_label || sensFallbackName(it.label || it.id || '传感器', it.kind);
        return {
          name: label, val: fmtTemp(it.temp_c), frac: clamp((Number(it.temp_c) - 20) / 70, 0, 1),
          aria: label + ' ' + fmtTemp(it.temp_c)
        };
      });
      return { title: '传感器当前温度', meta: items.length ? items.length + ' 个读数' : '传感器', color: 'var(--temp)', rows: rows, empty: '暂未获取温度传感器数据' };
    }
    if (metric === 'gpu' || metric === 'npu') {
      var acc = ctx[metric] || {};
      var items = acc.items || [];
      var rows = items.map(function (it, idx) {
        var b = (it.busy != null && !isNaN(it.busy)) ? Number(it.busy) : null;
        var name = it.model || ('设备 ' + (idx + 1));
        var id = it.index != null ? it.index : idx;
        return {
          name: name, val: b == null ? '—' : fmtPct0(b), frac: b == null ? 0 : clamp(b / 100, 0, 1),
          entity: ent(metric, id), aria: name + ' ' + (b == null ? '读数不可用' : fmtPct0(b))
        };
      });
      return {
        title: (metric === 'gpu' ? 'GPU' : 'NPU') + ' 当前状态',
        meta: items.length ? items.length + ' 个设备' : '设备',
        color: metric === 'gpu' ? 'var(--gpu)' : 'var(--npu)', rows: rows, empty: '未检测到设备'
      };
    }
    return { title: '', meta: '', color: 'var(--ink-3)', rows: [], empty: '暂无数据' };
  }

  // 数据不足时给出「还需约 X」：enough 判定要求覆盖过半且至少 3 个样本
  function histRemainText(h) {
    if (!h || h.enough !== false) return '';
    var cover = Number(h.coverage_seconds || 0);
    var span = Number(h.range_seconds || 0);
    if (!(span > 0)) return '';
    var need = Math.max(0, span * 0.5 - cover);
    if (need <= 0) return '';
    if (need < 3600) return ' · 还需约 ' + Math.max(1, Math.ceil(need / 60)) + ' 分钟';
    if (need < 86400) return ' · 还需约 ' + Math.max(1, Math.ceil(need / 3600)) + ' 小时';
    return ' · 还需约 ' + Math.max(1, Math.ceil(need / 86400)) + ' 天';
  }

  function renderOvTrend(ctx) {
    var tabs = byId('trendTabs');
    var metric = OV_TREND[state.ovTrend] ? state.ovTrend : 'cpu';
    if (!ctx && state.snapshot && !state.snapshot.loading) ctx = snapCtx(state.snapshot);

    if (tabs) {
      var hasGpu = !!(ctx && ctx.gpu && ctx.gpu.available);
      var hasNpu = !!(ctx && ctx.npu && ctx.npu.available);
      var gpuTab = $('.seg[data-ovtrend="gpu"]', tabs);
      var npuTab = $('.seg[data-ovtrend="npu"]', tabs);
      var visChanged = false;
      if (gpuTab && gpuTab.hidden === hasGpu) { gpuTab.hidden = !hasGpu; visChanged = true; }
      if (npuTab && npuTab.hidden === hasNpu) { npuTab.hidden = !hasNpu; visChanged = true; }
      if (metric === 'gpu' && !hasGpu) metric = 'cpu';
      if (metric === 'npu' && !hasNpu) metric = 'cpu';
      state.ovTrend = metric;
      var activeBtn = $('.seg[data-ovtrend="' + metric + '"]', tabs);
      var cur = $('.seg.on', tabs);
      if (cur !== activeBtn && activeBtn) {
        $$('.seg', tabs).forEach(function (b) { b.classList.toggle('on', b === activeBtn); });
        if (trendTabsLens) trendTabsLens.set(activeBtn, false);
        visChanged = true;
      }
      $$('.seg', tabs).forEach(function (b) { var pressed = b === activeBtn ? 'true' : 'false'; if (b.getAttribute('aria-pressed') !== pressed) b.setAttribute('aria-pressed', pressed); });
      if (tabs.dataset.active !== metric) tabs.dataset.active = metric;
      if (visChanged && trendTabsLens) trendTabsLens.refresh();
    }

    var m = OV_TREND[metric];
    var conf = heroConf('ovTrend');
    var h = (state.history && state.history.range === state.historyRange) ? state.history : null;
    var range = state.historyRange;
    var sub = h
      ? ((OV_RANGE_TXT[range] || '') + ' · 40 段平均' + (h.enough === false ? ' · 数据积累中' + histRemainText(h) : ''))
      : (state.historyError ? '历史数据读取失败 · 可在页面顶部重试' : '正在读取历史数据…');
    setText('trendSub', sub);
    if (!m || !conf) return;
    var hc = $('.herochart[data-hero="ovTrend"]');
    // 与主图同一口径：图名 + 时间范围 + 序列清单（不再只写「XX 趋势」）
    if (hc) {
      var ovSeries = (conf.series || []).map(function (s) { return s.name; }).join('、');
      setAttrIf(hc, 'aria-label', m.label + '趋势，' + (OV_RANGE_TXT[range] || '') +
        '，' + (ovSeries || '未选择曲线'));
    }

    // KPI 与统计
    var firstKey = conf.series[0].hist;
    var st0 = histStats(firstKey);
    var kpiVal, kpiNote;
    var statsDef;
    if (metric === 'net' || metric === 'disk') {
      var pre = metric === 'net' ? ['下载', '上传'] : ['读取', '写入'];
      var stA = histStats(conf.series[0].hist);
      var stB = histStats(conf.series[1].hist);
      var avgSum = (stA.avg != null || stB.avg != null) ? (Number(stA.avg || 0) + Number(stB.avg || 0)) : null;
      kpiVal = fmtRate(avgSum);
      // 网络 / 磁盘分方向显示各自峰值：把两个方向的桶均值峰值相加不是有意义的读数
      kpiNote = (stA.max == null && stB.max == null)
        ? '—'
        : (pre[0] + '峰值 ' + fmtRate(stA.max) + ' · ' + pre[1] + '峰值 ' + fmtRate(stB.max));
      statsDef = [
        [pre[0] + '平均', fmtRate(stA.avg)],
        [pre[0] + '峰值', fmtRate(stA.max)],
        [pre[1] + '平均', fmtRate(stB.avg)],
        [pre[1] + '峰值', fmtRate(stB.max)]
      ];
    } else {
      kpiVal = ovFmt(metric, st0.avg);
      var pk1 = histPeak(firstKey);
      kpiNote = pk1.v == null ? '—' : '峰值 ' + ovFmt(metric, pk1.v) + (pk1.ts != null ? ' · ' + timeLabel(range, pk1.ts) : '');
      statsDef = [
        ['平均', ovFmt(metric, st0.avg)],
        ['峰值', ovFmt(metric, st0.max)],
        ['最低', ovFmt(metric, st0.min)],
        metric === 'temp' ? ['硬盘峰值', ovFmt('temp', histStats('tempDisk').max)] : ['', '']
      ];
    }
    setText('trendKpiLabel', m.label);
    setText('trendKpiVal', kpiVal);
    setText('trendKpiNote', kpiNote);
    for (var si = 0; si < 4; si++) {
      var sw = byId('trendStat' + si + 'W');
      if (!sw) continue;
      var def = statsDef[si] || ['', ''];
      sw.hidden = !def[0];
      setText('trendStat' + si + 'L', def[0]);
      setText('trendStat' + si + 'V', def[1]);
    }
    var legendEl = byId('trendLegend');
    if (legendEl) {
      var lgHtml = conf.series.length > 1 ? conf.series.map(function (s) {
        return '<span class="lg" style="--sc:' + s.color + '"><i></i>' + esc(s.name) + '</span>';
      }).join('') : '';
      if (legendEl._html !== lgHtml) {
        legendEl.innerHTML = lgHtml;
        legendEl._html = lgHtml;
      }
      legendEl.hidden = conf.series.length <= 1;
    }

    // 当前排行侧栏（来自最新快照）
    if (ctx) {
      var side = ovSideData(ctx, metric);
      setText('trendSideTitle', side.title);
      setText('trendSideMeta', side.meta);
      var sideHtml;
      if (!side.rows.length) {
        sideHtml = '<div class="ts-empty">' + esc(side.empty) + '</div>';
      } else {
        sideHtml = side.rows.map(function (r) {
          var attrs = r.entity
            ? ' data-entity="' + esc(r.entity) + '" role="button" tabindex="0" aria-label="' + esc(r.aria + '，查看详情') + '"'
            : '';
          return '<div class="ts-row"' + attrs + '>' +
            '<i class="ts-dot" style="background:' + side.color + '"></i>' +
            '<span class="ts-name" title="' + esc(r.name) + '">' + esc(r.name) + '</span>' +
            '<span class="ts-track"><i style="width:' + (clamp(r.frac, 0, 1) * 100).toFixed(1) + '%;--c:' + side.color + '"></i></span>' +
            '<b class="ts-val" title="' + esc(r.val) + '">' + esc(r.val) + '</b></div>';
        }).join('');
      }
      setHTMLCached('trendSide', sideHtml);
    }

    // 区间峰值（CPU / 内存 / 温度 / 网络）：统一取瞬时峰值与出现时刻
    var pCpu = histPeak('cpu');
    var pMem = histPeak('mem');
    var pTemp = histPeak('tempCpu');
    if (pTemp.v == null) pTemp = histPeak('tempDisk');
    var pNetRx = histPeak('netRx');
    var pNetTx = histPeak('netTx');
    setText('tpCpuVal', pCpu.v == null ? '—' : fmtPct0(pCpu.v));
    setText('tpCpuTime', pCpu.ts == null ? '—' : timeLabel(range, pCpu.ts));
    setText('tpMemVal', pMem.v == null ? '—' : fmtPct0(pMem.v));
    setText('tpMemTime', pMem.ts == null ? '—' : timeLabel(range, pMem.ts));
    setText('tpTempVal', pTemp.v == null ? '—' : fmtTemp(pTemp.v));
    setText('tpTempTime', pTemp.ts == null ? '—' : timeLabel(range, pTemp.ts));
    setText('tpNetVal', pNetRx.v == null ? '—' : '↓ ' + fmtRate(pNetRx.v));
    setText('tpNetTime', pNetTx.v == null ? '—' : '↑ ' + fmtRate(pNetTx.v));
  }

  function applyOvTrend(id, animate) {
    if (!OV_TREND[id]) id = 'cpu';
    var changed = state.ovTrend !== id;
    state.ovTrend = id;
    var tabs = byId('trendTabs');
    if (tabs) {
      var btn = $('.seg[data-ovtrend="' + id + '"]', tabs);
      if (btn) {
        $$('.seg', tabs).forEach(function (b) {
          b.classList.toggle('on', b === btn);
          b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
        });
        if (trendTabsLens) trendTabsLens.set(btn, animate !== false);
      }
      tabs.dataset.active = id;
    }
    if (changed) swapTrendChart();
    renderOvTrend();
    drawHeroCharts();
  }

  // 趋势图切换：指标 / 范围变化时淡入，避免瞬时替换
  function swapTrendChart() {
    var hc = heroCharts['ovTrend'];
    if (!hc || !hc.closest) return;
    var main = hc.closest('.trend-main');
    if (!main) return;
    main.classList.remove('is-swap');
    void main.offsetWidth;
    main.classList.add('is-swap');
  }

  function syncRangeControls(animate) {
    [[byId('rangeSeg'), rangeLens], [byId('ovRangeSeg'), trendRangeLens]].forEach(function (pair) {
      var seg = pair[0], lens = pair[1];
      if (!seg) return;
      var target = $$('.seg', seg).filter(function (b) { return b.dataset.range === state.historyRange; })[0];
      if (!target) return;
      $$('.seg', seg).forEach(function (b) { b.classList.toggle('on', b === target); });
      if (lens) lens.set(target, animate !== false);
    });
  }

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
  // ---------- 硬盘温度：每块盘独占一行，各自带一条时间轴 ----------

  function driveRowScale(e) {
    // 每块盘用自己的纵轴范围：只看这一块盘自己的波动，才能看出峰值起伏
    var vals = [];
    if (e.hist && e.hist.values) {
      e.hist.values.forEach(function (v) { if (v != null && !isNaN(v)) vals.push(Number(v)); });
    }
    if (e.temp_c != null && !isNaN(e.temp_c)) vals.push(Number(e.temp_c));
    if (!vals.length) return null;
    var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
    if (hi - lo < 3) { var mid = (hi + lo) / 2; lo = mid - 1.5; hi = mid + 1.5; }
    var pad = Math.max(0.8, (hi - lo) * 0.18);
    lo -= pad; hi += pad;
    var th = e.thresholds || {};
    if (th.warn != null) {
      var w = Number(th.warn);
      // 阈值离当前读数不远时纳入视野，看得出还剩多少余量
      if (isFinite(w) && w > lo && w < hi + 10) hi = Math.max(hi, w + pad * 0.5);
    }
    lo = Math.floor(lo); hi = Math.ceil(hi);
    if (hi - lo < 4) hi = lo + 4;
    return { min: lo, max: hi };
  }
  function driveRowBits(e) {
    var bits = [e.typeName];
    if (e.diskSize) bits.push(fmtBytes(e.diskSize));
    if (e.diskArray) {
      if (e.diskArraySingle) {
        bits.push(e.diskArrayLabel || '单盘');
        bits.push('无冗余');
      } else {
        var lvl = e.diskArrayLevel ? String(e.diskArrayLevel).toUpperCase().replace(/RAID/, 'RAID ') : '';
        bits.push(e.diskArray + (lvl ? ' ' + lvl : ''));
        if (e.diskSlot != null) bits.push('阵列槽位 ' + e.diskSlot);
      }
    }
    return bits;
  }
  function driveRowTags(e) {
    var tags = [];
    if (e.diskSystem) tags.push('<span class="drv-tag is-sys">系统盘</span>');
    // 成员状态只出一个标签：故障 > 热备 > 其它状态
    if (e.diskFaulty) tags.push('<span class="drv-tag is-bad">故障</span>');
    else if (e.diskSpare) tags.push('<span class="drv-tag">热备</span>');
    else if (e.diskMemberState && e.diskMemberState !== 'active' && e.diskMemberState.indexOf('in_sync') === -1) {
      tags.push('<span class="drv-tag is-warn">' + esc(memberStateLabel(e.diskMemberState)) + '</span>');
    }
    if (e.diskAsleep) tags.push('<span class="drv-tag">已休眠</span>');
    else if (e.diskTempSkipped) tags.push('<span class="drv-tag">休眠中</span>');
    return tags.join('');
  }
  function renderDriveRow(e, rowEl) {
    var NS = 'http://www.w3.org/2000/svg';
    var tier = e.tier;
    var th = e.thresholds || {};
    var warn = (th.warn != null && isFinite(Number(th.warn))) ? Number(th.warn) : null;
    rowEl.classList.toggle('is-warn', tier === 'warn');
    rowEl.classList.toggle('is-crit', tier === 'crit');

    var idEl = rowEl.querySelector('.drv-id');
    if (idEl) idEl.textContent = e.diskName;
    var devEl = rowEl.querySelector('.drv-dev');
    if (devEl) { devEl.textContent = e.diskDevice || ''; devEl.hidden = !e.diskDevice; }
    var subEl = rowEl.querySelector('.drv-sub');
    if (subEl) subEl.textContent = driveRowBits(e).join(' · ');
    var modelEl = rowEl.querySelector('.drv-model');
    if (modelEl) {
      modelEl.textContent = e.diskModel || '';
      modelEl.hidden = !e.diskModel;
      modelEl.title = e.diskModel || '';
    }
    var tagsEl = rowEl.querySelector('.drv-tags');
    if (tagsEl) {
      var tags = driveRowTags(e);
      tagsEl.innerHTML = tags;
      tagsEl.hidden = !tags;
    }

    var valEl = rowEl.querySelector('.drv-val b');
    var unitEl = rowEl.querySelector('.drv-val > span');
    var hasTemp = e.temp_c != null && !isNaN(e.temp_c);
    var mutedTxt = hasTemp ? '' : diskSleepTxt(e.diskAsleep, e.diskTempSkipped);
    if (valEl) {
      valEl.textContent = mutedTxt || (hasTemp ? fmtNum(e.temp_c, 1) : '—');
      valEl.classList.toggle('is-hot', !!tier);
      valEl.classList.toggle('is-muted', !!mutedTxt);
    }
    if (unitEl) unitEl.hidden = !!mutedTxt;
    var stateEl = rowEl.querySelector('.drv-state');
    if (stateEl) {
      if (tier) {
        stateEl.hidden = false;
        stateEl.textContent = tier === 'crit' ? '告警' : '留意';
      } else {
        stateEl.hidden = true;
        stateEl.textContent = '';
      }
    }
    var statEl = rowEl.querySelector('.drv-stat');
    if (statEl) {
      if (e.hist && e.hist.stats && e.hist.stats.points && e.hist.stats.avg != null) {
        var st = e.hist.stats;
        statEl.textContent = '均 ' + fmtNum(st.avg, 1) + '°C · 峰 ' + fmtNum(st.max, 1) + '°C';
      } else {
        statEl.textContent = state.history ? '历史积累中' : (state.historyError ? '历史数据读取失败' : '历史读取中…');
      }
    }
    var thrTagEl = rowEl.querySelector('.drv-thr-tag');
    if (thrTagEl) {
      thrTagEl.hidden = warn == null;
      var thrTagTxt = thrTagEl.querySelector('span');
      if (thrTagTxt && warn != null) thrTagTxt.textContent = '留意 ' + fmtNum(warn, 0) + '°C';
    }

    // 曲线：渐变面积 + 折线 + 此刻实时点 + 留意阈值虚线
    var color = tier ? 'var(--red)' : e.driveColor;
    var scale = driveRowScale(e);
    var svg = rowEl.querySelector('.drv-plot svg');
    var thrEl = rowEl.querySelector('.drv-thr');
    var emptyEl = rowEl.querySelector('.drv-empty');
    var vals = (e.hist && e.hist.values) ? e.hist.values : [];
    if (svg) {
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      if (!scale) {
        if (thrEl) thrEl.hidden = true;
        if (emptyEl) {
          emptyEl.hidden = false;
          emptyEl.textContent = state.history ? '历史积累中' : (state.historyError ? '历史数据读取失败' : '历史读取中…');
        }
      } else {
        if (emptyEl) emptyEl.hidden = true;
        var lo = scale.min, hi = scale.max;
        [5, 75, 145].forEach(function (y) {
          var g = document.createElementNS(NS, 'line');
          g.setAttribute('x1', '0'); g.setAttribute('x2', '600');
          g.setAttribute('y1', String(y)); g.setAttribute('y2', String(y));
          g.setAttribute('class', 'drv-gridline');
          svg.appendChild(g);
        });
        // 缺测处断线：不让「没有数据」被画成「指标平稳」
        var segs = chartSegments(vals, 40, function (v, i) {
          var vv = Math.max(lo, Math.min(hi, v));
          return [(i / 39) * 600, Math.max(5, Math.min(145, 145 - ((vv - lo) / (hi - lo || 1)) * 140))];
        });
        if (segs.length) {
          var gid = 'drv-g-' + String(e.label || '').replace(/[^\w]/g, '');
          var defs = document.createElementNS(NS, 'defs');
          svgGradient(defs, gid, color, .22);
          svg.appendChild(defs);
          segs.forEach(function (pts) {
            var area = document.createElementNS(NS, 'path');
            area.setAttribute('d', segAreaD(pts, 145));
            area.setAttribute('class', 'drv-area');
            area.setAttribute('fill', 'url(#' + gid + ')');
            svg.appendChild(area);
            var line = document.createElementNS(NS, 'path');
            line.setAttribute('d', segPathD(pts));
            line.setAttribute('class', 'drv-line');
            line.style.stroke = color;
            svg.appendChild(line);
          });
          svgTitle(svg, (e.diskName || e.label || '硬盘') + ' 温度走势',
            '近 ' + (state.historyRange || '1h') + ' 每块盘自己的纵轴范围');
        }
        if (thrEl) {
          if (warn != null && warn >= lo && warn <= hi) {
            // 与 SVG 同一套映射（y = 145 − 比例 × 140，viewBox 150 高），否则虚线与刻度对不上
            var t = (warn - lo) / (hi - lo || 1);
            var pctTop = ((145 - t * 140) / 150) * 100;
            thrEl.hidden = false;
            thrEl.style.top = pctTop.toFixed(2) + '%';
          } else {
            thrEl.hidden = true;
          }
        }
        var axisSpans = rowEl.querySelectorAll('.drv-axis span');
        var axVals = [hi, (lo + hi) / 2, lo];
        for (var a = 0; a < axisSpans.length; a++) {
          axisSpans[a].textContent = fmtNum(axVals[a], 0) + '°C';
        }
      }
    }
    rowEl.title = e.diskName + (e.diskDevice ? ' · ' + e.diskDevice : '') + (e.diskModel ? ' · ' + e.diskModel : '') +
      (tier
        ? ' · ' + (tier === 'crit' ? '达到告警阈值 ' : '超过留意阈值 ') +
          fmtNum(tier === 'crit' ? th.crit : th.warn, 0) + '°C'
        : '') +
      (e.diskAsleep ? ' · 已休眠（未主动读取温度）' : (e.diskTempSkipped ? ' · 休眠中（已跳过温度读取以免唤醒）' : '')) +
      ' · 点击查看磁盘详情';
  }
  function renderSensDrives(model) {
    var card = byId('diskTempCard');
    var host = byId('diskTempGrid');
    var metaEl = byId('diskTempMeta');
    var noteEl = byId('diskTempNote');
    var drives = model.drives || [];
    if (card) card.hidden = !drives.length;
    if (!drives.length) return;
    var hottest = null, alertN = 0;
    drives.forEach(function (e) {
      if (e.temp_c != null && !isNaN(e.temp_c) && (!hottest || Number(e.temp_c) > Number(hottest.temp_c))) hottest = e;
      if (e.tier) alertN++;
    });
    if (card) card.classList.toggle('has-alert', alertN > 0);
    if (metaEl) {
      var bits = [drives.length + ' 块盘'];
      if (hottest) {
        bits.push('最高 ' + fmtTemp(hottest.temp_c) + '（' + hottest.diskName +
          (hottest.diskDevice ? ' · ' + hottest.diskDevice : '') + '）');
      }
      var asleepN = drives.filter(function (e) { return e.diskAsleep; }).length;
      var sleepN = drives.filter(function (e) { return !e.diskAsleep && e.diskTempSkipped; }).length;
      if (asleepN) bits.push(asleepN + ' 块已休眠');
      if (sleepN) bits.push(sleepN + ' 块休眠中');
      if (alertN) bits.push(alertN + ' 块偏高');
      metaEl.textContent = bits.join(' · ');
    }
    if (noteEl) {
      // 阈值不在此处直写数字（易与实际生效值混淆），改为跳转到「预警设置」调整
      noteEl.textContent = '曲线为该盘这段时间的温度走势，虚线为留意阈值；阈值按硬盘类型自动匹配，可在「预警设置」中调整。';
    }
    if (!host) return;
    var sig = drives.map(function (e) { return e.label + '@' + e.driveType; }).join('|');
    if (host.dataset.sig !== sig) {
      host.dataset.sig = sig;
      replaceHTML(host, drives.map(function (e) {
        return '<div class="drv-row" data-drv-label="' + esc(e.label) + '" data-entity="' + esc(ent('disk', e.diskMeta || e.diskName)) +
          '" role="button" tabindex="0" style="--dc:' + e.driveColor + '">' +
          '<div class="drv-idcol">' +
            '<div class="drv-name"><i class="drv-dot" aria-hidden="true"></i>' +
              '<b class="drv-id"></b><em class="drv-dev"></em></div>' +
            '<div class="drv-sub"></div>' +
            '<div class="drv-model"></div>' +
            '<div class="drv-tags"></div>' +
          '</div>' +
          '<div class="drv-chart">' +
            '<div class="drv-axis"><span>—</span><span>—</span><span>—</span></div>' +
            '<div class="drv-plot">' +
              '<svg viewBox="0 0 600 150" preserveAspectRatio="none" aria-hidden="true"></svg>' +
              '<span class="drv-cursor"></span>' +
              '<span class="drv-thr" hidden></span>' +
              '<div class="hc-tip drv-tip"></div>' +
              '<span class="drv-empty" hidden>历史积累中</span>' +
            '</div>' +
          '</div>' +
          '<div class="drv-valu">' +
            '<div class="drv-val"><b>—</b><span>°C</span><em class="drv-state" hidden></em></div>' +
            '<div class="drv-stat">—</div>' +
            '<div class="drv-thr-tag" hidden><i aria-hidden="true"></i><span></span></div>' +
          '</div>' +
        '</div>';
      }).join('') +
      '<div class="drv-xrow"><div class="drv-xaxis"><span>—</span><span>—</span><span>此刻</span></div></div>');
    }
    var byLabel = {};
    drives.forEach(function (e) { byLabel[e.label] = e; });
    host._drvMap = byLabel;
    $$('.drv-row', host).forEach(function (rowEl) {
      var e = byLabel[rowEl.dataset.drvLabel];
      if (!e) return;
      renderDriveRow(e, rowEl);
    });
    var times = histTimes();
    $$('.drv-xaxis span', host).forEach(function (sp, i) {
      var idx = i === 0 ? 0 : (i === 1 ? 19 : 39);
      sp.textContent = (i === 2) ? '此刻' : ((times && times[idx] != null) ? timeLabel(state.historyRange, times[idx]) : '—');
    });
  }
  function initDriveInteractions() {
    var host = byId('diskTempGrid');
    if (!host || host._drvBound) return;
    host._drvBound = true;
    function plotOf(node) {
      while (node && node !== host) {
        if (node.classList && node.classList.contains('drv-plot')) return node;
        node = node.parentNode;
      }
      return null;
    }
    function clearAll() {
      $$('.drv-cursor', host).forEach(function (c) { c.classList.remove('on'); });
      $$('.drv-tip', host).forEach(function (t) { t.classList.remove('on'); });
    }
    host.addEventListener('pointermove', function (ev) {
      var plot = plotOf(ev.target);
      if (!plot) { clearAll(); return; }
      var rowEl = plot.parentNode && plot.parentNode.parentNode;
      var map = host._drvMap || {};
      var e = rowEl && rowEl.dataset ? map[rowEl.dataset.drvLabel] : null;
      if (!e) return;
      var rect = plot.getBoundingClientRect();
      var pw = rect.width || 1;
      var rel = clamp((ev.clientX - rect.left) / pw, 0, 1);
      var i = Math.min(39, Math.max(0, Math.floor(rel * 40)));
      var pct = ((i + 0.5) / 40) * 100;
      // 竖线在所有盘之间同步，便于比较同一时刻的读数
      $$('.drv-row', host).forEach(function (r) {
        var c = r.querySelector('.drv-cursor');
        if (c) { c.style.left = pct + '%'; c.classList.add('on'); }
      });
      var vals = (e.hist && e.hist.values) ? e.hist.values : [];
      // 缺测点不展示：吸附到最近的「有值」采样点，避免提示框出现「—」
      function hasVal(idx) {
        var vv = vals[idx];
        return vv != null && !isNaN(vv);
      }
      if (!hasVal(i)) {
        var found = -1;
        for (var dist = 1; dist < 40 && found < 0; dist++) {
          if (i - dist >= 0 && hasVal(i - dist)) found = i - dist;
          else if (i + dist < 40 && hasVal(i + dist)) found = i + dist;
        }
        if (found < 0) return;
        i = found;
        pct = ((i + 0.5) / 40) * 100;
        $$('.drv-row', host).forEach(function (r) {
          var c = r.querySelector('.drv-cursor');
          if (c) { c.style.left = pct + '%'; c.classList.add('on'); }
        });
      }
      var v = vals[i];
      var times = histTimes();
      var tip = plot.querySelector('.drv-tip');
      if (tip) {
        var color = e.tier ? 'var(--red)' : e.driveColor;
        tip.innerHTML = '<span class="ht-t">' +
          esc(times && times[i] != null ? timeLabel(state.historyRange, times[i]) : '—') + '</span>' +
          '<span class="ht-r"><i style="background:' + color + '"></i>' + esc(e.diskName) +
          '<b>' + esc(v == null ? '—' : fmtTemp(v)) + '</b></span>';
        tip.classList.add('on');
        var tw = tip.offsetWidth || 0;
        var center = (pct / 100) * pw;
        if (tw) center = Math.max(tw / 2 + 4, Math.min(pw - tw / 2 - 4, center));
        tip.style.left = center + 'px';
      }
    });
    host.addEventListener('pointerleave', clearAll);
  }
  function sensTipHtmlFor(kind, key, model) {
    if (kind === 'chip') {
      var e = null;
      model.entries.forEach(function (x) { if (x.label === key) e = x; });
      if (!e) return '';
      var cur = (e.temp_c != null && !isNaN(e.temp_c)) ? fmtTemp(e.temp_c) : '—';
      var histTxt = '历史积累中';
      if (e.hist && e.hist.stats && e.hist.stats.points && e.hist.stats.avg != null) {
        var s = e.hist.stats;
        histTxt = sensRangeLabel() + ' 均 ' + fmtNum(s.avg, 1) + '°C · 峰 ' + fmtNum(s.max, 1) + '°C · 低 ' + fmtNum(s.min, 1) + '°C';
      } else if (state.historyError) {
        histTxt = '历史读取失败';
      }
      return '<span class="st-t"><i style="--st-dot:' + e.color + '"></i>' + esc(e.display || e.label) + '</span>' +
        '<span class="st-r">' + esc(sensCatName(e.cat)) + ' · 当前 ' + esc(cur) + ' · ' + (e.visible ? '已显示' : '已隐藏') + '</span>' +
        '<span class="st-r">' + esc(histTxt) + '</span>' +
        '<span class="st-h">' + (e.visible ? '点击隐藏曲线' : '点击显示曲线') + '</span>';
    }
    if (kind === 'cat') {
      var c = null;
      model.cats.forEach(function (x) { if (x.id === key) c = x; });
      if (!c) return '';
      var shown = 0;
      c.items.forEach(function (x) { if (x.visible) shown++; });
      var maxTxt = c.maxItem
        ? (fmtTemp(c.maxItem.temp_c) + ' · ' + (c.maxItem.display || c.maxItem.label))
        : '等待读数';
      return '<span class="st-t"><i style="--st-dot:' + c.color + '"></i>' + esc(c.name) + ' · ' + c.items.length + ' 个传感器</span>' +
        '<span class="st-r">当前最高 ' + esc(maxTxt) + '</span>' +
        '<span class="st-r">显示 ' + shown + ' / ' + c.items.length + ' 条曲线</span>' +
        '<span class="st-h">' + (c.on ? '点击隐藏整类曲线' : '点击显示整类曲线') + '</span>';
    }
    return '';
  }
  function positionSensTip(ev, target) {
    if (!sensTipEl) return;
    var w = sensTipEl.offsetWidth || 220;
    var h = sensTipEl.offsetHeight || 64;
    var vw = window.innerWidth, vh = window.innerHeight;
    var x = 0, y = 0;
    if (ev && typeof ev.clientX === 'number') {
      x = ev.clientX;
      y = ev.clientY - 12;
    } else if (target && target.getBoundingClientRect) {
      var r = target.getBoundingClientRect();
      x = r.left + r.width / 2;
      y = r.top - 6;
    } else {
      return;
    }
    var left = clamp(x - w / 2, 8, Math.max(8, vw - w - 8));
    var top = y - h;
    if (top < 8) {
      top = (ev && typeof ev.clientY === 'number')
        ? (ev.clientY + 20)
        : (target ? target.getBoundingClientRect().bottom + 8 : 8);
    }
    if (top + h > vh - 8) top = Math.max(8, vh - h - 8);
    sensTipEl.style.left = left.toFixed(1) + 'px';
    sensTipEl.style.top = top.toFixed(1) + 'px';
  }
  function showSensTip(kind, key, target, ev) {
    if (!sensTipEl) sensTipEl = byId('sensTip');
    if (!sensTipEl) return;
    var html = sensTipHtmlFor(kind, key, buildSensModel());
    if (!html) { hideSensTip(); return; }
    sensTipKind = kind;
    sensTipKey = key;
    sensTipEl.innerHTML = html;
    sensTipEl.classList.add('on');
    sensTipEl.setAttribute('aria-hidden', 'false');
    positionSensTip(ev, target);
  }
  function refreshSensTip() {
    if (!sensTipEl || !sensTipEl.classList.contains('on')) return;
    var html = sensTipHtmlFor(sensTipKind, sensTipKey, buildSensModel());
    if (html) sensTipEl.innerHTML = html;
  }
  function hideSensTip() {
    if (!sensTipEl) return;
    sensTipKind = '';
    sensTipKey = '';
    sensTipEl.classList.remove('on');
    sensTipEl.setAttribute('aria-hidden', 'true');
  }
  function applySensHi() {
    var label = state.sensHover;
    var cat = state.sensHoverCat;
    var host = byId('sensChips');
    var chartLabel = label;
    var chartCat = cat;
    if (host) {
      var catVisible = false;
      if (cat) {
        $$('.sens-chip', host).forEach(function (btn) {
          if (btn.dataset.sensChipCat === cat && btn.classList.contains('is-on')) catVisible = true;
        });
      }
      if (cat && !catVisible) chartCat = null;
      $$('.sens-chip', host).forEach(function (btn) {
        var hover = (!!label && btn.dataset.sensToggle === label) ||
          (!!cat && btn.dataset.sensChipCat === cat);
        btn.classList.toggle('is-hover', hover);
        // 悬停已关闭的项时只高亮开关，不把图上所有可见曲线一起压暗
        if (hover && btn.classList.contains('is-off') && !!label) chartLabel = null;
      });
      host.classList.toggle('has-hi', !!label || !!cat);
    }
    var catHost = byId('sensCats');
    if (catHost) {
      $$('.tcat', catHost).forEach(function (btn) {
        btn.classList.toggle('is-hover', !!cat && btn.dataset.sensCat === cat);
      });
    }
    var hc = heroCharts['sensTemp'];
    if (!hc) return;
    $$('[data-sens-label]', hc).forEach(function (el) {
      var on = true;
      if (chartLabel) on = el.getAttribute('data-sens-label') === chartLabel;
      else if (chartCat) on = el.getAttribute('data-sens-series-cat') === chartCat;
      el.classList.toggle('is-dim', !!(chartLabel || chartCat) && !on);
    });
  }
  function initSensorInteractions() {
    var host = byId('sensChips');
    var catHost = byId('sensCats');
    function chipOf(target) {
      return target && target.closest ? target.closest('.sens-chip') : null;
    }
    function tileOf(target) {
      return target && target.closest ? target.closest('.tcat[data-sens-cat]') : null;
    }
    if (host) {
      host.addEventListener('pointerover', function (ev) {
        var chip = chipOf(ev.target);
        if (!chip) return;
        var l = chip.dataset.sensToggle;
        if (l !== state.sensHover || state.sensHoverCat) {
          state.sensHover = l || null;
          state.sensHoverCat = null;
          applySensHi();
        }
        showSensTip('chip', l, chip, ev);
      });
      host.addEventListener('pointermove', function (ev) {
        if (sensTipKind === 'chip') positionSensTip(ev, null);
      });
      host.addEventListener('pointerout', function (ev) {
        var chip = chipOf(ev.target);
        if (!chip) return;
        if (chipOf(ev.relatedTarget)) return;
        if (state.sensHover) { state.sensHover = null; applySensHi(); }
        if (sensTipKind === 'chip') hideSensTip();
      });
      host.addEventListener('pointerleave', function () {
        if (state.sensHover) { state.sensHover = null; applySensHi(); }
        if (sensTipKind === 'chip') hideSensTip();
      });
      host.addEventListener('focusin', function (ev) {
        var chip = chipOf(ev.target);
        if (!chip) return;
        var l = chip.dataset.sensToggle;
        if (l) {
          state.sensHover = l;
          state.sensHoverCat = null;
          applySensHi();
          showSensTip('chip', l, chip, null);
        }
      });
      host.addEventListener('focusout', function (ev) {
        var chip = chipOf(ev.target);
        if (!chip) return;
        if (chipOf(ev.relatedTarget)) return;
        if (state.sensHover) { state.sensHover = null; applySensHi(); }
        if (sensTipKind === 'chip') hideSensTip();
      });
    }
    if (catHost) {
      catHost.addEventListener('pointerover', function (ev) {
        var tile = tileOf(ev.target);
        if (!tile) return;
        var id = tile.dataset.sensCat;
        if (id !== state.sensHoverCat || state.sensHover) {
          state.sensHoverCat = id || null;
          state.sensHover = null;
          applySensHi();
        }
        showSensTip('cat', id, tile, ev);
      });
      catHost.addEventListener('pointermove', function (ev) {
        if (sensTipKind === 'cat') positionSensTip(ev, null);
      });
      catHost.addEventListener('pointerout', function (ev) {
        var tile = tileOf(ev.target);
        if (!tile) return;
        if (tileOf(ev.relatedTarget)) return;
        if (state.sensHoverCat) { state.sensHoverCat = null; applySensHi(); }
        if (sensTipKind === 'cat') hideSensTip();
      });
      catHost.addEventListener('pointerleave', function () {
        if (state.sensHoverCat) { state.sensHoverCat = null; applySensHi(); }
        if (sensTipKind === 'cat') hideSensTip();
      });
      catHost.addEventListener('focusin', function (ev) {
        var tile = tileOf(ev.target);
        if (!tile) return;
        var id = tile.dataset.sensCat;
        if (id) {
          state.sensHoverCat = id;
          state.sensHover = null;
          applySensHi();
          showSensTip('cat', id, tile, null);
        }
      });
      catHost.addEventListener('focusout', function (ev) {
        var tile = tileOf(ev.target);
        if (!tile) return;
        if (tileOf(ev.relatedTarget)) return;
        if (state.sensHoverCat) { state.sensHoverCat = null; applySensHi(); }
        if (sensTipKind === 'cat') hideSensTip();
      });
    }
  }
  function rerenderSensors() {
    if (state.currentPage !== 'sensors') return;
    var ctx = state.snapshot && !state.snapshot.loading ? snapCtx(state.snapshot) : null;
    if (ctx) renderSensors(ctx);
    else drawHeroCharts('sensTemp');
  }
  function toggleSens(label) {
    var model = buildSensModel();
    var ent = model.entries.filter(function (e) { return e.label === label; })[0];
    if (!ent) return;
    var vis = loadSensVis();
    vis[label] = !ent.visible;
    saveSensVis();
    rerenderSensors();
  }
  function toggleSensCat(catId) {
    var model = buildSensModel();
    var cat = model.cats.filter(function (c) { return c.id === catId; })[0];
    if (!cat) return;
    var vis = loadSensVis();
    var target = !cat.on;
    cat.items.forEach(function (e) { vis[e.label] = target; });
    saveSensVis();
    rerenderSensors();
  }

  function renderSensors(ctx) {
    var se = ctx.sensors || {};
    var model = buildSensModel(ctx);
    var all = model.all;
    var hottest = null;
    all.forEach(function (e) {
      if (e.temp_c == null || isNaN(e.temp_c)) return;
      if (!hottest || Number(e.temp_c) > Number(hottest.temp_c)) hottest = e;
    });
    var hotTier = sensEntryTier(hottest);
    setText('sensorBig', hottest ? fmtNum(hottest.temp_c, 1) : '—');
    var bigEl = byId('sensorBig');
    if (bigEl) bigEl.classList.toggle('is-hot', !!hotTier);
    var subTxt;
    if (hottest) {
      subTxt = '当前最高 · ' + (hottest.display || hottest.label);
      if (hotTier) {
        subTxt += hottest.driveType
          ? (hotTier === 'crit' ? ' · 达到告警阈值' : ' · 超过留意阈值')
          : ' · 超过温度阈值';
      }
    } else {
      subTxt = se.disabled ? '已在设置中关闭温度与风扇采集'
        : (all.length ? '等待温度读数' : '未检测到可读的温度传感器');
    }
    setText('sensorSub', subTxt);

    var liveTxt = byId('sensLiveTxt');
    if (liveTxt) liveTxt.textContent = '实时 · 每 ' + refreshIntervalSec() + ' 秒';
    var liveEl = byId('sensLive');
    if (liveEl) {
      var ts = ctx.snap && ctx.snap.ts ? ctx.snap.ts : null;
      liveEl.title = ts != null
        ? ('最近更新 ' + clockLabel(ts) + ' · 每 ' + refreshIntervalSec() + ' 秒刷新')
        : '实时刷新';
    }

    renderSensCats(model);
    renderSensChips(model);
    syncSensChips(model);
    renderSensDrives(model);

    var hiddenCore = !model.entries.length;
    var chartWrap = byId('sensChartWrap');
    if (chartWrap) chartWrap.hidden = hiddenCore;
    var seriesHead = byId('sensSeriesHead');
    if (seriesHead) seriesHead.hidden = hiddenCore;
    var chipsHost = byId('sensChips');
    if (chipsHost) chipsHost.hidden = hiddenCore;
    if (hiddenCore) {
      var emptyEl0 = byId('sensChartEmpty');
      if (emptyEl0) emptyEl0.hidden = true;
    }

    var visibleCount = 0, pts = 0;
    model.entries.forEach(function (e) {
      if (!e.visible) return;
      visibleCount++;
      if (e.hist && e.hist.stats) pts += Number(e.hist.stats.points || 0);
    });
    var metaTxt;
    if (!model.entries.length) metaTxt = '—';
    else if (!model.hasHist) metaTxt = state.historyError ? '历史数据读取失败 · 可在页面顶部重试' : '历史读取中…';
    else if (!visibleCount) metaTxt = '未选择曲线';
    else if (!pts) metaTxt = '历史积累中 · 仅显示此刻读数';
    else metaTxt = sensRangeLabel() + ' · 40 段平均' + (pts < 12 ? ' · 部分时段积累中' : '');
    setText('sensChartMeta', metaTxt);
    setText('sensSeriesMeta', model.entries.length
      ? ('显示 ' + visibleCount + ' / ' + model.entries.length + ' 条')
      : '—');

    var mainEl = byId('sensMain');
    if (mainEl) mainEl.classList.toggle('is-empty', !all.length);
    var noneEl = byId('sensNone');
    if (noneEl) {
      noneEl.hidden = !!all.length;
      noneEl.textContent = se.disabled
        ? '已在设置中关闭温度与风扇采集，可在 设置 → 采集 中重新开启。'
        : '本机没有可读的温度传感器。';
    }

    drawHeroCharts('sensTemp');
    applySensHi();
    refreshSensTip();

    // 风扇：读取成功后显示面板；无法读取时只在「传感能力」与页脚说明，不占主区
    var fans = se.fans || [];
    var fanPanel = byId('fanPanel');
    if (fanPanel) fanPanel.hidden = !fans.length;
    var fanMeta = byId('fanPanelMeta');
    if (fanMeta) {
      fanMeta.textContent = fans.length
        ? ('已获取 ' + fans.length + ' 个风扇' + (se.fan_max != null ? ' · 最高 ' + se.fan_max + ' RPM' : ''))
        : '读取成功后显示';
    }
    var fanGrid = byId('fanGrid');
    if (fanGrid) {
      if (!fans.length) {
        if (fanGrid.innerHTML) fanGrid.innerHTML = '';
        fanGrid.dataset.sig = '';
      } else {
        var fanSig = fans.map(function (f) { return (f.id || f.label) + ':' + f.rpm; }).join('|');
        if (fanGrid.dataset.sig !== fanSig) {
          fanGrid.dataset.sig = fanSig;
          var maxRpm = 0;
          fans.forEach(function (f) { if (f.rpm != null && Number(f.rpm) > maxRpm) maxRpm = Number(f.rpm); });
          fanGrid.innerHTML = fans.map(function (f) {
            var rpm = f.rpm != null && !isNaN(f.rpm) ? Number(f.rpm) : null;
            var w = maxRpm > 0 && rpm != null ? clamp(rpm / maxRpm * 100, 3, 100) : 0;
            return '<div class="fancard">' +
              '<span class="fan-k">' + esc(f.label || f.id || '风扇') + '</span>' +
              '<b class="fan-v">' + (rpm != null ? esc(String(Math.round(rpm))) + '<small>RPM</small>' : '—') + '</b>' +
              '<span class="fanbar"><i style="width:' + (rpm != null ? w.toFixed(1) : 0) + '%"></i></span>' +
              '</div>';
          }).join('');
        }
      }
    }
  }

  function renderCaps(ctx) {
    // 设置关闭且不在传感页时不重写隐藏的能力区块；打开设置 / 切到传感页时再渲染
    if (!settingsOpen && state.currentPage !== 'sensors') return;
    var caps = ctx.caps || [];
    function pillClass(c) {
      return c.status === 'ok' ? 'ok' : (c.status === 'warn' ? 'warn' : 'no');
    }
    var smartCap = null;
    caps.forEach(function (c) {
      if (c.id === 'smart') smartCap = c;
    });
    var sp = byId('collectSmartPill');
    if (sp) {
      var sLabel = smartCap ? smartCap.label : '检测中';
      var sCls = 'pill ' + (smartCap ? pillClass(smartCap) : 'no');
      var sHtml = '<i></i>' + esc(sLabel);
      if (sp.className !== sCls) sp.className = sCls;
      if (sp._html !== sHtml) { sp.innerHTML = sHtml; sp._html = sHtml; }
      var sTitle = smartCap && smartCap.note ? smartCap.note : '正在检测';
      if (sp.title !== sTitle) sp.title = sTitle;
    }
    var capHtml = caps.map(function (c, i) {
      return '<div class="srow2' + (i === 0 ? ' first' : '') + '">' +
        '<div class="st"><b>' + esc(c.name) + '</b><span>' + esc(c.note) + '</span></div>' +
        '<span class="pill ' + pillClass(c) + '"><i></i>' + esc(c.label) + '</span></div>';
    }).join('');
    setHTMLCached('settingsCaps', capHtml);

    var tbl = '<div class="trow t-th" aria-hidden="true"><span>能力</span><span>状态</span><span>说明</span></div>';
    caps.forEach(function (c) {
      tbl += '<div class="trow"><span class="tname"><span>' + esc(c.name) + '</span></span>' +
        '<span><span class="pill ' + pillClass(c) + '"><i></i>' + esc(c.label) + '</span></span>' +
        '<span>' + esc(c.note) + '</span></div>';
    });
    setHTMLCached('sensorCapRows', tbl);
    setText('capTableMeta', '共 ' + caps.length + ' 项 · 默认折叠 · 无法读取的字段显示 — · 点击展开');
  }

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
          sh += emptyRow('当前没有正在运行的系统服务。');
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
      (containers.length ? containers.map(catalogContainerRowHtml).join('') : '<div class="cat-empty">暂无容器。</div>') +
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
      html += '<div class="cat-empty">未发现明显的容器配置问题。</div>';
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
      if (services.length > 60) html += '<p class="cat-note">共 ' + services.length + ' 个，当前显示前 60 个。</p>';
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

  // ---------- 告警页 ----------

  // 规则统计（近 30 天次数 / 最近触发）按规则 id 建索引
  function ruleStatsMap(list) {
    var m = {};
    if (!list || !list.length) return m;
    for (var i = 0; i < list.length; i++) {
      var x = list[i];
      if (x && x.rule) m[x.rule] = x;
    }
    return m;
  }

  // 规则统计签名：内容没变就不重绘规则面板
  function ruleStatsSig(list) {
    if (!list || !list.length) return '';
    return list.map(function (x) {
      return (x && x.rule ? x.rule : '') + ':' + (x && x.count != null ? x.count : 0) +
        ':' + (x && x.last_ts ? x.last_ts : 0);
    }).join('|');
  }

  function renderRules(rules) {
    rules = rules && rules.length ? rules : FALLBACK_RULES;
    var side = byId('alertRules');
    if (side) {
      var offCount = 0;
      var stats = state.ruleStats || {};
      var html = rules.map(function (r) {
        var off = r.enabled === false;
        if (off) offCount++;
        var v = ruleVisual(r.id);
        var st = stats[r.id];
        var statTxt = st
          ? ('近 30 天 ' + (Number(st.count) || 0) + ' 次 · 最近 ' + fmtDayLabel(st.last_ts))
          : '近 30 天未触发';
        return '<div class="rule' + (off ? ' is-off' : '') + '">' +
          '<span class="tavatar rule-ico ' + v.cls + '" aria-hidden="true"><svg class="ic" aria-hidden="true"><use href="#' + v.icon + '"/></svg></span>' +
          '<span class="rule-main"><span class="rule-name"><span class="rn-t">' + esc(r.name) + '</span>' +
          sevBadge(r.severity) + ruleModeTag(r) + '</span>' +
          '<span class="rule-cond">' + esc(r.text || '') + '</span>' +
          '<span class="rule-stat">' + esc(statTxt) + '</span></span>' +
          (off ? '<span class="rule-off">已停用</span>' : '') + '</div>';
      }).join('');
      setHTMLCached('alertRules', html);
      var countEl = byId('rulesCount');
      if (countEl) {
        var txt = rules.length + ' 条' + (offCount ? ' · ' + offCount + ' 条已停用' : ' · 全部启用');
        if (countEl.textContent !== txt) countEl.textContent = txt;
      }
    }
  }

  function ruleFieldSpec(rule, key) {
    var fields = (rule && rule.fields) || [];
    for (var i = 0; i < fields.length; i++) if (fields[i].key === key) return fields[i];
    return null;
  }

  // 提醒方式：仅记录在规则列表上打标签（主动提醒为默认，不占位；停用由「已停用」标记）
  function ruleModeTag(rule) {
    if (!rule) return '';
    var mode = rule.mode;
    if (!mode) return '';
    if (mode === 'record') return '<span class="tag rule-mode is-record">仅记录</span>';
    return '';
  }

  function ruleEnumLabel(field, key, val) {
    if (field && field.labels && field.labels[val]) return field.labels[val];
    if (key === 'mode') return val === 'record' ? '仅记录' : (val === 'off' ? '停用' : '主动提醒');
    return enumLabel(val);
  }

  function ruleValue(rule, key) {
    if (rule && rule.values && rule.values[key] != null) return rule.values[key];
    if (rule && rule.defaults && rule.defaults[key] != null) return rule.defaults[key];
    var spec = ruleFieldSpec(rule, key);
    return spec ? spec.default : null;
  }

  function ruleById(id) {
    var rules = state.rules || [];
    for (var i = 0; i < rules.length; i++) if (rules[i].id === id) return rules[i];
    return null;
  }

  function ruleNumText(v) {
    if (v == null || v === '') return '—';
    var n = Number(v);
    if (!isFinite(n)) return '—';
    if (Math.floor(n) === n) return String(n);
    return String(parseFloat(n.toPrecision(6)));
  }

  // 与后端 rules.format_text 保持同一文案格式：改输入时实时生成条件句
  function ruleSummaryText(ruleId, vals) {
    vals = vals || {};
    var f = ruleNumText;
    if (ruleId === 'temp_high') {
      return 'CPU 封装超过 ' + f(vals.threshold) + '°C · 持续 ' + f(vals.duration_min) + ' 分钟';
    }
    if (ruleId === 'cpu_high') {
      var cores = (vals.threshold == null || vals.threshold === '') ? NaN : Number(vals.threshold) / 100;
      return '单容器 / 进程 ≥ ' + f(cores) + ' 核（' + f(vals.threshold) + '%）· 持续 ' + f(vals.duration_min) + ' 分钟';
    }
    if (ruleId === 'mem_low') {
      return '可用 < ' + f(vals.threshold) + '% · 持续 ' + f(vals.duration_min) + ' 分钟';
    }
    if (ruleId === 'disk_write' || ruleId === 'net_io') {
      return '每 ' + f(vals.window_min) + ' 分钟 ' + f(vals.threshold) + ' GB';
    }
    if (ruleId === 'disk_temp') {
      return '机械硬盘 ≥' + f(vals.warn_hdd) + '°C / ≥' + f(vals.crit_hdd) + '°C · SATA 固态 ≥' +
        f(vals.warn_ssd) + '°C / ≥' + f(vals.crit_ssd) + '°C · NVMe ≥' +
        f(vals.warn_nvme) + '°C / ≥' + f(vals.crit_nvme) + '°C（留意 / 告警）· 持续 ' +
        f(vals.duration_min) + ' 分钟';
    }
    if (ruleId === 'storage_cap') {
      return '≥' + f(vals.warn) + '% 留意 / ≥' + f(vals.crit) + '% 告警 · 持续 ' + f(vals.duration_min) + ' 分钟';
    }
    if (ruleId === 'array_degraded') return '成员掉线即记录';
    if (ruleId === 'disk_health') return '健康失败 / 坏道计数 > 0 · 立即记录（SMART 可读时）';
    return '';
  }

  function ruleDefaultsText(rule) {
    var d = (rule && rule.defaults) || {};
    var fields = (rule && rule.fields) || [];
    var hasNum = fields.some(function (f) {
      return f.key !== 'enabled' && f.key !== 'severity' && f.type !== 'enum';
    });
    var out = '默认：' + (hasNum ? ruleSummaryText(rule.id, d) : '启用') +
      ' · 严重程度 ' + enumLabel(d.severity || 'warning');
    if (d.mode) {
      out += ' · 提醒方式 ' + ruleEnumLabel(ruleFieldSpec(rule, 'mode'), 'mode', d.mode);
    }
    return out;
  }

  function validateRuleCard(rule, card) {
    var issues = {};
    var vals = {};
    var defaults = (rule && rule.defaults) || {};
    var sw = $('[data-rule-enabled]', card);
    vals.enabled = sw ? sw.classList.contains('on') : (defaults.enabled !== false);
    $$('[data-rule-field]', card).forEach(function (inp) {
      var key = inp.dataset.ruleField;
      var spec = ruleFieldSpec(rule, key);
      if (!spec) return;
      var raw = String(inp.value == null ? '' : inp.value).trim();
      if (raw === '') { issues[key] = '不能为空'; vals[key] = null; return; }
      var num = Number(raw);
      if (!isFinite(num)) { issues[key] = '必须是数字'; vals[key] = null; return; }
      if (spec.type === 'int' && Math.floor(num) !== num) {
        issues[key] = '必须是整数'; vals[key] = null; return;
      }
      if (spec.min != null && num < Number(spec.min)) {
        issues[key] = '不能小于 ' + spec.min + (spec.unit || ''); vals[key] = null; return;
      }
      if (spec.max != null && num > Number(spec.max)) {
        issues[key] = '不能大于 ' + spec.max + (spec.unit || ''); vals[key] = null; return;
      }
      vals[key] = num;
    });
    $$('[data-rule-enum]', card).forEach(function (grp) {
      var key = grp.dataset.ruleEnum;
      var spec = ruleFieldSpec(rule, key);
      if (!spec) return;
      var on = grp.querySelector('.rseg-btn.on');
      vals[key] = on ? String(on.getAttribute('data-rule-enum-val')) : '';
    });
    if (rule.id === 'disk_temp') {
      [['hdd', '机械硬盘'], ['nvme', 'NVMe 固态'], ['ssd', 'SATA 固态']].forEach(function (pair) {
        var wk = 'warn_' + pair[0], ck = 'crit_' + pair[0];
        if (!issues[wk] && !issues[ck] && vals[wk] != null && vals[ck] != null && vals[wk] >= vals[ck]) {
          issues[ck] = '告警阈值必须高于留意阈值';
        }
      });
    }
    if (rule.id === 'storage_cap' && !issues.warn && !issues.crit &&
        vals.warn != null && vals.crit != null && vals.warn >= vals.crit) {
      issues.crit = '告警阈值必须高于留意阈值';
    }
    return { vals: vals, issues: issues };
  }

  function ruleDraftIsDirty(rule, vals) {
    var fields = (rule && rule.fields) || [];
    for (var i = 0; i < fields.length; i++) {
      var f = fields[i];
      var saved = ruleValue(rule, f.key);
      if (f.key === 'enabled') {
        if (!!vals.enabled !== (saved !== false)) return true;
      } else if (f.type === 'enum' || f.type === 'bool') {
        if (String(vals[f.key] == null ? '' : vals[f.key]) !== String(saved == null ? '' : saved)) return true;
      } else if (vals[f.key] == null || !isFinite(Number(vals[f.key]))) {
        return true;
      } else if (Math.abs(Number(vals[f.key]) - Number(saved)) > 1e-9) {
        return true;
      }
    }
    return false;
  }

  function ruleDraftIsDefault(rule, vals, issues) {
    if (issues && Object.keys(issues).length) return false;
    var defaults = (rule && rule.defaults) || {};
    var fields = (rule && rule.fields) || [];
    for (var i = 0; i < fields.length; i++) {
      var f = fields[i];
      var def = defaults[f.key] != null ? defaults[f.key] : f.default;
      if (f.key === 'enabled') {
        if (!!vals.enabled !== (def !== false)) return false;
      } else if (f.type === 'enum' || f.type === 'bool') {
        if (String(vals[f.key] == null ? '' : vals[f.key]) !== String(def == null ? '' : def)) return false;
      } else if (vals[f.key] == null || Math.abs(Number(vals[f.key]) - Number(def)) > 1e-9) {
        return false;
      }
    }
    return true;
  }

  function refreshRuleCard(rule, card) {
    if (!rule || !card) return null;
    var res = validateRuleCard(rule, card);
    var vals = res.vals, issues = res.issues;
    var textEl = $('.rc-text', card);
    if (textEl) {
      var txt = ruleSummaryText(rule.id, vals);
      if (textEl.textContent !== txt) textEl.textContent = txt;
    }
    (rule.fields || []).forEach(function (f) {
      if (f.key === 'enabled' || f.type === 'enum') return;
      var fieldEl = $('[data-rfield="' + f.key + '"]', card);
      if (!fieldEl) return;
      var inp = $('[data-rule-field]', fieldEl);
      var errEl = $('.rerr', fieldEl);
      var msg = issues[f.key] || '';
      if (errEl && errEl.textContent !== msg) errEl.textContent = msg;
      fieldEl.classList.toggle('is-err', !!msg);
      if (inp) {
        if (msg) inp.setAttribute('aria-invalid', 'true');
        else inp.removeAttribute('aria-invalid');
      }
    });
    var errCount = 0;
    Object.keys(issues).forEach(function (k) { if (issues[k]) errCount++; });
    var dirty = ruleDraftIsDirty(rule, vals);
    card.classList.toggle('has-err', errCount > 0);
    var customBadge = $('.rbadge.rcustom', card);
    if (customBadge) customBadge.hidden = !(rule.overridden && rule.overridden.length);
    var revert = $('[data-rule-revert]', card);
    var atDefault = ruleDraftIsDefault(rule, vals, issues);
    if (revert) {
      revert.disabled = (state.admin === false) || atDefault;
      revert.title = atDefault ? '当前已是默认值' : '把这张卡片恢复为默认值（立即保存并生效）';
    }
    return { dirty: dirty, errors: errCount, vals: vals, issues: issues };
  }

  function refreshAllRuleCards() {
    var rules = state.rules || [];
    var map = {};
    rules.forEach(function (r) { map[r.id] = r; });
    $$('#settingsRules .rulecard').forEach(function (card) {
      var rule = map[card.dataset.rule];
      if (rule) refreshRuleCard(rule, card);
    });
    syncRuleState();
  }

  function syncRuleState() {
    var dirty = false, errors = 0;
    $$('#settingsRules .rulecard').forEach(function (card) {
      var rule = ruleById(card.dataset.rule);
      if (!rule) return;
      var res = validateRuleCard(rule, card);
      if (ruleDraftIsDirty(rule, res.vals)) dirty = true;
      if (Object.keys(res.issues).length) errors++;
    });
    if (errors > 0) dirty = true;
    state.rulesDirty = dirty;
    return { dirty: dirty, errors: errors };
  }

  function updateRulesStatus() {
    var st = syncRuleState();
    if (state.admin === false || rulesSaving) return;
    if (st.errors > 0) setRulesState('请先修正标红的输入', true);
    else {
      var el = byId('rulesState');
      if (el && el.classList.contains('is-err')) setRulesState('', false);
    }
  }

  function setRuleSwitchState(card, on) {
    if (!card) return null;
    var sw = $('[data-rule-enabled]', card);
    if (sw) {
      sw.classList.toggle('on', !!on);
      sw.setAttribute('aria-checked', on ? 'true' : 'false');
    }
    card.classList.toggle('is-off', !on);
    return sw;
  }

  function setRuleEnumSelection(card, key, val) {
    var grp = card ? $('[data-rule-enum="' + key + '"]', card) : null;
    if (!grp) return;
    $$('.rseg-btn', grp).forEach(function (b) {
      var on = String(b.getAttribute('data-rule-enum-val')) === String(val);
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
  }

  // 保存成功后按服务端结果回写控件（例如停用规则时后端会把提醒方式规范为 off）；
  // 保留正在输入的字段与校验报错的字段，避免覆盖用户尚未提交的内容。
  function syncRuleCardsFromServer() {
    var rules = state.rules || [];
    var map = {};
    rules.forEach(function (r) { map[r.id] = r; });
    $$('#settingsRules .rulecard').forEach(function (card) {
      var rule = map[card.dataset.rule];
      if (!rule) return;
      setRuleSwitchState(card, ruleValue(rule, 'enabled') !== false);
      (rule.fields || []).forEach(function (f) {
        if (f.key === 'enabled') return;
        if (f.type === 'enum') {
          setRuleEnumSelection(card, f.key, ruleValue(rule, f.key));
          return;
        }
        var fieldEl = $('[data-rfield="' + f.key + '"]', card);
        var inp = fieldEl ? $('[data-rule-field]', fieldEl) : null;
        if (!inp || document.activeElement === inp) return;
        if (fieldEl.classList.contains('is-err') || inp.getAttribute('aria-invalid') === 'true') return;
        var v = ruleValue(rule, f.key);
        var sv = v == null ? '' : String(v);
        if (inp.value !== sv) inp.value = sv;
      });
    });
  }

  function applyRuleDefaults(rule, card) {
    if (!rule || !card || state.admin === false) return;
    var defaults = rule.defaults || {};
    var defEn = defaults.enabled !== false;
    setRuleSwitchState(card, defEn);
    (rule.fields || []).forEach(function (f) {
      if (f.key === 'enabled') return;
      var def = defaults[f.key] != null ? defaults[f.key] : f.default;
      if (f.type === 'enum') {
        var grp = $('[data-rule-enum="' + f.key + '"]', card);
        if (!grp) return;
        $$('.rseg-btn', grp).forEach(function (b) {
          var on = String(b.getAttribute('data-rule-enum-val')) === String(def);
          b.classList.toggle('on', on);
          b.setAttribute('aria-checked', on ? 'true' : 'false');
        });
      } else if (f.type !== 'bool') {
        var inp = $('[data-rule-field="' + f.key + '"]', card);
        if (inp) inp.value = def == null ? '' : String(def);
      }
    });
    refreshRuleCard(rule, card);
  }

  function setRulesState(msg, isErr) {
    var el = byId('rulesState');
    if (!el) return;
    if (rulesStateTimer) { clearTimeout(rulesStateTimer); rulesStateTimer = 0; }
    el.textContent = msg || '';
    el.classList.toggle('is-err', !!isErr);
    el.hidden = !msg;
    if (msg && !isErr && msg !== '正在保存…') {
      rulesStateTimer = setTimeout(function () {
        rulesStateTimer = 0;
        if (el.textContent === msg) { el.textContent = ''; el.hidden = true; }
      }, 2400);
    }
  }

  function collectRuleOverrides() {
    var rules = state.rules || [];
    if (!rules.length) throw new Error('规则尚未读取完成');
    var out = {};
    rules.forEach(function (r) {
      var card = $('#settingsRules .rulecard[data-rule="' + r.id + '"]');
      if (!card) return;
      var patch = {};
      var defaults = r.defaults || {};
      var sw = $('[data-rule-enabled]', card);
      if (sw) {
        var en = sw.classList.contains('on');
        var defEn = defaults.enabled !== false;
        if (en !== defEn) patch.enabled = en;
      }
      $$('[data-rule-field]', card).forEach(function (inp) {
        if (inp.disabled) return;
        var key = inp.dataset.ruleField;
        var spec = ruleFieldSpec(r, key);
        if (!spec) return;
        var raw = String(inp.value == null ? '' : inp.value).trim();
        if (raw === '') throw new Error(r.name + ' 的「' + spec.label + '」不能为空');
        var num = Number(raw);
        if (!isFinite(num)) throw new Error(r.name + ' 的「' + spec.label + '」必须是数字');
        if (spec.type === 'int' && Math.floor(num) !== num) throw new Error(r.name + ' 的「' + spec.label + '」必须是整数');
        if (spec.min != null && num < spec.min) {
          throw new Error(r.name + ' 的「' + spec.label + '」不能小于 ' + spec.min + (spec.unit || ''));
        }
        if (spec.max != null && num > spec.max) {
          throw new Error(r.name + ' 的「' + spec.label + '」不能大于 ' + spec.max + (spec.unit || ''));
        }
        var dflt = defaults[key] != null ? defaults[key] : spec.default;
        if (Math.abs(num - Number(dflt)) > 1e-9) patch[key] = num;
      });
      // 枚举型字段（严重程度）：取分段选择器的选中值，按选项集校验
      $$('[data-rule-enum]', card).forEach(function (grp) {
        var key = grp.dataset.ruleEnum;
        var spec = ruleFieldSpec(r, key);
        if (!spec) return;
        var opts = spec.options || [];
        var on = grp.querySelector('.rseg-btn.on');
        var val = on ? String(on.getAttribute('data-rule-enum-val')) : '';
        if (!val) throw new Error(r.name + ' 的「' + spec.label + '」不能为空');
        if (opts.indexOf(val) < 0) {
          throw new Error(r.name + ' 的「' + spec.label + '」必须是 ' +
            opts.map(enumLabel).join(' / ') + ' 之一');
        }
        var edflt = defaults[key] != null ? defaults[key] : spec.default;
        if (val !== String(edflt)) patch[key] = val;
      });
      if (r.id === 'disk_temp') {
        ['hdd', 'nvme', 'ssd'].forEach(function (cls) {
          var w = patch['warn_' + cls] != null ? patch['warn_' + cls] : Number(ruleValue(r, 'warn_' + cls));
          var c = patch['crit_' + cls] != null ? patch['crit_' + cls] : Number(ruleValue(r, 'crit_' + cls));
          if (w >= c) throw new Error('硬盘温度的告警阈值必须高于留意阈值（' + (cls === 'nvme' ? 'NVMe' : cls.toUpperCase()) + '）');
        });
      }
      if (r.id === 'storage_cap') {
        var w2 = patch.warn != null ? patch.warn : Number(ruleValue(r, 'warn'));
        var c2 = patch.crit != null ? patch.crit : Number(ruleValue(r, 'crit'));
        if (w2 >= c2) throw new Error('存储空间容量的告警阈值必须高于留意阈值');
      }
      if (Object.keys(patch).length) out[r.id] = patch;
    });
    return out;
  }

  function renderRuleEditor(force) {
    var host = byId('settingsRules');
    if (!host) return;
    // 设置弹层关闭时不重写隐藏的规则编辑区，打开设置时再按最新状态渲染
    if (!settingsOpen && !force) return;
    var rules = state.rules;
    var admin = state.admin !== false;
    if (!rules || !rules.length) {
      if (!force && host.children.length && state.rulesDirty) return;
      host.innerHTML = '<div class="gh-empty">正在读取规则…</div>';
      host._sig = '';
      host._html = null;
      syncRuleState();
      return;
    }
    if (!force && state.rulesDirty && host.querySelector('.rulecard')) return;
    if (!force && host.contains(document.activeElement) && document.activeElement !== host) return;
    var sig = JSON.stringify(rules.map(function (r) {
      return [r.id, r.enabled, r.text, r.hint || '', r.values, r.overridden, r.is_default];
    })) + '|' + admin;
    if (!force && host._sig === sig) return;
    host._sig = sig;
    var html = '';
    rules.forEach(function (r) {
      var enabled = ruleValue(r, 'enabled') !== false;
      var overridden = !!(r.overridden && r.overridden.length);
      var fields = (r.fields || []).filter(function (f) { return f.key !== 'enabled'; });
      html += '<div class="rulecard' + (enabled ? '' : ' is-off') + '" data-rule="' + esc(r.id) + '">' +
        '<div class="rc-head">' +
          '<div class="rc-title"><b>' + esc(r.name) +
          ' <span class="rbadge rcustom"' + (overridden ? '' : ' hidden') + '>已自定义</span></b>' +
          '<span>' + esc(r.desc || '') + '</span></div>' +
          '<button type="button" class="switch' + (enabled ? ' on' : '') + '" role="switch" aria-checked="' +
          (enabled ? 'true' : 'false') + '" aria-label="启用 ' + esc(r.name) + '" data-rule-enabled="' + esc(r.id) + '"' +
          (admin ? '' : ' disabled') + '></button>' +
        '</div>' +
        '<p class="rc-text">' + esc(r.text || '') + '</p>';
      if (r.hint) html += '<p class="rc-hint">' + esc(r.hint) + '</p>';
      if (fields.length) {
        html += '<div class="rc-fields">' + fields.map(function (f) {
          var val = ruleValue(r, f.key);
          // 枚举型字段（严重程度）：用分段选择器，不用数字输入框
          if (f.type === 'enum') {
            var opts = f.options || [];
            return '<span class="rfield"><span>' + esc(f.label) + '</span>' +
              '<span class="rseg" role="radiogroup" aria-label="' + esc(f.label) + '"' +
              ' data-rule-enum="' + esc(f.key) + '" data-rule-id="' + esc(r.id) + '">' +
              opts.map(function (o) {
                var on = String(val) === String(o);
                var optLabel = ruleEnumLabel(f, f.key, o);
                return '<button type="button" class="rseg-btn' + (on ? ' on' : '') + '" role="radio"' +
                  ' aria-checked="' + (on ? 'true' : 'false') + '"' +
                  ' data-rule-enum-val="' + esc(o) + '"' + (admin ? '' : ' disabled') + '>' +
                  (SEV_LABELS[o] ? sevDot(o) : '') + esc(optLabel) + '</button>';
              }).join('') + '</span></span>';
          }
          return '<label class="rfield" data-rfield="' + esc(f.key) + '"><span>' + esc(f.label) + '</span>' +
            '<span class="rinput"><input type="number" inputmode="' + (f.type === 'int' ? 'numeric' : 'decimal') + '"' +
            ' data-rule-field="' + esc(f.key) + '" data-rule-id="' + esc(r.id) + '"' +
            ' min="' + esc(f.min) + '" max="' + esc(f.max) + '" step="' + esc(f.step) + '"' +
            ' value="' + esc(val == null ? '' : String(val)) + '"' + (admin ? '' : ' disabled') + '>' +
            (f.unit ? '<em>' + esc(f.unit) + '</em>' : '') + '</span>' +
            '<span class="rerr"></span></label>';
        }).join('') + '</div>';
      } else {
        html += '<p class="rc-hint">该规则没有可调阈值，只能启用或停用</p>';
      }
      html += '<div class="rc-foot">' +
        '<span class="rc-defaults">' + esc(ruleDefaultsText(r)) + '</span>' +
        '<button type="button" class="sbtn" data-rule-revert="' + esc(r.id) + '"' +
        (admin ? '' : ' disabled') + '>恢复此条默认</button>' +
      '</div>';
      html += '</div>';
    });
    host.innerHTML = html;
    refreshAllRuleCards();
    if (!admin) setRulesState('需要管理员权限才能修改规则', true);
    maybeFocusRuleCard();
  }

  function maybeFocusRuleCard() {
    if (!state.settingsFocusRule) return;
    var card = $('#settingsRules .rulecard[data-rule="' + state.settingsFocusRule + '"]');
    if (!card) return;
    var rid = state.settingsFocusRule;
    state.settingsFocusRule = null;
    var ids = rid === 'temp_high' ? ['temp_high', 'disk_temp'] : [rid];
    ids.forEach(function (id) {
      var c = $('#settingsRules .rulecard[data-rule="' + id + '"]');
      if (c) c.classList.add('is-focus');
    });
    setTimeout(function () {
      ids.forEach(function (id) {
        var c = $('#settingsRules .rulecard[data-rule="' + id + '"]');
        if (c) c.classList.remove('is-focus');
      });
    }, 2200);
    try { card.scrollIntoView({ block: 'center' }); } catch (e) {}
  }

  function scheduleRulesSave(delay) {
    if (state.admin === false) return;
    if (rulesSaveTimer) { clearTimeout(rulesSaveTimer); rulesSaveTimer = 0; }
    var st = syncRuleState();
    if (st.errors > 0) return;
    if (!st.dirty && !rulesSaving && !rulesSaveQueued) return;
    rulesSaveTimer = setTimeout(function () {
      rulesSaveTimer = 0;
      autoSaveRules();
    }, typeof delay === 'number' ? delay : 0);
  }

  function flushRuleSaveTimer() {
    if (!rulesSaveTimer) return;
    clearTimeout(rulesSaveTimer);
    rulesSaveTimer = 0;
    autoSaveRules();
  }

  function autoSaveRules() {
    if (state.admin === false) { setRulesState('需要管理员权限才能修改规则', true); return; }
    if (rulesSaving) { rulesSaveQueued = true; return; }
    var st = syncRuleState();
    if (st.errors > 0) {
      setRulesState('请先修正标红的输入', true);
      return;
    }
    if (!st.dirty) return;
    var overrides;
    try {
      overrides = collectRuleOverrides();
    } catch (err) {
      refreshAllRuleCards();
      setRulesState((err && err.message) || '请检查输入', true);
      return;
    }
    rulesSaving = true;
    rulesSaveQueued = false;
    setRulesState('正在保存…', false);
    api('api/rules', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ overrides: overrides })
    }).then(function (res) {
      rulesSaving = false;
      if (res && res.rules && res.rules.length) state.rules = res.rules;
      if (state.alerts) state.alerts.rules = state.rules;
      if (state.settings) state.settings.rule_overrides = (res && res.rule_overrides) || overrides;
      renderRules(state.rules || FALLBACK_RULES);
      nudgeSnapshot();
      if (rulesSaveQueued) {
        rulesSaveQueued = false;
        scheduleRulesSave(0);
        return;
      }
      syncRuleCardsFromServer();
      refreshAllRuleCards();
      var post = syncRuleState();
      if (post.errors > 0) setRulesState('请先修正标红的输入', true);
      else if (post.dirty) scheduleRulesSave(0);
      else setRulesState('已保存并立即生效', false);
    }).catch(function (err) {
      rulesSaving = false;
      rulesSaveQueued = false;
      if (err && err.status === 403) state.admin = false;
      setRulesState((err && err.message) || '保存失败', true);
    });
  }

  function heatLevel(cnt) {
    if (!cnt) return 0;
    if (cnt === 1) return 1;
    if (cnt <= 3) return 2;
    if (cnt <= 6) return 3;
    return 4;
  }

  // ---------- 自绘选择器浮层（替代原生 select / date） ----------

  var pickPop = null;
  var pickTrigger = null;
  var pickItems = [];
  var pickIndex = 0;

  function closePickPop(restoreFocus) {
    if (!pickPop) return;
    if (pickPop.parentNode) pickPop.parentNode.removeChild(pickPop);
    pickPop = null;
    pickItems = [];
    pickIndex = 0;
    if (pickTrigger) {
      pickTrigger.setAttribute('aria-expanded', 'false');
      if (restoreFocus !== false && pickTrigger.focus) {
        try { pickTrigger.focus(); } catch (e) {}
      }
      pickTrigger = null;
    }
  }

  function positionPickPop(trigger, pop) {
    if (!trigger || !pop) return;
    var r = trigger.getBoundingClientRect();
    var w = pop.offsetWidth || 220;
    var h = pop.offsetHeight || 180;
    var left = r.right - w;
    if (left < 8) left = 8;
    if (left + w > window.innerWidth - 8) left = Math.max(8, window.innerWidth - 8 - w);
    var top = r.bottom + 6;
    if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 6);
    pop.style.left = Math.round(left) + 'px';
    pop.style.top = Math.round(top) + 'px';
  }

  function collectPickItems(pop) {
    pickItems = Array.prototype.slice.call(pop.querySelectorAll('[data-pick-val]'));
    pickIndex = 0;
    for (var i = 0; i < pickItems.length; i++) {
      if (pickItems[i].classList.contains('on')) pickIndex = i;
    }
  }

  function refreshPickPop(html) {
    if (!pickPop) return;
    pickPop.innerHTML = html;
    collectPickItems(pickPop);
    positionPickPop(pickTrigger, pickPop);
  }

  // 打开浮层；同一触发器再次调用即收起。选项统一用 data-pick-val 标注取值。
  function openPickPop(trigger, buildHtml, onPick, opts) {
    if (!trigger) return;
    if (pickPop && pickTrigger === trigger) { closePickPop(true); return; }
    closePickPop(false);
    pickTrigger = trigger;
    trigger.setAttribute('aria-expanded', 'true');
    var pop = document.createElement('div');
    pop.className = 'pick-pop' + (opts && opts.className ? ' ' + opts.className : '');
    pop.setAttribute('role', 'listbox');
    document.body.appendChild(pop);
    pickPop = pop;
    refreshPickPop(buildHtml());
    positionPickPop(trigger, pop);
    if (pickItems.length) {
      var firstOpt = pickItems[pickIndex] || pickItems[0];
      if (firstOpt && firstOpt.focus) {
        try { firstOpt.focus({ preventScroll: true }); } catch (e) { try { firstOpt.focus(); } catch (focusErr) {} }
      }
    }
    pop.addEventListener('click', function (e) {
      var opt = e.target && e.target.closest ? e.target.closest('[data-pick-val]') : null;
      if (!opt || !pop.contains(opt)) return;
      e.preventDefault();
      var val = opt.getAttribute('data-pick-val');
      closePickPop(true);
      if (onPick) onPick(val, opt);
    });
  }

  function heatYearsList() {
    var hm = state.heatmap;
    var years = (hm && hm.years && hm.years.length) ? hm.years
      : ((state.heatYears && state.heatYears.length) ? state.heatYears : null);
    if (!years || !years.length) {
      var cur = Number(state.heatmapYear || (hm && hm.year) || new Date().getFullYear());
      years = [{ year: cur, total: 0 }];
    }
    return years;
  }

  // 某年 12 个月的告警条数（用于年份浮层的月度强度条与月份浮层的计数）
  function heatMonthsOfYear(year) {
    var hm = state.heatmap;
    var list = (hm && hm.year_months) ? hm.year_months : null;
    if (!list || !list.length) return null;
    for (var i = 0; i < list.length; i++) {
      if (Number(list[i].year) === Number(year)) return list[i].months || null;
    }
    return null;
  }

  function yearOptionHtml(y, selected, months) {
    var counts = months || [];
    var max = 0;
    for (var i = 0; i < counts.length; i++) {
      if (Number(counts[i]) > max) max = Number(counts[i]);
    }
    var bars = '';
    for (var m = 0; m < 12; m++) {
      var c = Number(counts[m]) || 0;
      var p = 0;
      if (c > 0) p = max > 0 ? Math.max(18, Math.round(c / max * 100)) : 18;
      bars += '<i style="--p:' + p + '%"></i>';
    }
    return '<button type="button" class="pick-opt' + (selected ? ' on' : '') + '" role="option"' +
      ' aria-selected="' + (selected ? 'true' : 'false') + '" data-pick-val="' + esc(y.year) + '">' +
      '<span class="po-main"><span class="po-year">' + esc(y.year) + ' 年</span>' +
      '<span class="po-count">' + (Number(y.total) || 0) + ' 条</span></span>' +
      '<span class="po-bars" aria-hidden="true">' + bars + '</span></button>';
  }

  function heatYearPopHtml() {
    var years = heatYearsList();
    var cur = Number(state.heatmapYear || (state.heatmap && state.heatmap.year) || new Date().getFullYear());
    if (!years.length) return '<div class="gh-empty">暂无记录年份</div>';
    return '<div class="pick-list">' + years.map(function (y) {
      return yearOptionHtml(y, Number(y.year) === cur, heatMonthsOfYear(y.year));
    }).join('') + '</div>';
  }

  function recordYearPopHtml() {
    var f = state.alertFilter || { cat: '', year: '', month: '' };
    var years = heatYearsList();
    return '<div class="pick-head"><span>按年份筛选记录</span>' +
      '<button type="button" class="pick-reset" data-pick-val="">全部年份</button></div>' +
      '<div class="pick-list">' + years.map(function (y) {
        return yearOptionHtml(y, String(f.year || '') === String(y.year), heatMonthsOfYear(y.year));
      }).join('') + '</div>';
  }

  function recordMonthPopHtml() {
    var f = state.alertFilter || { cat: '', year: '', month: '' };
    var year = String(f.year || state.heatmapYear || new Date().getFullYear());
    var months = heatMonthsOfYear(year) || [];
    var selM = f.month ? Number(f.month.slice(5, 7)) : 0;
    var cells = '';
    for (var m = 1; m <= 12; m++) {
      var c = Number(months[m - 1]) || 0;
      var on = selM === m;
      cells += '<button type="button" class="pm-cell' + (on ? ' on' : '') + (c ? '' : ' zero') + '"' +
        ' role="option" aria-selected="' + (on ? 'true' : 'false') + '" data-pick-val="' + m + '"' +
        ' aria-label="' + m + ' 月' + (c ? ' ' + c + ' 条告警' : ' 无告警记录') + '">' +
        '<span class="pm-m">' + m + '</span><span class="pm-c">' + (c ? c : '—') + '</span></button>';
    }
    return '<div class="pick-head"><span>' + esc(year) + ' 年</span>' +
      '<button type="button" class="pick-reset" data-pick-val="">全部月份</button></div>' +
      '<div class="pick-months">' + cells + '</div>';
  }

  function renderHeatYearBtn() {
    var textEl = byId('heatYearBtnText');
    var cur = Number(state.heatmapYear || (state.heatmap && state.heatmap.year) || new Date().getFullYear());
    if (textEl) {
      var txt = cur + ' 年';
      if (textEl.textContent !== txt) textEl.textContent = txt;
    }
  }

  function renderRecordYearBtn() {
    var textEl = byId('alertYearText');
    if (!textEl) return;
    var f = state.alertFilter || {};
    var txt = f.year ? (f.year + ' 年') : '全部年份';
    if (textEl.textContent !== txt) textEl.textContent = txt;
  }

  function renderRecordMonthBtn() {
    var textEl = byId('alertMonthText');
    if (!textEl) return;
    var f = state.alertFilter || {};
    var txt = f.month ? (Number(f.month.slice(5, 7)) + ' 月') : '全部月份';
    if (textEl.textContent !== txt) textEl.textContent = txt;
  }

  function heatRangeNoteText() {
    var el = byId('heatRangeNote');
    if (!el) return;
    var hm = state.heatmap;
    var txt;
    if (!hm) {
      txt = state.heatLoading ? '正在读取有记录范围…' : (state.heatError ? '读取失败' : '暂无记录范围');
    } else if (hm.range_from) {
      txt = '有记录：' + heatDateLabel(hm.range_from) + ' 起';
    } else {
      txt = '尚无告警记录';
    }
    if (el.textContent !== txt) el.textContent = txt;
  }

  function heatMonthOf(dateStr) {
    return Number(String(dateStr).slice(5, 7));
  }

  function heatDateLabel(dateStr) {
    var p = String(dateStr || '').split('-');
    if (p.length < 3) return dateStr || '—';
    return Number(p[1]) + '月' + Number(p[2]) + '日';
  }

  function setFact(id, main, sub) {
    var el = byId(id);
    if (!el) return;
    var html = esc(main) + (sub ? ' <small>' + esc(sub) + '</small>' : '');
    if (el._html === html) return;
    el._html = html;
    el.innerHTML = html;
  }

  function fmtQuietRange(from, to) {
    if (!from) return '';
    if (from === to) return heatDateLabel(from);
    var a = String(from).split('-'), b = String(to).split('-');
    if (a[1] === b[1]) return Number(a[1]) + '月' + Number(a[2]) + '日–' + Number(b[2]) + '日';
    return heatDateLabel(from) + '–' + heatDateLabel(to);
  }

  function setHeatFacts(f) {
    if (!f) {
      setFact('heatFactTotal', '—', '');
      setFact('heatFactActive', '—', '');
      setFact('heatFactPeak', '—', '');
      setFact('heatFactQuiet', '—', '');
      return;
    }
    setFact('heatFactTotal', String(f.total), '条');
    var pct = f.daysCount ? (f.activeDays / f.daysCount * 100) : 0;
    var pctTxt = f.activeDays > 0 ? (pct < 1 ? '<1%' : Math.round(pct) + '%') : '0%';
    setFact('heatFactActive', String(f.activeDays), '天 · 占已监测 ' + pctTxt);
    if (f.peak) setFact('heatFactPeak', String(f.peak.count), '条 · ' + heatDateLabel(f.peak.date));
    else setFact('heatFactPeak', '0', '条');
    if (f.quiet) setFact('heatFactQuiet', String(f.quiet.days), '天 · ' + fmtQuietRange(f.quiet.from, f.quiet.to));
    else setFact('heatFactQuiet', '0', '天 · 每天都有告警');
  }

  function renderHeatmap() {
    var grid = byId('heatGrid');
    if (!grid) return;
    var hm = state.heatmap;
    if (!hm) {
      setHeatFacts(null);
      heatRangeNoteText();
      if (state.heatError && !state.heatLoading) {
        var errSig = 'err|' + state.heatError;
        if (grid._sig !== errSig) {
          grid._sig = errSig;
          heatFxReset();
          grid.innerHTML = emptyStateHtml('年度告警日历读取失败', state.heatError,
            '<span class="al-empty-acts"><button type="button" class="link" data-empty-act="retry-heat">重试</button></span>');
        }
        return;
      }
      var emptyMsg = state.heatLoading ? '正在读取年度告警日历…' : '暂无年度告警数据';
      if (grid._sig !== 'empty|' + emptyMsg) {
        grid._sig = 'empty|' + emptyMsg;
        heatFxReset();
        grid.innerHTML = state.heatLoading
          ? '<div class="gh-empty">' + emptyMsg + '</div>'
          : emptyStateHtml('这一年还没有告警记录', '日历会显示有记录的第一天；也可先了解规则触发条件。',
            '<span class="al-empty-acts"><button type="button" class="link" data-empty-act="rules">' + rulesCountText() + '</button></span>');
      }
      return;
    }
    var year = Number(hm.year) || Number(hm.current_year) || new Date().getFullYear();
    heatRangeNoteText();
    var allDays = hm.days || [];
    if (!allDays.length) {
      setHeatFacts(null);
      var noMsg = year + ' 年暂无告警数据';
      if (grid._sig !== 'nodays|' + year) {
        grid._sig = 'nodays|' + year;
        heatFxReset();
        grid.innerHTML = emptyStateHtml(noMsg, '请更换年份，或先了解规则触发条件。',
          '<span class="al-empty-acts"><button type="button" class="link" data-empty-act="rules">' + rulesCountText() + '</button></span>');
      }
      return;
    }
    var total = Number(hm.total) || 0;
    var activeDays = 0, monitoredDays = 0, maxC = 0, peakDate = '';
    var quietBest = 0, quietBegin = -1, quietCur = 0, quietCurBegin = 0;
    allDays.forEach(function (d, i) {
      var c = Number(d.count) || 0;
      var mon = d.monitored !== false && !d.future;
      if (mon) {
        monitoredDays++;
        if (c > 0) {
          activeDays++;
          if (c > maxC) { maxC = c; peakDate = d.date; }
          quietCur = 0;
        } else {
          if (quietCur === 0) quietCurBegin = i;
          quietCur++;
          if (quietCur > quietBest) { quietBest = quietCur; quietBegin = quietCurBegin; }
        }
      } else {
        quietCur = 0;
      }
    });
    var quietEnd = quietBest ? quietBegin + quietBest - 1 : -1;
    setHeatFacts({
      total: total,
      activeDays: activeDays,
      daysCount: monitoredDays,
      peak: maxC > 0 ? { count: maxC, date: peakDate } : null,
      quiet: quietBest > 0 ? { days: quietBest, from: allDays[quietBegin].date, to: allDays[quietEnd].date } : null
    });

    // 按本地日历换算周几，避免 UTC 偏移
    function dowOf(dateStr) {
      var p = String(dateStr).split('-');
      var d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
      return (d.getDay() + 6) % 7; // 周一 = 0
    }
    var days = allDays;
    var lead = dowOf(days[0].date);
    var totalCells = lead + days.length;
    var weeks = Math.ceil(totalCells / 7);
    var nowDate = new Date();
    var todayStr = nowDate.getFullYear() + '-' + pad2(nowDate.getMonth() + 1) + '-' + pad2(nowDate.getDate());
    var sig = year + ':' + weeks + ':' + days.map(function (d) {
      return (Number(d.count) || 0) + (d.date === todayStr ? 't' : '') +
        (d.future ? 'f' : (d.monitored === false ? 'n' : '')) + (d.sev ? d.sev.charAt(0) : '');
    }).join(',');
    if (grid._sig === sig) {
      applyHeatFocusMonth();
      focusHeatDate();
      return;
    }
    grid._sig = sig;
    heatFxReset();

    var monthHtml = '';
    var lastWeek = -1;
    for (var m = 1; m <= 12; m++) {
      var firstIdx = -1;
      for (var i = 0; i < days.length; i++) {
        if (heatMonthOf(days[i].date) === m) { firstIdx = i; break; }
      }
      if (firstIdx < 0) continue;
      var weekIdx = Math.floor((lead + firstIdx) / 7);
      var nextIdx = -1;
      for (var j = firstIdx; j < days.length; j++) {
        if (heatMonthOf(days[j].date) !== m) { nextIdx = j; break; }
      }
      var endCell = nextIdx < 0 ? totalCells : (lead + nextIdx);
      var span = Math.max(1, Math.ceil(endCell / 7) - weekIdx);
      if (weekIdx <= lastWeek) continue;
      lastWeek = weekIdx;
      monthHtml += '<span class="gh-month' + (Number(state.heatFocusMonth) === m ? ' is-on' : '') +
        '" data-m="' + m + '" style="grid-column:' + (weekIdx + 1) + ' / span ' +
        Math.min(span, weeks - weekIdx) + '">' + m + ' 月</span>';
    }
    var dows = ['一', '', '三', '', '五', '', '日'];
    var dowsHtml = dows.map(function (t) { return '<span>' + t + '</span>'; }).join('');
    // 漫游 tabindex：整张年度网格只占一个 Tab 停靠点，方向键在日期之间移动
    var initIdx = days.length - 1;
    if (year === nowDate.getFullYear()) {
      for (var ti = 0; ti < days.length; ti++) {
        if (days[ti].date === todayStr) { initIdx = ti; break; }
      }
    } else {
      for (var pi = days.length - 1; pi >= 0; pi--) {
        if ((Number(days[pi].count) || 0) > 0) { initIdx = pi; break; }
      }
    }
    // 行语义：每周一行为 role=row（display:contents 不改变网格尺寸），整年 7 行 × 周列
    var rowsHtml = '';
    for (var rr = 0; rr < 7; rr++) {
      rowsHtml += '<div class="gh-row" role="row">';
      for (var cc = 0; cc < weeks; cc++) {
        var slot = cc * 7 + rr;
        var posStyle = ' style="grid-row:' + (rr + 1) + ';grid-column:' + (cc + 1) + '"';
        var dIdx = slot - lead;
        if (dIdx < 0 || dIdx >= days.length) {
          rowsHtml += '<span class="gh-cell is-blank" aria-hidden="true"' + posStyle + '></span>';
          continue;
        }
        var d = days[dIdx];
        var cnt = Number(d.count) || 0;
        var lv = heatLevel(cnt);
        var sev = d.sev || '';
        var future = !!d.future;
        var monitored = d.monitored !== false && !future;
        var cls = 'gh-cell';
        var cellState = '';
        if (future) { cellState = 'future'; cls += ' is-future'; }
        else if (!monitored) { cellState = 'na'; cls += ' is-na'; }
        else if (cnt > 0) { cellState = 'alert'; cls += ' is-alert'; }
        else { cellState = 'ok'; cls += ' is-ok'; }
        var sevTxt = sev ? (' · ' + sevLabel(sev)) : '';
        var tipTxt = future ? '未到' : (!monitored ? '未监测' : (cnt ? cnt + ' 条告警' + sevTxt : '无告警'));
        var title = d.date + ' · ' + tipTxt;
        var attrs = future
          ? ' role="gridcell" aria-label="' + esc(title) + '"'
          : ' role="gridcell" tabindex="' + (dIdx === initIdx ? '0' : '-1') + '" data-idx="' + dIdx +
            '" data-l="' + lv + '" data-date="' + esc(d.date) + '" data-count="' + cnt +
            '" data-state="' + cellState + '" data-sev="' + esc(sev) + '" aria-label="' + esc(title) + '"';
        rowsHtml += '<span class="' + cls + (d.date === todayStr ? ' is-today' : '') + '"' + attrs +
          ' aria-rowindex="' + (rr + 1) + '" aria-colindex="' + (cc + 1) + '"' + posStyle + '></span>';
      }
      rowsHtml += '</div>';
    }
    heatPinned = null;
    hideHeatTip(true);
    replaceHTML(grid, '<div class="gh-wrap" style="--gh-weeks:' + weeks + '">' +
      '<div class="gh-months">' + monthHtml + '</div>' +
      '<div class="gh-body">' +
        '<div class="gh-dows" aria-hidden="true">' + dowsHtml + '</div>' +
        '<div class="gh-cells" role="grid" aria-label="' + esc(year + ' 年每日告警日历') +
          '" aria-rowcount="7" aria-colcount="' + weeks + '">' + rowsHtml +
          '<span class="gh-ring" aria-hidden="true"></span></div>' +
      '</div>' +
    '</div>');
    heatFxMount();
    applyHeatFocusMonth();
    focusHeatDate();
  }

  // 日历月份高亮：只切类名，不重建 365 格
  function applyHeatFocusMonth() {
    var grid = byId('heatGrid');
    if (!grid) return;
    var m = Number(state.heatFocusMonth) || 0;
    $$('.gh-month', grid).forEach(function (el) {
      el.classList.toggle('is-on', !!m && Number(el.dataset.m) === m);
    });
  }

  // 日期跳转后定位到当天格
  function focusHeatDate() {
    var dateStr = state.heatFocusDate;
    if (!dateStr) return;
    var cell = document.querySelector('.gh-cell[data-date="' + dateStr + '"]');
    state.heatFocusDate = null;
    if (!cell) return;
    if (cell.scrollIntoView) {
      try { cell.scrollIntoView({ block: 'nearest', inline: 'center' }); } catch (e) {}
    }
    cell.classList.add('is-focus');
    setTimeout(function () { cell.classList.remove('is-focus'); }, 1800);
  }

  // 点击某一天：列出当天的告警记录
  function openHeatDay(dateStr, count) {
    if (!dateStr) return;
    api('api/alerts?days=365&limit=50&date=' + encodeURIComponent(dateStr)).then(function (data) {
      var events = (data && data.events) || [];
      var now = (data && data.now) || Math.floor(Date.now() / 1000);
      var html;
      if (!events.length) {
        html = '<p class="hd-empty">这一天没有告警记录。</p>';
      } else {
        html = '<div class="hd-list">' + events.map(function (ev) {
          var v = ruleVisual(ev.rule);
          var ongoing = ev.status === 'ongoing';
          return '<div class="hd-item' + (ongoing ? ' is-ongoing' : '') + '" data-alert-ev="' + esc(ev.id) +
            '" role="button" tabindex="0">' +
            '<span class="tavatar ' + v.cls + '" aria-hidden="true"><svg class="ic" aria-hidden="true"><use href="#' + v.icon + '"/></svg></span>' +
            '<span class="hd-main"><span class="hd-title">' + esc(ev.title || ruleNameById(ev.rule)) + '</span>' +
            '<span class="hd-meta">' + esc(fmtAlertTime(ev.started_at, now)) + ' · ' +
            esc(ruleCategoryLabel(ev.rule)) +
            (ev.peak != null ? ' · 峰值 ' + esc(fmtRuleVal(ev.peak, ev.unit)) : '') + '</span></span>' +
            sevBadge(ev.severity) +
            (ongoing ? '<span class="pill warn"><i></i>持续中</span>' : '<span class="pill is-ended"><i></i>已恢复</span>') +
            '</div>';
        }).join('') + '</div>';
      }
      openDialog({
        title: heatDateLabel(dateStr) + ' · ' + (events.length || count || 0) + ' 条告警',
        html: html,
        cancelLabel: '关闭',
        confirmLabel: '在记录中查看',
        onConfirm: function () { applyAlertFilterMonth(dateStr); }
      });
    }).catch(function () {
      showFlash('读取当天告警失败');
    });
  }

  // ---------- 记录筛选（类别 + 年 + 月） ----------

  function alertFilterKey() {
    var f = state.alertFilter || { cat: '', year: '', month: '' };
    return (f.cat || '') + '|' + (f.year || '') + '|' + (f.month || '') + '|' + (state.alertOnlyCall ? '1' : '0');
  }

  function alertFilterActive() {
    var f = state.alertFilter || { cat: '', year: '', month: '' };
    return !!(f.cat || f.year || f.month || state.alertOnlyCall);
  }

  function setAlertFilter(patch, keepFocusDay) {
    patch = patch || {};
    var cur = state.alertFilter || { cat: '', year: '', month: '' };
    var next = { cat: cur.cat || '', year: cur.year || '', month: cur.month || '' };
    if (patch.cat != null) next.cat = String(patch.cat);
    if (patch.year != null) {
      next.year = String(patch.year);
      if (patch.month == null) next.month = '';
    }
    if (patch.month != null) {
      next.month = String(patch.month);
      if (patch.year == null && next.month) next.year = next.month.slice(0, 4);
    }
    if (next.cat === (cur.cat || '') && next.year === (cur.year || '') &&
        next.month === (cur.month || '')) {
      renderAlertFilters();
      return;
    }
    state.alertFilter = next;
    if (!keepFocusDay) state.alertFocusDate = null;
    state.alertPage = 1;
    state.alertsAt = 0;
    alertsToken++;
    state.alertsLoading = false;
    // 记录侧换年月 → 日历同步定位到该年并高亮该月（双向定位）
    state.heatFocusMonth = next.month ? Number(next.month.slice(5, 7)) : null;
    if (next.year && Number(next.year) !== Number(state.heatmapYear)) {
      selectHeatYear(Number(next.year));
    } else {
      applyHeatFocusMonth();
    }
    renderAlertFilters();
    // 只更新记录区：总览 / 日历 / 规则不参与重绘
    renderAlertRecords();
    loadAlerts({ page: 1, limit: state.alertPageSize });
  }

  // 清除全部筛选（类别 + 年 + 月 + 仅看主动提醒）
  function clearAlertFilter() {
    state.alertFilter = { cat: '', year: '', month: '' };
    state.alertOnlyCall = false;
    var onlyBtn = byId('alertOnlyCall');
    if (onlyBtn) {
      onlyBtn.classList.remove('on');
      onlyBtn.setAttribute('aria-pressed', 'false');
    }
    state.alertFocusDate = null;
    state.heatFocusMonth = null;
    state.alertPage = 1;
    state.alertsAt = 0;
    alertsToken++;
    state.alertsLoading = false;
    applyHeatFocusMonth();
    renderAlertFilters();
    renderAlertRecords();
    loadAlerts({ page: 1, limit: state.alertPageSize });
  }

  // 从日历下钻到某天：记录表切到该月并高亮当天
  function applyAlertFilterMonth(dateStr) {
    var s = String(dateStr || '');
    if (s.length < 7) return;
    var ym = s.slice(0, 7);
    setAlertFilter({ year: ym.slice(0, 4), month: ym }, true);
    state.alertFocusDate = s;
    var titleEl = byId('alertTableTitle');
    if (titleEl && titleEl.scrollIntoView) {
      try { titleEl.scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch (e) { titleEl.scrollIntoView(); }
    }
  }

  // 类别分段胶囊：与时间范围同一套组件，指示块位置与时长一致
  function syncAlertCatLens(cat) {
    var group = byId('alertFilterCats');
    if (!group) return;
    var btns = $$('.seg', group);
    var active = null;
    btns.forEach(function (b) {
      var on = (b.dataset.afCat || '') === (cat || '');
      b.classList.toggle('on', on);
      if (on && !active) active = b;
    });
    if (alertCatLens && active && alertCatLens.current() !== active) {
      alertCatLens.set(active, false);
    }
  }

  function renderAlertFilters() {
    var f = state.alertFilter || { cat: '', year: '', month: '' };
    var cat = f.cat || '';
    syncAlertCatLens(cat);
    renderRecordYearBtn();
    renderRecordMonthBtn();
    var clear = byId('alertFilterClear');
    if (clear) {
      clear.hidden = !(cat || f.year || f.month);
      if (state.alertOnlyCall) clear.hidden = false;
    }
    var stateEl = byId('alertFilterState');
    if (stateEl) {
      var parts = [];
      if (cat) {
        var label = cat;
        for (var i = 0; i < ALERT_CATEGORIES.length; i++) {
          if (ALERT_CATEGORIES[i].key === cat) { label = ALERT_CATEGORIES[i].label; break; }
        }
        parts.push('类别 ' + label);
      }
      if (f.year) parts.push(f.year + ' 年');
      if (f.month) parts.push(Number(f.month.slice(5, 7)) + ' 月');
      if (state.alertOnlyCall) parts.push('仅看主动提醒');
      setText('alertFilterState', parts.length ? ('已筛选：' + parts.join(' · ')) : '');
    }
  }

  function positionHeatTip(e) {
    if (!heatTipEl) return;
    var x = e.clientX;
    var y = e.clientY - 14;
    var half = 90;
    x = Math.max(half, Math.min(window.innerWidth - half, x));
    if (y < 40) y = e.clientY + 26;
    heatTipEl.style.left = x + 'px';
    heatTipEl.style.top = y + 'px';
  }

  function showHeatTip(cell, e) {
    if (!heatTipEl || !cell) return;
    var cnt = Number(cell.dataset.count) || 0;
    var cellState = cell.dataset.state || 'ok';
    var sev = cell.dataset.sev || '';
    var txt = cellState === 'na' ? '未监测' : (cellState === 'future' ? '未到' : (cnt ? cnt + ' 条告警' : '无告警'));
    if (sev && cnt) txt += ' · ' + sevLabel(sev);
    heatTipEl.textContent = cell.dataset.date + ' · ' + txt;
    heatTipEl.setAttribute('data-state', cellState);
    heatTipEl.setAttribute('data-l', String(Number(cell.dataset.l) || 0));
    heatTipEl.classList.add('on');
    heatTipEl.setAttribute('aria-hidden', 'false');
    if (e && typeof e.clientX === 'number') {
      positionHeatTip(e);
    } else {
      var r = cell.getBoundingClientRect();
      positionHeatTip({ clientX: r.left + r.width / 2, clientY: r.top });
    }
  }

  function hideHeatTip(force) {
    if (!heatTipEl) return;
    if (heatPinned && !force) return;
    heatTipEl.classList.remove('on');
    heatTipEl.setAttribute('aria-hidden', 'true');
  }

  // ---------- 年度告警日历：滑行焦点环 / 抬起 / 邻格起伏（仿贡献度微网格交互） ----------
  // 网格仍是 DOM 格（读屏 / 键盘 / 点击清单不变）；焦点外环单独一层，
  // 浮点坐标 (周列, 星期行) 用指数阻尼 1 - e^(-18Δt) 追随目标格，
  // 焦点格抬起、2.2 格内邻格按距离平方微幅起伏、点击脉冲、日期胶囊脉动。
  function heatClamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }

  function heatReduceMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  // 以 .gh-cells 为定位原点量取：格宽、列距 / 行距与首格中心（缩放 / 抽屉挤压后重算）
  // 用网格几何 + 小数像素 rect 计算，避免 offsetLeft 取整在 53 列上累积出 1px 偏移
  function heatGeometry() {
    var grid = byId('heatGrid');
    if (!grid) return null;
    var wrap = grid.querySelector('.gh-cells');
    if (!wrap) return null;
    if (!wrap.querySelector('.gh-cell[data-date]')) return null;
    var rect = wrap.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    var cs = window.getComputedStyle ? window.getComputedStyle(wrap) : null;
    var gapX = cs ? parseFloat(cs.columnGap) : NaN;
    var gapY = cs ? parseFloat(cs.rowGap) : NaN;
    if (!(gapX >= 0)) gapX = 3;
    if (!(gapY >= 0)) gapY = 3;
    var weeks = Number(wrap.getAttribute('aria-colcount')) || 53;
    var cellW = (rect.width - (weeks - 1) * gapX) / weeks;
    var cellH = (rect.height - 6 * gapY) / 7;
    if (!(cellW > 0) || !(cellH > 0)) return null;
    return {
      wrap: wrap,
      cell: Math.min(cellW, cellH),
      colStride: cellW + gapX,
      rowStride: cellH + gapY,
      originX: cellW / 2,
      originY: cellH / 2
    };
  }

  function heatFxReset() {
    var fx = heatFx;
    if (fx) {
      if (fx.raf) cancelAnimationFrame(fx.raf);
      if (fx.ro) { try { fx.ro.disconnect(); } catch (e) {} }
      if (fx.active) fx.active.classList.remove('is-hot');
      if (fx.near) {
        for (var i = 0; i < fx.near.length; i++) fx.near[i].style.transform = '';
      }
      heatFx = null;
    }
    heatPinned = null;
    if (heatTipEl) {
      heatTipEl.style.setProperty('--tip-s', '1');
      heatTipEl.classList.remove('on');
      heatTipEl.setAttribute('aria-hidden', 'true');
    }
  }

  function heatFxSizeRing(fx) {
    var g = fx && fx.geom;
    if (!g) return;
    var unit = Math.max(0.42, Math.min(1.25, g.cell / 19.5));
    fx.unit = unit;
    var base = g.cell * 1.14 + 5.2 * unit;
    fx.ringSize = base;
    fx.ring.style.width = base.toFixed(2) + 'px';
    fx.ring.style.height = base.toFixed(2) + 'px';
    fx.ring.style.setProperty('--gh-rw', Math.max(1, Math.min(1.6, 1.5 * unit)).toFixed(2) + 'px');
  }

  function heatFxMount() {
    var grid = byId('heatGrid');
    var wrapEl = grid ? grid.querySelector('.gh-cells') : null;
    var ring = grid ? grid.querySelector('.gh-ring') : null;
    if (!wrapEl || !ring) { heatFx = null; return; }
    if (heatFx) heatFxReset();
    var map = {};
    var all = wrapEl.querySelectorAll('.gh-cell[aria-rowindex]');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      var c = (Number(el.getAttribute('aria-colindex')) || 1) - 1;
      var r = (Number(el.getAttribute('aria-rowindex')) || 1) - 1;
      map[c + ',' + r] = el;
    }
    var fx = {
      grid: grid, wrapEl: wrapEl, ring: ring, map: map,
      on: false, hasPos: false, locked: false, pointerIn: false,
      fCol: 0, fRow: 0, tCol: 0, tRow: 0,
      active: null, activeKey: '', near: [],
      clickPulse: 0, pillPulse: 0, clock: 0, last: 0, raf: 0,
      reduce: heatReduceMotion(), geom: null, unit: 1, ringSize: 18, ro: null
    };
    heatFx = fx;
    if (window.ResizeObserver) {
      fx.ro = new ResizeObserver(function () {
        var cur = heatFx;
        if (!cur || cur !== fx) return;
        cur.geom = heatGeometry();
        if (!cur.geom) return;
        heatFxSizeRing(cur);
        if (cur.on) {
          if (cur.reduce) heatFxRender(cur);
          else heatFxKick(cur);
        }
      });
      fx.ro.observe(wrapEl);
    }
  }

  function heatFxKick(fx) {
    if (!fx || fx.raf) return;
    fx.last = performance.now();
    fx.raf = requestAnimationFrame(heatFxTick);
  }

  function heatFxTick(now) {
    var fx = heatFx;
    if (!fx) return;
    fx.raf = 0;
    if (!fx.on) return;
    var dt = Math.min(Math.max((now - fx.last) / 1000, 0.0001), 0.05);
    fx.last = now;
    fx.clock += dt;
    var k = 1 - Math.exp(-18 * dt);
    fx.fCol += (fx.tCol - fx.fCol) * k;
    fx.fRow += (fx.tRow - fx.fRow) * k;
    fx.clickPulse *= Math.exp(-10 * dt);
    fx.pillPulse *= Math.exp(-9 * dt);
    heatFxRender(fx);
    if (fx.on) fx.raf = requestAnimationFrame(heatFxTick);
  }

  function heatFxRender(fx) {
    var g = fx.geom;
    if (!g || !fx.on) return;
    var unit = fx.unit || 1;
    var gc = Math.round(fx.fCol), gr = Math.round(fx.fRow);
    var key = gc + ',' + gr;
    var active = fx.map[key] || null;
    if (key !== fx.activeKey) {
      fx.activeKey = key;
      if (fx.active && fx.active !== active) {
        fx.active.classList.remove('is-hot');
        fx.active.style.transform = '';
      }
      fx.active = active;
      if (active) {
        active.classList.add('is-hot');
        if (!fx.reduce) fx.pillPulse = Math.max(fx.pillPulse, 0.75);
      }
    }
    var distA = Math.hypot(gc - fx.fCol, gr - fx.fRow);
    var lock = heatClamp01(1 - distA * 1.1);
    if (fx.active) {
      var elev = 1 + (0.14 - fx.clickPulse * 0.06) * lock;
      var lift = -1.6 * unit * lock;
      fx.active.style.transform = 'translate3d(0,' + lift.toFixed(2) + 'px,0) scale(' + elev.toFixed(4) + ')';
    }
    var prev = fx.near;
    if (prev.length) {
      for (var p = 0; p < prev.length; p++) {
        if (prev[p] !== fx.active) prev[p].style.transform = '';
      }
      fx.near = [];
    }
    if (!fx.reduce) {
      var baseC = Math.floor(fx.fCol), baseR = Math.floor(fx.fRow);
      for (var dc = -3; dc <= 3; dc++) {
        for (var dr = -3; dr <= 3; dr++) {
          var c = baseC + dc, r = baseR + dr;
          var nb = fx.map[c + ',' + r];
          if (!nb || nb === fx.active) continue;
          var dist = Math.hypot(c - fx.fCol, r - fx.fRow);
          var prox = heatClamp01(1 - dist / 2.2);
          if (prox <= 0.002) continue;
          var p2 = prox * prox;
          nb.style.transform = 'translate3d(0,' + (-0.6 * unit * p2).toFixed(2) + 'px,0) scale(' + (1 + p2 * 0.04).toFixed(4) + ')';
          fx.near.push(nb);
        }
      }
    }
    var breath = fx.reduce ? 0.5 : (0.5 + 0.5 * Math.sin(fx.clock * (Math.PI * 2 / 2.8) + 0.55));
    var cx = g.originX + fx.fCol * g.colStride;
    var cy = g.originY + fx.fRow * g.rowStride - 1.6 * unit * lock;
    var rs = fx.ringSize || 18;
    var ringScale = 1 + ((breath * 0.7 + fx.clickPulse * 2.0) * unit) / rs;
    fx.ring.style.transform = 'translate3d(' + (cx - rs / 2).toFixed(2) + 'px,' + (cy - rs / 2).toFixed(2) + 'px,0) scale(' + ringScale.toFixed(4) + ')';
    fx.ring.style.setProperty('--br', Math.min(1, breath + fx.clickPulse * 0.45).toFixed(3));
    if (heatTipEl) heatTipEl.style.setProperty('--tip-s', (1 + fx.pillPulse * 0.032).toFixed(4));
  }

  function heatFxTarget(cell) {
    var fx = heatFx;
    if (!fx || !cell) return;
    var col = (Number(cell.getAttribute('aria-colindex')) || 0) - 1;
    var row = (Number(cell.getAttribute('aria-rowindex')) || 0) - 1;
    if (col < 0 || row < 0) return;
    fx.reduce = heatReduceMotion();
    if (!fx.on || !fx.geom) {
      fx.geom = heatGeometry();
      if (!fx.geom) return;
      heatFxSizeRing(fx);
    }
    if (!fx.on) {
      fx.on = true;
      fx.clock = 0;
      fx.clickPulse = 0;
      fx.pillPulse = 0;
      fx.activeKey = '';
      if (!fx.hasPos) { fx.fCol = col; fx.fRow = row; fx.hasPos = true; }
      fx.ring.classList.add('is-on');
    }
    fx.tCol = col;
    fx.tRow = row;
    if (fx.reduce) {
      if (fx.raf) { cancelAnimationFrame(fx.raf); fx.raf = 0; }
      fx.fCol = col;
      fx.fRow = row;
      heatFxRender(fx);
      return;
    }
    heatFxKick(fx);
  }

  function heatFxPulse() {
    var fx = heatFx;
    if (!fx || !fx.on) return;
    fx.reduce = heatReduceMotion();
    if (fx.reduce) return;
    fx.clickPulse = 1;
    fx.pillPulse = 1;
    heatFxKick(fx);
  }

  function heatFxSetLocked(on) {
    var fx = heatFx;
    if (!fx) return;
    fx.locked = !!on;
    fx.ring.classList.toggle('is-locked', !!on);
  }

  function heatFxHide() {
    var fx = heatFx;
    if (!fx) return;
    fx.on = false;
    if (fx.raf) { cancelAnimationFrame(fx.raf); fx.raf = 0; }
    fx.ring.classList.remove('is-on');
    fx.ring.classList.remove('is-locked');
    fx.locked = false;
    if (fx.active) {
      fx.active.classList.remove('is-hot');
      fx.active.style.transform = '';
    }
    if (fx.near.length) {
      for (var i = 0; i < fx.near.length; i++) fx.near[i].style.transform = '';
      fx.near = [];
    }
    fx.active = null;
    fx.activeKey = '';
    if (heatTipEl) heatTipEl.style.setProperty('--tip-s', '1');
  }

  function fmtAlertTimeFull(ts) {
    if (ts == null || ts === '' || isNaN(Number(ts))) return '—';
    var d = new Date(Number(ts) * 1000);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' +
      pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }

  function fmtAlertTime(ts, now) {
    if (ts == null || ts === '' || isNaN(Number(ts))) return '—';
    var d = new Date(Number(ts) * 1000);
    var n = (now != null && !isNaN(Number(now))) ? new Date(Number(now) * 1000) : new Date();
    var hm = pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    var sameY = d.getFullYear() === n.getFullYear();
    if (sameY && d.getMonth() === n.getMonth() && d.getDate() === n.getDate()) return '今天 ' + hm;
    var yd = new Date(n.getFullYear(), n.getMonth(), n.getDate() - 1);
    if (d.getFullYear() === yd.getFullYear() && d.getMonth() === yd.getMonth() && d.getDate() === yd.getDate()) return '昨天 ' + hm;
    if (sameY) return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + hm;
    return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + hm;
  }

  function fmtDayLabel(ts, mmdd) {
    if (ts != null && ts !== '' && !isNaN(Number(ts))) {
      var d = new Date(Number(ts) * 1000);
      return (d.getMonth() + 1) + '月' + d.getDate() + '日';
    }
    if (mmdd && /^\d{2}-\d{2}$/.test(mmdd)) {
      return Number(mmdd.slice(0, 2)) + '月' + Number(mmdd.slice(3, 5)) + '日';
    }
    return '—';
  }

  function fmtAxisDay(ts) {
    if (ts == null || ts === '' || isNaN(Number(ts))) return '';
    var d = new Date(Number(ts) * 1000);
    var nowY = new Date().getFullYear();
    return (d.getFullYear() !== nowY ? d.getFullYear() + '年' : '') +
      (d.getMonth() + 1) + '月' + d.getDate() + '日';
  }

  function trendDayIso(ts, mmdd) {
    if (ts != null && ts !== '' && !isNaN(Number(ts))) {
      var d = new Date(Number(ts) * 1000);
      return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    }
    return mmdd ? (new Date().getFullYear() + '-' + mmdd) : '';
  }

  function positionAlertTrendTip(e) {
    if (!alertTrendTipEl) alertTrendTipEl = byId('alertTrendTip');
    if (!alertTrendTipEl) return;
    var x = e.clientX;
    var y = e.clientY - 14;
    var half = Math.max(58, alertTrendTipEl.offsetWidth / 2 + 4);
    x = Math.max(half, Math.min(window.innerWidth - half, x));
    if (y < 40) y = e.clientY + 26;
    alertTrendTipEl.style.left = x + 'px';
    alertTrendTipEl.style.top = y + 'px';
  }

  function showAlertTrendTip(bar, e) {
    if (!alertTrendTipEl) alertTrendTipEl = byId('alertTrendTip');
    if (!alertTrendTipEl || !bar) return;
    var cnt = Number(bar.dataset.count) || 0;
    var today = bar.dataset.today === '1';
    var date = bar.dataset.date || '';
    var txt = (date || '—') + (today ? ' · 今天' : '') + ' · ' + (cnt ? cnt + ' 条告警' : '无告警');
    alertTrendTipEl.textContent = txt;
    alertTrendTipEl.setAttribute('data-state', cnt ? 'alert' : 'ok');
    alertTrendTipEl.setAttribute('data-l', String(Number(bar.dataset.l) || 0));
    alertTrendTipEl.classList.add('on');
    alertTrendTipEl.setAttribute('aria-hidden', 'false');
    if (e && typeof e.clientX === 'number') positionAlertTrendTip(e);
    else {
      var r = bar.getBoundingClientRect();
      positionAlertTrendTip({ clientX: r.left + r.width / 2, clientY: r.top });
    }
  }

  function hideAlertTrendTip() {
    if (!alertTrendTipEl) return;
    alertTrendTipEl.classList.remove('on');
    alertTrendTipEl.setAttribute('aria-hidden', 'true');
    var barsEl = byId('alertTrendBars');
    if (barsEl) {
      barsEl.classList.remove('hovering');
      $$('.al-tbar.hot', barsEl).forEach(function (b) { b.classList.remove('hot'); });
    }
  }

  function renderAlertTrend(daily) {
    var host = byId('alertTrend');
    var barsEl = byId('alertTrendBars');
    var metaEl = byId('alertTrendMeta');
    var axisEl = byId('alertTrendAxis');
    var emptyEl = byId('alertTrendEmpty');
    if (!host || !barsEl) return;
    host.hidden = false;
    var hasAny = !!(daily && daily.length) &&
      daily.some(function (d) { return (Number(d.count) || 0) > 0; });
    if (!hasAny) {
      host.classList.add('is-empty');
      if (metaEl) setText('alertTrendMeta', state.alertsLoading ? '正在读取每日分布…' : '近 30 天无告警');
      if (barsEl._html !== '') { barsEl.innerHTML = ''; barsEl._html = ''; }
      hideAlertTrendTip();
      if (axisEl) setHTMLCached('alertTrendAxis', '');
      if (emptyEl) {
        setHTMLCached('alertTrendEmpty', state.alertsLoading
          ? emptyStateHtml('正在读取每日分布…', '读取完成后这里会显示近 30 天每天的告警条数。')
          : emptyStateHtml('近 30 天没有告警',
            '规则触发后会在这里显示每日条数；年度日历可查看全年分布。',
            '<span class="al-empty-acts"><button type="button" class="link" data-empty-act="calendar">查看全年日历</button>' +
            '<button type="button" class="link" data-empty-act="rules">' + rulesCountText() + '</button></span>'));
      }
      return;
    }
    host.classList.remove('is-empty');
    if (emptyEl && emptyEl._html) { emptyEl.innerHTML = ''; emptyEl._html = ''; }
    var n = daily.length;
    // 始终按真实每日绘制：范围越大柱子越密，不做周聚合（否则 180 天 / 1 年只剩粗块）
    var gap = n <= 45 ? 3 : (n <= 90 ? 2 : (n <= 180 ? 1 : 0));
    var dayMax = 0, dayPeak = null;
    daily.forEach(function (d) {
      var c = Number(d.count) || 0;
      if (c > dayMax) { dayMax = c; dayPeak = d; }
    });
    var metaTxt = dayMax > 0
      ? '单日最多 ' + dayMax + ' 条 · ' + fmtDayLabel(dayPeak.ts, dayPeak.date)
      : '范围内暂无告警';
    if (metaEl) setText('alertTrendMeta', metaTxt);
    var ariaTxt = '每日告警分布（按天，共 ' + n + ' 天）· ' + metaTxt;
    if (barsEl._aria !== ariaTxt) {
      barsEl._aria = ariaTxt;
      barsEl.setAttribute('aria-label', ariaTxt);
    }
    var styleSig = n + ':' + gap;
    if (barsEl._styleSig !== styleSig) {
      barsEl._styleSig = styleSig;
      barsEl.style.setProperty('--n', String(n));
      barsEl.style.setProperty('--tg', gap + 'px');
    }
    var html = daily.map(function (d, idx) {
      var c = Number(d.count) || 0;
      var pct = c > 0 ? Math.max(8, Math.round(c / dayMax * 100)) : 0;
      var isToday = idx === daily.length - 1;
      var iso = trendDayIso(d.ts, d.date);
      return '<span class="al-tbar' + (c ? ' has' : '') + (isToday ? ' is-today' : '') + '"' +
        ' data-date="' + esc(iso) + '" data-count="' + c + '" data-l="' + heatLevel(c) + '"' +
        ' data-today="' + (isToday ? '1' : '0') + '">' +
        '<i style="height:' + pct + '%"></i></span>';
    }).join('');
    var barsChanged = setHTMLCached('alertTrendBars', html);
    if (barsChanged) hideAlertTrendTip();
    // 底部日期轴：首 / 中 / 尾
    if (axisEl) {
      var first = daily[0], last = daily[daily.length - 1];
      var mid = daily[Math.floor((daily.length - 1) / 2)];
      var axisHtml = '<span>' + esc(fmtAxisDay(first.ts)) + '</span><span>' + esc(fmtAxisDay(mid.ts)) +
        '</span><span>' + esc(fmtAxisDay(last.ts)) + '</span>';
      setHTMLCached('alertTrendAxis', axisHtml);
    }
  }

  function renderAlertsPage() {
    var snap = state.snapshot;
    if (!snap || snap.loading) return;
    var a = snap.alerts || {};
    var full = (state.alerts && state.alerts.days === state.alertRange &&
      state.alertsFilterKey === alertFilterKey()) ? state.alerts : null;
    // 总览固定「近 30 天」口径：取快照数据，不随记录表范围控件漂移
    var ovSummary = a.summary || (full && full.days === 30 ? full.summary : null);
    var ovDaily = (a.daily && a.daily.length) ? a.daily
      : (full && full.days === 30 ? full.daily : null);
    var sevCounts = a.severity_counts || (full && full.days === 30 ? full.severity_counts : null);
    var events = full ? (full.events || []) : [];
    var now = snap.ts || Math.floor(Date.now() / 1000);

    setText('alertKicker', '告警 · 近 30 天');

    var worthEl = byId('alWorth');
    var ongoingEl = byId('alOngoing');
    if (ovSummary) {
      setText('alertTotal', ovSummary.total != null ? String(ovSummary.total) : '—');
      if (ovSummary.last_event_ts != null) {
        var subParts = [(ovSummary.days_with_events || 0) + ' 天有告警'];
        subParts.push('最近告警 ' + timeAgo(ovSummary.last_event_ts, now));
        setText('alertSub', subParts.join(' · '));
      } else {
        setText('alertSub', '近 30 天内暂无告警记录');
      }
      setText('alWorth', String(ovSummary.worth_count != null ? ovSummary.worth_count : 0));
      setText('alOngoing', String(ovSummary.ongoing != null ? ovSummary.ongoing : 0));
      setText('al24', String(ovSummary.last_24h != null ? ovSummary.last_24h : 0));
      if (worthEl) worthEl.classList.toggle('is-hot', (Number(ovSummary.worth_count) || 0) > 0);
      if (ongoingEl) ongoingEl.classList.toggle('is-warn', (Number(ovSummary.ongoing) || 0) > 0);
    } else {
      setText('alertTotal', '—');
      setText('alertSub', state.alertsError ? '告警记录读取失败' : '正在读取近 30 天告警记录…');
      setText('alWorth', '—');
      setText('alOngoing', '—');
      setText('al24', '—');
      if (worthEl) worthEl.classList.remove('is-hot');
      if (ongoingEl) ongoingEl.classList.remove('is-warn');
    }
    if (sevCounts) {
      setText('alSevCritical', String(sevCounts.critical != null ? sevCounts.critical : 0));
      setText('alSevSevere', String(sevCounts.severe != null ? sevCounts.severe : 0));
      setText('alSevWarning', String(sevCounts.warning != null ? sevCounts.warning : 0));
    } else {
      setText('alSevCritical', '—');
      setText('alSevSevere', '—');
      setText('alSevWarning', '—');
    }
    var ongoingEv = null;
    var worthList = a.worth || [];
    worthList.concat(events).some(function (e) {
      if (e.status === 'ongoing') { ongoingEv = e; return true; }
      return false;
    });
    setText('alOngoingSub', ongoingEv ? (ongoingEv.title || ongoingEv.subject || '持续中') : (ovSummary ? '当前无持续告警' : '—'));

    renderAlertTrend(ovDaily);
    renderHeatmap();
    renderHeatYearBtn();
    if (state.rules && state.rules.length) renderRules(state.rules);

    renderAlertRecords();
    renderAlertFilters();
  }

  // 记录表就地渲染：只重绘记录区（总览 / 日历 / 规则不参与，切换不再整页重绘）
  function renderAlertRecords() {
    if (state.currentPage !== 'alerts') return;
    var snap = state.snapshot;
    if (!snap || snap.loading) return;
    var payload = state.alerts;
    var fresh = !!(payload && payload.days === state.alertRange &&
      state.alertsFilterKey === alertFilterKey());
    var events = (payload && payload.events) || [];
    var loading = !!state.alertsLoading;
    // 请求卡住超过 20s 时不再保持「更新中」，避免界面停在变暗状态
    if (loading && state.alertsLoadingAt && Date.now() - state.alertsLoadingAt > 20000) loading = false;
    var filterOn = alertFilterActive();
    var rangeTxt = alertRangeText(state.alertRange);
    var now = snap.ts || Math.floor(Date.now() / 1000);
    var html = '<div class="trow t-th" aria-hidden="true"><span>事件</span><span>时间</span><span class="tnum">类别</span>' +
      '<span>严重程度</span><span class="tnum">峰值</span><span class="tnum">持续</span><span>状态</span></div>';
    var errEl = byId('alertError');
    if (errEl) {
      if (state.alertsError && payload) {
        errEl.innerHTML = '<span>告警记录更新失败：' + esc(state.alertsError) + '</span>' +
          '<button type="button" class="link" data-empty-act="retry-alerts">重试</button>';
        errEl.hidden = false;
      } else {
        errEl.hidden = true;
        errEl.innerHTML = '';
      }
    }
    if (!events.length) {
      if (state.alertsError && !payload) {
        html += emptyStateHtml('告警记录读取失败', state.alertsError,
          '<span class="al-empty-acts"><button type="button" class="link" data-empty-act="retry-alerts">重试</button></span>');
      } else if (loading && !payload) {
        html += emptyStateHtml('正在读取告警记录…', '读取完成后这里会按时间倒序列出记录。');
      } else if (filterOn) {
        html += emptyStateHtml('当前筛选下没有告警记录',
          '请调整类别、年份或月份，或扩大时间范围。',
          '<span class="al-empty-acts"><button type="button" class="link" data-empty-act="clear">清除筛选</button></span>');
      } else {
        html += emptyStateHtml(rangeTxt + '内没有告警记录',
          '温度、CPU、内存、磁盘写入、网络、硬盘温度与健康、存储容量或阵列达到规则阈值后，会记录在这里。',
          '<span class="al-empty-acts"><button type="button" class="link" data-empty-act="calendar">查看全年日历</button>' +
          '<button type="button" class="link" data-empty-act="rules">' + rulesCountText() + '</button></span>');
      }
    } else {
      html += events.map(function (ev) {
        var v = ruleVisual(ev.rule);
        var ongoing = ev.status === 'ongoing';
        var pill = ongoing
          ? '<span class="pill warn"><i></i>持续中</span>'
          : '<span class="pill is-ended"><i></i>已恢复</span>';
        var titleTxt = ev.title || ruleNameById(ev.rule);
        var focusDay = !!(state.alertFocusDate && alertDateStr(ev.started_at) === state.alertFocusDate);
        var recOnly = !!ev.record_only;
        return '<div class="trow' + (ongoing ? ' is-ongoing' : '') + (focusDay ? ' is-focusday' : '') +
          (recOnly ? ' is-reconly' : '') +
          '" data-entity="' + esc(ent('alert', ev.id)) + '" role="button" tabindex="0">' +
          '<span class="tname"><span class="tavatar ' + v.cls + '" aria-hidden="true"><svg class="ic" aria-hidden="true"><use href="#' + v.icon + '"/></svg></span>' +
          '<span class="al-ev-title" title="' + esc(titleTxt) + '">' + esc(titleTxt) + '</span>' +
          (recOnly ? '<span class="tag rec-only">仅记录</span>' : '') +
          (dispositionOf(ev) === 'recovered' ? '' : ackBadgeHtml(ev)) + '</span>' +
          '<span class="al-time" title="' + esc(fmtAlertTimeFull(ev.started_at)) + '">' + esc(fmtAlertTime(ev.started_at, now)) + '</span>' +
          '<span class="tnum">' + esc(ruleCategoryLabel(ev.rule)) + '</span>' +
          '<span>' + sevBadge(ev.severity) + '</span>' +
          '<span class="tnum">' + esc(fmtRuleVal(ev.peak, ev.unit)) + '</span>' +
          '<span class="tnum">' + esc(fmtDurationShort(ev.duration_seconds)) + '</span>' +
          '<span>' + pill + '</span></div>';
      }).join('');
    }
    setHTMLCached('alertRows', html);
    // 旧结果留在原地做底图，新结果到达后就地替换（不整页重绘）
    setAlertsUpdating(loading && !fresh);
    var totalForPager = 0;
    if (payload) {
      totalForPager = payload.filtered_total != null ? Number(payload.filtered_total)
        : (payload.summary && payload.summary.total != null ? Number(payload.summary.total) : 0);
    }
    renderAlertPager(totalForPager, state.alertPageSize, state.alertPage);
  }

  function setAlertsUpdating(on) {
    var card = byId('alertTableCard');
    if (!card) return;
    card.classList.toggle('is-updating', !!on);
  }

  // 记录行的本地日期（用于日历下钻后高亮当天）
  function alertDateStr(ts) {
    if (ts == null || ts === '' || isNaN(Number(ts))) return '';
    var d = new Date(Number(ts) * 1000);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  // 四态处置：pending 待处理 / watching 长期关注 / handled 已处理 / recovered 已恢复
  var DISPOSITION_LABELS = {
    pending: '待处理', watching: '长期关注', handled: '已处理', recovered: '已恢复'
  };
  var SNOOZE_OPTIONS = [
    { minutes: 30, label: '30 分钟后' },
    { minutes: 120, label: '2 小时后' },
    { minutes: 1440, label: '明天' }
  ];
  function dispositionOf(ev) {
    if (!ev) return 'pending';
    var d = ev.disposition;
    if (d === 'dismissed') d = 'handled';
    else if (d === 'pinned') d = 'watching';
    if (d && DISPOSITION_LABELS[d]) return d;
    if (ev.status === 'resolved') return 'recovered';
    if (ev.ack_state === 'handled' || ev.ack_state === 'dismissed') return 'handled';
    if (ev.ack_state === 'watching' || ev.ack_state === 'pinned') return 'watching';
    return 'pending';
  }
  function snoozeUntil(ev) {
    return (ev && ev.snoozed_until) ? Number(ev.snoozed_until) : 0;
  }
  function isSnoozed(ev, now) {
    var t = snoozeUntil(ev);
    if (!t) return false;
    return !now || t > now;
  }
  function ackBadgeHtml(ev) {
    if (!ev) return '';
    var d = dispositionOf(ev);
    if (d === 'handled') return '<span class="tag">已处理</span>';
    if (d === 'watching') return '<span class="tag">长期关注</span>';
    if (d === 'recovered') return '<span class="tag">已恢复</span>';
    if (isSnoozed(ev)) return '<span class="tag">稍后提醒</span>';
    return '';
  }

  // 告警对象行：subject 与 kind 同名或 subject 已含 kind 时只显示一次，空 subject 回退 kind
  function alertObjectText(ev) {
    if (!ev) return '—';
    var subj = String(ev.subject || '').trim();
    var kind = alertKind(ev);
    if (!subj) return kind || '—';
    if (!kind) return subj;
    if (subj === kind) return subj;
    if (subj.indexOf(kind) !== -1) return subj;
    return subj + ' · ' + kind;
  }

  function ackStateLabel(ev) {
    if (!ev) return '—';
    var d = dispositionOf(ev);
    if (d === 'handled') return '已处理';
    if (d === 'watching') return '长期关注';
    if (d === 'recovered') return '已恢复';
    if (isSnoozed(ev)) return '稍后提醒中';
    return ev.read ? '已读' : '未读';
  }

  function mapKnownEvents(id, fn) {
    var sid = String(id);
    function each(list) {
      if (!list || !list.length) return;
      list.forEach(function (ev) {
        if (ev && String(ev.id) === sid) fn(ev);
      });
    }
    each(state.attention);
    if (state.snapshot && state.snapshot.alerts) {
      each(state.snapshot.alerts.attention);
      each(state.snapshot.alerts.worth);
      each(state.snapshot.alerts.recent);
    }
    if (state.alerts) {
      each(state.alerts.events);
      each(state.alerts.attention);
      each(state.alerts.worth);
    }
    if (state.notifs && state.notifs.items) each(state.notifs.items);
  }

  function setAlertState(id, st, opts) {
    if (id == null || !st) return Promise.resolve(null);
    opts = opts || {};
    if (state.admin === false) {
      showFlash('只有管理员可以处置告警');
      return Promise.resolve(null);
    }
    var beforeDisp = 'pending';
    var beforeSeen = false;
    mapKnownEvents(id, function (ev) {
      if (!beforeSeen) { beforeDisp = dispositionOf(ev); beforeSeen = true; }
    });
    var body = { id: Number(id), state: st };
    if (st === 'snoozed') body.snooze_minutes = Number(opts.minutes) || 30;
    return api('api/alerts/state', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then(function (res) {
      var ack = (st === 'handled' || st === 'watching') ? st : null;
      var readNow = st === 'cleared' ? !!(res && res.read) : true;
      var prevDisp = null;
      var prevSeen = false;
      var disp = (res && res.disposition) ? res.disposition : null;
      mapKnownEvents(id, function (ev) {
        if (!prevSeen) { prevDisp = dispositionOf(ev); prevSeen = true; }
        if (ack) ev.ack_state = ack;
        else if (st === 'cleared') ev.ack_state = null;
        ev.disposition = disp || (st === 'handled' ? 'handled'
          : (st === 'watching' ? 'watching'
            : (st === 'snoozed' ? (prevDisp === 'watching' ? 'watching' : 'pending') : 'pending')));
        ev.snoozed_until = (res && res.snoozed_until) ? Number(res.snoozed_until)
          : (st === 'snoozed' ? Math.floor(Date.now() / 1000) + (body.snooze_minutes * 60) : null);
        ev.read = readNow;
        if (readNow) {
          if (!ev.read_at) ev.read_at = Math.floor(Date.now() / 1000);
        } else {
          ev.read_at = null;
        }
      });
      state.popupShown[String(id)] = true;
      if (res && res.unread_count != null) {
        state.unreadCount = Math.max(0, Number(res.unread_count) || 0);
        state.unreadAt = Date.now();
        if (state.snapshot && state.snapshot.alerts) state.snapshot.alerts.unread_count = state.unreadCount;
        if (state.alerts) state.alerts.unread_count = state.unreadCount;
        state.notifs.unread_count = state.unreadCount;
      }
      if (res && res.pending_count != null) {
        state.pendingCount = Math.max(0, Number(res.pending_count) || 0);
        if (state.snapshot && state.snapshot.alerts) state.snapshot.alerts.pending_count = state.pendingCount;
      }
      updateBellPending(state.pendingCount);
      updateBellUnread(state.unreadCount);
      updateAlertBlink();
      renderAlertRecords();
      if (state.currentPage === 'overview' && state.snapshot) nudgeSnapshot();
      if (state.notifOpen) renderNotifications();
      if (drawerOpen && lastDrawerData && lastDrawerData.kind === 'alert' &&
          lastDrawerData.event && String(lastDrawerData.event.id) === String(id)) {
        lastDrawerData.event.ack_state = ack;
        lastDrawerData.event.disposition = disp || lastDrawerData.event.disposition;
        lastDrawerData.event.snoozed_until = (res && res.snoozed_until) || null;
        lastDrawerData.event.read = readNow;
        if (!readNow) lastDrawerData.event.read_at = null;
        renderDrawer(lastDrawerData);
      }
      var flashMsg = '';
      if (st === 'handled') flashMsg = '已标记为已处理，该告警不再提醒';
      else if (st === 'watching') flashMsg = '已设为长期关注，保留在待办中';
      else if (st === 'snoozed') {
        var opt = null;
        for (var i = 0; i < SNOOZE_OPTIONS.length; i++) {
          if (SNOOZE_OPTIONS[i].minutes === body.snooze_minutes) opt = SNOOZE_OPTIONS[i];
        }
        flashMsg = (opt ? opt.label : '稍后') + '再提醒这条告警';
      } else if (st === 'cleared') {
        flashMsg = prevDisp === 'watching' ? '已取消长期关注' : '已恢复提醒';
      }
      // 5 秒撤销条：只对改变处置 / 稍后提醒状态的动作提供撤销
      var undoTo = null;
      var undoMsg = '';
      if (st === 'handled' && beforeDisp !== 'handled') {
        undoTo = beforeDisp === 'watching' ? 'watching' : 'cleared';
        undoMsg = '已标记为处理';
      } else if (st === 'watching' && beforeDisp !== 'watching') {
        undoTo = beforeDisp === 'handled' ? 'handled' : 'cleared';
        undoMsg = '已设为长期关注';
      } else if (st === 'snoozed') {
        undoTo = beforeDisp === 'watching' ? 'watching' : (beforeDisp === 'handled' ? 'handled' : 'cleared');
        undoMsg = '已设置稍后提醒';
      } else if (st === 'cleared' && (beforeDisp === 'watching' || beforeDisp === 'handled')) {
        undoTo = beforeDisp;
        undoMsg = beforeDisp === 'watching' ? '已取消长期关注' : '已恢复提醒';
      }
      if (opts.fromUndo) {
        showFlash('已撤销');
      } else if (undoTo && byId('undoBar')) {
        showUndo(undoMsg, function () {
          setAlertState(id, undoTo, { fromUndo: true, minutes: opts.minutes });
        });
      } else if (flashMsg) {
        showFlash(flashMsg);
      }
      return res;
    }).catch(function (err) {
      if (err && err.status === 403) {
        state.admin = false;
        renderSettingsState();
      }
      showFlash((err && err.message) || '操作失败');
      return null;
    });
  }

  function criticalBlinkActive() {
    // 只有「待处理」且未被稍后提醒的故障 / 严重级持续告警才脉冲：
    // 已处理、长期关注、稍后提醒都不再提醒
    var lists = [];
    if (state.snapshot && state.snapshot.alerts) lists.push(state.snapshot.alerts.attention || []);
    if (state.alerts) lists.push(state.alerts.attention || []);
    var now = (state.snapshot && state.snapshot.ts) || Math.floor(Date.now() / 1000);
    for (var i = 0; i < lists.length; i++) {
      var list = lists[i];
      for (var j = 0; j < list.length; j++) {
        var ev = list[j];
        if (!ev) continue;
        if (!isTopSeverity(ev.severity)) continue;
        if (ev.status !== 'ongoing') continue;
        if (dispositionOf(ev) !== 'pending') continue;
        if (isSnoozed(ev, now)) continue;
        return true;
      }
    }
    return false;
  }

  function updateAlertBlink() {
    var on = criticalBlinkActive();
    var bellOn = (state.pendingCount || 0) > 0;
    // 循环脉冲预算：一屏只保留一处脉冲——铃铛在闪时，告警页签不再同时闪
    var tabOn = on && !bellOn && state.currentPage !== 'alerts';
    $$('.nav .seg[data-page="alerts"], .mtab[data-page="alerts"]').forEach(function (el) {
      setClassIf(el, 'is-blinking', tabOn);
    });
    var bell = byId('bellBtn');
    if (bell) setClassIf(bell, 'is-blinking', bellOn);
  }

  // 恢复回音：条件消失的事件给一句正反馈，并自动关掉对应的紧急弹框
  function handleRecovered(alerts) {
    var list = (alerts && alerts.recently_recovered) || [];
    if (!state.recoveredInit) {
      // 首次拿到快照时静默登记，避免把历史事件当成“刚刚恢复”
      state.recoveredInit = true;
      for (var i = 0; i < list.length; i++) state.recoveredSeen[String(list[i].id)] = true;
      return;
    }
    for (var j = 0; j < list.length; j++) {
      var ev = list[j];
      if (!ev) continue;
      var key = String(ev.id);
      if (state.recoveredSeen[key]) continue;
      state.recoveredSeen[key] = true;
      if (state.alertModalOpen && state.alertModalEvent &&
          String(state.alertModalEvent.id) === key) {
        closeAlertModal();
      }
      showFlash('「' + (ev.title || ruleNameById(ev.rule) || '告警') + '」已恢复 · 持续 ' +
        fmtDurationShort(ev.duration_seconds));
    }
  }

  // 告警的主动作：去看出问题的东西
  function alertAction(ev) {
    var rule = ev && ev.rule;
    var sid = (ev && ev.subject_id) || '';
    if (rule === 'array_degraded') return { label: '查看阵列', page: 'storage', kind: 'array', target: sid };
    if (rule === 'disk_health') return { label: '查看硬盘', page: 'storage', kind: 'disk', target: sid };
    if (rule === 'disk_temp') return { label: '查看硬盘', page: 'storage', kind: 'disk', target: sid };
    if (rule === 'storage_cap') return { label: '查看存储空间', page: 'storage', kind: 'pool', target: sid };
    if (rule === 'temp_high') return { label: '查看温度', page: 'sensors' };
    if (rule === 'mem_low') return { label: '查看内存', page: 'memory' };
    if (rule === 'cpu_high') return { label: '查看 CPU', page: 'cpu' };
    if (rule === 'disk_write') return { label: '查看磁盘', page: 'storage' };
    if (rule === 'net_io') return { label: '查看网络', page: 'network' };
    return { label: '查看详情', page: 'alerts' };
  }

  // 阵列可能独立成卡，也可能内嵌在某个存储空间卡里：两种都定位到并高亮
  function focusStorageArray(name) {
    var cards = $$('#storagePools .poolcard');
    var target = null;
    cards.forEach(function (c) {
      if (c.dataset.poolId === String(name)) target = c;
    });
    if (!target) {
      $$('#storagePools .pool-array .pa-name').forEach(function (n) {
        if (!target && n.textContent && n.textContent.trim() === String(name) && n.closest) {
          target = n.closest('.poolcard');
        }
      });
    }
    if (!target) {
      showFlash('没有在存储页找到「' + name + '」，可到存储页查看阵列状态');
      return;
    }
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (target.scrollIntoView) {
      target.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
    }
    target.classList.add('is-flash');
    setTimeout(function () { target.classList.remove('is-flash'); }, 1400);
  }

  function goToAlertTarget(ev) {
    var act = alertAction(ev);
    if (act.page && PAGES.indexOf(act.page) !== -1 && act.page !== state.currentPage) {
      showPage(act.page);
    }
    if (act.kind === 'disk' && act.target) {
      openDrawer('disk', act.target);
      return;
    }
    if (act.kind === 'array' && act.target) {
      focusStorageArray(act.target);
      return;
    }
    if (act.kind === 'pool' && act.target) {
      jumpToPool(act.target);
    }
  }

  function openAlertModal(ev) {
    if (!ev) return;
    alertModalEl = alertModalEl || byId('alertModal');
    if (!alertModalEl) return;
    state.alertModalOpen = true;
    state.alertModalEvent = ev;
    rememberFocus('alertModal');
    var v = ruleVisual(ev.rule);
    var chip = byId('alertModalChip');
    if (chip) {
      chip.className = 'chip ' + v.cls;
      var use = chip.querySelector('use');
      if (use) use.setAttribute('href', '#' + v.icon);
    }
    setText('alertModalTitle', ev.title || ruleNameById(ev.rule) || '紧急告警');
    var now = (state.snapshot && state.snapshot.ts) || Math.floor(Date.now() / 1000);
    var metaBits = [];
    var objText = alertObjectText(ev);
    if (objText && objText !== '—') metaBits.push(objText);
    metaBits.push('持续 ' + fmtDurationShort(ev.duration_seconds));
    if (isSnoozed(ev, now)) metaBits.push('稍后提醒中');
    metaBits.push('开始于 ' + timeAgo(ev.started_at, now));
    setText('alertModalMeta', metaBits.filter(Boolean).join(' · '));
    setText('alertModalDesc', ev.detail || ((ev.title || ruleNameById(ev.rule)) + '达到规则阈值，目前仍在持续。'));
    var rows = [
      ['当前峰值', fmtRuleVal(ev.peak, ev.unit)],
      ['规则阈值', fmtRuleVal(ev.threshold, ev.unit)],
      ['规则', ruleNameById(ev.rule)],
      ['处置状态', DISPOSITION_LABELS[dispositionOf(ev)] || '待处理']
    ];
    setHTML('alertModalRows', rows.map(function (r) {
      return '<div class="am-row"><span>' + esc(r[0]) + '</span><b>' + esc(r[1]) + '</b></div>';
    }).join(''));
    var goBtn = byId('alertModalGo');
    if (goBtn) {
      var act = alertAction(ev);
      goBtn.hidden = false;
      goBtn.textContent = act.label + ' →';
      goBtn.setAttribute('data-alert-go', '1');
    }
    alertModalEl.hidden = false;
    requestAnimationFrame(function () { alertModalEl.classList.add('on'); });
    focusInto(alertModalEl);
  }

  function closeAlertModal() {
    if (!state.alertModalOpen || !alertModalEl) return;
    state.alertModalOpen = false;
    state.alertModalEvent = null;
    alertModalEl.classList.remove('on');
    setTimeout(function () { if (!state.alertModalOpen && alertModalEl) alertModalEl.hidden = true; }, 280);
    restoreFocus('alertModal');
  }

  function maybeShowAlertModal(alerts) {
    if (state.alertModalOpen || state.tourOpen || state.dialogOpen) return;
    if (state.firstRunOpen || state.shareOpen || state.moreOpen || state.conclOpen) return;
    if (!state.onboardingSeen) return;
    // D4：非管理员不能处置告警，不自动弹紧急框（铃铛、首屏与告警页仍可见）
    if (state.admin === false) return;
    var list = (alerts && alerts.attention) || state.attention || [];
    var now = (state.snapshot && state.snapshot.ts) || Math.floor(Date.now() / 1000);
    for (var i = 0; i < list.length; i++) {
      var ev = list[i];
      if (!ev) continue;
      if (!isTopSeverity(ev.severity) || ev.status !== 'ongoing') continue;
      // 只有「待处理」且没有稍后提醒的告警才打断
      if (dispositionOf(ev) !== 'pending') continue;
      if (isSnoozed(ev, now)) continue;
      if (state.popupShown[String(ev.id)]) continue;
      state.popupShown[String(ev.id)] = true;
      openAlertModal(ev);
      return;
    }
  }

  // ---------- 通知中心 ----------

  // 铃铛角标沿用旧版口径：有「需要处理 N」时显示红色计数胶囊（随铃铛脉冲），
  // 仅未读时只显示红色圆点（不计数、不脉冲）
  function syncBellBadge() {
    var pending = Math.max(0, Number(state.pendingCount) || 0);
    var unread = Math.max(0, Number(state.unreadCount) || 0);
    var hasPending = pending > 0;
    var hasUnread = unread > 0;
    var show = hasPending || hasUnread;
    var dot = byId('bellDot');
    if (dot) {
      if (dot.hidden !== !show) dot.hidden = !show;
      setTextEl(dot, hasPending ? (pending > 99 ? '99+' : String(pending)) : '');
      if (dot.classList.contains('is-count') !== hasPending) dot.classList.toggle('is-count', hasPending);
      setAttrIf(dot, 'data-mode', hasPending ? 'pending' : (hasUnread ? 'unread' : ''));
    }
    var bell = byId('bellBtn');
    if (bell) {
      var tip;
      if (pending > 0 && unread > 0) tip = '需要处理 · ' + pending + ' 条 · ' + unread + ' 条未读';
      else if (pending > 0) tip = '需要处理 · ' + pending + ' 条';
      else if (unread > 0) tip = unread + ' 条未读';
      else tip = '没有需要处理的告警';
      setAttrIf(bell, 'data-tip', tip);
      var aria = '查看通知';
      if (pending > 0 && unread > 0) aria = '查看通知，' + pending + ' 条待处理，' + unread + ' 条未读';
      else if (pending > 0) aria = '查看通知，' + pending + ' 条待处理';
      else if (unread > 0) aria = '查看通知，' + unread + ' 条未读';
      setAttrIf(bell, 'aria-label', aria);
    }
  }

  // 铃铛口径 = 需要处理 N（持续中 + 未处置 + 未稍后提醒）；通知中心内部仍是未读数
  function updateBellPending(n) {
    n = Math.max(0, Number(n) || 0);
    state.pendingCount = n;
    var pend = byId('notifPending');
    if (pend) {
      setTextEl(pend, n > 0 ? ('待处理 ' + n) : '');
      setClassIf(pend, 'is-unread', n > 0);
    }
    syncBellBadge();
    updateAlertBlink();
  }

  function updateBellUnread(n) {
    n = Math.max(0, Number(n) || 0);
    state.unreadCount = n;
    var un = byId('notifUnread');
    if (un) {
      setTextEl(un, n > 0 ? (n + ' 条未读') : '全部已读');
      setClassIf(un, 'is-unread', n > 0);
    }
    var readAll = byId('notifReadAll');
    if (readAll && readAll.disabled !== (n <= 0)) readAll.disabled = n <= 0;
    syncBellBadge();
  }

  function notifNow() {
    var snap = state.snapshot;
    return (snap && snap.ts) ? snap.ts : Math.floor(Date.now() / 1000);
  }

  function renderNotifications() {
    var list = byId('notifList');
    if (!list) return;
    var items = state.notifs.items || [];
    updateBellUnread(state.unreadCount);
    var moreBtn = byId('notifMore');
    if (moreBtn) {
      var moreErr = !!state.notifError && items.length > 0 && !state.notifLoading;
      moreBtn.hidden = !state.notifs.has_more && !moreErr;
      moreBtn.disabled = !!state.notifLoading;
      var remain = Math.max(0, (state.notifs.total || 0) - items.length);
      moreBtn.textContent = state.notifLoading ? '正在读取…'
        : (moreErr ? '加载失败，点击重试' : ('加载更多' + (remain > 0 ? '（还有 ' + remain + ' 条）' : '')));
    }
    if (!items.length) {
      if (state.notifError && !state.notifLoading) {
        replaceHTML(list, '<div class="notif-empty">通知读取失败：' + esc(state.notifError) +
          '<br><button type="button" class="link" data-notif-retry>重试</button></div>');
      } else {
        replaceHTML(list, '<div class="notif-empty">' + (state.notifLoading
          ? '正在读取通知…'
          : '暂无通知。告警触发后会出现在这里，可查看详情并标记已读。') + '</div>');
      }
      return;
    }
    var now = notifNow();
    var errBar = (state.notifError && !state.notifLoading)
      ? '<div class="notif-err" role="status">通知更新失败：' + esc(state.notifError) +
        ' <button type="button" class="link" data-notif-retry>重试</button></div>'
      : '';
    replaceHTML(list, errBar + items.map(function (ev) {
      var v = ruleVisual(ev.rule);
      var unread = !ev.read;
      var ongoing = ev.status === 'ongoing';
      var bits = [timeAgo(ev.started_at, now)];
      if (ongoing) bits.push('持续中');
      if (ev.peak != null) bits.push('峰值 ' + fmtRuleVal(ev.peak, ev.unit));
      var metaHtml = bits.map(function (b) { return '<span>' + esc(b) + '</span>'; }).join('<span>·</span>');
      return '<div class="notif-item' + (unread ? ' is-unread' : '') + '" data-notif-id="' + esc(ev.id) + '">' +
        '<button type="button" class="notif-open" data-entity="' + esc(ent('alert', ev.id)) + '"' +
        ' aria-label="' + esc('查看告警详情：' + (ev.title || ruleNameById(ev.rule)) + '，' + (unread ? '未读' : '已读')) + '">' +
        '<span class="n-dot" aria-hidden="true"></span>' +
        '<span class="chip ' + v.cls + '"><svg class="ic" aria-hidden="true"><use href="#' + v.icon + '"/></svg></span>' +
        '<span class="ni-main">' +
          '<span class="ni-top">' + sevDot(ev.severity) +
          '<span class="ni-title">' + esc(ev.title || ruleNameById(ev.rule)) + '</span>' +
            '<span class="tag">' + esc(alertKindLabel(ev)) + '</span>' +
            ackBadgeHtml(ev) + '</span>' +
          (ev.detail ? '<span class="ni-desc">' + esc(ev.detail) + '</span>' : '') +
          '<span class="ni-meta">' + metaHtml + '</span>' +
        '</span>' +
        '</button>' +
        (unread ? '<button type="button" class="ni-read" data-notif-read="' + esc(ev.id) + '" title="标为已读">标为已读</button>' : '') +
      '</div>';
    }).join(''));
  }

  function loadNotifications(reset) {
    if (state.notifLoading) return;
    state.notifLoading = true;
    state.notifError = '';
    var token = ++notifToken;
    var keep = state.notifs.items || [];
    var offset = reset ? 0 : keep.length;
    renderNotifications();
    api('api/notifications?limit=50&offset=' + offset).then(function (data) {
      if (token !== notifToken) return;
      state.notifLoading = false;
      var items = (data.items || []).slice();
      if (!reset) {
        var merged = keep.slice();
        var seen = {};
        merged.forEach(function (it) { seen[it.id] = true; });
        items.forEach(function (it) { if (!seen[it.id]) { seen[it.id] = true; merged.push(it); } });
        items = merged;
      }
      state.notifs = {
        items: items,
        total: data.total != null ? data.total : items.length,
        unread_count: data.unread_count != null ? Number(data.unread_count) : state.unreadCount,
        has_more: !!data.has_more
      };
      state.unreadCount = Number(state.notifs.unread_count) || 0;
      state.unreadAt = Date.now();
      renderNotifications();
    }).catch(function (err) {
      if (token !== notifToken) return;
      state.notifLoading = false;
      state.notifError = (err && err.message) || '请求失败';
      renderNotifications();
    });
  }

  function markNotificationsRead(ids, all) {
    if (!all) {
      if (!ids || !ids.length) return Promise.resolve(null);
    }
    var body = all ? { all: true } : { ids: ids };
    return api('api/notifications/read', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then(function (res) {
      var unread = (res && res.unread_count != null) ? Number(res.unread_count) : state.unreadCount;
      state.unreadCount = Math.max(0, unread);
      state.unreadAt = Date.now();
      var idMap = {};
      if (!all) (ids || []).forEach(function (id) { idMap[String(id)] = true; });
      var stamp = Math.floor(Date.now() / 1000);
      (state.notifs.items || []).forEach(function (it) {
        if (all || idMap[String(it.id)]) { it.read = true; it.read_at = it.read_at || stamp; }
      });
      state.notifs.unread_count = state.unreadCount;
      if (state.alerts) {
        state.alerts.unread_count = state.unreadCount;
        if (state.alerts.events) {
          state.alerts.events.forEach(function (ev) {
            if (all || idMap[String(ev.id)]) { ev.read = true; ev.read_at = ev.read_at || stamp; }
          });
        }
      }
      if (state.snapshot && state.snapshot.alerts) state.snapshot.alerts.unread_count = state.unreadCount;
      var readId = null;
      if (!all && document.activeElement && document.activeElement.getAttribute) {
        readId = document.activeElement.getAttribute('data-notif-read');
      }
      if (state.notifOpen) {
        renderNotifications();
        var openBtn = readId ? $('.notif-item[data-notif-id="' + readId + '"] .notif-open') : null;
        if (openBtn && openBtn.focus) openBtn.focus();
      } else updateBellUnread(state.unreadCount);
      return res;
    }).catch(function (err) {
      if (err && err.status === 403) {
        state.admin = false;
        renderSettingsState();
      }
      showFlash((err && err.message) || '操作失败');
      return null;
    });
  }

  // 通知面板跟着顶栏走：上缘贴顶栏底部，右缘与顶栏右缘对齐。
  // 抽屉打开会挤窄主列（顶栏随之收窄、必要时折两行），只按视口右上角定位会盖住抽屉/压住导航。
  function placeNotifPanel() {
    if (!notifEl) return;
    var panel = $('.notif', notifEl);
    if (!panel) return;
    var mobile = window.innerWidth <= 760;
    var bar = $('.topbar');
    var r = (bar && bar.getBoundingClientRect) ? bar.getBoundingClientRect() : null;
    // 无论桌面还是移动端都按顶栏实际底部定位：触屏工具按钮变大、顶栏折两行时也不会被盖住
    var top = r ? Math.max(8, Math.round(r.bottom + 8)) : (mobile ? 64 : 66);
    panel.style.top = top + 'px';
    if (mobile) {
      // 移动端保持左右留白的整宽布局，只接管纵向位置与最大高度
      panel.style.right = '';
      panel.style.left = '';
      panel.style.maxHeight = 'calc(100vh - ' + (top + 16) + 'px)';
    } else {
      var right = r ? Math.max(12, Math.round(window.innerWidth - r.right)) : 24;
      panel.style.right = right + 'px';
      panel.style.left = 'auto';
      panel.style.maxHeight = 'min(72vh, 620px, calc(100vh - ' + (top + 16) + 'px))';
    }
  }

  function openNotifPanel() {
    if (!notifEl) return;
    rememberFocus('notif');
    state.notifOpen = true;
    notifEl.hidden = false;
    placeNotifPanel();
    renderNotifications();
    requestAnimationFrame(function () {
      notifEl.classList.add('on');
      var panel = $('.notif', notifEl);
      if (panel && panel.focus) { try { panel.focus({ preventScroll: true }); } catch (e) {} }
    });
    var bell = byId('bellBtn');
    if (bell && bell.setAttribute) bell.setAttribute('aria-expanded', 'true');
    loadNotifications(true);
  }

  function closeNotifPanel() {
    if (!notifEl || !state.notifOpen) return;
    state.notifOpen = false;
    notifEl.classList.remove('on');
    var bell = byId('bellBtn');
    if (bell && bell.setAttribute) bell.setAttribute('aria-expanded', 'false');
    setTimeout(function () { if (!state.notifOpen && notifEl) notifEl.hidden = true; }, 300);
    restoreFocus('notif');
  }

  // ---------- 一键体检（0.4.0） ----------

  function healthLevelClass(level) {
    return level === 'action' ? 'action' : (level === 'notice' ? 'notice' : 'ok');
  }

  function loadHealthCheck() {
    state.healthLoading = true;
    state.healthError = '';
    var token = ++healthToken;
    if (state.healthOpen) renderHealth();
    api('api/healthcheck', { timeout: 20000 }).then(function (res) {
      if (token !== healthToken) return;
      state.healthLoading = false;
      state.health = res;
      state.healthAt = Date.now();
      state.healthError = '';
      if (state.healthOpen) renderHealth();
      if (res && res.loading && state.healthOpen) {
        setTimeout(function () {
          if (token === healthToken && state.healthOpen) loadHealthCheck();
        }, 1500);
      }
    }).catch(function (err) {
      if (token !== healthToken) return;
      state.healthLoading = false;
      state.healthError = (err && err.message) || '请求失败';
      if (state.healthOpen) renderHealth();
    });
  }

  // ---------- 概览：「系统结论」弹框与首屏答案层（首屏结论收进弹框，首页优先展示图表） ----------

  // ---------- 首屏答案层（服务端 judgment 单一真源，前端只渲染） ----------

  function answerDescBits(it) {
    var bits = [];
    if (it.detail) bits.push(it.detail);
    if (it.peak != null && it.threshold != null) {
      bits.push('峰值 ' + fmtRuleVal(it.peak, it.unit) + ' / 阈值 ' + fmtRuleVal(it.threshold, it.unit));
    } else if (it.peak != null) {
      bits.push('峰值 ' + fmtRuleVal(it.peak, it.unit));
    }
    if (it.duration_seconds) bits.push('持续 ' + fmtDurationShort(it.duration_seconds));
    if (it.disposition === 'watching') bits.push('长期关注');
    if (it.snoozed || it.disposition === 'snoozed') bits.push('稍后提醒中');
    return bits;
  }
  function answerItemTitle(it) {
    var name = it.rule_name || it.title || '告警';
    return name + (it.subject ? ' · ' + it.subject : '');
  }
  function answerItemHtml(it, isWatch) {
    var soul = '';
    if (it.source === 'service' && it.id) soul = ' data-answer-svc="' + esc(it.id) + '"';
    else if (it.id != null) soul = ' data-entity="' + esc(ent('alert', it.id)) + '"';
    var bits = answerDescBits(it);
    var act = '';
    if (it.source === 'service' && it.id) {
      var locked = state.admin === false;
      act = '<button type="button" class="ans-item-act ans-item-ign" data-service-ignore="' + esc(String(it.id)) + '"' +
        (locked ? ' disabled title="仅管理员可以忽略失败服务"'
          : ' title="不再在系统结论与值得关注中显示（可在设置 → 通用中恢复）"') +
        ' aria-label="忽略系统服务异常：' + esc(answerItemTitle(it)) + '">忽略</button>';
    } else if (!isWatch) {
      var page = it.page || 'alerts';
      var tab = it.source === 'service' ? ' data-answer-tab="services"' : '';
      act = '<button type="button" class="ans-item-act" data-answer-go="' + esc(page) + '"' + tab +
        ' aria-label="' + esc((it.action_label || '查看') + '：' + answerItemTitle(it)) + '">' +
        esc(it.action_label || '查看') + ' →</button>';
    }
    return '<div class="ans-item' + (isWatch ? ' is-watch' : '') + '" role="button" tabindex="0"' + soul + '>' +
      sevDot(it.severity) +
      '<span class="ans-item-main"><span class="ans-item-title">' + esc(answerItemTitle(it)) + '</span>' +
      (bits.length ? '<span class="ans-item-desc">' + esc(bits.join(' · ')) + '</span>' : '') +
      '</span>' + act + '</div>';
  }
  function answerReasonRow(it) {
    var fact = [];
    if (it.detail) fact.push(esc(it.detail));
    if (it.peak != null && it.threshold != null) {
      fact.push('峰值 ' + esc(fmtRuleVal(it.peak, it.unit)) + ' / 阈值 ' + esc(fmtRuleVal(it.threshold, it.unit)));
    }
    if (it.duration_seconds) fact.push('持续 ' + esc(fmtDurationShort(it.duration_seconds)));
    if (it.disposition === 'snoozed') fact.push('稍后提醒中');
    if (it.record_only) fact.push('仅记录');
    return '<div class="ans-reason">' + sevDot(it.severity) +
      '<b>' + esc(it.rule_name || '告警') + '</b>' +
      (it.subject ? '<span class="ar-sep">·</span><span>' + esc(it.subject) + '</span>' : '') +
      (fact.length ? '<span class="ar-fact">' + fact.join(' · ') + '</span>' : '') + '</div>';
  }
  function answerRecentRow(ev, now) {
    var type = ev.type || '';
    var title = ev.title || ev.type_label || '变化';
    var time = ev.created_at ? timeAgo(ev.created_at, now) : '';
    var cls = 'ans-recent-row';
    var inner = '<span class="ar-type">' + esc(ev.type_label || '变化') + '</span>' +
      '<span class="ar-title">' + esc(title) + '</span>' +
      '<span class="ar-time">' + esc(time) + '</span>';
    if (type.indexOf('alert_') === 0 && ev.source_id != null && ev.source_id !== '') {
      return '<button type="button" class="' + cls + '" data-entity="' + esc(ent('alert', ev.source_id)) + '">' + inner + '</button>';
    }
    if (type.indexOf('array_') === 0) {
      return '<button type="button" class="' + cls + '" data-answer-go="storage" data-answer-anchor="storagePools">' + inner + '</button>';
    }
    return '<div class="' + cls + '">' + inner + '</div>';
  }

  function updateStatusButton(j) {
    var btn = byId('ovStatBtn');
    if (!btn) return;
    var lvl = (j && j.level) || '';
    if (btn.dataset.level !== lvl) btn.dataset.level = lvl;
    var label = (j && j.label) || '';
    var txt = byId('ovStatTxt');
    var labelTxt = label || '系统结论';
    if (txt && txt.textContent !== labelTxt) { if (txt) txt.textContent = label || '系统结论'; }
    var tip = label ? ('系统结论：' + label) : '系统结论';
    if (btn.title !== tip) btn.title = tip;
    setAttrIf(btn, 'aria-label', tip + '（打开查看依据与一键体检）');
  }

  function answerMetaHtml(now, j) {
    var metaBits = [];
    metaBits.push(state.ovLastView
      ? ('上次查看 ' + timeAgo(state.ovLastView / 1000, now))
      : '首次查看');
    var mon = Number(j.monitored_seconds) || 0;
    if (j.first_sample_ts) {
      metaBits.push('已监测 ' + fmtUptimeLong(mon));
      if (mon < 86400) {
        metaBits.push('历史仍在积累（还需约 ' + fmtUptimeLong(Math.max(0, 86400 - mon)) + '）');
      }
    }
    if (j.uptime != null) metaBits.push('本次开机 ' + fmtUptimeLong(j.uptime));
    return metaBits.map(function (t) { return '<span>' + esc(t) + '</span>'; }).join('');
  }

  // 答案层盲区胶囊（只列相关项）
  function renderAnswerBlind(j, blindEl) {
    if (!blindEl) return;
    var spots = j.blind_spots || [];
    if (spots.length) {
      var blindHtml = '<b>暂无法读取</b>' + spots.map(function (b) {
        return '<span class="ab-item" title="' + esc(b.reason || '') + '">' + esc(b.label || b.key) + '</span>';
      }).join('');
      if (blindEl._ansBlind !== blindHtml) {
        blindEl.innerHTML = blindHtml;
        blindEl._ansBlind = blindHtml;
      }
      setHidden(blindEl, false);
    } else {
      setHidden(blindEl, true);
    }
  }

  // 答案层「需要你做什么 / 留意」列表：列表最多 3 / 5 条，标题与「另有 N 项」按真实总数
  function renderAnswerLists(j, todo, todoWrap, todoEl, watchWrap, watchEl) {
    var todoTotal = Number(j.pending_count);
    if (!(todoTotal >= 0) || todoTotal < todo.length) todoTotal = todo.length;
    var todoCountEl = byId('answerTodoCount');
    if (todoCountEl) setTextEl(todoCountEl, todoTotal ? todoTotal + ' 项' : '');
    if (todoWrap && todoEl) {
      var todoMore = Math.max(0, todoTotal - Math.min(todo.length, 3));
      if (todo.length || todoTotal) {
        var todoHtml = todo.slice(0, 3).map(function (it) { return answerItemHtml(it, false); }).join('');
        if (todoMore > 0) {
          todoHtml += '<button type="button" class="ans-more-link" data-answer-go="alerts">另有 ' +
            todoMore + ' 项，查看全部告警</button>';
        }
        if (todoEl._ansHtml !== todoHtml) {
          todoEl.innerHTML = todoHtml;
          todoEl._ansHtml = todoHtml;
        }
        setHidden(todoWrap, false);
      } else {
        setHidden(todoWrap, true);
      }
    }
    var seenKey = {};
    todo.forEach(function (it) { if (it && it.key) seenKey[it.key] = true; });
    var watchAll = (j.watch || []).filter(function (it) {
      return it && !seenKey[it.key];
    });
    var watch = watchAll.slice(0, 5);
    var watchTotal = Number(j.watch_count);
    if (!(watchTotal >= 0) || watchTotal < watch.length) watchTotal = watch.length;
    var watchCountEl = byId('answerWatchCount');
    if (watchCountEl) setTextEl(watchCountEl, watchTotal ? watchTotal + ' 项' : '');
    if (watchWrap && watchEl) {
      var watchMore = Math.max(0, watchTotal - watch.length);
      if (watch.length || watchMore > 0) {
        var watchHtml = watch.map(function (it) { return answerItemHtml(it, true); }).join('');
        if (watchMore > 0) {
          watchHtml += '<button type="button" class="ans-more-link" data-answer-go="alerts">另有 ' +
            watchMore + ' 项，查看全部告警</button>';
        }
        if (watchEl._ansHtml !== watchHtml) {
          watchEl.innerHTML = watchHtml;
          watchEl._ansHtml = watchHtml;
        }
        setHidden(watchWrap, false);
      } else {
        setHidden(watchWrap, true);
      }
    }
  }

  function renderAnswer(ctx) {
    var panel = byId('answerPanel');
    if (!panel) return;
    var j = ctx.judgment;
    var labelEl = byId('answerLabel');
    var stmtEl = byId('answerStmt');
    var metaEl = byId('answerMeta');
    var reasonsEl = byId('answerReasons');
    var blindEl = byId('answerBlind');
    var todoWrap = byId('answerTodoWrap');
    var todoEl = byId('answerTodo');
    var watchWrap = byId('answerWatchWrap');
    var watchEl = byId('answerWatch');
    var recentWrap = byId('answerRecentWrap');
    var recentEl = byId('answerRecent');
    var footEl = byId('answerFoot');
    var reasonsBtn = byId('answerReasonsBtn');
    if (!j) {
      if (panel.dataset.level !== '') panel.dataset.level = '';
      if (labelEl) setTextEl(labelEl, '正在读取本机数据…');
      if (stmtEl) setTextEl(stmtEl, '—');
      if (metaEl) setTextEl(metaEl, '');
      if (reasonsBtn) setHidden(reasonsBtn, true);
      if (blindEl) setHidden(blindEl, true);
      if (todoWrap) setHidden(todoWrap, true);
      if (watchWrap) setHidden(watchWrap, true);
      if (recentWrap) setHidden(recentWrap, true);
      if (footEl) setHidden(footEl, true);
      updateStatusButton(null);
      return;
    }
    var now = ctx.snap.ts || Math.floor(Date.now() / 1000);
    var level = j.level || 'ok';
    var prevLevel = panel.dataset.level || '';
    if (prevLevel !== level) panel.dataset.level = level;
    // 仅级别变化时让读屏播报：同一级别内的计数刷新不打断用户
    if (labelEl) {
      if (prevLevel && prevLevel !== level) {
        labelEl.setAttribute('aria-live', 'polite');
        setTimeout(function () {
          if (labelEl && panel.dataset.level === level) labelEl.setAttribute('aria-live', 'off');
        }, 1200);
      } else if (prevLevel === level && labelEl.getAttribute('aria-live') !== 'off') {
        labelEl.setAttribute('aria-live', 'off');
      }
      if (labelEl.textContent !== String(j.label || '—')) labelEl.textContent = String(j.label || '—');
    }
    if (stmtEl) {
      var stmt = j.statement || '—';
      if (stmtEl.textContent !== stmt) stmtEl.textContent = stmt;
    }
    // 时间锚点：上次查看 + 已监测 + 本次开机 + 首启 24h 历史积累
    if (metaEl) {
      var metaHtml = answerMetaHtml(now, j);
      if (metaEl._ansMeta !== metaHtml) {
        metaEl.innerHTML = metaHtml;
        metaEl._ansMeta = metaHtml;
      }
    }
    // 依据
    var reasons = j.reasons || [];
    if (reasonsBtn) {
      setHidden(reasonsBtn, !reasons.length);
      var exp = state.answerOpen && reasons.length ? 'true' : 'false';
      if (reasonsBtn.getAttribute('aria-expanded') !== exp) {
        reasonsBtn.setAttribute('aria-expanded', state.answerOpen && reasons.length ? 'true' : 'false');
      }
    }
    if (reasonsEl) {
      if (reasons.length && state.answerOpen) {
        var reasonHtml = reasons.map(answerReasonRow).join('') +
          '<div class="ans-reason-meta">来自 ' + esc(currentRules().length) + ' 条内置规则的实时判断；' +
          '“需要处理”与铃铛计数同源。状态级别只在正常 / 留意 / 需要处理之间变化时播报。</div>';
        if (reasonsEl._ansHtml !== reasonHtml) {
          reasonsEl.innerHTML = reasonHtml;
          reasonsEl._ansHtml = reasonHtml;
        }
        setHidden(reasonsEl, false);
      } else {
        setHidden(reasonsEl, true);
      }
    }
    // 盲区（只列相关项）
    renderAnswerBlind(j, blindEl);
    // 需要你做什么 / 留意（列表条数有上限，标题与提示按真实总数）
    var todo = j.todo || [];
    renderAnswerLists(j, todo, todoWrap, todoEl, watchWrap, watchEl);
    // 最近变化（≤5）
    var recent = j.recent_changes || [];
    if (recentWrap && recentEl) {
      var recentHtml = recent.length
        ? recent.slice(0, 5).map(function (ev) { return answerRecentRow(ev, now); }).join('')
        : '<div class="ans-empty">近期没有记录到变化（告警触发 / 升级 / 恢复、系统重启、阵列状态变化与容器事件会出现在这里）。</div>';
      if (recentEl._ansHtml !== recentHtml) {
        recentEl.innerHTML = recentHtml;
        recentEl._ansHtml = recentHtml;
      }
      setHidden(recentWrap, false);
    }
    // 底部「查看全部告警」入口（原「值得关注」面板的查看全部入口并入答案层）
    if (footEl) {
      var allTotal = Number((ctx.summary && ctx.summary.total) || 0);
      setText('answerAllTxt', '查看全部告警' + (allTotal > 0 ? '（' + allTotal + ' 条）' : ''));
      setHidden(footEl, false);
    }
    updateStatusButton(j);
  }


  function openConclModal() {
    conclEl = conclEl || byId('conclModal');
    if (!conclEl) return;
    if (state.dialogOpen) closeDialog();
    if (state.alertModalOpen) closeAlertModal();
    if (state.shareOpen) closeShare();
    if (state.healthOpen) closeHealthCheck();
    if (state.moreOpen) closeMoreSheet();
    if (settingsOpen) closeSettings(true);
    if (paletteOpen) closePalette();
    if (state.notifOpen) closeNotifPanel();
    if (state.firstRunOpen) closeFirstRun();
    if (drawerOpen) closeDrawer();
    if (state.snapshot) {
      var ctx = snapCtx(state.snapshot);
      if (ctx && ctx.judgment) renderAnswer(ctx);
    }
    state.conclOpen = true;
    rememberFocus('concl');
    conclEl.hidden = false;
    requestAnimationFrame(function () {
      if (state.conclOpen && conclEl) conclEl.classList.add('on');
      var closeBtn = byId('conclClose');
      if (closeBtn) {
        try { closeBtn.focus({ preventScroll: true }); }
        catch (e) { try { closeBtn.focus(); } catch (closeFocusErr) {} }
      }
    });
    var btn = byId('ovStatBtn');
    if (btn && btn.setAttribute) btn.setAttribute('aria-expanded', 'true');
  }

  function closeConclModal() {
    if (!state.conclOpen || !conclEl) return;
    state.conclOpen = false;
    conclEl.classList.remove('on');
    setTimeout(function () { if (!state.conclOpen && conclEl) conclEl.hidden = true; }, 280);
    var btn = byId('ovStatBtn');
    if (btn && btn.setAttribute) btn.setAttribute('aria-expanded', 'false');
    restoreFocus('concl');
  }

  function openHealthCheck() {
    healthEl = healthEl || byId('healthModal');
    if (!healthEl) return;
    if (state.dialogOpen) closeDialog();
    if (state.alertModalOpen) closeAlertModal();
    if (state.conclOpen) closeConclModal();
    if (state.shareOpen) closeShare();
    if (state.moreOpen) closeMoreSheet();
    if (settingsOpen) closeSettings(true);
    if (paletteOpen) closePalette();
    if (state.notifOpen) closeNotifPanel();
    if (state.firstRunOpen) closeFirstRun();
    if (drawerOpen) closeDrawer();
    state.healthOpen = true;
    rememberFocus('health');
    healthEl.hidden = false;
    requestAnimationFrame(function () {
      if (state.healthOpen && healthEl) healthEl.classList.add('on');
      renderHealth();
      var hcClose = byId('healthClose');
      if (hcClose) {
        try { hcClose.focus({ preventScroll: true }); }
        catch (e) { try { hcClose.focus(); } catch (healthFocusErr) {} }
      }
    });
    loadHealthCheck();
  }

  function closeHealthCheck() {
    if (!state.healthOpen || !healthEl) return;
    state.healthOpen = false;
    healthToken++;
    healthEl.classList.remove('on');
    setTimeout(function () { if (!state.healthOpen && healthEl) healthEl.hidden = true; }, 260);
    restoreFocus('health');
  }

  function healthItemHtml(it, isWatch) {
    var title = it.subject
      ? ((it.rule_name || it.title || '事项') + ' · ' + it.subject)
      : (it.rule_name || it.title || '事项');
    var bits = [];
    if (it.detail) bits.push(it.detail);
    if (it.duration_seconds) bits.push('持续 ' + fmtDurationShort(it.duration_seconds));
    var soul = '';
    if (it.source === 'service' && it.id) soul = ' data-entity="' + esc(ent('service', it.id)) + '"';
    else if (it.id != null) soul = ' data-entity="' + esc(ent('alert', it.id)) + '"';
    var clickable = !!soul;
    return '<div class="hm-item' + (isWatch ? ' is-watch' : '') + (clickable ? ' is-link' : '') + '"' +
      (clickable ? ' role="button" tabindex="0"' : '') + soul + '>' +
      sevDot(it.severity) + '<span class="hm-item-main"><b>' + esc(title) + '</b>' +
      (bits.length ? '<span>' + esc(bits.join(' · ')) + '</span>' : '') + '</span></div>';
  }

  function renderHealth() {
    var body = byId('healthBody');
    if (!body) return;
    var h = state.health;
    var loading = !h || !!h.loading;
    var meta = byId('healthMeta');
    if (meta) {
      if (loading) {
        meta.textContent = (state.healthLoading || (h && h.loading)) ? '正在体检…' : '—';
      } else {
        meta.textContent = fmtDateTime(h.generated_at) + (state.healthLoading ? ' · 更新中…' : '');
      }
    }
    var copyBtn = byId('healthCopySummary');
    if (copyBtn) copyBtn.disabled = !(h && !h.loading && h.share_text);
    var html = '';
    if (loading) {
      if (state.healthError) {
        html = '<div class="data-err"><span>体检失败：' + esc(state.healthError) + '</span>' +
          '<button type="button" class="sbtn" data-health-retry="1">重试</button></div>';
      } else {
        html = '<div class="gh-empty">正在体检本机状态…</div>';
      }
      if (body._html !== html) { body._html = html; body.innerHTML = html; }
      return;
    }
    if (state.healthError) {
      html += '<div class="data-err"><span>更新失败：' + esc(state.healthError) + '</span>' +
        '<button type="button" class="sbtn" data-health-retry="1">重试</button></div>';
    }
    var lvl = healthLevelClass(h.level);
    html += '<div class="hm-concl is-' + lvl + '"><span class="hm-dot"></span><div>' +
      '<b>' + esc(h.label || '—') + '</b><p>' + esc(h.statement || '') + '</p></div></div>';
    var m = h.metrics || {};
    var mItems = [
      ['CPU', fmtPct1(m.cpu_pct)],
      ['内存', fmtPct1(m.mem_pct)],
      ['存储', fmtPct1(m.storage_pct)],
      ['CPU 温度', fmtTemp(m.temp_cpu)],
      ['容器', m.containers_total != null ? (Number(m.containers_running || 0) + ' / ' + Number(m.containers_total)) : '—'],
      ['系统服务', m.services_count != null ? (Number(m.services_count) + (m.services_failed ? ' · ' + m.services_failed + ' 失败' : '')) : '—']
    ];
    html += '<div class="hm-metrics">' + mItems.map(function (it) {
      return '<div class="hm-metric"><em>' + esc(it[0]) + '</em><b>' + esc(it[1]) + '</b></div>';
    }).join('') + '</div>';
    html += '<div class="hm-cols">';
    var todo = h.todo || [];
    var todoTotal = h.pending_count != null ? Number(h.pending_count) || 0 : todo.length;
    if (todoTotal < todo.length) todoTotal = todo.length;
    var todoMore = Math.max(0, todoTotal - todo.length);
    html += '<div class="hm-col"><h3>需要处理 <span>' + todoTotal + '</span></h3>' +
      (todo.length ? todo.map(function (it) { return healthItemHtml(it, false); }).join('')
        : '<div class="hm-empty">暂时没有需要立刻处理的事项。</div>') +
      (todoMore > 0 ? '<button type="button" class="hm-more" data-health-go="alerts">另有 ' + todoMore +
        ' 项，查看全部告警</button>' : '') + '</div>';
    var watch = h.watch || [];
    var watchTotal = h.watch_count != null ? Number(h.watch_count) || 0 : watch.length;
    if (watchTotal < watch.length) watchTotal = watch.length;
    var watchMore = Math.max(0, watchTotal - watch.length);
    html += '<div class="hm-col"><h3>需留意 <span>' + watchTotal + '</span></h3>' +
      (watch.length ? watch.map(function (it) { return healthItemHtml(it, true); }).join('')
        : '<div class="hm-empty">没有需要持续留意的项目。</div>') +
      (watchMore > 0 ? '<button type="button" class="hm-more" data-health-go="alerts">另有 ' + watchMore +
        ' 项，查看全部告警</button>' : '') + '</div>';
    html += '</div>';
    var blind = h.blind_spots || [];
    if (blind.length) {
      html += '<div class="hm-blind"><b>暂无法读取</b>' + blind.map(function (b) {
        return '<span>' + esc(b.label || b.key || '') + '</span>';
      }).join('') + '</div>';
    }
    var acts = h.actions || [];
    if (acts.length) {
      html += '<div class="hm-acts">' + acts.map(function (a) {
        if (a.page) {
          return '<button type="button" class="dbtn" data-health-go="' + esc(a.page) + '">' + esc(a.label || '查看') +
            ' <svg class="ic" aria-hidden="true"><use href="#i-chev"/></svg></button>';
        }
        if (a.settings) {
          return '<button type="button" class="dbtn" data-health-settings="' + esc(a.settings) + '">' + esc(a.label || '查看') + '</button>';
        }
        return '';
      }).join('') + '</div>';
    }
    if (body._html !== html) { body._html = html; body.innerHTML = html; }
  }

  // ---------- 概览：事件回放与时段画像（0.5.0） ----------

  var BASELINE_METRICS = [
    { key: 'cpu', label: 'CPU', unit: 'pct', color: 'var(--cpu)' },
    { key: 'mem', label: '内存', unit: 'pct', color: 'var(--mem)' },
    { key: 'net', label: '流量', unit: 'bytes', color: 'var(--net)' },
    { key: 'disk', label: '磁盘', unit: 'bytes', color: 'var(--disk)' }
  ];

  var replayFailAt = 0;
  var profileFailAt = 0;

  function basHm(ts) {
    if (ts == null || isNaN(ts)) return '';
    var d = new Date(Number(ts) * 1000);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  // 回放区间的绝对日期表述：跨天时把两天都写出来，避免模糊的时间说法
  function basRangeText(start, end) {
    if (start == null || end == null) return '';
    var a = new Date(Number(start) * 1000);
    var b = new Date(Number(end) * 1000);
    var day = function (d) { return (d.getMonth() + 1) + '月' + d.getDate() + '日'; };
    var nowS = Math.floor(Date.now() / 1000);
    var tail = (Math.abs(nowS - Number(end)) < 120)
      ? '现在'
      : day(b) + ' ' + pad2(b.getHours()) + ':' + pad2(b.getMinutes());
    return day(a) + ' ' + pad2(a.getHours()) + ':' + pad2(a.getMinutes()) + ' – ' + tail;
  }

  function basMetricFmt(metric, value) {
    if (value == null || isNaN(value)) return '—';
    return metric.unit === 'pct' ? fmtPct1(value) : fmtBytes(value);
  }

  function baselineEventClass(type) {
    var t = String(type || '');
    if (t.indexOf('alert_') === 0) return 'is-alert';
    if (t.indexOf('array_') === 0) return 'is-disk';
    if (t.indexOf('docker_') === 0) return 'is-box';
    if (t === 'reboot') return 'is-sys';
    return 'is-gray';
  }

  function baselineStateTitle() {
    if (state.baselineTab === 'profile') {
      return '按小时和星期对比当前状态与日常规律';
    }
    var r = state.replay;
    var range = r ? basRangeText(r.start, r.end) : '';
    if (!range) return ((r && r.label) || '这段时间') + '：负载走势与系统事件';
    return range + '：负载走势与系统事件';
  }

  // 回看工具条（时间段 / 指标）常驻在 #baselineBody 之外，
  // 数据刷新与切换只在原内容上异步替换，不重建控件、不先清空成加载占位
  function syncBaselineControls() {
    var bar = byId('baselineBar');
    if (!bar) return;
    var isProfile = state.baselineTab === 'profile';
    var periods = byId('baselinePeriods');
    var metrics = byId('baselineMetrics');
    setHidden(periods, isProfile);
    setHidden(metrics, !isProfile);
    if (periods) {
      var pOn = null;
      $$('[data-replay-period]', periods).forEach(function (b) {
        var on = b.dataset.replayPeriod === (state.replayPeriod || '24h');
        if (on) pOn = b;
        if (b.classList.contains('on') !== on) b.classList.toggle('on', on);
        var pressed = on ? 'true' : 'false';
        if (b.getAttribute('aria-pressed') !== pressed) b.setAttribute('aria-pressed', pressed);
      });
      if (baselinePeriodLens && pOn) baselinePeriodLens.set(pOn, false);
    }
    if (metrics) {
      var mOn = null;
      var metricKey = state.baselineMetric || 'cpu';
      $$('[data-baseline-metric]', metrics).forEach(function (b) {
        var on = b.dataset.baselineMetric === metricKey;
        if (on) mOn = b;
        if (b.classList.contains('on') !== on) b.classList.toggle('on', on);
        var pressed = on ? 'true' : 'false';
        if (b.getAttribute('aria-pressed') !== pressed) b.setAttribute('aria-pressed', pressed);
      });
      if (metrics.dataset.active !== metricKey) metrics.dataset.active = metricKey;
      if (baselineMetricLens && mOn) baselineMetricLens.set(mOn, false);
    }
    // 页签刚由隐藏切换为显示时按钮还没有几何，下一帧按实际宽度重放指示块
    if (periods || metrics) {
      requestAnimationFrame(function () {
        if (baselinePeriodLens) baselinePeriodLens.refresh();
        if (baselineMetricLens) baselineMetricLens.refresh();
      });
    }
    var loading = isProfile ? !!state.profileLoading : !!state.replayLoading;
    var err = (isProfile ? state.profileError : state.replayError) || '';
    var hasData = isProfile ? !!state.profile : !!state.replay;
    var status = byId('baselineStatus');
    var retry = byId('baselineRetry');
    var statusTxt = '';
    if (loading && hasData) statusTxt = '正在读取…';
    else if (err && hasData) statusTxt = '更新失败：' + err;
    if (status) {
      if (status.textContent !== statusTxt) status.textContent = statusTxt;
      setHidden(status, !statusTxt);
    }
    if (retry) setHidden(retry, !(err && hasData));
    var body = byId('baselineBody');
    if (body) body.classList.toggle('is-updating', !!(loading && hasData));
  }

  function ensureBaselineData(force) {
    if (state.currentPage !== 'overview') return;
    var now = Date.now();
    if (state.baselineTab === 'replay') {
      if (!force && state.replayError && (now - replayFailAt) < 30000) return;
      if (force || !state.replay || state.replay.period !== state.replayPeriod ||
          (now - state.replayAt) > 60000) {
        loadReplay(state.replayPeriod, force);
      }
    } else {
      if (!force && state.profileError && (now - profileFailAt) < 30000) return;
      if (force || !state.profile || (now - state.profileAt) > 120000) {
        loadProfile(force);
      }
    }
  }

  function loadReplay(period, force) {
    period = period || state.replayPeriod || '24h';
    var hit = state.replayCache[period];
    if (!force && hit && (Date.now() - hit.at) < 60000) {
      if (state.replay !== hit.res || state.replayAt !== hit.at) {
        state.replay = hit.res;
        state.replayAt = hit.at;
        state.replayError = '';
        renderBaseline();
      }
      syncBaselineControls();
      return;
    }
    if (!force && state.replayLoading && state.replayPending === period) return;
    state.replayLoading = true;
    state.replayPending = period;
    state.replayError = '';
    syncBaselineControls();
    var token = ++replayToken;
    api('api/replay?period=' + encodeURIComponent(period)).then(function (res) {
      if (token !== replayToken) return;
      var at = Date.now();
      state.replayLoading = false;
      state.replayPending = '';
      state.replayCache[period] = { res: res, at: at };
      state.replay = res;
      state.replayAt = at;
      state.replayError = '';
      replayFailAt = 0;
      renderBaseline();
    }).catch(function (err) {
      if (token !== replayToken) return;
      state.replayLoading = false;
      state.replayPending = '';
      state.replayError = (err && err.message) || '请求失败';
      replayFailAt = Date.now();
      renderBaseline();
    });
  }

  function loadProfile(force) {
    if (!force && state.profile && (Date.now() - state.profileAt) < 120000) {
      renderBaseline();
      return;
    }
    if (!force && state.profileLoading) return;
    state.profileLoading = true;
    state.profileError = '';
    syncBaselineControls();
    var token = ++profileToken;
    api('api/profile').then(function (res) {
      if (token !== profileToken) return;
      state.profileLoading = false;
      state.profile = res;
      state.profileAt = Date.now();
      state.profileError = '';
      profileFailAt = 0;
      renderBaseline();
    }).catch(function (err) {
      if (token !== profileToken) return;
      state.profileLoading = false;
      state.profileError = (err && err.message) || '请求失败';
      profileFailAt = Date.now();
      renderBaseline();
    });
  }

  function setBaselineTab(tab) {
    state.baselineTab = tab === 'profile' ? 'profile' : 'replay';
    renderBaseline();
    ensureBaselineData(false);
  }

  function setReplayPeriod(period) {
    if (!period || period === state.replayPeriod) return;
    state.replayPeriod = period;
    state.replayShowAll = false;
    state.replayError = '';
    var hit = state.replayCache[period];
    if (hit) {
      state.replay = hit.res;
      state.replayAt = hit.at;
    }
    renderBaseline();
    loadReplay(period, false);
  }

  function setBaselineMetric(metric) {
    if (!metric || metric === state.baselineMetric) return;
    state.baselineMetric = metric;
    renderBaseline();
  }

  // ---------- 事件回放：结论 + 时间轴 + 指标条 + 可点事件 ----------

  function baselineVerdictHtml(r) {
    var sum = r.summary || {};
    var lead = sum.lead;
    var html = '<div class="bas-verdict">';
    html += '<span class="bv-label">' + esc(lead ? lead.label : '结论') + '</span>';
    html += '<b class="bv-val">' + esc(lead ? lead.value : '—') + '</b>';
    if (lead && (lead.at || lead.sub)) {
      html += '<span class="bv-sub">' +
        esc(lead.at ? '出现在 ' + lead.at : '') +
        (lead.sub ? (lead.at ? ' · ' : '') + esc(lead.sub) : '') + '</span>';
    }
    html += '<p class="bv-head">' + esc(sum.headline || '') + '</p>';
    html += '</div>';
    return html;
  }

  function baselineEventTypes(evs) {
    var counts = {};
    evs.forEach(function (ev) {
      var tl = ev.type_label || ev.type || '事件';
      counts[tl] = (counts[tl] || 0) + 1;
    });
    var keys = Object.keys(counts).sort(function (a, b) {
      return counts[b] - counts[a] || (a < b ? -1 : 1);
    });
    var top = keys.slice(0, 3).map(function (k) { return k + ' ' + counts[k]; });
    if (keys.length > 3) top.push('等 ' + keys.length + ' 类');
    return top.join(' · ');
  }

  function baselineTimelineHtml(r) {
    var pts = r.timeline || [];
    if (!pts.length) return '';
    var start = Number(r.start), end = Number(r.end);
    var span = Math.max(1, end - start);
    var vals = pts.map(function (p) { return p.cpu; });
    var nums = [];
    vals.forEach(function (v) { if (v != null && !isNaN(v)) nums.push(Number(v)); });
    if (!nums.length) return '';

    // 区间峰值（分钟内瞬时最大值）：结论里的读数就是它，曲线也必须看得见它
    var peak = null;
    pts.forEach(function (p) {
      if (p.cpu_max == null || isNaN(p.cpu_max)) return;
      var v = Number(p.cpu_max);
      if (!peak || v > peak.v) peak = { v: v, ts: Number(p.cpu_max_ts || p.ts) };
    });
    var topVal = nums.slice().sort(function (a, b) { return b - a; })[0];
    if (peak && peak.v > topVal) topVal = peak.v;
    var scaleMax = Math.max(10, Math.ceil(topVal / 10) * 10);

    var W = 600, TOP = 8, BOT = 92;
    // 横轴按真实时间落点，不按等分索引：采样点间隔不均时也不会画歪
    function xOf(ts) { return Math.max(0, Math.min(W, ((Number(ts) - start) / span) * W)); }
    function yOf(v) { return BOT - (Math.max(0, Math.min(scaleMax, Number(v))) / scaleMax) * (BOT - TOP); }
    function yPct(v) { return yOf(v) / BOT * 100; }

    // 曲线上任意时刻的高度（线性插值）：事件打点要正好落在曲线上
    function curveAt(ts) {
      var t = Number(ts);
      var prev = null;
      for (var i = 0; i < pts.length; i++) {
        var p = pts[i];
        if (p.cpu == null || isNaN(p.cpu)) { prev = null; continue; }
        var pt = Number(p.ts);
        if (t <= pt) {
          if (!prev) return Number(p.cpu);
          var k = (pt - prev.ts) === 0 ? 0 : (t - prev.ts) / (pt - prev.ts);
          return prev.v + (Number(p.cpu) - prev.v) * k;
        }
        prev = { ts: pt, v: Number(p.cpu) };
      }
      return prev ? prev.v : null;
    }

    var segs = chartSegments(vals, pts.length, function (v, i) {
      return [xOf(pts[i].ts), yOf(v)];
    });
    // 与全站折线图同一范式：2px 实线 + 线下方自上而下渐隐的面积（.22 → 0）
    var areas = segs.map(function (seg) {
      return '<path class="btl-area" d="' + segAreaD(seg, BOT) + '" fill="url(#btl-grad)"></path>';
    }).join('');
    var paths = segs.map(function (seg) {
      return '<path class="btl-line" d="' + segPathD(seg) + '"></path>';
    }).join('');

    // 峰值标记：结论说「峰值多少」，曲线上就得标得出来；常显标签靠近边缘时向内避让
    var peakMark = '';
    var peakTxt = '';
    if (peak) {
      var ppos = Math.max(1.4, Math.min(98.6, ((peak.ts - start) / span) * 100));
      var py = yPct(peak.v);
      var cvy = curveAt(peak.ts);
      var cy = cvy == null ? py : yPct(cvy);
      if (py < cy - 0.5) {
        peakMark += '<span class="btl-peakline" style="left:' + ppos.toFixed(2) + '%;top:' +
          py.toFixed(2) + '%;height:' + (cy - py).toFixed(2) + '%"></span>';
      }
      var pkTitle = 'CPU 峰值 ' + fmtPct0(peak.v) + ' · ' + basHm(peak.ts);
      peakMark += '<span class="btl-peak" style="left:' + ppos.toFixed(2) + '%;top:' + py.toFixed(2) +
        '%" title="' + esc(pkTitle) + '"><i></i></span>';
      var pkEdge = ppos < 20 ? ' is-left' : (ppos > 80 ? ' is-right' : '');
      var pkBelow = py < 24 ? ' is-below' : '';
      peakMark += '<span class="btl-peaklabel' + pkEdge + pkBelow + '" style="left:' + ppos.toFixed(2) +
        '%;top:' + py.toFixed(2) + '%">峰值 ' + esc(fmtPct0(peak.v)) + ' · ' + esc(basHm(peak.ts)) + '</span>';
      peakTxt = ' · 峰值 ' + fmtPct0(peak.v);
    }

    var events = r.events || [];
    var marks = events.map(function (ev, idx) {
      var ts = Number(ev.created_at || 0);
      var pos = Math.max(0, Math.min(100, ((ts - start) / span) * 100));
      var m = ev.metrics || {};
      var bits = [];
      if (m.cpu != null) bits.push('CPU ' + fmtPct1(m.cpu));
      if (m.temp != null) bits.push('温度 ' + fmtTemp(m.temp));
      if (m.net != null) bits.push('流量 ' + fmtBytes(m.net));
      var tip = '<span class="btl-tip-t">' + esc(ev.title || ev.type_label || '事件') + '</span>' +
        '<span class="btl-tip-m">' + esc(basHm(ts) + (bits.length ? ' · ' + bits.join(' · ') : '')) + '</span>';
      var edge = pos < 14 ? ' is-left' : (pos > 86 ? ' is-right' : '');
      var cv = curveAt(ts);
      var dotTop = cv == null ? yPct(scaleMax) : yPct(cv);
      // 圆点在曲线下半区时气泡往上弹，避免被图表底边裁掉
      var tipSide = dotTop < 50 ? 'is-below' : 'is-above';
      return '<button type="button" class="bas-tl-mark ' + baselineEventClass(ev.type) + edge +
        '" style="left:' + pos.toFixed(2) + '%;top:' + dotTop.toFixed(2) + '%" data-baseline-ev="' + idx + '"' +
        ' aria-label="' + esc((ev.title || '事件') + ' ' + basHm(ts) + '，定位到事件行') + '">' +
        '<span class="btl-dot"></span>' +
        '<span class="btl-tip ' + tipSide + '">' + tip + '</span></button>';
    }).join('');

    return '<div class="bas-tl">' +
      '<div class="btl-head"><span class="btl-label">CPU 负载曲线</span>' +
      '<span class="btl-meta">' + esc(r.label || '') + ' · ' + pts.length + ' 个采样点' + peakTxt + '</span></div>' +
      '<div class="btl-plot">' +
      '<div class="btl-y"><span style="top:' + (TOP / BOT * 100).toFixed(2) + '%">' + fmtPct0(scaleMax) + '</span>' +
      '<span style="top:50%">' + fmtPct0(scaleMax / 2) + '</span>' +
      '<span style="top:100%">0</span></div>' +
      '<div class="btl-canvas">' +
      '<svg viewBox="0 0 ' + W + ' ' + BOT + '" preserveAspectRatio="none" role="img" aria-label="CPU 负载曲线与事件标记">' +
      '<defs><linearGradient id="btl-grad" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" style="stop-color:var(--cpu);stop-opacity:.22"/>' +
      '<stop offset="1" style="stop-color:var(--cpu);stop-opacity:0"/></linearGradient></defs>' +
      '<line class="btl-grid" x1="0" y1="' + TOP + '" x2="' + W + '" y2="' + TOP + '"></line>' +
      '<line class="btl-grid" x1="0" y1="' + ((TOP + BOT) / 2).toFixed(1) + '" x2="' + W + '" y2="' + ((TOP + BOT) / 2).toFixed(1) + '"></line>' +
      '<line class="btl-grid" x1="0" y1="' + BOT + '" x2="' + W + '" y2="' + BOT + '"></line>' +
      areas + paths + '</svg>' +
      '<div class="btl-marks">' + peakMark + marks + '</div>' +
      '</div></div>' +
      '<div class="btl-x"><span>' + esc(basHm(start)) + '</span><span>' + esc(basHm(start + span / 2)) + '</span>' +
      '<span>' + esc(basHm(end)) + '</span></div>' +
      '<div class="btl-hint">曲线为每分钟平均，标记为区间瞬时峰值</div>' +
      '</div>';
  }

  function baselineMetricStrip(stats) {
    if (!stats || !stats.available) {
      return '<div class="bas-empty">' + esc((stats && stats.reason) || '这段时间还没有历史采样') + '</div>';
    }
    // 主读数统一墨色；分类色只作 6px 小圆点索引（CPU 蓝 / 内存紫 / 温度青 / 网络绿 / 磁盘橙）
    var items = [
      { name: 'CPU 平均', val: fmtPct1(stats.cpu_avg),
        sub: stats.cpu_max != null
          ? '最高 ' + fmtPct1(stats.cpu_max) + (stats.cpu_max_ts ? ' · ' + basHm(stats.cpu_max_ts) : '')
          : '', color: 'var(--cpu)' },
      { name: '内存平均', val: fmtPct1(stats.mem_avg),
        sub: stats.mem_max != null ? '最高 ' + fmtPct1(stats.mem_max) : '', color: 'var(--mem)' },
      { name: 'CPU 温度最高', val: fmtTemp(stats.temp_cpu_max),
        sub: stats.temp_cpu_max_ts ? basHm(stats.temp_cpu_max_ts) : '', color: 'var(--temp)' },
      { name: '网络总量', val: '↓ ' + fmtBytes(stats.net_rx_bytes || 0),
        sub: '↑ ' + fmtBytes(stats.net_tx_bytes || 0), color: 'var(--net)' },
      { name: '磁盘总量', val: '读 ' + fmtBytes(stats.disk_read_bytes || 0),
        sub: '写 ' + fmtBytes(stats.disk_write_bytes || 0), color: 'var(--disk)' }
    ];
    return '<div class="bas-strip">' + items.map(function (it) {
      return '<div class="bs-item" style="--bs-c:' + it.color + '">' +
        '<span class="bsi-name"><i class="bsi-dot" aria-hidden="true"></i>' + esc(it.name) + '</span>' +
        '<b class="bsi-val">' + esc(it.val) + '</b>' +
        (it.sub ? '<span class="bsi-sub">' + esc(it.sub) + '</span>' : '') + '</div>';
    }).join('') + '</div>';
  }

  function baselineEventTime(ts, span) {
    if (ts == null) return '';
    if (span > 86400) {
      var d = new Date(Number(ts) * 1000);
      return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + basHm(ts);
    }
    return basHm(ts);
  }

  function baselineEventRowHtml(ev, idx, span) {
    var type = String(ev.type || '');
    var title = ev.title || ev.type_label || '事件';
    var attrs = '';
    var tag = 'div';
    if (type.indexOf('alert_') === 0 && ev.source_id != null && ev.source_id !== '') {
      attrs = ' data-entity="' + esc(ent('alert', ev.source_id)) + '"';
      tag = 'button';
    } else if (type.indexOf('array_') === 0) {
      attrs = ' data-answer-go="storage" data-answer-anchor="storagePools"';
      tag = 'button';
    } else if (type.indexOf('docker_') === 0) {
      attrs = ' data-answer-go="containers" data-answer-tab="containers"';
      tag = 'button';
    }
    var m = ev.metrics || {};
    var bits = [];
    if (m.cpu != null) bits.push('CPU ' + fmtPct1(m.cpu));
    if (m.temp != null) bits.push('温度 ' + fmtTemp(m.temp));
    if (m.net != null) bits.push('流量 ' + fmtBytes(m.net));
    var meta = [];
    if (ev.type_label) meta.push(ev.type_label);
    if (bits.length) meta.push('事发时 ' + bits.join(' · '));
    var open = tag === 'button' ? ' type="button"' : '';
    return '<' + tag + open + ' class="bas-ev ' + baselineEventClass(type) + '" data-baseline-evrow="' + idx + '"' + attrs + '>' +
      '<span class="bev-dot"></span>' +
      '<span class="bev-main"><span class="bev-title">' + esc(title) + '</span>' +
      '<span class="bev-meta">' + esc(meta.join(' · ')) + '</span></span>' +
      '<span class="bev-time">' + esc(baselineEventTime(ev.created_at, span)) + '</span>' +
      '</' + tag + '>';
  }

  function baselineReplayHtml() {
    var r = state.replay;
    if (state.replayError && !r) {
      return '<div class="data-err"><span>读取失败：' + esc(state.replayError) + '</span>' +
        '<button type="button" class="sbtn" data-replay-retry="1">重新读取</button></div>';
    }
    if (!r) return '<div class="gh-empty">正在加载历史回放…</div>';
    var span = Math.max(1, Number(r.end) - Number(r.start));
    var evs = r.events || [];
    var hasData = !!(r.stats && r.stats.available) || !!(r.timeline && r.timeline.length) || evs.length > 0;
    // 这段时间什么都没有时只给一个空态，不再叠一个「结论 —」和重复的说明
    if (!hasData) {
      return '<div class="bas-empty">这段时间还没有历史采样与事件记录；机器再运行一段时间后，' +
        '这里会显示当时的负载曲线与发生过的系统事件。</div>';
    }
    var html = baselineVerdictHtml(r);
    html += baselineTimelineHtml(r);
    html += '<div class="bas-sec-head"><b>这段时间的汇总</b><span>整段平均 · 最高 · 总量</span></div>';
    html += baselineMetricStrip(r.stats || {});
    var totalEv = Number(r.event_count != null ? r.event_count : evs.length);
    if (!evs.length && totalEv <= 0) {
      html += '<div class="bas-empty">这段时间没有记录到告警、重启或其他系统事件。</div>';
      return html;
    }
    html += '<div class="bas-sec-head"><b>事件记录</b><span>共 ' + totalEv + ' 条' +
      (evs.length ? ' · ' + esc(baselineEventTypes(evs)) : '') + '</span></div>';
    if (!evs.length) {
      html += '<div class="bas-empty">这段时间没有记录到系统事件。</div>';
    } else {
      // 默认只列最近 5 条；可展开全部（容器限高滚动），点时间轴标记也会自动展开并定位
      var showAll = !!state.replayShowAll && evs.length > 5;
      var shown = showAll ? evs.slice().reverse() : evs.slice(-5).reverse();
      html += '<div class="bas-events' + (showAll ? ' is-all' : '') + '">' + shown.map(function (ev, i) {
        var idx = evs.length - 1 - i;
        return baselineEventRowHtml(ev, idx, span);
      }).join('') + '</div>';
      if (evs.length > 5) {
        html += '<p class="bas-note">' +
          (showAll
            ? '共 ' + evs.length + ' 条，当前显示全部；点事件行可跳到对应对象。'
            : '显示最近 5 条，共 ' + evs.length + ' 条；点事件行可跳到对应对象。') +
          ' <button type="button" class="bas-more" data-baseline-showall="1" aria-expanded="' +
          (showAll ? 'true' : 'false') + '">' +
          (showAll ? '收起，只看最近 5 条' : '展开全部 ' + evs.length + ' 条') + '</button></p>';
      }
    }
    return html;
  }

  // ---------- 时段画像：常态分布 + 当前时段对比 ----------

  function baselineHoursChart(p, metric) {
    var hourly = p.hourly || [];
    var key = metric.key;
    var cmp = p.compare || {};
    var cmpM = cmp.metrics ? (cmp.metrics[key] || {}) : {};
    var cur = cmpM.current != null && !isNaN(cmpM.current) ? Number(cmpM.current) : null;
    // 位置判定由后端按展示精度与样本量给出：样本不足不判异常，0.9% 与 0.9% 不会标成超出
    var abnormal = cmp.enough_samples !== false && Number(cmpM.samples || 0) >= 3 &&
      cmpM.position === 'above';
    var maxV = 0;
    hourly.forEach(function (h) {
      var st = h[key];
      if (st && st.p75 != null && Number(st.p75) > maxV) maxV = Number(st.p75);
      if (st && st.med != null && Number(st.med) > maxV) maxV = Number(st.med);
    });
    if (cur != null && cur > maxV) maxV = cur;
    var scaleMax = metric.unit === 'pct'
      ? Math.max(10, Math.ceil(maxV / 10) * 10)
      : Math.max(1, Math.ceil(maxV * 1.15));
    var nowHour = (cmp.hour != null) ? Number(cmp.hour) : null;
    var cols = hourly.map(function (h) {
      var st = h[key];
      var med = st ? st.med : null;
      var p25 = st ? st.p25 : null;
      var p75 = st ? st.p75 : null;
      var bottom = p25 != null ? (Math.max(0, Math.min(scaleMax, p25)) / scaleMax) * 100 : 0;
      var top = p75 != null ? (Math.max(0, Math.min(scaleMax, p75)) / scaleMax) * 100 : 0;
      var bandH = Math.max(0, top - bottom);
      var barH = med != null ? (Math.max(0, Math.min(scaleMax, med)) / scaleMax) * 100 : 0;
      var isNow = nowHour != null && Number(h.hour) === nowHour;
      var curY = cur != null ? (Math.max(0, Math.min(scaleMax, cur)) / scaleMax) * 100 : null;
      var over = '';
      if (isNow && curY != null && abnormal) {
        // 确实超出平时波动上沿：把「超出多少」直接画在柱子上
        over = '<span class="bas-hover" style="bottom:' + top.toFixed(1) +
          '%;height:' + Math.max(1.5, curY - top).toFixed(1) + '%"></span>';
      }
      var tipText = h.hour + ' 时 · 日常约 ' + basMetricFmt(metric, med) +
        (p25 != null && p75 != null
          ? ' · 日常波动 ' + basMetricFmt(metric, p25) + '–' + basMetricFmt(metric, p75) : '') +
        ' · 样本 ' + Number(h.samples || 0) + ' 天' +
        (isNow && cur != null ? ' · 当前 ' + basMetricFmt(metric, cur) : '');
      var anchorY = isNow && curY != null ? Math.max(barH, curY) : barH;
      return '<button type="button" class="bas-hcol' + (isNow ? ' is-now' : '') +
        (isNow && abnormal ? ' is-abnormal' : '') + '" data-bas-tip="' + esc(tipText) +
        '" data-bas-y="' + Math.max(0, Math.min(100, anchorY)).toFixed(1) + '"' +
        (isNow ? ' aria-current="time"' : '') + ' aria-label="' + esc(tipText) + '">' +
        (p25 != null ? '<span class="bas-hband" style="bottom:' + bottom.toFixed(1) +
          '%;height:' + bandH.toFixed(1) + '%"></span>' : '') +
        '<span class="bas-hbar"><i style="height:' + barH.toFixed(1) + '%"></i></span>' +
        over +
        '</button>';
    }).join('');
    var nowTag = nowHour != null && cur != null
      ? '<span class="bas-nowtag' + (abnormal ? ' is-abnormal' : '') +
        '" style="left:' + Math.max(9, Math.min(91, (nowHour + 0.5) / 24 * 100)).toFixed(2) +
        '%">当前 ' + esc(basMetricFmt(metric, cur)) + '</span>'
      : '';
    return '<div class="bas-hourswrap">' + nowTag +
      '<div class="bas-hplot"><div class="bas-hy">' +
      '<span style="top:0">' + esc(basMetricFmt(metric, scaleMax)) + '</span>' +
      '<span style="top:50%">' + esc(basMetricFmt(metric, scaleMax / 2)) + '</span>' +
      '<span style="top:100%">' + esc(basMetricFmt(metric, 0)) + '</span></div>' +
      '<div class="bas-hcols"><div class="bas-hgrid" aria-hidden="true"><i></i><i></i><i></i></div>' +
      '<div class="bas-hours" role="group" aria-label="每小时规律（0–23 点）">' + cols +
      '</div></div></div>' +
      '<div class="bas-hx"><span>0 时</span><span>6 时</span><span>12 时</span><span>18 时</span><span>23 时</span></div>' +
      '<div class="bas-tip" role="tooltip"></div></div>';
  }

  function baselineWeekChart(p, metric) {
    var week = p.weekday || [];
    var key = metric.key;
    // 纵轴只按中位数取值域：平时波动范围只进气泡，不再参与量程，
    // 否则某天波动特别宽会把曲线压成一条直线。
    var minV = null, maxV = null;
    week.forEach(function (w) {
      var st = w[key];
      if (!st || st.med == null) return;
      var v = Number(st.med);
      if (minV == null || v < minV) minV = v;
      if (maxV == null || v > maxV) maxV = v;
    });
    if (minV == null) {
      week.forEach(function (w) {
        var st = w[key];
        if (!st || st.p25 == null || st.p75 == null) return;
        var lo = Number(st.p25), hi = Number(st.p75);
        if (minV == null || lo < minV) minV = lo;
        if (maxV == null || hi > maxV) maxV = hi;
      });
    }
    if (minV == null) return '';
    // 折线图按数据范围自适应量程：平时波动很窄时，从 0 起算会把差异压成一条直线。
    // 但也要有下限：1~2 个百分点的差异不该被放大成巨浪，所以百分比指标至少给 10 个点的量程。
    var span = Math.max(1e-6, maxV - minV);
    var floor = metric.unit === 'pct' ? 10 : Math.max(1, Math.abs(maxV) * 0.35);
    var range = Math.max(span * 1.28, floor);
    var mid = (minV + maxV) / 2;
    var scaleMin = Math.max(0, mid - range / 2);
    var scaleMax = scaleMin + range;
    var W = 600, TOP = 10, BOT = 92;
    var n = Math.max(1, week.length - 1);
    function xOf(i) { return (i / n) * W; }
    function yOf(v) {
      var t = (Number(v) - scaleMin) / Math.max(1e-6, scaleMax - scaleMin);
      return BOT - (Math.max(0, Math.min(1, t)) * (BOT - TOP));
    }

    // 波动范围不再单独画成一块阴影（那是另一套语言），折线图统一用：
    // 2px 实线 + 线下方自上而下渐隐的面积 + 数据点圆点；波动范围放在气泡里。
    var vals = week.map(function (w) {
      var st = w[key];
      return st ? st.med : null;
    });
    var lineSegs = chartSegments(vals, week.length, function (v, i) {
      return [xOf(i), yOf(v)];
    });
    var gid = 'bas-wgrad-' + metric.key;
    var areas = lineSegs.map(function (seg) {
      return '<path class="bas-warea" d="' + segAreaD(seg, BOT) + '" fill="url(#' + gid + ')"></path>';
    }).join('');
    var lines = lineSegs.map(function (seg) {
      return '<path class="bas-wline" d="' + segPathD(seg) + '"></path>';
    }).join('');

    // 圆点用 HTML 叠层画（SVG 非等比拉伸会把圆压成椭圆）
    var dots = week.map(function (w, i) {
      var st = w[key];
      if (!st || st.med == null) return '';
      var days = w.days != null ? Number(w.days || 0) : Number(w.samples || 0);
      var tip = (w.label || '') + ' · 日常约 ' + basMetricFmt(metric, st.med) +
        (st.p25 != null ? ' · 日常波动 ' + basMetricFmt(metric, st.p25) +
          '–' + basMetricFmt(metric, st.p75) : '') +
        ' · 样本 ' + days + ' 天';
      return '<button type="button" class="bas-wdot" data-bas-tip="' + esc(tip) +
        '" aria-label="' + esc(tip) + '" style="left:' + (xOf(i) / W * 100).toFixed(2) +
        '%;top:' + (yOf(st.med) / BOT * 100).toFixed(2) + '%"><i></i></button>';
    }).join('');

    var todayIdx = (new Date().getDay() + 6) % 7;
    var todayTag = todayIdx < week.length
      ? '<span class="bas-wtoday" style="left:' + (xOf(todayIdx) / W * 100).toFixed(2) +
        '%">今天</span>'
      : '';
    // 星期与中位值按数据点绝对定位，首尾贴边对齐（用 flex 均分会和曲线错位）
    var labels = week.map(function (w, i) {
      var st = w[key];
      var val = st && st.med != null ? basMetricFmt(metric, st.med) : '—';
      var edge = i === 0 ? ' is-first' : (i === week.length - 1 ? ' is-last' : '');
      var left = i === 0 ? '0' : (i === week.length - 1 ? '100%' : (xOf(i) / W * 100).toFixed(2) + '%');
      return '<span class="bas-wlab' + edge + '" style="left:' + left + '">' +
        '<b>' + esc(w.label || '') + '</b><em>' + esc(val) + '</em></span>';
    }).join('');
    return '<div class="bas-weekwrap">' + todayTag +
      '<div class="bas-wplot">' +
      '<div class="bas-wy"><span style="top:' + (TOP / BOT * 100).toFixed(2) + '%">' +
      esc(basMetricFmt(metric, scaleMax)) + '</span>' +
      '<span style="top:50%">' + esc(basMetricFmt(metric, (scaleMax + scaleMin) / 2)) + '</span>' +
      '<span style="top:100%">' + esc(basMetricFmt(metric, scaleMin)) + '</span></div>' +
      '<div class="bas-wsvg"><svg viewBox="0 0 ' + W + ' ' + BOT + '" preserveAspectRatio="none" ' +
      'role="img" aria-label="周一至周日日常水平与波动范围">' +
      '<defs><linearGradient id="' + gid + '" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" style="stop-color:' + metric.color + ';stop-opacity:.22"/>' +
      '<stop offset="1" style="stop-color:' + metric.color + ';stop-opacity:0"/></linearGradient></defs>' +
      areas + lines +
      '</svg><div class="bas-wdots">' + dots + '</div></div></div>' +
      '<div class="bas-wx">' + labels + '</div><div class="bas-tip" role="tooltip"></div></div>';
  }

  function baselineNowCard(p, cmp, metric) {
    if (!cmp || !cmp.metrics) {
      return '<div class="bas-empty">历史记录不足，暂无法与日常规律对比。</div>';
    }
    var m = cmp.metrics[metric.key] || {};
    var enough = cmp.enough_samples !== false && Number(m.samples || 0) >= 3;
    var pos = enough ? m.position : null;
    var abnormal = pos === 'above';
    var curTxt = basMetricFmt(metric, m.current);
    var baseTxt = basMetricFmt(metric, m.baseline);
    var say;
    if (!enough || !pos) {
      say = '当前 ' + curTxt + '，同期日常约 ' + baseTxt + '；样本不足，暂不判定。';
    } else if (pos === 'above') {
      say = '当前 ' + curTxt + '，同期日常约 ' + baseTxt + '，高于日常波动范围。';
    } else if (pos === 'below') {
      say = '当前 ' + curTxt + '，同期日常约 ' + baseTxt + '，低于日常波动范围。';
    } else {
      say = '当前 ' + curTxt + '，同期日常约 ' + baseTxt + '，处于日常波动范围内。';
    }
    var scope = cmp.baseline_scope === 'same_daytype'
      ? (cmp.daytype_label || '') + '同时段'
      : '同时段';
    var deltaTxt = '—';
    if (m.delta_pct != null && !isNaN(m.delta_pct)) {
      var d = Number(m.delta_pct);
      deltaTxt = Math.abs(d) < 0.05 ? '基本持平'
        : (d >= 0 ? '+' : '') + trimZeros(d.toFixed(1)) + '%';
    }
    return '<div class="bn-head"><b>当前 · ' + Number(cmp.hour) + ' 时</b></div>' +
      '<b class="bn-val"><i class="bn-dot" aria-hidden="true"></i>' + esc(curTxt) + '</b>' +
      '<p class="bn-say' + (abnormal ? ' is-abnormal' : '') + '">' + esc(say) + '</p>' +
      '<details class="bn-detail"><summary>细节</summary>' +
      '<div class="bn-rows">' +
      '<span class="bn-row"><em>同期日常</em><b>' + esc(baseTxt) + '</b></span>' +
      '<span class="bn-row"><em>日常波动范围</em><b>' + esc(m.p25 != null
        ? basMetricFmt(metric, m.p25) + ' – ' + basMetricFmt(metric, m.p75) : '—') + '</b></span>' +
      '<span class="bn-row"><em>昨日同期</em><b>' + esc(basMetricFmt(metric, m.yesterday)) + '</b></span>' +
      '<span class="bn-row"><em>较日常</em><b>' + esc(deltaTxt) + '</b></span>' +
      '<span class="bn-row"><em>对比样本</em><b>' +
        esc(scope + ' · ' + Number(cmp.baseline_days || 0) + ' 天') + '</b></span>' +
      '</div></details>';
  }

  function baselineProfileHtml() {
    var p = state.profile;
    if (state.profileError && !p) {
      return '<div class="data-err"><span>读取失败：' + esc(state.profileError) + '</span>' +
        '<button type="button" class="sbtn" data-profile-retry="1">重新读取</button></div>';
    }
    if (!p) return '<div class="gh-empty">正在加载时段规律…</div>';
    var html = '';
    if (state.profileError) {
      html += '<div class="data-err"><span>更新失败：' + esc(state.profileError) + '</span>' +
        '<button type="button" class="sbtn" data-profile-retry="1">重试</button></div>';
    }
    if (!p.enough) {
      html += '<div class="bas-empty">历史数据还在积累（已覆盖约 ' + Number(p.coverage_hours || 0) +
        ' 小时；至少覆盖 24 小时才能得出时段规律）。' + (p.reason ? ' ' + esc(p.reason) : '') + '</div>';
    }
    var metricKey = state.baselineMetric || 'cpu';
    var metric = BASELINE_METRICS[0];
    BASELINE_METRICS.forEach(function (m) { if (m.key === metricKey) metric = m; });
    var hasHourly = (p.hourly || []).some(function (h) { return h[metric.key] && h[metric.key].med != null; });
    var colorVar = ' style="--bas-c:' + metric.color + '"';
    html += '<div class="bas-pgrid">';
    html += '<div class="bas-chartcard"' + colorVar + '><div class="bas-sec-head"><b>每小时规律（0–23 点）</b>' +
      '<span>柱体为日常水平 · 浅色为波动范围 · 点击查看数值</span></div>' +
      (hasHourly ? baselineHoursChart(p, metric)
        : '<div class="bas-empty">还没有按小时聚合的历史数据。</div>') + '</div>';
    html += '<aside class="bas-nowcard"' + colorVar + '>' + baselineNowCard(p, p.compare, metric) + '</aside>';
    html += '</div>';
    var hasWeek = (p.weekday || []).some(function (w) { return w[metric.key] && w[metric.key].med != null; });
    var weekReady = p.weekday_ready === true;
    var daysNeed = Number(p.days_needed || 0);
    if (!daysNeed && p.coverage_days != null) {
      daysNeed = Math.max(0, 7 - Number(p.coverage_days || 0));
    }
    html += '<div class="bas-chartcard"' + colorVar + '><div class="bas-sec-head"><b>每周规律（周一到周日）</b>' +
      '<span>按星期查看日常水平 · 点击圆点查看波动范围</span></div>' +
      (!weekReady
        ? '<div class="bas-empty">历史数据覆盖不足，再积累 ' + Math.max(1, daysNeed) +
          ' 天可生成每周规律。</div>'
        : (hasWeek ? baselineWeekChart(p, metric)
          : '<div class="bas-empty">还没有覆盖完整星期的历史数据。</div>')) + '</div>';
    return html;
  }

  // ---------- 柱 / 圆点的跟随气泡（悬停、键盘聚焦与触屏点按都能看） ----------

  var basTipActive = null;

  function basTipHide() {
    if (basTipActive && basTipActive.classList) basTipActive.classList.remove('is-on');
    basTipActive = null;
    $$('#baselineBody .bas-tip.on').forEach(function (t) {
      t.classList.remove('on');
      t.style.left = '';
      t.style.top = '';
    });
  }

  function basTipShow(el) {
    var body = byId('baselineBody');
    if (!body || !el || !body.contains(el)) return;
    var wrap = el.closest('.bas-hourswrap, .bas-weekwrap');
    if (!wrap) return;
    var tip = wrap.querySelector('.bas-tip');
    var text = el.getAttribute('data-bas-tip') || '';
    if (!tip || !text) return;
    if (basTipActive && basTipActive !== el) basTipActive.classList.remove('is-on');
    basTipActive = el;
    el.classList.add('is-on');
    tip.textContent = text;
    tip.classList.add('on');
    var wr = wrap.getBoundingClientRect();
    var er = el.getBoundingClientRect();
    var cx = er.left + er.width / 2 - wr.left;
    var anchorY = er.top - wr.top + er.height / 2;
    var yPct = el.getAttribute('data-bas-y');
    if (yPct != null && yPct !== '') {
      anchorY = er.top - wr.top + er.height *
        (1 - Math.max(0, Math.min(100, Number(yPct))) / 100);
    }
    var tw = tip.offsetWidth || 180;
    var th = tip.offsetHeight || 30;
    var pad = 6;
    var maxLeft = Math.max(pad, wr.width - tw - pad);
    var left = Math.max(pad, Math.min(maxLeft, cx - tw / 2));
    var top = Math.max(0, anchorY - th - 8);
    tip.style.left = left.toFixed(1) + 'px';
    tip.style.top = top.toFixed(1) + 'px';
  }

  function initBaselineTips() {
    var body = byId('baselineBody');
    if (!body) return;
    body.addEventListener('pointerover', function (e) {
      if (e.pointerType === 'touch') return;
      var el = e.target && e.target.closest ? e.target.closest('[data-bas-tip]') : null;
      if (el && body.contains(el)) basTipShow(el);
    });
    body.addEventListener('pointerout', function (e) {
      if (e.pointerType === 'touch') return;
      var el = e.target && e.target.closest ? e.target.closest('[data-bas-tip]') : null;
      if (el && !(e.relatedTarget && el.contains(e.relatedTarget))) basTipHide();
    });
    body.addEventListener('focusin', function (e) {
      var el = e.target && e.target.closest ? e.target.closest('[data-bas-tip]') : null;
      if (el && body.contains(el)) basTipShow(el);
    });
    body.addEventListener('focusout', function (e) {
      var el = e.target && e.target.closest ? e.target.closest('[data-bas-tip]') : null;
      if (el) basTipHide();
    });
    body.addEventListener('click', function (e) {
      var el = e.target && e.target.closest ? e.target.closest('[data-bas-tip]') : null;
      if (!el || !body.contains(el)) return;
      if (basTipActive === el && el.classList.contains('is-on')) {
        // 桌面悬停时已经显示，点按不收起；触屏再次点按收起
        if (!window.matchMedia || !window.matchMedia('(hover: hover)').matches) basTipHide();
      } else {
        basTipShow(el);
      }
    });
    document.addEventListener('pointerdown', function (e) {
      if (!basTipActive) return;
      if (e.target && e.target.closest && e.target.closest('[data-bas-tip]')) return;
      basTipHide();
    });
  }

  function renderBaseline() {
    var body = byId('baselineBody');
    if (!body) return;
    syncBaselineControls();
    var sub = byId('baselineSub');
    if (sub) setTextEl(sub, baselineStateTitle());
    // 数据 / 视图未变时不重算整块 HTML（轮询每 2 秒都会走到这里）
    var sig = [state.baselineTab, state.baselineMetric || '', state.replayShowAll ? '1' : '0',
      state.replayPeriod || '', state.replay ? state.replayAt : '-',
      state.profile ? state.profileAt : '-', state.replayError || '', state.profileError || ''].join('|');
    if (body._basSig === sig) return;
    body._basSig = sig;
    var html = state.baselineTab === 'profile' ? baselineProfileHtml() : baselineReplayHtml();
    if (body._html !== html) {
      basTipHide();
      body._html = html;
      body.innerHTML = html;
    }
  }

  // 时间轴上的事件标记 → 定位到下面对应的事件行
  function focusBaselineEvent(idx) {
    var body = byId('baselineBody');
    if (!body || idx == null) return;
    var row = body.querySelector('[data-baseline-evrow="' + idx + '"]');
    // 目标事件不在默认的最近 5 条里：先展开全部事件列表再定位
    if (!row && state.replay && (state.replay.events || [])[Number(idx)] && !state.replayShowAll) {
      state.replayShowAll = true;
      renderBaseline();
      body = byId('baselineBody');
      row = body ? body.querySelector('[data-baseline-evrow="' + idx + '"]') : null;
    }
    if (!row) return;
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (row.scrollIntoView) {
      row.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
    }
    $$('#baselineBody .bas-ev.is-flash').forEach(function (el) { el.classList.remove('is-flash'); });
    row.classList.add('is-flash');
    setTimeout(function () { row.classList.remove('is-flash'); }, 1600);
  }

  // ---------- 设置 ----------

  function currentSettings() {
    if (state.settings) return state.settings;
    if (state.snapshot && state.snapshot.settings) return state.snapshot.settings;
    return {
      refresh_interval: 2,
      collect: { sensors: true, containers: true, smart: true, history: true, process_history: true, wake_hdd: false },
      watchlist: [], aliases: {}, ignored_services: []
    };
  }

  function refreshOptionsPopHtml() {
    var cur = currentSettings().refresh_interval || 2;
    return '<div class="pick-list dd-list">' + REFRESH_CHOICES.map(function (v) {
      var on = v === cur;
      return '<button type="button" class="dd-opt' + (on ? ' on' : '') + '" role="option" aria-selected="' +
        (on ? 'true' : 'false') + '" data-pick-val="' + v + '">' +
        '<span class="dd-opt-main"><b>每 ' + v + ' 秒</b><em>' + esc(REFRESH_HINTS[v] || '') + '</em></span>' +
        '<span class="dd-check" aria-hidden="true"><svg class="ic" aria-hidden="true"><use href="#i-check"/></svg></span>' +
        '</button>';
    }).join('') + '</div>';
  }

  var WATCH_KIND_LABELS = { disk: '磁盘', container: '容器', service: '服务', process: '进程' };

  function watchAliasDisplayName(kind, id) {
    var name = entityCurrentName(kind, id);
    if (kind === 'process' && (!name || name === id)) return 'PID ' + id;
    return name || id;
  }

  function renderWatchAliasBox() {
    var host = byId('watchAliasBox');
    if (!host) return;
    var s = currentSettings();
    var watch = (s && s.watchlist) || [];
    var aliasMap = (s && s.aliases) || {};
    var keys = [];
    function addKey(k) { if (k && keys.indexOf(k) === -1) keys.push(k); }
    watch.forEach(addKey);
    Object.keys(aliasMap).forEach(function (k) { if (aliasMap[k]) addKey(k); });
    var locked = state.admin === false;
    var lockAttr = locked ? ' disabled title="仅管理员可以修改关注与别名"' : '';
    var html = '';
    if (!keys.length) {
      html = '<div class="wal-empty">暂无关注对象与别名，可在容器、服务、磁盘或进程详情抽屉中设置</div>';
    } else {
      html = '<div class="wlist">' + keys.map(function (key) {
        var p = parseEntityKey(key);
        var kind = p ? p.kind : '';
        var id = p ? p.id : key;
        var kindLabel = WATCH_KIND_LABELS[kind] || kind || '对象';
        var alias = aliasMap[key] || '';
        var watched = watch.indexOf(key) !== -1;
        var curName = watchAliasDisplayName(kind, id);
        var title = alias || curName;
        var subBits = [kindLabel];
        if (alias && curName && curName !== alias) subBits.push('原名 ' + curName);
        var tags = (watched ? '<span class="tag is-watch">关注</span>' : '') +
          (alias ? '<span class="tag">别名</span>' : '');
        var acts = '<button type="button" class="sbtn" data-alias-edit="' + esc(key) + '"' + lockAttr + '>' +
          (alias ? '修改别名' : '设置别名') + '</button>';
        if (alias) {
          acts += '<button type="button" class="sbtn" data-alias-clear="' + esc(key) + '"' + lockAttr + '>清除别名</button>';
        }
        acts += '<button type="button" class="sbtn" data-watch-toggle="' + esc(key) + '"' + lockAttr + '>' +
          (watched ? '取消关注' : '关注') + '</button>';
        return '<div class="wal-row">' +
          '<div class="wal-main"><b>' + esc(title) + '<span class="wal-tags">' + tags + '</span></b>' +
          '<span>' + esc(subBits.join(' · ')) + '</span></div>' +
          '<div class="wal-acts">' + acts + '</div></div>';
      }).join('') + '</div>';
    }
    if (host._html !== html) {
      host._html = html;
      host.innerHTML = html;
    }
  }

  function renderIgnoredSvcBox() {
    var host = byId('ignoredSvcBox');
    if (!host) return;
    var s = currentSettings();
    var list = (s && s.ignored_services) || [];
    var locked = state.admin === false;
    var lockAttr = locked ? ' disabled title="仅管理员可以恢复失败服务显示"' : '';
    var html;
    if (!list.length) {
      html = '<div class="wal-empty">暂无已忽略的失败服务，可在系统结论或概览「值得关注」中忽略失败服务</div>';
    } else {
      html = '<div class="wlist">' + list.map(function (unit) {
        return '<div class="wal-row">' +
          '<div class="wal-main"><b>' + esc(unit) + '<span class="wal-tags"><span class="tag">已忽略</span></span></b>' +
          '<span>系统服务 · 不再出现在系统结论与概览「值得关注」中，服务页仍显示真实状态</span></div>' +
          '<div class="wal-acts"><button type="button" class="sbtn" data-service-ignore="' + esc(unit) + '"' +
          lockAttr + '>恢复显示</button></div></div>';
      }).join('') + '</div>';
    }
    if (host._html !== html) {
      host._html = html;
      host.innerHTML = html;
    }
  }

  function renderSettingsState() {
    // 设置弹层关闭时不重写隐藏控件；打开设置时由 openSettings 立即同步一次
    if (!settingsOpen) return;
    syncThemeControls();
    if (state.settingsPending) return;
    var s = currentSettings();
    var r = s.refresh_interval || 2;
    var admin = state.admin === false;
    var btn = byId('setRefresh');
    if (btn) {
      var txt = '每 ' + r + ' 秒';
      var val = byId('setRefreshVal');
      if (val) setTextEl(val, txt);
      else setTextEl(btn, txt);
      if (btn.disabled !== admin) btn.disabled = state.admin === false;
      var tip = admin ? '需要管理员权限' : '选择界面刷新频率（1 / 2 / 5 / 10 秒）';
      if (btn.title !== tip) btn.title = tip;
      if (btn.getAttribute('aria-label') !== '界面刷新频率：' + txt) btn.setAttribute('aria-label', '界面刷新频率：' + txt);
    }
    $$('.switch[data-collect]').forEach(function (sw) {
      var key = sw.dataset.collect;
      var on = key === 'wake_hdd'
        ? !!(s.collect && s.collect.wake_hdd)
        : !(s.collect && s.collect[key] === false);
      if (sw.classList.contains('on') !== on) sw.classList.toggle('on', on);
      setAttrIf(sw, 'aria-checked', on ? 'true' : 'false');
      if (sw.disabled !== admin) sw.disabled = admin;
      var swTip = admin ? '需要管理员权限才能修改' : '';
      if (sw.title !== swTip) sw.title = swTip;
    });
    $$('[data-clear]').forEach(function (btn) {
      var local = btn.dataset.clear === 'local';
      var dis = !local && admin;
      if (btn.disabled !== dis) btn.disabled = dis;
      var clearTip = (!local && admin) ? '需要管理员权限' : '';
      if (btn.title !== clearTip) btn.title = clearTip;
    });
    var prof = s.alert_profile === 'standard' ? 'standard' : 'quiet';
    var profGroup = byId('setProfile');
    if (profGroup) {
      $$('.rseg-btn', profGroup).forEach(function (b) {
        var on = (b.dataset.profile || 'quiet') === prof;
        if (b.classList.contains('on') !== on) b.classList.toggle('on', on);
        setAttrIf(b, 'aria-checked', on ? 'true' : 'false');
        if (b.disabled !== admin) b.disabled = admin;
        var bTip = admin ? '需要管理员权限才能修改' : '';
        if (b.title !== bTip) b.title = bTip;
      });
    }
    renderRuleEditor();
    renderWatchAliasBox();
    renderIgnoredSvcBox();
    if (state.settingsPane === 'notify' && state.notify) renderNotify();
  }

  // ---------- 设置 · 数据占用（统计） ----------

  function loadDataStats(force) {
    var now = Date.now();
    if (!force && state.dataStats && (now - state.dataStatsAt) < 10000) {
      renderDataStats();
      return;
    }
    if (state.dataStatsLoading) return;
    state.dataStatsLoading = true;
    state.dataStatsError = '';
    if (!state.dataStats) renderDataStats();
    api('api/data/stats').then(function (res) {
      state.dataStatsLoading = false;
      state.dataStats = res;
      state.dataStatsAt = Date.now();
      state.dataStatsError = '';
      renderDataStats();
    }).catch(function (err) {
      state.dataStatsLoading = false;
      state.dataStatsError = (err && err.message) || '请求失败';
      renderDataStats();
    });
  }

  function dataStatsGroup(groupKey) {
    var ds = state.dataStats;
    if (!ds || !ds.groups) return null;
    for (var i = 0; i < ds.groups.length; i++) if (ds.groups[i].key === groupKey) return ds.groups[i];
    return null;
  }

  function dataStatsTable(groupKey, tableKey) {
    var g = dataStatsGroup(groupKey);
    if (!g || !g.tables) return null;
    for (var i = 0; i < g.tables.length; i++) if (g.tables[i].key === tableKey) return g.tables[i];
    return null;
  }

  function dataSpanText(first, last) {
    if (first == null && last == null) return '';
    if (first == null || last == null || Number(first) === Number(last)) {
      return fmtDateTime(first != null ? first : last);
    }
    return fmtDateTime(first) + ' – ' + fmtDateTime(last);
  }

  function fmtRowCount(n) {
    var x = Number(n || 0);
    if (!isFinite(x)) return '0';
    try { return x.toLocaleString(); } catch (e) { return String(x); }
  }

  function renderDataStats() {
    var host = byId('dataStats');
    if (!host) return;
    var ds = state.dataStats;
    var html = '';
    if (!ds) {
      if (state.dataStatsError) {
        html = '<div class="data-err"><span>读取失败：' + esc(state.dataStatsError) + '</span>' +
          '<button type="button" class="sbtn" data-data-retry="1">重试</button></div>';
      } else {
        html = '<div class="gh-empty">正在读取本机数据占用…</div>';
      }
      if (host._html !== html) { host._html = html; host.innerHTML = html; }
      return;
    }
    var totals = ds.totals || {};
    var dbTotal = Number(totals.db_bytes || 0) + Number(totals.wal_bytes || 0) + Number(totals.shm_bytes || 0);
    var mode = String(ds.journal_mode || '').toUpperCase();
    var engine = (ds.engine || 'SQLite') + (mode ? ' · ' + mode : '');
    if (state.dataStatsError) {
      html += '<div class="data-err"><span>更新失败：' + esc(state.dataStatsError) + '，显示的是上一次读取结果</span>' +
        '<button type="button" class="sbtn" data-data-retry="1">重试</button></div>';
    }
    html += '<div class="dsum">' +
      '<span class="dsum-k">本机数据总占用</span>' +
      '<div class="dsum-v"><b>' + esc(fmtBytes(totals.bytes || 0)) + '</b><em>' + esc(engine) + '</em></div>' +
      '<div class="dsum-files">' +
        '<div class="dsum-file"><span>SQLite 数据库（主库 + WAL）</span><b>' + esc(fmtBytes(dbTotal)) + '</b></div>' +
        '<div class="dsum-file"><span>运行日志（' + Number(totals.log_files || 0) + ' 个文件）</span><b>' +
          esc(fmtBytes(totals.log_bytes || 0)) + '</b></div>' +
      '</div>' +
      '<p class="dsum-sub ssline"><span>主库 ' + esc(fmtBytes(totals.db_bytes || 0)) + ' · WAL ' +
        esc(fmtBytes(totals.wal_bytes || 0)) + '</span>' +
        '<span>只统计应用自己的数据库与日志，不含 NAS 上的其它数据</span></p>' +
      '</div>';
    (ds.groups || []).forEach(function (g) {
      var sum = fmtRowCount(g.rows) + ' 条';
      if (g.bytes != null) sum += ' · ' + fmtBytes(g.bytes);
      html += '<div class="datagroup">' +
        '<div class="dg-head"><b>' + esc(g.label || g.key) + '</b><span>' + esc(sum) + '</span></div>';
      (g.tables || []).forEach(function (t) {
        var meta = '<b>' + esc(fmtRowCount(t.rows)) + '</b> 条';
        if (t.bytes != null) meta += '<em>' + esc(fmtBytes(t.bytes)) + '</em>';
        var span = dataSpanText(t.first_ts, t.last_ts);
        var sub = t.retention || '';
        if (span) sub += (sub ? ' · ' : '') + '时间跨度 ' + span;
        else if (!t.rows) sub += (sub ? ' · ' : '') + '暂无数据';
        html += '<div class="dg-row">' +
          '<div class="dg-name"><b>' + esc(t.label || t.key) + '</b>' +
          (sub ? '<span>' + esc(sub) + '</span>' : '') + '</div>' +
          '<div class="dg-meta">' + meta + '</div>' +
          '</div>';
      });
      html += '</div>';
    });
    if (ds.dbstat === false) {
      html += '<p class="datanote">当前运行环境不支持按表统计大小，因此只显示条数与时间跨度，不估算</p>';
    } else {
      html += '<p class="datanote ssline"><span>表大小按 SQLite 页统计（含索引），与数据库文件总大小略有差异</span>' +
        '<span>条数为当前保留期内记录</span></p>';
    }
    if (host._html !== html) {
      host._html = html;
      host.innerHTML = html;
    }
  }

  function dataClearNote(scope) {
    var ds = state.dataStats;
    if (!ds) return '';
    if (scope === 'alerts') {
      var ev = dataStatsTable('alerts', 'alert_events');
      var g = dataStatsGroup('alerts');
      if (!ev) return '';
      var note = '当前有 ' + fmtRowCount(ev.rows) + ' 条告警记录';
      if (g && g.bytes != null) note += '（分类合计 ' + fmtBytes(g.bytes) + '）';
      return note;
    }
    if (scope === 'history') {
      var gh = dataStatsGroup('history');
      if (!gh) return '';
      var rows = 0;
      (gh.tables || []).forEach(function (t) {
        if (t.key !== 'meta') rows += Number(t.rows || 0);
      });
      var note2 = '当前有 ' + fmtRowCount(rows) + ' 条历史与聚合记录';
      if (gh.bytes != null) note2 += '（分类合计 ' + fmtBytes(gh.bytes) + '）';
      return note2;
    }
    if (scope === 'events') {
      var se = dataStatsTable('events', 'system_events');
      if (!se) return '';
      return '当前有 ' + fmtRowCount(se.rows) + ' 条系统事件';
    }
    if (scope === 'notify') {
      var nl = dataStatsTable('notify', 'notify_log');
      var nj = dataStatsTable('notify', 'notify_jobs');
      if (!nl && !nj) return '';
      return '当前有 ' + fmtRowCount(nl ? nl.rows : 0) + ' 条通知发送记录与 ' +
        fmtRowCount(nj ? nj.rows : 0) + ' 条通知任务';
    }
    return '';
  }

  function renderAbout(ctx) {
    setText('aboutVersion', ctx.snap.version || '0.6.35');
    var bits = [];
    if (ctx.host.cpu_model) bits.push(ctx.host.cpu_model);
    if (ctx.host.cores || ctx.host.threads) bits.push((ctx.host.cores || 0) + ' 核 ' + (ctx.host.threads || 0) + ' 线程');
    if (ctx.host.mem_total) bits.push(fmtBytes(ctx.host.mem_total));
    setText('aboutDevice', bits.length ? bits.join(' · ') : '—');
    setText('aboutOsVal', osDisplayName(ctx.host));
    var osSub = ctx.host.fnos_version
      ? ('fnOS ' + ctx.host.fnos_version + ' · 底层 ' + (ctx.host.os_name || '—'))
      : '暂未获取 fnOS 版本号';
    setText('aboutOs', osSub);
  }

  function putSettings(patch) {
    if (state.admin === false) return Promise.reject(new Error('需要管理员权限才能修改设置'));
    state.settingsPending = true;
    return api('api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch)
    }).then(function (res) {
      state.settingsPending = false;
      if (res && res.settings) {
        state.settings = res.settings;
        if (Date.now() < (state.themeGuardUntil || 0)) state.settings.theme = currentTheme();
        else adoptServerTheme(state.settings.theme);
      }
      state.settingsGuardUntil = Date.now() + 6000;
      if (res && res.admin !== undefined) state.admin = !!res.admin;
      renderSettingsState();
      nudgeSnapshot();
      return res;
    }, function (err) {
      state.settingsPending = false;
      if (err && err.status === 403) state.admin = false;
      renderSettingsState();
      throw err;
    });
  }

  // ---------- 通用弹框 / 权限说明 / 数据管理 ----------

  function openDialog(opts) {
    opts = opts || {};
    dialogEl = dialogEl || byId('dialog');
    if (!dialogEl) return;
    rememberFocus('dialog');
    confirmAction = typeof opts.onConfirm === 'function' ? opts.onConfirm : null;
    setText('dialogTitle', opts.title || '请确认');
    setHTML('dialogBody', opts.html || '');
    var actions = byId('dialogActions');
    if (actions) {
      var btns = [];
      if (opts.cancelLabel !== null) {
        btns.push('<button type="button" class="btn" data-dialog-cancel="1">' + esc(opts.cancelLabel || '取消') + '</button>');
      }
      btns.push('<button type="button" class="btn ' + (opts.danger ? 'danger' : 'primary') +
        '" data-dialog-confirm="1">' + esc(opts.confirmLabel || '确定') + '</button>');
      actions.innerHTML = btns.join('');
    }
    state.dialogOpen = true;
    dialogEl.hidden = false;
    requestAnimationFrame(function () { dialogEl.classList.add('on'); });
    focusInto(dialogEl);
  }

  function closeDialog() {
    if (!state.dialogOpen || !dialogEl) return;
    state.dialogOpen = false;
    confirmAction = null;
    dialogEl.classList.remove('on');
    setTimeout(function () { if (!state.dialogOpen && dialogEl) dialogEl.hidden = true; }, 240);
    restoreFocus('dialog');
  }

  function openPermInfo() {
    openDialog({
      title: '权限说明：可读取项与需系统权限项',
      html: '<p>Maibo 以普通应用账号运行，读取系统提供的信息，不申请 root 提权</p>' +
        '<ul>' +
        '<li><b>硬盘 SMART（健康 / 寿命 / 通电时长 / 坏道计数）</b>：读取硬盘 SMART 需要系统级权限，SATA 的 ATA 透传与 NVMe 管理命令都被系统内核限制为特权操作<br>' +
        'Maibo 以普通应用账号运行，不申请 root，也不通过 sudo / setuid 提权，因此当前无法读取；存储页与磁盘详情里对应项显示「— · 需要系统权限」，不会猜测或补 0<br>' +
        '温度来自系统温度传感器，读写与繁忙度来自系统磁盘统计，仍然可用</li>' +
        '<li><b>当前查看方式</b>：可在飞牛 fnOS 自带的存储管理中查看硬盘健康与通电信息（具体入口以你的系统版本为准）<br>' +
        '本页继续显示阵列、成员状态、每块磁盘的读写、温度与繁忙度</li>' +
        '<li><b>关于授权</b>：飞牛应用规范要求长期服务以普通应用账号运行（root 服务不能上架应用中心），界面里也没有单独开启它的开关<br>' +
        'Maibo 以普通应用账号运行、不提权；若平台以后提供可选的授权方式，会在本说明和存储页写明，并需要你确认后才会申请</li>' +
        '<li><b>应用磁盘读写</b>：通过系统分配的容器组查询容器引擎，存储页可显示运行中容器的读写速度<br>' +
        '逐进程 / 逐服务的磁盘读写需要系统权限，本版本不读取，因此系统侧只给出「系统与其它进程（估算）」这一行（按磁盘总量减去容器合计），不能定位到具体服务</li>' +
        '<li><b>风扇转速</b>：飞牛 fnOS 把风扇转速放在平台内部管理，系统接口里没有；应用不读取平台内部管理接口，所以显示「—」</li>' +
        '<li><b>受影响的功能</b>：「硬盘健康」告警在 SMART 无法读取时不触发、不误报，其余监控不受影响</li>' +
        '</ul>' +
        '<p class="dl-note">不申请 root 权限的原因：飞牛应用规范要求长期服务以普通应用账号运行，长期以 root 运行的服务无法上架应用中心；提高权限也会扩大可读取范围<br>因此当前不申请提权，无法读取的项如实显示「—」</p>',
      confirmLabel: '关闭',
      cancelLabel: null,
      onConfirm: null
    });
  }

  var CLEAR_CONFIRM = {
    alerts: {
      title: '清空告警记录', confirm: '清空告警记录', danger: true,
      html: '<p>将删除本机全部告警记录、每日计数、已读记录，以及处置状态（已处理 / 长期关注）与稍后提醒</p>' +
        '<p>不影响历史采样与实时读数；执行后无法恢复</p>'
    },
    history: {
      title: '清空历史采样', confirm: '清空历史采样', danger: true,
      html: '<p>将删除全部原始采样、分钟聚合、小时与日聚合、逐传感器温度历史、进程历史，以及容量趋势与历史图表数据；「今日」统计与累计观测会一并清零，进程历史曲线从头开始</p>' +
        '<p>实时读数不受影响；执行后无法恢复</p>'
    },
    events: {
      title: '清空系统事件', confirm: '清空系统事件', danger: true,
      html: '<p>将删除告警触发 / 升级 / 恢复、系统重启、阵列状态变化与容器事件（启动 / 停止 / 重启 / 内存耗尽 / 健康状态变化）的记录，「最近变化」会一并清空</p>' +
        '<p>不影响告警记录与历史采样；执行后无法恢复</p>'
    },
    notify: {
      title: '清空通知记录', confirm: '清空通知记录', danger: true,
      html: '<p>将删除本机全部通知发送记录与待发送 / 已完成的通知任务（待发送任务被删除后不会再推送）</p>' +
        '<p>不影响告警记录、系统事件与已保存的渠道设置；执行后无法恢复</p>'
    },
    reads: {
      title: '全部标为未读', confirm: '标为未读', danger: false,
      html: '<p>让通知中心与告警记录重新显示为未读状态，便于再次查看</p>'
    },
    local: {
      title: '重置本机显示偏好', confirm: '重置偏好', danger: false,
      html: '<p>存储页显示模式、告警范围、每页条数、传感曲线显隐与引导标记会恢复默认，随后页面重新加载</p>' +
        '<p>不影响服务端设置、告警记录与历史采样</p>'
    }
  };
  var defaultsPending = false;

  function openClearConfirm(scope) {
    var conf = CLEAR_CONFIRM[scope];
    if (!conf) return;
    if (scope !== 'local' && state.admin === false) {
      showFlash('需要管理员权限才能执行该操作');
      return;
    }
    var note = dataClearNote(scope);
    openDialog({
      title: conf.title,
      html: conf.html + (note ? '<p class="dl-note">' + esc(note) + '</p>' : ''),
      confirmLabel: conf.confirm,
      danger: conf.danger,
      onConfirm: function () {
        if (scope === 'local') clearLocalPrefs();
        else performDataClear(scope);
      }
    });
  }

  function markAllUnreadLocal() {
    function each(list) {
      if (!list || !list.length) return;
      list.forEach(function (it) {
        if (!it) return;
        it.read = false;
        it.read_at = null;
      });
    }
    each(state.notifs && state.notifs.items);
    if (state.snapshot && state.snapshot.alerts) {
      each(state.snapshot.alerts.attention);
      each(state.snapshot.alerts.worth);
      each(state.snapshot.alerts.recent);
    }
    if (state.alerts) {
      each(state.alerts.events);
      each(state.alerts.attention);
      each(state.alerts.worth);
    }
  }

  // 清理告警 / 系统事件 / 历史采样后，回看（与时段规律）缓存一并失效；
  // 概览可见时立即重读，避免清空后仍显示旧曲线与旧事件
  function invalidateBaselineCaches(includeProfile) {
    state.replay = null;
    state.replayAt = 0;
    state.replayError = '';
    state.replayLoading = false;
    state.replayCache = {};
    state.replayPending = '';
    if (includeProfile) {
      state.profile = null;
      state.profileAt = 0;
      state.profileError = '';
      state.profileLoading = false;
    }
    if (state.currentPage === 'overview') {
      renderBaseline();
      ensureBaselineData(true);
    }
  }

  function performDataClear(scope) {
    if (state.admin === false) {
      showFlash('需要管理员权限才能清理数据');
      return;
    }
    api('api/data/clear', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: scope })
    }).then(function (res) {
      if (scope === 'alerts') {
        state.alerts = null;
        state.alertsAt = 0;
        state.attention = [];
        state.heatmap = null;
        state.heatmapYear = null;
        state.heatmapAt = 0;
        state.heatLoading = false;
        heatToken++;
        state.popupShown = {};
        state.unreadCount = 0;
        state.unreadAt = Date.now();
        state.notifs = { items: [], total: 0, unread_count: 0, has_more: false };
        clearHTMLCache(['alertRows', 'alertRules']);
        if (state.snapshot && state.snapshot.alerts) {
          state.snapshot.alerts.attention = [];
          state.snapshot.alerts.worth = [];
          state.snapshot.alerts.recent = [];
          if (state.snapshot.alerts.summary) {
            state.snapshot.alerts.summary.total = 0;
            state.snapshot.alerts.summary.ongoing = 0;
            state.snapshot.alerts.summary.last_24h = 0;
            state.snapshot.alerts.summary.worth_count = 0;
            state.snapshot.alerts.summary.last_event_ts = null;
          }
        }
        updateBellUnread(0);
        alertsToken++;
        state.alertsLoading = false;
        maybeLoadAlerts(true);
        if (state.currentPage === 'alerts') loadHeatmap(null, true);
        invalidateBaselineCaches(false);
        nudgeSnapshot();
        showFlash('告警记录已清空');
      } else if (scope === 'history') {
        state.history = null;
        state.historyAt = 0;
        state.historyLoading = false;
        historyToken++;
        drawMicroCharts(false);
        drawHeroCharts();
        loadHistory(state.historyRange);
        invalidateBaselineCaches(true);
        nudgeSnapshot();
        showFlash('历史采样已清空，趋势图重新开始积累');
      } else if (scope === 'events') {
        if (state.snapshot && state.snapshot.judgment) state.snapshot.judgment.recent_changes = [];
        invalidateBaselineCaches(false);
        nudgeSnapshot();
        showFlash('系统事件已清空');
      } else if (scope === 'notify') {
        state.notifyLog = null;
        state.notifyLogAt = 0;
        state.notifyLogError = '';
        state.notifyLogPage = 1;
        if (state.notify) {
          state.notify.pending_jobs = 0;
          state.notify.total_jobs = 0;
        }
        if (settingsOpen && state.settingsPane === 'notify') {
          renderNotify();
          loadNotifyLog(true);
        }
        showFlash('通知记录已清空');
      } else if (scope === 'reads') {
        var un = (res && res.result && res.result.unread_count != null) ? Number(res.result.unread_count) : 0;
        state.unreadCount = Math.max(0, un);
        state.unreadAt = Date.now();
        markAllUnreadLocal();
        state.alerts = null;
        state.alertsAt = 0;
        if (state.notifs) state.notifs.unread_count = state.unreadCount;
        updateBellUnread(state.unreadCount);
        if (state.notifOpen) loadNotifications(true);
        alertsToken++;
        state.alertsLoading = false;
        maybeLoadAlerts(true);
        nudgeSnapshot();
        showFlash('已全部标为未读');
      }
      state.dataStatsAt = 0;
      if (state.dataStats && settingsOpen && state.settingsPane === 'data') loadDataStats(true);
    }).catch(function (err) {
      if (err && err.status === 403) state.admin = false;
      renderSettingsState();
      showFlash((err && err.message) || '清理失败');
    });
  }

  function clearLocalPrefs() {
    ['maibo-storage-mode', 'maibo-alert-range', 'maibo-alert-page-size', SENS_VIS_KEY, ONBOARD_KEY].forEach(function (k) {
      try { localStorage.removeItem(k); } catch (e) {}
    });
    showFlash('本机显示偏好已重置，正在重新加载…');
    setTimeout(function () { try { location.reload(); } catch (e) {} }, 450);
  }

  function restoreDefaults() {
    if (state.admin === false) {
      showFlash('需要管理员权限才能修改设置');
      return;
    }
    if (defaultsPending) return;
    defaultsPending = true;
    var defBtn = $('[data-clear="defaults"]');
    if (defBtn) defBtn.disabled = true;
    state.settingsPending = true;
    api('api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        refresh_interval: 2,
        alert_profile: 'quiet',
        theme: 'light',
        collect: { sensors: true, containers: true, smart: true, history: true, process_history: true, wake_hdd: false },
        watchlist: [],
        aliases: {},
        ignored_services: [],
        rule_overrides: {}
      })
    }).then(function (res) {
      defaultsPending = false;
      state.settingsPending = false;
      if (res && res.settings) state.settings = res.settings;
      state.settingsGuardUntil = Date.now() + 6000;
      if (res && res.settings) adoptServerTheme(res.settings.theme, { force: true });
      state.rulesDirty = false;
      state.rules = null;
      renderSettingsState();
      loadRulesMeta();
      nudgeSnapshot();
      showFlash('设置已恢复默认');
    }).catch(function (err) {
      defaultsPending = false;
      state.settingsPending = false;
      if (err && err.status === 403) state.admin = false;
      renderSettingsState();
      showFlash((err && err.message) || '恢复默认失败');
    });
  }

  // ---------- 设置 · 通知（外部渠道，0.3.0） ----------

  function notifyChannelLabel(ch) {
    var labels = (state.notify && state.notify.labels && state.notify.labels.channels) || null;
    if (labels && labels[ch]) return labels[ch];
    if (ch === 'feishu') return '飞书机器人';
    if (ch === 'email') return '邮件';
    if (ch === 'webhook') return '通用 Webhook';
    return ch || '';
  }

  function notifyBaseDraft() {
    var n = state.notify || {};
    var ch = n.channels || {};
    var fe = ch.feishu || {};
    var em = ch.email || {};
    var wh = ch.webhook || {};
    return {
      min_severity: n.min_severity || 'severe',
      recovered: n.recovered !== false,
      channels: {
        feishu: { enabled: !!fe.enabled },
        email: {
          enabled: !!em.enabled,
          host: em.host || '',
          port: em.port || 465,
          security: em.security === 'starttls' ? 'starttls' : 'ssl',
          sender: em.sender || '',
          recipients: em.recipients || ''
        },
        webhook: { enabled: !!wh.enabled }
      },
      secrets: {
        feishu: { webhook_url: '', secret: '' },
        email: { username: '', password: '' },
        webhook: { url: '', secret: '' }
      }
    };
  }

  function notifyDraft() {
    if (!state.notifyDraft) state.notifyDraft = notifyBaseDraft();
    return state.notifyDraft;
  }

  // 常用邮箱 SMTP 预设：只负责填入服务器 / 端口 / 加密方式，账号与密码仍需用户填写
  var EMAIL_PRESETS = {
    qq: { label: 'QQ 邮箱', host: 'smtp.qq.com', port: 465, security: 'ssl' },
    '163': { label: '网易 163 邮箱', host: 'smtp.163.com', port: 465, security: 'ssl' },
    '126': { label: '网易 126 邮箱', host: 'smtp.126.com', port: 465, security: 'ssl' },
    gmail: { label: 'Gmail', host: 'smtp.gmail.com', port: 587, security: 'starttls' },
    icloud: { label: 'iCloud 邮箱', host: 'smtp.mail.me.com', port: 587, security: 'starttls' },
    outlook: { label: 'Outlook / Microsoft 365', host: 'smtp.office365.com', port: 587, security: 'starttls' },
    exmail: { label: '腾讯企业邮箱', host: 'smtp.exmail.qq.com', port: 465, security: 'ssl' },
    aliyun: { label: '阿里企业邮箱', host: 'smtp.qiye.aliyun.com', port: 465, security: 'ssl' }
  };
  var EMAIL_PRESET_ORDER = ['custom', 'qq', '163', '126', 'gmail', 'icloud', 'outlook', 'exmail', 'aliyun'];

  function emailPresetKey(host) {
    var h = String(host || '').trim().toLowerCase();
    if (!h) return 'custom';
    for (var k in EMAIL_PRESETS) {
      if (Object.prototype.hasOwnProperty.call(EMAIL_PRESETS, k) && EMAIL_PRESETS[k].host === h) return k;
    }
    return 'custom';
  }

  function notifySecurityPopHtml() {
    var d = notifyDraft();
    var cur = d.channels.email.security === 'starttls' ? 'starttls' : 'ssl';
    return '<div class="pick-list dd-list">' + [['ssl', 'SSL/TLS'], ['starttls', 'STARTTLS']].map(function (o) {
      var on = cur === o[0];
      return '<button type="button" class="dd-opt' + (on ? ' on' : '') + '" role="option" aria-selected="' +
        (on ? 'true' : 'false') + '" data-pick-val="' + o[0] + '">' +
        '<span class="dd-opt-main"><b>' + o[1] + '</b></span>' +
        '<span class="dd-check" aria-hidden="true"><svg class="ic" aria-hidden="true"><use href="#i-check"/></svg></span>' +
        '</button>';
    }).join('') + '</div>';
  }

  function notifyPresetPopHtml() {
    var d = notifyDraft();
    var cur = emailPresetKey(d.channels.email.host);
    return '<div class="pick-list dd-list">' + EMAIL_PRESET_ORDER.map(function (k) {
      var label = k === 'custom' ? '其他邮箱（手动填写）' : EMAIL_PRESETS[k].label;
      var on = cur === k;
      return '<button type="button" class="dd-opt' + (on ? ' on' : '') + '" role="option" aria-selected="' +
        (on ? 'true' : 'false') + '" data-pick-val="' + esc(k) + '">' +
        '<span class="dd-opt-main"><b>' + esc(label) + '</b></span>' +
        '<span class="dd-check" aria-hidden="true"><svg class="ic" aria-hidden="true"><use href="#i-check"/></svg></span>' +
        '</button>';
    }).join('') + '</div>';
  }

  function applyEmailPreset(key) {
    applyFormToDraft();
    var d = notifyDraft();
    if (!d.channels.email) d.channels.email = {};
    if (key === 'custom') {
      // 其他邮箱：原本就是手动填写的服务器时不覆盖；从预设切过来时清空服务器回到手动填写
      if (emailPresetKey(d.channels.email.host) === 'custom') return;
      d.channels.email.host = '';
      d.channels.email.port = 465;
      d.channels.email.security = 'ssl';
    } else if (EMAIL_PRESETS[key]) {
      d.channels.email.host = EMAIL_PRESETS[key].host;
      d.channels.email.port = EMAIL_PRESETS[key].port;
      d.channels.email.security = EMAIL_PRESETS[key].security;
    } else {
      return;
    }
    markNotifyDirty();
    renderNotify(true);
    saveNotify();
  }

  function applyFormToDraft() {
    var d = notifyDraft();
    var host = byId('notifyBody');
    if (!host) return d;
    var sev = $('#notifySev .rseg-btn.on', host);
    if (sev && sev.dataset.notifySev) d.min_severity = sev.dataset.notifySev;
    var rec = $('[data-notify-recovered]', host);
    if (rec) d.recovered = rec.classList.contains('on');
    $$('[data-notify-enabled]', host).forEach(function (sw) {
      var k = sw.dataset.notifyEnabled;
      if (d.channels[k]) d.channels[k].enabled = sw.classList.contains('on');
    });
    $$('[data-notify-input]', host).forEach(function (el) {
      var path = el.dataset.notifyInput || '';
      var parts = path.split('.');
      if (parts.length !== 3) return;
      var grp = parts[0], ch = parts[1], fld = parts[2];
      if (grp === 'channels' && d.channels[ch]) {
        if (fld === 'port') d.channels[ch].port = Number(el.value) || 0;
        else d.channels[ch][fld] = el.value;
      } else if (grp === 'secrets' && d.secrets[ch]) {
        d.secrets[ch][fld] = el.value;
      }
    });
    return d;
  }

  function setNotifyState(text, isErr) {
    var el = byId('notifyState');
    if (!el) return;
    if (notifyStateTimer) { clearTimeout(notifyStateTimer); notifyStateTimer = 0; }
    el.textContent = text || '';
    el.classList.toggle('is-err', !!isErr);
    el.hidden = !text;
    if (text && !isErr && text !== '正在保存…') {
      notifyStateTimer = setTimeout(function () {
        notifyStateTimer = 0;
        if (el.textContent === text) { el.textContent = ''; el.hidden = true; }
      }, 2400);
    }
  }

  function markNotifyDirty() {
    state.notifyDirty = true;
    notifySaveRev++;
    setNotifyState('', false);
  }

  function notifyFlushWaiters(ok, err) {
    var waiters = notifySaveWaiters;
    notifySaveWaiters = [];
    waiters.forEach(function (w) {
      if (ok) w.resolve();
      else w.reject(err || new Error('保存失败'));
    });
  }

  function ensureNotifySaved() {
    if (state.admin === false) return Promise.resolve();
    if (!state.notifyDirty && !notifySaveBusy && !notifySaveQueued) return Promise.resolve();
    return new Promise(function (resolve, reject) {
      notifySaveWaiters.push({ resolve: resolve, reject: reject });
      applyFormToDraft();
      if (!notifySaveBusy) saveNotify();
      else notifySaveQueued = true;
    });
  }

  function loadNotify(force) {
    if (!force && state.notify && !state.notifyError && (Date.now() - state.notifyAt) < 15000) {
      renderNotify();
      return;
    }
    if (state.notifyLoading) return;
    state.notifyLoading = true;
    state.notifyError = '';
    if (!state.notify) renderNotify();
    api('api/notify').then(function (res) {
      state.notifyLoading = false;
      state.notify = res;
      state.notifyAt = Date.now();
      state.notifyError = '';
      if (res && res.admin === false) state.admin = false;
      if (!state.notifyDirty) state.notifyDraft = null;
      renderNotify();
      if (res && res.admin) loadNotifyLog(force);
    }).catch(function (err) {
      state.notifyLoading = false;
      state.notifyError = (err && err.message) || '请求失败';
      renderNotify();
    });
  }

  var NOTIFY_LOG_PAGE = 20;

  function loadNotifyLog(force) {
    if (state.notifyLogLoading) return;
    var prev = state.notifyLog;
    var curChannel = state.notifyLogChannel || 'all';
    var curResult = state.notifyLogResult || 'all';
    var page = Math.max(1, Number(state.notifyLogPage) || 1);
    var offset = (page - 1) * NOTIFY_LOG_PAGE;
    var prevCh = (prev && prev.channel) ? prev.channel : 'all';
    var prevRes = (prev && prev.result) ? prev.result : 'all';
    if (!force && prev && (Date.now() - state.notifyLogAt) < 10000
        && prevCh === curChannel && prevRes === curResult
        && Number(prev.offset || 0) === offset) {
      renderNotifyLog();
      return;
    }
    var chParam = curChannel !== 'all' ? '&channel=' + encodeURIComponent(curChannel) : '';
    var resParam = curResult !== 'all' ? '&result=' + encodeURIComponent(curResult) : '';
    state.notifyLogLoading = true;
    state.notifyLogError = '';
    renderNotifyLog();
    api('api/notify/log?limit=' + NOTIFY_LOG_PAGE + '&offset=' + offset + chParam + resParam).then(function (res) {
      state.notifyLogLoading = false;
      if (res && !((res.items || []).length) && Number(res.total || 0) > 0 && offset > 0) {
        // 当前页超出范围（记录被清理或筛选变化）：回到最后一页
        state.notifyLogPage = Math.max(1, Math.ceil(Number(res.total || 0) / NOTIFY_LOG_PAGE));
        loadNotifyLog(true);
        return;
      }
      state.notifyLog = res;
      state.notifyLogAt = Date.now();
      state.notifyLogError = '';
      renderNotifyLog();
    }).catch(function (err) {
      state.notifyLogLoading = false;
      state.notifyLogError = (err && err.message) || '请求失败';
      renderNotifyLog();
    });
  }

  function notifyLogSummaryText(lg) {
    var bits = [];
    if (!lg) {
      bits.push(state.notifyLogError ? '读取失败' : '正在读取…');
    } else {
      var allTotal = lg.all_total != null ? Number(lg.all_total) : Number(lg.total || 0);
      bits.push('共 ' + allTotal + ' 条');
      var latest = lg.latest;
      if (latest && latest.ts != null) {
        bits.push('最新：' + (latest.ok ? '已发送' : '发送失败') + '（' +
          (latest.channel_label || notifyChannelLabel(latest.channel)) + '，' + fmtDateTime(latest.ts) + '）');
      }
    }
    var pending = Number((state.notify && state.notify.pending_jobs) || 0);
    if (pending > 0) bits.push('待发送 ' + pending + ' 条');
    return bits.join(' · ');
  }

  function notifyLogFiltersHtml() {
    var defs = [
      ['data-notify-log-channel', state.notifyLogChannel || 'all', '按渠道筛选', [
        ['all', '全部渠道'], ['feishu', '飞书'], ['email', '邮件'], ['webhook', 'Webhook']]],
      ['data-notify-log-result', state.notifyLogResult || 'all', '按结果筛选', [
        ['all', '全部结果'], ['ok', '已发送'], ['fail', '发送失败']]]
    ];
    return defs.map(function (def) {
      var attr = def[0], cur = def[1];
      return '<div class="nlog-filter-row" role="group" aria-label="' + def[2] + '">' +
        def[3].map(function (opt) {
          var on = cur === opt[0];
          return '<button type="button" class="nlog-chip' + (on ? ' on' : '') + '" ' + attr + '="' + opt[0] +
            '" aria-pressed="' + (on ? 'true' : 'false') + '">' + esc(opt[1]) + '</button>';
        }).join('') + '</div>';
    }).join('');
  }

  function renderNotifyLog() {
    var host = byId('notifyLog');
    if (!host) return;
    var html = '';
    var lg = state.notifyLog;
    var sumEl = byId('notifyLogSummary');
    if (sumEl) {
      var sumTxt = notifyLogSummaryText(lg);
      if (sumEl.textContent !== sumTxt) sumEl.textContent = sumTxt;
    }
    var filtersEl = byId('notifyLogFilters');
    if (filtersEl) {
      var fh = notifyLogFiltersHtml();
      if (filtersEl._html !== fh) {
        filtersEl._html = fh;
        replaceHTML(filtersEl, fh);
      }
    }
    var filtered = (state.notifyLogChannel && state.notifyLogChannel !== 'all') ||
      (state.notifyLogResult && state.notifyLogResult !== 'all');
    var rangeEl = byId('notifyLogRange');
    if (rangeEl) {
      if (lg) {
        var totalNow = Number(lg.total || 0);
        var itemsNow = lg.items || [];
        var start = itemsNow.length ? (Number(lg.offset || 0) + 1) : 0;
        var end = Number(lg.offset || 0) + itemsNow.length;
        rangeEl.textContent = totalNow > 0
          ? ('第 ' + start + '–' + end + ' 条，共 ' + totalNow + ' 条' + (filtered ? '（已筛选）' : ''))
          : (filtered ? '没有符合条件的记录' : '');
      } else {
        rangeEl.textContent = '';
      }
    }
    if (!lg) {
      if (state.notifyLogError) {
        html = '<div class="data-err"><span>读取发送记录失败：' + esc(state.notifyLogError) + '</span>' +
          '<button type="button" class="sbtn" data-notify-log-refresh="1">重试</button></div>';
      } else {
        html = '<div class="gh-empty">正在读取发送记录…</div>';
      }
    } else {
      if (state.notifyLogError) {
        html += '<div class="data-err"><span>更新失败：' + esc(state.notifyLogError) + '，显示的是上一次结果</span>' +
          '<button type="button" class="sbtn" data-notify-log-refresh="1">重试</button></div>';
      }
      var items = lg.items || [];
      if (!items.length) {
        html += '<div class="gh-empty">' + (filtered
          ? '没有符合筛选条件的发送记录 <button type="button" class="link" data-notify-log-clear-filter="1">清除筛选</button>'
          : '暂无发送记录') + '</div>';
      } else {
        items.forEach(function (it) {
          var chLabel = it.channel_label || notifyChannelLabel(it.channel);
          var actLabel = it.action_label || it.action || '';
          var isTest = it.kind === 'test';
          var head = chLabel + ' · ' + actLabel + (isTest ? '' : (it.title ? ' · ' + it.title : ''));
          var subBits = [];
          if (isTest) {
            if (it.title) subBits.push(it.title);
          } else {
            subBits.push(it.kind_label || '告警');
          }
          if (it.subject) subBits.push(it.subject);
          if (it.error) subBits.push(it.error);
          var sub = subBits.join(' · ');
          var inner = '<span class="' + (it.ok ? 'nlog-ok' : 'nlog-fail') + '">' + (it.ok ? '已发送' : '发送失败') + '</span>' +
            '<span class="nlog-main"><b>' + esc(head) + '</b>' + (sub ? '<span>' + esc(sub) + '</span>' : '') + '</span>' +
            '<span class="nlog-time">' + esc(fmtDateTime(it.ts)) + '</span>';
          if (it.event_id != null && it.event_id !== '') {
            html += '<button type="button" class="nlog-row is-link" data-notify-log-event="' + esc(it.event_id) +
              '" title="查看对应告警详情">' + inner + '</button>';
          } else {
            html += '<div class="nlog-row">' + inner + '</div>';
          }
        });
        var total = lg.total != null ? Number(lg.total) : items.length;
        var page = Math.max(1, Number(state.notifyLogPage) || 1);
        var pages = Math.max(1, Math.ceil(total / NOTIFY_LOG_PAGE));
        if (total > 0) {
          html += '<div class="nlog-pager">' +
            '<button type="button" class="sbtn" data-notify-log-page="prev"' + (page <= 1 || state.notifyLogLoading ? ' disabled' : '') + '>上一页</button>' +
            '<span class="nlog-pageinfo">第 ' + page + ' / ' + pages + ' 页</span>' +
            '<button type="button" class="sbtn" data-notify-log-page="next"' + (page >= pages || state.notifyLogLoading ? ' disabled' : '') + '>下一页</button>' +
            '</div>';
        }
      }
    }
    if (host._html !== html) {
      host._html = html;
      replaceHTML(host, html);
    }
  }

  function renderNotify(force) {
    var host = byId('notifyBody');
    if (!host) return;
    // 正在编辑时绝不整块重建表单，避免 2 秒轮询吞掉输入与焦点
    if (!force && state.notifyDirty && host._built) {
      renderNotifyLog();
      return;
    }
    var prevLogDetails = $('#notifyLogDetails', host);
    if (prevLogDetails) state.notifyLogOpen = !!prevLogDetails.open;
    var html = '';
    if (!state.notify) {
      if (state.notifyError) {
        html = '<div class="data-err"><span>读取通知设置失败：' + esc(state.notifyError) + '</span>' +
          '<button type="button" class="sbtn" data-notify-retry="1">重试</button></div>';
      } else {
        html = '<div class="gh-empty">正在读取通知设置…</div>';
      }
      if (host._html !== html) { host._html = html; host._built = true; replaceHTML(host, html); }
      return;
    }
    if (!state.notify.admin) {
      html = '<div class="gh-empty">只有管理员可以查看和配置外部通知渠道</div>';
      if (host._html !== html) { host._html = html; host._built = true; replaceHTML(host, html); }
      return;
    }
    var n = state.notify;
    var d = notifyDraft();
    var chans = n.channels || {};
    var fe = chans.feishu || {};
    var em = chans.email || {};
    var wh = chans.webhook || {};
    if (state.notifyError) {
      html += '<div class="data-err"><span>读取通知设置失败：' + esc(state.notifyError) + '</span>' +
        '<button type="button" class="sbtn" data-notify-retry="1">重试</button></div>';
    }
    var sevLabels = { critical: '仅故障', severe: '故障与严重', warning: '全部告警' };
    var sevBtns = ['critical', 'severe', 'warning'].map(function (k) {
      var on = (d.min_severity || 'severe') === k;
      return '<button type="button" class="rseg-btn' + (on ? ' on' : '') + '" role="radio" aria-checked="' +
        (on ? 'true' : 'false') + '" data-notify-sev="' + k + '">' + esc(sevLabels[k]) + '</button>';
    }).join('');
    function sw(attr, on, label) {
      return '<button type="button" class="switch' + (on ? ' on' : '') + '" role="switch" aria-checked="' +
        (on ? 'true' : 'false') + '" aria-label="' + esc(label) + '" ' + attr + '></button>';
    }
    function field(label, inputHtml, wide) {
      return '<label class="nfield' + (wide ? ' nwide' : '') + '"><span>' + esc(label) + '</span>' +
        inputHtml + '</label>';
    }
    function fieldBox(label, inputHtml, wide) {
      return '<div class="nfield' + (wide ? ' nwide' : '') + '"><span>' + esc(label) + '</span>' +
        inputHtml + '</div>';
    }
    function inputBox(type, path, val, ph, extra) {
      return '<span class="rinput"><input type="' + type + '" data-notify-input="' + path + '" value="' +
        esc(val == null ? '' : String(val)) + '" placeholder="' + esc(ph || '') + '" ' +
        (extra || '') + '></span>';
    }
    function pill(configured) {
      return '<span class="pill ' + (configured ? 'ok' : 'no') + '"><i></i>' +
        (configured ? '已配置' : '未配置') + '</span>';
    }
    html += '<div class="nblock">' +
      '<div class="nrow rseg-row">' +
        '<div class="st"><b>推送级别</b><span>达到所选严重程度才推送到外部渠道（默认故障与严重）</span><span>提醒方式为「仅记录」的告警不会推送</span></div>' +
        '<div class="rseg" id="notifySev" role="radiogroup" aria-label="推送级别">' + sevBtns + '</div>' +
      '</div>' +
      '<div class="nrow">' +
        '<div class="st"><b>恢复时通知</b><span>告警恢复时也向已开启的渠道发送一条恢复通知</span></div>' +
        sw('data-notify-recovered="1"', d.recovered !== false, '恢复时通知') +
      '</div>' +
      '</div>';
    // 飞书机器人：一键授权连接为主，群机器人 Webhook 收进折叠区（默认收起）
    var fa = state.feishuAuth || null;
    var feConnected = !!fe.app_set;
    var feAuthActive = !!(fa && (fa.status === 'starting' || fa.status === 'pending'));
    var feAuthFailed = !!(fa && (fa.status === 'denied' || fa.status === 'expired' || fa.status === 'error'));
    var feAuthHtml = '';
    if (fa && fa.status === 'starting') {
      feAuthHtml = '<div class="fauth is-wait" role="status"><div class="fauth-head">' +
        '<span class="fauth-spin" aria-hidden="true"></span><b>正在生成授权链接…</b></div></div>';
    } else if (fa && fa.status === 'pending') {
      var authUrl = fa.verification_uri_complete || '';
      var mins = fa.expires_in ? Math.max(1, Math.ceil(Number(fa.expires_in) / 60)) : 5;
      feAuthHtml = '<div class="fauth is-wait" role="status">' +
        '<div class="fauth-head"><span class="fauth-spin" aria-hidden="true"></span><b>等待在飞书中确认授权…</b></div>' +
        '<div class="fauth-urlbox">' +
          '<input type="text" class="fauth-url" readonly value="' + esc(authUrl) + '" aria-label="飞书授权链接" data-feishu-auth-url="1">' +
          '<button type="button" class="sbtn primary" data-feishu-auth-copy="1">复制链接</button>' +
        '</div>' +
        '<div class="fauth-link">' +
          '<a class="sbtn fauth-open" href="' + esc(authUrl) + '" target="_blank" rel="noopener noreferrer" data-feishu-auth-open="1">打开飞书授权页</a>' +
          '<button type="button" class="sbtn" data-feishu-auth-cancel="1">取消</button>' +
        '</div>' +
        '<span class="fauth-hint ssline"><span>推荐在电脑直接打开；NAS 上不方便打开时，复制上面的链接发到手机或另一台电脑打开</span>' +
        '<span>在飞书里确认后自动完成绑定，无需手动填写 App ID / Secret</span>' +
        '<span>链接约 ' + mins + ' 分钟内有效' + (fa.error ? ' · ' + esc(fa.error) : '') + '</span></span>' +
        '</div>';
    } else if (feAuthFailed) {
      feAuthHtml = '<div class="fauth is-err" role="alert">' +
        '<span>' + esc(fa.error || '飞书授权未完成') + '</span>' +
        '<button type="button" class="sbtn" data-feishu-auth-start="1">重新发起授权</button></div>';
    }
    var feIntro = '';
    if (feConnected) {
      feIntro = '<div class="fauth is-ok"><span class="pill ok"><i></i>已授权</span>' +
        '<span>已通过飞书一键授权连接' + (fe.brand === 'lark' ? '（Lark 国际版）' : '') +
        '，通知会发送到授权账号的飞书私聊</span>' +
        '<button type="button" class="sbtn" data-feishu-auth-start="1"' + (state.feishuBusy ? ' disabled' : '') + '>重新授权</button>' +
        '</div>';
    } else if (!feAuthActive && !feAuthFailed) {
      feIntro = '<div class="fauth-intro">' +
        '<span class="ssline"><span>点击生成飞书授权链接，在飞书确认后自动创建应用机器人并连接</span>' +
        '<span>可复制链接到手机或另一台设备打开，无需填写 App ID / Secret</span></span>' +
        '<button type="button" class="sbtn primary" data-feishu-auth-start="1"' + (state.feishuBusy ? ' disabled' : '') + '>' +
        (state.feishuBusy ? '正在生成链接…' : '一键授权飞书') + '</button></div>';
    }
    var feDocUrl = fe.brand === 'lark'
      ? 'https://open.larksuite.com/document/client-docs/bot-v3/add-custom-bot'
      : 'https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot?lang=zh-CN';
    var feDocText = fe.brand === 'lark'
      ? '如何创建群机器人？查看 Lark 官方文档'
      : '如何创建群机器人？查看飞书官方文档';
    html += '<div class="ncard' + (d.channels.feishu.enabled ? '' : ' is-off') + '">' +
      '<div class="ncard-head">' +
        '<div class="ncard-title"><b>飞书机器人</b><span>' +
        (feConnected ? '已通过飞书一键授权连接，通知发送到授权账号的飞书私聊'
          : '通过飞书一键授权连接，通知发送到你的飞书私聊') +
        '</span><span>也可以用群机器人 Webhook 发送到群聊</span></div>' +
        pill(!!fe.configured) +
        sw('data-notify-enabled="feishu"', !!d.channels.feishu.enabled, '启用飞书机器人') +
      '</div>' +
      feIntro + feAuthHtml +
      '<p class="ndoc ndoc-adv"><a href="' + feDocUrl + '" target="_blank" rel="noopener noreferrer">' + feDocText + '</a></p>' +
      '<details class="nadv"' + (fe.webhook_url_set ? ' open' : '') + '>' +
        '<summary>群机器人 Webhook（备选）</summary>' +
        '<ol class="nguide">' +
          '<li>在飞书群聊右上角打开「设置 → 群机器人 → 添加机器人」，选择「自定义机器人」并加入群聊</li>' +
          '<li>复制生成的 Webhook 地址；如果开启了签名校验，同时复制签名密钥（用关键词校验时，关键词可填「脉搏」或「Maibo」）</li>' +
          '<li>粘贴到下方并保存，点「发送测试」确认群里收到消息</li>' +
        '</ol>' +
        '<div class="nfields">' +
          field('Webhook 地址', inputBox('url', 'secrets.feishu.webhook_url', d.secrets.feishu.webhook_url,
            (fe.webhook_url_set ? '已保存，留空保持不变' : 'https://open.feishu.cn/open-apis/bot/v2/hook/…'),
            'autocomplete="off" spellcheck="false"'), true) +
          field('签名密钥（可选）', inputBox('password', 'secrets.feishu.secret', d.secrets.feishu.secret,
            (fe.secret_set ? '已保存，留空保持不变' : '未设置签名校验'), 'autocomplete="new-password"'), true) +
        '</div>' +
      '</details>' +
      '<div class="nfoot"><span class="nhint ssline"><span>已一键授权时通过飞书私聊发送到授权账号；清除凭据后改用群机器人 Webhook 发送到群聊</span><span>保存后地址与密钥不再回显</span></span>' +
        '<button type="button" class="sbtn" data-notify-test="feishu"' + (fe.configured ? '' : ' disabled') + '>发送测试</button>' +
        '<button type="button" class="sbtn" data-notify-clear-secret="feishu"' + ((fe.webhook_url_set || fe.secret_set || fe.app_set) ? '' : ' disabled') + '>清除凭据</button>' +
      '</div>' +
      '</div>';
    // 邮件 SMTP：常用邮箱预设 + 手动填写（其他邮箱）
    var sec = d.channels.email.security === 'starttls' ? 'starttls' : 'ssl';
    var secLabel = sec === 'starttls' ? 'STARTTLS' : 'SSL/TLS';
    var secSelect = '<div class="dd" data-notify-dd="security">' +
      '<button type="button" class="dd-trigger" data-notify-dd-trigger="security" aria-haspopup="listbox" aria-expanded="false" aria-label="加密方式">' +
      '<span class="dd-val" data-notify-dd-val="security">' + secLabel + '</span>' +
      '<svg class="ic dd-chev" aria-hidden="true"><use href="#i-chev"/></svg></button></div>';
    var presetKey = emailPresetKey(d.channels.email.host);
    var presetLabel = presetKey === 'custom' ? '其他邮箱（手动填写）' : EMAIL_PRESETS[presetKey].label;
    var presetSelect = '<div class="dd" data-notify-dd="preset">' +
      '<button type="button" class="dd-trigger" data-notify-dd-trigger="preset" aria-haspopup="listbox" aria-expanded="false" aria-label="常用邮箱">' +
      '<span class="dd-val" data-notify-dd-val="preset">' + esc(presetLabel) + '</span>' +
      '<svg class="ic dd-chev" aria-hidden="true"><use href="#i-chev"/></svg></button></div>';
    html += '<div class="ncard' + (d.channels.email.enabled ? '' : ' is-off') + '">' +
      '<div class="ncard-head">' +
        '<div class="ncard-title"><b>邮件</b><span>通过 SMTP 发送到指定收件人；邮件带 HTML 排版与纯文本版本，不加载外部图片</span><span>先选常用邮箱自动填入服务器，或选「其他邮箱」手动填写</span></div>' +
        pill(!!em.configured) +
        sw('data-notify-enabled="email"', !!d.channels.email.enabled, '启用邮件通知') +
      '</div>' +
      '<div class="nfields">' +
        fieldBox('常用邮箱', presetSelect) +
        fieldBox('加密方式', secSelect) +
        field('SMTP 服务器', inputBox('text', 'channels.email.host', d.channels.email.host, '如 smtp.example.com', 'autocomplete="off" spellcheck="false"')) +
        field('端口', inputBox('number', 'channels.email.port', d.channels.email.port, '465', 'min="1" max="65535" inputmode="numeric"')) +
        field('发件人', inputBox('email', 'channels.email.sender', d.channels.email.sender, 'from@example.com', 'autocomplete="off" spellcheck="false"')) +
        field('收件人', inputBox('text', 'channels.email.recipients', d.channels.email.recipients, '多个地址用逗号分隔，最多 10 个', 'autocomplete="off" spellcheck="false"')) +
        field('SMTP 账号（可选）', inputBox('text', 'secrets.email.username', d.secrets.email.username,
          (em.auth_set ? '已保存，留空保持不变' : '不认证可留空'), 'autocomplete="off" spellcheck="false"')) +
        field('SMTP 密码 / 授权码（可选）', inputBox('password', 'secrets.email.password', d.secrets.email.password,
          (em.auth_set ? '已保存，留空保持不变' : '不认证可留空'), 'autocomplete="new-password"')) +
        '<p class="nnote ssline"><span>选择常用邮箱只会填入服务器、端口与加密方式，可按需修改</span><span>QQ / 163 / 126 等通常填写授权码而不是登录密码，Gmail / iCloud 需应用专用密码</span></p>' +
      '</div>' +
      '<div class="nfoot"><span class="nhint ssline"><span>SSL/TLS 通常为 465 端口，STARTTLS 通常为 587</span><span>账号与密码需同时填写或同时留空</span></span>' +
        '<button type="button" class="sbtn" data-notify-test="email"' + (em.configured ? '' : ' disabled') + '>发送测试</button>' +
        '<button type="button" class="sbtn" data-notify-clear-secret="email"' + (em.auth_set ? '' : ' disabled') + '>清除账号密码</button>' +
      '</div>' +
      '</div>';
    // 通用 Webhook
    html += '<div class="ncard' + (d.channels.webhook.enabled ? '' : ' is-off') + '">' +
      '<div class="ncard-head">' +
        '<div class="ncard-title"><b>通用 Webhook</b><span>向指定地址 POST JSON；使用通用 JSON 事件格式，不绑定具体平台</span><span>可加 HMAC-SHA256 签名（X-Maibo-Signature）</span></div>' +
        pill(!!wh.configured) +
        sw('data-notify-enabled="webhook"', !!d.channels.webhook.enabled, '启用通用 Webhook') +
      '</div>' +
      '<div class="nfields">' +
        field('Webhook 地址', inputBox('url', 'secrets.webhook.url', d.secrets.webhook.url,
          (wh.url_set ? '已保存，留空保持不变' : 'https://example.com/hook'), 'autocomplete="off" spellcheck="false"'), true) +
        field('签名密钥（可选）', inputBox('password', 'secrets.webhook.secret', d.secrets.webhook.secret,
          (wh.secret_set ? '已保存，留空保持不变' : '设置后请求带 X-Maibo-Signature'), 'autocomplete="new-password"'), true) +
      '</div>' +
      '<details class="nadv"' + (wh.url_set ? ' open' : '') + '>' +
        '<summary>接入说明与请求示例</summary>' +
        '<ol class="nguide">' +
          '<li>接收端提供一个可访问的地址并接受 <code>POST</code> 请求（建议使用 HTTPS）</li>' +
          '<li>返回任意 <code>2xx</code> 即视为成功；失败或超时（8 秒）最多尝试 3 次，间隔 1 分钟和 5 分钟</li>' +
          '<li>填写签名密钥后，每个请求带 <code>X-Maibo-Signature: sha256=&lt;HMAC-SHA256(密钥, 原始请求体)&gt;</code>，接收端可用同一密钥按原始请求体计算比对</li>' +
          '<li>请求头还带 <code>X-Maibo-Event</code>（如 <code>alert_trigger</code> / <code>alert_recover</code> / <code>test</code>）；保存后点「发送测试」可立即验证</li>' +
          '<li>请求体为通用 JSON 事件；如果目标平台需要专属消息格式（例如企业微信 Markdown），在接收端自行转换即可</li>' +
        '</ol>' +
        '<pre class="ncode">' +
        '{\n' +
        '  "source": "maibo",\n' +
        '  "version": "0.6.35",\n' +
        '  "event": "alert_trigger",\n' +
        '  "event_label": "告警触发",\n' +
        '  "kind": "alert",\n' +
        '  "kind_label": "告警",\n' +
        '  "event_id": 128,\n' +
        '  "severity": "critical",\n' +
        '  "severity_label": "故障",\n' +
        '  "title": "CPU 温度过高",\n' +
        '  "subject": "CPU 温度",\n' +
        '  "detail": "当前 86°C，连续 3 次超过 85°C",\n' +
        '  "triggered_at": 1760000000,\n' +
        '  "sent_at": 1760000001,\n' +
        '  "text": "【脉搏 Maibo】告警触发\\nCPU 温度过高\\n对象：CPU 温度\\n…"\n' +
        '}' +
        '</pre>' +
      '</details>' +
      '<div class="nfoot"><span class="nhint">请求体包含来源、版本、事件类型与中文标签、严重程度、标题、对象、详情与纯文本摘要</span>' +
        '<button type="button" class="sbtn" data-notify-test="webhook"' + (wh.configured ? '' : ' disabled') + '>发送测试</button>' +
        '<button type="button" class="sbtn" data-notify-clear-secret="webhook"' + ((wh.url_set || wh.secret_set) ? '' : ' disabled') + '>清除凭据</button>' +
      '</div>' +
      '</div>';
    html += '<details class="nlogsec" id="notifyLogDetails"' + (state.notifyLogOpen ? ' open' : '') + '>' +
      '<summary class="nlog-summary"><span class="nlog-sum-title">最近发送</span>' +
      '<span class="nlog-total" id="notifyLogSummary"></span></summary>' +
      '<div class="nlog-body">' +
      '<div class="nlog-head"><span class="nlog-range" id="notifyLogRange"></span>' +
      '<button type="button" class="sbtn" data-notify-log-refresh="1">刷新</button></div>' +
      '<div class="nlog-filters" id="notifyLogFilters"></div>' +
      '<div id="notifyLog" class="nlog"></div>' +
      '<p class="datanote ssline"><span>发送记录保留近 1 年、最多 1000 条，每页 20 条；已完成任务保留 30 天</span>' +
      '<span>发送失败最多尝试 ' + Number(n.max_attempts || 3) + ' 次（退避 60 秒 / 5 分钟）；告警详情中也可查看该条告警的外发记录</span></p>' +
      '</div></details>';
    if (!force && host._built && host._html === html) {
      renderNotifyLog();
      return;
    }
    host._html = html;
    host._built = true;
    replaceHTML(host, html);
    renderNotifyLog();
  }

  function saveNotify(opts) {
    opts = opts || {};
    if (state.admin === false) {
      showFlash('需要管理员权限才能配置通知');
      return;
    }
    if (notifySaveBusy) {
      notifySaveQueued = true;
      if (opts.rollback) notifySaveRollback = true;
      return;
    }
    var d = notifyDraft();
    var port = Number(d.channels.email.port);
    if (!port || port < 1 || port > 65535) {
      var portMsg = '邮件端口需在 1–65535 之间';
      if (opts.rollback) {
        state.notifyDraft = null;
        state.notifyDirty = false;
        notifySaveRev++;
        renderNotify(true);
      }
      setNotifyState(portMsg, true);
      showFlash(portMsg);
      notifyFlushWaiters(false, new Error(portMsg));
      return;
    }
    var payload = {
      config: {
        min_severity: d.min_severity || 'severe',
        recovered: d.recovered !== false,
        channels: {
          feishu: { enabled: !!d.channels.feishu.enabled },
          email: {
            enabled: !!d.channels.email.enabled,
            host: d.channels.email.host || '',
            port: port,
            security: d.channels.email.security === 'starttls' ? 'starttls' : 'ssl',
            sender: d.channels.email.sender || '',
            recipients: d.channels.email.recipients || ''
          },
          webhook: { enabled: !!d.channels.webhook.enabled }
        }
      },
      secrets: {
        feishu: {
          webhook_url: d.secrets.feishu.webhook_url || '',
          secret: d.secrets.feishu.secret || ''
        },
        email: {
          username: d.secrets.email.username || '',
          password: d.secrets.email.password || ''
        },
        webhook: {
          url: d.secrets.webhook.url || '',
          secret: d.secrets.webhook.secret || ''
        }
      }
    };
    notifySaveBusy = true;
    state.notifySaving = true;
    notifySaveQueued = false;
    if (opts.rollback) notifySaveRollback = true;
    var rollbackThis = notifySaveRollback;
    notifySaveRollback = false;
    var rev = notifySaveRev;
    setNotifyState('正在保存…', false);
    api('api/notify', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(function (res) {
      notifySaveBusy = false;
      state.notifySaving = false;
      state.notify = res || state.notify;
      state.notifyAt = Date.now();
      state.notifyError = '';
      if (res && res.admin !== undefined) state.admin = !!res.admin;
      if (notifySaveQueued) {
        notifySaveQueued = false;
        state.notifyDirty = true;
        saveNotify();
        return;
      }
      if (rev !== notifySaveRev) {
        // 保存期间继续输入：保留草稿并立即再保存一次，确保等待者（发送测试 / 授权）最终放行
        state.notifyDirty = true;
        saveNotify();
        return;
      }
      state.notifyDirty = false;
      state.notifyDraft = null;
      renderNotify(true);
      setNotifyState('已保存', false);
      notifyFlushWaiters(true);
      loadNotifyLog(true);
      showFlash('通知设置已保存');
    }).catch(function (err) {
      notifySaveBusy = false;
      state.notifySaving = false;
      notifySaveQueued = false;
      var msg = (err && err.message) || '保存失败';
      if (err && err.status === 403) state.admin = false;
      if (rollbackThis) {
        state.notifyDraft = null;
        state.notifyDirty = false;
        notifySaveRev++;
        renderNotify(true);
        setNotifyState(msg, true);
      } else {
        setNotifyState('保存失败：' + msg, true);
      }
      notifyFlushWaiters(false, err || new Error(msg));
      showFlash(msg);
    });
  }

  function testNotify(btn, channel) {
    if (state.admin === false) {
      showFlash('需要管理员权限才能配置通知');
      return;
    }
    if (btn.disabled) return;
    if (state.notifyDirty || notifySaveBusy || notifySaveQueued) {
      var waitOld = btn.textContent;
      btn.disabled = true;
      btn.textContent = '保存中…';
      ensureNotifySaved().then(function () {
        var live = $('#notifyBody [data-notify-test="' + channel + '"]');
        if (live && live !== btn) {
          btn = live;
        } else {
          btn.disabled = false;
          btn.textContent = waitOld;
        }
        if (!btn.disabled) testNotify(btn, channel);
      }).catch(function () {
        var live = $('#notifyBody [data-notify-test="' + channel + '"]');
        if (live && live !== btn) return;
        btn.disabled = false;
        btn.textContent = waitOld;
      });
      return;
    }
    btn.disabled = true;
    var old = btn.textContent;
    btn.textContent = '发送中…';
    api('api/notify/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: channel }),
      timeout: 30000
    }).then(function (res) {
      btn.disabled = false;
      btn.textContent = old;
      if (res && res.ok) {
        doneMark(btn, '已发送');
        var sentTo = channel === 'feishu' ? '飞书' : (channel === 'email' ? '邮箱' : 'Webhook 地址');
        showFlash('已向' + sentTo + '发送测试消息');
      } else {
        showFlash('发送测试失败：' + ((res && res.error) || '未知错误'));
      }
      loadNotifyLog(true);
    }).catch(function (err) {
      btn.disabled = false;
      btn.textContent = old;
      if (err && err.status === 403) state.admin = false;
      showFlash((err && err.message) || '发送测试失败');
    });
  }

  // ---------- 飞书一键授权（设备流；前端只与本机服务通信） ----------

  function stopFeishuPolling() {
    feishuPollToken++;
    if (feishuPollTimer) { clearTimeout(feishuPollTimer); feishuPollTimer = 0; }
  }

  function startFeishuAuth() {
    if (state.admin === false) { showFlash('需要管理员权限才能配置通知'); return; }
    if (state.feishuBusy) return;
    if (state.notifyDirty || notifySaveBusy || notifySaveQueued) {
      ensureNotifySaved().then(function () { startFeishuAuth(); }).catch(function () {});
      return;
    }
    state.feishuBusy = true;
    state.feishuAuth = { status: 'starting' };
    renderNotify(true);
    api('api/notify/feishu/auth/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
      timeout: 30000
    }).then(function (res) {
      state.feishuBusy = false;
      state.feishuAuth = {
        status: 'pending',
        verification_uri_complete: res.verification_uri_complete || '',
        user_code: res.user_code || '',
        expires_in: res.expires_in || 300,
        interval: res.interval || 5
      };
      renderNotify(true);
      startFeishuPolling();
    }).catch(function (err) {
      state.feishuBusy = false;
      state.feishuAuth = { status: 'error', error: (err && err.message) || '发起授权失败' };
      renderNotify(true);
    });
  }

  function startFeishuPolling() {
    stopFeishuPolling();
    var token = feishuPollToken;
    function schedule(ms) {
      if (token !== feishuPollToken) return;
      feishuPollTimer = setTimeout(tick, Math.max(1500, ms || 5000));
    }
    function tick() {
      if (token !== feishuPollToken) return;
      if (!state.feishuAuth || state.feishuAuth.status !== 'pending') return;
      api('api/notify/feishu/auth/status', { timeout: 20000 }).then(function (res) {
        if (token !== feishuPollToken) return;
        if (!state.feishuAuth || state.feishuAuth.status !== 'pending') return;
        var st = res && res.status;
        if (st === 'success') {
          stopFeishuPolling();
          state.feishuAuth = null;
          state.feishuBusy = false;
          showFlash('飞书已授权并开启通知');
          loadNotify(true);
          return;
        }
        if (st === 'pending') {
          if (res.error && !state.notifyDirty) {
            state.feishuAuth.error = res.error;
            renderNotify(true);
          }
          schedule(Math.max(2000, Number(res.interval || 5) * 1000));
          return;
        }
        if (st === 'denied' || st === 'expired' || st === 'error' || st === 'idle') {
          stopFeishuPolling();
          state.feishuAuth = {
            status: st === 'idle' ? 'error' : st,
            error: (res && res.error) || (st === 'idle' ? '授权会话已失效，请重新发起' : '飞书授权未完成')
          };
          renderNotify(true);
          return;
        }
        schedule(5000);
      }).catch(function (err) {
        if (token !== feishuPollToken) return;
        if (!state.feishuAuth || state.feishuAuth.status !== 'pending') return;
        if (!state.notifyDirty) {
          state.feishuAuth.error = (err && err.message) || '查询授权状态失败，正在重试';
          renderNotify(true);
        }
        schedule(5000);
      });
    }
    var first = Math.max(2, Number((state.feishuAuth && state.feishuAuth.interval) || 5)) * 1000;
    schedule(first);
  }

  function cancelFeishuAuth() {
    stopFeishuPolling();
    state.feishuAuth = null;
    state.feishuBusy = false;
    renderNotify(true);
  }

  function clearNotifySecret(channel) {
    if (state.admin === false) {
      showFlash('需要管理员权限才能配置通知');
      return;
    }
    if (notifySaveBusy) {
      showFlash('正在保存通知设置，请稍候再试');
      return;
    }
    var label = notifyChannelLabel(channel);
    var isEmail = channel === 'email';
    var isFeishu = channel === 'feishu';
    openDialog({
      title: isEmail ? '清除邮箱账号密码' : ('清除' + label + '凭据'),
      html: '<p>将删除本机保存的' + (isEmail ? ' SMTP 账号与密码'
        : (isFeishu ? '飞书一键授权凭据与 Webhook 地址、签名密钥' : '凭据（地址与签名密钥）')) +
        '，并自动关闭「' + esc(label) + '」渠道</p>' +
        '<p>已发送的通知记录不受影响；清除后无法恢复</p>',
      confirmLabel: isEmail ? '清除账号密码' : '清除凭据',
      danger: true,
      onConfirm: function () {
        api('api/notify', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clear_secrets: [channel] })
        }).then(function (res) {
          state.notify = res;
          state.notifyAt = Date.now();
          state.notifyError = '';
          state.notifyDirty = false;
          state.notifyDraft = null;
          state.feishuAuth = null;
          stopFeishuPolling();
          renderNotify(true);
          loadNotifyLog(true);
          showFlash('已清除凭据并关闭渠道');
        }).catch(function (err) {
          if (err && err.status === 403) state.admin = false;
          showFlash((err && err.message) || '清除失败');
        });
      }
    });
  }

  // ---------- 使用引导（页内分步聚焦） ----------

  function tourTargetFor(st) {
    if (!st || !st.targets) return null;
    for (var i = 0; i < st.targets.length; i++) {
      var el = $(st.targets[i]);
      if (!el || !el.getClientRects || !el.getClientRects().length) continue;
      var r = el.getBoundingClientRect();
      if (r.width > 1 && r.height > 1) return el;
    }
    return null;
  }

  function placeTourCard(card, rect) {
    var vw = window.innerWidth || 1280;
    var vh = window.innerHeight || 720;
    var gap = 14, margin = 12;
    var cw = card.offsetWidth || 340;
    var ch = card.offsetHeight || 220;
    var maxX = Math.max(margin, vw - cw - margin);
    var maxY = Math.max(margin, vh - ch - margin);
    var sBottom = vh - rect.bottom - gap - margin;
    var sTop = rect.top - gap - margin;
    var sRight = vw - rect.right - gap - margin;
    var sLeft = rect.left - gap - margin;
    var place;
    if (vw < 640) {
      // 窄屏优先放上下，避免说明卡被横向夹到偏离目标
      if (sBottom >= ch) place = 'bottom';
      else if (sTop >= ch) place = 'top';
      else place = sBottom >= sTop ? 'bottom' : 'top';
    } else if (sBottom >= ch) place = 'bottom';
    else if (sRight >= cw) place = 'right';
    else if (sLeft >= cw) place = 'left';
    else if (sTop >= ch) place = 'top';
    else {
      var sides = [['bottom', sBottom], ['top', sTop], ['right', sRight], ['left', sLeft]];
      sides.sort(function (a, b) { return b[1] - a[1]; });
      place = sides[0][0];
    }
    var x, y;
    if (place === 'bottom' || place === 'top') {
      x = rect.left + rect.width / 2 - cw / 2;
      y = place === 'bottom' ? rect.bottom + gap : rect.top - gap - ch;
    } else {
      x = place === 'right' ? rect.right + gap : rect.left - gap - cw;
      y = rect.top + rect.height / 2 - ch / 2;
    }
    x = clamp(x, margin, maxX);
    y = clamp(y, margin, maxY);
    card.style.transform = 'translate3d(' + Math.round(x) + 'px,' + Math.round(y) + 'px,0)';
  }

  function updateTourGeometry() {
    if (!state.tourOpen) return;
    tourEl = tourEl || byId('tour');
    if (!tourEl) return;
    var ring = byId('tourRing');
    var card = byId('tourCard');
    if (!ring || !card) return;
    var st = TOUR_STEPS[state.tourIndex];
    var target = tourTargetFor(st);
    var vw = window.innerWidth || 1280;
    var vh = window.innerHeight || 720;
    if (!target) {
      ring.hidden = true;
      var cw = card.offsetWidth || 340, ch = card.offsetHeight || 220;
      card.style.transform = 'translate3d(' + Math.round(Math.max(12, (vw - cw) / 2)) + 'px,' +
        Math.round(Math.max(12, (vh - ch) / 2)) + 'px,0)';
      return;
    }
    var r = target.getBoundingClientRect();
    var pad = target.classList && target.classList.contains('drv-row') ? 4 : 6;
    var x = Math.max(4, r.left - pad);
    var y = Math.max(4, r.top - pad);
    var w = Math.max(0, r.width + pad * 2);
    var h = Math.max(0, r.height + pad * 2);
    ring.hidden = false;
    ring.style.width = w.toFixed(1) + 'px';
    ring.style.height = h.toFixed(1) + 'px';
    ring.style.borderRadius = (target.classList && target.classList.contains('drv-row')) ? '16px' : '18px';
    ring.style.transform = 'translate3d(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px,0)';
    placeTourCard(card, r);
  }

  function scheduleTourGeometry() {
    if (!state.tourOpen || tourGeoRaf) return;
    tourGeoRaf = requestAnimationFrame(function () {
      tourGeoRaf = 0;
      updateTourGeometry();
    });
  }

  function renderTourCard() {
    var steps = TOUR_STEPS;
    var i = Math.max(0, Math.min(steps.length - 1, Number(state.tourIndex) || 0));
    var st = steps[i];
    state.tourIndex = i;
    setText('tourStep', (i + 1) + ' / ' + steps.length);
    setText('tourTitle', st.title);
    setText('tourText', st.text);
    var list = byId('tourList');
    if (list) list.innerHTML = (st.list || []).map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('');
    var dots = byId('tourDots');
    if (dots) dots.innerHTML = steps.map(function (_, idx) {
      return '<span class="tour-dot' + (idx === i ? ' on' : '') + '"></span>';
    }).join('');
    var prev = byId('tourPrev');
    if (prev) prev.disabled = i === 0;
    var next = byId('tourNext');
    if (next) next.textContent = i === steps.length - 1 ? '完成' : '下一步';
    var skip = byId('tourSkip');
    if (skip) skip.textContent = i === steps.length - 1 ? '关闭' : '跳过';
  }

  function showTourStep(index) {
    if (!state.tourOpen) return;
    var steps = TOUR_STEPS;
    var i = Math.max(0, Math.min(steps.length - 1, Number(index) || 0));
    var st = steps[i];
    state.tourIndex = i;
    renderTourCard();
    if (st.page && state.currentPage !== st.page) {
      showPage(st.page, { replace: true });
    }
    var target = tourTargetFor(st);
    if (target) {
      var reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
      try {
        target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
      } catch (e) { try { target.scrollIntoView(); } catch (scrollErr) {} }
    }
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        if (!state.tourOpen || state.tourIndex !== i) return;
        updateTourGeometry();
        setTimeout(function () {
          if (state.tourOpen && state.tourIndex === i) updateTourGeometry();
        }, 280);
      });
    });
  }

  function openTour(index) {
    tourEl = tourEl || byId('tour');
    if (!tourEl) return;
    if (!state.tourOpen) state.tourStartPage = state.currentPage || 'overview';
    if (state.dialogOpen) closeDialog();
    if (state.alertModalOpen) closeAlertModal();
    if (settingsOpen) closeSettings(true);
    if (paletteOpen) closePalette();
    if (state.notifOpen) closeNotifPanel();
    if (drawerOpen) closeDrawer();
    state.tourIndex = Math.max(0, Math.min(TOUR_STEPS.length - 1, Number(index) || 0));
    state.tourOpen = true;
    rememberFocus('tour');
    tourEl.hidden = false;
    renderTourCard();
    showTourStep(state.tourIndex);
    requestAnimationFrame(function () { if (state.tourOpen) tourEl.classList.add('on'); });
    var next = byId('tourNext');
    if (next) {
      try { next.focus({ preventScroll: true }); } catch (e) { try { next.focus(); } catch (focusErr) {} }
    }
  }

  function closeTour(mark) {
    if (!state.tourOpen || !tourEl) return;
    state.tourOpen = false;
    if (mark !== false) {
      state.onboardingSeen = true;
      try { localStorage.setItem(ONBOARD_KEY, '1'); } catch (e) {}
    }
    tourEl.classList.remove('on');
    var ring = byId('tourRing');
    if (ring) ring.hidden = true;
    setTimeout(function () { if (!state.tourOpen && tourEl) tourEl.hidden = true; }, 260);
    var back = state.tourStartPage;
    state.tourStartPage = '';
    if (back && back !== state.currentPage) showPage(back, { replace: true });
    restoreFocus('tour');
    setTimeout(function () {
      if (state.snapshot && state.snapshot.alerts) maybeShowAlertModal(state.snapshot.alerts);
    }, 320);
  }

  function nextTour() {
    if (!state.tourOpen) return;
    if (state.tourIndex >= TOUR_STEPS.length - 1) {
      closeTour(true);
      showFlash('引导已完成，可随时在 设置 → 通用 → 使用引导 中重新查看');
      return;
    }
    showTourStep(state.tourIndex + 1);
  }

  function prevTour() {
    if (!state.tourOpen || state.tourIndex <= 0) return;
    showTourStep(state.tourIndex - 1);
  }

  function maybeShowTour() {
    if (state.onboardingSeen || state.tourOpen) return;
    if (state.dialogOpen || state.alertModalOpen) return;
    if (settingsOpen || paletteOpen || drawerOpen) return;
    if (!state.snapshot || state.snapshot.loading) return;
    openTour(0);
  }

  // ---------- 30 秒首启卡（替代默认 7 步导览；导览保留在 设置 → 通用 → 使用引导） ----------

  function buildFirstRunBody(ctx) {
    var j = ctx.judgment || {};
    var rules = currentRules().filter(function (r) { return r && r.enabled !== false; });
    var profile = (state.settings && state.settings.alert_profile) ||
      (ctx.settings && ctx.settings.alert_profile) || 'quiet';
    var watchNames = rules.map(function (r) { return r.name || r.id; });
    if (ctx.boxes && ctx.boxes.available && !ctx.boxes.disabled) watchNames.push('容器状态');
    if (ctx.services && ctx.services.available && !ctx.services.disabled) watchNames.push('系统服务失败');
    if (!watchNames.length) watchNames = ['CPU、内存、存储、网络与温度'];
    var recRules = [];
    rules.forEach(function (r) {
      var m = r.mode || (profile === 'quiet' && (r.id === 'net_io' || r.id === 'disk_write') ? 'record' : 'call');
      if (m === 'record') recRules.push(r.name || r.id);
    });
    var whenText = profile === 'quiet'
      ? '当前为「安静」模式（默认）：磁盘写入与网络流量默认仅记录，其余规则主动提醒。'
      : '当前为「标准」模式：所有规则默认主动提醒，逐条修改以规则设置为准。';
    if (recRules.length) whenText += '当前仅记录、不提醒：' + recRules.join('、') + '。';
    whenText += '可在 设置 → 通用 切换提醒模式，或在 设置 → 告警规则 中逐条修改。';
    var blind = j.blind_spots || [];
    var blindHtml = blind.length
      ? '<ul>' + blind.map(function (b) {
        return '<li>' + esc(b.label || b.key) + (b.reason ? '：' + esc(b.reason) : '') + '</li>';
      }).join('') + '</ul>'
      : '<p>当前已接入的项目均可正常读取。后续若出现无法读取的项目（如硬盘 SMART 需要系统权限），会在此列出。</p>';
    var verdictHtml = j.label
      ? '<div class="fr-verdict" data-level="' + esc(j.level || 'ok') + '"><i aria-hidden="true"></i><span>' +
        esc(j.label) + ' · ' + esc(j.statement || '') + '</span></div>'
      : '<p>系统结论会在采集完成后显示。</p>';
    var histText;
    if (!j.first_sample_ts) {
      histText = '历史采样尚未开始：开始采样约 10 分钟后可估算容量趋势；运行满 24 小时后 1 小时 / 24 小时趋势完整；7 天与 30 天范围需继续运行累积。';
    } else if ((Number(j.monitored_seconds) || 0) < 86400) {
      histText = '已监测 ' + fmtUptimeLong(j.monitored_seconds) + '；24 小时后 1 小时 / 24 小时趋势与今日统计完整；7 天与 30 天范围需继续运行累积。';
    } else {
      histText = '已监测 ' + fmtUptimeLong(j.monitored_seconds) + '；可在各页切换 1 小时 / 24 小时 / 7 天 / 30 天查看趋势。';
    }
    var dataText = '默认仅本机运行，无需账号，也不做多机纳管；外部通知默认关闭，只有管理员在 设置 → 通知 开启后才会访问配置的渠道。历史数据保留：原始采样 48 小时、1 分钟聚合 30 天、小时与日聚合 1 年，可在 设置 → 数据 清理或导出。';
    return '<div class="fr-sec"><h3>监控范围</h3><p>' + esc(watchNames.join('、')) + '</p></div>' +
      '<div class="fr-sec"><h3>提醒条件</h3><p>' + esc(whenText) + '</p></div>' +
      '<div class="fr-sec"><h3>当前状态</h3>' + verdictHtml + '</div>' +
      '<div class="fr-sec"><h3>当前不可读取项</h3>' + blindHtml + '</div>' +
      '<div class="fr-sec"><h3>本机与数据</h3><p>' + esc(dataText) + '</p><p>' + esc(histText) + '</p></div>';
  }

  function openFirstRun() {
    firstRunEl = firstRunEl || byId('firstRun');
    if (!firstRunEl || state.firstRunOpen) return;
    var ctx = snapCtx(state.snapshot);
    var body = byId('firstRunBody');
    var sub = byId('firstRunSub');
    if (body) body.innerHTML = buildFirstRunBody(ctx);
    if (sub) sub.textContent = '监控范围、提醒条件、当前状态与本机数据；可随时开始分步导览';
    state.firstRunOpen = true;
    rememberFocus('firstRun');
    firstRunEl.hidden = false;
    requestAnimationFrame(function () { if (state.firstRunOpen && firstRunEl) firstRunEl.classList.add('on'); });
    var ok = byId('firstRunOk');
    if (ok) { try { ok.focus({ preventScroll: true }); } catch (e) { try { ok.focus(); } catch (focusErr) {} } }
  }

  function closeFirstRun() {
    if (!state.firstRunOpen || !firstRunEl) return;
    state.firstRunOpen = false;
    state.onboardingSeen = true;
    try { localStorage.setItem(ONBOARD_KEY, '1'); } catch (e) {}
    firstRunEl.classList.remove('on');
    setTimeout(function () { if (!state.firstRunOpen && firstRunEl) firstRunEl.hidden = true; }, 280);
    restoreFocus('firstRun');
    setTimeout(function () {
      if (!state.firstRunOpen && state.snapshot && state.snapshot.alerts) maybeShowAlertModal(state.snapshot.alerts);
    }, 320);
  }

  // 首启卡：只在从未看过导览 / 首启卡的设备出现一次；已有用户（ONBOARD_KEY=1）不再显示
  function maybeShowFirstRun() {
    if (state.onboardingSeen || state.firstRunOpen) return;
    if (state.dialogOpen || state.alertModalOpen || state.tourOpen) return;
    if (settingsOpen || paletteOpen || drawerOpen || state.notifOpen || state.shareOpen || state.moreOpen || state.conclOpen) return;
    if (!state.snapshot || state.snapshot.loading || !state.snapshot.judgment) return;
    openFirstRun();
  }

  // ---------- 移动端「更多」页面网格 ----------

  var MORE_PAGE_ICONS = {
    overview: 'i-pulse', cpu: 'i-cpu', memory: 'i-mem', storage: 'i-disk', network: 'i-net',
    gpu: 'i-gpu', npu: 'i-npu', sensors: 'i-temp', containers: 'i-box', alerts: 'i-alert'
  };

  function buildMoreGrid() {
    var grid = byId('moreGrid');
    if (!grid) return;
    var snap = state.snapshot || {};
    var items = [];
    PAGES.forEach(function (id) {
      if (id === 'containers' && containersHidden(snap)) return;
      items.push({ page: id, label: PAGE_TITLES[id] || id, icon: MORE_PAGE_ICONS[id] || 'i-pulse' });
    });
    items.push({ act: 'health', label: '一键体检', icon: 'i-shield' });
    items.push({ act: 'settings', label: '设置', icon: 'i-gear' });
    items.push({ act: 'palette', label: '搜索', icon: 'i-search' });
    var html = items.map(function (it) {
      var cur = it.page && it.page === state.currentPage;
      return '<button type="button" class="more-item' + (cur ? ' is-current' : '') + '"' +
        (it.page ? ' data-more-page="' + esc(it.page) + '"' : ' data-more-act="' + esc(it.act) + '"') +
        (cur ? ' aria-current="page"' : '') + '>' +
        '<svg class="ic" aria-hidden="true"><use href="#' + esc(it.icon) + '"/></svg>' +
        '<span>' + esc(it.label) + '</span></button>';
    }).join('');
    if (grid._html !== html) { grid._html = html; grid.innerHTML = html; }
  }

  function openMoreSheet() {
    moreEl = moreEl || byId('moreSheet');
    if (!moreEl) return;
    if (state.dialogOpen) closeDialog();
    if (state.alertModalOpen) closeAlertModal();
    if (state.shareOpen) closeShare();
    if (state.healthOpen) closeHealthCheck();
    if (state.conclOpen) closeConclModal();
    if (state.firstRunOpen) closeFirstRun();
    if (state.notifOpen) closeNotifPanel();
    buildMoreGrid();
    state.moreOpen = true;
    rememberFocus('more');
    moreEl.hidden = false;
    requestAnimationFrame(function () { if (state.moreOpen && moreEl) moreEl.classList.add('on'); });
    focusInto(moreEl);
  }

  function closeMoreSheet() {
    if (!state.moreOpen || !moreEl) return;
    state.moreOpen = false;
    moreEl.classList.remove('on');
    setTimeout(function () { if (!state.moreOpen && moreEl) moreEl.hidden = true; }, 280);
    restoreFocus('more');
  }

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

  // ---------- 整体渲染 ----------

  function renderPage(ctx, page) {
    switch (page) {
      case 'cpu': renderCpu(ctx); break;
      case 'memory': renderMemory(ctx); break;
      case 'storage': renderStorage(ctx); break;
      case 'network': renderNetwork(ctx); break;
      case 'gpu': renderAccel('gpu', ctx); break;
      case 'npu': renderAccel('npu', ctx); break;
      case 'sensors': renderSensors(ctx); break;
      case 'containers': renderContainers(ctx); break;
      case 'alerts': renderAlertsPage(); break;
      case 'overview':
      default:
        renderOverview(ctx);
        renderNow(ctx);
        renderOvTrend(ctx);
        renderBaseline();
        ensureBaselineData(false);
        break;
    }
  }

  function renderSnapshot(snap) {
    var ctx = snapCtx(snap);
    var page = state.currentPage || 'overview';
    renderChrome(ctx);
    // 只重绘当前可见页面，隐藏页切过去时再渲染（见 showPage），避免每次轮询写满全部页面 DOM
    renderPage(ctx, page);
    renderCaps(ctx);
    renderAbout(ctx);
    renderSettingsState();
    syncRangeVisibility(page);

    var hk = ((ctx.host.mem_total || 0) + '|' + (ctx.host.threads || 0));
    if (hk !== state.heroKey) {
      state.heroKey = hk;
      drawHeroCharts();
    }
    if (state.tourOpen) scheduleTourGeometry();
    else maybeShowFirstRun();
  }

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
      smartHealth = '休眠中';
      smartSummary = '休眠中，为避免唤醒未读取 SMART';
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
      : (dAsleep ? '磁盘已休眠，未主动读取温度' : (dSkipped ? '磁盘休眠中，已跳过温度读取以免唤醒' : '暂未获取温度'));
    var discVal = d.temp_c != null ? fmtNum(d.temp_c, 1) : (diskSleepLabel(d) || '—');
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
      : (dSkipped ? '磁盘休眠中，为避免唤醒未读取 SMART'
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

  // ---------- 页面切换 ----------

  function syncRangeVisibility(id) {
    var statBtn = byId('ovStatBtn');
    if (statBtn) statBtn.hidden = (id !== 'overview');
    var rangeEl = byId('rangeSeg');
    var actions = document.querySelector('.status-actions');
    if (!rangeEl) {
      if (actions) actions.hidden = true;
      return;
    }
    var hide = (id === 'alerts' || id === 'overview');
    if (id === 'gpu' || id === 'npu') {
      var acc = state.snapshot && state.snapshot[id];
      hide = !(acc && acc.available);
    }
    if (actions) actions.hidden = hide;
    var changed = rangeEl.hidden !== hide;
    rangeEl.hidden = hide;
    if (changed && rangeLens) {
      requestAnimationFrame(function () { rangeLens.refresh(); });
    }
  }

  function pageFromUrl() {
    try {
      var p = new URLSearchParams(location.search).get('page');
      return PAGES.indexOf(p) !== -1 ? p : 'overview';
    } catch (e) { return 'overview'; }
  }

  function setPageUrl(id, replace) {
    try {
      var u = new URL(location.href);
      if (id && id !== 'overview') u.searchParams.set('page', id);
      else u.searchParams.delete('page');
      var next = u.pathname + u.search + u.hash;
      if (replace) history.replaceState({ page: id }, '', next);
      else if (next !== (location.pathname + location.search + location.hash)) history.pushState({ page: id }, '', next);
    } catch (e) {}
  }

  function showPage(id, opts) {
    opts = opts || {};
    if (PAGES.indexOf(id) === -1) id = 'overview';
    if (id === 'containers' && containersHidden(state.snapshot)) id = 'overview';
    var prev = state.currentPage;
    var changed = prev !== id;
    state.currentPage = id;
    if (id !== 'alerts') {
      heatPinned = null;
      hideHeatTip(true);
      heatFxHide();
    }
    $$('.page').forEach(function (p) { p.hidden = p.dataset.page !== id; });
    var ctx = state.snapshot && !state.snapshot.loading ? snapCtx(state.snapshot) : null;
    updatePageHeader(ctx);
    var navBtn = $('.seg[data-page="' + id + '"]', byId('mainNav'));
    if (navLens && navBtn) navLens.set(navBtn, true);
    var mobilePrimary = (id === 'overview' || id === 'cpu' || id === 'storage' || id === 'alerts');
    $$('.mtab').forEach(function (t) {
      var on = false;
      if (t.dataset.page) on = t.dataset.page === id;
      else if (t.dataset.goto === 'more') on = !mobilePrimary;
      t.classList.toggle('on', on);
      if (on) t.setAttribute('aria-current', 'page');
      else t.removeAttribute('aria-current');
    });
    // 当前页在导航上明确标记（读屏用户能知道自己在哪一页）
    $$('.seg[data-page]', byId('mainNav')).forEach(function (b) {
      if (b.dataset.page === id) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
    syncRangeVisibility(id);
    if (changed) {
      var sc = byId('appScroll');
      if (sc) sc.scrollTop = 0; else window.scrollTo(0, 0);
    }
    if (changed && ctx) renderPage(ctx, id);
    if (changed) {
      if (id === 'sensors' && ctx) renderCaps(ctx);
      flushVisibleCharts();
    }
    if (id === 'overview' && prev !== 'overview') noteOverviewViewed();
    requestAnimationFrame(function () {
      allLenses.forEach(function (l) { if (l && l !== navLens) l.refresh(); });
    });
    if (!opts.silent) setPageUrl(id, !!opts.replace);
    if (id === 'alerts') {
      maybeLoadAlerts(false);
      maybeLoadHeatmap(false);
    }
    if (id === 'containers') loadCatalog(false);
    if (changed && drawerOpen) closeDrawer();
    updateAlertBlink();
  }

  // ---------- 命令面板 ----------

  function paletteGroupsData() {
    var snap = state.snapshot || {};
    var hidden = containersHidden(snap);
    function accelDesc(acc) {
      if (!acc || !acc.available) return '本机没有检测到设备';
      var count = (acc.items || []).length + ' 个设备';
      if (acc.busy != null) return count + ' · ' + fmtPct0(acc.busy);
      return count + (acc.busy_supported ? ' · 读取中' : ' · 读数不可用');
    }
    var pageItems = [
      { icon: 'i-pulse', label: '概览', desc: '系统总览', go: 'overview' },
      { icon: 'i-cpu', label: 'CPU', desc: '使用率 · 每核 · 负载', go: 'cpu' },
      { icon: 'i-mem', label: '内存', desc: '占用 · 缓存 · 交换空间', go: 'memory' },
      { icon: 'i-disk', label: '存储', desc: '存储空间 · 磁盘', go: 'storage' },
      { icon: 'i-net', label: '网络', desc: '吞吐 · 接口 · 已开放端口', go: 'network' },
      { icon: 'i-gpu', label: 'GPU', desc: accelDesc(snap.gpu), go: 'gpu' },
      { icon: 'i-npu', label: 'NPU', desc: accelDesc(snap.npu), go: 'npu' },
      { icon: 'i-temp', label: '传感', desc: '温度 · 风扇 · 能力', go: 'sensors' },
      { icon: 'i-alert', label: '告警', desc: '规则 · 年度日历 · 记录', go: 'alerts' }
    ];
    if (!hidden) pageItems.splice(8, 0, { icon: 'i-box', label: '容器与服务', desc: '容器 · 系统服务 · 端口', go: 'containers' });
    var groups = [{ group: '页面', items: pageItems }];
    var ents = [];
    var containerCount = 0;
    var serviceCount = 0;
    if (snap.containers && snap.containers.available) {
      (snap.containers.items || []).filter(function (c) { return c.state === 'running'; }).forEach(function (c) {
        var extra = containerCount >= 8;
        containerCount++;
        ents.push({ icon: 'i-box', label: entityLabelOf('container', c.id, c.name), desc: '容器 · ' + fmtPct1(c.cpu_pct) + ' CPU', entity: ent('container', c.id), goFirst: 'containers', extra: extra });
      });
    }
    if (snap.services && snap.services.available) {
      (snap.services.items || []).forEach(function (s) {
        var extra = serviceCount >= 5;
        serviceCount++;
        ents.push({ icon: 'i-server', label: entityLabelOf('service', s.name, s.name), desc: '系统服务', entity: ent('service', s.name), goFirst: 'containers', extra: extra });
      });
    }
    if (ents.length) {
      var entCaps = [];
      if (containerCount > 8) entCaps.push('前 8 个容器');
      if (serviceCount > 5) entCaps.push('前 5 个服务');
      groups.push({
        group: '容器与服务',
        items: ents,
        hint: entCaps.length ? ('仅显示' + entCaps.join('、') + '，输入关键字可查找全部') : ''
      });
    }
    var dstorage = snap.storage || {};
    if ((dstorage.disks || []).length) {
      var diskEnts = dstorage.disks.map(function (d, idx) {
        var bits = ['硬盘', fmtBytes(d.size_bytes), d.type || '磁盘'];
        if (d.temp_c != null) bits.push(fmtTemp(d.temp_c));
        return {
          icon: 'i-disk', label: entityLabelOf('disk', d.name, d.name),
          desc: bits.join(' · '),
          entity: ent('disk', d.name), goFirst: 'storage',
          extra: idx >= 8
        };
      });
      groups.push({
        group: '磁盘',
        items: diskEnts,
        hint: dstorage.disks.length > 8 ? '仅显示前 8 个硬盘，输入关键字可查找全部' : ''
      });
    }
    var procs = snap.processes || {};
    var procSeen = {};
    var procItems = [];
    (procs.top_cpu || []).concat(procs.top_mem || []).forEach(function (p) {
      if (!p || p.pid == null || procSeen[p.pid]) return;
      procSeen[p.pid] = true;
      var pbits = [];
      if (p.cpu_pct != null) pbits.push('CPU ' + fmtPct1(p.cpu_pct));
      if (p.mem_bytes != null) pbits.push('内存 ' + fmtBytes(p.mem_bytes));
      procItems.push({
        icon: 'i-proc',
        label: entityLabelOf('process', p.pid, p.name || ('PID ' + p.pid)),
        desc: '进程' + (pbits.length ? ' · ' + pbits.join(' · ') : ''),
        entity: ent('process', p.pid), goFirst: 'cpu',
        extra: procItems.length >= 8
      });
    });
    if (procItems.length) {
      groups.push({
        group: '进程',
        items: procItems,
        hint: procItems.length > 8 ? '仅列出占用较高的前 8 个进程，输入进程名或 PID 可再筛选' : ''
      });
    }
    var unread = state.unreadCount || 0;
    groups.push({
      group: '操作',
      items: [
        { icon: 'i-shield', label: '一键体检', desc: '检查本机当前状态', act: 'health' },
        { icon: 'i-gear', label: '设置', desc: '通用 · 规则 · 采集', act: 'settings' },
        { icon: 'i-alert', label: '告警规则', desc: '设置 · 提醒模式与规则', act: 'settings', pane: 'rules' },
        { icon: 'i-bell', label: '通知设置', desc: '设置 · 外部渠道与推送', act: 'settings', pane: 'notify' },
        { icon: 'i-sliders', label: '采集设置', desc: '设置 · 采集项与硬盘休眠', act: 'settings', pane: 'collect' },
        { icon: 'i-disk', label: '数据与清理', desc: '设置 · 存储占用与清空', act: 'settings', pane: 'data' },
        { icon: 'i-moon', label: '切换深色 / 浅色模式', desc: '外观', act: 'theme' },
        { icon: 'i-bell', label: '通知中心', desc: unread > 0 ? unread + ' 条未读' : '暂无未读', act: 'notifs' }
      ]
    });
    return groups;
  }

  function buildPalette() {
    var list = byId('paletteList');
    if (!list) return;
    list.innerHTML = '';
    pGroups = [];
    pItems = [];
    paletteGroupsData().forEach(function (group) {
      var head = document.createElement('div');
      head.className = 'pgroup';
      head.textContent = group.group;
      list.appendChild(head);
      var grp = { el: head, hintEl: null, count: 0 };
      pGroups.push(grp);
      group.items.forEach(function (it) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'pitem';
        btn.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#' + esc(it.icon) + '"/></svg><span>' + esc(it.label) + '</span>' +
          (it.desc ? '<span class="pdesc">' + esc(it.desc) + '</span>' : '');
        btn.addEventListener('click', function () { runPaletteItem(it); closePalette(); });
        list.appendChild(btn);
        pItems.push({
          btn: btn, item: it, groupEl: head,
          search: (it.label + ' ' + (it.desc || '')).toLowerCase()
        });
      });
      if (group.hint) {
        var hintEl = document.createElement('div');
        hintEl.className = 'pmore';
        hintEl.textContent = group.hint;
        list.appendChild(hintEl);
        grp.hintEl = hintEl;
      }
    });
  }

  function runPaletteItem(it) {
    if (it.go) {
      showPage(it.go);
    } else if (it.entity) {
      if (it.goFirst) showPage(it.goFirst);
      openEntity(it.entity);
    } else if (it.act === 'settings') {
      openSettings(it.pane || 'general');
    } else if (it.act === 'health') {
      openHealthCheck();
    } else if (it.act === 'theme') {
      if (themeBtn) themeBtn.click();
    } else if (it.act === 'notifs') {
      openNotifPanel();
    }
  }

  function visiblePaletteItems() {
    return pItems.filter(function (p) { return !p.btn.hidden; });
  }

  function setPaletteSelection() {
    var vis = visiblePaletteItems();
    if (!vis.length) return;
    paletteIndex = Math.max(0, Math.min(paletteIndex, vis.length - 1));
    vis.forEach(function (p, idx) { p.btn.classList.toggle('sel', idx === paletteIndex); });
    var sel = vis[paletteIndex];
    if (sel && sel.btn.scrollIntoView) sel.btn.scrollIntoView({ block: 'nearest' });
  }

  function filterPalette() {
    var input = byId('paletteInput');
    var list = byId('paletteList');
    if (!input || !list) return;
    var q = input.value.trim().toLowerCase();
    var visible = 0;
    var groupCounts = {};
    pItems.forEach(function (p) {
      // 空输入时只展示每组前 N 项，输入关键字后可在全部条目中搜索
      var show = q ? p.search.indexOf(q) !== -1 : !p.item.extra;
      p.btn.hidden = !show;
      if (show) {
        visible++;
        groupCounts[p.groupEl.textContent] = (groupCounts[p.groupEl.textContent] || 0) + 1;
      }
    });
    pGroups.forEach(function (g) {
      var has = groupCounts[g.el.textContent] > 0;
      g.el.hidden = !has;
      if (g.hintEl) g.hintEl.hidden = !!q || !has;
    });
    var empty = $('.pempty', list);
    if (!visible) {
      if (!empty) {
        empty = document.createElement('div');
        empty.className = 'pempty';
        empty.innerHTML = '<span>没有匹配的结果</span>' +
          '<span class="pempty-acts">' +
            '<button type="button" class="btn" data-palette-go="overview">回概览</button>' +
            '<button type="button" class="btn" data-palette-go="alerts">打开告警</button>' +
            '<button type="button" class="btn" data-palette-settings="1">打开设置</button>' +
          '</span>';
        list.appendChild(empty);
      }
    } else if (empty) {
      empty.parentNode.removeChild(empty);
    }
    setPaletteSelection();
  }

  function openPalette() {
    var palette = byId('palette');
    var input = byId('paletteInput');
    if (!palette || !input) return;
    if (state.notifOpen) closeNotifPanel();
    if (state.healthOpen) closeHealthCheck();
    if (state.conclOpen) closeConclModal();
    rememberFocus('palette');
    paletteOpen = true;
    palette.hidden = false;
    paletteIndex = 0;
    input.value = '';
    filterPalette();
    requestAnimationFrame(function () {
      palette.classList.add('on');
      input.focus();
    });
  }

  function closePalette() {
    var palette = byId('palette');
    if (!palette) return;
    paletteOpen = false;
    palette.classList.remove('on');
    setTimeout(function () { if (!paletteOpen) palette.hidden = true; }, 220);
    restoreFocus('palette');
  }

  // ---------- 设置面板 ----------

  function flushSettingsSaves() {
    if (state.admin === false) return;
    if (rulesSaveTimer) flushRuleSaveTimer();
    else if (state.rulesDirty && !rulesSaving) autoSaveRules();
    if (state.notifyDirty || notifySaveBusy || notifySaveQueued) {
      ensureNotifySaved().catch(function () {});
    }
  }

  function setSettingsPane(name) {
    if (pickPop) closePickPop(false);
    if (name !== 'notify') stopFeishuPolling();
    if (state.settingsPane && state.settingsPane !== name) flushSettingsSaves();
    state.settingsPane = name;
    $$('.snav').forEach(function (b) { b.classList.toggle('on', b.dataset.spane === name); });
    $$('.spane').forEach(function (p) { p.hidden = p.dataset.sbody !== name; });
    var titles = { general: '通用', rules: '告警规则', notify: '通知', collect: '采集', caps: '传感支持', data: '数据', about: '关于' };
    var titleEl = byId('settingsTitle');
    if (titleEl) titleEl.textContent = titles[name] || '设置';
    var head = byId('settingsHead');
    if (head) head.classList.remove('is-scrolled');
    var main = $('.settings-main');
    if (main) main.scrollTop = 0;
    if (name === 'rules') {
      if (!state.rulesDirty) renderRuleEditor(true);
      loadRulesMeta();
    } else if (name === 'notify') {
      loadNotify();
      if (state.feishuAuth && state.feishuAuth.status === 'pending') startFeishuPolling();
    } else if (name === 'data') {
      loadDataStats();
    } else if (name === 'general') {
      renderWatchAliasBox();
    }
  }
  function openSettings(pane, focusRule) {
    if (!settingsEl) return;
    if (state.notifOpen) closeNotifPanel();
    if (paletteOpen) closePalette();
    if (state.healthOpen) closeHealthCheck();
    if (state.conclOpen) closeConclModal();
    if (!settingsOpen) rememberFocus('settings');
    state.settingsFocusRule = focusRule || null;
    setSettingsPane(pane || 'general');
    settingsOpen = true;
    settingsEl.hidden = false;
    if (state.snapshot && !state.snapshot.loading) {
      var ctx = snapCtx(state.snapshot);
      renderCaps(ctx);
      renderSettingsState();
    }
    loadSettingsMeta();
    requestAnimationFrame(function () {
      settingsEl.classList.add('on');
      focusInto(settingsEl);
      if (focusRule) maybeFocusRuleCard();
    });
  }
  function closeSettings(force) {
    if (!settingsOpen || !settingsEl) return;
    if (pickPop) closePickPop(false);
    flushSettingsSaves();
    if (!rulesSaving && state.rulesDirty && $$('#settingsRules .rulecard.has-err').length) {
      state.rulesDirty = false;
      renderRuleEditor(true);
      setRulesState('', false);
    }
    settingsOpen = false;
    stopFeishuPolling();
    state.feishuAuth = null;
    state.feishuBusy = false;
    state.notifyLogOpen = false;
    settingsEl.classList.remove('on');
    setTimeout(function () { if (!settingsOpen) settingsEl.hidden = true; }, 300);
    restoreFocus('settings');
  }

  // ---------- 初始化交互 ----------

  function initPlatformHints() {
    var platform = (navigator.platform || '') + ' ' + (navigator.userAgent || '');
    var mac = /Mac|iPhone|iPad|iPod/i.test(platform);
    var keyTxt = mac ? '⌘K' : 'Ctrl K';
    var kbd = byId('searchKbd');
    if (kbd) kbd.textContent = keyTxt;
    var btn = byId('openPalette');
    if (btn) {
      btn.setAttribute('data-tip', '搜索页面、磁盘、容器、服务或操作（' + keyTxt + '）');
      btn.setAttribute('aria-label', '打开搜索（' + keyTxt + '）');
    }
  }

  function initStaticInteractions() {
    initInfoPopover();
    bindAnswerControls();
    bindLenses();
    bindModeControls();
    bindShare();
    bindHealthAndIssues();
    bindMoreSheet();
    finalizeLenses();
    bindOverviewHints();
    bindAlertTrendHover();
    bindHeatmap();
    bindHeatScroll();
    bindPickPops();
    bindAlertFiltersAndExport();
    bindNotificationCenter();
    bindBrandHome();
    bindStaticDelegation();
    bindMobileTabs();
    bindPalette();
    bindGlobalKeys();
    bindDrawer();
    bindSettingsEntry();
    bindSettingsControls();
    bindSettingsRules();
    bindAlertModal();
    bindDialog();
    bindFirstRun();
    bindTour();
    bindVisibility();
    bindStorageSync();
    bindPopState();
  }

  function bindAnswerControls() {
    var ansReasonsBtn = byId('answerReasonsBtn');
    if (ansReasonsBtn) ansReasonsBtn.addEventListener('click', function () {
      state.answerOpen = !state.answerOpen;
      ansReasonsBtn.setAttribute('aria-expanded', state.answerOpen ? 'true' : 'false');
      var box = byId('answerReasons');
      // 面板折叠时 renderAnswer 只隐藏不写入依据 HTML；首次点开时按当前快照立即补渲染，
      // 不等到下一轮刷新（loading 快照没有 judgment，此时保持空态等快照到达）
      if (box && state.answerOpen && state.snapshot && state.snapshot.judgment) {
        renderAnswer(snapCtx(state.snapshot));
        box = byId('answerReasons');
      }
      if (box) box.hidden = !(state.answerOpen && box.innerHTML);
    });
    var ovStatBtn = byId('ovStatBtn');
    if (ovStatBtn) ovStatBtn.addEventListener('click', openConclModal);
    var conclClose = byId('conclClose');
    if (conclClose) conclClose.addEventListener('click', closeConclModal);
    var conclScrim = byId('conclScrim');
    if (conclScrim) conclScrim.addEventListener('click', closeConclModal);
    var undoBtn = byId('undoBtn');
    if (undoBtn) undoBtn.addEventListener('click', runUndo);
  }

  function bindLenses() {
    navLens = initLens(byId('mainNav'), function (btn) { showPage(btn.dataset.page); });
    rangeLens = initLens(byId('rangeSeg'), function (btn) { selectRange(btn.dataset.range); });
    trendTabsLens = initLens(byId('trendTabs'), function (btn) { applyOvTrend(btn.dataset.ovtrend); });
    trendRangeLens = initLens(byId('ovRangeSeg'), function (btn) { selectRange(btn.dataset.range); });
    alertRangeLens = initLens(byId('alertRangeSeg'), function (btn) { setAlertRange(Number(btn.dataset.arange)); });
    // 类别筛选与时间范围共用同一套分段胶囊（同一指示块与同一时长）
    alertCatLens = initLens(byId('alertFilterCats'), function (btn) { setAlertFilter({ cat: btn.dataset.afCat || '' }); });
    boxLens = initLens(byId('boxTabs'), function (btn) { switchBoxTab(btn.dataset.box); });
    baselineLens = initLens(byId('baselineTabs'), function (btn) { setBaselineTab(btn.dataset.baseline); });
    baselinePeriodLens = initLens(byId('baselinePeriods'), function (btn) { setReplayPeriod(btn.dataset.replayPeriod); });
    baselineMetricLens = initLens(byId('baselineMetrics'), function (btn) { setBaselineMetric(btn.dataset.baselineMetric); });
    initBaselineTips();
    procSortLens = initLens(byId('procSortSeg'), function (btn) { setProcSort(btn.dataset.procSort); });
    memProcSortLens = initLens(byId('memProcSortSeg'), function (btn) { setProcSort(btn.dataset.procSort); });
    var storageModeSeg = byId('storageModeSeg');
    if (storageModeSeg) {
      var sml = initLens(storageModeSeg, function (btn) { setStorageMode(btn.dataset.smode); });
      if (sml) storageModeLenses.storageModeSeg = sml;
    }
  }

  function bindModeControls() {
    // 外观主题：与顶栏月亮 / 太阳按钮共用同一写入入口，所有登录用户可切换
    var themeSeg = byId('setTheme');
    if (themeSeg) {
      themeSeg.addEventListener('click', function (e) {
        var btn = e.target && e.target.closest ? e.target.closest('.rseg-btn') : null;
        if (!btn || !themeSeg.contains(btn) || btn.disabled) return;
        var next = btn.dataset.themeOpt === 'dark' ? 'dark' : 'light';
        if (next === currentTheme() && !themeUrlOverride) return;
        putThemeSetting(next, { flash: true }).catch(function (err) {
          showFlash((err && err.message) || '保存失败');
        });
      });
    }

    var settingsModeSeg = byId('setStorageMode');
    if (settingsModeSeg) {
      settingsModeSeg.addEventListener('click', function (e) {
        var btn = e.target && e.target.closest ? e.target.closest('.rseg-btn') : null;
        if (!btn || !settingsModeSeg.contains(btn)) return;
        setStorageMode(btn.dataset.smode);
      });
    }

    // 提醒模式：安静（默认）/ 标准（统一分段控件，不再使用滑动镜头）
    var profileGroup = byId('setProfile');
    if (profileGroup) {
      profileGroup.addEventListener('click', function (e) {
        var btn = e.target && e.target.closest ? e.target.closest('.rseg-btn') : null;
        if (!btn || !profileGroup.contains(btn) || btn.disabled) return;
        var p = btn.dataset.profile === 'standard' ? 'standard' : 'quiet';
        if (state.admin === false) {
          showFlash('需要管理员权限才能修改设置');
          renderSettingsState();
          return;
        }
        if ((currentSettings().alert_profile || 'quiet') === p) return;
        putSettings({ alert_profile: p }).then(function () {
          showFlash(p === 'quiet' ? '已切换到安静模式：磁盘写入与网络流量默认仅记录' : '已切换到标准模式：所有规则默认主动提醒');
          loadRulesMeta();
        }).catch(function (err) {
          showFlash((err && err.message) || '保存失败');
        });
      });
    }
  }

  function bindShare() {
    // 截图与分享：统一入口 + 状态图 / 页面截图页签 + 隐藏敏感信息开关
    shareEl = byId('shareModal');
    shareLens = initLens(byId('shareTabs'), function (btn) { setShareTab(btn.dataset.share); });
    var shareBtn = byId('shareBtn');
    if (shareBtn) shareBtn.addEventListener('click', openShare);
    var shareCloseEl = byId('shareClose');
    if (shareCloseEl) shareCloseEl.addEventListener('click', closeShare);
    var shareScrimEl = byId('shareScrim');
    if (shareScrimEl) shareScrimEl.addEventListener('click', closeShare);
    var shareHideEl = byId('shareHide');
    if (shareHideEl) shareHideEl.addEventListener('click', toggleShareHide);
    var shareDownloadEl = byId('shareDownload');
    if (shareDownloadEl) shareDownloadEl.addEventListener('click', function () {
      getShareBlob(function (blob, filename) {
        if (!blob) return;
        downloadBlob(blob, filename);
        doneMark(shareDownloadEl, '已开始下载');
      });
    });
    var shareCopyImgEl = byId('shareCopyImg');
    if (shareCopyImgEl) shareCopyImgEl.addEventListener('click', function () {
      if (!navigator.clipboard || !window.ClipboardItem) {
        showFlash('当前浏览器不支持复制图片，可下载 PNG 或复制摘要');
        return;
      }
      getShareBlob(function (blob) {
        if (!blob) return;
        var item = new window.ClipboardItem({ 'image/png': blob });
        navigator.clipboard.write([item]).then(function () {
          doneMark(shareCopyImgEl, '已复制图片');
        }).catch(function () {
          showFlash('宿主页面不允许写入剪贴板，请改用下载 PNG 或复制摘要');
        });
      });
    });
    var shareCopySummaryEl = byId('shareCopySummary');
    if (shareCopySummaryEl) shareCopySummaryEl.addEventListener('click', function () {
      copySummaryWith(shareCopySummaryEl);
    });
  }

  function bindHealthAndIssues() {
    // 一键体检弹层（0.4.0）
    healthEl = byId('healthModal');
    var healthBtnEl = byId('healthBtn');
    if (healthBtnEl) healthBtnEl.addEventListener('click', openHealthCheck);
    var healthCloseEl = byId('healthClose');
    if (healthCloseEl) healthCloseEl.addEventListener('click', closeHealthCheck);
    var healthScrimEl = byId('healthScrim');
    if (healthScrimEl) healthScrimEl.addEventListener('click', closeHealthCheck);
    var healthCopySummaryEl = byId('healthCopySummary');
    if (healthCopySummaryEl) healthCopySummaryEl.addEventListener('click', function () {
      var txt = (state.health && state.health.share_text) || '';
      if (!txt) { showFlash('体检摘要还没生成'); return; }
      copyText(txt).then(function () {
        doneMark(healthCopySummaryEl, '已复制摘要');
      }).catch(function () {
        showFlash('复制失败，请长按或手动选择文本');
      });
    });
    var copySummaryBtn = byId('copySummaryBtn');
    if (copySummaryBtn) copySummaryBtn.addEventListener('click', function () {
      copySummaryWith(copySummaryBtn);
    });
    var issuesLink = byId('issuesLink');
    if (issuesLink) issuesLink.addEventListener('click', function (e) {
      e.preventDefault();
      var href = issuesLink.href || issuesLink.getAttribute('href') || '';
      if (!href) return;
      var win = null;
      try { win = window.open(href, '_blank', 'noopener'); } catch (err) { win = null; }
      if (win) {
        try { win.opener = null; } catch (openerErr) {}
        return;
      }
      copyText(href).then(function () {
        showFlash('新窗口被拦截，已复制 Issues 链接');
      }).catch(function () {
        showFlash('新窗口被拦截，请手动访问：' + href);
      });
    });
  }

  function bindMoreSheet() {
    // 移动端「更多」页面网格
    moreEl = byId('moreSheet');
    var moreCloseEl = byId('moreClose');
    if (moreCloseEl) moreCloseEl.addEventListener('click', closeMoreSheet);
    var moreScrimEl = byId('moreScrim');
    if (moreScrimEl) moreScrimEl.addEventListener('click', closeMoreSheet);
    var moreGridEl = byId('moreGrid');
    if (moreGridEl) moreGridEl.addEventListener('click', function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      var pageBtn = t.closest('[data-more-page]');
      if (pageBtn) {
        var pid = pageBtn.dataset.morePage;
        closeMoreSheet();
        if (PAGES.indexOf(pid) !== -1) showPage(pid);
        return;
      }
      var actBtn = t.closest('[data-more-act]');
      if (actBtn) {
        var act = actBtn.dataset.moreAct;
        closeMoreSheet();
        if (act === 'settings') openSettings('general');
        else if (act === 'palette') { buildPalette(); openPalette(); }
        else if (act === 'health') openHealthCheck();
      }
    });
  }

  function finalizeLenses() {
    allLenses = [navLens, rangeLens, trendTabsLens, trendRangeLens, alertRangeLens, alertCatLens, boxLens, baselineLens, baselinePeriodLens, baselineMetricLens, procSortLens, memProcSortLens, storageModeLenses.storageModeSeg, shareLens].filter(Boolean);
    syncRangeControls(false);
    if (alertRangeLens) {
      var arActive = $('.seg.on', byId('alertRangeSeg'));
      if (arActive) alertRangeLens.set(arActive, false);
    }
    window.addEventListener('resize', function () {
      syncDrawerModal();
      allLenses.forEach(function (l) { if (l) l.refresh(); });
    });
  }

  function bindOverviewHints() {
    // 此刻圆环：悬停 / 聚焦时凸显对应分段，并标记图例对应行
    var nowGridEl = byId('nowGrid');
    if (nowGridEl) {
      nowGridEl.addEventListener('pointerover', function (e) {
        var el = e.target && e.target.closest ? e.target.closest('[data-seg]') : null;
        hotNowRing(el);
      });
      nowGridEl.addEventListener('pointerleave', function () { hotNowRing(null); });
      nowGridEl.addEventListener('focusin', function (e) {
        var el = e.target && e.target.closest ? e.target.closest('[data-seg]') : null;
        hotNowRing(el);
      });
      nowGridEl.addEventListener('focusout', function () { hotNowRing(null); });
    }

    // 数值范围提示（存储条随快照重绘，事件委托到容器）
    [byId('stackbar'), byId('stackLegend')].forEach(function (host) {
      if (!host) return;
      host.addEventListener('pointerover', function (e) {
        var el = e.target && e.target.closest ? e.target.closest('[data-key]') : null;
        stackHover(el ? el.dataset.key : null);
      });
      host.addEventListener('pointerleave', function () { stackHover(null); });
    });
  }

  function bindAlertTrendHover() {
    // 每日分布柱悬停提示
    alertTrendTipEl = byId('alertTrendTip');
    var trendBarsEl = byId('alertTrendBars');
    if (trendBarsEl) {
      var trendBarOf = function (target) {
        return target && target.closest ? target.closest('.al-tbar[data-date]') : null;
      };
      var setTrendHot = function (bar) {
        trendBarsEl.classList.toggle('hovering', !!bar);
        $$('.al-tbar', trendBarsEl).forEach(function (b) { b.classList.toggle('hot', b === bar); });
      };
      trendBarsEl.addEventListener('pointerover', function (e) {
        var bar = trendBarOf(e.target);
        if (!bar) return;
        setTrendHot(bar);
        showAlertTrendTip(bar, e);
      });
      trendBarsEl.addEventListener('pointermove', function (e) {
        if (alertTrendTipEl && alertTrendTipEl.classList.contains('on')) positionAlertTrendTip(e);
      });
      trendBarsEl.addEventListener('pointerout', function (e) {
        var bar = trendBarOf(e.target);
        if (!bar) return;
        var to = trendBarOf(e.relatedTarget);
        if (!to) { setTrendHot(null); hideAlertTrendTip(); }
      });
      trendBarsEl.addEventListener('pointerleave', function () {
        setTrendHot(null);
        hideAlertTrendTip();
      });
      trendBarsEl.addEventListener('pointerdown', function (e) {
        var bar = trendBarOf(e.target);
        if (!bar) return;
        setTrendHot(bar);
        showAlertTrendTip(bar, e);
      });
    }
  }

  function bindHeatmap() {
    // 热力图悬停提示
    heatTipEl = byId('heatTip');
    var heatGrid = byId('heatGrid');
    if (heatGrid) {
      var toggleHeatPin = function (cell) {
        if (!cell) return;
        if (heatPinned === cell) {
          heatPinned = null;
          heatFxSetLocked(false);
          heatFxTarget(cell);
          hideHeatTip(true);
          return;
        }
        heatPinned = cell;
        heatFxTarget(cell);
        heatFxSetLocked(true);
        showHeatTip(cell, null);
      };
      heatGrid.addEventListener('pointerenter', function () {
        if (heatFx) heatFx.pointerIn = true;
      });
      heatGrid.addEventListener('pointerover', function (e) {
        var cell = heatCellOf(e.target);
        if (!cell) return;
        if (heatPinned) return;
        heatFxTarget(cell);
        showHeatTip(cell, e);
      });
      heatGrid.addEventListener('pointerdown', function (e) {
        var cell = heatCellOf(e.target);
        if (!cell) return;
        heatFxTarget(cell);
        heatFxPulse();
      });
      heatGrid.addEventListener('pointermove', function (e) {
        if (!heatPinned && heatTipEl && heatTipEl.classList.contains('on')) positionHeatTip(e);
      });
      heatGrid.addEventListener('pointerout', function (e) {
        if (heatPinned) return;
        var cell = heatCellOf(e.target);
        if (!cell) return;
        var to = heatCellOf(e.relatedTarget);
        if (!to) hideHeatTip(false);
      });
      heatGrid.addEventListener('pointerleave', function () {
        if (heatFx) heatFx.pointerIn = false;
        hideHeatTip(false);
        heatFxRelease();
      });
      heatGrid.addEventListener('focusin', function (e) {
        var cell = heatCellOf(e.target);
        if (cell) {
          if (heatPinned && heatPinned !== cell) {
            heatPinned = null;
            heatFxSetLocked(false);
          }
          var cells = heatCells();
          var ci = cells.indexOf(cell);
          if (ci >= 0) cells.forEach(function (c, i) { c.tabIndex = i === ci ? 0 : -1; });
          heatFxTarget(cell);
          showHeatTip(cell, null);
        }
      });
      heatGrid.addEventListener('focusout', function (e) {
        var cell = heatCellOf(e.target);
        if (!cell) return;
        var to = heatCellOf(e.relatedTarget);
        if (!to) {
          heatPinned = null;
          heatFxSetLocked(false);
          hideHeatTip(true);
          setTimeout(heatFxRelease, 0);
        }
      });
      heatGrid.addEventListener('click', function (e) {
        var cell = heatCellOf(e.target);
        if (!cell) return;
        e.preventDefault();
        var cnt = Number(cell.dataset.count) || 0;
        heatFxTarget(cell);
        heatFxPulse();
        // 有告警的一天：直接列出当天记录；没有告警的一天：固定日期提示
        if (cnt > 0) {
          heatPinned = null;
          heatFxSetLocked(false);
          hideHeatTip(true);
          openHeatDay(cell.dataset.date, cnt);
          return;
        }
        toggleHeatPin(cell);
      });
      heatGrid.addEventListener('keydown', function (e) {
        var cell = heatCellOf(e.target);
        if (!cell) return;
        handleHeatmapKey(e, cell, toggleHeatPin);
      });
      document.addEventListener('click', function (e) {
        if (!heatPinned) return;
        if (heatCellOf(e.target)) return;
        heatPinned = null;
        heatFxSetLocked(false);
        hideHeatTip(true);
        heatFxRelease();
      });
    }
  }

  function heatCellOf(target) {
    return target && target.closest ? target.closest('.gh-cell[data-date]') : null;
  }

  function heatCells() {
    var grid = byId('heatGrid');
    if (!grid) return [];
    var list = Array.prototype.slice.call(grid.querySelectorAll('.gh-cell[data-date]'));
    // DOM 按行语义排列，方向键逻辑仍按日期顺序索引
    list.sort(function (a, b) { return Number(a.dataset.idx) - Number(b.dataset.idx); });
    return list;
  }

  function moveHeatFocus(cells, idx) {
    if (idx < 0 || idx >= cells.length) return;
    cells.forEach(function (c, i) { c.tabIndex = i === idx ? 0 : -1; });
    cells[idx].focus();
  }

  // 焦点环是否仍有理由停留：固定提示 / 指针在网格内 / 键盘焦点可见
  function heatRingHeld() {
    if (heatPinned) return true;
    if (heatFx && heatFx.pointerIn) return true;
    var ae = document.activeElement;
    var grid = byId('heatGrid');
    if (ae && grid && grid.contains(ae)) {
      try { return ae.matches(':focus-visible'); } catch (err) { return true; }
    }
    return false;
  }

  function heatFxRelease() {
    if (heatRingHeld()) return;
    heatFxHide();
  }

  function handleHeatmapKey(e, cell, toggleHeatPin) {
    var cells = heatCells();
    var idx = cells.indexOf(cell);
    if (idx < 0) return;
    var next = -1;
    if (e.key === 'ArrowRight') next = idx + 7;
    else if (e.key === 'ArrowLeft') next = idx - 7;
    else if (e.key === 'ArrowDown') next = idx + 1;
    else if (e.key === 'ArrowUp') next = idx - 1;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = cells.length - 1;
    else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      var keyCnt = Number(cell.dataset.count) || 0;
      heatFxTarget(cell);
      heatFxPulse();
      if (keyCnt > 0) {
        heatPinned = null;
        heatFxSetLocked(false);
        hideHeatTip(true);
        openHeatDay(cell.dataset.date, keyCnt);
      } else {
        toggleHeatPin(cell);
      }
      return;
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      var wasLocked = !!heatPinned;
      heatPinned = null;
      heatFxSetLocked(false);
      hideHeatTip(true);
      if (wasLocked) heatFxTarget(cell);
      heatFxRelease();
      return;
    }
    if (next >= 0) {
      e.preventDefault();
      moveHeatFocus(cells, next);
    }
  }

  function bindHeatScroll() {
    var heatScroll = byId('heatScroll');
    if (heatScroll) heatScroll.addEventListener('scroll', function () {
      if (heatPinned && heatPinned.isConnected) {
        showHeatTip(heatPinned, null);
        return;
      }
      heatPinned = null;
      heatFxSetLocked(false);
      hideHeatTip(true);
    });
  }

  function bindPickPops() {
    // 自绘选择器：日历年份 / 记录年份 / 记录月份（浮层卡 + 键盘 ↑↓/Enter/Esc + 焦点归还）
    var heatYearBtn = byId('heatYearBtn');
    if (heatYearBtn) {
      heatYearBtn.addEventListener('click', function () {
        openPickPop(heatYearBtn, heatYearPopHtml, function (val) {
          selectHeatYear(Number(val));
        });
      });
    }
    var alertYearBtn = byId('alertYearBtn');
    if (alertYearBtn) {
      alertYearBtn.addEventListener('click', function () {
        openPickPop(alertYearBtn, recordYearPopHtml, function (val) {
          setAlertFilter({ year: val || '' });
        });
      });
    }
    var alertMonthBtn = byId('alertMonthBtn');
    if (alertMonthBtn) {
      alertMonthBtn.addEventListener('click', function () {
        openPickPop(alertMonthBtn, recordMonthPopHtml, function (val) {
          if (!val) { setAlertFilter({ month: '' }); return; }
          var f = state.alertFilter || {};
          var year = String(f.year || state.heatmapYear || new Date().getFullYear());
          setAlertFilter({ year: year, month: year + '-' + pad2(Number(val)) });
        });
      });
    }
    // 点击浮层外部收起
    document.addEventListener('click', function (e) {
      if (!pickPop) return;
      var t = e.target;
      if (!t || !t.closest) return;
      if (pickTrigger && pickTrigger.contains(t)) return;
      if (t.closest('.pick-pop')) return;
      closePickPop(false);
    }, true);
    // 页面滚动 / 窗口缩放时浮层跟随触发器
    window.addEventListener('scroll', function () {
      if (pickPop) positionPickPop(pickTrigger, pickPop);
    }, true);
    window.addEventListener('resize', function () {
      if (pickPop) positionPickPop(pickTrigger, pickPop);
    });
    document.addEventListener('keydown', function (e) {
      if (!pickPop) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        closePickPop(true);
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        closePickPop(true);
        return;
      }
      if (!pickPop.contains(document.activeElement)) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (!pickItems.length) return;
        pickIndex = (pickIndex + (e.key === 'ArrowDown' ? 1 : -1) + pickItems.length) % pickItems.length;
        pickItems.forEach(function (el, i) { el.classList.toggle('is-kbd', i === pickIndex); });
        if (pickItems[pickIndex].focus) pickItems[pickIndex].focus();
        return;
      }
      if (e.key === 'Enter' || e.key === ' ') {
        var cur = pickItems[pickIndex];
        if (cur) { e.preventDefault(); cur.click(); }
      }
    });
  }

  function bindAlertFiltersAndExport() {
    // 告警记录筛选：类别芯片 + 年月 + 清除
    var afGroup = byId('alertFilters');
    if (afGroup) {
      afGroup.addEventListener('click', function (e) {
        var chip = e.target && e.target.closest ? e.target.closest('[data-af-cat]') : null;
        if (chip) {
          e.preventDefault();
          setAlertFilter({ cat: chip.dataset.afCat || '' });
          return;
        }
        var clear = e.target && e.target.closest ? e.target.closest('#alertFilterClear') : null;
        if (clear) {
          e.preventDefault();
          clearAlertFilter();
        }
      });
    }
    var alertOnlyBtn = byId('alertOnlyCall');
    if (alertOnlyBtn) alertOnlyBtn.addEventListener('click', function () {
      state.alertOnlyCall = !state.alertOnlyCall;
      alertOnlyBtn.setAttribute('aria-pressed', state.alertOnlyCall ? 'true' : 'false');
      alertOnlyBtn.classList.toggle('on', state.alertOnlyCall);
      state.alertPage = 1;
      state.alertsAt = 0;
      alertsToken++;
      state.alertsLoading = false;
      renderAlertFilters();
      renderAlertRecords();
      loadAlerts({ page: 1, limit: state.alertPageSize });
    });
    var alertExportBtn = byId('alertExportBtn');
    if (alertExportBtn) alertExportBtn.addEventListener('click', function () {
      if (alertExportBtn.disabled) return;
      var url = 'api/alerts/export?days=' + encodeURIComponent(state.alertRange);
      var f = state.alertFilter || { cat: '', year: '', month: '' };
      if (f.month) url += '&month=' + encodeURIComponent(f.month);
      else if (f.year) url += '&year=' + encodeURIComponent(f.year);
      var fRules = alertFilterRules(f.cat);
      if (fRules.length) url += '&rule=' + encodeURIComponent(fRules.join(','));
      if (state.alertOnlyCall) url += '&call=1';
      alertExportBtn.disabled = true;
      fetchCsv(url).then(function (res) {
        alertExportBtn.disabled = false;
        downloadBlob(res.blob, res.filename);
        doneMark(alertExportBtn, '已导出');
        showFlash(res.truncated ? ('已导出前 ' + res.rows + ' 条（达到上限）')
          : ('已导出 ' + res.rows + ' 条告警记录（含范围、条数与时区）'));
      }).catch(function (err) {
        alertExportBtn.disabled = false;
        if (err && err.status === 403) state.admin = false;
        showFlash((err && err.message) || '导出失败');
      });
    });
    // 设置 → 数据：导出历史聚合（先选粒度，再点导出 CSV）
    var grainSeg = byId('exportGrain');
    var exportHistoryBtn = byId('exportHistoryBtn');
    var exportGrain = 'hour';
    if (grainSeg) {
      var grainOn = $('.rseg-btn.on', grainSeg);
      if (grainOn && grainOn.dataset.exportGrain) exportGrain = grainOn.dataset.exportGrain;
      grainSeg.addEventListener('click', function (e) {
        var btn = e.target && e.target.closest ? e.target.closest('.rseg-btn') : null;
        if (!btn || !grainSeg.contains(btn) || btn.disabled) return;
        var g = btn.dataset.exportGrain;
        if (g !== 'minute' && g !== 'hour' && g !== 'day') return;
        exportGrain = g;
        $$('.rseg-btn', grainSeg).forEach(function (b) {
          var on = b === btn;
          if (b.classList.contains('on') !== on) b.classList.toggle('on', on);
          b.setAttribute('aria-checked', on ? 'true' : 'false');
        });
      });
    }
    if (exportHistoryBtn) {
      exportHistoryBtn.addEventListener('click', function () {
        if (exportHistoryBtn.disabled) return;
        var g = exportGrain;
        var gLabel = g === 'minute' ? '分钟聚合' : (g === 'day' ? '日聚合' : '小时聚合');
        exportHistoryBtn.disabled = true;
        fetchCsv('api/history/export?granularity=' + encodeURIComponent(g)).then(function (res) {
          exportHistoryBtn.disabled = false;
          downloadBlob(res.blob, res.filename);
          doneMark(exportHistoryBtn, '已导出');
          showFlash(res.truncated ? ('已导出前 ' + res.rows + ' 行（达到上限）')
            : ('已导出 ' + res.rows + ' 行' + gLabel));
        }).catch(function (err) {
          exportHistoryBtn.disabled = false;
          showFlash((err && err.message) || '导出失败');
        });
      });
    }
  }

  function bindNotificationCenter() {
    // 通知中心
    notifEl = byId('notifPanel');
    var notifScrim = byId('notifScrim');
    var notifClose = byId('notifClose');
    var notifReadAll = byId('notifReadAll');
    var notifMore = byId('notifMore');
    var notifAll = byId('notifAll');
    if (notifScrim) notifScrim.addEventListener('click', closeNotifPanel);
    if (notifClose) notifClose.addEventListener('click', closeNotifPanel);
    if (notifReadAll) notifReadAll.addEventListener('click', function () { markNotificationsRead(null, true); });
    if (notifMore) notifMore.addEventListener('click', function () { loadNotifications(false); });
    if (notifAll) notifAll.addEventListener('click', function () { closeNotifPanel(); showPage('alerts'); });
    var bell = byId('bellBtn');
    if (bell) bell.addEventListener('click', function () {
      if (state.notifOpen) closeNotifPanel();
      else openNotifPanel();
    });
    updateBellUnread(state.unreadCount);
  }

  function bindBrandHome() {
    // 品牌回到概览
    var brand = byId('brandHome');
    if (brand) brand.addEventListener('click', function (e) { e.preventDefault(); showPage('overview'); });
  }

  // ---------- 事件委托与全局交互 ----------

  function bindStaticDelegation() {
    document.addEventListener('click', handleStaticClick);
    document.addEventListener('change', handleNotifyChange);
    document.addEventListener('input', handleNotifyInput);
    document.addEventListener('keydown', handleNotifyEnter);
    document.addEventListener('keydown', handleRoleKeydown);
    $$('[data-go]').forEach(function (el) {
      if (el.tagName === 'BUTTON') return;
      el.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); showPage(el.dataset.go); }
      });
    });
  }

  function handleStaticClick(e) {
    var t = e.target;
    if (!t || !t.closest) return;
    if (handleStaticClickPalette(t, e) !== false) return;
    if (popEl && popEl.contains(t)) return;
    if (popEl && popEl.classList.contains('on')) closePop(true);
    if (handleStaticClickEmpty(t, e) !== false) return;
    if (handleStaticClickAlert(t, e) !== false) return;
    if (handleStaticClickRuleSwitch(t, e) !== false) return;
    if (handleStaticClickRetry(t, e) !== false) return;
    if (handleStaticClickNotifyControls(t, e) !== false) return;
    if (handleStaticClickNotifyAuth(t, e) !== false) return;
    if (handleStaticClickNotifyLog(t, e) !== false) return;
    if (handleStaticClickEntity(t, e) !== false) return;
    if (handleStaticClickReplayHealth(t, e) !== false) return;
    if (handleStaticClickNav(t, e) !== false) return;
    if (handleStaticClickProc(t, e) !== false) return;
    handleStaticClickTabs(t, e);
  }

  function handleStaticClickPalette(t, e) {
    var palGo = t.closest('[data-palette-go]');
    if (palGo) {
      e.preventDefault();
      closePalette();
      var palPage = palGo.dataset.paletteGo;
      if (PAGES.indexOf(palPage) !== -1) showPage(palPage);
      return;
    }
    var palSet = t.closest('[data-palette-settings]');
    if (palSet) {
      e.preventDefault();
      closePalette();
      openSettings('general');
      return;
    }
    var infoEl = t.closest(POP_SELECTOR);
    if (infoEl) {
      e.preventDefault();
      if (popPinned && popTrigger === infoEl) closePop(true);
      else openPopFor(infoEl, true);
      return;
    }
    return false;
  }

  function handleStaticClickEmpty(t, e) {
    var emptyAct = t.closest('[data-empty-act]');
    if (emptyAct) {
      e.preventDefault();
      var act = emptyAct.dataset.emptyAct;
      if (act === 'calendar') scrollToId('heatTitle');
      else if (act === 'rules') scrollToId('rulesTitle');
      else if (act === 'clear') clearAlertFilter();
      else if (act === 'retry-alerts') loadAlerts({ page: state.alertPage, limit: state.alertPageSize });
      else if (act === 'retry-heat') loadHeatmap(state.heatmapYear || null, true);
      return;
    }
    var retryHistoryEl = t.closest('[data-retry-history]');
    if (retryHistoryEl) {
      e.preventDefault();
      loadHistory(state.historyRange);
      return;
    }
    var notifRetryEl = t.closest('[data-notif-retry]');
    if (notifRetryEl) {
      e.preventDefault();
      e.stopPropagation();
      loadNotifications(true);
      return;
    }
    var notifReadEl = t.closest('[data-notif-read]');
    if (notifReadEl) {
      e.preventDefault();
      e.stopPropagation();
      markNotificationsRead([notifReadEl.dataset.notifRead]);
      return;
    }
    return false;
  }

  function handleStaticClickAlert(t, e) {
    var alertStateEl = t.closest('[data-alert-state]');
    if (alertStateEl) {
      e.preventDefault();
      if (alertStateEl.disabled) return;
      setAlertState(Number(alertStateEl.dataset.alertId), alertStateEl.dataset.alertState);
      return;
    }
    var alertSnoozeEl = t.closest('[data-alert-snooze]');
    if (alertSnoozeEl) {
      e.preventDefault();
      if (alertSnoozeEl.disabled) return;
      setAlertState(Number(alertSnoozeEl.dataset.alertId), 'snoozed',
        { minutes: Number(alertSnoozeEl.dataset.alertSnooze) || 30 });
      return;
    }
    var dialogConfirm = t.closest('[data-dialog-confirm]');
    if (dialogConfirm) {
      e.preventDefault();
      var fn = confirmAction;
      closeDialog();
      if (fn) fn();
      return;
    }
    var dialogCancel = t.closest('[data-dialog-cancel]');
    if (dialogCancel) {
      e.preventDefault();
      closeDialog();
      return;
    }
    var heatDayItem = t.closest('[data-alert-ev]');
    if (heatDayItem) {
      e.preventDefault();
      var evId = heatDayItem.dataset.alertEv;
      closeDialog();
      if (evId) openEntity(ent('alert', evId));
      return;
    }
    return false;
  }

  function handleStaticClickRuleSwitch(t, e) {
    var ruleSwitch = t.closest('[data-rule-enabled]');
    if (ruleSwitch) {
      e.preventDefault();
      if (ruleSwitch.disabled || state.admin === false) {
        showFlash('需要管理员权限才能修改规则');
        return;
      }
      var on = !ruleSwitch.classList.contains('on');
      var rcard = ruleSwitch.closest('.rulecard');
      var rrule = rcard ? ruleById(rcard.dataset.rule) : null;
      setRuleSwitchState(rcard, on);
      if (rrule && rcard) {
        if (!on) {
          // 停用规则与提醒方式「停用」是同一状态，保持两个控件一致
          setRuleEnumSelection(rcard, 'mode', 'off');
        } else {
          var modeGrp = $('[data-rule-enum="mode"]', rcard);
          var modeOn = modeGrp ? modeGrp.querySelector('.rseg-btn.on') : null;
          if (modeOn && modeOn.getAttribute('data-rule-enum-val') === 'off') {
            var defMode = (rrule.defaults && rrule.defaults.mode) || 'call';
            setRuleEnumSelection(rcard, 'mode', defMode);
          }
        }
        refreshRuleCard(rrule, rcard);
      }
      updateRulesStatus();
      scheduleRulesSave(0);
      return;
    }
    return false;
  }

  function handleStaticClickRetry(t, e) {
    var dataRetry = t.closest('[data-data-retry]');
    if (dataRetry) {
      e.preventDefault();
      loadDataStats(true);
      return;
    }
    var notifyRetry = t.closest('[data-notify-retry]');
    if (notifyRetry) {
      e.preventDefault();
      state.notify = null;
      state.notifyError = '';
      state.notifyDraft = null;
      state.notifyDirty = false;
      loadNotify(true);
      return;
    }
    return false;
  }

  function handleStaticClickNotifyControls(t, e) {
    var notifyDdTrigger = t.closest('[data-notify-dd-trigger]');
    if (notifyDdTrigger) {
      e.preventDefault();
      var ddKind = notifyDdTrigger.dataset.notifyDdTrigger;
      openPickPop(notifyDdTrigger, ddKind === 'preset' ? notifyPresetPopHtml : notifySecurityPopHtml, function (val) {
        if (ddKind === 'preset') {
          applyEmailPreset(val);
          return;
        }
        applyFormToDraft();
        var dd = notifyDraft();
        if (!dd.channels.email) dd.channels.email = {};
        dd.channels.email.security = val === 'starttls' ? 'starttls' : 'ssl';
        markNotifyDirty();
        renderNotify(true);
        saveNotify();
      }, { className: 'dd-pop dd-pop-left' });
      return;
    }
    var notifySev = t.closest('[data-notify-sev]');
    if (notifySev) {
      e.preventDefault();
      if (notifySev.disabled) return;
      var ngrp = notifySev.closest('#notifySev');
      if (ngrp) {
        $$('.rseg-btn', ngrp).forEach(function (b) {
          var on = b === notifySev;
          b.classList.toggle('on', on);
          b.setAttribute('aria-checked', on ? 'true' : 'false');
        });
      }
      applyFormToDraft();
      markNotifyDirty();
      saveNotify();
      return;
    }
    var notifyEnabled = t.closest('[data-notify-enabled]');
    if (notifyEnabled) {
      e.preventDefault();
      if (notifyEnabled.disabled) return;
      var chOn = !notifyEnabled.classList.contains('on');
      notifyEnabled.classList.toggle('on', chOn);
      notifyEnabled.setAttribute('aria-checked', chOn ? 'true' : 'false');
      var ncard = notifyEnabled.closest('.ncard');
      if (ncard) ncard.classList.toggle('is-off', !chOn);
      applyFormToDraft();
      markNotifyDirty();
      saveNotify({ rollback: true });
      return;
    }
    var notifyRecovered = t.closest('[data-notify-recovered]');
    if (notifyRecovered) {
      e.preventDefault();
      if (notifyRecovered.disabled) return;
      var recOn = !notifyRecovered.classList.contains('on');
      notifyRecovered.classList.toggle('on', recOn);
      notifyRecovered.setAttribute('aria-checked', recOn ? 'true' : 'false');
      applyFormToDraft();
      markNotifyDirty();
      saveNotify();
      return;
    }
    return false;
  }

  function handleStaticClickNotifyAuth(t, e) {
    var feishuAuthStart = t.closest('[data-feishu-auth-start]');
    if (feishuAuthStart) {
      e.preventDefault();
      if (feishuAuthStart.disabled) return;
      startFeishuAuth();
      return;
    }
    var feishuAuthCopy = t.closest('[data-feishu-auth-copy]');
    if (feishuAuthCopy) {
      e.preventDefault();
      var faCur = state.feishuAuth || {};
      if (faCur.verification_uri_complete) {
        copyText(faCur.verification_uri_complete).then(function () {
          showFlash('授权链接已复制');
        }).catch(function () {
          showFlash('复制失败，请点「打开飞书授权页」或手动复制链接');
        });
      }
      return;
    }
    var feishuAuthCancel = t.closest('[data-feishu-auth-cancel]');
    if (feishuAuthCancel) {
      e.preventDefault();
      cancelFeishuAuth();
      return;
    }
    var notifyTestBtn = t.closest('[data-notify-test]');
    if (notifyTestBtn) {
      e.preventDefault();
      if (notifyTestBtn.disabled) return;
      testNotify(notifyTestBtn, notifyTestBtn.dataset.notifyTest);
      return;
    }
    var notifyClearBtn = t.closest('[data-notify-clear-secret]');
    if (notifyClearBtn) {
      e.preventDefault();
      if (notifyClearBtn.disabled) return;
      clearNotifySecret(notifyClearBtn.dataset.notifyClearSecret);
      return;
    }
    return false;
  }

  function handleStaticClickNotifyLog(t, e) {
    var notifyLogBtn = t.closest('[data-notify-log-refresh]');
    if (notifyLogBtn) {
      e.preventDefault();
      loadNotifyLog(true);
      return;
    }
    var notifyLogPageBtn = t.closest('[data-notify-log-page]');
    if (notifyLogPageBtn) {
      e.preventDefault();
      if (notifyLogPageBtn.disabled) return;
      var lgNow = state.notifyLog || {};
      var totalNow = Number(lgNow.total || 0);
      var pagesNow = Math.max(1, Math.ceil(totalNow / NOTIFY_LOG_PAGE));
      var curPage = Math.max(1, Number(state.notifyLogPage) || 1);
      var nextPage = curPage + (notifyLogPageBtn.dataset.notifyLogPage === 'prev' ? -1 : 1);
      nextPage = Math.max(1, Math.min(pagesNow, nextPage));
      if (nextPage === curPage) return;
      state.notifyLogPage = nextPage;
      loadNotifyLog(true);
      return;
    }
    var notifyLogCh = t.closest('[data-notify-log-channel]');
    if (notifyLogCh) {
      e.preventDefault();
      var chVal = notifyLogCh.dataset.notifyLogChannel || 'all';
      if ((state.notifyLogChannel || 'all') === chVal) return;
      state.notifyLogChannel = chVal;
      state.notifyLogPage = 1;
      loadNotifyLog(true);
      return;
    }
    var notifyLogRes = t.closest('[data-notify-log-result]');
    if (notifyLogRes) {
      e.preventDefault();
      var resVal = notifyLogRes.dataset.notifyLogResult || 'all';
      if ((state.notifyLogResult || 'all') === resVal) return;
      state.notifyLogResult = resVal;
      state.notifyLogPage = 1;
      loadNotifyLog(true);
      return;
    }
    var notifyLogClear = t.closest('[data-notify-log-clear-filter]');
    if (notifyLogClear) {
      e.preventDefault();
      state.notifyLogChannel = 'all';
      state.notifyLogResult = 'all';
      state.notifyLogPage = 1;
      loadNotifyLog(true);
      return;
    }
    var notifyLogEv = t.closest('[data-notify-log-event]');
    if (notifyLogEv) {
      e.preventDefault();
      var lgEvId = notifyLogEv.dataset.notifyLogEvent;
      if (lgEvId) {
        if (settingsOpen) closeSettings(true);
        openEntity(ent('alert', lgEvId));
      }
      return;
    }
    return false;
  }

  function handleStaticClickEntity(t, e) {
    var clearBtn = t.closest('[data-clear]');
    if (clearBtn) {
      e.preventDefault();
      if (clearBtn.disabled) return;
      if (clearBtn.dataset.clear === 'defaults') restoreDefaults();
      else openClearConfirm(clearBtn.dataset.clear);
      return;
    }
    var permBtn = t.closest('[data-perm-info]');
    if (permBtn) {
      e.preventDefault();
      openPermInfo();
      return;
    }
    var svcIgnoreEl = t.closest('[data-service-ignore]');
    if (svcIgnoreEl) {
      e.preventDefault();
      if (svcIgnoreEl.disabled) return;
      toggleServiceIgnored(svcIgnoreEl.dataset.serviceIgnore);
      return;
    }
    var aliasEditEl = t.closest('[data-alias-edit]');
    if (aliasEditEl) {
      e.preventDefault();
      if (aliasEditEl.disabled) return;
      var ap = parseEntityKey(aliasEditEl.dataset.aliasEdit);
      if (ap) openAliasDialog(ap.kind, ap.id, entityCurrentName(ap.kind, ap.id));
      return;
    }
    var aliasClearEl = t.closest('[data-alias-clear]');
    if (aliasClearEl) {
      e.preventDefault();
      if (aliasClearEl.disabled) return;
      var acp = parseEntityKey(aliasClearEl.dataset.aliasClear);
      if (acp) saveEntityAlias(acp.kind, acp.id, '');
      return;
    }
    var watchToggleEl = t.closest('[data-watch-toggle]');
    if (watchToggleEl) {
      e.preventDefault();
      if (watchToggleEl.disabled) return;
      var wp = parseEntityKey(watchToggleEl.dataset.watchToggle);
      if (wp) toggleEntityWatch(wp.kind, wp.id);
      return;
    }
    var containerLogsBtn = t.closest('[data-container-logs]');
    if (containerLogsBtn) {
      e.preventDefault();
      if (containerLogsBtn.disabled) return;
      loadContainerLogs(containerLogsBtn.dataset.containerLogs, 100);
      return;
    }
    var catalogRetry = t.closest('[data-catalog-retry]');
    if (catalogRetry) {
      e.preventDefault();
      loadCatalog(true);
      return;
    }
    return false;
  }

  function handleStaticClickReplayHealth(t, e) {
    var replayRetry = t.closest('[data-replay-retry]');
    if (replayRetry) {
      e.preventDefault();
      loadReplay(state.replayPeriod, true);
      return;
    }
    var profileRetry = t.closest('[data-profile-retry]');
    if (profileRetry) {
      e.preventDefault();
      loadProfile(true);
      return;
    }
    var basRetry = t.closest('[data-baseline-retry]');
    if (basRetry) {
      e.preventDefault();
      if (state.baselineTab === 'profile') loadProfile(true);
      else loadReplay(state.replayPeriod, true);
      return;
    }
    var baselineShowAll = t.closest('[data-baseline-showall]');
    if (baselineShowAll) {
      e.preventDefault();
      state.replayShowAll = !state.replayShowAll;
      renderBaseline();
      var basBody = byId('baselineBody');
      var basToggle = basBody ? basBody.querySelector('[data-baseline-showall]') : null;
      if (basToggle) {
        // 展开 / 收起后重新渲染会替换按钮节点，焦点落回新按钮避免键盘用户丢失位置
        if (basToggle.scrollIntoView) basToggle.scrollIntoView({ block: 'nearest' });
        basToggle.focus({ preventScroll: true });
      }
      return;
    }
    var baselineMark = t.closest('[data-baseline-ev]');
    if (baselineMark) {
      e.preventDefault();
      focusBaselineEvent(baselineMark.dataset.baselineEv);
      return;
    }
    var healthRetry = t.closest('[data-health-retry]');
    if (healthRetry) {
      e.preventDefault();
      loadHealthCheck();
      return;
    }
    var healthGo = t.closest('[data-health-go]');
    if (healthGo) {
      e.preventDefault();
      var hPage = healthGo.dataset.healthGo;
      closeHealthCheck();
      if (PAGES.indexOf(hPage) !== -1) showPage(hPage);
      return;
    }
    var healthSettings = t.closest('[data-health-settings]');
    if (healthSettings) {
      e.preventDefault();
      var hPane = healthSettings.dataset.healthSettings;
      closeHealthCheck();
      openSettings(hPane || 'general');
      return;
    }
    return false;
  }

  function handleStaticClickNav(t, e) {
    var apBtn = t.closest('[data-alert-page]');
    if (apBtn) {
      e.preventDefault();
      if (apBtn.disabled) return;
      var wantPage = Number(apBtn.dataset.alertPage);
      if (wantPage && wantPage !== state.alertPage) loadAlerts({ page: wantPage, limit: state.alertPageSize });
      return;
    }
    var volToggle = t.closest('[data-vol-toggle]');
    if (volToggle) {
      e.preventDefault();
      toggleCapVols();
      return;
    }
    var drawerGo = t.closest('[data-drawer-go]');
    if (drawerGo) {
      e.preventDefault();
      var dest = drawerGo.dataset.drawerGo;
      closeDrawer();
      if (PAGES.indexOf(dest) !== -1) showPage(dest);
      return;
    }
    var goneClose = t.closest('[data-drawer-close-gone]');
    if (goneClose) {
      e.preventDefault();
      closeDrawer();
      return;
    }
    var jumpEl = t.closest('[data-jump-pool]');
    if (jumpEl) {
      e.preventDefault();
      jumpToPool(jumpEl.dataset.jumpPool);
      return;
    }
    var ansGo = t.closest('[data-answer-go]');
    if (ansGo) {
      e.preventDefault();
      var destPage = ansGo.dataset.answerGo;
      if (state.conclOpen) closeConclModal();
      if (PAGES.indexOf(destPage) !== -1) showPage(destPage);
      if (ansGo.dataset.answerTab) switchBoxTab(ansGo.dataset.answerTab);
      if (ansGo.dataset.answerAnchor) setTimeout(function () { scrollToId(ansGo.dataset.answerAnchor); }, 60);
      return;
    }
    var ansSvc = t.closest('[data-answer-svc]');
    if (ansSvc) {
      e.preventDefault();
      if (ansSvc.dataset.answerSvc) openEntity(ent('service', ansSvc.dataset.answerSvc));
      return;
    }
    return false;
  }

  function handleStaticClickProc(t, e) {
    var netBoxToggle = t.closest('[data-netbox-toggle]');
    if (netBoxToggle) {
      e.preventDefault();
      toggleNetBoxGroup(netBoxToggle.dataset.netboxToggle);
      return;
    }
    var procToggle = t.closest('[data-proc-toggle]');
    if (procToggle) {
      e.preventDefault();
      toggleProcGroup(procToggle.dataset.procToggle);
      return;
    }
    var procRetry = t.closest('[data-proc-retry]');
    if (procRetry) {
      e.preventDefault();
      loadProcesses(true);
      return;
    }
    var procExpand = t.closest('[data-proc-expand]');
    if (procExpand) {
      e.preventDefault();
      toggleProcExpandAll();
      return;
    }
    var entEl = t.closest('[data-entity]');
    if (entEl) {
      var v = entEl.dataset.entity;
      if (v) {
        e.preventDefault();
        if (state.healthOpen) closeHealthCheck();
        if (state.conclOpen) closeConclModal();
        openEntity(v);
        return;
      }
    }
    var portToggleEl = t.closest('[data-port-toggle]');
    if (portToggleEl) {
      e.preventDefault();
      portChipsExpanded = !portChipsExpanded;
      if (state.snapshot && !state.snapshot.loading) renderContainers(snapCtx(state.snapshot));
      var nextPortToggle = document.querySelector('#portsFoot [data-port-toggle]');
      if (nextPortToggle && nextPortToggle.focus) {
        try { nextPortToggle.focus({ preventScroll: true }); } catch (focusErr) { try { nextPortToggle.focus(); } catch (focusRetryErr) {} }
      }
      return;
    }
    return false;
  }

  function handleStaticClickTabs(t, e) {
    var tabEl = t.closest('[data-open-tab]');
    if (tabEl) {
      e.preventDefault();
      switchBoxTab(tabEl.dataset.openTab);
      // 跳到整张明细卡（含表头与页签），而不是只把页签行贴到视口底边
      var tableCard = byId('boxTableCard');
      if (tableCard && tableCard.scrollIntoView) {
        try { tableCard.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
        catch (scrollErr) { tableCard.scrollIntoView(); }
      }
      // 键盘触发时把焦点带到目标页签；鼠标点击不抢焦点、不显示焦点环
      var activeSeg = document.querySelector('#boxTabs .seg.on');
      if (e.detail === 0 && activeSeg && activeSeg.focus) {
        try { activeSeg.focus({ preventScroll: true }); } catch (focusErr) { try { activeSeg.focus(); } catch (focusRetryErr) {} }
      }
      return;
    }
    var moreEl = t.closest('[data-box-more]');
    if (moreEl) {
      e.preventDefault();
      var mk = moreEl.dataset.boxMore;
      boxLimits[mk] = boxLimit(mk) + 50;
      if (state.snapshot && !state.snapshot.loading) renderContainers(snapCtx(state.snapshot));
      return;
    }
    var sensToggleEl = t.closest('[data-sens-toggle]');
    if (sensToggleEl) {
      e.preventDefault();
      toggleSens(sensToggleEl.dataset.sensToggle);
      return;
    }
    var sensCatEl = t.closest('[data-sens-cat]');
    if (sensCatEl) {
      e.preventDefault();
      toggleSensCat(sensCatEl.dataset.sensCat);
      return;
    }
    var goEl = t.closest('[data-go]');
    if (goEl) {
      e.preventDefault();
      if (drawerOpen && drawerEl && drawerEl.contains(goEl)) closeDrawer();
      if (state.conclOpen) closeConclModal();
      showPage(goEl.dataset.go);
      return;
    }
    var setEl = t.closest('[data-open-settings]');
    if (setEl) {
      e.preventDefault(); e.stopPropagation();
      openSettings(setEl.dataset.openSettings, setEl.dataset.ruleFocus || null);
      return;
    }
    return false;
  }

  function handleNotifyChange(e) {
    var nt = e.target;
    if (nt && nt.dataset && nt.dataset.notifyInput) {
      applyFormToDraft();
      markNotifyDirty();
      saveNotify();
      return;
    }
    var sel = e.target && e.target.id === 'alertPageSize' ? e.target : null;
    if (!sel) return;
    var size = alertPageSizeValue(sel.value);
    if (size === state.alertPageSize) return;
    setAlertPageSize(size);
    state.alertPage = 1;
    loadAlerts({ page: 1, limit: size });
  }

  function handleNotifyInput(e) {
    var nt = e.target;
    if (nt && (nt.id === 'procSearch' || nt.id === 'memProcSearch')) {
      var pkey = nt.id === 'memProcSearch' ? 'memory' : 'cpu';
      procPanelState(pkey).query = nt.value || '';
      renderProcPanel(pkey);
      return;
    }
    if (!nt || !nt.dataset || !nt.dataset.notifyInput) return;
    applyFormToDraft();
    markNotifyDirty();
  }

  function handleNotifyEnter(e) {
    if (e.key !== 'Enter') return;
    var t = e.target;
    if (!t || !t.dataset || !t.dataset.notifyInput) return;
    e.preventDefault();
    applyFormToDraft();
    markNotifyDirty();
    saveNotify();
  }

  function handleRoleKeydown(e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    var t = e.target;
    if (!t || !t.dataset) return;
    if (t.dataset.memcat && t.getAttribute('role') === 'button') {
      e.preventDefault();
      if (popPinned && popTrigger === t) closePop(true);
      else openPopFor(t, true);
      return;
    }
    if (t.hasAttribute && t.hasAttribute('data-poolseg') && t.getAttribute('role') === 'button') {
      e.preventDefault();
      if (popPinned && popTrigger === t) closePop(true);
      else openPopFor(t, true);
      return;
    }
    if (t.dataset.jumpPool && t.tagName !== 'BUTTON' && t.getAttribute('role') === 'button') {
      e.preventDefault();
      jumpToPool(t.dataset.jumpPool);
      return;
    }
    if (t.dataset.entity && t.tagName !== 'BUTTON' && t.getAttribute('role') === 'button') {
      e.preventDefault();
      if (state.healthOpen) closeHealthCheck();
      openEntity(t.dataset.entity);
      return;
    }
    if (t.dataset.answerSvc && t.tagName !== 'BUTTON' && t.getAttribute('role') === 'button') {
      e.preventDefault();
      openEntity(ent('service', t.dataset.answerSvc));
      return;
    }
    if (t.dataset.alertEv && t.tagName !== 'BUTTON' && t.getAttribute('role') === 'button') {
      e.preventDefault();
      var hdEvId = t.dataset.alertEv;
      if (state.dialogOpen) closeDialog();
      if (hdEvId) openEntity(ent('alert', hdEvId));
    }
  }

  function bindMobileTabs() {
    // 移动底栏
    $$('.mtab').forEach(function (tab) {
      tab.addEventListener('click', function () {
        if (tab.dataset.goto === 'more') { openMoreSheet(); return; }
        if (tab.dataset.page) showPage(tab.dataset.page);
      });
    });
  }

  function bindPalette() {
    // 命令面板
    var palette = byId('palette');
    var paletteInput = byId('paletteInput');
    var paletteScrim = byId('paletteScrim');
    if (paletteInput) {
      paletteInput.addEventListener('input', function () { paletteIndex = 0; filterPalette(); });
      paletteInput.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          var vis = visiblePaletteItems();
          if (!vis.length) return;
          paletteIndex = (paletteIndex + (e.key === 'ArrowDown' ? 1 : -1) + vis.length) % vis.length;
          setPaletteSelection();
        } else if (e.key === 'Enter') {
          e.preventDefault();
          var cur = visiblePaletteItems()[paletteIndex];
          if (cur) cur.btn.click();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          closePalette();
        }
      });
    }
    var openPal = byId('openPalette');
    if (openPal) openPal.addEventListener('click', function () { buildPalette(); openPalette(); });
    if (paletteScrim) paletteScrim.addEventListener('click', closePalette);
  }

  function bindGlobalKeys() {
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Tab') {
        if (topModalEl()) trapTab(e);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) {
        if (state.dialogOpen || state.alertModalOpen || state.tourOpen) return;
        e.preventDefault();
        if (paletteOpen) closePalette();
        else { buildPalette(); openPalette(); }
        return;
      }
      if (e.key === 'Escape') {
        if (state.dialogOpen) { e.preventDefault(); closeDialog(); return; }
        if (state.alertModalOpen) {
          e.preventDefault();
          var modalEv = state.alertModalEvent;
          closeAlertModal();
          if (modalEv && modalEv.id != null) setAlertState(modalEv.id, 'snoozed', { minutes: 30 });
          return;
        }
        if (state.firstRunOpen) { e.preventDefault(); closeFirstRun(); return; }
        if (state.shareOpen) { e.preventDefault(); closeShare(); return; }
        if (state.healthOpen) { e.preventDefault(); closeHealthCheck(); return; }
        if (state.conclOpen) { e.preventDefault(); closeConclModal(); return; }
        if (state.moreOpen) { e.preventDefault(); closeMoreSheet(); return; }
        if (state.tourOpen) { e.preventDefault(); closeTour(true); return; }
        if (paletteOpen) { e.preventDefault(); closePalette(); return; }
        if (settingsOpen) { e.preventDefault(); closeSettings(); return; }
        if (state.notifOpen) { e.preventDefault(); closeNotifPanel(); return; }
        if (drawerOpen) { e.preventDefault(); closeDrawer(); return; }
        return;
      }
      if (state.tourOpen) {
        if (e.key === 'ArrowRight') { e.preventDefault(); nextTour(); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); prevTour(); }
      }
    });
  }

  function bindDrawer() {
    // 抽屉
    drawerEl = byId('drawer');
    var drawerClose = byId('drawerClose');
    if (drawerClose) drawerClose.addEventListener('click', closeDrawer);
    if (drawerEl) drawerEl.addEventListener('transitionend', function (e) {
      if (e.target === drawerEl && e.propertyName === 'width') refreshLayoutAfterPush();
    });
  }

  function bindSettingsEntry() {
    // 设置
    settingsEl = byId('settings');
    var settingsScrim = byId('settingsScrim');
    var openSettingsBtn = byId('openSettings');
    if (openSettingsBtn) openSettingsBtn.addEventListener('click', function () { openSettings('general'); });
    if (settingsScrim) settingsScrim.addEventListener('click', closeSettings);
    $$('.snav').forEach(function (b) {
      b.addEventListener('click', function () { setSettingsPane(b.dataset.spane); });
    });
    $$('[data-open-settings]').forEach(function (el) {
      el.addEventListener('click', function (e) {
        e.stopPropagation();
        openSettings(el.dataset.openSettings, el.dataset.ruleFocus || null);
      });
    });
  }

  function bindSettingsControls() {
    var refreshBtn = byId('setRefresh');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', function () {
        if (state.admin === false) {
          showFlash('需要管理员权限才能修改设置');
          return;
        }
        openPickPop(refreshBtn, refreshOptionsPopHtml, function (val) {
          var next = Number(val);
          var cur = currentSettings().refresh_interval || 2;
          if (REFRESH_CHOICES.indexOf(next) === -1 || next === cur) return;
          putSettings({ refresh_interval: next }).then(function () {
            showFlash('刷新频率已设为每 ' + next + ' 秒');
            nudgeSnapshot();
          }).catch(function (err) {
            showFlash((err && err.message) || '保存失败');
          });
        }, { className: 'dd-pop' });
      });
    }
    $$('.switch[data-collect]').forEach(function (sw) {
      sw.addEventListener('click', function () {
        if (state.admin === false) {
          showFlash('需要管理员权限才能修改设置');
          return;
        }
        var key = sw.dataset.collect;
        var nextOn = !sw.classList.contains('on');
        sw.classList.toggle('on', nextOn);
        sw.setAttribute('aria-checked', nextOn ? 'true' : 'false');
        var patch = { collect: {} };
        patch.collect[key] = nextOn;
        putSettings(patch).then(function () {
          var extraLabels = { process_history: '记录进程历史' };
          showFlash((nextOn ? '已开启：' : '已关闭：') + (COLLECT_LABELS[key] || extraLabels[key] || key));
          nudgeSnapshot();
        }).catch(function (err) {
          sw.classList.toggle('on', !nextOn);
          sw.setAttribute('aria-checked', !nextOn ? 'true' : 'false');
          showFlash((err && err.message) || '保存失败');
        });
      });
    });
  }

  function bindSettingsRules() {
    // 设置：关闭按钮、头部滚动分隔线、规则编辑、使用引导重开
    var settingsMainEl = $('.settings-main');
    var settingsHeadEl = byId('settingsHead');
    if (settingsMainEl && settingsHeadEl) {
      settingsMainEl.addEventListener('scroll', function () {
        settingsHeadEl.classList.toggle('is-scrolled', settingsMainEl.scrollTop > 2);
      }, { passive: true });
    }
    var settingsClose = byId('settingsClose');
    if (settingsClose) settingsClose.addEventListener('click', closeSettings);
    var reopenOnboard = byId('reopenOnboard');
    if (reopenOnboard) reopenOnboard.addEventListener('click', function () {
      closeSettings(true);
      setTimeout(function () { openTour(0); }, 200);
    });
    var settingsRulesEl = byId('settingsRules');
    if (settingsRulesEl) {
      settingsRulesEl.addEventListener('input', function (e) {
        var t = e.target;
        if (!t || !t.matches || !t.matches('[data-rule-field]')) return;
        if (state.admin === false) return;
        var card = t.closest('.rulecard');
        var rule = card ? ruleById(card.dataset.rule) : null;
        if (rule) refreshRuleCard(rule, card);
        updateRulesStatus();
      });
      settingsRulesEl.addEventListener('change', function (e) {
        var t = e.target;
        if (!t || !t.matches || !t.matches('[data-rule-field]')) return;
        if (state.admin === false) return;
        var card = t.closest('.rulecard');
        var rule = card ? ruleById(card.dataset.rule) : null;
        if (rule) refreshRuleCard(rule, card);
        updateRulesStatus();
        scheduleRulesSave(0);
      });
      settingsRulesEl.addEventListener('keydown', function (e) {
        if (e.key !== 'Enter') return;
        var t = e.target;
        if (!t || !t.matches || !t.matches('[data-rule-field]')) return;
        e.preventDefault();
        scheduleRulesSave(0);
      });
      // 每卡恢复默认 / 枚举型字段（严重程度）分段选择
      settingsRulesEl.addEventListener('click', function (e) {
        var revert = e.target && e.target.closest ? e.target.closest('[data-rule-revert]') : null;
        if (revert && settingsRulesEl.contains(revert)) {
          if (revert.disabled || state.admin === false) return;
          var rcard = revert.closest('.rulecard');
          var rrule = rcard ? ruleById(rcard.dataset.rule) : null;
          if (rrule) {
            applyRuleDefaults(rrule, rcard);
            updateRulesStatus();
            scheduleRulesSave(0);
          }
          return;
        }
        var btn = e.target && e.target.closest ? e.target.closest('.rseg-btn') : null;
        if (!btn || !settingsRulesEl.contains(btn)) return;
        if (btn.disabled || state.admin === false) return;
        var grp = btn.closest('[data-rule-enum]');
        if (!grp) return;
        $$('.rseg-btn', grp).forEach(function (b) {
          var on = b === btn;
          b.classList.toggle('on', on);
          b.setAttribute('aria-checked', on ? 'true' : 'false');
        });
        var card = btn.closest('.rulecard');
        var rule = card ? ruleById(card.dataset.rule) : null;
        if (rule && grp.dataset.ruleEnum === 'mode') {
          setRuleSwitchState(card, btn.getAttribute('data-rule-enum-val') !== 'off');
        }
        if (rule) refreshRuleCard(rule, card);
        updateRulesStatus();
        scheduleRulesSave(0);
      });
    }
  }

  function bindAlertModal() {
    // 紧急告警弹框
    alertModalEl = byId('alertModal');
    var alertScrim = byId('alertModalScrim');
    var alertClose = byId('alertModalClose');
    var alertDismiss = byId('alertModalDismiss');
    var alertSnooze = byId('alertModalSnooze');
    var alertGo = byId('alertModalGo');
    if (alertScrim) alertScrim.addEventListener('click', function () { snoozeFromModal(30); });
    if (alertClose) alertClose.addEventListener('click', function () { snoozeFromModal(30); });
    if (alertDismiss) alertDismiss.addEventListener('click', function () {
      var ev = state.alertModalEvent;
      closeAlertModal();
      if (ev && ev.id != null) setAlertState(ev.id, 'handled');
    });
    if (alertSnooze) alertSnooze.addEventListener('click', function (e) {
      e.preventDefault();
      var trigger = e.currentTarget;
      var ev = state.alertModalEvent;
      if (!ev || ev.id == null) return;
      openPickPop(trigger, function () {
        return '<div class="pick-list">' + SNOOZE_OPTIONS.map(function (o) {
          return '<button type="button" class="pick-opt" role="option" aria-selected="false" data-pick-val="' +
            o.minutes + '"><span class="po-main"><span class="po-year">' + esc(o.label) +
            '再提醒</span></span></button>';
        }).join('') + '</div>';
      }, function (val) {
        closeAlertModal();
        setAlertState(ev.id, 'snoozed', { minutes: Number(val) || 30 });
      });
    });
    if (alertGo) alertGo.addEventListener('click', function () {
      var ev = state.alertModalEvent;
      if (!ev) return;
      closeAlertModal();
      goToAlertTarget(ev);
    });
  }

  // 关闭（× / 遮罩 / Esc）等价于「稍后提醒 30 分钟」：不改处置状态，只推迟下一次打断
  function snoozeFromModal(minutes) {
    var ev = state.alertModalEvent;
    closeAlertModal();
    if (ev && ev.id != null) setAlertState(ev.id, 'snoozed', { minutes: minutes || 30 });
  }

  function bindDialog() {
    // 通用确认弹框
    dialogEl = byId('dialog');
    var dialogScrim = byId('dialogScrim');
    var dialogClose = byId('dialogClose');
    if (dialogScrim) dialogScrim.addEventListener('click', closeDialog);
    if (dialogClose) dialogClose.addEventListener('click', closeDialog);
  }

  function bindFirstRun() {
    // 30 秒首启卡
    firstRunEl = byId('firstRun');
    var firstRunOk = byId('firstRunOk');
    var firstRunTour = byId('firstRunTour');
    var firstRunScrim = byId('firstRunScrim');
    if (firstRunOk) firstRunOk.addEventListener('click', closeFirstRun);
    if (firstRunTour) firstRunTour.addEventListener('click', function () {
      closeFirstRun();
      setTimeout(function () { openTour(0); }, 220);
    });
    if (firstRunScrim) firstRunScrim.addEventListener('click', closeFirstRun);
  }

  function bindTour() {
    // 使用引导（页内分步聚焦）
    tourEl = byId('tour');
    var tourSkip = byId('tourSkip');
    var tourPrev = byId('tourPrev');
    var tourNext = byId('tourNext');
    if (tourSkip) tourSkip.addEventListener('click', function () { closeTour(true); });
    if (tourPrev) tourPrev.addEventListener('click', prevTour);
    if (tourNext) tourNext.addEventListener('click', nextTour);
    var tourScrollHost = byId('appScroll');
    if (tourScrollHost) tourScrollHost.addEventListener('scroll', scheduleTourGeometry, { passive: true });
    window.addEventListener('resize', scheduleTourGeometry);
  }

  function bindVisibility() {
    // 标签页可见性：隐藏时暂停轮询，恢复时立即刷新
    document.addEventListener('visibilitychange', function () {
      state.hidden = !!document.hidden;
      if (state.hidden) {
        if (snapshotTimer) { clearTimeout(snapshotTimer); snapshotTimer = null; }
      } else if (!state.polling) {
        pollSnapshot();
      } else {
        scheduleSnapshot(120);
      }
    });
  }

  function bindStorageSync() {
    // 多标签页显示偏好同步
    window.addEventListener('storage', function (e) {
      if (!e || !e.key) return;
      if (e.key === 'maibo-theme') {
        syncThemeFromStorage(e.newValue);
      } else if (e.key === 'maibo-storage-mode') {
        setStorageMode(e.newValue === 'simple' ? 'simple' : 'pro', false);
      } else if (e.key === 'maibo-alert-range') {
        var d = Number(e.newValue);
        if (ALERT_RANGES.indexOf(d) !== -1 && d !== state.alertRange) {
          state.alertRange = d;
          syncAlertRangeControls(true);
          state.alertsAt = 0;
          state.alertPage = 1;
          alertsToken++;
          state.alertsLoading = false;
          renderAlertRecords();
          loadAlerts({ page: 1, limit: state.alertPageSize });
        }
      } else if (e.key === 'maibo-alert-page-size') {
        var sz = alertPageSizeValue(e.newValue);
        if (sz !== state.alertPageSize) {
          state.alertPageSize = sz;
          state.alertPage = 1;
          loadAlerts({ page: 1, limit: sz });
        }
      } else if (e.key === SENS_VIS_KEY) {
        state.sensVis = null;
        rerenderSensors();
      }
    });
  }

  function bindPopState() {
    // 浏览器前进 / 后退同步页面
    window.addEventListener('popstate', function () {
      showPage(pageFromUrl(), { silent: true });
    });
  }


  function stackHover(key) {
    var bar = byId('stackbar');
    if (!bar) return;
    bar.classList.toggle('hovering', !!key);
    $$('.segbar', bar).forEach(function (s) { s.classList.toggle('hot', s.dataset.key === key); });
    $$('#stackLegend .lg').forEach(function (l) { l.classList.toggle('hot', l.dataset.key === key); });
  }

  // ---------- 启动 ----------

  function init() {
    state.hidden = !!document.hidden;
    try { state.onboardingSeen = localStorage.getItem(ONBOARD_KEY) === '1'; } catch (e) { state.onboardingSeen = false; }
    state.ovLastView = readLastView();
    markAnswerViewed(Date.now());
    initAlertRange();
    syncAlertRangeControls(true);
    initPlatformHints();
    initStaticInteractions();
    initStorageMode();
    initMicroCharts();
    initHeroCharts();
    initSensorInteractions();
    initDriveInteractions();
    renderRules(FALLBACK_RULES);
    renderSettingsState();

    var initialPage = pageFromUrl();
    showPage(initialPage, { replace: true });
    // 顶栏按主区宽度折叠：抽屉开合会改变主列宽度，用 ResizeObserver 跟随
    syncMainWidth();
    var scrollEl = byId('appScroll');
    if (scrollEl && window.ResizeObserver) {
      // 主列宽度变化（窗口缩放、抽屉开合）由 ResizeObserver 兜住
      new ResizeObserver(syncMainWidth).observe(scrollEl);
    }
    // 窗口缩放：主列宽度之外的变化（浏览器缩放级别、滚动条出现）同样要重算指示块位置
    var resizePending = false;
    window.addEventListener('resize', function () {
      if (resizePending) return;
      resizePending = true;
      requestAnimationFrame(function () {
        resizePending = false;
        syncMainWidth();
      });
    });
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        refreshAllLenses();
      });
    });

    loadHistory(state.historyRange);
    loadSettingsMeta();
    loadRulesMeta();
    maybeLoadAlerts(true);
    pollSnapshot();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
