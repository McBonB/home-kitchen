import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { ok } from '../../lib/errors';
import { requireAuth, requireRole } from '../../plugins/auth';
import type { NotifyService } from '../notify/service';
import { createWish, listWishes, resolveWish } from './service';

const idParams = z.object({ id: z.string().min(1) });

function bountyText(w: { bountyAmount: number; bountyPaymentType: string }) {
  return `${w.bountyAmount} ${w.bountyPaymentType}`;
}

/** ✨ 想吃许愿池：读要登录，处理要大厨；全部强带 req.auth.kitchenId。 */
export function wishRoutes(app: FastifyInstance, opts: { prisma: PrismaClient; notify: NotifyService }): void {
  app.get('/wishes', { preHandler: requireAuth }, async (req) => {
    const q = z.object({ status: z.enum(['OPEN', 'ACCEPTED', 'DECLINED']).optional() }).strict().parse(req.query ?? {});
    return ok(await listWishes(opts.prisma, req.auth!.kitchenId, q.status));
  });

  app.post('/wishes', { preHandler: requireAuth }, async (_req, reply) => {
    const auth = _req.auth!;
    const wish = await createWish(opts.prisma, auth, _req.body ?? {});
    // 异步通知大厨：绝不 await 阻塞响应
    opts.notify.notify(auth.kitchenId, 'WISH_CREATED', {
      title: '✨ 有人许愿想吃新菜',
      text: `${wish.dinerNickname} 想吃「${wish.dishName}」，悬赏 ${bountyText(wish)}${wish.note ? `（${wish.note}）` : ''}`,
      payload: { wishId: wish.id, dishName: wish.dishName, bountyPaymentType: wish.bountyPaymentType, bountyAmount: wish.bountyAmount, dinerNickname: wish.dinerNickname },
    });
    reply.status(201);
    return ok({ wish });
  });

  app.patch('/wishes/:id/resolve', { preHandler: requireRole('CHEF') }, async (req) => {
    const { id } = idParams.parse(req.params);
    const auth = req.auth!;
    const { wish, dinerId } = await resolveWish(opts.prisma, auth, id, req.body ?? {});
    opts.notify.notify(auth.kitchenId, 'WISH_RESOLVED', {
      title: wish.status === 'ACCEPTED' ? '✨ 许愿被接招啦' : '✨ 大厨回复了你的许愿',
      text: wish.status === 'ACCEPTED' ? `「${wish.dishName}」已加入菜单，去点菜页看看吧` : `「${wish.dishName}」这次没安排：${wish.chefReply ?? ''}`,
      payload: { wishId: wish.id, dishName: wish.dishName, status: wish.status, chefReply: wish.chefReply, convertedDishId: wish.convertedDishId },
    }, { targetUserId: dinerId });
    return ok({ wish });
  });
}
