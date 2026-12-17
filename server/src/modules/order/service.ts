import { Prisma, PrismaClient } from '@prisma/client';
import { ERROR_CODES, ORDER_FLOW, PAYMENT_TYPES, type OrderStatus, type PaymentType } from '../../../../shared/constants';
import { AppError } from '../../lib/errors';
import type { AuthContext } from '../../plugins/auth';
import type { NotifyService } from '../notify/service';
import { getActiveInventoryMap } from '../inventory/service';
import { allowCoinDebtOf, chargeCoins, parseAllowedTypes, refundCoins } from '../coin/service';
import { assertBillVerifyAllowed } from '../bill/service';
import { safeJson } from '../menu/view';
import type { addOrderItemsSchema, createOrderSchema, reassignBillSchema } from './schema';

type CreateOrderInput = ReturnType<typeof createOrderSchema.parse>;
type AddItemsInput = ReturnType<typeof addOrderItemsSchema.parse>;
type ReassignInput = ReturnType<typeof reassignBillSchema.parse>;
type Tx = Prisma.TransactionClient;
type ItemInput = CreateOrderInput['items'][number];

const itemInclude: Prisma.OrderInclude = { items: true };
const ADDABLE_STATUS = new Set(['PENDING', 'PREPARING']);

export const STATUS_LABEL: Record<string, string> = {
  PENDING: '待接单', PREPARING: '备菜中', COOKING: '烹饪中', SERVED: '已开饭', CANCELLED: '已取消',
};
export const PAYMENT_LABEL: Record<string, string> = { COIN: '金币', HUG: '拥抱', KISS: '亲吻', SLEEP: '睡觉' };

export function assertDishesBelongToKitchen<T extends { id: string; kitchenId: string }>(found: T[], requestedIds: string[]): void {
  const have = new Set(found.map((d) => d.id));
  if (requestedIds.some((id) => !have.has(id))) {
    // 不属于本厨房 / 已下架的菜品一律 404（不泄露其他厨房是否存在该菜品）
    throw AppError.notFound('菜品不存在或已下架');
  }
}

/** 规范化下单载荷（餐次 / 备注 / 菜品·份数·口味·单品备注），用于幂等键「同键必须同体」比对。 */
export function normalizeOrderPayload(p: {
  mealType?: string;
  note?: string | null;
  items: Array<{ dishId: string; quantity: number; tasteTags?: string[]; itemNote?: string | null }>;
}): string {
  const items = p.items.map((i) => ({
    dishId: i.dishId,
    quantity: i.quantity,
    tasteTags: [...(i.tasteTags ?? [])],
    itemNote: i.itemNote ?? '',
  }));
  // 同一组菜不分先后顺序（连续点两下同一道菜与一次点两份视为不同：份数不同）；按内容排序后比对
  items.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return JSON.stringify({ mealType: p.mealType ?? 'DINNER', note: p.note ?? '', items });
}

type PayloadShape = {
  mealType: string; note: string | null;
  items: Array<{ dishId: string; quantity: number; tasteTags: string; itemNote: string | null }>;
};

/** 已落库订单的规范化载荷（与 normalizeOrderPayload 同一口径）。 */
function payloadOfOrder(o: PayloadShape): string {
  return normalizeOrderPayload({
    mealType: o.mealType,
    note: o.note,
    items: o.items.map((it) => ({ dishId: it.dishId, quantity: it.quantity, tasteTags: safeJson<string[]>(it.tasteTags, []), itemNote: it.itemNote })),
  });
}

/** 同键：必须是同一食客、同一厨房、同一载荷；否则 409（别人/别厨房复用，或同键改了内容）。 */
function replayOrConflict(auth: AuthContext, input: CreateOrderInput, existing: PayloadShape & { id: string; kitchenId: string; dinerId: string }) {
  if (existing.kitchenId !== auth.kitchenId || existing.dinerId !== auth.userId) {
    throw AppError.conflict(ERROR_CODES.IDEMPOTENCY_CONFLICT, '幂等键已被使用');
  }
  if (payloadOfOrder(existing) !== normalizeOrderPayload(input)) {
    throw AppError.conflict(ERROR_CODES.IDEMPOTENCY_CONFLICT, '幂等键已用于另一次下单，请换新键重试');
  }
  return { order: existing, replayed: true };
}

