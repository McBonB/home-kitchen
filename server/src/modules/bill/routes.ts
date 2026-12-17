import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { PrismaClient } from '@prisma/client';
import { BILL_STATUS, PAYMENT_TYPES } from '../../../../shared/constants';
import { ok } from '../../lib/errors';
import { requireAuth } from '../../plugins/auth';

const querySchema = z.object({ view: z.enum(['receivable', 'payable']).optional() });

/** 登录：顾客账单基础查询。view=receivable「TA 欠我的」/ payable「我欠 TA 的」；缺省按当前视角。 */
export function billRoutes(app: FastifyInstance, opts: { prisma: PrismaClient }): void {
  app.get('/bills', { preHandler: requireAuth }, async (req) => {
    const auth = req.auth!;
    const { view } = querySchema.parse(req.query ?? {});
    const v = view ?? (auth.currentRole === 'CHEF' ? 'receivable' : 'payable');
    const where = { kitchenId: auth.kitchenId, status: { not: 'VOIDED' as const } };
    const rows = await opts.prisma.customerBill.findMany({
      where: v === 'receivable' ? { ...where, creditorChefId: auth.userId } : { ...where, dinerId: auth.userId },
      include: { order: { select: { id: true, mealType: true, status: true } } },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    const summary = Object.fromEntries(PAYMENT_TYPES.map((t) => [t, 0])) as Record<(typeof PAYMENT_TYPES)[number], number>;
    for (const b of rows) {
      if (b.status === 'PENDING' && (PAYMENT_TYPES as readonly string[]).includes(b.paymentType)) {
        summary[b.paymentType as (typeof PAYMENT_TYPES)[number]] += b.amount;
      }
    }
    return ok({
      view: v,
      summary,
      items: rows.map((b) => ({ ...b, order: b.order })),
      statuses: BILL_STATUS,
    });
  });
}
