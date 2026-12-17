import { z } from 'zod';
import { MEAL_TYPES, ORDER_STATUS } from '../../../../shared/constants';

export const createOrderSchema = z.object({
  mealType: z.enum(MEAL_TYPES).default('DINNER'),
  note: z.string().max(200).optional(),
  items: z
    .array(
      z.object({
        dishId: z.string().min(1),
        quantity: z.number().int().min(1).max(20).default(1),
        tasteTags: z.array(z.string().max(20)).max(5).default([]),
        itemNote: z.string().max(100).optional(),
      }),
    )
    .min(1)
    .max(20),
});

export const updateOrderStatusSchema = z.object({ status: z.enum(ORDER_STATUS) });
