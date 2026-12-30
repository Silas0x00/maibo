"""告警规则默认值、可编辑字段元数据、校验与合并。

规则可被管理员覆盖（只保存覆盖值到 config.json 的 rule_overrides），
未覆盖字段沿用默认值。所有展示文案由当前生效值生成，避免「文案与实现不一致」。
"""
import copy
import math

GB = 1000 ** 3

# 告警严重程度（展示层分级，不改变触发阈值 / 冷却 / 记录逻辑）
# critical 故障 → severe 严重 → warning 警告
SEVERITY_ORDER = ("critical", "severe", "warning")
SEVERITY_LABELS = {"critical": "故障", "severe": "严重", "warning": "警告"}
SEVERITY_FIELDS = {
    "key": "severity", "label": "严重程度", "type": "enum",
    "options": list(SEVERITY_ORDER), "default": "warning",
}

# 提醒方式（0.2.0 D5）：主动提醒（进铃铛 / 弹框 / 需要处理）/ 仅记录（只进记录）/ 停用（不评估）
MODE_ORDER = ("call", "record", "off")
MODE_LABELS = {"call": "主动提醒", "record": "仅记录", "off": "停用"}
MODE_FIELDS = {
    "key": "mode", "label": "提醒方式", "type": "enum",
    "options": list(MODE_ORDER), "labels": MODE_LABELS, "default": "call",
}
# 提醒模式：安静（默认）下这两条窗口规则默认仅记录；标准档下按主动提醒处理
ALERT_PROFILES = ("quiet", "standard")
ALERT_PROFILE_LABELS = {"quiet": "安静", "standard": "标准"}
RECORD_DEFAULT_RULES = ("disk_write", "net_io")


def default_mode_for(rule_id, profile="quiet"):
    """任一规则在某提醒模式下的默认提醒方式。"""
    if profile not in ALERT_PROFILES:
        profile = "quiet"
    if rule_id in RECORD_DEFAULT_RULES and profile == "quiet":
        return "record"
    return "call"

