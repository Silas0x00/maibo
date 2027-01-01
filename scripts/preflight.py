#!/usr/bin/env python3
"""打包前预检：版本一致性、前端产物新鲜度、规模预算、包清单、Python / JS 语法与（可选）回归测试。

用法：
  python3 scripts/preflight.py
  python3 scripts/preflight.py --tests
退出码 0 表示全部通过；失败时打印原因并以非 0 退出。
"""
import argparse
import ast
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MANIFEST = ROOT / "package" / "manifest"
INIT = ROOT / "package" / "app" / "maibo" / "__init__.py"
INDEX = ROOT / "package" / "app" / "www" / "index.html"
JS = ROOT / "package" / "app" / "www" / "maibo.js"
MAIN = ROOT / "package" / "cmd" / "main"
SCRIPTS = ROOT / "scripts"
SIZE_BASELINE = SCRIPTS / "size_baseline.json"

FILE_BUDGET_JS = 1200
FILE_BUDGET_PY = 1500
FUNC_BUDGET = 120

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_frontend  # noqa: E402

REQUIRED_MANIFEST = (
    "appname", "version", "display_name", "desc", "platform",
    "os_min_version", "source", "maintainer",
)


def fail(msg):
    print("✗ " + msg)
    return False


def parse_manifest(text):
    out = {}
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        out[k.strip()] = v.strip()
    return out


def check_versions():
    ok = True
    man = parse_manifest(MANIFEST.read_text(encoding="utf-8"))
    for key in REQUIRED_MANIFEST:
        if not man.get(key):
            ok = fail("manifest 缺少字段：%s" % key)
    if not re.match(r"^\d+\.\d+\.\d+$", man.get("version", "")):
        return fail("manifest version 格式不是 x.y.z：%r" % man.get("version"))
    version = man["version"]

    init_text = INIT.read_text(encoding="utf-8")
    m = re.search(r'VERSION\s*=\s*"([^"]+)"', init_text)
    if not m or m.group(1) != version:
        ok = fail("__init__.py VERSION 与 manifest 不一致：%s vs %s" % (
            m.group(1) if m else "未找到", version))

    idx = INDEX.read_text(encoding="utf-8")
    m = re.search(r'id="aboutVersion">([^<]+)<', idx)
    if not m or m.group(1) != version:
        ok = fail("index.html #aboutVersion 与 manifest 不一致：%s vs %s" % (
            m.group(1) if m else "未找到", version))

    js = JS.read_text(encoding="utf-8")
    found = re.findall(r"ctx\.snap\.version\s*\|\|\s*'([^']+)'", js)
    if not found or version not in found:
        ok = fail("maibo.js 版本回退值与 manifest 不一致：%s vs %s" % (found, version))

    main = MAIN.read_text(encoding="utf-8")
    m = re.search(r"TRIM_APPVER:-([^}]+)", main)
    if not m or m.group(1) != version:
        ok = fail("cmd/main 版本回退值与 manifest 不一致：%s vs %s" % (
            m.group(1) if m else "未找到", version))

    webhook_example = '"version": "%s"' % version
    if webhook_example not in js:
        ok = fail("maibo.js Webhook 示例版本与 manifest 不一致：需要 %s" % webhook_example)
    changelog = man.get("changelog", "")
    if not changelog.startswith(version + "："):
        ok = fail("manifest changelog 应以 %s：开头" % version)
    changelog_md = ROOT / "CHANGELOG.md"
    if not changelog_md.is_file() or not changelog_md.read_text(encoding="utf-8").startswith(
            "# Changelog\n\n## %s — " % version):
        ok = fail("CHANGELOG.md 顶部应记录 %s" % version)

    if man.get("platform") != "x86":
        print("! 注意：platform = %s（aarch64 支持情况见 docs/roadmap.md）" % man.get("platform"))
    if ok:
        print("✓ 版本一致性：%s（manifest / __init__.py / index.html / maibo.js / cmd/main / "
              "Webhook 示例 / CHANGELOG）" % version)
    return ok


