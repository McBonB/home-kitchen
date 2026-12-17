import type { PrismaClient } from '@prisma/client';
import { ERROR_CODES, PAYMENT_TYPES } from '../../../../shared/constants';
import { AppError } from '../../lib/errors';
import { env } from '../../lib/env';
import type { AuthContext } from '../../plugins/auth';
import type { UpdateBillStatusInput } from './schema';

type PaymentType = (typeof PAYMENT_TYPES)[number];
export type BillView = 'receivable' | 'payable';

export function emptyPendingSummary(): Record<PaymentType, number> {
  return Object.fromEntries(PAYMENT_TYPES.map((t) => [t, 0])) as Record<PaymentType, number>;
}

/** 双视角账单：receivable=本厨房 creditorChefId=我（TA 欠我的，可核销）；payable=dinerId=我（我欠 TA 的，只读）。 */
export async function listBills(prisma: PrismaClient, auth: AuthContext, q: { view?: BillView; status?: 'PENDING' | 'COMPLETED' }) {
  const view = q.view ?? (auth.currentRole === 'CHEF' ? 'receivable' : 'payable');
  const base = { kitchenId: auth.kitchenId, status: { not: 'VOIDED' as const } };
  const where = view === 'receivable' ? { ...base, creditorChefId: auth.userId } : { ...base, dinerId: auth.userId };
  const [rows, pendingRows] = await Promise.all([
    prisma.customerBill.findMany({
      where: q.status ? { ...where, status: q.status } : where,
      include: { order: { select: { id: true, mealType: true, status: true, items: { select: { dishNameSnapshot: true, quantity: true } } } } },
      orderBy: { createdAt: 'desc' },
      take: 200,
    }),
    prisma.customerBill.groupBy({
      by: ['paymentType'],
      where: { ...where, status: 'PENDING' },
      _sum: { amount: true },
    }),
  ]);
  const people = [...new Set(rows.flatMap((b) => [b.dinerId, b.creditorChefId]).filter((x): x is string => !!x))];
  const users = people.length ? await prisma.user.findMany({ where: { id: { in: people } }, select: { id: true, nickname: true } }) : [];
  const nick = new Map(users.map((u) => [u.id, u.nickname]));
  const pendingSummary = emptyPendingSummary();
  for (const g of pendingRows) {
    if ((PAYMENT_TYPES as readonly string[]).includes(g.paymentType)) pendingSummary[g.paymentType as PaymentType] = g._sum.amount ?? 0;
  }
  return {
    view,
    pendingSummary,
    summary: pendingSummary,
    items: rows.map((b) => ({
      ...b,
      dinerNickname: b.dinerId === auth.userId ? '我' : nick.get(b.dinerId) ?? '食客',
      creditorChefNickname: b.creditorChefId === auth.userId ? '我' : b.creditorChefId ? nick.get(b.creditorChefId) ?? '大厨' : null,
      dishSummary: b.order?.items.map((i) => `${i.dishNameSnapshot}×${i.quantity}`).join('、') ?? '',
      orderStatus: b.order?.status ?? null,
      canVerify: view === 'receivable' && b.creditorChefId === auth.userId && b.dinerId !== auth.userId && b.status === 'PENDING',
      canUnverify: view === 'receivable' && b.creditorChefId === auth.userId && b.status === 'COMPLETED',
    })),
  };
}

export type BillForVerify = { id: string; kitchenId: string; orderId: string | null; dinerId: string; creditorChefId: string | null; status: string; amount: number; paymentType: string };

/**
 * 防自销账铁律：除非 DEV_ALLOW_SELF_VERIFY=true，必须 operatorId === bill.creditorChefId && operatorId !== bill.dinerId。
 * - 自己欠的（哪怕已切到大厨视角）→ 403 FORBIDDEN_SELF_BILL_VERIFY
 * - 未接单（creditorChefId 为空）→ 400；不是收账大厨的第三人 → 403 FORBIDDEN_ROLE
 */
export function assertBillVerifyAllowed(operatorId: string, bill: BillForVerify): void {
  if (env.devAllowSelfVerify) return;
  if (operatorId === bill.dinerId) {
    throw new AppError(ERROR_CODES.FORBIDDEN_SELF_BILL_VERIFY, '不能给自己销账：这笔是你欠的，只能由收账大厨勾选');
  }
  if (!bill.creditorChefId) throw AppError.validation('该账单还没有收账大厨（订单未接单），不能核销');
  if (operatorId !== bill.creditorChefId) throw AppError.forbiddenRole('只有接单的收账大厨能核销这笔账单');
}

/** 核销 / 反选：PENDING ↔ COMPLETED；VOIDED / CONVERTED 一律 400；跨厨房 404。 */
export async function updateBillStatus(prisma: PrismaClient, auth: AuthContext, billId: string, input: UpdateBillStatusInput) {
  const bill = await prisma.customerBill.findFirst({
    where: { id: billId, kitchenId: auth.kitchenId },
    include: { order: { select: { items: { select: { dishNameSnapshot: true, quantity: true } } } } },
  });
  if (!bill) throw AppError.notFound('账单不存在');
  if (bill.status === 'VOIDED' || bill.status === 'CONVERTED') throw AppError.validation(`账单已${bill.status === 'VOIDED' ? '作废' : '换算'}，不能再改状态`);
  if (bill.status === input.status) return presentBill(bill);
  assertBillVerifyAllowed(auth.userId, bill);
  const data = input.status === 'COMPLETED' ? { status: 'COMPLETED', completedByChefId: auth.userId, completedAt: new Date() } : { status: 'PENDING', completedByChefId: null, completedAt: null };
  const { count } = await prisma.customerBill.updateMany({ where: { id: bill.id, kitchenId: auth.kitchenId, status: bill.status }, data });
  if (count !== 1) throw AppError.validation('账单状态已变化，请刷新后重试');
  return presentBill({ ...bill, ...data });
}

export function presentBill(b: { id: string; orderId: string | null; dinerId: string; creditorChefId: string | null; paymentType: string; amount: number; status: string; remark: string | null; assignedByChefId: string | null; completedByChefId: string | null; completedAt: Date | null; createdAt: Date; order?: { items: Array<{ dishNameSnapshot: string; quantity: number }> } | null }) {
  return {
    id: b.id, orderId: b.orderId, dinerId: b.dinerId, creditorChefId: b.creditorChefId, paymentType: b.paymentType, amount: b.amount, status: b.status,
    remark: b.remark, assignedByChefId: b.assignedByChefId, completedByChefId: b.completedByChefId, completedAt: b.completedAt, createdAt: b.createdAt,
    dishSummary: b.order?.items.map((i) => `${i.dishNameSnapshot}×${i.quantity}`).join('、') ?? '',
  };
}
