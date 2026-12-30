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
      title: '页面导航：切换分区',
      text: '顶栏（窄屏在底部）按「概览 → CPU / 内存 / 存储 / 网络 / GPU / NPU → 传感 → 容器与服务 → 告警」划分；右上角搜索可直达页面、磁盘、容器或操作。',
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
      title: '指标卡：当前值、分项与趋势',
      text: '每张卡片都按「当前值 → 分项 → 趋势」排列：大数字是最新读数，下方是用户 / 系统、应用 / 缓存等拆分，最后是走势小图。',
      list: [
        '点击右上角箭头进入该分区的完整页面。',
        '点击卡片或任意表格行，右侧会滑出详情面板，两侧可分别滚动。'
      ]
    },
    {
      page: 'overview',
      targets: ['#ovStatBtn'],
      title: '系统结论与体检',
      text: '首页优先查看图表；标题旁的状态按钮对应当前「系统结论」：有需要处理或需留意的事项会直接写明，点击可查看结论、依据、待处理事项、需留意、最近变化与一键体检。',
      list: [
        '状态点绿 / 橙 / 红分别对应正常 / 留意 / 需要处理；一切正常时显示「一切正常」，有盲区时显示「暂无异常」。',
        '右上角铃铛是通知中心（告警消息与未读状态）；结论按钮看当前状态、待办与体检，两者分工不同。',
        '告警页列出正在持续与近 24 小时内发生的事件（含已恢复）；年度告警日历按自然年显示，每格一天，悬停可看日期与条数。'
      ]
    },
    {
      page: 'sensors',
      targets: ['#sensMain .sens-top', '#sensMain'],
      title: '传感：当前最高温',
      text: '大数字是当前最高的温度传感器；下方分类卡汇总 CPU、GPU、主板等各类最高温，点击可显示或隐藏对应曲线。',
      list: [
        '「核心温度走势」可悬停或点击查看各时刻读数。',
        '「显示曲线」下的胶囊点击可单独开关对应曲线；关闭时为空心圆点，数值变淡。'
      ]
    },
    {
      page: 'sensors',
      targets: ['#diskTempGrid .drv-row', '#diskTempCard', '#sensMain'],
      title: '硬盘温度：逐盘查看',
      text: '左侧为磁盘名称、类型与所属存储空间；中间为该盘温度走势与留意阈值虚线；右侧为当前温度、均值 / 峰值与留意阈值。',
      list: [
        '线条和读数变红表示超过留意或告警阈值；可在右上角「预警设置」中调整阈值。',
        '点击任意一行可打开该磁盘详情抽屉。'
      ]
    },
    {
      page: 'overview',
      targets: ['#openSettings'],
      title: '开始使用',
      text: '可在设置中调整刷新频率、采集开关、告警规则与数据清理；如需重新查看本引导，请到 设置 → 通用 → 使用引导 点击「开始引导」。',
      list: [
        '按 ⌘K（Windows 为 Ctrl K）打开搜索，快速跳转页面、容器、磁盘或操作。',
        '权限边界：不需要账号、不申请 root；硬盘 SMART 的 ATA 透传与 NVMe 管理命令需要系统级权限，普通应用账号无法读取，因此无法读取时显示「— · 需要系统权限」；风扇转速由飞牛系统内部管理，因此通常显示「—」。'
      ]
    }
  ];

  // 参数说明字典：标题 + 定义（what）+「为什么重要」（why）+「怎么看」（how）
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
      how: '悬停或点击柱体查看核号、使用率、频率与调频策略；占用最高的核心高亮。同一物理核的两个线程在悬停时会一并标出。存在性能核 / 能效核差异时，柱体用两种颜色区分并在上方给出图例。'
    },
    cpu_governor: {
      title: '调频策略',
      what: 'Linux 内核为 CPU 频率调节选择的策略，按每个逻辑核读取，约 60 秒更新一次。',
      why: '策略决定频率如何随负载变化；多数设备所有核心使用同一策略。',
      how: '各核一致时只显示一次；不一致时按核号分组列出。节能（powersave）在 AMD 平台通常仍随负载动态调频，不代表锁在最低频率。点击单个柱体可查看该核详情。'
    },
    mem_psi: {
      title: '内存压力',
      what: '最近 10 秒里，任务因内存不足而等待的时间占比。',
      why: '比仅看「可用内存」更早发现卡顿风险；缓存占用多不等于内存紧张。',
      how: '有系统数据时：低于 10 为正常，10 到 30 之间略紧，30 及以上紧张。系统没有这项数据时，会按可用内存估算并在卡片上标注。'
    },
    gpu_util: {
      title: 'GPU 利用率',
      what: 'GPU 在采样周期内的忙碌占比，由驱动上报；部分平台按空闲驻留或频率变化估算。',
      why: '判断 GPU 是否成为瓶颈，以及空闲时的电源状态。',
      how: '读数下方会标出读数来源，例如「驱动直报」「空闲驻留差分估算」。估算值仅作参考；无法读取时显示「—」。'
    },
    npu_util: {
      title: 'NPU 利用率',
      what: 'NPU 在采样周期内的忙碌占比，由驱动上报或按累计忙碌时间换算。',
      why: '判断 NPU 是否在工作，以及模型推理负载是否集中。',
      how: '读数下方会标出「驱动直报」或「累计忙碌时间差分」；无法读取时显示「—」。'
    },
    net_totals: {
      title: '流量统计范围',
      what: '「今日」从本地时间零点算起；「过去 7 / 30 天」按小时数据汇总；「自开机以来」是本次开机后的累计。',
      why: '分清时间范围，避免把开机以来的总量当成今日流量。',
      how: 'Maibo 需持续运行才能累积完整的日、周、月数据，刚启动时显示「历史积累中」属正常。多网卡时，总数仅统计主接口或独立网卡，bond 成员口不重复计入，每张网卡另外显示自身速率与累计。'
    },
    trend: {
      title: '容量趋势',
      what: '根据近 48 小时的已用容量变化，估算每天的增量，并推算多久写满。',
      why: '提前安排清理或扩容，避免写满影响服务与 RAID 重建。',
      how: '至少累积约 10 分钟数据才开始估算；增量为负表示正在释放空间；估算仅作趋势参考。'
    },
    pool: {
      title: '存储空间与阵列',
      what: '每张卡片对应一个存储空间或系统盘，从上到下依次是容量占用、状态、所在磁盘与重建进度。',
      why: '阵列级别不等于容错能力：仅 1 块硬盘的存储空间没有镜像保护，阵列降级后再损坏一块硬盘，整个存储空间可能丢失。',
      how: '先查看卡片标题旁的状态与「剩余容错」，再查看进度与所在磁盘的温度和状态；点击磁盘可查看详情。容量达到 85% 需留意，达到 95% 会告警（默认阈值，可在设置中调整）。概览的存储容量与存储页容量卡口径一致，均按数据存储空间合计、不含系统盘；系统盘在存储页单独列出。'
    },
    storage_mode: {
      title: '存储显示模式',
      what: '「专业」显示容量趋势、阵列重建明细、每块磁盘的读写与繁忙度、SMART 与容器应用读写；「简约」只保留容量、温度、状态与风险。',
      why: '日常巡检使用简约即可；排查故障或评估磁盘健康时切换到专业。',
      how: '切换只影响当前浏览器里的存储页与磁盘详情显示，不改变采集与告警；设置里的「存储页显示」与这里同步。'
    },
    raid_ft: {
      title: '级别与实际容错',
      what: 'RAID 级别只是布局名称；实际容错是当前还能承受的整盘故障数量。只有 1 块硬盘的存储空间按「单盘」呈现，不显示级别。',
      why: '单盘存储空间或已降级的阵列容错为 0，再损坏一块硬盘可能导致整个存储空间丢失。',
      how: '需结合级别与「可容忍 N 块盘故障」判断；剩余容错为 0 时应先备份。界面中的「阵列槽位」仅指阵列内部的成员编号，硬盘背板的物理槽位请在飞牛存储管理中查看。'
    },
    throughput: {
      title: '读写速度',
      what: '上方「磁盘读写」卡片是全部磁盘在采样周期内读写速度的总和；下方物理磁盘表列出每块盘当前的读取、写入与繁忙度。',
      why: '判断存储当前是否繁忙、是否存在异常的大量读写。',
      how: '查看当前值、峰值与趋势；单盘长期满载或队列变长时，结合物理磁盘表的繁忙度与应用读写排查。'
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
      what: '来自系统温度传感器的硬盘温度，不是 SMART 温度。',
      why: '高温会加速老化，机械硬盘、SATA 固态与 NVMe 的安全范围不同。',
      how: '默认机械硬盘 ≥ 45°C、NVMe 固态 ≥ 70°C、SATA 固态 ≥ 60°C 标为「留意」；机械硬盘 ≥ 55°C、NVMe ≥ 80°C、SATA 固态 ≥ 70°C 触发告警；超温读数会在概览、存储、传感与详情中同步标红（可在设置 → 告警规则中调整）。'
    },
    smart_health: {
      title: 'SMART 健康',
      what: '硬盘通过 SMART 自检报告的整体健康状态。',
      why: '显示「异常」说明硬盘已经报告严重故障，需要立刻备份并准备更换。',
      how: '显示「良好」表示通过；显示「异常」需立即检查；无法读取时显示「—」及原因，通常为缺少系统权限。'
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
      what: 'NVMe 硬盘的风险标记，非 0 表示同时存在多项风险。',
      why: '可能包含温度、可靠性、写保护模式或备用电源等严重告警。',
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
      why: '用于判断写放大和磨损速度，结合寿命还能估算可用时间。',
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
      what: '系统风扇传感器的转速，单位是 RPM（转/分钟）。',
      why: '判断散热是否正常、风扇是否停转；温度偏高时可结合转速检查风道。',
      how: '飞牛 fnOS 把风扇转速放在平台内部管理，系统接口不提供读数，所以通常显示「—」。Maibo 不读取平台内部接口；如果系统提供了读数，会显示 RPM。'
    },
    mem_types: {
      title: '内存构成',
      what: '把系统内存归为应用、缓存、共享、内核 Slab 和空闲五类，五项合计等于总内存。',
      why: '各类别可回收性不同：缓存在内存紧张时可释放，共享内存与内核 Slab 不可随意回收。',
      how: '悬停或点击构成条与图例可查看每一类说明。应用 = 已用 − 共享 − 不可回收 Slab；缓存 = 系统缓存 + 可回收 Slab，且不超过可用内存；空闲 = 可用内存 − 可回收缓存。'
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
      how: '缓存占用高但可用内存充足属正常；是否真正紧张需结合内存压力判断。'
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
  var rulesSaveQueued = false;
  var VIEW_KEY = 'maibo-ov-viewed';
  var firstRunEl = null;
  var moreEl = null;
  var shareEl = null;
  var shareLens = null;
  var healthEl = null;
  var conclEl = null;
  var baselineLens = null;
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
    'data-notify-log-channel', 'data-notify-log-result', 'data-notify-log-page', 'data-notify-log-event'];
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
      else if (kind === 'process') items = (snap.processes && snap.processes.items) || [];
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