# 每条规则的元数据与可编辑字段定义。
# type: int / float / bool / enum；min / max / step 用于后端校验与前端输入控件。
RULE_META = [
    {
        "id": "temp_high", "name": "CPU 温度过高", "desc": "CPU 封装温度持续超过阈值；GPU / NPU 温度按同一上限标红提示",
        "kind": "threshold", "unit": "°C",
        "hint": "通用建议：轻载 30–50°C、负载 60–85°C；持续 ≥90°C 应检查散热（上限以 CPU 型号规格为准）。",
        "defaults": {"enabled": True, "threshold": 90, "duration_min": 3},
        "fields": [
            {"key": "enabled", "label": "启用", "type": "bool", "default": True},
            {"key": "threshold", "label": "CPU 封装阈值", "unit": "°C", "type": "int",
             "min": 30, "max": 110, "step": 1, "default": 90},
            {"key": "duration_min", "label": "持续时间", "unit": "分钟", "type": "int",
             "min": 1, "max": 60, "step": 1, "default": 3},
        ],
    },
    {
        "id": "disk_temp", "name": "硬盘温度", "desc": "单块机械硬盘 / 固态硬盘温度达到留意或告警阈值",
        "kind": "threshold", "unit": "°C",
        "hint": "通用建议：机械硬盘日常 30–45°C、≥55°C 需警惕；SATA 固态 60°C 留意 / 70°C 告警；NVMe 70°C 留意 / 80°C 告警（高负载短时升温常见）。",
        "defaults": {
            "enabled": True,
            "warn_hdd": 45, "crit_hdd": 55,
            "warn_nvme": 70, "crit_nvme": 80,
            "warn_ssd": 60, "crit_ssd": 70,
            "duration_min": 5,
        },
        "fields": [
            {"key": "enabled", "label": "启用", "type": "bool", "default": True},
            {"key": "warn_hdd", "label": "机械硬盘 留意阈值", "unit": "°C", "type": "int",
             "min": 25, "max": 70, "step": 1, "default": 45},
            {"key": "crit_hdd", "label": "机械硬盘 告警阈值", "unit": "°C", "type": "int",
             "min": 30, "max": 80, "step": 1, "default": 55},
            {"key": "warn_nvme", "label": "NVMe 固态 留意阈值", "unit": "°C", "type": "int",
             "min": 40, "max": 95, "step": 1, "default": 70},
            {"key": "crit_nvme", "label": "NVMe 固态 告警阈值", "unit": "°C", "type": "int",
             "min": 45, "max": 105, "step": 1, "default": 80},
            {"key": "warn_ssd", "label": "SATA 固态 留意阈值", "unit": "°C", "type": "int",
             "min": 35, "max": 85, "step": 1, "default": 60},
            {"key": "crit_ssd", "label": "SATA 固态 告警阈值", "unit": "°C", "type": "int",
             "min": 40, "max": 95, "step": 1, "default": 70},
            {"key": "duration_min", "label": "持续时间", "unit": "分钟", "type": "int",
             "min": 1, "max": 60, "step": 1, "default": 5},
        ],
    },
    {
        "id": "cpu_high", "name": "CPU 占用超过", "desc": "单个容器或进程持续高占用",
        "kind": "sustained", "unit": "CPU %",
        "defaults": {"enabled": True, "threshold": 100, "duration_min": 10},
        "fields": [
            {"key": "enabled", "label": "启用", "type": "bool", "default": True},
            {"key": "threshold", "label": "单容器 / 进程 CPU 阈值（单核 100%）", "unit": "%",
             "type": "int", "min": 25, "max": 1600, "step": 5, "default": 100},
            {"key": "duration_min", "label": "持续时间", "unit": "分钟", "type": "int",
             "min": 1, "max": 240, "step": 1, "default": 10},
        ],
    },
    {
        "id": "mem_low", "name": "内存不足", "desc": "可用内存持续低于阈值",
        "kind": "threshold", "unit": "%",
        "defaults": {"enabled": True, "threshold": 5, "duration_min": 5},
        "fields": [
            {"key": "enabled", "label": "启用", "type": "bool", "default": True},
            {"key": "threshold", "label": "可用内存下限", "unit": "%", "type": "int",
             "min": 1, "max": 50, "step": 1, "default": 5},
            {"key": "duration_min", "label": "持续时间", "unit": "分钟", "type": "int",
             "min": 1, "max": 60, "step": 1, "default": 5},
        ],
    },
    {
        "id": "disk_write", "name": "磁盘写入量", "desc": "统计窗口内磁盘写入量超过阈值",
        "kind": "window", "unit": "GB",
        "defaults": {"enabled": True, "threshold": 5, "window_min": 10},
        "fields": [
            {"key": "enabled", "label": "启用", "type": "bool", "default": True},
            {"key": "threshold", "label": "累计写入量", "unit": "GB", "type": "float",
             "min": 0.5, "max": 200, "step": 0.5, "default": 5},
            {"key": "window_min", "label": "统计窗口", "unit": "分钟", "type": "int",
             "min": 1, "max": 120, "step": 1, "default": 10},
        ],
    },
    {
        "id": "net_io", "name": "网络流量", "desc": "统计窗口内发送或接收量超过阈值",
        "kind": "window", "unit": "GB",
        "defaults": {"enabled": True, "threshold": 1, "window_min": 10},
        "fields": [
            {"key": "enabled", "label": "启用", "type": "bool", "default": True},
            {"key": "threshold", "label": "累计发送或接收量", "unit": "GB", "type": "float",
             "min": 0.1, "max": 200, "step": 0.1, "default": 1},
            {"key": "window_min", "label": "统计窗口", "unit": "分钟", "type": "int",
             "min": 1, "max": 120, "step": 1, "default": 10},
        ],
    },
    {
        "id": "storage_cap", "name": "存储空间容量", "desc": "存储空间已用占比超过留意 / 告警阈值",
        "kind": "threshold", "unit": "%",
        "defaults": {"enabled": True, "warn": 85, "crit": 95, "duration_min": 5},
        "fields": [
            {"key": "enabled", "label": "启用", "type": "bool", "default": True},
            {"key": "warn", "label": "留意阈值", "unit": "%", "type": "int",
             "min": 50, "max": 99, "step": 1, "default": 85},
            {"key": "crit", "label": "告警阈值", "unit": "%", "type": "int",
             "min": 55, "max": 100, "step": 1, "default": 95},
            {"key": "duration_min", "label": "持续时间", "unit": "分钟", "type": "int",
             "min": 1, "max": 60, "step": 1, "default": 5},
        ],
    },
    {
        "id": "array_degraded", "name": "阵列降级", "desc": "RAID 阵列降级或成员故障",
        "kind": "threshold", "unit": "个成员",
        "defaults": {"enabled": True},
        "fields": [
            {"key": "enabled", "label": "启用", "type": "bool", "default": True},
        ],
    },
    {
        "id": "disk_health", "name": "硬盘健康", "desc": "硬盘 SMART 健康异常或坏道相关计数大于 0",
        "kind": "threshold", "unit": "项异常",
        "defaults": {"enabled": True},
        "fields": [
            {"key": "enabled", "label": "启用", "type": "bool", "default": True},
        ],
    },
]

