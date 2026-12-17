/** GET /menu：当前厨房的分类与菜品（默认只在售；仅大厨可 includeInactive=true 看已下架菜）+ 营业牌 + 🔥 冰箱急救区。 */
import type { PrismaClient } from '@prisma/client';
import { ok } from '../../lib/errors';
import { buildRescueDishes } from './rescue';

export function safeJson<T>(s: string | null, fallback: T): T {
  try { return (s ? JSON.parse(s) : fallback) as T; } catch { return fallback; }
}

export async function menuView(prisma: PrismaClient, kitchenId: string, includeInactive: boolean) {
  const [kitchen, categories, dishes] = await Promise.all([
    prisma.kitchen.findUnique({ where: { id: kitchenId }, select: { id: true, name: true, chefStatus: true, chefStatusNote: true, rescueDiscountMode: true } }),
    prisma.category.findMany({ where: { kitchenId }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
    prisma.dish.findMany({
      where: { kitchenId, ...(includeInactive ? {} : { isActive: true }) },
      orderBy: { name: 'asc' },
      include: { _count: { select: { ingredients: true, steps: true } } },
    }),
  ]);
  const now = new Date();
  const rescueDishes = includeInactive ? [] : await buildRescueDishes(prisma, kitchenId, kitchen?.rescueDiscountMode ?? 'OFF', now);
  const quickFirstOn = kitchen?.chefStatus === 'TIRED_QUICK_ONLY';
  return ok({
    kitchen,
    quickFirst: quickFirstOn,
    now: now.toISOString(),
    categories: categories.map((c) => ({ id: c.id, name: c.name, slotType: c.slotType, sortOrder: c.sortOrder })),
    dishes: (quickFirstOn ? quickFirst(dishes) : dishes).map((d) => ({
      id: d.id, categoryId: d.categoryId, name: d.name, coverUrl: d.coverUrl, cookMinutes: d.cookMinutes,
      defaultPaymentType: d.defaultPaymentType, defaultPrice: d.defaultPrice,
      tasteOptions: safeJson<string[]>(d.tasteOptions, []), isActive: d.isActive,
      ingredientCount: d._count.ingredients, stepCount: d._count.steps,
    })),
    rescueDishes,
  });
}

/** 点累时快手菜置顶：cookMinutes <= 20 的排前面，组内保持原顺序（稳定排序）。 */
export const QUICK_COOK_MINUTES = 20;
export function quickFirst<T extends { cookMinutes: number }>(dishes: T[]): T[] {
  return dishes.map((d, i) => ({ d, i })).sort((a, b) => Number(a.d.cookMinutes > QUICK_COOK_MINUTES) - Number(b.d.cookMinutes > QUICK_COOK_MINUTES) || a.i - b.i).map((x) => x.d);
}
