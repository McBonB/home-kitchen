#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "[fac-check] checking forbidden tracked files..."
bad_files="$(git ls-files | grep -vE '(^|/)\.env\.example$' | grep -E '(^|/)\.env($|\.)|(^|/)data/kitchen\.db$|\.db-(wal|shm)$|(^|/)uploads/' || true)"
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

if [ -f "miniprogram/package.json" ]; then
  echo "[fac-check] running miniprogram typecheck..."
  npm --prefix miniprogram run typecheck
else
  echo "[fac-check] miniprogram/package.json not created yet; skipping miniprogram typecheck."
fi

echo "[fac-check] all checks passed."
