#!/usr/bin/env node
// 生成 72 个统一风格内置食材图标（miniprogram/assets/ingredients/<iconKey>.svg）、
// 6 张按 Category.slotType 的默认菜品占位图（miniprogram/assets/dishes/default-*.svg）
// 与 4 张按 storageZone 的默认食材兜底图（miniprogram/assets/storage-zones/default-*.svg）。
//
// 图标清单的唯一真相源是 shared/ingredient-icons.ts（这里用正则读出 iconKey，数量/重名不对直接报错）。
// 用法：node scripts/gen-ingredient-icons.mjs [--check]   --check 只校验资产与清单一致，不写文件
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHARED = path.join(ROOT, 'shared', 'ingredient-icons.ts');
const ING_DIR = path.join(ROOT, 'miniprogram', 'assets', 'ingredients');
const DISH_DIR = path.join(ROOT, 'miniprogram', 'assets', 'dishes');
const ZONE_DIR = path.join(ROOT, 'miniprogram', 'assets', 'storage-zones');

// ---------- 统一视觉：64×64、暖色扁平、同一支深棕描边 ----------
const C = {
  R: '#e5484d', DR: '#b93238', O: '#f08a24', DO: '#c9661a', Y: '#f6c445', LY: '#fbe28a',
  G: '#6aa84f', DG: '#3f7d3a', LG: '#a9d46f', TL: '#d9ed92',
  BR: '#a9683b', DBR: '#6b4226', TOR: '#e2b07e', LTOR: '#f3d7b3',
  W: '#fffaf0', CR: '#f1e3c6', GY: '#b8bec4', BL: '#8fbcd9', PK: '#f3a7b5', PU: '#6d3f8f', LP: '#9b6bbf',
  TEAL: '#86b8a8', BK: '#3b2a20', MINT: '#cfe3c0',
};
const g = (body) => `<g stroke="${C.BK}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round">${body}</g>`;
const c = (cx, cy, r, f, extra = '') => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${f}" ${extra}/>`;
const e = (cx, cy, rx, ry, f, extra = '') => `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="${f}" ${extra}/>`;
const r = (x, y, w, h, f, rx = 2) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${f}"/>`;
const p = (d, f, extra = '') => `<path d="${d}" fill="${f}" ${extra}/>`;
const dot = (cx, cy, r, f) => c(cx, cy, r, f, 'stroke="none"');
const line = (d) => `<path d="${d}" fill="none"/>`;

