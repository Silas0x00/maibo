#!/usr/bin/env python3
"""0.6.1 统一实体图标与配色回归测试（静态，不依赖真机、不访问外网）。

覆盖：
1. 内联品牌图标 22 个与品牌主色表（浅 / 深双主题）
2. fnOS 系统服务角色图标 5 个自绘符号与复用映射
3. 品牌匹配修正：containerd 不误命中 Docker、排除 exporter / cli 等辅助进程、
   名称 / 镜像归一化
4. 实体头像组件、抽屉头与小卡中性 / 品牌色、.c-ok 语义色
5. 页面替换：服务列表 / 磁盘表 / 目录页 / 端口归属，残留旧分类色清理
6. 版本五处与文档同步（随当前版本更新）

运行：python3 tests/test_0_6_icons.py
"""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
JS = (ROOT / "package" / "app" / "www" / "maibo.js").read_text(encoding="utf-8")
CSS = (ROOT / "package" / "app" / "www" / "maibo.css").read_text(encoding="utf-8")
HTML = (ROOT / "package" / "app" / "www" / "index.html").read_text(encoding="utf-8")
MANIFEST = (ROOT / "package" / "manifest").read_text(encoding="utf-8")
CHANGELOG = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
SPEC = (ROOT / "docs" / "ui-spec.md").read_text(encoding="utf-8")
INIT = (ROOT / "package" / "app" / "maibo" / "__init__.py").read_text(encoding="utf-8")
CMDM = (ROOT / "package" / "cmd" / "main").read_text(encoding="utf-8")

PASS = 0


def check(cond, msg):
    global PASS
    if not cond:
        raise AssertionError(msg)
    PASS += 1
    print("  ok  " + msg)


BRAND_SLUGS = [
    "docker", "mariadb", "mysql", "postgresql", "redis", "mongodb", "nginx",
    "apache", "caddy", "homeassistant", "jellyfin", "qbittorrent", "tailscale",
    "nextcloud", "plex", "prometheus", "portainer", "syncthing", "transmission",
    "emby", "immich", "zerotier",
]


def test_brand_icons():
    print("[1] 品牌图标与主色表")
    for slug in BRAND_SLUGS:
        check(('id="i-b-%s"' % slug) in HTML, "内联品牌图标存在：%s" % slug)
    block = JS[JS.index("var ENTITY_BRANDS = ["):JS.index("var ENTITY_GLYPHS = [")]
    entries = re.findall(
        r"\{ key: '([a-z0-9]+)', icon: 'i-b-([a-z0-9]+)', color: '(#[0-9A-Fa-f]{6})', dark: '(#[0-9A-Fa-f]{6})', re: /(.+?)/ \}",
        block)
    check(len(entries) == 22, "ENTITY_BRANDS 包含 22 个品牌")
    check(len({e[0] for e in entries}) == 22, "品牌 key 不重复")
    for key, icon, color, dark, _re in entries:
        check(key == icon and ('id="i-b-%s"' % icon) in HTML,
              "品牌 %s 图标与 key 一致" % key)
        check(color.startswith("#") and dark.startswith("#"),
              "品牌 %s 配置浅 / 深主色" % key)
    colors = {e[0]: (e[2].upper(), e[3].upper()) for e in entries}
    check(colors["docker"] == ("#2490E3", "#2496ED")
          and colors["mariadb"] == ("#003545", "#62828C")
          and colors["redis"] == ("#FF4438", "#FF4438")
          and colors["zerotier"] == ("#B07F35", "#FFB441"),
          "品牌主色使用官方主色并保留浅 / 深对比度修正值")


