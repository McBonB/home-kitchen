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

/** 下单：强带 kitchenId 校验菜品；Idempotency-Key 防重单；订单与快照在同一事务落下。 */
export async function createOrder(prisma: PrismaClient, auth: AuthContext, input: CreateOrderInput, idempotencyKey?: string) {
  if (idempotencyKey) {
    const existing = await prisma.order.findUnique({ where: { idempotencyKey }, include: itemInclude });
    if (existing) {
      if (existing.kitchenId !== auth.kitchenId || existing.dinerId !== auth.userId) {
        throw AppError.conflict(ERROR_CODES.IDEMPOTENCY_CONFLICT, '幂等键已被使用');
      }
      return { order: existing, replayed: true };
    }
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
      if (existing && existing.kitchenId === auth.kitchenId && existing.dinerId === auth.userId) return { order: existing, replayed: true };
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

/** 大厨推进状态：PENDING → PREPARING → COOKING → SERVED，首次接单绑定 chefId，SERVED 记 servedAt。 */
export async function updateOrderStatus(prisma: PrismaClient, auth: AuthContext, orderId: string, next: OrderStatus) {
  const order = await prisma.order.findFirst({ where: { id: orderId, kitchenId: auth.kitchenId }, include: itemInclude });
  if (!order) throw AppError.notFound('订单不存在');
  const idx = ORDER_FLOW.indexOf(order.status as OrderStatus);
  const expected = idx >= 0 && idx + 1 < ORDER_FLOW.length ? ORDER_FLOW[idx + 1] : null;
  if (!expected || next !== expected) {
    throw AppError.validation(`订单当前为 ${order.status}，只能推进到 ${expected ?? '（已完结，不可推进）'}`);
  }
  const updated = await prisma.$transaction(async (tx) => {
    const data: Prisma.OrderUpdateInput = { status: next };
    if (next === 'PREPARING' && !order.chefId) data.chefId = auth.userId;
    if (next === 'SERVED') data.servedAt = new Date();
    return tx.order.update({ where: { id: order.id }, data, include: itemInclude });
  });
  return updated;
}
