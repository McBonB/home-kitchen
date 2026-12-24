import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { ok } from '../../lib/errors';
import { requireAuth, requireRole } from '../../plugins/auth';
import { createIngredient, deleteIngredient, listIngredients, updateIngredient } from './service';
import { createIngredientSchema, listIngredientsQuery, updateIngredientSchema } from './schema';

/** 原材料字典：全部限定在 req.auth.kitchenId；读要登录，写要大厨。 */
export function ingredientRoutes(app: FastifyInstance, opts: { prisma: PrismaClient }): void {
  app.get('/ingredients', { preHandler: requireAuth }, async (req) => {
    const q = listIngredientsQuery.parse(req.query ?? {});
    return ok({ items: await listIngredients(opts.prisma, req.auth!.kitchenId, q) });
  });

  app.post('/ingredients', { preHandler: requireRole('CHEF') }, async (req, reply) => {
    const body = createIngredientSchema.parse(req.body ?? {});
    reply.status(201);
    return ok(await createIngredient(opts.prisma, req.auth!.kitchenId, body));
  });

  app.patch('/ingredients/:id', { preHandler: requireRole('CHEF') }, async (req) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const body = updateIngredientSchema.parse(req.body ?? {});
    return ok(await updateIngredient(opts.prisma, req.auth!.kitchenId, id, body));
  });

  /** 彻底删除：仍被菜谱 / 库存批次 / 出入库流水 / 买菜清单引用 → 409；跨厨房 → 404 */
  app.delete('/ingredients/:id', { preHandler: requireRole('CHEF') }, async (req) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    return ok(await deleteIngredient(opts.prisma, req.auth!.kitchenId, id));
  });
}