def check_frontend_bundle():
    try:
        files = build_frontend.fragments()
        expected = b"".join(p.read_bytes() for p in files)
    except build_frontend.FrontendManifestError as exc:
        return fail(str(exc))
    current = JS.read_bytes() if JS.is_file() else b""
    if current != expected:
        return fail("package/app/www/maibo.js 与 frontend/src 分片不一致："
                    "运行 python3 scripts/build_frontend.py 重建")
    print("✓ 前端产物：%d 个分片按 manifest 顺序拼接 → package/app/www/maibo.js（%d 行）" % (
        len(files), expected.count(b"\n")))
    return True


def _js_function_spans(frag_files):
    """量分片内列 2 缩进声明的顶层函数：声明行到下一个顶层函数声明。"""
    spans = {}
    for p in frag_files:
        lines = p.read_text(encoding="utf-8").splitlines()
        decls = []
        for i, line in enumerate(lines):
            m = re.match(r"^  (?:async )?function ([A-Za-z0-9_$]+)", line)
            if m:
                decls.append((i, m.group(1)))
        for idx, (i, name) in enumerate(decls):
            nxt = decls[idx + 1][0] if idx + 1 < len(decls) else len(lines)
            spans["%s:%s" % (p.relative_to(ROOT).as_posix(), name)] = nxt - i
    return spans


def _python_files():
    files = sorted((ROOT / "package" / "app").rglob("*.py"))
    files += sorted((ROOT / "package-priv" / "app").rglob("*.py"))
    files += sorted(SCRIPTS.glob("*.py"))
    return files


def _py_function_spans():
    spans = {}
    for p in _python_files():
        tree = ast.parse(p.read_text(encoding="utf-8"), filename=str(p))
        rel = p.relative_to(ROOT).as_posix()
        for node in tree.body:
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                spans["%s:%s" % (rel, node.name)] = (node.end_lineno or node.lineno) - node.lineno + 1
            elif isinstance(node, ast.ClassDef):
                for sub in node.body:
                    if isinstance(sub, (ast.FunctionDef, ast.AsyncFunctionDef)):
                        spans["%s:%s.%s" % (rel, node.name, sub.name)] = (
                            (sub.end_lineno or sub.lineno) - sub.lineno + 1)
    return spans


def check_size_budget():
    """规模预算：新增文件 / 函数不得超线；存量超限项进基线，只降不升。"""
    ok = True
    base = json.loads(SIZE_BASELINE.read_text(encoding="utf-8")) if SIZE_BASELINE.is_file() else {}
    base_files = base.get("files", {})
    base_funcs = base.get("functions", {})
    try:
        frag_files = build_frontend.fragments()
    except build_frontend.FrontendManifestError as exc:
        return fail(str(exc))

    files = {}
    for p in frag_files:
        files[p.relative_to(ROOT).as_posix()] = (
            len(p.read_text(encoding="utf-8").splitlines()), FILE_BUDGET_JS)
    py_files = _python_files()
    for p in py_files:
        files[p.relative_to(ROOT).as_posix()] = (
            len(p.read_text(encoding="utf-8").splitlines()), FILE_BUDGET_PY)

    for rel, (lines, budget) in sorted(files.items()):
        if rel in base_files:
            cap = base_files[rel]
            if lines > cap:
                ok = fail("文件超出规模基线：%s %d 行 > 基线 %d 行（只降不升）" % (rel, lines, cap))
            elif lines <= budget:
                print("! 规模基线可移除：%s 已降到 %d 行（预算内 ≤%d）" % (rel, lines, budget))
        elif lines > budget:
            ok = fail("文件超过规模预算：%s %d 行 > %d 行（请按域拆分）" % (rel, lines, budget))

    funcs = {}
    funcs.update(_js_function_spans(frag_files))
    funcs.update(_py_function_spans())
    over = 0
    for key, span in sorted(funcs.items()):
        if key in base_funcs:
            cap = base_funcs[key]
            if span > cap:
                ok = fail("函数超出规模基线：%s %d 行 > 基线 %d 行（只降不升）" % (key, span, cap))
            if span > FUNC_BUDGET:
                over += 1
            else:
                print("! 规模基线可移除：函数 %s 已降到 %d 行（预算内 ≤%d）" % (key, span, FUNC_BUDGET))
        elif span > FUNC_BUDGET:
            over += 1
            ok = fail("函数超过规模预算：%s %d 行 > %d 行（请拆成小函数）" % (key, span, FUNC_BUDGET))
    if ok:
        print("✓ 规模预算：文件 %d 个 / 函数 %d 个（超长函数 %d 个在基线内）" % (
            len(files), len(funcs), over))
    return ok


