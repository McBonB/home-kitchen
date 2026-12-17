import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { ok } from '../../lib/errors';
import { requireAuth } from '../../plugins/auth';
import { drawSchema } from './schema';
import { drawBlindbox } from './service';

/** 🎲 今天吃什么盲盒：登录即可，强带 req.auth.kitchenId。 */
export function blindboxRoutes(app: FastifyInstance, opts: { prisma: PrismaClient }): void {
  app.post('/blindbox/draw', { preHandler: requireAuth }, async (req) => {
    const body = drawSchema.parse(req.body ?? {});
    return ok(await drawBlindbox(opts.prisma, req.auth!.kitchenId, body));
  });
}
