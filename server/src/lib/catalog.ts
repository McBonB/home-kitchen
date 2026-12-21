import fs from 'node:fs';
import path from 'node:path';
import { Prisma, PrismaClient } from '@prisma/client';
import { dataDir } from './prisma';

/** Git 托管的干净菜单与食材库（只含分类 / 原材料 / 菜品 / 配料 / 步骤，绝不含私人数据）。 */
export const CATALOG_KITCHEN_ID = 'kitchen-catalog';
export const CATALOG_KITCHEN_NAME = '私家小馆';
/** catalog.db 里的时间戳固定，保证导出产物字节稳定（避免 Git 噪音）。 */
export const CATALOG_EPOCH = new Date('2026-12-17T00:00:00.000Z');

export function catalogPaths() {
  const dir = dataDir();
  const dbPath = path.join(dir, 'catalog.db');
  return { dir, json: path.join(dir, 'catalog.json'), db: dbPath, dbUrl: `file:${dbPath}` };
}
export const CATALOG_JSON_PATH = catalogPaths().json;
export const CATALOG_DB_PATH = catalogPaths().db;
export const CATALOG_DB_URL = catalogPaths().dbUrl;
/** catalog.db 在 data/ 下，相对 server/prisma/ 即 ../data/catalog.db */

export interface CatalogCategory { id: string; name: string; slotType: string; sortOrder: number }
export interface CatalogIngredient {
  id: string; name: string; unit: string; iconKey: string | null; imageUrl: string | null;
  storageZone: string; trackingMode: string; defaultShelfLifeDays: number; expiryWarnDays: number; stockStatus: string;
}
export interface CatalogDishIngredient { ingredientId: string; quantity: number; isOptional: boolean }
export interface CatalogStep { stepOrder: number; instruction: string; imageUrl: string | null }
export interface CatalogDish {
  id: string; categoryId: string; name: string; coverUrl: string | null; cookMinutes: number;
  defaultPaymentType: string; defaultPrice: number; tasteOptions: string[]; isActive: boolean;
  ingredients: CatalogDishIngredient[]; steps: CatalogStep[];
}
export interface Catalog {
  version: 1;
  exportedAt: string;
  kitchen: { name: string };
  categories: CatalogCategory[];
  ingredients: CatalogIngredient[];
  dishes: CatalogDish[];
}

/** 导出/导入只碰这些表；其余表（User / Order / CustomerBill / NotificationLog …）必须为 0 行。 */
export const CATALOG_TABLES = ['Category', 'Ingredient', 'Dish', 'DishIngredient', 'RecipeStep'] as const;
export const PRIVATE_TABLES = [
  'User', 'KitchenMember', 'Order', 'OrderItem', 'CustomerBill', 'BillConversion', 'CoinTransaction',
  'DailyCoinClaim', 'Review', 'RewardItem', 'RewardRedemption', 'NotificationLog', 'InventoryBatch',
  'InventoryLog', 'ShoppingItem', 'DishWish', 'Restaurant', 'RestaurantDish', 'DiningOutRecord',
] as const;

export function loadCatalog(file: string = catalogPaths().json): Catalog {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as Catalog;
}

/** 逻辑 id → 厨房内物理 id（同一份托管菜单可被多个厨房各自导入而主键不冲突）。 */
export function physicalId(kitchenId: string, logicalId: string): string {
  return `${kitchenId}:${logicalId}`;
}
export function logicalId(kitchenId: string, physical: string): string {
  const p = `${kitchenId}:`;
  return physical.startsWith(p) ? physical.slice(p.length) : physical;
}

/** Prisma 不让在 create/update 里写 createdAt，这里用原生 SQL 固定成 CATALOG_EPOCH，保证导出产物字节稳定。 */
async function fixCreatedAt(tx: Prisma.TransactionClient, table: string, id: string): Promise<void> {
  await tx.$executeRawUnsafe(`UPDATE "${table}" SET createdAt = ? WHERE id = ?`, CATALOG_EPOCH.toISOString(), id);
}

const parseJson = <T>(s: string | null | undefined, fallback: T): T => {
  if (!s) return fallback;
  try { return JSON.parse(s) as T; } catch { return fallback; }
};

/** 从某个厨房读出干净目录（JSON 结构，逻辑 id）。 */
export async function readCatalog(prisma: PrismaClient, kitchenId: string): Promise<Catalog> {
  const [kitchen, categories, ingredients, dishes, links, steps] = await Promise.all([
    prisma.kitchen.findUnique({ where: { id: kitchenId }, select: { name: true } }),
    prisma.category.findMany({ where: { kitchenId }, orderBy: { sortOrder: 'asc' } }),
    prisma.ingredient.findMany({ where: { kitchenId }, orderBy: { name: 'asc' } }),
    prisma.dish.findMany({ where: { kitchenId }, orderBy: { name: 'asc' } }),
    prisma.dishIngredient.findMany({ where: { dish: { kitchenId } } }),
    prisma.recipeStep.findMany({ where: { dish: { kitchenId } }, orderBy: [{ dishId: 'asc' }, { stepOrder: 'asc' }] }),
  ]);
  if (!kitchen) throw new Error(`厨房不存在：${kitchenId}`);
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    kitchen: { name: kitchen.name },
    categories: categories.map((c) => ({ id: logicalId(kitchenId, c.id), name: c.name, slotType: c.slotType, sortOrder: c.sortOrder })),
    ingredients: ingredients.map((i) => ({
      id: logicalId(kitchenId, i.id), name: i.name, unit: i.unit, iconKey: i.iconKey, imageUrl: i.imageUrl,
      storageZone: i.storageZone, trackingMode: i.trackingMode, defaultShelfLifeDays: i.defaultShelfLifeDays,
      expiryWarnDays: i.expiryWarnDays, stockStatus: i.stockStatus,
    })),
    dishes: dishes.map((d) => ({
      id: logicalId(kitchenId, d.id), categoryId: logicalId(kitchenId, d.categoryId), name: d.name, coverUrl: d.coverUrl,
      cookMinutes: d.cookMinutes, defaultPaymentType: d.defaultPaymentType, defaultPrice: d.defaultPrice,
      tasteOptions: parseJson<string[]>(d.tasteOptions, []), isActive: d.isActive,
      ingredients: links.filter((l) => l.dishId === d.id).map((l) => ({
        ingredientId: logicalId(kitchenId, l.ingredientId), quantity: l.quantity, isOptional: l.isOptional,
      })),
      steps: steps.filter((s) => s.dishId === d.id).map((s) => ({ stepOrder: s.stepOrder, instruction: s.instruction, imageUrl: s.imageUrl })),
    })),
  };
}

