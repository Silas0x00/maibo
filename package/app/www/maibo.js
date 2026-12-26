/* 脉搏 Maibo · 前端（零依赖、零构建）
 * 数据来源：同源 /api/snapshot、/api/history、/api/alerts、/api/notifications、/api/settings、/api/entity/*
 * 约定：读不到的字段显示「—」；GPU / NPU 页常驻，无硬件或读不到时明确提示不支持；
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
  var COLLECT_LABELS = { sensors: '读取温度与风扇', containers: '读取容器与服务', history: '记录历史与聚合' };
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
      title: '先看导航：选一个分区',
      text: '顶栏（窄屏在底部）按「概览 → CPU / 内存 / 存储 / 网络 / GPU / NPU → 传感 → 容器与服务 → 告警」划分；右上角搜索可直达页面、磁盘、容器或操作。',
      list: [
        '概览看全局与异常，细分页看趋势、每核、每盘或每个容器。',
        '齿轮进设置，月亮 / 太阳切深浅色，铃铛显示「需要处理 N」计数徽标（红色闪烁表示有紧急告警）。'
      ]
    },
    {
      page: 'cpu',
      targets: ['#rangeSeg'],
      title: '时间范围：决定趋势看多久',
      text: '细分页右上角这组时间范围（1 小时 / 24 小时 / 7 天 / 30 天）决定趋势图与区间统计看多久。',
      list: [
        '看刚刚的波动选「1 小时」，看一天的起伏选「24 小时」，看长期趋势选 7 天或 30 天。',
        '切换后，概览、CPU、内存等页面的趋势与峰值会一起更新。'
      ]
    },
    {
      page: 'overview',
      targets: ['#cpu', '#overview'],
      title: '指标卡：先看大数字，再看分项',
      text: '每张卡片都按「当前值 → 分项 → 趋势」排列：大数字是最新读数，下方是用户 / 系统、应用 / 缓存等拆分，最后是走势小图。',
      list: [
        '点右上角箭头进入该分区的完整页面。',
        '点卡片或任意表格行，右侧会滑出详情面板，两边可以分别滚动。'
      ]
    },
    {
      page: 'overview',
      targets: ['#worth'],
      title: '值得关注与通知',
      text: '「值得关注」列出正在持续与近 24 小时内发生的事件（含已恢复）；点任意一行可看详情或跳到对应页面。',
      list: [
        '右上角铃铛显示「需要处理 N」计数徽标，红色闪烁表示有紧急告警未处理。',
        '告警页记录规则触发的事件；年度告警日历按自然年显示，每格一天，悬停可看日期与条数。'
      ]
    },
    {
      page: 'sensors',
      targets: ['#sensMain .sens-top', '#sensMain'],
      title: '传感：先看当前最高温',
      text: '大数字是此刻最高的温度传感器；下方分类卡汇总 CPU、GPU、主板等各类最高温，点按可显示或隐藏对应曲线。',
      list: [
        '「核心温度走势」可悬停或点按查看各时刻读数。',
        '「显示曲线」下的胶囊点击即可单独开关对应曲线；关闭时是空心圆点，数值变淡。'
      ]
    },
    {
      page: 'sensors',
      targets: ['#diskTempGrid .drv-row', '#diskTempCard', '#sensMain'],
      title: '硬盘温度：每块盘一行',
      text: '左边是盘名、类型与所属存储空间；中间是该盘自己的温度走势和留意阈值虚线；右边是当前温度、均 / 峰与留意阈值。',
      list: [
        '线条和读数变红说明超过留意或告警阈值；可在右上角「预警设置」里调整阈值。',
        '点任意一行可打开该盘详情抽屉。'
      ]
    },
    {
      page: 'overview',
      targets: ['#openSettings'],
      title: '开始使用',
      text: '设置里可以调刷新频率、采集开关、告警规则与数据清理；想重看这份引导，到 设置 → 通用 → 使用引导 点「开始引导」。',
      list: [
        '按 ⌘K（Windows 为 Ctrl K）打开搜索，快速跳转页面、容器、磁盘或操作。',
        '权限边界：不需要账号、不申请 root；硬盘 SMART 的 ATA 透传与 NVMe 管理命令需要系统级权限，普通应用账号无法读取，因此读不到时显示「— · 需要系统权限」；风扇转速由飞牛系统内部管理，因此通常显示「—」。'
      ]
    }
  ];

  // 参数说明字典：标题 + 定义（what）+「为什么重要」（why）+「怎么看」（how）
  var INFO = {
    observed_runtime: {
      title: '本次开机与累计观测',
      what: '「本次开机」是 NAS 从这次开机到现在的时长；「累计观测」是 Maibo 连续运行时记录到的时间。',
      why: '判断机器是否意外重启，以及 Maibo 已经记录多久。累计观测不等于机器总通电时间。',
      how: '本次开机时长突然变小，说明机器重启过。累计观测只在采样连续（间隔不超过 5 秒）时累加，停机不计入；在 设置 → 采集 中关闭「记录历史与聚合」后不再更新。'
    },
    load_avg: {
      title: '系统负载',
      what: '过去 1 / 5 / 15 分钟内，正在运行或等待 I/O 的进程平均数。',
      why: '持续高于逻辑核数，说明 CPU 或磁盘可能成为瓶颈。',
      how: '和逻辑核数对比：8 核机器负载长期高于 8 才需要关注，短时冲高是正常的。'
    },
    cpu_cores: {
      title: '每内核使用率',
      what: '每个逻辑核（含超线程）在采样周期内忙碌时间的占比。',
      why: '单个核跑满会让只能单线程运行的服务变慢，即使总利用率看起来不高。',
      how: '悬停或点按柱体查看核号与百分比；最忙的核用蓝色高亮，其余为淡灰蓝色。'
    },
    mem_psi: {
      title: '内存压力',
      what: '最近 10 秒里，任务因内存不足而等待的时间占比。',
      why: '比只看「可用内存」更早发现卡顿风险；缓存多不等于内存紧张。',
      how: '有系统数据时：低于 10 为正常，10 到 30 之间略紧，30 及以上紧张。系统没有这项数据时，会按可用内存估算并在卡片上标注。'
    },
    gpu_util: {
      title: 'GPU 利用率',
      what: 'GPU 在采样周期内的忙碌占比，由驱动上报；部分平台按空闲驻留或频率变化估算。',
      why: '判断 GPU 是否成为瓶颈，以及空闲时的电源状态。',
      how: '读数下方会标出读数来源，例如「驱动直报」「空闲驻留差分估算」。估算值只作参考；读不到时显示「—」。'
    },
    npu_util: {
      title: 'NPU 利用率',
      what: 'NPU 在采样周期内的忙碌占比，由驱动上报或按累计忙碌时间换算。',
      why: '判断 NPU 是否在工作，以及模型推理负载是否集中。',
      how: '读数下方会标出「驱动直报」或「累计忙碌时间差分」；读不到时显示「—」。'
    },
    net_totals: {
      title: '流量统计范围',
      what: '「今日」从本地时间零点算起；「过去 7 / 30 天」按小时数据汇总；「自开机以来」是本次开机后的累计。',
      why: '分清时间范围，避免把开机以来的总量当成今日流量。',
      how: 'Maibo 需要持续运行才能累积完整的日、周、月数据，刚启动时显示「历史积累中」是正常的。多网卡时，总数只统计主接口或独立网卡，bond 成员口不重复计入，每张网卡另外显示自己的速率和累计。'
    },
    trend: {
      title: '容量趋势',
      what: '根据近 48 小时的已用容量变化，估算每天的增量，并推算多久写满。',
      why: '提前安排清理或扩容，避免写满影响服务与 RAID 重建。',
      how: '至少积累约 10 分钟数据才开始估算；增量为负说明在释放空间；估算只作趋势参考。'
    },
    pool: {
      title: '存储空间与阵列',
      what: '每张卡片对应一个存储空间或系统盘，从上到下依次是容量占用、状态、所在磁盘与重建进度。',
      why: '阵列级别不等于容错能力：只有 1 块硬盘的存储空间没有镜像保护，阵列降级后再坏一块盘，整个存储空间可能丢失。',
      how: '先看卡片标题旁的状态与「剩余容错」，再看进度和所在磁盘的温度与状态；点击磁盘可看详情。容量达到 85% 要留意，达到 95% 会告警（默认阈值，可在设置里调整）。概览的存储容量与存储页容量卡口径一致，均按数据存储空间合计、不含系统盘；系统盘在存储页单独列出。'
    },
    storage_mode: {
      title: '存储显示模式',
      what: '「专业」显示容量趋势、阵列重建明细、每块磁盘的读写与繁忙度、SMART 与容器应用读写；「简约」只保留容量、温度、状态与风险。',
      why: '日常巡检看简约更清爽，排查故障或评估磁盘健康时切到专业。',
      how: '切换只影响当前浏览器里的存储页与磁盘详情显示，不改变采集与告警；设置里的「存储页显示」与这里同步。'
    },
    raid_ft: {
      title: '级别与实际容错',
      what: 'RAID 级别只是布局名称；实际容错是当前还能承受的整盘故障数量。只有 1 块硬盘的存储空间按「单盘」呈现，不显示级别。',
      why: '单盘存储空间或已降级的阵列容错为 0，再坏一块盘可能丢失整个存储空间。',
      how: '把级别和「可容忍 N 块盘故障」一起看；剩余容错为 0 时先备份。界面里的「阵列槽位」只是阵列内部的成员编号，硬盘背板的物理槽位请在飞牛存储管理中查看。'
    },
    throughput: {
      title: '读写速度',
      what: '上方「磁盘读写」卡片是全部磁盘在采样周期内读写速度的总和；下方物理磁盘表列出每块盘当前的读取、写入与繁忙度。',
      why: '判断存储现在是否繁忙，有没有异常的大量读写。',
      how: '看当前值、峰值和趋势；单盘长期跑满或排队变长时，再结合物理磁盘表的繁忙度与应用读写排查。'
    },
    app_io: {
      title: '应用磁盘读写',
      what: '列出正在运行的容器应用当前读写磁盘的速度（相邻两次采样差分），以及自容器启动以来累计写入的字节数；末行的「系统与其它进程（估算）」是全部物理盘读写减去容器合计的差额。',
      why: '找出正在大量写入的应用，配合磁盘繁忙度判断是哪个应用在占用存储；系统服务等非容器进程的读写只能给出一个合计估算，定位不到具体服务。',
      how: '按写入与读取速度之和从高到低排列；逐进程 / 逐服务的读写需要系统权限，当前版本不读取，因此系统侧只给「系统与其它进程（估算）」这一行（差额口径，含系统服务、平台进程与未统计进程，与上方「磁盘读写」卡总量可能因统计窗口与设备口径略有出入）。首次采样后的前几秒速度显示「—」，容器引擎没有返回块设备统计时也会显示「—」。'
    },
    busy: {
      title: '繁忙度',
      what: '采样周期内，磁盘有读写请求的时间占比。',
      why: '接近 100% 表示磁盘几乎一直在处理请求，可能成为瓶颈。',
      how: '日常有波动是正常的；持续接近 100% 且响应变慢时才需要关注。'
    },
    today_io: {
      title: '今日读写量',
      what: '从本地时间零点起，累计读写的数据量。',
      why: '看一天的写入规模，配合「磁盘写入量」告警判断是否有异常刷盘。',
      how: '需要 Maibo 持续运行才能累积；刚安装或刚过零点时数值偏小是正常的。'
    },
    disk_temp: {
      title: '硬盘温度',
      what: '来自系统温度传感器的硬盘温度，不是 SMART 温度。',
      why: '高温会加速老化，机械硬盘、SATA 固态与 NVMe 的安全范围不同。',
      how: '默认机械硬盘 ≥ 45°C、NVMe 固态 ≥ 70°C、SATA 固态 ≥ 60°C 标为「留意」；机械硬盘 ≥ 55°C、NVMe ≥ 80°C、SATA 固态 ≥ 70°C 触发告警；超温读数会在概览、存储、传感与详情中同步标红（可在设置 → 告警规则中调整）。'
    },
    smart_health: {
      title: 'SMART 健康',
      what: '硬盘通过 SMART 自检报告的整体健康状态。',
      why: '显示「异常」说明硬盘已经报告严重故障，需要立刻备份并准备更换。',
      how: '显示「良好」为通过；显示「异常」要立即检查；读不到时会显示「—」和原因，多数情况是缺少系统权限。'
    },
    power_on: {
      title: '通电时长',
      what: '硬盘累计通电的小时数。',
      why: '结合购买时间和保修，判断硬盘用了多久、老化到什么程度。',
      how: '数值只增不减；新盘数值异常高，或与使用时间明显不符时再留意。'
    },
    life: {
      title: '寿命剩余',
      what: 'NVMe 硬盘按已用寿命换算出的剩余寿命（100% − 已用百分比）。',
      why: 'SSD 和 NVMe 的闪存写入次数有限，寿命过低时应安排更换。',
      how: '100% 是新盘；低于 10% 建议准备更换。SATA 硬盘通常读不到这项，会显示「—」。'
    },
    reallocated: {
      title: '重映射扇区',
      what: '已经用备用区域替换掉的坏扇区数量。',
      why: '大于 0 说明盘面出现过坏道；持续增长是盘体老化的危险信号。',
      how: '0 为正常；大于 0 或持续增长时，要备份并考虑换盘。'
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
      why: '说明盘面已经出现确认无法修复的坏道。',
      how: '0 为正常；大于 0 说明已有不可修复的坏块，优先备份并换盘。'
    },
    reported_unc: {
      title: '报告不可修正',
      what: '硬盘报告的不可修正错误次数。',
      why: '用来辅助判断盘体的读写错误和完整性风险。',
      how: '0 为正常；大于 0 时结合「待映射扇区」和「离线不可修正」一起看，并尽快备份。'
    },
    crc: {
      title: 'CRC 错误',
      what: 'SATA 接口传输数据时的校验错误次数。',
      why: '多数是数据线、背板或供电接触不良引起的，不代表盘面有坏道。',
      how: '偶尔增加时先检查线缆和接口；如果同时出现重映射或待映射扇区，再担心盘体。'
    },
    media_errors: {
      title: '介质错误',
      what: 'NVMe 硬盘报告的数据完整性错误次数。',
      why: '相当于 NVMe 的坏块或不可恢复的读写错误信号。',
      how: '0 为正常；大于 0 时应备份并检查硬盘健康。'
    },
    critical_warning: {
      title: '严重警告',
      what: 'NVMe 硬盘的风险标记，非 0 表示同时存在多项风险。',
      why: '可能包含温度、可靠性、写保护模式或备用电源等严重告警。',
      how: '0 为正常；非 0 时优先备份，并查看硬盘健康的详细信息。'
    },
    available_spare: {
      title: '可用备用块',
      what: 'NVMe 硬盘剩余的备用闪存块比例。',
      why: '备用块耗尽后写入会失败，是闪存寿命的重要指标。',
      how: '通常接近 100%；持续下降或低于 10% 时，要准备更换。'
    },
    host_rw: {
      title: '主机读写量',
      what: 'NVMe 硬盘累计的主机读取量和写入量。',
      why: '用于判断写放大和磨损速度，结合寿命还能估算可用时间。',
      how: '数值随使用增长；写入量远大于实际新增的数据时，要关注写放大。'
    },
    unsafe_shutdowns: {
      title: '不安全断电',
      what: 'NVMe 硬盘记录的非正常断电次数。',
      why: '过高说明供电不稳或没有 UPS，可能导致数据损坏。',
      how: '偶尔一次问题不大；持续增长时检查电源和 UPS。'
    },
    power_cycles: {
      title: '通电次数',
      what: 'NVMe 硬盘记录的上电次数。',
      why: '辅助判断设备的使用频率和开关机习惯。',
      how: '和通电时长一起看即可，没有绝对阈值。'
    },
    link: {
      title: '链路速率',
      what: '硬盘和主机之间协商的接口速率（SATA 或 PCIe 链路）。',
      why: '跑不满标称速率或突然掉速，常见原因是线缆、接口或背板接触不良。',
      how: '和硬盘标称的接口速率对比；明显偏低时检查线缆和插槽。'
    },
    member_errors: {
      title: '成员错误',
      what: 'RAID 阵列记录的这块成员盘的读写错误数。',
      why: '非 0 或持续增长，可能意味着坏盘或链路问题；继续增长会拖垮阵列。',
      how: '0 为正常；大于 0 时先备份，再结合 SMART 和线缆检查。'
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
      why: '小文件特别多时，即使容量没满，inode 用尽后也会无法新建文件。',
      how: '接近 100% 时清理小文件；部分文件系统没有这项数据，读不到时会显示「—」。'
    },
    fan_rpm: {
      title: '风扇转速',
      what: '系统风扇传感器的转速，单位是 RPM（转/分钟）。',
      why: '判断散热是否正常、风扇有没有停转；温度高时可以结合转速看风道。',
      how: '飞牛 fnOS 把风扇转速放在平台内部管理，系统接口不提供读数，所以通常显示「—」。Maibo 不读取平台内部接口；如果系统提供了读数，会显示 RPM。'
    },
    mem_types: {
      title: '内存构成',
      what: '把系统内存归为应用、缓存、共享、内核 Slab 和空闲五类，五项合计等于总内存。',
      why: '不同类别能不能回收不一样：缓存在内存紧张时可以释放，共享内存和内核 Slab 不能随意回收。',
      how: '悬停或点按构成条和图例，可以查看每一类的说明。应用 = 已用 − 共享 − 不可回收 Slab；缓存 = 系统缓存 + 可回收 Slab，且不超过可用内存；空闲 = 可用内存 − 可回收缓存。'
    },
    mem_type_app: {
      title: '内存构成 · 应用',
      what: '已用内存扣除共享内存和不可回收的内核 Slab 后剩下的部分，主要是进程和页表占用。',
      why: '最直接反映容器和进程的内存需求；持续上升可能是内存泄漏或新增了负载。',
      how: '应用 = 已用 − 共享 − 不可回收 Slab，结果不低于 0。'
    },
    mem_type_cache: {
      title: '内存构成 · 缓存',
      what: '系统缓存与可回收 Slab 的合计，最多不超过可用内存。',
      why: '内存紧张时缓存会被自动释放，不算真正被占满。',
      how: '缓存高但可用内存充足是正常的；是否真的紧张，要结合内存压力一起看。'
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
      what: '可用内存扣除可回收缓存后剩下的部分，差不多是不用释放缓存就能直接分配的内存。',
      why: '比单纯看系统空闲内存更准确，代表现在就能直接使用的内存。',
      how: '空闲 = 可用内存 − 可回收缓存，结果不低于 0。'
    }
  };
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
    settingsPane: 'general',
    dataStats: null,
    dataStatsAt: 0,
    dataStatsLoading: false,
    dataStatsError: '',
    admin: null,
    offline: false,
    stale: false,
    currentPage: 'overview',
    heroKey: '',
    storageMode: 'pro',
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
    recoveredInit: false
  };

  var historyToken = 0;
  var alertsToken = 0;
  var notifToken = 0;
  var drawerToken = 0;
  var heatToken = 0;
  var snapshotTimer = null;
  var flashTimer = null;
  var currentBoxTab = 'containers';
  var boxLimits = { containers: 100, services: 100 };
  var portChipsExpanded = false;
  var PORT_CHIPS_LIMIT = 48;
  var boxLens = null;
  var navLens = null;
  var rangeLens = null;
  var trendTabsLens = null;
  var trendRangeLens = null;
  var alertRangeLens = null;
  var alertCatLens = null;
  var allLenses = [];
  var storageModeLenses = {};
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
    'data-drv-label', 'data-date'];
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
      try { target.focus({ preventScroll: true }); } catch (e) { try { target.focus(); } catch (e2) {} }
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
    return '<button type="button" class="infoi" data-info="' + esc(key) + '" aria-label="' + esc(labelTxt) + '">i</button>';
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
  function scrollToId(id) {
    var el = byId(id);
    if (!el || !el.scrollIntoView) return;
    try { el.scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch (e) { el.scrollIntoView(); }
  }
  function procStateLabel(st) {
    if (!st) return '—';
    var s = String(st);
    if (PROC_STATES[s]) return PROC_STATES[s];
    var low = s.toLowerCase();
    if (low.indexOf('running') !== -1) return '运行中';
    if (low.indexOf('sleeping') !== -1) return '睡眠';
    if (low.indexOf('zombie') !== -1) return '僵尸';
    if (low.indexOf('stopped') !== -1) return '已停止';
    if (low.indexOf('disk sleep') !== -1) return '磁盘等待';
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
      try { el.focus({ preventScroll: true }); } catch (e) { try { el.focus(); } catch (e2) {} }
    }
  }
  function topModalEl() {
    if (state.dialogOpen && dialogEl) return dialogEl;
    if (state.alertModalOpen && alertModalEl) return alertModalEl;
    if (state.tourOpen && tourEl) return tourEl;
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
  }
  (function initTheme() {
    var saved = null;
    try { saved = localStorage.getItem('maibo-theme'); } catch (e) {}
    var urlTheme = params.get('theme');
    if (urlTheme === 'dark' || urlTheme === 'light') setTheme(urlTheme, false);
    else setTheme(saved === 'dark' ? 'dark' : 'light', false);
    if (themeBtn) {
      themeBtn.addEventListener('click', function () {
        var next = root.dataset.theme === 'dark' ? 'light' : 'dark';
        setTheme(next);
        showFlash(next === 'dark' ? '已切换到深色模式' : '已切换到浅色模式');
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
        b.classList.toggle('on', b === btn);
        if (container.id !== 'mainNav') b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
      });
      if (btn.dataset.page) container.dataset.active = btn.dataset.page;
      var firstTop = null, wrapped = false;
      btns.forEach(function (b) {
        if (!b.getClientRects().length) return;
        if (firstTop === null) firstTop = b.offsetTop;
        else if (Math.abs(b.offsetTop - firstTop) > 2) wrapped = true;
      });
      container.classList.toggle('is-wrapped', wrapped);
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

  function syncStorageModeControls(immediate) {
    [byId('storageModeSeg'), byId('setStorageMode')].forEach(function (seg) {
      if (!seg) return;
      $$('.seg', seg).forEach(function (b) {
        b.classList.toggle('on', b.dataset.smode === state.storageMode);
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
      '<div class="ip-row"><em>为什么重要</em><span>' + esc(item.why) + '</span></div>' +
      '<div class="ip-row"><em>怎么看</em><span>' + esc(item.how) + '</span></div>';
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
    return {
      kind: 'tip',
      title: d.poolsegLabel || '存储空间',
      html: '<div class="ip-core"><b>' + esc(usedTxt) + '</b><span>已用 ' + esc(pctTxt) + ' · 共 ' + esc(totalTxt) + '</span></div>' +
        '<div class="ip-row"><em>可用</em><span>' + esc(availTxt) + '</span></div>' +
        '<div class="ip-row"><em>挂载点</em><span>' + esc(mountTxt) + '</span></div>' +
        '<p class="ip-def">点按下方列表行可定位到对应的存储空间卡片</p>'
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
        row.classList.toggle('hot', !!activePoolSeg && row.dataset.jumpPool === activePoolSeg);
      });
    }
  }

  function popContentFor(t) {
    if (t.hasAttribute && t.hasAttribute('data-poolseg')) return poolContentFor(t);
    if (t.classList.contains('corecell')) {
      var id = t.dataset.coreId || t.dataset.core;
      var pct = t.dataset.pct;
      var val = (pct == null || pct === '') ? '—' : fmtPct1(Number(pct));
      return {
        kind: 'tip',
        title: '核 ' + id,
        html: '<div class="ip-core"><b>' + esc(val) + '</b><span>当前使用率</span></div>'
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
    }
    popTrigger = t;
    if (pinned != null) popPinned = !!pinned;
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
    window.addEventListener('scroll', function () { closePop(true); }, true);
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
            min: ss.stats.min == null ? null : ss.stats.min
          };
        }
        return { avg: null, max: null, min: null };
      }
      if (h.series && h.series[key] && h.series[key].stats) {
        var st = h.series[key].stats;
        return { avg: st.avg == null ? null : st.avg, max: st.max == null ? null : st.max, min: st.min == null ? null : st.min };
      }
    }
    return { avg: null, max: null, min: null };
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
      el._hot = -1;
      charts[key] = el;
      bindScrub(el, key);
    });
  }

  function drawMicroCharts(animate) {
    Object.keys(charts).forEach(function (key) {
      var el = charts[key];
      var vals = histValues(chartHistKey[key]);
      var scale = 100;
      if (key === 'net') {
        var mx = maxVals([vals]);
        scale = niceMax(Math.max(0.5, mx * 1.1));
      }
      el._bars.forEach(function (bar, i) {
        var v = vals ? vals[i] : null;
        var frac = (v == null || isNaN(v)) ? 0 : clamp(Number(v) / scale, 0, 1);
        bar.style.transitionDelay = animate ? (i * 5) + 'ms' : '0ms';
        bar.style.transform = 'scaleY(' + Math.max(0.04, frac).toFixed(3) + ')';
      });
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
        var valTxt = key === 'net' ? fmtRate(v) : fmtPct0(v);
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
          { hist: 'diskR', name: '读取', color: 'var(--cpu)' },
          { hist: 'diskW', name: '写入', color: 'var(--disk)' }
        ]
      };
    }
    if (name === 'net') {
      var mn = maxVals([histValues('netRx'), histValues('netTx')]);
      var upn = niceMax(Math.max(1, mn * 1.15));
      return {
        label: '网络吞吐走势',
        min: 0, max: upn,
        axis: [fmtRateAxis(upn), fmtRateAxis(upn / 2), '0 MB/s'], fill: true,
        fmt: function (v) { return fmtRate(v); },
        series: [
          { hist: 'netRx', name: '下载', color: 'var(--net)' },
          { hist: 'netTx', name: '上传', color: 'var(--cpu)' }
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
      if (conf.live) {
        var emptyEl = byId('sensChartEmpty');
        if (emptyEl) {
          var sModel = buildSensModel();
          if (!sModel.all.length) {
            var sensOff = !!(state.snapshot && state.snapshot.sensors && state.snapshot.sensors.disabled);
            emptyEl.textContent = sensOff ? '已在设置中关闭温度与风扇采集' : '本机没有可读的温度传感器';
            emptyEl.hidden = false;
          } else if (!sModel.entries.length) {
            emptyEl.hidden = true;
          } else if (!conf.series.length) {
            emptyEl.textContent = '已隐藏全部曲线，在下方重新点选';
            emptyEl.hidden = false;
          } else {
            emptyEl.hidden = true;
          }
        }
        applySensHi();
      }
      // aria-label 与 <title> 同源：图名 + 时间范围 + 序列清单
      hc.setAttribute('role', 'img');
      hc.setAttribute('aria-label', chartLabel + '，' + rangeTxt0 + '，' + seriesTxt0);
      var stats = conf.series.map(function (s) { return histStats(s.hist); });
      var page = hc.closest ? hc.closest('.page') : null;
      var scope = page || document;
      $$('[data-stat]', scope).forEach(function (el) {
        var which = el.dataset.stat;
        var val = null;
        if (which === 'min') val = stats[0] ? stats[0].min : null;
        else if (which === 'avg') val = stats[0] ? stats[0].avg : null;
        else if (which === 'avg1') val = stats[1] ? stats[1].avg : null;
        else if (which === 'peak') val = stats[0] ? stats[0].max : null;
        else if (which === 'peak1') val = stats[1] ? stats[1].max : null;
        el.textContent = (val == null) ? '—' : conf.fmt(val);
      });
    });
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
      state.historyError = '';
      if (state.historyRange !== range) return;
      state.history = data;
      state.historyAt = Date.now();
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
        renderRules(state.rules || data.rules || FALLBACK_RULES);
        renderRuleEditor();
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
        renderRules(state.rules);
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
      }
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
      totals: snap.totals || {}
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
    var mbtn = byId('mobContainers');
    var changed = false;
    if (cbtn && cbtn.hidden !== hidden) { cbtn.hidden = hidden; changed = true; }
    if (mbtn && mbtn.hidden !== hidden) { mbtn.hidden = hidden; changed = true; }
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
        curEl.hidden = false;
        curEl.style.left = tempPos(cur).toFixed(2) + '%';
      } else {
        curEl.hidden = true;
      }
      curEl.classList.toggle('is-hot', hasCur && Number(cur) >= alarm);
    }
    if (rangeEl) {
      if (hasRange) {
        var lo = Math.min(Number(min), Number(max));
        var hi = Math.max(Number(min), Number(max));
        var l = tempPos(lo);
        var r = tempPos(hi);
        rangeEl.hidden = false;
        rangeEl.style.left = l.toFixed(2) + '%';
        rangeEl.style.width = Math.max(1.5, r - l).toFixed(2) + '%';
      } else {
        rangeEl.hidden = true;
      }
    }
    if (txtEl) {
      if (hasRange) {
        var tLo = Math.min(Number(min), Number(max));
        var tHi = Math.max(Number(min), Number(max));
        txtEl.textContent = Math.abs(tHi - tLo) < 0.05
          ? ('今日区间 ' + fmtTemp(tLo) + ' · 暂无波动')
          : ('今日区间 ' + fmtTemp(tLo) + ' – ' + fmtTemp(tHi));
      } else {
        txtEl.textContent = '今日区间 · 数据积累中';
      }
    }
    var alarmTxt = byId('tbAlarmTxt');
    if (alarmTxt) alarmTxt.textContent = fmtNum(alarm, 0) + '°C 告警';
    var alarmEl = byId('tbAlarm');
    if (alarmEl) {
      var ap = tempPos(alarm);
      alarmEl.style.right = (ap == null ? 0 : Math.max(0, 100 - ap)).toFixed(2) + '%';
    }
    if (trackEl) {
      var bits = [];
      if (hasCur) bits.push('当前 ' + fmtTemp(cur));
      if (hasRange) bits.push('今日区间 ' + fmtTemp(Math.min(Number(min), Number(max))) + ' 至 ' + fmtTemp(Math.max(Number(min), Number(max))));
      bits.push('告警线 ' + fmtNum(alarm, 0) + ' 摄氏度，范围 20 至 90 摄氏度');
      trackEl.setAttribute('aria-label', 'CPU 温度：' + bits.join('，'));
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
    card.hidden = !items.length;
    if (!items.length) return;
    var pre = isGpu ? 'ovGpu' : 'ovNpu';
    var busy = acc.busy;
    setText(pre + 'Num', busy != null ? String(Math.round(Number(busy))) : '—');
    var noteBits = [];
    if (items.length > 1) noteBits.push(items.length + ' 个设备');
    if (items[0] && items[0].model) noteBits.push(items[0].model);
    setText(pre + 'Note', noteBits.join(' · '));
    var ram = acc.ram || {};
    var memTxt = ram.used != null ? fmtBytes(ram.used)
      : (ram.total != null ? fmtBytes(ram.total) : '—');
    setText(pre + 'Mem', memTxt);
    var memEl = byId(pre + 'Mem');
    if (memEl) {
      memEl.title = (ram.used != null && ram.total != null)
        ? ('已用 ' + fmtBytes(ram.used) + ' / 共 ' + fmtBytes(ram.total))
        : '驱动未提供完整读数';
    }
    setText(pre + 'Temp', fmtTemp(acc.temp_c));
    var ovTempEl = byId(pre + 'Temp');
    if (ovTempEl) {
      var ovTempHot = coreTempOver(acc.temp_c);
      ovTempEl.classList.toggle('is-hot', ovTempHot);
      ovTempEl.title = ovTempHot ? ('超过温度阈值 ' + fmtNum(tempLimits().cpu.warn, 0) + '°C') : '';
    }
    setText(pre + 'Freq', acc.freq_mhz != null ? fmtNum(acc.freq_mhz, 0) + ' MHz' : '—');
    setText(pre + 'Dev', items.length + ' 个');
  }

  function renderOverview(ctx) {
    var cpu = ctx.cpu, mem = ctx.mem, st = ctx.storage, net = ctx.net, se = ctx.sensors;
    // CPU
    setText('ovCpuNum', cpu.pct != null ? String(Math.round(cpu.pct)) : '—');
    setText('ovCpuNote', cpu.freq_mhz ? fmtNum(cpu.freq_mhz / 1000, 1) + ' GHz' : '');
    setText('ovCpuUser', fmtPct1(cpu.user));
    setText('ovCpuSys', fmtPct1(cpu.system));
    setText('ovCpuAvg', fmtPct1(st.today_cpu_avg));
    setText('ovCpuUptime', fmtUptimeShort(ctx.host.uptime));
    setText('ovBootAt', ctx.host.boot_time ? fmtDateTime(ctx.host.boot_time) : '—');
    setText('ovCpuObserved', fmtUptimeShort(ctx.totals.observed_runtime_seconds));

    // 内存
    setText('ovMemNum', fmtGB(mem.used));
    setText('ovMemUnit', mem.used != null ? 'GB' : '');
    setText('ovMemNote', mem.total ? '共 ' + fmtBytes(mem.total) + ' · ' + fmtPct0(mem.pct) : '');
    var parts = mem.parts || {};
    setText('ovMemApp', fmtBytes(parts.app));
    setText('ovMemCache', fmtBytes(parts.cache));
    setText('ovMemShared', fmtBytes(parts.shared));
    setText('ovMemAvail', fmtBytes(mem.available));

    // 存储（容量口径与存储页一致：数据存储空间合计，不含系统盘）
    var ovPool = storagePoolUsage(st);
    var ovTot = ovPool.has ? ovPool.total : st.total;
    var ovUsed = ovPool.has ? ovPool.used : st.used;
    var ovAvail = ovPool.has ? ovPool.avail : st.avail;
    var ovPct = ovPool.has ? ovPool.pct : st.pct;
    var usedSplit = splitBytes(ovUsed);
    setText('ovDiskNum', ovUsed != null ? usedSplit.num : '—');
    setText('ovDiskUnit', ovUsed != null ? usedSplit.unit : '');
    setText('ovDiskNote', ovTot ? '共 ' + fmtBytes(ovTot) + ' · ' + fmtPct0(ovPct) : '');
    setText('ovDiskRead', fmtRate(st.read_mbps));
    setText('ovDiskWrite', fmtRate(st.write_mbps));
    setText('ovDiskTodayWrite', fmtBytes(st.today_write_bytes));
    setText('ovDiskAvail', fmtBytes(ovAvail));
    var stackbar = byId('stackbar');
    if (stackbar) {
      var segs = $$('.segbar', stackbar);
      var segUsed = segs[0], segFree = segs[1];
      var lgs = $$('#stackLegend .lg');
      var lgUsed = lgs[0], lgFree = lgs[1];
      if (segUsed) {
        segUsed.style.setProperty('--sc', 'var(--disk)');
        if (lgUsed) lgUsed.style.setProperty('--sc', 'var(--disk)');
      }
      if (ovTot > 0 && ovUsed != null) {
        var u = Math.max(0, Number(ovUsed) || 0);
        var f = Math.max(0, Number(ovAvail) || 0);
        var sum = u + f || 1;
        if (segUsed) segUsed.style.flex = ((u / sum) * 100).toFixed(2) + ' 1 0';
        if (segFree) segFree.style.flex = ((f / sum) * 100).toFixed(2) + ' 1 0';
        if (lgUsed) lgUsed.innerHTML = '<i></i>已用 ' + esc(fmtBytes(ovUsed));
        if (lgFree) lgFree.innerHTML = '<i></i>可用 ' + esc(fmtBytes(ovAvail));
        stackbar.setAttribute('aria-label', '存储容量：已用 ' + fmtBytes(ovUsed) + '，可用 ' + fmtBytes(ovAvail));
      } else {
        if (segUsed) segUsed.style.flex = '1 1 0';
        if (segFree) segFree.style.flex = '1 1 0';
        if (lgUsed) lgUsed.innerHTML = '<i></i>已用 —';
        if (lgFree) lgFree.innerHTML = '<i></i>可用 —';
      }
    }

    // 网络
    setText('ovNetNum', fmtRateNum(net.rx_mbps));
    setText('ovNetNote', net.tx_mbps != null ? '上传 ' + fmtRate(net.tx_mbps) : '');
    setText('ovNetToday', (net.today_rx_bytes == null && net.today_tx_bytes == null) ? '—'
      : fmtBytes((Number(net.today_rx_bytes) || 0) + (Number(net.today_tx_bytes) || 0)));
    var week = net.week, month = net.month;
    setText('ovNetWeek', week ? fmtBytes((week.rx_bytes || 0) + (week.tx_bytes || 0)) : '—');
    setText('ovNetMonth', month ? fmtBytes((month.rx_bytes || 0) + (month.tx_bytes || 0)) : '—');
    var pif = primaryIface(net.interfaces);
    setText('ovNetLink', pif ? fmtLinkSpeed(pif) : '—');

    // 温度与风扇
    var lim = tempLimits();
    var cpuTemp = se.cpu_package != null ? se.cpu_package : se.cpu_max;
    setText('ovTempNum', cpuTemp != null ? String(Math.round(cpuTemp)) : '—');
    var ovNum = byId('ovTempNum');
    if (ovNum) {
      var cpuHot = cpuTemp != null && Number(cpuTemp) >= lim.cpu.warn;
      ovNum.classList.toggle('is-hot', cpuHot);
      ovNum.title = cpuHot ? ('超过温度阈值 ' + fmtNum(lim.cpu.warn, 0) + '°C')
        : (se.disabled ? '已在设置中关闭温度与风扇采集' : '');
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
      ovDisk.classList.toggle('is-hot', diskAlert);
      ovDisk.title = diskAlert ? '有硬盘温度超过阈值，详见存储页或传感页' : '';
    }
    setText('ovTempPeak', fmtTemp(st.today_temp_max));
    var ovPeak = byId('ovTempPeak');
    if (ovPeak) {
      var peakHot = st.today_temp_max != null && Number(st.today_temp_max) >= lim.cpu.warn;
      ovPeak.classList.toggle('is-hot', peakHot);
      ovPeak.title = peakHot ? ('今日峰值达到温度阈值 ' + fmtNum(lim.cpu.warn, 0) + '°C') : '';
    }
    var hasFan = se.fan_max != null;
    var fanEl = byId('ovTempFan');
    setText('ovTempFan', hasFan ? se.fan_max + ' RPM' : '—');
    if (fanEl) fanEl.title = hasFan ? '来自温度传感器' : (se.disabled ? '已在设置中关闭温度与风扇采集'
      : '飞牛平台风扇转速由系统内部管理，应用不接入内部接口；读到才显示');
    renderTempBand({ track: 'tbTrack', range: 'tbRange', cur: 'tbCur', rangeTxt: 'tbRangeTxt' },
      cpuTemp, st.today_temp_min, st.today_temp_max);

    // GPU / NPU 概览卡（有硬件才显示）
    renderAccelOverview('gpu', ctx);
    renderAccelOverview('npu', ctx);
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
    return SEV_LABELS[v] || '其他';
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

  function renderWorth(ctx) {
    var s = ctx.summary || {};
    var worth = ctx.worth || [];
    var allBtn = byId('worthAll');
    if (allBtn) {
      allBtn.innerHTML = '查看全部' + ((s.total || 0) > 0 ? ' ' + (s.total || 0) + ' 条' : '') +
        ' <svg class="ic" aria-hidden="true"><use href="#i-chev"/></svg>';
    }
    var rows = byId('worthRows');
    if (!rows) return;
    if (!worth.length) {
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
    setHTMLCached('worthRows', worthHtml);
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
        all.dataset.go = 'containers';
        all.innerHTML = '全部 ' + (ctx.boxes.total || 0) + ' 个 <svg class="ic" aria-hidden="true"><use href="#i-chev"/></svg>';
      }
    } else if (all) {
      all.dataset.go = 'cpu';
      all.innerHTML = '进程 <svg class="ic" aria-hidden="true"><use href="#i-chev"/></svg>';
    }

    var mtotal = numOrNull(mem.total) || 0;
    if (!mtotal && !(procs.total || 0) && !runningBoxes.length) {
      setHTMLCached('nowGrid', emptyRow('正在采集进程与容器数据…'));
      return;
    }

    // ---- 1. 内存构成 ----
    var parts = mem.parts || {};
    var idleColor = 'color-mix(in srgb, var(--ink-3) 46%, transparent)';
    var memCats = [
      { id: 'app', label: '应用', color: 'var(--mem)', v: numOrNull(parts.app) },
      { id: 'cache', label: '缓存', color: 'var(--cpu)', v: numOrNull(parts.cache) },
      { id: 'shared', label: '共享', color: 'var(--temp)', v: numOrNull(parts.shared) },
      { id: 'slab', label: '内核 Slab', color: 'var(--disk)', v: numOrNull(parts.slab) },
      { id: 'idle', label: '空闲', color: idleColor, v: numOrNull(parts.idle) }
    ];
    function memCatPct(c) {
      return mtotal > 0 && c.v != null ? Math.round(Number(c.v) / mtotal * 100) + '%' : '—';
    }
    var memTypeRows = memCats.map(function (c) { return { v: c.v, color: c.color }; });
    var memTypeAria = '内存构成环形图：' + memCats.map(function (c) {
      return c.label + ' ' + memCatPct(c);
    }).join('，');
    var memTypeLegend = mtotal > 0 ? memCats.map(function (c, i) {
      var valTxt = fmtBytes(c.v), pctTxt = memCatPct(c);
      return '<div class="nl-row nl-mem" data-memcat="' + c.id + '" data-memlabel="' + esc(c.label) + '"' +
        ' data-memval="' + esc(valTxt) + '" data-mempct="' + esc(pctTxt) + '" data-seg="' + i + '" tabindex="0" role="button"' +
        ' aria-label="' + esc(c.label + ' ' + valTxt + ' ' + pctTxt + '，查看说明') + '">' +
        '<i class="nl-dot" style="background:' + c.color + '"></i>' +
        '<span class="nl-name">' + esc(c.label) + '</span>' +
        '<b class="nl-val">' + esc(valTxt) + '</b>' +
        '<em class="nl-pct">' + esc(pctTxt) + '</em></div>';
    }).join('') : '<div class="nl-empty">正在读取内存数据…</div>';

    // ---- 2/3. 占用排行（容器或进程） ----
    var usedBytes = numOrNull(mem.used) || 0;
    var cpuShades = nowShades('var(--cpu)'), memShades = nowShades('var(--mem)');
    var otherColor = 'color-mix(in srgb, var(--ink-3) 55%, transparent)';
    var cpuItems = [], memItems = [];
    if (useBox) {
      runningBoxes.forEach(function (c) {
        if (c.cpu_pct != null && Number(c.cpu_pct) > 0) {
          cpuItems.push({ name: c.name, v: Number(c.cpu_pct), entity: ent('container', c.id) });
        }
        if (c.mem_bytes != null && Number(c.mem_bytes) > 0) {
          memItems.push({ name: c.name, v: Number(c.mem_bytes), entity: ent('container', c.id) });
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

    function nowRankRow(r, valTxt, kindTxt, idx) {
      var attrs = r.entity
        ? ' data-entity="' + esc(r.entity) + '" role="button" tabindex="0" aria-label="' +
          esc(r.name + ' ' + kindTxt + ' ' + valTxt + '，查看详情') + '"'
        : '';
      return '<div class="nl-row" data-seg="' + idx + '"' + attrs + '>' +
        '<i class="nl-dot" style="background:' + r.color + '"></i>' +
        '<span class="nl-name">' + esc(r.name) + '</span><b class="nl-val">' + esc(valTxt) + '</b></div>';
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
    var cpuLegend = cpuRows.length ? cpuRows.map(function (r, i) {
      return nowRankRow(r, fmtPct1(r.v), 'CPU', i);
    }).join('') : '<div class="nl-empty">当前没有明显占用</div>';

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
      : '暂未读到进程内存数据');
    var memLegend = memRows.length ? memRows.map(function (r, i) {
      return nowRankRow(r, fmtBytes(r.v), '内存', i);
    }).join('') : '<div class="nl-empty">暂未读到进程内存数据</div>';

    var cores = ctx.host.cores || cpu.logical || 0;
    var load0 = cpu.load && cpu.load[0] != null ? fmtNum(cpu.load[0], 2) : null;
    var cpuMeta = [cores ? cores + ' 核' : '', load0 != null ? '负载 ' + load0 : ''].filter(Boolean).join(' · ');
    var cpuTitle = useBox ? '各容器 CPU' : '各进程 CPU';
    var memTitle = useBox ? '各容器内存' : '各进程内存';
    var memMeta = useBox ? (runningBoxes.length + ' 个运行中') : ((procs.total || 0) + ' 个进程');

    var html =
      '<article class="nowcard" data-nowcard="0" aria-label="内存构成">' +
        '<div class="nc-head"><span class="chip c-mem"><svg class="ic" aria-hidden="true"><use href="#i-mem"/></svg></span>' +
          '<h3 class="nc-title">内存构成</h3>' +
          '<span class="nc-meta">' + esc(mtotal > 0 ? '共 ' + fmtBytes(mtotal) : '') + '</span></div>' +
        '<div class="nc-body">' +
          '<div class="nc-donut">' + nowDonut(memTypeRows, memTypeAria) +
            '<span class="nc-center"><b>' + esc(fmtPct0(mem.pct)) + '</b><em>已用</em></span></div>' +
          '<div class="nc-legend">' + memTypeLegend + '</div>' +
        '</div>' +
      '</article>' +
      '<article class="nowcard" data-nowcard="1" aria-label="' + esc(cpuTitle) + '">' +
        '<div class="nc-head"><span class="chip c-cpu"><svg class="ic" aria-hidden="true"><use href="#i-cpu"/></svg></span>' +
          '<h3 class="nc-title">' + esc(cpuTitle) + '</h3>' +
          '<span class="nc-meta">' + esc(cpuMeta) + '</span></div>' +
        '<div class="nc-body">' +
          '<div class="nc-donut">' + nowDonut(cpuRows, cpuAria) +
            '<span class="nc-center"><b>' + esc(fmtPct0(cpu.pct)) + '</b><em>当前</em></span></div>' +
          '<div class="nc-legend">' + cpuLegend + '</div>' +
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
          '<div class="nc-legend">' + memLegend + '</div>' +
        '</div>' +
      '</article>';
    setHTMLCached('nowGrid', html);
    // 重绘后把悬停 / 聚焦的高亮补回来（轮询会重画这一刻板）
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
      c.classList.toggle('is-hot', on);
      $$('.dn-seg', c).forEach(function (s) {
        s.classList.toggle('is-hot', on && s.getAttribute('data-seg') === nowHot.seg);
      });
      $$('.nl-row', c).forEach(function (r) {
        r.classList.toggle('is-hot', on && r.getAttribute('data-seg') === nowHot.seg);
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

  function ovPeak(key) {
    var vals = histValues(key);
    var times = histTimes();
    var best = null, ts = null;
    if (vals) vals.forEach(function (v, i) {
      if (v == null || isNaN(v)) return;
      var x = Number(v);
      if (best == null || x > best) {
        best = x;
        ts = times && times[i] != null ? times[i] : null;
      }
    });
    return { v: best, ts: ts };
  }

  function ovCombinedPeak(keys) {
    var cols = (keys || []).map(function (k) { return histValues(k); });
    var times = histTimes();
    if (!cols.length || !cols[0]) return { v: null, ts: null };
    var best = null, ts = null;
    for (var i = 0; i < cols[0].length; i++) {
      var sum = 0, has = false;
      cols.forEach(function (arr) {
        if (arr && arr[i] != null && !isNaN(arr[i])) { sum += Number(arr[i]); has = true; }
      });
      if (!has) continue;
      if (best == null || sum > best) {
        best = sum;
        ts = times && times[i] != null ? times[i] : null;
      }
    }
    return { v: best, ts: ts };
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
      var top = items.slice(0, 5);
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
      return { title: '内存占用最高', meta: rows.length ? (procs.total || rows.length) + ' 个进程' : '进程', color: 'var(--mem)', rows: rows, empty: '暂未读到进程内存数据' };
    }
    if (metric === 'net') {
      var ifs = (net.interfaces || []).filter(function (i) { return i.aggregate !== false; });
      var items = ifs.map(function (i) {
        var v = (Number(i.rx_mbps) || 0) + (Number(i.tx_mbps) || 0);
        return { name: i.name, v: v, rx: i.rx_mbps, tx: i.tx_mbps, entity: ent('iface', i.name) };
      }).sort(function (a, b) { return b.v - a.v; }).slice(0, 5);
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
      }).sort(function (a, b) { return b.v - a.v; }).slice(0, 5);
      var max = items.length ? items[0].v : 0;
      var rows = items.map(function (r) {
        return {
          name: r.name, val: fmtRate(r.v), frac: max > 0 ? r.v / max : 0, entity: r.entity,
          aria: r.name + ' 读取 ' + fmtRate(r.r) + ' 写入 ' + fmtRate(r.w)
        };
      });
      return { title: '各磁盘当前吞吐', meta: disks.length ? disks.length + ' 块磁盘' : '磁盘', color: 'var(--disk)', rows: rows, empty: '未读到磁盘吞吐数据' };
    }
    if (metric === 'temp') {
      var items = (sensors.items || []).filter(function (it) { return it && it.temp_c != null && !isNaN(it.temp_c); });
      items.sort(function (a, b) { return Number(b.temp_c) - Number(a.temp_c); });
      var rows = items.slice(0, 5).map(function (it) {
        var label = it.label || it.id || '传感器';
        return {
          name: label, val: fmtTemp(it.temp_c), frac: clamp((Number(it.temp_c) - 20) / 70, 0, 1),
          aria: label + ' ' + fmtTemp(it.temp_c)
        };
      });
      return { title: '传感器当前温度', meta: items.length ? items.length + ' 个读数' : '传感器', color: 'var(--temp)', rows: rows, empty: '未读到温度传感器' };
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
      $$('.seg', tabs).forEach(function (b) { b.setAttribute('aria-pressed', b === activeBtn ? 'true' : 'false'); });
      tabs.dataset.active = metric;
      if (visChanged && trendTabsLens) trendTabsLens.refresh();
    }

    var m = OV_TREND[metric];
    var conf = heroConf('ovTrend');
    var h = (state.history && state.history.range === state.historyRange) ? state.history : null;
    var range = state.historyRange;
    var sub = h
      ? ((OV_RANGE_TXT[range] || '') + ' · 40 段平均' + (h.enough === false ? ' · 数据积累中' : ''))
      : (state.historyError ? '历史数据读取失败 · 可在页面顶部重试' : '正在读取历史数据…');
    setText('trendSub', sub);
    if (!m || !conf) return;
    var hc = $('.herochart[data-hero="ovTrend"]');
    // 与主图同一口径：图名 + 时间范围 + 序列清单（不再只写「XX 趋势」）
    if (hc) {
      var ovSeries = (conf.series || []).map(function (s) { return s.name; }).join('、');
      hc.setAttribute('aria-label', m.label + '趋势，' + (OV_RANGE_TXT[range] || '') +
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
      var pk = ovCombinedPeak(conf.series.map(function (s) { return s.hist; }));
      kpiNote = pk.v == null ? '—' : '峰值 ' + fmtRate(pk.v) + (pk.ts != null ? ' · ' + timeLabel(range, pk.ts) : '');
      statsDef = [
        [pre[0] + '平均', fmtRate(stA.avg)],
        [pre[0] + '峰值', fmtRate(stA.max)],
        [pre[1] + '平均', fmtRate(stB.avg)],
        [pre[1] + '峰值', fmtRate(stB.max)]
      ];
    } else {
      kpiVal = ovFmt(metric, st0.avg);
      var pk1 = ovPeak(firstKey);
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

    // 区间峰值（CPU / 内存 / 温度 / 网络）
    var pCpu = ovPeak('cpu');
    var pMem = ovPeak('mem');
    var pTemp = ovPeak('tempCpu');
    if (pTemp.v == null) pTemp = ovPeak('tempDisk');
    var pNet = ovCombinedPeak(['netRx', 'netTx']);
    setText('tpCpuVal', pCpu.v == null ? '—' : fmtPct0(pCpu.v));
    setText('tpCpuTime', pCpu.ts == null ? '—' : timeLabel(range, pCpu.ts));
    setText('tpMemVal', pMem.v == null ? '—' : fmtPct0(pMem.v));
    setText('tpMemTime', pMem.ts == null ? '—' : timeLabel(range, pMem.ts));
    setText('tpTempVal', pTemp.v == null ? '—' : fmtTemp(pTemp.v));
    setText('tpTempTime', pTemp.ts == null ? '—' : timeLabel(range, pTemp.ts));
    setText('tpNetVal', pNet.v == null ? '—' : fmtRate(pNet.v));
    setText('tpNetTime', pNet.ts == null ? '—' : timeLabel(range, pNet.ts));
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

  function renderCoreBars(cores) {
    var host = byId('cpuCores');
    if (!host) return;
    var n = cores.length;
    if (!n) {
      host.innerHTML = '';
      host.removeAttribute('data-cols');
      host.dataset.sig = '';
      host.style.gridTemplateColumns = '';
      return;
    }
    var cols = n <= 4 ? 4 : (n <= 8 ? 8 : 16);
    host.style.gridTemplateColumns = 'repeat(' + cols + ', minmax(0, 1fr))';
    host.dataset.cols = String(cols);
    var sig = cores.map(function (c) { return String(c.id); }).join(',');
    if (host.dataset.sig !== sig) {
      if (popTrigger && popTrigger.classList && popTrigger.classList.contains('corecell')) closePop(true);
      replaceHTML(host, cores.map(function (c, idx) {
        return '<button type="button" class="corecell" data-core="' + esc(c.id) +
          '" data-core-id="' + esc(c.id) + '" style="--i:' + Math.min(idx, 15) + '" aria-label="核 ' + esc(c.id) + '">' +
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
      cell.classList.toggle('is-max', p != null && maxP != null && p === maxP);
      cell.classList.toggle('is-na', p == null);
      var v = $('.coreval', cell);
      if (v) v.textContent = pTxt;
      cell.setAttribute('aria-label', '核 ' + c.id + ' · ' + (p == null ? '—' : fmtPct1(p)));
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
    renderCoreBars(cores);
    setText('cpuUptime', fmtUptimeShort(h.uptime));
    setText('cpuObserved', fmtUptimeShort(ctx.totals.observed_runtime_seconds));
    setText('cpuBootAt', h.boot_time ? fmtDateTime(h.boot_time) : '—');
    var footParts = [];
    if (h.cores) footParts.push(h.cores + ' 物理核');
    if (h.threads) footParts.push(h.threads + ' 线程');
    if (cpu.freq_mhz) footParts.push(fmtNum(cpu.freq_mhz, 0) + ' MHz');
    setText('cpuCoresFoot', footParts.length ? footParts.join(' · ') : '—');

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

    // 进程与容器
    var rows = [];
    if (boxes.available) {
      (boxes.items || []).forEach(function (c) {
        if (c.state !== 'running' || c.cpu_pct == null) return;
        rows.push({ type: 'container', id: c.id, name: c.name, cpu: c.cpu_pct, mem: c.mem_bytes, threads: c.threads });
      });
    }
    (procs.top_cpu || []).forEach(function (p) {
      rows.push({ type: 'process', id: p.pid, name: p.name, cpu: p.cpu_pct, mem: p.mem_bytes, threads: p.threads });
    });
    rows.sort(function (a, b) { return (b.cpu || 0) - (a.cpu || 0); });
    rows = rows.slice(0, 20);
    var html = '<div class="trow t-th" aria-hidden="true"><span>名称</span><span class="tnum">CPU</span><span class="tnum">内存</span><span class="tnum">线程</span></div>';
    if (!rows.length) {
      html += emptyRow(procs.total ? '未读到进程占用数据（系统未提供或读不到进程列表）' : '正在采集进程与容器数据…');
    } else {
      html += rows.map(function (r) {
        var isC = r.type === 'container';
        var w = r.cpu != null ? cpuBarPct(r.cpu, h.threads || h.cores) : 0;
        var tag = isC ? '容器' : ('PID ' + r.id);
        return '<div class="trow" data-entity="' + esc(isC ? ent('container', r.id) : ent('process', r.id)) + '" role="button" tabindex="0">' +
          '<span class="tname">' + procAvatarHtml(r.name, isC) + '<span>' + esc(r.name) + '</span><span class="tag' + (isC ? ' tag-box' : '') + '">' + esc(tag) + '</span></span>' +
          '<span class="tnum tbar c-cpu"><i><u style="width:' + w.toFixed(1) + '%"></u></i><b title="' + esc(fmtPct1(r.cpu)) + '">' + esc(fmtPct1(r.cpu)) + '</b></span>' +
          '<span class="tnum">' + esc(fmtBytes(r.mem)) + '</span>' +
          '<span class="tnum">' + esc(r.threads != null ? String(r.threads) : '—') + '</span></div>';
      }).join('');
    }
    setHTMLCached('cpuRows', html);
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
        ' tabindex="0" role="button" aria-label="' + esc(c.label + ' ' + valTxt + ' ' + pctTxt + '，查看说明') + '"';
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

    // 进程与容器（按内存）
    var rows = [];
    if (ctx.boxes.available) {
      (ctx.boxes.items || []).forEach(function (c) {
        if (c.state !== 'running' || c.mem_bytes == null) return;
        rows.push({ type: 'container', id: c.id, name: c.name, mem: c.mem_bytes, cpu: c.cpu_pct, threads: c.threads });
      });
    }
    (ctx.procs.top_mem || []).forEach(function (p) {
      rows.push({ type: 'process', id: p.pid, name: p.name, mem: p.mem_bytes, cpu: p.cpu_pct, threads: p.threads });
    });
    rows.sort(function (a, b) { return (b.mem || 0) - (a.mem || 0); });
    rows = rows.slice(0, 20);
    var maxMem = rows.length ? (rows[0].mem || 0) : 0;
    var html = '<div class="trow t-th" aria-hidden="true"><span>名称</span><span class="tnum">内存</span><span class="tnum">CPU</span><span class="tnum">线程</span></div>';
    if (!rows.length) {
      html += emptyRow(ctx.procs.total ? '未读到进程内存占用（系统未提供或读不到进程列表）' : '正在采集进程与容器数据…');
    } else {
      html += rows.map(function (r) {
        var isC = r.type === 'container';
        var w = maxMem > 0 ? clamp((r.mem || 0) / maxMem * 100, 0, 100) : 0;
        var tag = isC ? '容器' : ('PID ' + r.id);
        return '<div class="trow" data-entity="' + esc(isC ? ent('container', r.id) : ent('process', r.id)) + '" role="button" tabindex="0">' +
          '<span class="tname">' + procAvatarHtml(r.name, isC) + '<span>' + esc(r.name) + '</span><span class="tag' + (isC ? ' tag-box' : '') + '">' + esc(tag) + '</span></span>' +
          '<span class="tnum tbar c-mem"><i><u style="width:' + w.toFixed(1) + '%"></u></i><b title="' + esc(fmtBytes(r.mem)) + '">' + esc(fmtBytes(r.mem)) + '</b></span>' +
          '<span class="tnum">' + esc(fmtPct1(r.cpu)) + '</span>' +
          '<span class="tnum">' + esc(r.threads != null ? String(r.threads) : '—') + '</span></div>';
      }).join('');
    }
    setHTMLCached('memRows', html);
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

  function diskState(d) {
    if (d.faulty) return { label: '故障', cls: 'bad' };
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
      : '已读到阵列状态，但该级别无冗余或未确认容错；请确保有独立备份。';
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
    var total = 0, used = 0, avail = 0;
    pool.forEach(function (v) {
      total += Number(v.total) || 0;
      used += Number(v.used) || 0;
      avail += Number(v.avail) || 0;
    });
    return {
      has: total > 0,
      total: total,
      used: total > 0 ? used : null,
      avail: avail,
      pct: total > 0 ? (used / total * 100) : null
    };
  }

  function renderStorageCapacity(st, vols) {
    var dataVols = (vols || []).filter(function (v) { return v.kind !== 'system'; });
    var sysVols = (vols || []).filter(function (v) { return v.kind === 'system'; });
    var poolVols = dataVols.length ? dataVols : (vols || []);
    if (!dataVols.length) sysVols = [];
    var tot = 0, used = 0, avail = 0;
    poolVols.forEach(function (v) {
      tot += Number(v.total) || 0;
      used += Number(v.used) || 0;
      avail += Number(v.avail) || 0;
    });
    var pct = tot > 0 ? (used / tot * 100) : null;
    var usedSplit = splitBytes(tot > 0 ? used : null);
    setText('diskBig', tot > 0 ? usedSplit.num : '—');
    setText('diskUnit', tot > 0 ? usedSplit.unit : '');
    setText('diskSub', tot > 0
      ? ('已用 ' + fmtPct1(pct) + ' · 共 ' + fmtBytes(tot) + ' · 可用 ' + fmtBytes(avail))
      : '未检测到已挂载的存储空间');
    var bar = byId('diskCapBar');
    if (bar) {
      bar.hidden = !poolVols.length;
      var barHtml = poolVols.map(function (v) {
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
          ' role="button" tabindex="0" aria-label="' +
          esc(label + ' 已用 ' + pctTxt + ' · ' + usedTxt + ' / ' + totalTxt + '，查看占比与可用空间') + '"' +
          ' style="flex:' + g + ' 1 0"><i style="width:' + p.toFixed(1) + '%"></i></span>';
      }).join('');
      if (bar._html !== barHtml) {
        replaceHTML(bar, barHtml);
        bar._html = barHtml;
      }
    }
    var list = byId('diskCapList');
    if (list) {
      var rows = poolVols.map(function (v) {
        return '<button type="button" class="dcap-row" data-jump-pool="' + esc(v.id || v.mount || '') + '" title="查看 ' + esc(v.label || v.mount || '') + ' 详情">' +
          '<span class="dcap-dot"></span><b>' + esc(v.label || v.mount || '存储空间') + '</b>' +
          '<span class="dcap-mnt">' + esc(v.mount || '') + '</span>' +
          '<span class="dcap-usage">' + esc(fmtBytes(v.used) + ' / ' + fmtBytes(v.total)) + '</span>' +
          '<span class="dcap-pct ' + capacityClass(v.pct) + '">' + esc(fmtPct1(v.pct)) + '</span>' +
          '<svg class="ic" aria-hidden="true"><use href="#i-chev"/></svg></button>';
      });
      sysVols.forEach(function (v) {
        rows.push('<button type="button" class="dcap-row is-sys" data-jump-pool="' + esc(v.id || v.mount || '') + '" title="查看系统盘详情">' +
          '<span class="dcap-dot"></span><b>系统盘</b>' +
          '<span class="dcap-mnt">' + esc(v.mount || '') + '</span>' +
          '<span class="dcap-usage">' + esc(fmtBytes(v.used) + ' / ' + fmtBytes(v.total)) + '</span>' +
          '<span class="dcap-pct ' + capacityClass(v.pct) + '">' + esc(fmtPct1(v.pct)) + '</span>' +
          '<svg class="ic" aria-hidden="true"><use href="#i-chev"/></svg></button>');
      });
      replaceHTML(list, rows.join(''));
    }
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

  function renderDiskTable(st, vols, arrays, disks) {
    var host = byId('diskTable');
    if (!host) return;
    var smartMap = (st && st.smart && st.smart.disks) || {};
    var volLabel = {};
    var sysFstype = '';
    (vols || []).forEach(function (v) {
      volLabel[v.mount] = v.kind === 'system' ? '系统盘' : (v.label || v.mount);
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
      if (!(disks || []).length) {
        noteEl.innerHTML = '';
      } else if (!smartAny) {
        noteEl.innerHTML = '<span><b>健康、寿命、通电时长与坏道计数</b> 需要系统权限，当前未能读取，因此不显示这些列；</span>' +
          '<button type="button" class="link" data-perm-info="1">为什么读不到 · 如何获取</button>';
      } else if (smartOkCount < disks.length) {
        noteEl.innerHTML = '<span>已读取 <b>' + smartOkCount + ' / ' + disks.length + '</b> 块磁盘的 SMART；其余不可用项显示「—」。</span>';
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
      (d.volumes || []).forEach(function (m) {
        var lb = volLabel[m] || m;
        if (ownVols.indexOf(lb) === -1) ownVols.push(lb);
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
      var sm = smartMap[d.name] || null;
      var smartCells = '';
      if (smartAny) {
        var smInfo = smartHealthShort(sm);
        var smOk = !!(sm && sm.ok);
        smartCells = '<span class="tcell-pill pro-only"><span class="tcell-main ' + smInfo.cls + '">' + esc(smInfo.text) + '</span></span>' +
          '<span class="tnum tcell-main pro-only"' + (smOk && sm.power_on_hours != null ? ' title="' + esc('通电 ' + fmtPowerHours(sm.power_on_hours)) + '"' : '') + '>' +
          esc(smOk && sm.power_on_hours != null ? fmtPowerShort(sm.power_on_hours) : '—') + '</span>';
      }
      return '<div class="trow" data-entity="' + esc(ent('disk', d.name)) + '" role="button" tabindex="0" title="查看 ' + esc(d.name) + ' 详情">' +
        '<span class="tdisk"><span class="tavatar ' + (d.system ? 'c-sys' : 'c-disk') + '"><svg class="ic" aria-hidden="true"><use href="#i-disk"/></svg></span>' +
        '<span class="tdisk-col"><b>' + esc(d.name) + slotHtml + '</b><em>' + esc(d.model || '—') + '</em></span></span>' +
        '<span class="tnum">' + esc(fmtBytes(d.size_bytes)) + '</span>' +
        '<span class="tnum tcell-main' + (hot ? ' is-hot' : '') + '"' +
          (hot ? ' title="' + esc(diskTempNote(d)) + '"' : '') + '>' + esc(fmtTemp(d.temp_c)) + '</span>' +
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
        '<span class="tapp">' + procAvatarHtml(c.name, true) + '<span class="tname"><span>' + esc(c.name || '—') + '</span>' +
        (img ? '<em>' + esc(img) + '</em>' : '') + '</span></span>' +
        '<span class="tnum tbar c-disk"><i><u style="width:' + wp.toFixed(1) + '%"></u></i><b title="' + esc(wv) + '">' + esc(wv) + '</b></span>' +
        '<span class="tnum tbar c-cpu"><i><u style="width:' + rp.toFixed(1) + '%"></u></i><b title="' + esc(rv) + '">' + esc(rv) + '</b></span>' +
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
        '<span class="tnum tbar c-disk"><i><u style="width:' + swp.toFixed(1) + '%"></u></i><b title="' + esc(swv) + '">' + esc(swv) + '</b></span>' +
        '<span class="tnum tbar c-cpu"><i><u style="width:' + srp.toFixed(1) + '%"></u></i><b title="' + esc(srv) + '">' + esc(srv) + '</b></span>' +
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
    } else if (disk.member_state && (String(disk.member_state).indexOf('in_sync') !== -1 || disk.member_state === 'active')) {
      label = (arr && arr.single_disk) ? '正常' : '成员 · 正常';
    }
    if (pro && disk.member_errors != null && disk.member_errors > 0) label += ' · 错误 ' + disk.member_errors;
    var metaBits = [fmtBytes(disk.size_bytes), disk.type || '磁盘'];
    // 槽位只是阵列内编号（不是硬盘背板物理槽位），仅多成员阵列才显示
    if (pro && disk.slot != null) metaBits.push('阵列槽位 ' + disk.slot);
    var memberTitle = (disk.model || disk.name) + (hot ? ' · ' + diskTempNote(disk) : '') + ' · 点击查看磁盘详情';
    return '<button type="button" class="' + cls + '" data-entity="' + esc(ent('disk', disk.name)) +
      '" title="' + esc(memberTitle) + '">' +
      '<span class="mb-top"><b>' + esc(disk.name) + '</b>' +
      '<span class="mb-temp' + (hot ? ' is-hot' : '') + '">' + esc(fmtTemp(disk.temp_c)) + '</span></span>' +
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
    } else {
      badges += isSys
        ? '<span class="pill info"><i></i>系统盘 · 不入阵列</span>'
        : '<span class="pill no"><i></i>未检测到阵列</span>';
      badges += '<span class="pill ok"><i></i>正常</span>';
    }

    var capHtml = '';
    var inodeHtml = '';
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

  function renderNetwork(ctx) {
    var net = ctx.net;
    var ifs = net.interfaces || [];
    var aggs = ifs.filter(function (i) { return i.aggregate !== false; });
    var slaveCount = ifs.length - aggs.length;
    setText('netBig', fmtRateNum(net.rx_mbps));
    var sub;
    if (ifs.length) {
      sub = '下载 ↓ · 上传 ' + fmtRate(net.tx_mbps) + ' ↑ · ' + (net.online_count || 0) + ' 个接口在线';
      if (slaveCount) sub += ' · ' + slaveCount + ' 个成员口已并入聚合';
    } else {
      sub = '未检测到网络接口';
    }
    setText('netSub', sub);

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
    setText('netWeekVal', week ? fmtBytes((week.rx_bytes || 0) + (week.tx_bytes || 0)) : '—');
    setText('netWeekSub', periodSub(week));
    setText('netMonthVal', month ? fmtBytes((month.rx_bytes || 0) + (month.tx_bytes || 0)) : '—');
    setText('netMonthSub', periodSub(month));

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
      ph += emptyRow('未读取到监听端口。');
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
      return { kind: 'process', name: p.process, label: p.process, cls: 'c-sys', short: p.process };
    }
    if (p.unit) {
      return { kind: 'unit', name: p.unit, label: p.unit, cls: 'c-sys', short: p.unit };
    }
    if (p.user) {
      return { kind: 'user', name: p.user, label: '系统服务 · ' + p.user, cls: 'c-sys', short: p.user };
    }
    if (p.uid != null) {
      return { kind: 'user', name: 'UID ' + p.uid, label: '系统服务 · UID ' + p.uid, cls: 'c-sys', short: 'UID ' + p.uid };
    }
    return { kind: 'none', name: '—', label: '未识别归属', cls: 'c-gray', short: '未识别' };
  }
  function portOwnerCell(owner, p) {
    if (owner.kind === 'container') {
      return '<span class="tname"><span class="tdot c-cpu"></span><span>' + esc(owner.name) + '</span><span class="tag">容器</span></span>';
    }
    if (owner.kind === 'process') {
      return '<span class="tname"><span class="tdot c-sys"></span><span>' + esc(owner.name) + '</span>' +
        (p && p.pid != null ? '<span class="tag">pid ' + esc(p.pid) + '</span>' : '') + '</span>';
    }
    if (owner.kind === 'unit') {
      return '<span class="tname"><span class="tdot c-sys"></span><span>' + esc(owner.name) + '</span><span class="tag">systemd</span></span>';
    }
    if (owner.kind === 'user') {
      return '<span class="tname"><span class="tdot c-sys"></span><span>' + esc(owner.label) + '</span></span>';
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
      spare: !!(meta && meta.spare)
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
      var hint = e.visible ? '点按隐藏曲线' : '点按显示曲线';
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
        var a = e.diskArray + (lvl ? ' ' + lvl : '');
        if (e.diskSlot != null) a += '阵列槽位 ' + e.diskSlot;
        bits.push(a);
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
    if (valEl) {
      valEl.textContent = (e.temp_c != null && !isNaN(e.temp_c)) ? fmtNum(e.temp_c, 1) : '—';
      valEl.classList.toggle('is-hot', !!tier);
    }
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
        : '') + ' · 点击查看磁盘详情';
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
        '<span class="st-h">' + (e.visible ? '点按隐藏曲线' : '点按显示曲线') + '</span>';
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
        '<span class="st-h">' + (c.on ? '点按隐藏整类曲线' : '点按显示整类曲线') + '</span>';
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

    // 风扇：读到才显示面板；读不到时只在「传感能力」与页脚说明，不占主区
    var fans = se.fans || [];
    var fanPanel = byId('fanPanel');
    if (fanPanel) fanPanel.hidden = !fans.length;
    var fanMeta = byId('fanPanelMeta');
    if (fanMeta) {
      fanMeta.textContent = fans.length
        ? ('已读到 ' + fans.length + ' 个风扇' + (se.fan_max != null ? ' · 最高 ' + se.fan_max + ' RPM' : ''))
        : '读到才显示';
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
    var caps = ctx.caps || [];
    function pillClass(c) {
      return c.status === 'ok' ? 'ok' : (c.status === 'warn' ? 'warn' : 'no');
    }
    var capHtml = caps.map(function (c, i) {
      return '<div class="caprow' + (i === 0 ? ' first' : '') + '"><b>' + esc(c.name) + '</b>' +
        '<span class="pill ' + pillClass(c) + '"><i></i>' + esc(c.label) + '</span>' +
        '<em>' + esc(c.note) + '</em></div>';
    }).join('');
    setHTMLCached('settingsCaps', capHtml);

    var tbl = '<div class="trow t-th" aria-hidden="true"><span>能力</span><span>状态</span><span>说明</span></div>';
    caps.forEach(function (c) {
      tbl += '<div class="trow"><span class="tname"><span>' + esc(c.name) + '</span></span>' +
        '<span><span class="pill ' + pillClass(c) + '"><i></i>' + esc(c.label) + '</span></span>' +
        '<span>' + esc(c.note) + '</span></div>';
    });
    setHTMLCached('sensorCapRows', tbl);
    setText('capTableMeta', '共 ' + caps.length + ' 项 · 默认折叠 · 读不到的字段显示 — · 点击展开');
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
    if (boxLens) {
      var activeBtn = document.querySelector('#boxTabs .seg[data-box="' + name + '"]');
      if (activeBtn) boxLens.set(activeBtn, true);
      else boxLens.refresh();
    }
  }

  function updateBoxTabs(ctx) {
    var boxAgg = aggPortRows(ctx.ports || []);
    var labels = {
      boxTabContainers: '容器 ' + ((ctx.boxes && ctx.boxes.total) || ((ctx.boxes && ctx.boxes.items) || []).length),
      boxTabServices: '服务 ' + (ctx.services.count || 0),
      boxTabPorts: '端口 ' + boxAgg.rows.length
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
    setText('boxHeroSvc', sv.available ? String(sv.count || 0) : '—');
    setText('boxHeroSvcSub', sv.available ? '运行中的系统服务' : '系统服务不可用');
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
    setText('boxHeroPortsSub', ports.length ? (ports.length + ' 条监听') : '未读取到监听端口');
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
            '<span class="tname">' + procAvatarHtml(c.name, true) + '<span>' + esc(c.name) + '</span></span>' +
            '<span class="tnum tbar c-cpu"><i><u style="width:' + w.toFixed(1) + '%"></u></i><b title="' + esc(cpuTxt) + '">' + esc(cpuTxt) + '</b></span>' +
            '<span class="tnum">' + esc(c.state === 'running' || c.mem_bytes != null ? fmtBytes(c.mem_bytes) : '—') + '</span>' +
            '<span class="tnum">' + esc(pub.length ? pub.join(', ') : '—') + '</span>' +
            '<span>' + statePill(c.state) + '</span></div>';
        }).join('');
        html += boxMoreHtml('containers', items.length, cShown.length);
      }
      replaceHTML(boxEl, html);
    }

    // 详情面板：服务
    var svcEl = byId('boxServices');
    if (svcEl) {
      var sh = '<div class="trow t-th" aria-hidden="true"><span>名称</span><span class="tnum">服务单元</span><span class="tnum">状态</span><span>说明</span></div>';
      var svcs = sv.available ? (sv.items || []) : [];
      if (!sv.available) {
        sh += emptyRow('系统服务列表不可用或无权查询。');
      } else if (!svcs.length) {
        sh += emptyRow('没有正在运行的系统服务。');
      } else {
        var sShown = svcs.slice(0, boxLimit('services'));
        sh += sShown.map(function (s) {
          return '<div class="trow" data-entity="' + esc(ent('service', s.name)) + '" role="button" tabindex="0">' +
            '<span class="tname"><span class="tdot c-sys"></span><span>' + esc(s.name) + '</span><span class="tag">系统服务</span></span>' +
            '<span class="tnum" style="overflow:hidden;text-overflow:ellipsis">' + esc(s.unit || '—') + '</span>' +
            '<span class="tnum">' + serviceStatePill(s.state) + '</span>' +
            '<span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="' + esc(s.desc || '') + '">' + esc(s.desc || '—') + '</span></div>';
        }).join('');
        sh += boxMoreHtml('services', svcs.length, sShown.length);
      }
      replaceHTML(svcEl, sh);
    }

    // 详情面板：端口（按 (port, proto) 聚合监听地址，所有行可直接打开端口抽屉）
    var portEl = byId('boxPorts');
    if (portEl) {
      var ph = '<div class="trow t-th" aria-hidden="true"><span>端口</span><span>监听地址</span><span>归属</span><span>协议</span>' +
        '<span title="' + esc(PORT_USAGE_NOTE) + '">常见用途</span><span>状态</span></div>';
      if (!ports.length) {
        ph += emptyRow('未读取到监听端口。');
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

    updateBoxTabs(ctx);
    applyBoxPanels();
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
          sevBadge(r.severity) + '</span>' +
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
    return '默认：' + (hasNum ? ruleSummaryText(rule.id, d) : '启用') +
      ' · 严重程度 ' + enumLabel(d.severity || 'warning');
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
    card.classList.toggle('is-dirty', dirty);
    card.classList.toggle('has-err', errCount > 0);
    var dirtyBadge = $('.rbadge.rdirty', card);
    if (dirtyBadge) dirtyBadge.hidden = !dirty;
    var revert = $('[data-rule-revert]', card);
    var atDefault = ruleDraftIsDefault(rule, vals, issues);
    if (revert) {
      revert.disabled = (state.admin === false) || atDefault;
      revert.title = atDefault ? '当前已是默认值' : '把这张卡片恢复为默认值（保存后生效）';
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
      if (card.classList.contains('is-dirty')) dirty = true;
      if (card.classList.contains('has-err')) errors++;
    });
    state.rulesDirty = dirty;
    var dot = $('.snav[data-spane="rules"] .snav-dirty');
    if (dot) dot.hidden = !dirty;
    var snav = $('.snav[data-spane="rules"]');
    if (snav) {
      if (dirty) snav.setAttribute('aria-label', '告警规则（有未保存的修改）');
      else snav.removeAttribute('aria-label');
    }
    setRuleButtonsDisabled(state.admin === false || rulesSaving);
    return { dirty: dirty, errors: errors };
  }

  function updateRulesStatus() {
    var st = syncRuleState();
    if (state.admin === false || rulesSaving) return;
    if (st.errors > 0) setRulesState('请先修正标红的输入', true);
    else if (st.dirty) setRulesState('有未保存的修改', false);
    else setRulesState('', false);
  }

  function applyRuleDefaults(rule, card) {
    if (!rule || !card || state.admin === false) return;
    var defaults = rule.defaults || {};
    var defEn = defaults.enabled !== false;
    var sw = $('[data-rule-enabled]', card);
    if (sw) {
      sw.classList.toggle('on', defEn);
      sw.setAttribute('aria-checked', defEn ? 'true' : 'false');
    }
    card.classList.toggle('is-off', !defEn);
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
    el.textContent = msg || '';
    el.classList.toggle('is-err', !!isErr);
  }

  function setRuleButtonsDisabled(disabled) {
    var force = !!disabled;
    var save = byId('rulesSave');
    var reset = byId('rulesReset');
    if (reset) reset.disabled = force;
    if (save) {
      var errors = $$('#settingsRules .rulecard.has-err').length;
      save.disabled = force || errors > 0;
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
          '<div class="rc-title"><b>' + esc(r.name) + (overridden ? ' <span class="rbadge">已自定义</span>' : '') +
          ' <span class="rbadge rdirty" hidden>未保存</span></b>' +
          '<span>' + esc(r.desc || '') + '</span></div>' +
          '<label class="rc-switch"><span>启用</span>' +
            '<button type="button" class="switch' + (enabled ? ' on' : '') + '" role="switch" aria-checked="' +
            (enabled ? 'true' : 'false') + '" aria-label="启用 ' + esc(r.name) + '" data-rule-enabled="' + esc(r.id) + '"' +
            (admin ? '' : ' disabled') + '></button>' +
          '</label>' +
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
                return '<button type="button" class="rseg-btn' + (on ? ' on' : '') + '" role="radio"' +
                  ' aria-checked="' + (on ? 'true' : 'false') + '"' +
                  ' data-rule-enum-val="' + esc(o) + '"' + (admin ? '' : ' disabled') + '>' +
                  (SEV_LABELS[o] ? sevDot(o) : '') + esc(enumLabel(o)) + '</button>';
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
        html += '<p class="rc-hint">该规则没有可调阈值，只能启用或停用。</p>';
      }
      html += '<div class="rc-foot">' +
        '<span class="rc-defaults">' + esc(ruleDefaultsText(r)) + '</span>' +
        '<button type="button" class="rc-revert" data-rule-revert="' + esc(r.id) + '"' +
        (admin ? '' : ' disabled') + '>恢复此条默认</button>' +
      '</div>';
      html += '</div>';
    });
    host.innerHTML = html;
    refreshAllRuleCards();
    setRuleButtonsDisabled(!admin || rulesSaving);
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

  function saveRules() {
    if (rulesSaving) return;
    if (state.admin === false) { setRulesState('需要管理员权限才能修改规则', true); return; }
    var overrides;
    try {
      overrides = collectRuleOverrides();
    } catch (err) {
      refreshAllRuleCards();
      var st = syncRuleState();
      if (st.errors > 0) {
        setRulesState('请先修正标红的输入', true);
        var firstBad = $('#settingsRules .rfield.is-err input');
        if (firstBad && firstBad.focus) { try { firstBad.focus(); } catch (e) {} }
      } else {
        setRulesState((err && err.message) || '请检查输入', true);
      }
      return;
    }
    rulesSaving = true;
    setRulesState('正在保存…', false);
    setRuleButtonsDisabled(true);
    api('api/rules', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ overrides: overrides })
    }).then(function (res) {
      rulesSaving = false;
      state.rulesDirty = false;
      if (res && res.rules && res.rules.length) state.rules = res.rules;
      if (state.alerts) state.alerts.rules = state.rules;
      if (state.settings) state.settings.rule_overrides = (res && res.rule_overrides) || overrides;
      renderRules(state.rules || FALLBACK_RULES);
      renderRuleEditor(true);
      setRulesState(Object.keys(overrides).length ? '已保存并立即生效' : '已保存，当前全部为默认值', false);
      showFlash('告警规则已保存并生效');
      nudgeSnapshot();
    }).catch(function (err) {
      rulesSaving = false;
      if (err && err.status === 403) state.admin = false;
      setRuleButtonsDisabled(state.admin === false);
      setRulesState((err && err.message) || '保存失败', true);
    });
  }

  function resetRules() {
    if (state.admin === false) { setRulesState('需要管理员权限才能修改规则', true); return; }
    openDialog({
      title: '恢复默认告警规则',
      html: '<p>将全部告警规则的阈值、持续时间、严重程度与启停状态恢复为默认值，当前自定义内容会被清除。</p>',
      confirmLabel: '恢复默认',
      danger: false,
      onConfirm: function () {
        rulesSaving = true;
        setRulesState('正在恢复默认…', false);
        setRuleButtonsDisabled(true);
        api('api/rules', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reset: true })
        }).then(function (res) {
          rulesSaving = false;
          state.rulesDirty = false;
          if (res && res.rules && res.rules.length) state.rules = res.rules;
          if (state.alerts) state.alerts.rules = state.rules;
          if (state.settings) state.settings.rule_overrides = {};
          renderRules(state.rules || FALLBACK_RULES);
          renderRuleEditor(true);
          setRulesState('已恢复默认规则', false);
          showFlash('告警规则已恢复默认');
          nudgeSnapshot();
        }).catch(function (err) {
          rulesSaving = false;
          if (err && err.status === 403) state.admin = false;
          setRuleButtonsDisabled(state.admin === false);
          setRulesState((err && err.message) || '恢复默认失败', true);
        });
      }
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
  function openPickPop(trigger, buildHtml, onPick) {
    if (!trigger) return;
    if (pickPop && pickTrigger === trigger) { closePickPop(true); return; }
    closePickPop(false);
    pickTrigger = trigger;
    trigger.setAttribute('aria-expanded', 'true');
    var pop = document.createElement('div');
    pop.className = 'pick-pop';
    pop.setAttribute('role', 'listbox');
    document.body.appendChild(pop);
    pickPop = pop;
    refreshPickPop(buildHtml());
    positionPickPop(trigger, pop);
    if (pickItems.length) {
      var firstOpt = pickItems[pickIndex] || pickItems[0];
      if (firstOpt && firstOpt.focus) {
        try { firstOpt.focus({ preventScroll: true }); } catch (e) { try { firstOpt.focus(); } catch (e2) {} }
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
          : emptyStateHtml('这一年还没有告警记录', '日历会显示有记录的第一天；也可以先看规则是怎么触发的。',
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
        grid.innerHTML = emptyStateHtml(noMsg, '换一个年份，或先看规则是怎么触发的。',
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
    return (f.cat || '') + '|' + (f.year || '') + '|' + (f.month || '');
  }

  function alertFilterActive() {
    var f = state.alertFilter || { cat: '', year: '', month: '' };
    return !!(f.cat || f.year || f.month);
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

  // 清除全部筛选（类别 + 年 + 月）
  function clearAlertFilter() {
    state.alertFilter = { cat: '', year: '', month: '' };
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
    if (clear) clear.hidden = !(cat || f.year || f.month);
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
            '规则触发后会在这里显示每日条数；年度日历能看清全年的分布。',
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
          '换个类别、年份或月份，或把时间范围放宽一些。',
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
        return '<div class="trow' + (ongoing ? ' is-ongoing' : '') + (focusDay ? ' is-focusday' : '') +
          '" data-entity="' + esc(ent('alert', ev.id)) + '" role="button" tabindex="0">' +
          '<span class="tname"><span class="tavatar ' + v.cls + '" aria-hidden="true"><svg class="ic" aria-hidden="true"><use href="#' + v.icon + '"/></svg></span>' +
          '<span class="al-ev-title" title="' + esc(titleTxt) + '">' + esc(titleTxt) + '</span>' +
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
      if (state.currentPage === 'overview' && state.snapshot) renderWorth(snapCtx(state.snapshot));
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
      if (st === 'handled') showFlash('已标记为处理，这条不再打扰');
      else if (st === 'watching') showFlash('已设为长期关注，留在待办里');
      else if (st === 'snoozed') {
        var opt = null;
        for (var i = 0; i < SNOOZE_OPTIONS.length; i++) {
          if (SNOOZE_OPTIONS[i].minutes === body.snooze_minutes) opt = SNOOZE_OPTIONS[i];
        }
        showFlash((opt ? opt.label : '稍后') + '再提醒这条告警');
      } else if (st === 'cleared') {
        showFlash(prevDisp === 'watching' ? '已取消长期关注' : '已恢复提醒');
      }
      return res;
    }).catch(function (err) {
      showFlash((err && err.message) || '操作失败');
      return null;
    });
  }

  function criticalBlinkActive() {
    // 只有「待处理」且未被稍后提醒的故障 / 严重级持续告警才脉冲：
    // 已处理、长期关注、稍后提醒都不再打扰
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
    $$('.nav .seg[data-page="alerts"], .mtab[data-page="alerts"]').forEach(function (el) {
      el.classList.toggle('is-blinking', on);
    });
    var bell = byId('bellBtn');
    if (bell) bell.classList.toggle('is-blinking', (state.pendingCount || 0) > 0);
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
    if (!state.onboardingSeen) return;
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

  // 铃铛口径 = 需要处理 N（持续中 + 未处置 + 未稍后提醒）；通知中心内部仍是未读数
  function updateBellPending(n) {
    n = Math.max(0, Number(n) || 0);
    state.pendingCount = n;
    var dot = byId('bellDot');
    if (dot) {
      dot.hidden = n <= 0;
      dot.textContent = n > 99 ? '99+' : String(n);
      dot.classList.toggle('is-count', n > 0);
    }
    var bell = byId('bellBtn');
    if (bell) {
      bell.setAttribute('data-tip', n > 0 ? ('需要处理 · ' + n + ' 条') : '没有需要处理的告警');
      bell.setAttribute('aria-label', n > 0 ? ('查看通知，' + n + ' 条待处理') : '查看通知');
    }
    var pend = byId('notifPending');
    if (pend) {
      pend.textContent = n > 0 ? ('待处理 ' + n) : '';
      pend.classList.toggle('is-unread', n > 0);
    }
    updateAlertBlink();
  }

  function updateBellUnread(n) {
    n = Math.max(0, Number(n) || 0);
    var un = byId('notifUnread');
    if (un) {
      un.textContent = n > 0 ? (n + ' 条未读') : '全部已读';
      un.classList.toggle('is-unread', n > 0);
    }
    var readAll = byId('notifReadAll');
    if (readAll) readAll.disabled = n <= 0;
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
      if (state.unreadCount <= 0) return Promise.resolve(null);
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
      if (state.notifOpen) renderNotifications();
      else updateBellUnread(state.unreadCount);
      return res;
    }).catch(function () { return null; });
  }

  // 通知面板跟着顶栏走：上缘贴顶栏底部，右缘与顶栏右缘对齐。
  // 抽屉打开会挤窄主列（顶栏随之收窄、必要时折两行），只按视口右上角定位会盖住抽屉/压住导航。
  function placeNotifPanel() {
    if (!notifEl) return;
    var panel = $('.notif', notifEl);
    if (!panel) return;
    if (window.innerWidth <= 760) {
      // 移动端沿用 CSS 整宽布局（top / left / right 由样式表接管）
      panel.style.top = '';
      panel.style.right = '';
      panel.style.left = '';
      panel.style.maxHeight = '';
      return;
    }
    var bar = $('.topbar');
    if (!bar || !bar.getBoundingClientRect) return;
    var r = bar.getBoundingClientRect();
    var top = Math.max(8, Math.round(r.bottom + 8));
    var right = Math.max(12, Math.round(window.innerWidth - r.right));
    panel.style.top = top + 'px';
    panel.style.right = right + 'px';
    panel.style.left = 'auto';
    panel.style.maxHeight = 'min(72vh, 620px, calc(100vh - ' + (top + 16) + 'px))';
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

  // ---------- 设置 ----------

  function currentSettings() {
    if (state.settings) return state.settings;
    if (state.snapshot && state.snapshot.settings) return state.snapshot.settings;
    return { refresh_interval: 2, collect: { sensors: true, containers: true, smart: true, history: true } };
  }

  function renderSettingsState() {
    if (state.settingsPending) return;
    var s = currentSettings();
    var r = s.refresh_interval || 2;
    var btn = byId('setRefresh');
    if (btn) {
      var txt = '每 ' + r + ' 秒';
      if (btn.textContent !== txt) btn.textContent = txt;
      btn.title = state.admin === false ? '需要管理员权限' : '点击切换 1 / 2 / 5 / 10 秒';
    }
    $$('.switch[data-collect]').forEach(function (sw) {
      var key = sw.dataset.collect;
      var on = !(s.collect && s.collect[key] === false);
      if (sw.classList.contains('on') !== on) sw.classList.toggle('on', on);
      sw.setAttribute('aria-checked', on ? 'true' : 'false');
      sw.title = state.admin === false ? '需要管理员权限才能修改' : '';
    });
    $$('[data-clear]').forEach(function (btn) {
      var local = btn.dataset.clear === 'local';
      btn.disabled = !local && state.admin === false;
      btn.title = (!local && state.admin === false) ? '需要管理员权限' : '';
    });
    renderRuleEditor();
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
      '<p class="dsum-sub">主库 ' + esc(fmtBytes(totals.db_bytes || 0)) + ' · WAL ' +
        esc(fmtBytes(totals.wal_bytes || 0)) + ' · 只统计应用自己的数据库与日志，不含 NAS 上的其它数据。</p>' +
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
      html += '<p class="datanote">当前运行环境不支持按表统计大小，因此只显示条数与时间跨度，不估算。</p>';
    } else {
      html += '<p class="datanote">表大小按 SQLite 页统计（含索引），与数据库文件总大小略有差异；条数为当前保留期内记录。</p>';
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
      return note + '。';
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
      return note2 + '。';
    }
    return '';
  }

  function renderAbout(ctx) {
    setText('aboutVersion', ctx.snap.version || '0.1.35');
    var bits = [];
    if (ctx.host.cpu_model) bits.push(ctx.host.cpu_model);
    if (ctx.host.cores || ctx.host.threads) bits.push((ctx.host.cores || 0) + ' 核 ' + (ctx.host.threads || 0) + ' 线程');
    if (ctx.host.mem_total) bits.push(fmtBytes(ctx.host.mem_total));
    setText('aboutDevice', bits.length ? bits.join(' · ') : '—');
    setText('aboutOsVal', osDisplayName(ctx.host));
    var osSub = ctx.host.fnos_version
      ? ('fnOS ' + ctx.host.fnos_version + ' · 底层 ' + (ctx.host.os_name || '—'))
      : ('系统 ' + (ctx.host.os_name || '—'));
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
      if (res && res.settings) state.settings = res.settings;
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
      title: '权限说明：哪些能读，需要权限的怎么看',
      html: '<p>Maibo 以普通应用账号运行，读取系统提供的信息，不申请 root 提权。</p>' +
        '<ul>' +
        '<li><b>硬盘 SMART（健康 / 寿命 / 通电时长 / 坏道计数）</b>：读取硬盘 SMART 需要系统级权限——SATA 的 ATA 透传与 NVMe 管理命令都被 Linux 内核限制为特权操作。Maibo 以普通应用账号运行，不申请 root，也不通过 sudo / setuid 提权，因此当前无法读取；存储页与磁盘详情里对应项显示「— · 需要系统权限」，不会猜测或补 0；温度来自系统温度传感器，读写与繁忙度来自系统磁盘统计，仍然可用。</li>' +
        '<li><b>现在怎么查看</b>：可以在飞牛 fnOS 自带的存储管理中查看硬盘健康与通电信息（具体入口以你的系统版本为准）；本页继续显示阵列、成员状态、每块盘的读写、温度与繁忙度。</li>' +
        '<li><b>关于授权</b>：飞牛应用规范要求长期服务以普通应用账号运行（root 服务不能上架应用中心），界面里也没有单独开启它的开关；Maibo 以普通应用账号运行、不提权。若平台以后提供可选的授权方式，会在本说明和存储页写明，并需要你确认后才会申请。</li>' +
        '<li><b>应用磁盘读写</b>：通过系统分配的容器组查询容器引擎，存储页可显示运行中容器的读写速度；逐进程 / 逐服务的磁盘读写需要系统权限，本版本不读取，因此系统侧只给出「系统与其它进程（估算）」这一行（按磁盘总量减去容器合计），不能定位到具体服务。</li>' +
        '<li><b>风扇转速</b>：飞牛 fnOS 把风扇转速放在平台内部管理，系统接口里没有；应用不读取平台内部管理接口，所以显示「—」。</li>' +
        '<li><b>受影响的功能</b>：「硬盘健康」告警在 SMART 读不到时不触发、不误报，其余监控不受影响。</li>' +
        '</ul>' +
        '<p class="dl-note">为什么不申请 root：飞牛应用规范要求长期服务以普通应用账号运行，长期以 root 运行的服务无法上架应用中心；提高权限也会扩大可读取范围。因此当前不申请提权，读不到的项如实显示「—」。</p>',
      confirmLabel: '知道了',
      cancelLabel: null,
      onConfirm: null
    });
  }

  var CLEAR_CONFIRM = {
    alerts: {
      title: '清空告警记录', confirm: '清空告警记录', danger: true,
      html: '<p>将删除本机全部告警记录、每日计数、已读记录，以及处置状态（已处理 / 长期关注）与稍后提醒。</p>' +
        '<p>不影响历史采样与实时读数；执行后无法恢复。</p>'
    },
    history: {
      title: '清空历史采样', confirm: '清空历史采样', danger: true,
      html: '<p>将删除全部原始采样、分钟聚合、小时与日聚合、逐传感器温度历史，以及容量趋势与历史图表数据；「今日」统计与累计观测会一并清零并从头开始。</p>' +
        '<p>实时读数不受影响；执行后无法恢复。</p>'
    },
    reads: {
      title: '全部标为未读', confirm: '标为未读', danger: false,
      html: '<p>让通知中心与告警记录重新显示为未读状态，便于再次查看。</p>'
    },
    local: {
      title: '重置本机显示偏好', confirm: '重置偏好', danger: false,
      html: '<p>主题、存储页显示模式、告警范围、每页条数、传感曲线显隐与引导标记会恢复默认，随后页面重新加载。</p>' +
        '<p>不影响服务端设置、告警记录与历史采样。</p>'
    },
    defaults: {
      title: '恢复默认设置', confirm: '恢复默认', danger: false,
      html: '<p>刷新频率恢复为每 2 秒，采集项全部开启，告警规则（阈值、持续、严重程度与启停）恢复默认值。</p>' +
        '<p>告警记录与历史采样不会被删除。</p>'
    }
  };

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
        else if (scope === 'defaults') restoreDefaults();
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
        clearHTMLCache(['alertRows', 'alertRules', 'worthRows']);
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
        nudgeSnapshot();
        showFlash('历史采样已清空，趋势图重新开始积累');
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
    ['maibo-theme', 'maibo-storage-mode', 'maibo-alert-range', 'maibo-alert-page-size', SENS_VIS_KEY, ONBOARD_KEY].forEach(function (k) {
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
    state.settingsPending = true;
    api('api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        refresh_interval: 2,
        collect: { sensors: true, containers: true, smart: true, history: true },
        rule_overrides: {}
      })
    }).then(function (res) {
      state.settingsPending = false;
      if (res && res.settings) state.settings = res.settings;
      state.settingsGuardUntil = Date.now() + 6000;
      state.rulesDirty = false;
      state.rules = null;
      renderSettingsState();
      loadRulesMeta();
      nudgeSnapshot();
      showFlash('设置已恢复默认');
    }).catch(function (err) {
      state.settingsPending = false;
      if (err && err.status === 403) state.admin = false;
      renderSettingsState();
      showFlash((err && err.message) || '恢复默认失败');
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
      } catch (e) { try { target.scrollIntoView(); } catch (e2) {} }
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
      try { next.focus({ preventScroll: true }); } catch (e) { try { next.focus(); } catch (e2) {} }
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
      : '未读到温度');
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
        renderWorth(ctx);
        renderNow(ctx);
        renderOvTrend(ctx);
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
    else maybeShowTour();
  }

  // ---------- 抽屉详情 ----------

  function setDrawerHead(cls, iconId, title, sub) {
    var chip = byId('drawerChip');
    if (chip) chip.className = 'chip ' + cls;
    var icon = byId('drawerIcon');
    if (icon) icon.setAttribute('href', '#' + iconId);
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
  var PROC_HUES = ['c-cpu', 'c-mem', 'c-disk', 'c-net', 'c-temp', 'c-sys', 'c-gpu', 'c-npu', 'c-box'];
  function procHueClass(name) {
    var s = String(name || '');
    var h = 0;
    for (var i = 0; i < s.length; i++) h = (h * 33 + s.charCodeAt(i)) >>> 0;
    return PROC_HUES[h % PROC_HUES.length];
  }
  function procInitial(name) {
    var s = String(name || '').trim();
    return (s ? s.charAt(0) : '?').toUpperCase();
  }
  function procAvatarHtml(name, isContainer) {
    if (isContainer) return '<span class="tavatar c-box"><svg class="ic" aria-hidden="true"><use href="#i-box"/></svg></span>';
    return '<span class="tavatar ' + procHueClass(name) + '">' + esc(procInitial(name)) + '</span>';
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
  function dminiHtml(iconId, cls, label, value, unit, sub, extraCls) {
    return '<div class="dmini-card ' + cls + (extraCls ? ' ' + extraCls : '') + '">' +
      '<div class="dm-top"><span class="dm-ic"><svg class="ic" aria-hidden="true"><use href="#' + iconId + '"/></svg></span><em>' + esc(label) + '</em></div>' +
      '<b>' + esc(value) + (unit ? '<small>' + esc(unit) + '</small>' : '') + '</b>' +
      (sub ? '<span class="dm-sub">' + esc(sub) + '</span>' : '') + '</div>';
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
    if (!hasCpu && !hasMem) { el.innerHTML = ''; return; }
    var now = data.now != null ? Number(data.now) : ((state.snapshot && state.snapshot.ts) || Math.floor(Date.now() / 1000));
    var pctFmt = function (v) { return fmtNum(v, 1) + '%'; };
    el.innerHTML = dsecHtml('历史记录', '近 1 小时') +
      dchartHtml('内存', 'c-mem', memVals, fmtBytes, 'auto', now) +
      dchartHtml('CPU', 'c-cpu', cpuVals, pctFmt, 'zero', now);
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
  function renderDrawerBody(data) {
    var kind = data.kind;
    clearDrawerBody();
    if (kind === 'container') {
      var it = data.item || {};
      var st = containerState(it.state);
      setDrawerHead('c-box', 'i-box', it.name || '容器', '容器 · ' + st);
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
        dminiHtml('i-rings', 'c-sys', '线程', it.threads != null ? String(it.threads) : '—') +
        dminiHtml('i-sliders', 'c-disk', '端口', portMini) +
        dminiHtml('i-net', 'c-net', '累计流量', netSum != null ? fmtBytes(netSum) : '—') +
        dminiHtml('i-pulse', 'c-temp', '创建于', createdTxt));
      renderDrawerCharts(data);
      setHTML('drawerMeta', dsecHtml('详细信息') + metaRows([
        ['类型', 'Docker 容器'],
        ['镜像', it.image || '—'],
        ['端口', portsText],
        ['状态', containerStatusLabel(it.status, it.state)],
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
      ]));
      return;
    }
    if (kind === 'process') {
      var p = data.process || {};
      var pState = procStateLabel(p.state || p.status);
      setDrawerHead(procHueClass(p.name), 'i-server', p.name || ('PID ' + (p.pid || '')), '进程 · ' + pState);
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
      setDrawerBlock('drawerMini',
        dminiHtml('i-rings', 'c-sys', '线程', p.threads != null ? String(p.threads) : '—') +
        dminiHtml('i-pin', 'c-temp', 'PID', p.pid != null ? String(p.pid) : '—') +
        dminiHtml('i-server', 'c-box', '父进程', p.ppid != null ? 'PID ' + p.ppid : '—') +
        dminiHtml('i-pulse', 'c-net', '运行时长', runTxt));
      renderDrawerCharts(data);
      setHTML('drawerMeta', dsecHtml('详细信息') + metaRows([
        ['类型', '进程'],
        ['状态', pState],
        ['父进程', p.ppid != null ? 'PID ' + p.ppid : '—'],
        ['用户 UID', p.uid != null ? String(p.uid) : '—'],
        ['启动时间', p.started_at ? fmtDateTime(p.started_at) : '—'],
        ['命令行', (p.cmdline || '—') + (p.cmdline_restricted ? '（启动参数仅管理员可见）' : '')],
        ['采样来源', '系统进程信息']
      ]));
      return;
    }
    if (kind === 'service') {
      var sv = data.service || {};
      setDrawerHead('c-sys', 'i-server', sv.name || '系统服务', '系统服务 · ' + (sv.state === 'active' ? '运行中' : (sv.state || '—')));
      var svActive = sv.state === 'active';
      setDrawerBlock('drawerHero',
        dheroHtml('状态', 'i-pulse', svActive ? 'c-sys' : 'c-gray', svActive ? '运行中' : (sv.state || '—'), '', null, '系统服务运行状态') +
        dheroHtml('单元', 'i-sliders', 'c-box', sv.unit || '—', '', null, 'systemd 单元'));
      setDrawerBlock('drawerMini',
        dminiHtml('i-rings', 'c-gray', '子状态', sv.sub || '—', '', '系统服务子状态') +
        dminiHtml('i-server', 'c-sys', '类型', '服务', '', '系统服务'));
      setHTML('drawerMeta', metaRows([
        ['名称', sv.name || '—'],
        ['单元', sv.unit || '—'],
        ['描述', sv.desc || '—'],
        ['状态', sv.state ? sv.state + (sv.sub ? ' / ' + sv.sub : '') : '—'],
        ['采样来源', '系统服务信息']
      ]));
      return;
    }
    if (kind === 'disk') {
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
      setDrawerHead('c-disk', 'i-disk', d.name || '磁盘', '硬盘 · ' + (d.model || '—') + (d.system ? ' · 系统盘' : ''));
      var cap = splitBytes(d.size_bytes);
      var smart = data.smart || null;
      var sg = data.smart_global || {};
      var smartOk = !!(smart && smart.ok);
      var isNvme = /nvme/i.test(String(d.name || '') + ' ' + String(d.type || ''));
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
      var smartWhy = (smart && smart.error) ? smart.error
        : (sg.disabled ? '已在设置中关闭'
          : (sg.pending ? '正在探测' : (sg.reason || '尚未读取')));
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
      var dst = diskState(d);
      var rdV = d.read_mbps != null ? fmtRateNum(d.read_mbps) : '—';
      var wrV = d.write_mbps != null ? fmtRateNum(d.write_mbps) : '—';
      var busyV = d.busy_pct != null ? fmtNum(d.busy_pct, 1) : '—';
      var discTier = diskTempTier(d);
      var discSub = d.temp_c == null ? '未读到温度'
        : (discTier ? (diskTempNote(d) + ' · 非 SMART') : '系统温度传感器');
      var discTh = diskTempThresholds(d);
      var discBarPct = (d.temp_c != null && discTh.crit > 0)
        ? clamp(Number(d.temp_c) / discTh.crit * 100, 0, 100) : null;
      var discStCls = dst.cls === 'bad' ? 'c-red'
        : (dst.cls === 'warn' ? 'c-temp' : (dst.cls === 'ok' ? 'c-net' : (dst.cls === 'info' ? 'c-sys' : 'c-gray')));
      var discStIcon = dst.cls === 'bad' ? 'i-alert' : 'i-shield';
      setDrawerBlock('drawerHero',
        dheroHtml('容量', 'i-disk', 'c-disk', cap.num, cap.unit, null,
          d.system ? '系统盘' : (d.type || '磁盘')) +
        dheroHtml('温度', 'i-temp', 'c-temp' + (discTier ? ' is-hot' : ''),
          d.temp_c != null ? fmtNum(d.temp_c, 1) : '—', d.temp_c != null ? '°C' : '',
          discBarPct, discSub));
      setDrawerBlock('drawerMini',
        dminiHtml('i-down', 'c-cpu', '读取', rdV, rdV !== '—' ? 'MB/s' : '', '当前速率') +
        dminiHtml('i-up', 'c-disk', '写入', wrV, wrV !== '—' ? 'MB/s' : '', '当前速率') +
        dminiHtml('i-sliders', 'c-sys', '繁忙度', busyV, d.busy_pct != null ? '%' : '', '读写请求时间占比', 'pro-only') +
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
      ].concat(smRows).concat([
        ['采样来源', '系统设备信息与硬盘健康工具']
      ])));
      if (!smartOk) {
        setDrawerActions('<button type="button" class="dbtn" data-perm-info="1">如何获取 SMART 数据</button>');
      }
      return;
    }
    if (kind === 'alert') {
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
        dheroHtml('阈值', 'i-sliders', 'c-sys', fmtRuleVal(ev.threshold, ev.unit), '', null, '规则阈值'));
      var lastMini = ongoing
        ? dminiHtml('i-shield', disp === 'handled' ? 'c-net' : (disp === 'watching' ? 'c-temp' : 'c-sys'), '处置', dispLabel, '',
          disp === 'pending' ? '还没人处理'
            : (disp === 'watching' ? '留在待办里'
              : (disp === 'handled' ? '不再打扰' : '条件已消失')))
        : dminiHtml('i-shield', 'c-gray', '结束', ev.ended_at ? timeAgo(ev.ended_at, aNow) : '—', '', '条件已消失');
      setDrawerBlock('drawerMini',
        dminiHtml('i-pulse', 'c-sys', '持续', fmtDurationShort(ev.duration_seconds), '', ongoing ? '仍在持续' : '') +
        lastMini +
        dminiHtml('i-alert', (sev === 'critical' || sev === 'severe') ? 'c-red' : 'c-temp', '严重程度', sevLabel(sev), '', '告警等级') +
        dminiHtml('i-gear', 'c-box', '规则', ruleNameById(ev.rule), '', '触发规则'));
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
      renderAlertDrawerContext(ev);
      var related = rulePage(ev.rule);
      var actions = '';
      if (ev.id != null && ongoing) {
        // 四态处置：标记已处理 / 持续关注 / 恢复提醒；稍后提醒不改变状态
        if (disp === 'handled') {
          actions += '<button type="button" class="dbtn" data-alert-state="cleared" data-alert-id="' + esc(ev.id) + '">恢复提醒</button>';
        } else if (disp === 'watching') {
          actions += '<button type="button" class="dbtn" data-alert-state="handled" data-alert-id="' + esc(ev.id) + '">标记已处理</button>';
          actions += '<button type="button" class="dbtn" data-alert-state="cleared" data-alert-id="' + esc(ev.id) + '">取消长期关注</button>';
        } else {
          actions += '<button type="button" class="dbtn" data-alert-state="handled" data-alert-id="' + esc(ev.id) + '">标记已处理</button>';
          actions += '<button type="button" class="dbtn" data-alert-state="watching" data-alert-id="' + esc(ev.id) + '">长期关注</button>';
        }
        actions += '<button type="button" class="dbtn" data-alert-snooze="30" data-alert-id="' + esc(ev.id) + '">稍后提醒 30 分钟</button>';
        if (isSnoozed(ev)) {
          actions += '<button type="button" class="dbtn" data-alert-state="cleared" data-alert-id="' + esc(ev.id) + '">取消稍后提醒</button>';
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
    if (kind === 'port') {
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
      setDrawerHead('c-net', 'i-net', '端口 ' + pt.port, pProto + ' · ' + pCat.label + ' · ' + pOwnerHead);
      var pAddrSum = pAddrs.length
        ? (pAddrs.length > 1 ? (pAddrs[0] + ' 等 ' + pAddrs.length + ' 个地址') : pAddrs[0])
        : '未读到地址';
      setDrawerBlock('drawerHero',
        dheroHtml('端口', 'i-net', 'c-net', pt.port != null ? String(pt.port) : '—', '', null, pProto + ' · ' + pCat.label) +
        dheroHtml('监听地址', 'i-pin', 'c-sys', pAddrs.length ? String(pAddrs.length) : '—', pAddrs.length ? '个' : '', null, pAddrSum));
      setDrawerBlock('drawerMini',
        dminiHtml('i-server', 'c-box', '归属', pOwnerHead, '', pOwnerSub) +
        dminiHtml('i-shield', 'c-sys', '系统账号', pt.user || (pt.uid != null ? 'UID ' + pt.uid : '—'), '',
          pt.uid != null ? ('UID ' + pt.uid) : '未读到账号') +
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
    if (kind === 'iface') {
      var ifc = data.iface || {};
      var connected = !!ifc.connected;
      var roleTxt = ifc.aggregate === false
        ? ('从属 · ' + (ifc.master || '聚合接口'))
        : ((ifc.slaves && ifc.slaves.length) ? ('聚合 · ' + ifc.slaves.length + ' 个成员') : '独立接口');
      setDrawerHead('c-net', 'i-net', ifc.name || '网卡', '网卡 · ' + (connected ? '已连接' : '未连接') + ' · ' + roleTxt);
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
      var errCls = (errSum != null && errSum > 0) ? 'c-red' : (errSum == null ? 'c-gray' : 'c-sys');
      var dropCls = (dropSum != null && dropSum > 0) ? 'c-red' : (dropSum == null ? 'c-gray' : 'c-sys');
      setDrawerBlock('drawerHero',
        dheroHtml('下载', 'i-down', 'c-net', rxV, rxV !== '—' ? 'MB/s' : '', rxPct, rxSub) +
        dheroHtml('上传', 'i-up', 'c-cpu', txV, txV !== '—' ? 'MB/s' : '', txPct, txSub));
      setDrawerBlock('drawerMini',
        dminiHtml('i-down', 'c-net', '自开机接收', ifc.rx_bytes != null ? fmtBytes(ifc.rx_bytes) : '—', '', '开机以来累计') +
        dminiHtml('i-up', 'c-cpu', '自开机发送', ifc.tx_bytes != null ? fmtBytes(ifc.tx_bytes) : '—', '', '开机以来累计') +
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
    if (kind === 'gpu' || kind === 'npu') {
      var isGpuDr = kind === 'gpu';
      var item = data.item || {};
      var acc = data.accel || {};
      var lbl = isGpuDr ? 'GPU' : 'NPU';
      var subBits = [lbl + ' 设备', '#' + (item.index != null ? item.index : '—')];
      if (item.pci) subBits.push(item.pci);
      setDrawerHead(isGpuDr ? 'c-gpu' : 'c-npu', isGpuDr ? 'i-gpu' : 'i-npu', item.model || lbl, subBits.join(' · '));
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
      var pwrCls = /活跃|自动/.test(pwrTxt) ? 'c-net' : (/休眠|低功耗/.test(pwrTxt) ? 'c-temp' : 'c-gray');
      var accelCls = isGpuDr ? 'c-gpu' : 'c-npu';
      setDrawerBlock('drawerHero',
        dheroHtml('利用率', isGpuDr ? 'i-gpu' : 'i-npu', accelCls, busy != null ? fmtNum(busy, 1) : '—', busy != null ? '%' : '',
          busy != null ? Number(busy) : null, metricTxt) +
        dheroHtml(isGpuDr ? '显存' : '内存', 'i-mem', 'c-mem', ramHero.num, ramHero.unit, ramPct, ramSub));
      setDrawerBlock('drawerMini',
        dminiHtml('i-temp', 'c-temp', '温度', item.temp_c != null ? fmtNum(item.temp_c, 1) : '—', item.temp_c != null ? '°C' : '',
          item.temp_c != null
            ? (coreTempOver(item.temp_c) ? ('超过阈值 ' + fmtNum(tempLimits().cpu.warn, 0) + '°C') : '来自温度传感器')
            : '未读到温度',
          coreTempOver(item.temp_c) ? 'is-hot' : '') +
        dminiHtml('i-cpu', 'c-cpu', '频率', freqTxt, freqTxt !== '—' ? 'MHz' : '', freqSub) +
        dminiHtml('i-box', 'c-sys', '设备数', String(acc.count != null ? acc.count : '—'), '', lbl) +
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
  function syncMainWidth() {
    var el = byId('appScroll');
    if (!el) return;
    var w = el.clientWidth;
    document.body.classList.toggle('main-narrow', w <= MAIN_NARROW);
    document.body.classList.toggle('main-tight', w <= MAIN_TIGHT);
    // 顶栏布局变了，导航按钮的位置与宽度随之改变：指示块按新几何重算
    refreshAllLenses();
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
    if (kind === 'alert') {
      if (state.notifOpen) closeNotifPanel();
      if (state.unreadCount > 0) markNotificationsRead([/^\d+$/.test(String(id)) ? Number(id) : id]);
    }
    if (!wasOpen) rememberFocus('drawer');
    var token = ++drawerToken;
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
    var rangeEl = byId('rangeSeg');
    if (!rangeEl) return;
    var hide = (id === 'alerts' || id === 'overview');
    if (id === 'gpu' || id === 'npu') {
      var acc = state.snapshot && state.snapshot[id];
      hide = !(acc && acc.available);
    }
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
    $$('.mtab').forEach(function (t) {
      t.classList.toggle('on', t.dataset.page === id);
      if (t.dataset.page === id) t.setAttribute('aria-current', 'page');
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
    requestAnimationFrame(function () {
      allLenses.forEach(function (l) { if (l && l !== navLens) l.refresh(); });
    });
    if (!opts.silent) setPageUrl(id, !!opts.replace);
    if (id === 'alerts') {
      maybeLoadAlerts(false);
      maybeLoadHeatmap(false);
    }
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
    if (snap.containers && snap.containers.available) {
      (snap.containers.items || []).filter(function (c) { return c.state === 'running'; }).slice(0, 8).forEach(function (c) {
        ents.push({ icon: 'i-box', label: c.name, desc: '容器 · ' + fmtPct1(c.cpu_pct) + ' CPU', entity: ent('container', c.id), goFirst: 'containers' });
      });
    }
    if (snap.services && snap.services.available) {
      (snap.services.items || []).slice(0, 5).forEach(function (s) {
        ents.push({ icon: 'i-server', label: s.name, desc: '系统服务', entity: ent('service', s.name), goFirst: 'containers' });
      });
    }
    if (ents.length) groups.push({ group: '容器与服务', items: ents });
    var dstorage = snap.storage || {};
    if ((dstorage.disks || []).length) {
      var diskEnts = dstorage.disks.slice(0, 8).map(function (d) {
        var bits = ['硬盘', fmtBytes(d.size_bytes), d.type || '磁盘'];
        if (d.temp_c != null) bits.push(fmtTemp(d.temp_c));
        return {
          icon: 'i-disk', label: d.name,
          desc: bits.join(' · '),
          entity: ent('disk', d.name), goFirst: 'storage'
        };
      });
      groups.push({ group: '磁盘', items: diskEnts });
    }
    var unread = state.unreadCount || 0;
    groups.push({
      group: '操作',
      items: [
        { icon: 'i-gear', label: '设置', desc: '通用 · 规则 · 采集', act: 'settings' },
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
      pGroups.push({ el: head, count: 0 });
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
    });
  }

  function runPaletteItem(it) {
    if (it.go) {
      showPage(it.go);
    } else if (it.entity) {
      if (it.goFirst) showPage(it.goFirst);
      openEntity(it.entity);
    } else if (it.act === 'settings') {
      openSettings('general');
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
      var show = !q || p.search.indexOf(q) !== -1;
      p.btn.hidden = !show;
      if (show) {
        visible++;
        groupCounts[p.groupEl.textContent] = (groupCounts[p.groupEl.textContent] || 0) + 1;
      }
    });
    pGroups.forEach(function (g) {
      g.el.hidden = !(groupCounts[g.el.textContent] > 0);
    });
    var empty = $('.pempty', list);
    if (!visible) {
      if (!empty) {
        empty = document.createElement('div');
        empty.className = 'pempty';
        empty.textContent = '没有匹配的结果';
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

  function setSettingsPane(name) {
    state.settingsPane = name;
    $$('.snav').forEach(function (b) { b.classList.toggle('on', b.dataset.spane === name); });
    $$('.spane').forEach(function (p) { p.hidden = p.dataset.sbody !== name; });
    var titles = { general: '通用', rules: '告警规则', collect: '采集', caps: '传感支持', data: '数据', about: '关于' };
    var titleEl = byId('settingsTitle');
    if (titleEl) titleEl.textContent = titles[name] || '设置';
    var head = byId('settingsHead');
    if (head) head.classList.remove('is-scrolled');
    var main = $('.settings-main');
    if (main) main.scrollTop = 0;
    if (name === 'rules') {
      if (!state.rulesDirty) renderRuleEditor(true);
      loadRulesMeta();
    } else if (name === 'data') {
      loadDataStats();
    }
  }
  function openSettings(pane, focusRule) {
    if (!settingsEl) return;
    if (state.notifOpen) closeNotifPanel();
    if (paletteOpen) closePalette();
    if (!settingsOpen) rememberFocus('settings');
    state.settingsFocusRule = focusRule || null;
    setSettingsPane(pane || 'general');
    settingsOpen = true;
    settingsEl.hidden = false;
    loadSettingsMeta();
    requestAnimationFrame(function () {
      settingsEl.classList.add('on');
      focusInto(settingsEl);
      if (focusRule) maybeFocusRuleCard();
    });
  }
  function closeSettings(force) {
    if (!settingsOpen || !settingsEl) return;
    if (force !== true && state.rulesDirty) {
      openDialog({
        title: '有未保存的规则修改',
        html: '<p>关闭设置会丢弃尚未保存的告警规则修改。</p>' +
          '<p>可先回到「告警规则」点「保存规则」，或放弃本次修改。</p>',
        confirmLabel: '放弃修改',
        cancelLabel: '继续编辑',
        danger: true,
        onConfirm: function () { closeSettings(true); }
      });
      return;
    }
    settingsOpen = false;
    if (state.rulesDirty) {
      state.rulesDirty = false;
      var dot = $('.snav[data-spane="rules"] .snav-dirty');
      if (dot) dot.hidden = true;
      setRulesState('', false);
    }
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
    navLens = initLens(byId('mainNav'), function (btn) { showPage(btn.dataset.page); });
    rangeLens = initLens(byId('rangeSeg'), function (btn) { selectRange(btn.dataset.range); });
    trendTabsLens = initLens(byId('trendTabs'), function (btn) { applyOvTrend(btn.dataset.ovtrend); });
    trendRangeLens = initLens(byId('ovRangeSeg'), function (btn) { selectRange(btn.dataset.range); });
    alertRangeLens = initLens(byId('alertRangeSeg'), function (btn) { setAlertRange(Number(btn.dataset.arange)); });
    // 类别筛选与时间范围共用同一套分段胶囊（同一指示块与同一时长）
    alertCatLens = initLens(byId('alertFilterCats'), function (btn) { setAlertFilter({ cat: btn.dataset.afCat || '' }); });
    boxLens = initLens(byId('boxTabs'), function (btn) { switchBoxTab(btn.dataset.box); });
    var storageModeSeg = byId('storageModeSeg');
    if (storageModeSeg) {
      var sml = initLens(storageModeSeg, function (btn) { setStorageMode(btn.dataset.smode); });
      if (sml) storageModeLenses.storageModeSeg = sml;
    }
    var settingsModeSeg = byId('setStorageMode');
    if (settingsModeSeg) {
      var sml2 = initLens(settingsModeSeg, function (btn) { setStorageMode(btn.dataset.smode); });
      if (sml2) storageModeLenses.setStorageMode = sml2;
    }
    allLenses = [navLens, rangeLens, trendTabsLens, trendRangeLens, alertRangeLens, alertCatLens, boxLens, storageModeLenses.storageModeSeg, storageModeLenses.setStorageMode].filter(Boolean);
    syncRangeControls(false);
    if (alertRangeLens) {
      var arActive = $('.seg.on', byId('alertRangeSeg'));
      if (arActive) alertRangeLens.set(arActive, false);
    }
    window.addEventListener('resize', function () {
      syncDrawerModal();
      allLenses.forEach(function (l) { if (l) l.refresh(); });
    });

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

    // 数值范围提示
    var rangeHint = $('#stackbar');    if (rangeHint) {
      var segs = $$('.segbar', rangeHint);
      segs.forEach(function (s) {
        s.addEventListener('pointerenter', function () { stackHover(s.dataset.key); });
        s.addEventListener('pointerleave', function () { stackHover(null); });
      });
      $$('#stackLegend .lg').forEach(function (l) {
        l.addEventListener('pointerenter', function () { stackHover(l.dataset.key); });
        l.addEventListener('pointerleave', function () { stackHover(null); });
      });
    }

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

    // 热力图悬停提示
    heatTipEl = byId('heatTip');
    var heatGrid = byId('heatGrid');
    var heatScroll = byId('heatScroll');
    if (heatGrid) {
      var heatCellOf = function (target) {
        return target && target.closest ? target.closest('.gh-cell[data-date]') : null;
      };
      var heatCells = function () {
        var list = Array.prototype.slice.call(heatGrid.querySelectorAll('.gh-cell[data-date]'));
        // DOM 按行语义排列，方向键逻辑仍按日期顺序索引
        list.sort(function (a, b) { return Number(a.dataset.idx) - Number(b.dataset.idx); });
        return list;
      };
      var moveHeatFocus = function (cells, idx) {
        if (idx < 0 || idx >= cells.length) return;
        cells.forEach(function (c, i) { c.tabIndex = i === idx ? 0 : -1; });
        cells[idx].focus();
      };
      // 焦点环是否仍有理由停留：固定提示 / 指针在网格内 / 键盘焦点可见
      var heatRingHeld = function () {
        if (heatPinned) return true;
        if (heatFx && heatFx.pointerIn) return true;
        var ae = document.activeElement;
        if (ae && heatGrid.contains(ae)) {
          try { return ae.matches(':focus-visible'); } catch (err) { return true; }
        }
        return false;
      };
      var heatFxRelease = function () {
        if (heatRingHeld()) return;
        heatFxHide();
      };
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
    if (heatScroll) heatScroll.addEventListener('scroll', function () {
      if (heatPinned && heatPinned.isConnected) {
        showHeatTip(heatPinned, null);
        return;
      }
      heatPinned = null;
      heatFxSetLocked(false);
      hideHeatTip(true);
    });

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
    // 页面滚动时浮层跟随触发器
    window.addEventListener('scroll', function () {
      if (pickPop) positionPickPop(pickTrigger, pickPop);
    }, true);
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

    // 品牌回到概览
    var brand = byId('brandHome');
    if (brand) brand.addEventListener('click', function (e) { e.preventDefault(); showPage('overview'); });

    // 页面 / 实体 / 设置入口（动态内容用事件委托）
    document.addEventListener('click', function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      var infoEl = t.closest(POP_SELECTOR);
      if (infoEl) {
        e.preventDefault();
        if (popPinned && popTrigger === infoEl) closePop(true);
        else openPopFor(infoEl, true);
        return;
      }
      if (popEl && popEl.classList.contains('on')) closePop(true);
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
      var alertStateEl = t.closest('[data-alert-state]');
      if (alertStateEl) {
        e.preventDefault();
        setAlertState(Number(alertStateEl.dataset.alertId), alertStateEl.dataset.alertState);
        return;
      }
      var alertSnoozeEl = t.closest('[data-alert-snooze]');
      if (alertSnoozeEl) {
        e.preventDefault();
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
      var ruleSwitch = t.closest('[data-rule-enabled]');
      if (ruleSwitch) {
        e.preventDefault();
        if (ruleSwitch.disabled || state.admin === false) {
          showFlash('需要管理员权限才能修改规则');
          return;
        }
        var on = !ruleSwitch.classList.contains('on');
        ruleSwitch.classList.toggle('on', on);
        ruleSwitch.setAttribute('aria-checked', on ? 'true' : 'false');
        var rcard = ruleSwitch.closest('.rulecard');
        if (rcard) rcard.classList.toggle('is-off', !on);
        var rrule = rcard ? ruleById(rcard.dataset.rule) : null;
        if (rrule) refreshRuleCard(rrule, rcard);
        updateRulesStatus();
        return;
      }
      var dataRetry = t.closest('[data-data-retry]');
      if (dataRetry) {
        e.preventDefault();
        loadDataStats(true);
        return;
      }
      var clearBtn = t.closest('[data-clear]');
      if (clearBtn) {
        e.preventDefault();
        if (clearBtn.disabled) return;
        openClearConfirm(clearBtn.dataset.clear);
        return;
      }
      var permBtn = t.closest('[data-perm-info]');
      if (permBtn) {
        e.preventDefault();
        openPermInfo();
        return;
      }
      var apBtn = t.closest('[data-alert-page]');
      if (apBtn) {
        e.preventDefault();
        if (apBtn.disabled) return;
        var wantPage = Number(apBtn.dataset.alertPage);
        if (wantPage && wantPage !== state.alertPage) loadAlerts({ page: wantPage, limit: state.alertPageSize });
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
      var entEl = t.closest('[data-entity]');
      if (entEl) {
        var v = entEl.dataset.entity;
        if (v) { e.preventDefault(); openEntity(v); return; }
      }
      var portToggleEl = t.closest('[data-port-toggle]');
      if (portToggleEl) {
        e.preventDefault();
        portChipsExpanded = !portChipsExpanded;
        if (state.snapshot && !state.snapshot.loading) renderContainers(snapCtx(state.snapshot));
        var nextPortToggle = document.querySelector('#portsFoot [data-port-toggle]');
        if (nextPortToggle && nextPortToggle.focus) {
          try { nextPortToggle.focus({ preventScroll: true }); } catch (e3) { try { nextPortToggle.focus(); } catch (e4) {} }
        }
        return;
      }
      var tabEl = t.closest('[data-open-tab]');
      if (tabEl) {
        e.preventDefault();
        switchBoxTab(tabEl.dataset.openTab);
        // 跳到整张明细卡（含表头与页签），而不是只把页签行贴到视口底边
        var tableCard = byId('boxTableCard');
        if (tableCard && tableCard.scrollIntoView) {
          try { tableCard.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
          catch (e5) { tableCard.scrollIntoView(); }
        }
        // 键盘触发时把焦点带到目标页签；鼠标点击不抢焦点、不显示焦点环
        var activeSeg = document.querySelector('#boxTabs .seg.on');
        if (e.detail === 0 && activeSeg && activeSeg.focus) {
          try { activeSeg.focus({ preventScroll: true }); } catch (e6) { try { activeSeg.focus(); } catch (e7) {} }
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
        showPage(goEl.dataset.go);
        return;
      }
      var setEl = t.closest('[data-open-settings]');
      if (setEl) {
        e.preventDefault(); e.stopPropagation();
        openSettings(setEl.dataset.openSettings, setEl.dataset.ruleFocus || null);
        return;
      }
    });
    document.addEventListener('change', function (e) {
      var sel = e.target && e.target.id === 'alertPageSize' ? e.target : null;
      if (!sel) return;
      var size = alertPageSizeValue(sel.value);
      if (size === state.alertPageSize) return;
      setAlertPageSize(size);
      state.alertPage = 1;
      loadAlerts({ page: 1, limit: size });
    });
    document.addEventListener('keydown', function (e) {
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
      if (t.dataset.entity && t.tagName !== 'BUTTON' && t.getAttribute('role') === 'button') {
        e.preventDefault();
        openEntity(t.dataset.entity);
        return;
      }
      if (t.dataset.alertEv && t.tagName !== 'BUTTON' && t.getAttribute('role') === 'button') {
        e.preventDefault();
        var hdEvId = t.dataset.alertEv;
        if (state.dialogOpen) closeDialog();
        if (hdEvId) openEntity(ent('alert', hdEvId));
      }
    });
    $$('[data-go]').forEach(function (el) {
      if (el.tagName === 'BUTTON') return;
      el.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); showPage(el.dataset.go); }
      });
    });

    // 移动底栏
    $$('.mtab').forEach(function (tab) {
      tab.addEventListener('click', function () {
        if (tab.dataset.goto === 'palette') { buildPalette(); openPalette(); return; }
        if (tab.dataset.page) showPage(tab.dataset.page);
      });
    });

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

    // 抽屉
    drawerEl = byId('drawer');
    var drawerClose = byId('drawerClose');
    if (drawerClose) drawerClose.addEventListener('click', closeDrawer);
    if (drawerEl) drawerEl.addEventListener('transitionend', function (e) {
      if (e.target === drawerEl && e.propertyName === 'width') refreshLayoutAfterPush();
    });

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

    var refreshBtn = byId('setRefresh');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', function () {
        var cur = currentSettings().refresh_interval || 2;
        var idx = REFRESH_CHOICES.indexOf(cur);
        var next = REFRESH_CHOICES[(idx + 1) % REFRESH_CHOICES.length];
        putSettings({ refresh_interval: next }).then(function () {
          showFlash('刷新频率已设为每 ' + next + ' 秒');
          nudgeSnapshot();
        }).catch(function (err) {
          showFlash((err && err.message) || '保存失败');
        });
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
          showFlash((nextOn ? '已开启：' : '已关闭：') + (COLLECT_LABELS[key] || key));
          nudgeSnapshot();
        }).catch(function (err) {
          sw.classList.toggle('on', !nextOn);
          sw.setAttribute('aria-checked', !nextOn ? 'true' : 'false');
          showFlash((err && err.message) || '保存失败');
        });
      });
    });

    // 设置：关闭按钮、头部滚动分隔线、规则编辑与重置、使用引导重开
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
      if (state.rulesDirty) {
        showFlash('请先保存或放弃告警规则修改，再开始引导');
        setSettingsPane('rules');
        return;
      }
      closeSettings(true);
      setTimeout(function () { openTour(0); }, 200);
    });
    var rulesSave = byId('rulesSave');
    if (rulesSave) rulesSave.addEventListener('click', saveRules);
    var rulesReset = byId('rulesReset');
    if (rulesReset) rulesReset.addEventListener('click', resetRules);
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
        if (rule) refreshRuleCard(rule, card);
        updateRulesStatus();
      });
    }

    // 紧急告警弹框
    alertModalEl = byId('alertModal');
    var alertScrim = byId('alertModalScrim');
    var alertClose = byId('alertModalClose');
    var alertDismiss = byId('alertModalDismiss');
    var alertSnooze = byId('alertModalSnooze');
    var alertGo = byId('alertModalGo');
    // 关闭（× / 遮罩 / Esc）等价于「稍后提醒 30 分钟」：不改处置状态，只推迟下一次打断
    function snoozeFromModal(minutes) {
      var ev = state.alertModalEvent;
      closeAlertModal();
      if (ev && ev.id != null) setAlertState(ev.id, 'snoozed', { minutes: minutes || 30 });
    }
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

    // 通用确认弹框
    dialogEl = byId('dialog');
    var dialogScrim = byId('dialogScrim');
    var dialogClose = byId('dialogClose');
    if (dialogScrim) dialogScrim.addEventListener('click', closeDialog);
    if (dialogClose) dialogClose.addEventListener('click', closeDialog);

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

    // 多标签页显示偏好同步
    window.addEventListener('storage', function (e) {
      if (!e || !e.key) return;
      if (e.key === 'maibo-theme') {
        if (e.newValue === 'dark' || e.newValue === 'light') setTheme(e.newValue, false);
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
