# 开发与发布

面向贡献者的本地开发、验证、打包与发布说明。项目约束见仓库根 [`AGENTS.md`](../AGENTS.md)，数据与界面规则见 [`data-sources.md`](data-sources.md) 与 [`ui-spec.md`](ui-spec.md)。

## 环境要求

- Python 3（应用目标运行时为 fnOS 的 `python312`，后端只使用标准库）。
- Node.js（仅用于 `node --check` 校验前端语法，无 npm 依赖；前端源码分片由 `scripts/build_frontend.py` 纯文本拼接为 `package/app/www/maibo.js`）。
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
| `MAIBO_PRIV_SOCKET` | 仅特权版生命周期设置，指向 root 只读助手的 Unix Socket（`${TRIM_PKGVAR}/priv.sock`）；未设置时补丁不生效，商店版不设置 |

### 本地夹具

采集层的数据源根目录支持通过 `MAIBO_PROC_ROOT` / `MAIBO_SYS_ROOT` / `MAIBO_ETC_ROOT` / `MAIBO_VOL_ROOT` / `MAIBO_RUN_ROOT` 与 `MAIBO_DOCKER_SOCK` 替换，用于在没有 NAS 硬件的机器上验证页面与接口。测试脚本在 `tempfile.TemporaryDirectory()` 中构造最小夹具和临时数据目录，不写仓库文件。

如果本机有可用的夹具目录或回放数据，可放到 `.tmp/`（已 gitignore）下自行启动；仓库不包含私人真机数据。

## 验证

### 快速检查

```bash
python3 scripts/preflight.py         # 版本一致性、前端产物、规模预算、Python / JS 语法、包内容
python3 scripts/build_frontend.py --check   # 前端分片与 package/app/www/maibo.js 是否一致
node --check package/app/www/maibo.js
```

### 回归测试

