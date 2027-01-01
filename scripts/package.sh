#!/usr/bin/env bash
# Maibo 打包脚本：预检 →（可选）测试 → fnpack 构建 → dist 交付物 + SHA-256。
# 只做可重复的构建与校验；不自动上传、不安装、不提交审核、不改版本号。
# 用法：
#   ./scripts/package.sh              # 预检 + 构建商店版
#   ./scripts/package.sh --test       # 预检 + 回归测试 + 构建商店版
#   ./scripts/package.sh --privileged # 预检 + 构建特权版（独立包名，仅 GitHub 分发）
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

WITH_TESTS=0
PRIVILEGED=0
for arg in "$@"; do
  case "$arg" in
    --test) WITH_TESTS=1 ;;
    --privileged) PRIVILEGED=1 ;;
    -h|--help)
      sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) echo "未知参数：$arg" >&2; exit 2 ;;
  esac
done

VERSION="$(awk -F= '/^version[[:space:]]*=/{gsub(/[[:space:]]/,"",$2); print $2; exit}' package/manifest)"
if [[ -z "$VERSION" ]]; then
  echo "无法从 package/manifest 读取版本号" >&2
  exit 1
fi

if [[ "$PRIVILEGED" == "1" ]]; then
  echo "== Maibo $VERSION 特权版打包 =="
else
  echo "== Maibo $VERSION 打包 =="
fi

if [[ "$WITH_TESTS" == "1" ]]; then
  python3 scripts/preflight.py --tests
else
  python3 scripts/preflight.py
fi

FNPACK="$(command -v fnpack || true)"
if [[ -z "$FNPACK" && -x "$HOME/.local/bin/fnpack" ]]; then
  FNPACK="$HOME/.local/bin/fnpack"
fi
if [[ -z "$FNPACK" ]]; then
  echo "未找到 fnpack（PATH 或 ~/.local/bin/fnpack）" >&2
  exit 1
fi

if [[ ! -f developer.crt ]]; then
  echo "! 警告：未找到 developer.crt —— 若 fnpack 未内置证书，产物可能为未签名包，不能用于上架。" >&2
fi

# 每次构建使用独立临时目录，避免清理旧目录时误删文件，也便于重复构建
mkdir -p .tmp dist
BUILD_DIR="$(mktemp -d "$ROOT/.tmp/build.XXXXXX")"

if [[ "$PRIVILEGED" == "1" ]]; then
  # 商店包不动：复制 package/ 后再覆盖 package-priv/，只改写变体的入口 <base href>
  PKG_DIR="$BUILD_DIR/pkg-priv"
  mkdir -p "$PKG_DIR"
  cp -R "$ROOT/package/." "$PKG_DIR/"
  cp -R "$ROOT/package-priv/." "$PKG_DIR/"
  python3 - "$PKG_DIR/app/www/index.html" "/app/com-silasspace-maibo-priv/" <<'PY'
import sys
from pathlib import Path
path = Path(sys.argv[1])
prefix = sys.argv[2]
old = '<base href="/app/com-silasspace-maibo/">'
new = '<base href="%s">' % prefix
text = path.read_text(encoding="utf-8")
if text.count(old) != 1:
    sys.exit("无法在变体 index.html 中定位唯一的商店版 <base href>")
path.write_text(text.replace(old, new), encoding="utf-8")
PY
  PRIV_APP="$(awk -F= '/^appname[[:space:]]*=/{gsub(/[[:space:]]/,"",$2); print $2; exit}' "$PKG_DIR/manifest")"
  if [[ -z "$PRIV_APP" || "$PRIV_APP" == "com.silasspace.maibo" ]]; then
    echo "特权版 manifest 的 appname 无效：${PRIV_APP:-<空>}" >&2
    exit 1
  fi
  (
    cd "$BUILD_DIR"
    "$FNPACK" build -d "$PKG_DIR"
  )
  SRC="$BUILD_DIR/${PRIV_APP}.fpk"
  OUT="dist/${PRIV_APP}-${VERSION}.fpk"
else
  (
    cd "$BUILD_DIR"
    "$FNPACK" build -d "$ROOT/package"
  )
  SRC="$BUILD_DIR/com.silasspace.maibo.fpk"
  OUT="dist/com.silasspace.maibo-${VERSION}.fpk"
fi

if [[ ! -f "$SRC" ]]; then
  echo "构建产物不存在：$SRC" >&2
  exit 1
fi
cp "$SRC" "$OUT"
chmod 644 "$OUT"

echo
echo "产物：$OUT ($(wc -c < "$OUT" | tr -d ' ') bytes)"
if command -v shasum >/dev/null 2>&1; then
  shasum -a 256 "$OUT"
elif command -v sha256sum >/dev/null 2>&1; then
  sha256sum "$OUT"
fi