RULE_BY_ID = {r["id"]: r for r in RULE_META}
FIELD_BY_RULE = {r["id"]: {f["key"]: f for f in r["fields"]} for r in RULE_META}

# 各规则默认严重程度（管理员可在 设置 → 告警规则 中覆盖）
RULE_SEVERITY = {
    "temp_high": "severe",
    "cpu_high": "warning",
    "mem_low": "severe",
    "disk_write": "warning",
    "net_io": "warning",
    "disk_temp": "warning",
    "storage_cap": "warning",
    "array_degraded": "critical",
    "disk_health": "critical",
}
# 严重程度与提醒方式对所有规则开放（枚举型字段），默认取 RULE_SEVERITY / 各档位默认值
for _rid, _sev in RULE_SEVERITY.items():
    FIELD_BY_RULE[_rid]["severity"] = dict(SEVERITY_FIELDS, default=_sev)
for _rid in FIELD_BY_RULE:
    FIELD_BY_RULE[_rid]["mode"] = dict(MODE_FIELDS, default=default_mode_for(_rid))


def _fmt_num(x):
    if isinstance(x, float) and x.is_integer():
        return str(int(x))
    return ("%g" % x) if isinstance(x, float) else str(x)


def default_overrides():
    """返回新的空规则覆盖字典。"""
    return {}


def default_values(rule_id):
    """返回指定内置规则的默认阈值深拷贝，避免调用方修改规则定义。"""
    return copy.deepcopy(RULE_BY_ID[rule_id]["defaults"])