async function memberOf(tx: Tx, auth: AuthContext) {
  const member = await tx.kitchenMember.findUnique({ where: { kitchenId_userId: { kitchenId: auth.kitchenId, userId: auth.userId } } });
  if (!member) throw AppError.unauthorized('不在该厨房内');
  return member;
}

/** 强校验：所选支付方式必须在该食客 allowedPaymentTypes 内，否则 400 VALIDATION_ERROR。 */
async function assertPaymentTypeAllowed(tx: Tx, auth: AuthContext, paymentType: string): Promise<void> {
  const member = await memberOf(tx, auth);
  const allowed = parseAllowedTypes(member.allowedPaymentTypes);
  if (!allowed.includes(paymentType)) {
    throw AppError.validation(`大厨没有开放「${PAYMENT_LABEL[paymentType] ?? paymentType}」支付方式给你`, { allowedPaymentTypes: allowed });
  }
}

async function loadDishes(tx: Tx, auth: AuthContext, items: ItemInput[]) {
  const dishIds = [...new Set(items.map((i) => i.dishId))];
  const dishes = await tx.dish.findMany({ where: { id: { in: dishIds }, kitchenId: auth.kitchenId, isActive: true } });
  assertDishesBelongToKitchen(dishes, dishIds);
  return new Map(dishes.map((d) => [d.id, d]));
}

type ItemCreate = Omit<Prisma.OrderItemCreateWithoutOrderInput, 'dish'> & { dishId: string };
function itemCreateData(byId: Awaited<ReturnType<typeof loadDishes>>, items: ItemInput[], paymentType: string): ItemCreate[] {
  return items.map((i) => {
    const d = byId.get(i.dishId)!;
    return {
      dishId: d.id,
      dishNameSnapshot: d.name,
      paymentTypeSnapshot: paymentType,
      unitPriceSnapshot: d.defaultPrice,
      quantity: i.quantity,
      tasteTags: JSON.stringify(i.tasteTags),
      itemNote: i.itemNote,
    };
  });
}

/** 在事务内建本单账单：COIN 先查赊账规则再扣币并直落 COMPLETED；其余落 PENDING；creditorChefId 待接单回填。 */
async function createBillInTx(tx: Tx, p: { kitchenId: string; dinerId: string; orderId: string; paymentType: string; amount: number; allowCoinDebt: boolean; assignedByChefId?: string; creditorChefId?: string | null; remark?: string | null }): Promise<string> {
  const bill = await tx.customerBill.create({
    data: {
      kitchenId: p.kitchenId,
      orderId: p.orderId,
      dinerId: p.dinerId,
      creditorChefId: p.creditorChefId ?? null,
      assignedByChefId: p.assignedByChefId ?? null,
      remark: p.remark ?? null,
      paymentType: p.paymentType,
      amount: p.amount,
      status: p.paymentType === 'COIN' ? 'COMPLETED' : 'PENDING',
    },
  });
  if (p.paymentType === 'COIN') {
    await chargeCoins(tx, { kitchenId: p.kitchenId, userId: p.dinerId, amount: p.amount, refId: bill.id, allowCoinDebt: p.allowCoinDebt });
  }
  return bill.id;
}

/**
 * 作废账单并原路退回金币（撤单 / 改判共用）。
 * 双保险：凡非 VOIDED 且 paymentType=COIN 且 amount>0 的账单，作废时一律触发幂等退币（不靠 status 是否恰为 COMPLETED），绝不吞币；退款按 bill.id 幂等，防重复。
 */
export async function voidBillWithRefund(tx: Tx, bill: { id: string; kitchenId: string; dinerId: string; paymentType: string; amount: number; status: string }): Promise<boolean> {
  if (bill.status === 'VOIDED') return false;
  const { count } = await tx.customerBill.updateMany({ where: { id: bill.id, kitchenId: bill.kitchenId, status: bill.status }, data: { status: 'VOIDED' } });
  if (count !== 1) return false;
  if (bill.paymentType === 'COIN' && bill.amount > 0) {
    await refundCoins(tx, { kitchenId: bill.kitchenId, userId: bill.dinerId, amount: bill.amount, refId: bill.id });
    return true;
  }
  return false;
}

