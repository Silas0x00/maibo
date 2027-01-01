#!/usr/bin/env python3
"""0.6.34–0.6.35 设置体验与主题同步回归测试（不依赖真机、不访问外网、不写仓库文件）。

覆盖：
1. 主题配置：config.json 的 theme 字段（默认 light / 取值校验 / 未知字段 / config_version 4 /
   旧配置补默认 / SettingsStore 持久化重载）
2. HTTP 接口：PUT /api/settings/theme 所有登录用户可写、非法值 / 多余字段 / 非对象 400、
   未登录 401；PUT /api/settings 仍仅管理员；GET /api/settings 与 /api/snapshot 回显 theme
3. 前端：外观分段 #setTheme 与顶栏共用 putThemeSetting / adoptServerTheme、保护窗口、
   旧版本地深色迁移、跨标签同步更新 ?theme= 与显式预览判定（0.6.35）、
   恢复默认写 theme: 'light'、重置本机偏好 5 个 key（不含 maibo-theme）
4. 界面：通知说明精简（无 0600 / 日志字样）、导出区 #exportGrain + #exportHistoryBtn 与响应式
5. 文档与版本：五处版本与 Webhook 示例 0.6.35、CHANGELOG / AGENTS / ui-spec / data-sources /
   architecture / development / roadmap / README 同步
"""
import json
import os
import re
import sys
import tempfile
import threading
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "package" / "app"))

from maibo import VERSION  # noqa: E402
from maibo.config import (  # noqa: E402
    CONFIG_VERSION, DEFAULT_SETTINGS, Paths, SettingsStore, sanitize_settings,
)

PASS = 0
PREFIX = "/app/com-silasspace-maibo"


def check(cond, msg):
    global PASS
    if not cond:
        raise AssertionError(msg)
    PASS += 1
    print("  ✓", msg)


def expect_value_error(fn, msg):
    try:
        fn()
    except ValueError:
        check(True, msg)
        return
    raise AssertionError(msg)


# ---------- [1] 配置字段 ----------

def test_config_theme():
    print("[1] theme 配置字段与校验")
    check(DEFAULT_SETTINGS.get("theme") == "light", "默认主题为 light")
    check(sanitize_settings({})["theme"] == "light", "空 patch 补齐默认 theme=light")
    check(sanitize_settings({"theme": "dark"})["theme"] == "dark", "接受 dark")
    check(sanitize_settings({"theme": "light"})["theme"] == "light", "接受 light")
    for bad in ("loud", "", "DARK", " dark", True, False, 1, None, ["dark"], {"theme": "dark"}):
        expect_value_error(lambda b=bad: sanitize_settings({"theme": b}),
                           "非法主题值 %r 被拒绝" % (bad,))
    try:
        sanitize_settings({"theme": "loud"})
    except ValueError as exc:
        check("浅色 / 深色" in str(exc), "非法主题错误提示为中文取值说明")
    expect_value_error(lambda: sanitize_settings({"theme": "dark", "bogus": 1}),
                       "theme 之外未知设置项仍被拒绝")
    check(CONFIG_VERSION == 4 and sanitize_settings({"theme": "dark"})["config_version"] == 4,
          "config_version 保持 4")

    with tempfile.TemporaryDirectory(prefix="maibo-theme-") as tmp:
        paths = Paths(etcdir=os.path.join(tmp, "etc"),
                      vardir=os.path.join(tmp, "var"),
                      tmpdir=os.path.join(tmp, "tmp"))
        store = SettingsStore(paths.settings_path)
        check(store.load()["theme"] == "light", "新配置默认 theme=light")
        updated = store.update({"theme": "dark"})
        check(updated["theme"] == "dark", "update 写入 theme=dark")
        raw = json.loads(Path(paths.settings_path).read_text(encoding="utf-8"))
        check(raw["theme"] == "dark" and raw["config_version"] == 4,
              "config.json 落盘 theme=dark 且 config_version=4")
        reloaded = SettingsStore(paths.settings_path)
        check(reloaded.load()["theme"] == "dark", "重新读取配置保留 theme=dark")

        # 旧配置没有 theme：读回自动补默认，不丢既有字段
        legacy = {"version": 1, "config_version": 4, "refresh_interval": 5,
                  "alert_profile": "standard",
                  "collect": {"sensors": True, "containers": True, "smart": True,
                              "history": True, "process_history": True, "wake_hdd": True}}
        Path(paths.settings_path).write_text(json.dumps(legacy), encoding="utf-8")
        migrated = SettingsStore(paths.settings_path).load()
        check(migrated["theme"] == "light" and migrated["refresh_interval"] == 5
              and migrated["alert_profile"] == "standard" and migrated["collect"]["wake_hdd"] is True
              and migrated["config_version"] == 4,
              "旧配置无 theme 时自动补 light 并保留其它设置")


