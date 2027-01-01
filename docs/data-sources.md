# 数据源与能力矩阵

说明每个展示字段从哪里来、需要什么权限、当前状态如何，以及告警规则与平台限制。实现与「设置 → 传感支持」面板以此为准。

## 状态定义

| 状态 | 含义 |
| --- | --- |
| 可用 | 只依赖 `/proc`、`/sys`、`statfs` 等系统接口，普通应用账号可读 |
| 需要权限 | 工具或接口存在，但 `run-as=package` 当前无权读取；字段显示「— · 需要系统权限」；仅 GitHub 手动安装的特权版（`com.silasspace.maibo.priv`）经只读助手读取 |
| 未读到 | 接口已读取，但本机没有暴露该字段（如 hwmon 无风扇输入） |
| 暂不支持 | 有硬件但暂无可靠读法，字段显示「—」加原因说明 |
| 未检测到 | 无此硬件；普通页 / 卡不出现，GPU / NPU 页例外（页签与页面常驻并提示不支持） |
| 不做 | 只读边界或产品范围不提供 |

降级原则：没有硬件的整页 / 整卡不出现（GPU / NPU 页例外）；有硬件但读不到时字段显示「—」，不显示 0。真机验证通过后才把对应路径标为「可用」。

**验证范围**：在飞牛 FN EVO4-X（fnOS 1.2.1202，内核 6.18.18，Ryzen 7 255 + Radeon 780M，16 GB 内存，3 块盘，3 张独立网卡、其中 1 张已连接，无 NPU）上验证了基础监控、存储、网络、AMD GPU、容器与服务、端口归属（部分）与本地历史。未列出的硬件路径（bond / bridge、已连接的 Wi-Fi、NPU、Intel / NVIDIA GPU、UPS、Btrfs scrub、同步进行中的 RAID）仍待验证，见 [`roadmap.md`](roadmap.md)。

## 缺测与新鲜度

数据「没有」和「读不到」必须区分：

| 情形 | 数据层表现 | 界面表现 |
| --- | --- | --- |
| 某个采样点无值 | 序列中该点为 `null`（缺测） | 曲线在缺测处**断线**，不连线、不插值；提示框跳过该采样点并吸附到最近的有值点 |
| 某字段整个接口未暴露 | 快照中无该字段 | 字段显示「—」与原因（需要系统权限 / 未读到 / 本机无此硬件），不显示 0 |
| 与后端连接中断 / 快照过期 | 轮询失败，或快照时间戳超过 `max(20 秒, 3 × 刷新间隔)` 未更新 | 顶栏出现过期提示条（`#staleBar`），页面打上 `body.is-stale`，大号读数降到 60% 透明度；恢复后自动刷新并强制重拉历史 |
| 列表 / 历史请求失败 | 接口返回错误或超时 | 告警记录、年度告警日历、通知、历史趋势显示显式错误态与「重试」；已有旧数据时保留旧数据并提示「更新失败」 |
| 历史点还不够 | 聚合表行数不足 | 显示「历史积累中」，不显示「—」冒充结论 |

原则：缺测断线、不插值、不用旧值假装实时。

## 基础项（始终读取）

| 字段 | 来源 | 状态与说明 |
| --- | --- | --- |
| 主机名 | `/proc/sys/kernel/hostname` | 可用 |
| 内核版本 | `/proc/version` | 可用 |
| 系统版本（底层） | `/etc/os-release` 的 `PRETTY_NAME` | 可用 |
| fnOS 系统版本号 | 优先 `TRIM_SYS_VERSION`；兜底官方 API `trim.system.getPlatformConfig`（Unix Socket `/var/run/trim_open_gateway_apiscope.socket`，`POST /api/v1/trimapp`，`Authorization: Bearer $TRIM_API_TOKEN`，`config/resource` 声明 `api-scope`）；仍读不到回退 `/etc/os-release` | 可用；token 每次从环境变量读取、不落盘、不暴露前端；仅读取 `systemVersion` |
| 运行时间 / 负载 | `/proc/uptime`、`/proc/loadavg` | 可用 |
| CPU 型号 / 核心 / 线程 | `/proc/cpuinfo`、`/sys/devices/system/cpu/` | 可用 |
| 每核频率 / 调频策略 / 拓扑 | `/sys/devices/system/cpu/cpuN/cpufreq/scaling_cur_freq`（MHz，无法读取时回退 `/proc/cpuinfo` 的 `cpu MHz`）、`scaling_governor`（60 秒缓存）、`topology/thread_siblings_list` / `core_id` / `physical_package_id`（缺失时由 `/proc/cpuinfo` 的 physical id / core id 配对兜底）与 `cpu_capacity`（仅用于判断异构核心） | 可用性取决于内核；无法读取时字段为 `null` 或空列表，界面降级不标注，不报错。`cpu.cores[]` 含 `{id, pct, freq_mhz, governor, physical_core, siblings, core_type}`：`physical_core` 为按物理核顺序编号的分组，`siblings` 为同物理核线程号（含自身），`core_type` 仅在 `cpu_capacity` 可读且各物理核存在差异时为 `performance` / `efficiency`，否则为 `null`；`cpu.freq_mhz` 优先取 `cpu0` 当前频率，读不到时依次回退 `/proc/cpuinfo` 与各核均值 |
| CPU 使用率（合计 / 每核 / 用户 / 系统） | `/proc/stat` | 可用 |
| 进程列表 / 进程内存合计 | `/proc/[pid]/{stat,status,statm}`、`/proc/[pid]/cgroup`、`/proc/[pid]` 属主 | 可用；快照里的 `processes.top_cpu` 保留有内存占用的进程前 15 项（每条含 `pid/name/ppid/uid/cpu_pct/mem_bytes/threads/state/started_at`）；进程内存合计 `processes.mem_total_bytes` 供概览环形图作分母；进程 CPU 上限按逻辑核数 ×100%，多核进程可超过 100%；全部进程与归组走按需接口 `GET /api/processes`（见下节） |
| 进程 / 容器近 1 小时趋势 | 采样循环与 Docker 轮询的内存滚动缓存（每 5 秒记录 top 进程与运行中容器的 CPU、内存） | 可用（本地夹具验证）；不写 SQLite，重启后从零积累；按 30 秒 / 桶重采样为 120 桶，空桶为 `null`；只覆盖 top 进程与运行中容器 |
| 内存总量 / 已用 / 缓存 / 可用 / 共享 / Slab | `/proc/meminfo` | 可用；容量统一按十进制 `1 GB = 1000³ B` 显示，`16018812928` B 显示「16 GB」；速率单位不变 |
| 交换空间 | `/proc/meminfo`（`SwapTotal` / `SwapFree`） | 可用 |
| 内存压力 | `/proc/pressure/memory`；读不到时按可用内存估算并标注 | 可用；界面显示「内存压力 / 压力值 / 系统直报」，不出现 PSI 术语 |
| 磁盘 / 每盘读写速度、繁忙度 | `/proc/diskstats`（扇区与 `io_ticks` 差分） | 可用 |
| 卷容量 / 已用 / 可用 / 占用率 / 文件系统 | `statfs` + `/proc/mounts`（或 `/proc/self/mountinfo`） | 可用 |
| inode 总量 / 已用 / 占用率 | `statvfs` | 可用；文件系统不提供时显示「—」 |
| 累计观测运行时长 | SQLite `meta`：相邻采样间隔 0 < Δt ≤ 5 秒时累加 | 可用；只反映 Maibo 连续运行期间，不等于机器总通电时间 |
| 卷 → 阵列 → 物理盘映射 | `/sys/class/block/*/slaves` 递归、`/proc/mdstat` | 可用 |
| RAID 级别、成员 / 在线数、降级、状态 | `/proc/mdstat`、`/sys/block/md*/md/{level,raid_disks,degraded,array_state}` | 可用；单成员阵列按「单盘 · 无冗余」展示并提示风险（见「存储口径」） |
| 同步 / 重建 / 校验动作与进度 | `/proc/mdstat`、`md/{sync_action,sync_completed,mismatch_cnt}` | 可用；空闲字段已真机验证，进行中的进度待真机触发验证 |
| 阵列成员状态 / 错误计数 / 槽位 | `/sys/block/md*/md/dev-*/{state,errors,slot}` | 可用 |
| 磁盘型号 / 容量 / 介质类型 / 盘符 | `/sys/block/*`、`/run/udev/data` | 可用；盘符由内核名派生为 `/dev/<name>`，不打开设备节点 |
| 磁盘序列号 / 固件 / 链路速率 | `/sys/block/*/device/*`、`/run/udev/data`、`/sys/class/ata_link/*/sata_spd`、PCIe 链接信息 | 可用；读不到不显示 |
| 网络收发速度 / 累计流量 / 错误丢包 | `/proc/net/dev` | 可用 |
| 网卡聚合关系（bond / bridge） | `/sys/class/net/<if>/master` | 待真机验证；已修复把 `bonding_masters` 当成网卡的问题 |
| 接口地址 / 速率 / 状态 / MAC | `/sys/class/net/*`、`socket` ioctl | 可用 |
| 默认路由 / DNS | `/proc/net/route`、`/etc/resolv.conf` | 可用 |
| 监听端口 | `/proc/net/{tcp,tcp6,udp,udp6}` | 可用；不截断，前端按 `(port, proto)` 聚合地址 |
| 端口归属（容器 / 进程 / 账号 / 单元） | 连接表 uid 列 + `/etc/passwd` 映射；`/proc/[pid]/fd` 反查 socket inode；Docker 端口映射；可选只读 `systemctl list-sockets --no-legend --no-pager`（2 秒超时，失败静默） | 部分可用；容器端口可归属，其它账号进程受 `/proc/<pid>/fd` 限制读不到进程名，显示「系统服务 · <账号>」或「未识别归属」；systemd 单元映射失败时静默降级，不新增权限 |
| 温度（CPU 封装 / 每核 / NVMe / 硬盘 / 主板 / 其它） | `/sys/class/hwmon/*`、`/sys/class/thermal/*` | 可用；每块盘只输出 1 条主盘温（NVMe 优先 Composite），辅助通道不进盘温清单；显示名 `display_label` 中文（无线网卡 / 有线网卡 / 内存条 / 其它温度传感器 N），`label` 仍作历史与偏好主键 |
| 系统服务列表与占用 | systemd 只读查询与 `/proc` 聚合 | 可用；返回全部运行中服务与真实总数，不截断；systemd 不可用时服务子页签不出现 |
| 失败服务单元 | `systemctl list-units --type=service --state=failed --plain --no-legend --no-pager`（2.5 秒超时，失败静默返回空） | 可用（无 systemd 时为 0 项）；`services.failed_items` / `failed_count` 保留真实失败状态，服务页、能力项与体检 `services_failed` 按真实数量展示；进入答案层留意与概览「值得关注」时跳过 `settings.ignored_services` 中已忽略的单元；`GET /api/entity/service/<name\|unit>` 同时覆盖失败单元（不在运行列表里也能打开详情） |
| 卷只读挂载 | `/proc/mounts` 挂载选项含 `ro` | 可用；`storage.volumes[].readonly`，存储拓扑与摘要标注「只读挂载」 |

