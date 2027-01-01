#!/usr/bin/env python3
"""商店截图工具：真机数据回放 + 本地真实 UI 渲染 + 1920×1080 截图。

用途：飞牛应用中心要求商店截图尺寸 1920×1080、JPG/PNG、单张 ≤5MB。本机屏幕
小于 1920 宽，直接在浏览器窗口截图无法满足尺寸要求，因此：

1. `serve` 模式启动一个本地预览服务：静态文件来自 package/app/www（**与交付包
   同一份前端代码**），/api/* 从真机抓取的数据目录回放；页面在服务端注入一小段
   localStorage 初始化脚本，避免使用引导与主题偏好影响截图。
2. 真机数据由浏览器会话抓取后 POST 到 /capture 落盘（不经命令行传参，避免
   大 JSON 与凭据外泄）。
3. `shoot` 模式用本机 Chrome 无头模式按 1920×1080 逐页截图，并校验尺寸与体积。

用法：
    python3 scripts/store_shots.py serve --port 8848
    python3 scripts/store_shots.py shoot --out dist/store-shots
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs

ROOT = Path(__file__).resolve().parent.parent
WWW = ROOT / "package" / "app" / "www"
DATA_DIR = ROOT / ".tmp" / "shotdata"
SHOT_OUT = ROOT / "dist" / "store-shots"
# 前端 index.html 里有 <base href="/app/com-silasspace-maibo/">，回放服务必须按
# 真实网关路径提供页面与 API，否则样式与脚本都 404（截图会渲染成空壳）。
APP_BASE = "/app/com-silasspace-maibo/"

CHROME_CANDIDATES = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
]

# 截图清单：文件名 → 页面参数（?page=…）与视口内的额外准备动作
# 第 8 张用深色主题展示概览页，覆盖暗色外观。
SHOTS = [
    ("01-overview", "overview", ""),
    ("02-cpu", "cpu", ""),
    ("03-memory", "memory", ""),
    ("04-storage", "storage", "storage-topo"),
    ("05-sensors", "sensors", ""),
    ("06-containers", "containers", "services"),
    ("07-alerts", "alerts", ""),
    ("08-overview-dark", "overview", "dark"),
]

SEED_SCRIPT = """
<script>
try {
  localStorage.setItem('maibo-onboarded-v1', '1');
  localStorage.setItem('maibo-storage-mode', 'pro');
  localStorage.setItem('maibo-theme', 'light');
  localStorage.setItem('maibo-alert-page-size', '50');
} catch (e) {}
</script>
"""

# 浏览器侧截图脚本：在 1920×1080 的 iframe 里渲染真实前端，再把 DOM 序列化成
# SVG foreignObject → canvas → PNG，输出尺寸与真实像素一致（不是缩放）。
CAPTURE_JS = r"""
window.MaiboShot = (function () {
  var W = 1920, H = 1080;
  var BASE = '/app/com-silasspace-maibo/';
  var cssCache = null;
  var imgCache = {};

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function fetchText(url) {
    return fetch(url + (url.indexOf('?') >= 0 ? '&' : '?') + 'v=' + Date.now())
      .then(function (r) { return r.text(); });
  }

  function fetchDataURL(url) {
    return fetch(url).then(function (r) { return r.blob(); }).then(function (b) {
      return new Promise(function (res) {
        var fr = new FileReader();
        fr.onload = function () { res(fr.result); };
        fr.readAsDataURL(b);
      });
    });
  }

  function makeFrame(page, action) {
    var old = document.getElementById('__shotFrame');
    if (old) old.remove();
    var f = document.createElement('iframe');
    f.id = '__shotFrame';
    f.setAttribute('scrolling', 'no');
    f.setAttribute('title', 'shot-frame');
    f.style.cssText = 'position:absolute;left:-6000px;top:0;width:1920px;height:1080px;border:0;';
    f.src = BASE + '?page=' + encodeURIComponent(page) + (action === 'dark' ? '&theme=dark' : '') + '&t=' + Date.now();
    document.body.appendChild(f);
    return new Promise(function (res, rej) {
      var done = false;
      f.onload = function () { if (!done) { done = true; res(f); } };
      setTimeout(function () {
        if (!done) { done = true; rej(new Error('iframe 加载超时')); }
      }, 25000);
    });
  }

  function waitReady(f, page) {
    var d = f.contentDocument;
    var t0 = Date.now();
    return new Promise(function (res) {
      (function tick() {
        var sec = d && d.getElementById('page-' + page);
        var meta = d && d.getElementById('pageMeta');
        var ok = !!(sec && !sec.hasAttribute('hidden') && sec.innerHTML.length > 300 &&
                    meta && !/正在读取/.test(meta.textContent || ''));
        if (ok || Date.now() - t0 > 20000) return res(ok);
        setTimeout(tick, 250);
      })();
    });
  }

  async function fontCSS() {
    // 0.6.23 起界面字体内置在 fonts/，foreignObject 栅格化时相对 URL 无法解析，
    // 这里把三款 woff2 内嵌为 data URL，保证截图里的字体与交付包一致。
    if (cssCache) return cssCache;
    var css = await fetchText(BASE + 'maibo.css');
    var urls = css.match(/url\("fonts\/[^"]+\.woff2"\)/g) || [];
    for (var i = 0; i < urls.length; i++) {
      var rel = urls[i].slice(5, -2);
      try {
        var data = await fetchDataURL(BASE + rel);
        css = css.split(urls[i]).join('url("' + data + '")');
      } catch (e) { /* 字体缺失退化为系统字体 */ }
    }
    cssCache = css;
    return css;
  }

  async function serialize(f, scrollY) {
    var d = f.contentDocument;
    var css = await fontCSS();
    var clone = d.documentElement.cloneNode(true);
    clone.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
    clone.querySelectorAll('script').forEach(function (s) { s.remove(); });
    clone.querySelectorAll('base').forEach(function (b) { b.remove(); });
    clone.querySelectorAll('link[rel="stylesheet"]').forEach(function (l) { l.remove(); });
    var head = clone.querySelector('head') || clone;
    var st = d.createElement('style');
    st.textContent = cssCache + '\nhtml,body{overflow:hidden!important}' +
      '\n::-webkit-scrollbar{width:0!important;height:0!important;display:none!important}' +
      '\n*,*::before,*::after{animation:none!important;transition:none!important}' +
      (scrollY
        ? '\n.stalebar,.statusrow,.layout{transform:translateY(' + (-scrollY) + 'px)}' +
          '\nbody::before{content:"";position:fixed;top:0;left:0;right:0;height:84px;' +
          'background:inherit;background-attachment:fixed;z-index:39}'
        : '');
    head.appendChild(st);
    var imgs = Array.prototype.slice.call(clone.querySelectorAll('img[src]'));
    for (var i = 0; i < imgs.length; i++) {
      var src = imgs[i].getAttribute('src');
      if (!src || src.indexOf('data:') === 0) continue;
      var url = src.charAt(0) === '/' ? src : (BASE + src);
      try {
        if (!imgCache[url]) imgCache[url] = await fetchDataURL(url);
        imgs[i].setAttribute('src', imgCache[url]);
      } catch (e) { /* 图片缺失不阻断截图 */ }
    }
    return new XMLSerializer().serializeToString(clone);
  }

  function toBase64(str) {
    var bytes = new TextEncoder().encode(str);
    var bin = '';
    var chunk = 0x8000;
    for (var i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  async function raster(html, scrollY) {
    var inner = '<foreignObject x="0" y="0" width="' + W + '" height="' + H + '">' + html + '</foreignObject>';
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H +
      '" viewBox="0 0 ' + W + ' ' + H + '">' + inner + '</svg>';
    // 必须用 data URL：blob URL 绘到 canvas 会污染画布（toBlob 被拒）
    var src = 'data:image/svg+xml;base64,' + toBase64(svg);
    var img = new Image();
    await new Promise(function (res, rej) {
      img.onload = res;
      img.onerror = function () { rej(new Error('SVG 栅格化失败')); };
      img.src = src;
    });
    var c = document.createElement('canvas');
    c.width = W; c.height = H;
    c.getContext('2d').drawImage(img, 0, 0, W, H);
    return await new Promise(function (res) { c.toBlob(res, 'image/png'); });
  }

  async function shot(name, page, action) {
    var f = await makeFrame(page, action);
    var ready = await waitReady(f, page);
    await sleep(1200);
    // 历史曲线：回放数据按 24 小时窗口采集，切到「24 小时」并让曲线时间轴落在坐标轴内
    var d0 = f.contentDocument;
    var rangeBtn = null;
    var btns = Array.prototype.slice.call(d0.querySelectorAll('[data-range="24h"]'));
    for (var bi = 0; bi < btns.length; bi++) {
      if (btns[bi].offsetParent !== null) { rangeBtn = btns[bi]; break; }
    }
    if (rangeBtn) {
      rangeBtn.click();
      await sleep(1800);
    }
    var scrollY = 0;
    if (action === 'services') {
      var svcTab = d0.querySelector('#boxTabs .seg[data-box="services"]');
      if (svcTab) { svcTab.click(); await sleep(1200); }
    } else if (action === 'storage-io') {
      var panel = d0.getElementById('storageAppsPanel');
      if (panel) {
        var top = panel.getBoundingClientRect().top + (f.contentWindow.pageYOffset || 0);
        scrollY = Math.max(0, Math.round(top) - 120);
        await sleep(600);
      }
    } else if (action === 'storage-topo') {
      var topo = d0.getElementById('storageTopoPanel');
      if (topo) {
        var sc = d0.getElementById('appScroll');
        var topoTop = topo.getBoundingClientRect().top + (sc ? sc.scrollTop : 0);
        scrollY = Math.max(0, Math.round(topoTop) - 84);
        await sleep(600);
      }
    }
    var html = await serialize(f, scrollY);
    var blob = await raster(html, scrollY);
    var r = await fetch('/shots/' + encodeURIComponent(name) + '.png', { method: 'POST', body: blob });
    return { name: name, page: page, action: action || '', ready: ready, scrollY: scrollY,
             bytes: blob.size, saved: r.ok };
  }

  async function all(list, onProgress) {
    var results = [];
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      if (onProgress) onProgress(s, 'running');
      try {
        results.push(await shot(s[0], s[1], s[2] || ''));
      } catch (e) {
        results.push({ name: s[0], page: s[1], error: String(e) });
      }
      if (onProgress) onProgress(s, 'done');
    }
    return results;
  }

  return { shot: shot, all: all, W: W, H: H };
})();
"""

MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",    ".css": "text/css; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".svg": "image/svg+xml",
    ".json": "application/json; charset=utf-8",
    ".webmanifest": "application/manifest+json",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
}


def _inject_seed(html: str) -> str:
    if "maibo-onboarded-v1" in html:
        return html
    if "</head>" in html:
        return html.replace("</head>", SEED_SCRIPT + "</head>", 1)
    return SEED_SCRIPT + html


def _capture_page() -> str:
    """截图执行页：打开后在浏览器里依次渲染 8 个页面并把 PNG POST 回本地服务。"""
    shots = json.dumps(SHOTS, ensure_ascii=False)
    return """<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>Maibo 商店截图</title>
<style>
body{font:14px/1.7 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;
margin:0;padding:28px;background:#f5f5f7;color:#1f2937}
h1{font-size:18px;margin:0 0 6px} p{margin:0 0 14px;color:#6b7280}
#log{font:12px/1.7 ui-monospace,SFMono-Regular,Menlo,monospace;
white-space:pre-wrap;background:#fff;border:1px solid #e5e7eb;
border-radius:12px;padding:16px;max-width:760px}
.ok{color:#059669}.bad{color:#dc2626}
</style></head>
<body>
<h1>Maibo 商店截图</h1>
<p>按交付包前端 + 真机数据渲染，输出 1920×1080 PNG 到 dist/store-shots。</p>
<div id="log">等待开始…</div>
<script src="/capture.js"></script>
<script>
window.__maiboShotState = { done: false, running: true, results: [], error: null };
var __params = new URLSearchParams(location.search);
var list = %s;
if (__params.get('only')) list = list.filter(function (s) { return s[0] === __params.get('only'); });
if (!__params.get('stop')) (async function () {
  var log = document.getElementById('log');
  try {
    var results = await window.MaiboShot.all(list, function (s, phase) {
      log.textContent += '\\n' + s[0] + ' · ' + (phase === 'running' ? '渲染中…' : '完成');
    });
    window.__maiboShotState.results = results;
    log.innerHTML = results.map(function (r) {
      return '<span class="' + (r.error ? 'bad' : 'ok') + '">' + r.name + '</span> ' +
        (r.error ? r.error : (r.bytes + ' bytes · 已保存'));
    }).join('\\n');
  } catch (e) {
    window.__maiboShotState.error = String(e);
    log.textContent += '\\n失败：' + String(e);
  }
  window.__maiboShotState.running = false;
  window.__maiboShotState.done = true;
})();
</script></body></html>
""" % shots


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # 静默
        pass

    def _send(self, code, body=b"", ctype="text/plain; charset=utf-8"):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if body:
            self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b""
        name = self.path.split("?")[0].lstrip("/")
        if not name:
            self._send(400, b"missing name")
            return
        if name.startswith("shots/"):
            # 浏览器回传的 1920×1080 PNG
            fn = os.path.basename(name)
            if not fn.endswith(".png"):
                self._send(400, b"only png")
                return
            SHOT_OUT.mkdir(parents=True, exist_ok=True)
            (SHOT_OUT / fn).write_bytes(raw)
            self._send(200, b"ok")
            return
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        target = DATA_DIR / (name.replace("/", "_") + ".json")
        try:
            data = json.loads(raw.decode("utf-8"))
        except ValueError:
            target.write_bytes(raw)
            self._send(200, b"ok")
            return
        target.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        self._send(200, b"ok")

    def do_GET(self):
        raw_path = self.path
        path = raw_path.split("?")[0]
        query = raw_path.split("?")[1] if "?" in raw_path else ""
        if path.startswith("/api/"):
            self._send_api(path[len("/api/"):], query)
            return
        if path.startswith(APP_BASE):
            rest = path[len(APP_BASE):]
            if rest.startswith("api/"):
                self._send_api(rest[len("api/"):], query)
                return
            if rest in ("", "index.html"):
                html = _inject_seed((WWW / "index.html").read_text(encoding="utf-8"))
                self._send(200, html.encode("utf-8"), MIME[".html"])
                return
            self._send_static(rest)
            return
        if path == "/capture.js":
            self._send(200, CAPTURE_JS.encode("utf-8"), MIME[".js"])
            return
        if path == "/capture.html":
            self._send(200, _capture_page().encode("utf-8"), MIME[".html"])
            return
        if path in ("/", "/index.html"):
            html = _inject_seed((WWW / "index.html").read_text(encoding="utf-8"))
            self._send(200, html.encode("utf-8"), MIME[".html"])
            return
        self._send_static(path.lstrip("/") or "index.html")

    def _send_api(self, name, query=""):
        key = name.split("?")[0]
        q = parse_qs(query or "")
        if key == "processes":
            sort = (q.get("sort") or ["cpu"])[0]
            f = DATA_DIR / ("processes_%s.json" % sort)
            if not f.exists():
                f = DATA_DIR / "processes.json"
        elif key == "replay":
            period = (q.get("period") or ["24h"])[0]
            f = DATA_DIR / ("replay_%s.json" % period)
            if not f.exists():
                f = DATA_DIR / "replay.json"
        else:
            f = DATA_DIR / (name.replace("/", "_").replace("?", "_") + ".json")
        if not f.exists():
            self._send(404, b"{}")
            return
        raw = f.read_bytes()
        now = int(time.time())
        try:
            if key == "snapshot":
                # 回放数据是抓取时的真机快照；把 ts 刷成当前时间，避免前端判定「数据过期」
                # 而弹出「连接中断 / 未及时更新」提示条（截图里不应出现这些提示）。
                snap = json.loads(raw.decode("utf-8"))
                snap["ts"] = now
                raw = json.dumps(snap, ensure_ascii=False).encode("utf-8")
            elif key == "history":
                # 历史曲线按抓取时刻的时间轴回放；把时间轴平移到当前时刻，曲线才会落在
                # 坐标轴内（数值本身仍是真机实测值）。
                hist = json.loads(raw.decode("utf-8"))
                times = [int(t) for t in (hist.get("times") or [])]
                if times:
                    delta = now - 120 - max(times)
                    hist["times"] = [t + delta for t in times]
                hist["now"] = now
                q = parse_qs(query or "")
                if q.get("range"):
                    hist["range"] = q["range"][0]
                raw = json.dumps(hist, ensure_ascii=False).encode("utf-8")
        except ValueError:
            pass
        self._send(200, raw, MIME.get(f.suffix, "application/json"))

    def _send_static(self, rel):
        f = WWW / rel
        if not f.is_file():
            self._send(404, b"not found")
            return
        self._send(200, f.read_bytes(), MIME.get(f.suffix, "application/octet-stream"))


def cmd_prepare(args):
    """把真机抓到的数据包整理成回放数据，并按交付版口径补齐后端派生字段。

    真机当前可能仍在跑旧版本（如 0.1.27），其快照里没有 0.1.28 新增的
    `raid_label` / `system_io`，且单成员阵列仍带 `slot`。这里按 0.1.28 后端
    的真实规则补齐，保证截图展示的就是交付版的界面口径。
    """
    bundle_path = Path(args.bundle)
    bundle = json.loads(bundle_path.read_text(encoding="utf-8"))
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    for k, v in bundle.items():
        (DATA_DIR / (k + ".json")).write_text(json.dumps(v, ensure_ascii=False), encoding="utf-8")
    snap = bundle.get("snapshot") or {}
    if snap.get("version"):
        snap["version"] = args.version
    arrays = snap.get("storage", {}).get("arrays") or []
    arr_by_name = {a.get("name"): a for a in arrays}
    # 单成员阵列：不显示 RAID 字样、不下发槽位（对齐 0.1.28 后端）
    for a in arrays:
        members = a.get("members") or []
        single = bool(a.get("single_disk")) or (len(members) <= 1)
        a["single_disk"] = single
        a["raid_label"] = "单盘" if single else (a.get("level_label") or "RAID")
        if single:
            for m in members:
                m["slot"] = None
    for d in snap.get("storage", {}).get("disks") or []:
        names = d.get("arrays") or ([d["array"]] if d.get("array") else [])
        arr = arr_by_name.get(names[0]) if names else None
        if arr and arr.get("single_disk"):
            d["slot"] = None
    # 系统与其它进程（估算）：磁盘总量 − 容器合计，单位统一到 MiB/s
    st = snap.get("storage") or {}
    cont_r = cont_w = 0.0
    cont_n = 0
    for it in ((snap.get("containers") or {}).get("items") or []):
        if it.get("state") != "running":
            continue
        if it.get("disk_read_mbps") is not None:
            cont_r += float(it.get("disk_read_mbps") or 0)
            cont_n += 1
        if it.get("disk_write_mbps") is not None:
            cont_w += float(it.get("disk_write_mbps") or 0)
    mb_to_mib = 1000000.0 / (1024.0 * 1024.0)
    cont_r *= mb_to_mib
    cont_w *= mb_to_mib
    host_r = st.get("read_mbps")
    host_w = st.get("write_mbps")
    if host_r is None and host_w is None:
        st["system_io"] = {"read_mbps": None, "write_mbps": None, "note": "unavailable"}
    elif ((host_r is not None and cont_r > float(host_r) + 0.05) or
          (host_w is not None and cont_w > float(host_w) + 0.05)):
        st["system_io"] = {"read_mbps": None, "write_mbps": None, "note": "unreliable"}
    else:
        st["system_io"] = {
            "read_mbps": round(max(0.0, float(host_r or 0.0) - cont_r), 2),
            "write_mbps": round(max(0.0, float(host_w or 0.0) - cont_w), 2),
            "note": "estimate" if cont_n else "no_container_data",
            "host_read_mbps": host_r, "host_write_mbps": host_w,
            "container_read_mbps": round(cont_r, 2), "container_write_mbps": round(cont_w, 2),
        }
    (DATA_DIR / "snapshot.json").write_text(json.dumps(snap, ensure_ascii=False), encoding="utf-8")
    print("准备完成：%s（snapshot version=%s，%d 个阵列）" % (DATA_DIR, snap.get("version"), len(arrays)))


def cmd_serve(args):
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    srv = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    print("store_shots serve on http://127.0.0.1:%d  (data=%s)" % (args.port, DATA_DIR))
    srv.serve_forever()


def _chrome():
    for c in CHROME_CANDIDATES:
        if os.path.exists(c):
            return c
    which = shutil.which("google-chrome") or shutil.which("chromium")
    return which


def _png_size(path: Path):
    with path.open("rb") as f:
        head = f.read(26)
    if head[:8] != b"\x89PNG\r\n\x1a\n":
        return None
    w = int.from_bytes(head[16:20], "big")
    h = int.from_bytes(head[20:24], "big")
    return w, h


def cmd_shoot(args):
    chrome = _chrome()
    if not chrome:
        print("未找到 Chrome / Chromium，无法截图", file=sys.stderr)
        return 2
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    profile = ROOT / ".tmp" / "shotprofile"
    if profile.exists():
        shutil.rmtree(profile, ignore_errors=True)
    profile.mkdir(parents=True, exist_ok=True)
    base = "http://127.0.0.1:%d/" % args.port
    results = []
    for name, page, action in SHOTS:
        url = "%s?page=%s" % (base, page)
        png = out / ("%s.png" % name)
        cmd = [
            chrome, "--headless=new", "--disable-gpu", "--hide-scrollbars",
            "--no-first-run", "--no-default-browser-check",
            "--user-data-dir=%s" % profile,
            "--window-size=1920,1080",
            "--force-device-scale-factor=1",
            "--virtual-time-budget=%d" % args.budget,
            "--screenshot=%s" % png,
            url,
        ]
        res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        size = _png_size(png) if png.exists() else None
        ok = size == (1920, 1080) and png.exists() and png.stat().st_size <= 5 * 1024 * 1024
        results.append((name, size, png.stat().st_size if png.exists() else 0, ok))
        print("%-24s %s %s bytes %s" % (name, size, png.stat().st_size if png.exists() else 0,
                                         "OK" if ok else "FAIL"))
        if not ok and res.stderr:
            sys.stderr.write(res.stderr.decode("utf-8", "replace")[-800:] + "\n")
        time.sleep(0.4)
    bad = [r for r in results if not r[3]]
    print("\n共 %d 张，合格 %d 张" % (len(results), len(results) - len(bad)))
    return 1 if bad else 0


def cmd_verify(args):
    """校验商店截图：必须 1920×1080 PNG，且单张 ≤5MB。"""
    out = Path(args.out)
    if not out.is_dir():
        print("目录不存在：%s" % out, file=sys.stderr)
        return 1
    ok_all = True
    for name, page, action in SHOTS:
        p = out / ("%s.png" % name)
        if not p.exists():
            print("%-24s 缺失" % name)
            ok_all = False
            continue
        size = _png_size(p)
        mb = p.stat().st_size / (1024.0 * 1024.0)
        ok = size == (1920, 1080) and p.stat().st_size <= 5 * 1024 * 1024
        ok_all = ok_all and ok
        print("%-24s %s %.2f MB %s" % (name, size, mb, "OK" if ok else "FAIL"))
    return 0 if ok_all else 1


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("prepare", help="整理真机数据包并按交付版口径补齐派生字段")
    p.add_argument("--bundle", default=str(Path.home() / "Downloads" / "maibo-realdata-bundle.json"))
    p.add_argument("--version", default="0.1.28")
    p.set_defaults(func=cmd_prepare)
    s = sub.add_parser("serve", help="启动真机数据回放 + 真实 UI 预览服务")
    s.add_argument("--port", type=int, default=8848)
    s.set_defaults(func=cmd_serve)
    t = sub.add_parser("shoot", help="按 1920×1080 批量截图")
    t.add_argument("--port", type=int, default=8848)
    t.add_argument("--out", default="dist/store-shots")
    t.add_argument("--budget", type=int, default=9000, help="每页等待的虚拟时间预算（毫秒）")
    t.set_defaults(func=cmd_shoot)
    v = sub.add_parser("verify", help="校验截图尺寸与体积")
    v.add_argument("--out", default="dist/store-shots")
    v.set_defaults(func=cmd_verify)
    args = ap.parse_args()
    sys.exit(args.func(args) or 0)


if __name__ == "__main__":
    main()
