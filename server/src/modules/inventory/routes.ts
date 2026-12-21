import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { AppError, ok } from '../../lib/errors';
import { shanghaiShelfLifeExpiresAt } from '../../lib/time';
import { requireAuth, requireRole } from '../../plugins/auth';
import { getActiveInventoryMap, linkedIngredientIds } from './service';
import { createBatchSchema, listInventorySchema, listLogsSchema, updateBatchSchema, updateStockStatusSchema } from './schema';
import { fridgeStatus, tidyFridge } from './fridge';
import { tidySchema } from './fridge-schema';

const DAY_MS = 86_400_000;
const ZONE_LABEL: Record<string, string> = { FRIDGE: '冷藏', FREEZER: '冷冻', PANTRY: '室温', SEASONING: '调料' };
const ZONES = ['FRIDGE', 'FREEZER', 'PANTRY', 'SEASONING'] as const;
const INGREDIENT_SELECT = {
  id: true, name: true, unit: true, iconKey: true, imageUrl: true, storageZone: true, trackingMode: true,
  defaultShelfLifeDays: true, expiryWarnDays: true, stockStatus: true,
} as const;

export type ExpiryBadge = 'CRITICAL' | 'WARNING' | 'FRESH' | 'EMPTY';

/** 徽章：无有效批次 EMPTY；24 小时内到期 CRITICAL；临期窗口内 WARNING；其余 FRESH。 */
export function expiryBadge(earliest: Date | null, now: Date, warnDays: number): ExpiryBadge {
  if (!earliest) return 'EMPTY';
  const t = earliest.getTime();
  if (t <= now.getTime() + Math.min(DAY_MS, Math.max(0, warnDays) * DAY_MS)) return 'CRITICAL';
  if (t <= now.getTime() + warnDays * DAY_MS) return 'WARNING';
  return 'FRESH';
}

/** 列表排序口径（与小程序「全部」视图 URGENCY_RANK 一致）：红牌 → 黄牌 → 没货 → 新鲜 */
export const URGENCY_RANK: Record<ExpiryBadge, number> = { CRITICAL: 0, WARNING: 1, EMPTY: 2, FRESH: 3 };

