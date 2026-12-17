import { PrismaClient } from '@prisma/client';
import { DEFAULT_ALLOWED_PAYMENT_TYPES, ERROR_CODES, ROLES, type Role } from '../../../../shared/constants';
import { AppError } from '../../lib/errors';
import { CATALOG_KITCHEN_NAME, importCatalog, loadCatalog } from '../../lib/catalog';
import { signToken, mockOpenid, passcodeMatches } from '../../lib/jwt';
import { env } from '../../lib/env';

export function assertPasscode(passcode: string): void {
  const expected = env.familyJoinPasscode;
  if (!expected || !passcodeMatches(passcode, expected)) {
    throw new AppError(ERROR_CODES.FORBIDDEN_PASSCODE, '家庭口令错误');
  }
}

/** 开发态按 code 稳定映射测试 openid；否则调微信 jscode2session。 */
export async function resolveOpenid(code: string): Promise<string> {
  if (env.devMockWxLogin) return mockOpenid(code);
  if (!env.wxAppid || !env.wxAppsecret) throw AppError.validation('未配置 WX_APPID / WX_APPSECRET，且未开启 DEV_MOCK_WX_LOGIN');
  const url =
    `https://api.weixin.qq.com/sns/jscode2session?appid=${encodeURIComponent(env.wxAppid)}` +
    `&secret=${encodeURIComponent(env.wxAppsecret)}&js_code=${encodeURIComponent(code)}&grant_type=authorization_code`;
  const res = await fetch(url);
  const data = (await res.json()) as { openid?: string; errcode?: number; errmsg?: string };
  if (!data.openid) throw AppError.validation(`微信登录失败：${data.errcode ?? ''} ${data.errmsg ?? ''}`.trim());
  return data.openid;
}

export async function wxLogin(prisma: PrismaClient, code: string) {
  const openid = await resolveOpenid(code);
  const user = await prisma.user.upsert({
    where: { openid },
    update: {},
    create: { openid },
  });
  const memberships = await prisma.kitchenMember.findMany({
    where: { userId: user.id },
    orderBy: [{ kitchen: { isDefault: 'desc' } }, { joinedAt: 'asc' }],
    include: { kitchen: { select: { id: true, name: true } } },
  });
  const member = memberships[0];
  if (member) {
    const currentRole = normalizeRole(member.currentRole);
    return {
      joined: true as const,
      token: signToken({ userId: user.id, kitchenId: member.kitchenId, role: currentRole, scope: 'member' }),
      user: publicUser(user),
      kitchen: member.kitchen,
      kitchenId: member.kitchenId,
      currentRole,
    };
  }
  return {
    joined: false as const,
    preToken: signToken({ userId: user.id, kitchenId: null, scope: 'pre' }),
    user: publicUser(user),
  };
}

let defaultKitchenLock: Promise<string> | null = null;

/** 确保默认厨房存在；首次创建时导入 Git 托管的种子菜单（同一进程内串行，避免并发重复建）。 */
export async function ensureDefaultKitchen(prisma: PrismaClient): Promise<string> {
  const existing = await prisma.kitchen.findFirst({ where: { isDefault: true } });
  if (existing) return existing.id;
  if (!defaultKitchenLock) {
    defaultKitchenLock = (async () => {
      const again = await prisma.kitchen.findFirst({ where: { isDefault: true } });
      if (again) return again.id;
      const kitchen = await prisma.kitchen.create({ data: { name: CATALOG_KITCHEN_NAME, isDefault: true } });
      await importCatalog(prisma, kitchen.id, loadCatalog());
      return kitchen.id;
    })().finally(() => {
      defaultKitchenLock = null;
    });
  }
  return defaultKitchenLock;
}

export function normalizeRole(raw: string): Role {
  return (ROLES as readonly string[]).includes(raw) ? (raw as Role) : 'DINER';
}

/** 口令通过后：入驻默认厨房（已入驻则只更新角色），签发 7 天 JWT。 */
export async function join(prisma: PrismaClient, userId: string, role: Role) {
  const kitchenId = await ensureDefaultKitchen(prisma);
  const member = await prisma.kitchenMember.upsert({
    where: { kitchenId_userId: { kitchenId, userId } },
    update: { currentRole: role },
    create: {
      kitchenId,
      userId,
      currentRole: role,
      allowedPaymentTypes: JSON.stringify(DEFAULT_ALLOWED_PAYMENT_TYPES),
    },
  });
  const kitchen = await prisma.kitchen.findUniqueOrThrow({ where: { id: kitchenId }, select: { id: true, name: true } });
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  return {
    token: signToken({ userId, kitchenId, role, scope: 'member' }),
    user: publicUser(user),
    kitchen,
    kitchenId,
    currentRole: member.currentRole as Role,
  };
}

export async function me(prisma: PrismaClient, auth: { userId: string; kitchenId: string }) {
  const [user, member, kitchen] = await Promise.all([
    prisma.user.findUnique({ where: { id: auth.userId } }),
    prisma.kitchenMember.findUnique({ where: { kitchenId_userId: { kitchenId: auth.kitchenId, userId: auth.userId } } }),
    prisma.kitchen.findUnique({ where: { id: auth.kitchenId }, select: { id: true, name: true, chefStatus: true, chefStatusNote: true } }),
  ]);
  if (!user || !member || !kitchen) throw AppError.unauthorized('不在该厨房内');
  return {
    user: publicUser(user),
    kitchen,
    currentRole: normalizeRole(member.currentRole),
    coinBalance: member.coinBalance,
    allowedPaymentTypes: JSON.parse(member.allowedPaymentTypes || '[]') as string[],
  };
}

export async function switchRole(prisma: PrismaClient, auth: { userId: string; kitchenId: string }, role: Role) {
  const member = await prisma.kitchenMember.update({
    where: { kitchenId_userId: { kitchenId: auth.kitchenId, userId: auth.userId } },
    data: { currentRole: role },
  });
  return {
    currentRole: normalizeRole(member.currentRole),
    kitchenId: auth.kitchenId,
    token: signToken({ userId: auth.userId, kitchenId: auth.kitchenId, role, scope: 'member' }),
  };
}

function publicUser(u: { id: string; nickname: string | null; avatarUrl: string | null }) {
  return { id: u.id, nickname: u.nickname, avatarUrl: u.avatarUrl };
}
