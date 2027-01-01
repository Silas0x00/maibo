# Maibo · 脉搏

[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE) ![platform](https://img.shields.io/badge/platform-fnOS-lightgrey) [![release](https://img.shields.io/github/v/release/Silas0x00/maibo?color=blue)](https://github.com/Silas0x00/maibo/releases)

**A local-first system monitor for fnOS (飞牛 fnOS).**

English | [简体中文](README.zh-CN.md)

![Maibo overview](docs/assets/screenshots/01-overview.png)

Maibo gives you a clear view of what your NAS is doing right now and how it has been behaving over time: CPU, memory, storage, network, GPU / NPU, temperature sensors, containers, system services, and listening ports — with a system conclusion, one-click health check, look-back views, built-in alerts, optional external notifications, and a light / dark interface.

## Features

- **Live metrics** — CPU (total and per core, governor and core type), memory, storage pools and disks, network interfaces, GPU / NPU, temperature sensors, containers, systemd services, and listening ports.
- **System conclusion and one-click health check** — the overview states what needs attention (status, actions, observations, recent changes, and unreadable items) with a 30-second first-run card; the one-click health check produces a text report and a copyable summary without host name / IP / serial numbers.
- **History and patterns** — 1-second samples rolled up into minute / hour / day buckets in local SQLite; 1 hour, 24 hours, 7 days, and 30 days views with averages and peaks. The overview's look-back view provides event replay and hourly / weekday patterns (median baseline, normal range, and same-type days), and the recent 24-hour process history is recorded by default (can be disabled in Settings).
- **Actionable alerts** — nine built-in rules (temperature, CPU, memory, disk write, network traffic, disk temperature, storage capacity, array degradation, disk health), editable thresholds and durations, severity levels, alert profiles (quiet / standard), per-rule reminder modes (notify / record only / off), four-state disposition (pending / watching / handled / recovered), snooze, recovery notices, and a notification center; alert disposition is admin-only, and alert records and history rollups export to CSV.
- **Optional external notifications** — admins can push alerts by severity to Feishu (one-click authorization for app DMs; group-bot webhook as a fallback), email (SMTP), or a generic webhook from Settings → Notifications, with recovery notices, sending test messages, delivery logs (collapsible, paged, filterable by channel / result), and bounded retries. External channels are off by default; credentials stay in a local 0600 file and are never echoed back or written to logs.
- **Monitoring context and container diagnostics** — Containers & Services has four tabs (containers / services / ports / catalog); the catalog groups by Compose project with config checks and Docker engine usage, admins can view masked recent container logs and config details on demand, watchlist and aliases are supported, and Docker container events join system events. HDD sleep protection skips temperature and SMART reads for sleeping disks by default, with a "wake sleeping HDDs" option in Settings.
- **Deep detail drawers** — every container, process, disk, network interface, GPU / NPU, port, service, and alert opens a detail drawer with live values and recent trends.
- **Built for fnOS** — runs as an unprivileged package user behind the fnOS unified gateway, installs from the App Center, and stores all data under the app's own `TRIM_*` directories.
- **Comfortable to use** — Chinese UI, light / dark theme, simple / professional storage views, instant-save settings, keyboard navigation, reduced-motion support, and an in-app guided tour.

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

### Privileged build (GitHub only)

A separate build with the package name `com.silasspace.maibo.priv` is attached to GitHub Releases for installations that need SMART health data (health status, wear, power-on hours, bad-sector counters). It is not submitted to the fnOS App Center and is not updated through App Center:

- The lifecycle script starts a minimal read-only helper as root, then drops the web and collector service to the `maibo_priv` account with `runuser`. The helper listens only on a local Unix socket in the app data directory (group-readable, peer-UID checked), accepts only `ping` and `smart`, runs `smartctl` with fixed arguments and a verified device name, and enforces a timeout and output limit; it uses no shell and no network.
- The store package (`com.silasspace.maibo`) is unchanged: `run-as=package`, no root and no helper.
- The privileged build uses its own app name and data directories; do not run it at the same time as the store build. If the helper is not running, SMART falls back to the normal unprivileged read and the capabilities list says so.
- Install it manually from the release asset `com.silasspace.maibo.priv-<version>.fpk` (App Center → **手动安装** → **从 NAS 添加**). It is served at `/app/com-silasspace-maibo-priv`.

## Permissions and limitations

Maibo is local-first by default and intentionally minimal in what it touches:

- The store build runs as the package user (`run-as=package`), with no root privileges and no privilege-escalation helper. The GitHub-only privileged build keeps root only in its lifecycle script for the read-only SMART helper and runs the service itself as its own app account.
- Reads local system interfaces (`/proc`, `/sys`, `statfs`, the local Docker Engine socket) and writes only to its own configuration, data, and temporary directories provided through `TRIM_PKGETC` / `TRIM_PKGVAR` / `TRIM_PKGTMP`.
- No account, no cloud service, and no telemetry; external notification channels are off by default and only contact the endpoints an admin explicitly configures and enables.
- **SMART health data** (health status, wear, power-on hours, bad-sector counters) requires system permissions that are not available to an ordinary app package; where unreadable, the UI says so instead of guessing. Only the privileged build reads it, through the read-only helper; the store build keeps reporting it as unreadable.
- **HDD sleep protection** — by default, sleeping or unknown-state mechanical disks are skipped for temperature and SMART reads (shown as "asleep / sleeping"); enabling "wake sleeping HDDs" allows reads and may wake them, and the system or other programs may still wake disks.
- **Fan RPM** is managed internally by fnOS and is not exposed to apps through hwmon; the fan panel appears only when a reading is available.
- **Port ownership** is resolved from `/proc/<pid>/fd` for processes in the same account, Docker port mappings, and optional read-only `systemctl list-sockets`; other processes are shown by system account or as unidentified.
- Single-disk storage pools are presented as **single disk / no redundancy**, not as RAID.
- NPU and some GPU telemetry depend on what the vendor driver exposes through sysfs; unavailable readings are shown as `—` with an explanation.

## Development

Requirements: Python 3 (the app targets Python 3.12) and Node.js for the JavaScript syntax check. `fnpack` is required only for packaging. Frontend source fragments are concatenated into `package/app/www/maibo.js` by `scripts/build_frontend.py`; there are no npm dependencies.

```bash
# quick checks
python3 scripts/preflight.py
python3 scripts/build_frontend.py --check
node --check package/app/www/maibo.js

# regression suites (auto-discovers all 24 test files; runs preflight first)
python3 scripts/preflight.py --tests

# rebuild the frontend bundle after editing frontend/src/*.js
python3 scripts/build_frontend.py

# package (runs preflight + tests + fnpack build)
bash scripts/package.sh --test

# build the privileged variant (GitHub-only app name)
bash scripts/package.sh --privileged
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
