# Maibo · 脉搏

[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE) ![platform](https://img.shields.io/badge/platform-fnOS-lightgrey) [![release](https://img.shields.io/github/v/release/Silas0x00/maibo?color=blue)](https://github.com/Silas0x00/maibo/releases)

**A local-first system monitor for fnOS (飞牛 fnOS).**

English | [简体中文](README.zh-CN.md)

![Maibo overview](docs/assets/screenshots/01-overview.png)

Maibo gives you a clear view of what your NAS is doing right now and how it has been behaving over time: CPU, memory, storage, network, GPU / NPU, temperature sensors, containers, system services, and listening ports — with built-in alerts, multi-resolution history, and a light / dark interface.

## Features

- **Live metrics** — CPU (total and per core), memory, storage pools and disks, network interfaces, GPU / NPU, temperature sensors, containers, systemd services, and listening ports.
- **History that survives refreshes** — 1-second samples rolled up into minute / hour / day buckets in local SQLite; 1 hour, 24 hours, 7 days, and 30 days views with averages and peaks.
- **Actionable alerts** — nine built-in rules (temperature, CPU, memory, disk write, network traffic, disk temperature, storage capacity, array degradation, disk health), editable thresholds and durations, severity levels, four-state disposition (pending / watching / handled / recovered), snooze, recovery notices, and a notification center.
- **Optional external notifications** — admins can push alerts by severity to a Feishu bot, email (SMTP), or a generic webhook from Settings → Notifications, with recovery notices, sending test messages, delivery logs, and bounded retries. External channels are off by default; credentials stay in a local 0600 file and are never echoed back.
- **Deep detail drawers** — every container, process, disk, network interface, GPU / NPU, port, service, and alert opens a detail drawer with live values and recent trends.
- **Built for fnOS** — runs as an unprivileged package user behind the fnOS unified gateway, installs from the App Center, and stores all data under the app's own `TRIM_*` directories.
- **Comfortable to use** — Chinese UI, light / dark theme, simple / professional storage views, keyboard navigation, reduced-motion support, and an in-app guided tour.

## Screenshots

| Overview | Storage | Alerts |
| --- | --- | --- |
| ![Overview](docs/assets/screenshots/01-overview.png) | ![Storage](docs/assets/screenshots/04-storage.png) | ![Alerts](docs/assets/screenshots/07-alerts.png) |

Dark theme:

![Overview in dark theme](docs/assets/screenshots/08-overview-dark.png)

More screenshots live in [`docs/assets/screenshots/`](docs/assets/screenshots/).

## Requirements

- fnOS **1.2.1202** or later (tested baseline)
- x86_64 platform
- The `python312` runtime dependency (declared in `package/manifest`)

## Installation

Once published in the fnOS App Center, install **脉搏 Maibo** from there.

To install a local build or release package manually:

1. Download `com.silasspace.maibo-<version>.fpk` from the Releases page (or build it yourself; see below).
2. Open the fnOS App Center → **手动安装** (Manual install) → **从 NAS 添加** (Add from NAS) and choose the `.fpk` file.

The app is served behind the unified gateway at `/app/com-silasspace-maibo`.

## Permissions and limitations

Maibo is local-first by default and intentionally minimal in what it touches:

- Runs as the package user (`run-as=package`), with no root privileges and no privilege-escalation helper.
- Reads local system interfaces (`/proc`, `/sys`, `statfs`, the local Docker Engine socket) and writes only to its own configuration, data, and temporary directories provided through `TRIM_PKGETC` / `TRIM_PKGVAR` / `TRIM_PKGTMP`.
- No account, no cloud service, and no telemetry; external notification channels are off by default and only contact the endpoints an admin explicitly configures and enables.
- **SMART health data** (health status, wear, power-on hours, bad-sector counters) requires system permissions that are not available to an ordinary app package; where unreadable, the UI says so instead of guessing.
- **Fan RPM** is managed internally by fnOS and is not exposed to apps through hwmon; the fan panel appears only when a reading is available.
- **Port ownership** is resolved from `/proc/<pid>/fd` for processes in the same account, Docker port mappings, and optional read-only `systemctl list-sockets`; other processes are shown by system account or as unidentified.
- Single-disk storage pools are presented as **single disk / no redundancy**, not as RAID.
- NPU and some GPU telemetry depend on what the vendor driver exposes through sysfs; unavailable readings are shown as `—` with an explanation.

## Development

Requirements: Python 3 (the app targets Python 3.12) and Node.js for the JavaScript syntax check. `fnpack` is required only for packaging.

```bash
# quick checks
python3 scripts/preflight.py
node --check package/app/www/maibo.js

# regression suites
python3 tests/test_0_2_backend.py
python3 tests/test_0_2_frontend.py
python3 tests/test_0_3_notify.py
python3 tests/test_0_3_rework.py
python3 tests/test_alert_disposition.py
python3 tests/test_production_round.py
python3 tests/test_parameter_iteration.py
python3 tests/test_review_round.py
python3 tests/test_production_hardening.py

# package (runs preflight + tests + fnpack build)
bash scripts/package.sh --test
```

For local development, fixtures, packaging, and release steps, see [`docs/development.md`](docs/development.md).

## Documentation

- [Architecture](docs/architecture.md) — modules, data flow, database, and runtime boundaries
- [Data sources](docs/data-sources.md) — what is read, how, and under which permissions
- [UI specification](docs/ui-spec.md) — visual language, states, charts, and interaction rules
- [Development](docs/development.md) — local setup, tests, packaging, and release
- [Roadmap](docs/roadmap.md) — known limitations and planned work
- [Changelog](CHANGELOG.md)

## License

[MIT](LICENSE) © 2026 Silas
