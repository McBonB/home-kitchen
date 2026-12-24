import crypto from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { DEFAULT_ALLOWED_PAYMENT_TYPES, ERROR_CODES, ROLES, type Role } from '../../../../shared/constants';
import { AppError } from '../../lib/errors';
import { ensureDefaultKitchen } from '../../lib/default-kitchen';
import { signToken, mockOpenid, passcodeMatches } from '../../lib/jwt';
import { env } from '../../lib/env';
import { parseAllowedTypes } from '../coin/service';
import { importCatalogInTx, loadCatalog } from '../../lib/catalog';
import { Prisma } from '@prisma/client';
import { assertUnderKitchenCap, freshInvite, INVITE_INVALID_MESSAGE, WEB_INVITE_INVALID_MESSAGE, inviteIsValid } from './invite';
import { withUserMembershipLock } from './membership-lock';

/**
 * 事务开头先对该用户行做一次「空写」：立即拿到 SQLite 写锁，跨进程也串行起来，
 * 后面的 count() 与写入才不可能两个进程同时读到旧计数。
 */
async function lockUserRow(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  await tx.$executeRaw`UPDATE "User" SET "id" = "id" WHERE "id" = ${userId}`;
}

function isUniqueViolation(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
}

/**
 * 成员资格写入（join / joinByInvite / webLoginByInvite 共用的同一段）：必须在 withUserMembershipLock 内、
 * 事务里、且事务首行已 lockUserRow 之后调用。已是成员 → 只刷新身份与活跃时间（幂等，不受上限拦截）；
 * 不是成员 → 受 MAX_KITCHENS_PER_USER 约束后新建；跨进程撞 (kitchenId, userId) 唯一 → 视作已加入，绝不报 500。
 */
async function upsertMembership(tx: Prisma.TransactionClient, kitchenId: string, userId: string, role: Role) {
  const where = { kitchenId_userId: { kitchenId, userId } };
  const data = { currentRole: role, lastActiveAt: new Date() };
  if (await tx.kitchenMember.findUnique({ where })) {
    const member = await tx.kitchenMember.update({ where, data });
    return { currentRole: member.currentRole as string, alreadyMember: true };
  }
  await assertUnderKitchenCap(await tx.kitchenMember.count({ where: { userId } }));
  try {
    const member = await tx.kitchenMember.create({ data: { kitchenId, userId, allowedPaymentTypes: JSON.stringify(DEFAULT_ALLOWED_PAYMENT_TYPES), ...data } });
    return { currentRole: member.currentRole as string, alreadyMember: false };
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    const member = await tx.kitchenMember.update({ where, data });
    return { currentRole: member.currentRole as string, alreadyMember: true };
  }
}

/** 登录成功后的统一回包：签该厨房的 7 天 JWT。 */
async function loginResult(prisma: Pick<PrismaClient, 'user'>, kitchen: { id: string; name: string }, userId: string, role: Role, currentRole: string) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  return {
    token: signToken({ userId, kitchenId: kitchen.id, role, scope: 'member' }),
    user: publicUser(user),
    kitchen: { id: kitchen.id, name: kitchen.name },
    kitchenId: kitchen.id,
    currentRole: normalizeRole(currentRole),
  };
}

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
    // 冷启动进「最近活跃」的家庭：切换到伴侣厨房（join / join-by-invite / create-kitchen）后 lastActiveAt 最新
    orderBy: [{ lastActiveAt: 'desc' }, { joinedAt: 'desc' }],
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

export function normalizeRole(raw: string): Role {
  return (ROLES as readonly string[]).includes(raw) ? (raw as Role) : 'DINER';
}

/**
 * 口令通过后：入驻默认厨房（已入驻则只更新角色，不受上限拦截），签发 7 天 JWT。
 * 与 createKitchen / joinByInvite 同一道门：按用户加锁 + 事务内先锁用户行，再数上限（3 家庭创建 + 加入合计）。
 */
export async function join(prisma: PrismaClient, userId: string, role: Role) {
  const kitchenId = (await ensureDefaultKitchen(prisma)).id;
  const { currentRole } = await withUserMembershipLock(userId, () =>
    prisma.$transaction(async (tx) => {
      await lockUserRow(tx, userId);
      return upsertMembership(tx, kitchenId, userId, role);
    }),
  );
  const fullKitchen = await prisma.kitchen.findUniqueOrThrow({ where: { id: kitchenId } });
  const kitchen = { id: fullKitchen.id, name: fullKitchen.name };
  // 与改动前一致：join 回包里的 kitchen 是整行（含 inviteCode 等），不是裁剪过的 { id, name }
  return { ...(await loginResult(prisma, kitchen, userId, role, currentRole)), kitchen: fullKitchen };
}

