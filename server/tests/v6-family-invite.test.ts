/** v6-01：多家庭一键创建 + 限时邀请码加入。真 SQLite + app.inject()，不联网。 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupHarness, data, expectError, PASSCODE, type Harness } from './helpers';
import { INVITE_TTL_MS, MAX_KITCHENS_PER_USER } from '../src/modules/auth/invite';
import { loadCatalog } from '../src/lib/catalog';

let h: Harness;
beforeAll(async () => {
  h = await setupHarness();
});
afterAll(async () => {
  await h.cleanup();
});

type Wx = { joined: boolean; token?: string; preToken?: string; user: { id: string }; kitchenId?: string; currentRole?: string; kitchen?: { id: string; name: string } };
async function wx(code: string): Promise<Wx> {
  const r = await h.call('POST', '/api/v1/auth/wx-login', undefined, { code });
  expect(r.statusCode, r.body).toBe(200);
  return r.json().data;
}
async function pre(code: string): Promise<string> {
  const w = await wx(code);
  expect(w.joined, JSON.stringify(w)).toBe(false);
  return w.preToken!;
}
type JoinedLike = { token: string; user: { id: string; nickname: string | null; avatarUrl: string | null }; kitchenId: string; currentRole: string; kitchen: { id: string; name: string }; alreadyMember?: boolean };
async function createKitchen(token: string, payload: Record<string, unknown> = {}) {
  const r = await h.call('POST', '/api/v1/auth/create-kitchen', token, payload);
  if (r.statusCode !== 200) return { r, d: undefined };
  const raw = r.json().data as JoinedLike;
  return { r, d: { ...raw, userId: raw.user.id } };
}
async function joinByInvite(token: string | undefined, payload: Record<string, unknown>) {
  const r = await h.call('POST', '/api/v1/auth/join-by-invite', token, payload);
  if (r.statusCode !== 200) return { r, d: undefined };
  const raw = r.json().data as JoinedLike;
  return { r, d: { ...raw, userId: raw.user.id } };
}
async function getInvite(token: string) {
  const r = await h.call('GET', '/api/v1/kitchen/invite', token);
  expect(r.statusCode, r.body).toBe(200);
  return { res: r, d: r.json().data as { kitchenId: string; kitchenName: string; memberCount: number; inviteCode: string; expiresAt: string } };
}
async function preview(code: string) {
  const r = await h.call('GET', `/api/v1/auth/invite-preview?code=${encodeURIComponent(code)}`);
  expect(r.statusCode, r.body).toBe(200);
  return { res: r, d: r.json().data as Record<string, unknown> };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** 口令入驻默认厨房；已是成员（wx-login 直接给 token）就原样返回，便于同一用户跨用例复用。 */
async function defaultMember(code: string, role: 'CHEF' | 'DINER') {
  const w = await wx(code);
  if (w.joined) return { token: w.token!, userId: w.user.id, kitchenId: w.kitchenId!, currentRole: w.currentRole! };
  const r = await h.call('POST', '/api/v1/auth/join', w.preToken!, { passcode: PASSCODE, role });
  expect(r.statusCode, r.body).toBe(200);
  const d = r.json().data as JoinedLike;
  return { token: d.token, userId: d.user.id, kitchenId: d.kitchenId, currentRole: d.currentRole };
}