### 温度口径

- ACPI `acpitz` / `thermal` 温区隐藏，仅保留其风扇读取；真实 Super I/O 主板芯片（`nct*` / `it87*` / `f71*` / `w83*` / `asus*` / `gigabyte*` / `ec_sensors*`）归类 `board`，首项或无标签 / `SYSTIN` 显示「主板」，其余「主板 · 通道」，无芯片则不显示主板。
- 默认阈值（可在设置中覆盖）：CPU 封装 ≥ 90°C 持续 3 分钟；机械硬盘 ≥ 45 / ≥ 55°C、SATA 固态 ≥ 60 / ≥ 70°C、NVMe ≥ 70 / ≥ 80°C（留意 / 告警），持续 5 分钟。界面全站超温标红读取同一生效规则；GPU / NPU 复用 CPU 阈值作显示上限，不新增后端告警。
- 网络展示口径：聚合主接口（bond / bridge）与从属口都列出，但总速率、在线接口数、开机累计与「最忙的接口」只统计聚合主接口和独立网卡。

## 可选采集（设置 → 采集 可关）

| 字段 | 来源 | 状态 | 说明 |
| --- | --- | --- | --- |
| 硬盘温度 | `/sys/class/hwmon/*`（NVMe 驱动 / `drivetemp`） | 可用 | 读到才显示，读不到显示「—」；部分桥接硬盘不返回温度。0.6.0 起机械硬盘受休眠保护（见下节）：默认关闭时仅近期有 I/O 证据的盘读取，其余不读 `drivetemp`，界面显示「已休眠 / 休眠中」 |
| 硬盘 SMART 健康 / 寿命 / 坏道计数 / 通电时长等 | `smartctl -j -n standby -H -A -i /dev/<disk>`（只读、异步、60 秒缓存、4 秒超时；设置「允许唤醒休眠硬盘」开启时去掉 `-n standby`） | 需要权限（特权版可用） | 真机已验证边界：Linux 非 root 被内核拦截 ATA 透传（需 CAP_SYS_RAWIO），NVMe 管理命令需 CAP_SYS_ADMIN；`join-groups: disk` 无法解锁 SMART，故只保留 `docker` 组。特权版（`package-priv/`，仅 GitHub 手动安装）在设置 `MAIBO_PRIV_SOCKET` 时经本地 Unix Socket 请求 root 只读助手执行同一命令（参数固定，`wake_hdd` 决定是否带 `-n standby`；助手不可达按盘回退本地 `smartctl`；休眠盘仍先按 `wake_hdd` 跳过），商店版保持原路径与「需要系统权限」降级。只有拿到实质数据（`smart_status`、属性表或 NVMe 日志任一）才 `ok:true`，全空不报成功。失败原因分为「需要系统权限 / 休眠中（未唤醒）/ 未读取（防止唤醒）/ 读取超时 / 无法打开设备」（接口 `error` 文案保留原始原因，0.6.24 起界面统一显示「已休眠 / 休眠中」），解析器对退出位 4（SMART / ATA 命令失败）且无实质数据归类「需要系统权限」。存储表 / 抽屉 / 计数在不可读时显示「— · 需要系统权限」，不凭空列。ATA 5/187/197/198/199、NVMe `percentage_used` / `available_spare` / `unsafe_shutdowns` / `power_cycles` / `media_errors` / `critical_warning` / `data_units_read` / `data_units_written` 等字段有夹具测试。0.6.0 起默认不对休眠或状态未知的机械盘启动 `smartctl`，结果合并为跳过条目 |
| 风扇转速 | `/sys/class/hwmon/*/fan*_input` | 未读到 | 真机 hwmon 无 fan 输入；fnOS 的风扇转速由平台内部管理、不在 sysfs，本应用不接入内部接口；读到时显示 RPM 与传感页风扇面板，否则显示「—」并说明原因 |
| GPU 型号 / 驱动 / 利用率 / 显存 / 温度 / 频率 / 设备明细 | `/sys/class/drm/card*`、`/sys/bus/pci/devices/*`、`/sys/class/hwmon/*`、`/proc/driver/nvidia/gpus/*/information` | 部分可用 | 只读 sysfs，不打开设备节点、不调用 NVML / nvidia-smi。AMD 780M 已验证；Intel 用 `rc6_residency_ms` / gtidle 估算，NVIDIA 无 sysfs 利用率 / 显存读数时显示「—」加说明；无设备时页面提示不支持。详情接口 `api/entity/gpu/<index\|pci>` |
| NPU 型号 / 驱动 / 利用率 / 内存 / 温度 / 频率 / 设备明细 | `/sys/class/accel/accel*`、`/sys/bus/pci/devices/*`（class 0x1200，排除 QAT / DLB / IAA）、`/sys/class/hwmon/*` | 待真机验证 | 真机无 NPU；Intel 用 `npu_busy_time_us` 差分等字段，AMD amdxdna 仅静态信息（利用率需特权 ioctl，显示「—」）；详情接口 `api/entity/npu/<index\|pci>` |
| 容器列表 / 状态 / CPU / 内存 / 累计网络 / 创建时间 / 线程 / 端口映射 | Docker Engine API over `/var/run/docker.sock`（只读 GET：`/version`、`/containers/json`、`/containers/{id}/stats`）+ cgroup 文件 | 可用 | 包用户需 `docker` 组权限，否则容器页不出现；累计网络取 `net_rx` / `net_tx`；相邻 5 秒轮询差分得到 `net_rx_mbps` / `net_tx_mbps`（首采样为 `null`）；容器事件、引擎占用、管理员配置详情与按需日志见「监控上下文（0.4.0）」 |
| 容器诊断（重启次数 / OOM 终止 / 退出码 / 最近启动 / 健康检查 / 重启策略） | Docker Engine API `GET /containers/{id}/json`（只提取白名单：`RestartCount`、`State.OOMKilled`、`State.ExitCode`、`State.StartedAt`、`State.Health.Status`、`HostConfig.RestartPolicy.Name` / `MaximumRetryCount`） | 可用（读不到时字段为 `null`） | 只取白名单字段，不读取 env / 命令行等敏感内容；进入容器行诊断标签、抽屉详情与服务区失败项 |
| 容器磁盘读写 | Docker stats 的 `blkio_stats.io_service_bytes_recursive`；`DockerPoller` 每 5 秒按相邻累计值差分得到 `disk_read_mbps` / `disk_write_mbps` | 可用（夹具验证） | 无该字段时为 `null`，界面显示「当前容器环境没有提供磁盘读写统计」，不伪造 0；首次采样速率为 `null` 显示「—」；仅运行中容器 |
| Wi-Fi 信号 / SSID / 链路速率 | `/proc/net/wireless`、`/sys/class/net/<if>/speed` | 待真机验证 | 真机检测到无线网卡但未连接；取不到时不显示 SSID |

