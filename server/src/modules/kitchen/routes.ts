import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { PrismaClient } from '@prisma/client';
import { PAYMENT_TYPES } from '../../../../shared/constants';
import { AppError, ok } from '../../lib/errors';
import { requireAuth, requireRole } from '../../plugins/auth';
import { parseAllowedTypes } from '../coin/service';

const coinDebtSchema = z.object({ allowCoinDebt: z.boolean() }).strict();
const paymentMethodsSchema = z.object({ allowedPaymentTypes: z.array(z.enum(PAYMENT_TYPES)).min(1).max(4) }).strict();
const idParams = z.object({ userId: z.string().min(1) });

/** 厨房设置与成员：大厨专属，全部强带 req.auth.kitchenId；跨厨房目标一律 404。 */
export function kitchenRoutes(app: FastifyInstance, opts: { prisma: PrismaClient }): void {
  app.get('/kitchen/status', { preHandler: requireAuth }, async (req) => {
    const kitchen = await opts.prisma.kitchen.findUnique({
      where: { id: req.auth!.kitchenId },
      select: { id: true, name: true, chefStatus: true, chefStatusNote: true, rescueDiscountMode: true, allowCoinDebt: true },
    });
    if (!kitchen) throw AppError.notFound('厨房不存在');
    return ok(kitchen);
  });

  /** 成员列表（供大厨分配支付方式） */
  app.get('/kitchen/members', { preHandler: requireRole('CHEF') }, async (req) => {
    const rows = await opts.prisma.kitchenMember.findMany({
      where: { kitchenId: req.auth!.kitchenId },
      include: { user: { select: { nickname: true } } },
      orderBy: { joinedAt: 'asc' },
    });
    return ok({
      items: rows.map((m) => ({ userId: m.userId, nickname: m.user.nickname, currentRole: m.currentRole, coinBalance: m.coinBalance, allowedPaymentTypes: parseAllowedTypes(m.allowedPaymentTypes) })),
    });
  });

  /** 给成员分配可用支付方式（非空子集） */
  app.patch('/chef/members/:userId/payment-methods', { preHandler: requireRole('CHEF') }, async (req) => {
    const { userId } = idParams.parse(req.params);
    const body = paymentMethodsSchema.parse(req.body ?? {});
    const types = [...new Set(body.allowedPaymentTypes)];
    const member = await opts.prisma.kitchenMember.findUnique({ where: { kitchenId_userId: { kitchenId: req.auth!.kitchenId, userId } } });
    if (!member) throw AppError.notFound('成员不存在');
    await opts.prisma.kitchenMember.update({ where: { id: member.id }, data: { allowedPaymentTypes: JSON.stringify(types) } });
    return ok({ userId, allowedPaymentTypes: types });
  });

  /** 金币赊账开关 */
  app.patch('/kitchen/settings/coin-debt', { preHandler: requireRole('CHEF') }, async (req) => {
    const body = coinDebtSchema.parse(req.body ?? {});
    const kitchen = await opts.prisma.kitchen.update({ where: { id: req.auth!.kitchenId }, data: { allowCoinDebt: body.allowCoinDebt }, select: { id: true, allowCoinDebt: true } });
    return ok(kitchen);
  });
}