/**
 * 改判账单的防自销账 / 防第三人越权：复用核销铁律（DEV_ALLOW_SELF_VERIFY=true 才放行）。
 * - 操作者是本单食客（哪怕已切大厨视角）→ 403 FORBIDDEN_SELF_BILL_VERIFY（不论订单是否已接单）
 * - 订单已接单或有效账单已绑定收账大厨，操作者不是该债主 → 403 FORBIDDEN_ROLE
 * - 未接单且无绑定债主：本厨房任意大厨可改判（改判者成为债主）
 */
function assertReassignAllowed(auth: AuthContext, order: { id: string; kitchenId: string; dinerId: string; chefId: string | null }, activeBills: Array<{ id: string; creditorChefId: string | null }>): void {
  // 未接单且无绑定债主：本厨房任意大厨（非食客本人）可改判，由改判者成为债主 → 复用铁律时把债主视为操作者本人
  const creditorChefId = order.chefId ?? activeBills.find((b) => b.creditorChefId)?.creditorChefId ?? null;
  assertBillVerifyAllowed(auth.userId, { id: order.id, kitchenId: order.kitchenId, orderId: order.id, dinerId: order.dinerId, creditorChefId: creditorChefId ?? auth.userId, status: 'PENDING', amount: 0, paymentType: 'HUG' });
}

async function findOrder(prisma: PrismaClient | Tx, auth: AuthContext, orderId: string) {
  const order = await prisma.order.findFirst({ where: { id: orderId, kitchenId: auth.kitchenId }, include: itemInclude });
  if (!order) throw AppError.notFound('订单不存在');
  return order;
}

/** 下单：强带 kitchenId 校验菜品；Idempotency-Key 防重单（同键同体返原单，同键异体 409）；订单、快照与初始账单在同一事务落下。 */
export async function createOrder(prisma: PrismaClient, auth: AuthContext, input: CreateOrderInput, idempotencyKey?: string, notify?: NotifyService) {
  if (idempotencyKey) {
    const existing = await prisma.order.findUnique({ where: { idempotencyKey }, include: itemInclude });
    if (existing) return replayOrConflict(auth, input, existing);
  }
  // 解析本单支付方式：请求明确指定 > 首道菜默认
  const byId = await loadDishes(prisma, auth, input.items);
  const firstDish = byId.get(input.items[0].dishId)!;
  const paymentType: PaymentType | null =
    input.paymentType ?? ((PAYMENT_TYPES as readonly string[]).includes(firstDish.defaultPaymentType) ? (firstDish.defaultPaymentType as PaymentType) : null);
  if (!paymentType) throw AppError.validation('菜品未配置合法的默认支付方式');
  await assertPaymentTypeAllowed(prisma, auth, paymentType);
  const amount = input.items.reduce((s, i) => s + byId.get(i.dishId)!.defaultPrice * i.quantity, 0);

  try {
    const order = await prisma.$transaction(async (tx) => {
      const created = await tx.order.create({
        data: {
          kitchenId: auth.kitchenId,
          dinerId: auth.userId,
          mealType: input.mealType,
          note: input.note,
          idempotencyKey: idempotencyKey ?? null,
          status: 'PENDING',
          items: { create: itemCreateData(byId, input.items, paymentType).map(({ dishId, ...rest }) => ({ ...rest, dish: { connect: { id: dishId } } })) },
        },
        include: itemInclude,
      });
      for (const i of input.items) {
        await tx.dish.update({ where: { id: i.dishId }, data: { orderCount: { increment: i.quantity } } });
      }
      await createBillInTx(tx, {
        kitchenId: auth.kitchenId, dinerId: auth.userId, orderId: created.id, paymentType, amount, allowCoinDebt: await allowCoinDebtOf(tx, auth.kitchenId),
      });
      return created;
    });
    void pushOrderEvent(prisma, notify, auth.kitchenId, order.id, 'ORDER_CREATED', auth.userId);
    return { order, replayed: false };
  } catch (e) {
    // 并发同键：唯一约束兜底，回读原单
    if (idempotencyKey && (e as { code?: string }).code === 'P2002') {
      const existing = await prisma.order.findUnique({ where: { idempotencyKey }, include: itemInclude });
      if (existing) return replayOrConflict(auth, input, existing);
      throw AppError.conflict(ERROR_CODES.IDEMPOTENCY_CONFLICT, '幂等键已被使用');
    }
    throw e;
  }
}