def check_python_syntax():
    ok = True
    files = _python_files()
    for p in files:
        try:
            ast.parse(p.read_text(encoding="utf-8"), filename=str(p))
        except SyntaxError as exc:
            ok = fail("Python 语法错误：%s:%s %s" % (p.relative_to(ROOT), exc.lineno, exc.msg))
    if ok:
        print("✓ Python 语法（%d 个文件）" % len(files))
    return ok


def check_js_syntax():
    node = subprocess.run(["node", "--version"], capture_output=True, text=True)
    if node.returncode != 0:
        print("! 未找到 node，跳过 JS 语法检查")
        return True
    r = subprocess.run(["node", "--check", str(JS)], capture_output=True, text=True)
    if r.returncode != 0:
        return fail("JS 语法错误：\n" + (r.stderr or r.stdout).strip())
    print("✓ JS 语法：package/app/www/maibo.js")
    return True


def check_package_contents():
    ok = True
    pkg = ROOT / "package"
    allowed_top = {"manifest", "app", "cmd", "config", "ui", "wizard",
                   "LICENSE", "ICON.PNG", "ICON_256.PNG"}
    for child in sorted(pkg.iterdir()):
        if child.name not in allowed_top:
            ok = fail("package/ 顶层存在未允许内容：%s" % child.name)
    for path in pkg.rglob("*"):
        if path.is_file() and path.name.startswith(".") and path.name != ".gitkeep":
            ok = fail("package/ 内不应包含隐藏文件：%s" % path.relative_to(pkg))
    for name in ("ICON.PNG", "ICON_256.PNG"):
        candidates = [pkg / "ui" / name] + list(pkg.glob("**/" + name))
        found = next((p for p in candidates if p.is_file()), None)
        if found is None:
            ok = fail("缺少图标文件：%s" % name)
        elif found.stat().st_size > 1024 * 1024:
            ok = fail("图标文件超过 1024 KB：%s" % found.relative_to(pkg))
    for bad in ("developer.crt", ".tmp", "tests", "docs", "scripts"):
        if (pkg / bad).exists():
            ok = fail("package/ 内不应包含 %s" % bad)
    priv = pkg / "config" / "privilege"
    if not priv.is_file():
        ok = fail("缺少 package/config/privilege")
    else:
        text = priv.read_text(encoding="utf-8")
        if '"run-as"' in text and '"package"' not in text:
            ok = fail("config/privilege 必须保持 run-as=package（root 服务不能上架）")
        m = re.search(r'"join-groups"\s*:\s*\[([^\]]*)\]', text)
        groups = []
        if m:
            groups = [g.strip().strip('"') for g in m.group(1).split(",") if g.strip()]
        if groups != ["docker"]:
            ok = fail("config/privilege join-groups 仅允许 docker，当前：%s" % groups)
    if ok:
        print("✓ 包内容检查（顶层白名单 / 图标 / 权限边界）")
    return ok


