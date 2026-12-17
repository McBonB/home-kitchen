import type { Kitchen, PrismaClient } from '@prisma/client';
import { CATALOG_KITCHEN_NAME, importCatalogInTx, loadCatalog } from './catalog';

async function findDefault(prisma: PrismaClient): Promise<Kitchen | null> {
  return prisma.kitchen.findFirst({ where: { isDefault: true } });
}

/**
 * 确保默认厨房存在；首次创建时导入 Git 托管的种子菜单。
 *
 * 并发保护：建厨房 + 导入目录在同一事务里（事务内先读再写）。SQLite 下两个事务同时「读到没有 → 写入」时，
 * 后写者必然撞写锁失败；失败后回读（另一个并发者已建好）即可 —— 多请求、多进程（主服务 + CLI）都只会有一个默认厨房。
 */
export async function ensureDefaultKitchen(prisma: PrismaClient, createIfMissing = true): Promise<Kitchen> {
  const existing = await findDefault(prisma);
  if (existing) return existing;
  if (!createIfMissing) throw new Error('运行库里没有默认厨房（Kitchen.isDefault = true）');
  try {
    return await prisma.$transaction(async (tx) => {
      const again = await tx.kitchen.findFirst({ where: { isDefault: true } });
      if (again) return again;
      const kitchen = await tx.kitchen.create({ data: { name: CATALOG_KITCHEN_NAME, isDefault: true } });
      await importCatalogInTx(tx, kitchen.id, loadCatalog());
      return kitchen;
    });
  } catch (e) {
    // 撞上并发创建：等对方事务落下后回读
    for (let i = 0; i < 20; i++) {
      const again = await findDefault(prisma);
      if (again) return again;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw e;
  }
}
