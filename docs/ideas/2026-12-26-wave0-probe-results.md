# Wave 0 只读探针结果（T0.2 / T0.3 前半 / T0.6）

- 日期：2026-12-26
- 分支：`dev/0.2.0`；不改功能代码
- 对应：`docs/ideas/2026-12-26-0.2-task-plan.md` §5-D 清单
- 真机：FN EVO4-X / fnOS 1.2.1202 / 内核 `6.18.18.c1274-trim`
- 方式：fnos-cli 已授权 `remote` profile 的只读命令 + 公开宿主前端脚本静态分析 + 本机测试基线 + 本地夹具 spike（T0.6）；不打印、不记录 token / 凭据 / 序列号
- 限制：本机 Chrome 未登录 fnOS 桌面（直达应用页返回 `invalid token`），宿主 iframe 的浏览器内行为未实测；T0.6 用内置浏览器（Electron Chromium）跑真实前端；能静态 / 夹具确认的标 ✅，依赖登录或 0.2.0 构建的标 ⏳ / ⚠️

## 一、结论摘要

1. **iframe 权限（静态 ✅ / 实测 ⏳）**：宿主任务窗口渲染应用的 `<iframe>` 只带 `src` / `style` / `name` / `onLoad`，**没有 `sandbox`、没有 `allow`、没有 `referrerpolicy`**；应用与宿主同源（统一网关 `/app/com-silasspace-maibo`，HTTPS）。因此 `target="_blank"`、`download`、剪贴板写、`getDisplayMedia` 不受 iframe 属性限制，按浏览器默认规则（需要用户手势 / 浏览器授权弹窗）走。站点自身 CSP 不拦这些；`X-Frame-Options: SAMEORIGIN` 与同源宿主兼容。
2. **宿主主题跟随（路线明确，需 0.2.0 构建后真机验）**：官方前端 SDK `@trimjs/web-app`（最新 0.7.0，`dist/index.js` 52 KB、无依赖、`window.parent.postMessage` 握手，1.5s / 5s 超时后按独立页面运行）。宿主只有在应用条目 `microApp: true` 时才建立桥并下发 `getPlatformConfig` / `os/theme` / `os/language` 等；**当前 0.1.35 的 `microApp` 是 `false`**，桥不存在。要启用需：`package/manifest` 加 `micro_app=true` + 自托管 SDK 文件（满足 `default-src 'self'`）+ 页面在独立浏览器/握手超时下保留现有主题行为。前端 SDK 的 `getPlatformConfig` 不需要新增 api-scope。
3. **Docker compose 与诊断字段（✅）**：真机唯一容器带齐 `com.docker.compose.*` 标签（project / service / version / working_dir / config_files / container-number 等 11 个），`container ls` 已给出 `Project`；`inspect` 含 `RestartCount`、`State.OOMKilled`、`ExitCode`、`Health.Status` / `FailingStreak`、`HostConfig.RestartPolicy`、`Mounts`。注意单容器 `inspect` 约 11.8 KB 且 `Config.Env` 可能含敏感环境变量 → 服务端必须白名单裁剪，不能整包下发。**host 网络容器 stats 无样本**（真机只有 1 个 `pg-net` bridge 容器，Wave 0 只读不新建容器）：实现按 `networks` 为空 → `—` 处理，需另行验证。
4. **硬盘与阵列数据（✅ 现有路径已覆盖）**：飞牛官方会话 API 能给出完整 盘 → 分区 → md → dm → 卷拓扑（2 个 basic 卷、7 个 block 条目、arrayState / syncAction / holders / arr-devices / frsize / fssize / mountpoint），但只有用户会话（fnos-cli）能调；应用 token 的 `api-scope` 仅 `trim.system.getPlatformConfig`，拿不到。应用现有采集已读 `/sys/class/block`、`/proc/mounts`、`/proc/mdstat`（存储页在真机可用），**只读挂载**只需在 `_parse_mounts` 里加读 `/proc/mounts` 第 4 列 `ro`（无损）；`/proc/partitions` 不必新增。SMART 仍只有管理员/系统权限可读，维持 D8 口径。
5. **systemd 与 /proc 深项（部分已知 / 其余未实测）**：现有采集已调用 `systemctl list-units --state=running`（0.1.22 真机读到 60 条服务）与 `list-sockets`；`--state=failed` 同源但未单独实测，`systemctl show` 资源字段未实测；`/proc/<pid>/fd` 已知只可读本账号（真机 63 条监听仅 Docker 映射端口可归属），`/proc/<pid>/cgroup` 未实测。实现一律按超时 + 空值降级，0.2.0 真机验收时观察实际输出。
6. **0.1.35 → 0.2.0 应用中心覆盖升级**：⏳ 等 0.2.0 构建后按既有流程验证（0.1.2 起已验证过覆盖升级保留 `@appdata`，仍以本次实测为准）。
7. **DOM 页面截图还原度（T0.6 ✅）**：自研管线（DOM 克隆 → 内联 `maibo.css` → SVG `<foreignObject>` → `Image` → `canvas.toBlob('image/png')`，零第三方依赖）在真实 CSP 下跑通，概览 / 告警 / 存储 / 容器与服务 / CPU、浅 / 深色、375 窄屏、滚动 600px、1440×900 全部还原（文字、SVG `<use>` 图标、环形图 / 折线图 / 热力日历、`color-mix()`、圆角阴影、渐变背景）；单张 55–95 ms、227–432 KB。**唯一硬坑**：`.glass` 的 `backdrop-filter` 会让 Chromium 在 foreignObject 栅格化时丢掉非玻璃层文字（标题 / 时间行 / 分组标题），克隆文档里关掉 `backdrop-filter` 即恢复且底色像素与真实渲染一致。**不采用 Screen Capture API**（需手势 + 授权弹窗 / 选择器、移动端不支持、fnOS 桌面宿主里会连桌面一起抓）。D3 的「先验证 DOM 转图」通过，T2.6b 按此实现。
8. **测试基线（本机 macOS，2026-12-26）**：`node --check` 通过；`preflight.py` 通过；`test_alert_disposition.py` 76 checks / `test_parameter_iteration.py` 27 / `test_production_hardening.py` 96 / `test_production_round.py` 759 / `test_review_round.py` 93（本机通过，约 1s）；全部 PASS。

