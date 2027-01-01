# 架构

Maibo 是一个单进程的 Python 服务加零构建静态前端，运行在飞牛 fnOS 的统一网关之后，面向单台 NAS 提供本机系统监控。

## 总览

```text
浏览器
  │  /app/com-silasspace-maibo
  ▼
fnOS 统一网关（注入 X-Trim-* 身份头）
  │  Unix Socket: ${TRIM_APPDEST}/app.sock
  ▼
server.py ── 静态文件（package/app/www/）+ /api/*
  │
  ├── Monitor（engine.py）
  │   ├── maibo-sample     每秒采样：CPU / 内存 / 磁盘 / 网络 / 温度 / GPU / NPU
  │   ├── maibo-aux        端口 / socket 单元 / 系统服务 / 进程趋势
  │   ├── maibo-rollup     历史聚合（启动 15 秒后每 30 秒）
  │   ├── DockerPoller     每 5 秒读取容器列表与 stats
  │   ├── DockerEventWatcher  每 5 秒有限拉取容器事件
  │   ├── AlertEngine      规则判定、事件与处置状态
  │   └── SystemEvents     系统事件（告警触发 / 恢复、意外重启、阵列变化、容器事件）
  ├── History（history.py）    本机 SQLite：原始采样、分钟 / 小时 / 日聚合、逐传感器温度、进程历史
  ├── judgment.py              答案层结论（状态 / 待办 / 最近变化 / 盲区）
  └── SettingsStore（config.py）config.json 设置与规则覆盖
```

前端运行时仍是 `index.html` + `maibo.css` + `maibo.js` 三个静态文件，没有打包器：`maibo.js` 由 `frontend/src/*.js` 分片经 `scripts/build_frontend.py` 按 `frontend/manifest.json` 声明的顺序纯文本拼接生成（产物提交入库，preflight 校验新鲜度）；界面字体全部同源内置在 `www/fonts/`（Nunito / Noto Sans SC / JetBrains Mono 三款 woff2 与三份 OFL 许可文本），不依赖 CDN。通过 `/api/snapshot` 轮询实时快照，按需请求历史、告警、通知、设置与实体详情。默认仅本机：SQLite 与日志写入应用自己的 `TRIM_PKGVAR`，设置与通知凭据写入 `TRIM_PKGETC`；只有管理员开启外部通知渠道后，才会访问对应渠道地址。

## 目录结构

```text
maibo/
├── package/                 fnOS 应用包（只放会被 fnpack 打进 FPK 的内容）
│   ├── manifest             应用清单与版本
│   ├── app/
│   │   ├── server.py        HTTP 服务、静态文件、网关接入、API
│   │   ├── maibo/           后端模块
│   │   └── www/             前端静态文件（index.html / maibo.css / maibo.js〔生成产物〕/ fonts/ / logo.png）
│   ├── cmd/main             生命周期脚本（start / stop / status）
│   ├── config/              privilege / resource 声明
│   ├── ui/                  应用中心入口配置与图标
│   ├── wizard/              安装向导配置
│   └── LICENSE
├── package-priv/            特权版覆盖层（独立包名，仅 GitHub Release 手动安装）
│   ├── manifest             特权版清单（com.silasspace.maibo.priv）
│   ├── app/
│   │   ├── priv_boot.py     服务入口：先安装运行时补丁再启动 server.main()
│   │   ├── maibo/           priv_helper.py（root 只读 SMART 助手）与 priv_patch.py（SMART 桥接 / 能力项 / snapshot 标记）
│   │   └── ui/config        特权版入口（/app/com-silasspace-maibo-priv）
│   ├── cmd/                 生命周期（root 启动助手 → runuser 降权启动服务）、升级与卸载回调
│   └── config/privilege     run-as=root（仅生命周期）+ maibo_priv + docker
├── frontend/                前端源码（manifest.json 声明分片拼接顺序）
│   └── src/                 语义命名分片（*.js 按 manifest 顺序拼接生成 package/app/www/maibo.js）
├── scripts/                 build_frontend / preflight / package / store_shots
├── tests/                   入库回归测试（可独立运行）
├── tools/                   图标生成等本地辅助脚本
└── docs/                    架构、数据源、界面、开发与路线图
```

