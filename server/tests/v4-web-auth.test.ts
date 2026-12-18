/** v4-01：H5 免审登录（昵称认人、与小程序互通）、昵称更新、/kitchen/ 静态托管。真 SQLite + app.inject()。 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { setupHarness, expectError, PASSCODE, type Harness } from './helpers';
import { buildApp } from '../src/app';

let h: Harness;
const auth = (token: string) => (token ? { authorization: `Bearer ${token}` } : {});

type WebLogin = { token: string; userId: string; kitchenId: string; currentRole: string; kitchen: { id: string; name: string }; user: { id: string; nickname: string | null } };
async function webLogin(payload: Record<string, unknown>, passcode = PASSCODE) {
  const r = await h.call('POST', '/api/v1/auth/web-login', undefined, { passcode, ...payload });
  if (r.statusCode !== 200) return { r, d: undefined };
  const raw = r.json().data as WebLogin;
  return { r, d: { ...raw, userId: raw.user.id } };
}

beforeAll(async () => {
  h = await setupHarness();
});
afterAll(async () => {
  await h.cleanup();
});

describe('POST /api/v1/auth/web-login：校验与口令', () => {
  it('错口令 → 403 FORBIDDEN_PASSCODE，响应里绝不含 token，且不建用户', async () => {
    const before = await h.prisma.user.count();
    const { r } = await webLogin({ nickname: '错口令的人', role: 'DINER' }, 'wrong-passcode');
    expectError(r, 403, 'FORBIDDEN_PASSCODE');
    expect(r.body).not.toMatch(/token/i);
    expect(await h.prisma.user.count()).toBe(before);
  });

  it('空昵称 / 纯空格昵称 / 超长昵称 / 非法身份 / 多余字段 / 空口令 → 400 VALIDATION_ERROR', async () => {
    const cases: Array<Record<string, unknown>> = [
      { passcode: PASSCODE, nickname: '', role: 'DINER' },
      { passcode: PASSCODE, nickname: '   ', role: 'DINER' },
      { passcode: PASSCODE, nickname: '一'.repeat(25), role: 'DINER' },
      { passcode: PASSCODE, nickname: 'ok', role: 'ADMIN' },
      { passcode: PASSCODE, nickname: 'ok', role: 'DINER', extra: 1 },
      { passcode: '', nickname: 'ok', role: 'DINER' },
    ];
    for (const body of cases) {
      const r = await h.call('POST', '/api/v1/auth/web-login', undefined, body);
      expect(r.statusCode, JSON.stringify(body)).toBe(400);
      expect(r.json().error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('正确口令 + 昵称 → 200，返回可用 JWT，昵称 trim 后落库，默认身份 DINER', async () => {
    const { r, d } = await webLogin({ nickname: '  食客小圆  ' });
    expect(r.statusCode, r.body).toBe(200);
    expect(d!.user.nickname).toBe('食客小圆');
    expect(d!.currentRole).toBe('DINER');
    expect(d!.kitchen.id).toBe(d!.kitchenId);
    const me = await h.call('GET', '/api/v1/auth/me', d!.token);
    expect(me.statusCode).toBe(200);
    expect(me.json().data).toMatchObject({ user: { id: d!.userId, nickname: '食客小圆' }, currentRole: 'DINER' });
    expect(await h.prisma.user.findUnique({ where: { id: d!.userId } })).toMatchObject({ nickname: '食客小圆', openid: expect.stringMatching(/^web:[0-9a-f]{24}$/) });
    // 24 字（含 emoji 按码点计）刚好合法
    const edge = await webLogin({ nickname: '饭'.repeat(23) + '🍜' });
    expect(edge.r.statusCode).toBe(200);
  });
});

describe('同昵称跨设备 / 小程序互通', () => {
  it('同昵称再次登录（换身份）拿到同一 userId；金币、订单、账单完整共享；防自销账 403 照常生效', async () => {
    const first = (await webLogin({ nickname: '小饭', role: 'DINER' })).d!;
    const chef = (await webLogin({ nickname: '阿明', role: 'CHEF' })).d!;
    expect(chef.userId).not.toBe(first.userId);

    // 小饭领币 + 下单；阿明接单成为收账大厨
    expect((await h.call('POST', '/api/v1/coins/daily-claim', first.token, {})).statusCode, 'claim').toBe(200);
    const dishId = (await h.prisma.dish.findFirstOrThrow({ where: { kitchenId: first.kitchenId } })).id;
    const order = await h.call('POST', '/api/v1/orders', first.token, { items: [{ dishId, quantity: 1, tasteTags: ['少盐'] }], note: '互通' });
    expect(order.statusCode, order.body).toBe(201);
    const orderId = order.json().data.order.id;
    expect((await h.call('PATCH', `/api/v1/orders/${orderId}/status`, chef.token, { status: 'PREPARING' })).statusCode).toBe(200);

    // 小饭换一台设备重新登录（这次选大厨视角）：还是同一个人、同一份数据
    const again = (await webLogin({ nickname: ' 小饭 ', role: 'CHEF' })).d!;
    expect(again.userId).toBe(first.userId);
    expect(again.token).not.toBe(first.token);
    expect(await h.prisma.kitchenMember.count({ where: { kitchenId: first.kitchenId, userId: first.userId } })).toBe(1);
    const me = await h.call('GET', '/api/v1/auth/me', again.token);
    expect(me.json().data).toMatchObject({ user: { id: first.userId }, currentRole: 'CHEF', coinBalance: 1 });
    const orders = await h.call('GET', '/api/v1/orders', again.token);
    expect(orders.json().data.items.map((o: { id: string }) => o.id)).toContain(orderId);
    const bills = await h.call('GET', '/api/v1/bills?view=payable', again.token);
    expect(bills.json().data.items.map((b: { orderId: string | null }) => b.orderId)).toContain(orderId);

    // 小饭切到大厨视角也不能给自己销账
    const billId = bills.json().data.items.find((b: { orderId: string | null }) => b.orderId === orderId).id;
    const self = await h.call('PATCH', `/api/v1/bills/${billId}/status`, again.token, { status: 'COMPLETED' });
    expectError(self, 403, 'FORBIDDEN_SELF_BILL_VERIFY');
    // 收账大厨阿明可以
    expect((await h.call('PATCH', `/api/v1/bills/${billId}/status`, chef.token, { status: 'COMPLETED' })).statusCode).toBe(200);
  });

  it('两个不同昵称（大厨 / 食客）各自独立：互不串订单、互不串账单、互不串金币', async () => {
    const chef = (await webLogin({ nickname: '独立大厨', role: 'CHEF' })).d!;
    const diner = (await webLogin({ nickname: '独立食客', role: 'DINER' })).d!;
    expect(new Set([chef.userId, diner.userId]).size).toBe(2);
    expect((await h.call('POST', '/api/v1/coins/daily-claim', diner.token, {})).statusCode).toBe(200);
    expect((await h.call('GET', '/api/v1/auth/me', chef.token)).json().data.coinBalance).toBe(0);
    const dishId = (await h.prisma.dish.findFirstOrThrow({ where: { kitchenId: diner.kitchenId } })).id;
    const o = await h.call('POST', '/api/v1/orders', diner.token, { items: [{ dishId, quantity: 1 }] });
    expect(o.statusCode).toBe(201);
    // 食客的应付里是自己的单；大厨的应付里没有
    const dinerBills = (await h.call('GET', '/api/v1/bills?view=payable', diner.token)).json().data.items as Array<{ orderId: string | null }>;
    const chefBills = (await h.call('GET', '/api/v1/bills?view=payable', chef.token)).json().data.items as Array<{ orderId: string | null }>;
    expect(dinerBills.some((b) => b.orderId === o.json().data.order.id)).toBe(true);
    expect(chefBills.some((b) => b.orderId === o.json().data.order.id)).toBe(false);
  });

  it('小程序先入驻并 PATCH /auth/profile 设好昵称 → H5 用同昵称登录拿到同一个 userId，且不会多建用户', async () => {
    const wx = await h.joined('wx-user-v4', 'DINER');
    expect((await h.prisma.user.findUniqueOrThrow({ where: { id: wx.userId } })).nickname).toBeNull();
    const set = await h.call('PATCH', '/api/v1/auth/profile', wx.token, { nickname: '微信老王' });
    expect(set.statusCode, set.body).toBe(200);
    expect(set.json().data.user).toMatchObject({ id: wx.userId, nickname: '微信老王' });
    const usersBefore = await h.prisma.user.count();
    const web = (await webLogin({ nickname: '微信老王', role: 'CHEF' })).d!;
    expect(web.userId).toBe(wx.userId);
    expect(await h.prisma.user.count()).toBe(usersBefore);
    // 昵称改回 null 的小程序用户不会被 H5 同名顶替以外的逻辑误伤：正常
    expect((await h.call('GET', '/api/v1/auth/me', web.token)).json().data.user.nickname).toBe('微信老王');
  });
});

describe('昵称不串账（v4-01 返工）', () => {
  it('「爸爸」改名「老爸」后，另一人用「爸爸」登录拿到的是新 userId；「老爸」的昵称、金币原封不动', async () => {
    const dad = (await webLogin({ nickname: '爸爸', role: 'DINER' })).d!;
    expect((await h.call('POST', '/api/v1/coins/daily-claim', dad.token, {})).statusCode).toBe(200);
    expect((await h.call('PATCH', '/api/v1/auth/profile', dad.token, { nickname: '老爸' })).statusCode).toBe(200);
    const usersBefore = await h.prisma.user.count();

    const first = await webLogin({ nickname: '爸爸', role: 'DINER' });
    expect(first.r.statusCode, first.r.body).toBe(200);
    const newDad = first.d!;
    expect(newDad.userId).not.toBe(dad.userId);
    expect(await h.prisma.user.count()).toBe(usersBefore + 1);
    expect(await h.prisma.user.findUniqueOrThrow({ where: { id: dad.userId } })).toMatchObject({ nickname: '老爸' });
    // 「老爸」还是那一个人：金币 1、成员记录只有一条；新「爸爸」是白号
    expect((await h.call('GET', '/api/v1/auth/me', dad.token)).json().data).toMatchObject({ user: { id: dad.userId, nickname: '老爸' }, coinBalance: 1 });
    expect((await h.call('GET', '/api/v1/auth/me', newDad.token)).json().data).toMatchObject({ user: { id: newDad.userId, nickname: '爸爸' }, coinBalance: 0 });
    // 再登录「爸爸」认的是新「爸爸」（稳定，不会每次多建一个人）
    const again = (await webLogin({ nickname: '爸爸', role: 'DINER' })).d!;
    expect(again.userId).toBe(newDad.userId);
    expect(await h.prisma.user.count()).toBe(usersBefore + 1);
  });

  it('同厨房里改名撞上已有成员的昵称 → 409 NICKNAME_TAKEN，昵称不变；改成自己现在的昵称放行', async () => {
    const a = (await webLogin({ nickname: '撞名甲', role: 'DINER' })).d!;
    const b = (await webLogin({ nickname: '撞名乙', role: 'DINER' })).d!;
    const r = await h.call('PATCH', '/api/v1/auth/profile', b.token, { nickname: ' 撞名甲 ' });
    expectError(r, 409, 'NICKNAME_TAKEN');
    expect(r.json().error.message).toBe('这个昵称小馆里已有人用啦，换一个吧');
    expect((await h.call('GET', '/api/v1/auth/me', b.token)).json().data.user.nickname).toBe('撞名乙');
    expect((await h.call('GET', '/api/v1/auth/me', a.token)).json().data.user.nickname).toBe('撞名甲');
    expect((await h.call('PATCH', '/api/v1/auth/profile', b.token, { nickname: '撞名乙' })).statusCode).toBe(200);
  });

  it('跨厨房隔离：第二个厨房已有昵称「小凡」的成员，默认厨房用「小凡」web-login 绝不串到它的 userId', async () => {
    const other = await h.prisma.kitchen.create({ data: { name: '别人家' } });
    const otherUser = await h.prisma.user.create({ data: { openid: 'other-kitchen-xiaofan', nickname: '小凡' } });
    await h.prisma.kitchenMember.create({ data: { kitchenId: other.id, userId: otherUser.id, currentRole: 'CHEF', coinBalance: 99, allowedPaymentTypes: '["COIN"]' } });

    const mine = (await webLogin({ nickname: '小凡', role: 'DINER' })).d!;
    expect(mine.userId).not.toBe(otherUser.id);
    expect(mine.kitchenId).not.toBe(other.id);
    expect(await h.prisma.kitchenMember.findUnique({ where: { kitchenId_userId: { kitchenId: other.id, userId: otherUser.id } } })).toMatchObject({ coinBalance: 99, currentRole: 'CHEF' });
    expect(await h.prisma.kitchenMember.count({ where: { userId: otherUser.id } })).toBe(1);
    expect(await h.prisma.kitchenMember.count({ where: { kitchenId: other.id } })).toBe(1);
  });
});

describe('PATCH /api/v1/auth/profile', () => {
  it('未登录 401；非法昵称 / 多余字段 400；合法更新生效（trim）且 /auth/me 立刻看到', async () => {
    expectError(await h.call('PATCH', '/api/v1/auth/profile', undefined, { nickname: '新名字' }), 401, 'UNAUTHORIZED');
    const u = (await webLogin({ nickname: '要改名', role: 'DINER' })).d!;
    for (const body of [{ nickname: '' }, { nickname: 'x'.repeat(25) }, { nickname: 'ok', role: 'CHEF' }]) {
      const r = await h.call('PATCH', '/api/v1/auth/profile', u.token, body);
      expect(r.statusCode, JSON.stringify(body)).toBe(400);
      expect(r.json().error.code).toBe('VALIDATION_ERROR');
    }
    expect((await h.call('GET', '/api/v1/auth/me', u.token)).json().data.user.nickname).toBe('要改名');
    const r = await h.call('PATCH', '/api/v1/auth/profile', u.token, { nickname: '  改好啦  ' });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().data).toEqual({ user: { id: u.userId, nickname: '改好啦', avatarUrl: null } });
    expect((await h.call('GET', '/api/v1/auth/me', u.token)).json().data.user.nickname).toBe('改好啦');
  });
});

describe('H5 构建产物静态托管 /kitchen/', () => {
  let webApp: Awaited<ReturnType<typeof buildApp>> | undefined;
  let noneApp: Awaited<ReturnType<typeof buildApp>> | undefined;
  let dist = "";

  beforeAll(async () => {
    dist = path.join(h.tmp, 'web-dist');
    fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>私家小馆</title><div id="root"></div>');
    fs.writeFileSync(path.join(dist, 'assets', 'app.js'), 'console.log("app")');
    fs.writeFileSync(path.join(dist, 'manifest.webmanifest'), JSON.stringify({ name: '私家小馆' }));
    webApp = await buildApp({ prisma: h.prisma, webDist: dist });
    noneApp = await buildApp({ prisma: h.prisma, webDist: path.join(h.tmp, 'no-such-dist') });
  });
  afterAll(async () => {
    await webApp?.close();
    await noneApp?.close();
  });

  it('GET /kitchen → 301 /kitchen/；/kitchen/ 200 HTML；manifest 与 assets 可达', async () => {
    const redir = await webApp!.inject({ method: 'GET', url: '/kitchen' });
    expect(redir.statusCode).toBe(301);
    expect(redir.headers.location).toBe('/kitchen/');
    const home = await webApp!.inject({ method: 'GET', url: '/kitchen/' });
    expect(home.statusCode).toBe(200);
    expect(home.headers['content-type']).toMatch(/text\/html/);
    expect(home.body).toContain('私家小馆');
    const js = await webApp!.inject({ method: 'GET', url: '/kitchen/assets/app.js' });
    expect(js.statusCode).toBe(200);
    expect(js.headers['content-type']).toMatch(/javascript/);
    const mani = await webApp!.inject({ method: 'GET', url: '/kitchen/manifest.webmanifest' });
    expect(mani.statusCode).toBe(200);
    expect(mani.json().name).toBe('私家小馆');
  });

  it('SPA fallback：无后缀的深链回落 index.html（200 HTML）；/assets/ 缺失与带后缀缺失保持 404；不开目录列表', async () => {
    const deep = await webApp!.inject({ method: 'GET', url: '/kitchen/orders/abc123?x=1' });
    expect(deep.statusCode, deep.body).toBe(200);
    expect(deep.headers['content-type']).toMatch(/text\/html/);
    expect(deep.body).toContain('私家小馆');
    expect((await webApp!.inject({ method: 'GET', url: '/kitchen/blindbox' })).statusCode).toBe(200);
    for (const url of ['/kitchen/assets/nope.js', '/kitchen/missing.png', '/kitchen/manifest.json']) {
      const r = await webApp!.inject({ method: 'GET', url });
      expect(r.statusCode, url).toBe(404);
      expect(r.headers['content-type']).toMatch(/json/);
    }
    const list = await webApp!.inject({ method: 'GET', url: '/kitchen/assets/' });
    expect(list.statusCode).toBe(404);
  });

  it('webDist/index.html 不存在时静默跳过：/kitchen/ 404，API 不受影响', async () => {
    expect((await noneApp!.inject({ method: 'GET', url: '/kitchen/' })).statusCode).toBe(404);
    expect((await noneApp!.inject({ method: 'GET', url: '/kitchen' })).statusCode).toBe(404);
    expect((await noneApp!.inject({ method: 'GET', url: '/api/v1/health' })).statusCode).toBe(200);
  });

  it('仓库 web/dist 存在时默认路径自动挂载（不存在则跳过）', async () => {
    const defaultDist = path.resolve(__dirname, '../../web/dist');
    const app = await buildApp({ prisma: h.prisma });
    try {
      const r = await app.inject({ method: 'GET', url: '/kitchen/' });
      if (fs.existsSync(path.join(defaultDist, 'index.html'))) {
        expect(r.statusCode, r.body).toBe(200);
        expect(r.body).toMatch(/<div id="root"><\/div>/);
      } else {
        expect(r.statusCode).toBe(404);
      }
    } finally {
      await app.close();
    }
  });
});
