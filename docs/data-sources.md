# 数据源与能力矩阵

说明每个展示字段从哪里来、需要什么权限、当前状态如何，以及告警规则与平台限制。实现与「设置 → 传感支持」面板以此为准。

## 状态定义

| 状态 | 含义 |
| --- | --- |
| 可用 | 只依赖 `/proc`、`/sys`、`statfs` 等系统接口，普通应用账号可读 |
| 需要权限 | 工具或接口存在，但 `run-as=package` 当前无权读取；字段显示「— · 需要系统权限」 |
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
| CPU 使用率（合计 / 每核 / 用户 / 系统） | `/proc/stat` | 可用 |
| 进程列表 / 进程内存合计 | `/proc/[pid]/{stat,status,statm}` | 可用；CPU 列表保留有内存占用的进程，前 15 项；进程内存合计 `processes.mem_total_bytes` 供概览环形图作分母；进程 CPU 上限按逻辑核数 ×100%，多核进程可超过 100% |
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

### 温度口径

- ACPI `acpitz` / `thermal` 温区隐藏，仅保留其风扇读取；真实 Super I/O 主板芯片（`nct*` / `it87*` / `f71*` / `w83*` / `asus*` / `gigabyte*` / `ec_sensors*`）归类 `board`，首项或无标签 / `SYSTIN` 显示「主板」，其余「主板 · 通道」，无芯片则不显示主板。
- 默认阈值（可在设置中覆盖）：CPU 封装 ≥ 90°C 持续 3 分钟；机械硬盘 ≥ 45 / ≥ 55°C、SATA 固态 ≥ 60 / ≥ 70°C、NVMe ≥ 70 / ≥ 80°C（留意 / 告警），持续 5 分钟。界面全站超温标红读取同一生效规则；GPU / NPU 复用 CPU 阈值作显示上限，不新增后端告警。
- 网络展示口径：聚合主接口（bond / bridge）与从属口都列出，但总速率、在线接口数、开机累计与「最忙的接口」只统计聚合主接口和独立网卡。

## 可选采集（设置 → 采集 可关）

| 字段 | 来源 | 状态 | 说明 |
| --- | --- | --- | --- |
| 硬盘温度 | `/sys/class/hwmon/*`（NVMe 驱动 / `drivetemp`） | 可用 | 读到才显示，读不到显示「—」；部分桥接硬盘不返回温度 |
| 硬盘 SMART 健康 / 寿命 / 坏道计数 / 通电时长等 | `smartctl -j -n standby -H -A -i /dev/<disk>`（只读、异步、60 秒缓存、4 秒超时） | 需要权限 | 真机已验证边界：Linux 非 root 被内核拦截 ATA 透传（需 CAP_SYS_RAWIO），NVMe 管理命令需 CAP_SYS_ADMIN；`join-groups: disk` 无法解锁 SMART，故只保留 `docker` 组。只有拿到实质数据（`smart_status`、属性表或 NVMe 日志任一）才 `ok:true`，全空不报成功。失败原因分为「需要系统权限 / 休眠中（未唤醒）/ 读取超时 / 无法打开设备」，解析器对退出位 4（SMART / ATA 命令失败）且无实质数据归类「需要系统权限」。存储表 / 抽屉 / 计数在不可读时显示「— · 需要系统权限」，不凭空列。ATA 5/187/197/198/199、NVMe `percentage_used` / `available_spare` / `unsafe_shutdowns` / `power_cycles` / `media_errors` / `critical_warning` / `data_units_read` / `data_units_written` 等字段有夹具测试。 |
| 风扇转速 | `/sys/class/hwmon/*/fan*_input` | 未读到 | 真机 hwmon 无 fan 输入；fnOS 的风扇转速由平台内部管理、不在 sysfs，本应用不接入内部接口；读到时显示 RPM 与传感页风扇面板，否则显示「—」并说明原因 |
| GPU 型号 / 驱动 / 利用率 / 显存 / 温度 / 频率 / 设备明细 | `/sys/class/drm/card*`、`/sys/bus/pci/devices/*`、`/sys/class/hwmon/*`、`/proc/driver/nvidia/gpus/*/information` | 部分可用 | 只读 sysfs，不打开设备节点、不调用 NVML / nvidia-smi。AMD 780M 已验证；Intel 用 `rc6_residency_ms` / gtidle 估算，NVIDIA 无 sysfs 利用率 / 显存读数时显示「—」加说明；无设备时页面提示不支持。详情接口 `api/entity/gpu/<index\|pci>` |
| NPU 型号 / 驱动 / 利用率 / 内存 / 温度 / 频率 / 设备明细 | `/sys/class/accel/accel*`、`/sys/bus/pci/devices/*`（class 0x1200，排除 QAT / DLB / IAA）、`/sys/class/hwmon/*` | 待真机验证 | 真机无 NPU；Intel 用 `npu_busy_time_us` 差分等字段，AMD amdxdna 仅静态信息（利用率需特权 ioctl，显示「—」）；详情接口 `api/entity/npu/<index\|pci>` |
| 容器列表 / 状态 / CPU / 内存 / 累计网络 / 创建时间 / 线程 / 端口映射 | Docker Engine API over `/var/run/docker.sock`（只读 GET：`/version`、`/containers/json`、`/containers/{id}/stats`）+ cgroup 文件 | 可用 | 包用户需 `docker` 组权限，否则容器页不出现；累计网络取 `net_rx` / `net_tx` |
| 容器磁盘读写 | Docker stats 的 `blkio_stats.io_service_bytes_recursive`；`DockerPoller` 每 5 秒按相邻累计值差分得到 `disk_read_mbps` / `disk_write_mbps` | 可用（夹具验证） | 无该字段时为 `null`，界面显示「当前容器环境没有提供磁盘读写统计」，不伪造 0；首次采样速率为 `null` 显示「—」；仅运行中容器 |
| Wi-Fi 信号 / SSID / 链路速率 | `/proc/net/wireless`、`/sys/class/net/<if>/speed` | 待真机验证 | 真机检测到无线网卡但未连接；取不到时不显示 SSID |

