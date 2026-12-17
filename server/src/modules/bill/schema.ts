import { z } from 'zod';
import { BILL_STATUS } from '../../../../shared/constants';

export const listBillsQuerySchema = z.object({
  view: z.enum(['receivable', 'payable']).optional(),
  status: z.enum(['PENDING', 'COMPLETED']).optional(),
});

/** 核销/反选：只允许在 PENDING ↔ COMPLETED 之间切换。 */
export const updateBillStatusSchema = z.object({ status: z.enum(['PENDING', 'COMPLETED'] as const) }).strict();
export type UpdateBillStatusInput = ReturnType<typeof updateBillStatusSchema.parse>;
void BILL_STATUS;