`dist/` 与 `design/` 仅本地存在并在 `.gitignore` 中排除：构建产物与旧原型不随仓库发布。

## 后端模块

| 模块 | 职责 |
| --- | --- |
| `server.py` | Unix Socket HTTP 服务（本地调试为 `127.0.0.1`）；网关路径前缀剥离、身份读取、API 路由、静态文件、CSP 与安全响应头、日志轮转 |
| `maibo/config.py` | `TRIM_*` 路径解析、本地调试路径、设置读写与校验（`refresh_interval`、采集开关含 `wake_hdd` / `process_history`、`alert_profile`、`theme`（`light` / `dark`，默认 `light`）、`rule_overrides`、`watchlist` / `aliases`、`notify`、`config_version`），凭据文件路径 `notify-secrets.json` |
| `maibo/collectors.py` | 系统数据采集：CPU（含每核频率 / 调频策略、物理核线程拓扑与核心类型）、内存、进程列表与归组（容器 / systemd 服务 / 内核线程 / 同名程序，按需全部进程与父子详情）、磁盘与阵列（含只读挂载 / 成员错误 / 一致性差异、机械盘电源状态与休眠跳过）、网络、温度传感器、GPU / NPU、端口、systemd 服务与失败单元、SMART |
| `maibo/engine.py` | `Monitor` 调度采样、辅助线程、滚动缓存、能力项与快照组装（含 `judgment`）、事件回放 / 时段画像、服务目录与体检、容器日志 / 配置详情、告警引擎、系统事件与通知任务接线 |
| `maibo/docker_client.py` | 只读 Docker Engine API 客户端、5 秒容器轮询器与 `DockerEventWatcher`（容器列表、stats、端口映射、诊断字段白名单、网络速率差分、容器事件有限拉取、按需 inspect 与日志读取） |
| `maibo/history.py` | SQLite 历史库、多级聚合、逐传感器温度聚合、进程历史（7 天 / 最多 20000 条）、保留期裁剪、清理与损坏库隔离 |
| `maibo/events.py` | 系统事件表 `system_events`（告警触发 / 升级 / 恢复、意外重启、阵列状态变化、Docker 容器 start / die / stop / restart / oom / health_status 事件），保留 365 天 / 最多 1000 条 |
| `maibo/judgment.py` | 生成答案层 `judgment`（状态级别 / 结论句 / 待办 / 留意 / 最近变化 / 盲区），与 `pending_count` 同源 |
| `maibo/rules.py` | 9 条内置告警规则的默认值、字段定义、校验、文案格式化；提醒模式（`quiet` / `standard`）与规则提醒方式（`call` / `record` / `off`） |
| `maibo/alerts.py` | 告警判定、事件生成与恢复、四态处置、稍后提醒、严重程度、仅记录冷却（6 小时）、通知已读、年度/月度计数 |
| `maibo/exports.py` | 告警与历史聚合 CSV 导出（UTF-8 BOM、首行范围元数据、公式注入防护、行数上限：告警 5000 / 历史 50000） |
| `maibo/notify.py` | 多渠道通知：渠道配置校验（`min_severity` / `recovered` / `channels`）、凭据独立文件读写（0600）、飞书一键授权设备流（begin / poll、`tenant_access_token` 内存缓存、open_id 私聊）与群机器人 Webhook（备选）签名、Webhook HMAC、SMTP、任务队列与有限重试、清空代次（epoch）防在途写回、发送记录与清理 |
| `maibo/schema.py` | SQLite 结构版本与幂等迁移（`PRAGMA user_version`，当前 v4：v2 的 `record_only` 列与系统事件表、v3 的通知任务与发送记录表、v4 的进程历史表） |
| `maibo/datastats.py` | 本机 SQLite 与日志占用统计（`GET /api/data/stats`，含 `system_events` / `notify_jobs` / `notify_log` / `process_history`），不返回绝对路径 |

## 运行线程

`Monitor` 启动以下后台线程：

