import { z } from 'zod';

/** POST /inventory/tidy：不传 batchIds = 整理本厨房全部待整理过期批次；传了只整理交集内的过期批次（未过期的好菜一律不动）。 */
export const tidySchema = z
  .object({
    batchIds: z.array(z.string().min(1)).max(500).optional(),
  })
  .strict();
