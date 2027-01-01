"""首屏答案层（服务端单一真源）。

输出 snapshot.judgment：
- level / label / statement：正常 / 留意 / 需要处理（需要处理数量与 pending_count、铃铛同源）；
- todo：需要你做什么（≤3 项，来自待处理告警与 systemd 失败服务）；
- watch：留意项（长期关注 / 稍后提醒的持续告警与失败服务）；
- reasons：可展开的依据（规则、对象、持续、阈值、详情）；
- blind_spots：相关盲区（SMART / 传感器 / PSI / 容器 / 服务等，不直接列 capabilities 全量）；
- recent_changes：最近变化（≤5 条，来自系统事件表）。
"""
from .rules import RULE_BY_ID, SEVERITY_LABELS

BLIND_SPOT_KEYS = ("smart", "sensors", "psi", "containers", "services", "fan")
SEVERITY_WEIGHT = {"critical": 3, "severe": 2, "warning": 1}

# 规则 → 主动作文案与落点页
ACTION_BY_RULE = {
    "temp_high": ("查看 CPU 温度", "cpu"),
    "cpu_high": ("查看高占用对象", "cpu"),
    "mem_low": ("查看内存", "memory"),
    "disk_write": ("查看存储写入", "storage"),
    "net_io": ("查看网络流量", "network"),
    "disk_temp": ("查看硬盘温度", "storage"),
    "storage_cap": ("查看存储空间", "storage"),
    "array_degraded": ("查看阵列", "storage"),
    "disk_health": ("查看硬盘健康", "storage"),
}


def _not_handled(ev):
    """待处理 / 长期关注 / 稍后提醒都算还没处理完；已处理不算。"""
    if ev.get("disposition") == "handled":
        return False
    return True


def _alert_item(ev):
    rule = ev.get("rule") or ""
    info = RULE_BY_ID.get(rule) or {}
    sev = ev.get("severity") or "warning"
    action_label, page = ACTION_BY_RULE.get(rule, ("查看告警", "alerts"))
    return {
        "key": "alert:%s" % ev.get("id"),
        "source": "alert",
        "id": ev.get("id"),
        "rule": rule,
        "rule_name": info.get("name") or rule,
        "title": ev.get("title") or "",
        "subject": ev.get("subject") or "",
        "kind": ev.get("kind") or "",
        "subject_id": ev.get("subject_id") or "",
        "severity": sev,
        "severity_label": SEVERITY_LABELS.get(sev, "警告"),
        "detail": ev.get("detail") or "",
        "peak": ev.get("peak"),
        "threshold": ev.get("threshold"),
        "unit": ev.get("unit") or "",
        "started_at": ev.get("started_at"),
        "duration_seconds": ev.get("duration_seconds") or 0,
        "disposition": ev.get("disposition") or "pending",
        "snoozed": bool(ev.get("snoozed")),
        "record_only": bool(ev.get("record_only")),
        "action_label": action_label,
        "page": page,
    }


def _service_items(failed_units, ignored_units=None):
    ignored = set(ignored_units or [])
    items = []
    for u in (failed_units or []):
        if not isinstance(u, dict):
            continue
        unit = u.get("unit") or u.get("name")
        if not unit or unit in ignored:
            continue
        if len(items) >= 5:
            break
        items.append({
            "key": "service:%s" % unit,
            "source": "service",
            "id": unit,
            "rule": "systemd_failed",
            "rule_name": "系统服务异常",
            "title": "系统服务异常 · %s" % unit,
            "subject": unit,
            "kind": "service",
            "subject_id": unit,
            "severity": "warning",
            "severity_label": "警告",
            "detail": u.get("desc") or "systemd 报告该服务处于失败状态",
            "peak": None,
            "threshold": None,
            "unit": "",
            "started_at": None,
            "duration_seconds": 0,
            "disposition": "pending",
            "snoozed": False,
            "record_only": False,
            "action_label": "查看系统服务",
            "page": "containers",
        })
    return items


def _sort_key(item):
    return (SEVERITY_WEIGHT.get(item.get("severity"), 0), item.get("started_at") or 0)


def _blind_spots(capabilities):
    out = []
    for c in capabilities or []:
        cid = c.get("id")
        if cid not in BLIND_SPOT_KEYS:
            continue
        if c.get("status") not in ("warn", "no"):
            continue
        note = c.get("note") or ""
        if cid == "fan" and "系统内部管理" in note:
            # 平台不暴露风扇转速且不影响任何告警规则，作为固定能力说明，不当作盲区反复提示
            continue
        out.append({
            "key": cid,
            "label": c.get("name") or cid,
            "status_label": c.get("label") or "",
            "reason": note,
        })
    return out


