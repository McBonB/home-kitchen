import type { PrismaClient } from '@prisma/client';
import { shanghaiDateKey, shanghaiDayStart, shanghaiHour } from '../lib/time';
import type { NotifyService } from '../modules/notify/service';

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
          createdAt: now,
        },
      });
      batchIds.push(b.id);
    }
    return { destroyedCount: batchIds.length, batchIds };
  });
}

export interface DigestResult { kitchenId: string; dateKey: string; sent: boolean; reason: string }

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** 某厨房的临期有效批次（含剩余小时）与过去 24h 的自动销毁明细；两者皆空返回 null（静默不打扰）。 */
async function digestContent(prisma: PrismaClient, kitchenId: string, now: Date) {
  const ingredients = await prisma.ingredient.findMany({ where: { kitchenId, trackingMode: 'BATCH' }, select: { id: true, name: true, expiryWarnDays: true } });
  const warnDays = new Map(ingredients.map((i) => [i.id, i.expiryWarnDays]));
  const nameOf = new Map(ingredients.map((i) => [i.id, i.name]));
  const maxWarn = ingredients.length ? Math.max(...warnDays.values()) : 0;
  const [batches, destroyed] = await Promise.all([
    ingredients.length
      ? prisma.inventoryBatch.findMany({
          where: { kitchenId, ingredientId: { in: [...warnDays.keys()] }, status: 'ACTIVE', remainingQty: { gt: 0 }, expiresAt: { gt: now, lte: new Date(now.getTime() + maxWarn * DAY_MS + 1) } },
          select: { id: true, ingredientId: true, remainingQty: true, expiresAt: true },
          orderBy: { expiresAt: 'asc' },
        })
      : [],
    prisma.inventoryLog.findMany({ where: { kitchenId, reason: 'EXPIRED_DESTROYED', createdAt: { gte: new Date(now.getTime() - DAY_MS), lte: now } }, select: { id: true, ingredientId: true, deltaQty: true, createdAt: true }, orderBy: { createdAt: 'desc' } }),
  ]);
  const expiring = batches
    .filter((b) => b.expiresAt.getTime() <= now.getTime() + (warnDays.get(b.ingredientId) ?? 2) * DAY_MS)
    .map((b) => ({ batchId: b.id, ingredientId: b.ingredientId, name: nameOf.get(b.ingredientId) ?? '', remainingQty: b.remainingQty, hoursLeft: Math.max(0, (b.expiresAt.getTime() - now.getTime()) / HOUR_MS) }));
  const destroyedRows = destroyed.map((l) => ({ logId: l.id, ingredientId: l.ingredientId, name: nameOf.get(l.ingredientId) ?? '', qty: -l.deltaQty }));
  if (expiring.length === 0 && destroyedRows.length === 0) return null;
  return { expiring, destroyed: destroyedRows };
}

/**
 * 每日临期/销毁播报（东八区）：只对 expiryDigestHour === 当前东八区小时 的厨房执行（传 kitchenId 为强测模式，跳过小时判断）；
 * 同一东八区自然日最多成功发 1 次（按 NotificationLog 里 status=SENT 的 DAILY_EXPIRY_DIGEST 记录防重）：
 * * 首次投递临时失败（FAILED）不锁死当天，下一小时允许补发；一旦 SENT 成功则同日不再重发。无临期且无销毁静默不发。
 */
export async function runDailyExpiryDigest(prisma: PrismaClient, notifyService: NotifyService, now: Date = new Date(), kitchenId?: string): Promise<DigestResult[]> {
  const dateKey = shanghaiDateKey(now);
  const hour = shanghaiHour(now);
  const dayStart = shanghaiDayStart(dateKey);
  const dayEnd = new Date(dayStart.getTime() + DAY_MS);
  const kitchens = kitchenId
    ? await prisma.kitchen.findMany({ where: { id: kitchenId }, select: { id: true, name: true, expiryDigestHour: true } })
    : await prisma.kitchen.findMany({ where: { expiryDigestHour: hour }, select: { id: true, name: true, expiryDigestHour: true } });
  const results: DigestResult[] = [];
  for (const k of kitchens) {
    const key = { kitchenId: k.id, eventType: 'DAILY_EXPIRY_DIGEST' } as const;
    const sentToday = await prisma.notificationLog.findFirst({
      where: { ...key, status: 'SENT', OR: [{ createdAt: { gte: dayStart, lt: dayEnd } }, { payload: { contains: `"dateKey":"${dateKey}"` } }] },
      select: { id: true },
    });
    if (sentToday) { results.push({ kitchenId: k.id, dateKey, sent: false, reason: 'already-sent-today' }); continue; }
    const content = await digestContent(prisma, k.id, now);
    if (!content) { results.push({ kitchenId: k.id, dateKey, sent: false, reason: 'nothing-to-report' }); continue; }
    const expiringLines = content.expiring.map((e) => `· ${e.name} 剩 ${Math.round(e.hoursLeft * 10) / 10}h（余 ${Math.round(e.remainingQty * 1000) / 1000}）`);
    const destroyedLines = content.destroyed.map((d) => `· ${d.name} × ${Math.round(d.qty * 1000) / 1000}`);
    const text = [
      expiringLines.length ? `⚠️ 临期预警：\n${expiringLines.join('\n')}` : '',
      destroyedLines.length ? `🗑 过去 24 小时自动销毁：\n${destroyedLines.join('\n')}` : '',
    ].filter(Boolean).join('\n\n');
    await notifyService.sendSync(k.id, {
      event: 'DAILY_EXPIRY_DIGEST',
      title: `冰箱日报 ${dateKey}`,
      text,
      targetUserId: null,
      payload: { kitchenId: k.id, kitchenName: k.name, dateKey, hour, expiring: content.expiring, destroyed: content.destroyed },
    });
    results.push({ kitchenId: k.id, dateKey, sent: true, reason: 'sent' });
  }
  return results;
}

/** 定时注册：每小时一次；返回取消函数。测试环境由用例显式调用 runExpirySweep，不启动。 */
export function startExpiryJob(
  prisma: PrismaClient,
  opts: { intervalMs?: number; onError?: (err: unknown) => void; enabled?: boolean; afterSweep?: () => void } = {},
): () => void {
  if (opts.enabled === false) return () => {};
  const timer = setInterval(() => {
    runExpirySweep(prisma)
      .then(() => opts.afterSweep?.())
      .catch((err) => opts.onError?.(err));
  }, opts.intervalMs ?? 3_600_000);
  timer.unref();
  return () => clearInterval(timer);
}

