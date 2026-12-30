#!/usr/bin/env python3
"""前端源码拼接：frontend/src/*.js（按 frontend/manifest.json 顺序）→ package/app/www/maibo.js。

分片是同一个 IIFE 内部的连续代码段，按清单声明的顺序纯文本拼接成单文件
（零打包器、零依赖、运行时单文件不变）。改前端只改 frontend/src/ 下的分片，
新增分片要登记进 frontend/manifest.json，然后运行本脚本重建产物并提交；
`--check` 只校验产物是否最新（preflight / CI 使用）。
"""
import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FRONTEND = ROOT / "frontend"
MANIFEST = FRONTEND / "manifest.json"
SRC = FRONTEND / "src"
OUT = ROOT / "package" / "app" / "www" / "maibo.js"


class FrontendManifestError(Exception):
    """frontend/manifest.json 与 frontend/src/ 不一致。"""


def fragments():
    """按 manifest 顺序返回分片路径；清单与文件不一致时抛出 FrontendManifestError。"""
    try:
        raw = json.loads(MANIFEST.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise FrontendManifestError("缺少前端清单：frontend/manifest.json")
    entries = raw.get("sources") if isinstance(raw, dict) else None
    if not isinstance(entries, list) or not entries:
        raise FrontendManifestError("frontend/manifest.json 需要非空的 sources 数组")
    if len(entries) != len(set(entries)):
        raise FrontendManifestError("frontend/manifest.json 存在重复条目")
    files = []
    for name in entries:
        if not isinstance(name, str) or "/" in name or "\\" in name or not name.endswith(".js"):
            raise FrontendManifestError("frontend/manifest.json 非法条目：%r" % (name,))
        p = SRC / name
        if not p.is_file():
            raise FrontendManifestError("清单中的分片不存在：frontend/src/%s" % name)
        files.append(p)
    listed = set(entries)
    extra = sorted(p.name for p in SRC.glob("*.js") if p.name not in listed)
    if extra:
        raise FrontendManifestError(
            "frontend/src 存在未登记分片：%s（请加进 frontend/manifest.json）" % ", ".join(extra))
    return files


def bundle_bytes():
    return b"".join(p.read_bytes() for p in fragments())


def main():
    ap = argparse.ArgumentParser(description="按 frontend/manifest.json 顺序拼接前端分片生成 maibo.js")
    ap.add_argument("--check", action="store_true", help="只校验产物与分片一致，不写文件")
    args = ap.parse_args()
    try:
        files = fragments()
        data = b"".join(p.read_bytes() for p in files)
    except FrontendManifestError as exc:
        print("✗ %s" % exc, file=sys.stderr)
        return 1
    if args.check:
        current = OUT.read_bytes() if OUT.is_file() else b""
        if current != data:
            print("✗ 前端产物已过期：运行 python3 scripts/build_frontend.py 重建", file=sys.stderr)
            return 1
        print("✓ 前端产物最新：package/app/www/maibo.js（%d 个分片）" % len(files))
        return 0
    OUT.write_bytes(data)
    print("已生成：%s（%d 分片，%d 行，%d bytes）" % (
        OUT.relative_to(ROOT), len(files), data.count(b"\n"), len(data)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
