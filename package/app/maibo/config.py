"""路径、环境变量与用户设置。

生产环境由 fnOS 注入 TRIM_APPDEST / TRIM_PKGETC / TRIM_PKGVAR / TRIM_PKGTMP；
本地调试用 MAIBO_DEV=1 + MAIBO_DATA_DIR 指向临时目录，不触碰系统路径。
"""
import json
import logging
import os
import re
import tempfile
import threading
from pathlib import Path

from .notify import DEFAULT_NOTIFY_CONFIG, sanitize_notify_config
from .rules import sanitize_overrides

log = logging.getLogger("maibo.config")

DEFAULT_GATEWAY_PREFIX = "/app/com-silasspace-maibo"

CONFIG_VERSION = 4

DEFAULT_SETTINGS = {
    "version": 1,
    "config_version": CONFIG_VERSION,
    "refresh_interval": 2,
    "alert_profile": "quiet",
    "theme": "light",
    "collect": {
        "sensors": True,
        "containers": True,
        "smart": True,
        "history": True,
        "process_history": True,
        "wake_hdd": False,
    },
    "rule_overrides": {},
    "notify": json.loads(json.dumps(DEFAULT_NOTIFY_CONFIG)),
    "watchlist": [],
    "aliases": {},
    "ignored_services": [],
}

COLLECT_KEYS = ("sensors", "containers", "smart", "history", "process_history", "wake_hdd")
REFRESH_CHOICES = (1, 2, 5, 10)
ALERT_PROFILES = ("quiet", "standard")
ALERT_PROFILE_LABELS = {"quiet": "安静", "standard": "标准"}
THEMES = ("light", "dark")
THEME_LABELS = {"light": "浅色", "dark": "深色"}

# 关注对象与别名：只接受磁盘 / 容器 / 服务 / 进程四类对象的稳定标识
ENTITY_KEY_RE = re.compile(r"^(disk|container|service|process):[A-Za-z0-9_.:@\-]{1,120}$")
UNIT_NAME_RE = re.compile(r"^[A-Za-z0-9_.@:\\\-]{1,160}$")
MAX_WATCH_ITEMS = 100
MAX_ALIAS_ITEMS = 100
MAX_ALIAS_LEN = 32
MAX_IGNORED_SERVICES = 100


def sanitize_entity_key(key):
    """校验并规范化对象标识（disk / container / service / process 前缀）；非法时抛 ValueError。"""
    if not isinstance(key, str):
        raise ValueError("对象标识必须是文本")
    key = key.strip()
    if not key or len(key) > 160 or not ENTITY_KEY_RE.match(key):
        raise ValueError("对象标识只能是 disk / container / service / process 与有效编号")
    return key


def sanitize_watchlist(raw):
    """校验关注对象列表：逐项规范化对象标识并去重保序。"""
    if not isinstance(raw, list):
        raise ValueError("关注列表必须是数组")
    if len(raw) > MAX_WATCH_ITEMS:
        raise ValueError("关注对象最多 %d 个" % MAX_WATCH_ITEMS)
    out = []
    seen = set()
    for item in raw:
        key = sanitize_entity_key(item)
        if key not in seen:
            seen.add(key)
            out.append(key)
    return out


def sanitize_aliases(raw):
    """校验并规范化对象别名（键为对象标识，值为去空白的短文本）。"""
    if not isinstance(raw, dict):
        raise ValueError("别名必须是对象")
    if len(raw) > MAX_ALIAS_ITEMS:
        raise ValueError("别名最多 %d 个" % MAX_ALIAS_ITEMS)
    out = {}
    for key, value in raw.items():
        k = sanitize_entity_key(key)
        if not isinstance(value, str):
            raise ValueError("别名必须是文本")
        alias = value.strip()
        if any(ch in alias for ch in ("\n", "\r", "\t")) or any(ord(ch) < 32 for ch in alias):
            raise ValueError("别名不能包含控制字符")
        if len(alias) > MAX_ALIAS_LEN:
            raise ValueError("别名最多 %d 个字符" % MAX_ALIAS_LEN)
        if alias:
            out[k] = alias
    return out


