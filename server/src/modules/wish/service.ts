import type { DishWish, Prisma, PrismaClient } from '@prisma/client';
import { PAYMENT_TYPES } from '../../../../shared/constants';
import { AppError } from '../../lib/errors';
import { createWishSchema, resolveWishSchema, type CreateWishInput, type ResolveWishInput, type WishStatusFilter } from './schema';

export const DEFAULT_DECLINE_REPLY = '大厨记下啦，下次安排';

const WISH_SELECT = {
  id: true, kitchenId: true, dinerId: true, dishName: true, referenceImageUrl: true, bountyPaymentType: true, bountyAmount: true,
  note: true, status: true, chefReply: true, convertedDishId: true, createdAt: true,
  convertedDish: { select: { id: true, name: true, coverUrl: true, isActive: true } },
} as const;

type WishRow = DishWish & { convertedDish: { id: string; name: string; coverUrl: string | null; isActive: boolean } | null };

/** DishWish 与 User 没有关联：食客昵称按 id 批量查（严格限定在本厨房成员内）。 */
async function presentWishes(tx: Prisma.TransactionClient | PrismaClient, kitchenId: string, rows: WishRow[]) {
  const ids = [...new Set(rows.map((r) => r.dinerId))];
  const users = ids.length ? await tx.kitchenMember.findMany({ where: { kitchenId, userId: { in: ids } }, select: { userId: true, user: { select: { nickname: true } } } }) : [];
  const nick = new Map(users.map((u) => [u.userId, u.user.nickname ?? '小馆成员']));
  return rows.map((w) => ({
    id: w.id,
    dishName: w.dishName,
    referenceImageUrl: w.referenceImageUrl,
    bountyPaymentType: w.bountyPaymentType,
    bountyAmount: w.bountyAmount,
    note: w.note,
    status: w.status,
    chefReply: w.chefReply,
    convertedDishId: w.convertedDishId,
    createdAt: w.createdAt,
    dinerId: w.dinerId,
    dinerNickname: nick.get(w.dinerId) ?? '小馆成员',
    convertedDish: w.convertedDish ? { id: w.convertedDish.id, name: w.convertedDish.name, coverUrl: w.convertedDish.coverUrl, isActive: w.convertedDish.isActive } : null,
  }));
}

/** 本厨房许愿列表（createdAt DESC）+ 待接招数；严格 kitchenId 隔离。 */
export async function listWishes(prisma: PrismaClient, kitchenId: string, status: WishStatusFilter) {
  const [rows, openCount] = await Promise.all([
    prisma.dishWish.findMany({ where: { kitchenId, ...(status ? { status } : {}) }, select: WISH_SELECT, orderBy: { createdAt: 'desc' } }),
    prisma.dishWish.count({ where: { kitchenId, status: 'OPEN' } }),
  ]);
  return { items: await presentWishes(prisma, kitchenId, rows), openCount };
}

/** 食客提交许愿。 */
export async function createWish(prisma: PrismaClient, auth: { kitchenId: string; userId: string }, raw: unknown) {
  const body: CreateWishInput = createWishSchema.parse(raw);
  const row = await prisma.dishWish.create({
    data: { kitchenId: auth.kitchenId, dinerId: auth.userId, dishName: body.dishName, referenceImageUrl: body.referenceImageUrl, bountyPaymentType: body.bountyPaymentType, bountyAmount: body.bountyAmount, note: body.note, status: 'OPEN' },
    select: WISH_SELECT,
  });
  return (await presentWishes(prisma, auth.kitchenId, [row]))[0];
}

/**
 * 大厨处理许愿（单事务）：原子条件更新 OPEN→目标状态防并发重复处理；
 * ACCEPTED 可绑定已有菜品或一键建正式 Dish 并回写 convertedDishId；DECLINED 写 chefReply。
 */
export async function resolveWish(prisma: PrismaClient, auth: { kitchenId: string; userId: string }, id: string, raw: unknown) {
  const body: ResolveWishInput = resolveWishSchema.parse(raw);
  return prisma.$transaction(async (tx) => {
    const wish = await tx.dishWish.findFirst({ where: { id, kitchenId: auth.kitchenId }, select: { id: true, dishName: true, referenceImageUrl: true, bountyPaymentType: true, bountyAmount: true, dinerId: true } });
    if (!wish) throw AppError.notFound('许愿不存在');

    const patch: Prisma.DishWishUpdateManyMutationInput = { status: body.action, chefReply: body.action === 'DECLINED' ? (body.chefReply?.trim() || DEFAULT_DECLINE_REPLY) : (body.chefReply?.trim() || null) };
    const claimed = await tx.dishWish.updateMany({ where: { id: wish.id, kitchenId: auth.kitchenId, status: 'OPEN' }, data: patch });
    if (claimed.count === 0) throw AppError.validation('该许愿已处理，请勿重复操作');

    let dishId: string | null = null;
    if (body.action === 'ACCEPTED') {
      if (body.convertedDishId) {
        const dish = await tx.dish.findFirst({ where: { id: body.convertedDishId, kitchenId: auth.kitchenId }, select: { id: true } });
        if (!dish) throw AppError.notFound('菜品不存在');
        dishId = dish.id;
      } else {
        let categoryId = body.categoryId;
        if (categoryId) {
          const cat = await tx.category.findFirst({ where: { id: categoryId, kitchenId: auth.kitchenId }, select: { id: true } });
          if (!cat) throw AppError.notFound('分类不存在');
        } else {
          const first = await tx.category.findFirst({ where: { kitchenId: auth.kitchenId }, select: { id: true }, orderBy: { sortOrder: 'asc' } });
          if (!first) throw AppError.validation('本厨房还没有菜单分类，先建一个分类再接招');
          categoryId = first.id;
        }
        const paymentType = (PAYMENT_TYPES as readonly string[]).includes(wish.bountyPaymentType) ? (wish.bountyPaymentType as (typeof PAYMENT_TYPES)[number]) : 'HUG';
        const price = Math.min(999, Math.max(0, wish.bountyAmount));
        const dish = await tx.dish.create({
          data: { kitchenId: auth.kitchenId, categoryId, name: wish.dishName, coverUrl: body.coverUrl === undefined ? wish.referenceImageUrl : body.coverUrl, cookMinutes: body.cookMinutes, defaultPaymentType: body.defaultPaymentType ?? paymentType, defaultPrice: body.defaultPrice ?? price, isActive: true },
          select: { id: true },
        });
        dishId = dish.id;
      }
      await tx.dishWish.update({ where: { id: wish.id }, data: { convertedDishId: dishId } });
    }

    const row = await tx.dishWish.findUniqueOrThrow({ where: { id: wish.id }, select: WISH_SELECT });
    return { wish: (await presentWishes(tx, auth.kitchenId, [row]))[0], dinerId: wish.dinerId };
  });
}

export type ResolvedWish = Awaited<ReturnType<typeof resolveWish>>;
