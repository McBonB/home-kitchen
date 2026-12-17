import { Prisma, type PrismaClient } from '@prisma/client';
import { AVAILABLE_BATCH_WHERE, ERROR_CODES } from '../../../../shared/constants';
import { AppError } from '../../lib/errors';

type Tx = Prisma.TransactionClient;
const EPS = 1e-9;

export interface DeductItem { ingredientId: string; qty: number }
export interface BatchDeduction { batchId: string; deductedQty: number }
export interface DeductedDetail { ingredientId: string; plannedQty: number; deductedQty: number; shortfallQty: number; batches: BatchDeduction[] }
export interface Shortfall { ingredientId: string; plannedQty: number; deductedQty: number; shortfallQty: number }
export interface DeductResult { deductedDetails: DeductedDetail[]; shortfalls: Shortfall[] }

/**
 * 做饭 FIFO 扣库（必须在事务内调用）：
 * 1. 订单必须归属本厨房；
 * 2. 防重扣铁律：用原子条件更新 `inventoryDeducted: false → true` 抢占，抢不到（已扣过）直接抛 409 INVENTORY_ALREADY_DEDUCTED；
 * 3. 每个食材按 `expiresAt ASC, purchasedAt ASC, id ASC` 跨批扣减有效批次（ACTIVE 且 remainingQty > 0 且未过期），扣空的批次置 DEPLETED，每批写 1 条 ORDER_DEDUCT 日志；
 * 4. 盘差不卡死做饭：有效余量不够时扣到 0 止损不报错，差额写在最后一条日志 note 里并汇总进 shortfalls；
 *    仓库里 0 个有效批次时同样写 1 条 deltaQty=0 的盘差日志留痕复盘（不能因为没扣到东西就没有痕迹）。
 */
export async function deductInventoryFifo(tx: Tx, p: { kitchenId: string; orderId: string; operatorId: string; items: DeductItem[]; now: Date }): Promise<DeductResult> {
  const { kitchenId, orderId, operatorId, now } = p;
  const order = await tx.order.findFirst({ where: { id: orderId, kitchenId }, select: { id: true } });
  if (!order) throw AppError.notFound('订单不存在');

  // 抢占防重扣：where 带 inventoryDeducted=false，count===0 说明已扣过 → 整个事务回滚
  const claimed = await tx.order.updateMany({ where: { id: orderId, kitchenId, inventoryDeducted: false }, data: { inventoryDeducted: true } });
  if (claimed.count !== 1) throw AppError.conflict(ERROR_CODES.INVENTORY_ALREADY_DEDUCTED, '这单已经扣过库了，不能重复扣');

  const deductedDetails: DeductedDetail[] = [];
  const shortfalls: Shortfall[] = [];
  for (const item of p.items) {
    if (!(item.qty > 0)) continue;
    const batches = await tx.inventoryBatch.findMany({
      // 保质期双保险：可用批次必须 ACTIVE、remainingQty > 0、未过期（读时实时过滤）
      where: { kitchenId, ingredientId: item.ingredientId, status: AVAILABLE_BATCH_WHERE.status, remainingQty: { gt: AVAILABLE_BATCH_WHERE.remainingQtyGt }, expiresAt: { gt: now } },
      orderBy: [{ expiresAt: 'asc' }, { purchasedAt: 'asc' }, { id: 'asc' }],
    });
    let left = item.qty;
    const done: BatchDeduction[] = [];
    for (const b of batches) {
      if (left <= EPS) break;
      const take = Math.min(b.remainingQty, left);
      const remaining = b.remainingQty - take;
      await tx.inventoryBatch.update({ where: { id: b.id }, data: { remainingQty: remaining, status: remaining > EPS ? 'ACTIVE' : 'DEPLETED' } });
      done.push({ batchId: b.id, deductedQty: take });
      left -= take;
    }
    const deductedQty = item.qty - Math.max(0, left);
    const detail: DeductedDetail = { ingredientId: item.ingredientId, plannedQty: item.qty, deductedQty, shortfallQty: Math.max(0, left), batches: done };
    if (left > EPS) shortfalls.push({ ingredientId: item.ingredientId, plannedQty: item.qty, deductedQty, shortfallQty: left });
    // 每批一条日志；盘差时在最后一条注明「计划消耗 X，实际可扣 Y，缺口 Z」
    for (let i = 0; i < done.length; i++) {
      const isLast = i === done.length - 1;
      await tx.inventoryLog.create({
        data: {
          kitchenId, ingredientId: item.ingredientId, batchId: done[i].batchId, deltaQty: -done[i].deductedQty, reason: 'ORDER_DEDUCT', orderId, operatorId,
          note: isLast && left > EPS ? `盘差止损：计划消耗 ${item.qty}，实际可扣 ${deductedQty}，缺口 ${left}` : null,
        },
      });
    }
    // 零可用批次：没有任何批次日志可挂盘差说明，单独写 1 条 deltaQty=0 的留痕日志
    if (done.length === 0) {
      await tx.inventoryLog.create({
        data: { kitchenId, ingredientId: item.ingredientId, batchId: null, deltaQty: 0, reason: 'ORDER_DEDUCT', orderId, operatorId, note: `盘差止损：计划消耗 ${item.qty}，实际可扣 0，缺口 ${item.qty}` },
      });
    }
    deductedDetails.push(detail);
  }
  return { deductedDetails, shortfalls };
}