## 二、§5-D 逐项结果

| # | 探针项 | 状态 | 结论 / 依据 |
| --- | --- | --- | --- |
| 1 | iframe 权限：`target="_blank"` / `download` / 剪贴板 / `getDisplayMedia`、HTTPS | 静态 ✅ / 宿主内实测 ⏳ | 宿主 bundle 的应用窗口组件渲染 `<iframe>` 无 `sandbox` / `allow`；网关同源、HTTPS（HTTP/2）；`clipboard` 写与 `getDisplayMedia` 还需安全上下文 + 用户手势（浏览器默认会弹授权/选择器）；`download` 不受 CSP 影响。iframe 若用 `blob:` 预览图片需在 CSP `img-src` 加 `blob:`（当前 `img-src 'self' data:`，`data:` 已够用） |
| 2 | 宿主主题 SDK 在 iframe + CSP 下的加载 | 路线明确 / 待构建后验 | 官方文档：JS SDK 需 manifest `micro_app=true`；`getPlatformConfig` / `$on('os/theme')` 无 api-scope，要求 fnOS ≥1.2.0401、App ≥1.34.0（真机 1.2.1202 满足）；`$on` 只在 Web 宿主（`isWeb && !isStandaloneWeb`）。宿主只在 `microApp` 为真时包桥并发 `os/theme` 等事件；当前条目 `microApp:false`。SDK 自托管 1 个 52 KB 文件，符合 CSP `default-src 'self'`；独立访问/无宿主时 SDK 超时后 `isStandaloneWeb=true`，页面需保持现有手动主题。开启 `micro_app=true` 后宿主会走 `prepareApp(url)` 打开流程，需真机确认无副作用 |
| 3 | 0.1.35 → 0.2.0 应用中心覆盖升级 | ⏳ | 等 0.2.0 构建产物；Wave 0 先记录 |
| 4 | 飞牛 Docker compose 标签 | ✅ | 容器 inspect `Config.Labels` 含 11 个 `com.docker.compose.*`（project=postgres、service=postgres、version=2.40.3、working_dir、config_files、container-number、oneoff、depends_on、image、config-hash、replace）；`container ls` 的 `Project` 与 `compose ls`（name / Folder / ConfigFiles / Containers running,total / Status）一致 |
| 5a | 容器 inspect 字段 | ✅ | `RestartCount`、`State.OOMKilled` / `ExitCode` / `Error` / `Health{Status,FailingStreak}`、`HostConfig.RestartPolicy{Name,MaximumRetryCount}`、`Mounts`、`NetworkSettings` 都可读；`State.Health.Log` 很长且含输出 → 只取状态字段；`Config.Env` 不下发 |
| 5b | host 网络容器 stats | ⏳ 无样本 | 真机只有 `pg-net`（bridge）容器；不新建容器，无法实测。`DockerClient` 已按 `networks` 聚合，缺失时保持 `None`；容器页显示「—」 |
| 6 | `systemctl --state=failed` 与 `systemctl show` 资源字段 | ⚠️ 部分已知 | `systemctl list-units --state=running` / `list-sockets` 已在真机用过；`--state=failed` 未单独验证，`show`（MemoryCurrent / CPUUsageNSec 等）未验证；按超时、空输出降级，0.2.0 真机核对 |
| 7 | 非本账号进程 cgroup 可读性 | ⚠️ 未实测 | 已知 `/proc/<pid>/fd` 仅可读部分（真机 63 条监听仅 15432 Docker 映射可归属）；`/proc/<pid>/cgroup` 未实测；不作为关键判断依据，读不到即省略 |
| 8 | `/proc/partitions`、`/sys/class/block`、只读挂载 | ✅（`/proc/partitions` 未用） | `/sys/class/block`（slaves、md/*、分区、holders）、`/proc/mounts`、`/proc/mdstat` 已被现有采集读取并用于真机存储页；只读挂载在 `_parse_mounts` 取 options 第 4 列即可；`/proc/partitions` 不需要 |
| 9 | `/proc/pressure/{cpu,io}`、`/proc/vmstat` OOM、`carrier_changes`、`/proc/net/snmp`、conntrack | ⚠️ 部分已知 / 其余未实测 | 已读：`/proc/pressure/memory`（`docs/data-sources.md` 标可用）、`/proc/net/tcp|udp|tcp6|udp6`、`/sys/class/net/*` 多项。未单独验证：`pressure/cpu`、`pressure/io`、`vmstat` 的 `oom_kill`、`/sys/class/net/<if>/carrier_changes`、`/proc/net/snmp`、`nf_conntrack_count/max`（可能未加载模块）。全部按文件缺失/读失败降级，不阻塞主流程 |
| 10 | `test_review_round.py` 在 GitHub Actions 沙箱 AF_UNIX | 本机 ✅ / CI ⏳ | 本机 93 checks 通过（约 1s）；CI 未创建（T0.4），首次 push 后观察；ubuntu-latest 支持 AF_UNIX，测试已用短 socket 路径 |
| 11 | DOM 页面截图还原度 | ✅ | T0.6 本地夹具验证通过（真实 CSP + 回放 0.1.35 真机数据 + 真实前端）；实现与坑见 §七。`backdrop-filter` 需在克隆文档关掉，其余特性（`color-mix()`、SVG `<use>`、图表、渐变、深浅色、窄屏、滚动视口）还原正常；Screen Capture API 不采用 |

## 三、fnos-cli 只读探针明细（可用于后续复核）

- 调用方式（见 `.tmp/docs-archive/conventions/verification.md`）：`FNOS_CLI_CONFIG_DIR=.tmp/fnos-cli` + `FNOS_CLI_SESSION_STORAGE=file` + `--profile remote`（host / port / scheme 已存在 profile，不打印）。
- 成功：
  - `monitor cpu` / `memory` / `net` / `disk` / `gen --item storeSpeed,netSpeed,cpuBusy,memPercent` / `sys-warn` / `sys-fan` / `proc-list` / `proc-srv`
  - `docker container ls` / `container inspect <id>` / `stats` / `compose ls`
  - `storage overview` / `disks` / `disk-info <disk>` / `health <disk>` / `smart <disk>` / `space`
  - `system info` / `trim-version` / `kernel-version` / `hardware` / `uptime` / `trim-feature` / `trim-disk` / `vols` / `docker`
  - `app list` / `status com.silasspace.maibo` / `service list` / `entry list`
- 失败（不影响结论）：
  - `storage pools` → HTTP proxy 报错
  - `monitor proc-info --pids 1` → `errno 100030001`
- 采集摘要（不含序列号 / 主机名）：
  - CPU：AMD Ryzen 7 255 w/ Radeon 780M（8 核 16 线程，当前温度 25，CPU 风扇 1121）；内存 16 GB（可用约 12.7 GB）；内核 6.18.18.c1274-trim；`trim-feature`：beep / cpuFan / cpuFanControl / bootOnPower 为真，`sysFan=false`。
  - 盘：`nvme0n1` 128 GB（系统盘，3 个分区：efi vfat、p2 无文件系统信息、p3 ext4 `/`）；`nvme1n1` 4 TB → `md1`(basic, clean) → `dm-0` → `/vol2`；`sda` 2 TB 5400 转 → `md0`(basic, clean) → `dm-1` → `/vol1`。SMART（健康 / 温度 / 通电时间 / 通电次数）仅在 fnos-cli 管理员会话可读。
  - Docker：`compose ls` 1 个项目（ready，1/1）；`container ls` 1 个运行中容器（postgres，healthy，已运行 3 周，端口 15432→5432，网络 `pg-net`）；`stats` 只给 cpuUsage / networkRx / networkTx / usedMem（我们的采集走 Docker Socket，字段更全）。
  - 平台服务（`monitor proc-srv`，10 个服务）是飞牛层面的服务分组，不等于 systemd 单元；`monitor proc-list` 为进程列表（pid / name / status / uid / cpu / cpuTime / memory / ioRead / ioWrite，无 cmdline、无 cgroup）。
- 探针原始输出在本地 `.tmp/wave0-probe/`（不入库）。

## 四、对 0.2.0 设计的直接影响

- **T2.6b / T2.8**：页面截图走 DOM 转图（自研 ~100 行，见 §七），不需要 `getDisplayMedia`、不需要放宽 CSP（`style-src 'unsafe-inline'` / `img-src data:` / `connect-src 'self'` 已够）；下载与写剪贴板逻辑同源直用，真机 iframe 内的实际授权行为仍归 T3.3。
- **宿主主题跟随**：作为 0.2.0 独立小项，前置是 `micro_app=true` + 自托管 SDK；0.1.35 无法预演桥；若 0.2.0 真机发现 `micro_app=true` 有副作用（打开方式 / 独立浏览器行为），可退回「仅在检测到宿主握手后跟随」或延后到 0.2.1，不阻断其他项。
- **T2.5 诊断**：Docker 侧字段齐全可用；systemd failed / 资源字段保持容错；容器 inspect 只取白名单字段。
- **T2.3**：拓扑与只读挂载走现有 sysfs + `/proc/mounts` 即可；不新增 api-scope；SMART 继续显示「需要系统权限」并进盲区。
- **新采集项（PSI / vmstat OOM / carrier_changes / snmp / conntrack / cgroup）**：全部按可选源实现，缺失时界面写「本机不提供」或省略，不做前提假设。

## 五、尚未完成 / 待条件满足后验证

| 项 | 条件 | 归属 |
| --- | --- | --- |
| 宿主 iframe 内的下载 / 新窗口 / 剪贴板 / `getDisplayMedia` 实测 | Chrome 登录 fnOS 桌面后，或 0.2.0 真机验收 | T3.3 |
| `micro_app=true` + SDK 主题跟随 | 0.2.0 构建后覆盖升级真机验证 | T2.8 / T3.3 |
| 0.1.35 → 0.2.0 应用中心覆盖升级 | 0.2.0 构建产物 | T3.3 |
| host 网络容器 stats | 有 host 网络容器的环境（不在真机新建） | 0.2.0 实现时按空值降级 |
| systemd failed / show、`/proc/<pid>/cgroup`、PSI cpu/io、vmstat OOM、carrier_changes、snmp、conntrack 的真实可读性 | 0.2.0 真机验收（或取得只读 shell 途径后） | T2.4 / T2.5 |
| GitHub Actions 首次运行（含 `test_review_round.py`） | 创建 CI 后 push | T0.4 |
| 页面截图在真机宿主 iframe 内的下载 / 复制实测 | 0.2.0 真机验收（T0.6 只验还原度与 CSP） | T2.6b / T3.3 |
| DOM 转图在真机 Chrome（非 Electron Chromium）上的表现 | 真机验收或可用的本机 Chrome 无头环境 | T3.3 |

## 六、本次基线（T0.3 部分）

- 本机测试（macOS，2026-12-26）：`preflight.py` 通过；`test_alert_disposition.py` 76 checks、`test_parameter_iteration.py` 27、`test_production_hardening.py` 96、`test_production_round.py` 759、`test_review_round.py` 93，全部 PASS，单文件 ≤ 1s；`node --check package/app/www/maibo.js` 通过。
- 真机只读快照（2026-12-26）：Docker 1 容器 / 1 compose 项目；服务列表数由 `monitor proc-srv` 给 10 个平台服务；存储 2 个 basic 卷。**每周告警 / 打扰数、`/api/snapshot` 字节数与生成耗时**未取得（需要登录后的应用页或真机应用数据），待后续在真机验收时补记。

## 七、T0.6 DOM 页面截图验证

**方法**（spike 文件在本地 `.tmp/wave0-probe/`，不入库）

- 本地夹具服务 `spike_server.py`：提供真实 `package/app/www` + 真实 CSP 头（与 `server.py` 一致：`default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'self'; form-action 'self'`）+ 回放 0.1.35 真机数据的 `/api/*`。
- 管线：`documentElement.cloneNode(true)` → 去 `script` / `base` / `link[rel=stylesheet]` → 追加内联 `<style>`（原 `maibo.css` + 栅格化覆盖）→ `XMLSerializer` → `<svg><foreignObject>` → `data:image/svg+xml;base64` → `Image` → `canvas.drawImage` → `canvas.toBlob('image/png')`。零第三方库。
- 渲染环境：内置浏览器（Electron Chromium，视口 1280×720）。本机 Chrome 无头模式在受限环境无法启动（`Failed to create socket directory`），不重试。

**样本与结果**（全部 `ready:true`，人工看图核对）

| 样本 | 尺寸 | PNG | 耗时（序列化 + 栅格） | 还原 |
| --- | --- | --- | --- | --- |
| 概览 浅色 | 1280×720 | 406 KB | 16 + 50 ms | ✅ 标题 / 时间行 / 硬件分组 / 六卡 / 值得关注 |
| 概览 深色（`?theme=dark`） | 1280×720 | 415 KB | 7 + 51 ms | ✅ 深色 token 全套 |
| 告警 | 1280×720 | 348 KB | 11 + 76 ms | ✅ 数字、柱图、年度日历热力图 |
| 存储 | 1280×720 | 380 KB | 6 + 53 ms | ✅ 环图 / 折线 / 容量条 / 卡片标签 |
| 容器与服务 | 1280×720 | 416 KB | 6 + 63 ms | ✅ 折线 + 37 个端口气泡（含 `color-mix` 底色） |
| CPU | 1280×720 | 390 KB | 6 + 50 ms | ✅ |
| 概览 窄屏 | 375×812 | 227 KB | 5 + 52 ms | ✅ 单列、底部 tab 栏 |
| 概览 滚动 600px | 1280×720 | 308 KB | 6 + 58 ms | ✅ 顶栏固定在上、内容按滚动态显示 |
| 概览 高分辨率 | 1440×900 | 432 KB | 5 + 54 ms | ✅ |

**踩到的坑（T2.6b 实现必须照做）**

1. **`backdrop-filter` 会丢文字**：`.glass` 上的 `backdrop-filter` 使 Chromium 在 foreignObject 栅格化时**不绘制非玻璃层里的文字**（`#pageTitle`、`#pageMeta`、`.ov-sec`；计算样式全部正常、调试背景能画出来、文字不画）。隔离实验：去 `.topbar` / 去内容 / 加 `z-index` / 加 `translateZ(0)` / 改 `background-attachment` / 改 `position` 都无效；只有关掉 `backdrop-filter`（含 `-webkit-` 前缀）恢复。克隆文档注入 `*,*::before,*::after{backdrop-filter:none!important;-webkit-backdrop-filter:none!important}` 后文字全部恢复；卡片底色像素与真实渲染几乎一致（实测 `#F7F8FB` vs `#F7F8FD`），不需要改 `--glass-bg`。
2. **滚动位置**：`.app-scroll` 是内部滚动容器，克隆体不保留 `scrollTop`。克隆里加 `.app-scroll{overflow:hidden}` + `.app > *:not(.topbar){transform:translateY(-scrollTop)}`，把标题 / 内容按滚动位移平移，顶栏留在原位；滚动状态下顶栏背景改用 `--glass-bg-strong`（否则没有模糊时下方文字会透出）。滚动条用 `::-webkit-scrollbar{display:none}` 去掉。
3. **图片资源**：SVG image 不加载外部资源，`<img>` 必须 `fetch` → `FileReader.readAsDataURL` 内联（应用内只有 `logo.png` 一张）。
4. **CSP 不放宽**：内联 `<style>` 走 `style-src 'unsafe-inline'`，data URL SVG / canvas 走 `img-src data:`，同源 `fetch` 走 `connect-src 'self'`；全程在真实 CSP 头下跑通。
5. **就绪检测 + 重试**：早期一次 spike 抓到「正在读取本机数据…」占位（`ready:false`，20s 超时后照抓，卡片值全为 `—`），之后 9/9 次正常。生产实现要等「目标页非 `hidden` + `#pageMeta` 不含『正在读取』」再抓，超时重试 / 降级提示，不能盲抓。

**不采用 Screen Capture API 的理由**：需要用户手势 + 浏览器授权弹窗 / 屏幕选择器；移动端不支持；在 fnOS Web 桌面的宿主 iframe 里 `getDisplayMedia` 会连宿主桌面一起抓进来。DOM 转图已覆盖需求，状态图（Canvas 自绘）不受影响。

**与 `scripts/store_shots.py` 的关系**：商店截图脚本的 `CAPTURE_JS` 是同一路线的外部版本，T2.6b 的页内实现复用它「克隆 → foreignObject → canvas」思路，并补上本文的 `backdrop-filter` 覆盖与滚动处理。