### 机械硬盘休眠保护（0.6.0）

机械硬盘（`/sys/block/<disk>/queue/rotational == 1`）默认不做可能唤醒的读取；NVMe 与 SATA 固态（非旋转介质）不受影响，也不做休眠标记。

- **设置项**：`collect.wake_hdd`（默认 `false`，可在 设置 → 采集 的「允许唤醒休眠硬盘」开启；非布尔值拒绝保存；旧配置自动补齐 `false`，`config_version` 维持 4）。开启后允许读取并可能唤醒硬盘，文案明确「只影响脉搏自身的读取，系统或其他程序仍可能唤醒硬盘」。
- **活跃判定（不触发 I/O）**：`_refresh_hdd_activity()` 读取 `/proc/diskstats`，相邻两次采样中扇区读写或 `io_ticks` 任一变化即记 `_hdd_active_at[disk] = now`，60 秒窗口（`HDD_ACTIVE_WINDOW`）内视为 `active`；不打开块设备、不读盘。
- **休眠判定**：只按明确信号判休眠，不按空闲时间猜测——`_sysfs_disk_power()` 读 `/sys/block/<disk>/device/power/runtime_status`、`/sys/block/<disk>/device/state`、`/sys/block/<disk>/power/runtime_status`，任一含 `suspend` / `standby` / `sleep` 记为 `sleeping`（并短暂锁存，避免读 sysfs 造成状态抖动）；`smartctl` 返回 `power_mode` 为 standby / sleep 或消息含休眠字样时也记为 `sleeping` 并锁存到出现新的 I/O。其余为 `unknown`。
- **默认关闭（`wake_hdd=false`）的读取行为**：
  - 温度：仅 `active` 的机械盘读 `drivetemp`（活跃盘温度缓存 15 秒，`HDD_TEMP_ACTIVE_TTL`）；`sleeping` 或 `unknown` 机械盘**不读**温控文件，传感器项保留并带 `temp_c: null`、`power_state`（`sleeping` / `unknown`）、`asleep`（仅 `sleeping` 为真）、`temp_skipped: true`；`_disk_temps` / `disk_max` / `storage.temp_max` 不包含被跳过的盘，**不进最高温度与「硬盘温度」告警**。NVMe / 固态始终照常读取。
  - SMART：`_smart_snapshot()` 对 `state != active` 的机械盘不加入探测名单（不启动 `maibo-smart` 线程），在 `smart.disks[<disk>]` 合并跳过条目 `{ok:false, skipped:true, asleep, power_state, error}`，`error` 为「休眠中（未唤醒）」或「未读取（防止唤醒）」；全部机械盘都被跳过且无可用结果时 `smart.available=false`、`reason` 取对应原因，不误报「需要系统权限」。探测命令本身仍带 `-n standby`。
  - 快照字段：`storage.disks[]` 每块盘带 `power_state`（`active` / `sleeping` / `unknown`；非机械盘恒为 `active`）、`asleep`、`temp_skipped`；`storage.wake_hdd` 回显当前开关；传感器跳过项同样带 `power_state` / `asleep` / `temp_skipped`。传感页 / 存储表 / 成员卡 / 磁盘抽屉按此显示「已休眠」或「休眠中」（中性色，0.6.24 起不再显示「未读取」）；能力检测输出「硬盘 SMART：休眠中」及对应原因。
- **开启允许唤醒（`wake_hdd=true`）**：机械盘温度直接读取，但同一块盘 60 秒内复用缓存（`HDD_TEMP_WAKE_TTL`）；SMART 探测去掉 `-n standby`（`smartctl -j -H -A -i /dev/<disk>`），沿用 60 秒探测节流（`SMART_TTL`），探测成功把该盘标记为近期活跃。温度与 SMART 读取因此最多每 60 秒触发一次真实读盘。
- **真机边界（未验证）**：fnOS 真机上 sysfs 是否暴露 `runtime_status` / `state`、`drivetemp` 读取是否触发机械盘唤醒、`smartctl -n standby` 与去掉该参数后的真实唤醒行为尚未在真机确认；实现按「无法确认状态就保守跳过」降级，不宣称「绝不唤醒」。存放告警 / 历史 / 配置在应用自己的数据目录，不涉及对 NAS 磁盘的写操作。

## 存储口径

- **单盘判定**：fnOS 把独立硬盘所在的存储空间挂成单成员 mdadm 阵列（`/proc/mdstat` 显示 `raid1` 与 `md0`）。后端保留 `level` / `raid_disks` 原值，另给 `single_disk`（`level == raid1` 且成员数 ≤ 1）与 `raid_label`（单盘 →「单盘」，否则「RAID N」）。前端按 `raid_label` 呈现，单盘不出现 RAID 字样与 md 阵列名。
- **槽位**：md 槽位是阵列内编号，不是硬盘背板物理槽位。仅成员数 ≥ 2 时下发并显示「阵列槽位 N」；单盘不下发、不显示。
- **阵列摘要**：成员数 = `raid_disks`，在线数 = `active_disks`；界面文案「N 块成员 · M 块在线」。
- **应用磁盘读写**：容器逐项来自 Docker 块设备统计；末行「系统与其它进程（估算）」= 全部物理磁盘读写合计（`/proc/diskstats` 口径）− 容器合计，属差额估算，界面标注「估算」。宿主机逐进程 `/proc/<pid>/io` 需 root，本版本不读取、不伪造。
- **只读挂载与阵列健康**：卷挂载选项含 `ro` 时下发 `storage.volumes[].readonly`，存储页拓扑与摘要单独标注「只读挂载」；阵列 `mismatch_cnt` 非 0 时在详情与拓扑标注「一致性差异 N」；块成员 `errors > 0` 标注「块成员有读取错误」。只读状态仍按真实挂载选项展示，不做猜测。
- **系统盘展示与拓扑（0.6.28）**：数据卷容量合计与容量告警仍只统计数据存储空间、不含系统盘（`storage.volumes[].kind === "system"` 的卷不计入 `storagePoolUsage`、概览存储卡主读数 / 分段条与分段比例）；系统盘在概览存储卡明细末行 `.lg.volrow.is-sys`、存储页容量卡 `.dcap-row.is-sys`（标注不计入上方容量合计）、汇总 chips「N 块系统盘」与存储拓扑「直通 · 系统盘 · 不入阵列」中单独展示。存储拓扑完全由 `/api/snapshot` 现有 `storage.volumes` / `arrays` / `disks` 推导（未挂载阵列与未分配磁盘分别成 lane），不新增接口或字段。
- **多存储空间展示（0.6.29）**：`/api/snapshot` 仍返回全部 `storage.volumes`；概览存储卡只列前 3 个数据存储空间、存储页容量卡只列前 4 个，其余合并为「另有 N 个存储空间」属于前端展示层收敛，不改变 `storagePoolUsage`、容量主读数、分段比例与容量告警口径；每个存储空间仍完整列在存储页下方「存储空间」卡片中。
- **拓扑每盘读写展示（0.6.30）**：存储拓扑磁盘节点新增每盘实时读写一行，数据取 `/api/snapshot` 既有 `storage.disks[].read_mbps` / `write_mbps`（`/proc/diskstats` 差分，首采样 / 不可读为 `null`）与 `busy_pct`（仅悬停提示），不新增接口或字段；机械盘休眠 / 未活跃时受休眠保护默认不读盘，界面显示「读写 —」且不伪造 0；温度仍为节点右上角既有展示。
- **容量十进制**：全站容量与内存按 `1 GB = 1000³ B` 换算（与硬盘厂商标称及 `MemTotal` 口径一致）；16 GB 机器（`MemTotal = 16018812928` B）显示「16 GB」；速率类单位（MB/s 等）不变。

## 历史与聚合

