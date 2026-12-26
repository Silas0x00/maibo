# AGENTS.md — Maibo · 脉搏

给 AI 编码代理的项目入口。使用者文档见 `README.md` / `README.zh-CN.md`；技术文档见 `docs/`。

## 项目

- 飞牛 fnOS 系统监控应用 **脉搏 Maibo**（`com.silasspace.maibo`，统一网关路径 `/app/com-silasspace-maibo`）。
- 定位：系统监控（对外文案统一称「系统监控」，不把「只读」写进对外定位）· 仅本机 · 无账号 / 无云端 · 界面中文、默认浅色可切深色。
- 当前版本：**0.1.35**。是否发布、何时提交审核由人决定。
- 包内代码：`package/app/`（Python 后端 `maibo/` 与 `server.py`，前端 `www/index.html` / `maibo.css` / `maibo.js`）；生命周期 `package/cmd/`；权限 `package/config/privilege`；清单 `package/manifest`。

## 硬约束

1. **遵循飞牛官方文档**：索引 <https://developer.fnnas.com/llms.txt>，全文 <https://developer.fnnas.com/llms-full.txt>。改配置 / 生命周期 / 权限前先查对应页面；查不到就写「需确认」，不编造未公开接口。
2. **权限边界**：`run-as=package`，长期服务不得 root，不引入 root / 提权助手；`join-groups` 仅保留 `docker`（只读查询容器引擎）。SMART 需系统权限，读不到时如实降级；风扇、端口归属等平台限制不绕过。
3. **目录边界**：只写自己的 `TRIM_PKGETC` / `TRIM_PKGVAR` / `TRIM_PKGTMP`；路径只用 `TRIM_*` 环境变量；不对 NAS 系统与数据做写操作。
4. **人机边界**：AI 负责实现与验证；发布 / 提交审核 / 真机安装由人拍板；未验证不得宣称可用。
5. **版本递增**：每次发布递增补丁版本（不复用），同步五处：`package/manifest`（`version` + `changelog`）、`package/app/maibo/__init__.py`、`package/app/www/index.html` `#aboutVersion`、`package/app/www/maibo.js` 回退值、`package/cmd/main` 回退值。
6. **文档同步**：行为 / 数据口径变化同步 `docs/data-sources.md`；界面规范变化同步 `docs/ui-spec.md`；发布记录写入 `CHANGELOG.md`；未完成项写入 `docs/roadmap.md`。不在文档里追加逐版本开发日志。

## 常用命令

```bash
node --check package/app/www/maibo.js
python3 scripts/preflight.py                # 版本一致性 / 语法 / 包内容检查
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
- 前端：切页同步 `?page=`（保留 `?theme=`）；只渲染当前可见页；`fetch` 超时 + 隐藏页暂停轮询；`prefers-reduced-motion` 关闭动效；面向用户的文案使用用户语言，不暴露内部路径 / 命令 / 规则 id。
- 告警：9 条内置规则，默认值定义在 `package/app/maibo/rules.py`；事件与四态处置在 `alerts.py`；保留近 1 年、最多 5000 条。
- fnOS 版本读取顺序：`TRIM_SYS_VERSION` → 官方 API `trim.system.getPlatformConfig`（token 从 `TRIM_API_TOKEN` 读取，不落盘）→ `/etc/os-release`。
- GitHub Release：tag 与标题只用版本号 `v<version>`，不带中文或副标题；说明正文沿用 `CHANGELOG.md` 该版本内容，附件为 `com.silasspace.maibo-<version>.fpk`。
- 文档索引：`README.md`（English）/ `README.zh-CN.md`（中文）/ `docs/architecture.md` / `docs/data-sources.md` / `docs/ui-spec.md` / `docs/development.md` / `docs/roadmap.md` / `CHANGELOG.md`。