function describeItems(items: Array<{ dishNameSnapshot: string; quantity: number; itemNote: string | null }>): string {
  return items.map((i) => `${i.dishNameSnapshot}×${i.quantity}${i.itemNote ? `（${i.itemNote}）` : ''}`).join('、');
}

/** 事务提交后异步推送（含菜名与简明缺料提示），绝不阻塞主接口响应；准备与投递整体由通知引擎后台追踪。 */
function pushOrderEvent(prisma: PrismaClient, notify: NotifyService | undefined, kitchenId: string, orderId: string, event: 'ORDER_CREATED' | 'ORDER_ITEMS_ADDED' | 'ORDER_SERVED', dinerId: string): void {
  if (!notify) return;
  notify.notify(
    kitchenId,
    event,
    async () => {
      const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, include: itemInclude });
      let text = describeItems(order.items);
      let missing: string[] = [];
      if (event !== 'ORDER_SERVED') {
        const s = await summarizeIngredients(prisma, kitchenId, orderId);
        missing = s.missingIngredients.map((m) => `${m.name} 缺 ${m.missingQty}${m.unit}`);
        if (missing.length) text += `\n🛒 缺料需买：${missing.join('、')}`;
      }
      const title = { ORDER_CREATED: '新订单', ORDER_ITEMS_ADDED: '订单加菜', ORDER_SERVED: '已开饭' }[event];
      return { title, text, payload: { orderId, mealType: order.mealType, note: order.note ?? '', dishNames: order.items.map((i) => i.dishNameSnapshot), missing } };
    },
    { targetUserId: dinerId },
  );
}

async function summarizeIngredients(prisma: PrismaClient, kitchenId: string, orderId: string) {
  const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, include: { items: { include: { dish: { include: { ingredients: true } } } } } });
  const inventory = await getActiveInventoryMap(prisma, kitchenId, new Date());
  const required = new Map<string, number>();
  for (const it of order.items) for (const di of it.dish.ingredients) required.set(di.ingredientId, (required.get(di.ingredientId) ?? 0) + di.quantity * it.quantity);
  const ingredients = await prisma.ingredient.findMany({ where: { id: { in: [...required.keys()] }, kitchenId } });
  return {
    missingIngredients: ingredients.flatMap((ing) => {
      const qty = required.get(ing.id) ?? 0;
      const avail = inventory.get(ing.id)?.totalQty ?? 0;
      const short = ing.trackingMode === 'STATUS' ? ing.stockStatus !== 'SUFFICIENT' : avail + 1e-9 < qty;
      return short ? [{ name: ing.name, missingQty: round(qty - avail), unit: ing.unit }] : [];
    }),
  };
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/** 加菜：仅订单本人或同厨房大厨；仅 PENDING / PREPARING；单事务追加 OrderItem 并同步有效账单金额（COIN 原子追加扣币）。 */
export async function addOrderItems(prisma: PrismaClient, auth: AuthContext, orderId: string, input: AddItemsInput, notify?: NotifyService) {
  const order = await findOrder(prisma, auth, orderId);
  if (order.dinerId !== auth.userId && auth.currentRole !== 'CHEF') throw AppError.notFound('订单不存在');
  if (!ADDABLE_STATUS.has(order.status)) throw AppError.validation(`订单已进入「${STATUS_LABEL[order.status] ?? order.status}」，不能再加菜`);

  await prisma.$transaction(async (tx) => {
      // 条件更新占位：状态被并发推进则落空 → 400
      const { count } = await tx.order.updateMany({ where: { id: order.id, kitchenId: auth.kitchenId, status: order.status }, data: { status: order.status } });
      if (count !== 1) throw AppError.validation('订单状态已变化，请刷新后重试');
      const byId = await loadDishes(tx, auth, input.items);
      const paymentType = order.items[0]?.paymentTypeSnapshot ?? 'HUG';
      await tx.orderItem.createMany({ data: itemCreateData(byId, input.items, paymentType).map((d) => ({ ...d, orderId: order.id })) });
      for (const i of input.items) await tx.dish.update({ where: { id: i.dishId }, data: { orderCount: { increment: i.quantity } } });
      const added = input.items.reduce((s, i) => s + byId.get(i.dishId)!.defaultPrice * i.quantity, 0);
      const bills = await tx.customerBill.findMany({ where: { orderId: order.id, kitchenId: auth.kitchenId, status: { in: ['PENDING', 'COMPLETED'] } } });
      if (bills.length === 0) {
        await createBillInTx(tx, { kitchenId: auth.kitchenId, dinerId: order.dinerId, orderId: order.id, paymentType, amount: added, allowCoinDebt: await allowCoinDebtOf(tx, auth.kitchenId) });
        return;
      }
      for (const b of bills) {
        await tx.customerBill.update({ where: { id: b.id }, data: { amount: { increment: added } } });
        if (b.paymentType === 'COIN') await chargeCoins(tx, { kitchenId: auth.kitchenId, userId: order.dinerId, amount: added, refId: b.id, allowCoinDebt: await allowCoinDebtOf(tx, auth.kitchenId) });
      }
  });
  void pushOrderEvent(prisma, notify, auth.kitchenId, order.id, 'ORDER_ITEMS_ADDED', order.dinerId);
  const fresh = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, include: itemInclude });
  return { order: fresh, addedCount: input.items.reduce((s, i) => s + i.quantity, 0) };
}

