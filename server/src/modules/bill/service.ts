import type { PrismaClient, Prisma } from '@prisma/client';
import { ERROR_CODES, INTIMATE_RATIO, PAYMENT_TYPES } from '../../../../shared/constants';
import { AppError } from '../../lib/errors';
import { env } from '../../lib/env';
import type { AuthContext } from '../../plugins/auth';
import type { MergeUpInput, UpdateBillStatusInput } from './schema';
import { assertBaseConserved, computeConvertibleSummary, emptyTypeTotals, formatEquivalent, isIntimateType } from './conversion';
import type { ConvertBillsInput } from './schema';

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
  // v2-02：仅「TA 欠我的」视角补充可合成提示与小票汇总（ payable 视角恒为 null，既有字段不变）
  const extra = view === 'receivable' ? await receivableExtras(prisma, auth, nick) : { convertibleByDiner: null, receiptSummary: null };
  return {
    view,
    pendingSummary,
    summary: pendingSummary,
    ...extra,
    items: rows.map((b) => ({
      ...b,
      dinerNickname: b.dinerId === auth.userId ? '我' : nick.get(b.dinerId) ?? '食客',
      creditorChefNickname: b.creditorChefId === auth.userId ? '我' : b.creditorChefId ? nick.get(b.creditorChefId) ?? '大厨' : null,
      dishSummary: b.order?.items.map((i) => `${i.dishNameSnapshot}×${i.quantity}`).join('、') ?? '',
      orderStatus: b.order?.status ?? null,
      // COIN 账单由系统自动扣缴 / 原路退回，不提供手动核销 / 反选
      canVerify: view === 'receivable' && b.paymentType !== 'COIN' && b.creditorChefId === auth.userId && b.dinerId !== auth.userId && b.status === 'PENDING',
      canUnverify: view === 'receivable' && b.paymentType !== 'COIN' && b.creditorChefId === auth.userId && b.dinerId !== auth.userId && b.status === 'COMPLETED',
      ...presentConvertFlags(view, b, auth.userId),
    })),
  };
}

/**
 * v2-02 换算可用性（与 POST /bills/convert 的换算锁完全一致）：
 * 仅「TA 欠我的」、我是债主、非自欠、PENDING 的亲密账单；且订单已到绝对终态（无订单 / 已开饭 SERVED）。
 * 未锁定时给 convertLockedReason 供前端提示；payable 视角一律 false / null。
 */
