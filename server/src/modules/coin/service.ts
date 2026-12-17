import type { CoinTransaction, Prisma, PrismaClient } from '@prisma/client';
import { ERROR_CODES } from '../../../../shared/constants';
import { AppError } from '../../lib/errors';
import { shanghaiDateKey } from '../../lib/time';
import { safeJson } from '../menu/view';

export const DAILY_CLAIM_AMOUNT = 1;

type Tx = Prisma.TransactionClient | PrismaClient;

export function isUniqueViolation(e: unknown): boolean {
  return (e as { code?: string } | null)?.code === 'P2002';
}

/** 金币扣减（必须在调用方事务内）：allowCoinDebt=false 且余额不足 → 400 INSUFFICIENT_COINS；写 CoinTransaction(ORDER_PAY)。amount<=0 不动。 */
export async function chargeCoins(tx: Tx, p: { kitchenId: string; userId: string; amount: number; refId: string; allowCoinDebt: boolean; reason?: 'ORDER_PAY' | 'REWARD_REDEEM' | 'CHEF_ADJUST' }): Promise<void> {
  if (p.amount <= 0) return;
  const member = await tx.kitchenMember.findUnique({ where: { kitchenId_userId: { kitchenId: p.kitchenId, userId: p.userId } } });
  if (!member) throw AppError.notFound('成员不存在');
  if (!p.allowCoinDebt && member.coinBalance < p.amount) {
    throw new AppError(ERROR_CODES.INSUFFICIENT_COINS, `金币不足（当前 ${member.coinBalance}，需要 ${p.amount}），且本厨房未开放赊账`);
  }
  const after = member.coinBalance - p.amount;
  await tx.kitchenMember.update({ where: { id: member.id }, data: { coinBalance: after } });
  await tx.coinTransaction.create({ data: { kitchenId: p.kitchenId, userId: p.userId, delta: -p.amount, balanceAfter: after, reason: p.reason ?? 'ORDER_PAY', refId: p.refId } });
}

/** 金币原路退回（幂等：同一 refId 已退过则不再退，防重复退款）。 */
export async function refundCoins(tx: Tx, p: { kitchenId: string; userId: string; amount: number; refId: string }): Promise<boolean> {
  if (p.amount <= 0) return false;
  const dup = await tx.coinTransaction.findFirst({ where: { kitchenId: p.kitchenId, userId: p.userId, reason: 'ORDER_REFUND', refId: p.refId } });
  if (dup) return false;
  const member = await tx.kitchenMember.findUnique({ where: { kitchenId_userId: { kitchenId: p.kitchenId, userId: p.userId } } });
  if (!member) throw AppError.notFound('成员不存在');
  const after = member.coinBalance + p.amount;
  await tx.kitchenMember.update({ where: { id: member.id }, data: { coinBalance: after } });
  await tx.coinTransaction.create({ data: { kitchenId: p.kitchenId, userId: p.userId, delta: p.amount, balanceAfter: after, reason: 'ORDER_REFUND', refId: p.refId } });
  return true;
}

export async function allowCoinDebtOf(tx: Tx, kitchenId: string): Promise<boolean> {
  const k = await tx.kitchen.findUnique({ where: { id: kitchenId }, select: { allowCoinDebt: true } });
  if (!k) throw AppError.notFound('厨房不存在');
  return k.allowCoinDebt;
}

/**
 * 东八区每日领 1 金币：靠 DailyCoinClaim 唯一约束 (kitchenId, userId, claimDate) 防重；重复领取/并发连点捕获 P2002 → 409。
 * now 可注入，便于验证跨东八区自然日可再领。
 */
export async function claimDailyCoin(prisma: PrismaClient, auth: { kitchenId: string; userId: string }, now: Date = new Date()) {
  const claimDate = shanghaiDateKey(now);
  try {
    return await prisma.$transaction(async (tx) => {
      const member = await tx.kitchenMember.findUnique({ where: { kitchenId_userId: { kitchenId: auth.kitchenId, userId: auth.userId } } });
      if (!member) throw AppError.notFound('不在该厨房内');
      await tx.dailyCoinClaim.create({ data: { kitchenId: auth.kitchenId, userId: auth.userId, claimDate, amount: DAILY_CLAIM_AMOUNT } });
      const after = member.coinBalance + DAILY_CLAIM_AMOUNT;
      await tx.kitchenMember.update({ where: { id: member.id }, data: { coinBalance: after } });
      await tx.coinTransaction.create({ data: { kitchenId: auth.kitchenId, userId: auth.userId, delta: DAILY_CLAIM_AMOUNT, balanceAfter: after, reason: 'DAILY_CLAIM' } });
      const kitchen = await tx.kitchen.findUniqueOrThrow({ where: { id: auth.kitchenId }, select: { allowCoinDebt: true } });
      return { claimDate, claimed: true, amount: DAILY_CLAIM_AMOUNT, coinBalance: after, allowCoinDebt: kitchen.allowCoinDebt };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw AppError.conflict(ERROR_CODES.DAILY_COIN_ALREADY_CLAIMED, '今天已经领过金币啦，明天再来');
    throw e;
  }
}

export function presentTx(t: CoinTransaction) {
  return { id: t.id, delta: t.delta, balanceAfter: t.balanceAfter, reason: t.reason, refId: t.refId, createdAt: t.createdAt };
}

export function parseAllowedTypes(raw: string | null | undefined): string[] {
  const v = safeJson<unknown>(raw ?? '[]', []);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}
