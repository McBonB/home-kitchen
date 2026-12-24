import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { AppError, ok } from '../../lib/errors';
import { requireAuth, requireRole } from '../../plugins/auth';
import { createCategorySchema, createDishSchema, updateCategorySchema, updateDishSchema } from './schema';
import { createDish, deleteCategory, hardDeleteDish, getDishDetail, getCategoryOr404, isUniqueViolation, updateDish } from './service';
import { menuView } from './view';

const idParams = z.object({ id: z.string().min(1) });


/** 菜单与菜谱：全部限定在 req.auth.kitchenId；读要登录，写要大厨；按 :id 访问跨厨房一律 404。 */
export function menuRoutes(app: FastifyInstance, opts: { prisma: PrismaClient }): void {
  const prisma = opts.prisma;

  app.get('/menu', { preHandler: requireAuth }, async (req) => {
    const q = z.object({ includeInactive: z.string().optional() }).parse(req.query ?? {});
    // includeInactive 只对大厨生效（厨房管理页看已下架菜）；食客传了也一律只看在售
    return menuView(prisma, req.auth!.kitchenId, req.auth!.currentRole === 'CHEF' && q.includeInactive === 'true');
  });

  // ---------- 分类 ----------
  app.get('/categories', { preHandler: requireAuth }, async (req) =>
    ok({ items: await prisma.category.findMany({ where: { kitchenId: req.auth!.kitchenId }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }) }));

  app.post('/categories', { preHandler: requireRole('CHEF') }, async (req, reply) => {
    const body = createCategorySchema.parse(req.body ?? {});
    const kitchenId = req.auth!.kitchenId;
    const dup = await prisma.category.findUnique({ where: { kitchenId_name: { kitchenId, name: body.name } }, select: { id: true } });
    if (dup) throw AppError.conflict('DUPLICATE_NAME', `分类「${body.name}」已存在`);
    try {
      reply.status(201);
      return ok(await prisma.category.create({ data: { ...body, kitchenId } }));
    } catch (e) {
      // 并发新建同名分类：先查重都通过，唯一约束 kitchenId_name 兜底 → 409（与 POST /ingredients 口径一致）
      if (isUniqueViolation(e)) throw AppError.conflict('DUPLICATE_NAME', `分类「${body.name}」已存在`);
      throw e;
    }
  });

  app.patch('/categories/:id', { preHandler: requireRole('CHEF') }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = updateCategorySchema.parse(req.body ?? {});
    const kitchenId = req.auth!.kitchenId;
    await getCategoryOr404(prisma, kitchenId, id);
    try {
      return ok(await prisma.category.update({ where: { id }, data: body }));
    } catch (e) {
      if (isUniqueViolation(e)) throw AppError.conflict('DUPLICATE_NAME', `分类「${body.name ?? ''}」已存在`);
      throw e;
    }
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

  /**
   * 缺省软下架：isActive=false，菜谱与配料保留，历史订单不受影响。
   * 仅当查询参数 hard === 'true' 时走彻底删除（有历史订单 / 打卡 → 409）。
   */
  app.delete('/dishes/:id', { preHandler: requireRole('CHEF') }, async (req) => {
    const { id } = idParams.parse(req.params);
    const kitchenId = req.auth!.kitchenId;
    const { hard } = z.object({ hard: z.string().optional() }).parse(req.query ?? {});
    if (hard === 'true') return ok(await hardDeleteDish(prisma, kitchenId, id));
    await prisma.$transaction(async (tx) => {
      const dish = await tx.dish.findFirst({ where: { id, kitchenId }, select: { id: true, isActive: true } });
      if (!dish) throw AppError.notFound('菜品不存在');
      await tx.dish.update({ where: { id: dish.id }, data: { isActive: false } });
    });
    return ok({ id, isActive: false });
  });
}
