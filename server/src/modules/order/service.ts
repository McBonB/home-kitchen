import { Prisma, PrismaClient } from '@prisma/client';
import { ERROR_CODES, INTIMATE_BASE, ORDER_FLOW, PAYMENT_TYPES, type OrderStatus, type PaymentType } from '../../../../shared/constants';
import { AppError } from '../../lib/errors';
import type { AuthContext } from '../../plugins/auth';
import type { NotifyService } from '../notify/service';
import { getActiveInventoryMap } from '../inventory/service';
import { deductInventoryFifo, type DeductResult } from '../inventory/fifo';
import { isDishRescueEligibleNow, rescuePriceFor } from '../menu/rescue';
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
  items: Array<{ dishId: string; quantity: number; tasteTags?: string[]; itemNote?: string | null; isRescueSpecial?: boolean }>;
}): string {
  const items = p.items.map((i) => ({
    dishId: i.dishId,
    quantity: i.quantity,
    tasteTags: [...(i.tasteTags ?? [])],
    itemNote: i.itemNote ?? '',
  }));
  // 指纹不含 isRescueSpecial：特惠是下单瞬间的实时重验结果而非请求本体，弱网同键重试时临期状态可能已变（命中 ↔ 回退），
  // 不能因此误判「同键异体」返 409；同键重试一律回原单。
  // 同一组菜不分先后顺序（连续点两下同一道菜与一次点两份视为不同：份数不同）；按内容排序后比对
  items.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return JSON.stringify({ mealType: p.mealType ?? 'DINNER', note: p.note ?? '', items });
}

