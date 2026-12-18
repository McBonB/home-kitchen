import type { PrismaClient } from '@prisma/client';
import { ERROR_CODES } from '../../../../shared/constants';
import { AppError } from '../../lib/errors';
import type { AuthContext } from '../../plugins/auth';
import { shanghaiDateKey, shanghaiDayStart } from '../../lib/time';
import { computeChefBadges } from './badges';
import type { CreateReviewInput } from './schema';

type Auth = AuthContext;

type ReviewRow = {
  id: string; orderId: string; dishId: string; dinerId: string; chefId: string | null; rating: number; praiseTags: string;
  comment: string | null; photoUrl: string | null; syncedToCover: boolean; createdAt: Date;
  dish: { name: string; coverUrl: string | null } | null;
};

const round1 = (n: number) => Math.round(n * 10) / 10;
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'zh-Hans-CN');

function parseTags(raw: string): string[] {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** 月份（东八区）整月起止 [start, end)；month 缺省为当前东八区月份 */
export function monthRange(month?: string, now: Date = new Date()): { month: string; start: Date; end: Date } {
  const m = month ?? shanghaiDateKey(now).slice(0, 7);
  const [y, mm] = m.split('-').map(Number);
  const start = shanghaiDayStart(`${m}-01`);
  const nextKey = mm === 12 ? `${y + 1}-01-01` : `${y}-${String(mm + 1).padStart(2, '0')}-01`;
  return { month: m, start, end: shanghaiDayStart(nextKey) };
}

function monthWindow(month: string) {
  const r = monthRange(month);
  return { gte: r.start, lt: r.end };
}

async function nicknames(prisma: PrismaClient, ids: Array<string | null>): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))];
  if (wanted.length === 0) return new Map();
  const users = await prisma.user.findMany({ where: { id: { in: wanted } }, select: { id: true, nickname: true } });
  return new Map(users.map((u) => [u.id, u.nickname ?? '']));
}

// ---------------------------------------------------------------- 饭后打卡

/** 待打卡：当前厨房内我的已开饭订单（最近 30 单）里至少有 1 道菜尚未打卡的订单 */
export async function listPendingReviewOrders(prisma: PrismaClient, auth: Auth) {
  const orders = await prisma.order.findMany({
    where: { kitchenId: auth.kitchenId, dinerId: auth.userId, status: 'SERVED' },
    orderBy: [{ servedAt: 'desc' }, { createdAt: 'desc' }],
    take: 30,
    include: { items: true, reviews: { where: { dinerId: auth.userId }, select: { dishId: true } } },
  });
  const names = await nicknames(prisma, orders.map((o) => o.chefId));
  const dishes = orders.length
    ? await prisma.dish.findMany({ where: { id: { in: [...new Set(orders.flatMap((o) => o.items.map((i) => i.dishId)))] } }, select: { id: true, coverUrl: true, category: { select: { slotType: true } } } })
    : [];
  const dishById = new Map(dishes.map((d) => [d.id, d]));

  return orders
    .map((o) => {
      const reviewed = new Set(o.reviews.map((r) => r.dishId));
      const merged = new Map<string, { dishId: string; dishName: string; quantity: number; slotType: string }>();
      for (const it of o.items) {
        const cur = merged.get(it.dishId);
        if (cur) cur.quantity += it.quantity;
        else merged.set(it.dishId, { dishId: it.dishId, dishName: it.dishNameSnapshot, quantity: it.quantity, slotType: dishById.get(it.dishId)?.category.slotType ?? 'OTHER' });
      }
      return {
        id: o.id,
        servedAt: o.servedAt,
        createdAt: o.createdAt,
        chefId: o.chefId,
        chefNickname: o.chefId ? names.get(o.chefId) ?? '' : '',
        dishes: [...merged.values()].map((d) => {
          const dish = dishById.get(d.dishId);
          return { dishId: d.dishId, dishName: d.dishName, coverUrl: dish?.coverUrl ?? null, slotType: d.slotType, quantity: d.quantity, reviewed: reviewed.has(d.dishId) };
        }),
      };
    })
    .filter((o) => o.dishes.some((d) => !d.reviewed));
}

