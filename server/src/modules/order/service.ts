import { Prisma, PrismaClient, type Order, type OrderItem } from '@prisma/client';
import { ERROR_CODES, ORDER_FLOW, type OrderStatus } from '../../../../shared/constants';
import { AppError } from '../../lib/errors';
import type { AuthContext } from '../../plugins/auth';
import type { createOrderSchema } from './schema';
import { safeJson } from '../menu/routes';

type CreateOrderInput = ReturnType<typeof createOrderSchema.parse>;
const itemInclude: Prisma.OrderInclude = { items: true };
type FullOrder = Order & { items: OrderItem[] };

export function assertDishesBelongToKitchen<T extends { id: string; kitchenId: string }>(
  found: T[],
  requestedIds: string[],
): void {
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

/** 已落库订单的规范化载荷（与 normalizeOrderPayload 同一口径）。 */
function payloadOfOrder(o: FullOrder): string {
  return normalizeOrderPayload({
    mealType: o.mealType,
    note: o.note,
    items: o.items.map((it) => ({ dishId: it.dishId, quantity: it.quantity, tasteTags: safeJson<string[]>(it.tasteTags, []), itemNote: it.itemNote })),
  });
}

/** 同键：必须是同一食客、同一厨房、同一载荷；否则 409（别人/别厨房复用，或同键改了内容）。 */
function replayOrConflict(auth: AuthContext, input: CreateOrderInput, existing: FullOrder): { order: FullOrder; replayed: true } {
  if (existing.kitchenId !== auth.kitchenId || existing.dinerId !== auth.userId) {
    throw AppError.conflict(ERROR_CODES.IDEMPOTENCY_CONFLICT, '幂等键已被使用');
  }
  if (payloadOfOrder(existing) !== normalizeOrderPayload(input)) {
    throw AppError.conflict(ERROR_CODES.IDEMPOTENCY_CONFLICT, '幂等键已用于另一次下单，请换新键重试');
  }
  return { order: existing, replayed: true };
}

/** 下单：强带 kitchenId 校验菜品；Idempotency-Key 防重单（同键同体返原单，同键异体 409）；订单与快照在同一事务落下。 */
export async function createOrder(prisma: PrismaClient, auth: AuthContext, input: CreateOrderInput, idempotencyKey?: string) {
  if (idempotencyKey) {
    const existing = await prisma.order.findUnique({ where: { idempotencyKey }, include: itemInclude });
    if (existing) return replayOrConflict(auth, input, existing);
  }
  const dishIds = [...new Set(input.items.map((i) => i.dishId))];
  const dishes = await prisma.dish.findMany({ where: { id: { in: dishIds }, kitchenId: auth.kitchenId, isActive: true } });
  assertDishesBelongToKitchen(dishes, dishIds);
  const byId = new Map(dishes.map((d) => [d.id, d]));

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
          items: {
            create: input.items.map((i) => {
              const d = byId.get(i.dishId)!;
              return {
                dishId: d.id,
                dishNameSnapshot: d.name,
                paymentTypeSnapshot: d.defaultPaymentType,
                unitPriceSnapshot: d.defaultPrice,
                quantity: i.quantity,
                tasteTags: JSON.stringify(i.tasteTags),
                itemNote: i.itemNote,
              };
            }),
          },
        },
        include: itemInclude,
      });
      for (const i of input.items) {
        await tx.dish.update({ where: { id: i.dishId }, data: { orderCount: { increment: i.quantity } } });
      }
      return created;
    });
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

/** 列表：食客看自己的，大厨看本厨房全部；永远带 kitchenId。 */
export async function listOrders(prisma: PrismaClient, auth: AuthContext) {
  const where = { kitchenId: auth.kitchenId, ...(auth.currentRole === 'CHEF' ? {} : { dinerId: auth.userId }) };
  return prisma.order.findMany({ where, include: itemInclude, orderBy: { createdAt: 'desc' }, take: 100 });
}

export function presentOrder(o: FullOrder) {
  return {
    ...o,
    items: o.items.map((it) => ({ ...it, tasteTags: safeJson<string[]>(it.tasteTags, []) })),
  };
}

/**
 * 大厨推进状态：PENDING → PREPARING → COOKING → SERVED，首次接单绑定 chefId，SERVED 记 servedAt。
 * 用条件更新（where 带「当前状态」）保证两个大厨并发推进同一单只有一个成功；落空的那一个说明状态已被别人推进 → 400。
 */
export async function updateOrderStatus(prisma: PrismaClient, auth: AuthContext, orderId: string, next: OrderStatus) {
  const order = await prisma.order.findFirst({ where: { id: orderId, kitchenId: auth.kitchenId } });
  if (!order) throw AppError.notFound('订单不存在');
  const idx = ORDER_FLOW.indexOf(order.status as OrderStatus);
  const expected = idx >= 0 && idx + 1 < ORDER_FLOW.length ? ORDER_FLOW[idx + 1] : null;
  if (!expected || next !== expected) {
    throw AppError.validation(`订单当前为 ${order.status}，只能推进到 ${expected ?? '（已完结，不可推进）'}`);
  }
  const data: Prisma.OrderUpdateInput = { status: next };
  if (next === 'PREPARING' && !order.chefId) data.chefId = auth.userId;
  if (next === 'SERVED') data.servedAt = new Date();
  const { count } = await prisma.order.updateMany({
    where: { id: order.id, kitchenId: auth.kitchenId, status: order.status },
    data,
  });
  if (count !== 1) {
    throw AppError.validation(`订单状态已变化（当前不是 ${order.status}），请刷新后重试`);
  }
  return prisma.order.findUniqueOrThrow({ where: { id: order.id }, include: itemInclude });
}