def build_judgment(sample, alerts_data, capabilities, recent_changes=None,
                   failed_units=None, now=None, first_sample_ts=None,
                   ignored_units=None):
    """汇总采样、告警与能力项，生成概览「系统结论」及分区判断。"""
    now = int(now or 0)
    host = (sample or {}).get("host") or {}
    alerts_data = alerts_data or {}
    attention = alerts_data.get("attention") or []
    pending_count = int(alerts_data.get("pending_count") or 0)

    pending_raw = []
    watch_raw = []
    for ev in attention:
        if ev.get("record_only"):
            continue
        if ev.get("disposition") == "pending" and not ev.get("snoozed"):
            pending_raw.append(ev)
        elif _not_handled(ev):
            watch_raw.append(ev)

    pending_items = [_alert_item(ev) for ev in pending_raw]
    pending_items.sort(key=_sort_key, reverse=True)
    watch_items = [_alert_item(ev) for ev in watch_raw]
    watch_items.sort(key=_sort_key, reverse=True)
    service_items = _service_items(failed_units, ignored_units)
    blind_spots = _blind_spots(capabilities)

    # 需要处理只看待处理告警（与 pending_count / 铃铛同源）；
    # 留意 = 其他持续告警（长期关注 / 稍后提醒）+ 失败服务，
    # 计数取完整总数，列表只展示前若干条（超出部分由前端提示「另有 N 项」）
    todo = pending_items[:3]
    watch_all = watch_items + service_items
    alert_watch_total = alerts_data.get("alert_watch_count")
    watch_total = (len(watch_items) if alert_watch_total is None
                   else max(0, int(alert_watch_total))) + len(service_items)
    watch = watch_all[:5]
    if pending_count > 0:
        level = "action"
        label = "%d 项需要处理" % pending_count
        statement = "有 %d 项需要处理" % pending_count
        if pending_items:
            statement += "，请先查看「%s」" % pending_items[0]["rule_name"]
        if watch_total:
            statement += "；另有 %d 项留意" % watch_total
    elif watch_total > 0:
        level = "notice"
        label = "%d 项留意" % watch_total
        first = (watch_items or service_items)[0]
        statement = "暂无需要处理项，%d 项留意：%s" % (watch_total, first["rule_name"])
    else:
        level = "ok"
        if blind_spots:
            label = "暂无异常"
            statement = "已监控项暂无异常，%d 项暂无法读取" % len(blind_spots)
        else:
            label = "一切正常"
            statement = "已监控项一切正常"

    reasons = pending_items + watch_items
    if len(reasons) > 20:
        reasons = reasons[:20]

    # 最近变化：过滤掉已在待办 / 留意里列出的告警触发事件，避免同一批告警重复出现
    shown_alert_ids = set()
    for it in list(todo) + list(watch):
        if it.get("source") == "alert" and it.get("id") is not None:
            shown_alert_ids.add(str(it.get("id")))
    recent = []
    for ev in (recent_changes or []):
        if (ev.get("type") == "alert_trigger"
                and str(ev.get("source_id") or "") in shown_alert_ids):
            continue
        recent.append({
            "id": ev.get("id"),
            "type": ev.get("type"),
            "type_label": ev.get("type_label"),
            "level": ev.get("level"),
            "level_label": ev.get("level_label"),
            "severity": ev.get("severity"),
            "title": ev.get("title"),
            "subject": ev.get("subject"),
            "detail": ev.get("detail"),
            "entity_kind": ev.get("entity_kind"),
            "entity_id": ev.get("entity_id"),
            "source_id": ev.get("source_id"),
            "created_at": ev.get("created_at"),
            "ago_seconds": ev.get("ago_seconds"),
        })
        if len(recent) >= 5:
            break

    monitored_seconds = 0
    if first_sample_ts:
        monitored_seconds = max(0, int(now) - int(first_sample_ts))

    return {
        "level": level,
        "label": label,
        "statement": statement,
        "pending_count": pending_count,
        "watch_count": watch_total,
        "count": pending_count if level == "action" else watch_total,
        "todo": todo,
        "watch": watch,
        "reasons": reasons,
        "blind_spots": blind_spots,
        "recent_changes": recent,
        "recently_recovered": alerts_data.get("recently_recovered") or [],
        "generated_at": int(now),
        "first_sample_ts": int(first_sample_ts) if first_sample_ts else None,
        "monitored_seconds": monitored_seconds,
        "boot_time": host.get("boot_time"),
        "uptime": host.get("uptime"),
    }


def health_list_lines(todo, watch, pending_count, watch_count):
    """一键体检摘要的待处理 / 留意行：列表截断时补「另有 N 项」与「等共 N 项」。"""
    lines = []
    if todo:
        lines.append("需要处理：")
        for it in todo:
            lines.append("- %s" % (it.get("subject") or it.get("title") or it.get("rule_name") or "待处理"))
        pending_more = max(0, int(pending_count or 0) - len(todo))
        if pending_more:
            lines.append("另有 %d 项需要处理，请在告警页查看全部。" % pending_more)
    if watch:
        names = "、".join(
            (it.get("subject") or it.get("title") or it.get("rule_name") or "留意项") for it in watch)
        if int(watch_count or 0) > len(watch):
            lines.append("需留意：%s 等共 %d 项" % (names, int(watch_count)))
        else:
            lines.append("需留意：" + names)
    return lines