function assertCanCancel(auth: AuthContext, order: { dinerId: string; status: string }): void {
  if (auth.currentRole === 'CHEF') {
    if (order.status === 'SERVED' || order.status === 'CANCELLED') throw AppError.validation(`订单已${STATUS_LABEL[order.status]}，不能取消`);
    return;
  }
  if (order.dinerId !== auth.userId) throw AppError.notFound('订单不存在');
  if (!ADDABLE_STATUS.has(order.status)) throw AppError.validation(`订单已进入「${STATUS_LABEL[order.status]}」，烹饪前才能撤单`);
}

/** 撤单：食客仅限自己的、且烹饪前；大厨对本厨房未 SERVED / CANCELLED 订单兜底取消；未作废账单全部 VOIDED，COIN 账单（amount>0）原子原路退回（幂等，不靠 status 判定，绝不吞币）。 */
export async function cancelOrder(prisma: PrismaClient, auth: AuthContext, orderId: string) {
  const order = await findOrder(prisma, auth, orderId);
  assertCanCancel(auth, order);
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.order.updateMany({ where: { id: order.id, kitchenId: auth.kitchenId, status: order.status }, data: { status: 'CANCELLED' } });
    if (count !== 1) throw AppError.validation('订单状态已变化，请刷新后重试');
    const bills = await tx.customerBill.findMany({ where: { orderId: order.id, kitchenId: auth.kitchenId, status: { not: 'VOIDED' } } });
    for (const b of bills) await voidBillWithRefund(tx, b);
  });
  const fresh = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, include: itemInclude });
  return { order: fresh };
}

/** 列表：食客看自己的，大厨看本厨房全部；永远带 kitchenId。 */
export async function listOrders(prisma: PrismaClient, auth: AuthContext) {
  const where = { kitchenId: auth.kitchenId, ...(auth.currentRole === 'CHEF' ? {} : { dinerId: auth.userId }) };
  return prisma.order.findMany({ where, include: itemInclude, orderBy: { createdAt: 'desc' }, take: 100 });
}

export function presentOrder(o: PayloadShape & { id: string }) {
  return { ...o, items: o.items.map((it) => ({ ...it, tasteTags: safeJson<string[]>(it.tasteTags, []) })) };
}

/**
 * 大厨推进状态：PENDING → PREPARING → COOKING → SERVED，首次接单绑定 chefId 并回填 creditorChefId，SERVED 记 servedAt。
 * 用条件更新（where 带「当前状态」）保证两个大厨并发推进同一单只有一个成功；落空的那一个说明状态已被别人推进 → 400。
 */
