import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { AppError, ok } from '../../lib/errors';
import { requireRole } from '../../plugins/auth';
import { addManualItemSchema, checkoutSchema } from './schema';
import { addManualItem, checkout, deleteManualItem, getShoppingList } from './service';

const idParams = z.object({ id: z.string().min(1) });

/** 买菜清单：全部大厨专属，强带 req.auth.kitchenId；跨厨房一律 404。 */
export function shoppingRoutes(app: FastifyInstance, opts: { prisma: PrismaClient }): void {
  const prisma = opts.prisma;

  app.get('/shopping-list', { preHandler: requireRole('CHEF') }, async (req) => ok(await getShoppingList(prisma, req.auth!.kitchenId)));

  app.post('/shopping-list/items', { preHandler: requireRole('CHEF') }, async (req, reply) => {
    const body = addManualItemSchema.parse(req.body ?? {});
    reply.status(201);
    return ok(await addManualItem(prisma, req.auth!.kitchenId, body));
  });

  app.delete('/shopping-list/items/:id', { preHandler: requireRole('CHEF') }, async (req) => {
    const { id } = idParams.parse(req.params);
    return ok(await deleteManualItem(prisma, req.auth!.kitchenId, id));
  });

  app.post('/shopping-list/checkout', { preHandler: requireRole('CHEF') }, async (req) => {
    const body = checkoutSchema.parse(req.body ?? {});
    return ok(await checkout(prisma, req.auth!.kitchenId, req.auth!.userId, body));
  });
}