# ---------- [2] HTTP 接口与权限 ----------

def _http(opener, port, method, path, body=None, headers=None, raw_body=None):
    url = "http://127.0.0.1:%d%s%s" % (port, PREFIX, path)
    data = None
    hdrs = dict(headers or {})
    if raw_body is not None:
        data = raw_body.encode("utf-8")
        hdrs.setdefault("Content-Type", "application/json")
    elif body is not None:
        data = json.dumps(body).encode("utf-8")
        hdrs.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
    try:
        with opener.open(req, timeout=5) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8")
        try:
            return exc.code, json.loads(raw)
        except ValueError:
            return exc.code, raw


def test_http_theme_api():
    print("[2] PUT /api/settings/theme 权限、校验与回显")
    from maibo.engine import Monitor
    import server as maibo_server
    with tempfile.TemporaryDirectory(prefix="maibo-theme-http-") as tmp:
        paths = Paths(etcdir=os.path.join(tmp, "etc"),
                      vardir=os.path.join(tmp, "var"),
                      tmpdir=os.path.join(tmp, "tmp"))
        store = SettingsStore(paths.settings_path)
        mon = Monitor(paths, store)
        httpd = maibo_server.ThreadingDevHTTPServer(("127.0.0.1", 0), maibo_server.MaiboHandler)
        httpd.monitor = mon
        httpd.dev_mode = True
        httpd.gateway_prefix = PREFIX
        httpd.www_dir = ROOT / "package" / "app" / "www"
        port = httpd.server_address[1]
        th = threading.Thread(target=httpd.serve_forever,
                              kwargs={"poll_interval": 0.05}, daemon=True)
        th.start()
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        admin_headers = {"X-Trim-Userid": "1000", "X-Trim-Username": "admin",
                         "X-Trim-Isadmin": "true"}
        user_headers = {"X-Trim-Userid": "1001", "X-Trim-Username": "viewer",
                        "X-Trim-Isadmin": "false"}
        try:
            st, body = _http(opener, port, "GET", "/api/settings")
            check(st == 200 and body["settings"].get("theme") == "light"
                  and "notify" not in body["settings"],
                  "GET /api/settings 回显 settings.theme，通知配置仍剔除")
            # 快照的 settings 来自 SettingsStore.load()；未启动采样时手动填入同源快照
            mon._snapshot = {"loading": False, "version": VERSION, "settings": store.load()}
            st, snap = _http(opener, port, "GET", "/api/snapshot")
            check(st == 200 and (snap.get("settings") or {}).get("theme") == "light"
                  and "notify" not in snap.get("settings", {}),
                  "GET /api/snapshot 回显 settings.theme，通知配置仍剔除")

            st, body = _http(opener, port, "PUT", "/api/settings/theme", {"theme": "dark"})
            check(st == 200 and body == {"theme": "dark"}, "PUT 主题返回新值")
            check(store.load()["theme"] == "dark", "PUT 主题持久化到 config.json")
            st, body = _http(opener, port, "GET", "/api/settings")
            check(body["settings"]["theme"] == "dark", "GET /api/settings 读到更新后的主题")

            st, body = _http(opener, port, "PUT", "/api/settings/theme", {"theme": "loud"})
            check(st == 400 and "浅色 / 深色" in body.get("error", ""),
                  "非法主题值返回 400 中文提示")
            check(store.load()["theme"] == "dark", "非法请求不改变已保存主题")
            for bad in ({"theme": True}, {"theme": 1}, {"theme": None}, {}):
                st, _ = _http(opener, port, "PUT", "/api/settings/theme", bad)
                check(st == 400, "非法主题请求体 %r 返回 400" % (bad,))
            st, body = _http(opener, port, "PUT", "/api/settings/theme",
                             {"theme": "light", "refresh_interval": 5})
            check(st == 400 and "只接受 theme 字段" in body.get("error", ""),
                  "多余字段返回 400 且拒绝保存")
            check(store.load()["theme"] == "dark" and store.load()["refresh_interval"] == 2,
                  "多余字段请求不产生副作用")
            st, body = _http(opener, port, "PUT", "/api/settings/theme",
                             raw_body='["dark"]')
            check(st == 400 and "JSON 对象" in body.get("error", ""),
                  "非对象请求体返回 400")
            st, body = _http(opener, port, "PUT", "/api/settings/theme",
                             raw_body="{not-json")
            check(st == 400, "非法 JSON 返回 400")

            st, body = _http(opener, port, "PUT", "/api/settings",
                             {"theme": "light", "refresh_interval": 5}, headers=admin_headers)
            check(st == 200 and body["settings"]["theme"] == "light"
                  and body["settings"]["refresh_interval"] == 5,
                  "管理员 PUT /api/settings 仍可写 theme 与其它设置")
            st, body = _http(opener, port, "PUT", "/api/settings",
                             {"refresh_interval": 2}, headers=admin_headers)
            check(st == 200 and body["settings"]["theme"] == "light"
                  and body["settings"]["refresh_interval"] == 2,
                  "管理员 PUT /api/settings 不带 theme 时保留原主题")

            # 非 dev 模式：权限边界
            httpd.dev_mode = False
            st, body = _http(opener, port, "PUT", "/api/settings/theme", {"theme": "dark"})
            check(st == 401 and "未登录" in body.get("error", ""),
                  "未登录调用主题接口返回 401")
            st, body = _http(opener, port, "PUT", "/api/settings/theme", {"theme": "dark"},
                             headers=user_headers)
            check(st == 200 and body == {"theme": "dark"},
                  "非管理员可调用 PUT /api/settings/theme")
            check(store.load()["theme"] == "dark", "非管理员切换主题已持久化")
            st, body = _http(opener, port, "PUT", "/api/settings/theme", {"theme": "light"},
                             headers=admin_headers)
            check(st == 200 and store.load()["theme"] == "light", "管理员可调用主题接口")
            st, body = _http(opener, port, "PUT", "/api/settings",
                             {"theme": "dark"}, headers=user_headers)
            check(st == 403 and "管理员" in body.get("error", ""),
                  "非管理员调用 PUT /api/settings 仍返回 403")
            check(store.load()["theme"] == "light", "非管理员 403 不改变主题")
            st, body = _http(opener, port, "GET", "/api/settings", headers=user_headers)
            check(st == 200 and body["settings"]["theme"] == "light" and body["admin"] is False,
                  "非管理员 GET /api/settings 可读到 theme")
            mon._snapshot = {"loading": False, "version": VERSION, "settings": store.load()}
            st, snap = _http(opener, port, "GET", "/api/snapshot", headers=user_headers)
            check(st == 200 and (snap.get("settings") or {}).get("theme") == "light",
                  "非管理员 /api/snapshot 同样下发 theme")
        finally:
            httpd.shutdown()


