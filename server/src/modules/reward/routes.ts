import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { AppError, ok } from '../../lib/errors';
import { requireAuth, requireRole } from '../../plugins/auth';
import type { NotifyService } from '../notify/service';
import { createRewardSchema, redemptionListQuery, rewardListQuery, updateRewardSchema } from './schema';
import { listRedemptions, listRewards, redeemReward, verifyRedemption } from './service';

const idParams = z.object({ id: z.string().min(1) });

/** 🎁 金币奖励商店：兑换要登录，配置 / 核销要大厨；全部强带 req.auth.kitchenId。 */
export function rewardRoutes(app: FastifyInstance, opts: { prisma: PrismaClient; notify: NotifyService }): void {
  app.get('/rewards', { preHandler: requireAuth }, async (req) => {
    const q = rewardListQuery.parse(req.query ?? {});
    return ok(await listRewards(opts.prisma, req.auth!, q.activeOnly === 'true'));
  });

  app.post('/rewards', { preHandler: requireRole('CHEF') }, async (req, reply) => {
    const body = createRewardSchema.parse(req.body ?? {});
    reply.status(201);
    return ok({ item: await opts.prisma.rewardItem.create({ data: { ...body, kitchenId: req.auth!.kitchenId } }) });
  });

  app.patch('/rewards/:id', { preHandler: requireRole('CHEF') }, async (req) => {
    const { id } = idParams.parse(req.params);
    const kitchenId = req.auth!.kitchenId;
    const body = updateRewardSchema.parse(req.body ?? {});
    const found = await opts.prisma.rewardItem.findFirst({ where: { id, kitchenId }, select: { id: true } });
    if (!found) throw AppError.notFound('特权券不存在');
    return ok({ item: await opts.prisma.rewardItem.update({ where: { id }, data: body }) });
  });

  app.post('/rewards/:id/redeem', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const auth = req.auth!;
    const { redemption, rewardTitle, coinCost, coinBalance } = await redeemReward(opts.prisma, auth, id);
    const diner = await opts.prisma.user.findUnique({ where: { id: auth.userId }, select: { nickname: true } });
    // 异步通知大厨：绝不 await
    opts.notify.notify(auth.kitchenId, 'REWARD_REDEEMED', {
      title: '🎁 有人兑换了特权券',
      text: `${diner?.nickname ?? '小馆成员'} 用 ${coinCost} 金币兑换了「${rewardTitle}」，记得核销`,
      payload: { redemptionId: redemption.id, rewardItemId: id, rewardTitle, coinCost, dinerNickname: diner?.nickname ?? null },
    });
    reply.status(201);
    return ok({ redemption, coinBalance });
  });

  app.get('/rewards/redemptions', { preHandler: requireAuth }, async (req) => {
    const q = redemptionListQuery.parse(req.query ?? {});
    return ok(await listRedemptions(opts.prisma, req.auth!, q));
  });

  app.patch('/rewards/redemptions/:id/verify', { preHandler: requireRole('CHEF') }, async (req) => {
    const { id } = idParams.parse(req.params);
    return ok({ redemption: await verifyRedemption(opts.prisma, req.auth!, id) });
  });
}