function roundQty(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/** 仓库：所有接口强带 req.auth.kitchenId 隔离；库存读写只对大厨开放，冰箱状态与一键整理食客也可用。 */
export function inventoryRoutes(app: FastifyInstance, opts: { prisma: PrismaClient }): void {
  const prisma = opts.prisma;

  /** 按 4 分区分组返回食材与库存状态：BATCH 只汇总有效批次（读时实时过滤过期），临期置顶，标注无关联菜谱的临期食材。 */
  app.get('/inventory', { preHandler: requireRole('CHEF') }, async (req) => {
    const { zone } = listInventorySchema.parse(req.query);
    const kitchenId = req.auth!.kitchenId;
    const now = new Date();
    const [activeMap, ingredients] = await Promise.all([
      getActiveInventoryMap(prisma, kitchenId, now),
      prisma.ingredient.findMany({
        where: zone ? { kitchenId, storageZone: zone } : { kitchenId },
        select: INGREDIENT_SELECT,
        orderBy: [{ storageZone: 'asc' }, { name: 'asc' }],
      }),
    ]);
    const linked = await linkedIngredientIds(prisma, kitchenId, ingredients.map((i) => i.id));

    const items = ingredients.map((i) => {
      const entry = activeMap.get(i.id);
      const isBatch = i.trackingMode === 'BATCH';
      const batches = isBatch ? (entry?.batches ?? []) : [];
      const earliest = isBatch && entry ? entry.earliestExpiresAt : null;
      const badge = isBatch ? expiryBadge(earliest, now, i.expiryWarnDays) : i.stockStatus === 'OUT' ? 'EMPTY' : i.stockStatus === 'LOW' ? 'WARNING' : 'FRESH';
      const isExpiring = isBatch && (entry?.isExpiring ?? false);
      const hasLinkedDish = linked.has(i.id);
      return {
        id: i.id,
        name: i.name,
        unit: i.unit,
        iconKey: i.iconKey,
        imageUrl: i.imageUrl,
        storageZone: i.storageZone,
        trackingMode: i.trackingMode,
        defaultShelfLifeDays: i.defaultShelfLifeDays,
        expiryWarnDays: i.expiryWarnDays,
        stockStatus: i.stockStatus,
        availableQty: isBatch ? roundQty(entry?.totalQty ?? 0) : null,
        earliestExpiresAt: earliest ? earliest.toISOString() : null,
        hoursLeft: earliest ? Math.max(0, (earliest.getTime() - now.getTime()) / 3_600_000) : null,
        expiryBadge: badge,
        isExpiring,
        hasLinkedDish,
        unlinkedExpiringTip: isExpiring && !hasLinkedDish,
        batches: batches.map((b) => ({
          id: b.id,
          initialQty: b.initialQty,
          remainingQty: b.remainingQty,
          purchasedAt: b.purchasedAt.toISOString(),
          expiresAt: b.expiresAt.toISOString(),
          isExpiring: b.expiresAt.getTime() <= now.getTime() + i.expiryWarnDays * DAY_MS,
        })),
      };
    });

    // 排序：红牌（最临期）→ 黄牌（临期）→ 没货 → 新鲜，同级越早到期越靠前。口径与小程序「全部」视图 URGENCY_RANK 一致，切换分区不乱跳位
    const rank = (it: (typeof items)[number]) => URGENCY_RANK[it.expiryBadge];
    items.sort((a, b) => rank(a) - rank(b) || (a.earliestExpiresAt ?? '').localeCompare(b.earliestExpiresAt ?? '') || a.name.localeCompare(b.name));

    const zones = ZONES.filter((z) => !zone || z === zone).map((z) => ({ zone: z, label: ZONE_LABEL[z], items: items.filter((it) => it.storageZone === z) }));
    const seasoning = items.filter((it) => it.trackingMode === 'STATUS');
    return ok({
      now: now.toISOString(),
      zone: zone ?? 'ALL',
      summary: {
        total: items.length,
        expiringCount: items.filter((it) => it.isExpiring).length,
        outSeasoningCount: seasoning.filter((it) => it.stockStatus === 'OUT').length,
        lowSeasoningCount: seasoning.filter((it) => it.stockStatus === 'LOW').length,
        unlinkedExpiringCount: items.filter((it) => it.unlinkedExpiringTip).length,
      },
      zones,
    });
  });

  /** 手工入库：校验食材归属本厨房（否则 404）且为 BATCH 模式；单事务写批次 + MANUAL_IN 日志。 */
  app.post('/inventory/batches', { preHandler: requireRole('CHEF') }, async (req) => {
    const body = createBatchSchema.parse(req.body);
    const kitchenId = req.auth!.kitchenId;
    const ingredient = await prisma.ingredient.findFirst({ where: { id: body.ingredientId, kitchenId }, select: { id: true, trackingMode: true, defaultShelfLifeDays: true } });
    if (!ingredient) throw AppError.notFound('食材不存在');
    if (ingredient.trackingMode !== 'BATCH') throw AppError.validation('该食材按常备状态管理，不能按批次入库');

    const now = new Date();
    // 未显式传 expiresAt：按东八区自然日对齐（入库日算第 1 天，N 天后的 00:00 到期）；显式传则原样使用
    const expiresAt = body.expiresAt ? new Date(body.expiresAt) : shanghaiShelfLifeExpiresAt(now, body.shelfLifeDays ?? ingredient.defaultShelfLifeDays);
    if (Number.isNaN(expiresAt.getTime())) throw AppError.validation('expiresAt 不合法');
    if (expiresAt.getTime() <= now.getTime()) throw AppError.validation('保质期已过，不能入库');

    const purchasedAt = body.purchasedAt ? new Date(body.purchasedAt) : now;
    if (Number.isNaN(purchasedAt.getTime())) throw AppError.validation('purchasedAt 不合法');

    const batch = await prisma.$transaction(async (tx) => {
      const created = await tx.inventoryBatch.create({
        data: { kitchenId, ingredientId: ingredient.id, initialQty: body.qty, remainingQty: body.qty, purchasedAt, expiresAt, status: 'ACTIVE' },
      });
      await tx.inventoryLog.create({
        data: { kitchenId, ingredientId: ingredient.id, batchId: created.id, deltaQty: body.qty, reason: 'MANUAL_IN', operatorId: req.auth!.userId, note: body.note ?? null },
      });
      return created;
    });
    return ok({ batch });
  });

  /** 手工盘点余量或提前报废：拒绝改已销毁批次；余量变化写 MANUAL_ADJUST 日志。 */
  app.patch('/inventory/batches/:id', { preHandler: requireRole('CHEF') }, async (req) => {
    const body = updateBatchSchema.parse(req.body);
    const { id } = req.params as { id: string };
    const kitchenId = req.auth!.kitchenId;
    const batch = await prisma.inventoryBatch.findFirst({ where: { id, kitchenId } });
    if (!batch) throw AppError.notFound('批次不存在');
    if (batch.status === 'EXPIRED_DESTROYED') throw AppError.validation('该批次已到期销毁，不能再修改');

    const now = new Date();
    const expiresAt = body.expiresAt ? new Date(body.expiresAt) : batch.expiresAt;
    if (Number.isNaN(expiresAt.getTime())) throw AppError.validation('expiresAt 不合法');

    const discard = body.discard === true;
    const newQty = discard ? 0 : body.remainingQty;
    const status = newQty > 0 ? 'ACTIVE' : 'DEPLETED';
    // 已过期批次盘点回 > 0 不能复活成可用（保质期双保险：可用必须未过期）
    if (status === 'ACTIVE' && expiresAt.getTime() <= now.getTime()) throw AppError.validation('该批次已过期，不能恢复为可用；请重新入库或填 0 清空');

    // 读旧余量、算 deltaQty、更新、写日志全部在同一事务内：并发盘点同一批次时各条日志的 deltaQty 之和始终等于真实变动
    const updated = await prisma.$transaction(async (tx) => {
      const current = await tx.inventoryBatch.findFirst({ where: { id, kitchenId } });
      if (!current) throw AppError.notFound('批次不存在');
      if (current.status === 'EXPIRED_DESTROYED') throw AppError.validation('该批次已到期销毁，不能再修改');
      const deltaQty = newQty - current.remainingQty;
      const saved = await tx.inventoryBatch.update({ where: { id: current.id }, data: { remainingQty: newQty, status, expiresAt } });
      if (deltaQty !== 0) {
        await tx.inventoryLog.create({
          data: {
            kitchenId,
            ingredientId: current.ingredientId,
            batchId: current.id,
            deltaQty,
            reason: 'MANUAL_ADJUST',
            operatorId: req.auth!.userId,
            note: discard ? (body.note ?? '提前报废') : (body.note ?? null),
          },
        });
      }
      return saved;
    });
    return ok({ batch: updated });
  });

  /** 常备调料三态切换：仅 STATUS 模式食材。 */
  app.patch('/inventory/ingredients/:id/status', { preHandler: requireRole('CHEF') }, async (req) => {
    const body = updateStockStatusSchema.parse(req.body);
    const { id } = req.params as { id: string };
    const kitchenId = req.auth!.kitchenId;
    const ingredient = await prisma.ingredient.findFirst({ where: { id, kitchenId }, select: { id: true, trackingMode: true } });
    if (!ingredient) throw AppError.notFound('食材不存在');
    if (ingredient.trackingMode !== 'STATUS') throw AppError.validation('该食材按批次保质期管理，请盘点批次余量');
    const updated = await prisma.ingredient.update({ where: { id: ingredient.id }, data: { stockStatus: body.stockStatus }, select: { id: true, stockStatus: true } });
    return ok({ ingredient: updated });
  });

  /** 冰箱自然日状态：已过期待整理明细（含过期天数）与临期食材。食客与大厨均可查看，强带 kitchenId。 */
  app.get('/inventory/fridge-status', { preHandler: requireAuth }, async (req) => {
    return ok(await fridgeStatus(prisma, req.auth!.kitchenId, new Date()));
  });

  /** 一键整理冰箱：只清本厨房已过期批次，不碰任何未过期好菜；幂等，已自动销毁的不重复写日志。 */
  app.post('/inventory/tidy', { preHandler: requireAuth }, async (req) => {
    const body = tidySchema.parse(req.body ?? {});
    return ok(await tidyFridge(prisma, req.auth!.kitchenId, req.auth!.userId, new Date(), body.batchIds));
  });

  /** 出入库与过期损耗日志（createdAt DESC）。 */
  app.get('/inventory/logs', { preHandler: requireRole('CHEF') }, async (req) => {
    const q = listLogsSchema.parse(req.query);
    const kitchenId = req.auth!.kitchenId;
    const items = await prisma.inventoryLog.findMany({
      where: { kitchenId, ...(q.ingredientId ? { ingredientId: q.ingredientId } : {}), ...(q.reason ? { reason: q.reason } : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: q.limit,
      include: { ingredient: { select: { name: true, iconKey: true, imageUrl: true, unit: true, storageZone: true, trackingMode: true } } },
    });
    return ok({ items, now: new Date().toISOString() });
  });
}
