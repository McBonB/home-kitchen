/**
 * v3-01：✨ 想吃许愿池 + 🎁 金币奖励商店 + 可选微信订阅消息通道。真 SQLite + app.inject()，不联网（微信接口用假 fetch）。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { InjectOptions } from 'fastify';
import { setupHarness, fakeWebhook, data, expectError, type Harness, type Joined } from './helpers';
import { signToken } from '../src/lib/jwt';
import type { WxFetchLike } from '../src/modules/notify/wechat-subscribe-channel';

let h: Harness;
let fw: ReturnType<typeof fakeWebhook>;
let chef: Joined;
let diner: Joined;
let diner2: Joined;
let chefB: Joined;
let dinerB: Joined;
let K: string;
let KB: string;
const WISH = '/api/v1/wishes';
const REWARDS = '/api/v1/rewards';
const post = (url: string, token: string, payload?: InjectOptions['payload']) => h.call('POST', url, token, payload);

/** 假微信接口：token 与 subscribe/send 可编程；记录每次请求。 */
function fakeWx(init: { token?: string; sendErrcode?: number; sendDelayMs?: number; tokenDelayMs?: number } = {}) {
  const state = { sendErrcode: init.sendErrcode ?? 0, sendDelayMs: init.sendDelayMs ?? 0, tokenDelayMs: init.tokenDelayMs ?? 0, tokenCalls: 0, sendCalls: [] as Array<{ url: string; body: Record<string, unknown> }>, tokenCallsUrl: [] as string[] };
  const fetch: WxFetchLike = async (url, reqInit) => {
    if (url.startsWith('https://api.weixin.qq.com/cgi-bin/token')) {
      state.tokenCalls++;
      state.tokenCallsUrl.push(url);
      if (state.tokenDelayMs) await new Promise((r) => setTimeout(r, state.tokenDelayMs));
      return { status: 200, ok: true, json: async () => ({ errcode: 0, access_token: init.token ?? 'TOKEN-A', expires_in: 7200 }) };
    }
    if (url.startsWith('https://api.weixin.qq.com/cgi-bin/message/subscribe/send')) {
      state.sendCalls.push({ url, body: JSON.parse(reqInit?.body ?? '{}') });
      if (state.sendDelayMs) await new Promise((r) => setTimeout(r, state.sendDelayMs));
      return { status: 200, ok: true, json: async () => (state.sendErrcode === 0 ? { errcode: 0, errmsg: 'ok' } : { errcode: state.sendErrcode, errmsg: 'user refused' }) };
    }
    throw new Error(`unexpected url ${url}`);
  };
  return { fetch, state };
}

async function memberCoins(kitchenId: string, userId: string, coinBalance: number) {
  await h.prisma.kitchenMember.update({ where: { kitchenId_userId: { kitchenId, userId } }, data: { coinBalance } });
}
const logs = (kitchenId: string, eventType: string, channel?: string) => h.prisma.notificationLog.findMany({ where: { kitchenId, eventType, ...(channel ? { channel } : {}) } });

beforeAll(async () => {
  fw = fakeWebhook();
  h = await setupHarness({ fetch: fw.fetch });
  chef = await h.joined('chef-v301', 'CHEF');
  diner = await h.joined('diner-v301', 'DINER');
  diner2 = await h.joined('diner2-v301', 'DINER');
  K = chef.kitchenId;
  const kb = await h.prisma.kitchen.create({ data: { name: '隔壁厨房 B', webhookUrls: '[]' } });
  KB = kb.id;
  const mkB = async (code: string, role: 'CHEF' | 'DINER') => {
    const u = await h.prisma.user.create({ data: { openid: `mock_${code}` } });
    await h.prisma.kitchenMember.create({ data: { kitchenId: KB, userId: u.id, currentRole: role, allowedPaymentTypes: '["COIN","HUG","KISS","SLEEP"]' } });
    return { token: signToken({ userId: u.id, kitchenId: KB, role, scope: 'member' }), userId: u.id, kitchenId: KB, currentRole: role, user: { id: u.id } } as Joined;
  };
  chefB = await mkB('v301_chef_b', 'CHEF');
  dinerB = await mkB('v301_diner_b', 'DINER');
  await h.prisma.kitchen.update({ where: { id: K }, data: { webhookUrls: '[]' } });
});
afterAll(async () => { await h.cleanup(); });