def test_role_icons():
    print("[2] fnOS 系统服务角色图标")
    roles = {
        "i-role-appcenter": "trim-app-?center",
        "i-role-gateway": "trim-http-cgi",
        "i-role-media": "trim-media(-server)?",
        "i-role-photos": "trim-photos",
        "i-role-file": "trim-file(-monitor|-manager)?",
    }
    for icon, frag in roles.items():
        check(('id="%s"' % icon) in HTML, "自绘角色符号存在：%s" % icon)
        check(ICON_RE(icon, frag), "角色映射接入：%s" % icon)
    for icon in ("i-pulse", "i-shield", "i-box", "i-share", "i-key", "i-clock", "i-broadcast"):
        check(('id="%s"' % icon) in HTML, "复用图形符号存在：%s" % icon)
    block = JS[JS.index("var ENTITY_GLYPHS = ["):JS.index("var ENTITY_BRAND_BY_ICON = {}")]
    for icon, role in (("i-pulse", "resmon-service"), ("i-shield", "trim-tfa"),
                       ("i-box", "containerd"), ("i-share", "samba"),
                       ("i-key", "sshd"), ("i-clock", "cron"), ("i-broadcast", "avahi")):
        check(("icon: '%s'" % icon) in block and role in block,
              "服务角色复用：%s → %s" % (role, icon))
    check("icon: 'i-gear'" not in block, "未知系统服务回退到中性齿轮（不进入角色映射表）")
    check("if (kind === 'service') return 'i-gear';" in JS, "procKindFallback 服务回退 i-gear")


def ICON_RE(icon, frag):
    block = JS[JS.index("var ENTITY_GLYPHS = ["):JS.index("var ENTITY_BRAND_BY_ICON = {}")]
    return re.search(r"icon: '%s', re: /[^\n]*%s" % (re.escape(icon), re.escape(frag)), block) is not None


def test_matching():
    print("[3] 品牌匹配修正")
    check("var ENTITY_BRAND_EXCL = /(^|-)(exporter|cli|client|test|tests)(-|$)/;" in JS,
          "排除 exporter / cli / client / test 等辅助进程")
    check("if ((m.name && ENTITY_BRAND_EXCL.test(m.name)) || (m.img && ENTITY_BRAND_EXCL.test(m.img))) return null;" in JS,
          "辅助进程在品牌匹配前被排除")
    docker = re.search(r"\{ key: 'docker', icon: 'i-b-docker', color: '[^']+', dark: '[^']+', re: /(.+?)/ \}", JS)
    check(docker is not None and docker.group(1) == r"(^|-)docker(-|$)|^dockerd$",
          "Docker 正则只匹配 docker 分段 / dockerd，不匹配 containerd")
    check("|^dockerd$" in docker.group(1), "Docker 正则显式限定 dockerd")
    check("t.length > 8 && t.slice(-8) === '.service'" in JS,
          "名称归一化去掉 .service 后缀")
    check("t = t.split('/').pop();" in JS, "名称 / 镜像取路径 basename")
    check("return t.replace(/[_ .]+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '');" in JS,
          "下划线 / 点 / 空格统一归一为连字符并压缩")
    check(".trim().split('@')[0];" in JS and "rawImg.split('/').pop().split(':')[0];" in JS,
          "镜像名去掉 digest / tag 与仓库路径")
    check("if (kind === 'kernel') return { icon: 'i-cpu', brand: false };" in JS
          and "var b = procBrandOf(name, image);" in JS
          and "var g = entityGlyphOf(name, image);" in JS,
          "进程不再直接短路通用图标：品牌优先，其次服务角色，最后类型回退")
    check("var i = 0; i < ENTITY_BRANDS.length; i++" in JS
          and "b.re.test(tokens[j])" in JS,
          "品牌按名称与镜像 token 依次匹配")


