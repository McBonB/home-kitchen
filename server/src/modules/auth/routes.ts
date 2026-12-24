import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { PrismaClient } from '@prisma/client';
import { ERROR_CODES, ROLES, type Role } from '../../../../shared/constants';
import { AppError, ok } from '../../lib/errors';
import { verifyToken } from '../../lib/jwt';
import { requireAuth } from '../../plugins/auth';
import { assertPasscode, createKitchen, invitePreview, join, joinByInvite, me, updateProfile, webLogin, webLoginByInvite, resolveOpenid, switchRole, wxLogin } from './service';

const roleSchema = z.enum(ROLES);
const wxLoginBody = z.object({ code: z.string().min(1).max(128) });
const joinBody = z.object({
  passcode: z.string().min(1).max(64),
  role: roleSchema.default('DINER'),
  /** 未带 Authorization 时可用微信 login code 识别身份（仅开发态 mock） */
  code: z.string().min(1).max(128).optional(),
});

const nicknameSchema = z.string().trim().refine((s) => {
  const len = Array.from(s).length;
  return len >= 1 && len <= 24;
}, '昵称需为 1~24 个字');
const webLoginBody = z.object({
  passcode: z.string().min(1).max(64),
  nickname: nicknameSchema,
  role: roleSchema.default('DINER'),
}).strict();
const profileBody = z.object({ nickname: nicknameSchema }).strict();
const kitchenNameSchema = z.string().refine((s) => {
  const len = Array.from(s.trim()).length;
  return len >= 1 && len <= 20;
}, '家庭名称需为 1~20 个字');
const createKitchenBody = z.object({
  role: roleSchema.default('CHEF'),
  name: kitchenNameSchema.optional(),
  /** 未带 Authorization 时可用微信 login code 识别身份（仅开发态 mock） */
  code: z.string().min(1).max(128).optional(),
}).strict();
const invitePreviewQuery = z.object({ code: z.string().max(64, '邀请码无效') });
const joinByInviteBody = z.object({
  inviteCode: z.string().min(1, '邀请码无效').max(64),
  role: roleSchema.default('DINER'),
  /** 未带 Authorization 时可用微信 login code 识别身份（仅开发态 mock） */
  code: z.string().min(1).max(128).optional(),
}).strict();

const webLoginByInviteBody = z.object({
  inviteCode: z.string().trim().min(1).max(64),
  nickname: nicknameSchema,
  role: roleSchema.default('CHEF'),
}).strict();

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

  /** 公开：H5 免审登录（家庭口令 + 昵称 + 身份）；同昵称与小程序互通 */
  app.post('/auth/web-login', async (req, reply) => {
    const body = webLoginBody.parse(req.body ?? {});
    assertPasscode(body.passcode);
    const data = await webLogin(opts.prisma, body.nickname, body.role);
    reply.header('cache-control', 'no-store');
    return ok(data);
  });

  /** 公开：凭 7 天邀请码 + 昵称登录 Web 管理后台（任意家庭；认人规则同 web-login，但只在目标厨房内） */
  app.post('/auth/web-login-by-invite', async (req, reply) => {
    const body = webLoginByInviteBody.parse(req.body ?? {});
    const data = await webLoginByInvite(opts.prisma, body.inviteCode, body.nickname, body.role as Role);
    reply.header('cache-control', 'no-store');
    return ok(data);
  });

  /** 公开：一键创建家庭（新用户冷启动）；预装示例菜单，返回与 /auth/join 同结构 */
  app.post('/auth/create-kitchen', async (req, reply) => {
    const body = createKitchenBody.parse(req.body ?? {});
    const userId = await resolveUserId(opts.prisma, req, body.code);
    reply.header('cache-control', 'no-store');
    return ok(await createKitchen(opts.prisma, userId, body.role as Role, body.name));
  });

  /** 公开：邀请卡片预览——只回 valid / kitchenId / kitchenName / expiresAt，零成员信息；不存在与过期同一回答 */
  app.get('/auth/invite-preview', async (req, reply) => {
    const query = invitePreviewQuery.parse(req.query ?? {});
    reply.header('cache-control', 'no-store');
    return ok(await invitePreview(opts.prisma, query.code));
  });

  /** 公开：凭邀请码加入家庭（已加入则幂等刷新活跃时间） */
  app.post('/auth/join-by-invite', async (req, reply) => {
    const body = joinByInviteBody.parse(req.body ?? {});
    const userId = await resolveUserId(opts.prisma, req, body.code);
    reply.header('cache-control', 'no-store');
    return ok(await joinByInvite(opts.prisma, userId, body.inviteCode, body.role as Role));
  });

  app.patch('/auth/profile', { preHandler: requireAuth }, async (req) => {
    const body = profileBody.parse(req.body ?? {});
    return ok(await updateProfile(opts.prisma, req.auth!, body.nickname));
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
