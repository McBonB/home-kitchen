import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { ok } from '../../lib/errors';
import { requireAuth, requireRole } from '../../plugins/auth';
import { createOrderSchema, updateOrderStatusSchema } from './schema';
import { createOrder, listOrders, presentOrder, updateOrderStatus } from './service';
import type { OrderStatus } from '../../../../shared/constants';

export function orderRoutes(app: FastifyInstance, opts: { prisma: PrismaClient }): void {
  app.get('/orders', { preHandler: requireAuth }, async (req) => {
    const rows = await listOrders(opts.prisma, req.auth!);
    return ok({ items: rows.map(presentOrder) });
  });

  /** 登录：下单；支持 Idempotency-Key 幂等（重复返回原单） */
  app.post('/orders', { preHandler: requireAuth }, async (req, reply) => {
    const body = createOrderSchema.parse(req.body ?? {});
    const key = header(req, 'idempotency-key');
    const { order, replayed } = await createOrder(opts.prisma, req.auth!, body, key);
    reply.status(replayed ? 200 : 201);
    return ok({ order: presentOrder(order), replayed });
  });

  /** 大厨：推进状态 */
  app.patch('/orders/:id/status', { preHandler: requireRole('CHEF') }, async (req) => {
    const { id } = req.params as { id: string };
    const body = updateOrderStatusSchema.parse(req.body ?? {});
    const order = await updateOrderStatus(opts.prisma, req.auth!, id, body.status as OrderStatus);
    return ok({ order: presentOrder(order) });
  });
}

function header(req: { headers: Record<string, string | string[] | undefined> }, name: string): string | undefined {
  const v = req.headers[name];
  const s = Array.isArray(v) ? v[0] : v;
  return s && s.trim() ? s.trim().slice(0, 128) : undefined;
}
