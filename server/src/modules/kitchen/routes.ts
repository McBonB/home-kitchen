import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { AppError, ok } from '../../lib/errors';
import { requireAuth } from '../../plugins/auth';

/** 登录：当前厨房营业牌 */
export function kitchenRoutes(app: FastifyInstance, opts: { prisma: PrismaClient }): void {
  app.get('/kitchen/status', { preHandler: requireAuth }, async (req) => {
    const kitchen = await opts.prisma.kitchen.findUnique({
      where: { id: req.auth!.kitchenId },
      select: { id: true, name: true, chefStatus: true, chefStatusNote: true, rescueDiscountMode: true, allowCoinDebt: true },
    });
    if (!kitchen) throw AppError.notFound('厨房不存在');
    return ok(kitchen);
  });
}