/** 每个图标的画面（只用上面的原语，风格才统一）。key 必须与 shared/ingredient-icons.ts 一致。 */
const ART = {
  // ---------- 蔬菜 ----------
  tomato: g(`${c(32, 37, 20, C.R)}${dot(25, 31, 3.5, '#f08a8d')}${p('M32 18c-6-4-14-2-14-2s4 6 14 4c10 2 14-4 14-4s-8-2-14 2z', C.DG)}${r(30, 10, 4, 9, C.DG, 2)}`),
  potato: g(`${e(32, 34, 23, 16, '#d9a066')}${dot(24, 30, 2, C.BR)}${dot(38, 40, 2, C.BR)}${dot(42, 28, 1.8, C.BR)}${dot(30, 44, 1.6, C.BR)}`),
  carrot: g(`${p('M18 56c8-14 14-24 20-36l10 8C36 40 28 48 18 56z', C.O)}${line('M26 42l8 4M31 33l8 4')}${p('M38 20c-2-8-8-10-8-10s0 6 4 10z', C.G)}${p('M38 20c4-6 10-6 10-6s-2 6-8 8z', C.G)}${p('M38 20c0-8 4-12 4-12s2 6-2 12z', C.LG)}`),
  'onion': g(`${p('M32 16c12 0 20 10 20 22s-8 14-20 14-20-2-20-14 8-22 20-22z', C.TOR)}${line('M32 20c-6 8-6 20 0 30M24 24c-5 7-5 17-1 24')}${p('M31 16c-2-6-6-8-6-8s1 5 3 8z', C.LG)}`),
  garlic: g(`${p('M32 18c10 0 18 10 18 20s-6 12-18 12-18-2-18-12 8-20 18-20z', '#f3ead9')}${line('M32 20v30M24 24c-4 7-4 16-2 24M40 24c4 7 4 16 2 24')}${p('M30 18c0-6 2-10 2-10s2 4 2 10z', C.LG)}`),
  ginger: g(`${p('M14 40c-4-8 2-16 10-16 2-6 10-8 14-4 6-4 14 0 12 8 6 2 6 10 0 12-4 8-12 8-16 4-6 4-16 2-20-4z', C.TOR)}${dot(24, 34, 1.6, C.BR)}${dot(36, 30, 1.6, C.BR)}${dot(44, 40, 1.6, C.BR)}${dot(30, 44, 1.6, C.BR)}`),
  scallion: g(`${p('M22 58c-6-2-8-10-6-16l8-16 10 6-6 18c-1 4-3 8-6 8z', '#f4f1e6')}${p('M26 28C18 18 14 8 14 8s8 2 14 12z', C.G)}${p('M30 28c0-14 2-22 2-22s4 8 4 20z', C.LG)}${p('M34 30c8-10 16-14 16-14s-2 10-10 18z', C.DG)}`),
  cucumber: g(`${p('M10 44c-4-8 6-20 18-26s22-8 26-2-6 20-18 26-22 8-26 2z', C.LG)}${dot(24, 36, 1.8, C.DG)}${dot(34, 30, 1.8, C.DG)}${dot(44, 26, 1.8, C.DG)}${line('M16 40c6-6 12-10 20-14')}`),
  cabbage: g(`${c(32, 36, 20, C.LG)}${p('M32 16a20 20 0 0 0 0 40c-6-10-6-30 0-40z', C.G)}${line('M14 30c6 8 6 14 2 20M50 30c-6 8-6 14-2 20')}`),
  'chinese-cabbage': g(`${p('M26 32c-6-10-4-22 6-26 10 4 12 16 6 26z', C.G)}${p('M24 28h16l4 22c1 6-4 8-12 8s-13-2-12-8z', '#f6f2e4')}${line('M30 30l-2 26M36 30l2 26')}`),
  broccoli: g(`${r(28, 38, 8, 18, C.LG, 3)}${c(22, 30, 11, C.DG)}${c(42, 30, 11, C.DG)}${c(32, 22, 12, C.G)}${dot(24, 28, 2, C.G)}${dot(40, 26, 2, C.LG)}${dot(32, 20, 2, C.LG)}`),
  lettuce: g(`${p('M12 52c-6-10 0-24 8-28 0-8 10-12 12-6 2-6 12-2 12 6 8 4 14 18 8 28-6 4-34 4-40 0z', C.LG)}${line('M32 20v30M22 26c4 8 4 16 4 24M42 26c-4 8-4 16-4 24')}`),
  spinach: g(`${line('M32 56V30')}${p('M32 30c-8-2-14-10-12-18 8 0 14 8 12 18z', C.DG)}${p('M32 30c8-2 14-10 12-18-8 0-14 8-12 18z', C.G)}${line('M32 30l-6-10M32 30l6-10')}`),
  eggplant: g(`${p('M40 20c8 2 10 10 8 18-2 10-10 18-20 18s-14-6-12-12c2-8 10-10 16-14 4-2 4-8 8-10z', C.PU)}${p('M40 20c0-6 4-10 4-10s2 6-2 10z', C.DG)}${p('M34 18c2-6 8-8 8-8s-2 6-6 8z', C.G)}${line('M24 48c6-2 10-8 12-14')}`),
  pepper: g(`${p('M30 20c10-4 20 4 20 16s-8 18-16 18-14-6-14-14 2-16 10-20z', C.G)}${line('M28 30c-4 6-4 14 0 20')}${r(28, 10, 4, 10, C.DG, 2)}`),
  mushroom: g(`${p('M12 32c0-12 9-20 20-20s20 8 20 20c0 2-2 4-4 4H16c-2 0-4-2-4-4z', C.TOR)}${dot(22, 26, 3, C.W)}${dot(34, 20, 3, C.W)}${dot(42, 28, 2.5, C.W)}${p('M26 36h12l2 14c0 3-16 3-16 0z', '#f3ead9')}`),
  'winter-melon': g(`${e(32, 36, 22, 16, C.MINT)}${line('M20 24c-4 8-4 16 0 24M32 20v32M44 24c4 8 4 16 0 24')}${r(30, 14, 4, 8, C.DG, 2)}`),
  radish: g(`${p('M32 16c10 0 16 8 16 16 0 10-8 20-16 26-8-6-16-16-16-26 0-8 6-16 16-16z', C.W)}${p('M32 44v14', C.PK)}${p('M30 16c-4-6-10-8-10-8s2 6 8 8z', C.G)}${p('M34 16c4-6 10-8 10-8s-2 6-8 8z', C.LG)}${p('M32 16c0-6 2-10 2-10s2 4 0 10z', C.DG)}`),
  pumpkin: g(`${e(32, 36, 22, 16, C.O)}${line('M32 20v32M20 24c-4 8-4 16 0 24M44 24c4 8 4 16 0 24')}${r(30, 12, 4, 8, C.DG, 2)}`),
  corn: g(`${p('M26 10c10 4 14 18 12 30-1 8-6 12-10 10S20 38 20 28c0-8 2-14 6-18z', C.Y)}${line('M24 22l12 4M22 30l14 4M22 38l12 4M28 14l8 4')}${p('M28 50c-8-2-12-10-10-18 4 2 8 8 10 18z', C.G)}${p('M30 50c8-2 12-10 10-18-4 2-8 8-10 18z', C.DG)}`),
  beans: g(`${p('M12 14c10 2 30 14 40 34-14-6-30-20-40-34z', C.G)}${p('M12 30c10 0 28 8 40 26-14-2-30-12-40-26z', C.LG)}${dot(26, 26, 1.8, C.DG)}${dot(34, 32, 1.8, C.DG)}${dot(28, 40, 1.8, C.DG)}`),
  leek: g(`${p('M20 54c-4-16 0-32 4-44 2 12 2 32 0 44z', C.DG)}${p('M28 54c-2-16 0-32 4-46 2 14 0 34 0 46z', C.G)}${p('M38 54c-2-14 2-30 6-42 2 12-2 30-4 42z', C.LG)}${r(16, 44, 30, 6, C.W, 3)}`),
  coriander: g(`${line('M32 56V30')}${c(24, 24, 7, C.DG)}${c(40, 24, 7, C.G)}${c(32, 15, 7, C.LG)}${line('M32 30l-6-4M32 30l6-4M32 30V20')}`),
  celery: g(`${p('M26 54c-4-14-2-30 2-44 2 12 4 30 2 44z', C.LG)}${p('M34 54c-2-14 0-30 4-44 2 12 2 30 0 44z', C.G)}${p('M42 54c0-12 4-24 8-34 0 12-2 24-4 34z', C.LG)}${line('M18 40c10-6 20-6 30 0')}${r(18, 42, 28, 6, C.W, 3)}`),
  'lotus-root': g(`${e(32, 34, 22, 15, C.TOR)}${c(24, 30, 3.5, C.W)}${c(32, 38, 3.5, C.W)}${c(40, 30, 3.5, C.W)}${c(32, 26, 2.5, C.W)}`),
  // ---------- 肉禽蛋海鲜 ----------
  pork: g(`${p('M16 40c-6-10 4-24 16-24 8 0 10 4 16 4s10 4 8 12-10 12-20 12-16 0-20-4z', C.PK)}${p('M20 26c6-4 14-4 20 0-6 6-14 6-20 0z', C.W)}${line('M26 40c4 2 10 2 14-1')}`),
  ribs: g(`${r(18, 14, 6, 18, C.W, 3)}${r(32, 12, 6, 20, C.W, 3)}${r(44, 16, 6, 16, C.W, 3)}${p('M14 44c-4-10 4-18 14-18h16c8 0 12 6 10 12s-8 8-14 8H26c-6 0-10 0-12-2z', C.TOR)}${line('M24 36c4 4 10 4 14 0')}`),
  beef: g(`${p('M10 34c0-12 12-18 26-18s22 8 18 18-16 14-28 12S10 44 10 34z', C.R)}${p('M48 18c4 4 6 8 6 12-3 2-7 2-9 0 2-4 2-8 3-12z', C.W)}${line('M22 32c4 6 10 8 16 4')}`),
  chicken: g(`${p('M40 10c8 0 14 6 14 14s-6 14-14 14c-4 0-6-2-10-2l-8 12-6-6 10-10c0-4-2-8-2-12 0-6 8-10 16-10z', C.TOR)}${c(12, 46, 5, C.W)}${c(17, 54, 4, C.W)}${line('M38 20c4 0 8 4 8 8')}`),
  lamb: g(`${r(42, 29, 14, 6, C.W, 3)}${p('M12 36c-4-10 6-20 18-20 10 0 16 6 16 14s-8 14-18 14-14-2-16-8z', '#b8475f')}${line('M22 30c6-2 12 0 16 6')}`),
  egg: g(`${p('M32 8c10 0 18 14 18 26s-8 20-18 20-18-8-18-20S22 8 32 8z', '#f7d794')}${p('M27 22c-2 4-3 8-3 12', C.W, 'stroke-width="3"')}`),
  shrimp: g(`${p('M20 14c16-6 30 6 28 20-2 12-14 20-28 16l-6 8-4-10 6-2c-8-8-8-26 4-32z', C.O)}${p('M18 46l-10 8 4-12z', C.R)}${line('M28 22c6 6 6 16 0 22M36 20c5 6 5 14 0 20')}${dot(22, 22, 2, C.BK)}`),
  fish: g(`${p('M12 34c6-12 16-18 28-18s14 8 18 18c-4 10-8 18-20 18S18 46 12 34z', C.BL)}${p('M12 34l-8-10 2 10-2 10z', C.BL)}${p('M30 18c4 4 6 8 6 14l-10-4z', '#6f9fc2')}${dot(48, 30, 2.5, C.BK)}${line('M36 32c4 4 4 10 0 14')}`),
  crab: g(`${line('M18 42l-10 10M46 42l10 10M22 46l-6 10M42 46l6 10M20 28l-8-6M44 28l8-6')}${c(12, 20, 6, C.R)}${c(52, 20, 6, C.R)}${e(32, 36, 16, 11, C.R)}${dot(26, 28, 2, C.W)}${dot(38, 28, 2, C.W)}${line('M24 38c4 3 12 3 16 0')}`),
  squid: g(`${p('M32 8c10 0 18 8 18 18s-8 16-18 16-18-6-18-16S22 8 32 8z', C.PK)}${line('M20 40c-2 8-6 10-8 16M28 42c-2 8-2 12-2 16M36 42c0 8 0 12 2 16M44 40c2 8 6 10 8 16')}${dot(26, 26, 2.5, C.BK)}${dot(38, 26, 2.5, C.BK)}`),
  shellfish: g(`${p('M8 44c0-16 10-28 24-28s24 12 24 28z', C.TOR)}${line('M32 16v28M20 20c2 8 2 16 2 24M44 20c-2 8-2 16-2 24')}${r(6, 44, 52, 5, C.LTOR, 2)}`),
  bacon: g(`${p('M14 18h36c4 0 6 4 4 8s0 8 2 12-2 8-6 8H18c-4 0-6-4-4-8s0-8-2-12 0-8 2-8z', C.R)}${p('M12 26c14 4 26-4 42 0l2 6c-16-4-28 4-44 0z', C.W)}`),
  sausage: g(`${p('M20 14l30 30c4 4 4 10 0 14s-10 4-14 0L6 28c-4-4-4-10 0-14s10-4 14 0z', C.O)}${line('M16 20l8 8')}${c(54, 52, 2, C.BK)}${c(8, 26, 2, C.BK)}`),
  duck: g(`${p('M10 36c0-8 8-14 20-14 4-8 12-8 16-2 2 4 0 8-4 10 6 2 10 6 10 10 0 6-8 10-20 10S10 46 10 36z', C.TOR)}${p('M44 20l10 4-10 4z', C.O)}${dot(42, 22, 1.6, C.BK)}${line('M18 40c4 4 10 4 14 0')}`),
  meatball: g(`${c(32, 36, 18, C.BR)}${dot(24, 32, 2, C.DBR)}${dot(38, 42, 2, C.DBR)}${dot(36, 28, 2, C.DBR)}${dot(28, 44, 2, C.DBR)}${line('M24 12c0-4 4-4 4-8M34 12c0-4 4-4 4-8')}`),
  // ---------- 主食豆制品 ----------
  rice: g(`${p('M14 36c2-10 8-16 18-16s16 6 18 16z', C.W)}${p('M10 36h44c0 12-10 20-22 20S10 48 10 36z', C.CR)}${r(10, 36, 44, 5, C.R, 2)}`),
  noodles: g(`${line('M16 30c0-6 4-6 4-12M26 30c0-6 4-6 4-14M36 30c0-6 4-6 4-12M46 30c0-6 4-6 4-10')}${p('M10 34h44c0 12-10 20-22 20S10 46 10 34z', C.CR)}${r(10, 34, 44, 5, C.O, 2)}`),
  flour: g(`${p('M18 22h28l4 30c0 4-36 4-36 0z', '#e9dcc3')}${r(22, 14, 20, 8, '#d8c7a6', 2)}${c(32, 40, 8, C.W)}${line('M32 35v10M27 40h10')}`),
  bread: g(`${p('M8 44V30c0-8 8-12 24-12s24 4 24 12v14c0 2-2 4-4 4H12c-2 0-4-2-4-4z', C.TOR)}${line('M18 22v24M30 20v26M42 20c0 8 0 18 0 26')}`),
  'steamed-bun': g(`${p('M10 44c0-14 10-22 22-22s22 8 22 22c0 4-44 4-44 0z', C.W)}${line('M32 22l-8 10M32 22l8 10M32 22v10')}${line('M10 44h44')}`),
  tofu: g(`${p('M14 24l18-8 18 8v20l-18 8-18-8z', '#f6f1e3')}${line('M14 24l18 8 18-8M32 32v20')}`),
  'dried-tofu': g(`${r(16, 18, 32, 28, C.TOR, 3)}${line('M22 26h20M22 34h20M22 42h20')}`),
  'tofu-skin': g(`${p('M12 40l14-22 12 4-14 22z', C.Y)}${p('M28 44l14-22 12 4-14 22z', C.TOR)}${line('M18 36l10-14M34 40l10-14')}`),
  vermicelli: g(`${e(32, 36, 22, 13, C.W)}${line('M14 34c6-6 14-6 20 0s12 6 18 0M18 40c6-4 12-4 18 0')}${line('M42 8l14-4M46 14l12-2')}`),
  'sweet-potato': g(`${p('M16 48c-8-8-4-22 8-30s24-10 28-4-2 16-14 26-18 16-22 8z', '#c0576c')}${dot(28, 32, 2, '#8e3b50')}${dot(38, 30, 2, '#8e3b50')}${dot(32, 42, 2, '#8e3b50')}`),
  cola: g(`${p('M22 14h20l4 8v28c0 4-28 4-28 0V22z', C.R)}${r(22, 10, 20, 4, C.GY, 2)}${p('M22 32h24v14c0 4-28 4-28 0z', C.W)}${line('M26 18v10')}`),
  // ---------- 乳品烘焙 ----------
  milk: g(`${p('M20 22l12-10 12 10v32c0 2-24 2-24 0z', C.W)}${line('M20 22h24M32 12v10')}${r(20, 34, 24, 10, C.BL, 2)}`),
  yogurt: g(`${p('M18 24h28l-4 30c0 2-20 2-20 0z', C.W)}${r(16, 20, 32, 6, C.PK, 2)}${c(32, 40, 5, C.R)}`),
  cheese: g(`${p('M8 44l48-20v20c0 2-48 2-48 0z', C.Y)}${c(22, 42, 3, C.LY, 'stroke="none"')}${c(36, 40, 3, C.LY, 'stroke="none"')}${c(46, 36, 2, C.LY, 'stroke="none"')}`),
  butter: g(`${p('M14 30l14-10h22v14l-14 10H14z', C.Y)}${p('M28 20h22l-14 10H14z', C.LY)}${line('M20 36h14')}`),
  cream: g(`${r(30, 8, 4, 6, C.GY, 1)}${p('M26 22c-4-4 0-10 6-10s10 6 6 10z', C.W)}${p('M24 22h16l4 30c0 2-24 2-24 0z', C.BL)}${line('M28 30h8')}`),
  icecream: g(`${p('M22 30h20L32 58z', C.TOR)}${line('M25 36h14M28 42h8')}${c(26, 24, 8, C.PK)}${c(38, 24, 8, C.W)}${c(32, 16, 8, C.PK)}`),
  cake: g(`${p('M12 36h40v18H12z', C.W)}${p('M12 28h40v10H12z', C.PK)}${dot(20, 45, 2, C.PK)}${dot(32, 48, 2, C.PK)}${dot(44, 45, 2, C.PK)}${r(31, 12, 2, 8, C.BL, 1)}${dot(32, 10, 2.5, C.O)}`),
  honey: g(`${r(18, 18, 28, 8, C.Y, 2)}${p('M20 26h24v26c0 2-24 2-24 0z', C.O)}${p('M20 26h24v6c-4 4-8-2-12 2s-8-2-12 0z', '#f7b733')}${c(32, 42, 5, C.LY, 'stroke-width="1.5"')}`),
  // ---------- 基础调料 / 干货 ----------
  salt: g(`${p('M22 24l4-10h12l4 10z', C.GY)}${p('M22 24h20l2 30c0 2-24 2-24 0z', C.W)}${dot(28, 16, 1.2, C.BK)}${dot(32, 14, 1.2, C.BK)}${dot(36, 16, 1.2, C.BK)}${line('M26 34h12')}`),
  sugar: g(`${r(14, 30, 16, 16, '#f4f4f8', 2)}${r(32, 30, 16, 16, '#f4f4f8', 2)}${r(23, 16, 16, 16, '#f4f4f8', 2)}${line('M27 22h8')}`),
  'soy-sauce': g(`${r(28, 10, 8, 10, C.DBR, 1)}${p('M24 20h16l4 8v24c0 2-24 2-24 0V28z', C.DBR)}${r(24, 36, 16, 10, C.CR, 1)}${line('M28 41h8')}`),
  vinegar: g(`${r(27, 8, 10, 4, C.BK, 1)}${r(28, 12, 8, 10, '#8a4b2d', 1)}${p('M26 22h12l6 10v20c0 2-24 2-24 0V32z', '#8a4b2d')}${r(24, 38, 16, 8, C.CR, 1)}`),
  'cooking-oil': g(`${r(27, 8, 10, 4, C.G, 1)}${r(28, 12, 8, 14, C.Y, 1)}${p('M22 26h20l4 8v20c0 2-28 2-28 0V34z', C.Y)}${p('M30 38c-4 6-4 10 0 10s4-4 0-10z', C.LY)}`),
  'oyster-sauce': g(`${r(18, 16, 28, 8, C.BK, 2)}${p('M20 24h24l-2 30c0 2-20 2-20 0z', C.DBR)}${r(24, 34, 16, 10, C.CR, 1)}${dot(32, 39, 2.5, C.O)}`),
  'sesame-oil': g(`${r(28, 10, 8, 4, C.R, 1)}${r(29, 14, 6, 12, C.O, 1)}${e(32, 40, 14, 14, C.O)}${c(32, 40, 6, C.LY, 'stroke-width="1.5"')}`),
  'chili-sauce': g(`${r(16, 18, 32, 8, C.G, 2)}${p('M18 26h28l-2 28c0 2-24 2-24 0z', C.R)}${p('M24 36c4 6 10 8 16 4-2 6-10 8-16 2z', C.O)}`),
  'pepper-powder': g(`${p('M26 10h12l2 10H24z', C.DBR)}${e(32, 36, 10, 18, C.DBR)}${r(22, 52, 20, 4, C.DBR, 2)}${dot(32, 32, 2, C.LTOR)}${dot(28, 40, 2, C.LTOR)}${dot(36, 42, 2, C.LTOR)}`),
  spice: g(`${p('M32 8l6 14 15 2-11 11 3 15-13-7-13 7 3-15L11 24l15-2z', C.BR)}${c(32, 30, 5, C.TOR)}`),
  'wood-ear': g(`${p('M10 40c-4-12 8-24 20-22 4-6 14-4 16 2 10 0 12 12 6 18-4 8-14 10-22 8s-16 0-20-6z', C.DBR)}${line('M22 26c4 6 8 10 14 14M36 24c2 6 4 10 8 14')}`),
  seaweed: g(`${p('M14 54c-4-14 2-30 10-44 2 10 0 20-2 30 6-10 10-20 20-26-2 12-8 22-14 32 6-6 12-10 20-12-4 10-10 16-18 20z', C.DG)}${line('M24 22l6 20M42 20l-8 20')}`),
  'cooking-wine': g(`${r(28, 8, 8, 10, '#c9a46b', 1)}${p('M24 18h16l6 10v24c0 2-28 2-28 0V28z', '#c9a46b')}${r(24, 38, 16, 10, C.W, 1)}${line('M28 43h8')}`),
};

