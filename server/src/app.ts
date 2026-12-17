import Fastify, { type FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import './lib/env';
import { errorHandlerPlugin } from './plugins/error-handler';
import { authPlugin } from './plugins/auth';
import { healthRoutes } from './modules/health/routes';
import { authRoutes } from './modules/auth/routes';
import { menuRoutes } from './modules/menu/routes';
import { orderRoutes } from './modules/order/routes';
import { billRoutes } from './modules/bill/routes';
import { kitchenRoutes } from './modules/kitchen/routes';
import { coinRoutes } from './modules/coin/routes';

export interface BuildAppOptions {
  prisma: PrismaClient;
  logger?: boolean;
}

/** 组装应用：统一错误协议 → 鉴权/租户上下文 → /api/v1 路由。测试用 app.inject()，线上 listen。 */
export async function buildApp(opts: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: opts.logger ?? false, trustProxy: true, bodyLimit: 1024 * 1024 });
  errorHandlerPlugin(app);
  authPlugin(app, { prisma: opts.prisma });

  await app.register(
    async (v1) => {
      v1.register(healthRoutes, { prisma: opts.prisma });
      v1.register(authRoutes, { prisma: opts.prisma });
      v1.register(menuRoutes, { prisma: opts.prisma });
      v1.register(orderRoutes, { prisma: opts.prisma });
      v1.register(billRoutes, { prisma: opts.prisma });
      v1.register(kitchenRoutes, { prisma: opts.prisma });
      v1.register(coinRoutes, { prisma: opts.prisma });
    },
    { prefix: '/api/v1' },
  );
  await app.ready();
  return app;
}
