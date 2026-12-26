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
  │   └── AlertEngine      规则判定、事件与处置状态
  ├── History（history.py）    本机 SQLite：原始采样、分钟 / 小时 / 日聚合、逐传感器温度
  └── SettingsStore（config.py）config.json 设置与规则覆盖
```

前端是 `index.html` + `maibo.css` + `maibo.js` 三个静态文件，没有构建步骤；通过 `/api/snapshot` 轮询实时快照，按需请求历史、告警、通知、设置与实体详情。数据只留在本机：SQLite 与日志写入应用自己的 `TRIM_PKGVAR`，设置写入 `TRIM_PKGETC`。

## 目录结构

```text
maibo/
├── package/                 fnOS 应用包（只放会被 fnpack 打进 FPK 的内容）
│   ├── manifest             应用清单与版本
│   ├── app/
│   │   ├── server.py        HTTP 服务、静态文件、网关接入、API
│   │   ├── maibo/           后端模块
│   │   └── www/             前端静态文件（index.html / maibo.css / maibo.js / logo.png）
│   ├── cmd/main             生命周期脚本（start / stop / status）
│   ├── config/              privilege / resource 声明
│   ├── ui/                  应用中心入口配置与图标
│   ├── wizard/              安装向导配置
│   └── LICENSE
├── scripts/                 preflight / package / store_shots
├── tests/                   入库回归测试（可独立运行）
├── tools/                   图标生成等本地辅助脚本
└── docs/                    架构、数据源、界面、开发与路线图
```

`dist/` 与 `design/` 仅本地存在并在 `.gitignore` 中排除：构建产物与旧原型不随仓库发布。

## 后端模块

| 模块 | 职责 |
| --- | --- |
| `server.py` | Unix Socket HTTP 服务（本地调试为 `127.0.0.1`）；网关路径前缀剥离、身份读取、API 路由、静态文件、CSP 与安全响应头、日志轮转 |
| `maibo/config.py` | `TRIM_*` 路径解析、本地调试路径、设置读写与校验（`refresh_interval`、采集开关、`rule_overrides`） |
| `maibo/collectors.py` | 系统数据采集：CPU、内存、磁盘与阵列、网络、温度传感器、GPU / NPU、端口、systemd 服务、SMART |
| `maibo/engine.py` | `Monitor` 调度采样、辅助线程、滚动缓存、能力项与快照组装、告警引擎接线 |
| `maibo/docker_client.py` | 只读 Docker Engine API 客户端与 5 秒轮询器（容器列表、stats、端口映射） |
| `maibo/history.py` | SQLite 历史库、多级聚合、逐传感器温度聚合、保留期裁剪、清理与损坏库隔离 |
| `maibo/rules.py` | 9 条内置告警规则的默认值、字段定义、校验、文案格式化与规则覆盖合并 |
| `maibo/alerts.py` | 告警判定、事件生成与恢复、四态处置、稍后提醒、严重程度、通知已读、年度/月度计数 |
| `maibo/datastats.py` | 本机 SQLite 与日志占用统计（`GET /api/data/stats`），不返回绝对路径 |

## 运行线程

`Monitor` 启动以下后台线程：

| 线程 | 周期 | 说明 |
| --- | --- | --- |
| `maibo-sample` | 1 秒 | 主采样循环，启动时先预热一次；记录原始采样、进程 / 容器滚动趋势（每 5 秒） |
| `maibo-aux` | 5 / 15 / 30 / 60 秒 | 监听端口、进程 socket inode、服务列表、systemd socket 单元等辅助信息按各自周期刷新 |
| `maibo-rollup` | 30 秒 | 把采样归并入分钟 / 小时 / 日聚合表，裁剪过期数据 |
| `DockerPoller` | 5 秒 | 读取容器列表与运行中容器统计；失败时按节流写日志 |
| 告警判定 | 随采样 | 窗口规则、即时规则、事件生命周期与恢复判定 |

采样结果缓存在内存中形成最新快照；重启后进程 / 容器详情趋势从零积累，历史趋势仍从 SQLite 读取。

## HTTP API

所有 `/api/*` 请求都要求网关注入的身份头：`X-Trim-Userid`、`X-Trim-Username`、`X-Trim-Isadmin`。本地调试（`MAIBO_DEV=1`）自动视为管理员 `dev`。写接口与清理接口做管理员校验；非管理员读取进程详情时命令行参数被省略。

| 方法与路径 | 用途 |
| --- | --- |
| `GET /api/snapshot` | 最新完整快照（系统、硬件、容器、服务、端口、告警摘要等） |
| `GET /api/history?range=1h\|24h\|7d\|30d` | 主指标历史桶与 `sensor_series` |
| `GET /api/alerts?days=&limit=&offset=&date=&month=&year=&rule=` | 告警记录与筛选（支持分页与按日 / 月 / 年 / 规则过滤） |
| `GET /api/alerts/heatmap?year=` | 年度告警日历数据（每日计数、严重程度、监测 / 未来标记） |
| `GET /api/notifications?limit=&offset=` | 通知列表与未读数 |
| `POST /api/notifications/read` | 标记通知已读（`ids` 或 `all`） |
| `POST /api/alerts/state` | 告警处置：`handled` / `watching` / `snoozed` / `cleared` |
| `GET /api/entity/<kind>/<id>` | 实体详情抽屉数据；`kind` 支持 `container` / `process` / `service` / `alert` / `disk` / `iface` / `gpu` / `npu` / `port` |
| `GET /api/capabilities` | 能力清单与数据源状态 |
| `GET /api/data/stats` | 本机 SQLite 与日志占用统计 |
| `POST /api/data/clear` | 清空历史采样或告警记录（仅管理员） |
| `GET /api/rules` | 规则默认值、当前生效值与字段定义 |
| `PUT /api/rules` | 保存规则覆盖（仅管理员） |
| `GET /api/settings` / `PUT /api/settings` | 读取设置 / 保存设置（保存仅管理员） |
| `GET /api/health` | 健康检查 |

静态文件服务带路径穿越防护；响应附带 `Content-Security-Policy`（仅允许同源）、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer` 与 `X-Frame-Options: SAMEORIGIN`。请求体上限 16 KB，写请求统一关闭连接避免残留字节污染 keep-alive。

## 数据与存储

生产环境只使用 fnOS 注入的 `TRIM_*` 目录：

| 路径 | 内容 |
| --- | --- |
| `${TRIM_PKGETC}/config.json` | 设置与规则覆盖（权限 0600） |
| `${TRIM_PKGVAR}/maibo.db` | 历史、告警、处置状态（SQLite，WAL 模式） |
| `${TRIM_PKGVAR}/app.log` | 运行日志（启动与运行期按 5 MB 轮转，保留 3 份） |
| `${TRIM_PKGVAR}/app.pid` | 进程号（生命周期脚本使用） |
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
| `alert_events` | 365 天、最多 5000 条 | 告警事件 |
| `alert_daily` | 1 年 | 每日告警计数 |
| `alert_reads` | 随事件 | 通知已读状态 |
| `alert_acks` | 随事件 | 处置状态（已处理 / 长期关注） |
| `alert_snoozes` | 随事件 | 稍后提醒到期时间 |

损坏的数据库在打开时被隔离为 `.corrupt-<时间戳>` 并重建新库，锁等待等临时错误不会触发隔离。

本地调试使用 `MAIBO_DEV=1` 与 `MAIBO_DATA_DIR`，所有路径落在指定目录内，不触碰系统路径；应用自身仍然只读采集 NAS 状态，只写自己的配置、数据和临时目录。

## 权限与运行边界

- `package/config/privilege`：`run-as=package`，应用用户与组为 `maibo`，仅加入 `docker` 组（只读查询容器引擎）。
- 不包含 root 常驻服务、sudo、setuid 或提权助手；`package/config/resource` 只声明 `trim.system.getPlatformConfig` 这一官方 API 范围。
- 只读取 `/proc`、`/sys`、`statfs`、本地 Docker Socket 等本机接口；不访问外部网络，不上报遥测。
- 平台权限边界（SMART、风扇、端口归属等）不做绕过，读不到的字段在界面显示 `—` 与原因说明。

## 前端结构

- 单页应用，共 10 个页面（概览 / CPU / 内存 / 存储 / 网络 / GPU / NPU / 传感 / 容器与服务 / 告警），切页同步 `?page=` 并保留 `?theme=`。
- 只渲染当前可见页面；轮询在页面隐藏时暂停，`fetch` 带超时；静态模板按 HTML 缓存写入，内容签名未变时不重建节点。
- 显示偏好只存 `localStorage`：`maibo-theme`、`maibo-storage-mode`、`maibo-alert-range`、`maibo-alert-page-size`、`maibo-sensor-vis`、`maibo-onboarded-v1`。
- 事件驱动 UI：快照轮询、历史加载、抽屉按刷新间隔节流刷新、浮层与设置弹层独立管理焦点归还。

## 生命周期

`package/cmd/main` 提供 `start` / `stop` / `status`：

- `start`：确保 `TRIM_PKGVAR` / `TRIM_PKGETC` / `TRIM_PKGTMP` 存在，日志超 5 MB 时轮转，启动 `server.py`（设置 `GATEWAY_PREFIX` 与 `SOCKET_PATH`），等待 Socket 就绪（最多 12 秒）。
- `stop`：向进程发送 `SIGTERM`，最多等待 10 秒后退回 `SIGKILL`，清理 pid 与 Socket。
- `status`：进程存在返回 0，否则返回 3。

应用以普通应用账号运行，由 fnOS 应用中心负责安装、升级与启停。