| 线程 | 周期 | 说明 |
| --- | --- | --- |
| `maibo-sample` | 1 秒 | 主采样循环，启动时先预热一次；记录原始采样、进程 / 容器滚动趋势（每 5 秒） |
| `maibo-aux` | 5 / 15 / 30 / 60 秒 | 监听端口、进程 socket inode、服务列表、systemd socket 单元等辅助信息按各自周期刷新；每 30 秒记录 top 进程历史（最多 16 条） |
| `maibo-rollup` | 30 秒 | 把采样归并入分钟 / 小时 / 日聚合表，裁剪过期数据 |
| `DockerPoller` | 5 秒 | 读取容器列表与运行中容器统计；失败时按节流写日志 |
| `maibo-docker-events` | 5 秒 | 有限拉取容器 start / die / stop / restart / oom / health_status 事件并写入系统事件，接入通知；失败静默降级，不建长连接 |
| 告警判定 | 随采样 | 窗口规则、即时规则、事件生命周期与恢复判定 |
| `maibo-notify` | 5 秒 / 提交唤醒 | 读取 `notify_jobs` 待发送任务，向已开启且已配置的渠道发送并写入 `notify_log`；失败按 60 秒 / 5 分钟退避，最多 3 次 |

采样结果缓存在内存中形成最新快照；容器详情滚动趋势在内存中积累，进程 24 小时历史从 `process_history` 持久化读取，其余历史趋势从 SQLite 读取。

## HTTP API

所有 `/api/*` 请求都要求网关注入的身份头：`X-Trim-Userid`、`X-Trim-Username`、`X-Trim-Isadmin`。本地调试（`MAIBO_DEV=1`）自动视为管理员 `dev`。写接口（设置 / 规则 / 通知 / 告警处置）与清理接口做管理员校验，非管理员返回 403 中文提示；通知配置、发送测试与发送记录仅管理员（非管理员 `GET /api/notify` 只返回 `{admin:false}`）；通知已读、读取与 CSV 导出对所有登录用户开放；非管理员读取进程详情时命令行参数被省略。

