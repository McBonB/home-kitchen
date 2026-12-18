import { z } from 'zod';
import { PAYMENT_TYPES } from '../../../../shared/constants';

/** 许愿参考图：只接受本服务 /uploads/ 下的相对路径（防外链注入）；空串视为没传。 */
export const referenceImageUrl = z.preprocess(
  (v) => (v === undefined || (typeof v === 'string' && v.trim() === '') ? null : v),
  z.string().trim().min(1).max(500).regex(/^\/uploads\/[A-Za-z0-9_\-./]+$/, { message: '参考图必须是本馆上传的图片' }).nullable(),
);

/** POST /wishes */
export const createWishSchema = z
  .object({
    dishName: z.string().trim().min(1, '先写想吃的菜名').max(40),
    referenceImageUrl,
    bountyPaymentType: z.enum(PAYMENT_TYPES).default('HUG'),
    bountyAmount: z.number().int().min(1).max(99).default(1),
    note: z.string().trim().max(200).nullable().default(null),
  })
  .strict();

/** PATCH /wishes/:id/resolve */
export const resolveWishSchema = z
  .object({
    action: z.enum(['ACCEPTED', 'DECLINED']),
    chefReply: z.string().trim().max(200).optional(),
    /** 绑定已建好的菜品；不传则按下面参数一键建菜 */
    convertedDishId: z.string().min(1).optional(),
    categoryId: z.string().min(1).optional(),
    cookMinutes: z.number().int().min(1).max(600).default(20),
    defaultPaymentType: z.enum(PAYMENT_TYPES).optional(),
    defaultPrice: z.number().int().min(0).max(999).optional(),
    coverUrl: referenceImageUrl.optional(),
  })
  .strict();

const querySchema = z.object({ status: z.enum(['OPEN', 'ACCEPTED', 'DECLINED']).optional() }).strict();

export type CreateWishInput = z.infer<typeof createWishSchema>;
export type ResolveWishInput = z.infer<typeof resolveWishSchema>;
export type WishStatusFilter = z.infer<typeof querySchema>['status'];

export function parseWishQuery(q: unknown): WishStatusFilter {
  return querySchema.parse(q ?? {}).status;
}