def check_privileged_variant():
    """特权版覆盖层检查：商店包不动，变体独立包名、仅生命周期 root + runuser 降权 + 只读助手。"""
    ok = True
    priv = ROOT / "package-priv"
    store_man = parse_manifest(MANIFEST.read_text(encoding="utf-8"))
    version = store_man.get("version", "")
    if not priv.is_dir():
        return fail("缺少 package-priv 覆盖层")
    allowed = {
        "manifest", "config/privilege", "cmd/main", "cmd/upgrade_callback",
        "cmd/uninstall_callback", "app/priv_boot.py", "app/maibo/priv_helper.py",
        "app/maibo/priv_patch.py", "app/ui/config",
    }
    actual = {p.relative_to(priv).as_posix() for p in priv.rglob("*") if p.is_file()}
    extra = sorted(actual - allowed)
    if extra:
        ok = fail("package-priv 存在未允许文件：%s" % ", ".join(extra))

    # 商店包不包含特权助手 / 根配置 / 变体入口
    for rel in ("app/maibo/priv_helper.py", "app/maibo/priv_patch.py", "app/priv_boot.py"):
        if (ROOT / "package" / rel).exists():
            ok = fail("商店包 package/ 不应包含特权版文件：%s" % rel)

    priv_man_path = priv / "manifest"
    if not priv_man_path.is_file():
        return fail("缺少 package-priv/manifest")
    priv_man = parse_manifest(priv_man_path.read_text(encoding="utf-8"))
    for key in REQUIRED_MANIFEST + ("desktop_applaunchname", "changelog"):
        if not priv_man.get(key):
            ok = fail("特权版 manifest 缺少字段：%s" % key)
    if priv_man.get("appname") != "com.silasspace.maibo.priv":
        ok = fail("特权版 appname 必须是 com.silasspace.maibo.priv")
    if priv_man.get("version") != version:
        ok = fail("特权版 version 与商店版不一致：%s vs %s" % (priv_man.get("version"), version))
    if "特权版" not in priv_man.get("display_name", ""):
        ok = fail("特权版 display_name 应标注特权版")
    if not priv_man.get("changelog", "").startswith(version + "："):
        ok = fail("特权版 manifest changelog 应以 %s：开头" % version)
    if priv_man.get("desktop_applaunchname") != "com.silasspace.maibo.priv.main":
        ok = fail("特权版 desktop_applaunchname 应为 com.silasspace.maibo.priv.main")

    priv_cfg = priv / "config" / "privilege"
    if not priv_cfg.is_file():
        ok = fail("缺少 package-priv/config/privilege")
    else:
        try:
            cfg = json.loads(priv_cfg.read_text(encoding="utf-8"))
        except ValueError as exc:
            cfg = {}
            ok = fail("特权版 config/privilege 不是合法 JSON：%s" % exc)
        if (cfg.get("defaults") or {}).get("run-as") != "root":
            ok = fail("特权版 config/privilege 必须 run-as=root（仅生命周期使用 root）")
        if cfg.get("username") != "maibo_priv" or cfg.get("groupname") != "maibo_priv":
            ok = fail("特权版应使用独立应用账号 maibo_priv")
        if cfg.get("join-groups") != ["docker"]:
            ok = fail("特权版 join-groups 仅允许 docker")

    ui_path = priv / "app" / "ui" / "config"
    try:
        ui = json.loads(ui_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        ui = {}
        ok = fail("特权版 app/ui/config 无效：%s" % exc)
    entry = (ui.get(".url") or {}).get("com.silasspace.maibo.priv.main") or {}
    if entry.get("gatewayPrefix") != "/app/com-silasspace-maibo-priv" or \
            entry.get("url") != "/app/com-silasspace-maibo-priv" or \
            entry.get("gatewaySocket") != "app.sock":
        ok = fail("特权版 ui 入口的 gatewayPrefix / gatewaySocket / url 不符合约定")

    main_text = (priv / "cmd" / "main").read_text(encoding="utf-8") if (
        priv / "cmd" / "main").is_file() else ""
    if not main_text:
        ok = fail("缺少 package-priv/cmd/main")
    else:
        if 'APP_NAME="com.silasspace.maibo.priv"' not in main_text:
            ok = fail("特权版 cmd/main APP_NAME 不一致")
        if 'GATEWAY_PREFIX="/app/com-silasspace-maibo-priv"' not in main_text:
            ok = fail("特权版 cmd/main GATEWAY_PREFIX 不一致")
        fallbacks = re.findall(r"TRIM_APPVER:-([^}]+)", main_text)
        if not fallbacks or any(v != version for v in fallbacks):
            ok = fail("特权版 cmd/main 版本回退值与 manifest 不一致：%s" % fallbacks)
        if 'runuser -u "$APP_USER"' not in main_text:
            ok = fail("特权版 cmd/main 必须用 runuser 把服务降为应用账号")
        if 'MAIBO_PRIV_SOCKET="$PRIV_SOCKET"' not in main_text:
            ok = fail("特权版 cmd/main 未向服务传递 MAIBO_PRIV_SOCKET")
        if "ensure_dirs\n  rotate_log\n  start_helper\n  if status_app; then" not in main_text:
            ok = fail("特权版 cmd/main 必须先启动助手再检查 / 启动服务")
        if "  stop_service\n  stop_helper" not in main_text:
            ok = fail("特权版 cmd/main 停止时必须先停服务再停助手")

    boot = priv / "app" / "priv_boot.py"
    if not boot.is_file() or "priv_patch.install()" not in boot.read_text(encoding="utf-8") \
            or "server.main()" not in boot.read_text(encoding="utf-8"):
        ok = fail("特权版 app/priv_boot.py 应安装补丁后启动 server.main()")
    helper = priv / "app" / "maibo" / "priv_helper.py"
    if not helper.is_file():
        ok = fail("缺少 package-priv/app/maibo/priv_helper.py")
    else:
        htext = helper.read_text(encoding="utf-8")
        for need in ("SO_PEERCRED", "AF_UNIX", "subprocess.run", "DEVICE_RE", "MAX_OUTPUT"):
            if need not in htext:
                ok = fail("特权助手缺少必要边界：%s" % need)
        for bad in ("shell=True", "os.system", "AF_INET", "popen("):
            if bad in htext:
                ok = fail("特权助手不应包含：%s" % bad)
    patch = priv / "app" / "maibo" / "priv_patch.py"
    if not patch.is_file() or "特权采集已启用" not in patch.read_text(encoding="utf-8"):
        ok = fail("特权版 priv_patch.py 应提供「特权采集已启用」能力项")

    pkg_sh = (SCRIPTS / "package.sh").read_text(encoding="utf-8")
    if "--privileged" not in pkg_sh or "package-priv" not in pkg_sh or \
            "/app/com-silasspace-maibo-priv/" not in pkg_sh:
        ok = fail("scripts/package.sh 缺少 --privileged 变体构建支持")
    if ok:
        print("✓ 特权版覆盖层（独立包名 / run-as=root + runuser / 只读助手边界 / 构建入口）")
    return ok


def run_tests():
    ok = True
    tests = sorted((ROOT / "tests").glob("test_*.py"))
    for t in tests:
        print("… 运行 %s" % t.relative_to(ROOT))
        r = subprocess.run([sys.executable, str(t)], cwd=str(ROOT))
        if r.returncode != 0:
            ok = fail("测试失败：%s（exit %d）" % (t.relative_to(ROOT), r.returncode))
    if ok:
        print("✓ 回归测试（%d 个文件）" % len(tests))
    return ok


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--tests", action="store_true", help="同时运行 tests/ 下的回归测试")
    args = ap.parse_args()
    ok = True
    ok = check_versions() and ok
    ok = check_frontend_bundle() and ok
    ok = check_size_budget() and ok
    ok = check_python_syntax() and ok
    ok = check_js_syntax() and ok
    ok = check_package_contents() and ok
    ok = check_privileged_variant() and ok
    if args.tests:
        ok = run_tests() and ok
    if not ok:
        print("\n预检失败。")
        return 1
    print("\n预检通过。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
