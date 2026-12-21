import { Prisma, type PrismaClient } from '@prisma/client';

import { AppError } from '../../lib/errors';
import { shanghaiShelfLifeExpiresAt } from '../../lib/time';
import { getActiveInventoryMap } from '../inventory/service';
import type { addManualItemSchema, CheckoutInput } from './schema';

type Tx = Prisma.TransactionClient;

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}

const INGREDIENT_SELECT = {
  id: true, name: true, unit: true, iconKey: true, imageUrl: true, storageZone: true, trackingMode: true, defaultShelfLifeDays: true, stockStatus: true,
} as const;
type IngredientRow = Prisma.IngredientGetPayload<{ select: typeof INGREDIENT_SELECT }>;

/** 本厨房所有「待做且未扣库」订单的配料总需求（ingredientId → 总量），不区分模式，由调用方筛。 */
export async function pendingDemand(prisma: PrismaClient | Tx, kitchenId: string): Promise<Map<string, number>> {
  const orders = await prisma.order.findMany({
    where: { kitchenId, status: { in: ['PENDING', 'PREPARING'] }, inventoryDeducted: false },
    select: { items: { select: { quantity: true, dish: { select: { ingredients: { select: { ingredientId: true, quantity: true } } } } } } },
  });
  const demand = new Map<string, number>();
  for (const o of orders) for (const it of o.items) for (const di of it.dish.ingredients) demand.set(di.ingredientId, round((demand.get(di.ingredientId) ?? 0) + di.quantity * it.quantity));
  return demand;
}

export interface DeficitItem {
  ingredientId: string; name: string; unit: string; iconKey: string | null; imageUrl: string | null;
  storageZone: string; defaultShelfLifeDays: number;
  totalNeeded: number; availableQty: number; netMissingQty: number;
}
export interface SeasoningItem { ingredientId: string; name: string; unit: string; iconKey: string | null; imageUrl: string | null; stockStatus: string }
export interface ManualItem { id: string; customName: string | null; unit: string; neededQty: number; name: string; iconKey: string | null; imageUrl: string | null; ingredientId: string | null }

export interface ShoppingList {
  deficitItems: DeficitItem[];
  seasoningItems: SeasoningItem[];
  manualItems: ManualItem[];
  summary: { deficitCount: number; seasoningCount: number; manualCount: number; totalNeededKinds: number };
}

/** 净缺口买菜清单：待做未扣库订单总需求 − 有效可用余量（过期批次绝不抵扣）+ LOW/OUT 常备调料 + 手加杂项。 */
export async function getShoppingList(prisma: PrismaClient, kitchenId: string, now: Date = new Date()): Promise<ShoppingList> {
  const [demand, inventory, ingredients, manual] = await Promise.all([
    pendingDemand(prisma, kitchenId),
    getActiveInventoryMap(prisma, kitchenId, now),
    prisma.ingredient.findMany({ where: { kitchenId }, select: INGREDIENT_SELECT }),
    prisma.shoppingItem.findMany({ where: { kitchenId, status: 'PENDING', source: 'MANUAL' }, include: { ingredient: { select: { name: true, iconKey: true, imageUrl: true } } }, orderBy: { createdAt: 'asc' } }),
  ]);
  const byId = new Map(ingredients.map((i) => [i.id, i]));
  const deficitItems: DeficitItem[] = [];
  for (const [ingredientId, totalNeeded] of demand) {
    const ing = byId.get(ingredientId);
    // 只对 BATCH 食材算净缺口；常备调料走 stockStatus
    if (!ing || ing.trackingMode !== 'BATCH') continue;
    const availableQty = round(inventory.get(ingredientId)?.totalQty ?? 0);
    const netMissingQty = round(Math.max(0, totalNeeded - availableQty));
    if (netMissingQty <= 0) continue;
    deficitItems.push({
      ingredientId, name: ing.name, unit: ing.unit, iconKey: ing.iconKey, imageUrl: ing.imageUrl, storageZone: ing.storageZone, defaultShelfLifeDays: ing.defaultShelfLifeDays,
      totalNeeded, availableQty, netMissingQty,
    });
  }
  deficitItems.sort((a, b) => b.netMissingQty - a.netMissingQty || a.name.localeCompare(b.name));
  const seasoningItems = ingredients
    .filter((i) => i.trackingMode === 'STATUS' && (i.stockStatus === 'LOW' || i.stockStatus === 'OUT'))
    .map((i) => ({ ingredientId: i.id, name: i.name, unit: i.unit, iconKey: i.iconKey, imageUrl: i.imageUrl, stockStatus: i.stockStatus }))
    .sort((a, b) => (a.stockStatus === b.stockStatus ? a.name.localeCompare(b.name) : a.stockStatus === 'OUT' ? -1 : 1));
  const manualItems = manual.map((m) => ({
    id: m.id, customName: m.customName, unit: m.unit, neededQty: m.neededQty, ingredientId: m.ingredientId,
    name: m.customName ?? m.ingredient?.name ?? '杂项', iconKey: m.ingredient?.iconKey ?? null, imageUrl: m.ingredient?.imageUrl ?? null,
  }));
  return {
    deficitItems, seasoningItems, manualItems,
    summary: { deficitCount: deficitItems.length, seasoningCount: seasoningItems.length, manualCount: manualItems.length, totalNeededKinds: demand.size },
  };
}

