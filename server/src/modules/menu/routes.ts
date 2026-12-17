import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { AppError, ok } from '../../lib/errors';
import { requireAuth, requireRole } from '../../plugins/auth';
import { createCategorySchema, createDishSchema, updateCategorySchema, updateDishSchema } from './schema';
import { createDish, deleteCategory, getDishDetail, getCategoryOr404, updateDish } from './service';
import { menuView } from './view';

const idParams = z.object({ id: z.string().min(1) });

/** 菜单与菜谱：全部限定在 req.auth.kitchenId；读要登录，写要大厨；按 :id 访问跨厨房一律 404。 */
export function menuRoutes(app: FastifyInstance, opts: { prisma: PrismaClient }): void {
  const prisma = opts.prisma;

  app.get('/menu', { preHandler: requireAuth }, async (req) => {
    const q = z.object({ includeInactive: z.string().optional() }).parse(req.query ?? {});
    return menuView(prisma, req.auth!.kitchenId, q.includeInactive === 'true');
  });

  // ---------- 分类 ----------
  app.get('/categories', { preHandler: requireAuth }, async (req) =>
    ok({ items: await prisma.category.findMany({ where: { kitchenId: req.auth!.kitchenId }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }) }));

  app.post('/categories', { preHandler: requireRole('CHEF') }, async (req, reply) => {
    const body = createCategorySchema.parse(req.body ?? {});
    const kitchenId = req.auth!.kitchenId;
    const dup = await prisma.category.findUnique({ where: { kitchenId_name: { kitchenId, name: body.name } }, select: { id: true } });
    if (dup) throw AppError.conflict('DUPLICATE_NAME', `分类「${body.name}」已存在`);
    reply.status(201);
    return ok(await prisma.category.create({ data: { ...body, kitchenId } }));
  });

  app.patch('/categories/:id', { preHandler: requireRole('CHEF') }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = updateCategorySchema.parse(req.body ?? {});
    const kitchenId = req.auth!.kitchenId;
    await getCategoryOr404(prisma, kitchenId, id);
    return ok(await prisma.category.update({ where: { id }, data: body }));
  });

  app.delete('/categories/:id', { preHandler: requireRole('CHEF') }, async (req) => {
    const { id } = idParams.parse(req.params);
    await deleteCategory(prisma, req.auth!.kitchenId, id);
    return ok({ id });
  });

  // ---------- 菜品与菜谱 ----------
  app.get('/dishes/:id', { preHandler: requireAuth }, async (req) => {
    const { id } = idParams.parse(req.params);
    return ok(await getDishDetail(prisma, req.auth!.kitchenId, id));
  });

  app.post('/dishes', { preHandler: requireRole('CHEF') }, async (req, reply) => {
    const body = createDishSchema.parse(req.body ?? {});
    reply.status(201);
    return ok(await createDish(prisma, req.auth!.kitchenId, body));
  });

  app.patch('/dishes/:id', { preHandler: requireRole('CHEF') }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = updateDishSchema.parse(req.body ?? {});
    return ok(await updateDish(prisma, req.auth!.kitchenId, id, body));
  });

  /** 软下架：isActive=false，菜谱与配料保留，历史订单不受影响。 */
  app.delete('/dishes/:id', { preHandler: requireRole('CHEF') }, async (req) => {
    const { id } = idParams.parse(req.params);
    const kitchenId = req.auth!.kitchenId;
    await prisma.$transaction(async (tx) => {
      const dish = await tx.dish.findFirst({ where: { id, kitchenId }, select: { id: true, isActive: true } });
      if (!dish) throw AppError.notFound('菜品不存在');
      await tx.dish.update({ where: { id: dish.id }, data: { isActive: false } });
    });
    return ok({ id, isActive: false });
  });
}