describe('场景 1：新用户冷启动一键创建家庭', () => {
  it('preToken 建出独立厨房并预装 6 道示例菜，不碰默认厨房；再次 wxLogin 直接进新厨房', async () => {
    const preToken = await pre('v6-new-user');
    const defaultBefore = await h.prisma.kitchen.findFirst({ where: { isDefault: true } });
    expect(defaultBefore).toBeNull(); // 新用户冷启动不该被迫先建默认厨房

    const { r, d } = await createKitchen(preToken, { name: '  我和她的深夜小馆  ' });
    expect(r.statusCode, r.body).toBe(200);
    expect(d!.kitchen.name).toBe('我和她的深夜小馆');
    expect(d!.kitchenId).toBe(d!.kitchen.id);
    expect(d!.currentRole).toBe('CHEF');
    expect(d!.token.split('.')).toHaveLength(3);
    expect(Object.keys(r.json().data).sort()).toEqual(['currentRole', 'kitchen', 'kitchenId', 'token', 'user']);

    const kitchen = await h.prisma.kitchen.findUniqueOrThrow({ where: { id: d!.kitchenId } });
    expect(kitchen).toMatchObject({ isDefault: false, name: '我和她的深夜小馆' });
    expect(kitchen.inviteCode).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(kitchen.inviteExpiresAt!.getTime()).toBeGreaterThan(Date.now() + INVITE_TTL_MS - 60_000);
    expect(kitchen.inviteExpiresAt!.getTime()).toBeLessThanOrEqual(Date.now() + INVITE_TTL_MS);
    const seed = loadCatalog();
    expect(await h.prisma.dish.count({ where: { kitchenId: d!.kitchenId } })).toBe(seed.dishes.length);
    expect(await h.prisma.category.count({ where: { kitchenId: d!.kitchenId } })).toBe(seed.categories.length);
    expect(await h.prisma.recipeStep.count({ where: { dish: { kitchenId: d!.kitchenId } } })).toBeGreaterThan(0);
    const member = await h.prisma.kitchenMember.findUniqueOrThrow({ where: { kitchenId_userId: { kitchenId: d!.kitchenId, userId: d!.userId } } });
    expect(member).toMatchObject({ currentRole: 'CHEF', coinBalance: 0, allowedPaymentTypes: JSON.stringify(['COIN', 'HUG', 'KISS', 'SLEEP']) });
    expect(member.lastActiveAt).toBeInstanceOf(Date);

    // 默认厨房仍不存在（没被顺带创建），全库只有这一间
    expect(await h.prisma.kitchen.count()).toBe(1);
    // 新厨房里的 token 能过登录墙，且读的是新厨房
    const me = await h.call('GET', '/api/v1/auth/me', d!.token);
    expect(me.json().data).toMatchObject({ user: { id: d!.userId }, kitchen: { id: d!.kitchenId, name: '我和她的深夜小馆' }, currentRole: 'CHEF' });

    const again = await wx('v6-new-user');
    expect(again.joined).toBe(true);
    expect(again.kitchenId).toBe(d!.kitchenId);
    expect(again.token).toBeTruthy();
  });

  it('校验：默认名「私家小馆」、DINER 角色、空/超长名、多余字段、无身份 → 400/401', async () => {
    const a = await createKitchen(await pre('v6-default-name'));
    expect(a.d!.kitchen.name).toBe('私家小馆');
    expect(a.d!.currentRole).toBe('CHEF');
    const b = await createKitchen(await pre('v6-diner-role'), { role: 'DINER' });
    expect(b.d!.currentRole).toBe('DINER');

    for (const payload of [{ name: '' }, { name: '   ' }, { name: '家'.repeat(21) }, { role: 'ADMIN' }, { extra: 1 }, { name: '家'.repeat(20), ok: 1 }]) {
      const { r } = await createKitchen(await pre('v6-bad'), payload);
      expect(r.statusCode, JSON.stringify(payload)).toBe(400);
      expect(r.json().error.code).toBe('VALIDATION_ERROR');
    }
    expect(await h.prisma.kitchenMember.count({ where: { user: { openid: (await h.prisma.user.findUniqueOrThrow({ where: { id: (await wx('v6-bad')).user.id } })).openid } } })).toBeLessThan(MAX_KITCHENS_PER_USER);
    const boundary = await createKitchen(await pre('v6-bad'), { name: '家'.repeat(20) });
    expect(boundary.d!.kitchen.name).toBe('家'.repeat(20));

    const anon = await h.call('POST', '/api/v1/auth/create-kitchen', undefined, {});
    expectError(anon, 401, 'UNAUTHORIZED');
    // 开发态 mock：不带 Authorization 用 code 识别身份
    const byCode = await h.call('POST', '/api/v1/auth/create-kitchen', undefined, { code: 'v6-by-code' });
    expect(byCode.statusCode, byCode.body).toBe(200);
    expect((await wx('v6-by-code')).kitchenId).toBe(byCode.json().data.kitchenId);
  });
});

describe('场景 2：GET /kitchen/invite', () => {
  it('大厨和食客都能取；返回 memberCount 与 7 天有效期；重复调用同一未过期码；no-store', async () => {
    const chef = await defaultMember('v6-invite-chef', 'CHEF');
    const diner = await defaultMember('v6-invite-diner', 'DINER');
    const c1 = await getInvite(chef.token);
    expect(c1.res.headers['cache-control']).toBe('no-store');
    expect(Object.keys(c1.d).sort()).toEqual(['expiresAt', 'inviteCode', 'kitchenId', 'kitchenName', 'memberCount']);
    expect(c1.d).toMatchObject({ kitchenId: chef.kitchenId, kitchenName: expect.any(String), memberCount: 2 });
    expect(c1.d.inviteCode).toMatch(/^[A-Za-z0-9_-]{16}$/);
    const ttl = new Date(c1.d.expiresAt).getTime() - Date.now();
    expect(ttl).toBeGreaterThan(INVITE_TTL_MS - 60_000);
    expect(ttl).toBeLessThanOrEqual(INVITE_TTL_MS);

    const d1 = await getInvite(diner.token);
    expect(d1.d.inviteCode).toBe(c1.d.inviteCode);
    const c2 = await getInvite(chef.token);
    expect(c2.d.inviteCode).toBe(c1.d.inviteCode);
    expect(c2.d.expiresAt).toBe(c1.d.expiresAt);
    expect(c2.d.memberCount).toBe(2);
  });

  it('过期后懒生成新码（旧码作废）；没码的老厨房同样懒生成', async () => {
    const chef = await defaultMember('v6-invite-chef', 'CHEF');
    const c1 = await getInvite(chef.token);
    await h.prisma.kitchen.update({ where: { id: chef.kitchenId }, data: { inviteExpiresAt: new Date(Date.now() - 1000) } });
    expect((await preview(c1.d.inviteCode)).d).toEqual({ valid: false, reason: 'EXPIRED_OR_INVALID' });
    const c2 = await getInvite(chef.token);
    expect(c2.d.inviteCode).not.toBe(c1.d.inviteCode);
    expect(new Date(c2.d.expiresAt).getTime()).toBeGreaterThan(Date.now() + INVITE_TTL_MS - 60_000);
    expect((await preview(c2.d.inviteCode)).d.valid).toBe(true);

    await h.prisma.kitchen.update({ where: { id: chef.kitchenId }, data: { inviteCode: null, inviteExpiresAt: null } });
    const c3 = await getInvite(chef.token);
    expect(c3.d.inviteCode).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect((await preview(c1.d.inviteCode)).d.valid).toBe(false);
  });

  it('未登录 → 401', async () => {
    expectError(await h.call('GET', '/api/v1/kitchen/invite'), 401, 'UNAUTHORIZED');
    expectError(await h.call('POST', '/api/v1/kitchen/invite/rotate', undefined, {}), 401, 'UNAUTHORIZED');
  });
});

