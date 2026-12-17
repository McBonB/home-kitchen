import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { ERROR_CODES } from '../../../../shared/constants';
import { AppError, ok } from '../../lib/errors';
import { requireAuth, requireRole } from '../../plugins/auth';
import type { NotifyService } from '../notify/service';
import { addOrderItemsSchema, createOrderSchema, reassignBillSchema, updateOrderStatusSchema } from './schema';
import type { DeductOption } from './service';
import { addOrderItems, cancelOrder, chefView, createOrder, listOrders, presentOrder, reassignBill, updateOrderStatus } from './service';
import type { OrderStatus } from '../../../../shared/constants';

const IDEMPOTENCY_KEY_MAX = 128;

export interface OrderRouteOptions {
  prisma: PrismaClient;
  notify?: NotifyService;
}

export function orderRoutes(app: FastifyInstance, opts: OrderRouteOptions): void {
  const notify = opts.notify;

  app.get('/orders', { preHandler: requireAuth }, async (req) => {
    const rows = await listOrders(opts.prisma, req.auth!);
    return ok({ items: rows.map(presentOrder) });
  });

  /** 登录：下单；支持 Idempotency-Key 幂等（重复返回原单）；超长键 400 不静默截断 */
  app.post('/orders', { preHandler: requireAuth }, async (req, reply) => {
    const body = createOrderSchema.parse(req.body ?? {});
    const key = idempotencyKey(req);
    const { order, replayed, rescueFallbackDishIds, conversion } = await createOrder(opts.prisma, req.auth!, body, key, notify);
    reply.status(replayed ? 200 : 201);
    return ok({ order: presentOrder(order), replayed, rescueFallbackDishIds, conversion });
  });

  /** 登录（本人或同厨房大厨）：烹饪前加菜 */
  app.post('/orders/:id/items', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = addOrderItemsSchema.parse(req.body ?? {});
    const r = await addOrderItems(opts.prisma, req.auth!, id, body, notify);
    reply.status(201);
    return ok({ order: presentOrder(r.order as never), addedCount: r.addedCount });
  });

  /** 登录：撤单（食客仅烹饪前；大厨兜底） */
  app.patch('/orders/:id/cancel', { preHandler: requireAuth }, async (req) => {
    const { id } = req.params as { id: string };
    const r = await cancelOrder(opts.prisma, req.auth!, id);
    return ok({ order: presentOrder(r.order as never) });
  });

  /** 大厨：一页三联动 */
  app.get('/orders/:id/chef-view', { preHandler: requireRole('CHEF') }, async (req) => {
    const { id } = req.params as { id: string };
    return ok(await chefView(opts.prisma, req.auth!, id));
  });

  /** 大厨：推进状态 */
  app.patch('/orders/:id/status', { preHandler: requireRole('CHEF') }, async (req) => {
    const { id } = req.params as { id: string };
    const body = updateOrderStatusSchema.parse(req.body ?? {});
    const deduct: DeductOption = { deductInventory: body.deductInventory, consumptions: body.consumptions };
    const r = await updateOrderStatus(opts.prisma, req.auth!, id, body.status as OrderStatus, notify, deduct);
    return ok({ order: presentOrder(r.order), ...(r.deduction ? { deduction: r.deduction } : {}) });
  });

  /** 大厨：接单时临时改判本单支付方式与数量 */
  app.patch('/orders/:id/bill', { preHandler: requireRole('CHEF') }, async (req) => {
    const { id } = req.params as { id: string };
    const body = reassignBillSchema.parse(req.body ?? {});
    return ok(await reassignBill(opts.prisma, req.auth!, id, body, notify));
  });
}

/** Idempotency-Key：空串视为未带；超过 128 字符直接 400（不截断，避免两个长键被当成同一个）。 */
function idempotencyKey(req: { headers: Record<string, string | string[] | undefined> }): string | undefined {
  const v = req.headers['idempotency-key'];
  const s = Array.isArray(v) ? v[0] : v;
  const key = s?.trim();
  if (!key) return undefined;
  if (key.length > IDEMPOTENCY_KEY_MAX) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, `Idempotency-Key 过长（最多 ${IDEMPOTENCY_KEY_MAX} 字符）`, { max: IDEMPOTENCY_KEY_MAX, length: key.length });
  }
  return key;
}