export const DEFAULT_NEW_KITCHEN_NAME = '私家小馆';

/** 新厨房名：trim 后 1~20 字；缺省「私家小馆」 */
export function normalizeKitchenName(raw: string | undefined): string {
  if (raw === undefined) return DEFAULT_NEW_KITCHEN_NAME;
  const n = raw.trim();
  const len = Array.from(n).length;
  if (len < 1 || len > 20) throw AppError.validation('家庭名称需为 1~20 个字');
  return n;
}

/**
 * 一键创建家庭（v6）：建独立厨房（非默认）+ 预装 Git 托管的示例菜单 + 把当前用户设为首位成员，同一事务落下。
 * 每人最多 MAX_KITCHENS_PER_USER 个厨房（创建 + 加入合计，含 join() 入驻默认厨房）。返回结构与 join() 一致。
 */
export async function createKitchen(prisma: PrismaClient, userId: string, role: Role, rawName?: string) {
  const name = normalizeKitchenName(rawName);
  return withUserMembershipLock(userId, async () => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    // 邀请码 @unique：16 位随机码撞车概率可忽略，真撞上（P2002）就换一个重来
    for (let attempt = 0; ; attempt++) {
      try {
        const kitchenId = await prisma.$transaction(async (tx) => {
          await lockUserRow(tx, userId);
          await assertUnderKitchenCap(await tx.kitchenMember.count({ where: { userId } }));
          const kitchen = await tx.kitchen.create({ data: { name, isDefault: false, ...freshInvite() } });
          await importCatalogInTx(tx, kitchen.id, loadCatalog());
          await tx.kitchenMember.create({
            data: { kitchenId: kitchen.id, userId, currentRole: role, allowedPaymentTypes: JSON.stringify(DEFAULT_ALLOWED_PAYMENT_TYPES), lastActiveAt: new Date() },
          });
          return kitchen.id;
        });
        return {
          token: signToken({ userId, kitchenId, role, scope: 'member' }),
          user: publicUser(user),
          kitchen: { id: kitchenId, name },
          kitchenId,
          currentRole: role,
        };
      } catch (e) {
        if (attempt < 2 && isUniqueViolation(e)) continue;
        throw e;
      }
    }
  });
}

/** 公开：邀请卡片预览。不存在 / 过期 / 没生成过 一律同一种回答，不泄露厨房与成员信息。 */
export async function invitePreview(prisma: PrismaClient, rawCode: string) {
  const kitchen = await prisma.kitchen.findUnique({
    where: { inviteCode: rawCode.trim() },
    select: { id: true, name: true, inviteCode: true, inviteExpiresAt: true },
  });
  if (!kitchen || !inviteIsValid(kitchen)) return { valid: false as const, reason: 'EXPIRED_OR_INVALID' };
  return { valid: true as const, kitchenId: kitchen.id, kitchenName: kitchen.name, expiresAt: kitchen.inviteExpiresAt };
}

/**
 * 凭邀请码加入家庭（v6）。已是成员 → 只刷新活跃时间与身份，金币/支付方式原样保留（幂等）；
 * 不是成员 → 受 MAX_KITCHENS_PER_USER 约束后新建成员。签发该厨房的新 JWT。
 */