describe('场景 3：GET /auth/invite-preview', () => {
  it('有效码只回 valid/kitchenId/kitchenName/expiresAt；无效码、过期码、乱输统一 EXPIRED_OR_INVALID；no-store', async () => {
    const chef = await defaultMember('v6-invite-chef', 'CHEF');
    const c = await getInvite(chef.token);
    const p = await preview(`  ${c.d.inviteCode}  `);
    expect(p.res.headers['cache-control']).toBe('no-store');
    expect(p.d).toEqual({ valid: true, kitchenId: chef.kitchenId, kitchenName: c.d.kitchenName, expiresAt: c.d.expiresAt });
    expect(p.res.body).not.toMatch(/member|coin|nickname|openid|userId|token/i);

    for (const bad of ['nope-nope-nope', '', '   ', 'Z'.repeat(16), "' OR 1=1 --", '中文字符码']) {
      const q = await preview(bad);
      expect(q.d, JSON.stringify(bad)).toEqual({ valid: false, reason: 'EXPIRED_OR_INVALID' });
      expect(q.res.body).not.toMatch(/kitchenName|kitchenId|member/i);
    }
    expectError(await h.call('GET', `/api/v1/auth/invite-preview?code=${'x'.repeat(65)}`), 400, 'VALIDATION_ERROR');
    expectError(await h.call('GET', '/api/v1/auth/invite-preview'), 400, 'VALIDATION_ERROR');

    await h.prisma.kitchen.update({ where: { id: chef.kitchenId }, data: { inviteExpiresAt: new Date(Date.now() - 1) } });
    expect((await preview(c.d.inviteCode)).d).toEqual({ valid: false, reason: 'EXPIRED_OR_INVALID' });
  });
});

describe('场景 4：全新用户 join-by-invite', () => {
  it('加入受邀厨房、alreadyMember:false、与默认厨房数据严格隔离；校验与鉴权', async () => {
    const chef = await defaultMember('v6-invite-chef', 'CHEF');
    const { d: invite } = await getInvite(chef.token);

    const preToken = await pre('v6-fresh-diner');
    const countBefore = (await getInvite(chef.token)).d.memberCount;
    const { r, d } = await joinByInvite(preToken, { inviteCode: ` ${invite.inviteCode} ` });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(d!.alreadyMember).toBe(false);
    expect(d!.currentRole).toBe('DINER');
    expect(d!.kitchenId).toBe(chef.kitchenId);
    expect(d!.kitchen).toEqual({ id: chef.kitchenId, name: invite.kitchenName });
    const member = await h.prisma.kitchenMember.findUniqueOrThrow({ where: { kitchenId_userId: { kitchenId: chef.kitchenId, userId: d!.userId } } });
    expect(member).toMatchObject({ currentRole: 'DINER', coinBalance: 0, allowedPaymentTypes: JSON.stringify(['COIN', 'HUG', 'KISS', 'SLEEP']) });
    expect((await getInvite(chef.token)).d.memberCount).toBe(countBefore + 1);
    const me = await h.call('GET', '/api/v1/auth/me', d!.token);
    expect(me.json().data).toMatchObject({ user: { id: d!.userId }, kitchen: { id: chef.kitchenId } });

    // 隔离：该用户只属于这一间厨房；默认厨房里没有他
    const memberships = await h.prisma.kitchenMember.findMany({ where: { userId: d!.userId } });
    expect(memberships.map((m) => m.kitchenId)).toEqual([chef.kitchenId]);

    for (const payload of [{ inviteCode: '' }, { inviteCode: 'x'.repeat(65) }, { role: 'ADMIN' }, { inviteCode: 'abc', extra: 1 }, {}]) {
      const bad = await h.call('POST', '/api/v1/auth/join-by-invite', preToken, payload);
      expect(bad.statusCode, JSON.stringify(payload)).toBe(400);
      expect(bad.json().error.code).toBe('VALIDATION_ERROR');
    }
    const unknown = await h.call('POST', '/api/v1/auth/join-by-invite', preToken, { inviteCode: 'no-such-code-00' });
    expectError(unknown, 400, 'VALIDATION_ERROR');
    expect(unknown.json().error.message).toBe('邀请链接已失效或已重置，请让家人重新发一个');
    expectError(await h.call('POST', '/api/v1/auth/join-by-invite', undefined, { inviteCode: invite.inviteCode }), 401, 'UNAUTHORIZED');
  });
});