/** 打卡：单事务内 校验订单 → 当事人 → 菜在本单 → 防重复 → 写 Review → 重算均分 →（可选）同步封面 */
export async function createOrderReview(prisma: PrismaClient, auth: Auth, orderId: string, input: CreateReviewInput) {
  return prisma.$transaction(async (tx) => {
    const order = await tx.order.findFirst({ where: { id: orderId, kitchenId: auth.kitchenId }, include: { items: true } });
    if (!order) throw AppError.notFound('订单不存在');
    if (order.status !== 'SERVED') throw AppError.validation('订单开饭后才能打卡评价哦');
    if (order.dinerId !== auth.userId) throw new AppError(ERROR_CODES.FORBIDDEN, '只有本单食客可以打卡评价');
    if (!order.items.some((i) => i.dishId === input.dishId)) throw AppError.validation('这道菜不在本单内');

    const dup = await tx.review.findFirst({ where: { kitchenId: auth.kitchenId, orderId: order.id, dishId: input.dishId, dinerId: auth.userId }, select: { id: true } });
    if (dup) throw AppError.conflict(ERROR_CODES.REVIEW_ALREADY_EXISTS, '这道菜已经打过卡啦');

    const photoUrl = input.photoUrl ?? null;
    const coverSynced = Boolean(input.syncToCover && photoUrl);
    const review = await tx.review.create({
      data: {
        kitchenId: auth.kitchenId,
        orderId: order.id,
        dishId: input.dishId,
        dinerId: auth.userId,
        chefId: order.chefId ?? null,
        rating: input.rating,
        praiseTags: JSON.stringify(input.praiseTags),
        comment: input.comment ?? null,
        photoUrl,
        syncedToCover: coverSynced,
      },
    });

    const agg = await tx.review.aggregate({ where: { kitchenId: auth.kitchenId, dishId: input.dishId }, _avg: { rating: true } });
    const dishAvgRating = round1(agg._avg.rating ?? 0);
    await tx.dish.update({
      where: { id: input.dishId },
      data: { avgRating: dishAvgRating, ...(coverSynced ? { coverUrl: photoUrl } : {}) },
    });
    return { review, dishAvgRating, coverSynced };
  });
}

function presentReview(r: ReviewRow, dinerNickname: string, chefNickname: string) {
  return {
    id: r.id,
    orderId: r.orderId,
    dishId: r.dishId,
    dishName: r.dish?.name ?? '',
    dishCoverUrl: r.dish?.coverUrl ?? null,
    dinerNickname,
    chefNickname,
    rating: r.rating,
    praiseTags: parseTags(r.praiseTags),
    comment: r.comment,
    photoUrl: r.photoUrl,
    syncedToCover: r.syncedToCover,
    dateKey: shanghaiDateKey(r.createdAt),
    createdAt: r.createdAt,
  };
}

/** 打卡流：本厨房按 createdAt DESC；可按东八区整月与 dishId 过滤 */
export async function listReviews(prisma: PrismaClient, auth: Auth, q: { month?: string; dishId?: string; limit: number }) {
  const where = {
    kitchenId: auth.kitchenId,
    ...(q.dishId ? { dishId: q.dishId } : {}),
    ...(q.month ? { createdAt: monthWindow(q.month) } : {}),
  };
  const rows: ReviewRow[] = await prisma.review.findMany({ where, orderBy: { createdAt: 'desc' }, take: q.limit, include: { dish: { select: { name: true, coverUrl: true } } } });
  const diners = await nicknames(prisma, rows.map((r) => r.dinerId));
  const chefs = await nicknames(prisma, rows.map((r) => r.chefId));
  return rows.map((r) => presentReview(r, diners.get(r.dinerId) ?? '', r.chefId ? chefs.get(r.chefId) ?? '' : ''));
}

// ---------------------------------------------------------------- 吃货日历 + 三大榜单 + 厨神徽章

