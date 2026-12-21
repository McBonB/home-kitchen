import type { Prisma, PrismaClient } from '@prisma/client';
import { calcDaysLeft, calcExpiredDays, shanghaiDateKey } from '../../lib/time';
import { getActiveInventoryMap } from './service';

/** 已过期待整理的统一口径：未销毁的过期 ACTIVE 批次 + 已自动销毁但还没整理确认（tidiedAt 为空）的批次。 */
export function expiredPendingWhere(kitchenId: string, now: Date): Prisma.InventoryBatchWhereInput {
  return {
    kitchenId,
    OR: [
      { status: 'ACTIVE', remainingQty: { gt: 0 }, expiresAt: { lte: now } },
      { status: 'EXPIRED_DESTROYED', tidiedAt: null },
    ],
  } as const;
}

const INGREDIENT_SELECT = { name: true, unit: true, iconKey: true, imageUrl: true, storageZone: true } as const;

/** 批次最后可用日的东八区日期键（expiresAt 落在次日 00:00，减 1 毫秒回到到期当天）。 */
function lastUsableDay(expiresAt: Date): string {
  return shanghaiDateKey(new Date(expiresAt.getTime() - 1));
}

export interface ExpiredBatchView {
  id: string;
  ingredientId: string;
  ingredientName: string;
  unit: string;
  iconKey: string | null;
  imageUrl: string | null;
  storageZone: string;
  qty: number;
  expiryDateKey: string;
  expiresAt: string;
  expiredDays: number;
  alreadySwept: boolean;
}

export interface ExpiringItemView {
  ingredientId: string;
  ingredientName: string;
  unit: string;
  iconKey: string | null;
  imageUrl: string | null;
  storageZone: string;
  availableQty: number;
  expiryDateKey: string;
  daysLeft: number;
}

export interface FridgeStatus {
  todayDateKey: string;
  expiredPendingCount: number;
  expiredBatches: ExpiredBatchView[];
  expiringSoonCount: number;
  expiringItems: ExpiringItemView[];
}

/**
 * 冰箱自然日状态（强带 kitchenId）：
 * - expiredBatches：本厨房所有待整理过期批次，按 expiresAt ASC。未 sweep 的 qty = remainingQty；
 *   已 sweep 的 qty 取该批次最近一条 EXPIRED_DESTROYED 日志的销毁量（兜底 initialQty），alreadySwept = true；
 * - expiringItems：仍有效但临期（isExpiring 或 daysLeft <= 1）的食材，按 daysLeft ASC, earliestExpiresAt ASC。
 */
export async function fridgeStatus(prisma: PrismaClient, kitchenId: string, now: Date): Promise<FridgeStatus> {
  const [pending, activeMap, ingredients] = await Promise.all([
    prisma.inventoryBatch.findMany({ where: expiredPendingWhere(kitchenId, now), select: { id: true, ingredientId: true, initialQty: true, remainingQty: true, expiresAt: true, status: true }, orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }] }),
    getActiveInventoryMap(prisma, kitchenId, now),
    prisma.ingredient.findMany({ where: { kitchenId }, select: { id: true, ...INGREDIENT_SELECT } }),
  ]);
  const info = new Map(ingredients.map((i) => [i.id, i]));

  const sweptIds = pending.filter((b) => b.status === 'EXPIRED_DESTROYED').map((b) => b.id);
  // 已 sweep 批次：每个批次只看最近一条销毁日志（同批次理论上只有 1 条）
  const destroyLogs = sweptIds.length
    ? await prisma.inventoryLog.findMany({ where: { kitchenId, batchId: { in: sweptIds }, reason: 'EXPIRED_DESTROYED' }, select: { batchId: true, deltaQty: true, createdAt: true }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] })
    : [];
  const destroyedQty = new Map<string, number>();
  for (const l of destroyLogs) if (l.batchId && !destroyedQty.has(l.batchId)) destroyedQty.set(l.batchId, Math.abs(l.deltaQty));

  const expiredBatches: ExpiredBatchView[] = pending.map((b) => {
    const i = info.get(b.ingredientId);
    const alreadySwept = b.status === 'EXPIRED_DESTROYED';
    return {
      id: b.id,
      ingredientId: b.ingredientId,
      ingredientName: i?.name ?? '',
      unit: i?.unit ?? '',
      iconKey: i?.iconKey ?? null,
      imageUrl: i?.imageUrl ?? null,
      storageZone: i?.storageZone ?? '',
      qty: alreadySwept ? (destroyedQty.get(b.id) ?? b.initialQty) : b.remainingQty,
      expiryDateKey: lastUsableDay(b.expiresAt),
      expiresAt: b.expiresAt.toISOString(),
      expiredDays: calcExpiredDays(b.expiresAt, now),
      alreadySwept,
    };
  });

  const expiringItems: ExpiringItemView[] = [];
  for (const e of activeMap.values()) {
    const daysLeft = calcDaysLeft(e.earliestExpiresAt, now);
    if (!e.isExpiring && daysLeft > 1) continue;
    const i = info.get(e.ingredientId);
    expiringItems.push({
      ingredientId: e.ingredientId,
      ingredientName: i?.name ?? '',
      unit: i?.unit ?? '',
      iconKey: i?.iconKey ?? null,
      imageUrl: i?.imageUrl ?? null,
      storageZone: i?.storageZone ?? '',
      availableQty: Math.round(e.totalQty * 1000) / 1000,
      expiryDateKey: lastUsableDay(e.earliestExpiresAt),
      daysLeft,
    });
  }
  expiringItems.sort((a, b) => a.daysLeft - b.daysLeft || (activeMap.get(a.ingredientId)!.earliestExpiresAt.getTime() - activeMap.get(b.ingredientId)!.earliestExpiresAt.getTime()) || a.ingredientName.localeCompare(b.ingredientName));

  return { todayDateKey: shanghaiDateKey(now), expiredPendingCount: expiredBatches.length, expiredBatches, expiringSoonCount: expiringItems.length, expiringItems };
}