describe('场景 5：跨家庭切换后冷启动进最新活跃家庭', () => {
  it('建过试用厨房的人接受伴侣邀请 → 立刻拿到伴侣厨房 token，之后 wxLogin 自动落入伴侣厨房', async () => {
    // 伴侣自己也走一键建家庭（非默认厨房）——这样两间都是非默认，排序只能靠 lastActiveAt 分先后
    const partner = (await createKitchen(await pre('v6-partner'), { name: '伴侣的小馆' })).d!;
    expect((await h.prisma.kitchen.findUniqueOrThrow({ where: { id: partner.kitchenId } })).isDefault).toBe(false);
    const { d: invite } = await getInvite(partner.token);

    const mine = await createKitchen(await pre('v6-switcher'), { name: '我的试用厨房' });
    expect(mine.d!.kitchenId).not.toBe(partner.kitchenId);
    expect((await wx('v6-switcher')).kitchenId).toBe(mine.d!.kitchenId); // 还没接受邀请时，冷启动进自己的试用厨房
    await sleep(20); // 让两次 lastActiveAt 明确分出先后

    const { r, d } = await joinByInvite(mine.d!.token, { inviteCode: invite.inviteCode, role: 'DINER' });
    expect(r.statusCode, r.body).toBe(200);
    expect(d!.alreadyMember).toBe(false);
    expect(d!.kitchenId).toBe(partner.kitchenId);
    const me = await h.call('GET', '/api/v1/auth/me', d!.token);
    expect(me.json().data.kitchen.id).toBe(partner.kitchenId);

    // 旧 token（试用厨房）仍有效——两间都是他的家庭，但冷启动进伴侣厨房
    const oldMe = await h.call('GET', '/api/v1/auth/me', mine.d!.token);
    expect(oldMe.statusCode).toBe(200);
    expect(oldMe.json().data.kitchen.id).toBe(mine.d!.kitchenId);

    const cold = await wx('v6-switcher');
    expect(cold.joined).toBe(true);
    expect(cold.kitchenId).toBe(partner.kitchenId);
    expect(cold.kitchen!.id).toBe(partner.kitchenId);
    expect(cold.currentRole).toBe('DINER');
    const rows = await h.prisma.kitchenMember.findMany({ where: { userId: mine.d!.userId }, orderBy: { lastActiveAt: 'desc' } });
    expect(rows.map((m) => m.kitchenId)).toEqual([partner.kitchenId, mine.d!.kitchenId]);
    expect(rows[0]!.lastActiveAt!.getTime()).toBeGreaterThan(rows[1]!.lastActiveAt!.getTime());
  });
});

describe('场景 6：同家庭重复 join-by-invite 幂等', () => {
  it('alreadyMember:true，保留 coinBalance 与 allowedPaymentTypes，只改身份与活跃时间', async () => {
    const chef = await defaultMember('v6-invite-chef', 'CHEF');
    const { d: invite } = await getInvite(chef.token);
    const first = await joinByInvite(await pre('v6-repeat'), { inviteCode: invite.inviteCode });
    const userId = first.d!.userId;
    const countBefore = await h.prisma.kitchenMember.count({ where: { kitchenId: chef.kitchenId } });
    await h.prisma.kitchenMember.update({ where: { kitchenId_userId: { kitchenId: chef.kitchenId, userId } }, data: { coinBalance: 42, allowedPaymentTypes: '["COIN"]' } });

    const again = await joinByInvite(first.d!.token, { inviteCode: invite.inviteCode, role: 'CHEF' });
    expect(again.d!.alreadyMember).toBe(true);
    expect(again.d!.currentRole).toBe('CHEF');
    expect(again.d!.kitchenId).toBe(chef.kitchenId);
    const member = await h.prisma.kitchenMember.findUniqueOrThrow({ where: { kitchenId_userId: { kitchenId: chef.kitchenId, userId } } });
    expect(member).toMatchObject({ coinBalance: 42, allowedPaymentTypes: '["COIN"]', currentRole: 'CHEF' });
    expect(await h.prisma.kitchenMember.count({ where: { kitchenId: chef.kitchenId } })).toBe(countBefore);
    // 已是成员：用他在另一间家庭的 token 来，同样幂等回来
    const other = await createKitchen((await wx('v6-repeat')).token!, { role: 'CHEF' });
    expect(other.d!.kitchenId).not.toBe(chef.kitchenId);
    const back = await joinByInvite(other.d!.token, { inviteCode: invite.inviteCode });
    expect(back.d!.alreadyMember).toBe(true);
    expect(back.d!.kitchenId).toBe(chef.kitchenId);
  });
});