def test_entity_avatar_and_css():
    print("[4] 实体头像组件与主题 token")
    check("function procAvatarHtml(name, kindOrIsContainer, image) {" in JS
          and "return '<span class=\"tavatar is-entity' + (info.brand ? ' is-brand' : '') + '\"'" in JS
          and "style=\"--brand-l:' + esc(info.color) + ';--brand-d:' + esc(info.dark || info.color) + '\"'" in JS,
          "procAvatarHtml 输出中性底板实体头像并注入浅 / 深品牌色变量")
    check("--tile-bg: rgba(60, 60, 67, .06);" in CSS
          and "--tile-bg: rgba(235, 235, 245, .09);" in CSS
          and "--tile-ink: var(--ink-2);" in CSS,
          "浅 / 深主题中性底板与墨色 token 就位")
    check(".tavatar.is-entity { flex: none; background: var(--tile-bg); color: var(--tile-ink); }" in CSS
          and ".tavatar.is-entity.is-brand .ic { color: var(--brand-l, var(--tile-ink)); }" in CSS
          and '[data-theme="dark"] .tavatar.is-entity.is-brand .ic { color: var(--brand-d, var(--brand-l, var(--tile-ink))); }' in CSS,
          "实体头像中性底板 + 品牌色深浅修正")
    check(".chip.is-entity { background: var(--tile-bg); color: var(--tile-ink); }" in CSS
          and ".chip.is-entity.is-brand { color: var(--brand-l, var(--tile-ink)); }" in CSS,
          "网络最忙容器 chip 使用实体中性 / 品牌色")
    check(".drawer-head .chip.c-gray {" in CSS
          and ".drawer-head .chip.is-brand {" in CSS
          and ".dm-ic.is-brand {" in CSS
          and ".dm-ic.is-brand .ic { fill: currentColor; stroke: none; stroke-width: 0; }" in CSS,
          "抽屉头与归属小卡支持中性 / 品牌色单色图形")
    check(".c-ok { --c: var(--green); --c-ink: var(--ok-ink); }" in CSS,
          "新增 .c-ok 成功态语义色")
    check("var brand = entityBrandByIcon(iconId);" in JS
          and "chip.className = 'chip ' + cls + (brand ? ' is-brand' : '');" in JS
          and "chip.style.setProperty('--brand-l', brand.color);" in JS
          and "chip.style.removeProperty('--brand-d');" in JS,
          "setDrawerHead 按图标查品牌表设置 / 清理品牌色")
    check("var brand = entityBrandByIcon(iconId);" in JS
          and "var brandStyle = brand" in JS
          and "'<div class=\"dm-top\"><span class=\"dm-ic' + (brand ? ' is-brand' : '') + '\"'" in JS,
          "dminiHtml 支持品牌色小卡并自动清理")


def test_pages():
    print("[5] 页面替换与旧分类色清理")
    check("tdot c-sys" not in JS, "系统服务列表不再用紫色圆点 tdot c-sys")
    check("procAvatarHtml(d.name || '', 'disk')" in JS, "磁盘表使用实体头像（中性 i-disk）")
    check("procAvatarHtml(fnm, 'service')" in JS and "procAvatarHtml(s.name, 'service')" in JS,
          "系统服务失败 / 运行列表改用实体头像")
    check("procAvatarHtml(c.name || label, 'container', c.image || '')" in JS
          and "procAvatarHtml(name, 'service')" in JS,
          "目录页容器 / 服务行加入实体头像")
    for frag in ("setDrawerHead('c-gray', cIconInfo.icon, cLabel",
                 "setDrawerHead('c-gray', pIconInfo.icon, pLabel",
                 "setDrawerHead('c-gray', svIconInfo.icon, svLabel",
                 "setDrawerHead('c-gray', 'i-disk', dLabel",
                 "setDrawerHead('c-gray', 'i-net', '端口 '",
                 "setDrawerHead('c-gray', 'i-net', ifc.name",
                 "setDrawerHead('c-gray', isGpuDr ? 'i-gpu' : 'i-npu'"):
        check(frag in JS, "抽屉头中性化：%s" % frag[:48])
    check("setDrawerHead(v.cls, v.icon, ev.title || '告警'" in JS,
          "告警抽屉头保留规则类别色")
    check("dminiHtml(pOwnerIcon, 'c-gray', '归属'" in JS
          and "else if (pOwner.kind === 'unit' || pOwner.kind === 'user') pOwnerIcon = procIconInfo(pt.unit || pOwner.name, 'service').icon;" in JS
          and "else if (pOwner.kind === 'process') pOwnerIcon = procIconInfo(pt.process || pOwner.name || '', 'process').icon;" in JS,
          "端口归属小卡按容器 / 服务 / 进程动态选择品牌或角色图标")
    check("dminiHtml('i-pulse', svFailed ? 'c-red' : (svActive ? 'c-ok' : 'c-gray'), '状态'," in JS,
          "服务活跃状态改用 c-ok")
    check("disp === 'handled' ? 'c-ok' : (disp === 'watching' ? 'c-temp' : 'c-gray')" in JS,
          "告警处置已处理改用 c-ok、待处理中性")
    check("errSum == null ? 'c-gray' : 'c-ok'" in JS and "dropSum == null ? 'c-gray' : 'c-ok'" in JS,
          "网卡 0 错误 / 0 丢包改用 c-ok")
    check("/活跃|自动/.test(pwrTxt) ? 'c-ok'" in JS, "GPU / NPU 活跃状态改用 c-ok")
    check("'<span class=\"tavatar rule-ico ' + v.cls" in JS
          and "'<span class=\"tavatar ' + v.cls" in JS
          and "'<span class=\"tname\"><span class=\"tavatar ' + v.cls" in JS,
          "告警类别图标保留分类色淡底")
    check("chip.className = 'chip scchip is-entity' + (ic.brand ? ' is-brand' : '');" in JS
          and "ic.cls" not in JS,
          "网络最忙容器 chip 不再引用已移除的 ic.cls")
    check("c-sys" not in JS, "JS 中不再残留 c-sys 旧分类色")
    check("var pIconInfo = procIconInfo(p.name || pLabel, 'process');" in JS,
          "进程抽屉按进程名匹配品牌 / 角色图标")


