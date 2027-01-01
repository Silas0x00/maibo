# 独立特权包（GitHub 分发）思路记录

- 日期：2026-12-31（2027-01-01 更新：已按路线 A 实施 0.6.35 特权版）
- 状态：**已实施（路线 A，仅 GitHub Release 手动安装）— 真机待验证**
- 关键词：独立 appname、GitHub 侧载、最小 root 只读助手、SMART

## 背景

商店版受上架规则限制，必须保持 `run-as=package`，SMART 等需要系统权限的数据只能如实降级显示「需要系统权限」。用户提出：能否在 GitHub 上额外发布一个带 root 权限的独立包，用于读取这些受限数据；商店版继续正常上架。

## 已核实的官方规则（2026-12-31 查阅）

- **Root 模式**：`run-as=root` 是受支持的配置，但官方建议只在生命周期脚本需要特权准备时使用；长期运行并对外提供访问的进程应尽量以非 root 运行，可用 `runuser -u "$TRIM_USERNAME" -- ...` 降权。  
  <https://developer.fnnas.com/docs/core-concepts/privilege/>
- **不能上架**：FAQ 明确「配置 `run-as=root`，或 Web 服务、后台监听进程长期以 root 运行的应用不能上架」。  
  <https://developer.fnnas.com/docs/faq/>
- **手动安装定位**：官方文档把应用中心手动安装描述为本地验证，并写明「不应作为公开分发方式」；手动安装会联网校验签名，未签名会提示「未经验证应用安全提示」，证书所有者与应用归属不一致时会校验失败。  
  <https://developer.fnnas.com/docs/quick-started/test-application/>  
  <https://developer.fnnas.com/docs/quick-started/app-signing/>
- **上架协议风险**：《应用上架协议》4.2 禁止通过替换安装包、热更新、跳转下载等方式规避审核；若特权包沿用商店版同一 `appname` 与同一证书，存在被认定为「替换包规避审核」的风险。  
  <https://developer.fnnas.com/app-publishing/>
- **没有官方替代接口**：当前应用权限、资源、环境变量与开放 API 文档中没有可直接读取 SMART 的只读接口或权限组；项目此前真机结论也确认 `join-groups: disk` 无法解锁 ATA / NVMe 管理命令。

## 方案草案（未定案）

### 路线 A（推荐）：独立包名 + GitHub 侧载

| 项目 | 商店版 | 特权版（GitHub 专用） |
|---|---|---|
| `appname` | `com.silasspace.maibo` | `com.silasspace.maibo.priv`（以 fnOS 允许格式为准） |
| 显示名 | 脉搏 Maibo | 脉搏 Maibo（特权版） |
| 网关路径 | `/app/com-silasspace-maibo` | `/app/com-silasspace-maibo-priv` |
| 系统用户 | `maibo` | `maibo_priv`（不复用商店版用户） |
| 权限 | `run-as=package` + `docker` | `run-as=root`（仅生命周期）+ `runuser` 启动服务 + `docker` |
| 数据目录 | 商店版 `@appconf` / `@appdata` | 独立新 `appname` 对应目录 |
| 分发 | 应用中心 | 仅 GitHub Release，不提交应用中心 |

- 优点：不影响商店版审核、数据与更新；无应用中心自动更新覆盖问题。
- 代价：第二个包名需要在开发者中心确认签名归属校验；数据不共享（需另做迁移或接受重新开始）；需防止两版同时运行导致重复采样 / 告警 / 通知。

### 路线 B（备选，风险较高）：同 `appname` 双产物

GitHub Release 同时挂商店版与 root 版，共用数据目录与网关路径。风险：应用中心更新可能把 root 版覆盖回商店版；同包名 + 同证书特权构建存在被认定为规避审核的风险。仅在路线 A 无法通过签名 / 安装验证时再评估。

## 架构约束（无论走哪条路线）

1. **商店版不动**：`package/` 保持 `run-as=package`，不引入 root 配置、助手或提权逻辑。
2. **特权版单独构建**：同一套主体代码，通过覆盖层（如 `package-priv/`）+ 构建脚本生成第二个 `.fpk`；商店包与特权包都需校验各自权限配置。
3. **root 只用在生命周期**：`cmd/main` 以 root 启动最小只读助手，随后用 `runuser -u "$TRIM_USERNAME" -- ...` 将 Web / 采集服务降回包用户运行；停止时先停服务再停助手。
4. **最小 root 只读助手**：只监听 `$TRIM_PKGVAR` 下本地 Unix Socket（root:应用组、`0660`），校验 `SO_PEERCRED`；仅白名单操作、固定参数调用 `smartctl`、设备名限制、超时与输出上限；不执行 shell、不接受任意路径、不写文件、不监听网络。
5. **数据不归 root 所有**：应用数据、配置、SQLite、日志与 Socket 仍由包用户持有；助手只读；升级 / 安装钩子注意 `chown` 回包用户，避免降级 / 回退时文件权限损坏。
6. **共享代码的最小接入点**：`collectors.py` 仅在特权版存在助手时走 Socket 读取 SMART，否则回退现有 `smartctl` 降级逻辑；`/api/snapshot` 增加特权能力标记，界面仅在特权版显示「特权采集已启用」文案，商店版文案保持不变。

## 可解锁能力与范围

- **第一阶段（v1）**：只做 SMART —— 现有 `smartctl -j` 解析、存储表 / 抽屉展示、`disk_health` 告警规则已存在，主要工作是把 `_probe_smart_sync` 接到 root 助手。
- **第二阶段（v2）**：宿主机逐进程磁盘读写（`/proc/<pid>/io`）、端口归属完整度（`/proc/<pid>/fd`）；需新增采集字段与界面。
- **可选项**：能读到的额外 hwmon / 硬盘温度；不保证。
- **不作为本方案卖点**：风扇转速（平台内部管理，root 未必可读）、GPU / NPU（官方推荐 `join-groups`）、进程级网络（需抓包 / eBPF 等独立方案）、磁盘全盘扫描（既定不做）。