describe('场景 7：POST /kitchen/invite/rotate', () => {
  it('重置后旧码预览 invalid、加入 400；新码可用；大厨食客都能转', async () => {
    const chef = await defaultMember('v6-invite-chef', 'CHEF');
    const diner = await defaultMember('v6-invite-diner', 'DINER');
    const old = await getInvite(chef.token);
    const preToken = await pre('v6-rotate-joiner');
    const okOld = await joinByInvite(preToken, { inviteCode: old.d.inviteCode });
    expect(okOld.d!.alreadyMember).toBe(false);

    const rot = await h.call('POST', '/api/v1/kitchen/invite/rotate', diner.token, {});
    expect(rot.statusCode, rot.body).toBe(200);
    expect(rot.headers['cache-control']).toBe('no-store');
    const fresh = rot.json().data as typeof old.d;
    expect(Object.keys(fresh).sort()).toEqual(['expiresAt', 'inviteCode', 'kitchenId', 'kitchenName', 'memberCount']);
    expect(fresh.inviteCode).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(fresh.inviteCode).not.toBe(old.d.inviteCode);
    expect(new Date(fresh.expiresAt).getTime()).toBeGreaterThan(Date.now() + INVITE_TTL_MS - 60_000);
    expect(fresh.kitchenId).toBe(chef.kitchenId);
    expect((await getInvite(chef.token)).d.inviteCode).toBe(fresh.inviteCode);

    expect((await preview(old.d.inviteCode)).d).toEqual({ valid: false, reason: 'EXPIRED_OR_INVALID' });
    const stale = await h.call('POST', '/api/v1/auth/join-by-invite', await pre('v6-rotate-stranger'), { inviteCode: old.d.inviteCode });
    expectError(stale, 400, 'VALIDATION_ERROR');

    const joinedNew = await joinByInvite(await pre('v6-rotate-stranger'), { inviteCode: fresh.inviteCode });
    expect(joinedNew.d!.alreadyMember).toBe(false);
    expect(joinedNew.d!.kitchenId).toBe(chef.kitchenId);

    const rot2 = await h.call('POST', '/api/v1/kitchen/invite/rotate', chef.token, {});
    expect(rot2.statusCode).toBe(200);
    expect(rot2.json().data.inviteCode).not.toBe(fresh.inviteCode);
    expect((await preview(fresh.inviteCode)).d.valid).toBe(false);
  });
});