type PayloadShape = {
  mealType: string; note: string | null;
  items: Array<{ dishId: string; quantity: number; tasteTags: string; itemNote: string | null; isRescueSpecial?: boolean }>;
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

const isIntimate = (t: string) => t === 'HUG' || t === 'KISS' || t === 'SLEEP';

/** 亲密货币下单折算：把 base 基数按目标单位 greedy 拆成若干张账单（不够一个目标单位的向下一级兜底），总基数 100% 守恒。 */
export function splitIntimateBase(target: PaymentType, base: number): Array<{ paymentType: PaymentType; amount: number }> {
  const ladder: PaymentType[] = target === 'SLEEP' ? ['SLEEP', 'KISS', 'HUG'] : target === 'KISS' ? ['KISS', 'HUG'] : ['HUG'];
  const parts: Array<{ paymentType: PaymentType; amount: number }> = [];
  let left = base;
  for (const t of ladder) {
    const unit = (INTIMATE_BASE as Record<string, number>)[t];
    const n = Math.floor(left / unit);
    if (n > 0) { parts.push({ paymentType: t, amount: n }); left -= n * unit; }
  }
  return parts;
}

type BillPart = { paymentType: PaymentType; amount: number };
/** 一行菜品的计价结果：快照（type/单价/是否特惠）+ 落到哪些账单 + 备注 */
interface PricedItem { snapshotType: PaymentType; snapshotPrice: number; isRescueSpecial: boolean; parts: BillPart[]; remark: string | null }

/**
 * 计价规则（按行）：
 * 1. 命中急救区特惠（下单瞬间实时重验通过）→ 按特惠支付方式 / 价格快照；
 * 2. 非特惠，菜品默认是亲密货币、食客选的也是亲密货币且不同 → 按 INTIMATE_BASE 折算（如 1 KISS 选 HUG 记 3 HUG；4 HUG 选 KISS 记 1 KISS + 1 HUG）；
 * 3. 其余：按本单支付方式 × 菜品默认价（与 v1 一致）。
 */
function priceItem(d: { defaultPaymentType: string; defaultPrice: number }, quantity: number, paymentType: PaymentType, rescue: { paymentType: PaymentType; price: number } | null): PricedItem {
  if (rescue) return { snapshotType: rescue.paymentType, snapshotPrice: rescue.price, isRescueSpecial: true, parts: [{ paymentType: rescue.paymentType, amount: rescue.price * quantity }], remark: null };
  const dishType = d.defaultPaymentType as PaymentType;
  const BASE = INTIMATE_BASE as Record<string, number>;
  // 向下换（目标单位更小）总能整拆；向上换至少能凑出 1 个目标单位时折算（4 HUG 选 KISS → 1 KISS + 1 HUG）。
  // 向上却连 1 个目标单位都不够（1 KISS 选 SLEEP）保持 v1 口径（按本单支付方式 × 默认价），不做半张账单。
  const convertible = dishType in INTIMATE_BASE && isIntimate(paymentType) && dishType !== paymentType
    && (BASE[paymentType] < BASE[dishType] || d.defaultPrice * quantity * BASE[dishType] >= BASE[paymentType]);
  if (convertible) {
    const base = d.defaultPrice * quantity * BASE[dishType];
    const parts = splitIntimateBase(paymentType, base);
    const first = parts[0]!;
    return {
      snapshotType: first.paymentType,
      snapshotPrice: Math.round((base / quantity / (INTIMATE_BASE as Record<string, number>)[first.paymentType]) * 100) / 100,
      isRescueSpecial: false,
      parts,
      remark: `下单折算：${d.defaultPrice} ${dishType} × ${quantity} → ${parts.map((p) => `${p.amount} ${p.paymentType}`).join(' + ')}`,
    };
  }
  return { snapshotType: paymentType, snapshotPrice: d.defaultPrice, isRescueSpecial: false, parts: [{ paymentType, amount: d.defaultPrice * quantity }], remark: null };
}

function itemCreateData(byId: Awaited<ReturnType<typeof loadDishes>>, items: ItemInput[], priced: PricedItem[]): ItemCreate[] {
  return items.map((i, idx) => {
    const d = byId.get(i.dishId)!;
    const p = priced[idx];
    return {
      dishId: d.id,
      dishNameSnapshot: d.name,
      paymentTypeSnapshot: p.snapshotType,
      unitPriceSnapshot: p.snapshotPrice,
      isRescueSpecial: p.isRescueSpecial,
      quantity: i.quantity,
      tasteTags: JSON.stringify(i.tasteTags),
      itemNote: i.itemNote,
    };
  });
}

/** 把每行菜的账单碎片按支付方式聚合 → 每种一张账单（同一方式只建一张，备注保留折算说明）。 */
async function createBillsForPricedItems(tx: Tx, p: { kitchenId: string; dinerId: string; orderId: string; allowCoinDebt: boolean }, priced: PricedItem[]): Promise<string[]> {
  const agg = new Map<PaymentType, { amount: number; remarks: string[] }>();
  for (const pr of priced) for (const part of pr.parts) {
    const cur = agg.get(part.paymentType) ?? { amount: 0, remarks: [] };
    cur.amount += part.amount;
    if (pr.remark && !cur.remarks.includes(pr.remark)) cur.remarks.push(pr.remark);
    agg.set(part.paymentType, cur);
  }
  const ids: string[] = [];
  for (const [paymentType, v] of agg) {
    if (v.amount <= 0 && paymentType !== 'COIN') continue;
    ids.push(await createBillInTx(tx, { ...p, paymentType, amount: v.amount, remark: v.remarks.length ? v.remarks.join('；') : null }));
  }
  return ids;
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

export interface CreateOrderResult { order: PayloadShape & { id: string; kitchenId: string; dinerId: string }; replayed: boolean; rescueFallbackDishIds: string[]; conversion: Array<{ dishId: string; from: string; to: string }> }

/** 下单：强带 kitchenId 校验菜品；Idempotency-Key 防重单（同键同体返原单，同键异体 409）；订单、快照与初始账单在同一事务落下。 */
export async function createOrder(prisma: PrismaClient, auth: AuthContext, input: CreateOrderInput, idempotencyKey?: string, notify?: NotifyService): Promise<CreateOrderResult> {
  if (idempotencyKey) {
    const existing = await prisma.order.findUnique({ where: { idempotencyKey }, include: itemInclude });
    if (existing) return { ...replayOrConflict(auth, input, existing), rescueFallbackDishIds: [], conversion: [] };
  }
  // 解析本单支付方式：请求明确指定 > 首道菜默认
  const byId = await loadDishes(prisma, auth, input.items);
  const firstDish = byId.get(input.items[0].dishId)!;
  const paymentType: PaymentType | null =
    input.paymentType ?? ((PAYMENT_TYPES as readonly string[]).includes(firstDish.defaultPaymentType) ? (firstDish.defaultPaymentType as PaymentType) : null);
  if (!paymentType) throw AppError.validation('菜品未配置合法的默认支付方式');
  await assertPaymentTypeAllowed(prisma, auth, paymentType);

  // 🔥 急救区：下单瞬间实时重验（模式没关 + 该菜此刻仍命中未过期的临期批次）；重验不过自动回退原价，绝不做幽灵特惠
  const kitchen = await prisma.kitchen.findUnique({ where: { id: auth.kitchenId }, select: { rescueDiscountMode: true } });
  const mode = kitchen?.rescueDiscountMode ?? 'OFF';
  const rescueFallbackDishIds: string[] = [];
  const priced: PricedItem[] = [];
  const conversion: CreateOrderResult['conversion'] = [];
  for (const i of input.items) {
    const d = byId.get(i.dishId)!;
    let rescue: { paymentType: PaymentType; price: number } | null = null;
    if (i.isRescueSpecial) {
      if (await isDishRescueEligibleNow(prisma, auth.kitchenId, d.id, mode)) rescue = rescuePriceFor(mode, d);
      else rescueFallbackDishIds.push(d.id);
    }
    const p = priceItem(d, i.quantity, paymentType, rescue);
    if (p.remark) conversion.push({ dishId: d.id, from: `${d.defaultPrice} ${d.defaultPaymentType}×${i.quantity}`, to: p.parts.map((x) => `${x.amount} ${x.paymentType}`).join(' + ') });
    priced.push(p);
  }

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
          items: { create: itemCreateData(byId, input.items, priced).map(({ dishId, ...rest }) => ({ ...rest, dish: { connect: { id: dishId } } })) },
        },
        include: itemInclude,
      });
      for (const i of input.items) {
        await tx.dish.update({ where: { id: i.dishId }, data: { orderCount: { increment: i.quantity } } });
      }
      await createBillsForPricedItems(tx, { kitchenId: auth.kitchenId, dinerId: auth.userId, orderId: created.id, allowCoinDebt: await allowCoinDebtOf(tx, auth.kitchenId) }, priced);
      return created;
    });
    void pushOrderEvent(prisma, notify, auth.kitchenId, order.id, 'ORDER_CREATED', auth.userId);
    return { order, replayed: false, rescueFallbackDishIds, conversion };
  } catch (e) {
    // 并发同键：唯一约束兜底，回读原单
    if (idempotencyKey && (e as { code?: string }).code === 'P2002') {
      const existing = await prisma.order.findUnique({ where: { idempotencyKey }, include: itemInclude });
      if (existing) return { ...replayOrConflict(auth, input, existing), rescueFallbackDishIds: [], conversion: [] };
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
      const paymentType = (order.items[0]?.paymentTypeSnapshot ?? 'HUG') as PaymentType;
      // 加菜沿用 v1 口径：按本单支付方式 × 菜品默认价（折算只在下单时做一次）
      const priced = input.items.map((i) => ({ ...priceItem(byId.get(i.dishId)!, i.quantity, paymentType, null), parts: [{ paymentType, amount: byId.get(i.dishId)!.defaultPrice * i.quantity }] }));
      await tx.orderItem.createMany({ data: itemCreateData(byId, input.items, priced).map((d) => ({ ...d, orderId: order.id })) });
      for (const i of input.items) await tx.dish.update({ where: { id: i.dishId }, data: { orderCount: { increment: i.quantity } } });
      const allowCoinDebt = await allowCoinDebtOf(tx, auth.kitchenId);
      const bills = await tx.customerBill.findMany({ where: { orderId: order.id, kitchenId: auth.kitchenId, status: { in: ['PENDING', 'COMPLETED'] } } });
      const parts: BillPart[] = [];
      for (const pr of priced) for (const part of pr.parts) {
        const b = bills.find((x) => x.paymentType === part.paymentType);
        if (b) {
          await tx.customerBill.update({ where: { id: b.id }, data: { amount: { increment: part.amount } } });
          if (b.paymentType === 'COIN') await chargeCoins(tx, { kitchenId: auth.kitchenId, userId: order.dinerId, amount: part.amount, refId: b.id, allowCoinDebt });
        } else parts.push(part);
      }
      if (parts.length) await createBillsForPricedItems(tx, { kitchenId: auth.kitchenId, dinerId: order.dinerId, orderId: order.id, allowCoinDebt }, [{ parts, remark: null } as PricedItem]);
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

export interface PlannedConsumption { ingredientId: string; name: string; unit: string; iconKey: string | null; imageUrl: string | null; plannedQty: number; availableQty: number }

/** 本单计划实耗（只算 BATCH 食材；常备调料不扣批次），对照仓库有效可用量。 */
async function plannedConsumptions(db: PrismaClient | Tx, auth: { kitchenId: string }, order: { id: string; items: Array<{ quantity: number; dish: { ingredients: Array<{ ingredientId: string; quantity: number }> } }> }): Promise<PlannedConsumption[]> {
  const required = new Map<string, number>();
  for (const it of order.items) for (const di of it.dish.ingredients) required.set(di.ingredientId, round((required.get(di.ingredientId) ?? 0) + Number(di.quantity) * it.quantity));
  if (required.size === 0) return [];
  const ingredients = await db.ingredient.findMany({ where: { id: { in: [...required.keys()] }, kitchenId: auth.kitchenId, trackingMode: 'BATCH' } });
  const inventory = await getActiveInventoryMap(db as PrismaClient, auth.kitchenId, new Date());
  return ingredients.map((ing) => ({
    ingredientId: ing.id, name: ing.name, unit: ing.unit, iconKey: ing.iconKey, imageUrl: ing.imageUrl,
    plannedQty: round(required.get(ing.id) ?? 0), availableQty: round(inventory.get(ing.id)?.totalQty ?? 0),
  }));
}

export interface DeductOption { deductInventory?: boolean; consumptions?: Array<{ ingredientId: string; qty: number }> }

/**
 * 大厨推进状态：PENDING → PREPARING → COOKING → SERVED，首次接单绑定 chefId 并回填 creditorChefId，SERVED 记 servedAt。
 * 用条件更新（where 带「当前状态」）保证两个大厨并发推进同一单只有一个成功；落空的那一个说明状态已被别人推进 → 400。
 * FIFO 扣库：推到 COOKING / SERVED 且显式 deductInventory=true（或传了 consumptions）时，在同一事务内按 expiresAt ASC 扣库；
 * 已扣过库再扣 → 409 INVENTORY_ALREADY_DEDUCTED；不传 deductInventory 的调用完全不碰库存（兼容 v1）。
 */
export async function updateOrderStatus(prisma: PrismaClient, auth: AuthContext, orderId: string, next: OrderStatus, notify?: NotifyService, deduct: DeductOption = {}) {
  const order = await findOrder(prisma, auth, orderId);
  const idx = ORDER_FLOW.indexOf(order.status as OrderStatus);
  const expected = idx >= 0 && idx + 1 < ORDER_FLOW.length ? ORDER_FLOW[idx + 1] : null;
  if (!expected || next !== expected) {
    throw AppError.validation(`订单当前为 ${STATUS_LABEL[order.status] ?? order.status}，只能推进到 ${expected ? STATUS_LABEL[expected] : '（已完结，不可推进）'}`);
  }
  const wantsDeduct = deduct.deductInventory === true || (deduct.consumptions?.length ?? 0) > 0;
  if (wantsDeduct && next !== 'COOKING' && next !== 'SERVED') throw AppError.validation('只有推进到「烹饪中 / 已开饭」时才能扣库');
  // 已扣过库再要求扣库：绝不重扣（状态推进本身也别做，让大厨刷新后用不带扣库的调用）
  if (wantsDeduct && order.inventoryDeducted) throw AppError.conflict(ERROR_CODES.INVENTORY_ALREADY_DEDUCTED, '这单已经扣过库了，不能重复扣');

  const items = deduct.consumptions
    ? deduct.consumptions.filter((c) => c.qty > 0).map((c) => ({ ingredientId: c.ingredientId, qty: c.qty }))
    : null;
  let deduction: DeductResult | null = null;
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
    if (wantsDeduct) {
      let deductItems = items;
      if (!deductItems) {
        // 未传 consumptions：按本单配料总需求汇总（只算 BATCH 食材）
        const full = await tx.order.findUniqueOrThrow({ where: { id: order.id }, include: { items: { include: { dish: { include: { ingredients: true } } } } } });
        deductItems = (await plannedConsumptions(tx, auth, full)).map((p) => ({ ingredientId: p.ingredientId, qty: p.plannedQty }));
      } else if (deductItems.length) {
        // 微调明细里的 ingredientId 必须是本单的 BATCH 配料（防越权扣别的食材）
        const full = await tx.order.findUniqueOrThrow({ where: { id: order.id }, include: { items: { include: { dish: { include: { ingredients: true } } } } } });
        const planned = new Set((await plannedConsumptions(tx, auth, full)).map((p) => p.ingredientId));
        const bad = deductItems.find((c) => !planned.has(c.ingredientId));
        if (bad) throw AppError.validation('实耗明细里有不属于本单配料的食材', { ingredientId: bad.ingredientId });
      }
      if (deductItems.length) deduction = await deductInventoryFifo(tx, { kitchenId: auth.kitchenId, orderId: order.id, operatorId: auth.userId, items: deductItems, now: new Date() });
      else await tx.order.update({ where: { id: order.id }, data: { inventoryDeducted: true } });
    }
  });
  if (next === 'SERVED') void pushOrderEvent(prisma, notify, auth.kitchenId, order.id, 'ORDER_SERVED', order.dinerId);
  return { order: await prisma.order.findUniqueOrThrow({ where: { id: order.id }, include: itemInclude }), deduction };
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
  const plannedConsumptionsView = order.inventoryDeducted ? [] : await plannedConsumptions(prisma, auth, order);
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
    /** FIFO 扣库确认弹窗用：已扣过库则为空数组 */
    plannedConsumptions: plannedConsumptionsView,
    bills: bills.map((b) => ({ ...b, dinerNickname: diner?.nickname ?? '食客', creditorChefNickname: b.creditorChefId ? nick.get(b.creditorChefId) ?? '大厨' : null })),
  };
}

