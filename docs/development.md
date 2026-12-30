# 开发与发布

面向贡献者的本地开发、验证、打包与发布说明。项目约束见仓库根 [`AGENTS.md`](../AGENTS.md)，数据与界面规则见 [`data-sources.md`](data-sources.md) 与 [`ui-spec.md`](ui-spec.md)。

## 环境要求

- Python 3（应用目标运行时为 fnOS 的 `python312`，后端只使用标准库）。
- Node.js（仅用于 `node --check` 校验前端语法，无构建步骤、无 npm 依赖）。
- `fnpack`（仅打包时需要；本地默认在 `PATH` 或 `~/.local/bin/fnpack` 查找）。
- 可选：Chrome / Chromium（`scripts/store_shots.py` 生成 1920×1080 截图时使用）。

## 本地运行

### 开发模式

```bash
cd package/app
MAIBO_DEV=1 MAIBO_DATA_DIR=../../.tmp/dev python3 server.py
```

- 监听 `http://127.0.0.1:8765`（可用 `MAIBO_PORT` 修改）。
- 网关路径前缀 `/app/com-silasspace-maibo/` 仍会剥离，浏览器打开 `http://127.0.0.1:8765/app/com-silasspace-maibo/` 即可。
- 开发模式自动视为管理员用户 `dev`（`admin=true`），方便调试设置、规则与清理接口。
- 设置、数据库、日志落在 `MAIBO_DATA_DIR` 下的 `etc/`、`var/`、`tmp/`，不触碰系统路径。

### 环境变量

| 变量 | 用途 |
| --- | --- |
| `TRIM_APPDEST` | 应用安装目录（生产环境由 fnOS 注入），默认 `package/app` |
| `TRIM_PKGETC` / `TRIM_PKGVAR` / `TRIM_PKGTMP` | 配置 / 数据 / 临时目录；开发模式由 `MAIBO_DATA_DIR` 派生 |
| `TRIM_SYS_VERSION` | fnOS 系统版本号（首选来源） |
| `TRIM_API_TOKEN` | 调用 `trim.system.getPlatformConfig` 兜底读取版本号时使用，不落盘、不输出 |
| `MAIBO_DEV` | 设为 `1` 启用本地 HTTP 调试模式 |
| `MAIBO_DATA_DIR` | 本地调试数据根目录 |
| `MAIBO_PORT` | 本地调试端口（默认 8765） |
| `MAIBO_DEBUG` | 设为 `1` 输出调试日志 |
| `MAIBO_API_SOCKET` / `MAIBO_DOCKER_SOCK` / `MAIBO_PROC_ROOT` / `MAIBO_SYS_ROOT` / `MAIBO_ETC_ROOT` / `MAIBO_VOL_ROOT` / `MAIBO_RUN_ROOT` | 把平台 API Socket 或 `/proc`、`/sys`、`/etc`、卷挂载点、`/run` 指向夹具目录，便于测试 |
| `GATEWAY_PREFIX` / `SOCKET_PATH` | 生产模式下由生命周期脚本传入的前缀与 Unix Socket 路径 |

### 本地夹具

采集层的数据源根目录支持通过 `MAIBO_PROC_ROOT` / `MAIBO_SYS_ROOT` / `MAIBO_ETC_ROOT` / `MAIBO_VOL_ROOT` / `MAIBO_RUN_ROOT` 与 `MAIBO_DOCKER_SOCK` 替换，用于在没有 NAS 硬件的机器上验证页面与接口。测试脚本在 `tempfile.TemporaryDirectory()` 中构造最小夹具和临时数据目录，不写仓库文件。

如果本机有可用的夹具目录或回放数据，可放到 `.tmp/`（已 gitignore）下自行启动；仓库不包含私人真机数据。

## 验证

### 快速检查

```bash
python3 scripts/preflight.py         # 版本一致性、Python / JS 语法、包内容
node --check package/app/www/maibo.js
```

### 回归测试

```bash
python3 tests/test_0_2_backend.py             # 0.2.0 后端底座：规则模式、事件、答案层、导出
python3 tests/test_0_2_frontend.py            # 0.2.0 前端静态回归：答案层、首启卡、拓扑、分享、导出、UI 微调
python3 tests/test_0_3_notify.py              # 0.3.0 多渠道通知：配置 / 凭据 / 签名 / 发送 / 重试 / 权限 / 迁移 / 前端
python3 tests/test_0_3_rework.py             # 0.3.0 返工：进程归组、飞书一键授权、settings 脱敏、清空竞态与前端新交互
python3 tests/test_alert_disposition.py       # 告警四态处置、稍后提醒、恢复回音
python3 tests/test_production_round.py        # 主回归：规则、HTTP、历史、前端静态约束与各页细节
python3 tests/test_parameter_iteration.py     # 参数口径与页面细节
python3 tests/test_review_round.py            # 审查轮回归（含 AF_UNIX 本地服务测试）
python3 tests/test_production_hardening.py    # 数据口径、错误态、可访问性、后端健壮性与版本一致性
python3 scripts/preflight.py --tests          # 等价于预检 + 依次运行 tests/test_*.py
```