describe('场景 8：最多 3 个家庭', () => {
  it('满 3 后第 4 次 create-kitchen / join-by-invite 均报 400；已是成员的幂等加入不受影响', async () => {
    const u = await wx('v6-cap');
    expect(u.joined).toBe(false);
    let token = u.preToken!;
    for (let i = 1; i <= MAX_KITCHENS_PER_USER; i++) {
      const c = await createKitchen(token, { name: `第${i}间` });
      expect(c.r.statusCode, c.r.body).toBe(200);
      token = c.d!.token;
    }
    expect(await h.prisma.kitchenMember.count({ where: { userId: u.user.id } })).toBe(3);
    const fourth = await createKitchen(token, { name: '第四间' });
    expectError(fourth.r, 400, 'VALIDATION_ERROR');
    expect(fourth.r.json().error.message).toBe('最多只能创建或加入 3 个家庭');
    const kitchensBefore = await h.prisma.kitchen.count();

    // 别人的邀请码也进不去
    const other = await defaultMember('v6-cap-other', 'CHEF');
    const { d: invite } = await getInvite(other.token);
    const denied = await h.call('POST', '/api/v1/auth/join-by-invite', token, { inviteCode: invite.inviteCode });
    expectError(denied, 400, 'VALIDATION_ERROR');
    expect(denied.json().error.message).toBe('最多只能创建或加入 3 个家庭');
    expect(await h.prisma.kitchenMember.count({ where: { userId: u.user.id } })).toBe(3);
    expect(await h.prisma.kitchenMember.count({ where: { kitchenId: other.kitchenId, userId: u.user.id } })).toBe(0);
    expect(await h.prisma.kitchen.count()).toBe(kitchensBefore);
    // 第 4 间没建出来
    expect(await h.prisma.kitchen.count({ where: { name: '第四间' } })).toBe(0);
    // 自己已有的厨房幂等加入仍放行
    const again = await joinByInvite(token, { inviteCode: (await getInvite(token)).d.inviteCode });
    expect(again.d!.alreadyMember).toBe(true);
  });
});

  it('满 3 后原 POST /auth/join 口令入驻默认厨房同样报 400、成员数不变；已是默认厨房成员仍可凭口令切角色', async () => {
    // 已是默认厨房成员 + 2 间自建 = 满 3：口令重进默认厨房只切角色，不被上限拦
    const member = await defaultMember('v6-cap-join-member', 'DINER');
    for (const name of ['一', '二']) {
      const c = await createKitchen(member.token, { name: `口令成员的第${name}间` });
      expect(c.r.statusCode, c.r.body).toBe(200);
      member.token = c.d!.token;
    }
    expect(await h.prisma.kitchenMember.count({ where: { userId: member.userId } })).toBe(3);
    const rejoin = await h.call('POST', '/api/v1/auth/join', member.token, { passcode: PASSCODE, role: 'CHEF' });
    expect(rejoin.statusCode, rejoin.body).toBe(200);
    expect(rejoin.json().data.currentRole).toBe('CHEF');
    expect(rejoin.json().data.kitchenId).toBe(member.kitchenId);
    expect(await h.prisma.kitchenMember.count({ where: { userId: member.userId } })).toBe(3);

    // 3 间全是自建（没进过默认厨房）：口令进不去
    const u = await wx('v6-cap-join');
    expect(u.joined).toBe(false);
    let token = u.preToken!;
    for (let i = 1; i <= MAX_KITCHENS_PER_USER; i++) {
      const c = await createKitchen(token, { name: `口令拒绝的第${i}间` });
      expect(c.r.statusCode, c.r.body).toBe(200);
      token = c.d!.token;
    }
    const denied = await h.call('POST', '/api/v1/auth/join', token, { passcode: PASSCODE, role: 'CHEF' });
    expectError(denied, 400, 'VALIDATION_ERROR');
    expect(denied.json().error.message).toBe('最多只能创建或加入 3 个家庭');
    expect(await h.prisma.kitchenMember.count({ where: { userId: u.user.id } })).toBe(3);
    const defaultKitchen = await h.prisma.kitchen.findFirstOrThrow({ where: { isDefault: true } });
    expect(await h.prisma.kitchenMember.count({ where: { kitchenId: defaultKitchen.id, userId: u.user.id } })).toBe(0);
    // 对照：没满的人照常能凭口令进默认厨房
    const fresh = await createKitchen(await pre('v6-cap-join-fresh'), { name: '口令放行' });
    const ok = await h.call('POST', '/api/v1/auth/join', fresh.d!.token, { passcode: PASSCODE, role: 'CHEF' });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().data.kitchenId).toBe(defaultKitchen.id);
  });

describe('场景 9：兼容性与隐私底线', () => {
  it('原 POST /auth/join 口令入驻照常，并刷新 lastActiveAt 让冷启动回到默认厨房', async () => {
    const u = await wx('v6-compat');
    const created = await createKitchen(u.preToken!, { name: '先试用' });
    await sleep(20);
    const joined = await h.call('POST', '/api/v1/auth/join', created.d!.token, { passcode: PASSCODE, role: 'CHEF' });
    expect(joined.statusCode, joined.body).toBe(200);
    const d = joined.json().data as JoinedLike;
    expect(d.kitchen).toMatchObject({ name: expect.any(String) });
    expect(d.currentRole).toBe('CHEF');
    const defaultKitchen = await h.prisma.kitchen.findFirstOrThrow({ where: { isDefault: true } });
    expect(d.kitchenId).toBe(defaultKitchen.id);
    const member = await h.prisma.kitchenMember.findUniqueOrThrow({ where: { kitchenId_userId: { kitchenId: d.kitchenId, userId: u.user.id } } });
    expect(member.lastActiveAt).toBeInstanceOf(Date);
    const cold = await wx('v6-compat');
    expect(cold.kitchenId).toBe(d.kitchenId);
    expectError(await h.call('POST', '/api/v1/auth/join', created.d!.token, { passcode: 'wrong', role: 'CHEF' }), 403, 'FORBIDDEN_PASSCODE');
  });

  it('POST /auth/web-login 照常，与小程序同昵称互通', async () => {
    const r = await h.call('POST', '/api/v1/auth/web-login', undefined, { passcode: PASSCODE, nickname: 'H5食客', role: 'DINER' });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().data.user.nickname).toBe('H5食客');
    expect((await wx('v6-compat')).kitchenId).toBe(r.json().data.kitchenId); // 默认厨房同一间
    expectError(await h.call('POST', '/api/v1/auth/web-login', undefined, { passcode: 'nope', nickname: 'H5食客' }), 403, 'FORBIDDEN_PASSCODE');
  });

  it('响应与日志里不出现 JWT 以外的敏感字段：invite-preview / join-by-invite 不泄露 openid', async () => {
    const chef = await defaultMember('v6-invite-chef', 'CHEF');
    const { d: invite } = await getInvite(chef.token);
    const p = await preview(invite.inviteCode);
    expect(p.res.body).not.toMatch(/openid|mock_/);
    const j = await joinByInvite(await pre('v6-privacy'), { inviteCode: invite.inviteCode });
    expect(JSON.stringify(j.d!.user)).not.toMatch(/openid|mock_/);
    expect(Object.keys(j.r.json().data).sort()).toEqual(['alreadyMember', 'currentRole', 'kitchen', 'kitchenId', 'token', 'user']);
  });
});