def sanitize_ignored_services(raw):
    """校验忽略的失败服务列表：元素为 systemd 服务单元名，去空白去重保序。"""
    if not isinstance(raw, list):
        raise ValueError("忽略的服务列表必须是数组")
    if len(raw) > MAX_IGNORED_SERVICES:
        raise ValueError("忽略的服务最多 %d 个" % MAX_IGNORED_SERVICES)
    out = []
    seen = set()
    for item in raw:
        if not isinstance(item, str):
            raise ValueError("服务名必须是文本")
        unit = item.strip()
        if not unit or len(unit) > 160 or not UNIT_NAME_RE.match(unit):
            raise ValueError("服务名只能是 systemd 服务单元名")
        if unit not in seen:
            seen.add(unit)
            out.append(unit)
    return out


def _env_path(name, fallback):
    value = os.environ.get(name)
    return Path(value) if value else Path(fallback)


class Paths:
    """应用运行时用到的全部目录与文件。"""

    def __init__(self, appdest=None, etcdir=None, vardir=None, tmpdir=None,
                 proc_root=None, sys_root=None, etc_root=None,
                 vol_root=None, run_root=None,
                 socket_path=None, docker_sock=None, gateway_prefix=None,
                 dev=None):
        here = Path(__file__).resolve().parent          # app/maibo
        app_root = here.parent                          # app
        data_dir = os.environ.get("MAIBO_DATA_DIR")
        self.dev = dev if dev is not None else os.environ.get("MAIBO_DEV") == "1"

        if appdest is not None:
            self.appdest = Path(appdest)
        elif os.environ.get("TRIM_APPDEST"):
            self.appdest = Path(os.environ["TRIM_APPDEST"])
        else:
            self.appdest = app_root

        if etcdir is not None:
            self.etcdir = Path(etcdir)
        elif data_dir:
            self.etcdir = Path(data_dir) / "etc"
        else:
            self.etcdir = _env_path("TRIM_PKGETC", self.appdest / "etc")

        if vardir is not None:
            self.vardir = Path(vardir)
        elif data_dir:
            self.vardir = Path(data_dir) / "var"
        else:
            self.vardir = _env_path("TRIM_PKGVAR", self.appdest / "var")

        if tmpdir is not None:
            self.tmpdir = Path(tmpdir)
        elif data_dir:
            self.tmpdir = Path(data_dir) / "tmp"
        else:
            self.tmpdir = _env_path("TRIM_PKGTMP", self.appdest / "tmp")

        self.www_dir = app_root / "www"
        self.settings_path = self.etcdir / "config.json"
        self.notify_secrets_path = self.etcdir / "notify-secrets.json"
        self.db_path = self.vardir / "maibo.db"
        self.log_path = self.vardir / "app.log"
        self.socket_path = Path(socket_path) if socket_path else Path(
            os.environ.get("SOCKET_PATH", str(self.appdest / "app.sock")))
        self.gateway_prefix = gateway_prefix or os.environ.get(
            "GATEWAY_PREFIX", DEFAULT_GATEWAY_PREFIX)

        # 数据来源根目录：便于测试时替换为夹具目录
        self.proc = Path(proc_root) if proc_root else Path(
            os.environ.get("MAIBO_PROC_ROOT", "/proc"))
        self.sys = Path(sys_root) if sys_root else Path(
            os.environ.get("MAIBO_SYS_ROOT", "/sys"))
        self.etc = Path(etc_root) if etc_root else Path(
            os.environ.get("MAIBO_ETC_ROOT", "/etc"))
        # 仅测试用：把 /volN 挂载点映射到夹具目录，生产保持 /
        self.vol_root = Path(vol_root) if vol_root else Path(
            os.environ.get("MAIBO_VOL_ROOT", "/"))
        self.run = Path(run_root) if run_root else Path(
            os.environ.get("MAIBO_RUN_ROOT", "/run"))
        self.docker_sock = docker_sock or os.environ.get(
            "MAIBO_DOCKER_SOCK", "/var/run/docker.sock")

    def ensure_dirs(self):
        for d in (self.etcdir, self.vardir, self.tmpdir):
            d.mkdir(parents=True, exist_ok=True)


