import { ERROR_CODES } from '../../../../shared/constants';
import type { Prisma, PrismaClient } from '@prisma/client';
import { AppError } from '../../lib/errors';
import { shanghaiDateKey } from '../../lib/time';
import { type CreateDishInput, type CreateRestaurantInput, type ListRestaurantsQuery, type UpdateDishInput, type UpdateRestaurantInput } from './schema';

export { createRecord, deleteRecord, listRecords, updateRecord } from './records';

type Auth = { kitchenId: string; userId: string };
type Tx = Prisma.TransactionClient | PrismaClient;

/** 招牌菜标准化键：去首尾、连续空白压成一个、小写（与 nameLower 落库规则一致）。 */
export function normalizeDishKey(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

const DISH_ORDER: Prisma.Enumerable<Prisma.RestaurantDishOrderByWithRelationInput> = [{ isMustOrder: 'desc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }];
const DISH_SELECT = { id: true, restaurantId: true, name: true, nameLower: true, isMustOrder: true, priceYuan: true, note: true, photoUrl: true, sortOrder: true, createdAt: true } as const;
const RESTAURANT_SELECT = {
  id: true, name: true, cuisine: true, area: true, avgPriceYuan: true, rating: true, isFavorite: true, coverUrl: true, note: true, createdAt: true, updatedAt: true,
  dishes: { select: DISH_SELECT, orderBy: DISH_ORDER },
} as const;

type RestaurantRow = Prisma.RestaurantGetPayload<{ select: typeof RESTAURANT_SELECT }>;
type DishRow = Prisma.RestaurantDishGetPayload<{ select: typeof DISH_SELECT }>;

export interface RestaurantView {
  id: string; name: string; cuisine: string; area: string | null; avgPriceYuan: number | null; rating: number; isFavorite: boolean;
  coverUrl: string | null; note: string | null; createdAt: Date; updatedAt: Date;
  dishes: DishRow[]; matchedDishes: DishRow[]; visitCount: number; lastVisitDate: string | null;
}

const isUniqueViolation = (e: unknown) => (e as { code?: string } | null)?.code === 'P2002';
const dupName = (what: string) => AppError.conflict(ERROR_CODES.DUPLICATE_NAME, `本厨房已经有叫「${what}」的啦，换一个吧`);

export function dishView(d: DishRow) {
  return { id: d.id, restaurantId: d.restaurantId, name: d.name, nameLower: d.nameLower, isMustOrder: d.isMustOrder, priceYuan: d.priceYuan, note: d.note, photoUrl: d.photoUrl, sortOrder: d.sortOrder, createdAt: d.createdAt };
}

async function ownedRestaurant(tx: Tx, kitchenId: string, id: string) {
  const row = await tx.restaurant.findFirst({ where: { id, kitchenId }, select: { id: true, name: true } });
  if (!row) throw AppError.notFound('餐厅不存在');
  return row;
}

async function ownedDish(tx: Tx, kitchenId: string, id: string) {
  const row = await tx.restaurantDish.findFirst({ where: { id, kitchenId }, select: { id: true, restaurantId: true } });
  if (!row) throw AppError.notFound('招牌菜不存在');
  return row;
}

async function assertRestaurantNameFree(tx: Tx, kitchenId: string, name: string, excludeId?: string) {
  const hit = await tx.restaurant.findFirst({ where: { kitchenId, name, ...(excludeId ? { id: { not: excludeId } } : {}) }, select: { id: true } });
  if (hit) throw dupName(name);
}

/** 同餐厅 nameLower 查重（批内按 key 去重后与库比对）；重复 → 409。 */
async function assertDishNamesFree(tx: Tx, restaurantId: string, names: string[], excludeId?: string) {
  const keys = [...new Set(names.map(normalizeDishKey))];
  const existing = await tx.restaurantDish.findFirst({ where: { restaurantId, nameLower: { in: keys }, ...(excludeId ? { id: { not: excludeId } } : {}) }, select: { name: true } });
  if (existing) throw AppError.conflict(ERROR_CODES.DUPLICATE_NAME, `这家店已经记过「${existing.name}」啦`);
}

/** 在事务里写招牌菜：同批 nameLower 重名只写第一条；追加到现有排序末尾。 */
async function createDishesInTx(tx: Prisma.TransactionClient, kitchenId: string, restaurantId: string, inputs: CreateDishInput[]) {
  const names = inputs.map((i) => i.name.trim());
  await assertDishNamesFree(tx, restaurantId, names);
  const seen = new Set<string>();
  const rows: DishRow[] = [];
  let sortOrder = await tx.restaurantDish.count({ where: { restaurantId } });
  for (let i = 0; i < inputs.length; i++) {
    const key = normalizeDishKey(names[i]);
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(await tx.restaurantDish.create({
      data: { kitchenId, restaurantId, name: names[i], nameLower: key, isMustOrder: inputs[i].isMustOrder, priceYuan: inputs[i].priceYuan, note: inputs[i].note, photoUrl: inputs[i].photoUrl, sortOrder: sortOrder++ },
      select: DISH_SELECT,
    }));
  }
  return rows;
}

// ---------------------------------------------------------------- 视图

async function visitStats(tx: Tx, kitchenId: string) {
  const visits = await tx.diningOutRecord.groupBy({ by: ['restaurantId'], where: { kitchenId }, _count: { _all: true }, _max: { visitDate: true } });
  return new Map(visits.map((v) => [v.restaurantId, { visitCount: v._count._all, lastVisitDate: v._max.visitDate }]));
}

function toView(r: RestaurantRow, stat: Map<string, { visitCount: number; lastVisitDate: string | null }>, matched: DishRow[] = []): RestaurantView {
  const s = stat.get(r.id);
  return {
    id: r.id, name: r.name, cuisine: r.cuisine, area: r.area, avgPriceYuan: r.avgPriceYuan, rating: r.rating, isFavorite: r.isFavorite,
    coverUrl: r.coverUrl, note: r.note, createdAt: r.createdAt, updatedAt: r.updatedAt,
    dishes: r.dishes.map(dishView), matchedDishes: matched.map(dishView), visitCount: s?.visitCount ?? 0, lastVisitDate: s?.lastVisitDate ?? null,
  };
}

/** 热门招牌菜：按本厨房全部餐厅的 nameLower 聚合（展示名取最早那条），前 20；菜系去重排序。不受列表筛选影响。 */
function aggregateDishes(rows: RestaurantRow[]) {
  const agg = new Map<string, { name: string; restaurantIds: Set<string>; mustOrderCount: number; first: Date }>();
  for (const r of rows) {
    for (const d of r.dishes) {
      const a = agg.get(d.nameLower) ?? { name: d.name, restaurantIds: new Set<string>(), mustOrderCount: 0, first: d.createdAt };
      a.restaurantIds.add(r.id);
      if (d.isMustOrder) a.mustOrderCount++;
      if (d.createdAt < a.first) { a.first = d.createdAt; a.name = d.name; }
      agg.set(d.nameLower, a);
    }
  }
  const popularDishes = [...agg.values()]
    .map((a) => ({ name: a.name, restaurantCount: a.restaurantIds.size, mustOrderCount: a.mustOrderCount }))
    .sort((a, b) => b.restaurantCount - a.restaurantCount || b.mustOrderCount - a.mustOrderCount || a.name.localeCompare(b.name, 'zh-Hans-CN'))
    .slice(0, 20);
  const cuisines = [...new Set(rows.map((r) => r.cuisine))].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
  return { popularDishes, cuisines };
}

// ---------------------------------------------------------------- 列表

/** 宝藏餐厅列表：dish 反筛 / q 模糊 / cuisine 精确 / favoriteOnly；排序 isFavorite DESC, rating DESC, visitCount DESC, updatedAt DESC。 */
export async function listRestaurants(prisma: PrismaClient, kitchenId: string, query: ListRestaurantsQuery, now: Date = new Date()) {
  const [rows, stat] = await Promise.all([
    prisma.restaurant.findMany({ where: { kitchenId }, select: RESTAURANT_SELECT, orderBy: { updatedAt: 'desc' } }),
    visitStats(prisma, kitchenId),
  ]);
  const dishKey = query.dish ? normalizeDishKey(query.dish) : '';
  const qKey = query.q ? normalizeDishKey(query.q) : '';
  const hit = (d: DishRow, key: string) => !!key && d.nameLower.includes(key);

  let picked = rows;
  if (query.cuisine) picked = picked.filter((r) => r.cuisine === query.cuisine);
  if (query.favoriteOnly === '1') picked = picked.filter((r) => r.isFavorite);
  if (dishKey) picked = picked.filter((r) => r.dishes.some((d) => hit(d, dishKey)));
  if (qKey) picked = picked.filter((r) => [r.name, r.area ?? '', r.note ?? ''].some((s) => normalizeDishKey(s).includes(qKey)) || r.dishes.some((d) => hit(d, qKey)));

  const restaurants = picked
    .map((r) => toView(r, stat, r.dishes.filter((d) => hit(d, dishKey) || hit(d, qKey))))
    .sort((a, b) => Number(b.isFavorite) - Number(a.isFavorite) || b.rating - a.rating || b.visitCount - a.visitCount || b.updatedAt.getTime() - a.updatedAt.getTime());
  return { todayDateKey: shanghaiDateKey(now), restaurants, ...aggregateDishes(rows) };
}

// ---------------------------------------------------------------- 餐厅 CRUD

export async function createRestaurant(prisma: PrismaClient, auth: Auth, body: CreateRestaurantInput, now: Date = new Date()) {
  const name = body.name.trim();
  try {
    return await prisma.$transaction(async (tx) => {
      await assertRestaurantNameFree(tx, auth.kitchenId, name);
      const r = await tx.restaurant.create({
        data: { kitchenId: auth.kitchenId, name, cuisine: body.cuisine, area: body.area, avgPriceYuan: body.avgPriceYuan, rating: body.rating, isFavorite: body.isFavorite, coverUrl: body.coverUrl, note: body.note, createdByUserId: auth.userId },
        select: { id: true },
      });
      if (body.dishes.length) await createDishesInTx(tx, auth.kitchenId, r.id, body.dishes);
      const row = await tx.restaurant.findUniqueOrThrow({ where: { id: r.id }, select: RESTAURANT_SELECT });
      return { todayDateKey: shanghaiDateKey(now), restaurant: toView(row, await visitStats(tx, auth.kitchenId)) };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw dupName(name);
    throw e;
  }
}

export async function updateRestaurant(prisma: PrismaClient, auth: Auth, id: string, body: UpdateRestaurantInput) {
  const { dishes: _dishesNotEditableHere, ...patch } = body;
  const data: Prisma.RestaurantUpdateInput = {};
  const newName = patch.name?.trim();
  if (newName !== undefined) data.name = newName;
  if (patch.cuisine !== undefined) data.cuisine = patch.cuisine;
  if (patch.area !== undefined) data.area = patch.area;
  if (patch.avgPriceYuan !== undefined) data.avgPriceYuan = patch.avgPriceYuan;
  if (patch.rating !== undefined) data.rating = patch.rating;
  if (patch.isFavorite !== undefined) data.isFavorite = patch.isFavorite;
  if (patch.coverUrl !== undefined) data.coverUrl = patch.coverUrl;
  if (patch.note !== undefined) data.note = patch.note;
  try {
    const restaurant = await prisma.$transaction(async (tx) => {
      const cur = await ownedRestaurant(tx, auth.kitchenId, id);
      if (newName !== undefined && newName !== cur.name) await assertRestaurantNameFree(tx, auth.kitchenId, newName, cur.id);
      const row = await tx.restaurant.update({ where: { id: cur.id }, data, select: RESTAURANT_SELECT });
      return toView(row, await visitStats(tx, auth.kitchenId));
    });
    return { restaurant };
  } catch (e) {
    if (isUniqueViolation(e)) throw dupName(newName ?? '');
    throw e;
  }
}

/** 删餐厅：招牌菜与外出记录随外键级联删除。 */
export async function deleteRestaurant(prisma: PrismaClient, auth: Auth, id: string) {
  await prisma.$transaction(async (tx) => {
    const cur = await ownedRestaurant(tx, auth.kitchenId, id);
    await tx.restaurant.delete({ where: { id: cur.id } });
  });
  return { id };
}

// ---------------------------------------------------------------- 招牌菜 CRUD

export async function createDish(prisma: PrismaClient, auth: Auth, restaurantId: string, body: CreateDishInput) {
  return prisma.$transaction(async (tx) => {
    await ownedRestaurant(tx, auth.kitchenId, restaurantId);
    const [row] = await createDishesInTx(tx, auth.kitchenId, restaurantId, [body]);
    return { dish: dishView(row) };
  });
}

export async function updateDish(prisma: PrismaClient, auth: Auth, id: string, body: UpdateDishInput) {
  const data: Prisma.RestaurantDishUpdateInput = {};
  const newKey = body.name !== undefined ? normalizeDishKey(body.name) : undefined;
  if (body.name !== undefined) { data.name = body.name.trim(); data.nameLower = newKey; }
  if (body.isMustOrder !== undefined) data.isMustOrder = body.isMustOrder;
  if (body.priceYuan !== undefined) data.priceYuan = body.priceYuan;
  if (body.note !== undefined) data.note = body.note;
  if (body.photoUrl !== undefined) data.photoUrl = body.photoUrl;
  try {
    const dish = await prisma.$transaction(async (tx) => {
      const cur = await ownedDish(tx, auth.kitchenId, id);
      if (newKey !== undefined) await assertDishNamesFree(tx, cur.restaurantId, [body.name!], cur.id);
      return dishView(await tx.restaurantDish.update({ where: { id: cur.id }, data, select: DISH_SELECT }));
    });
    return { dish };
  } catch (e) {
    if (isUniqueViolation(e)) throw AppError.conflict(ERROR_CODES.DUPLICATE_NAME, `这家店已经记过「${body.name?.trim() ?? ''}」啦`);
    throw e;
  }
}

/** 删招牌菜：只删字典项，历史记录的 orderedDishes 是菜名快照，不受影响。 */
export async function deleteDish(prisma: PrismaClient, auth: Auth, id: string) {
  await prisma.$transaction(async (tx) => {
    const cur = await ownedDish(tx, auth.kitchenId, id);
    await tx.restaurantDish.delete({ where: { id: cur.id } });
  });
  return { id };
}

export type { RestaurantRow };