export function presentConvertFlags(view: BillView, b: { orderId: string | null; orderStatus?: string | null; order?: { status: string } | null; paymentType: string; amount: number; status: string; creditorChefId: string | null; dinerId: string }, userId: string) {
  const eligible = view === 'receivable' && b.status === 'PENDING' && isIntimateType(b.paymentType) && b.creditorChefId === userId && b.dinerId !== userId;
  const locked = isBillConvertLocked(b.order !== undefined ? b : { orderId: b.orderId, order: b.orderStatus == null ? null : { status: b.orderStatus } });
  return {
    canSplit: eligible && locked && b.paymentType !== 'HUG',
    canPartialComplete: eligible && locked && b.amount >= 2,
    convertLockedReason: eligible && !locked ? CONVERT_LOCKED_MSG : null,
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

export const COIN_BILL_MANUAL_FORBIDDEN = '金币账单由系统自动扣缴，无需手动核销';

/**
 * 核销 / 反选：PENDING ↔ COMPLETED；VOIDED / CONVERTED 一律 400；跨厨房 404。
 * 顺序有讲究：① 防自销账 / 越权校验必须先于「同状态幂等返回」，否则同厨房第三人或食客能用相同状态绕过 403 读到账单；
 * ② COIN 账单禁止人工改状态（金币下单已自动扣缴、撤单 / 改判自动原路退回）。
 */
export async function updateBillStatus(prisma: PrismaClient, auth: AuthContext, billId: string, input: UpdateBillStatusInput) {
  const bill = await prisma.customerBill.findFirst({
    where: { id: billId, kitchenId: auth.kitchenId },
    include: { order: { select: { items: { select: { dishNameSnapshot: true, quantity: true } } } } },
  });
  if (!bill) throw AppError.notFound('账单不存在');
  if (bill.status === 'VOIDED' || bill.status === 'CONVERTED') throw AppError.validation(`账单已${bill.status === 'VOIDED' ? '作废' : '换算'}，不能再改状态`);
  assertBillVerifyAllowed(auth.userId, bill);
  if (bill.paymentType === 'COIN') throw AppError.validation(COIN_BILL_MANUAL_FORBIDDEN);
  if (bill.status === input.status) return presentBill(bill);
  const data = input.status === 'COMPLETED' ? { status: 'COMPLETED', completedByChefId: auth.userId, completedAt: new Date() } : { status: 'PENDING', completedByChefId: null, completedAt: null };
  const { count } = await prisma.customerBill.updateMany({ where: { id: bill.id, kitchenId: auth.kitchenId, status: bill.status }, data });
  if (count !== 1) throw AppError.validation('账单状态已变化，请刷新后重试');
  return presentBill({ ...bill, ...data });
}

export function presentBill(b: { id: string; orderId: string | null; dinerId: string; creditorChefId: string | null; paymentType: string; amount: number; status: string; remark: string | null; assignedByChefId: string | null; completedByChefId: string | null; completedAt: Date | null; createdAt: Date; dishSummary?: string; order?: { items: Array<{ dishNameSnapshot: string; quantity: number }> } | null }) {
  return {
    id: b.id, orderId: b.orderId, dinerId: b.dinerId, creditorChefId: b.creditorChefId, paymentType: b.paymentType, amount: b.amount, status: b.status,
    remark: b.remark, assignedByChefId: b.assignedByChefId, completedByChefId: b.completedByChefId, completedAt: b.completedAt, createdAt: b.createdAt,
    dishSummary: b.dishSummary ?? dishSummaryOf(b),
  };
}

export type Tx = Prisma.TransactionClient;
export type BillRow = Prisma.CustomerBillGetPayload<{}>;

const billOrderInclude = { order: { select: { items: { select: { dishNameSnapshot: true, quantity: true } } } } } satisfies Prisma.CustomerBillInclude;
/** 账单 + 订单状态（换算锁判定用） */
const billWithOrderStatusInclude = { order: { select: { status: true, items: { select: { dishNameSnapshot: true, quantity: true } } } } } satisfies Prisma.CustomerBillInclude;
type BillWithOrderStatus = Prisma.CustomerBillGetPayload<{ include: typeof billWithOrderStatusInclude }>;

/** 订单绝对终态：已开饭后大厨与食客均不可再加菜 / 撤单，账单金额从此刻起不再变化（COOKING 大厨仍可兜底取消，故不算）。 */
export const LOCKED_ORDER_STATUSES = ['SERVED'] as const;
export const CONVERT_LOCKED_MSG = '订单已开饭后才可合成/拆分/部分核销账单';

/**
 * 换算锁：只有「无订单账单」或「关联订单已开饭（SERVED）」的账单才能参与合成 / 拆分 / 部分核销。
 * 根因：PENDING / PREPARING / COOKING（大厨仍可兜底取消）以及 CANCELLED 订单账单金额仍可能变化，提前换算会让后续账目不守恒。
 */
export function isBillConvertLocked(b: { orderId: string | null; order?: { status: string } | null }): boolean {
  if (b.orderId === null) return true;
  return !!b.order && (LOCKED_ORDER_STATUSES as readonly string[]).includes(b.order.status);
}

/** 已加载订单状态的账单若未锁定 → 400 VALIDATION_ERROR（不带订单关系的一律视为未锁定）。 */
function assertBillConvertLocked(b: BillWithOrderStatus): void {
  if (!isBillConvertLocked(b)) throw AppError.validation(CONVERT_LOCKED_MSG);
}

async function findBillInKitchenWithOrder(prisma: PrismaClient | Tx, auth: AuthContext, billId: string): Promise<BillWithOrderStatus> {
  const bill = await prisma.customerBill.findFirst({ where: { id: billId, kitchenId: auth.kitchenId }, include: billWithOrderStatusInclude });
  if (!bill) throw AppError.notFound('账单不存在');
  return bill;
}

export function dishSummaryOf(b: { order?: { items: Array<{ dishNameSnapshot: string; quantity: number }> } | null }): string {
  return b.order?.items.map((i) => `${i.dishNameSnapshot}×${i.quantity}`).join('、') ?? '';
}

/** 只认本厨房的账单；跨厨房 / 不存在一律 404。 */
export async function findBillInKitchen(prisma: PrismaClient | Tx, auth: AuthContext, billId: string): Promise<BillRow> {
  const bill = await prisma.customerBill.findFirst({ where: { id: billId, kitchenId: auth.kitchenId } });
  if (!bill) throw AppError.notFound('账单不存在');
  return bill;
}

const selfBillError = () => new AppError(ERROR_CODES.FORBIDDEN_SELF_BILL_VERIFY, '不能给自己换账单：这笔是你欠的，只能由收账大厨来合成/拆分/核销');

/** 可合成提示 + 小票汇总：只统计本厨房、我是债主、欠账人不是我自己、PENDING 的亲密账单。 */
async function receivableExtras(prisma: PrismaClient, auth: AuthContext, nick: ReadonlyMap<string, string | null>) {
  const selfOk = env.devAllowSelfVerify;
  const pending = await prisma.customerBill.findMany({
    where: { kitchenId: auth.kitchenId, creditorChefId: auth.userId, status: 'PENDING', paymentType: { in: ['HUG', 'KISS', 'SLEEP'] } },
    include: { ...billOrderInclude, order: { select: { status: true, items: { select: { dishNameSnapshot: true, quantity: true } } } } },
    orderBy: { createdAt: 'asc' },
  });
  // 小票汇总：本厨房 + 我是债主 + 非自欠（DEV_ALLOW_SELF_VERIFY 时放行本地单号）的 PENDING 亲密账单
  const bills = pending.filter((b) => selfOk || b.dinerId !== auth.userId);
  // 可合成提示：只算已锁定（无订单 / 订单 SERVED）的账单，与 POST /bills/convert 的换算锁一致
  const convertible = computeConvertibleSummary(bills.filter(isBillConvertLocked));
  const nameOf = (id: string) => (id === auth.userId ? '我' : nick.get(id) ?? '食客');
  const kitchen = await prisma.kitchen.findUnique({ where: { id: auth.kitchenId }, select: { name: true } });
  const byDiner = new Map<string, typeof bills>();
  for (const b of bills) byDiner.set(b.dinerId, [...(byDiner.get(b.dinerId) ?? []), b]);
  // 小票按全部待核销亲密账单汇总（欠账事实不因订单是否锁定而改变）；可合成提示只看已锁定账单
  const receiptConvertible = computeConvertibleSummary(bills);
  const diners = [...byDiner.entries()].map(([dinerId, list]) => {
    const totals = emptyTypeTotals();
    for (const b of list) totals[b.paymentType] += b.amount;
    const conv = receiptConvertible.find((c) => c.dinerId === dinerId)!;
    return {
      dinerId,
      nickname: nameOf(dinerId),
      hug: totals.HUG, kiss: totals.KISS, sleep: totals.SLEEP,
      base: conv.base,
      equivalentText: conv.equivalentText,
      lines: list.map((b) => ({ billId: b.id, paymentType: b.paymentType, amount: b.amount, remark: b.remark, createdAt: b.createdAt, dishSummary: dishSummaryOf(b) })),
    };
  });
  const total = emptyTypeTotals();
  for (const b of bills) total[b.paymentType] += b.amount;
  return {
    convertibleByDiner: convertible.map((c) => ({ ...c, nickname: nameOf(c.dinerId) })),
    receiptSummary: {
      kitchenName: kitchen?.name ?? '私家小馆',
      exportedAt: new Date().toISOString(),
      hug: total.HUG, kiss: total.KISS, sleep: total.SLEEP,
      base: receiptConvertible.reduce((n, c) => n + c.base, 0),
      equivalentText: formatEquivalent(receiptConvertible.reduce((n, c) => n + c.base, 0)),
      diners,
    },
  };
}

/** 并发防重转：原账单必须是 PENDING 才能置 CONVERTED；落空说明已被并发改走，回滚并 409（防并发双倍印钱）。 */
async function claimSources(tx: Tx, kitchenId: string, ids: string[]): Promise<void> {
  const { count } = await tx.customerBill.updateMany({ where: { id: { in: ids }, kitchenId, status: 'PENDING' }, data: { status: 'CONVERTED' } });
  if (count !== ids.length) throw AppError.conflict(ERROR_CODES.IDEMPOTENCY_CONFLICT, '账单状态刚被改过，请刷新后重试');
}

/** POST /bills/convert 统一入口：三种动作都强带 kitchenId、防自销账、守恒断言、并发条件更新。 */
export async function convertBills(prisma: PrismaClient, auth: AuthContext, input: ConvertBillsInput): Promise<ConvertResult> {
  if (input.action === 'MERGE_UP') return mergeUp(prisma, auth, input);
  if (input.action === 'SPLIT_DOWN') return splitDown(prisma, auth, input);
  return partialComplete(prisma, auth, input);
}

export interface ConvertResult {
  action: ConvertBillsInput['action'];
  conversionId: string;
  sourceBillIds: string[];
  targetBillIds: string[];
  base: number;
  bills: ReturnType<typeof presentBill>[];
}

async function mergeUp(prisma: PrismaClient, auth: AuthContext, input: MergeUpInput): Promise<ConvertResult> {
  if (!env.devAllowSelfVerify && auth.userId === input.dinerId) throw selfBillError();
  const targetCount = input.targetCount ?? 1;
  const toType = input.fromType === 'HUG' ? 'KISS' : 'SLEEP';
  const needed = INTIMATE_RATIO * targetCount;
  return prisma.$transaction(async (tx) => {
    let candidates = await tx.customerBill.findMany({
      where: { kitchenId: auth.kitchenId, dinerId: input.dinerId, creditorChefId: auth.userId, status: 'PENDING', paymentType: input.fromType },
      include: billWithOrderStatusInclude,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    if (input.billIds) {
      const wanted = new Set(input.billIds);
      const specified = await tx.customerBill.findMany({ where: { id: { in: [...wanted] }, kitchenId: auth.kitchenId }, include: billWithOrderStatusInclude });
      if (specified.length !== wanted.size) throw AppError.notFound('账单不存在');
      for (const b of specified) {
        if (!isIntimateType(b.paymentType)) throw AppError.validation(COIN_BILL_MANUAL_FORBIDDEN);
        if (!env.devAllowSelfVerify && b.dinerId === auth.userId) throw selfBillError();
        if (b.creditorChefId !== auth.userId || b.dinerId !== input.dinerId) throw AppError.forbiddenRole('只能合成你自己收账的账单');
        if (b.paymentType !== input.fromType) throw AppError.validation(`账单不是 ${input.fromType} 类型，不能一起凑单`);
        if (b.status !== 'PENDING') throw AppError.validation('只有待核销的账单才能合成');
        // 换算锁：订单还没开饭 → 仍可加菜 / 撤单，禁止提前合成
        assertBillConvertLocked(b);
      }
      candidates = candidates.filter((c) => wanted.has(c.id));
    }
    // 自动凑单同样只从已锁定（无订单 / 订单 SERVED）的账单里挑
    const skippedUnlocked = candidates.filter((c) => !isBillConvertLocked(c)).length;
    const lockedCandidates = candidates.filter(isBillConvertLocked);
    const selected: BillRow[] = [];
    let acc = 0;
    for (const b of lockedCandidates) {
      if (acc >= needed) break;
      selected.push(b);
      acc += b.amount;
    }
    if (acc < needed) {
      if (skippedUnlocked > 0) {
        // 有同类型待核销账单、但订单尚未开饭被换算锁拦下 → 明确告诉大厨为什么凑不够
        throw new AppError(ERROR_CODES.INSUFFICIENT_PENDING_BILLS, `${CONVERT_LOCKED_MSG}（有 ${skippedUnlocked} 条${PAYMENT_LABEL_CN[input.fromType]}账单的订单还没开饭，暂不能合成）`);
      }
      // 这位欠账人名下有同类型的待核销账单、但债主不是我 → 第三人伸手别人的应收，403
      const others = await tx.customerBill.count({ where: { kitchenId: auth.kitchenId, dinerId: input.dinerId, status: 'PENDING', paymentType: input.fromType, creditorChefId: { not: auth.userId } } });
      if (others > 0) throw AppError.forbiddenRole('这些账单的收账大厨不是你，不能替别人合成');
      throw new AppError(ERROR_CODES.INSUFFICIENT_PENDING_BILLS, `待核销的${PAYMENT_LABEL_CN[input.fromType]}不足 ${needed} 个，暂时合成不了`);
    }
    const remainder = acc - needed;
    const orderIds = [...new Set(selected.map((b) => b.orderId).filter((x): x is string => !!x))];
    const orderId = orderIds.length === 1 ? orderIds[0] : null;
    const targets = [{ paymentType: toType, amount: targetCount, orderId }, ...(remainder > 0 ? [{ paymentType: input.fromType, amount: remainder, orderId: selected[selected.length - 1].orderId }] : [])];
    const base = assertBaseConserved(selected, targets);
    await claimSources(tx, auth.kitchenId, selected.map((b) => b.id));
    const remark = `由 ${selected.length} 条${PAYMENT_LABEL_CN[input.fromType]}账单合成`;
    // 新账单的菜名摘要沿用来源订单（按 orderId 归并）
    const dishByOrder = new Map<string | null, string>();
    for (const b of candidates) if (b.order) dishByOrder.set(b.orderId, [dishByOrder.get(b.orderId), dishSummaryOf(b)].filter(Boolean).join('、'));
    const created: BillRow[] = [];
    for (const [i, t] of targets.entries()) {
      created.push(await tx.customerBill.create({ data: { kitchenId: auth.kitchenId, orderId: t.orderId, dinerId: input.dinerId, creditorChefId: auth.userId, paymentType: t.paymentType, amount: t.amount, status: 'PENDING', remark: i === 0 ? remark : `${remark}，找零` } }));
    }
    const conv = await tx.billConversion.create({ data: { kitchenId: auth.kitchenId, operatorChefId: auth.userId, action: 'MERGE_UP', sourceBillIds: JSON.stringify(selected.map((b) => b.id)), targetBillIds: JSON.stringify(created.map((b) => b.id)) } });
    const dishOf = (b: BillRow) => (b.orderId === null ? '' : dishByOrder.get(b.orderId) ?? '');
    return { action: 'MERGE_UP', conversionId: conv.id, sourceBillIds: selected.map((b) => b.id), targetBillIds: created.map((b) => b.id), base, bills: created.map((b) => presentBill({ ...b, dishSummary: dishOf(b) })) };
  });
}

async function splitDown(prisma: PrismaClient, auth: AuthContext, input: Extract<ConvertBillsInput, { action: 'SPLIT_DOWN' }>): Promise<ConvertResult> {
  const splitCount = input.splitCount ?? 1;
  // 来源账单的订单状态校验放在事务内读取，消除「事务外读状态 → 事务内换算」之间的并发窗口
  return prisma.$transaction(async (tx) => {
    const found = await findBillInKitchenWithOrder(tx, auth, input.billId);
    assertBillVerifyAllowed(auth.userId, found);
    assertBillConvertLocked(found);
    const bill: BillRow = found;
    if (!isIntimateType(bill.paymentType)) throw AppError.validation(COIN_BILL_MANUAL_FORBIDDEN);
    if (bill.status !== 'PENDING') throw AppError.validation(`账单已${bill.status === 'CONVERTED' ? '换算' : bill.status === 'VOIDED' ? '作废' : '完成'}，不能再拆分`);
    if (bill.paymentType === 'HUG') throw AppError.validation('拥抱已经是最小单位，不能再往下拆');
    const toType = bill.paymentType === 'SLEEP' ? 'KISS' : 'HUG';
    if (splitCount > bill.amount) throw AppError.validation(`最多只能拆 ${bill.amount} 个`);
    const rest = bill.amount - splitCount;
    const plan = [{ paymentType: toType, amount: INTIMATE_RATIO * splitCount, orderId: bill.orderId }, ...(rest > 0 ? [{ paymentType: bill.paymentType, amount: rest, orderId: bill.orderId }] : [])];
    const base = assertBaseConserved([bill], plan);
    await claimSources(tx, auth.kitchenId, [bill.id]);
    const created = await createTargets(tx, auth, bill, plan);
    const conv = await tx.billConversion.create({ data: { kitchenId: auth.kitchenId, operatorChefId: auth.userId, action: 'SPLIT_DOWN', sourceBillIds: JSON.stringify([bill.id]), targetBillIds: JSON.stringify(created.map((b) => b.id)) } });
    const dish = dishSummaryOf(found);
    return { action: 'SPLIT_DOWN', conversionId: conv.id, sourceBillIds: [bill.id], targetBillIds: created.map((b) => b.id), base, bills: created.map((b) => presentBill({ ...b, order: found.order })) };
  });
}

async function partialComplete(prisma: PrismaClient, auth: AuthContext, input: Extract<ConvertBillsInput, { action: 'PARTIAL_COMPLETE' }>): Promise<ConvertResult> {
  // 来源账单的订单状态校验放在事务内读取，消除「事务外读状态 → 事务内换算」之间的并发窗口
  return prisma.$transaction(async (tx) => {
    const found = await findBillInKitchenWithOrder(tx, auth, input.billId);
    assertBillVerifyAllowed(auth.userId, found);
    assertBillConvertLocked(found);
    const bill: BillRow = found;
    if (!isIntimateType(bill.paymentType)) throw AppError.validation(COIN_BILL_MANUAL_FORBIDDEN);
    if (bill.status !== 'PENDING') throw AppError.validation(`账单已${bill.status === 'CONVERTED' ? '换算' : bill.status === 'VOIDED' ? '作废' : '完成'}，不能再部分核销`);
    if (bill.amount < 2) throw AppError.validation('数量为 1 的账单没有可拆分的余量，请直接核销');
    if (input.completeAmount >= bill.amount) throw AppError.validation(`本次核销数量必须小于 ${bill.amount}，要全部核销请直接勾选`);
    const rest = bill.amount - input.completeAmount;
    const now = new Date();
    const plan = [
      { paymentType: bill.paymentType, amount: input.completeAmount, orderId: bill.orderId, status: 'COMPLETED', completedByChefId: auth.userId, completedAt: now },
      { paymentType: bill.paymentType, amount: rest, orderId: bill.orderId, status: 'PENDING' },
    ];
    const remark = `原单 ${bill.amount} ${PAYMENT_LABEL_CN[bill.paymentType]}，部分核销 ${input.completeAmount}`;
    const base = assertBaseConserved([bill], plan);
    await claimSources(tx, auth.kitchenId, [bill.id]);
    const created: BillRow[] = [];
    for (const t of plan) {
      created.push(await tx.customerBill.create({ data: { kitchenId: auth.kitchenId, orderId: t.orderId, dinerId: bill.dinerId, creditorChefId: auth.userId, paymentType: t.paymentType, amount: t.amount, status: t.status, remark, ...(t.completedByChefId ? { completedByChefId: t.completedByChefId, completedAt: t.completedAt } : {}) } }));
    }
    const conv = await tx.billConversion.create({ data: { kitchenId: auth.kitchenId, operatorChefId: auth.userId, action: 'PARTIAL_COMPLETE', sourceBillIds: JSON.stringify([bill.id]), targetBillIds: JSON.stringify(created.map((b) => b.id)) } });
    return { action: 'PARTIAL_COMPLETE', conversionId: conv.id, sourceBillIds: [bill.id], targetBillIds: created.map((b) => b.id), base, bills: created.map((b) => presentBill({ ...b, order: found.order })) };
  });
}

async function createTargets(tx: Tx, auth: AuthContext, src: BillRow, plan: Array<{ paymentType: string; amount: number; orderId: string | null }>): Promise<BillRow[]> {
  const created: BillRow[] = [];
  for (const t of plan) {
    created.push(await tx.customerBill.create({ data: { kitchenId: auth.kitchenId, orderId: t.orderId, dinerId: src.dinerId, creditorChefId: auth.userId, paymentType: t.paymentType, amount: t.amount, status: 'PENDING', remark: src.remark } }));
  }
  return created;
}

const PAYMENT_LABEL_CN: Record<string, string> = { HUG: '拥抱', KISS: '亲吻', SLEEP: '睡觉', COIN: '金币' };
