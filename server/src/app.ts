import fs from 'node:fs';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import type { PrismaClient } from '@prisma/client';
import './lib/env';
import { errorHandlerPlugin } from './plugins/error-handler';
import { authPlugin } from './plugins/auth';
import { healthRoutes } from './modules/health/routes';
import { authRoutes } from './modules/auth/routes';
import { menuRoutes } from './modules/menu/routes';
import { ingredientRoutes } from './modules/ingredient/routes';
import { mediaRoutes } from './modules/media/routes';
import { uploadDir } from './modules/media/service';
import { orderRoutes } from './modules/order/routes';
import { billRoutes } from './modules/bill/routes';
import { kitchenRoutes } from './modules/kitchen/routes';
import { coinRoutes } from './modules/coin/routes';
import { inventoryRoutes } from './modules/inventory/routes';
import { shoppingRoutes } from './modules/shopping/routes';
import { blindboxRoutes } from './modules/blindbox/routes';
import { notifyRoutes } from './modules/notify/routes';
import { reviewRoutes } from './modules/review/routes';
import { createNotifyService, type NotifyServiceOptions, type NotifyService } from './modules/notify/service';
import { wishRoutes } from './modules/wish/routes';
import { rewardRoutes } from './modules/reward/routes';

export interface BuildAppOptions {
  prisma: PrismaClient;
  logger?: boolean;
  /** 通知引擎 注入（测试注入假 fetch / 零重试延迟） */
  notify?: NotifyServiceOptions;
}

/** 组装应用：统一错误协议 → 鉴权/租户上下文 → /api/v1 路由。测试用 app.inject()，线上 listen。 */
export async function buildApp(opts: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: opts.logger ?? false, trustProxy: true, bodyLimit: 1024 * 1024 });
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    const raw = typeof body === 'string' ? body.trim() : '';
    if (!raw) return done(null, {});
    try { return done(null, JSON.parse(raw)); } catch (err) { return done(err as Error); }
  });
  errorHandlerPlugin(app);
  authPlugin(app, { prisma: opts.prisma });
  const notify: NotifyService = createNotifyService(opts.prisma, opts.notify ?? {});
  app.decorate('notify', notify);

  // 上传目录以 /uploads/ 只读暴露（不开目录遍历）。目录已存在才挂 @fastify/static（它要求 root 真实存在）；
  // 不在 buildApp 里建目录，单测/验收不设 UPLOAD_DIR 也不会在工作树里长出 uploads/（主服务启动时由 server.ts 建）
  const uploads = uploadDir();
  if (fs.existsSync(uploads)) {
    await app.register(fastifyStatic, { root: uploads, prefix: '/uploads/', list: false, index: false, decorateReply: false });
  } else {
    app.get('/uploads/*', async (_req, reply) => reply.status(404).send({ ok: false, error: { code: 'NOT_FOUND', message: '图片不存在' } }));
  }
  await app.register(
    async (v1) => {
      v1.register(healthRoutes, { prisma: opts.prisma });
      v1.register(authRoutes, { prisma: opts.prisma });
      v1.register(menuRoutes, { prisma: opts.prisma });
      v1.register(ingredientRoutes, { prisma: opts.prisma });
      await v1.register(mediaRoutes);
      v1.register(orderRoutes, { prisma: opts.prisma, notify });
      v1.register(notifyRoutes, { prisma: opts.prisma, notify });
      v1.register(billRoutes, { prisma: opts.prisma });
      v1.register(kitchenRoutes, { prisma: opts.prisma, notify });
      v1.register(coinRoutes, { prisma: opts.prisma });
      v1.register(inventoryRoutes, { prisma: opts.prisma });
      v1.register(shoppingRoutes, { prisma: opts.prisma });
      v1.register(blindboxRoutes, { prisma: opts.prisma });
      v1.register(wishRoutes, { prisma: opts.prisma, notify });
      v1.register(rewardRoutes, { prisma: opts.prisma, notify });
      v1.register(reviewRoutes, { prisma: opts.prisma });
    },
    { prefix: '/api/v1' },
  );
  await app.ready();
  return app;
}
