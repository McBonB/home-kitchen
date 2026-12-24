import { Prisma, type PrismaClient } from '@prisma/client';
import { ERROR_CODES } from '../../../../shared/constants';
import { AppError } from '../../lib/errors';
import { safeJson } from './view';

export type Tx = Prisma.TransactionClient | PrismaClient;

export interface DishIngredientView { id: string; ingredientId: string; name: string; unit: string; iconKey: string | null; imageUrl: string | null; quantity: number; isOptional: boolean }
export interface RecipeStepView { id: string; stepOrder: number; instruction: string; imageUrl: string | null }
export interface DishDetailView {
  id: string; kitchenId: string; categoryId: string; categoryName: string | null; slotType: string | null; name: string; coverUrl: string | null;
  cookMinutes: number; defaultPaymentType: string; defaultPrice: number; tasteOptions: string[]; isActive: boolean; createdAt: Date;
  ingredients: DishIngredientView[]; steps: RecipeStepView[];
}

const dishSelect = { id: true, kitchenId: true, categoryId: true, name: true, coverUrl: true, cookMinutes: true, defaultPaymentType: true, defaultPrice: true, tasteOptions: true, isActive: true, createdAt: true, category: { select: { name: true, slotType: true } } } as const;
type DishRow = Prisma.DishGetPayload<{ select: typeof dishSelect }>;

const ingredientSelect = { id: true, ingredientId: true, quantity: true, isOptional: true, ingredient: { select: { name: true, unit: true, iconKey: true, imageUrl: true } } } as const;
const stepSelect = { id: true, stepOrder: true, instruction: true, imageUrl: true } as const;

function dishView(d: DishRow, ingredients: Prisma.DishIngredientGetPayload<{ select: typeof ingredientSelect }>[], steps: Prisma.RecipeStepGetPayload<{ select: typeof stepSelect }>[]): DishDetailView {
  const { category, tasteOptions, ...rest } = d;
  return {
    ...rest,
    categoryName: category.name,
    slotType: category.slotType,
    tasteOptions: safeJson<string[]>(tasteOptions, []),
    ingredients: ingredients.map((l) => ({ id: l.id, ingredientId: l.ingredientId, quantity: l.quantity, isOptional: l.isOptional, ...l.ingredient })),
    steps: steps.map((s) => ({ ...s })).sort((a, b) => a.stepOrder - b.stepOrder),
  };
}

/** 分类：跨厨房一律 404。 */
export async function getCategoryOr404(db: Tx, kitchenId: string, id: string) {
  const c = await db.category.findFirst({ where: { id, kitchenId } });
  if (!c) throw AppError.notFound('分类不存在');
  return c;
}

export async function getDishOr404(db: Tx, kitchenId: string, id: string) {
  const d = await db.dish.findFirst({ where: { id, kitchenId }, select: { id: true } });
  if (!d) throw AppError.notFound('菜品不存在');
  return d;
}

/**
 * 校验配料表里的 ingredientId 全部归属当前厨房；返回按 id 索引的（已验证）原材料。
 * 任何一个不属于本厨房都拒绝（不泄露对方是否存在）。
 */
export async function assertIngredientsBelongToKitchen(db: Tx, kitchenId: string, ids: string[]) {
  const unique = [...new Set(ids)];
  if (!unique.length) return;
  const n = await db.ingredient.count({ where: { kitchenId, id: { in: unique } } });
  if (n !== unique.length) throw AppError.validation('配料表里有不属于当前厨房的原材料', { ingredientIds: ids });
}

async function writeIngredientsAndSteps(db: Tx, dishId: string, ingredients: Array<{ ingredientId: string; quantity: number; isOptional: boolean }>, steps: Array<{ instruction: string; imageUrl: string | null }>) {
  await db.dishIngredient.createMany({ data: ingredients.map((l) => ({ dishId, ingredientId: l.ingredientId, quantity: l.quantity, isOptional: l.isOptional })) });
  // stepOrder 从 1 连续编号，写入前先校验，避免 unique(dishId, stepOrder) 抛成 500
  await db.recipeStep.createMany({ data: steps.map((s, i) => ({ dishId, stepOrder: i + 1, instruction: s.instruction, imageUrl: s.imageUrl })) });
}

/** 新建菜品 + 配料 + 步骤：单事务；categoryId 与全部 ingredientId 必须属于当前厨房。 */
export async function createDish(prisma: PrismaClient, kitchenId: string, input: {
  name: string; categoryId: string; coverUrl: string | null; cookMinutes: number; defaultPaymentType: string; defaultPrice: number; tasteOptions: string[]; isActive: boolean;
  ingredients: Array<{ ingredientId: string; quantity: number; isOptional: boolean }>; steps: Array<{ instruction: string; imageUrl: string | null }>;
}): Promise<DishDetailView> {
  const { ingredients, steps, tasteOptions, ...base } = input;
  return prisma.$transaction(async (tx) => {
    await getCategoryOr404(tx, kitchenId, base.categoryId);
    await assertIngredientsBelongToKitchen(tx, kitchenId, ingredients.map((l) => l.ingredientId));
    const dish = await tx.dish.create({ data: { ...base, kitchenId, tasteOptions: JSON.stringify(tasteOptions) }, select: dishSelect });
    await writeIngredientsAndSteps(tx, dish.id, ingredients, steps);
    return dishView(dish, await tx.dishIngredient.findMany({ where: { dishId: dish.id }, select: ingredientSelect }), await tx.recipeStep.findMany({ where: { dishId: dish.id }, select: stepSelect, orderBy: { stepOrder: 'asc' } }));
  });
}