- SQLite 存于 `TRIM_PKGVAR/maibo.db`（WAL 模式）。保留期：`samples` 原始 1 秒 × 48 小时 → `minutes` 1 分钟 × 30 天 → `hours` / `days` × 1 年；逐传感器温度另存 `sensor_minutes`（1 分钟 × 48 小时）与 `sensor_hours`（1 小时 × 1 年），字段 `ts, label, kind, avg, min, max, cnt`（主键 `ts + label`）。
- 查询范围 `1h` / `24h` / `7d` / `30d` 各返回 40 桶；`/api/history` 额外返回 `sensor_series`（按标签：`kind`、40 桶 `values`、`stats{avg,max,min,max_ts,points}`；1h / 24h 读分钟表，7d / 30d 读小时表，按 `cnt` 加权平均）。
- **峰值口径（0.5.0）**：`series` 与 `sensor_series` 每项 `stats.max` 取区间内瞬时峰值（1h 取原始样本值、24h 取分钟桶 `*_max`、7d / 30d 取小时桶 `*_max`），不是 40 段桶均值的峰值；`stats.max_ts` 为该峰值所在样本 / 桶时间（1h 为样本秒级时间，24h 为分钟桶起点，7d / 30d 为小时桶起点；缺少逐桶峰值列时退回桶均值最高点对应桶时间）。前端「随时间变化」KPI 峰值、区间峰值与网络 / 磁盘各方向峰值均读取 `stats.max` / `stats.max_ts`。
- **传感分钟持续落盘**：`History.record()` 在写入采样后同一次持锁内累计传感器分钟桶并调用 `_persist_sensor_minutes(ts)`。当前分钟首次遇到立即写入，之后每 `SENSOR_PERSIST_SEC`（5 秒）upsert 一次；跨分钟立即定稿上一分钟并移出内存 pending（rollup 仍兜底）。写库失败回滚后保留内存累计，等下一次写入或 rollup 重试。`clear_all()` 同步重置 pending 与写入状态。
- **重启续写合并**：`_sensor_pending_for(bucket)` 首次遇到某分钟时，从 `sensor_minutes` 读回已落盘行还原为累计值，再与新采样加权合并写回，因此重启后同一分钟不覆盖旧样本、也不丢整分钟。
- **1h 桶完整校验**：`_sensor_series()` 处理 1h 时把查询起点 floor 到分钟取数（首桶包含边界分钟），按标签记录库中出现的分钟集合；每个 90 秒桶从 `floor(b0/60)*60` 逐分钟检查到 `b1`，缺任一分钟该桶为 `null`；`values` 与 `stats` 只统计完整桶。24h / 7d / 30d 保持按 `cnt` 加权平均。缺测以 `null` 表示，前端按断线渲染。
- 新装后 7 天 / 30 天汇总在数据积累足够前显示「—」；容量趋势（增长率 / 预计写满天数）30 秒缓存，至少 3 点且跨度 ≥ 10 分钟才给出。`/api/history` 返回 `coverage_seconds`（已覆盖时长）、`range_seconds`（范围时长）与 `enough`，前端在数据不足时显示「历史积累中 · 还需约 X 分钟 / 小时 / 天」。
- 清空历史采样同时清理 `samples` / `minutes` / `hours` / `days` / `sensor_minutes` / `sensor_hours` / `process_history` 与 `meta` 中的 `first_sample_ts`、累计观测；今日统计与累计观测从当前重新开始。日聚合支持缺失多天补跑。

## 状态结论与系统事件

- 快照附带 `judgment`（答案层唯一真源）：`level` 为 `action`（需要处理）/ `notice`（留意）/ `ok`（正常）；`pending_count` 与 `alerts.pending_count`、铃铛计数同源，仅记录事件不计入；`todo`（≤3 条，只来自待处理告警；`pending_count` 为真实总数）、`watch`（≤5 条，来自长期关注 / 稍后提醒的持续告警与 systemd 失败服务，已列入 `settings.ignored_services` 的失败服务不计入；`watch_count` 为真实总数，不因列表截断而减少（0.6.33 起告警部分由 `alerts.alert_watch_count` 单独统计后与失败服务数相加）；其中 `source=service` 的失败服务同时由前端并入概览「值得关注」面板）、`reasons`（依据，≤20 条）、`blind_spots`（只列相关盲区：SMART / 传感器 / 压力 / 容器 / 服务；风扇转到平台内部管理时不作为盲区展示）、`recent_changes`（≤5 条，来自系统事件，过滤掉已在待办 / 留意中列出的告警触发事件）、`recently_recovered`、`monitored_seconds` 与 `first_sample_ts`。
- 系统事件表 `system_events`：写入告警触发 / 升级 / 恢复（由告警钩子产生）、意外重启（boot time 与上次记录对比）、阵列降级 / 恢复 / 同步开始 / 完成（状态变化时）与容器事件（`docker_start` / `docker_die` / `docker_stop` / `docker_restart` / `docker_oom` / `docker_health`，来自 Docker 事件轮询）；仅记录模式的告警事件不写入。保留 365 天且最多 1000 条；清空系统事件只清 `system_events`，不影响告警记录与历史。

## 告警规则与处置

### 内置规则

| 规则 | 判定 | 默认严重程度 |
| --- | --- | --- |
| CPU 温度过高 | CPU 封装温度 > 90°C，持续 3 分钟；设置中附通用建议 | 严重 |
| CPU 占用超过 | 单个容器 / 进程 CPU ≥ 1 个核（100%，含阈值边界），持续 10 分钟 | 警告 |
| 内存不足 | 可用内存 < 5%，持续 5 分钟 | 严重 |
| 写入磁盘 | 10 分钟内累计写入 ≥ 5 GB | 警告 |
| 发送或接收 | 10 分钟内累计发送或接收 ≥ 1 GB | 警告 |
| 硬盘温度 | 单盘两档：HDD ≥ 45 / ≥ 55°C、NVMe ≥ 70 / ≥ 80°C、SSD ≥ 60 / ≥ 70°C（留意 / 告警），持续 5 分钟；留意升告警时更新同一事件；类型未知的磁盘按 HDD 阈值保守处理 | 警告（达告警档升为严重） |
| 存储空间容量 | 单个卷（含系统盘）≥ 85% 留意 / ≥ 95% 告警，持续 5 分钟 | 警告（达告警档升为严重） |
| 阵列降级 | 任一 md 阵列降级或成员故障，立即记录；持续期间不重复 | 故障 |
| 硬盘健康 | 单块盘（SMART 可读时）健康失败，或重映射 / 待映射 / 离线不可修正 / 报告不可修正 / 介质错误 / 严重警告任一 > 0，立即记录；同盘每小时最多 1 条；恢复后自动结束；SMART 不可读不误报 | 故障 |

严重程度为展示层分级（故障 `critical` / 严重 `severe` / 警告 `warning`），管理员可在设置中覆盖；默认分级见上表，规则级默认定义在 `rules.py`。分级不改变触发阈值、冷却与记录逻辑。

- 窗口规则使用 `GB = 1000 ** 3`（与全站十进制容量口径一致），告警详情中的字节数按十进制格式化。
- 恢复判定（0.6.33）：遵循「无观测 ≠ 已恢复」——采集值缺失或该项被跳过时保留进行中的事件：CPU 温度 / 磁盘温度缺失（含机械盘休眠跳过）、SMART 被跳过或不可读、存储容量为 `null`、`storage.volumes` / `storage.arrays` 为空、Docker 不可用、进程无观测（`processes.top_cpu` 缺失或 `total` 为 0）均不判定恢复；存储卷从采集结果中消失不直接结束容量事件，只有明确观测到低于阈值才恢复；容器 / 进程仅在对应数据源明确可用且对象不在活跃列表时结束。
- 同一规则（按对象）每小时最多记录 1 次；仅记录模式冷却为 6 小时；`cpu_high` 按进程 / 容器主体独立冷却；事件保留近 1 年（365 天）、最多 5000 条；应用启动时把遗留的「持续中」事件标为已结束。
- 规则覆盖只保存与默认值的差异并做范围 / 跨字段校验（如 `warn < crit`）；规则名与事件标题统一，读取旧库时按规则归一化历史标题（如「写入磁盘量突增」→「磁盘写入量突增」）。

### 提醒模式与提醒方式

- 提醒模式 `alert_profile` 存在 `config.json`（`config_version = 4`）：`quiet` 安静（默认）与 `standard` 标准。设置中只暴露这两种模式；档位只决定未单独修改过的规则的默认提醒方式，已单独修改的规则不受影响，界面显示当前生效的提醒方式。
- 外观主题 `theme`（0.6.34）存在 `config.json`（`config_version` 保持 4）：`light` 浅色（默认）/ `dark` 深色；非字符串或不在取值内返回 400「外观主题只能是 浅色 / 深色」，旧配置缺省时读回自动补 `light`。新增 `PUT /api/settings/theme`，请求体必须严格为 `{"theme": "light|dark"}`（多余字段返回 400「外观主题接口只接受 theme 字段」），对所有登录用户开放（未登录 401），成功返回 `{"theme": "..."}` 并持久化，写盘失败返回 500「写入外观主题失败」；管理员 `PUT /api/settings` 仍可写入 `theme`（设置恢复默认写入 `theme: "light"`）。`settings.theme` 随 `GET /api/settings` 与 `/api/snapshot` 下发给所有登录用户。
- 每条规则有提醒方式 `mode`（字段标签「提醒方式」）：`call` 主动提醒 / `record` 仅记录 / `off` 停用。安静模式下 `disk_write`（磁盘写入量）与 `net_io`（网络流量）默认 `record`，其余规则默认 `call`；标准模式全部默认 `call`。历史 `enabled: false` 仍兼容并映射为 `off`。
- 仅记录（`record`）的告警写入告警记录并标 `record_only=1`、在告警页显示「仅记录」标签，但不进入 `pending_count`、铃铛、紧急弹框、「值得关注」、通知、最近恢复与系统事件；`pending_count` 与铃铛计数只统计 `call` 规则产生的待处理事件。告警页提供「仅看主动提醒」筛选（`call=1`），导出也沿用该筛选。

