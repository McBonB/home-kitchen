import fs from 'node:fs';
import path from 'node:path';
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
import { diningRoutes } from './modules/dining/routes';

export interface BuildAppOptions {
  prisma: PrismaClient;
  logger?: boolean;
  /** 通知引擎 注入（测试注入假 fetch / 零重试延迟） */
  notify?: NotifyServiceOptions;
  /** H5 构建产物目录；默认 web/dist。不存在时静默跳过（不影响纯后端单测）。传 false 可强制关闭。 */
  webDist?: string | false;
}

// server/src → 仓库根（任务书写的 ../../.. 会多跳一级到 _tmp/，这里按真实 __dirname 取）
const DEFAULT_WEB_DIST = path.resolve(__dirname, '../..', 'web/dist');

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
  // H5 / PWA 构建产物挂在 /kitchen/（仅当 webDist/index.html 存在）
  const webDist = opts.webDist === undefined ? DEFAULT_WEB_DIST : opts.webDist;
  const webRoot = webDist || '';
  if (webDist && fs.existsSync(path.join(webRoot, 'index.html'))) {
    app.get('/kitchen', (_req, reply) => reply.redirect('/kitchen/', 301));
    await app.register(
      async (web) => {
        await web.register(fastifyStatic, { root: webRoot, prefix: '/', list: false, index: ['index.html'], decorateReply: false });
        // SPA fallback：非 /assets/ 且无文件后缀的路径回落到 index.html；其余保持 404（不把 JS/CSS 404 伪装成 HTML）
        web.setNotFoundHandler((req, reply) => {
          const pathname = req.url.split('?')[0];
          const rel = pathname.replace(/^\/kitchen\/?/, '');
          if (rel.startsWith('assets/') || /\.[A-Za-z0-9]{1,8}$/.test(rel)) {
            return reply.status(404).send({ ok: false, error: { code: 'NOT_FOUND', message: '页面不存在' } });
          }
          // 入口页不缓存（发版后立刻拿到新版本）；带 hash 的 assets 由 static 走默认缓存
          reply.header('cache-control', 'no-cache');
          return reply.type('text/html').send(fs.createReadStream(path.join(webRoot, 'index.html')));
        });
      },
      { prefix: '/kitchen/' },
    );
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
      v1.register(diningRoutes, { prisma: opts.prisma });
    },
    { prefix: '/api/v1' },
  );
  await app.ready();
  return app;
}
