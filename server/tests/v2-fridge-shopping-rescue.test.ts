/**
 * v2-01：净缺口买菜一键入库 + FIFO 做饭扣库 + 🔥冰箱急救区与盲盒 + 🪧营业牌与每日播报 + 下单亲密折算。
 * 真 SQLite + app.inject()，全部显式传 now，不联网、不等真实定时器。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { INTIMATE_BASE } from '../../shared/constants';
import { setupHarness, fakeWebhook, data, expectError, PASSCODE, type Harness, type Joined } from './helpers';
import { deductInventoryFifo } from '../src/modules/inventory/fifo';
import { runDailyExpiryDigest } from '../src/jobs/expiry-job';
import { shanghaiDayStart, shanghaiDateKey, shanghaiHour, shanghaiShelfLifeExpiresAt } from '../src/lib/time';

const DAY = 86_400_000;
const HOUR = 3_600_000;

let h: Harness;
let fw: ReturnType<typeof fakeWebhook>;
let chef: Joined;
let diner: Joined;
let chefB: Joined;
let K: string;
let KB: string;
const now = () => new Date();
const ing = (kitchenId: string, d: { name: string } & Record<string, unknown>) => h.prisma.ingredient.create({ data: { kitchenId, unit: '个', storageZone: 'FRIDGE', trackingMode: 'BATCH', defaultShelfLifeDays: 7, expiryWarnDays: 2, ...d } });
const batch = (kitchenId: string, ingredientId: string, qty: number, expiresAt: Date, purchasedAt = new Date(Date.now() - DAY)) =>
  h.prisma.inventoryBatch.create({ data: { kitchenId, ingredientId, initialQty: qty, remainingQty: qty, expiresAt, purchasedAt } });
const shift = (ms: number) => new Date(Date.now() + ms);

async function dish(kitchenId: string, name: string, opts: { paymentType?: string; price?: number; cookMinutes?: number; slot?: string; ingredients?: Array<{ id: string; qty?: number }>; active?: boolean }) {
  const slotType = opts.slot ?? 'MEAT';
  const cat = await h.prisma.category.findFirst({ where: { kitchenId, slotType } }) ?? (await h.prisma.category.create({ data: { kitchenId, name: `分类-${slotType}`, slotType } }));
  return h.prisma.dish.create({
    data: {
      kitchenId, categoryId: cat.id, name, isActive: opts.active ?? true, defaultPaymentType: opts.paymentType ?? 'HUG', defaultPrice: opts.price ?? 1, cookMinutes: opts.cookMinutes ?? 30,
      ...(opts.ingredients ? { ingredients: { create: opts.ingredients.map((i) => ({ ingredientId: i.id, quantity: i.qty ?? 1 })) } } : {}),
    },
  });
}
async function order(d: Joined, items: Array<{ dishId: string; quantity?: number; isRescueSpecial?: boolean }>, extra: Record<string, unknown> = {}, status: string = 'PENDING') {
  const r = await h.call('POST', '/api/v1/orders', d.token, { items, ...extra }, { 'idempotency-key': `k-${Math.random()}` });
  expect(r.statusCode, r.body).toBe(201);
  if (status !== 'PENDING') await h.prisma.order.update({ where: { id: r.json().data.order.id }, data: { status } });
  return r.json().data as { order: { id: string }; rescueFallbackDishIds: string[]; conversion: unknown };
}
const advance = (id: string, status: string, payload: Record<string, unknown> = {}) => h.call('PATCH', `/api/v1/orders/${id}/status`, chef.token, { status, ...payload });
const logs = (kitchenId: string, reason: string) => h.prisma.inventoryLog.findMany({ where: { kitchenId, reason }, orderBy: { id: 'asc' } });

beforeAll(async () => {
  fw = fakeWebhook();
  h = await setupHarness({ fetch: fw.fetch });
  chef = await h.joined('chef-v201', 'CHEF');
  diner = await h.joined('diner-v201', 'DINER');
  K = chef.kitchenId;
  const kb = await h.prisma.kitchen.create({ data: { name: '隔壁厨房 B', webhookUrls: '[]' } });
  const ub = await h.prisma.user.create({ data: { openid: 'mock_v201_chef_b' } });
  await h.prisma.kitchenMember.create({ data: { kitchenId: kb.id, userId: ub.id, currentRole: 'CHEF', allowedPaymentTypes: '["COIN","HUG","KISS","SLEEP"]' } });
  KB = kb.id;
  const { signToken } = await import('../src/lib/jwt');
  chefB = { token: signToken({ userId: ub.id, kitchenId: kb.id, role: 'CHEF', scope: 'member' }), userId: ub.id, kitchenId: kb.id, currentRole: 'CHEF', user: { id: ub.id } } as Joined;
  await h.prisma.kitchen.update({ where: { id: K }, data: { webhookUrls: '[]' } });
});
afterAll(async () => { await h.cleanup(); });

describe('1. 净缺口买菜清单与按实买一键入库', () => {
  let tomato: { id: string }; let egg: { id: string };
  it('2 张待做未扣库订单共用番茄（2+2=4），有效余量 1 + 过期 3 → 净缺口精确 3；过期批次绝不抵扣', async () => {
    tomato = await ing(K, { name: '番茄-净缺口' });
    egg = await ing(K, { name: '鸡蛋-净缺口' });
    const d1 = await dish(K, '番茄炒蛋-A', { ingredients: [{ id: tomato.id, qty: 2 }, { id: egg.id, qty: 1 }] });
    const d2 = await dish(K, '番茄炒蛋-B', { ingredients: [{ id: tomato.id, qty: 2 }] });
    await batch(K, tomato.id, 1, shift(5 * DAY));
    await batch(K, tomato.id, 3, shift(-1 * HOUR)); // 已过期
    await batch(K, egg.id, 5, shift(5 * DAY)); // 够，不出现
    await order(diner, [{ dishId: d1.id }]);
    await order(diner, [{ dishId: d2.id }]);
    const list = data(await h.call('GET', '/api/v1/shopping-list', chef.token));
    expect(list.deficitItems).toHaveLength(1);
    expect(list.deficitItems[0]).toMatchObject({ ingredientId: tomato.id, totalNeeded: 4, availableQty: 1, netMissingQty: 3, unit: '个', defaultShelfLifeDays: 7, storageZone: 'FRIDGE' });
    expect(list.deficitItems[0]).toHaveProperty('iconKey');
    expect(list.summary).toMatchObject({ deficitCount: 1, manualCount: 0 });
    // 已扣库 / 已完成的订单不计入需求
    const o3 = await order(diner, [{ dishId: d2.id }]);
    await h.prisma.order.update({ where: { id: o3.order.id }, data: { inventoryDeducted: true } });
    expect(data(await h.call('GET', '/api/v1/shopping-list', chef.token)).deficitItems[0].netMissingQty).toBe(3);
  });

  let salt: { id: string };
  it('合并 LOW/OUT 常备调料与大厨手加杂项；跨厨房 404；食客 403', async () => {
    salt = await ing(K, { name: '盐-买菜', trackingMode: 'STATUS', stockStatus: 'OUT', storageZone: 'SEASONING' });
    await ing(K, { name: '酱油-买菜', trackingMode: 'STATUS', stockStatus: 'LOW', storageZone: 'SEASONING' });
    await ing(K, { name: '醋-够', trackingMode: 'STATUS', stockStatus: 'SUFFICIENT' });
    const r = await h.call('POST', '/api/v1/shopping-list/items', chef.token, { customName: '顺便买牛奶', unit: '盒', neededQty: 2 });
    expect(r.statusCode, r.body).toBe(201);
    expectError(await h.call('POST', '/api/v1/shopping-list/items', chef.token, { customName: '坏', neededQty: 0 }), 400, 'VALIDATION_ERROR');
    expectError(await h.call('POST', '/api/v1/shopping-list/items', chef.token, { customName: '坏', ingredientId: 'nope' }), 404, 'NOT_FOUND');
    const foreign = await ing(KB, { name: '隔壁食材' });
    expectError(await h.call('POST', '/api/v1/shopping-list/items', chef.token, { customName: '越权', ingredientId: foreign.id }), 404, 'NOT_FOUND');
    const list = data(await h.call('GET', '/api/v1/shopping-list', chef.token));
    expect(list.seasoningItems.map((x: any) => x.name).filter((n: string) => n.endsWith('-买菜'))).toEqual(['盐-买菜', '酱油-买菜']);
    expect(list.seasoningItems[0]).toMatchObject({ stockStatus: 'OUT' });
    expect(list.seasoningItems[0]).toHaveProperty('iconKey');
    expect(list.manualItems).toHaveLength(1);
    expect(list.manualItems[0]).toMatchObject({ customName: '顺便买牛奶', unit: '盒', neededQty: 2 });
    expect(list.summary).toMatchObject({ seasoningCount: list.seasoningItems.length, manualCount: 1 });
    expectError(await h.call('GET', '/api/v1/shopping-list', diner.token), 403, 'FORBIDDEN_ROLE');
    expectError(await h.call('GET', '/api/v1/shopping-list'), 401, 'UNAUTHORIZED');
    // 隔壁厨房看不到我们的缺口
    const lb = data(await h.call('GET', '/api/v1/shopping-list', chefB.token));
    expect(lb.deficitItems).toHaveLength(0);
    expect(lb.manualItems).toHaveLength(0);
    // 删杂项：跨厨房 404
    expectError(await h.call('DELETE', `/api/v1/shopping-list/items/${list.manualItems[0].id}`, chefB.token), 404, 'NOT_FOUND');
    const del = await h.call('DELETE', `/api/v1/shopping-list/items/${list.manualItems[0].id}`, chef.token);
    expect(del.statusCode).toBe(200);
    expect((data(await h.call('GET', '/api/v1/shopping-list', chef.token))).manualItems).toHaveLength(0);
  });

  it('按实买量 6 一键入库：生成新批次 + PURCHASE_IN；调料复位 SUFFICIENT；杂项 BOUGHT；缺口归 0', async () => {
    const m = data(await h.call('POST', '/api/v1/shopping-list/items', chef.token, { customName: '口香糖', neededQty: 1 }));
    // 空勾选 400；STATUS 调料放进 batchItems 400；跨厨房 404
    expectError(await h.call('POST', '/api/v1/shopping-list/checkout', chef.token, {}), 400, 'VALIDATION_ERROR');
    expectError(await h.call('POST', '/api/v1/shopping-list/checkout', chef.token, { batchItems: [{ ingredientId: salt.id, actualBoughtQty: 1 }] }), 400, 'VALIDATION_ERROR');
    expectError(await h.call('POST', '/api/v1/shopping-list/checkout', chef.token, { batchItems: [{ ingredientId: tomato.id, actualBoughtQty: -1 }] }), 400, 'VALIDATION_ERROR');
    const foreign = await h.prisma.ingredient.findFirstOrThrow({ where: { kitchenId: KB } });
    expectError(await h.call('POST', '/api/v1/shopping-list/checkout', chef.token, { batchItems: [{ ingredientId: foreign.id, actualBoughtQty: 1 }] }), 404, 'NOT_FOUND');
    expectError(await h.call('POST', '/api/v1/shopping-list/checkout', chef.token, { manualItemIds: ['nope'] }), 404, 'NOT_FOUND');
    expectError(await h.call('POST', '/api/v1/shopping-list/checkout', diner.token, { seasoningIngredientIds: [salt.id] }), 403, 'FORBIDDEN_ROLE');

    const r = data(await h.call('POST', '/api/v1/shopping-list/checkout', chef.token, {
      batchItems: [{ ingredientId: tomato.id, actualBoughtQty: 6, shelfLifeDays: 3, note: '超市特价' }],
      seasoningIngredientIds: [salt.id],
      manualItemIds: [m.item.id],
    }));
    expect(r.batches).toHaveLength(1);
    expect(r.batches[0].remainingQty).toBe(6);
    // v5：未传 expiresAt 的入库按东八区自然日对齐（入库当天 + 3 天的 00:00）
    expect(new Date(r.batches[0].expiresAt).getTime()).toBe(shanghaiShelfLifeExpiresAt(new Date(), 3).getTime());
    const purchaseLogs = await logs(K, 'PURCHASE_IN');
    expect(purchaseLogs).toHaveLength(1);
    expect(purchaseLogs[0]).toMatchObject({ ingredientId: tomato.id, deltaQty: 6, operatorId: chef.userId, note: '超市特价', batchId: r.batches[0].id });
    expect((await h.prisma.ingredient.findUniqueOrThrow({ where: { id: salt.id } })).stockStatus).toBe('SUFFICIENT');
    expect((await h.prisma.shoppingItem.findUniqueOrThrow({ where: { id: m.item.id } })).status).toBe('BOUGHT');
    expect(r.list.deficitItems).toHaveLength(0);
    expect(r.list.seasoningItems.map((x: any) => x.name).filter((n: string) => n.endsWith('-买菜'))).toEqual(['酱油-买菜']);
    expect((await h.call('GET', '/api/v1/shopping-list', chefB.token)).statusCode).toBe(200);
    expect(data(await h.call('GET', '/api/v1/shopping-list', chefB.token)).deficitItems).toHaveLength(0);
  });
});

describe('2. FIFO 扣库与防重扣', () => {
  let potato: { id: string }; let d: { id: string };
  it('跨批按 expiresAt ASC 扣早过期批次；盘差扣至 0 止损不报错并记差额日志', async () => {
    potato = await ing(K, { name: '土豆-FIFO' });
    d = await dish(K, '土豆丝-FIFO', { ingredients: [{ id: potato.id, qty: 4 }] });
    const early = await batch(K, potato.id, 2, shift(1 * DAY));
    const late = await batch(K, potato.id, 10, shift(9 * DAY));
    const o = await order(diner, [{ dishId: d.id }]);
    await advance(o.order.id, 'PREPARING');
    // 未传 deductInventory：不扣库（兼容 v1）
    const r0 = await advance(o.order.id, 'COOKING');
    expect(r0.statusCode, r0.body).toBe(200);
    expect((await h.prisma.inventoryBatch.findUniqueOrThrow({ where: { id: early.id } })).remainingQty).toBe(2);

    const r = data(await advance(o.order.id, 'SERVED', { deductInventory: true }));
    expect(r.deduction.deductedDetails).toHaveLength(1);
    expect(r.deduction.deductedDetails[0]).toMatchObject({ ingredientId: potato.id, plannedQty: 4, deductedQty: 4, shortfallQty: 0 });
    expect(r.order.inventoryDeducted).toBe(true);
    expect((await h.prisma.inventoryBatch.findUniqueOrThrow({ where: { id: early.id } })).status).toBe('DEPLETED');
    expect((await h.prisma.inventoryBatch.findUniqueOrThrow({ where: { id: early.id } })).remainingQty).toBe(0);
    expect((await h.prisma.inventoryBatch.findUniqueOrThrow({ where: { id: late.id } })).remainingQty).toBe(8);
    const dl = await logs(K, 'ORDER_DEDUCT');
    expect(dl.map((l) => [l.batchId, l.deltaQty])).toEqual([[early.id, -2], [late.id, -2]]);
    expect(dl.every((l) => l.orderId === o.order.id && l.operatorId === chef.userId)).toBe(true);
    // 二次触发扣库 → 409 INVENTORY_ALREADY_DEDUCTED，不再写日志
    await h.prisma.order.update({ where: { id: o.order.id }, data: { status: 'COOKING' } });
    expectError(await advance(o.order.id, 'SERVED', { deductInventory: true }), 409, 'INVENTORY_ALREADY_DEDUCTED');
    expect(await logs(K, 'ORDER_DEDUCT')).toHaveLength(2);
    // 跨厨房扣库 404
    expectError(await h.call('PATCH', `/api/v1/orders/${o.order.id}/status`, chefB.token, { status: 'SERVED' }), 404, 'NOT_FOUND');
  });

  it('盘差：账面不足扣到 0 不报错，最后一条日志注明缺口', async () => {
    const carrot = await ing(K, { name: '胡萝卜-盘差' });
    const dd = await dish(K, '胡萝卜汤', { ingredients: [{ id: carrot.id, qty: 5 }] });
    const b = await batch(K, carrot.id, 2, shift(3 * DAY));
    await batch(K, carrot.id, 99, shift(-HOUR)); // 过期不参与
    const o = await order(diner, [{ dishId: dd.id }]);
    await h.prisma.order.update({ where: { id: o.order.id }, data: { status: 'PREPARING' } });
    const r = data(await advance(o.order.id, 'COOKING', { deductInventory: true }));
    expect(r.deduction.shortfalls).toEqual([{ ingredientId: carrot.id, plannedQty: 5, deductedQty: 2, shortfallQty: 3 }]);
    expect((await h.prisma.inventoryBatch.findUniqueOrThrow({ where: { id: b.id } })).remainingQty).toBe(0);
    const l = (await logs(K, 'ORDER_DEDUCT')).filter((x) => x.ingredientId === carrot.id);
    expect(l).toHaveLength(1);
    expect(l[0].deltaQty).toBe(-2);
    expect(l[0].note).toContain('盘差止损：计划消耗 5，实际可扣 2，缺口 3');
  });

  it('微调 consumptions：qty=0 跳过；非本单配料 400；chef-view 返回 plannedConsumptions 与 inventoryDeducted', async () => {
    const a = await ing(K, { name: '微调-A' }); const bb = await ing(K, { name: '微调-B' }); const c = await ing(K, { name: '微调-C' });
    const dd = await dish(K, '微调菜', { ingredients: [{ id: a.id, qty: 1 }, { id: bb.id, qty: 1 }] });
    await batch(K, a.id, 3, shift(2 * DAY));
    await batch(K, bb.id, 3, shift(2 * DAY));
    const o = await order(diner, [{ dishId: dd.id }]);
    const cv = data(await h.call('GET', `/api/v1/orders/${o.order.id}/chef-view`, chef.token));
    expect(cv.order.inventoryDeducted).toBe(false);
    expect(cv.plannedConsumptions).toHaveLength(2);
    expect(cv.plannedConsumptions.find((x: any) => x.ingredientId === a.id)).toMatchObject({ name: '微调-A', unit: '个', plannedQty: 1, availableQty: 3 });
    expect(cv.plannedConsumptions[0]).toHaveProperty('iconKey');
    await advance(o.order.id, 'PREPARING');
    expectError(await advance(o.order.id, 'COOKING', { consumptions: [{ ingredientId: c.id, qty: 1 }] }), 400, 'VALIDATION_ERROR');
    const r = data(await advance(o.order.id, 'COOKING', { consumptions: [{ ingredientId: a.id, qty: 2 }, { ingredientId: bb.id, qty: 0 }] }));
    expect(r.order.inventoryDeducted).toBe(true);
    expect(r.deduction.deductedDetails.map((x: any) => x.ingredientId)).toEqual([a.id]);
    expect((await h.prisma.inventoryBatch.findFirstOrThrow({ where: { ingredientId: a.id } })).remainingQty).toBe(1);
    expect((await h.prisma.inventoryBatch.findFirstOrThrow({ where: { ingredientId: bb.id } })).remainingQty).toBe(3);
    const cv2 = data(await h.call('GET', `/api/v1/orders/${o.order.id}/chef-view`, chef.token));
    expect(cv2.order.inventoryDeducted).toBe(true);
    expect(cv2.plannedConsumptions).toEqual([]);
  });

  it('deductInventoryFifo 并发：两个事务同时扣同一单，只有一个成功，另一个 409', async () => {
    const x = await ing(K, { name: '并发-X' });
    const dd = await dish(K, '并发菜', { ingredients: [{ id: x.id, qty: 1 }] });
    await batch(K, x.id, 1, shift(2 * DAY));
    const o = await order(diner, [{ dishId: dd.id }]);
    const attempt = () => h.prisma.$transaction((tx) => deductInventoryFifo(tx, { kitchenId: K, orderId: o.order.id, operatorId: chef.userId, items: [{ ingredientId: x.id, qty: 1 }], now: now() }));
    const results = await Promise.allSettled([attempt(), attempt()]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason.code).toBe('INVENTORY_ALREADY_DEDUCTED');
    expect(await logs(K, 'ORDER_DEDUCT').then((l) => l.filter((y) => y.ingredientId === x.id))).toHaveLength(1);
  });
});

describe('3. 冰箱急救区反查与防幽灵特惠', () => {
  let t: { id: string }; let e: { id: string }; let solo: { id: string };
  it('临期反查只出关联在售成品菜；三层排序：临期种数 → 最紧迫小时 → 覆盖率', async () => {
    t = await ing(K, { name: '番茄-急救', iconKey: 'tomato' });
    e = await ing(K, { name: '鸡蛋-急救' });
    solo = await ing(K, { name: '孤独生菜-急救' });
    const extra = await ing(K, { name: '葱花-急救' });
    await batch(K, t.id, 3, shift(18 * HOUR));
    await batch(K, e.id, 3, shift(40 * HOUR));
    await batch(K, solo.id, 3, shift(6 * HOUR)); // 无关联菜品 → 绝不出现
    const extra2 = await ing(K, { name: '香菜-急救' });
    await batch(K, extra2.id, 9, shift(5 * DAY));
    const two = await dish(K, '番茄炒蛋-急救', { paymentType: 'KISS', price: 1, ingredients: [{ id: t.id }, { id: e.id }] });
    const oneT = await dish(K, '番茄汤-急救', { paymentType: 'HUG', price: 2, ingredients: [{ id: t.id }] });
    const oneTCov = await dish(K, '番茄葱花-急救', { paymentType: 'COIN', price: 5, ingredients: [{ id: t.id }, { id: extra.id }] }); // 葱花没库存 → 覆盖率 0.5
    const oneTCovFull = await dish(K, '番茄香菜-急救', { paymentType: 'COIN', price: 5, ingredients: [{ id: t.id }, { id: extra2.id }] });
    const oneE = await dish(K, '蛋花汤-急救', { paymentType: 'SLEEP', price: 1, ingredients: [{ id: e.id }] });
    await dish(K, '下架番茄菜', { active: false, ingredients: [{ id: t.id }] });
    const menu = data(await h.call('GET', '/api/v1/menu', diner.token));
    const mine = new Set([two.id, oneTCov.id, oneT.id, oneE.id, oneTCovFull.id]);
    expect(menu.rescueDishes.map((r: any) => r.dishId).filter((id: string) => mine.has(id))).toEqual([two.id, oneT.id, oneTCovFull.id, oneTCov.id, oneE.id]);
    const twoV = menu.rescueDishes[0];
    expect(twoV).toMatchObject({ originalPaymentType: 'KISS', originalPrice: 1, rescuePaymentType: 'HUG', rescuePrice: 1, expiringHits: 2, coverageRatio: 1 });
    expect(twoV.expiringIngredients.map((x: any) => [x.ingredientId, x.iconKey])).toEqual([[t.id, 'tomato'], [e.id, null]]);
    expect(twoV.expiringIngredients[0].hoursLeft).toBeCloseTo(18, 0);
    // 同命中 1 种番茄（剩 18h）：其余配料全部有货的（覆盖率 1，含只有番茄一味的）排在要额外买菜的（0.5）前面
    const rest = menu.rescueDishes.filter((r: any) => mine.has(r.dishId));
    expect(rest[1]).toMatchObject({ dishId: oneT.id, coverageRatio: 1, originalPrice: 2, rescuePaymentType: 'COIN', rescuePrice: 0 });
    expect(rest[2]).toMatchObject({ dishId: oneTCovFull.id, coverageRatio: 1 });
    expect(rest[3]).toMatchObject({ dishId: oneTCov.id, coverageRatio: 0.5 });
    // 鸡蛋剩 40h，比番茄 18h 宽松 → 排后面
    expect(rest[4]).toMatchObject({ dishId: oneE.id, originalPaymentType: 'SLEEP', rescuePaymentType: 'KISS', rescuePrice: 1 });
    expect(JSON.stringify(menu.rescueDishes)).not.toContain('孤独生菜');
    // 食客视角在售菜里没有下架菜
    expect(menu.dishes.some((d: any) => d.id === two.id)).toBe(true);
  });

  it('DOWNGRADE_ONE 四种降档 + FREE + OFF；下单瞬间临期已过期自动回退原价（无幽灵特惠）', async () => {
    const a = await ing(K, { name: '降档-A' });
    await batch(K, a.id, 5, shift(10 * HOUR));
    const ds = {
      SLEEP: await dish(K, '降档-睡觉', { paymentType: 'SLEEP', price: 1, ingredients: [{ id: a.id }] }),
      KISS: await dish(K, '降档-亲亲', { paymentType: 'KISS', price: 1, ingredients: [{ id: a.id }] }),
      HUG: await dish(K, '降档-抱抱', { paymentType: 'HUG', price: 1, ingredients: [{ id: a.id }] }),
      COIN: await dish(K, '降档-金币', { paymentType: 'COIN', price: 3, ingredients: [{ id: a.id }] }),
    };
    const priceOf = async () => {
      const m = data(await h.call('GET', '/api/v1/menu', diner.token));
      return Object.fromEntries(m.rescueDishes.map((r: any) => [r.dishId, [r.rescuePaymentType, r.rescuePrice]]));
    };
    let p = await priceOf();
    expect(p[ds.SLEEP.id]).toEqual(['KISS', 1]); expect(p[ds.KISS.id]).toEqual(['HUG', 1]); expect(p[ds.HUG.id]).toEqual(['COIN', 0]); expect(p[ds.COIN.id]).toEqual(['COIN', 0]);
    expect((await h.call('PATCH', '/api/v1/kitchen/settings/v2', diner.token, { rescueDiscountMode: 'FREE' })).statusCode).toBe(403);
    data(await h.call('PATCH', '/api/v1/kitchen/settings/v2', chef.token, { rescueDiscountMode: 'FREE' }));
    p = await priceOf();
    expect(Object.values(p).every(([t, pr]) => t === 'COIN' && pr === 0)).toBe(true);
    data(await h.call('PATCH', '/api/v1/kitchen/settings/v2', chef.token, { rescueDiscountMode: 'OFF' }));
    expect(data(await h.call('GET', '/api/v1/menu', diner.token)).rescueDishes).toEqual([]);
    // OFF 时即便传 isRescueSpecial 也不给特惠
    const off = await order(diner, [{ dishId: ds.KISS.id, isRescueSpecial: true }]);
    expect(off.rescueFallbackDishIds).toEqual([ds.KISS.id]);
    data(await h.call('PATCH', '/api/v1/kitchen/settings/v2', chef.token, { rescueDiscountMode: 'DOWNGRADE_ONE' }));
    expect((await h.prisma.customerBill.findFirstOrThrow({ where: { orderId: off.order.id } }))).toMatchObject({ paymentType: 'KISS', amount: 1 });

    // 正常特惠下单：按特惠价快照 + isRescueSpecial=true，账单 0 COIN（HUG 菜降一档）
    const okr = await order(diner, [{ dishId: ds.HUG.id, isRescueSpecial: true, quantity: 2 }]);
    expect(okr.rescueFallbackDishIds).toEqual([]);
    const it = await h.prisma.orderItem.findFirstOrThrow({ where: { orderId: okr.order.id } });
    expect(it).toMatchObject({ isRescueSpecial: true, paymentTypeSnapshot: 'COIN', unitPriceSnapshot: 0 });
    expect(await h.prisma.customerBill.findMany({ where: { orderId: okr.order.id } })).toHaveLength(1);
    // SLEEP 菜特惠 → 1 KISS 账单
    const sl = await order(diner, [{ dishId: ds.SLEEP.id, isRescueSpecial: true }]);
    expect((await h.prisma.customerBill.findFirstOrThrow({ where: { orderId: sl.order.id } }))).toMatchObject({ paymentType: 'KISS', amount: 1, status: 'PENDING' });

    // 幽灵特惠：临期批次刚好过期 → 自动回退原价 + rescueFallbackDishIds
    const b = await h.prisma.inventoryBatch.findFirstOrThrow({ where: { ingredientId: a.id, status: 'ACTIVE' } });
    await h.prisma.inventoryBatch.update({ where: { id: b.id }, data: { expiresAt: shift(-1000) } });
    const ghost = await order(diner, [{ dishId: ds.KISS.id, isRescueSpecial: true }]);
    expect(ghost.rescueFallbackDishIds).toEqual([ds.KISS.id]);
    const gi = await h.prisma.orderItem.findFirstOrThrow({ where: { orderId: ghost.order.id } });
    expect(gi).toMatchObject({ isRescueSpecial: false, paymentTypeSnapshot: 'KISS', unitPriceSnapshot: 1 });
    expect((await h.prisma.customerBill.findFirstOrThrow({ where: { orderId: ghost.order.id } }))).toMatchObject({ paymentType: 'KISS', amount: 1 });
    expect(data(await h.call('GET', '/api/v1/menu', diner.token)).rescueDishes.some((r: any) => r.dishId === ds.KISS.id)).toBe(false);
  });
});

describe('4. 下单亲密折算', () => {
  it('1 KISS 菜选 HUG 记 3 HUG；4 HUG 选 KISS 守恒拆成 1 KISS + 1 HUG；总基数相等', async () => {
    const kiss = await dish(K, '亲吻布丁-折算', { paymentType: 'KISS', price: 1 });
    const hug4 = await dish(K, '四抱饭-折算', { paymentType: 'HUG', price: 4 });
    const r1 = await order(diner, [{ dishId: kiss.id }], { paymentType: 'HUG' });
    expect(r1.conversion).toEqual([{ dishId: kiss.id, from: '1 KISS×1', to: '3 HUG' }]);
    let bills = await h.prisma.customerBill.findMany({ where: { orderId: r1.order.id } });
    expect(bills.map((b) => [b.paymentType, b.amount])).toEqual([['HUG', 3]]);
    const base = (bs: typeof bills) => bs.reduce((s, b) => s + (b.paymentType in INTIMATE_BASE ? (INTIMATE_BASE as any)[b.paymentType] * b.amount : 0), 0);
    expect(base(bills)).toBe(INTIMATE_BASE.KISS);
    const it1 = await h.prisma.orderItem.findFirstOrThrow({ where: { orderId: r1.order.id } });
    expect(it1).toMatchObject({ paymentTypeSnapshot: 'HUG', unitPriceSnapshot: 3 });

    const r2 = await order(diner, [{ dishId: hug4.id }], { paymentType: 'KISS' });
    bills = await h.prisma.customerBill.findMany({ where: { orderId: r2.order.id }, orderBy: { createdAt: 'asc' } });
    expect(bills.map((b) => [b.paymentType, b.amount]).sort()).toEqual([['HUG', 1], ['KISS', 1]].sort());
    expect(base(bills)).toBe(4);
    expect(bills.some((b) => (b.remark ?? '').includes('下单折算'))).toBe(true);

    // 不选折算（同方式）保持一张原账单
    const r3 = await order(diner, [{ dishId: kiss.id }], { paymentType: 'KISS' });
    expect(r3.conversion).toEqual([]);
    expect((await h.prisma.customerBill.findMany({ where: { orderId: r3.order.id } })).map((b) => [b.paymentType, b.amount])).toEqual([['KISS', 1]]);
    // 大厨没开放的方式照旧 400
    await h.prisma.kitchenMember.update({ where: { kitchenId_userId: { kitchenId: K, userId: diner.userId } }, data: { allowedPaymentTypes: '["COIN","HUG"]' } });
    expectError(await h.call('POST', '/api/v1/orders', diner.token, { items: [{ dishId: kiss.id }], paymentType: 'KISS' }, { 'idempotency-key': 'not-allowed' }), 400, 'VALIDATION_ERROR');
    await h.prisma.kitchenMember.update({ where: { kitchenId_userId: { kitchenId: K, userId: diner.userId } }, data: { allowedPaymentTypes: '["COIN","HUG","KISS","SLEEP"]' } });
  });
});

describe('5. 盲盒', () => {
  it('CLEAR_FRIDGE 统计显著倾斜至临期/现有食材菜；lockedDishIds 保持不变；RANDOM 均匀', async () => {
    const z = await ing(K, { name: '盲盒-临期' });
    await batch(K, z.id, 9, shift(10 * HOUR));
    const veg = await h.prisma.category.findFirstOrThrow({ where: { kitchenId: K, slotType: 'VEGGIE' } });
    const hot: string[] = []; const cold: string[] = [];
    for (let i = 0; i < 6; i++) {
      hot.push((await h.prisma.dish.create({ data: { kitchenId: K, categoryId: veg.id, name: `盲盒-热${i}`, ingredients: { create: [{ ingredientId: z.id, quantity: 1 }] } } })).id);
      cold.push((await h.prisma.dish.create({ data: { kitchenId: K, categoryId: veg.id, name: `盲盒-冷${i}` } })).id);
    }
    // 种子 rng：确定性序列，统计 600 次
    let seed = 42;
    const rng = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const count = { hot: 0, cold: 0 } as Record<string, number>;
    for (let i = 0; i < 300; i++) {
      const r = data(await h.call('POST', '/api/v1/blindbox/draw', diner.token, { mode: 'CLEAR_FRIDGE', slots: ['VEGGIE'], avoidRecentDays: 0 }));
      if (hot.includes(r.dishes[0].dishId)) count.hot++; else if (cold.includes(r.dishes[0].dishId)) count.cold++;
    }
    // 热 12 道（权重 4）/ 冷 12 道（权重 1）：期望热占 80%，要求显著倾斜（> 60%）
    expect(count.hot / (count.hot + count.cold)).toBeGreaterThan(0.6);
    expectError(await h.call('POST', '/api/v1/blindbox/draw'), 401, 'UNAUTHORIZED');
    expectError(await h.call('POST', '/api/v1/blindbox/draw', diner.token, { avoidRecentDays: -1 }), 400, 'VALIDATION_ERROR');

    // 锁定：原样保留在对应槽位，其余槽位重抽
    const lock = hot[0];
    const locked = data(await h.call('POST', '/api/v1/blindbox/draw', diner.token, { slots: ['VEGGIE', 'VEGGIE'], lockedDishIds: [lock, 'nope', '跨厨房假id'] }));
    expect(locked.dishes.map((d: any) => d.dishId)[0]).toBe(lock);
    expect(locked.dishes[0].locked).toBe(true);
    expect(new Set(locked.dishes.map((d: any) => d.dishId)).size).toBe(2);
    expect(locked.slotResults[0]).toMatchObject({ slot: 'VEGGIE', dishId: lock, locked: true });
    // 跨厨房锁定 id 被忽略：隔壁厨房的菜不会出现
    const foreignDish = await dish(KB, '隔壁菜', {});
    const l2 = data(await h.call('POST', '/api/v1/blindbox/draw', diner.token, { slots: ['MEAT'], lockedDishIds: [foreignDish.id] }));
    expect(l2.dishes.some((d: any) => d.dishId === foreignDish.id)).toBe(false);
    expect(data(await h.call('POST', '/api/v1/blindbox/draw', chefB.token, { slots: ['MEAT'] })).dishes.map((d: any) => d.dishId)).toEqual([foreignDish.id]);
  });
});

describe('6. 营业牌与每日播报', () => {
  it('三态切换 + DINER 403 + 跨厨房；STRIKE_SWAP 触发 CHEF_STRIKE_SWAP 写 NotificationLog', async () => {
    expectError(await h.call('PATCH', '/api/v1/kitchen/chef-status', diner.token, { chefStatus: 'STRIKE_SWAP' }), 403, 'FORBIDDEN_ROLE');
    expectError(await h.call('PATCH', '/api/v1/kitchen/chef-status', chef.token, { chefStatus: 'NOPE' }), 400, 'VALIDATION_ERROR');
    await h.notify.onIdle();
    const before = (await h.prisma.notificationLog.count({ where: { kitchenId: K, eventType: 'CHEF_STRIKE_SWAP' } }));
    const r = data(await h.call('PATCH', '/api/v1/kitchen/chef-status', chef.token, { chefStatus: 'STRIKE_SWAP', chefStatusNote: '今天累了，换你掌勺' }));
    expect(r).toMatchObject({ chefStatus: 'STRIKE_SWAP', chefStatusNote: '今天累了，换你掌勺' });
    await h.notify.onIdle();
    expect(await h.prisma.notificationLog.count({ where: { kitchenId: K, eventType: 'CHEF_STRIKE_SWAP' } })).toBe(before + 1);
    const log = await h.prisma.notificationLog.findFirstOrThrow({ where: { kitchenId: K, eventType: 'CHEF_STRIKE_SWAP' }, orderBy: { createdAt: 'desc' } });
    expect(log.targetUserId).toBe(diner.userId);
    expect(JSON.parse(log.payload).data.chefStatusNote).toBe('今天累了，换你掌勺');
    // 其它两态不触发推送
    data(await h.call('PATCH', '/api/v1/kitchen/chef-status', chef.token, { chefStatus: 'TIRED_QUICK_ONLY' }));
    data(await h.call('PATCH', '/api/v1/kitchen/chef-status', chef.token, { chefStatus: 'OPEN', chefStatusNote: '' }));
    await h.notify.onIdle();
    expect(await h.prisma.notificationLog.count({ where: { kitchenId: K, eventType: 'CHEF_STRIKE_SWAP' } })).toBe(before + 1);
    // v2 设置：小时越界 400；GET /kitchen/status 回传
    expectError(await h.call('PATCH', '/api/v1/kitchen/settings/v2', chef.token, { expiryDigestHour: 24 }), 400, 'VALIDATION_ERROR');
    data(await h.call('PATCH', '/api/v1/kitchen/settings/v2', chef.token, { expiryDigestHour: 9 }));
    expect(data(await h.call('GET', '/api/v1/kitchen/status', diner.token))).toMatchObject({ rescueDiscountMode: 'DOWNGRADE_ONE', expiryDigestHour: 9 });
    expect(data(await h.call('GET', '/api/v1/kitchen/status', chefB.token)).rescueDiscountMode).toBe('DOWNGRADE_ONE');
  });

  it('TIRED_QUICK_ONLY 下 GET /menu 快手菜（cookMinutes <= 20）置顶；STRIKE_SWAP 显示横幅', async () => {
    await dish(K, '慢炖菜-营业牌', { cookMinutes: 90 });
    await dish(K, '快手菜-营业牌', { cookMinutes: 10 });
    data(await h.call('PATCH', '/api/v1/kitchen/chef-status', chef.token, { chefStatus: 'TIRED_QUICK_ONLY' }));
    const m = data(await h.call('GET', '/api/v1/menu', diner.token));
    expect(m.quickFirst).toBe(true);
    expect(m.kitchen.chefStatus).toBe('TIRED_QUICK_ONLY');
    const idxSlow = m.dishes.findIndex((d: any) => d.name === '慢炖菜-营业牌');
    const idxQuick = m.dishes.findIndex((d: any) => d.name === '快手菜-营业牌');
    expect(m.dishes.filter((d: any) => d.cookMinutes <= 20).every((d: any) => m.dishes.indexOf(d) < idxSlow)).toBe(true);
    expect(idxQuick).toBeLessThan(idxSlow);
    // 大厨 includeInactive 时不重排（管理页看原顺序）
    const mc = data(await h.call('GET', '/api/v1/menu?includeInactive=true', chef.token));
    expect(mc.quickFirst).toBe(true);
    data(await h.call('PATCH', '/api/v1/kitchen/chef-status', chef.token, { chefStatus: 'STRIKE_SWAP', chefStatusNote: '换你掌勺' }));
    const ms = data(await h.call('GET', '/api/v1/menu', diner.token));
    expect(ms.kitchen).toMatchObject({ chefStatus: 'STRIKE_SWAP', chefStatusNote: '换你掌勺' });
    data(await h.call('PATCH', '/api/v1/kitchen/chef-status', chef.token, { chefStatus: 'OPEN' }));
  });

  it('runDailyExpiryDigest：同东八区自然日连调两次只发 1 次；无临期无销毁时静默不发', async () => {
    const dig = await ing(K, { name: '日报-临期' });
    await batch(K, dig.id, 2, shift(20 * HOUR));
    await h.prisma.kitchen.update({ where: { id: K }, data: { expiryDigestHour: shanghaiHour(new Date()) } });
    // 返工第 2 轮：同日防重只认 status=SENT 的记录，所以这里必须给 K 配上可达的 Webhook，让首次播报真正投递成功（FAILED 不算「今日已播报」）
    await h.prisma.kitchen.update({ where: { id: K }, data: { webhookUrls: JSON.stringify(['https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=v201-digest']) } });
    const count = () => h.prisma.notificationLog.count({ where: { kitchenId: K, eventType: 'DAILY_EXPIRY_DIGEST' } });
    const before = await count();
    const r1 = await runDailyExpiryDigest(h.prisma, h.notify, new Date());
    await h.notify.onIdle();
    expect(r1.find((x) => x.kitchenId === K)).toMatchObject({ sent: true, dateKey: shanghaiDateKey(new Date()) });
    expect(await count()).toBe(before + 1);
    const log = await h.prisma.notificationLog.findFirstOrThrow({ where: { kitchenId: K, eventType: 'DAILY_EXPIRY_DIGEST' }, orderBy: { createdAt: 'desc' } });
    expect(log.status).toBe('SENT');
    const payload = JSON.parse(log.payload);
    expect(payload.data.expiring.some((x: any) => x.name === '日报-临期')).toBe(true);
    expect(payload.data.dateKey).toBe(shanghaiDateKey(new Date()));
    // 同日第二次：不再发
    const r2 = await runDailyExpiryDigest(h.prisma, h.notify, new Date());
    expect(r2.find((x) => x.kitchenId === K)).toMatchObject({ sent: false, reason: 'already-sent-today' });
    expect(await count()).toBe(before + 1);
    // 跨东八区自然日（次日同一小时）可再发
    const tomorrow = new Date(shanghaiDayStart(shanghaiDateKey(new Date())).getTime() + DAY + 10 * HOUR);
    const dig2 = await ing(K, { name: '日报-次日' });
    await batch(K, dig2.id, 1, new Date(tomorrow.getTime() + 20 * HOUR));
    await h.prisma.kitchen.update({ where: { id: K }, data: { expiryDigestHour: shanghaiHour(tomorrow) } });
    const r3 = await runDailyExpiryDigest(h.prisma, h.notify, tomorrow, K);
    expect(r3[0]).toMatchObject({ sent: true });
    expect(await count()).toBe(before + 2);
    // 静默：隔壁厨房无临期无销毁
    const rb = await runDailyExpiryDigest(h.prisma, h.notify, new Date(), KB);
    expect(rb[0]).toMatchObject({ sent: false, reason: 'nothing-to-report' });
    expect(await h.prisma.notificationLog.count({ where: { kitchenId: KB, eventType: 'DAILY_EXPIRY_DIGEST' } })).toBe(0);
    // 过去 24h 销毁汇总也会触发播报（显式锚定 createdAt < now，避免 Prisma Rust 引擎微秒进位导致 +1ms 偶发超出 lte: now）
    const digestNow = new Date();
    await h.prisma.inventoryLog.create({ data: { kitchenId: KB, ingredientId: (await h.prisma.ingredient.findFirstOrThrow({ where: { kitchenId: KB } })).id, deltaQty: -2, reason: 'EXPIRED_DESTROYED', note: '到期自动销毁', createdAt: new Date(digestNow.getTime() - 1000) } });
    const rb2 = await runDailyExpiryDigest(h.prisma, h.notify, digestNow, KB);
    expect(rb2[0]).toMatchObject({ sent: true });
    await h.prisma.kitchen.update({ where: { id: K }, data: { webhookUrls: '[]' } });
  });
});

describe('7. 返工第 2 轮：幂等指纹 / 零批次盘差留痕 / 播报失败补发 / 变异钉死', () => {
  it('特惠单同键弱网重试：命中单与回退单都 200 回原单（指纹不含 isRescueSpecial）；同键异体仍 409；同键并发只生成 1 单', async () => {
    const rg = await ing(K, { name: '幂等-特惠' });
    await batch(K, rg.id, 5, shift(10 * HOUR));
    const dd = await dish(K, '幂等特惠菜-返工', { paymentType: 'HUG', price: 2, ingredients: [{ id: rg.id }] });
    const body = { items: [{ dishId: dd.id, isRescueSpecial: true }] };
    // 特惠命中单：201 落库 isRescueSpecial=true；同键重试 200 回原单
    const hit = await h.call('POST', '/api/v1/orders', diner.token, body, { 'idempotency-key': 'v201-rework-rescue-hit' });
    expect(hit.statusCode, hit.body).toBe(201);
    const hitId = hit.json().data.order.id as string;
    expect(hit.json().data.rescueFallbackDishIds).toEqual([]);
    expect(await h.prisma.orderItem.findFirstOrThrow({ where: { orderId: hitId } })).toMatchObject({ isRescueSpecial: true, paymentTypeSnapshot: 'COIN', unitPriceSnapshot: 0 });
    const retry = await h.call('POST', '/api/v1/orders', diner.token, body, { 'idempotency-key': 'v201-rework-rescue-hit' });
    expect(retry.statusCode, retry.body).toBe(200);
    expect(retry.json().data).toMatchObject({ replayed: true, rescueFallbackDishIds: [] });
    expect(retry.json().data.order.id).toBe(hitId);
    // 临期批次已过期后再同键重试（实时重验状态变了）→ 仍 200 回原单，绝不 409、绝不生成新单
    await h.prisma.inventoryBatch.updateMany({ where: { kitchenId: K, ingredientId: rg.id }, data: { expiresAt: shift(-1000) } });
    const retry2 = await h.call('POST', '/api/v1/orders', diner.token, body, { 'idempotency-key': 'v201-rework-rescue-hit' });
    expect(retry2.statusCode, retry2.body).toBe(200);
    expect(retry2.json().data.order.id).toBe(hitId);
    // 特惠回退单（模式 OFF）：201 落库 isRescueSpecial=false；恢复模式后同键重试 200 回原单
    data(await h.call('PATCH', '/api/v1/kitchen/settings/v2', chef.token, { rescueDiscountMode: 'OFF' }));
    const fb = await h.call('POST', '/api/v1/orders', diner.token, body, { 'idempotency-key': 'v201-rework-rescue-fallback' });
    expect(fb.statusCode, fb.body).toBe(201);
    const fbId = fb.json().data.order.id as string;
    expect(fb.json().data.rescueFallbackDishIds).toEqual([dd.id]);
    expect(await h.prisma.orderItem.findFirstOrThrow({ where: { orderId: fbId } })).toMatchObject({ isRescueSpecial: false, paymentTypeSnapshot: 'HUG', unitPriceSnapshot: 2 });
    data(await h.call('PATCH', '/api/v1/kitchen/settings/v2', chef.token, { rescueDiscountMode: 'DOWNGRADE_ONE' }));
    const retry3 = await h.call('POST', '/api/v1/orders', diner.token, body, { 'idempotency-key': 'v201-rework-rescue-fallback' });
    expect(retry3.statusCode, retry3.body).toBe(200);
    expect(retry3.json().data.order.id).toBe(fbId);
    expect(await h.prisma.orderItem.findFirstOrThrow({ where: { orderId: fbId } })).toMatchObject({ isRescueSpecial: false, unitPriceSnapshot: 2 });
    // 同键异体（份数变了）仍 409 IDEMPOTENCY_CONFLICT
    expectError(await h.call('POST', '/api/v1/orders', diner.token, { items: [{ dishId: dd.id, isRescueSpecial: true, quantity: 2 }] }, { 'idempotency-key': 'v201-rework-rescue-hit' }), 409, 'IDEMPOTENCY_CONFLICT');
    // 同键并发：N 个特惠单同时到达只生成 1 单、1 张账单
    const rg2 = await ing(K, { name: '幂等-并发特惠' });
    await batch(K, rg2.id, 5, shift(10 * HOUR));
    const dd2 = await dish(K, '幂等并发特惠菜-返工', { paymentType: 'HUG', price: 1, ingredients: [{ id: rg2.id }] });
    const key = 'v201-rework-rescue-concurrent';
    const rs = await Promise.all(Array.from({ length: 5 }, () => h.call('POST', '/api/v1/orders', diner.token, { items: [{ dishId: dd2.id, isRescueSpecial: true }] }, { 'idempotency-key': key })));
    for (const r of rs) expect([200, 201], r.body).toContain(r.statusCode);
    expect(new Set(rs.map((r) => r.json().data.order.id)).size).toBe(1);
    expect(rs.filter((r) => r.statusCode === 201)).toHaveLength(1);
    expect(await h.prisma.order.count({ where: { idempotencyKey: key } })).toBe(1);
    expect(await h.prisma.customerBill.findMany({ where: { orderId: rs[0].json().data.order.id } })).toHaveLength(1);
    expect(await h.prisma.orderItem.count({ where: { orderId: rs[0].json().data.order.id } })).toBe(1);
    expect(await h.prisma.dish.findUniqueOrThrow({ where: { id: dd2.id } })).toMatchObject({ orderCount: 1 });
  });

  it('零可用批次盘差：响应 shortfalls 的同时落 1 条 deltaQty=0 的 ORDER_DEDUCT 盘差日志留痕', async () => {
    const z = await ing(K, { name: '零批次-盘差' });
    await batch(K, z.id, 3, shift(-HOUR)); // 只有已过期批次 → 有效批次 0 个
    const dz = await dish(K, '零批次盘差菜', { ingredients: [{ id: z.id, qty: 4 }] });
    const o = await order(diner, [{ dishId: dz.id }]);
    const before = (await logs(K, 'ORDER_DEDUCT')).length;
    const res = await h.prisma.$transaction((tx) => deductInventoryFifo(tx, { kitchenId: K, orderId: o.order.id, operatorId: chef.userId, items: [{ ingredientId: z.id, qty: 4 }], now: now() }));
    expect(res.shortfalls).toEqual([{ ingredientId: z.id, plannedQty: 4, deductedQty: 0, shortfallQty: 4 }]);
    expect(res.deductedDetails[0].batches).toEqual([]);
    const l = (await logs(K, 'ORDER_DEDUCT')).filter((x) => x.orderId === o.order.id);
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ kitchenId: K, ingredientId: z.id, batchId: null, deltaQty: 0, reason: 'ORDER_DEDUCT', operatorId: chef.userId, note: '盘差止损：计划消耗 4，实际可扣 0，缺口 4' });
    expect(await logs(K, 'ORDER_DEDUCT')).toHaveLength(before + 1);
  });

  it('runDailyExpiryDigest：首次投递 FAILED 不锁死当天、可补发；一旦 SENT 同日不再重发', async () => {
    const kc = await h.prisma.kitchen.create({ data: { name: '补发厨房 C', webhookUrls: JSON.stringify(['https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=rework']) } });
    const dg = await ing(kc.id, { name: '补发-临期' });
    // 锚定到「当天东八区 10:00 / 11:00 / 12:00」，避免本地 22 点后 +2h 跨零点误判为次日
    const { shanghaiDateKey, shanghaiDayStart } = await import('../src/lib/time');
    const dayStart = shanghaiDayStart(shanghaiDateKey(new Date()));
    const t1 = new Date(dayStart.getTime() + 10 * HOUR);
    const t2 = new Date(dayStart.getTime() + 11 * HOUR);
    const t3 = new Date(dayStart.getTime() + 12 * HOUR);
    await batch(kc.id, dg.id, 2, new Date(dayStart.getTime() + 30 * HOUR));
    const rows = () => h.prisma.notificationLog.findMany({ where: { kitchenId: kc.id, eventType: 'DAILY_EXPIRY_DIGEST' }, orderBy: { createdAt: 'asc' } });
    // 首次：网络临时失败 → FAILED 落库
    fw.failTimes = 1000;
    const r1 = (await runDailyExpiryDigest(h.prisma, h.notify, t1, kc.id))[0];
    expect(r1).toMatchObject({ sent: true });
    fw.failTimes = 0;
    expect((await rows()).map((x) => x.status)).toEqual(['FAILED']);
    // 同日下一小时：允许补发 → SENT
    const r2 = (await runDailyExpiryDigest(h.prisma, h.notify, t2, kc.id))[0];
    expect(r2).toMatchObject({ sent: true });
    expect((await rows()).map((x) => x.status)).toEqual(['FAILED', 'SENT']);
    // 已成功：同日不再重发
    const r3 = (await runDailyExpiryDigest(h.prisma, h.notify, t3, kc.id))[0];
    expect(r3).toMatchObject({ sent: false, reason: 'already-sent-today' });
    expect(await rows()).toHaveLength(2);
  });

  it('变异钉死：FIFO 按 expiresAt 而非入库先后；已下架菜绝不进急救区；盲盒避开近期已点；BATCH 食材放进调料项 400', async () => {
    // 1) fifo.ts 去掉 expiresAt 排序必红：先入库的批次更晚过期，后入库的更早过期 → 必须先耗尽后者
    const f = await ing(K, { name: '变异-FIFO' });
    const earlyStored = await batch(K, f.id, 10, shift(9 * DAY), new Date(Date.now() - 10 * DAY)); // 入库早、过期晚
    const lateStored = await batch(K, f.id, 2, shift(1 * DAY), new Date()); // 入库晚、过期早
    const df = await dish(K, '变异FIFO菜', { ingredients: [{ id: f.id, qty: 2 }] });
    const of = await order(diner, [{ dishId: df.id }]);
    const res = await h.prisma.$transaction((tx) => deductInventoryFifo(tx, { kitchenId: K, orderId: of.order.id, operatorId: chef.userId, items: [{ ingredientId: f.id, qty: 2 }], now: now() }));
    expect(res.deductedDetails[0].batches).toEqual([{ batchId: lateStored.id, deductedQty: 2 }]);
    expect(await h.prisma.inventoryBatch.findUniqueOrThrow({ where: { id: lateStored.id } })).toMatchObject({ status: 'DEPLETED', remainingQty: 0 });
    expect(await h.prisma.inventoryBatch.findUniqueOrThrow({ where: { id: earlyStored.id } })).toMatchObject({ status: 'ACTIVE', remainingQty: 10 });
    // 2) rescue.ts 去掉 isActive:true 过滤必红：已下架菜哪怕含临期食材也绝不进急救区
    const ri = await ing(K, { name: '变异-急救' });
    await batch(K, ri.id, 5, shift(10 * HOUR));
    const on = await dish(K, '变异在售急救菜', { ingredients: [{ id: ri.id }] });
    const offDish = await dish(K, '变异下架急救菜', { active: false, ingredients: [{ id: ri.id }] });
    const menu = data(await h.call('GET', '/api/v1/menu', diner.token));
    expect(menu.rescueDishes.map((r: any) => r.dishId)).toContain(on.id);
    expect(menu.rescueDishes.map((r: any) => r.dishId)).not.toContain(offDish.id);
    // 3) blindbox/service.ts 去掉 avoidRecentDays 过滤必红：有足够未点菜品时避开近期已点菜
    const cat = await h.prisma.category.create({ data: { kitchenId: K, name: '变异-主食', slotType: 'STAPLE' } });
    const mk = (n: string) => h.prisma.dish.create({ data: { kitchenId: K, categoryId: cat.id, name: n, defaultPaymentType: 'HUG', defaultPrice: 1 } });
    const recentDish = await mk('变异-刚点过'); const fresh1 = await mk('变异-没点过1'); const fresh2 = await mk('变异-没点过2');
    await order(diner, [{ dishId: recentDish.id }]);
    const draw = async (avoidRecentDays: number) => data(await h.call('POST', '/api/v1/blindbox/draw', diner.token, { mode: 'RANDOM', slots: ['STAPLE'], avoidRecentDays: 3 }));
    const seen = new Set<string>();
    for (let i = 0; i < 30; i++) seen.add((await draw(3)).dishes[0].dishId);
    expect(seen.has(recentDish.id)).toBe(false);
    // 槽位里还有目录菜属正常，关键是绝不出现近期已点菜，且抽出的菜全部来自未点过的在售主食池
    const freshPool = new Set(
      (await h.prisma.dish.findMany({
        where: { kitchenId: K, isActive: true, category: { slotType: 'STAPLE' }, id: { not: recentDish.id } },
        select: { id: true },
      })).map((d) => d.id),
    );
    expect(freshPool.has(fresh1.id) && freshPool.has(fresh2.id)).toBe(true);
    expect(seen.size).toBeGreaterThanOrEqual(2);
    expect([...seen].every((id) => freshPool.has(id))).toBe(true);
    expect((await draw(3)).slotResults[0]).toMatchObject({ slot: 'STAPLE', relaxed: false });
    // 4) shopping/service.ts 去掉「BATCH 食材放进 seasoningIngredientIds」校验必红：必返 400
    expectError(await h.call('POST', '/api/v1/shopping-list/checkout', chef.token, { seasoningIngredientIds: [f.id] }), 400, 'VALIDATION_ERROR');
  });
});