### 四态处置与稍后提醒

- 事件生命周期：`ongoing` 持续中 / `resolved` 已恢复。处置状态为第二维度：`pending` 待处理 / `watching` 长期关注 / `handled` 已处理 / `recovered` 已恢复。判定优先级：`status='resolved'` → 已恢复；否则 `ack_state='handled'` → 已处理；`ack_state='watching'` → 长期关注；否则待处理。旧值 `dismissed` / `pinned` 仍被接口接受并映射为已处理 / 长期关注。
- 处置落库 `alert_acks(event_id, state, updated_at, updated_by)`；稍后提醒落库 `alert_snoozes(event_id, until_ts, created_at)`，**不改处置状态**，只推迟下一次打断；允许时长固定三档 30 / 120 / 1440 分钟（30 分钟 / 2 小时 / 明天）；0.6.33 起接口严格校验，拒绝布尔、浮点、Infinity 与非纯 ASCII 数字字符串（不做截断）。
- `handled` / `watching` / `snoozed` 都会写入 `alert_reads`；`cleared` 只清处置与稍后提醒，不伪造已读。
- `pending_count`（需要处理 N）= 持续中 + 未处置（既非已处理也非长期关注）+ 未处于未过期的稍后提醒；稍后提醒到期自动重新计入。
- `recently_recovered`（恢复回音）= 最近 180 秒内结束的事件，最多 5 条，按结束时间倒序，附 `duration_seconds` 与严重程度；前端首次快照静默登记，之后新出现的恢复才提示。
- 主动作映射由前端按规则执行，不改变处置状态：阵列降级 → 存储页定位该阵列；硬盘健康 / 硬盘温度 → 该盘详情抽屉；存储空间容量 → 定位该空间；温度过高 → 传感页；内存不足 → 内存页；CPU 占用 → CPU 页；磁盘写入 → 存储页；网络收发 → 网络页；其余 → 告警页。
- 权限（D4）：所有登录用户可查看全部监控、告警、通知、服务目录、一键体检、事件回放与时段画像并导出 CSV；只有管理员能改变告警的共享状态（`POST /api/alerts/state` 非管理员返回 403「需要管理员权限才能处置告警」）、修改关注与别名与其余设置（`PUT /api/settings` 非管理员 403）；唯一例外是外观主题 `PUT /api/settings/theme` 对所有登录用户开放（与顶栏主题切换一致）；容器配置详情（`GET /api/entity/container/<id>` 的 `inspect`）与按需日志（`GET /api/container/logs`，非管理员 403）仅管理员可见；通知已读（`POST /api/notifications/read`）只是阅读标记，所有登录用户可用；外部通知的配置、开启、测试与发送记录仅管理员可用（非管理员 `GET /api/notify` 只返回 `{admin:false}`）。前端对非管理员禁用处置按钮、关注 / 别名按钮与容器日志按钮并标明原因、不自动弹出紧急告警框，收到 403 时显示中文提示。
- 清理告警记录同时清理 `alert_events` / `alert_daily` / `alert_reads` / `alert_acks` / `alert_snoozes`；每日聚合重建时清理孤儿稍后提醒。

### 外部通知渠道（0.3.0）

- 用途：把应用内告警（触发 / 升级 / 恢复）与容器事件（退出 / 重启 / OOM / 健康异常，动作 `docker_die` / `docker_restart` / `docker_oom` / `docker_health`，类别显示「容器事件」）推送到管理员配置的外部渠道：飞书（`feishu`：一键授权应用私聊为主，群自定义机器人 Webhook 为备选）、邮件 SMTP（`email`）与通用 Webhook（`webhook`）。外部渠道**默认全部关闭**；只有管理员可在 设置 → 通知 中配置并开启，非管理员只看到无权限说明；`settings.notify` 不再出现在 `/api/snapshot` 与 `/api/settings`，`PUT /api/settings` 携带 `notify` 一律返回 400「通知配置请通过通知设置接口保存」。
- 推送策略：`notify.min_severity` 取 `critical`（仅故障）/ `severe`（故障与严重，默认）/ `warning`（全部告警），等于或高于门槛才推送；`notify.recovered` 控制是否发送恢复通知；仅记录模式（`record_only`）的告警不推送；同一事件动作严重程度按 `job_key = event_id|action|severity` 去重。
- 渠道配置与校验：
  - 飞书一键授权（设备流，推荐）：管理员 `POST /api/notify/feishu/auth/start` 由后端向 `https://accounts.feishu.cn/oauth/v1/app/registration`（Lark 为 `https://accounts.larksuite.com/oauth/v1/app/registration`）发送表单 `action=begin&archetype=PersonalAgent&auth_method=client_secret&request_user_info=open_id tenant_brand`，返回 `verification_uri_complete` / `user_code` / `expires_in` / `interval` 并只保存在进程内存（重启后需重新发起）；前端按 `interval` 轮询管理员接口 `GET /api/notify/feishu/auth/status`，后端以 `action=poll&device_code=…` 换取结果：`authorization_pending` 继续等待、`slow_down` 增大间隔、`access_denied` / `expired_token` 结束并给出中文原因；成功后把 `{app_id, app_secret, open_id, brand}` 写入 `notify-secrets.json`（0600）并在 `config.json` 启用飞书渠道，配置写入失败会回滚凭据文件；`tenant_brand=lark` 且缺凭据时自动改走 Lark 端点重试一次；仅当返回完整的 `app_id` / `app_secret` / `open_id` 时才写入凭据并启用渠道，缺任一项则授权失败并提示重试。应用凭据只能由该流程写入，通用 `PUT /api/notify` 拒绝注入 `app_id` / `app_secret` / `open_id`。
  - 飞书发送：已授权应用时优先用应用私聊——先调 `POST {open.feishu.cn|open.larksuite.com}/open-apis/auth/v3/tenant_access_token/internal` 换取并内存缓存 `tenant_access_token`（约 2 小时，提前 60 秒刷新，不落盘），再 `POST /open-apis/im/v1/messages?receive_id_type=open_id`，`msg_type="interactive"`、`content` 为交互卡片 JSON（标题、对象、严重程度、时间、详情与页脚注）；遇到 token 失效错误码（99991661 / 99991663 / 99991664 / 99991668）强制刷新后重试一次。
  - 飞书群机器人 Webhook（备选）：地址必须是 `https://open.feishu.cn/open-apis/bot/v2/hook/…` 或 `https://open.larksuite.com/…`，不含查询参数与账号信息；签名密钥可选。请求体为 `msg_type: "interactive"` + `card`（与应用私聊同一张卡片结构），设置密钥时加 `timestamp` 与 `sign`（`string_to_sign = "{timestamp}\n{secret}"`，空消息 HMAC-SHA256 后 Base64）；响应 `code` 或 `StatusCode` 非 0 视为失败；未授权应用时才使用 Webhook。
  - 邮件：SMTP 服务器、端口（1–65535）、加密方式 `ssl`（默认，通常 465）或 `starttls`（通常 587）、发件人、1–10 个收件人（逗号 / 分号分隔）；SMTP 账号与密码同时填写或同时留空（支持不认证中继），账号 ≤ 255 字符，密码 1–512 字符、允许空格、拒绝换行 / 控制字符；使用标准库 `smtplib` 与 `EmailMessage`，超时 10 秒。
  - 通用 Webhook：`http://` 或 `https://` 地址（0.6.33 起与飞书群机器人地址一致：去除首尾空白后长度 ≤ 2048，拒绝内部空白、换行、NUL 与控制字符），POST JSON（含 `source` / `version` / `event` / `event_id` / `severity` / `title` / `subject` / `detail` / `triggered_at` / `sent_at` / `text`）；设置签名密钥时带请求头 `X-Maibo-Signature: sha256=<HMAC-SHA256(密钥, 原始请求体) 十六进制>`。