- 每个测试文件可单独运行，末尾打印检查数；失败时以非 0 退出。
- `test_review_round.py` 需要本地绑定 AF_UNIX Socket；在禁止 `bind` 的受限沙箱里会失败，属环境限制，应在正常主机执行。macOS 的 Unix Socket 路径上限约 104 字节，测试使用 `.tmp/` 下的短路径并在 `finally` 中清理。
- 测试只使用标准库与临时目录，不访问外部网络，不修改仓库文件。

### 浏览器与真机验证

- 本地：用开发模式启动，在浏览器里检查 10 个页面、抽屉、设置、命令面板、通知中心、深色主题与窄屏（375 / 760 / 1100 / 1440 宽度）无横向溢出；用键盘走查焦点与 Esc 关闭，开启 `prefers-reduced-motion` 确认动效停用；停止后端确认过期提示与恢复后自动重拉。
- 真机：通过 fnOS 应用中心「手动安装 → 从 NAS 添加」安装构建产物；版本号更高时应用中心直接进入「更新中」并保留应用数据（无需卸载）。
- 真机验证条目按本次改动范围逐一确认：`/api/snapshot` 返回的版本号、日志无异常、设置持久化、深色与移动端布局、`prefers-reduced-motion`、SMART / 风扇 / 端口归属等平台限制的文案与降级表现；0.2.0 另需在宿主 iframe 内确认分享面板的下载 / 复制 / 新窗口（GitHub Issues）授权与页面截图还原度，以及首启卡、答案层、存储拓扑与状态图；0.3.0 另需在真机确认「设置 → 通知」的配置与保存 / 凭据不回显、非管理员不可见与不可写、真实飞书机器人 / SMTP / Webhook 的发送测试与发送记录、失败重试与清空记录，以及旧版本配置与数据库的覆盖升级迁移。
- 未在真机验证的路径不要写进「已验证」结论；在变更说明中如实列出验证范围。

## 打包与发布

### 版本号同步（五处必须一致）

1. `package/manifest` → `version` 与 `changelog`
2. `package/app/maibo/__init__.py` → `VERSION`
3. `package/app/www/index.html` → `#aboutVersion` 静态值
4. `package/app/www/maibo.js` → `ctx.snap.version || '<x.y.z>'` 回退值
5. `package/cmd/main` → `TRIM_APPVER:-<x.y.z>` 回退值

版本策略：0.x 阶段用户可感知的大更新升次版本、修复升补丁版本，不复用已发布版本号（0.1.x → 0.2.0 起按次版本里程碑交付）；不兼容的数据或配置变更需在 `changelog` 写明并在后端做兼容（旧 `config.json` 与旧库结构升级不丢配置）。发布时同步更新仓库根 `CHANGELOG.md`。

### 打包

```bash
bash scripts/package.sh            # 预检 + 构建
bash scripts/package.sh --test     # 预检 + 全量回归 + 构建
```

- 产物：`dist/com.silasspace.maibo-<version>.fpk`（已 gitignore，不提交到仓库），脚本同时输出字节数与 SHA-256。
- 每次构建使用 `.tmp/build.XXXXXX` 独立临时目录；`fnpack` 产物包含构建时间戳，同一份代码多次构建的字节数与哈希会变化，不能按哈希比对构建一致性。
- 签名证书 `developer.crt` 放仓库根目录且已 gitignore，**绝不提交**；缺失时脚本会警告产物可能未签名。可用 `fnpack cert status` 查看本机证书状态。
- 发布产物通过 GitHub Releases 或 fnOS 应用中心分发；`dist/` 不进版本库。

### 包内容检查

- `preflight.py` 检查版本一致性、Python / JS 语法与包内容：`package/` 只包含 `manifest`、`app/`、`cmd/`、`config/`、`ui/`、`wizard/`、`LICENSE` 与图标等打包必需文件。
- 不包含 `docs/`、`tests/`、`scripts/`、`.tmp/`、`developer.crt`、本地数据库 / 日志。
- `package/config/privilege` 必须保持 `run-as=package`，`join-groups` 仅 `docker`；新增系统权限需有官方文档依据并同步文档。
- `ICON.PNG`（64×64）与 `ICON_256.PNG`（256×256）存在且 ≤1024 KB。

### 发布步骤（人工）

