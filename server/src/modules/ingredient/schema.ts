import { z } from 'zod';
import { STORAGE_ZONES, TRACKING_MODES } from '../../../../shared/constants';
import { INGREDIENT_ICON_CATEGORIES, isIngredientIconKey } from '../../../../shared/ingredient-icons';

/** 图片地址：本服务上传得到的 /uploads/... 或 http(s) 绝对地址 */
const imageUrl = z.string().trim().max(500).refine((v) => v.startsWith('/uploads/') || /^https?:\/\//.test(v), { message: '图片地址不合法' }).nullable();

const iconKey = z
  .string()
  .nullable()
  .optional()
  .refine((v) => v == null || isIngredientIconKey(v), { message: 'iconKey 不在 72 个内置图标里' });

export const listIngredientsQuery = z.object({
  storageZone: z.enum(STORAGE_ZONES).optional(),
  trackingMode: z.enum(TRACKING_MODES).optional(),
  q: z.string().trim().max(40).optional(),
  category: z.enum(INGREDIENT_ICON_CATEGORIES).optional(),
});

export const createIngredientSchema = z.object({
  name: z.string().trim().min(1).max(40),
  unit: z.string().trim().min(1).max(10).default('份'),
  /** 不传则按名称自动匹配推荐图标 */
  iconKey: iconKey,
  imageUrl: imageUrl.optional(),
  storageZone: z.enum(STORAGE_ZONES).default('FRIDGE'),
  trackingMode: z.enum(TRACKING_MODES).default('BATCH'),
  defaultShelfLifeDays: z.number().int().min(0).max(3650).default(7),
  expiryWarnDays: z.number().int().min(0).max(365).default(2),
});

export const updateIngredientSchema = z
  .object({
    name: z.string().trim().min(1).max(40).optional(),
    unit: z.string().trim().min(1).max(10).optional(),
    /** 显式传 null = 清掉图标（回到分区默认图） */
    iconKey: iconKey,
    imageUrl: imageUrl.optional(),
    storageZone: z.enum(STORAGE_ZONES).optional(),
    trackingMode: z.enum(TRACKING_MODES).optional(),
    defaultShelfLifeDays: z.number().int().min(0).max(3650).optional(),
    expiryWarnDays: z.number().int().min(0).max(365).optional(),
  })
  .strict()
  .refine((o) => Object.values(o).some((v) => v !== undefined), { message: '至少提供一个要修改的字段' });
