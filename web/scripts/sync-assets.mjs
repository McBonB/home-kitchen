#!/usr/bin/env node
// 把小程序的静态图示（72 食材 SVG + 10 张封面/分区占位图）同步到 web/public/assets/，
// 让 H5 与小程序共用同一份图标源（miniprogram/assets/）。产物目录在 .gitignore（web/public/assets/），仓库存两份 SVG。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.resolve(WEB_ROOT, '../miniprogram/assets');
const DEST = path.join(WEB_ROOT, 'public/assets');

function listFiles(dir) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...listFiles(p));
    else out.push(p);
  }
  return out;
}

if (!fs.existsSync(SRC)) {
  console.error(`[sync-assets] 找不到源目录：${SRC}`);
  process.exit(1);
}
fs.rmSync(DEST, { recursive: true, force: true });
fs.mkdirSync(DEST, { recursive: true });
let count = 0;
for (const f of listFiles(SRC)) {
  const rel = path.relative(SRC, f);
  const to = path.join(DEST, rel);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(f, to);
  count++;
}
const ingredients = listFiles(path.join(DEST, 'ingredients')).length;
console.log(`[sync-assets] 复制 ${count} 个文件到 web/public/assets/（ingredients=${ingredients}）`);
if (count === 0 || ingredients !== 72) {
  console.error('[sync-assets] 期望 72 个食材图标，数量不符');
  process.exit(1);
}