def sanitize_overrides(raw):
    """校验并规范化规则覆盖值；非法输入抛 ValueError（中文提示）。"""
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        raise ValueError("规则设置必须是对象")
    out = {}
    for rid, patch in raw.items():
        if rid not in RULE_BY_ID:
            raise ValueError("未知的规则：%s" % rid)
        if not isinstance(patch, dict):
            raise ValueError("规则 %s 的设置必须是对象" % rid)
        specs = FIELD_BY_RULE[rid]
        clean = {}
        for key, val in patch.items():
            if key not in specs:
                raise ValueError("规则 %s 不支持字段：%s" % (rid, key))
            spec = specs[key]
            if spec["type"] == "bool":
                if not isinstance(val, bool):
                    raise ValueError("%s 的「%s」必须是布尔值" % (RULE_BY_ID[rid]["name"], spec["label"]))
                clean[key] = val
                continue
            if spec["type"] == "enum":
                if not isinstance(val, str) or val not in spec["options"]:
                    labels = spec.get("labels") or SEVERITY_LABELS
                    raise ValueError("%s 的「%s」必须是 %s 之一" % (
                        RULE_BY_ID[rid]["name"], spec["label"],
                        " / ".join(labels.get(o, o) for o in spec["options"])))
                clean[key] = val
                continue
            if isinstance(val, bool) or not isinstance(val, (int, float)):
                raise ValueError("%s 的「%s」必须是数字" % (RULE_BY_ID[rid]["name"], spec["label"]))
            if isinstance(val, float) and not math.isfinite(val):
                raise ValueError("%s 的「%s」必须是有效数字" % (RULE_BY_ID[rid]["name"], spec["label"]))
            if spec["type"] == "int":
                if isinstance(val, float) and not val.is_integer():
                    raise ValueError("%s 的「%s」必须是整数" % (RULE_BY_ID[rid]["name"], spec["label"]))
                val = int(val)
            else:
                val = float(val)
                if val.is_integer():
                    val = int(val)
            if val < spec["min"] or val > spec["max"]:
                raise ValueError("%s 的「%s」应在 %s–%s %s 之间" % (
                    RULE_BY_ID[rid]["name"], spec["label"], _fmt_num(spec["min"]),
                    _fmt_num(spec["max"]), spec.get("unit", "")))
            clean[key] = val
        if clean:
            out[rid] = clean
    # 合并默认值后做跨字段校验
    for rid, patch in out.items():
        vals = default_values(rid)
        vals.update(patch)
        if rid == "disk_temp":
            for cls in ("hdd", "nvme", "ssd"):
                if vals["warn_" + cls] >= vals["crit_" + cls]:
                    raise ValueError("硬盘温度的告警阈值必须高于留意阈值（%s）" % (
                        "NVMe" if cls == "nvme" else cls.upper()))
        if rid == "storage_cap" and vals["warn"] >= vals["crit"]:
            raise ValueError("存储空间容量的告警阈值必须高于留意阈值")
    return out


def format_text(rule_id, vals):
    """按规则与阈值生成中文阈值摘要。"""
    if rule_id == "temp_high":
        return "CPU 封装超过 %s°C · 持续 %s 分钟" % (
            _fmt_num(vals["threshold"]), _fmt_num(vals["duration_min"]))
    if rule_id == "cpu_high":
        cores = vals["threshold"] / 100.0
        return "单容器 / 进程 ≥ %s 核（%s%%）· 持续 %s 分钟" % (
            _fmt_num(cores), _fmt_num(vals["threshold"]), _fmt_num(vals["duration_min"]))
    if rule_id == "mem_low":
        return "可用 < %s%% · 持续 %s 分钟" % (
            _fmt_num(vals["threshold"]), _fmt_num(vals["duration_min"]))
    if rule_id in ("disk_write", "net_io"):
        return "每 %s 分钟 %s GB" % (_fmt_num(vals["window_min"]), _fmt_num(vals["threshold"]))
    if rule_id == "disk_temp":
        return "机械硬盘 ≥%s°C / ≥%s°C · SATA 固态 ≥%s°C / ≥%s°C · NVMe ≥%s°C / ≥%s°C（留意 / 告警）· 持续 %s 分钟" % (
            _fmt_num(vals["warn_hdd"]), _fmt_num(vals["crit_hdd"]),
            _fmt_num(vals["warn_ssd"]), _fmt_num(vals["crit_ssd"]),
            _fmt_num(vals["warn_nvme"]), _fmt_num(vals["crit_nvme"]),
            _fmt_num(vals["duration_min"]))
    if rule_id == "storage_cap":
        return "≥%s%% 留意 / ≥%s%% 告警 · 持续 %s 分钟" % (
            _fmt_num(vals["warn"]), _fmt_num(vals["crit"]), _fmt_num(vals["duration_min"]))
    if rule_id == "array_degraded":
        return "成员掉线即记录"
    if rule_id == "disk_health":
        return "健康失败 / 坏道计数 > 0 · 立即记录（SMART 可读时）"
    return ""


