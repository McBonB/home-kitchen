import { z } from 'zod';
import { MEAL_TYPES, ORDER_STATUS, PAYMENT_TYPES } from '../../../../shared/constants';

const orderItem = z.object({
  dishId: z.string().min(1),
  quantity: z.number().int().min(1).max(20).default(1),
  tasteTags: z.array(z.string().max(20)).max(5).default([]),
  itemNote: z.string().max(100).optional(),
});

export const createOrderSchema = z.object({
  /** 本单支付方式：缺省取首道菜的 defaultPaymentType；必须在该食客 allowedPaymentTypes 内 */
  paymentType: z.enum(PAYMENT_TYPES).optional(),
  mealType: z.enum(MEAL_TYPES).default('DINNER'),
  note: z.string().max(200).optional(),
  items: z.array(orderItem).min(1).max(20),
});

export const addOrderItemsSchema = z.object({ items: z.array(orderItem).min(1).max(20) }).strict();
export const updateOrderStatusSchema = z.object({ status: z.enum(ORDER_STATUS) });
export const reassignBillSchema = z.object({
  paymentType: z.enum(PAYMENT_TYPES),
  amount: z.number().int().min(0).max(9999),
  remark: z.string().max(200).optional(),
}).strict();