export async function diningStats(prisma: PrismaClient, auth: Auth, month?: string, now: Date = new Date()) {
  const kitchenId = auth.kitchenId;
  const { month: m, start, end } = monthRange(month, now);

  // 1) 日历：已开饭订单按 servedAt ?? createdAt 落东八区自然日
  const orders = await prisma.order.findMany({
    where: { kitchenId, status: 'SERVED', OR: [{ servedAt: { gte: start, lt: end } }, { servedAt: null, createdAt: { gte: start, lt: end } }] },
    select: { servedAt: true, createdAt: true, items: { select: { dishNameSnapshot: true } } },
  });
  const reviews = await prisma.review.findMany({
    where: { kitchenId, createdAt: { gte: start, lt: end } },
    select: { createdAt: true, photoUrl: true, rating: true },
  });
  const days = new Map<string, { date: string; mealCount: number; reviewCount: number; dishes: Set<string>; photos: string[] }>();
  const day = (key: string) => {
    let d = days.get(key);
    if (!d) { d = { date: key, mealCount: 0, reviewCount: 0, dishes: new Set(), photos: [] }; days.set(key, d); }
    return d;
  };
  for (const o of orders) {
    const d = day(shanghaiDateKey(o.servedAt ?? o.createdAt));
    d.mealCount += 1;
    for (const it of o.items) d.dishes.add(it.dishNameSnapshot);
  }
  for (const r of reviews) {
    const d = day(shanghaiDateKey(r.createdAt));
    d.reviewCount += 1;
    if (r.photoUrl) d.photos.push(r.photoUrl);
  }
  // 均分直接用上面已取到的本月评价行算，避免再聚合一次
  const ratingSum = reviews.reduce((sum, r) => sum + r.rating, 0);
  const calendar = {
    month: m,
    totalMeals: orders.length,
    totalReviews: reviews.length,
    avgRating: reviews.length ? round1(ratingSum / reviews.length) : 0,
    days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)).map((d) => ({ date: d.date, mealCount: d.mealCount, reviewCount: d.reviewCount, dishes: [...d.dishes], photos: d.photos })),
  };

  // 2) 三大榜单
  const dishRows = await prisma.dish.findMany({ where: { kitchenId }, select: { id: true, name: true, coverUrl: true, isActive: true, category: { select: { slotType: true } } } });
  const dishById = new Map(dishRows.map((d) => [d.id, d]));
  // COUNT/SUM 在 SQLite 驱动里是 BigInt，统一转 Number
  const mostRows = await prisma.$queryRaw<{ dishId: string; qty: bigint; times: bigint }[]>`
    SELECT oi.dishId AS dishId, SUM(oi.quantity) AS qty, COUNT(DISTINCT oi.orderId) AS times
    FROM OrderItem oi JOIN "Order" o ON o.id = oi.orderId
    WHERE o.kitchenId = ${kitchenId} AND o.status != 'CANCELLED'
    GROUP BY oi.dishId`;
  const mostOrdered = mostRows
    .flatMap((r) => { const d = dishById.get(r.dishId); return d ? [{ dishId: d.id, name: d.name, coverUrl: d.coverUrl, slotType: d.category.slotType, totalQuantity: Number(r.qty), orderTimes: Number(r.times) }] : []; })
    .sort((a, b) => b.totalQuantity - a.totalQuantity || byName(a, b))
    .slice(0, 10);

  const ratingRows = await prisma.review.groupBy({ by: ['dishId'], where: { kitchenId }, _avg: { rating: true }, _count: { _all: true } });
  const topRated = ratingRows
    .flatMap((r) => { const d = dishById.get(r.dishId); return d ? [{ dishId: d.id, name: d.name, coverUrl: d.coverUrl, slotType: d.category.slotType, avgRating: round1(r._avg.rating ?? 0), reviewCount: r._count._all }] : []; })
    .sort((a, b) => b.avgRating - a.avgRating || b.reviewCount - a.reviewCount || byName(a, b))
    .slice(0, 10);

  // 最近一次非取消订单时间：取本厨房全部非取消订单在内存里按 dishId 取最大（servedAt ?? createdAt）
  const lastByDish = new Map<string, Date>();
  const ordered = await prisma.order.findMany({ where: { kitchenId, status: { not: 'CANCELLED' } }, select: { servedAt: true, createdAt: true, items: { select: { dishId: true } } } });
  for (const o of ordered) {
    const t = o.servedAt ?? o.createdAt;
    for (const it of o.items) {
      const cur = lastByDish.get(it.dishId);
      if (!cur || t.getTime() > cur.getTime()) lastByDish.set(it.dishId, t);
    }
  }
  const nowTs = now.getTime();
  const DAY = 24 * 60 * 60 * 1000;
  const longTimeNoCook = dishRows
    .filter((d) => d.isActive)
    .map((d) => {
      const last = lastByDish.get(d.id) ?? null;
      return { dishId: d.id, name: d.name, coverUrl: d.coverUrl, slotType: d.category.slotType, lastOrderedAt: last, daysSince: last ? Math.max(0, Math.floor((nowTs - last.getTime()) / DAY)) : null };
    })
    .sort((a, b) => {
      if (a.lastOrderedAt === null && b.lastOrderedAt === null) return byName(a, b);
      if (a.lastOrderedAt === null) return -1;
      if (b.lastOrderedAt === null) return 1;
      return a.lastOrderedAt.getTime() - b.lastOrderedAt.getTime() || byName(a, b);
    })
    .slice(0, 10);

  // 3) 厨神徽章
  const members = await prisma.kitchenMember.findMany({ where: { kitchenId }, select: { userId: true, currentRole: true, user: { select: { nickname: true, avatarUrl: true } } }, orderBy: { joinedAt: 'asc' } });
  const memberIds = members.map((x) => x.userId);
  const served = memberIds.length
    ? await prisma.order.findMany({
        where: { kitchenId, status: 'SERVED', chefId: { in: memberIds } },
        select: { id: true, chefId: true, servedAt: true, createdAt: true, items: { select: { dishId: true, quantity: true } } },
      })
    : [];
  const chefReviews = memberIds.length
    ? await prisma.review.findMany({ where: { kitchenId, chefId: { in: memberIds } }, select: { orderId: true, chefId: true, rating: true } })
    : [];
  const chefBadges = computeChefBadges(
    members.map((x) => ({ userId: x.userId, nickname: x.user.nickname, avatarUrl: x.user.avatarUrl, currentRole: x.currentRole })),
    served,
    chefReviews,
    new Map(dishRows.map((d) => [d.id, d.name])),
  );

  return { calendar, rankings: { mostOrdered, topRated, longTimeNoCook }, chefBadges };
}