## 预计改造点（已按此实施，见「当前状态」）

- 新增 `package-priv/` 覆盖层：`manifest`、`config/privilege`、`cmd/main`、`app/ui/config`、`app/maibo/priv_helper.py`。
- 变体需同步改写：`package/app/www/index.html` 的 `<base href>`、`package/app/ui/config` 的入口 id / `gatewayPrefix` / `url`、`cmd/main` 的 `APP_NAME` / `GATEWAY_PREFIX`。
- 新增构建脚本（如 `scripts/build_variant.py` 或 `scripts/package.sh --privileged`），复制 `package/` 后覆盖变体文件并注入版本；`preflight.py` 增加断言：商店版必须保持 `run-as=package` 且不含助手，特权版必须具备 `run-as=root` 与助手。
- 测试：助手协议白名单 / 设备名校验 / 超时 / 权限校验（假 `smartctl` 夹具）；助手不可用时 SMART 回退；变体产物静态断言；`preflight --tests` 全通过。
- 文档：`AGENTS.md` 权限约束需改为双轨表述；同步 `docs/architecture.md`、`docs/data-sources.md`、`docs/ui-spec.md`、`docs/roadmap.md`、`CHANGELOG.md`、README。

## 落地顺序（供未来实施参考）

1. **开发者中心 & 真机先行验证**：第二个应用名注册，用一个只含 `run-as=root` + `ping` / 一次 `smartctl` 的最小测试包在 FN EVO4-X 上验证签名归属、手动安装、应用中心双应用共存、`runuser` 降权与助手运行。
2. **仓库骨架**：构建脚本 + 覆盖层 + 助手 + SMART 桥接 + 回退测试 + preflight 门禁。
3. **真机验证清单**：进程归属（helper root / server `maibo_priv`）、Socket 权限、SMART 读取与 `disk_health` 告警、休眠盘行为、助手故障降级、启停 / 升级 / 卸载无残留、两版数据与安装互不影响、日志 / 数据所有权。
4. **发布**：GitHub Release 附件两份 `.fpk`；说明特权版仅 GitHub 手动安装、不能提交应用中心、更新方式、两版不要同时运行；商店提交只上传商店版。

## 风险与待验证项

- 第二个 `appname` 在开发者中心的签名归属校验与手动安装表现（未知，需真机确认）。
- 官方将手动安装定位为本地验证、不鼓励公开分发；GitHub 侧载属非官方分发路径，需自行承担平台策略风险。
- 上架协议 4.2 对「同包名 / 同证书特权变体」的认定风险（路线 A 风险较低，但仍需评估）。
- 独立包名的数据迁移、两版共存与重复通知问题。
- `cmd/main` 以 root 运行时日志 / pid / Socket / 配置备份的文件所有权；`runuser` 对环境变量与 PATH 的保留。
- 助手安全边界与未来能力扩展（`proc_io`、`port_owners`）的权限与性能开销。
- 真实 fnOS 上 `smartctl` 在 root 助手下的输出 / 权限 / 休眠盘唤醒行为仍需真机复验。

## 当前状态（2027-01-01）

已按路线 A 落地 0.6.35 特权版（与商店版 0.6.35 同版本号、挂在同一 GitHub Release）：

- 覆盖层 `package-priv/`：`manifest`（`com.silasspace.maibo.priv`）、`config/privilege`（`run-as=root` + `maibo_priv` + `docker`）、`app/ui/config`（`/app/com-silasspace-maibo-priv`）、`cmd/{main,upgrade_callback,uninstall_callback}`（root 先把 `TRIM_*` 属主交还应用账号 → 启动只读助手 → `runuser` 降权启动 `priv_boot.py`；停止先服务后助手；按进程属主与命令行识别进程）、`app/priv_boot.py`、`app/maibo/priv_helper.py`、`app/maibo/priv_patch.py`。
- 商店包 `package/` 零改动（保持 `run-as=package`、无助手、`size_baseline.json` 不变）；补丁只在特权版 `priv_boot.py` 启动时安装，不修改共享源码。
- 构建：`scripts/package.sh --privileged` 在 `.tmp/build.*/pkg-priv` 复制 `package/` + 覆盖 `package-priv/` + 改写 `index.html` 的 `<base href>`，产物 `dist/com.silasspace.maibo.priv-0.6.35.fpk`。
- 预检与测试：`scripts/preflight.py` 增加 `check_privileged_variant()` 并把 `package-priv/app/**/*.py` 纳入规模预算 / 语法；新增 `tests/test_privileged_variant.py`（静态覆盖层、助手校验 / 超时 / 输出上限、Unix Socket 与 peer UID 校验、SMART 补丁 / 休眠跳过 / 回退 / 能力项）。
- 文档：`AGENTS.md` 权限约束改为双轨（商店版不变 + 特权版边界）、README 中英文增加「特权版」章节、`docs/architecture.md` / `data-sources.md` / `ui-spec.md` / `development.md` / `roadmap.md` 与 `CHANGELOG.md` 已同步。
- 未验证（真机）：第二个 `appname` 的签名归属校验与手动安装表现、与商店版共存、`runuser` 降权与进程属主、助手 SMART 读取与休眠盘行为、Socket 属主 / 权限、升级 / 卸载残留与数据所有权；`/api/snapshot` 的 `privileged` 标记与能力项在真机前端渲染待复验。

第二阶段（`proc_io`、`port_owners` 等）仍属候选，未实施。
