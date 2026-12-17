import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { BILL_STATUS } from '../../../../shared/constants';
import { ok } from '../../lib/errors';
import { requireAuth, requireRole } from '../../plugins/auth';
import { listBills, updateBillStatus } from './service';
import { listBillsQuerySchema, updateBillStatusSchema } from './schema';

/** 顾客账单：GET 双视角（requireAuth），核销仅大厨（requireRole CHEF）；全部强带 req.auth.kitchenId。 */
export function billRoutes(app: FastifyInstance, opts: { prisma: PrismaClient }): void {
  app.get('/bills', { preHandler: requireAuth }, async (req) => {
    const q = listBillsQuerySchema.parse(req.query ?? {});
    return ok({ ...(await listBills(opts.prisma, req.auth!, q)), statuses: BILL_STATUS });
  });

  /** 核销 / 反选：PENDING ↔ COMPLETED；防自销账铁律在 service 里强校验 */
  app.patch('/bills/:id/status', { preHandler: requireRole('CHEF') }, async (req) => {
    const { id } = req.params as { id: string };
    const body = updateBillStatusSchema.parse(req.body ?? {});
    return ok({ bill: await updateBillStatus(opts.prisma, req.auth!, id, body) });
  });
}
