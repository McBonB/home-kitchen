import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { PrismaClient } from '@prisma/client';
import { CHEF_STATUS, PAYMENT_TYPES, RESCUE_DISCOUNT_MODES } from '../../../../shared/constants';
import type { NotifyService } from '../notify/service';
import { AppError, ok } from '../../lib/errors';
import { requireAuth, requireRole } from '../../plugins/auth';
import { parseAllowedTypes } from '../coin/service';
import { freshInvite, inviteIsValid } from '../auth/invite';

const coinDebtSchema = z.object({ allowCoinDebt: z.boolean() }).strict();
const paymentMethodsSchema = z.object({ allowedPaymentTypes: z.array(z.enum(PAYMENT_TYPES)).min(1).max(4) }).strict();
const idParams = z.object({ userId: z.string().min(1) });
const chefStatusSchema = z.object({ chefStatus: z.enum(CHEF_STATUS), chefStatusNote: z.string().max(100).optional() }).strict();
const v2SettingsSchema = z.object({ rescueDiscountMode: z.enum(RESCUE_DISCOUNT_MODES).optional(), expiryDigestHour: z.number().int().min(0).max(23).optional() }).strict().refine((v) => Object.keys(v).length > 0, { message: '至少改一项' });
const CHEF_STATUS_TEXT: Record<string, string> = { OPEN: '火力全开', TIRED_QUICK_ONLY: '有点累·优先快手菜', STRIKE_SWAP: '今日罢工·甩锅掌勺' };

/** 厨房设置与成员：大厨专属，全部强带 req.auth.kitchenId；跨厨房目标一律 404。 */
export function kitchenRoutes(app: FastifyInstance, opts: { prisma: PrismaClient; notify?: NotifyService }): void {
  app.get('/kitchen/status', { preHandler: requireAuth }, async (req) => {
    const kitchen = await opts.prisma.kitchen.findUnique({
      where: { id: req.auth!.kitchenId },
      select: { id: true, name: true, chefStatus: true, chefStatusNote: true, rescueDiscountMode: true, allowCoinDebt: true, expiryDigestHour: true },
    });
    if (!kitchen) throw AppError.notFound('厨房不存在');
    return ok(kitchen);
  });

  /** v6 家庭邀请码（大厨、食客均可取）：没有或已过期就懒生成一个 7 天有效的码；重复调用返回同一个未过期码 */
  app.get('/kitchen/invite', { preHandler: requireAuth }, async (req, reply) => {
    const kitchenId = req.auth!.kitchenId;
    const kitchen = await opts.prisma.kitchen.findUnique({ where: { id: kitchenId }, select: { id: true, name: true, inviteCode: true, inviteExpiresAt: true } });
    if (!kitchen) throw AppError.notFound('厨房不存在');
    if (!inviteIsValid(kitchen)) await opts.prisma.kitchen.update({ where: { id: kitchenId }, data: freshInvite() });
    const after = await opts.prisma.kitchen.findUniqueOrThrow({ where: { id: kitchenId }, select: { name: true, inviteCode: true, inviteExpiresAt: true, _count: { select: { members: true } } } });
    reply.header('cache-control', 'no-store');
    return ok({ kitchenId, kitchenName: after.name, memberCount: after._count.members, inviteCode: after.inviteCode, expiresAt: after.inviteExpiresAt });
  });

  /** v6 重置邀请码：旧码即刻失效（预览与加入都报失效），返回新码与新的 7 天期限 */
  app.post('/kitchen/invite/rotate', { preHandler: requireAuth }, async (req, reply) => {
    const kitchenId = req.auth!.kitchenId;
    const updated = await opts.prisma.kitchen.update({
      where: { id: kitchenId },
      data: freshInvite(),
      select: { name: true, inviteCode: true, inviteExpiresAt: true, _count: { select: { members: true } } },
    });
    reply.header('cache-control', 'no-store');
    return ok({ kitchenId, kitchenName: updated.name, memberCount: updated._count.members, inviteCode: updated.inviteCode, expiresAt: updated.inviteExpiresAt });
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

  /** 🪧 今日营业牌：三态切换；切到「罢工甩锅」异步推送 CHEF_STRIKE_SWAP 呼叫对方接棒。 */
  app.patch('/kitchen/chef-status', { preHandler: requireRole('CHEF') }, async (req) => {
    const body = chefStatusSchema.parse(req.body ?? {});
    const auth = req.auth!;
    const kitchen = await opts.prisma.kitchen.update({
      where: { id: auth.kitchenId },
      data: { chefStatus: body.chefStatus, chefStatusNote: body.chefStatusNote === undefined ? null : body.chefStatusNote.trim() },
      select: { id: true, name: true, chefStatus: true, chefStatusNote: true, rescueDiscountMode: true, allowCoinDebt: true, expiryDigestHour: true },
    });
    if (body.chefStatus === 'STRIKE_SWAP') {
      // 呼叫对方接棒：目标取本厨房除自己外最早加入的成员
      const others = await opts.prisma.kitchenMember.findMany({ where: { kitchenId: auth.kitchenId, userId: { not: auth.userId } }, select: { userId: true }, orderBy: { joinedAt: 'asc' } });
      opts.notify?.notify(
        auth.kitchenId,
        'CHEF_STRIKE_SWAP',
        async () => {
          const me = await opts.prisma.user.findUnique({ where: { id: auth.userId }, select: { nickname: true } });
          return {
            title: '今日罢工·甩锅掌勺',
            text: `${me?.nickname ?? '大厨'} 今日罢工：${kitchen.chefStatusNote || '换你来掌勺吧！'}`,
            payload: { kitchenId: auth.kitchenId, by: auth.userId, chefStatusNote: kitchen.chefStatusNote ?? '' },
          };
        },
        { targetUserId: others[0]?.userId ?? null },
      );
    }
    return ok(kitchen);
  });

  /** v2 设置：冰箱急救区特惠模式 / 每日临期播报时间（东八区 0–23 点） */
  app.patch('/kitchen/settings/v2', { preHandler: requireRole('CHEF') }, async (req) => {
    const body = v2SettingsSchema.parse(req.body ?? {});
    const kitchen = await opts.prisma.kitchen.update({
      where: { id: req.auth!.kitchenId },
      data: { ...(body.rescueDiscountMode ? { rescueDiscountMode: body.rescueDiscountMode } : {}), ...(body.expiryDigestHour !== undefined ? { expiryDigestHour: body.expiryDigestHour } : {}) },
      select: { id: true, rescueDiscountMode: true, expiryDigestHour: true },
    });
    return ok(kitchen);
  });
}