def sanitize_settings(raw, base=None):
    """把任意输入收敛成合法设置；非法字段抛 ValueError。"""
    if base is None:
        base = json.loads(json.dumps(DEFAULT_SETTINGS))
    if not isinstance(raw, dict):
        raise ValueError("设置必须是 JSON 对象")
    out = json.loads(json.dumps(base))

    if "refresh_interval" in raw:
        val = raw["refresh_interval"]
        if isinstance(val, bool) or not isinstance(val, int) or val not in REFRESH_CHOICES:
            raise ValueError("刷新间隔只能是 1 / 2 / 5 / 10 秒")
        out["refresh_interval"] = val

    if "collect" in raw:
        collect = raw["collect"]
        if not isinstance(collect, dict):
            raise ValueError("collect 必须是对象")
        for key, val in collect.items():
            if key not in COLLECT_KEYS:
                raise ValueError("未知的采集开关：%s" % key)
            if not isinstance(val, bool):
                raise ValueError("采集开关必须是布尔值：%s" % key)
            out["collect"][key] = val

    if "rule_overrides" in raw:
        out["rule_overrides"] = sanitize_overrides(raw["rule_overrides"])

    if "alert_profile" in raw:
        val = raw["alert_profile"]
        if not isinstance(val, str) or val not in ALERT_PROFILES:
            raise ValueError("提醒模式只能是 安静 / 标准")
        out["alert_profile"] = val

    if "theme" in raw:
        val = raw["theme"]
        if not isinstance(val, str) or val not in THEMES:
            raise ValueError("外观主题只能是 浅色 / 深色")
        out["theme"] = val

    if "notify" in raw:
        out["notify"] = sanitize_notify_config(raw["notify"], base=out.get("notify"))

    if "watchlist" in raw:
        out["watchlist"] = sanitize_watchlist(raw["watchlist"])

    if "aliases" in raw:
        out["aliases"] = sanitize_aliases(raw["aliases"])

    if "ignored_services" in raw:
        out["ignored_services"] = sanitize_ignored_services(raw["ignored_services"])

    # version / config_version 由本函数自行写入；读回文件时允许出现，但忽略其值
    unknown = set(raw) - {"version", "config_version", "refresh_interval",
                          "collect", "rule_overrides", "alert_profile", "theme",
                          "notify", "watchlist", "aliases", "ignored_services"}
    if unknown:
        raise ValueError("未知的设置项：%s" % ", ".join(sorted(unknown)))

    out["version"] = 1
    out["config_version"] = CONFIG_VERSION
    return out


class SettingsStore:
    """线程安全的 config.json 读写（配置目录，权限 0600）。"""

    def __init__(self, path):
        self.path = Path(path)
        self._lock = threading.Lock()
        self._data = None

    def load(self):
        with self._lock:
            if self._data is None:
                self._data = self._read()
            return json.loads(json.dumps(self._data))

    def _read(self):
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
            return sanitize_settings(raw)
        except FileNotFoundError:
            return json.loads(json.dumps(DEFAULT_SETTINGS))
        except (OSError, ValueError, json.JSONDecodeError) as exc:
            log.warning("读取设置失败，已恢复默认值：%s", exc)
            return json.loads(json.dumps(DEFAULT_SETTINGS))

    def update(self, patch):
        with self._lock:
            if self._data is None:
                self._data = self._read()
            new_data = sanitize_settings(patch, base=self._data)
            self._write(new_data)
            self._data = new_data
            return json.loads(json.dumps(new_data))

    def _write(self, data):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp_name = tempfile.mkstemp(prefix=".config.", dir=str(self.path.parent))
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False, indent=2)
                f.flush()
                os.fsync(f.fileno())
            os.chmod(tmp_name, 0o600)
            os.replace(tmp_name, self.path)
        except Exception:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
            raise
