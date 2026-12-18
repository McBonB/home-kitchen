import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { ok } from '../../lib/errors';
import { requireAuth } from '../../plugins/auth';
import { createReviewSchema, diningStatsQuerySchema, listReviewsQuerySchema } from './schema';
import { createOrderReview, diningStats, listPendingReviewOrders, listReviews } from './service';

/** 饭后打卡 / 吃货日历 / 三大榜单 / 🏅 厨神徽章。全部登录态，service 内强带 req.auth.kitchenId。 */
export function reviewRoutes(app: FastifyInstance, opts: { prisma: PrismaClient }): void {
  /** 待打卡：我的已开饭订单里至少 1 道菜未打卡的订单 */
  app.get('/reviews/pending-orders', { preHandler: requireAuth }, async (req) => ok({ items: await listPendingReviewOrders(opts.prisma, req.auth!) }));

  /** 登录（本单食客）：饭后打卡；可传成品照并一键同步为菜品菜单封面 */
  app.post('/orders/:id/reviews', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = createReviewSchema.parse(req.body ?? {});
    const r = await createOrderReview(opts.prisma, req.auth!, id, body);
    reply.status(201);
    return ok(r);
  });

  /** 打卡流：本厨房最近打卡，可按东八区月份与 dishId 过滤 */
  app.get('/reviews', { preHandler: requireAuth }, async (req) => {
    const q = listReviewsQuerySchema.parse(req.query ?? {});
    return ok({ items: await listReviews(opts.prisma, req.auth!, q) });
  });

  /** 吃货日历 + 三大榜单 + 厨神徽章 */
  app.get('/stats/dining', { preHandler: requireAuth }, async (req) => {
    const q = diningStatsQuerySchema.parse(req.query ?? {});
    return ok(await diningStats(opts.prisma, req.auth!, q.month));
  });
}