```bash
python3 tests/test_0_2_backend.py             # 0.2.0 后端底座：规则模式、事件、答案层、导出
python3 tests/test_0_2_frontend.py            # 0.2.0 前端静态回归：答案层、首启卡、拓扑、分享、导出、UI 微调
python3 tests/test_0_3_notify.py              # 0.3.0 多渠道通知：配置 / 凭据 / 签名 / 发送 / 重试 / 权限 / 迁移 / 前端
python3 tests/test_0_3_rework.py              # 0.3.0 返工：进程归组、飞书一键授权、settings 脱敏、清空竞态与前端新交互
python3 tests/test_0_4_context.py             # 0.4.0 监控上下文：目录 / 日志脱敏 / 事件 / 体检 / 画像 / 进程历史 / 关注别名
python3 tests/test_0_5_baseline.py            # 0.6.10–0.6.11 回看板块：历史回放、时段规律与基线口径
python3 tests/test_0_6_cpu.py                 # 0.6.15 CPU 页每内核区域与调频策略摘要
python3 tests/test_0_6_hdd.py                 # 0.6.0 机械硬盘休眠保护、颜色语义与进程 / 网络列表
python3 tests/test_0_6_icons.py               # 0.6.1 统一实体图标、品牌主色与系统服务角色
python3 tests/test_0_6_network.py             # 0.6.4 网络板块页首改版
python3 tests/test_0_6_notify_log.py          # 0.6.6–0.6.7 通知文案、最近发送筛选与关于页文档链接
python3 tests/test_0_6_fonts.py               # 0.6.23–0.6.24 内置字体、字体栈 / 字重、OFL 许可文本、woff2 MIME 与分享图字体
python3 tests/test_0_6_ui_fix.py              # 0.6.24–0.6.26 界面修复：滚动区玻璃防漏绘 / 铃铛角标与未读红点 / 设置首行间距 / 悬浮单核高亮 / 布局 / 休眠文案 / info SVG / 恢复默认
python3 tests/test_0_6_storage_topology.py    # 0.6.28 磁盘显示补全与图形化存储拓扑 + 0.6.29 多存储空间折叠 / 聚合 + 0.6.30 拓扑磁盘实时读写 + 0.6.31–0.6.32 拓扑系统盘 lane 配色（0.6.32 品牌蓝）（系统盘行 / SVG 拓扑 / 动画 / 响应式 / 版本同步）
python3 tests/test_0_6_audit.py               # 0.6.33 上线前审计回归：告警无观测不误恢复 / 通知凭据与清空代次 / 前端焦点与禁用态 / 文档版本同步
python3 tests/test_0_6_settings.py            # 0.6.34–0.6.35 设置体验与主题同步：外观主题持久化 / 双向同步 / 跨标签 URL 同步 / 通知说明精简 / 导出区粒度分段与导出 CSV
python3 tests/test_privileged_variant.py      # 0.6.35 特权版覆盖层：独立包名 / 生命周期 / 只读助手校验与 Unix Socket / SMART 补丁与回退
python3 tests/test_0_6_press_modal.py         # 0.6.5 按压反馈、禁用态、弹层动效与设置控件统一（0.6.12–0.6.13）
python3 tests/test_0_6_process.py             # 0.6.2–0.6.3 进程分组行交互、抽屉展示与分组资源
python3 tests/test_alert_disposition.py       # 告警四态处置、稍后提醒、恢复回音
python3 tests/test_parameter_iteration.py     # 参数口径与页面细节
python3 tests/test_production_hardening.py    # 数据口径、错误态、可访问性、后端健壮性与版本一致性
python3 tests/test_production_round.py        # 主回归：规则、HTTP、历史、前端静态约束与各页细节
python3 tests/test_review_round.py            # 审查轮回归（含 AF_UNIX 本地服务测试）
python3 scripts/preflight.py --tests          # 等价于预检 + 依次运行全部 tests/test_*.py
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
4. `frontend/src/settings.js`（生成到 `package/app/www/maibo.js`）→ `ctx.snap.version || '<x.y.z>'` 回退值（改分片后运行 `python3 scripts/build_frontend.py`）
5. `package/cmd/main` → `TRIM_APPVER:-<x.y.z>` 回退值

另：`frontend/src/settings-notify.js` 中 Webhook 请求示例的 `"version"` 字段会被部分回归测试断言为当前版本号，需手工同步；`scripts/preflight.py` 同时校验 Webhook 示例版本、manifest `changelog` 以当前版本号开头与 `CHANGELOG.md` 顶部版本。

版本策略：0.x 阶段用户可感知的大更新升次版本、修复升补丁版本，不复用已发布版本号（0.1.x → 0.2.0 起按次版本里程碑交付）；不兼容的数据或配置变更需在 `changelog` 写明并在后端做兼容（旧 `config.json` 与旧库结构升级不丢配置）。发布时同步更新仓库根 `CHANGELOG.md`。

### 打包

```bash
bash scripts/package.sh            # 预检 + 构建商店版
bash scripts/package.sh --test     # 预检 + 全量回归 + 构建商店版
bash scripts/package.sh --privileged  # 预检 + 构建特权版（可与 --test 组合）
```

- 产物：商店版 `dist/com.silasspace.maibo-<version>.fpk`，特权版 `dist/com.silasspace.maibo.priv-<version>.fpk`（均已 gitignore，不提交到仓库），脚本同时输出字节数与 SHA-256。
- 特权版构建：复制 `package/` 到 `.tmp/build.XXXXXX/pkg-priv`，覆盖 `package-priv/` 中的清单 / 权限 / 入口 / 生命周期 / 助手 / 补丁，并只改写变体 `app/www/index.html` 唯一的 `<base href="/app/com-silasspace-maibo/">` 为 `/app/com-silasspace-maibo-priv/`；`package/` 下的商店源码零改动。
- 每次构建使用 `.tmp/build.XXXXXX` 独立临时目录；`fnpack` 产物包含构建时间戳，同一份代码多次构建的字节数与哈希会变化，不能按哈希比对构建一致性。
- 签名证书 `developer.crt` 放仓库根目录且已 gitignore，**绝不提交**；缺失时脚本会警告产物可能未签名。可用 `fnpack cert status` 查看本机证书状态。
- 发布产物通过 GitHub Releases 或 fnOS 应用中心分发；`dist/` 不进版本库。

### 包内容检查

- `preflight.py` 检查版本一致性（含 Webhook 示例与 CHANGELOG 顶部）、前端产物新鲜度、规模预算、Python / JS 语法与包内容：`package/` 顶层白名单只允许 `manifest`、`app/`、`cmd/`、`config/`、`ui/`、`wizard/`、`LICENSE`、`ICON.PNG`、`ICON_256.PNG`，并拒绝隐藏文件（`wizard/.gitkeep` 除外）、超 1024 KB 图标与 `join-groups` 非 `docker` 的权限配置。
- 不包含 `docs/`、`tests/`、`scripts/`、`.tmp/`、`developer.crt`、本地数据库 / 日志。
- `package/config/privilege` 必须保持 `run-as=package`，`join-groups` 仅 `docker`；新增系统权限需有官方文档依据并同步文档。
- 特权版覆盖层：`preflight.py` 校验 `package-priv/` 文件白名单（不允许额外文件）、商店包不含 `priv_helper.py` / `priv_patch.py` / `priv_boot.py`、特权版独立 `appname` / `display_name` / 版本与 `changelog`、`run-as=root`（仅生命周期）+ `maibo_priv` + `docker`、UI 入口网关路径、`cmd/main` 的包名 / 网关 / 版本回退值 / `runuser` / `MAIBO_PRIV_SOCKET` / 助手先启与先停顺序、助手边界（`SO_PEERCRED`、`AF_UNIX`、`subprocess.run`、设备名正则、输出上限，禁止 `shell=True` / `os.system` / `AF_INET` / `popen(`）；`package-priv/app/**/*.py` 与 `scripts/*.py` 同样纳入规模预算与语法检查。
- `ICON.PNG`（64×64）与 `ICON_256.PNG`（256×256）存在且 ≤1024 KB。

### 发布步骤（人工）

1. 更新五处版本号（并同步通知 Webhook 示例中的版本号）、`package/manifest` 的 `changelog` 与 `CHANGELOG.md`。
2. 运行 `python3 scripts/preflight.py --tests` 与 `bash scripts/package.sh --test`，确认全部通过并记下产物 SHA-256。
3. 检查签名状态；如需真机验证，通过应用中心手动安装 / 覆盖升级并逐项复验。
4. 由人决定提交审核、面向用户发布或在 GitHub 创建 Release；AI 不代做发布决定。
5. GitHub Release 规范：tag 与标题只用版本号（如 `v0.2.0`），标题不带中文或副标题；说明正文沿用 `CHANGELOG.md` 该版本内容并附安装方式与运行要求；附件为 `com.silasspace.maibo-<version>.fpk`；如同时分发特权版，再附上 `com.silasspace.maibo.priv-<version>.fpk`，正文写明两份附件的区别、特权版仅限 GitHub 手动安装、不提交应用中心、使用独立数据目录且不要与商店版同时运行。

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
- **前端**：运行时仍是 `index.html` / `maibo.css` / `maibo.js` 单文件、单 IIFE、零打包器零依赖；源码拆成 `frontend/src/*.js` 分片（每个分片是同一 IIFE 内的连续代码段，文件名用小写 kebab-case 语义名、不带序号，按 `frontend/manifest.json` 声明的顺序由 `scripts/build_frontend.py` 纯文本拼接为 `package/app/www/maibo.js`，产物提交入库）。改前端只改分片，改完运行 `python3 scripts/build_frontend.py` 重建产物；新增分片必须登记进 `frontend/manifest.json`（preflight 校验清单与 `src/` 双向一致）；不要直接编辑 `maibo.js`。样式全部走 CSS 变量与动效 token；任何新增交互都需覆盖 hover / 按压 / 键盘焦点三态与 `prefers-reduced-motion`。
- **代码风格**：Python 按 PEP 8 主体（模块与公共类 / 函数写中文 docstring，2–5 行且显然的读取包装可省；新增代码行宽 ≤99 列，存量长行随改动逐步收敛、不强制一次性重排，注释与 docstring 尽量 ≤72 列）；前端锁定 ES5 语法（`var` / `function` / 单引号字符串，不用箭头函数与模板字符串，保留 `$` / `$$` 简写与单 IIFE）；Shell 2 空格缩进、`[[ ]]` 条件测试、`$()` 命令替换，`package/cmd/*` 按 fnOS 生命周期约定可无 `.sh` 后缀、不强制 `set -e` 或 `main()`，长函数补函数头注释；新增 HTML `id` 用 `data-*` 或含连字符的值（存量不回溯），新增 CSS 优先 class 与特异度、避免 `#id` 选择器与 `!important`；注释用中文说明「为什么」，存量格式按改动范围逐步收敛。
- **规模预算**：前端分片 ≤1200 行、Python 模块 ≤1500 行、单函数 ≤120 行；`preflight.py` 强制执行（前端按列 2 缩进的顶层函数声明量到下一个顶层函数声明）。存量超限项登记在 `scripts/size_baseline.json`，只降不升：拆分后同步删除对应基线，新文件 / 新函数超限直接失败。
- **权限**：商店版 `package/` 不新增 root / sudo / setuid / setcap；不改只读边界；不绕过平台限制。特权版覆盖层 `package-priv/` 的 `run-as=root` 仅限生命周期（最小只读助手 + `runuser` 降权），不得向商店包泄漏特权文件。`run-as=package`、特权版双轨边界与 `TRIM_*` 路径约定见 `AGENTS.md`。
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
