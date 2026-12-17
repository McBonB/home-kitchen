/** GET /menu：当前厨房的分类与菜品（默认只在售；仅大厨可 includeInactive=true 看已下架菜）+ 营业牌。 */
import type { PrismaClient } from '@prisma/client';
import { ok } from '../../lib/errors';
import { requireAuth } from '../../plugins/auth';

export function safeJson<T>(s: string | null, fallback: T): T {
  try { return (s ? JSON.parse(s) : fallback) as T; } catch { return fallback; }
}

export async function menuView(prisma: PrismaClient, kitchenId: string, includeInactive: boolean) {
  const [kitchen, categories, dishes] = await Promise.all([
    prisma.kitchen.findUnique({ where: { id: kitchenId }, select: { id: true, name: true, chefStatus: true, chefStatusNote: true } }),
    prisma.category.findMany({ where: { kitchenId }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
    prisma.dish.findMany({
      where: { kitchenId, ...(includeInactive ? {} : { isActive: true }) },
      orderBy: { name: 'asc' },
      include: { _count: { select: { ingredients: true, steps: true } } },
    }),
  ]);
  return ok({
    kitchen,
    categories: categories.map((c) => ({ id: c.id, name: c.name, slotType: c.slotType, sortOrder: c.sortOrder })),
    dishes: dishes.map((d) => ({
      id: d.id, categoryId: d.categoryId, name: d.name, coverUrl: d.coverUrl, cookMinutes: d.cookMinutes,
      defaultPaymentType: d.defaultPaymentType, defaultPrice: d.defaultPrice,
      tasteOptions: safeJson<string[]>(d.tasteOptions, []), isActive: d.isActive,
      ingredientCount: d._count.ingredients, stepCount: d._count.steps,
    })),
    rescueDishes: [] as never[],
  });
}
