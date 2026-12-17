import { z } from 'zod';

const qty = z.number().finite().positive().max(1_000_000);
const shelfLifeDays = z.number().int().positive().max(3650);
const note = z.string().max(200).optional();

/** POST /shopping-list/items：大厨手加临时杂项 */
export const addManualItemSchema = z.object({
  customName: z.string().trim().min(1).max(50),
  unit: z.string().trim().min(1).max(10).optional(),
  neededQty: qty.default(1),
  ingredientId: z.string().min(1).optional(),
}).strict();

/** POST /shopping-list/checkout：按实买量一键入库（至少勾 1 项） */
export const checkoutSchema = z.object({
  batchItems: z.array(z.object({ ingredientId: z.string().min(1), actualBoughtQty: qty, shelfLifeDays: shelfLifeDays.optional(), note }).strict()).max(200).optional(),
  seasoningIngredientIds: z.array(z.string().min(1)).max(200).optional(),
  manualItemIds: z.array(z.string().min(1)).max(200).optional(),
}).strict();

export type CheckoutInput = ReturnType<typeof checkoutSchema.parse>;