- 凭据与边界：飞书应用凭据（`app_id` / `app_secret` / `open_id` / `brand`）、Webhook 地址与密钥、邮箱账号密码、通用 Webhook 地址与密钥只保存在 `${TRIM_PKGETC}/notify-secrets.json`（权限 0600），不写入 `config.json`；`GET /api/notify`（仅管理员）只返回 `configured` / `webhook_url_set` / `secret_set` / `app_set` / `open_id_set` / `brand` / `mode`（`app` 或 `webhook`）/ `auth_set` 等标志，绝不回显凭据；保存凭据时留空表示保持不变，`clear_secrets` 清除该渠道全部凭据（含飞书授权凭据）并自动关闭渠道。发送记录只写渠道、事件、标题 / 对象、结果与中文错误摘要，不记录地址与凭据；日志同样不打印凭据。
- 投递与重试：告警钩子只提交本地任务（`notify_jobs`），独立后台线程 `maibo-notify` 发送，不阻塞采样；每次渠道尝试写 `notify_log`（保留 365 天、最多 1000 条）；渠道失败最多尝试 3 次，退避 60 秒 / 5 分钟，重试只发送上次未成功的渠道；部分渠道成功时已送达渠道记入 `delivered`，重启后仅恢复未完成任务；已完成任务保留 30 天。单次 HTTP / 飞书请求超时 8 秒（授权设备流 10 秒）。清空通知记录时递增清理代次（epoch）：在途任务在每个任务开始前与每次渠道发送前检测代次变化并放弃，发送测试返回后检测到代次变化也不写回，不会把记录或任务写回刚清空的表，也不会继续外发已清空批次。
- 发送测试：`POST /api/notify/test`（仅管理员）对指定渠道使用已保存配置同步发送一条测试消息并记入 `notify_log`（`kind = test`）；测试消息样例与测试记录同源（`TEST_MESSAGE_SAMPLE` / `_test_job`：标题「测试通知」、对象「CPU 温度（示例）」、严重程度 `severe`，记录 `action = test` 的 `severity_label` 固定显示「测试」）；未配置时返回中文提示；地址 / 服务器 / 设备错误统一转为中文摘要，不包含 URL 与凭据；前端请求超时 30 秒（覆盖最慢 SMTP 路径）。
- 发送记录查询：`GET /api/notify/log?limit=100&offset=0&channel=&result=`（仅管理员）返回 `items`（每行含 `channel_label` / `kind_label` / `action_label` / `severity_label` / `title` / `subject` / `error` 等）、筛选后 `total`、全量 `all_total`、全量最新一条 `latest`、`has_more` 与回显的 `channel` / `result`；`limit` 夹紧 1–200、`offset` ≥ 0，`channel` 仅接受 `feishu|email|webhook`、`result` 仅接受 `ok|fail`（非法值视为不筛选）。告警抽屉通过 `event_deliveries` 读取该事件的外发记录（含 `title` / `subject` / 标签字段）与等待发送任务。
- 清理与占用：`POST /api/data/clear` 新增 `scope: "notify"`，清空 `notify_jobs` 与 `notify_log`（不影响告警记录、系统事件与已保存的渠道设置）；`GET /api/data/stats` 新增「通知发送」分组（`notify_log` / `notify_jobs`）。
- 数据来源边界：未开启外部渠道时不发起任何外部网络请求；开启后仅访问管理员保存的渠道地址，不上报遥测、不拉取远端内容。

### CSV 导出

- 告警导出：`GET /api/alerts/export?days=&month=&year=&rule=&call=1`，按当前告警页筛选（时间范围、类别 / 规则、月份 / 年份、仅看主动提醒）流式生成；最多 5000 行，超出时截断并返回 `X-Maibo-Truncated: 1`。
- 历史聚合导出：`GET /api/history/export?granularity=minute|hour|day`，对应分钟 / 小时 / 日聚合表（上限 50000 行）；从设置 → 数据分区触发。
- 两处导出均为 UTF-8 BOM、`text/csv; charset=utf-8`，首行 `#` 元数据写明范围、条数、导出时间与时区；所有文本单元格做公式注入防护（`= + - @`、制表符、回车开头前加单引号）；`X-Maibo-Rows` 返回数据行数，`Content-Disposition` 写文件名。所有登录用户可用，不额外返回原始主机信息；不写临时文件、不联网。

## 进程分组与进程详情

- 全部进程接口 `GET /api/processes?sort=cpu|mem|pid|name&limit=N`（所有登录用户可读；按需读取缓存，不进入 1 秒采样快照）：返回 `{ts, total, shown, sort, items, groups, truncated}`；默认 `sort=cpu`，未知排序返回 400；`limit` 为正整数时截断 `items` 并把 `shown` 改成截断后条数（上限 5000），负数或非数字返回 400。
- 归组规则（`/proc/<pid>/cgroup`）：内核线程（`pid == 2` 的 `kthreadd` 及其 `ppid == 2` 子进程）不读 cgroup，直接归为 `kind=kernel`、`key=kernel:kernel`、标签「内核线程」、`ref=kernel`；容器 cgroup（`docker-<id>.scope`、`/docker/<id>`、`libpod` / `crio` / `containerd` 等 12–64 位或 64 位十六进制 id）→ `kind=container`、`key=container:<短 id>`；systemd `.service` 单元（跳过 `user@*` 实例与 `init.scope`）→ `kind=service`、`key=unit:<unit>`、标签去掉 `.service`；其余按程序名归为 `kind=app`、`key=proc:<comm>`。每个 `items[]` 带 `group_key / group_kind / group_label`；`groups[]` 含 `{key, kind, label, ref, cpu_pct, mem_bytes, threads, count}`（`cpu_pct` 组内求和，可能超过 100%；组内无读数时为 `null`；`threads` 为组内进程线程数合计）。
- 容器组命名：引擎结合当前 Docker 快照把容器组与容器内进程的标签补成「容器 · <名称>」并给组加 `container_id`；Docker 不可用时保持「容器 <短 id>」。前端网络页展开容器进程、CPU / 内存页进程面板都复用该接口的 `container:<短 id>` 分组（前端 5 秒缓存；网络页仅在容器 `threads > 1` 且有分组时提供展开）。
- 进程详情 `GET /api/entity/process/<pid>`：在原有字段上追加 `parent_name`（父进程名，读不到回退缓存名称）、`children`（最多 20 个，按 CPU / 内存 / PID 排序，含 `pid/name/cpu_pct/mem_bytes`）、`children_count` 与 `group_kind / group_key / group_label`（归组规则与列表一致，内核线程同样为 `kernel:kernel`）；非管理员仍只显示程序名，启动参数以「…」省略并标 `cmdline_restricted`。
- 进程列表与详情只读 `/proc` 与 `/sys`，不写任何系统文件；`uid` 来自 `os.stat('/proc/<pid>')`，读不到为 `null`。

## 监控上下文（0.4.0）

### 服务目录与容器配置体检

- `GET /api/catalog?df=1`（所有登录用户）：返回 `projects` / `services` / `findings` / `summary` / `docker_available` / `docker_error` / `docker_df`。容器按 `com.docker.compose.project` 标签分组（无标签归「独立容器」），条目带 `entity_key` / `alias` / `watched`、资源占用、健康 / 重启 / 退出码诊断与逐容器 `issues`；`services[]` 附带按服务单元进程组汇总的 `resources{cpu_pct, mem_bytes, threads, processes}`（与 `/api/processes` 组行同口径，`process_group_resources` 生成，0.6.3 起含 `threads`；`/api/entity/service/<name>` 同样返回 `resources`）；`/api/entity/process/<pid>` 附带 `group_resources{cpu_pct, mem_bytes, threads, processes}`（进程所属多进程分组的汇总资源，单独进程组也返回但不重复展示）；`summary` 汇总项目数、容器数、服务数、配置留意 / 建议数与合计 CPU / 内存。
- 配置体检只基于已读取的容器诊断字段：`oom`（曾被 OOM 终止）、`unhealthy`（健康检查异常）、`exit_nonzero`（非运行且最近退出码非 0）、`no_restart_policy`（未设置自动重启策略）、`no_memory_limit`（未设置内存上限）、`frequent_restart`（重启次数 ≥ 5）；前 3 项为 `warn`，其余为 `info`。`findings[]` 带 `scope` / `entity_key` / `name`（优先别名）/ `code` / `severity` / `label`。
- `docker_df` 来自 `GET /system/df`（30 秒缓存），只收敛为 `layers_bytes` / `images_count` / `images_bytes` / `containers_count` / `containers_bytes` / `volumes_count` / `volumes_bytes` / `build_cache_bytes` / `total_bytes`，不落镜像 / 卷名称与路径；Docker 不可用时 `docker_available=false`、`docker_df=null`，目录仍返回系统服务与体检结果（容器部分为空）。
- 容器 inspect 分两层：轮询诊断保持 `_extract_inspect` 白名单（`RestartCount`、`State.OOMKilled`、`State.ExitCode`、`State.StartedAt`、`State.Health.Status`、`HostConfig.RestartPolicy.*`、`Image`、`com.docker.compose.*` 标签、`HostConfig.Memory` / `MemorySwap` / `CpuQuota` / `CpuPeriod` / `CpusetCpus` / `PidsLimit` / `NetworkMode` / `ReadonlyRootfs` / `Privileged`、`Mounts` 数与 `Networks` 数、`Config.Env` 数），**不含 env 值与命令**；管理员打开容器抽屉时 `GET /api/entity/container/<id>` 额外返回 `inspect`（`_extract_inspect_detail`）：`created` / `platform` / `driver` / `image_name` / `env[]`（`{key, value, masked}`，最多 100 项，值截断 200 字符）/ `env_masked_count` / `mounts[]`（`type/source/destination/rw/mode/propagation`，最多 50 项）/ `networks[]`（`name/ip_address/gateway/mac_address`）/ `compose{project, service, version, working_dir, config_files}` / `entrypoint=null`；自定义标签不返回。env 键名匹配 `PASS|PASSWD|PASSWORD|SECRET|TOKEN|KEY|AUTH|CREDENTIAL|COOKIE|PRIVATE|SESSION|DSN|WEBHOOK|DATABASE_URL` 时值固定为 `••••••` 并计入 `env_masked_count`；非管理员响应不含 `inspect`，前端提示仅管理员可见。