// ---------------------------------------------------------------- 许愿池
describe('1. ✨ 想吃许愿池', () => {
  it('食客提交许愿（默认悬赏 1 HUG）并异步写 WISH_CREATED 通知日志', async () => {
    const r = await post(WISH, diner.token, { dishName: '  酸菜鱼  ', note: '微辣' });
    expect(r.statusCode, r.body).toBe(201);
    const w = r.json().data.wish;
    expect(w).toMatchObject({ dishName: '酸菜鱼', bountyPaymentType: 'HUG', bountyAmount: 1, status: 'OPEN', note: '微辣', referenceImageUrl: null, dinerNickname: expect.any(String) });
    await h.notify.onIdle();
    expect(await logs(K, 'WISH_CREATED')).toHaveLength(1);
    const log = await logs(K, 'WISH_CREATED');
    expect(JSON.parse(log[0].payload).data.wishId).toBe(w.id);
  });

  it('入参校验：空菜名 / 外链参考图 / 悬赏 0 或 100 / 多余字段 → 400', async () => {
    expectError(await post(WISH, diner.token, { dishName: '   ' }), 400, 'VALIDATION_ERROR');
    expectError(await post(WISH, diner.token, { dishName: '可乐鸡翅', referenceImageUrl: 'https://evil.example.com/x.png' }), 400, 'VALIDATION_ERROR');
    expectError(await post(WISH, diner.token, { dishName: '可乐鸡翅', bountyAmount: 0 }), 400, 'VALIDATION_ERROR');
    expectError(await post(WISH, diner.token, { dishName: '可乐鸡翅', bountyAmount: 100 }), 400, 'VALIDATION_ERROR');
    expectError(await post(WISH, diner.token, { dishName: '可乐鸡翅', hacker: true }), 400, 'VALIDATION_ERROR');
    expectError(await post(WISH, diner.token, { dishName: 'x'.repeat(41) }), 400, 'VALIDATION_ERROR');
    expectError(await h.call('POST', WISH, undefined, { dishName: '没登录' }), 401, 'UNAUTHORIZED');
  });

  it('GET /wishes：按 createdAt DESC，带 dinerNickname / convertedDish / openCount，支持 ?status', async () => {
    const a = data(await post(WISH, diner.token, { dishName: '糖醋排骨', bountyPaymentType: 'KISS', bountyAmount: 2, referenceImageUrl: '/uploads/2026-12/a.webp' })).wish;
    await new Promise((r) => setTimeout(r, 5)); // createdAt 毫秒级递增，保证 DESC 顺序稳定
    const b = data(await post(WISH, diner2.token, { dishName: '麻婆豆腐' })).wish;
    const all = data(await h.call('GET', WISH, diner.token));
    expect(all.items.map((x: { id: string }) => x.id)).toEqual([b.id, a.id, all.items[2].id]);
    expect(all.openCount).toBe(3);
    expect(all.items[1]).toMatchObject({ id: a.id, bountyPaymentType: 'KISS', bountyAmount: 2, referenceImageUrl: '/uploads/2026-12/a.webp', convertedDish: null });
    expect(typeof all.items[1].dinerNickname).toBe('string');
    const open = data(await h.call('GET', `${WISH}?status=DECLINED`, diner.token));
    expect(open.items).toEqual([]);
    expect(open.openCount).toBe(3);
    expectError(await h.call('GET', `${WISH}?status=WHATEVER`, diner.token), 400, 'VALIDATION_ERROR');
    expect(await data(await h.call('GET', WISH, dinerB.token)).items).toEqual([]); // 隔壁厨房看不到
  });

  let acceptedId: string;
  it('大厨一键接招：事务内创建正式 Dish（默认取第一个分类、沿用悬赏支付与数量、封面带参考图）、回写 convertedDishId、出现在 GET /menu', async () => {
    const wish = data(await post(WISH, diner.token, { dishName: '酸菜鱼', referenceImageUrl: '/uploads/2026-12/yu.webp', bountyPaymentType: 'KISS', bountyAmount: 3 })).wish;
    const before = data(await h.call('GET', '/api/v1/menu', diner.token)).dishes.length;
    const r = await h.call('PATCH', `${WISH}/${wish.id}/resolve`, chef.token, { action: 'ACCEPTED', cookMinutes: 45 });
    expect(r.statusCode, r.body).toBe(200);
    const out = r.json().data.wish;
    expect(out.status).toBe('ACCEPTED');
    expect(out.convertedDish).toMatchObject({ name: '酸菜鱼', coverUrl: '/uploads/2026-12/yu.webp', isActive: true });
    acceptedId = wish.id;
    const dish = await h.prisma.dish.findUniqueOrThrow({ where: { id: out.convertedDishId } });
    expect(dish).toMatchObject({ kitchenId: K, cookMinutes: 45, defaultPaymentType: 'KISS', defaultPrice: 3, isActive: true });
    const row = await h.prisma.dishWish.findUniqueOrThrow({ where: { id: wish.id } });
    expect(row.convertedDishId).toBe(dish.id);
    const menu = data(await h.call('GET', '/api/v1/menu', diner.token));
    expect(menu.dishes.some((d: { id: string }) => d.id === dish.id)).toBe(true);
    expect(menu.dishes.length).toBe(before + 1);
    await h.notify.onIdle();
    const logsResolved = await logs(K, 'WISH_RESOLVED');
    expect(logsResolved).toHaveLength(1);
    expect(logsResolved[0].targetUserId).toBe(diner.userId);
  });

  it('重复处理同一许愿 → 400（该许愿已处理）；传 categoryId 可指定分类', async () => {
    const r = await h.call('PATCH', `${WISH}/${acceptedId}/resolve`, chef.token, { action: 'DECLINED' });
    expectError(r, 400, 'VALIDATION_ERROR');
    expect(r.json().error.message).toContain('已处理');
    const cat = await h.prisma.category.create({ data: { kitchenId: K, name: '许愿专供', slotType: 'OTHER' } });
    const wish = data(await post(WISH, diner.token, { dishName: '宜宾燃面', bountyPaymentType: 'COIN', bountyAmount: 5 })).wish;
    const out = data(await h.call('PATCH', `${WISH}/${wish.id}/resolve`, chef.token, { action: 'ACCEPTED', categoryId: cat.id, defaultPrice: 8, coverUrl: null })).wish;
    const dish = await h.prisma.dish.findUniqueOrThrow({ where: { id: out.convertedDishId } });
    expect(dish).toMatchObject({ categoryId: cat.id, defaultPaymentType: 'COIN', defaultPrice: 8, coverUrl: null, cookMinutes: 20 });
    // 指定别的厨房的分类 → 404，且回滚（许愿仍 OPEN）
    const w2 = data(await post(WISH, diner.token, { dishName: '别人家的分类' })).wish;
    const catB = await h.prisma.category.create({ data: { kitchenId: KB, name: 'B 的分类', slotType: 'OTHER' } });
    expectError(await h.call('PATCH', `${WISH}/${w2.id}/resolve`, chef.token, { action: 'ACCEPTED', categoryId: catB.id }), 404, 'NOT_FOUND');
    expect((await h.prisma.dishWish.findUniqueOrThrow({ where: { id: w2.id } })).status).toBe('OPEN');
    // 厨房没有任何分类且未指定 → 400
    const wB = await h.prisma.dishWish.create({ data: { kitchenId: KB, dinerId: dinerB.userId, dishName: '隔壁的愿望' } });
    await h.prisma.category.deleteMany({ where: { kitchenId: KB } });
    expectError(await h.call('PATCH', `${WISH}/${wB.id}/resolve`, chefB.token, { action: 'ACCEPTED' }), 400, 'VALIDATION_ERROR');
  });

  it('温柔退回：写 DECLINED + chefReply（空则默认文案）；绑定已有菜品 convertedDishId', async () => {
    const w1 = data(await post(WISH, diner.token, { dishName: '佛跳墙' })).wish;
    const out1 = data(await h.call('PATCH', `${WISH}/${w1.id}/resolve`, chef.token, { action: 'DECLINED', chefReply: '材料太难买，下个月吧' })).wish;
    expect(out1).toMatchObject({ status: 'DECLINED', chefReply: '材料太难买，下个月吧', convertedDishId: null });
    const w2 = data(await post(WISH, diner.token, { dishName: '满汉全席' })).wish;
    const out2 = data(await h.call('PATCH', `${WISH}/${w2.id}/resolve`, chef.token, { action: 'DECLINED', chefReply: '  ' })).wish;
    expect(out2).toMatchObject({ status: 'DECLINED', chefReply: '大厨记下啦，下次安排' });
    const existing = await h.prisma.dish.create({ data: { kitchenId: K, categoryId: (await h.prisma.category.findFirstOrThrow({ where: { kitchenId: K } })).id, name: '已有菜品' } });
    const w3 = data(await post(WISH, diner.token, { dishName: '已有菜品' })).wish;
    const dishesBefore = await h.prisma.dish.count({ where: { kitchenId: K } });
    const out3 = data(await h.call('PATCH', `${WISH}/${w3.id}/resolve`, chef.token, { action: 'ACCEPTED', convertedDishId: existing.id })).wish;
    expect(out3.convertedDishId).toBe(existing.id);
    const dishesAfter = await h.prisma.dish.count({ where: { kitchenId: K } });
    expect(dishesAfter).toBe(dishesBefore); // 绑定既有菜：不新建重复菜品
    const w4 = data(await post(WISH, diner.token, { dishName: '绑别的厨房的菜' })).wish;
    const dishB = await h.prisma.dish.create({ data: { kitchenId: KB, categoryId: (await h.prisma.category.create({ data: { kitchenId: KB, name: 'B 分类2', slotType: 'OTHER' } })).id, name: 'B 的菜' } });
    expectError(await h.call('PATCH', `${WISH}/${w4.id}/resolve`, chef.token, { action: 'ACCEPTED', convertedDishId: dishB.id }), 404, 'NOT_FOUND');
    expect((await h.prisma.dishWish.findUniqueOrThrow({ where: { id: w4.id } })).status).toBe('OPEN');
    const declined = data(await h.call('GET', `${WISH}?status=DECLINED`, diner.token));
    expect(declined.items.map((x: { id: string }) => x.id).sort()).toEqual([w1.id, w2.id].sort());
  });

  it('权限与租户：非大厨处理 403；跨厨房 id 404；strict 校验', async () => {
    expectError(await h.call('PATCH', `${WISH}/nope/resolve`, diner.token, { action: 'ACCEPTED' }), 403, 'FORBIDDEN_ROLE');
    expectError(await h.call('PATCH', `${WISH}/nope/resolve`, undefined, { action: 'ACCEPTED' }), 401, 'UNAUTHORIZED');
    const mine = data(await post(WISH, diner.token, { dishName: '跨厨房测试' })).wish;
    expectError(await h.call('PATCH', `${WISH}/${mine.id}/resolve`, chefB.token, { action: 'ACCEPTED' }), 404, 'NOT_FOUND');
    expectError(await h.call('PATCH', `${WISH}/${mine.id}/resolve`, chef.token, { action: 'MAYBE' }), 400, 'VALIDATION_ERROR');
    expectError(await h.call('PATCH', `${WISH}/${mine.id}/resolve`, chef.token, { action: 'ACCEPTED', extra: 1 }), 400, 'VALIDATION_ERROR');
    expectError(await h.call('PATCH', `${WISH}/${mine.id}/resolve`, chef.token, { action: 'ACCEPTED', cookMinutes: 601 }), 400, 'VALIDATION_ERROR');
  });
});

