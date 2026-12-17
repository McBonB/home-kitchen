import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { ok } from '../../lib/errors';
import { shanghaiDateKey } from '../../lib/time';
import { requireAuth } from '../../plugins/auth';
import { claimDailyCoin, presentTx } from './service';

/** 每日领币与金币流水：全部强带 req.auth.kitchenId。 */
export function coinRoutes(app: FastifyInstance, opts: { prisma: PrismaClient }): void {
  app.get('/coins/daily-status', { preHandler: requireAuth }, async (req) => {
    const auth = req.auth!;
    const claimDate = shanghaiDateKey();
    const [claim, member, kitchen] = await Promise.all([
      opts.prisma.dailyCoinClaim.findUnique({ where: { kitchenId_userId_claimDate: { kitchenId: auth.kitchenId, userId: auth.userId, claimDate } } }),
      opts.prisma.kitchenMember.findUnique({ where: { kitchenId_userId: { kitchenId: auth.kitchenId, userId: auth.userId } }, select: { coinBalance: true } }),
      opts.prisma.kitchen.findUnique({ where: { id: auth.kitchenId }, select: { allowCoinDebt: true } }),
    ]);
    return ok({
      claimDate,
      claimed: !!claim,
      claimedToday: !!claim,
      amount: claim?.amount ?? 1,
      coinBalance: member?.coinBalance ?? 0,
      allowCoinDebt: kitchen?.allowCoinDebt ?? false,
    });
  });

  app.post('/coins/daily-claim', { preHandler: requireAuth }, async (req) => ok(await claimDailyCoin(opts.prisma, req.auth!)));

  app.get('/coins/ledger', { preHandler: requireAuth }, async (req) => {
    const rows = await opts.prisma.coinTransaction.findMany({
      where: { kitchenId: req.auth!.kitchenId, userId: req.auth!.userId },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return ok({ items: rows.map(presentTx) });
  });
}