def test_release_sync():
    print("[6] 0.6.32 版本与文档同步")
    check("version                    = 0.6.35" in MANIFEST, "manifest 版本为 0.6.32")
    check(re.search(r"^changelog\s+= 0\.6\.35：", MANIFEST, re.M) is not None,
          "manifest changelog 以 0.6.32：开头")
    check('VERSION = "0.6.35"' in INIT, "__init__.py 版本为 0.6.32")
    check('id="aboutVersion">0.6.35<' in HTML, "index.html 关于版本为 0.6.32")
    check("ctx.snap.version || '0.6.35'" in JS, "maibo.js 回退版本为 0.6.32")
    check('"version": "0.6.35"' in JS, "maibo.js Webhook 示例版本为 0.6.32")
    check("TRIM_APPVER:-0.6.35" in CMDM, "cmd/main 回退版本为 0.6.32")
    check(CHANGELOG.startswith("# Changelog\n\n## 0.6.35 — 2027-01-01")
          and "## 0.6.31 — 2026-12-31" in CHANGELOG
          and "## 0.6.30 — 2026-12-31" in CHANGELOG
          and "## 0.6.29 — 2026-12-31" in CHANGELOG
          and "## 0.6.28 — 2026-12-31" in CHANGELOG
          and "## 0.6.27 — 2026-12-31" in CHANGELOG
          and "## 0.6.26 — 2026-12-31" in CHANGELOG
          and "## 0.6.21 — 2026-12-31" in CHANGELOG
          and "## 0.6.19 — 2026-12-31" in CHANGELOG
          and "## 0.6.17 — 2026-12-30" in CHANGELOG
          and "## 0.6.16 — 2026-12-30" in CHANGELOG
          and "## 0.6.11 — 2026-12-30" in CHANGELOG
          and "## 0.6.10 — 2026-12-30" in CHANGELOG
          and "## 0.6.9 — 2026-12-30" in CHANGELOG, "CHANGELOG 顶部记录 0.6.32 并保留 0.6.31 / 0.6.30 / 0.6.29 / 0.6.28 / 0.6.27 / 0.6.26 / 0.6.21 / 0.6.19 / 0.6.17 / 0.6.16 / 0.6.13 / 0.6.11 / 0.6.10 / 0.6.9")
    check("## 0.6.8 — 2026-12-30" in CHANGELOG
          and "## 0.6.7 — 2026-12-30" in CHANGELOG
          and "## 0.6.6 — 2026-12-30" in CHANGELOG and "## 0.6.5 — 2026-12-30" in CHANGELOG,
          "CHANGELOG 保留 0.6.8 / 0.6.7 / 0.6.6 / 0.6.5 历史记录")
    check("实体图标（0.6.1）" in SPEC and "i-role-appcenter" in SPEC
          and "c-ok" in SPEC, "ui-spec 同步 0.6.2 图标系统与颜色")
    check("var ENTITY_BRANDS = [" in JS and "PROC_BRANDS" not in JS,
          "共享图标库更新为 ENTITY_BRANDS / ENTITY_GLYPHS")


def main():
    test_brand_icons()
    test_role_icons()
    test_matching()
    test_entity_avatar_and_css()
    test_pages()
    test_release_sync()
    print("ALL PASS (%d checks)" % PASS)


if __name__ == "__main__":
    main()