// ---------------------------------------------------------------- 奖励商店
describe('2. 🎁 金币奖励商店', () => {
  it('大厨创建 / 编辑 / 下架特权券；非大厨 403；列表按 isActive DESC, coinCost ASC', async () => {
    expectError(await post(REWARDS, diner.token, { title: 'x', coinCost: 1 }), 403, 'FORBIDDEN_ROLE');
    expectError(await post(REWARDS, chef.token, { title: '', coinCost: 1 }), 400, 'VALIDATION_ERROR');
    expectError(await post(REWARDS, chef.token, { title: 'x', coinCost: 1000 }), 400, 'VALIDATION_ERROR');
    expectError(await post(REWARDS, chef.token, { title: 'x', coinCost: 1, nope: 1 }), 400, 'VALIDATION_ERROR');
    const a = data(await post(REWARDS, chef.token, { title: '点歌一首', description: '吃饭时点歌', coinCost: 3 })).item;
    const b = data(await post(REWARDS, chef.token, { title: '免洗碗一次', coinCost: 1 })).item;
    const c = data(await post(REWARDS, chef.token, { title: '睡到自然醒', coinCost: 2, isActive: false })).item;
    const list = data(await h.call('GET', REWARDS, diner.token));
    expect(list.items.map((i: { id: string }) => i.id)).toEqual([b.id, a.id, c.id]);
    expect(list).toMatchObject({ coinBalance: 0, allowCoinDebt: true });
    const activeOnly = data(await h.call('GET', `${REWARDS}?activeOnly=true`, diner.token));
    expect(activeOnly.items.map((i: { id: string }) => i.id)).toEqual([b.id, a.id]);
    const upd = data(await h.call('PATCH', `${REWARDS}/${a.id}`, chef.token, { coinCost: 5, isActive: false })).item;
    expect(upd).toMatchObject({ coinCost: 5, isActive: false, title: '点歌一首' });
    expectError(await h.call('PATCH', `${REWARDS}/${a.id}`, chef.token, {}), 400, 'VALIDATION_ERROR');
    expectError(await h.call('PATCH', `${REWARDS}/${a.id}`, diner.token, { coinCost: 2 }), 403, 'FORBIDDEN_ROLE');
    expectError(await h.call('PATCH', `${REWARDS}/${a.id}`, chefB.token, { coinCost: 2 }), 404, 'NOT_FOUND');
    expectError(await post(`${REWARDS}/${a.id}/redeem`, diner.token), 400, 'VALIDATION_ERROR'); // 已下架不可兑换
    expectError(await post(`${REWARDS}/${a.id}/redeem`, dinerB.token), 404, 'NOT_FOUND'); // 跨厨房
    expectError(await post(`${REWARDS}/nope/redeem`, diner.token), 404, 'NOT_FOUND');
  });

  it('关闭赊账：余额不足 400 INSUFFICIENT_COINS；余额够则单事务扣币 + CoinTransaction(REWARD_REDEEM)', async () => {
    await h.prisma.kitchen.update({ where: { id: K }, data: { allowCoinDebt: false } });
    const item = data(await post(REWARDS, chef.token, { title: '周末大餐', coinCost: 2 })).item;
    await memberCoins(K, diner.userId, 1);
    expectError(await post(`${REWARDS}/${item.id}/redeem`, diner.token), 400, 'INSUFFICIENT_COINS');
    expect((await h.prisma.kitchenMember.findUniqueOrThrow({ where: { kitchenId_userId: { kitchenId: K, userId: diner.userId } } })).coinBalance).toBe(1);
    await memberCoins(K, diner.userId, 5);
    const r = await post(`${REWARDS}/${item.id}/redeem`, diner.token);
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json().data).toMatchObject({ coinBalance: 3, redemption: { status: 'PENDING', rewardItemId: item.id, dinerId: diner.userId } });
    const tx = await h.prisma.coinTransaction.findMany({ where: { kitchenId: K, userId: diner.userId, reason: 'REWARD_REDEEM' } });
    expect(tx).toHaveLength(1);
    expect(tx[0]).toMatchObject({ delta: -2, balanceAfter: 3, refId: r.json().data.redemption.id });
    await h.notify.onIdle();
    expect(await logs(K, 'REWARD_REDEEMED')).toHaveLength(1);
    // 卡包只记自己的
    const mine = data(await h.call('GET', `${REWARDS}/redemptions`, diner.token));
    expect(mine.items).toHaveLength(1);
    expect(mine.items[0]).toMatchObject({ rewardTitle: '周末大餐', coinCost: 2, status: 'PENDING', verifiedByNickname: null });
    expect(data(await h.call('GET', `${REWARDS}/redemptions`, diner2.token)).items).toEqual([]);
  });

  it('并发双兑防透支：余额 3、券价 2、未开赊账 → 只成功 1 次', async () => {
    await memberCoins(K, diner2.userId, 3);
    const item = data(await post(REWARDS, chef.token, { title: '限量券', coinCost: 2 })).item;
    const [r1, r2] = await Promise.all([post(`${REWARDS}/${item.id}/redeem`, diner2.token), post(`${REWARDS}/${item.id}/redeem`, diner2.token)]);
    const ok = [r1, r2].filter((x) => x.statusCode === 201);
    const bad = [r1, r2].filter((x) => x.statusCode !== 201);
    expect(ok, `${r1.body} ${r2.body}`).toHaveLength(1);
    expect(bad).toHaveLength(1);
    expectError(bad[0], 400, 'INSUFFICIENT_COINS');
    const m = await h.prisma.kitchenMember.findUniqueOrThrow({ where: { kitchenId_userId: { kitchenId: K, userId: diner2.userId } } });
    expect(m.coinBalance).toBe(1);
    expect(await h.prisma.rewardRedemption.count({ where: { kitchenId: K, rewardItemId: item.id } })).toBe(1);
  });

  it('允许赊账：余额不够也能兑，余额可为负', async () => {
    await h.prisma.kitchen.update({ where: { id: K }, data: { allowCoinDebt: true } });
    await memberCoins(K, diner2.userId, 0);
    const item = data(await post(REWARDS, chef.token, { title: '赊账券', coinCost: 4 })).item;
    const r = await post(`${REWARDS}/${item.id}/redeem`, diner2.token);
    expect(r.json().data.coinBalance).toBe(-4);
    expect(data(await h.call('GET', REWARDS, diner2.token)).allowCoinDebt).toBe(true);
  });

  it('核销：大厨一键核销 USED；重复核销 409 REWARD_ALREADY_USED；非大厨 403；跨厨房 404；view=all 非大厨 403', async () => {
    // 大厨没兑过：默认 view=mine 只看自己 → 0 条；view=all 才看全部
    expect(data(await h.call('GET', `${REWARDS}/redemptions?status=PENDING`, chef.token)).items).toHaveLength(0);
    expectError(await h.call('GET', `${REWARDS}/redemptions?view=all`, diner.token), 403, 'FORBIDDEN_ROLE');
    const all = data(await h.call('GET', `${REWARDS}/redemptions?view=all&status=PENDING`, chef.token));
    expect(all.items).toHaveLength(3);
    expect(all.items[0]).toMatchObject({ dinerNickname: expect.any(String), rewardTitle: expect.any(String), coinCost: expect.any(Number), verifiedByNickname: null });
    const target = all.items.find((x: { rewardTitle: string }) => x.rewardTitle === '周末大餐');
    expectError(await h.call('PATCH', `${REWARDS}/redemptions/${target.id}/verify`, diner.token), 403, 'FORBIDDEN_ROLE');
    const v = await h.call('PATCH', `${REWARDS}/redemptions/${target.id}/verify`, chef.token);
    expect(v.statusCode, v.body).toBe(200);
    expect(v.json().data.redemption).toMatchObject({ status: 'USED', verifiedByChefId: chef.userId, verifiedByNickname: expect.any(String), usedAt: expect.any(String) });
    const again = await h.call('PATCH', `${REWARDS}/redemptions/${target.id}/verify`, chef.token);
    expectError(again, 409, 'REWARD_ALREADY_USED');
    expectError(await h.call('PATCH', `${REWARDS}/redemptions/nope/verify`, chef.token), 404, 'NOT_FOUND');
    // 跨厨房核销：拿一张还没核销的 PENDING 券给隔壁大厨打 → 404，且券仍是 PENDING、没被写 verifiedByChefId
    await memberCoins(K, diner.userId, 5);
    const pendingItem = data(await post(REWARDS, chef.token, { title: '待核销券', coinCost: 1 })).item;
    const pending = data(await post(`${REWARDS}/${pendingItem.id}/redeem`, diner.token)).redemption;
    expect(pending.status).toBe('PENDING');
    expectError(await h.call('PATCH', `${REWARDS}/redemptions/${pending.id}/verify`, chefB.token), 404, 'NOT_FOUND');
    const afterB = await h.prisma.rewardRedemption.findUniqueOrThrow({ where: { id: pending.id } });
    expect(afterB).toMatchObject({ status: 'PENDING', verifiedByChefId: null, usedAt: null });
    expect(data(await h.call('GET', `${REWARDS}/redemptions?view=all&status=PENDING`, chef.token)).items.map((x: { id: string }) => x.id)).toContain(pending.id);
    const used = data(await h.call('GET', `${REWARDS}/redemptions?view=all&status=USED`, chef.token));
    expect(used.items.map((x: { id: string }) => x.id)).toEqual([target.id]);
    const mine = data(await h.call('GET', `${REWARDS}/redemptions?status=USED`, diner.token));
    expect(mine.items.map((x: { id: string }) => x.id)).toEqual([target.id]);
    // 跨厨房隔离：隔壁厨房成员 / 大厨看本厨房的券、兑换记录、许愿，全是空
    expect(data(await h.call('GET', REWARDS, dinerB.token)).items).toEqual([]);
    expect(data(await h.call('GET', REWARDS, chefB.token)).items).toEqual([]);
    expect(data(await h.call('GET', `${REWARDS}?activeOnly=true`, dinerB.token)).items).toEqual([]);
    expectError(await h.call('GET', `${REWARDS}/redemptions?view=all`, dinerB.token), 403, 'FORBIDDEN_ROLE');
    expect(data(await h.call('GET', `${REWARDS}/redemptions?view=all`, chefB.token)).items).toEqual([]);
    expect(data(await h.call('GET', `${REWARDS}/redemptions`, dinerB.token)).items).toEqual([]);
    // 此刻本厨房至少有 1 条 OPEN 许愿、若干 PENDING 券与在售券：隔壁看到的全是空，才能杀死 kitchenId 变异
    expect(data(await h.call('GET', WISH, diner.token)).openCount).toBeGreaterThan(0);
    expect((await h.call('GET', REWARDS, diner.token)).json().data.items.length).toBeGreaterThan(0);
    const wishesK = (await h.prisma.dishWish.findMany({ where: { kitchenId: K }, select: { id: true } })).map((x) => x.id);
    const openB = await h.prisma.dishWish.count({ where: { kitchenId: KB, status: 'OPEN' } });
    for (const t of [dinerB.token, chefB.token]) {
      const wb = data(await h.call('GET', WISH, t));
      expect(wb.items.every((x: { id: string }) => !wishesK.includes(x.id))).toBe(true);
      expect(wb.openCount).toBe(openB);
    }
  });
});

