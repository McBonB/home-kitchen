import { z } from 'zod';
import { PAYMENT_TYPES, SLOT_TYPES } from '../../../../shared/constants';

const url = z.string().trim().max(500).refine((v) => v.startsWith('/uploads/') || /^https?:\/\//.test(v), { message: '图片地址不合法' }).nullable();

export const createCategorySchema = z.object({
  name: z.string().trim().min(1).max(20),
  slotType: z.enum(SLOT_TYPES).default('OTHER'),
  sortOrder: z.number().int().min(0).max(9999).default(0),
});

export const updateCategorySchema = z
  .object({
    name: z.string().trim().min(1).max(20).optional(),
    slotType: z.enum(SLOT_TYPES).optional(),
    sortOrder: z.number().int().min(0).max(9999).optional(),
  })
  .strict()
  .refine((o) => Object.values(o).some((v) => v !== undefined), { message: '至少提供一个要修改的字段' });

const ingredientRef = z.object({
  ingredientId: z.string().min(1),
  quantity: z.number().positive().max(9999).default(1),
  isOptional: z.boolean().default(false),
});
const step = z.object({ instruction: z.string().trim().min(1).max(1000), imageUrl: url.default(null) });

/** 配料表与步骤都要求 kitchen 内 id 唯一（表上有 unique(dishId, ingredientId) / unique(dishId, stepOrder)）。 */
function noDuplicateIngredients(list: { ingredientId: string }[]): boolean {
  return new Set(list.map((x) => x.ingredientId)).size === list.length;
}

export const createDishSchema = z.object({
  name: z.string().trim().min(1).max(40),
  categoryId: z.string().min(1),
  coverUrl: url.default(null),
  cookMinutes: z.number().int().min(1).max(600).default(20),
  defaultPaymentType: z.enum(PAYMENT_TYPES).default('HUG'),
  defaultPrice: z.number().int().min(0).max(999).default(1),
  tasteOptions: z.array(z.string().trim().min(1).max(10)).max(8).default([]),
  isActive: z.boolean().default(true),
  ingredients: z.array(ingredientRef).max(50).default([]).refine(noDuplicateIngredients, { message: '配料表里有重复的原材料' }),
  steps: z.array(step).max(30).default([]),
});

/** PATCH：未传 ingredients / steps 的那一项保持不变，传了就整体替换。 */
export const updateDishSchema = z
  .object({
    name: z.string().trim().min(1).max(40).optional(),
    categoryId: z.string().min(1).optional(),
    coverUrl: url.optional(),
    cookMinutes: z.number().int().min(1).max(600).optional(),
    defaultPaymentType: z.enum(PAYMENT_TYPES).optional(),
    defaultPrice: z.number().int().min(0).max(999).optional(),
    tasteOptions: z.array(z.string().trim().min(1).max(10)).max(8).optional(),
    isActive: z.boolean().optional(),
    ingredients: z.array(ingredientRef).max(50).refine(noDuplicateIngredients, { message: '配料表里有重复的原材料' }).optional(),
    steps: z.array(step).max(30).optional(),
  })
  .strict()
  .refine((o) => Object.values(o).some((v) => v !== undefined), { message: '至少提供一个要修改的字段' });
