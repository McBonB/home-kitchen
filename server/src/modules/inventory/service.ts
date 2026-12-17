import type { PrismaClient } from '@prisma/client';
import { AVAILABLE_BATCH_WHERE } from '../../../../shared/constants';

/** 可用批次的统一过滤条件（保质期双保险之一：读时实时过滤，哪怕定时销毁还没跑，过期 1 毫秒也不算可用）。 */
export function availableBatchWhere(kitchenId: string, now: Date, ingredientId?: string) {
  return {
    kitchenId,
    ...(ingredientId ? { ingredientId } : {}),
    status: AVAILABLE_BATCH_WHERE.status,
    remainingQty: { gt: AVAILABLE_BATCH_WHERE.remainingQtyGt },
    expiresAt: { gt: now },
  } as const;
}

export interface ActiveBatchView {
  id: string;
  ingredientId: string;
  initialQty: number;
  remainingQty: number;
  purchasedAt: Date;
  expiresAt: Date;
}

export interface ActiveInventoryEntry {
  ingredientId: string;
  /** 可用总量 = 有效批次 remainingQty 之和 */
  totalQty: number;
  /** 最早过期时间（FIFO 扣库的起点） */
  earliestExpiresAt: Date;
  /** 有效批次明细，按 expiresAt ASC（FIFO 顺序） */
  batches: ActiveBatchView[];
  /** 是否临期（最早批次 expiresAt <= now + expiryWarnDays 天） */
  isExpiring: boolean;
}

export type ActiveInventoryMap = Map<string, ActiveInventoryEntry>;

const DAY_MS = 86_400_000;

/**
 * 可用库存底座（供接单缺口 / 买菜清单 / 急救区复用）：
 * 严格只统计 `kitchenId` 下 `status = 'ACTIVE' AND remainingQty > 0 AND expiresAt > now` 的批次，按 ingredientId 聚合。
 */
export async function getActiveInventoryMap(prisma: PrismaClient, kitchenId: string, now: Date = new Date()): Promise<ActiveInventoryMap> {
  const [batches, ingredients] = await Promise.all([
    prisma.inventoryBatch.findMany({
      where: availableBatchWhere(kitchenId, now),
      select: { id: true, ingredientId: true, initialQty: true, remainingQty: true, purchasedAt: true, expiresAt: true },
      orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
    }),
    prisma.ingredient.findMany({ where: { kitchenId }, select: { id: true, expiryWarnDays: true } }),
  ]);
  const warnDays = new Map(ingredients.map((i) => [i.id, i.expiryWarnDays]));
  const map: ActiveInventoryMap = new Map();
  for (const b of batches) {
    let e = map.get(b.ingredientId);
    if (!e) {
      e = { ingredientId: b.ingredientId, totalQty: 0, earliestExpiresAt: b.expiresAt, batches: [], isExpiring: false };
      map.set(b.ingredientId, e);
    }
    e.totalQty += b.remainingQty;
    if (b.expiresAt < e.earliestExpiresAt) e.earliestExpiresAt = b.expiresAt;
    e.batches.push(b);
  }
  for (const e of map.values()) {
    const days = warnDays.get(e.ingredientId) ?? 2;
    e.isExpiring = e.earliestExpiresAt.getTime() <= now.getTime() + days * DAY_MS;
  }
  return map;
}

/** 每个食材是否有在售菜品引用（Dish.isActive = true；已下架不算）。返回 Set<ingredientId>。 */
export async function linkedIngredientIds(prisma: PrismaClient, kitchenId: string, ingredientIds: string[]): Promise<Set<string>> {
  if (ingredientIds.length === 0) return new Set();
  const rows = await prisma.dishIngredient.findMany({
    where: { ingredientId: { in: ingredientIds }, dish: { kitchenId, isActive: true } },
    distinct: ['ingredientId'],
    select: { ingredientId: true },
  });
  return new Set(rows.map((r) => r.ingredientId));
}