## 存储口径

- **单盘判定**：fnOS 把独立硬盘所在的存储空间挂成单成员 mdadm 阵列（`/proc/mdstat` 显示 `raid1` 与 `md0`）。后端保留 `level` / `raid_disks` 原值，另给 `single_disk`（`level == raid1` 且成员数 ≤ 1）与 `raid_label`（单盘 →「单盘」，否则「RAID N」）。前端按 `raid_label` 呈现，单盘不出现 RAID 字样与 md 阵列名。
- **槽位**：md 槽位是阵列内编号，不是硬盘背板物理槽位。仅成员数 ≥ 2 时下发并显示「阵列槽位 N」；单盘不下发、不显示。
- **阵列摘要**：成员数 = `raid_disks`，在线数 = `active_disks`；界面文案「N 块成员 · M 块在线」。
- **应用磁盘读写**：容器逐项来自 Docker 块设备统计；末行「系统与其它进程（估算）」= 全部物理磁盘读写合计（`/proc/diskstats` 口径）− 容器合计，属差额估算，界面标注「估算」。宿主机逐进程 `/proc/<pid>/io` 需 root，本版本不读取、不伪造。
- **容量十进制**：全站容量与内存按 `1 GB = 1000³ B` 换算（与硬盘厂商标称及 `MemTotal` 口径一致）；16 GB 机器（`MemTotal = 16018812928` B）显示「16 GB」；速率类单位（MB/s 等）不变。

## 历史与聚合

