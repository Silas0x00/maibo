"""CSV 导出（告警记录 / 历史聚合）。

- UTF-8 BOM，`text/csv; charset=utf-8`；
- 首行 `#` 元数据写明范围、条数、导出时间与时区；
- 所有文本单元格防公式注入（= + - @ 制表符 回车开头加单引号）；
- 有行数上限；不写临时文件、不联网。
"""
import csv
import io
import time
from datetime import datetime

from .history import AGG_COLUMNS

MAX_ALERT_ROWS = 5000
MAX_HISTORY_ROWS = 50000
FORMULA_GUARD = ("=", "+", "-", "@", "\t", "\r")

DISPOSITION_LABELS = {
    "pending": "待处理",
    "watching": "长期关注",
    "handled": "已处理",
    "recovered": "已恢复",
}

GRANULARITY_LABELS = {
    "minute": "1 分钟聚合",
    "hour": "1 小时聚合",
    "day": "日聚合",
}

GRANULARITY_TABLES = {
    "minute": "minutes",
    "hour": "hours",
    "day": "days",
}

AGG_LABELS = {
    "cpu": ("CPU 使用率", "%"),
    "mem": ("内存使用率", "%"),
    "disk_r": ("磁盘读", "MB/s"),
    "disk_w": ("磁盘写", "MB/s"),
    "net_rx": ("网络接收", "MB/s"),
    "net_tx": ("网络发送", "MB/s"),
    "temp_cpu": ("CPU 温度", "°C"),
    "temp_disk": ("硬盘温度", "°C"),
    "dcpu": ("容器 CPU", "%"),
    "gpu_util": ("GPU 利用率", "%"),
    "npu_util": ("NPU 利用率", "%"),
}

BYTE_COLUMNS = (
    ("rx_bytes", "接收字节合计"),
    ("tx_bytes", "发送字节合计"),
    ("dr_bytes", "读盘字节合计"),
    ("dw_bytes", "写盘字节合计"),
    ("sample_count", "样本数"),
)


def safe_cell(value):
    """单元格转义：数字保持数字，文本以公式前缀开头时加单引号。"""
    if value is None:
        return ""
    if isinstance(value, bool):
        return "是" if value else "否"
    if isinstance(value, (int, float)):
        return value
    s = str(value)
    if s and s[0] in FORMULA_GUARD:
        return "'" + s
    return s


def tz_label(ts=None):
    """返回本机时区偏移标签（如 UTC+08:00）；可按给定 Unix 时间戳计算。"""
    ts = time.time() if ts is None else ts
    offset = datetime.fromtimestamp(ts).astimezone().utcoffset()
    secs = int(offset.total_seconds()) if offset is not None else 0
    sign = "+" if secs >= 0 else "-"
    secs = abs(secs)
    return "UTC%s%02d:%02d" % (sign, secs // 3600, (secs % 3600) // 60)


def fmt_ts(ts):
    """把 Unix 时间戳格式化为本地时间文本；空值或非法输入返回空串。"""
    if ts is None:
        return ""
    try:
        return datetime.fromtimestamp(int(ts)).strftime("%Y-%m-%d %H:%M:%S")
    except (TypeError, ValueError, OverflowError, OSError):
        return ""


def _meta_line(kind, scope_desc, n, now, truncated, limit):
    now = int(now or time.time())
    parts = ["脉搏 Maibo %s导出" % kind, "范围：%s" % (scope_desc or "全部"),
             "条数：%d" % n, "导出时间：%s（%s）" % (fmt_ts(now), tz_label(now))]
    if truncated:
        parts.append("已达上限，仅导出前 %d 条" % limit)
    return "# " + " | ".join(parts)


def _render(rows, meta, now):
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\r\n")
    writer.writerow([meta])
    for row in rows:
        writer.writerow([safe_cell(v) for v in row])
    return ("\ufeff" + buf.getvalue()).encode("utf-8")


def export_alerts_csv(events, scope_desc, now=None, truncated=False,
                      limit=MAX_ALERT_ROWS):
    """告警记录 CSV：events 为 AlertEngine._decorate 后的字典列表。"""
    now_i = int(now or time.time())
    tz = tz_label(now_i)
    header = [
        "编号", "规则", "规则名称", "标题", "对象", "严重程度", "处置状态", "提醒方式",
        "峰值", "阈值", "单位", "开始时间（%s）" % tz, "结束时间（%s）" % tz,
        "持续秒数", "详情",
    ]
    rows = [header]
    for ev in events or []:
        rows.append([
            ev.get("id"),
            ev.get("rule"),
            ev.get("rule_name") or ev.get("rule"),
            ev.get("title"),
            ev.get("subject"),
            ev.get("severity_label") or ev.get("severity"),
            DISPOSITION_LABELS.get(ev.get("disposition"), ev.get("disposition") or ""),
            "仅记录" if ev.get("record_only") else "主动提醒",
            ev.get("peak"),
            ev.get("threshold"),
            ev.get("unit"),
            fmt_ts(ev.get("started_at")),
            fmt_ts(ev.get("ended_at")),
            ev.get("duration_seconds"),
            ev.get("detail"),
        ])
    meta = _meta_line("告警记录", scope_desc, len(events or []), now_i, truncated, limit)
    return _render(rows, meta, now_i)


def history_columns(granularity):
    """返回历史聚合导出的列名与中文表头二元组（按聚合口径扩展均值 / 最高 / 最低列）。"""
    cols = ["ts"]
    headers = ["时间（%s）" % tz_label()]
    for name, _avg, mx, mn in AGG_COLUMNS:
        label, unit = AGG_LABELS.get(name, (name, ""))
        cols.append("%s_avg" % name)
        headers.append("%s均值（%s）" % (label, unit) if unit else "%s均值" % label)
        if mx:
            cols.append("%s_max" % name)
            headers.append("%s最高（%s）" % (label, unit) if unit else "%s最高" % label)
        if mn:
            cols.append("%s_min" % name)
            headers.append("%s最低（%s）" % (label, unit) if unit else "%s最低" % label)
    for col, label in BYTE_COLUMNS:
        cols.append(col)
        headers.append(label)
    return cols, headers


def export_history_csv(rows, granularity, scope_desc, now=None, truncated=False,
                       limit=MAX_HISTORY_ROWS):
    """历史聚合 CSV：rows 为 minutes / hours / days 表的行（sqlite3.Row 或 dict）。"""
    now_i = int(now or time.time())
    cols, headers = history_columns(granularity)
    out = [headers]
    for raw in rows or []:
        row = dict(raw)
        line = []
        for col in cols:
            val = row.get(col)
            if col == "ts":
                line.append(fmt_ts(val))
            elif isinstance(val, float):
                line.append(round(val, 2))
            else:
                line.append(val)
        out.append(line)
    meta = _meta_line("历史聚合", scope_desc, len(rows or []), now_i, truncated, limit)
    return _render(out, meta, now_i)
