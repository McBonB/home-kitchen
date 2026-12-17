#!/usr/bin/env node
// 共享常量层的单一真相源在仓库根 shared/。小程序打包只能带 miniprogramRoot（miniprogram/）内的文件，
// 所以 miniprogram/shared/ 是 shared/*.ts 的字节级镜像（纳入 Git），本脚本负责同步与校验。
//
// 用法：
//   node scripts/sync-shared.mjs            同步 shared/*.ts（constants.ts、ingredient-icons.ts 等全部文件）→ miniprogram/shared/*.ts（逐文件覆盖）
//   node scripts/sync-shared.mjs --check    只校验：① 镜像必须与源逐文件字节一致；② shared/ingredient-icons.ts 声明的
//                                           每个 iconKey 在 miniprogram/assets/ingredients/ 都有真实资产文件，且目录内零缺失零冗余
//   node scripts/sync-shared.mjs --bundle   校验小程序打包边界：miniprogram/ 下 .ts 与 .js 的相对 import/require
//                                           解析后必须落在 miniprogram/ 内且文件存在，否则退出 1
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_DIR = path.join(ROOT, 'shared');
const MP_DIR = path.join(ROOT, 'miniprogram');
const DST_DIR = path.join(MP_DIR, 'shared');

function listTs(dir) {
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.ts')).sort() : [];
}

function sync() {
  const files = listTs(SRC_DIR);
  if (!files.length) throw new Error(`${SRC_DIR} 下没有 .ts`);
  fs.mkdirSync(DST_DIR, { recursive: true });
  for (const f of files) fs.copyFileSync(path.join(SRC_DIR, f), path.join(DST_DIR, f));
  console.log(`[sync-shared] 已同步 ${files.length} 个文件到 miniprogram/shared/：${files.join(', ')}`);
}

/** 源与镜像必须逐文件字节一致（多出的镜像文件也算不一致，避免残留旧文件被打进包里）。 */
function checkSync() {
  const src = listTs(SRC_DIR);
  const dst = listTs(DST_DIR);
  let bad = 0;
  for (const f of new Set([...src, ...dst])) {
    const a = path.join(SRC_DIR, f);
    const b = path.join(DST_DIR, f);
    if (!fs.existsSync(a)) { console.error(`[sync-shared] miniprogram/shared/${f} 在 shared/ 里没有对应源文件`); bad++; continue; }
    if (!fs.existsSync(b)) { console.error(`[sync-shared] miniprogram/shared/${f} 缺失`); bad++; continue; }
    if (!fs.readFileSync(a).equals(fs.readFileSync(b))) { console.error(`[sync-shared] miniprogram/shared/${f} 与 shared/${f} 字节不一致`); bad++; }
  }
  if (bad) {
    console.error(`[sync-shared] ${bad} 处不一致。先跑 node scripts/sync-shared.mjs（或 npm --prefix miniprogram run sync-shared）再提交。`);
    return 1;
  }
  console.log(`[sync-shared] shared/ 与 miniprogram/shared/ 字节一致（${src.length} 个文件）`);
  return 0;
}

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules') continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out);
    else if (ent.isFile() && (p.endsWith('.ts') || p.endsWith('.js'))) out.push(p);
  }
  return out;
}

/** 相对路径 import/require 的目标解析（补 .ts / .js / /index.ts / /index.json）。 */
function resolveRelative(fromFile, spec) {
  const base = path.resolve(path.dirname(fromFile), spec);
  const candidates = [base, `${base}.ts`, `${base}.js`, `${base}.d.ts`, path.join(base, 'index.ts'), path.join(base, 'index.js'), path.join(base, 'index.json')];
  return candidates.find((c) => fs.existsSync(c) && fs.statSync(c).isFile()) ?? null;
}