1. 更新五处版本号、`package/manifest` 的 `changelog` 与 `CHANGELOG.md`。
2. 运行 `python3 scripts/preflight.py --tests` 与 `bash scripts/package.sh --test`，确认全部通过并记下产物 SHA-256。
3. 检查签名状态；如需真机验证，通过应用中心手动安装 / 覆盖升级并逐项复验。
4. 由人决定提交审核、面向用户发布或在 GitHub 创建 Release；AI 不代做发布决定。
5. GitHub Release 规范：tag 与标题只用版本号（如 `v0.2.0`），标题不带中文或副标题；说明正文沿用 `CHANGELOG.md` 该版本内容并附安装方式与运行要求；附件为 `com.silasspace.maibo-<version>.fpk`。

### 商店截图

`scripts/store_shots.py` 用于生成 1920×1080 应用中心截图：从本地回放数据包启动与交付包一致的前端代码，再以本机 Chrome 无头模式批量截图并校验尺寸与体积。

```bash
python3 scripts/store_shots.py prepare --bundle .tmp/maibo-data.json --version 0.3.0
python3 scripts/store_shots.py serve --port 8848
python3 scripts/store_shots.py shoot --out dist/store-shots
python3 scripts/store_shots.py verify --out dist/store-shots
```

回放数据与截图均放在本地（`dist/` 已 gitignore）；仓库内的 `docs/assets/screenshots/` 只保留已选定的 8 张轻量展示图。

## 代码约定

- **后端**：Python 标准库，不新增第三方依赖；模块职责见 [`architecture.md`](architecture.md)。所有对外可见的错误信息用中文用户语言，原始异常写日志。
- **前端**：`index.html` / `maibo.css` / `maibo.js` 单文件结构，不引入打包器；函数按区段组织，样式全部走 CSS 变量与动效 token；任何新增交互都需覆盖 hover / 按压 / 键盘焦点三态与 `prefers-reduced-motion`。
- **权限**：不新增 root / sudo / setuid / setcap；不改只读边界；不绕过平台限制。`run-as=package` 与 `TRIM_*` 路径约定见 `AGENTS.md`。
- **文案**：对外统一称「系统监控」，不出现内部路径 / 命令 / 规则 id；单位、术语与加载文案遵守 [`ui-spec.md`](ui-spec.md)。
- **文档同步**：数据口径变化更新 `docs/data-sources.md`，界面变化更新 `docs/ui-spec.md`，发布记录写入 `CHANGELOG.md`，未完成项与限制写入 `docs/roadmap.md`；不在文档里追加逐版本开发日志。
- **提交前**：跑 `node --check`、`python3 scripts/preflight.py --tests`；测试改动需覆盖新增的静态约束或行为。

## 飞牛官方文档

改动配置、生命周期、权限或网关接入前先读官方文档（首页 <https://developer.fnnas.com/docs/guide/>，AI 索引入口 <https://developer.fnnas.com/llms.txt>，全文 <https://developer.fnnas.com/llms-full.txt>）：

| 任务 | 页面 |
| --- | --- |
| 包结构 / 生命周期 / 启停 | [应用框架](https://developer.fnnas.com/docs/core-concepts/framework/)、[Manifest](https://developer.fnnas.com/docs/core-concepts/manifest/)、[环境变量](https://developer.fnnas.com/docs/core-concepts/environment-variables/) |
| 权限 | [应用权限](https://developer.fnnas.com/docs/core-concepts/privilege/)（默认 `run-as=package`；root 长期服务不能上架） |
| 入口 / 网关 | [应用入口](https://developer.fnnas.com/docs/core-concepts/app-entry/)、[统一网关](https://developer.fnnas.com/docs/core-concepts/gateway-registration/)（`/app/{appname}`；身份读 `X-Trim-*`） |
| 运行时 / 图标 / 向导 / 资源 | [运行时环境](https://developer.fnnas.com/docs/core-concepts/runtime/)（`python312`）、[图标](https://developer.fnnas.com/docs/core-concepts/icon/)、[用户向导](https://developer.fnnas.com/docs/core-concepts/wizard/)、[应用资源](https://developer.fnnas.com/docs/core-concepts/resource/) |
| 打包签名上架 | [准备工作](https://developer.fnnas.com/docs/quick-started/prerequisites/)、[上架应用](https://developer.fnnas.com/docs/quick-started/publish-application/)、[fnpack](https://developer.fnnas.com/docs/cli/fnpack/)、[appcenter-cli](https://developer.fnnas.com/docs/cli/appcentercli/)、[常见问题](https://developer.fnnas.com/docs/faq/) |
| 开放 API | [概述](https://developer.fnnas.com/api/overview/)、[调用方式](https://developer.fnnas.com/api/calling/)（`TRIM_API_TOKEN`） |

查不到官方依据的能力写「需确认」，不编造未公开接口。
