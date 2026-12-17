import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { ok } from '../../lib/errors';
import { readJournalMode } from '../../lib/prisma';

/** 公开：验证数据库连通并实查 PRAGMA journal_mode */
export function healthRoutes(app: FastifyInstance, opts: { prisma: PrismaClient }): void {
  app.get('/health', async () => {
    await opts.prisma.$queryRawUnsafe('SELECT 1');
    const mode = await readJournalMode(opts.prisma);
    return ok({ status: 'ok', dbMode: mode, timestamp: new Date().toISOString() });
  });
}
