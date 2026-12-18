import { z } from 'zod';

/** 东八区自然月 YYYY-MM */
export const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** 站内上传相对路径：只认 /uploads/… 且不含 ..，杜绝外链或路径穿越 */
const UPLOAD_PATH_RE = /^\/uploads\/(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9_\-./]*$/;

/** POST /orders/:id/reviews（strict：多传字段 400） */
export const createReviewSchema = z
  .object({
    dishId: z.string().trim().min(1),
    rating: z.number().int().min(1).max(5),
    praiseTags: z.array(z.string().trim().min(1).max(16)).max(8).default([]),
    comment: z.string().max(300).nullable().optional(),
    photoUrl: z
      .string()
      .regex(UPLOAD_PATH_RE, '成品照必须是站内上传地址')
      .nullable()
      .optional(),
    syncToCover: z.boolean().default(false),
  })
  .strict();
export type CreateReviewInput = z.infer<typeof createReviewSchema>;

/** GET /reviews?month=&dishId=&limit= */
export const listReviewsQuerySchema = z
  .object({
    month: z.string().regex(MONTH_RE).optional(),
    dishId: z.string().trim().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(30),
  })
  .strict();

/** GET /stats/dining?month= */
export const diningStatsQuerySchema = z.object({ month: z.string().regex(MONTH_RE).optional() }).strict();
