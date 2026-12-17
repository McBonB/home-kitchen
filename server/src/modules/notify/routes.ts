import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { PrismaClient } from '@prisma/client';
import { AppError, ok } from '../../lib/errors';
import { requireRole } from '../../plugins/auth';
import { parseWebhookUrls, type NotifyService } from './service';
import { isSafeWebhookUrl, UNSAFE_WEBHOOK_REASON } from './webhook-channel';

const webhookUrl = z
  .string()
  .trim()
  .max(500)
  .refine((v) => {
    try {
      const u = new URL(v);
      return (u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password && /^https?:\/\/\S+$/.test(v);
    } catch {
      return false;
    }
  }, { message: 'Webhook 地址必须是合法的 http/https URL' })
  .refine(isSafeWebhookUrl, { message: UNSAFE_WEBHOOK_REASON });
const patchSchema = z.object({ webhookUrls: z.array(webhookUrl).max(5) }).strict();

/** 大厨：本厨房 Webhook 配置查看 / 更新 / 一键测通（全部 CHEF，强带 kitchenId）。 */
export function notifyRoutes(app: FastifyInstance, opts: { prisma: PrismaClient; notify: NotifyService }): void {
  app.get('/kitchen/webhooks', { preHandler: requireRole('CHEF') }, async (req) => {
    const kitchenId = req.auth!.kitchenId;
    const [kitchen, logs] = await Promise.all([
      opts.prisma.kitchen.findUnique({ where: { id: kitchenId }, select: { webhookUrls: true } }),
      opts.prisma.notificationLog.findMany({ where: { kitchenId }, orderBy: { createdAt: 'desc' }, take: 20 }),
    ]);
    if (!kitchen) throw AppError.notFound('厨房不存在');
    return ok({ webhookUrls: parseWebhookUrls(kitchen.webhookUrls), recentLogs: logs.map((l) => ({ ...l, payload: safeParse(l.payload) })) });
  });

  app.patch('/kitchen/webhooks', { preHandler: requireRole('CHEF') }, async (req) => {
    const body = patchSchema.parse(req.body ?? {});
    const dedup = [...new Set(body.webhookUrls)];
    await opts.prisma.kitchen.update({ where: { id: req.auth!.kitchenId }, data: { webhookUrls: JSON.stringify(dedup) } });
    return ok({ webhookUrls: dedup });
  });

  app.post('/kitchen/webhooks/test', { preHandler: requireRole('CHEF') }, async (req) => {
    const results = await opts.notify.sendSync(req.auth!.kitchenId, {
      event: 'WEBHOOK_TEST',
      title: '私家小馆 · Webhook 测通',
      text: '如果你收到这条消息，说明推送已接通。',
      payload: { testedAt: new Date().toISOString() },
    });
    return ok({ sent: results.some((r) => r.status === 'SENT'), results });
  });
}

function safeParse(s: string): unknown {
  try { return JSON.parse(s); } catch { return s; }
}