/** 6 张默认菜品占位图：按 slotType 的剪影 + 统一底色。 */
const DISH_ART = {
  meat: g(`${e(32, 36, 20, 14, C.R)}${p('M48 24c4 4 6 8 6 12-3 2-7 2-9 0 2-4 2-8 3-12z', C.W)}${line('M22 34c4 6 10 8 16 4')}`),
  veggie: g(`${line('M32 56V28')}${p('M32 30c-8-2-14-10-12-18 8 0 14 8 12 18z', C.DG)}${p('M32 30c8-2 14-10 12-18-8 0-14 8-12 18z', C.G)}${line('M32 30l-6-10M32 30l6-10')}`),
  soup: g(`${line('M20 22c0-4 4-4 4-8M30 22c0-4 4-4 4-8M40 22c0-4 4-4 4-8')}${p('M10 30h44c0 12-10 20-22 20S10 42 10 30z', C.CR)}${r(10, 30, 44, 5, C.O, 2)}`),
  staple: g(`${p('M14 30c2-10 8-16 18-16s16 6 18 16z', C.W)}${p('M10 30h44c0 12-10 20-22 20S10 42 10 30z', C.CR)}${r(10, 30, 44, 5, C.R, 2)}`),
  drink: g(`${p('M20 10h24l-4 44c0 2-16 2-16 0z', C.BL)}${p('M22 26h20l-1 14H23z', C.R)}${line('M30 20l8-12')}`),
  other: g(`${c(32, 32, 16, C.CR)}${line('M32 24v16M24 32h16')}`),
};

