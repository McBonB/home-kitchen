import { z } from 'zod';
import { isValidDateKey } from '../../lib/time';

export const NAME_MAX = 50;
export const NOTE_MAX = 500;

/** 去空格后 1~50 字的名称 */
const name = (label: string) => z.string().trim().min(1, `先写${label}`).max(NAME_MAX, `${label}最多 ${NAME_MAX} 字`);
const nullableText = (max: number) => z.preprocess(
  (v) => (v === undefined || (typeof v === 'string' && v.trim() === '') ? null : v),
  z.string().trim().max(max).nullable(),
);
const flag = z.preprocess((v) => v === 'true' ? '1' : v === 'false' ? '0' : v, z.enum(['1', '0']).optional());

/** 金额（元）：非负、最多 2 位小数的有限数；空串/缺省视为没填 */
/** 元 / 分的安全上限：costCents <= 1_000_000_000，绝不溢出 32 位有符号整数（Prisma Int） */
export const YUAN_MAX = 10_000_000;

/** 金额（元）：非负、最多 2 位小数的有限数；空串/缺省视为没填 */
export const costYuan = z.preprocess(
  (v) => (v === undefined || (typeof v === 'string' && v.trim() === '') ? null : v),
  z.number().finite().min(0, '金额不能是负数').max(YUAN_MAX, `金额最多 ${YUAN_MAX} 元`).refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, { message: '金额最多 2 位小数' }).nullable(),
);

/** GET /dining/restaurants?dish=&cuisine=&q=&favoriteOnly=1 */
export const listRestaurantsQuerySchema = z.object({
  dish: z.string().trim().max(NAME_MAX).optional(),
  cuisine: z.string().trim().max(NAME_MAX).optional(),
  q: z.string().trim().max(NAME_MAX).optional(),
  favoriteOnly: flag,
}).strict();

const dishInput = z.object({
  name: name('招牌菜名'),
  isMustOrder: z.boolean().default(true),
  priceYuan: z.number().int().min(0).max(YUAN_MAX).nullable().default(null),
  note: nullableText(200),
  photoUrl: nullableText(500),
}).strict();

/** POST /dining/restaurants */
export const createRestaurantSchema = z.object({
  name: name('餐厅名'),
  cuisine: z.string().trim().min(1).max(NAME_MAX).default('其他'),
  area: nullableText(NAME_MAX),
  avgPriceYuan: z.number().int().min(0).max(YUAN_MAX).nullable().default(null),
  rating: z.number().int().min(1).max(5).default(5),
  isFavorite: z.boolean().default(false),
  coverUrl: nullableText(500),
  note: nullableText(NOTE_MAX),
  dishes: z.array(dishInput).max(50).default([]),
}).strict();

/** PATCH /dining/restaurants/:id（餐厅各字段可选，dishes 另走招牌菜接口） */
export const updateRestaurantSchema = createRestaurantSchema.omit({ dishes: true }).partial().strict();

/** POST /dining/restaurants/:id/dishes */
export const createDishSchema = dishInput;

/** PATCH /dining/dishes/:id */
export const updateDishSchema = createDishSchema.partial();

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
export const RECORDS_MONTH_ALL = 'ALL';

/** GET /dining/records?month=YYYY-MM|ALL&restaurantId= */
export const listRecordsQuerySchema = z.object({
  month: z.preprocess((v) => (v === undefined || v === '') ? undefined : v, z.string().regex(MONTH_RE, '月份格式应为 YYYY-MM 或 ALL').or(z.literal(RECORDS_MONTH_ALL)).optional()),
  restaurantId: z.string().min(1).optional(),
}).strict();

const visitDate = z.string().refine(isValidDateKey, '日期不存在，格式应为 YYYY-MM-DD');

/** POST /dining/records */
export const createRecordSchema = z.object({
  restaurantId: z.string().min(1, '先选一家餐厅'),
  visitDate: visitDate.optional(),
  orderedDishes: z.array(z.string().max(NAME_MAX)).max(50).default([]),
  costYuan,
  payerUserId: z.string().min(1).nullable().default(null),
  note: nullableText(NOTE_MAX),
  photoUrl: nullableText(500),
}).strict();

/** PATCH /dining/records/:id */
export const updateRecordSchema = createRecordSchema.partial();

export type ListRestaurantsQuery = z.infer<typeof listRestaurantsQuerySchema>;
export type CreateRestaurantInput = z.infer<typeof createRestaurantSchema>;
export type UpdateRestaurantInput = z.infer<typeof updateRestaurantSchema>;
export type CreateDishInput = z.infer<typeof createDishSchema>;
export type UpdateDishInput = z.infer<typeof updateDishSchema>;
export type ListRecordsQuery = z.infer<typeof listRecordsQuerySchema>;
export type CreateRecordInput = z.infer<typeof createRecordSchema>;
export type UpdateRecordInput = z.infer<typeof updateRecordSchema>;
