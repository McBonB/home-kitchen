import fs from 'node:fs';
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { createPrisma, migrateDeploy } from './prisma';
import {
  CATALOG_EPOCH, CATALOG_KITCHEN_ID, CATALOG_KITCHEN_NAME, PRIVATE_TABLES, catalogPaths,
  importCatalog, loadCatalog, privateTableCounts, readCatalog, type Catalog,
} from './catalog';

export async function ensureDefaultKitchen(prisma: PrismaClient, createIfMissing: boolean) {
  const k = await prisma.kitchen.findFirst({ where: { isDefault: true } });
  if (k) return k;
  if (!createIfMissing) throw new Error('运行库里没有默认厨房（Kitchen.isDefault = true）');
  return prisma.kitchen.create({ data: { name: CATALOG_KITCHEN_NAME, isDefault: true, createdAt: CATALOG_EPOCH } as never });
}

async function readSource(source: 'json' | 'db'): Promise<Catalog> {
  const paths = catalogPaths();
  if (source === 'db') {
    if (!fs.existsSync(paths.db)) throw new Error(`找不到 ${paths.db}`);
    const cat = await createPrisma({ url: paths.dbUrl, migrate: false });
    try { return await readCatalog(cat, CATALOG_KITCHEN_ID); } finally { await cat.$disconnect(); }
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
  fs.writeFileSync(paths.json, JSON.stringify(catalog, null, 2) + '\n');

  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(paths.db + suffix, { force: true });
  migrateDeploy(paths.dbUrl);
  const cat = await createPrisma({ url: paths.dbUrl, migrate: false });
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
  return catalog;
}

/** CLI：import [--kitchen=<id>] [--source=json|db] | export [--kitchen=<id>] */
export async function catalogSyncCli(): Promise<void> {
  const arg = (name: string, fallback: string) => {
    const hit = process.argv.slice(3).find((a) => a.startsWith(`--${name}=`));
    return hit ? hit.slice(name.length + 3) : fallback;
  };
  const cmd = process.argv[2];
  const prisma = await createPrisma();
  try {
    if (cmd === 'import') {
      const kitchenId = arg('kitchen', '') || (await ensureDefaultKitchen(prisma, true)).id;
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