/** 大厨手加临时杂项（可挂到本厨房某个食材上；跨厨房 404）。 */
export async function addManualItem(prisma: PrismaClient, kitchenId: string, input: ReturnType<typeof addManualItemSchema.parse>) {
  if (input.ingredientId) {
    const ing = await prisma.ingredient.findFirst({ where: { id: input.ingredientId, kitchenId }, select: { id: true, unit: true } });
    if (!ing) throw AppError.notFound('食材不存在');
  }
  const item = await prisma.shoppingItem.create({
    data: { kitchenId, source: 'MANUAL', status: 'PENDING', customName: input.customName, unit: input.unit ?? '份', neededQty: input.neededQty, ingredientId: input.ingredientId ?? null },
  });
  return { item };
}

/** 删除手加杂项（只删本厨房 MANUAL 来源的）。 */
export async function deleteManualItem(prisma: PrismaClient, kitchenId: string, id: string) {
  const { count } = await prisma.shoppingItem.deleteMany({ where: { id, kitchenId, source: 'MANUAL' } });
  if (count !== 1) throw AppError.notFound('清单项不存在');
  return { id };
}

/**
 * 采购完成一键入库（单事务）：
 * - batchItems：按实买量建 ACTIVE 批次 + PURCHASE_IN 日志（买多按实入库）；
 * - seasoningIngredientIds：常备调料复位 SUFFICIENT；
 * - manualItemIds：手加杂项置 BOUGHT。
 * 全部 id 必须归属本厨房（否则 404）；模式放错（STATUS 调料放进 batchItems / BATCH 食材放进 seasoning）→ 400。
 */
export async function checkout(prisma: PrismaClient, kitchenId: string, operatorId: string, input: CheckoutInput, now: Date = new Date()) {
  const batchItems = input.batchItems ?? [];
  const seasoningIds = [...new Set(input.seasoningIngredientIds ?? [])];
  const manualIds = [...new Set(input.manualItemIds ?? [])];
  if (batchItems.length + seasoningIds.length + manualIds.length === 0) throw AppError.validation('至少勾选 1 项再入库');

  const batchIds = [...new Set(batchItems.map((b) => b.ingredientId))];
  const ings = await prisma.ingredient.findMany({ where: { kitchenId, id: { in: [...batchIds, ...seasoningIds] } }, select: { id: true, trackingMode: true } });
  const have = new Map(ings.map((i) => [i.id, i.trackingMode]));
  const assertOwn = (id: string) => { if (!have.has(id)) throw AppError.notFound('食材不存在'); };
  for (const id of batchIds) {
    assertOwn(id);
    if (have.get(id) !== 'BATCH') throw AppError.validation(`食材 ${id} 按常备状态管理，请放到调料项`, { ingredientId: id });
  }
  for (const id of seasoningIds) {
    assertOwn(id);
    if (have.get(id) !== 'STATUS') throw AppError.validation(`食材 ${id} 按批次管理，请填实买数量入库`, { ingredientId: id });
  }
  const manuals = manualIds.length ? await prisma.shoppingItem.findMany({ where: { id: { in: manualIds }, kitchenId, source: 'MANUAL' }, select: { id: true } }) : [];
  if (manuals.length !== manualIds.length) throw AppError.notFound('清单项不存在');

  const result = await prisma.$transaction(async (tx: Tx) => {
    const batches: Array<{ id: string; ingredientId: string; remainingQty: number; expiresAt: Date }> = [];
    for (const b of batchItems) {
      const ing = await tx.ingredient.findFirstOrThrow({ where: { id: b.ingredientId, kitchenId }, select: { defaultShelfLifeDays: true } });
      const days = b.shelfLifeDays ?? ing.defaultShelfLifeDays;
      const created = await tx.inventoryBatch.create({
        data: { kitchenId, ingredientId: b.ingredientId, initialQty: b.actualBoughtQty, remainingQty: b.actualBoughtQty, purchasedAt: now, expiresAt: shanghaiShelfLifeExpiresAt(now, days), status: 'ACTIVE' },
      });
      await tx.inventoryLog.create({ data: { kitchenId, ingredientId: b.ingredientId, batchId: created.id, deltaQty: b.actualBoughtQty, reason: 'PURCHASE_IN', operatorId, note: b.note ?? null } });
      batches.push({ id: created.id, ingredientId: b.ingredientId, remainingQty: b.actualBoughtQty, expiresAt: created.expiresAt });
    }
    if (seasoningIds.length) await tx.ingredient.updateMany({ where: { kitchenId, id: { in: seasoningIds }, trackingMode: 'STATUS' }, data: { stockStatus: 'SUFFICIENT' } });
    if (manualIds.length) await tx.shoppingItem.updateMany({ where: { kitchenId, id: { in: manualIds }, source: 'MANUAL' }, data: { status: 'BOUGHT', boughtAt: now } });
    return { batches, seasoningUpdated: seasoningIds.length, manualBought: manualIds.length };
  });
  return { ...result, list: await getShoppingList(prisma, kitchenId, now) };
}
