#!/usr/bin/env python3
"""打包前预检：版本一致性、包清单、Python / JS 语法与（可选）回归测试。

用法：
  python3 scripts/preflight.py
  python3 scripts/preflight.py --tests
退出码 0 表示全部通过；失败时打印原因并以非 0 退出。
"""
import argparse
import ast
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

    if man.get("platform") != "x86":
        print("! 注意：platform = %s（aarch64 支持情况见 docs/roadmap.md）" % man.get("platform"))
    if ok:
        print("✓ 版本一致性：%s（manifest / __init__.py / index.html / maibo.js / cmd/main）" % version)
    return ok


def check_python_syntax():
    ok = True
    files = sorted((ROOT / "package" / "app").rglob("*.py")) + sorted((ROOT / "scripts").glob("*.py"))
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
    for name in ("ICON.PNG", "ICON_256.PNG"):
        if not (pkg / "ui" / name).is_file():
            # ICON 也可能在 package 根（以实际结构为准）
            alt = list(pkg.glob("**/" + name))
            if not alt:
                ok = fail("缺少图标文件：%s" % name)
    for bad in ("developer.crt", ".tmp", "tests", "docs"):
        if (pkg / bad).exists():
            ok = fail("package/ 内不应包含 %s" % bad)
    priv = pkg / "config" / "privilege"
    if not priv.is_file():
        ok = fail("缺少 package/config/privilege")
    else:
        text = priv.read_text(encoding="utf-8")
        if '"run-as"' in text and '"package"' not in text:
            ok = fail("config/privilege 必须保持 run-as=package（root 服务不能上架）")
    if ok:
        print("✓ 包内容检查")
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
    ok = check_python_syntax() and ok
    ok = check_js_syntax() and ok
    ok = check_package_contents() and ok
    if args.tests:
        ok = run_tests() and ok
    if not ok:
        print("\n预检失败。")
        return 1
    print("\n预检通过。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
