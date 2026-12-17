/**
 * v1-04 模块 A/B：点菜加菜撤单 + 大厨一页三联动（已有/缺口精确拆分）+ Webhook 失败重试落库不阻塞 + 超长幂等键 400。
 * 独立临时 SQLite，不联网（Webhook 走注入的假 fetch，零重试延迟）。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Ingredient } from '@prisma/client';
import { data, expectError, fakeWebhook, setupHarness, type Harness, type Joined } from './helpers';
import { createWebhookChannel, isSafeWebhookUrl } from '../src/modules/notify/webhook-channel';

let h: Harness;
let fw: ReturnType<typeof fakeWebhook>;
let chef: Joined;
let diner: Joined;
let K: string;
const DAY = 86_400_000;

async function ingredient(name: string, extra: Partial<Ingredient> = {}) {
  return h.prisma.ingredient.create({ data: { kitchenId: K, name, unit: '个', storageZone: 'FRIDGE', trackingMode: 'BATCH', ...extra } });
}
async function batch(ingredientId: string, qty: number, expiresAt: Date) {
  return h.prisma.inventoryBatch.create({ data: { kitchenId: K, ingredientId, initialQty: qty, remainingQty: qty, expiresAt } });
}
let dishFull: string; // 全部食材够
let dishShort: string; // 部分缺口 + 刚过期 1 秒批次 + 调料 LOW
let ingEnough: Ingredient;
let ingPart: Ingredient;
let ingExpired1s: Ingredient;
let ingSoy: Ingredient; // STATUS 调料 LOW
let ingVinegar: Ingredient; // STATUS 调料 SUFFICIENT
let webhookId: string;

beforeAll(async () => {
  fw = fakeWebhook(0);
  h = await setupHarness({ fetch: fw.fetch });
  chef = await h.joined('tv-chef', 'CHEF');
  diner = await h.joined('tv-diner', 'DINER');
  K = chef.kitchenId;
  webhookId = (await h.call('PATCH', '/api/v1/kitchen/webhooks', chef.token, { webhookUrls: ['https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=x'] })).json().data.webhookUrls[0];

  ingEnough = await ingredient('测土豆');
  ingPart = await ingredient('测青椒');
  ingExpired1s = await ingredient('测草莓');
  ingSoy = await ingredient('测生抽', { storageZone: 'SEASONING', trackingMode: 'STATUS', stockStatus: 'LOW', iconKey: 'soy', imageUrl: '/uploads/soy.webp' });
  ingVinegar = await ingredient('测香醋', { storageZone: 'SEASONING', trackingMode: 'STATUS', stockStatus: 'SUFFICIENT' });
  await batch(ingEnough.id, 10, new Date(Date.now() + 5 * DAY));
  await batch(ingPart.id, 1, new Date(Date.now() + 5 * DAY)); // 需 3 → 缺 2
  await batch(ingExpired1s.id, 5, new Date(Date.now() - 1000)); // 刚过期 1 秒，仍 ACTIVE
  await batch(ingPart.id, 0, new Date(Date.now() + 5 * DAY)); // remainingQty=0 不算

  const cat = await h.prisma.category.findFirstOrThrow({ where: { kitchenId: K } });
  dishFull = (await h.prisma.dish.create({
    data: {
      kitchenId: K, categoryId: cat.id, name: '土豆丝', defaultPaymentType: 'HUG', defaultPrice: 1, coverUrl: '/uploads/a.webp',
      ingredients: { create: [{ ingredientId: ingEnough.id, quantity: 2 }, { ingredientId: ingVinegar.id, quantity: 1 }] },
      steps: { create: [{ stepOrder: 2, instruction: '下锅翻炒 2 分钟', imageUrl: '/uploads/s2.webp' }, { stepOrder: 1, instruction: '土豆切丝泡水' }] },
    },
  })).id;
  dishShort = (await h.prisma.dish.create({
    data: {
      kitchenId: K, categoryId: cat.id, name: '青椒草莓盘', defaultPaymentType: 'KISS', defaultPrice: 2,
      ingredients: { create: [{ ingredientId: ingPart.id, quantity: 3 }, { ingredientId: ingExpired1s.id, quantity: 1 }, { ingredientId: ingSoy.id, quantity: 1 }] },
      steps: { create: [{ stepOrder: 1, instruction: '装盘' }] },
    },
  })).id;
});

afterAll(async () => {
  await h.cleanup();
});

const postOrder = (items: Array<{ dishId: string; quantity?: number; tasteTags?: string[]; itemNote?: string }>, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  h.call('POST', '/api/v1/orders', diner.token, { mealType: 'DINNER', note: '少油', items, ...extra }, headers);
const advance = async (id: string, ...statuses: string[]) => {
  for (const status of statuses) {
    const r = await h.call('PATCH', `/api/v1/orders/${id}/status`, chef.token, { status });
    expect(r.statusCode, r.body).toBe(200);
  }
};

describe('下单与初始账单', () => {
  it('下单生成 PENDING 初始账单（creditorChefId 待接单）；推送走企微格式且含菜名与缺料提示', async () => {
    const r = await postOrder([{ dishId: dishShort, quantity: 1, tasteTags: ['少盐'], itemNote: '不要香菜' }], {}, { 'idempotency-key': 'k1' });
    expect(r.statusCode, r.body).toBe(201);
    const order = r.json().data.order;
    expect(order.items[0]).toMatchObject({ dishNameSnapshot: '青椒草莓盘', unitPriceSnapshot: 2, paymentTypeSnapshot: 'KISS', tasteTags: ['少盐'], itemNote: '不要香菜' });
    const bills = await h.prisma.customerBill.findMany({ where: { orderId: order.id } });
    expect(bills).toHaveLength(1);
    expect(bills[0]).toMatchObject({ paymentType: 'KISS', amount: 2, status: 'PENDING', creditorChefId: null, dinerId: diner.userId });

    await h.notify.onIdle();
    expect(fw.calls.length).toBeGreaterThan(0);
    const last = fw.calls[fw.calls.length - 1];
    expect(last.url).toBe(webhookId);
    expect(last.body).toMatchObject({ msgtype: 'text' });
    const content = (last.body.text as { content: string }).content;
    expect(content).toContain('青椒草莓盘×1');
    expect(content).toContain('缺');
    const log = await h.prisma.notificationLog.findFirstOrThrow({ where: { kitchenId: K, eventType: 'ORDER_CREATED' }, orderBy: { createdAt: 'desc' } });
    expect(log).toMatchObject({ status: 'SENT', retryCount: 0, targetUserId: diner.userId });
    expect(JSON.parse(log.payload).data.dishNames).toEqual(['青椒草莓盘']);
  });

  it('超长 Idempotency-Key（>128）→ 400 VALIDATION_ERROR，不静默截断、不建单', async () => {
      const before = await h.prisma.order.count();
      const longKey = 'x'.repeat(129);
      const r = await postOrder([{ dishId: dishFull }], {}, { 'idempotency-key': longKey });
      expectError(r, 400, 'VALIDATION_ERROR');
      expect(await h.prisma.order.count()).toBe(before);
      // 恰好 128 仍可用
      const ok = await postOrder([{ dishId: dishFull }], {}, { 'idempotency-key': 'y'.repeat(128) });
    expect(ok.statusCode).toBe(201);
  });

  it('同键同体 200 原单；同键异体 409 IDEMPOTENCY_CONFLICT', async () => {
    const a = await postOrder([{ dishId: dishFull, quantity: 1 }], {}, { 'idempotency-key': 'same-body' });
    const b = await postOrder([{ dishId: dishFull, quantity: 1 }], {}, { 'idempotency-key': 'same-body' });
    expect(b.statusCode).toBe(200);
    expect(b.json().data.replayed).toBe(true);
    expect(b.json().data.order.id).toBe(a.json().data.order.id);
    const c = await postOrder([{ dishId: dishFull, quantity: 2 }], {}, { 'idempotency-key': 'same-body' });
    expectError(c, 409, 'IDEMPOTENCY_CONFLICT');
  });
});

describe('加菜 / 撤单', () => {
  it('待接单与备菜中可加菜并同步账单金额；进入烹饪中后拒加菜 400', async () => {
    const o = (await postOrder([{ dishId: dishFull, quantity: 1 }])).json().data.order;
    const add1 = await h.call('POST', `/api/v1/orders/${o.id}/items`, diner.token, { items: [{ dishId: dishShort, quantity: 1 }] });
    expect(add1.statusCode, add1.body).toBe(201);
    expect(add1.json().data.order.items).toHaveLength(2);
    expect(await h.prisma.customerBill.findFirstOrThrow({ where: { orderId: o.id } })).toMatchObject({ amount: 1 + 2 });
    await advance(o.id, 'PREPARING');
    const add2 = await h.call('POST', `/api/v1/orders/${o.id}/items`, diner.token, { items: [{ dishId: dishFull, quantity: 2 }] });
    expect(add2.statusCode, add2.body).toBe(201);
    expect(await h.prisma.customerBill.findFirstOrThrow({ where: { orderId: o.id } })).toMatchObject({ amount: 5 });
    await h.notify.onIdle();
    expect(await h.prisma.notificationLog.count({ where: { kitchenId: K, eventType: 'ORDER_ITEMS_ADDED' } })).toBe(2);
    await advance(o.id, 'COOKING');
    const add3 = await h.call('POST', `/api/v1/orders/${o.id}/items`, diner.token, { items: [{ dishId: dishFull }] });
    expectError(add3, 400, 'VALIDATION_ERROR');
    await advance(o.id, 'SERVED');
    expectError(await h.call('POST', `/api/v1/orders/${o.id}/items`, diner.token, { items: [{ dishId: dishFull }] }), 400, 'VALIDATION_ERROR');
  });

  it('别人不能替我加菜（404）；跨厨房加菜 404', async () => {
    const stranger = await h.joined('tv-stranger', 'DINER');
    const o = (await postOrder([{ dishId: dishFull }])).json().data.order;
    expectError(await h.call('POST', `/api/v1/orders/${o.id}/items`, stranger.token, { items: [{ dishId: dishFull }] }), 404, 'NOT_FOUND');
    const kb = await h.prisma.kitchen.create({ data: { name: '隔壁', isDefault: false } });
    const ub = await h.prisma.user.create({ data: { openid: 'mock_tv_kb_chef' } });
    await h.prisma.kitchenMember.create({ data: { kitchenId: kb.id, userId: ub.id, currentRole: 'CHEF', allowedPaymentTypes: '[]' } });
    const { signToken } = await import('../src/lib/jwt');
    const kbToken = signToken({ userId: ub.id, kitchenId: kb.id, role: 'CHEF', scope: 'member' });
    expectError(await h.call('POST', `/api/v1/orders/${o.id}/items`, kbToken, { items: [{ dishId: dishFull }] }), 404, 'NOT_FOUND');
    expectError(await h.call('GET', `/api/v1/orders/${o.id}/chef-view`, kbToken), 404, 'NOT_FOUND');
    expectError(await h.call('PATCH', `/api/v1/orders/${o.id}/cancel`, kbToken), 404, 'NOT_FOUND');
  });

  it('食客烹饪前可撤单：订单 CANCELLED + 账单 VOIDED；烹饪后食客撤单 400；大厨可兜底取消', async () => {
    const o1 = (await postOrder([{ dishId: dishFull, quantity: 2 }])).json().data.order;
    const c1 = await h.call('PATCH', `/api/v1/orders/${o1.id}/cancel`, diner.token);
    expect(c1.statusCode, c1.body).toBe(200);
    expect(c1.json().data.order.status).toBe('CANCELLED');
    expect(await h.prisma.customerBill.findMany({ where: { orderId: o1.id } })).toEqual([expect.objectContaining({ status: 'VOIDED', amount: 2 })]);

    const o2 = (await postOrder([{ dishId: dishFull }])).json().data.order;
    await advance(o2.id, 'PREPARING', 'COOKING');
    expectError(await h.call('PATCH', `/api/v1/orders/${o2.id}/cancel`, diner.token), 400, 'VALIDATION_ERROR');
    const c2 = await h.call('PATCH', `/api/v1/orders/${o2.id}/cancel`, chef.token);
    expect(c2.statusCode, c2.body).toBe(200);
    expect(c2.json().data.order.status).toBe('CANCELLED');
    expectError(await h.call('PATCH', `/api/v1/orders/${o2.id}/cancel`, chef.token), 400, 'VALIDATION_ERROR'); // 已取消不能重复取消

    const stranger = await h.joined('tv-stranger2', 'DINER');
    const o3 = (await postOrder([{ dishId: dishFull }])).json().data.order;
    expectError(await h.call('PATCH', `/api/v1/orders/${o3.id}/cancel`, stranger.token), 404, 'NOT_FOUND');
  });
});

describe('GET /orders/:id/chef-view 一页三联动', () => {
  it('食客视角 403 FORBIDDEN_ROLE', async () => {
    const o = (await postOrder([{ dishId: dishFull }])).json().data.order;
    expectError(await h.call('GET', `/api/v1/orders/${o.id}/chef-view`, diner.token), 403, 'FORBIDDEN_ROLE');
  });

  it('订单 + 菜谱步骤(stepOrder ASC) + 配料图示 + 账单齐备；首次接单回填 creditorChefId', async () => {
    const o = (await postOrder([{ dishId: dishFull, quantity: 2, tasteTags: ['少盐'], itemNote: '脆一点' }], { note: '整单不要辣' })).json().data.order;
    const v = data(await h.call('GET', `/api/v1/orders/${o.id}/chef-view`, chef.token));
    expect(v.order).toMatchObject({ id: o.id, status: 'PENDING', note: '整单不要辣', mealType: 'DINNER' });
    expect(v.order.dinerNickname).toBeTruthy();
    expect(v.items[0]).toMatchObject({ coverUrl: '/uploads/a.webp', slotType: 'STAPLE', tasteTags: ['少盐'], itemNote: '脆一点', quantity: 2 });
    expect(v.items[0].steps.map((s: { stepOrder: number }) => s.stepOrder)).toEqual([1, 2]);
    expect(v.items[0].steps[1]).toMatchObject({ instruction: '下锅翻炒 2 分钟', imageUrl: '/uploads/s2.webp' });
    expect(v.items[0].ingredients).toEqual(expect.arrayContaining([
      expect.objectContaining({ ingredientId: ingEnough.id, quantityPerServing: 2, requiredQty: 4, unit: '个' }),
    ]));
    expect(v.bills).toHaveLength(1);
    expect(v.bills[0]).toMatchObject({ paymentType: 'HUG', amount: 2, status: 'PENDING', creditorChefId: null });

    await advance(o.id, 'PREPARING');
    const v2 = data(await h.call('GET', `/api/v1/orders/${o.id}/chef-view`, chef.token));
    expect(v2.bills[0].creditorChefId).toBe(chef.userId);
    expect(v2.order.chefId).toBe(chef.userId);
  });

  it('已有 / 缺口精确拆分：够的在已有；刚过期 1 秒批次绝不算可用；调料 LOW 入缺口；图示字段完整', async () => {
    // 厨房里已有多单占用的只是需求，不扣库存；这里单独一单：青椒草莓盘×2 → 青椒需 6（可用 1，缺 5）、草莓需 2（过期批次 5 全不算，缺 2）、生抽 LOW
    const o = (await postOrder([{ dishId: dishShort, quantity: 2 }])).json().data.order;
    const v = data(await h.call('GET', `/api/v1/orders/${o.id}/chef-view`, chef.token));
    const { availableIngredients, missingIngredients } = v.ingredientSummary;
    expect(availableIngredients).toEqual([]);
    const byName = Object.fromEntries(missingIngredients.map((m: any) => [m.name, m]));
    expect(byName['测青椒']).toMatchObject({ requiredQty: 6, availableQty: 1, missingQty: 5, unit: '个' });
    expect(byName['测草莓']).toMatchObject({ requiredQty: 2, availableQty: 0, missingQty: 2 });
    expect(byName['测生抽']).toMatchObject({ requiredQty: 2, availableQty: 0, missingQty: 2, stockStatus: 'LOW', iconKey: 'soy', imageUrl: '/uploads/soy.webp', unit: '个', storageZone: 'SEASONING', trackingMode: 'STATUS' });
    for (const m of missingIngredients) expect(Object.keys(m).sort()).toEqual(['availableQty', 'iconKey', 'imageUrl', 'ingredientId', 'missingQty', 'name', 'requiredQty', 'stockStatus', 'storageZone', 'trackingMode', 'unit']);
    // 过期批次确实还在库里、状态 ACTIVE —— 只靠 expiresAt 实时过滤
    const expired = await h.prisma.inventoryBatch.findMany({ where: { ingredientId: ingExpired1s.id } });
    expect(expired[0]).toMatchObject({ status: 'ACTIVE', remainingQty: 5 });

    // 够的一单：土豆丝×2 → 土豆需 4（可用 10）、香醋 SUFFICIENT
    const o2 = (await postOrder([{ dishId: dishFull, quantity: 2 }])).json().data.order;
    const v2 = data(await h.call('GET', `/api/v1/orders/${o2.id}/chef-view`, chef.token));
    expect(v2.ingredientSummary.missingIngredients).toEqual([]);
    expect(v2.ingredientSummary.availableIngredients).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: '测土豆', requiredQty: 4, availableQty: 10 }),
      expect.objectContaining({ name: '测香醋', requiredQty: 2, availableQty: 2, stockStatus: 'SUFFICIENT' }),
    ]));
    expect(v2.ingredientSummary.availableIngredients.every((m: any) => m.iconKey !== undefined && m.imageUrl !== undefined && m.unit === '个')).toBe(true);
  });

  it('SERVED 推进记 servedAt 并异步推送 ORDER_SERVED', async () => {
    const o = (await postOrder([{ dishId: dishFull }])).json().data.order;
    await advance(o.id, 'PREPARING', 'COOKING', 'SERVED');
    await h.notify.onIdle();
    const log = await h.prisma.notificationLog.findFirstOrThrow({ where: { kitchenId: K, eventType: 'ORDER_SERVED' }, orderBy: { createdAt: 'desc' } });
    expect(log.status).toBe('SENT');
    expect(JSON.parse(log.payload).data.orderId).toBe(o.id);
    expect((await h.prisma.order.findUniqueOrThrow({ where: { id: o.id } })).servedAt).toBeTruthy();
  });
});

describe('Webhook 通知引擎', () => {
  it('失败自动重试 2 次（共 3 次请求）后落库 FAILED retryCount=2；主接口不被阻塞、下单照常成功', async () => {
    fw.failTimes = 99;
    const before = fw.calls.length;
    const r = await postOrder([{ dishId: dishFull }], {}, { 'idempotency-key': `wf-${before}` });
    expect(r.statusCode).toBe(201);
    await h.notify.onIdle();
    expect(fw.calls.length - before).toBe(3);
    const log = await h.prisma.notificationLog.findFirstOrThrow({ where: { kitchenId: K, eventType: 'ORDER_CREATED' }, orderBy: { createdAt: 'desc' } });
    expect(log).toMatchObject({ status: 'FAILED', retryCount: 2 });
    expect(log.errorMessage).toContain('500');
    fw.failTimes = 0;
  });

  it('第 2 次成功的：retryCount=1 且 SENT；未配置地址的厨房记 FAILED', async () => {
    fw.failTimes = 1;
    const test = await h.call('POST', '/api/v1/kitchen/webhooks/test', chef.token);
    expect(test.statusCode).toBe(200);
    expect(test.json().data.results[0]).toMatchObject({ status: 'SENT', retryCount: 1 });
    fw.failTimes = 0;
    await h.prisma.kitchen.update({ where: { id: K }, data: { webhookUrls: '[]' } });
    const none = (await h.call('POST', '/api/v1/kitchen/webhooks/test', chef.token)).json().data;
    expect(none.sent).toBe(false);
    expect(none.results[0].status).toBe('FAILED');
    await h.prisma.kitchen.update({ where: { id: K }, data: { webhookUrls: JSON.stringify([webhookId]) } });
  });

  it('盲 SSRF 防护：默认拒绝回环 / 私网 / 链路本地 Webhook（400 VALIDATION_ERROR），仅 DEV_ALLOW_LOCAL_WEBHOOK=true 放行；投递不跟随重定向', async () => {
    expect(process.env.DEV_ALLOW_LOCAL_WEBHOOK).not.toBe('true');
    const bad = [
      'http://127.0.0.1:8080/hook',
      'http://169.254.169.254/latest',
      'http://localhost/x',
      'http://localhost:3000/hook',
      'http://0.0.0.0:3100/hook',
      'http://127.1/x', // 规范化后 127.0.0.1
      'http://2130706433/x', // 十进制变体
      'http://10.0.0.5/hook',
      'http://172.16.0.9/hook',
      'http://172.31.255.1/hook',
      'http://192.168.1.1/hook',
      'http://[::1]:8080/hook',
      'http://[fc00::1]/hook',
      'http://[fd12::1]/hook',
      'http://[fe80::1]/hook',
      'http://[::ffff:127.0.0.1]/hook',
      'https://example.com@127.0.0.1/hook',
    ];
    for (const url of bad) {
      expect(isSafeWebhookUrl(url), url).toBe(false);
      const r = await h.call('PATCH', '/api/v1/kitchen/webhooks', chef.token, { webhookUrls: [url] });
      expectError(r, 400, 'VALIDATION_ERROR');
    }
    // 公网地址照常放行
    for (const url of ['https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=x', 'https://open.feishu.cn/open-apis/bot/v2/hook/x', 'http://8.8.8.8/hook', 'http://172.32.0.1/hook', 'http://172.15.0.1/hook']) {
      expect(isSafeWebhookUrl(url), url).toBe(true);
    }
    expect(isSafeWebhookUrl('ftp://x')).toBe(false);
    expect(isSafeWebhookUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeWebhookUrl('not a url')).toBe(false);
    // 混在合法地址里也整单拒绝
    expectError(await h.call('PATCH', '/api/v1/kitchen/webhooks', chef.token, { webhookUrls: ['https://8.8.8.8/hook', 'http://192.168.0.2/hook'] }), 400, 'VALIDATION_ERROR');
    expect((await h.prisma.kitchen.findUniqueOrThrow({ where: { id: K } })).webhookUrls).toBe(JSON.stringify([webhookId]));

    // 库里若已有内网地址（绕过接口写入）：投递层再守一道，不发起任何请求
    await h.prisma.kitchen.update({ where: { id: K }, data: { webhookUrls: JSON.stringify(['http://169.254.169.254/latest']) } });
    const callsBefore = fw.calls.length;
    const t = data(await h.call('POST', '/api/v1/kitchen/webhooks/test', chef.token));
    expect(t.sent).toBe(false);
    expect(t.results[0]).toMatchObject({ status: 'FAILED' });
    expect(t.results[0].errorMessage).toContain('回环');
    expect(fw.calls.length).toBe(callsBefore);
    await h.prisma.kitchen.update({ where: { id: K }, data: { webhookUrls: JSON.stringify([webhookId]) } });

    // 显式联调开关才放行本地回环
    process.env.DEV_ALLOW_LOCAL_WEBHOOK = 'true';
    try {
      expect(isSafeWebhookUrl('http://127.0.0.1:8080/hook')).toBe(true);
      const ok = await h.call('PATCH', '/api/v1/kitchen/webhooks', chef.token, { webhookUrls: ['http://127.0.0.1:8080/hook'] });
      expect(ok.statusCode, ok.body).toBe(200);
    } finally {
      process.env.DEV_ALLOW_LOCAL_WEBHOOK = 'false';
      await h.call('PATCH', '/api/v1/kitchen/webhooks', chef.token, { webhookUrls: [webhookId] });
    }
    expectError(await h.call('PATCH', '/api/v1/kitchen/webhooks', chef.token, { webhookUrls: ['http://127.0.0.1:8080/hook'] }), 400, 'VALIDATION_ERROR');

    // fetch 选项固定 redirect: 'manual'，不自动跟随重定向
    const inits: Array<Record<string, unknown> | undefined> = [];
    const ch = createWebhookChannel({ fetch: async (_url, init) => { inits.push(init); return { status: 302 }; }, maxRetries: 1, sleep: async () => undefined });
    const r = await ch.deliver('https://8.8.8.8/hook', { event: 'WEBHOOK_TEST', title: 't', text: 'x', payload: {} });
    expect(r.status).toBe('FAILED');
    expect(inits.length).toBeGreaterThan(0);
    expect(inits.every((i) => i?.redirect === 'manual')).toBe(true);
  });

  it('配置：食客 403；非法 URL 400；GET 返回配置与最近 20 条日志；平台识别飞书/Bark/Server酱', async () => {
    expectError(await h.call('GET', '/api/v1/kitchen/webhooks', diner.token), 403, 'FORBIDDEN_ROLE');
    expectError(await h.call('PATCH', '/api/v1/kitchen/webhooks', chef.token, { webhookUrls: ['ftp://x'] }), 400, 'VALIDATION_ERROR');
    expectError(await h.call('PATCH', '/api/v1/kitchen/webhooks', chef.token, { webhookUrls: ['javascript:alert(1)'] }), 400, 'VALIDATION_ERROR');
    const urls = ['https://open.feishu.cn/open-apis/bot/v2/hook/abc', 'https://api.day.app/devkey', 'https://sctapi.ftqq.com/SCT123.send', 'https://example.com/hook'];
    const p = data(await h.call('PATCH', '/api/v1/kitchen/webhooks', chef.token, { webhookUrls: urls }));
    expect(p.webhookUrls).toEqual(urls);
    const g = data(await h.call('GET', '/api/v1/kitchen/webhooks', chef.token));
    expect(g.webhookUrls).toEqual(urls);
    expect(g.recentLogs.length).toBeGreaterThan(0);
    expect(g.recentLogs.length).toBeLessThanOrEqual(20);
    expect(typeof g.recentLogs[0].payload).toBe('object');
    fw.failTimes = 0;
    await h.call('POST', '/api/v1/kitchen/webhooks/test', chef.token);
    const bodies = fw.calls.slice(-4).map((c) => c.body);
    expect(bodies[0]).toMatchObject({ msg_type: 'text', content: expect.anything() });
    expect(bodies[1]).toMatchObject({ title: expect.any(String), body: expect.any(String) });
    expect(bodies[2]).toMatchObject({ title: expect.any(String), desp: expect.any(String) });
    expect(bodies[3]).toMatchObject({ event: 'WEBHOOK_TEST', payload: expect.anything() });
    await h.prisma.kitchen.update({ where: { id: K }, data: { webhookUrls: JSON.stringify([webhookId]) } });
  });

  it('盲 SSRF 防护：默认拒绝回环 / 私网 / 链路本地 Webhook（400 VALIDATION_ERROR），仅 DEV_ALLOW_LOCAL_WEBHOOK=true 放行；投递不跟随重定向', async () => {
    expect(process.env.DEV_ALLOW_LOCAL_WEBHOOK).not.toBe('true');
    const bad = [
      'http://127.0.0.1:8080/hook',
      'http://169.254.169.254/latest',
      'http://localhost/x',
      'http://localhost:3000/hook',
      'http://0.0.0.0:3100/hook',
      'http://127.1/x', // 规范化后 127.0.0.1
      'http://2130706433/x', // 十进制变体
      'http://10.0.0.5/hook',
      'http://172.16.0.9/hook',
      'http://172.31.255.1/hook',
      'http://192.168.1.1/hook',
      'http://[::1]:8080/hook',
      'http://[fc00::1]/hook',
      'http://[fd12::1]/hook',
      'http://[fe80::1]/hook',
      'http://[::ffff:127.0.0.1]/hook',
      'https://example.com@127.0.0.1/hook',
    ];
    for (const url of bad) {
      expect(isSafeWebhookUrl(url), url).toBe(false);
      const r = await h.call('PATCH', '/api/v1/kitchen/webhooks', chef.token, { webhookUrls: [url] });
      expectError(r, 400, 'VALIDATION_ERROR');
    }
    // 公网地址照常放行
    for (const url of ['https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=x', 'https://open.feishu.cn/open-apis/bot/v2/hook/x', 'http://8.8.8.8/hook', 'http://172.32.0.1/hook', 'http://172.15.0.1/hook']) {
      expect(isSafeWebhookUrl(url), url).toBe(true);
    }
    expect(isSafeWebhookUrl('ftp://x')).toBe(false);
    expect(isSafeWebhookUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeWebhookUrl('not a url')).toBe(false);
    // 混在合法地址里也整单拒绝
    expectError(await h.call('PATCH', '/api/v1/kitchen/webhooks', chef.token, { webhookUrls: ['https://8.8.8.8/hook', 'http://192.168.0.2/hook'] }), 400, 'VALIDATION_ERROR');
    expect((await h.prisma.kitchen.findUniqueOrThrow({ where: { id: K } })).webhookUrls).toBe(JSON.stringify([webhookId]));

    // 库里若已有内网地址（绕过接口写入）：投递层再守一道，不发起任何请求
    await h.prisma.kitchen.update({ where: { id: K }, data: { webhookUrls: JSON.stringify(['http://169.254.169.254/latest']) } });
    const callsBefore = fw.calls.length;
    const t = data(await h.call('POST', '/api/v1/kitchen/webhooks/test', chef.token));
    expect(t.sent).toBe(false);
    expect(t.results[0]).toMatchObject({ status: 'FAILED' });
    expect(t.results[0].errorMessage).toContain('回环');
    expect(fw.calls.length).toBe(callsBefore);
    await h.prisma.kitchen.update({ where: { id: K }, data: { webhookUrls: JSON.stringify([webhookId]) } });

    // 显式联调开关才放行本地回环
    process.env.DEV_ALLOW_LOCAL_WEBHOOK = 'true';
    try {
      expect(isSafeWebhookUrl('http://127.0.0.1:8080/hook')).toBe(true);
      const ok = await h.call('PATCH', '/api/v1/kitchen/webhooks', chef.token, { webhookUrls: ['http://127.0.0.1:8080/hook'] });
      expect(ok.statusCode, ok.body).toBe(200);
    } finally {
      process.env.DEV_ALLOW_LOCAL_WEBHOOK = 'false';
      await h.call('PATCH', '/api/v1/kitchen/webhooks', chef.token, { webhookUrls: [webhookId] });
    }
    expectError(await h.call('PATCH', '/api/v1/kitchen/webhooks', chef.token, { webhookUrls: ['http://127.0.0.1:8080/hook'] }), 400, 'VALIDATION_ERROR');

    // fetch 选项固定 redirect: 'manual'，不自动跟随重定向
    const inits: Array<Record<string, unknown> | undefined> = [];
    const ch = createWebhookChannel({ fetch: async (_url, init) => { inits.push(init); return { status: 302 }; }, maxRetries: 1, sleep: async () => undefined });
    const r = await ch.deliver('https://8.8.8.8/hook', { event: 'WEBHOOK_TEST', title: 't', text: 'x', payload: {} });
    expect(r.status).toBe('FAILED');
    expect(inits.length).toBeGreaterThan(0);
    expect(inits.every((i) => i?.redirect === 'manual')).toBe(true);
  });
});