export async function updateOrderStatus(prisma: PrismaClient, auth: AuthContext, orderId: string, next: OrderStatus, notify?: NotifyService) {
  const order = await findOrder(prisma, auth, orderId);
  const idx = ORDER_FLOW.indexOf(order.status as OrderStatus);
  const expected = idx >= 0 && idx + 1 < ORDER_FLOW.length ? ORDER_FLOW[idx + 1] : null;
  if (!expected || next !== expected) {
    throw AppError.validation(`订单当前为 ${STATUS_LABEL[order.status] ?? order.status}，只能推进到 ${expected ? STATUS_LABEL[expected] : '（已完结，不可推进）'}`);
  }
  await prisma.$transaction(async (tx) => {
    const data: Prisma.OrderUpdateInput = { status: next };
    if (next === 'PREPARING' && !order.chefId) data.chefId = auth.userId;
    if (next === 'SERVED') data.servedAt = new Date();
    const { count } = await tx.order.updateMany({ where: { id: order.id, kitchenId: auth.kitchenId, status: order.status }, data });
    if (count !== 1) throw AppError.validation(`订单状态已变化（当前不是 ${STATUS_LABEL[order.status] ?? order.status}），请刷新后重试`);
    // 首次接单：同事务把本单待绑定的账单回填收账大厨
    if (next === 'PREPARING') {
      await tx.customerBill.updateMany({ where: { orderId: order.id, kitchenId: auth.kitchenId, creditorChefId: null }, data: { creditorChefId: auth.userId } });
    }
  });
  if (next === 'SERVED') void pushOrderEvent(prisma, notify, auth.kitchenId, order.id, 'ORDER_SERVED', order.dinerId);
  return prisma.order.findUniqueOrThrow({ where: { id: order.id }, include: itemInclude });
}

/** 一页三联动：订单 + 逐菜菜谱/配料图示 + 仓库已有/缺口（只算有效可用批次）+ 本单账单。跨厨房 404。 */
export async function chefView(prisma: PrismaClient, auth: AuthContext, orderId: string) {
  const order = await prisma.order.findFirst({
    where: { id: orderId, kitchenId: auth.kitchenId },
    include: {
      items: { include: { dish: { include: { category: { select: { slotType: true } }, ingredients: { include: { ingredient: true } }, steps: { orderBy: { stepOrder: 'asc' } as const } } } } },
    },
  });
  if (!order) throw AppError.notFound('订单不存在');
  const [diner, bills] = await Promise.all([
    prisma.user.findUnique({ where: { id: order.dinerId }, select: { nickname: true } }),
    prisma.customerBill.findMany({ where: { orderId: order.id, kitchenId: auth.kitchenId }, orderBy: { createdAt: 'asc' } }),
  ]);
  const chefIds = [...new Set(bills.flatMap((b) => [b.creditorChefId, b.assignedByChefId, b.completedByChefId]).filter((x): x is string => !!x))];
  const chefs = chefIds.length ? await prisma.user.findMany({ where: { id: { in: chefIds } }, select: { id: true, nickname: true } }) : [];
  const nick = new Map(chefs.map((u) => [u.id, u.nickname]));

  const now = new Date();
  const inventory = await getActiveInventoryMap(prisma, auth.kitchenId, now);
  const required = new Map<string, number>();
  for (const it of order.items) for (const di of it.dish.ingredients) required.set(di.ingredientId, (required.get(di.ingredientId) ?? 0) + di.quantity * it.quantity);
  const ingredients = required.size ? await prisma.ingredient.findMany({ where: { id: { in: [...required.keys()] }, kitchenId: auth.kitchenId } }) : [];
  const availableIngredients: Array<Record<string, unknown>> = [];
  const missingIngredients: Array<Record<string, unknown>> = [];
  for (const ing of ingredients) {
    const requiredQty = round(required.get(ing.id) ?? 0);
    const isStatus = ing.trackingMode === 'STATUS';
    const availableQty = isStatus ? (ing.stockStatus === 'SUFFICIENT' ? requiredQty : 0) : round(inventory.get(ing.id)?.totalQty ?? 0);
    const base = { ingredientId: ing.id, name: ing.name, unit: ing.unit, iconKey: ing.iconKey, imageUrl: ing.imageUrl, storageZone: ing.storageZone, trackingMode: ing.trackingMode, stockStatus: ing.stockStatus, requiredQty, availableQty };
    // 已过期批次在 getActiveInventoryMap 里已被实时过滤，绝不算可用；常备调料 LOW/OUT 也提醒补货
    const short = isStatus ? ing.stockStatus !== 'SUFFICIENT' : availableQty + 1e-9 < requiredQty;
    if (short) missingIngredients.push({ ...base, missingQty: round(Math.max(0, requiredQty - availableQty)) });
    else availableIngredients.push(base);
  }

  return {
    order: { ...presentOrder(order), dinerNickname: diner?.nickname ?? '食客', statusLabel: STATUS_LABEL[order.status] ?? order.status },
    items: order.items.map((it) => ({
      ...it,
      tasteTags: safeJson<string[]>(it.tasteTags, []),
      coverUrl: it.dish.coverUrl,
      slotType: it.dish.category?.slotType ?? 'OTHER',
      steps: it.dish.steps.map((s) => ({ stepOrder: s.stepOrder, instruction: s.instruction, imageUrl: s.imageUrl })),
      ingredients: it.dish.ingredients.map((di) => ({
        ingredientId: di.ingredientId, name: di.ingredient.name, unit: di.ingredient.unit, iconKey: di.ingredient.iconKey, imageUrl: di.ingredient.imageUrl,
        quantityPerServing: di.quantity, requiredQty: round(di.quantity * it.quantity), isOptional: di.isOptional,
      })),
    })),
    ingredientSummary: { availableIngredients, missingIngredients, checkedAt: now },
    bills: bills.map((b) => ({ ...b, dinerNickname: diner?.nickname ?? '食客', creditorChefNickname: b.creditorChefId ? nick.get(b.creditorChefId) ?? '大厨' : null })),
  };
}