export async function joinByInvite(prisma: PrismaClient, userId: string, rawCode: string, role: Role) {
  const code = rawCode.trim();
  return withUserMembershipLock(userId, async () => {
    const { kitchen, currentRole, alreadyMember } = await prisma.$transaction(async (tx) => {
      await lockUserRow(tx, userId);
      const kitchen = await tx.kitchen.findUnique({
        where: { inviteCode: code },
        select: { id: true, name: true, inviteCode: true, inviteExpiresAt: true },
      });
      if (!kitchen || !inviteIsValid(kitchen)) throw AppError.validation(INVITE_INVALID_MESSAGE);
      return { kitchen, ...(await upsertMembership(tx, kitchen.id, userId, role)) };
    });
    // 与改动前一致：回包里的 kitchen 只含 { id, name }，不带 inviteCode
    return { ...(await loginResult(prisma, kitchen, userId, role, currentRole)), alreadyMember };
  });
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
    allowedPaymentTypes: parseAllowedTypes(member.allowedPaymentTypes),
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

/** 昵称规范化：trim 后 1~24 字（按 Unicode 码点计，emoji 不被截半）；空串 → null */
export function normalizeNickname(raw: string): string | null {
  const n = raw.trim();
  const len = Array.from(n).length;
  return len >= 1 && len <= 24 ? n : null;
}

/** 按确定性 openid 找/建用户；若该 openid 已被一个「现在叫别的昵称」的用户占着（原用户已改名），绝不复用，另建新用户。 */
function webBaseOpenid(kitchenId: string, nickname: string) {
  return 'web:' + crypto.createHash('sha256').update(`${kitchenId}:${nickname}`).digest('hex').slice(0, 24);
}

/**
 * 按确定性 openid 找/建用户（事务内用；webLoginByInvite 专用，写入与成员资格同一事务）。
 * 该 openid 已被一个「现在叫别的昵称」的用户占着（原用户已改名）→ 绝不复用，另建新用户。
 * 同一昵称并发首登会在同一 openid 上撞唯一（P2002）：原样抛出，整个事务回滚，由 webLoginByInvite 整轮重来。
 */
async function createWebUserInTx(tx: Prisma.TransactionClient, kitchenId: string, nickname: string) {
  const baseOpenid = webBaseOpenid(kitchenId, nickname);
  const held = await tx.user.findUnique({ where: { openid: baseOpenid } });
  if (!held) return tx.user.create({ data: { openid: baseOpenid, nickname } });
  if (held.nickname === nickname) return held;
  return tx.user.create({ data: { openid: `${baseOpenid}:${crypto.randomBytes(6).toString('hex')}`, nickname } });
}

/** 同上，但用在事务外（webLogin）：撞唯一时按「找/建」语义重新找一次即可。 */
async function resolveWebUser(prisma: Pick<PrismaClient, 'user'>, kitchenId: string, nickname: string) {
  const baseOpenid = webBaseOpenid(kitchenId, nickname);
  const held = await prisma.user.findUnique({ where: { openid: baseOpenid } });
  if (!held) {
    try {
      return await prisma.user.create({ data: { openid: baseOpenid, nickname } });
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      return prisma.user.findUniqueOrThrow({ where: { openid: baseOpenid } });
    }
  }
  if (held.nickname === nickname) return held;
  return prisma.user.create({ data: { openid: `${baseOpenid}:${crypto.randomBytes(6).toString('hex')}`, nickname } });
}

/**
 * H5 免审登录：口令通过后按「昵称认人」——
 * 1) 默认厨房里恰有一位同昵称成员（含小程序入驻后设好昵称的）→ 复用该 userId（跨设备/小程序互通）；多于一位（历史重名）→ 409；
 * 2) 没有 → 用确定性 openid（web:sha256(kitchenId:nickname)）建/取用户；该 openid 若已被改名用户占着，另建新用户（不串号）。
 * 只在默认厨房 kitchenId 内查成员，绝不落到别的厨房的 userId。之后与小程序走同一个 join()。
 */
export async function webLogin(prisma: PrismaClient, rawNickname: string, role: Role) {
  const nickname = normalizeNickname(rawNickname);
  if (!nickname) throw AppError.validation('昵称需为 1~24 个字');
  const kitchenId = (await ensureDefaultKitchen(prisma)).id;
  const existing = await prisma.kitchenMember.findMany({
    where: { kitchenId, user: { nickname } },
    orderBy: { joinedAt: 'asc' },
    select: { userId: true },
  });
  let user;
  if (existing.length > 1) throw AppError.conflict(ERROR_CODES.NICKNAME_TAKEN, '这个昵称小馆里有多位成员在用，分不清是谁，换一个吧');
  if (existing.length === 1) {
    user = await prisma.user.findUniqueOrThrow({ where: { id: existing[0]!.userId } });
  } else {
    user = await resolveWebUser(prisma, kitchenId, nickname);
  }
  return join(prisma, user.id, role);
}

/** 同昵称并发首登撞 openid 唯一：标记给外层整轮重来的内部信号，不会抛到接口层。 */
const NICKNAME_RACE = Symbol('NICKNAME_RACE');
const NICKNAME_CLASH_MESSAGE = '这个昵称小馆里有多位成员在用，分不清是谁，换一个吧';

/** 在给定连接上按码找厨房，只读；无效 / 过期 → null（与 invite-preview 同口径）。 */
async function findKitchenByValidCode(db: Pick<PrismaClient, 'kitchen'>, code: string) {
  const kitchen = await db.kitchen.findUnique({ where: { inviteCode: code }, select: { id: true, name: true, inviteCode: true, inviteExpiresAt: true } });
  return kitchen && inviteIsValid(kitchen) ? kitchen : null;
}

/**
 * 凭邀请码登录 Web 管理后台（v7）：任意 v6 新建家庭，不限于默认厨房、不需要家庭口令。
 * 邀请码无效 / 过期 → 400（与 invite-preview 同口径，不泄露厨房信息）；
 * 认人规则与 webLogin 一致但只在目标厨房内；成员资格写入与 joinByInvite 同一道门。
 * 新建 User 与 KitchenMember 在同一个事务里落：邀请码在认人之后失效、撞唯一键等任何一步抛错，User 一并不留（无孤儿用户）。
 */
export async function webLoginByInvite(prisma: PrismaClient, rawCode: string, rawNickname: string, role: Role) {
  const nickname = normalizeNickname(rawNickname);
  if (!nickname) throw AppError.validation('昵称需为 1~24 个字');
  const code = rawCode.trim();
  // 先只读校验邀请码：无效直接 400，此时连认人都不做，自然不会建用户
  if (!(await findKitchenByValidCode(prisma, code))) throw AppError.validation(WEB_INVITE_INVALID_MESSAGE);
  // 同一昵称并发首登会在事务里撞 openid 唯一 → 整轮重来（重来时对方已提交，按确定性 openid 找回同一个用户）
  for (let attempt = 0; ; attempt++) {
    try {
      return await webLoginByInviteOnce(prisma, code, nickname, role);
    } catch (e) {
      if (e !== NICKNAME_RACE) throw e;
      // 连撞 4 次仍没落到同一个用户：按「分不清是谁」处理，绝不 500
      if (attempt >= 3) throw AppError.conflict(ERROR_CODES.NICKNAME_TAKEN, '这个昵称小馆里有多位成员在用，分不清是谁，换一个吧');
    }
  }
}

async function webLoginByInviteOnce(prisma: PrismaClient, code: string, nickname: string, role: Role) {
  // 只读预认人，拿到 userId 好加进程内锁（锁必须包住整个事务）；真正认人在事务里重做一遍
  const peeked = await prisma.kitchen.findUnique({ where: { inviteCode: code }, select: { id: true } });
  const knownUserId = peeked ? await peekNicknameUserId(prisma, peeked.id, nickname) : null;
  const run = async () => {
    const { kitchen, user, currentRole } = await prisma.$transaction(async (tx) => {
      // 事务内再次校验：预认人之后邀请码被重置 / 过期 → 400，此事务什么都没写
      const kitchen = await findKitchenByValidCode(tx, code);
      if (!kitchen) throw AppError.validation(WEB_INVITE_INVALID_MESSAGE);
      // 「昵称认人」：只在目标厨房的成员里找。恰一位 → 复用；多于一位 → 409 NICKNAME_TAKEN；0 位 → 建/取确定性 openid 用户
      const existing = await tx.kitchenMember.findMany({ where: { kitchenId: kitchen.id, user: { nickname } }, orderBy: { joinedAt: 'asc' }, select: { userId: true } });
      if (existing.length > 1) throw AppError.conflict(ERROR_CODES.NICKNAME_TAKEN, NICKNAME_CLASH_MESSAGE);
      let user;
      try {
        user = existing.length === 1 ? await tx.user.findUniqueOrThrow({ where: { id: existing[0]!.userId } }) : await createWebUserInTx(tx, kitchen.id, nickname);
      } catch (e) {
        if (isUniqueViolation(e)) throw NICKNAME_RACE;
        throw e;
      }
      await lockUserRow(tx, user.id);
      return { kitchen, user, ...(await upsertMembership(tx, kitchen.id, user.id, role)) };
    });
    return loginResult(prisma, kitchen, user.id, role, currentRole);
  };
  // 已有用户 → 与 joinByInvite 同一道门（按 userId 串行）；全新用户尚无 id 可锁，靠 openid 唯一键 + 上面的事务兜底
  return knownUserId ? withUserMembershipLock(knownUserId, run) : run();
}

async function peekNicknameUserId(prisma: PrismaClient, kitchenId: string, nickname: string) {
  const existing = await prisma.kitchenMember.findMany({ where: { kitchenId, user: { nickname } }, select: { userId: true } });
  return existing.length === 1 ? existing[0]!.userId : null;
}

/** 更新当前用户昵称（跨厨房共享：昵称挂在 User 上）；本厨房内已有其他成员用这个昵称 → 409 NICKNAME_TAKEN。 */
export async function updateProfile(prisma: PrismaClient, auth: { userId: string; kitchenId: string }, rawNickname: string) {
  const nickname = normalizeNickname(rawNickname);
  if (!nickname) throw AppError.validation('昵称需为 1~24 个字');
  const taken = await prisma.kitchenMember.findFirst({ where: { kitchenId: auth.kitchenId, userId: { not: auth.userId }, user: { nickname } }, select: { userId: true } });
  if (taken) throw AppError.conflict(ERROR_CODES.NICKNAME_TAKEN, '这个昵称小馆里已有人用啦，换一个吧');
  const user = await prisma.user.update({ where: { id: auth.userId }, data: { nickname } });
  return { user: publicUser(user) };
}
