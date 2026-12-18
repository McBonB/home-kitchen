import type { Prisma, PrismaClient } from '@prisma/client';
import { ERROR_CODES } from '../../../../shared/constants';
import { AppError } from '../../lib/errors';

export const INSUFFICIENT_COINS_MSG = '金币余额不足，先去每日领币再来兑换吧';

export async function listRewards(prisma: PrismaClient, auth: { kitchenId: string; userId: string }, activeOnly: boolean) {
  const [items, member, kitchen] = await Promise.all([
    prisma.rewardItem.findMany({ where: { kitchenId: auth.kitchenId, ...(activeOnly ? { isActive: true } : {}) }, orderBy: [{ isActive: 'desc' }, { coinCost: 'asc' }, { id: 'asc' }] }),
    prisma.kitchenMember.findUnique({ where: { kitchenId_userId: { kitchenId: auth.kitchenId, userId: auth.userId } }, select: { coinBalance: true } }),
    prisma.kitchen.findUnique({ where: { id: auth.kitchenId }, select: { allowCoinDebt: true } }),
  ]);
  return { items, coinBalance: member?.coinBalance ?? 0, allowCoinDebt: kitchen?.allowCoinDebt ?? false };
}

/**
 * 金币兑换特权券（单事务）：原子条件更新防并发透支（未开赊账时余额必须 ≥ coinCost），
 * 重读真实余额后写 RewardRedemption(PENDING) + CoinTransaction(REWARD_REDEEM)。
 */
export async function redeemReward(prisma: PrismaClient, auth: { kitchenId: string; userId: string }, id: string) {
  return prisma.$transaction(async (tx) => {
    const item = await tx.rewardItem.findFirst({ where: { id, kitchenId: auth.kitchenId } });
    if (!item) throw AppError.notFound('特权券不存在');
    if (!item.isActive) throw AppError.validation('该特权券已下架');
    const kitchen = await tx.kitchen.findUnique({ where: { id: auth.kitchenId }, select: { allowCoinDebt: true } });
    const member = await tx.kitchenMember.findUnique({ where: { kitchenId_userId: { kitchenId: auth.kitchenId, userId: auth.userId } } });
    if (!kitchen || !member) throw AppError.notFound('不在该厨房内');
    if (!kitchen.allowCoinDebt) {
      const r = await tx.kitchenMember.updateMany({ where: { id: member.id, coinBalance: { gte: item.coinCost } }, data: { coinBalance: { decrement: item.coinCost } } });
      if (r.count === 0) throw new AppError(ERROR_CODES.INSUFFICIENT_COINS, INSUFFICIENT_COINS_MSG);
    } else {
      await tx.kitchenMember.update({ where: { id: member.id }, data: { coinBalance: { decrement: item.coinCost } } });
    }
    const after = await tx.kitchenMember.findUniqueOrThrow({ where: { id: member.id }, select: { coinBalance: true } });
    const redemption = await tx.rewardRedemption.create({ data: { kitchenId: auth.kitchenId, rewardItemId: item.id, dinerId: auth.userId, status: 'PENDING' } });
    await tx.coinTransaction.create({ data: { kitchenId: auth.kitchenId, userId: auth.userId, delta: -item.coinCost, balanceAfter: after.coinBalance, reason: 'REWARD_REDEEM', refId: redemption.id } });
    return { redemption, rewardTitle: item.title, coinCost: item.coinCost, coinBalance: after.coinBalance };
  });
}

const REDEMPTION_SELECT = {
  id: true, rewardItemId: true, dinerId: true, status: true, verifiedByChefId: true, createdAt: true, usedAt: true,
  rewardItem: { select: { title: true, coinCost: true } },
} as const;

export interface RedemptionView {
  id: string; rewardItemId: string; dinerId: string; status: string; verifiedByChefId: string | null; createdAt: Date; usedAt: Date | null;
  rewardTitle: string; coinCost: number; dinerNickname: string; verifiedByNickname: string | null;
}

/** 食客昵称 / 核销大厨昵称：RewardRedemption 与 User 没有关联，按 id 批量查昵称。 */
async function presentRedemptions(tx: Prisma.TransactionClient | PrismaClient, rows: Array<{ id: string; rewardItemId: string; dinerId: string; status: string; verifiedByChefId: string | null; createdAt: Date; usedAt: Date | null; rewardItem: { title: string; coinCost: number } }>): Promise<RedemptionView[]> {
  const userIds = [...new Set(rows.flatMap((r) => [r.dinerId, r.verifiedByChefId]).filter((x): x is string => !!x))];
  const users = userIds.length ? await tx.user.findMany({ where: { id: { in: userIds } }, select: { id: true, nickname: true } }) : [];
  const nick = new Map(users.map((u) => [u.id, u.nickname ?? '小馆成员']));
  return rows.map((r) => ({
    id: r.id, rewardItemId: r.rewardItemId, dinerId: r.dinerId, status: r.status, verifiedByChefId: r.verifiedByChefId, createdAt: r.createdAt, usedAt: r.usedAt,
    rewardTitle: r.rewardItem.title, coinCost: r.rewardItem.coinCost,
    dinerNickname: nick.get(r.dinerId) ?? '小馆成员', verifiedByNickname: r.verifiedByChefId ? (nick.get(r.verifiedByChefId) ?? null) : null,
  }));
}

export async function listRedemptions(prisma: PrismaClient, auth: { kitchenId: string; userId: string; currentRole: string }, q: { view?: 'mine' | 'all'; status?: 'PENDING' | 'USED' }) {
  const view = q.view ?? 'mine';
  if (view === 'all' && auth.currentRole !== 'CHEF') throw AppError.forbiddenRole('只有大厨能看全部兑换记录');
  const rows = await prisma.rewardRedemption.findMany({
    where: { kitchenId: auth.kitchenId, ...(view === 'mine' ? { dinerId: auth.userId } : {}), ...(q.status ? { status: q.status } : {}) },
    select: REDEMPTION_SELECT,
    orderBy: { createdAt: 'desc' },
  });
  return { items: await presentRedemptions(prisma, rows) };
}

/** 大厨核销：原子条件更新 PENDING→USED；本厨房不存在 404，已核销 409 REWARD_ALREADY_USED。 */
export async function verifyRedemption(prisma: PrismaClient, auth: { kitchenId: string; userId: string }, id: string) {
  return prisma.$transaction(async (tx) => {
    const r = await tx.rewardRedemption.updateMany({ where: { id, kitchenId: auth.kitchenId, status: 'PENDING' }, data: { status: 'USED', verifiedByChefId: auth.userId, usedAt: new Date() } });
    if (r.count === 0) {
      const existing = await tx.rewardRedemption.findFirst({ where: { id, kitchenId: auth.kitchenId }, select: { status: true } });
      if (!existing) throw AppError.notFound('兑换记录不存在');
      throw AppError.conflict('REWARD_ALREADY_USED', '该特权券已核销过啦');
    }
    const row = await tx.rewardRedemption.findUniqueOrThrow({ where: { id }, select: REDEMPTION_SELECT });
    return (await presentRedemptions(tx, [row]))[0];
  });
}