/** 大厨改判本单支付方式与数量：原 COIN 账单先原路退回并作废，再按新方式建新账单（COIN 重新扣币）。 */
export async function reassignBill(prisma: PrismaClient, auth: AuthContext, orderId: string, input: ReassignInput, notify?: NotifyService) {
  const order = await findOrder(prisma, auth, orderId);
  if (order.status === 'CANCELLED') throw AppError.validation('订单已取消，不能再改判账单');
  let newBillId = '';
  await prisma.$transaction(async (tx) => {
    const allowCoinDebt = await allowCoinDebtOf(tx, auth.kitchenId);
    const old = await tx.customerBill.findMany({ where: { orderId: order.id, kitchenId: auth.kitchenId, status: { in: ['PENDING', 'COMPLETED'] } } });
    assertReassignAllowed(auth, order, old);
    for (const b of old) await voidBillWithRefund(tx, b);
    newBillId = await createBillInTx(tx, {
      kitchenId: auth.kitchenId, dinerId: order.dinerId, orderId: order.id, paymentType: input.paymentType, amount: input.amount, allowCoinDebt,
      assignedByChefId: auth.userId, creditorChefId: order.chefId ?? auth.userId, remark: input.remark ?? null,
    });
    await tx.orderItem.updateMany({ where: { orderId: order.id }, data: { paymentTypeSnapshot: input.paymentType } });
  });
  notify?.notify(
    auth.kitchenId,
    'BILL_REASSIGNED',
    async () => {
      const chef = await prisma.user.findUnique({ where: { id: auth.userId }, select: { nickname: true } });
      return {
        title: '账单已改判',
        text: `${describeItems(order.items)} → ${input.amount} ${PAYMENT_LABEL[input.paymentType]}`,
        payload: { orderId: order.id, billId: newBillId, paymentType: input.paymentType, amount: input.amount, remark: input.remark ?? '', by: chef?.nickname ?? '大厨' },
      };
    },
    { targetUserId: order.dinerId },
  );
  const bills = await prisma.customerBill.findMany({ where: { orderId: order.id, kitchenId: auth.kitchenId }, orderBy: { createdAt: 'asc' } });
  return { orderId: order.id, bill: bills.find((b) => b.id === newBillId) ?? null, bills };
}