/**
 * 改判锁（v2-02 第 4 轮闭环）：订单状态与账单状态均在事务内读取，与「已开饭才可换算」的换算锁互斥闭合。
 * - 订单已取消（CANCELLED）或已开饭（SERVED）→ 400：金额从此不再变化
 * - 本单名下已有任意 CONVERTED 账单（已参与 3:1 合成）→ 400：否则会作废来源账单、破坏守恒留痕
 */
function assertReassignUnlocked(status: string, hasConverted: boolean): void {
  if (status === 'CANCELLED' || status === 'SERVED') throw AppError.validation('已开饭或已取消的订单不可改判支付');
  if (hasConverted) throw AppError.validation('该订单账单已参与换算，不可再改判支付');
}

/** 大厨改判本单支付方式与数量：原 COIN 账单先原路退回并作废，再按新方式建新账单（COIN 重新扣币）。仅在接单后、开饭前可用。 */
export async function reassignBill(prisma: PrismaClient, auth: AuthContext, orderId: string, input: ReassignInput, notify?: NotifyService) {
  const order = await findOrder(prisma, auth, orderId); // 仅用于事务后的通知与返回；状态判定一律以事务内重读为准
  let newBillId = '';
  await prisma.$transaction(async (tx) => {
    // 事务内重读订单状态：杜绝「事务外读到未开饭、推进 SERVED 后再改判」的并发口子
    const fresh = await findOrder(tx, auth, orderId);
    const hasConverted = await tx.customerBill.count({ where: { orderId: fresh.id, kitchenId: auth.kitchenId, status: 'CONVERTED' } });
    assertReassignUnlocked(fresh.status, hasConverted > 0);
    const allowCoinDebt = await allowCoinDebtOf(tx, auth.kitchenId);
    const old = await tx.customerBill.findMany({ where: { orderId: fresh.id, kitchenId: auth.kitchenId, status: { in: ['PENDING', 'COMPLETED'] } } });
    assertReassignAllowed(auth, fresh, old);
    for (const b of old) await voidBillWithRefund(tx, b);
    newBillId = await createBillInTx(tx, {
      kitchenId: auth.kitchenId, dinerId: fresh.dinerId, orderId: fresh.id, paymentType: input.paymentType, amount: input.amount, allowCoinDebt,
      assignedByChefId: auth.userId, creditorChefId: fresh.chefId ?? auth.userId, remark: input.remark ?? null,
    });
    await tx.orderItem.updateMany({ where: { orderId: fresh.id }, data: { paymentTypeSnapshot: input.paymentType } });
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
