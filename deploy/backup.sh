#!/usr/bin/env bash
# SQLite 热备：对 WAL 库用 VACUUM INTO 生成一致快照，校验 integrity_check = ok，保留最近 N 天（默认 14）。
# 用法：deploy/backup.sh [源库路径] [备份目录] [保留天数]
#   源库默认 data/kitchen.db，备份目录默认 backups/（已 gitignore），保留天数默认 14。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="${1:-$ROOT/data/kitchen.db}"
DEST="${2:-$ROOT/backups}"
KEEP_DAYS="${3:-14}"
STAMP="$(date +%Y%m%d-%H%M%S)"
OUT="$DEST/kitchen-$STAMP.db"

[ -f "$SRC" ] || { echo "[backup] 源库不存在：$SRC" >&2; exit 1; }
mkdir -p "$DEST"

# VACUUM INTO 在线热备：持有读事务期间写入者仍可提交（WAL），产物是单文件、不含 -wal/-shm。
node - "$SRC" "$OUT" <<'NODE'
const { DatabaseSync } = require('node:sqlite');
const [src, out] = process.argv.slice(2);
const db = new DatabaseSync(src, { readOnly: true });
db.exec(`VACUUM INTO '${out.replace(/'/g, "''")}'`);
const r = db.prepare('PRAGMA integrity_check').all();
if (r.length !== 1 || r[0].integrity_check !== 'ok') { console.error('[backup] integrity_check 失败', r); process.exit(2); }
const chk = new DatabaseSync(out, { readOnly: true });
const c = chk.prepare('PRAGMA integrity_check').all();
if (c[0].integrity_check !== 'ok') { console.error('[backup] 备份文件 integrity_check 失败', c); process.exit(2); }
console.log(`[backup] 备份完成：${out}（integrity_check = ok，journal_mode = ${chk.prepare('PRAGMA journal_mode').all()[0].journal_mode}）`);
NODE

# 只保留最近 KEEP_DAYS 天（按文件名里的时间戳；找不到时间戳的不动）
find "$DEST" -maxdepth 1 -name 'kitchen-*.db' -type f -mtime +"$KEEP_DAYS" -print -delete | sed 's/^/[backup] 清理过期：/' || true
echo "[backup] ok"