/** 更新菜品：单事务；传了 ingredients / steps 才整体替换，同样校验归属当前厨房。 */
export async function updateDish(prisma: PrismaClient, kitchenId: string, id: string, input: Partial<{
  name: string; categoryId: string; coverUrl: string | null; cookMinutes: number; defaultPaymentType: string; defaultPrice: number; tasteOptions: string[]; isActive: boolean;
  ingredients: Array<{ ingredientId: string; quantity: number; isOptional: boolean }>; steps: Array<{ instruction: string; imageUrl: string | null }>;
}>): Promise<DishDetailView> {
  return prisma.$transaction(async (tx) => {
    await getDishOr404(tx, kitchenId, id);
    const { ingredients, steps, tasteOptions, ...base } = input;
    if (input.categoryId !== undefined) await getCategoryOr404(tx, kitchenId, input.categoryId);
    if (ingredients) await assertIngredientsBelongToKitchen(tx, kitchenId, ingredients.map((l) => l.ingredientId));
    const dish = await tx.dish.update({
      where: { id },
      data: { ...base, ...(tasteOptions ? { tasteOptions: JSON.stringify(tasteOptions) } : {}) },
      select: dishSelect,
    });
    if (ingredients) {
      await tx.dishIngredient.deleteMany({ where: { dishId: id } });
      await writeIngredientsAndSteps(tx, id, ingredients, []);
    }
    if (steps) {
      await tx.recipeStep.deleteMany({ where: { dishId: id } });
      await writeIngredientsAndSteps(tx, id, [], steps);
    }
    return dishView(dish, await tx.dishIngredient.findMany({ where: { dishId: id }, select: ingredientSelect }), await tx.recipeStep.findMany({ where: { dishId: id }, select: stepSelect, orderBy: { stepOrder: 'asc' } }));
  });
}

export async function getDishDetail(db: Tx, kitchenId: string, id: string): Promise<DishDetailView> {
  const dish = await db.dish.findFirst({ where: { id, kitchenId }, select: dishSelect });
  if (!dish) throw AppError.notFound('菜品不存在');
  const [ingredients, steps] = await Promise.all([
    db.dishIngredient.findMany({ where: { dishId: id }, select: ingredientSelect }),
    db.recipeStep.findMany({ where: { dishId: id }, select: stepSelect, orderBy: { stepOrder: 'asc' } }),
  ]);
  return dishView(dish, ingredients, steps);
}

/** 分类下仍有菜品时拒绝删除（避免级联删掉菜谱与历史订单引用）。 */
export async function deleteCategory(prisma: PrismaClient, kitchenId: string, id: string) {
  await prisma.$transaction(async (tx) => {
    const c = await getCategoryOr404(tx, kitchenId, id);
    const used = await tx.dish.count({ where: { categoryId: c.id } });
    if (used > 0) throw AppError.validation(`「${c.name}」下还有 ${used} 道菜，先移走或删除菜品`);
    await tx.category.delete({ where: { id: c.id } });
  });
}

/** 菜品彻底删除守卫文案（有历史订单 / 打卡时拒绝，HTTP 409） */
export const DISH_HAS_HISTORY_MESSAGE = '这道菜已有历史订单或打卡记录，不能彻底删除，请改用下架';

/**
 * 菜品彻底删除（v7 管理后台）：单事务、强带 kitchenId。
 * 有任何 OrderItem / Review 引用 → 409；否则先解绑 DishWish.convertedDishId，再删菜品
 * （schema 里 DishIngredient / RecipeStep 对 Dish 为 onDelete: Cascade，一并清掉）。
 */
export async function hardDeleteDish(prisma: PrismaClient, kitchenId: string, id: string) {
  await prisma.$transaction(async (tx) => {
    const dish = await tx.dish.findFirst({ where: { id, kitchenId }, select: { id: true } });
    if (!dish) throw AppError.notFound('菜品不存在');
    const [orderItemCount, reviewCount] = await Promise.all([
      tx.orderItem.count({ where: { dishId: id } }),
      tx.review.count({ where: { dishId: id } }),
    ]);
    if (orderItemCount > 0 || reviewCount > 0) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, DISH_HAS_HISTORY_MESSAGE, { orderItemCount, reviewCount }, 409);
    }
    await tx.dishWish.updateMany({ where: { kitchenId, convertedDishId: id }, data: { convertedDishId: null } });
    await tx.dish.delete({ where: { id } });
  });
  return { id, deleted: true as const };
}

export function isUniqueViolation(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
}