# ---------- [3] 前端静态约束 ----------

def test_frontend_static():
    print("[3] 前端主题 / 通知 / 导出静态约束")
    html = (ROOT / "package" / "app" / "www" / "index.html").read_text(encoding="utf-8")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
    css = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")

    # 外观设置行
    check('class="rseg" id="setTheme" role="radiogroup" aria-label="外观主题"' in html
          and 'data-theme-opt="light"' in html and 'data-theme-opt="dark"' in html
          and 'data-theme-opt="light">浅色</button>' in html
          and 'data-theme-opt="dark">深色</button>' in html
          and "选择保存在应用设置中，顶栏与这里同步" in html
          and "只保存在当前浏览器" not in html and "仅本机浏览器" not in html,
          "设置 → 通用 → 外观改为 #setTheme 分段并列明保存位置与同步")
    check("主题、存储显示、告警范围" not in html
          and "存储显示、告警范围、每页条数、传感曲线显隐与引导标记恢复默认" in html,
          "重置本机显示偏好说明不再包含主题")
    check("刷新频率回到每 2 秒，提醒模式回到安静，外观回到浅色，采集项恢复默认（允许唤醒休眠硬盘保持关闭）" in html,
          "恢复默认设置说明包含外观回到浅色")

    # 通知说明
    check("把告警推送到外部渠道；外部渠道默认关闭，只有管理员可以配置" in html
          and "开启后 Maibo 会向配置的飞书 / 邮件 / 通用 Webhook 发送告警" in html
          and "凭据只保存在本机，保存后不再回显" in html
          and "0600" not in html and "不会写入日志" not in html,
          "通知说明精简且界面不再出现权限 0600 / 不会写入日志")

    # 导出区
    check('class="ssh">导出</h3>' in html
          and 'id="exportGrain"' in html and 'id="exportHistoryBtn"' in html
          and 'aria-label="导出时间粒度"' in html
          and "分钟保留 30 天，小时与日保留 1 年" in html
          and "不包含 48 小时原始秒样本" in html
          and 'data-export-history=' not in html and "hist-export" not in html,
          "导出区改为粒度分段 + 单个导出 CSV 按钮，移除旧三按钮结构")
    for g in ("minute", "hour", "day"):
        check(('data-export-grain="%s"' % g) in html, "导出粒度含 %s" % g)
    check('class="rseg-btn on" role="radio" aria-checked="true" data-export-grain="hour"' in html,
          "导出粒度默认选中小时")
    check(".export-ctl { display: inline-flex;" in css
          and ".export-ctl .sbtn .ic { margin-right: 0; }" in css
          and ".srow2.export-row { flex-wrap: wrap; align-items: flex-start; }" in css
          and ".srow2.export-row .export-ctl { width: 100%; flex-wrap: nowrap; }" in css
          and ".hist-export" not in css,
          "导出控件样式与窄屏换行规则就位，移除 hist-export")

    # 主题 JS 逻辑
    check("var THEME_SYNC_KEY = 'maibo-theme-synced';" in js
          and "function currentTheme()" in js
          and "function syncThemeControls()" in js
          and "function putThemeSetting(theme, opts)" in js
          and "function adoptServerTheme(theme, opts)" in js
          and "function syncThemeFromStorage(theme)" in js,
          "主题持久化、同步与迁移函数存在")
    check("api('api/settings/theme'" in js
          and "themeGuardUntil" in js
          and "themeConfirmed" in js
          and "byId('setTheme')" in js
          and "b.dataset.themeOpt" in js and "btn.dataset.themeOpt" in js
          and "putThemeSetting(next, { flash: true })" in js,
          "顶栏与设置外观共用 putThemeSetting 并带保护窗口")
    check("u.searchParams.set('theme', root.dataset.theme);" in js
          and "history.replaceState(history.state, '', u.pathname + u.search + u.hash);" in js,
          "切换主题仍同步 ?theme= 到 URL")
    m_sync = re.search(
        r"function syncThemeFromStorage\(theme\) \{.*?\n  \}", js, re.S)
    check(m_sync is not None
          and "setTheme(theme, true);" in m_sync.group(0)
          and "setTheme(theme, false);" not in m_sync.group(0),
          "跨标签页同步与用户切换一致更新 ?theme= 与首屏缓存（0.6.35 修复 T-1）")
    check("if (!(isThemeValue(saved) && saved === urlTheme)) themeUrlOverride = true;" in js
          and "if (!opts.force && next === currentTheme() && !themeUrlOverride) {" in js
          and "if (next === currentTheme() && !themeUrlOverride) return;" in js,
          "应用写入的 ?theme=（与首屏缓存一致）不视为显式预览，预览覆盖期间点击当前主题也清除覆盖")
    check("!themeSynced && !opts.force && hadStoredTheme" in js
          and "currentTheme() === 'dark' && next === 'light'" in js
          and "putThemeSetting('dark', { force: true })" in js
          and "迁移失败保持本地深色" in js,
          "旧版本地深色主题首次同步时迁入应用设置，失败保持本地深色并重试")
    check("state.themeGuardUntil = Date.now() + 6000;" in js
          and js.count("state.themeGuardUntil = Date.now() + 6000;") >= 4,
          "主题写入成功 / 失败 / 跨标签页同步均设置保护窗口")
    check("theme: 'light'," in js and "adoptServerTheme(res.settings.theme, { force: true })" in js,
          "恢复默认设置写入 theme=light 并立即应用")
    check("if (Date.now() < (state.themeGuardUntil || 0)) state.settings.theme = currentTheme();" in js
          and js.count("adoptServerTheme(state.settings.theme)") >= 3,
          "设置重载与快照轮询在保护窗口内保持本地主题，窗口外采用服务器值")
    m_clear = re.search(r"function clearLocalPrefs\(\) \{([^}]*)\}", js, re.S)
    check(m_clear is not None and "maibo-storage-mode" in m_clear.group(1)
          and "maibo-theme" not in m_clear.group(1)
          and "SENS_VIS_KEY" in m_clear.group(1) and "ONBOARD_KEY" in m_clear.group(1),
          "重置本机显示偏好只清 5 个 key，不含 maibo-theme")
    check("var grainSeg = byId('exportGrain');" in js
          and "var exportHistoryBtn = byId('exportHistoryBtn');" in js
          and "btn.dataset.exportGrain" in js
          and "api/history/export?granularity=" in js,
          "导出绑定按选中的粒度请求历史聚合 CSV")
    check("byId('exportGrain')" in js and "grainOn.dataset.exportGrain" in js
          and "b.setAttribute('aria-checked', on ? 'true' : 'false');" in js,
          "导出粒度分段同步选中态与 aria-checked")


