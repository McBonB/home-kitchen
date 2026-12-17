import type { PrismaClient } from '@prisma/client';
import type { PaymentType } from '../../../../shared/constants';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** 临期有效批次的统一过滤：ACTIVE、remainingQty > 0、未过期、且在 expiryWarnDays 窗口内。 */
export const EXPIRING_WINDOW = { status: 'ACTIVE', remainingQtyGt: 0, expiresAtGtNow: true } as const;

export interface ExpiringIngredient { ingredientId: string; name: string; iconKey: string | null; imageUrl: string | null; hoursLeft: number; remainingQty: number }
export interface RescueDish {
  dishId: string;
  name: string;
  coverUrl: string | null;
  cookMinutes: number;
  categoryId: string;
  slotType: string | null;
  originalPaymentType: string;
  originalPrice: number;
  rescuePaymentType: PaymentType;
  rescuePrice: number;
  expiringIngredients: ExpiringIngredient[];
  coverageRatio: number;
  expiringHits: number;
  minHoursLeft: number;
}

/** 严格降一档：SLEEP → 1 KISS、KISS → 1 HUG、HUG → 0 COIN、COIN → 0 COIN（单份，不论原价几份）。 */
export function downgradeOne(paymentType: string): { paymentType: PaymentType; price: number } {
  switch (paymentType) {
    case 'SLEEP': return { paymentType: 'KISS', price: 1 };
    case 'KISS': return { paymentType: 'HUG', price: 1 };
    case 'HUG': return { paymentType: 'COIN', price: 0 };
    default: return { paymentType: 'COIN', price: 0 };
  }
}

/** 按 Kitchen.rescueDiscountMode 算特惠支付方式与单价。 */
export function rescuePriceFor(mode: string, dish: { defaultPaymentType: string; defaultPrice: number }): { paymentType: PaymentType; price: number } {
  if (mode === 'FREE') return { paymentType: 'COIN', price: 0 };
  return downgradeOne(dish.defaultPaymentType);
}

/**
 * 🔥 冰箱急救区：扫描本厨房临期有效批次 → 反查含至少 1 种临期食材的在售菜品（绝不向食客展示生食材）。
 * 三层排序：① 命中临期食材种数 DESC → ② 最紧迫剩余小时 ASC → ③ 其余配料仓库有效覆盖率 DESC。
 * mode = OFF 时返回 []。
 */
export async function buildRescueDishes(prisma: PrismaClient, kitchenId: string, mode: string, now: Date = new Date()): Promise<RescueDish[]> {
  if (mode === 'OFF') return [];
  const ingredients = await prisma.ingredient.findMany({ where: { kitchenId, trackingMode: 'BATCH' }, select: { id: true, name: true, iconKey: true, imageUrl: true, expiryWarnDays: true } });
  if (ingredients.length === 0) return [];
  const warnDays = new Map(ingredients.map((i) => [i.id, i.expiryWarnDays]));
  // 临期有效批次：ACTIVE AND remainingQty > 0 AND expiresAt > now AND expiresAt <= now + warnDays
  const batches = await prisma.inventoryBatch.findMany({
    where: { kitchenId, ingredientId: { in: [...warnDays.keys()] }, status: 'ACTIVE', remainingQty: { gt: 0 }, expiresAt: { gt: now, lte: new Date(now.getTime() + Math.max(...warnDays.values(), 0) * DAY_MS + 1) } },
    select: { ingredientId: true, remainingQty: true, expiresAt: true },
  });
  const expiring = new Map<string, { earliest: Date; qty: number }>();
  for (const b of batches) {
    const win = (warnDays.get(b.ingredientId) ?? 2) * DAY_MS;
    if (b.expiresAt.getTime() > now.getTime() + win) continue;
    const cur = expiring.get(b.ingredientId);
    if (!cur || b.expiresAt < cur.earliest) expiring.set(b.ingredientId, { earliest: b.expiresAt, qty: (cur?.qty ?? 0) + b.remainingQty });
    else cur.qty += b.remainingQty;
  }
  if (expiring.size === 0) return [];

  const dishes = await prisma.dish.findMany({
    where: { kitchenId, isActive: true, ingredients: { some: { ingredientId: { in: [...expiring.keys()] } } } },
    select: { id: true, name: true, coverUrl: true, cookMinutes: true, defaultPaymentType: true, defaultPrice: true, categoryId: true, category: { select: { slotType: true } }, ingredients: { select: { ingredientId: true } } },
  });
  // 其余配料的有效覆盖率：只算有效可用批次
  const otherIds = [...new Set(dishes.flatMap((d) => d.ingredients.map((i) => i.ingredientId)))];
  const available = new Set<string>();
  if (otherIds.length) {
    const statusOk = await prisma.ingredient.findMany({ where: { kitchenId, id: { in: otherIds }, trackingMode: 'STATUS', stockStatus: 'SUFFICIENT' }, select: { id: true } });
    for (const s of statusOk) available.add(s.id);
    const actives = await prisma.inventoryBatch.findMany({ where: { kitchenId, ingredientId: { in: otherIds }, status: 'ACTIVE', remainingQty: { gt: 0 }, expiresAt: { gt: now } }, select: { ingredientId: true }, distinct: ['ingredientId'] });
    for (const a of actives) available.add(a.ingredientId);
  }
  const ingById = new Map(ingredients.map((i) => [i.id, i]));
  const out: RescueDish[] = [];
  for (const d of dishes) {
    const hits = d.ingredients.map((i) => i.ingredientId).filter((id) => expiring.has(id));
    if (hits.length === 0) continue;
    const expiringIngredients = [...new Set(hits)].map((id) => {
      const ing = ingById.get(id)!;
      const e = expiring.get(id)!;
      return { ingredientId: id, name: ing.name, iconKey: ing.iconKey, imageUrl: ing.imageUrl, hoursLeft: Math.max(0, (e.earliest.getTime() - now.getTime()) / HOUR_MS), remainingQty: e.qty };
    });
    const allIds = [...new Set(d.ingredients.map((i) => i.ingredientId))];
    const covered = allIds.filter((id) => expiring.has(id) || available.has(id)).length;
    const price = rescuePriceFor(mode, d);
    out.push({
      dishId: d.id, name: d.name, coverUrl: d.coverUrl, cookMinutes: d.cookMinutes, categoryId: d.categoryId, slotType: d.category?.slotType ?? null,
      originalPaymentType: d.defaultPaymentType, originalPrice: d.defaultPrice, rescuePaymentType: price.paymentType, rescuePrice: price.price,
      expiringIngredients, coverageRatio: allIds.length ? covered / allIds.length : 1, expiringHits: expiringIngredients.length,
      minHoursLeft: Math.min(...expiringIngredients.map((x) => x.hoursLeft)),
    });
  }
  // 三层都相同时按菜名稳定排序，保证同数据同顺序
  out.sort((a, b) => b.expiringHits - a.expiringHits || a.minHoursLeft - b.minHoursLeft || b.coverageRatio - a.coverageRatio || a.name.localeCompare(b.name) || a.dishId.localeCompare(b.dishId));
  return out;
}

/** 下单瞬间实时重验：该菜此刻是否仍命中至少 1 个「未过期」的临期有效批次。 */
export async function isDishRescueEligibleNow(prisma: PrismaClient, kitchenId: string, dishId: string, mode: string, now: Date = new Date()): Promise<boolean> {
  if (mode === 'OFF') return false;
  const list = await buildRescueDishes(prisma, kitchenId, mode, now);
  return list.some((r) => r.dishId === dishId);
}
