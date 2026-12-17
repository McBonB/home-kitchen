import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import type { Role } from '../../../shared/constants';
import { ROLES } from '../../../shared/constants';
import { AppError } from '../lib/errors';
import { signToken, verifyToken, TokenPayload } from '../lib/jwt';
import type { NotifyService } from '../modules/notify/service';

export interface AuthContext {
  userId: string;
  kitchenId: string;
  currentRole: Role;
}

declare module 'fastify' {
  interface FastifyRequest {
    /** 由 auth 插件自动注入；未登录/ token 无效时为 undefined */
    auth?: AuthContext;
  }
  interface FastifyInstance {
    /** 异步 Webhook 通知引擎 */
    notify: NotifyService;
    signToken(payload: TokenPayload): string;
    verifyToken(token: string): TokenPayload | null;
  }
}

export interface AuthPluginOptions {
  prisma: PrismaClient;
}

function bearer(req: FastifyRequest): string | null {
  const h = req.headers.authorization;
  if (!h || !/^Bearer\s+/i.test(h)) return null;
  return h.replace(/^Bearer\s+/i, '').trim();
}

/**
 * 鉴权与多家庭租户上下文：
 * - 校验 JWT（7 天），按 token 的 kitchenId + userId 读 KitchenMember，自动注入 req.auth = { userId, kitchenId, currentRole }；
 * - currentRole 以数据库为准（PATCH /auth/role 后立刻生效，不依赖换发 token）；
 * - 不在厨房内的 token 视为未登录。
 */
export function authPlugin(app: FastifyInstance, opts: AuthPluginOptions): void {
  app.decorate('signToken', signToken as FastifyInstance['signToken']);
  app.decorate('verifyToken', verifyToken as FastifyInstance['verifyToken']);

  app.addHook('onRequest', async (req) => {
    req.auth = undefined;
    const token = bearer(req);
    if (!token) return;
    const payload = verifyToken(token);
    if (!payload || payload.scope !== 'member' || !payload.kitchenId) return;
    const member = await opts.prisma.kitchenMember.findUnique({
      where: { kitchenId_userId: { kitchenId: payload.kitchenId, userId: payload.userId } },
      select: { currentRole: true },
    });
    if (!member) return;
    const role = (ROLES as readonly string[]).includes(member.currentRole) ? (member.currentRole as Role) : 'DINER';
    req.auth = { userId: payload.userId, kitchenId: payload.kitchenId, currentRole: role };
  });
}


/** 登录墙：无有效 token 一律 401 UNAUTHORIZED。 */
export async function requireAuth(req: FastifyRequest): Promise<void> {
  if (!req.auth) throw AppError.unauthorized();
}

/** 角色守卫：requireRole('CHEF') → 403 FORBIDDEN_ROLE。 */
export function requireRole(role: Role): preHandlerHookHandler {
  return async (req: FastifyRequest) => {
    await requireAuth(req);
    if (req.auth!.currentRole !== role) throw AppError.forbiddenRole(`该操作需要${role === 'CHEF' ? '大厨' : '食客'}视角`);
  };
}