/**
 * 幂等导入目录到指定厨房：按逻辑 id upsert，重复执行不产生重复行；外键/唯一键都在一个事务里落下。
 * 返回 { created, updated } 的条数。
 */
export async function importCatalog(prisma: PrismaClient, kitchenId: string, catalog: Catalog) {
  return prisma.$transaction((tx) => importCatalogInTx(tx, kitchenId, catalog));
}

/** 同 importCatalog，但在调用方给的事务里执行（例：建默认厨房 + 导入种子菜单同事务落下）。 */
export async function importCatalogInTx(tx: Prisma.TransactionClient, kitchenId: string, catalog: Catalog) {
  const ingId = new Map(catalog.ingredients.map((i) => [i.id, physicalId(kitchenId, i.id)]));
  let created = 0;
  let updated = 0;
  {
    for (const c of catalog.categories) {
      const id = physicalId(kitchenId, c.id);
      const exists = await tx.category.findUnique({ where: { id } });
      if (exists && exists.kitchenId !== kitchenId) throw new Error(`分类 id 冲突：${c.id}`);
      const data = { kitchenId, name: c.name, slotType: c.slotType, sortOrder: c.sortOrder };
      if (exists) { updated++; await tx.category.update({ where: { id }, data }); }
      else { created++; await tx.category.create({ data: { id, ...data } }); }
    }
    for (const i of catalog.ingredients) {
      const id = ingId.get(i.id)!;
      const exists = await tx.ingredient.findUnique({ where: { id } });
      if (exists && exists.kitchenId !== kitchenId) throw new Error(`原材料 id 冲突：${i.id}`);
      const data = {
        kitchenId, name: i.name, unit: i.unit, iconKey: i.iconKey, imageUrl: i.imageUrl, storageZone: i.storageZone,
        trackingMode: i.trackingMode, defaultShelfLifeDays: i.defaultShelfLifeDays, expiryWarnDays: i.expiryWarnDays,
        stockStatus: i.stockStatus,
      };
      if (exists) { updated++; await tx.ingredient.update({ where: { id }, data }); }
      else { created++; await tx.ingredient.create({ data: { id, ...data } }); }
    }
    for (const d of catalog.dishes) {
      const id = physicalId(kitchenId, d.id);
      const categoryId = physicalId(kitchenId, d.categoryId);
      const exists = await tx.dish.findUnique({ where: { id } });
      if (exists && exists.kitchenId !== kitchenId) throw new Error(`菜品 id 冲突：${d.id}`);
      const data = {
        kitchenId, categoryId, name: d.name, coverUrl: d.coverUrl, cookMinutes: d.cookMinutes,
        defaultPaymentType: d.defaultPaymentType, defaultPrice: d.defaultPrice, tasteOptions: JSON.stringify(d.tasteOptions),
        isActive: d.isActive,
      };
      if (exists) { updated++; await tx.dish.update({ where: { id }, data }); }
      else { created++; await tx.dish.create({ data: { id, ...data } }); await fixCreatedAt(tx, 'Dish', id); }
      // 配料与步骤：先清后写，保证与目录一致（幂等）
      await tx.dishIngredient.deleteMany({ where: { dishId: id } });
      for (const l of d.ingredients) {
        const ingredientId = ingId.get(l.ingredientId);
        if (!ingredientId) throw new Error(`菜品 ${d.name} 引用了目录里没有的原材料：${l.ingredientId}`);
        await tx.dishIngredient.create({ data: { id: `${id}:ing:${l.ingredientId}`, dishId: id, ingredientId, quantity: l.quantity, isOptional: l.isOptional } });
      }
      await tx.recipeStep.deleteMany({ where: { dishId: id } });
      for (const s of d.steps) {
        await tx.recipeStep.create({ data: { id: `${id}:step:${s.stepOrder}`, dishId: id, stepOrder: s.stepOrder, instruction: s.instruction, imageUrl: s.imageUrl } });
      }
    }
  }
  return { created, updated };
}

/** 私人表行数（导出前/后校验用，必须全为 0）。 */
export async function privateTableCounts(prisma: PrismaClient): Promise<Record<string, number>> {
  const rows = (await prisma.$queryRawUnsafe(
    `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '_prisma%' AND name NOT LIKE 'sqlite%' ORDER BY name`,
  )) as Array<{ name: string }>;
  const out: Record<string, number> = {};
  for (const { name } of rows) {
    const c = (await prisma.$queryRawUnsafe(`SELECT COUNT(*) AS n FROM "${name}"`)) as Array<{ n: number }>;
    out[name] = Number(c[0]?.n ?? 0);
  }
  return out;
}