describe('场景 10（回归）：带数据的存量库升级 0003 迁移', () => {
  it('0003 只有两条纯增量 ALTER TABLE（零 CREATE/DROP/RENAME）；存量 KitchenMember 有行时 migrate deploy 成功且零丢数', async () => {

    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { PrismaClient } = await import('@prisma/client');
    const { migrateDeploy } = await import('../src/lib/prisma');
    const migrationsDir = path.resolve(__dirname, '../prisma/migrations');
    const read = (d: string) => fs.readFileSync(path.join(migrationsDir, d, 'migration.sql'), 'utf8');
    const sql = read('0003_v6_family_invite').replace(/--[^\n]*/g, '');
    expect(sql.match(/\b(CREATE|DROP|RENAME)\b/i)).toBeNull();
    expect(sql.match(/ALTER TABLE/g)).toHaveLength(2);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-v104-upgrade-'));
    const url = `file:${path.join(tmp, 'old.db')}`;
    try {
      // 老库：只 applied 0001 + 0002，且 KitchenMember 里已有成员行
      const old = new PrismaClient({ datasourceUrl: url });
      await old.$executeRawUnsafe(`CREATE TABLE "_prisma_migrations" ("id" TEXT NOT NULL PRIMARY KEY, "checksum" TEXT NOT NULL, "finished_at" DATETIME, "migration_name" TEXT NOT NULL, "logs" TEXT, "rolled_back_at" DATETIME, "started_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "applied_steps_count" INTEGER NOT NULL DEFAULT 0)`);
      for (const d of ['0001_init', '0002_v5_fridge_tidy_dining']) {
        for (const s of read(d).split(';')) if (s.trim()) await old.$executeRawUnsafe(s);
        await old.$executeRawUnsafe(`INSERT INTO _prisma_migrations (id,checksum,finished_at,migration_name,applied_steps_count) VALUES ('${d}','x',CURRENT_TIMESTAMP,'${d}',1)`);
      }
      // 老库只能用裸 SQL 写：当前生成的客户端已带新列，模型 API 会报列不存在
      await old.$executeRawUnsafe(`INSERT INTO Kitchen (id,name,isDefault) VALUES ('k_old','老厨房',1)`);
      await old.$executeRawUnsafe(`INSERT INTO User (id,openid) VALUES ('u_old','openid-old'),('u2','openid-2')`);
      await old.$executeRawUnsafe(`INSERT INTO KitchenMember (id,kitchenId,userId,currentRole,coinBalance,allowedPaymentTypes,joinedAt) VALUES ('m_old','k_old','u_old','CHEF',77,'["COIN","HUG"]','2026-01-01 00:00:00')`);
      await old.$disconnect();

      migrateDeploy(url); // 真跑 prisma migrate deploy：若 0003 用 DEFAULT CURRENT_TIMESTAMP 的 ADD COLUMN 会在这里 P3018

      const fresh = new PrismaClient({ datasourceUrl: url });
      const member = await fresh.kitchenMember.findUniqueOrThrow({ where: { id: 'm_old' } });
      expect(member).toMatchObject({ currentRole: 'CHEF', coinBalance: 77, allowedPaymentTypes: '["COIN","HUG"]', kitchenId: 'k_old', userId: 'u_old' });
      expect(member.lastActiveAt).toBeNull(); // 老成员：可空列为 NULL，不伪造活跃时间
      expect(await fresh.kitchenMember.count()).toBe(1);
      expect(await fresh.kitchen.findUniqueOrThrow({ where: { id: 'k_old' } })).toMatchObject({ inviteExpiresAt: null, inviteCode: null });
      const cols = (await fresh.$queryRawUnsafe(`PRAGMA table_info("KitchenMember")`)) as Array<{ name: string; notnull: bigint | number; dflt_value: string | null }>;
      const lastActiveCol = cols.find((c) => c.name === 'lastActiveAt')!;
      expect(Number(lastActiveCol.notnull)).toBe(0);
      expect(lastActiveCol.dflt_value).toBeNull();
      expect(((await fresh.$queryRawUnsafe(`PRAGMA index_list("KitchenMember")`)) as Array<{ name: string }>).map((i) => i.name).sort()).toEqual([
        'KitchenMember_kitchenId_currentRole_idx',
        'KitchenMember_kitchenId_userId_key',
        'sqlite_autoindex_KitchenMember_1',
      ]);
      // 迁移后排序：NULL 的老成员排在有活跃时间的记录之后，再按 joinedAt 兜底
      const nm = await fresh.kitchenMember.create({ data: { kitchenId: 'k_old', userId: 'u2', allowedPaymentTypes: '[]', lastActiveAt: new Date('2026-06-01T00:00:00Z') } });
      const rows = await fresh.kitchenMember.findMany({ where: { kitchenId: 'k_old' }, orderBy: [{ lastActiveAt: 'desc' }, { joinedAt: 'desc' }] });
      expect(rows.map((m) => m.id)).toEqual([nm.id, 'm_old']);
      expect(await fresh.kitchenMember.count()).toBe(2);
      await fresh.$disconnect();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('场景 11（并发）：3 家庭上限原子门禁与同码幂等', () => {
  it('并发 6 次 create-kitchen：恰 3 次 200、3 次 400，无孤儿厨房', async () => {
    const preToken = await pre('v6-race-create');
    const kitchensBefore = await h.prisma.kitchen.count();
    const rs = await Promise.all(Array.from({ length: 6 }, (_, i) => h.call('POST', '/api/v1/auth/create-kitchen', preToken, { name: `并发第${i}间` })));
    expect(rs.map((r) => r.statusCode).sort()).toEqual([200, 200, 200, 400, 400, 400]);
    for (const r of rs.filter((x) => x.statusCode !== 200)) {
      expect(r.json().error.code).toBe('VALIDATION_ERROR');
      expect(r.json().error.message).toBe('最多只能创建或加入 3 个家庭');
    }
    const userId = (await wx('v6-race-create')).user.id;
    expect(await h.prisma.kitchenMember.count({ where: { userId } })).toBe(3);
    // 每间新建厨房都恰有 1 位成员（创建者），没有落了厨房却没落成员的孤儿
    const created = await h.prisma.kitchen.findMany({ where: { name: { startsWith: '并发第' } }, include: { _count: { select: { members: true } } } });
    expect(created).toHaveLength(3);
    expect(created.every((k) => k._count.members === 1)).toBe(true);
    expect(await h.prisma.kitchen.count()).toBe(kitchensBefore + 3);
    expect(await h.prisma.dish.count({ where: { kitchen: { name: { startsWith: '并发第' } } } })).toBe(loadCatalog().dishes.length * 3);
  });

  it('并发 4 次 join-by-invite（4 个不同厨房）：最多成功 3 个，超限 400', async () => {
    const preToken = await pre('v6-race-join');
    const codes: string[] = [];
    for (let i = 0; i < 4; i++) {
      // 每位东家各自一键建一间独立厨房（defaultMember 会落进同一间默认厨房、共用同一个码）
      const owner = (await createKitchen(await pre(`v6-race-owner-${i}`), { name: `被邀第${i}间` })).d!;
      codes.push((await getInvite(owner.token)).d.inviteCode);
    }
    const rs = await Promise.all(codes.map((inviteCode) => h.call('POST', '/api/v1/auth/join-by-invite', preToken, { inviteCode })));
    expect(rs.map((r) => r.statusCode).sort()).toEqual([200, 200, 200, 400]);
    const denied = rs.find((r) => r.statusCode !== 200)!;
    expect(denied.json().error.message).toBe('最多只能创建或加入 3 个家庭');
    const userId = (await wx('v6-race-join')).user.id;
    expect(await h.prisma.kitchenMember.count({ where: { userId } })).toBe(3);
    for (const inviteCode of codes) {
      const k = await h.prisma.kitchen.findUniqueOrThrow({ where: { inviteCode } });
      expect(await h.prisma.kitchenMember.count({ where: { kitchenId: k.id, userId } })).toBeLessThanOrEqual(1);
    }
  });

  it('并发 4 次 join-by-invite（同一个有效邀请码）：4 次全 200（0 次 500），仅落 1 条成员记录', async () => {
    const owner = await defaultMember('v6-race-same-code', 'CHEF');
    const { d: invite } = await getInvite(owner.token);
    const preToken = await pre('v6-race-same-user');
    const membersBefore = await h.prisma.kitchenMember.count({ where: { kitchenId: owner.kitchenId } });
    const rs = await Promise.all(Array.from({ length: 4 }, () => h.call('POST', '/api/v1/auth/join-by-invite', preToken, { inviteCode: invite.inviteCode })));
    expect(rs.map((r) => r.statusCode)).toEqual([200, 200, 200, 200]);
    expect(rs.filter((r) => r.json().data.alreadyMember === false)).toHaveLength(1);
    expect(rs.filter((r) => r.json().data.alreadyMember === true)).toHaveLength(3);
    const userId = (await wx('v6-race-same-user')).user.id;
    expect(await h.prisma.kitchenMember.count({ where: { kitchenId: owner.kitchenId, userId } })).toBe(1);
    expect(await h.prisma.kitchenMember.count({ where: { kitchenId: owner.kitchenId } })).toBe(membersBefore + 1);
  });
});