export interface TidyResult {
  tidiedCount: number;
  tidiedBatchIds: string[];
  expiredPendingCount: number;
}

/**
 * 一键整理冰箱（单事务，强带 kitchenId）：
 * 1. 仍 ACTIVE 且已过期的批次：条件 updateMany 抢占（id + kitchenId + ACTIVE + expiresAt <= now），count === 1 才置 EXPIRED_DESTROYED / remainingQty 0 / tidiedAt，
 *    并写恰好 1 条 EXPIRED_DESTROYED 日志；抢不到（并发已处理）不写日志；
 * 2. 已 EXPIRED_DESTROYED 但 tidiedAt 为空的批次：只补 tidiedAt，绝不重复写日志；
 * 3. 未过期的 ACTIVE 批次不在候选集内，传了 ID 也不会被动到；别的厨房的 ID 同样查不到。
 */
export async function tidyFridge(prisma: PrismaClient, kitchenId: string, operatorId: string, now: Date, batchIds?: string[]): Promise<TidyResult> {
  const idFilter: Prisma.InventoryBatchWhereInput = batchIds ? { id: { in: batchIds } } : {};
  return prisma.$transaction(async (tx) => {
    const candidates = await tx.inventoryBatch.findMany({
      where: { ...expiredPendingWhere(kitchenId, now), ...idFilter },
      select: { id: true, ingredientId: true },
      orderBy: { id: 'asc' },
    });
    const tidiedBatchIds: string[] = [];
    for (const b of candidates) {
      // 事务内重读状态，决定走「销毁 + 写日志」还是「只补 tidiedAt」
      const latest = await tx.inventoryBatch.findFirst({ where: { id: b.id, kitchenId }, select: { status: true, remainingQty: true } });
      if (!latest) continue;
      if (latest.status === 'ACTIVE') {
        const claimed = await tx.inventoryBatch.updateMany({ where: { id: b.id, kitchenId, status: 'ACTIVE', expiresAt: { lte: now } }, data: { status: 'EXPIRED_DESTROYED', remainingQty: 0, tidiedAt: now } });
        if (claimed.count !== 1) continue;
        await tx.inventoryLog.create({ data: { kitchenId, ingredientId: b.ingredientId, batchId: b.id, deltaQty: -latest.remainingQty, reason: 'EXPIRED_DESTROYED', operatorId, note: '一键整理清理过期', createdAt: now } });
      } else if (latest.status === 'EXPIRED_DESTROYED') {
        const marked = await tx.inventoryBatch.updateMany({ where: { id: b.id, kitchenId, status: 'EXPIRED_DESTROYED', tidiedAt: null }, data: { tidiedAt: now } });
        if (marked.count !== 1) continue;
      } else {
        continue;
      }
      tidiedBatchIds.push(b.id);
    }
    const expiredPendingCount = await tx.inventoryBatch.count({ where: expiredPendingWhere(kitchenId, now) });
    return { tidiedCount: tidiedBatchIds.length, tidiedBatchIds, expiredPendingCount };
  });
}
