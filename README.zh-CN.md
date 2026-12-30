# Maibo · 脉搏

[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE) ![platform](https://img.shields.io/badge/platform-fnOS-lightgrey) [![release](https://img.shields.io/github/v/release/Silas0x00/maibo?color=blue)](https://github.com/Silas0x00/maibo/releases)

**飞牛 fnOS 上的本机系统监控应用。**

[English](README.md) | 简体中文

![脉搏 Maibo 概览](docs/assets/screenshots/01-overview.png)

脉搏 Maibo 让你一眼看清 NAS 此刻在做什么、过去一段时间表现如何：CPU、内存、存储、网络、GPU / NPU、温度传感器、容器、系统服务与监听端口，配合内置告警、多级历史与深浅色界面。

## 功能

- **实时读数**：CPU（合计与每核）、内存、存储空间与磁盘、网络接口、GPU / NPU、温度传感器、容器、systemd 系统服务与监听端口。
- **可回看的历史**：1 秒采样写入本地 SQLite，并按分钟 / 小时 / 日聚合；支持 1 小时、24 小时、7 天、30 天视图，给出平均值与峰值。
- **主动告警**：9 条内置规则（CPU 温度、CPU 占用、内存不足、磁盘写入量、网络流量、硬盘温度、存储空间容量、阵列降级、硬盘健康），阈值与持续时间可编辑，支持严重程度分级、待处理 / 长期关注 / 已处理 / 已恢复四态处置、稍后提醒、恢复回音与通知中心。
- **可选的外部通知**：管理员可在 设置 → 通知 中把告警按严重程度推送到飞书机器人、邮件（SMTP）或通用 Webhook，支持恢复通知、发送测试、发送记录与失败重试；外部渠道默认关闭，凭据只保存在本机配置文件且不回显。
- **详情抽屉**：每个容器、进程、磁盘、网卡、GPU / NPU、端口、系统服务与告警都可点开抽屉，集中查看关键读数与近期趋势。
- **为 fnOS 而做**：以普通应用账号运行在 fnOS 统一网关之后，可从应用中心安装，所有数据都保存在应用自己的 `TRIM_*` 目录。
- **用起来舒服**：中文界面、浅色 / 深色主题、存储页简约 / 专业双视图、键盘可操作、支持减弱动效，并内置页内使用引导。

## 界面截图

| 概览 | 存储 | 告警 |
| --- | --- | --- |
| ![概览](docs/assets/screenshots/01-overview.png) | ![存储](docs/assets/screenshots/04-storage.png) | ![告警](docs/assets/screenshots/07-alerts.png) |

深色主题：

![深色概览](docs/assets/screenshots/08-overview-dark.png)

更多截图见 [`docs/assets/screenshots/`](docs/assets/screenshots/)。

## 运行要求

- fnOS **1.2.1202** 及以上（已实测基线）
- x86_64 平台
- 依赖应用中心的 `python312` 运行时（已写入 `package/manifest`）

## 安装

应用上架 fnOS 应用中心后，可直接在应用中心搜索并安装 **脉搏 Maibo**。

如需手动安装本地构建或发布包：

1. 从 Releases 页面下载 `com.silasspace.maibo-<version>.fpk`（或按下方步骤自行打包）。
2. 打开 fnOS 应用中心 → **手动安装** → **从 NAS 添加**，选择 `.fpk` 文件。

应用通过统一网关访问，入口路径为 `/app/com-silasspace-maibo`。

## 权限与限制

脉搏 Maibo 默认仅在本机运行，访问范围保持最小：

- 以普通应用账号运行（`run-as=package`），不使用 root，也不引入提权助手。
- 只读取本机系统接口（`/proc`、`/sys`、`statfs`、本机 Docker Engine Socket），只写应用自己的配置、数据与临时目录（`TRIM_PKGETC` / `TRIM_PKGVAR` / `TRIM_PKGTMP`）。
- 不需要账号，不接入云服务，不采集遥测；外部通知渠道默认关闭，只有管理员在设置中开启并保存渠道地址后，才会访问对应渠道（不开启时不主动访问外部网络）。
- **硬盘 SMART 健康信息**（健康状态、寿命、通电时长、坏道计数）需要系统权限，普通应用账号无法读取；无法读取时界面会如实标注，不猜测。
- **风扇转速**由 fnOS 内部管理，不会通过 hwmon 暴露给应用；只有真正读到风扇时才显示风扇面板。
- **端口归属**来自同账号进程的 `/proc/<pid>/fd`、Docker 端口映射与可选的只读 `systemctl list-sockets`；其它进程只显示系统账号或「未识别归属」。
- 单盘存储空间按 **单盘 · 无冗余** 呈现，不显示为 RAID。
- NPU 与部分 GPU 指标取决于驱动通过 sysfs 暴露的能力；无法读取时显示 `—` 并说明原因。

## 开发

需要 Python 3（应用运行时为 Python 3.12）与 Node.js（用于前端语法检查）；只有打包时需要 `fnpack`。

```bash
# 快速检查
python3 scripts/preflight.py
node --check package/app/www/maibo.js

# 回归测试
python3 tests/test_0_2_backend.py
python3 tests/test_0_2_frontend.py
python3 tests/test_0_3_notify.py
python3 tests/test_0_3_rework.py
python3 tests/test_alert_disposition.py
python3 tests/test_production_round.py
python3 tests/test_parameter_iteration.py
python3 tests/test_review_round.py
python3 tests/test_production_hardening.py

# 打包（先跑预检 + 全量回归，再调用 fnpack）
bash scripts/package.sh --test
```

本地开发、夹具、打包与发布流程见 [`docs/development.md`](docs/development.md)。

## 文档

- [架构](docs/architecture.md)：模块、数据流、数据库与运行边界
- [数据源](docs/data-sources.md)：读取什么、怎么读、需要什么权限
- [界面规范](docs/ui-spec.md)：视觉语言、状态、图表与交互规则
- [开发手册](docs/development.md)：本地运行、测试、打包与发布
- [路线图](docs/roadmap.md)：已知限制与后续计划
- [更新记录](CHANGELOG.md)

## 许可证

[MIT](LICENSE) © 2026 Silas