# ---------- [4] 版本与文档同步 ----------

def test_docs_version():
    print("[4] 版本与文档同步")
    manifest = (ROOT / "package" / "manifest").read_text(encoding="utf-8")
    init = (ROOT / "package" / "app" / "maibo" / "__init__.py").read_text(encoding="utf-8")
    html = (ROOT / "package" / "app" / "www" / "index.html").read_text(encoding="utf-8")
    js = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
    cmd = (ROOT / "package" / "cmd" / "main").read_text(encoding="utf-8")
    changelog = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
    agents = (ROOT / "AGENTS.md").read_text(encoding="utf-8")
    spec = (ROOT / "docs" / "ui-spec.md").read_text(encoding="utf-8")
    data_doc = (ROOT / "docs" / "data-sources.md").read_text(encoding="utf-8")
    arch = (ROOT / "docs" / "architecture.md").read_text(encoding="utf-8")
    dev_doc = (ROOT / "docs" / "development.md").read_text(encoding="utf-8")
    roadmap = (ROOT / "docs" / "roadmap.md").read_text(encoding="utf-8")
    readme_en = (ROOT / "README.md").read_text(encoding="utf-8")
    readme_zh = (ROOT / "README.zh-CN.md").read_text(encoding="utf-8")

    check("version                    = 0.6.35" in manifest
          and re.search(r"^changelog\s+= 0\.6\.35：", manifest, re.M) is not None
          and all(x in manifest for x in ("自 0.1.34 以来的累积大版本更新",
                                          "【功能优化】", "【性能优化】"))
          and "只读" not in manifest,
          "manifest 版本与 changelog 为 0.6.35（面向用户的 0.1.34 累积更新说明，不含只读字样）")
    check('VERSION = "0.6.35"' in init and VERSION == "0.6.35"
          and 'id="aboutVersion">0.6.35<' in html
          and "ctx.snap.version || '0.6.35'" in js
          and '"version": "0.6.35"' in js
          and "TRIM_APPVER:-0.6.35" in cmd,
          "五处版本与 Webhook 示例版本同步为 0.6.35")
    check(changelog.startswith("# Changelog\n\n## 0.6.35 — 2027-01-01")
          and "## 0.6.34 — 2027-01-01" in changelog
          and "## 0.6.33 — 2027-01-01" in changelog,
          "CHANGELOG 顶部记录 0.6.35 并保留 0.6.34 / 0.6.33")
    block35 = changelog.split("## 0.6.35", 1)[1].split("## 0.6.34", 1)[0]
    check(all(x in block35 for x in ("syncThemeFromStorage", "?theme=", "initTheme",
                                     "test_0_6_settings.py", "0.6.35")),
          "CHANGELOG 0.6.35 记录主题跨标签 URL 同步、预览判定与测试")
    block = changelog.split("## 0.6.34", 1)[1].split("## 0.6.33", 1)[0]
    check(all(x in block for x in ("settings.theme", "PUT /api/settings/theme", "0600",
                                    "导出 CSV", "test_0_6_settings.py", "待复验")),
          "CHANGELOG 0.6.34 记录主题 / 通知文案 / 导出重排 / 测试与真机待复验")
    check("当前版本：**0.6.35**" in agents
          and "tests/test_0_6_settings.py" in agents
          and "设置体验（0.6.34）" in agents
          and "PUT /api/settings/theme" in agents
          and "清 5 个 key" in agents
          and "0.6.35 起跨标签同步（`syncThemeFromStorage`）" in agents,
          "AGENTS 同步当前版本、测试命令与 0.6.34 / 0.6.35 约定")
    check("settings.theme" in spec and "#setTheme" in spec
          and "清 5 个 key" in spec and "theme: 'light'" in spec
          and "data-export-grain" in spec and "#exportHistoryBtn" in spec
          and "0.6.34 起界面不展示文件权限与日志实现细节" in spec
          and "PUT /api/settings/theme" in spec
          and "仅与首屏缓存不一致的 `?theme=` 才作为显式预览覆盖（0.6.35 起" in spec
          and "syncThemeFromStorage" in spec,
          "ui-spec 同步主题持久化、外观分段、通知文案、导出区重排与 0.6.35 URL 同步")
    check("外观主题 `theme`（0.6.34）" in data_doc
          and "PUT /api/settings/theme" in data_doc
          and "外观主题只能是 浅色 / 深色" in data_doc
          and "外观主题接口只接受 theme 字段" in data_doc
          and "唯一例外是外观主题" in data_doc,
          "data-sources 同步 theme 字段、接口校验与权限例外")
    check("`theme`（`light` / `dark`，默认 `light`）" in arch
          and "PUT /api/settings/theme" in arch
          and "`maibo-theme` 仅作首屏缓存" in arch
          and "`maibo-storage-mode`、`maibo-alert-range`" in arch
          and "仅与首屏缓存不一致的 `?theme=` 视为显式预览覆盖（0.6.35）" in arch,
          "architecture 同步模块设置、接口与 localStorage 边界")
    check("tests/test_0_6_settings.py" in dev_doc and "跨标签 URL 同步" in dev_doc,
          "development 登记 0.6.34–0.6.35 设置与主题同步测试")
    check("0.6.34 已交付" in roadmap and "0.6.34 非管理员主题切换" in roadmap
          and "0.6.35 已交付" in roadmap and "T-1" in roadmap,
          "roadmap 记录 0.6.34 / 0.6.35 交付与真机复验清单")
    check("23 test files" in readme_en and "23 个测试文件" in readme_zh,
          "README 测试文件数量更新为 23")


def main():
    print("== 0.6.34–0.6.35 设置体验与主题同步回归测试 ==")
    test_config_theme()
    test_http_theme_api()
    test_frontend_static()
    test_docs_version()
    print("\nALL PASS: %d checks" % PASS)


if __name__ == "__main__":
    main()
