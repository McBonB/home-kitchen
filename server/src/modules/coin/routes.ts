import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { DAILY_COIN_AMOUNT } from '../../../../shared/constants';
import { ok } from '../../lib/errors';
import { shanghaiDateKey } from '../../lib/time';
import { requireAuth } from '../../plugins/auth';

/** 登录：今日领币状态（东八区自然日） */
export function coinRoutes(app: FastifyInstance, opts: { prisma: PrismaClient }): void {
  app.get('/coins/daily-status', { preHandler: requireAuth }, async (req) => {
    const auth = req.auth!;
    const claimDate = shanghaiDateKey();
    const claim = await opts.prisma.dailyCoinClaim.findUnique({
      where: { kitchenId_userId_claimDate: { kitchenId: auth.kitchenId, userId: auth.userId, claimDate } },
    });
    const member = await opts.prisma.kitchenMember.findUnique({
      where: { kitchenId_userId: { kitchenId: auth.kitchenId, userId: auth.userId } },
      select: { coinBalance: true },
    });
    return ok({ claimDate, claimed: !!claim, amount: DAILY_COIN_AMOUNT, coinBalance: member?.coinBalance ?? 0 });
  });
}
