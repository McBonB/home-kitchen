#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "[fac-check] checking forbidden tracked files..."
bad_files="$(git ls-files | grep -vE '(^|/)\.env\.example$' | grep -E '(^|/)\.env($|\.)|(^|/)data/kitchen\.db$|\.db-(wal|shm)$|(^|/)uploads/|(^|/)_tmp/|(^|/)web/public/assets/' || true)"
if [ -n "$bad_files" ]; then
  echo "[fac-check] ERROR: forbidden private/runtime files tracked in git:" >&2
  echo "$bad_files" >&2
  exit 1
fi

if [ -f "server/package.json" ]; then
  echo "[fac-check] running server check (prisma generate + tsc + vitest)..."
  npm --prefix server run check
else
  echo "[fac-check] server/package.json not created yet; skipping server checks."
fi

# 共享常量镜像与小程序打包边界（硬门禁：小程序只能引用 miniprogram/ 内、真实存在的文件）
if [ -f "miniprogram/package.json" ]; then
  if [ -f "scripts/sync-shared.mjs" ]; then
    echo "[fac-check] checking shared/ ↔ miniprogram/shared/ sync and miniprogram import boundaries..."
    node scripts/sync-shared.mjs --check --bundle   # shared/*.ts 全量字节一致 + 72 图标资产完整性 + .ts/.js 零越界 import
    node scripts/gen-ingredient-icons.mjs --check    # 图标 SVG 与统一风格生成结果一致（有效 SVG、无手改漂移）
  fi
  # 微信个人主体「2.1 纯工具类」合规门禁：0 传图/录音/分享、0 自由文本输入、0 豆腐块 Emoji、0 外链导流、0 反引号、路由 0 死链
  echo "[fac-check] running miniprogram 2.1 compliance check..."
  node scripts/check-mp-compliance.mjs
  echo "[fac-check] running miniprogram typecheck..."
  npm --prefix miniprogram run typecheck
else
  echo "[fac-check] miniprogram/package.json not created yet; skipping miniprogram typecheck."
fi

# H5 / PWA（web/）：有 package.json 才检查；build 含 sync-assets（72 图标 + 占位图同步）+ 真 tsc --noEmit + vite build
if [ -f "web/package.json" ]; then
  echo "[fac-check] running web build (sync-assets + tsc --noEmit + vite build)..."
  # 依赖已在（web/node_modules）就不重复装，避免本地离线/重复联网卡顿；只补缺失
  if [ ! -d "web/node_modules" ]; then
    if [ -f "web/package-lock.json" ]; then npm --prefix web ci; else npm --prefix web install; fi
  fi
  npm --prefix web run build
else
  echo "[fac-check] web/package.json not created yet; skipping web checks."
fi

echo "[fac-check] all checks passed."