| 方法与路径 | 用途 |
| --- | --- |
| `GET /api/snapshot` | 最新完整快照（系统、硬件、容器、服务、端口、告警摘要、`judgment` 答案层等；`settings` 剔除 `notify`） |
| `GET /api/history?range=1h\|24h\|7d\|30d` | 主指标历史桶与 `sensor_series`（含 `coverage_seconds` / `range_seconds` / `enough`） |
| `GET /api/history/export?granularity=minute\|hour\|day` | 历史聚合 CSV 导出（所有登录用户） |
| `GET /api/alerts?days=&limit=&offset=&date=&month=&year=&rule=&call=1` | 告警记录与筛选（`call=1` 仅看主动提醒；支持分页与按日 / 月 / 年 / 规则过滤） |
| `GET /api/alerts/export?days=&month=&year=&rule=&call=1` | 告警记录 CSV 导出（按当前筛选，最多 5000 行） |
| `GET /api/alerts/heatmap?year=` | 年度告警日历数据（每日计数、严重程度、监测 / 未来标记） |
| `GET /api/events?limit=&since=` | 系统事件时间线（告警触发 / 升级 / 恢复、系统重启、阵列状态变化、Docker 容器事件） |
| `GET /api/replay?period=last_night\|today\|24h\|7d` | 事件回放（省略默认 `24h`）：结论、时间轴（含区间瞬时峰值）、汇总与事件列表 |
| `GET /api/profile` | 时段画像：按小时 / 星期分桶的中位数与 P25 / P75 区间、同类日对比与样本覆盖（`days_needed` / `weekday_ready` / `enough_samples`） |
| `GET /api/healthcheck` | 一键体检报告数据（结论、关键指标、待办、留意、盲区、建议动作与可复制摘要；不含主机名 / IP / 序列号） |
| `GET /api/notifications?limit=&offset=` | 通知列表与未读数 |
| `POST /api/notifications/read` | 标记通知已读（`ids` 或 `all`，所有登录用户） |
| `POST /api/alerts/state` | 告警处置：`handled` / `watching` / `snoozed` / `cleared`（仅管理员） |
| `GET /api/notify` | 通知配置、渠道 `configured` / 标志位（含 `app_set` / `open_id_set` / `brand` / `mode`）与保留策略（管理员；非管理员只返回 `{admin:false}`） |
| `PUT /api/notify` | 保存通知配置与凭据（`config` / `secrets` / `clear_secrets`，仅管理员；凭据不回显） |
| `POST /api/notify/test` | 对指定渠道发送测试消息（`channel` = `feishu` / `email` / `webhook`，仅管理员） |
| `GET /api/notify/log?limit=&offset=&channel=&result=` | 通知发送记录（`limit` 1–200、`offset`、`channel` / `result` 筛选，返回 `all_total` 与 `latest`，仅管理员） |
| `POST /api/notify/feishu/auth/start` | 发起飞书一键授权设备流，返回授权链接 / 用户码 / 有效期 / 轮询间隔（仅管理员） |
| `GET /api/notify/feishu/auth/status` | 按间隔轮询飞书授权结果；成功后写凭据并启用渠道（仅管理员） |
| `GET /api/processes?sort=&limit=` | 全部进程按容器 / 服务 / 内核线程 / 程序分组（含组汇总与组键，组汇总含组内线程合计 `threads`；`sort` = `cpu` / `mem` / `pid` / `name`；`limit` 截断并回写 `shown` / `truncated`，上限 5000） |
| `GET /api/catalog?df=1` | 服务目录：Compose 项目分组、容器配置体检、系统服务进程组资源；`df=1` 时附带容器引擎占用（镜像 / 容器写入 / 卷 / 构建缓存 / 合计） |
| `GET /api/container/logs?id=&tail=1..300` | 按需读取容器最近日志（默认 100 行，敏感信息脱敏、不落盘、不写日志，仅管理员，非管理员 403） |
| `GET /api/entity/<kind>/<id>` | 实体详情抽屉数据；`kind` 支持 `container` / `process` / `service` / `alert` / `disk` / `iface` / `gpu` / `npu` / `port`；容器 inspect 配置详情仅管理员返回（env 敏感键掩码），进程详情含所属分组 / `group_resources` / 24 小时历史，服务含进程组 `resources`（含 `threads`） |
| `GET /api/capabilities` | 能力清单与数据源状态 |
| `GET /api/data/stats` | 本机 SQLite 与日志占用统计（含系统事件与通知发送分组） |
| `POST /api/data/clear` | 清空历史采样、告警记录、通知已读、系统事件或通知记录（`scope: history\|alerts\|reads\|events\|notify`，仅管理员；进程历史随 `history` 清理） |
| `GET /api/rules` | 规则默认值、当前生效值、字段定义与当前用户是否管理员（含 `mode` / `mode_label`） |
| `PUT /api/rules` | 保存规则覆盖（仅管理员） |
| `GET /api/settings` / `PUT /api/settings` | 读取设置（含 `alert_profiles`；`settings.notify` 对外一律剔除，由 `/api/notify` 单独管理）/ 保存设置（仅管理员；携带 `notify` 返回 400，必须走 `PUT /api/notify`） |
| `PUT /api/settings/theme` | 保存外观主题（请求体只接受 `theme: light|dark`，所有登录用户可写；非法值 / 多余字段 400，成功返回 `{"theme": "..."}`） |
| `GET /api/health` | 健康检查 |

CSV 响应带 `X-Maibo-Rows`、`X-Maibo-Truncated`（`1` / `0`）与 `Content-Disposition` 文件名，UTF-8 BOM 且首行 `#` 写范围、条数、导出时间与时区。

