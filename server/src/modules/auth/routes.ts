import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { PrismaClient } from '@prisma/client';
import { ERROR_CODES, ROLES, type Role } from '../../../../shared/constants';
import { AppError, ok } from '../../lib/errors';
import { verifyToken } from '../../lib/jwt';
import { requireAuth } from '../../plugins/auth';
import { assertPasscode, join, me, resolveOpenid, switchRole, wxLogin } from './service';

const roleSchema = z.enum(ROLES);
const wxLoginBody = z.object({ code: z.string().min(1).max(128) });
const joinBody = z.object({
  passcode: z.string().min(1).max(64),
  role: roleSchema.default('DINER'),
  /** 未带 Authorization 时可用微信 login code 识别身份（仅开发态 mock） */
  code: z.string().min(1).max(128).optional(),
});

export function authRoutes(app: FastifyInstance, opts: { prisma: PrismaClient }): void {
  /** 公开：微信静默登录；已入驻直接返回 JWT 与用户信息 */
  app.post('/auth/wx-login', async (req, reply) => {
    const body = wxLoginBody.parse(req.body ?? {});
    const data = await wxLogin(opts.prisma, body.code);
    reply.status(data.joined ? 200 : 200);
    return ok(data);
  });

  /** 公开：家庭口令入驻（恒定时间比对；错口令 403 且响应绝不含 token） */
  app.post('/auth/join', async (req, reply) => {
    const body = joinBody.parse(req.body ?? {});
    assertPasscode(body.passcode);
    const userId = await resolveUserId(opts.prisma, req, body.code);
    const data = await join(opts.prisma, userId, body.role as Role);
    reply.status(200);
    return ok(data);
  });

  app.get('/auth/me', { preHandler: requireAuth }, async (req) => ok(await me(opts.prisma, req.auth!)));

  /** 登录：自由切换 DINER ↔ CHEF */
  app.patch('/auth/role', { preHandler: requireAuth }, async (req) => {
    const body = z.object({ role: roleSchema }).parse(req.body ?? {});
    return ok(await switchRole(opts.prisma, req.auth!, body.role as Role));
  });
}

async function resolveUserId(prisma: PrismaClient, req: FastifyRequest, code?: string): Promise<string> {
  const h = req.headers.authorization;
  if (h && /^Bearer\s+/i.test(h)) {
    const payload = verifyToken(h.replace(/^Bearer\s+/i, '').trim());
    if (!payload) throw AppError.unauthorized('登录已过期，请重新微信登录');
    return payload.userId;
  }
  if (code) {
    const openid = await resolveOpenid(code);
    const user = await prisma.user.upsert({ where: { openid }, update: {}, create: { openid } });
    return user.id;
  }
  throw new AppError(ERROR_CODES.UNAUTHORIZED, '请先微信登录');
}
