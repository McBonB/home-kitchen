import { z } from 'zod';

const title = z.string().trim().min(1, '给特权券起个名字').max(40);
const description = z.string().trim().max(200).nullable().default(null);
const coinCost = z.number().int().min(1).max(999);

/** POST /rewards */
export const createRewardSchema = z.object({ title, description, coinCost, isActive: z.boolean().default(true) }).strict();

/** PATCH /rewards/:id：至少 1 个字段 */
export const updateRewardSchema = z
  .object({ title: title.optional(), description: z.string().trim().max(200).nullable().optional(), coinCost: coinCost.optional(), isActive: z.boolean().optional() })
  .strict()
  .refine((o) => Object.values(o).some((v) => v !== undefined), { message: '至少提供一个要修改的字段' });

export const rewardListQuery = z.object({ activeOnly: z.string().optional() }).strict();
export const redemptionListQuery = z.object({ view: z.enum(['mine', 'all']).optional(), status: z.enum(['PENDING', 'USED']).optional() }).strict();

export type CreateRewardInput = z.infer<typeof createRewardSchema>;
export type UpdateRewardInput = z.infer<typeof updateRewardSchema>;
