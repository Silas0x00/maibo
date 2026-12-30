# AGENTS.md — Maibo · 脉搏

给 AI 编码代理的项目入口。使用者文档见 `README.md` / `README.zh-CN.md`；技术文档见 `docs/`。

## 项目

- 飞牛 fnOS 系统监控应用 **脉搏 Maibo**（`com.silasspace.maibo`，统一网关路径 `/app/com-silasspace-maibo`）。
- 定位：系统监控（对外文案统一称「系统监控」，不把「只读」写进对外定位）· 默认仅本机（外部通知默认关闭，开启后仅访问管理员配置的渠道）· 无账号 / 无云端 · 界面中文、默认浅色可切深色。
- 当前版本：**0.6.16**。是否发布、何时提交审核由人决定。
- 包内代码：`package/app/`（Python 后端 `maibo/` 与 `server.py`，前端 `www/index.html` / `maibo.css` / `maibo.js`）；生命周期 `package/cmd/`；权限 `package/config/privilege`；清单 `package/manifest`。

## 硬约束

1. **遵循飞牛官方文档**：首页 <https://developer.fnnas.com/docs/guide/>，索引 <https://developer.fnnas.com/llms.txt>，全文 <https://developer.fnnas.com/llms-full.txt>。改配置 / 生命周期 / 权限前先查对应页面；查不到就写「需确认」，不编造未公开接口。
2. **权限边界**：`run-as=package`，长期服务不得 root，不引入 root / 提权助手；`join-groups` 仅保留 `docker`（只读查询容器引擎）。SMART 需系统权限，读不到时如实降级；风扇、端口归属等平台限制不绕过。
3. **目录边界**：只写自己的 `TRIM_PKGETC` / `TRIM_PKGVAR` / `TRIM_PKGTMP`；路径只用 `TRIM_*` 环境变量；不对 NAS 系统与数据做写操作。
4. **人机边界**：AI 负责实现与验证；发布 / 提交审核 / 真机安装由人拍板；未验证不得宣称可用。
5. **版本递增**：0.x 阶段用户可感知的大更新升次版本、修复升补丁版本（不复用），同步五处：`package/manifest`（`version` + `changelog`）、`package/app/maibo/__init__.py`、`package/app/www/index.html` `#aboutVersion`、`package/app/www/maibo.js` 回退值、`package/cmd/main` 回退值。
6. **文档同步**：行为 / 数据口径变化同步 `docs/data-sources.md`；界面规范变化同步 `docs/ui-spec.md`；发布记录写入 `CHANGELOG.md`；未完成项写入 `docs/roadmap.md`。不在文档里追加逐版本开发日志。

## 常用命令

```bash
node --check package/app/www/maibo.js
python3 scripts/preflight.py                # 版本一致性 / 语法 / 包内容检查
python3 tests/test_0_2_backend.py           # 0.2.0 后端底座（规则模式 / 事件 / 答案层 / 导出）
python3 tests/test_0_2_frontend.py          # 0.2.0 前端静态回归
python3 tests/test_0_3_notify.py            # 0.3.0 多渠道通知（配置 / 凭据 / 签名 / 发送 / 重试 / 权限 / 迁移 / 前端）
python3 tests/test_0_3_rework.py            # 0.3.0 返工（进程归组 / 飞书一键授权 / settings 脱敏 / 清空竞态 / 前端新交互）
python3 tests/test_0_4_context.py           # 0.4.0 监控上下文（目录 / 日志脱敏 / 事件 / 体检 / 画像 / 进程历史 / 关注别名）
python3 tests/test_0_6_hdd.py               # 0.6.0 机械硬盘休眠保护 / 方向色 / 图标 / 进程与网络列表
python3 tests/test_0_6_icons.py             # 0.6.1 统一实体图标 / 品牌主色 / 系统服务角色 / 匹配修正
python3 tests/test_0_6_process.py           # 0.6.2–0.6.3 分组行点击父级详情 / 抽屉展示 / 分组资源
python3 tests/test_0_6_network.py           # 0.6.4 网络板块页首改版（左速率 / 右双折线 / 当前值图例）
python3 tests/test_0_6_cpu.py               # 0.6.15 CPU 页每内核精简（拓扑 / 核心类型 / 调频中文化 / 图表等高）
python3 tests/test_0_6_press_modal.py        # 0.6.5 按压反馈 / 禁用态 / 弹层进出场动效 / 0.6.12–0.6.13 设置控件与设置统一
python3 tests/test_0_6_notify_log.py        # 0.6.6 通知文案 / 测试消息样例 / 最近发送折叠分页筛选 / 告警抽屉外发字段
python3 tests/test_alert_disposition.py     # 告警处置
python3 tests/test_production_round.py      # 主回归（静态 + 运行时断言）
python3 tests/test_parameter_iteration.py
python3 tests/test_review_round.py          # 受限沙箱可能卡在 AF_UNIX 权限，属环境限制
python3 tests/test_production_hardening.py
bash scripts/package.sh                     # 打包到 dist/com.silasspace.maibo-<version>.fpk
bash scripts/package.sh --test              # 先跑全量回归再打包
```