def effective_rules(overrides=None, profile="quiet"):
    """把覆盖值合并到默认值，返回告警引擎 / 界面共用的规则列表。"""
    if profile not in ALERT_PROFILES:
        profile = "quiet"
    clean = sanitize_overrides(overrides or {})
    rules = []
    for meta in RULE_META:
        rid = meta["id"]
        vals = default_values(rid)
        vals["severity"] = RULE_SEVERITY.get(rid, "warning")
        vals["mode"] = default_mode_for(rid, profile)
        patch = clean.get(rid) or {}
        vals.update(patch)
        sev = vals.get("severity")
        if sev not in SEVERITY_ORDER:
            sev = "warning"
        mode = vals.get("mode")
        if mode not in MODE_ORDER:
            mode = default_mode_for(rid, profile)
        enabled = bool(vals.get("enabled", True))
        if mode == "off":
            enabled = False
        elif "mode" in patch and "enabled" not in patch:
            enabled = True
        elif not enabled:
            mode = "off"
        if not enabled:
            mode = "off"
        vals["enabled"] = enabled
        vals["mode"] = mode
        fields = copy.deepcopy(meta["fields"])
        fields.append(dict(MODE_FIELDS, default=default_mode_for(rid, profile)))
        fields.append(dict(SEVERITY_FIELDS, default=RULE_SEVERITY.get(rid, "warning")))
        r = {
            "id": rid,
            "name": meta["name"],
            "desc": meta["desc"],
            "hint": meta.get("hint", ""),
            "kind": meta["kind"],
            "unit": meta["unit"],
            "enabled": bool(enabled),
            "mode": mode,
            "mode_label": MODE_LABELS.get(mode, "主动提醒"),
            "severity": sev,
            "severity_label": SEVERITY_LABELS.get(sev, "警告"),
            "values": vals,
            "fields": fields,
            "defaults": dict(copy.deepcopy(meta["defaults"]),
                             severity=RULE_SEVERITY.get(rid, "warning"),
                             mode=default_mode_for(rid, profile)),
            "overridden": sorted(patch.keys()),
            "is_default": not patch,
            "text": format_text(rid, vals),
        }
        if rid == "temp_high":
            r["threshold"] = vals["threshold"]
            r["duration"] = int(vals["duration_min"] * 60)
        elif rid == "cpu_high":
            r["threshold"] = vals["threshold"]
            r["duration"] = int(vals["duration_min"] * 60)
        elif rid == "mem_low":
            r["threshold"] = vals["threshold"]
            r["duration"] = int(vals["duration_min"] * 60)
        elif rid in ("disk_write", "net_io"):
            r["threshold"] = vals["threshold"]
            r["bytes"] = vals["threshold"] * GB
            r["window"] = int(vals["window_min"] * 60)
            r["duration"] = 0
        elif rid == "disk_temp":
            r["threshold"] = vals["crit_hdd"]
            r["duration"] = int(vals["duration_min"] * 60)
            r["tiers"] = {
                "NVMe": (float(vals["warn_nvme"]), float(vals["crit_nvme"]), "NVMe"),
                "HDD": (float(vals["warn_hdd"]), float(vals["crit_hdd"]), "HDD"),
                "SSD": (float(vals["warn_ssd"]), float(vals["crit_ssd"]), "SSD"),
            }
        elif rid == "storage_cap":
            r["threshold"] = vals["crit"]
            r["warn"] = vals["warn"]
            r["crit"] = vals["crit"]
            r["duration"] = int(vals["duration_min"] * 60)
        elif rid == "array_degraded":
            r["threshold"] = 1
            r["duration"] = 0
        elif rid == "disk_health":
            r["threshold"] = 1
            r["duration"] = 0
        rules.append(r)
    return rules
