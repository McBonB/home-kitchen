import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { ok } from '../../lib/errors';
import { requireAuth } from '../../plugins/auth';

/** 登录：当前厨房的分类与在售菜品（含配料与步骤计数）+ 营业牌 */
export function menuRoutes(app: FastifyInstance, opts: { prisma: PrismaClient }): void {
  app.get('/menu', { preHandler: requireAuth }, async (req) => {
    const kitchenId = req.auth!.kitchenId;
    const [kitchen, categories, dishes] = await Promise.all([
      opts.prisma.kitchen.findUnique({ where: { id: kitchenId }, select: { id: true, name: true, chefStatus: true, chefStatusNote: true } }),
      opts.prisma.category.findMany({ where: { kitchenId }, orderBy: { sortOrder: 'asc' } }),
      opts.prisma.dish.findMany({
        where: { kitchenId, isActive: true },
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
  });
}

export function safeJson<T>(s: string | null, fallback: T): T {
  try { return (s ? JSON.parse(s) : fallback) as T; } catch { return fallback; }
}
