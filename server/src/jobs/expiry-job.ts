import type { PrismaClient } from '@prisma/client';

export interface ExpirySweepResult {
  /** 本轮实际销毁的批次数 */
  destroyedCount: number;
  batchIds: string[];
}

/**
 * 保质期双保险之二：后台每小时把 `status = 'ACTIVE' AND expiresAt <= now` 的批次置为 `EXPIRED_DESTROYED, remainingQty = 0`，
 * 每个实际销毁的批次恰好写 1 条 `InventoryLog(EXPIRED_DESTROYED)`。
 *
 * 幂等与并发安全：每条批次用条件更新 `where: { id, status: 'ACTIVE', expiresAt <= now }` 抢占，`count === 1` 才算本轮销毁并写日志；
 * 重复执行 / 两个调用并发执行时，后来者抢不到（count 0），不会写重复损耗日志。
 */
export async function runExpirySweep(prisma: PrismaClient, now: Date = new Date(), kitchenId?: string): Promise<ExpirySweepResult> {
  const where = { status: 'ACTIVE', expiresAt: { lte: now }, ...(kitchenId ? { kitchenId } : {}) };
  const candidates = await prisma.inventoryBatch.findMany({
    where,
    select: { id: true, kitchenId: true, ingredientId: true, remainingQty: true },
    orderBy: { id: 'asc' },
  });
  if (candidates.length === 0) return { destroyedCount: 0, batchIds: [] };

  return prisma.$transaction(async (tx) => {
    const batchIds: string[] = [];
    for (const b of candidates) {
      // 事务内重读最新余量：候选快照之后若被盘点改过，日志按真实扣掉的量写
      const latest = await tx.inventoryBatch.findUnique({ where: { id: b.id }, select: { remainingQty: true } });
      const r = await tx.inventoryBatch.updateMany({
        where: { id: b.id, status: 'ACTIVE', expiresAt: { lte: now } },
        data: { status: 'EXPIRED_DESTROYED', remainingQty: 0 },
      });
      // 没抢到说明已被别的调用销毁 / 盘点掉，跳过，不写重复日志
      if (r.count !== 1) continue;
      await tx.inventoryLog.create({
        data: {
          kitchenId: b.kitchenId,
          ingredientId: b.ingredientId,
          batchId: b.id,
          deltaQty: -(latest?.remainingQty ?? b.remainingQty),
          reason: 'EXPIRED_DESTROYED',
          note: '到期自动销毁',
        },
      });
      batchIds.push(b.id);
    }
    return { destroyedCount: batchIds.length, batchIds };
  });
}

/** 定时注册：每小时一次；返回取消函数。测试环境由用例显式调用 runExpirySweep，不启动。 */
export function startExpiryJob(
  prisma: PrismaClient,
  opts: { intervalMs?: number; onError?: (err: unknown) => void; enabled?: boolean } = {},
): () => void {
  if (opts.enabled === false) return () => {};
  const timer = setInterval(() => {
    runExpirySweep(prisma).catch((err) => opts.onError?.(err));
  }, opts.intervalMs ?? 3_600_000);
  timer.unref();
  return () => clearInterval(timer);
}