/** 4 张默认食材兜底图：按 storageZone 的储物容器剪影。 */
const ZONE_ART = {
  fridge: g(`${r(16, 8, 32, 48, C.BL, 3)}${line('M16 24h32')}${r(44, 28, 3, 12, C.BK, 1)}${r(44, 14, 3, 6, C.BK, 1)}`),
  freezer: g(`${r(16, 8, 32, 48, '#cfe6f3', 3)}${line('M16 20h32M16 36h32')}${line('M32 28l0 0')}${p('M26 44l6-6 6 6-6 6z', C.BL)}${r(44, 24, 3, 8, C.BK, 1)}${r(44, 40, 3, 8, C.BK, 1)}`),
  pantry: g(`${p('M10 24l22-12 22 12v6H10z', C.TOR)}${line('M14 30v22M50 30v22M10 52h44M32 30v22')}${r(18, 38, 10, 14, C.CR, 1)}`),
  seasoning: g(`${p('M20 22h24v32c0 2-24 2-24 0z', C.DBR)}${r(18, 14, 28, 8, C.BK, 2)}${r(24, 32, 16, 10, C.CR, 1)}${dot(32, 37, 2.5, C.O)}`),
};

const wrap = (body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${body}</svg>\n`;

function iconKeysFromShared() {
  const src = fs.readFileSync(SHARED, 'utf8');
  const keys = [...src.matchAll(/^\s*preset\('([a-z0-9-]+)'/gm)].map((m) => m[1]);
  const expected = Number((src.match(/INGREDIENT_ICON_COUNT = (\d+)/) ?? [])[1]);
  if (expected !== keys.length) throw new Error(`shared/ingredient-icons.ts 声明 ${expected} 个图标，实际 ${keys.length} 个`);
  if (new Set(keys).size !== keys.length) throw new Error('shared/ingredient-icons.ts 里 iconKey 有重名');
  return keys;
}

function checkSvg(file) {
  const s = fs.readFileSync(file, 'utf8');
  if (!/^<svg [^>]*viewBox="0 0 64 64">/.test(s) || !s.trimEnd().endsWith('</svg>')) throw new Error(`${path.relative(ROOT, file)} 不是有效 SVG`);
  const opens = (s.match(/<g[\s>]/g) ?? []).length + (s.match(/<(circle|ellipse|rect|path)[\s>]/g) ?? []).length;
  const closes = (s.match(/\/>/g) ?? []).length + (s.match(/<\/g>/g) ?? []).length + 1;
  if (opens + 1 !== closes) throw new Error(`${path.relative(ROOT, file)} 标签不配对`);
}

function listSvgs(dir) {
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.svg')).sort() : [];
}

const args = new Set(process.argv.slice(2));
const keys = iconKeysFromShared();
const missingArt = keys.filter((k) => !ART[k]);
const extraArt = Object.keys(ART).filter((k) => !keys.includes(k));
if (missingArt.length || extraArt.length) {
  throw new Error(`画面与清单不一致：缺 ${missingArt.join(',') || '无'}；多 ${extraArt.join(',') || '无'}`);
}
const targets = [
  [ING_DIR, keys.map((k) => [`${k}.svg`, ART[k]])],
  [DISH_DIR, Object.entries(DISH_ART).map(([k, v]) => [`default-${k}.svg`, v])],
  [ZONE_DIR, Object.entries(ZONE_ART).map(([k, v]) => [`default-${k}.svg`, v])],
];

let bad = 0;
for (const [dir, files] of targets) {
  const want = files.map(([n]) => n).sort();
  const have = listSvgs(dir);
  if (!args.has('--check')) {
    fs.mkdirSync(dir, { recursive: true });
    for (const [name, art] of files) fs.writeFileSync(path.join(dir, name), wrap(art));
  }
  for (const name of have) {
    const f = path.join(dir, name);
    try { checkSvg(f); } catch (err) { console.error(`[gen-icons] ${err.message}`); bad++; }
  }
  if (!args.has('--check')) continue;
  const lack = want.filter((n) => !have.includes(n));
  const extra = have.filter((n) => !want.includes(n));
  const stale = want.filter((n) => have.includes(n) && fs.readFileSync(path.join(dir, n), 'utf8') !== wrap(files.find(([x]) => x === n)[1]));
  for (const n of lack) { console.error(`[gen-icons] 缺 ${path.relative(ROOT, path.join(dir, n))}`); bad++; }
  for (const n of extra) { console.error(`[gen-icons] 多余 ${path.relative(ROOT, path.join(dir, n))}（不在清单里）`); bad++; }
  for (const n of stale) { console.error(`[gen-icons] ${path.relative(ROOT, path.join(dir, n))} 与生成结果不一致，先跑 node scripts/gen-ingredient-icons.mjs`); bad++; }
}
if (bad) { console.error(`[gen-icons] ${bad} 处图标资产问题`); process.exit(1); }
console.log(`[gen-icons] ${args.has('--check') ? '校验通过' : '已生成'}：${keys.length} 个食材图标 + ${Object.keys(DISH_ART).length} 张菜品占位图 + ${Object.keys(ZONE_ART).length} 张分区兜底图`);
