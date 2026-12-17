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

// ---------- v2-02：亲密货币 3:1 换算 ----------

const countField = z.number().int().min(1).max(999);

/** 合成升级：3 拥抱 → 1 亲吻 / 3 亲吻 → 1 睡觉。targetCount 默认 1；billIds 可选指定用哪些账单凑单。 */
const mergeUpSchema = z.object({
  action: z.literal('MERGE_UP'),
  dinerId: z.string().min(1),
  fromType: z.enum(['HUG', 'KISS'] as const),
  targetCount: countField.optional(),
  billIds: z.array(z.string().min(1)).min(1).max(200).optional(),
}).strict();

/** 向下拆分：1 睡觉 → 3 亲吻 / 1 亲吻 → 3 拥抱。splitCount 默认 1，且 <= bill.amount。 */
const splitDownSchema = z.object({
  action: z.literal('SPLIT_DOWN'),
  billId: z.string().min(1),
  splitCount: countField.optional(),
}).strict();

/** 部分核销：把多数量账单拆成「已完成 completeAmount + 未完成余额」，1 <= completeAmount < bill.amount。 */
const partialCompleteSchema = z.object({
  action: z.literal('PARTIAL_COMPLETE'),
  billId: z.string().min(1),
  completeAmount: countField,
}).strict();

export const convertBillsSchema = z.discriminatedUnion('action', [mergeUpSchema, splitDownSchema, partialCompleteSchema]);
export type ConvertBillsInput = ReturnType<typeof convertBillsSchema.parse>;
export type MergeUpInput = z.infer<typeof mergeUpSchema>;