const IMPORT_RE = /(?:^|[^\w$])(?:import|export)\s+(?:type\s+)?(?:[^'"()]*?\s+from\s+)?['"]([^'"]+)['"]|(?:^|[^\w$])import\s*\(\s*['"]([^'"]+)['"]\s*\)|(?:^|[^\w$])require\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

function checkBundle() {
  const files = walk(MP_DIR);
  let bad = 0;
  const inMp = (p) => p === MP_DIR || p.startsWith(MP_DIR + path.sep);
  for (const f of files) {
    const code = fs.readFileSync(f, 'utf8');
    for (const m of code.matchAll(IMPORT_RE)) {
      const spec = m[1] ?? m[2] ?? m[3];
      if (!spec) continue;
      if (spec.startsWith('.')) {
        const target = resolveRelative(f, spec);
        if (!target) { console.error(`[check-bundle] ${path.relative(ROOT, f)} 引用的 ${spec} 不存在`); bad++; continue; }
        if (!inMp(target)) { console.error(`[check-bundle] ${path.relative(ROOT, f)} 的 ${spec} 跳出了 miniprogram/（→ ${path.relative(ROOT, target)}），小程序包里不会有这个文件`); bad++; continue; }
      } else if (!spec.startsWith('/') && !spec.startsWith('node:')) {
        // 裸包名：只能解析到 miniprogram/ 内的 node_modules（通常只有 @types / typings 这类纯类型包）
        const at = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
        if (!fs.existsSync(path.join(MP_DIR, 'node_modules', at))) { console.error(`[check-bundle] ${path.relative(ROOT, f)} 引用的包 ${at} 不在 miniprogram/node_modules 里`); bad++; }
      }
    }
  }
  if (bad) {
    console.error(`[check-bundle] ${bad} 处越界/缺失引用。小程序只能引用 miniprogram/ 目录内且真实存在的文件。`);
    return 1;
  }
  console.log(`[check-bundle] miniprogram/ 下 ${files.length} 个 .ts/.js 的 import/require 全部落在 miniprogram/ 内且文件存在`);
  return 0;
}

/** 72 内置食材图标资产完整性：每个 iconKey 对应一个真实文件、无重名、目录内无多余文件。 */
function checkIconAssets() {
  const src = fs.readFileSync(path.join(SRC_DIR, 'ingredient-icons.ts'), 'utf8');
  const keys = [...src.matchAll(/^\s*preset\('([a-z0-9-]+)'/gm)].map((m) => m[1]);
  const declared = Number((src.match(/INGREDIENT_ICON_COUNT = (\d+)/) ?? [])[1]);
  const dup = keys.filter((k, i) => keys.indexOf(k) !== i);
  let bad = 0;
  if (declared !== keys.length) { console.error(`[check-icons] shared/ingredient-icons.ts 声明 ${declared} 个图标，实际 ${keys.length} 个`); bad++; }
  if (dup.length) { console.error(`[check-icons] iconKey 重名：${[...new Set(dup)].join(', ')}`); bad++; }
  for (const dir of ['ingredients', 'dishes', 'storage-zones']) {
    const full = path.join(MP_DIR, 'assets', dir);
    if (!fs.existsSync(full)) { console.error(`[check-icons] miniprogram/assets/${dir}/ 不存在`); bad++; }
  }
  const dir = path.join(MP_DIR, 'assets', 'ingredients');
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.svg')).sort() : [];
  const want = keys.map((k) => `${k}.svg`).sort();
  for (const n of want) if (!files.includes(n)) { console.error(`[check-icons] 缺资产 miniprogram/assets/ingredients/${n}`); bad++; }
  for (const n of files) if (!want.includes(n)) { console.error(`[check-icons] 冗余资产 miniprogram/assets/ingredients/${n}（没有对应 iconKey）`); bad++; }
  for (const n of ['default-meat', 'default-veggie', 'default-soup', 'default-staple', 'default-drink', 'default-other']) {
    if (!fs.existsSync(path.join(MP_DIR, 'assets', 'dishes', `${n}.svg`))) { console.error(`[check-icons] 缺默认菜品占位图 miniprogram/assets/dishes/${n}.svg`); bad++; }
  }
  for (const n of ['default-fridge', 'default-freezer', 'default-pantry', 'default-seasoning']) {
    if (!fs.existsSync(path.join(MP_DIR, 'assets', 'storage-zones', `${n}.svg`))) { console.error(`[check-icons] 缺分区兜底图 miniprogram/assets/storage-zones/${n}.svg`); bad++; }
  }
  if (bad) return 1;
  console.log(`[check-icons] ${keys.length} 个内置食材图标资产齐全且无冗余，6 张菜品占位图与 4 张分区兜底图齐全`);
  return 0;
}

const args = new Set(process.argv.slice(2));
if (args.size === 0) {
  sync();
} else {
  let rc = 0;
  if (args.has('--check')) rc |= checkSync() | checkIconAssets();
  if (args.has('--bundle')) rc |= checkBundle();
  if (rc) process.exit(rc);
  if (!args.has('--check') && !args.has('--bundle')) { console.error('用法：sync-shared.mjs [--check] [--bundle]'); process.exit(64); }
}