// ---------------------------------------------------------------- 微信订阅消息
describe('3. 可选微信订阅消息通道', () => {
  let h2: Harness;
  afterAll(async () => { await h2?.cleanup(); });

  it('未配置：零 WECHAT_SUBSCRIBE 日志、零请求，Webhook 照常', async () => {
    h2 = await setupHarness({ fetch: fakeWebhook().fetch });
    const c = await h2.joined('wx-unconfigured-chef', 'CHEF');
    const d = await h2.joined('wx-unconfigured-diner', 'DINER');
    await h2.prisma.kitchen.update({ where: { id: c.kitchenId }, data: { webhookUrls: JSON.stringify(['https://hooks.example.com/x']) } });
    const w = data(await h2.call('POST', WISH, d.token, { dishName: '没配订阅消息' })).wish;
    expect(w.status).toBe('OPEN');
    await h2.notify.onIdle();
    expect(await h2.prisma.notificationLog.count({ where: { channel: 'WECHAT_SUBSCRIBE' } })).toBe(0);
    const web = await h2.prisma.notificationLog.findMany({ where: { eventType: 'WISH_CREATED', channel: 'WEBHOOK' } });
    expect(web).toHaveLength(1);
    expect(web[0].status).toBe('SENT');
  });

  it('配置齐全（凭证 + 模板）：获取并缓存 access_token，发送成功落库 SENT；Webhook 并联不受影响', async () => {
    const wx = fakeWx();
    h2 = await setupHarness({ fetch: fakeWebhook().fetch, notify: { wechatSubscribe: { appid: 'wxapp', appsecret: 'secret', templates: { wish: 'TPL-WISH' }, fetch: wx.fetch, allowMockOpenid: true, retryDelayMs: 0, sleep: async () => undefined } } });
    const c = await h2.joined('wx-configured-chef', 'CHEF');
    const d = await h2.joined('wx-configured-diner', 'DINER');
    await h2.prisma.kitchen.update({ where: { id: c.kitchenId }, data: { webhookUrls: JSON.stringify(['https://hooks.example.com/x']) } });
    const w1 = data(await h2.call('POST', WISH, d.token, { dishName: '酸菜鱼' })).wish;
    const w2 = data(await h2.call('POST', WISH, d.token, { dishName: '回锅肉' })).wish;
    await h2.notify.onIdle();
    expect(wx.state.tokenCalls, 'access_token 应缓存复用').toBe(1);
    expect(wx.state.tokenCallsUrl[0]).toContain('appid=wxapp');
    expect(wx.state.sendCalls).toHaveLength(2);
    expect(wx.state.sendCalls[0].url).toContain('access_token=TOKEN-A');
    expect(wx.state.sendCalls[0].body).toMatchObject({ touser: expect.stringMatching(/^mock_/), template_id: 'TPL-WISH' });
    const sub = await h2.prisma.notificationLog.findMany({ where: { channel: 'WECHAT_SUBSCRIBE' }, orderBy: { createdAt: 'asc' } });
    expect(sub).toHaveLength(2);
    expect(sub.every((l) => l.status === 'SENT')).toBe(true);
    // WISH_RESOLVED 投给食客本人（targetUserId）
    data(await h2.call('PATCH', `${WISH}/${w1.id}/resolve`, c.token, { action: 'DECLINED', chefReply: '下次' }));
    await h2.notify.onIdle();
    expect(wx.state.sendCalls).toHaveLength(3);
    expect(wx.state.sendCalls[2].body.touser as string).toBe((await h2.prisma.user.findUniqueOrThrow({ where: { id: d.userId } })).openid);
    data(await h2.call('PATCH', `${WISH}/${w2.id}/resolve`, c.token, { action: 'DECLINED' }));
    await h2.notify.onIdle();
    // 无模板的事件（CHEF_STRIKE_SWAP）不投递
    data(await h2.call('PATCH', '/api/v1/kitchen/chef-status', c.token, { chefStatus: 'STRIKE_SWAP' }));
    await h2.notify.onIdle();
    expect(wx.state.sendCalls).toHaveLength(4);
    // Webhook 始终照常
    expect(await h2.prisma.notificationLog.count({ where: { eventType: 'WISH_CREATED', channel: 'WEBHOOK', status: 'SENT' } })).toBe(2);
  });

  it('线上口径：mock_* 假 openid 不投递（未开 allowMockOpenid）；微信非 0 errcode → 重试 1 次后 FAILED，且不拖慢 / 阻断 Webhook', async () => {
    const SEND_DELAY = 120;
    const refused = fakeWx({ sendErrcode: 43101, sendDelayMs: SEND_DELAY });
    const hooks = fakeWebhook();
    const hookCalledAt: number[] = [];
    const timedHooks: typeof hooks.fetch = async (url, init) => {
      hookCalledAt.push(Date.now());
      return hooks.fetch(url, init);
    };
    const sendDoneAt: number[] = [];
    const timedWx: typeof refused.fetch = async (url, init) => {
      const res = await refused.fetch(url, init);
      if (url.includes('subscribe/send')) sendDoneAt.push(Date.now());
      return res;
    };
    h2 = await setupHarness({ fetch: timedHooks, notify: { wechatSubscribe: { appid: 'wxapp', appsecret: 'secret', templates: { wish: 'TPL-WISH', reward: 'TPL-REWARD' }, fetch: timedWx, allowMockOpenid: true, retryDelayMs: 0, sleep: async () => undefined } } });
    const c = await h2.joined('wx-failed-chef', 'CHEF');
    const d = await h2.joined('wx-failed-diner', 'DINER');
    await h2.prisma.kitchen.update({ where: { id: c.kitchenId }, data: { webhookUrls: JSON.stringify(['https://hooks.example.com/x']) } });
    // 换成真 openid 样子的用户：mock openid 在 allowMockOpenid=false 时被拒
    const strictWx = fakeWx();
    const h3 = await setupHarness({ fetch: hooks.fetch, notify: { wechatSubscribe: { appid: 'wxapp', appsecret: 'secret', templates: { wish: 'TPL-WISH' }, fetch: strictWx.fetch, retryDelayMs: 0, sleep: async () => undefined } } });
    const c3 = await h3.joined('wx-strict-chef', 'CHEF');
    const d3 = await h3.joined('wx-strict-diner', 'DINER');
    await h3.prisma.kitchen.update({ where: { id: c3.kitchenId }, data: { webhookUrls: '[]' } });
    data(await h3.call('POST', WISH, d3.token, { dishName: '假 openid 不投' }));
    await h3.notify.onIdle();
    expect(strictWx.state.sendCalls).toHaveLength(0);
    expect(await h3.prisma.notificationLog.count({ where: { channel: 'WECHAT_SUBSCRIBE' } })).toBe(0);
    await h3.cleanup();

    const t0 = Date.now();
    data(await h2.call('POST', WISH, d.token, { dishName: '用户拒收' }));
    await h2.notify.onIdle();
    expect(refused.state.sendCalls).toHaveLength(2); // 首次 + 最多重试 1 次
    const sub = await h2.prisma.notificationLog.findMany({ where: { channel: 'WECHAT_SUBSCRIBE' } });
    expect(sub).toHaveLength(1);
    expect(sub[0]).toMatchObject({ status: 'FAILED', retryCount: 1 });
    expect(sub[0].errorMessage).toContain('43101');
    const web = await h2.prisma.notificationLog.findMany({ where: { eventType: 'WISH_CREATED', channel: 'WEBHOOK' } });
    expect(web).toHaveLength(1);
    expect(web[0].status).toBe('SENT');
    // 真并联：Webhook 的请求与落库都发生在微信慢订阅（2 次 × 延迟）完成之前
    expect(sendDoneAt).toHaveLength(2);
    expect(sendDoneAt[1]).toBeGreaterThanOrEqual(t0 + 2 * SEND_DELAY);
    expect(hookCalledAt).toHaveLength(1);
    expect(hookCalledAt[0]).toBeLessThan(sendDoneAt[0]);
    expect(new Date(web[0].createdAt).getTime()).toBeLessThan(new Date(sub[0].createdAt).getTime());
  });
});