- SQLite 存于 `TRIM_PKGVAR/maibo.db`（WAL 模式）。保留期：`samples` 原始 1 秒 × 48 小时 → `minutes` 1 分钟 × 30 天 → `hours` / `days` × 1 年；逐传感器温度另存 `sensor_minutes`（1 分钟 × 48 小时）与 `sensor_hours`（1 小时 × 1 年），字段 `ts, label, kind, avg, min, max, cnt`（主键 `ts + label`）。
- 查询范围 `1h` / `24h` / `7d` / `30d` 各返回 40 桶；`/api/history` 额外返回 `sensor_series`（按标签：`kind`、40 桶 `values`、`stats{avg,max,min,points}`；1h / 24h 读分钟表，7d / 30d 读小时表，按 `cnt` 加权平均）。
- **传感分钟持续落盘**：`History.record()` 在写入采样后同一次持锁内累计传感器分钟桶并调用 `_persist_sensor_minutes(ts)`。当前分钟首次遇到立即写入，之后每 `SENSOR_PERSIST_SEC`（5 秒）upsert 一次；跨分钟立即定稿上一分钟并移出内存 pending（rollup 仍兜底）。写库失败回滚后保留内存累计，等下一次写入或 rollup 重试。`clear_all()` 同步重置 pending 与写入状态。
- **重启续写合并**：`_sensor_pending_for(bucket)` 首次遇到某分钟时，从 `sensor_minutes` 读回已落盘行还原为累计值，再与新采样加权合并写回，因此重启后同一分钟不覆盖旧样本、也不丢整分钟。
- **1h 桶完整校验**：`_sensor_series()` 处理 1h 时把查询起点 floor 到分钟取数（首桶包含边界分钟），按标签记录库中出现的分钟集合；每个 90 秒桶从 `floor(b0/60)*60` 逐分钟检查到 `b1`，缺任一分钟该桶为 `null`；`values` 与 `stats` 只统计完整桶。24h / 7d / 30d 保持按 `cnt` 加权平均。缺测以 `null` 表示，前端按断线渲染。
- 新装后 7 天 / 30 天汇总在数据积累足够前显示「—」；容量趋势（增长率 / 预计写满天数）30 秒缓存，至少 3 点且跨度 ≥ 10 分钟才给出。
- 清空历史采样同时清理 `samples` / `minutes` / `hours` / `days` / `sensor_minutes` / `sensor_hours` 与 `meta` 中的 `first_sample_ts`、累计观测；今日统计与累计观测从当前重新开始。日聚合支持缺失多天补跑。

## 告警规则与处置

### 内置规则

| 规则 | 判定 | 默认严重程度 |
| --- | --- | --- |
| CPU 温度过高 | CPU 封装温度 > 90°C，持续 3 分钟；设置中附通用建议 | 严重 |
| CPU 占用超过 | 单个容器 / 进程 CPU > 1 个核（100%），持续 10 分钟 | 警告 |
| 内存不足 | 可用内存 < 5%，持续 5 分钟 | 严重 |
| 写入磁盘 | 10 分钟内累计写入 ≥ 5 GB | 警告 |
| 发送或接收 | 10 分钟内累计发送或接收 ≥ 1 GB | 警告 |
| 硬盘温度 | 单盘两档：HDD ≥ 45 / ≥ 55°C、NVMe ≥ 70 / ≥ 80°C、SSD ≥ 60 / ≥ 70°C（留意 / 告警），持续 5 分钟；留意升告警时更新同一事件 | 警告（达告警档升为严重） |
| 存储空间容量 | 单个卷（含系统盘）≥ 85% 留意 / ≥ 95% 告警，持续 5 分钟 | 警告（达告警档升为严重） |
| 阵列降级 | 任一 md 阵列降级或成员故障，立即记录；持续期间不重复 | 故障 |
| 硬盘健康 | 单块盘（SMART 可读时）健康失败，或重映射 / 待映射 / 离线不可修正 / 报告不可修正 / 介质错误 / 严重警告任一 > 0，立即记录；同盘每小时最多 1 条；恢复后自动结束；SMART 不可读不误报 | 故障 |

严重程度为展示层分级（故障 `critical` / 严重 `severe` / 警告 `warning`），管理员可在设置中覆盖；默认分级见上表，规则级默认定义在 `rules.py`。分级不改变触发阈值、冷却与记录逻辑。

- 窗口规则使用 `GB = 1000 ** 3`（与全站十进制容量口径一致），告警详情中的字节数按十进制格式化。
- 同一规则（按对象）每小时最多记录 1 次；`cpu_high` 按进程 / 容器主体独立冷却；事件保留近 1 年（365 天）、最多 5000 条；应用启动时把遗留的「持续中」事件标为已结束。
- 规则覆盖只保存与默认值的差异并做范围 / 跨字段校验（如 `warn < crit`）；规则名与事件标题统一，读取旧库时按规则归一化历史标题（如「写入磁盘量突增」→「磁盘写入量突增」）。

### 四态处置与稍后提醒