静态文件服务带路径穿越防护，并按后缀设置 MIME（`.woff2` 为 `font/woff2`）；响应附带 `Content-Security-Policy`（`img-src 'self' data:`，其余同源，同源字体无需放开外链）、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer` 与 `X-Frame-Options: SAMEORIGIN`。请求体上限 16 KB，写请求统一关闭连接避免残留字节污染 keep-alive。

## 数据与存储

生产环境只使用 fnOS 注入的 `TRIM_*` 目录：

| 路径 | 内容 |
| --- | --- |
| `${TRIM_PKGETC}/config.json` | 设置（含 `config_version`、`alert_profile`、`theme`、`notify`）与规则覆盖（权限 0600） |
| `${TRIM_PKGETC}/notify-secrets.json` | 通知凭据：飞书应用凭据（`app_id` / `app_secret` / `open_id` / `brand`）与 Webhook 地址 / 密钥、SMTP 账号密码、通用 Webhook 地址与密钥（权限 0600，接口不回显） |
| `${TRIM_PKGVAR}/maibo.db` | 历史、告警、系统事件、通知任务与发送记录、进程历史（SQLite，WAL 模式） |
| `${TRIM_PKGVAR}/app.log` | 运行日志（启动与运行期按 5 MB 轮转，保留 3 份） |
| `${TRIM_PKGVAR}/app.pid` | 进程号（生命周期脚本使用） |
| `${TRIM_PKGVAR}/priv.sock` | 仅特权版：root 只读助手的 Unix Socket（属主 `root`、属组应用组、`0660`） |
| `${TRIM_PKGVAR}/priv_helper.log` / `priv_helper.pid` | 仅特权版：助手日志与 pid 记录（pid 文件仅作记录，停止时按 root 属主与命令行识别进程） |
| `${TRIM_PKGTMP}` | 临时文件 |
| `${TRIM_APPDEST}/app.sock` | 网关转发的 Unix Socket |

SQLite 表与保留期：

| 表 | 保留期 | 内容 |
| --- | --- | --- |
| `samples` | 48 小时 | 原始 1 秒采样 |
| `minutes` | 30 天 | 1 分钟聚合（平均 / 峰值 / 最低） |
| `hours` / `days` | 1 年 | 小时 / 日聚合 |
| `sensor_minutes` | 48 小时 | 逐传感器温度分钟聚合 |
| `sensor_hours` | 1 年 | 逐传感器温度小时聚合 |
| `meta` | — | 运行元数据（如累计观测时长、首次采样时间） |
| `process_history` | 7 天、最多 20000 条 | 每 30 秒记录 top 进程（最多 16 条）的 CPU 与内存，随 `scope: history` 清空 |
| `alert_events` | 365 天、最多 5000 条 | 告警事件（`record_only` 标记仅记录） |
| `alert_daily` | 1 年 | 每日告警计数 |
| `alert_reads` | 随事件 | 通知已读状态 |
| `alert_acks` | 随事件 | 处置状态（已处理 / 长期关注） |
| `alert_snoozes` | 随事件 | 稍后提醒到期时间 |
| `system_events` | 365 天、最多 1000 条 | 系统事件（告警触发 / 升级 / 恢复、系统重启、阵列状态变化、Docker 容器事件） |
| `notify_jobs` | 已完成任务 30 天 | 通知发送任务（`job_key` 唯一去重、`delivered` 已送达渠道、`attempts` / `next_attempt_at` / `last_error`） |
| `notify_log` | 365 天、最多 1000 条 | 每次渠道尝试的发送记录（渠道、事件、结果、错误摘要，不含地址与凭据） |

结构版本记在 `PRAGMA user_version`（当前 v4：v2 的 `record_only` 列与系统事件表，v3 的 `notify_jobs` / `notify_log` 表，v4 的 `process_history` 表），启动时按 `schema.py` 幂等迁移，旧库直接升级不丢历史与配置。损坏的数据库在打开时被隔离为 `.corrupt-<时间戳>` 并重建新库，锁等待等临时错误不会触发隔离。

本地调试使用 `MAIBO_DEV=1` 与 `MAIBO_DATA_DIR`，所有路径落在指定目录内，不触碰系统路径；应用自身仍然只读采集 NAS 状态，只写自己的配置、数据和临时目录。

## 权限与运行边界

- `package/config/privilege`：`run-as=package`，应用用户与组为 `maibo`，仅加入 `docker` 组（只读查询容器引擎）。
- 商店包不包含 root 常驻服务、sudo、setuid 或提权助手；`package/config/resource` 只声明 `trim.system.getPlatformConfig` 这一官方 API 范围。
- 默认仅本机：只读取 `/proc`、`/sys`、`statfs`、本地 Docker Socket 等本机接口，不上报遥测；只有管理员在设置 → 通知中开启外部渠道并保存地址后，服务端才会向该渠道发送通知（飞书 / SMTP / Webhook），凭据存 `notify-secrets.json`（0600）且不进入日志。
- 平台权限边界（SMART、风扇、端口归属等）不做绕过，读不到的字段在界面显示 `—` 与原因说明；唯一补充路径是 GitHub 单独分发的特权版（见下）。

### 特权版（`com.silasspace.maibo.priv`，仅 GitHub Release 手动安装）

- 独立包名、独立账号 `maibo_priv`、独立数据目录与网关路径 `/app/com-silasspace-maibo-priv`；不提交应用中心。构建时复制 `package/` 再覆盖 `package-priv/`，并只改写变体 `index.html` 的 `<base href>`，商店包源码与权限配置不变。
- `package-priv/config/privilege` 为 `run-as=root` + `join-groups: ["docker"]`。root 只存在于生命周期脚本：`start` 先把 `TRIM_*` 目录与配置 / 日志 / 数据库属主交还应用账号，启动 `priv_helper.py --socket=$TRIM_PKGVAR/priv.sock --uid --gid`，再用 `runuser -u maibo_priv -- env ... MAIBO_PRIV_SOCKET=... /bin/sh -c 'cd "$TRIM_APPDEST"; echo $$ > "$PID_FILE"; exec python3 priv_boot.py'` 启动 Web 与采集服务（等待 Socket 最多 12 秒）；`stop` 先停服务再停助手。助手启动失败只写日志并按普通读取降级，不阻止服务启动。
- 只读助手只监听本地 Unix Socket（`root:应用组` `0660`，校验 `SO_PEERCRED` 连接方 UID），只接受 `ping` 与 `smart`，设备名须匹配 `[A-Za-z0-9][A-Za-z0-9_.-]{0,31}`，以固定参数 `smartctl -j [-n standby] -H -A -i /dev/<dev>` 调用，4 秒超时、stdout 上限 512 KB、stderr 上限 64 KB，不使用 shell、不写文件、不监听网络。
- 特权版通过 `package-priv/app/priv_boot.py` 安装 `priv_patch`（monkeypatch，不改 `package/` 源码）：设置 `MAIBO_PRIV_SOCKET` 时 `CoreCollector._probe_smart_sync` 经助手逐盘读取 SMART（休眠盘按 `wake_hdd` 跳过；助手不可达按盘回退本地 `smartctl`，助手报错记为盘错误），`Monitor._build_capabilities` 追加 `id=privileged`「特权采集」（`已启用` / `未就绪`，5 秒 ping 缓存），`/api/snapshot` 增加 `privileged` 布尔标记。商店包不包含这些文件也不设置该变量，行为不变。

## 前端结构

- 单页应用，共 10 个页面（概览 / CPU / 内存 / 存储 / 网络 / GPU / NPU / 传感 / 容器与服务 / 告警），切页同步 `?page=` 并保留 `?theme=`。
- 只渲染当前可见页面；轮询在页面隐藏时暂停，`fetch` 带超时；DOM 写入守卫在文本 / 属性 / 类名 / 显隐 / 整块 HTML 未变化时跳过写入，静态模板按 HTML 缓存，隐藏页图表标记脏数据并在切页 / 布局变化时补画，`/api/history` 数据未变化时跳过重画。
- 外观主题存应用设置 `settings.theme`（`config.json`，默认 `light`，`PUT /api/settings/theme` 所有登录用户可写，顶栏与设置 → 通用 → 外观双向同步；`localStorage` 的 `maibo-theme` 仅作首屏缓存，`maibo-theme-synced` 记录旧版本地主题已迁入应用设置；跨标签同步与用户切换同步更新 `?theme=`，仅与首屏缓存不一致的 `?theme=` 视为显式预览覆盖（0.6.35）；其余显示偏好只存 `localStorage`：`maibo-storage-mode`、`maibo-alert-range`、`maibo-alert-page-size`、`maibo-sensor-vis`、`maibo-onboarded-v1`；答案层「上次查看」时间存 `maibo-ov-viewed`。
- 概览首屏为硬件图表卡，其后为「值得关注」面板（`#worth`，`alerts.worth` 最多 4 条）与「回看」面板（历史回放 / 时段规律）；原答案层（`judgment` 状态句 / 依据 / 待办 / 留意 / 最近变化 / 盲区）收进标题旁「系统结论」状态按钮（显示 `judgment.label`）与弹框 `#conclModal`，顶栏铃铛仍是通知中心；一键体检入口位于「系统结论」弹层与移动端「更多」。首次访问弹出 30 秒首启卡替代默认 7 步导览（导览保留在设置 → 通用 → 使用引导）。
- 容器与服务页含容器 / 服务 / 端口 / 目录四个页签；目录按 Compose 项目分组并展示配置体检与引擎占用，容器日志与配置详情仅管理员可见。
- 分享面板（顶栏入口 `#shareBtn` 当前隐藏，底层代码与弹层保留）包含状态图（Canvas 自绘，使用内置字体栈并在绘制前等待字体就绪，默认隐藏主机名 / IP / 序列号）与页面截图（克隆 DOM 内联样式后经 SVG `foreignObject` 绘制到 Canvas；预览用 FileReader data URL，不放宽 CSP）；CSV 导出走统一 `fetchCsv` 并解析 `X-Maibo-Rows` / `X-Maibo-Truncated`。
- 事件驱动 UI：快照轮询、历史加载、抽屉按刷新间隔节流刷新、浮层与设置弹层独立管理焦点归还；移动端底部「更多」打开页面网格（当前页高亮，含设置与搜索入口）。
- 设置采用即时保存：告警规则与通知分区的开关、分段、下拉与恢复此条默认点击即写入，文本与数值输入失焦或回车自动提交；无全局保存按钮、未保存徽标与关闭拦截，切换分区或关闭设置时刷新仍在提交的修改。规则与通知分区不设粘性底部操作栏（规则全局「恢复默认」移除，每卡恢复默认与通用「恢复默认设置」覆盖重置），保存状态为分区顶部非粘性行内提示（`#rulesState` / `#notifyState`，初始隐藏，成功短暂提示后自动隐藏，错误 / 权限提示保留）；设置说明统一不加句末句号并按语义分行。设置 → 通知面板（管理员）：推送级别分段、恢复通知开关、飞书 / 邮件 / 通用 Webhook 三张渠道卡（启用开关、已配置状态、字段输入、发送测试、清除凭据）与最近发送（默认折叠、每页 20 条、按渠道 / 结果筛选、摘要显示总数与最新状态，带事件的记录可跳转告警抽屉）；凭据输入框不回显已保存内容，非管理员只显示无权限说明。

## 生命周期

`package/cmd/main` 提供 `start` / `stop` / `status`：

- `start`：确保 `TRIM_PKGVAR` / `TRIM_PKGETC` / `TRIM_PKGTMP` 存在，日志超 5 MB 时轮转，启动 `server.py`（设置 `GATEWAY_PREFIX` 与 `SOCKET_PATH`），等待 Socket 就绪（最多 12 秒）。
- `stop`：向进程发送 `SIGTERM`，最多等待 10 秒后退回 `SIGKILL`，清理 pid 与 Socket。
- `status`：进程存在返回 0，否则返回 3。

商店版以普通应用账号运行，由 fnOS 应用中心负责安装、升级与启停。特权版的 `package-priv/cmd/main` 结构相同，但先启动 root 只读助手、服务经 `runuser` 以 `maibo_priv` 运行（入口 `priv_boot.py`），升级 / 卸载回调会把配置属主交还应用账号并清理 `priv.sock` / 助手 pid 与日志；它只从 GitHub Release 手动安装，不经过应用中心。
