import type { Prisma, PrismaClient } from '@prisma/client';
import { INGREDIENT_ICONS, matchIngredientIcon } from '../../../../shared/ingredient-icons';
import { ERROR_CODES } from '../../../../shared/constants';
import { AppError } from '../../lib/errors';

export interface IngredientView {
  id: string;
  name: string;
  unit: string;
  iconKey: string | null;
  imageUrl: string | null;
  storageZone: string;
  trackingMode: string;
  defaultShelfLifeDays: number;
  expiryWarnDays: number;
  stockStatus: string;
  /** 有效关联（在售）菜品数 */
  dishCount: number;
}

const select = {
  id: true, name: true, unit: true, iconKey: true, imageUrl: true, storageZone: true, trackingMode: true,
  defaultShelfLifeDays: true, expiryWarnDays: true, stockStatus: true,
  _count: { select: { dishIngredients: { where: { dish: { isActive: true } } } } },
} as const;

type Row = Prisma.IngredientGetPayload<{ select: typeof select }>;

function view(i: Row): IngredientView {
  const { _count, ...rest } = i;
  return { ...rest, dishCount: _count.dishIngredients };
}

/** 列表：按分区 / 追踪模式 / 图标类别 / 关键字筛选，始终限定在当前厨房。 */
export async function listIngredients(prisma: PrismaClient, kitchenId: string, q: { storageZone?: string; trackingMode?: string; q?: string; category?: string }) {
  const rows = await prisma.ingredient.findMany({
    where: {
      kitchenId,
      ...(q.storageZone ? { storageZone: q.storageZone } : {}),
      ...(q.trackingMode ? { trackingMode: q.trackingMode } : {}),
      ...(q.category ? { iconKey: { in: ICON_KEYS_BY_CATEGORY[q.category] ?? [] } } : {}),
      ...(q.q ? { name: { contains: q.q } } : {}),
    },
    select,
    orderBy: [{ storageZone: 'asc' }, { name: 'asc' }],
  });
  return rows.map(view);
}

export async function getIngredientOr404(prisma: PrismaClient, kitchenId: string, id: string) {
  const row = await prisma.ingredient.findFirst({ where: { id, kitchenId }, select });
  if (!row) throw AppError.notFound('原材料不存在');
  return row;
}

/** 新增：未传 iconKey 时按名称自动匹配；同厨房重名 409 DUPLICATE_NAME。 */
export async function createIngredient(prisma: PrismaClient, kitchenId: string, input: {
  name: string; unit: string; iconKey?: string | null; imageUrl?: string | null; storageZone: string; trackingMode: string;
  defaultShelfLifeDays: number; expiryWarnDays: number;
}) {
  const iconKey = input.iconKey === undefined || input.iconKey === null ? matchIngredientIcon(input.name)?.iconKey ?? null : input.iconKey;
  const dup = await prisma.ingredient.findUnique({ where: { kitchenId_name: { kitchenId, name: input.name } }, select: { id: true } });
  if (dup) throw AppError.conflict('DUPLICATE_NAME', `原材料「${input.name}」已存在`);
  try {
    return view(await prisma.ingredient.create({ data: { kitchenId, ...input, iconKey }, select }));
  } catch (e) {
    if ((e as { code?: string }).code === 'P2002') throw AppError.conflict('DUPLICATE_NAME', `原材料「${input.name}」已存在`);
    throw e;
  }
}

export async function updateIngredient(prisma: PrismaClient, kitchenId: string, id: string, input: Partial<{
  name: string; unit: string; iconKey: string | null; imageUrl: string | null; storageZone: string; trackingMode: string;
  defaultShelfLifeDays: number; expiryWarnDays: number;
}>) {
  await getIngredientOr404(prisma, kitchenId, id);
  try {
    return view(await prisma.ingredient.update({ where: { id }, data: input, select }));
  } catch (e) {
    if ((e as { code?: string }).code === 'P2002') throw AppError.conflict('DUPLICATE_NAME', `原材料「${input.name}」已存在`);
    throw e;
  }
}

/** 食材彻底删除守卫文案（仍被菜谱 / 库存 / 流水 / 买菜清单引用时拒绝，HTTP 409） */
export const INGREDIENT_IN_USE_MESSAGE = '该食材仍被菜谱、库存或买菜清单使用，暂不能删除';

/** 食材彻底删除（v7 管理后台）：单事务、强带 kitchenId；四张引用表任一有记录 → 409，否则真删。 */
export async function deleteIngredient(prisma: PrismaClient, kitchenId: string, id: string) {
  await prisma.$transaction(async (tx) => {
    const row = await tx.ingredient.findFirst({ where: { id, kitchenId }, select: { id: true, name: true } });
    if (!row) throw AppError.notFound('原材料不存在');
    const [dishCount, batchCount, logCount, shoppingCount] = await Promise.all([
      tx.dishIngredient.count({ where: { ingredientId: id } }),
      tx.inventoryBatch.count({ where: { ingredientId: id } }),
      tx.inventoryLog.count({ where: { ingredientId: id } }),
      tx.shoppingItem.count({ where: { ingredientId: id } }),
    ]);
    if (dishCount + batchCount + logCount + shoppingCount > 0) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, INGREDIENT_IN_USE_MESSAGE, { dishCount, batchCount, logCount, shoppingCount }, 409);
    }
    await tx.ingredient.delete({ where: { id } });
  });
  return { id, deleted: true as const };
}

const ICON_KEYS_BY_CATEGORY: Record<string, string[]> = {};
for (const c of ['VEGETABLE', 'PROTEIN', 'STAPLE', 'DAIRY', 'SEASONING']) {
  ICON_KEYS_BY_CATEGORY[c] = INGREDIENT_ICONS.filter((i) => i.category === c).map((i) => i.iconKey);
}
