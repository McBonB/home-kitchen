import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { createPrisma, migrateDeploy, normalizeSqliteHeader } from './prisma';
import { ensureDefaultKitchen } from './default-kitchen';
import {
  CATALOG_EPOCH, CATALOG_KITCHEN_ID, PRIVATE_TABLES, catalogPaths,
  importCatalog, loadCatalog, privateTableCounts, readCatalog, type Catalog,
} from './catalog';

export { ensureDefaultKitchen };

/**
 * 读 data/catalog.db：先整份拷到临时目录再打开，绝不直接连 Git 托管的 catalog.db。
 * —— Prisma 连上库会带 PRAGMA / 连接级写入，直接开会在 data/ 下留下 -wal/-shm 并改掉日志模式。
 */
async function readSource(source: 'json' | 'db'): Promise<Catalog> {
  const paths = catalogPaths();
  if (source === 'db') {
    if (!fs.existsSync(paths.db)) throw new Error(`找不到 ${paths.db}`);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-catalog-src-'));
    const copy = path.join(tmpDir, 'catalog.db');
    try {
      fs.copyFileSync(paths.db, copy);
      // 源库若残留 -wal（不该有，但拷过去才能读到未检查点的内容）
      for (const s of ['-wal', '-shm']) if (fs.existsSync(paths.db + s)) fs.copyFileSync(paths.db + s, copy + s);
      const cat = await createPrisma({ url: `file:${copy}`, migrate: false, pragmas: false });
      try { return await readCatalog(cat, CATALOG_KITCHEN_ID); } finally { await cat.$disconnect(); }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
  return loadCatalog(paths.json);
}

/** 幂等导入目录到指定厨房（source = json | db）。 */
export async function importCatalogTo(prisma: PrismaClient, kitchenId: string, source: 'json' | 'db' = 'json') {
  return importCatalog(prisma, kitchenId, await readSource(source));
}

/**
 * 从运行库读出干净菜单与食材库 → 写 data/catalog.json + data/catalog.db。
 * catalog.db 是全新空库（只跑迁移建 22 张空表）再只写目录表，私人表天然 0 行；导出后二次校验并确保无 -wal/-shm。
 */
export async function exportCatalog(prisma: PrismaClient, kitchenId?: string): Promise<Catalog> {
  let catalog: Catalog;
  {
    const kid = kitchenId ?? (await ensureDefaultKitchen(prisma, false)).id;
    catalog = await readCatalog(prisma, kid);
  }
  if (catalog.categories.length === 0 && catalog.dishes.length === 0) {
    throw new Error('运行库里该厨房没有任何分类/菜品，拒绝用空目录覆盖 data/catalog.*');
  }
  const paths = catalogPaths();
  fs.mkdirSync(paths.dir, { recursive: true });
  // 除 exportedAt 外与现有 data/catalog.json 完全一致：保留旧 exportedAt，且不重写 catalog.db —— 内容没变时 git status 零脏改动
  const prev = fs.existsSync(paths.json) ? safeLoadCatalog(paths.json) : null;
  if (prev && sameCatalogContent(prev, catalog)) {
    catalog.exportedAt = prev.exportedAt;
    // catalog.db 也要真是这份内容（防 json 没变而 db 被手工改过/落后），两边都一致才跳过重写
    if (fs.existsSync(paths.db) && sameCatalogContent(await readSource('db'), catalog)) {
      console.log(`[db:export-catalog] 目录内容未变化（exportedAt 保持 ${prev.exportedAt}），不重写 data/catalog.*`);
      return catalog;
    }
  }
  fs.writeFileSync(paths.json, JSON.stringify(catalog, null, 2) + '\n');

  // 全新空库：只在这里跑迁移建 22 张空表，再只写目录表；不开 WAL（产物保持 DELETE 日志模式、字节稳定）
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(paths.db + suffix, { force: true });
  migrateDeploy(paths.dbUrl);
  const cat = await createPrisma({ url: paths.dbUrl, migrate: false, pragmas: false });
  await cat.$queryRawUnsafe('PRAGMA busy_timeout = 5000');
  try {
    await cat.kitchen.create({ data: { id: CATALOG_KITCHEN_ID, name: catalog.kitchen.name, isDefault: true } });
    await cat.$executeRawUnsafe('UPDATE "Kitchen" SET createdAt = ? WHERE id = ?', CATALOG_EPOCH.toISOString(), CATALOG_KITCHEN_ID);
    const r = await importCatalog(cat, CATALOG_KITCHEN_ID, catalog);
    const counts = await privateTableCounts(cat);
    const dirty = PRIVATE_TABLES.filter((t) => (counts[t] ?? 0) > 0);
    if (dirty.length) throw new Error(`导出库含私人表数据：${dirty.join(', ')}`);
    // 清掉迁移元数据（随机 id + 时间戳会让每次导出字节不同），VACUUM 后产物稳定
    await cat.$executeRawUnsafe('DELETE FROM "_prisma_migrations"');
    await cat.$queryRawUnsafe('PRAGMA wal_checkpoint(TRUNCATE)');
    await cat.$queryRawUnsafe('PRAGMA journal_mode = DELETE');
    await cat.$queryRawUnsafe('VACUUM');
    console.log(`[db:export-catalog] 厨房=${catalog.kitchen.name} 分类=${catalog.categories.length} 原材料=${catalog.ingredients.length} 菜品=${catalog.dishes.length}（目录表写入 ${r.created} 行，${Object.keys(counts).length} 张表，私人表全 0）`);
  } finally {
    await cat.$disconnect();
  }
  const left = ['-wal', '-shm'].filter((s) => fs.existsSync(paths.db + s));
  if (left.length) throw new Error(`catalog.db 残留 ${left.join('/')}`);
  // 连接已全部断开：归一文件头，保证 Git 托管的 catalog.db 跨机器/跨进程字节稳定
  normalizeSqliteHeader(paths.db);
  return catalog;
}

function safeLoadCatalog(file: string): Catalog | null {
  try { return loadCatalog(file); } catch { return null; }
}

/** 两份目录除 exportedAt 外是否完全一致（键顺序按 readCatalog 输出，比较前统一序列化）。 */
export function sameCatalogContent(a: Catalog, b: Catalog): boolean {
  const strip = (c: Catalog) => JSON.stringify({ ...c, exportedAt: '' });
  return strip(a) === strip(b);
}

/** CLI：import [--kitchen=<id>] [--source=json|db] | export [--kitchen=<id>] */
export async function catalogSyncCli(): Promise<void> {
  const arg = (name: string, fallback: string) => {
    const hit = process.argv.slice(3).find((a) => a.startsWith(`--${name}=`));
    return hit ? hit.slice(name.length + 3) : fallback;
  };
  const cmd = process.argv[2];
  // CLI 连的是运行库：主服务可能正开着连接，这里只补缺失的迁移（已建好的库不跑 DDL），也不强刷 journal_mode
  const prisma = await createPrisma();
  try {
    if (cmd === 'import') {
      const kitchenId = arg('kitchen', '') || (await ensureDefaultKitchen(prisma)).id;
      const source = arg('source', fs.existsSync(catalogPaths().json) ? 'json' : 'db') as 'json' | 'db';
      const r = await importCatalogTo(prisma, kitchenId, source);
      console.log(`[db:import-catalog] 来源=${source} 厨房=${kitchenId} 新增=${r.created} 更新=${r.updated}`);
    } else if (cmd === 'export') {
      await exportCatalog(prisma, arg('kitchen', '') || undefined);
    } else {
      console.error('用法：catalog-sync.ts import|export [--kitchen=<id>] [--source=json|db]');
      process.exitCode = 64;
      return;
    }
  } finally {
    await prisma.$disconnect();
  }
}
