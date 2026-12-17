import type { PrismaClient } from '@prisma/client';
import { SLOT_TYPES } from '../../../../shared/constants';
type SlotType = (typeof SLOT_TYPES)[number];
import { getActiveInventoryMap } from '../inventory/service';
import type { DrawInput } from './schema';

const DAY_MS = 86_400_000;
export type Rng = () => number;
type DishRow = { id: string; name: string; coverUrl: string | null; cookMinutes: number; defaultPaymentType: string; defaultPrice: number; category: { slotType: string } | null; ingredients: Array<{ ingredientId: string }> };

export interface DrawnDish {
  dishId: string;
  name: string;
  coverUrl: string | null;
  cookMinutes: number;
  defaultPaymentType: string;
  defaultPrice: number;
  slot: SlotType;
  locked: boolean;
  weight: number;
  expiringHits: number;
  activeHits: number;
}
export interface DrawResult {
  dishes: DrawnDish[];
  mode: 'RANDOM' | 'CLEAR_FRIDGE';
  slotResults: Array<{ slot: SlotType; dishId: string | null; locked: boolean; relaxed: boolean }>;
  fridgeMatchSummary: { expiringDishCount: number; activeDishCount: number; avgWeight: number };
}

/** 归一化加权抽 1 个（rng 可注入，供测试做确定性 / 统计检验）。 */
export function weightedPick<T>(items: T[], weightOf: (t: T) => number, rng: Rng): T | null {
  if (items.length === 0) return null;
  const weights = items.map((i) => Math.max(0, weightOf(i)));
  const total = weights.reduce((s, w) => s + w, 0);
  if (total <= 0) return items[Math.min(items.length - 1, Math.floor(rng() * items.length))];
  let r = rng() * total;
  for (let i = 0; i < items.length; i++) {
    r -= weights[i];
    if (r < 0) return items[i];
  }
  return items[items.length - 1];
}

/**
 * 🎲 今天吃什么：锁定菜原样留在对应槽位；其余槽位从本厨房在售菜池抽取（同抽不重复），避开近 N 天已点；
 * 池子不够时平滑放宽避重。CLEAR_FRIDGE：基础分 1 + 命中临期有效食材种数 × 3 + 命中普通有效库存食材种数 × 1。
 * 跨厨房 / 无效 lockedDishIds 一律忽略（不泄露别的厨房）。
 */
export async function drawBlindbox(prisma: PrismaClient, kitchenId: string, input: DrawInput, opts: { now?: Date; rng?: Rng } = {}): Promise<DrawResult> {
  const now = opts.now ?? new Date();
  const rng = opts.rng ?? Math.random;
  const slots = input.slots ?? ['MEAT', 'VEGGIE', 'SOUP'];
  const since = new Date(now.getTime() - input.avoidRecentDays * DAY_MS);
  const [dishes, inventory, recentRows] = await Promise.all([
    prisma.dish.findMany({
      where: { kitchenId, isActive: true },
      select: { id: true, name: true, coverUrl: true, cookMinutes: true, defaultPaymentType: true, defaultPrice: true, categoryId: true, category: { select: { slotType: true } }, ingredients: { select: { ingredientId: true, isOptional: true } } },
    }),
    getActiveInventoryMap(prisma, kitchenId, now),
    prisma.orderItem.findMany({ where: { order: { kitchenId, createdAt: { gte: since }, status: { not: 'CANCELLED' } } }, select: { dishId: true }, distinct: ['dishId'] }),
  ]);
  const recent = new Set(recentRows.map((r) => r.dishId));
  // 临期有效食材（ACTIVE、remainingQty > 0、未过期、在 expiryWarnDays 窗口内）
  const ingRows = await prisma.ingredient.findMany({ where: { kitchenId, trackingMode: 'BATCH' }, select: { id: true, expiryWarnDays: true } });
  const expiring = new Set<string>();
  if (ingRows.length) {
    const maxWarn = Math.max(...ingRows.map((i) => i.expiryWarnDays));
    const rows = await prisma.inventoryBatch.findMany({ where: { kitchenId, status: 'ACTIVE', remainingQty: { gt: 0 }, expiresAt: { gt: now, lte: new Date(now.getTime() + maxWarn * DAY_MS) } }, select: { ingredientId: true, expiresAt: true }, distinct: ['ingredientId', 'expiresAt'] });
    const warn = new Map(ingRows.map((i) => [i.id, i.expiryWarnDays]));
    for (const r of rows) if (r.expiresAt.getTime() <= now.getTime() + (warn.get(r.ingredientId) ?? 2) * DAY_MS) expiring.add(r.ingredientId);
  }
  const weightOf = (d: (typeof dishes)[number]) => {
    if (input.mode !== 'CLEAR_FRIDGE') return 1;
    const ids = [...new Set(d.ingredients.map((i) => i.ingredientId))];
    const e = ids.filter((id) => expiring.has(id)).length;
    const a = ids.filter((id) => inventory.has(id) && !expiring.has(id)).length;
    return 1 + e * 3 + a;
  };
  const locked = new Set((input.lockedDishIds ?? []).filter((id) => dishes.some((d) => d.id === id)));
  const used = new Set<string>();
  const slotResults: DrawResult['slotResults'] = [];
  const picked: DrawnDish[] = [];
  for (const slot of slots) {
    let dish = dishes.find((d) => locked.has(d.id) && !used.has(d.id) && (d.category?.slotType ?? 'OTHER') === slot) ?? null;
    if (dish) {
      used.add(dish.id);
      picked.push(toDrawn(dish, slot, true, weightOf(dish), expiring, inventory));
      slotResults.push({ slot, dishId: dish.id, locked: true, relaxed: false });
      continue;
    }
    const pool = dishes.filter((d) => !used.has(d.id) && !locked.has(d.id) && (d.category?.slotType ?? 'OTHER') === slot);
    let candidates = pool.filter((d) => !recent.has(d.id));
    const relaxed = candidates.length === 0 && pool.length > 0;
    if (relaxed) candidates = pool;
    dish = weightedPick(candidates, weightOf, rng);
    if (!dish) { slotResults.push({ slot, dishId: null, locked: false, relaxed: false }); continue; }
    used.add(dish.id);
    picked.push(toDrawn(dish, slot, false, weightOf(dish), expiring, inventory));
    slotResults.push({ slot, dishId: dish.id, locked: false, relaxed });
  }
  const w = picked.map((d) => d.weight);
  return {
    dishes: picked, mode: input.mode, slotResults,
    fridgeMatchSummary: { expiringDishCount: picked.filter((d) => d.expiringHits > 0).length, activeDishCount: picked.filter((d) => d.activeHits > 0).length, avgWeight: w.length ? Math.round((w.reduce((s, x) => s + x, 0) / w.length) * 1000) / 1000 : 0 },
  };
}

function toDrawn(d: DishRow, slot: SlotType, isLocked: boolean, weight: number, expiring: Set<string>, inventory: Map<string, unknown>): DrawnDish {
  const ids = [...new Set(d.ingredients.map((i) => i.ingredientId))];
  return {
    dishId: d.id, name: d.name, coverUrl: d.coverUrl, cookMinutes: d.cookMinutes, defaultPaymentType: d.defaultPaymentType, defaultPrice: d.defaultPrice,
    slot, locked: isLocked, weight,
    expiringHits: ids.filter((id) => expiring.has(id)).length, activeHits: ids.filter((id) => inventory.has(id) && !expiring.has(id)).length,
  };
}