- 事件生命周期：`ongoing` 持续中 / `resolved` 已恢复。处置状态为第二维度：`pending` 待处理 / `watching` 长期关注 / `handled` 已处理 / `recovered` 已恢复。判定优先级：`status='resolved'` → 已恢复；否则 `ack_state='handled'` → 已处理；`ack_state='watching'` → 长期关注；否则待处理。旧值 `dismissed` / `pinned` 仍被接口接受并映射为已处理 / 长期关注。
- 处置落库 `alert_acks(event_id, state, updated_at, updated_by)`；稍后提醒落库 `alert_snoozes(event_id, until_ts, created_at)`，**不改处置状态**，只推迟下一次打断；允许时长固定三档 30 / 120 / 1440 分钟（30 分钟 / 2 小时 / 明天）。
- `handled` / `watching` / `snoozed` 都会写入 `alert_reads`；`cleared` 只清处置与稍后提醒，不伪造已读。
- `pending_count`（需要处理 N）= 持续中 + 未处置（既非已处理也非长期关注）+ 未处于未过期的稍后提醒；稍后提醒到期自动重新计入。
- `recently_recovered`（恢复回音）= 最近 180 秒内结束的事件，最多 5 条，按结束时间倒序，附 `duration_seconds` 与严重程度；前端首次快照静默登记，之后新出现的恢复才提示。
- 主动作映射由前端按规则执行，不改变处置状态：阵列降级 → 存储页定位该阵列；硬盘健康 / 硬盘温度 → 该盘详情抽屉；存储空间容量 → 定位该空间；温度过高 → 传感页；内存不足 → 内存页；CPU 占用 → CPU 页；磁盘写入 → 存储页；网络收发 → 网络页；其余 → 告警页。
- 清理告警记录同时清理 `alert_events` / `alert_daily` / `alert_reads` / `alert_acks` / `alert_snoozes`；每日聚合重建时清理孤儿稍后提醒。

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
| 返回结构 | `engine`（SQLite）/ `journal_mode` / `dbstat` / `totals{bytes, db_bytes, wal_bytes, shm_bytes, log_bytes, log_files}` 与 `groups`（`history`：`samples` / `minutes` / `hours` / `days` / `sensor_minutes` / `sensor_hours` / `meta`；`alerts`：`alert_events` / `alert_daily` / `alert_reads` / `alert_acks` / `alert_snoozes`），每表含 `key` / `label` / `retention` / `rows` / `bytes` / `first_ts` / `last_ts` |
| 隐私边界 | 不返回任何绝对路径 |
| 表大小 | 取自 SQLite `dbstat` 虚表（索引页并入所属表）；该扩展不可用时 `dbstat=false`、各表 `bytes` 为 `null`，界面不显示字节也不估算 |
| 总占用 | `totals.bytes` = 数据库主文件 + `-wal` + `-shm` + 运行日志（`app.log` 及最多 3 份轮转 `.1`–`.3`）大小之和 |
| 错误处理 | 数据库读取失败返回 500「读取数据统计失败」，界面显示显式错误与重试 |

## 权限与平台边界

- **真机已验证边界**：SMART 在 `run-as=package` 下无法读取，界面如实显示「— · 需要系统权限」；`join-groups` 只保留 `docker`（只读容器引擎），不保留无效的 `disk` 组，不引入 sudo / setuid / setcap / root。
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
| 蓝牙 · 声效 | 不做 | NAS 无此硬件 |
| 风扇控制 · 蜂鸣器 | 不做 | 写操作，不在监控范围内 |
| 公网 IP | 不做 | 仅本机监控，不依赖外部网络 |
| CPU P/E 核心分区 | 不做 | 本机同构核 |
| 内存「联动 / 被压缩」 | 不做 | 非 Linux 概念 |
| 存储按内容分类 | 不做 | 需遍历目录，代价高 |
| fnOS 自定义卷名、物理盘位编号 | 拿不到 | 内部数据库与机箱映射未公开；界面统一用「存储空间 N（/volN）」 |
| Btrfs scrub 状态 | 待验证 | `btrfs scrub status` / ioctl 可能需权限，当前未接入 |
| 自动坏道扫描 / SMART 自检 | 不做 | 耗时长、增加盘负载且需特权；由 SMART 计数与「硬盘健康」告警承担 |
| SMART 只读特权方案（root / sudo / setuid） | 不做 | 违反 `run-as=package` 边界 |
| 导出 CSV | 不做 | 当前版本不提供 |
