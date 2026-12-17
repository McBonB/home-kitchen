import { z } from 'zod';
import { BATCH_STATUS, INVENTORY_LOG_REASONS, STOCK_STATUS, STORAGE_ZONES } from '../../../../shared/constants';

const qty = z.number().finite().positive().max(1_000_000);
const shelfLifeDays = z.number().int().positive().max(3650);
const note = z.string().max(200).optional();

/** GET /inventory?zone= */
export const listInventorySchema = z.object({
  zone: z.enum(STORAGE_ZONES).optional(),
});

/** POST /inventory/batches：手工入库 */
export const createBatchSchema = z.object({
  ingredientId: z.string().min(1),
  qty,
  shelfLifeDays: shelfLifeDays.optional(),
  expiresAt: z.string().datetime({ offset: true }).optional(),
  purchasedAt: z.string().datetime({ offset: true }).optional(),
  note,
});

/** PATCH /inventory/batches/:id：盘点余量或提前报废 */
export const updateBatchSchema = z.object({
  remainingQty: z.number().finite().min(0).max(1_000_000),
  discard: z.boolean().optional(),
  expiresAt: z.string().datetime({ offset: true }).optional(),
  note,
});

/** PATCH /inventory/ingredients/:id/status：常备调料三态 */
export const updateStockStatusSchema = z.object({
  stockStatus: z.enum(STOCK_STATUS),
});

/** GET /inventory/logs?ingredientId=&reason=&limit= */
export const listLogsSchema = z.object({
  ingredientId: z.string().min(1).optional(),
  reason: z.enum(INVENTORY_LOG_REASONS).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export type BatchStatus = (typeof BATCH_STATUS)[number];