### Docker 事件与按需日志

- 事件轮询 `DockerEventWatcher` 每 5 秒调用一次 `GET /events?since=<ts>&until=<ts>&filters={"type":["container"],"event":["start","die","stop","restart","oom","health_status"]}`；首次从当前秒开始、不回放历史；每次只拉有限区间，下次 `since` 取上次 `until - 1` 秒（同秒边界重叠由 LRU 去重），不建立长连接；失败静默降级（同类错误 60 秒最多记一条 debug 日志），不阻塞采样。规范化动作：`health_status` 拆出 `health`（`healthy` / `unhealthy`）并归为健康变化，退出码从事件属性 `exitCode` 读取。
- 事件写入 `system_events`（新增 `docker_start` / `docker_die` / `docker_stop` / `docker_restart` / `docker_oom` / `docker_health`，类型中文标签与严重级别由 `events.py` 统一生成），进入事件回放与概览「最近变化」；`docker_die` / `docker_restart` / `docker_oom` / `docker_health`（仅 `unhealthy`）按事件源提交通知任务，动作名 `docker_*`，通知类别显示「容器事件」；OOM 为故障级，其余为警告级。仅记录模式与通知门槛仍由通知管线决定。
- 按需日志 `GET /api/container/logs?id=<容器 id>&tail=<1–300>`（**仅管理员**，非管理员 403；容器不存在 404；`tail` 越界 400）：通过 `GET /containers/{id}/logs?stdout=1&stderr=1&timestamps=1&tail=…` 读取一次，不落盘、不缓存。响应 `{available, error, container, id, lines[], count, total, masked, truncated}`：`lines` 为字符串数组（最近 `tail` 行）；支持 Docker 8 字节多路复用头（stdout / stderr 合并）与 TTY 原始文本；每行截断 500 字符；脱敏规则覆盖 `password/passwd/pwd/secret/token/api_key/access_key/auth_key/authorization/cookie/session` 后的 `:` / `=` 值、`Bearer` 令牌、URL 中的 `user:pass@`、常见 `sk-` / `ghp_` / `xox?-` 密钥前缀，替换为 `***`；`masked` 为发生脱敏的行数；`truncated` 在行数达到上限时为真。日志失败返回中文原因（不含路径与凭据）。

### 进程历史与时段画像

- `process_history(pid, ts, cpu_pct, mem_bytes, PRIMARY KEY(pid, ts))`（`SCHEMA_VERSION = 4`）：辅助循环每 30 秒记录一次 `top_cpu` 前 10 + 前 8 内存进程（按 PID 去重，≤16 条；受 `collect.process_history` 开关控制，默认开启）；保留 7 天、最多 20000 条，超限按时间裁剪；纳入 `history` 分组与清空 `scope: "history"`，数据占用统计显示「进程历史 · 保留 7 天 · 最多 20000 条」。
- 进程详情 `GET /api/entity/process/<pid>` 追加 `history{pid, hours, points:[[ts, cpu_pct, mem_bytes]], count}`：默认近 24 小时、最多 120 个降采样点（每桶取平均，缺测保留 `null`），样本超过 120 时按时间分桶。
- 时段画像 `GET /api/profile`（近 30 天窗口）：`coverage_hours` / `coverage_days` / `days_needed` / `weekday_ready` / `enough`（至少覆盖 24 小时）/ `hourly[24]` / `weekday[7]` / `compare{hour, baseline_days, enough_samples, baseline_scope, daytype, daytype_label, metrics{cpu, mem, net, disk}}`。**基线口径（0.5.0 起，0.6.10 校准）**：基线取**中位数**而不是均值，避免一次备份尖峰把平时水平拉偏；平时波动范围取 P25–P75（线性插值），指标带 `position`（`above` 高于波动范围 / `within` 范围内 / `below` 低于范围），但**同期样本少于 3 天时 `enough_samples=false` 且 `position=null`，不判异常**；0.6.10 起 `current` / `yesterday` / 基线 / 分位均按 1 位小数四舍五入后再比较并计算 `delta_pct`（界面同为 0.9% 时判 `within`、差值 0.0%，不会误报超出）；基线样本优先取**近 7 天同时段的同类日**（工作日与周末分开，`baseline_scope="same_daytype"`），同类日样本不足 2 个时退回近 7 天全部同时段（`baseline_scope="all"`）。每个小时桶与星期桶返回 `{med, p25, p75, n}`（`hourly` 另带 `samples` 天数，`weekday` 另带 `samples` 条数与 `days` 覆盖天数）；历史覆盖不足 7 天时 `coverage_days < 7`、`weekday_ready=false`、`days_needed = 7 - coverage_days`，前端据此不画「每周规律（周一到周日）」并提示还需天数；数据不足时给出 `reason` 与空数组，不伪造基线。
- 事件回放 `GET /api/replay?period=last_night|today|24h|7d`（省略 `period` 默认 `24h`，其它值 400）：`last_night`（前端显示为「夜间」）为昨天 18:00 至今天 06:00（若当前早于 06:00 则为昨天 18:00 至当前）；`label` 是给人看的区间名（`夜间 18:00 – 06:00` / `今天 00:00 – 现在` / `过去 24 小时` / `过去 7 天`），跨天区间不用「昨晚」这类含糊说法，前端副标题另按 `start` / `end` 渲染绝对日期区间，`today` 为今天 00:00 至当前，`24h` / `7d` 为过去 24 小时 / 过去 7 天；`events` 来自 `system_events.between(start, end, limit=200)`（含类型与级别中文标签），`stats` 来自 `range_summary`（区间 ≤72 小时读分钟表，否则读小时表；给出 `available` / `reason` 与 CPU、内存、温度峰值及网络 / 磁盘累计），`timeline` 为同区间降采样到最多 60 点的负载曲线（`{ts, cpu, cpu_max, cpu_max_ts, mem, temp, net, disk}`）。**时间轴两套 CPU 读数口径不同、不能混用**：`cpu` 是区间平均（画负载曲线用，降采样按桶取平均），`cpu_max` 是区间内的瞬时峰值（结论里的「CPU 最高」用它，取桶内 `cpu_max` 的最大值并记 `cpu_max_ts`）；因为峰值不被平均抹平，**结论里的峰值数在曲线轴上一定标得出来**，不会出现「结论 100% 但曲线最高 88%」的对不上。每条事件附 `metrics`（离事发时刻最近一个采样点，超过 1 小时不附，长区间按采样间隔放宽到 1.5 倍中位间隔；同附 `cpu_max` / `cpu_max_ts`）。`summary` 为结构化结论：`headline`（一句人话结论，如「过去 24 小时：CPU 最高 31.9%（23:00），平均 1%；没有记录到系统事件。」）、`lead`（`{label, value, at, sub}`，`label` 为「CPU 最高」，整数值不带小数尾巴）、`peak_ts` 与 `peak_event`（峰值 ±30 分钟内的事件，告警类优先）；0.4.0 的 `narrative` 字段已移除。

### 关注对象与别名

- `config.json` 升 `config_version = 4`：新增 `watchlist`（对象 key 数组，最多 100 项，自动去重）、`aliases`（对象 key → 别名，最多 100 项，别名去首尾空白、最多 32 字符、禁止换行 / 制表符 / 控制字符）、`ignored_services`（0.6.20，默认 `[]`，systemd 服务单元名数组，最多 100 项、去空白去重，`UNIT_NAME_RE = ^[A-Za-z0-9_.@:\\-]{1,160}$` 校验；只影响 `judgment` 留意与概览「值得关注」，不改变 `services.failed_items` / `failed_count` 与体检 `services_failed` 的真实失败数量）、`collect.process_history`（默认 `true`）与 `collect.wake_hdd`（0.6.0，默认 `false`，机械硬盘休眠保护见「机械硬盘休眠保护」）。对象 key 格式限定 `^(disk|container|service|process):[A-Za-z0-9_.:@\-]{1,120}$`（`ENTITY_KEY_RE`）；不合法类型、空值、超长、非数组 / 非对象一律拒绝并给出中文错误。
- 关注 / 别名的写入沿用管理员 `PUT /api/settings`（非管理员 403）；读接口（`/api/catalog`、`/api/snapshot` 的 `settings`、实体详情）对所有登录用户返回当前关注列表与别名，仅用于本机展示，不影响实际对象名称与系统配置。