真机 / 浏览器 / 本地夹具验证、环境变量与踩坑见 `docs/development.md`。

## 约定（要点）

- 显示偏好（`maibo-theme` / `maibo-storage-mode` / `maibo-alert-range` / `maibo-alert-page-size` / `maibo-sensor-vis` / `maibo-onboarded-v1`）只存 `localStorage`；`rule_overrides` 只存与默认差异并校验；告警处置（`alert_acks`）、稍后提醒（`alert_snoozes`）与已读（`alert_reads`）存本机 SQLite；清理接口仅管理员。
- 设置即时保存：告警规则与通知分区的开关、分段、下拉选择与「恢复此条默认」点击即写入（`PUT /api/rules` / `/api/notify`），文本与数值输入在失焦或回车时自动提交；不设全局保存按钮、未保存徽标与关闭设置拦截（恢复默认 / 清除凭据仍二次确认）；发送测试与飞书一键授权前先自动保存当前修改。设置弹框七分区（通用 / 告警规则 / 通知 / 采集 / 传感支持 / 数据 / 关于）共用一套控件与卡片规格（0.6.13）：设置内分段统一 `.rseg`（提醒模式 `#setProfile` 与存储页显示 `#setStorageMode` 也用 `.rseg`，不用 `.lens-seg`），刷新频率、常用邮箱与加密方式统一 `.dd` 自绘下拉（32px 高 / 10px 圆角，菜单复用 `.pick-pop` + `.dd-pop`），输入 `.rinput`、按钮 `.sbtn`、关闭按钮与下拉触发器统一 32px 高 / 10px 圆角（关闭按钮圆形），聚焦强调边框 + 3px 环、禁用 `opacity:.45`；卡片（`.rulecard` / `.nblock` / `.ncard` / `.dsum` / `.datagroup`）统一 16px 圆角中性底 + 1px 发丝线、无装饰渐变 / 发光，关闭卡片不整卡降透明；规则与通知共用 sticky 底部保存状态条（`var(--glass-bg-strong)` + 12px 背景模糊）；开关统一 44×24 冷灰关闭 / `--accent` 开启 + 18px 弹簧旋钮；刷新频率下拉 1 / 2 / 5 / 10 秒带提示、选中项打勾、键盘与滚动 / 缩放跟随、选当前项不重复写入，非管理员禁用并提示需要管理员权限。
- 前端：切页同步 `?page=`（保留 `?theme=`）；只渲染当前可见页；`fetch` 超时 + 隐藏页暂停轮询；`prefers-reduced-motion` 关闭动效（按压 `:active` 不缩放）；按压下压 80ms（`--dur-press`）/ 松手 180ms 弹簧回弹，弹层统一 `translateY(6px) scale(.96)`、入场 220ms（`--dur-in`）/ 退场 150ms（`--dur-out`），禁用按钮统一 `not-allowed`、不响应悬停；打开详情抽屉的数据行 / 卡片（`.trow[data-entity]` / `.row` / `.hd-item` / `.dctx-item` / `.accelrow` / `.netcard`）不做按压缩放，只保留悬停态（与 `.pg-row` / `.pl-row` 一致）；面向用户的文案使用用户语言，不暴露内部路径 / 命令 / 规则 id；用书面语（无法读取 / 点击 / 仅记录 / 主动提醒 / 停用），不用口语或拟人化表达，产品名（值得关注 / 回看 / 一键体检 / 此刻 / 最忙）不在此列。
- 告警：9 条内置规则，默认值定义在 `package/app/maibo/rules.py`；事件与四态处置在 `alerts.py`；保留近 1 年、最多 5000 条。
- 提醒模式与提醒方式：`alert_profile` 为 `quiet`（默认）/ `standard`；规则 `mode` 为 `call`（主动提醒）/ `record`（仅记录）/ `off`（停用），`disk_write` 与 `net_io` 在安静模式默认仅记录，其余规则默认主动提醒，标准模式全部默认主动提醒（档位只决定未单独修改过的规则的默认值；不按严重程度过滤，紧急弹框只对故障 / 严重两级触发）。仅记录不进入铃铛 / 弹框 / 值得关注 / `pending_count` / 通知 / 最近恢复，按 6 小时冷却记录。界面统一「提醒方式」「提醒模式」「仅看主动提醒」；`模式` 与 `方式` 不要混写。
- 权限（D4）：告警处置 `/api/alerts/state` 仅管理员，非管理员前端处置按钮禁用且不自动弹紧急框；通知已读、查看与 CSV 导出（告警 / 历史聚合）不限于管理员；清理数据、设置与规则写入仅管理员。
- 系统事件表 `system_events`（告警触发 / 升级 / 恢复、意外重启、阵列状态变化、容器事件 `docker_start/die/stop/restart/oom/health`；保留 365 天、最多 1000 条）接入清理（`POST /api/data/clear` `scope:"events"`）与 `datastats`。
- 多渠道通知（0.3.0 / D10）：渠道 `feishu`（一键授权设备流为主：授权链接 / 扫码 → 应用私聊 `im/v1/messages`；群机器人 Webhook 为备选，支持 timestamp + sign 校验）/ `email`（SMTP SSL 或 STARTTLS）/ `webhook`（通用 JSON POST，可带 `X-Maibo-Signature: sha256=<hmac>`）。外部渠道默认关闭，只有管理员可配置、开启与测试（`GET/PUT /api/notify`、`POST /api/notify/test`、`GET /api/notify/log`、`POST /api/notify/feishu/auth/start`、`GET /api/notify/feishu/auth/status`）；非管理员 GET 只返回 `{admin:false}`。`settings.notify` 不出现在 `/api/snapshot` 与 `/api/settings`，`PUT /api/settings` 携带 `notify` 返回 400。推送级别 `min_severity` 为 `critical`（仅故障，默认门槛 `severe`）/ `severe` / `warning`，恢复通知由 `recovered` 开关控制；仅记录模式不推送。最近发送（`GET /api/notify/log`，支持 `limit` / `offset` / `channel` / `result`，返回筛选后 `total` 与全量 `all_total` / `latest`）默认折叠、每页 20 条，摘要显示总数与最新一条状态；状态词统一「已发送 / 发送失败」，支持按渠道 / 结果筛选，带 `event_id` 的行点击跳转对应告警抽屉；告警抽屉「外部通知」显示渠道 · 动作 · 标题与对象 / 错误摘要。测试消息样例与测试记录同源（`TEST_MESSAGE_SAMPLE` / `_test_job`，对象「CPU 温度（示例）」），按钮与动作文案统一「发送测试 / 测试消息」；飞书群机器人 Webhook 标为「（备选）」，飞书 / Lark 官方文档链接常显。
- 通知凭据（飞书应用凭据 `app_id` / `app_secret` / `open_id` / `brand` 与 Webhook 地址密钥 / 邮箱账号密码 / 通用 Webhook 地址密钥）只存 `${TRIM_PKGETC}/notify-secrets.json`（0600），接口不回显、不写日志、不存 `config.json`；应用凭据只能由一键授权写入（通用保存拒绝注入），空字段表示保持不变，`clear_secrets` 清除并自动关闭对应渠道。渠道配置存 `config.json` 的 `notify`（`config_version = 4`），`GET /api/notify` 只返回配置与 `configured` / `*_set` 标志位。飞书授权会话只存在进程内存，重启后需重新发起。
- 通知管线：告警钩子提交任务到 `notify_jobs`（`job_key = event_id|action|severity` 去重），独立后台线程 `maibo-notify` 发送，不阻塞采样；每次渠道尝试写 `notify_log`（保留近 1 年、最多 1000 条；已完成任务保留 30 天）；失败最多尝试 3 次（退避 60 秒 / 5 分钟），部分渠道成功时只重试失败渠道；清空范围 `POST /api/data/clear` `scope:"notify"`，并登记 `datastats` 通知分组；清空时递增清理代次，在途发送 / 发送测试返回后不再写回刚清空的记录。
- 分享与截图：状态图（Canvas 自绘，默认隐藏主机名 / IP / 序列号）与页面截图（DOM → SVG foreignObject → canvas，零依赖）同一入口；CSP 保持 `img-src 'self' data:`，页面截图预览用 data URL；摘要文案不含主机名 / IP / 序列号；页面截图页签隐藏脱敏开关并提示「原样截取，可能包含主机名 / IP / 序列号」。
- CPU 与进程（0.3.0）：CPU 页每内核区域在 0.6.15 收敛为「柱图 + 汇总 + 气泡」——移除重复的每核明细列表（`#cpuCoreDetailBox` / `renderCoreDetail` / `.coredeets` / `.corerow`），卡片顶部 `#cpuCoreMeta` 显示中文调频策略汇总（`GOVERNOR_LABELS`：powersave 节能（动态调频）等，各核不一致按核号区间分组，原始标识放 `title`），点击 / 悬停气泡显示核号 / 使用率 / 频率 / 调频策略 / 所属物理核（`physical_core` + `siblings`）/ 核心类型；同物理核线程悬停联动 `.is-sib`；`cpu_capacity` 可读且各物理核有差异时才给 `core_type`（performance / efficiency）并用「性能核 / 能效核」双色（`--core-eff`）+ 图例，同构 CPU 不标大小核；>16 核 `.is-dense` 柱高 60px，页脚显示各核频率范围或当前频率（不再重复物理核 / 线程数，不把 CPU 0 频率当整机）；左侧趋势图与容器页共用 `#page-cpu` 等高伸展规则；`cpu.cores[]` 字段见 `docs/data-sources.md`；CPU 页与「全部进程」（`GET /api/processes?sort=` 按容器 / systemd 服务 / 内核线程 / 程序名分组，5 秒节流，展开按父子关系缩进；0.5.1 起内存页共用同一套组件并默认按内存排序，内核线程独立为「内核线程」分组；0.5.2 起与页面「占用排行」合并为单张「应用与进程」分组排行，CPU 页默认按 CPU、内存页默认按内存排序，组行显示组内线程合计，子进程相对应用组明显缩进）；进程详情补充 `parent_name` / `children` / `children_count` / 所属分组；移动底栏固定 5 项（概览 / CPU / 存储 / 告警 / 更多），设置侧栏在 ≤760px 为 4 列网格。0.6.0 起：单进程组扁平化为可直接点击的 `.pg-row.is-flat`（无箭头、`PID N`、进进程抽屉），多进程组保留组行（去类型胶囊、保留「N 个进程」），同名父子行显示「主进程 / 子进程 · PID」（0.6.2 起主进程取与组名同名的 depth 0 根进程，组内没有同名根进程时保留原名；多进程组行主体点击打开父级详情——服务组进服务抽屉、容器组进容器抽屉、应用 / 内核线程组进主进程抽屉，左侧独立按钮 `button.pg-caret[data-proc-toggle]` 只展开 / 收起），子行统一通用 `i-proc`，「全部展开 / 收起」只统计多进程组，搜索命中子进程保留所属组并带出，≤480px 压缩数值列、允许名称换行且保留进程数；行内图标统一走内联共享图标库 `ENTITY_BRANDS` / `ENTITY_GLYPHS` / `procIconInfo` / `procAvatarHtml`（0.6.1 起 22 个品牌 + 5 个 fnOS 服务角色自绘符号 `i-role-appcenter / i-role-gateway / i-role-media / i-role-photos / i-role-file` + 复用 `i-pulse / i-shield / i-box / i-share / i-key / i-clock / i-broadcast`，未知回退 `i-box / i-gear / i-app / i-cpu / i-proc`），不再用随机彩底首字母。
- 实体图标与配色（0.6.1）：图标只表达对象身份——命中品牌用中性底板（`--tile-bg` 浅 6% 墨 / 深 9% 白）+ 品牌主色单色图形（`--brand-l` / `--brand-d` 浅深两套经 3:1 对比度修正，`ENTITY_BRAND_BY_ICON` 查表），未命中品牌用中性墨色类型 / fnOS 系统服务角色图形，失败状态只由行底与状态文字表达、不给图标染色；板块色只保留在导航、板块标题 chip、图表、KPI 条、容量条与对应指标抽屉卡，方向色 / 状态色（含 `.c-ok`）/ 告警类别色 / 端口类别小点保留；抽屉头与抽屉小卡非指标项改 `c-gray`，品牌对象头 / 归属小卡显示品牌色；0.6.2 起进程抽屉「所属分组」按类型收敛（容器解析为「容器 · <容器名>」，引擎实体接口用 Docker 快照补齐容器名；内核线程只显示「内核线程」；无父进程显示「无」），服务抽屉状态与子状态文案相同只显示一次；0.6.3 起服务抽屉主卡显示服务单元进程组的内存 / CPU（小卡状态 / 进程 / 线程 / 类型，`resources` 含 `threads`），应用 / 内核线程等多进程分组在进程抽屉主卡下显示「分组资源」块（`group_resources`，与 `/api/processes` 组行同口径），单进程组不重复展示；告警规则 / 告警记录类别图标（`.tavatar v.cls`、`ruleVisual`）保持分类色淡底；匹配先排除 `exporter / cli / client / test` 辅助进程，`containerd` 不归 Docker，名称去 `.service` / 镜像 basename 去 tag / digest 并把 `_ . 空格` 归一为 `-`（`entityNorm` / `procMatchText`）；图标库离线内联在 `index.html`，运行期不联网、不改 CSP，不读取飞牛应用图标（官方 API 暂未提供）。
- 颜色与图表（0.6.0）：方向语义色 `--rx` 蓝 = 下载 / 读取、`--tx` 橙 = 上传 / 写入（网络 hero / 图例、存储读写 KPI / 图例、存储应用表读写列 `c-tx / c-rx`、容器 / 网卡 / 硬盘抽屉方向小卡与 `.dm-dir.dl / .ul`、端口 / 抽屉数值统一）；板块身份色仍为 CPU 蓝 / 内存紫 / 网络绿 / 存储橙 / 温度青（网络绿只用于网络板块与容器表下载细条）；承载信息的文字统一墨色，分类色只做图标 / 折线 / 细条 / 圆点等小面积标记（基线 `.bsi-val` / `.bn-val` 墨色 + 6px `.bsi-dot` / `.bn-dot`，画像指标分段选中态用所选指标分类色）；概览事件回放峰值标记为 CPU 蓝圆点 + 真虚线 `border-left: 1px dashed`，常显 `.btl-peaklabel`「峰值 X% · HH:MM」（`is-left / is-right / is-below` 避让），图下 `.btl-hint`「曲线为每分钟平均，标记为区间瞬时峰值」。
- 网络页（0.6.0，0.6.4 改版页首）：hero 下载蓝 / 上传橙，0.6.4 起改为两栏——左侧 `.net-rail` 竖排 `#netBig` / `#netBigUp`（箭头 `--rx` / `--tx`、数值墨色）+ 副标 `#netSub`「下载和上传」+ 底部「下载峰值 / 上传峰值」，右侧 `.net-main` 顶部当前值图例 `#netLegendDown` / `#netLegendUp` + `heroConf('net')` 无填充双折线图（≤760px 单列）；统计卡固定 4 张（今日已下载 / 今日已上传 / 过去 7 天含近 30 天 / 最忙的容器应用含图标、速率、↓↑、进程数），最忙的接口移到「每张网卡」标题旁摘要 `#netBusiestBtn`；容器流量表 6 列（容器应用 + 镜像副行 / ↓ 下载带网络绿细条 / ↑ 上传 / CPU / 内存 / 进程），展示全部运行中容器于 `.t-boxnet` `max-height: 440px` 内滚区（不截断 8 行），仅 `threads > 1` 且进程缓存未确认无组时显示 `[data-netbox-toggle]` 箭头，展开复用 `/api/processes?sort=cpu` 的 `container:<短 id>` 分组（5 秒缓存），单进程 / 无数据不显示箭头；保留「不提供主机进程级流量」。图标库复用到容器页、存储应用表、端口归属与容器 / 进程 / 服务抽屉头部。
- 机械硬盘休眠（0.6.0）：`collect.wake_hdd` 默认 `false`（`CONFIG_VERSION` 保持 4，设置 → 采集「允许唤醒休眠硬盘」）；`collectors.py` 用 `/proc/diskstats` 60 秒窗口判活跃（`HDD_ACTIVE_WINDOW`）、sysfs `runtime_status / state` 或 SMART standby 判休眠（`_sysfs_disk_power` / `_hdd_current_state`），不按空闲时间猜；默认关闭时仅 `active` 机械盘读 `drivetemp`（活跃缓存 15 秒）并进入 SMART 探测名单（命令带 `-n standby`），休眠 / 未知盘跳过温度与 SMART、不启动 SMART 线程，传感器项与 `storage.disks[]` 带 `power_state / asleep / temp_skipped`，`storage.wake_hdd` 回显，`_disk_temps / disk_max / storage.temp_max` 与被跳过的盘隔离（不进最高温度与「硬盘温度」告警），能力项显示「硬盘 SMART：休眠中 / 未读取」；NVMe / SSD 不标记；开启后允许读取并可能唤醒，机械盘温度缓存 60 秒（`HDD_TEMP_WAKE_TTL`）、SMART 去掉 `-n standby` 并沿用 60 秒 `SMART_TTL`；前端存储表 / 成员卡 / 抽屉 / 传感页显示中性色「已休眠」或「未读取」，文案明确只影响脉搏自身读取；真机 sysfs 可读性与是否触发唤醒未验证，不得宣称「不唤醒」。
- 监控上下文（0.4.0）：`SCHEMA_VERSION = 4`（`process_history` 表，每 30 秒记录 top 进程 ≤16 条，保留 7 天 / 最多 20000 条，归 `history` 分组与清空 `scope:"history"`）；`CONFIG_VERSION = 4`（`watchlist` / `aliases` / `collect.process_history`，key 限 `disk|container|service|process`）。新增接口 `GET /api/catalog?df=1`、`GET /api/healthcheck`、`GET /api/replay?period=last_night|today|24h|7d`（省略默认 `24h`）、`GET /api/profile`（含 `weekday_ready` / `days_needed` / `enough_samples`，所有登录用户），`GET /api/container/logs?id=&tail=1..300` 仅管理员（非管理员 403）；容器 `inspect` 详情仅管理员在 `GET /api/entity/container/<id>` 返回（env 敏感键掩码、自定义标签不返回）。Docker 事件轮询每 5 秒有限拉取（不建长连接、失败静默降级），`docker_die/restart/oom/health` 接入通知（`KIND_LABELS["docker"]="容器事件"`）。容器 / 服务页第 4 个页签「目录」；一键体检入口在概览「系统结论」弹层与移动「更多」，为纯文字体检报告弹层（结论 / 指标 / 待办 / 盲区 / 动作与复制摘要，无体检卡预览与图片导出）；概览首屏为硬件图表卡，答案层收进标题旁「系统结论」状态按钮弹框（`#conclModal`，显示 `judgment.label`，无异常时只显示状态点；顶栏铃铛仍是通知中心）；概览硬件卡后保留「值得关注」面板（`#worth`，`alerts.worth` 最多 4 条，点行打开告警抽屉，查看全部进告警页）；「回看」（原回顾与基线，0.6.10 改版、0.6.11 调整用词）面板分「历史回放」（结论 → 时间轴 → 「这段时间的汇总」指标 → 事件记录，默认过去 24 小时，无事件不显示「0 条」）与「时段规律」（每小时规律 0–23 点柱图带 `%` / 容量单位 Y 轴与悬停 / 点按跟随气泡，当前小时整列高亮 + 「当前 X%」标签，不再用黑色短横线；右侧卡片标题「当前 · N 时」，默认只给一句结论，同期日常 / 日常波动范围 / 昨日同期 / 较日常 / 对比样本收进 `<details>` 细节；每周规律 周一到周日 曲线需历史覆盖满 7 天 `weekday_ready` 才画，覆盖不足显示还需 N 天）；基线取中位数而非均值，偏离平时不染告警红，同期样本少于 3 天不判异常，判定与展示统一按 1 位小数；时间轴横轴按真实时间落点，事件圆点插值落在负载曲线上且热区收紧为圆点大小（避免近邻事件互相遮挡），结论里的 CPU 峰值在曲线轴上单独标出（时间轴每点带 `cpu_max` / `cpu_max_ts` 区间瞬时峰值，与画曲线的区间平均 `cpu` 口径不同、不能混用）；前端不出现「只读」字样（根文件系统显示「可写 / 不可写（受限）」）。
- 延后项：周报 / 每周体检 / 本周打扰小结整项不进 0.2.0（D7）；不做手动导入 SMART（D8）；多渠道通知 v1（飞书一键授权 / 群机器人 / 邮件 / 通用 Webhook）已于 0.3.0 交付（D10），夜间免打扰时段、通知按对象 / 规则分组、企业微信 / 钉钉 / Bark / Telegram 预设留后续；阶段二深水区（服务目录、Docker events 与按需日志、一键体检、关注对象与别名、事件回放、时段画像 / 同比、进程历史持久化）已于 0.4.0 实现，真实 Docker 事件 / 日志 / df / compose 与真机表现待验证（`docs/roadmap.md`）；0.6.0 机械硬盘休眠保护已在本地夹具验证跳过 / 活跃 / 唤醒限频与 SMART 命令，真机 sysfs 电源状态、`drivetemp` 读温是否触发唤醒、`smartctl -n standby` 的真实唤醒行为及真实休眠盘显示待真机复验；0.6.1 统一实体图标与配色已在本地夹具与浏览器浅 / 深色桌面 / 移动布局验证，fnOS 真实服务单元名与自绘角色映射、真实容器镜像名 / 进程名匹配与真机小尺寸对比度待真机复验；0.6.13 设置弹框统一改造已在本地静态断言与浏览器桌面浅深色 / 390 窄屏验证，真机设置各分区在宿主 iframe 内的观感与触屏热区待复验；不提供短信 / 电话 / 微信个人号 / QQ 官方机器人；「仅本机」表述统一为「默认仅本机」并在开启外部渠道后只访问对应地址。
- fnOS 版本读取顺序：`TRIM_SYS_VERSION` → 官方 API `trim.system.getPlatformConfig`（token 从 `TRIM_API_TOKEN` 读取，不落盘）→ `/etc/os-release`。
- GitHub Release：tag 与标题只用版本号 `v<version>`，不带中文或副标题；说明正文沿用 `CHANGELOG.md` 该版本内容，附件为 `com.silasspace.maibo-<version>.fpk`。
- 文档索引：`README.md`（English）/ `README.zh-CN.md`（中文）/ `docs/architecture.md` / `docs/data-sources.md` / `docs/ui-spec.md` / `docs/development.md` / `docs/roadmap.md` / `CHANGELOG.md`。