### 一键体检

- `GET /api/healthcheck`（所有登录用户）由快照的 `judgment`、`capabilities` 与统计合成：`level` / `label` / `statement` / `pending_count` / `watch_count` / `todo`（≤3）/ `watch`（≤5）/ `blind_spots` / `checks[]`（能力项状态）/ `actions[]`（由待办与留意去重生成的跳转动作，盲区存在时追加「查看能力与限制」）/ `metrics{cpu_pct, mem_pct, storage_pct, temp_cpu, containers_running, containers_total, services_count, services_failed}` / `coverage{first_sample_ts, monitored_seconds}` / `version`。`share_text` 为纯文本摘要，**不含主机名、IP、序列号**，末尾固定写「由 脉搏 Maibo 在本机生成，不含主机名 / IP / 序列号。」；待办或留意列表被截断时补「另有 N 项需要处理，请在告警页查看全部。」「需留意：… 等共 N 项」；快照仍在加载时返回 `loading: true`。

## 端口与服务口径

- `read_listening_ports()` 解析 `/proc/net/{tcp,tcp6,udp,udp6}` 的 uid 列，并输出 `uid`、`user`（`/etc/passwd` 映射，失败回退 uid）、`pid` / `process`（同账号可达）、`container`（Docker 映射）与可选 `unit`（`systemctl list-sockets`）。
- 前端按 `(port, proto)` 聚合监听地址，计数「N 个端口 · M 条监听」；常见用途字典包含 22 / 53 / 80 / 111 / 137–139 / 443 / 445 / 548 / 1900 / 2049 / 5353 / 5432 / 5666 / 3306 / 6379 / 49152–65535 等，措辞为「常见用途，非占用者断言」，未收录写「未收录的端口」。
- 端口按常见用途归为 7 类并用固定颜色区分：远程管理 / 网页服务 / 文件共享 / 数据库 / 系统与网络 / 容器服务 / 其它与动态；类别只作解释。
- 端口实体接口 `GET /api/entity/port/<proto>:<port>` 返回监听地址、协议、归属层级（容器 / 进程 / 系统账号 / 未识别）、常见用途与关联容器 / 进程；无 pid 时说明「系统服务，应用账号无权查看进程名」，不暴露内部路径或命令。
- 服务 / 端口 / 容器列表不截断，返回真实总数；前端超长列表可「显示更多（每次 +50）」。

## 本机数据占用统计

| 项 | 口径 |
| --- | --- |
| 接口 | `GET /api/data/stats`（只读；实时读取应用自己的 SQLite 与运行日志大小） |
| 返回结构 | `engine`（SQLite）/ `journal_mode` / `dbstat` / `totals{bytes, db_bytes, wal_bytes, shm_bytes, log_bytes, log_files}` 与 `groups`（`history`：`samples` / `minutes` / `hours` / `days` / `sensor_minutes` / `sensor_hours` / `process_history` / `meta`；`alerts`：`alert_events` / `alert_daily` / `alert_reads` / `alert_acks` / `alert_snoozes`；`events`：`system_events`；`notify`：`notify_log` / `notify_jobs`），每表含 `key` / `label` / `retention` / `rows` / `bytes` / `first_ts` / `last_ts` |
| 清空范围 | `POST /api/data/clear` 接受 `scope: history\|alerts\|events\|notify`（仅管理员）：`history` 同时清进程历史；`events` 只清 `system_events` 并刷新前端「最近变化」；`notify` 清空 `notify_jobs` 与 `notify_log` |
| 隐私边界 | 不返回任何绝对路径 |
| 表大小 | 取自 SQLite `dbstat` 虚表（索引页并入所属表）；该扩展不可用时 `dbstat=false`、各表 `bytes` 为 `null`，界面不显示字节也不估算 |
| 总占用 | `totals.bytes` = 数据库主文件 + `-wal` + `-shm` + 运行日志（`app.log` 及最多 3 份轮转 `.1`–`.3`）大小之和 |
| 错误处理 | 数据库读取失败返回 500「读取数据统计失败」，界面显示显式错误与重试 |

## 权限与平台边界

- **真机已验证边界**：SMART 在商店版 `run-as=package` 下无法读取，界面如实显示「— · 需要系统权限」；`join-groups` 只保留 `docker`（只读容器引擎），不保留无效的 `disk` 组，商店版不引入 sudo / setuid / setcap / root。
- **特权版（仅 GitHub 手动安装）**：独立包名 `com.silasspace.maibo.priv` 与独立账号 `maibo_priv`；`run-as=root` 只用于生命周期脚本，先启动 root 只读助手（`${TRIM_PKGVAR}/priv.sock`，`root:应用组` `0660`，校验连接方 UID，仅 `ping` / `smart`，固定 `smartctl` 参数，4 秒超时与输出上限，无 shell、不监听网络），再用 `runuser` 将 Web 与采集服务降为 `maibo_priv`。助手启动失败或不可达时只记日志并回退普通读取，能力项显示「特权采集 · 未就绪」；`/api/snapshot` 带 `privileged` 布尔标记。真机助手读取、Socket 权限与休眠盘表现待确认。
- 风扇转速由 fnOS 内部管理，不接入内部接口；无权限的端口归属按系统账号或未识别展示。
- Docker 不可用时容器入口与页面保留，并说明已在设置中关闭或读取不可用；容器引擎失败日志按「同类 + 同消息」60 秒最多一条 warning 节流，错误状态变化立即记录，恢复时记一条 info。
- 日志轮转：启动期检测到应用已运行时不轮转正在写入的日志；运行期仅在 stderr 指向日志文件时启用（dev / 测试不启用）。
- 权限说明弹框、存储页与设置中的 SMART 说明使用平台权限边界的如实说明；不承诺普通应用账号可读 SMART，也不虚构系统级授权入口。

## 暂不支持 / 不做

| 项 | 状态 | 原因 |
| --- | --- | --- |
| 进程级磁盘 IO | 不做 | `/proc/[pid]/io` 需 root；容器应用级读写见上表，宿主机进程级不读取 |
| 进程级网络 | 不做 | 需额外权限，无标准接口 |
| GPU 利用率 / 显存（NVIDIA，及部分需要特权的驱动） | 暂不支持 | 无无特权 sysfs 读数；不引入 NVML / nvidia-smi |
| AMD NPU 利用率 | 暂不支持 | 需特权 DRM ioctl，不引入 |
| fnOS 内部 GPU / NPU 接口（`appcgi.resmon.gpu` / `npu`） | 不做 | 未经官方文档确认，不调用 |
| UPS · 电池 | 未检测到 | 当前不包含；接入后作为条件页显示 |
| 公网 IP | 不做 | 仅本机监控，不依赖外部网络 |
| CPU P/E 核心分区 | 不做 | 本机同构核 |
| 内存「联动 / 被压缩」 | 不做 | 非 Linux 概念 |
| 存储按内容分类 | 不做 | 需遍历目录，代价高 |
| fnOS 自定义卷名、物理盘位编号 | 拿不到 | 内部数据库与机箱映射未公开；界面统一用「存储空间 N（/volN）」 |
| Btrfs scrub 状态 | 待验证 | `btrfs scrub status` / ioctl 可能需权限，当前未接入 |
| 自动坏道扫描 / SMART 自检 | 不做 | 耗时长、增加盘负载且需特权；由 SMART 计数与「硬盘健康」告警承担 |
| SMART 只读特权方案 | 仅特权版 | 商店版不引入 root / sudo / setuid / setcap；仅 GitHub 手动安装的特权版（`package-priv/`，`com.silasspace.maibo.priv`）经 root 生命周期启动的最小只读助手执行固定参数 `smartctl`，不提交应用中心 |
| 手动导入 SMART | 不做 | 不提供手工粘贴或导入路径，继续等官方只读接口（D8） |
| xlsx / PDF 导出 | 不做 | 0.2.0 只提供告警与历史聚合的 CSV 导出（D6） |
| 周报 / 每周体检 / 本周打扰小结 | 延后 | 依赖更长的历史与权限数据积累，整项延后（D7） |
| 免打扰时段 / 通知按对象或规则分组 | 后续 | 0.3.0 已交付飞书 / 邮件 / 通用 Webhook 多渠道通知（默认关闭，D10）；免打扰时段与分组通知留后续规划 |
| 企业微信 / 钉钉 / Bark / Telegram 预设、短信 / 电话 / 微信个人号 / QQ 官方机器人 | 暂不做 | 通用 Webhook 可覆盖其它平台；短信 / 电话 / 个人号 / QQ 官方机器人不做 |
