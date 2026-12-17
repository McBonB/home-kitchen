/**
 * v2-02：亲密货币 3:1 换算（MERGE_UP / SPLIT_DOWN / PARTIAL_COMPLETE）+ GET /bills 扩展 + 小票纯布局。
 * 覆盖：守恒、找零、COIN 拒绝、不足 400、防自销账 403、第三人 403、跨厨房 404、并发双转不印钱。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES, INTIMATE_BASE } from '../../shared/constants';
import { assertBaseConserved, computeConvertibleSummary, computeIntimateBase, formatEquivalent, isIntimateType } from '../src/modules/bill/conversion';
import { data, expectError, setupHarness, type Harness, type Joined } from './helpers';

let h: Harness;
let chef: Joined; // 收账大厨 B
let diner: Joined; // 食客 A（欠 B）；每个用例换一个新食客，避免账单累计互相干扰
let third: Joined; // 第三人 C
let K2: string; // 另一个厨房
let K: string;
let dishKiss: string;
let dishHug: string; // 拥抱定价的菜：1 份 = 1 HUG
const conv = (token: string, payload: unknown) => h.call('POST', '/api/v1/bills/convert', token, payload as never);

let seq = 0;
/** 每个用例换一个全新的欠账人（同一厨房），账单互不累计。 */
const fresh = async () => {
  diner = await h.joined(`cv-diner-${++seq}`, 'DINER');
  return diner;
};
type NewBill = { paymentType?: string; amount?: number; status?: string; dinerId?: string; creditorChefId?: string | null; orderId?: string | null; kitchenId?: string };
/** 直接造一条账单（默认：A 欠 B，PENDING，本厨房） */
const mk = (b: NewBill = {}) => h.prisma.customerBill.create({ data: { kitchenId: b.kitchenId ?? K, dinerId: b.dinerId ?? diner.userId, creditorChefId: b.creditorChefId === undefined ? chef.userId : b.creditorChefId, paymentType: b.paymentType ?? 'HUG', amount: b.amount ?? 1, status: b.status ?? 'PENDING', orderId: b.orderId ?? null } });
const bill = (id: string) => h.prisma.customerBill.findUniqueOrThrow({ where: { id } });
const pendingBase = async (dinerId = diner.userId) => computeIntimateBase(await h.prisma.customerBill.findMany({ where: { kitchenId: K, dinerId, status: 'PENDING', paymentType: { in: ['HUG', 'KISS', 'SLEEP'] } } }));
/** 下单并把订单推进到指定状态（PENDING 为只下单）；返回订单与其待核销账单 */
async function orderTo(status: 'PENDING' | 'PREPARING' | 'COOKING' | 'SERVED', items: Array<{ dishId: string; quantity?: number }>, paymentType: string, who: Joined = diner, by: Joined = chef) {
  const o = (await h.call('POST', '/api/v1/orders', who.token, { items, paymentType })).json().data.order;
  for (const st of ['PREPARING', 'COOKING', 'SERVED'].slice(0, ['PREPARING', 'COOKING', 'SERVED'].indexOf(status) + 1)) {
    const r = await h.call('PATCH', `/api/v1/orders/${o.id}/status`, by.token, { status: st });
    expect(r.statusCode, r.body).toBe(200);
  }
  const b = await h.prisma.customerBill.findFirstOrThrow({ where: { orderId: o.id, status: 'PENDING' } });
  const final = await h.prisma.order.findUniqueOrThrow({ where: { id: o.id } });
  return { order: final, bill: b };
}
/** 待核销 + 已完成的亲密基数（部分核销后守恒口径） */
const activeBase = (dinerId: string) => h.prisma.customerBill.findMany({ where: { kitchenId: K, dinerId, status: { in: ['PENDING', 'COMPLETED'] }, paymentType: { in: ['HUG', 'KISS', 'SLEEP'] } } }).then(computeIntimateBase);
const advance = async (orderId: string, status: string, by: Joined = chef) => {
  const r = await h.call('PATCH', `/api/v1/orders/${orderId}/status`, by.token, { status });
  expect(r.statusCode, r.body).toBe(200);
};
const asRole = async (who: Joined, role: 'CHEF' | 'DINER') => {
  const r = await h.call('PATCH', '/api/v1/auth/role', who.token, { role });
  expect(r.statusCode, r.body).toBe(200);
};

beforeAll(async () => {
  h = await setupHarness();
  chef = await h.joined('cv-chef', 'CHEF');
  diner = await h.joined('cv-diner', 'DINER');
  third = await h.joined('cv-third', 'DINER');
  K = chef.kitchenId;
  K2 = (await h.prisma.kitchen.create({ data: { name: '隔壁厨房', isDefault: false } })).id;
  const cat = await h.prisma.category.findFirstOrThrow({ where: { kitchenId: K } });
  dishKiss = (await h.prisma.dish.create({ data: { kitchenId: K, categoryId: cat.id, name: '亲吻布丁', defaultPaymentType: 'KISS', defaultPrice: 1 } })).id;
  dishHug = (await h.prisma.dish.create({ data: { kitchenId: K, categoryId: cat.id, name: '拥抱布丁', defaultPaymentType: 'HUG', defaultPrice: 1 } })).id;
});

afterAll(async () => {
  await h.cleanup();
});

describe('纯计算模块 conversion.ts', () => {
  it('isIntimateType：HUG/KISS/SLEEP 为真，COIN 与任意字符串恒为 false', () => {
    expect(isIntimateType('HUG')).toBe(true);
    expect(isIntimateType('KISS')).toBe(true);
    expect(isIntimateType('SLEEP')).toBe(true);
    expect(isIntimateType('COIN')).toBe(false);
    expect(isIntimateType('coin')).toBe(false);
    expect(isIntimateType('')).toBe(false);
  });

  it('computeIntimateBase：HUG=1 / KISS=3 / SLEEP=9；COIN、未知类型、非正整数抛内部错误', () => {
    expect(INTIMATE_BASE).toEqual({ HUG: 1, KISS: 3, SLEEP: 9 });
    expect(computeIntimateBase([{ paymentType: 'HUG', amount: 3 }])).toBe(3);
    expect(computeIntimateBase([{ paymentType: 'KISS', amount: 2 }, { paymentType: 'HUG', amount: 1 }, { paymentType: 'SLEEP', amount: 1 }])).toBe(16);
    for (const bad of [[{ paymentType: 'COIN', amount: 1 }], [{ paymentType: 'HUG', amount: 0 }], [{ paymentType: 'HUG', amount: -1 }], [{ paymentType: 'HUG', amount: 1.5 }], [{ paymentType: 'XXX', amount: 1 }]]) {
      expect(() => computeIntimateBase(bad)).toThrowError(expect.objectContaining({ code: ERROR_CODES.INTERNAL_ERROR }));
    }
  });

  it('assertBaseConserved：相等返回基数；不等抛内部保护错误', () => {
    expect(assertBaseConserved([{ paymentType: 'HUG', amount: 3 }], [{ paymentType: 'KISS', amount: 1 }])).toBe(3);
    expect(() => assertBaseConserved([{ paymentType: 'HUG', amount: 3 }], [{ paymentType: 'KISS', amount: 2 }])).toThrowError(/不守恒/);
    expect(() => assertBaseConserved([{ paymentType: 'SLEEP', amount: 1 }], [{ paymentType: 'COIN', amount: 9 }])).toThrowError(/COIN|不是亲密货币/);
  });

  it('computeConvertibleSummary：按欠账人汇总可合成次数与折合文案；COIN 忽略', () => {
    const s = computeConvertibleSummary([
      { dinerId: 'a', paymentType: 'HUG', amount: 2 }, { dinerId: 'a', paymentType: 'HUG', amount: 1 }, { dinerId: 'a', paymentType: 'KISS', amount: 1 }, { dinerId: 'a', paymentType: 'COIN', amount: 99 },
      { dinerId: 'b', paymentType: 'KISS', amount: 3 }, { dinerId: 'b', paymentType: 'SLEEP', amount: 1 },
    ]);
    const a = s.find((x) => x.dinerId === 'a')!;
    expect(a).toMatchObject({ hug: 3, kiss: 1, sleep: 0, base: 6, canMergeHugToKiss: true, canMergeKissToSleep: false, mergeHugToKissCount: 1, equivalentText: '折合 2 亲吻' });
    const b = s.find((x) => x.dinerId === 'b')!;
    expect(b).toMatchObject({ hug: 0, kiss: 3, sleep: 1, base: 18, canMergeHugToKiss: false, canMergeKissToSleep: true, mergeKissToSleepCount: 1, equivalentText: '折合 2 睡觉' });
    expect(computeConvertibleSummary([{ dinerId: 'a', paymentType: 'HUG', amount: 2 }])[0]).toMatchObject({ canMergeHugToKiss: false, equivalentText: '折合 2 拥抱' });
    expect(computeConvertibleSummary([])).toEqual([]);
    expect(formatEquivalent(15)).toBe('折合 1 睡觉 + 2 亲吻');
    expect(formatEquivalent(0)).toBe('不欠啦');
  });
});

describe('MERGE_UP 合成升级', () => {
  it('3 条 1 HUG → 1 KISS；原账单全 CONVERTED、留痕、守恒', async () => {
    await fresh();
    const src = await Promise.all([mk(), mk(), mk()]);
    const before = await pendingBase();
    const r = await conv(chef.token, { action: 'MERGE_UP', dinerId: diner.userId, fromType: 'HUG' });
    expect(r.statusCode, r.body).toBe(200);
    const d = r.json().data;
    expect(d.action).toBe('MERGE_UP');
    expect(d.sourceBillIds.sort()).toEqual(src.map((b) => b.id).sort());
    expect(d.bills).toHaveLength(1);
    expect(d.bills[0]).toMatchObject({ paymentType: 'KISS', amount: 1, status: 'PENDING', dinerId: diner.userId, creditorChefId: chef.userId, orderId: null });
    expect(d.targetBillIds).toEqual([d.bills[0].id]);
    for (const b of src) expect((await bill(b.id)).status).toBe('CONVERTED');
    const log = await h.prisma.billConversion.findUniqueOrThrow({ where: { id: d.conversionId } });
    expect(log).toMatchObject({ kitchenId: K, operatorChefId: chef.userId, action: 'MERGE_UP' });
    expect(JSON.parse(log.sourceBillIds).sort()).toEqual(d.sourceBillIds.sort());
    expect(JSON.parse(log.targetBillIds)).toEqual(d.targetBillIds);
    expect(await pendingBase()).toBe(before); // 100% 守恒
  });

  it('1 条 4 HUG → 1 KISS + 找零 1 HUG；targetCount=2 时 7 HUG → 2 KISS + 1 HUG', async () => {
    await fresh();
    // 订单已开饭（绝对终态）后才允许换算；直接把该订单账单改成 4 HUG
    const { order: o, bill: four0 } = await orderTo('SERVED', [{ dishId: dishKiss }], 'HUG');
    const four = await h.prisma.customerBill.update({ where: { id: four0.id }, data: { amount: 4 } });
    const before = await pendingBase();
    const r = await conv(chef.token, { action: 'MERGE_UP', dinerId: diner.userId, fromType: 'HUG' });
    expect(r.statusCode, r.body).toBe(200);
    const d = r.json().data;
    expect((await bill(four.id)).status).toBe('CONVERTED');
    expect(d.bills.map((b: any) => [b.paymentType, b.amount, b.orderId])).toEqual([['KISS', 1, o.id], ['HUG', 1, o.id]]);
    expect(await pendingBase()).toBe(before);

    const seven = await mk({ amount: 7 });
    const before2 = await pendingBase();
    const r2 = await conv(chef.token, { action: 'MERGE_UP', dinerId: diner.userId, fromType: 'HUG', targetCount: 2 });
    expect(r2.statusCode, r2.body).toBe(200);
    // 之前找零的 1 HUG 按 createdAt ASC 先被凑进去：7 + 1 = 8 → 2 KISS（6）+ 找零 2 HUG
    expect(r2.json().data.bills.map((b: any) => [b.paymentType, b.amount])).toEqual([['KISS', 2], ['HUG', 2]]);
    expect((await bill(seven.id)).status).toBe('CONVERTED');
    expect(await pendingBase()).toBe(before2);
  });

  it('3 条 1 KISS → 1 SLEEP；按 createdAt ASC 凑单；可指定 billIds', async () => {
    await fresh();
    const src = await Promise.all([mk({ paymentType: 'KISS' }), mk({ paymentType: 'KISS' }), mk({ paymentType: 'KISS' })]);
    const before = await pendingBase();
    const kissBefore = await pendingBase();
    const r = await conv(chef.token, { action: 'MERGE_UP', dinerId: diner.userId, fromType: 'KISS' });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().data.bills).toMatchObject([{ paymentType: 'SLEEP', amount: 1, status: 'PENDING' }]);
    expect(await pendingBase()).toBe(kissBefore);

    // 指定 billIds：只动被点名的
    const picked = await mk({ paymentType: 'KISS' });
    const keeper = await mk({ paymentType: 'KISS' });
    const other = await mk({ paymentType: 'KISS' });
    const r2 = await conv(chef.token, { action: 'MERGE_UP', dinerId: diner.userId, fromType: 'KISS', billIds: [picked.id, keeper.id, other.id] });
    expect(r2.statusCode, r2.body).toBe(200);
    expect(r2.json().data.sourceBillIds.sort()).toEqual([picked.id, keeper.id, other.id].sort());
    expect((await bill(picked.id)).status).toBe('CONVERTED');
    expect(await pendingBase()).toBe(kissBefore + 9); // 新建 3 KISS 合成 1 SLEEP：+9 来自新建的账单，换算本身守恒
  });

  it('不足 3 → 400 INSUFFICIENT_PENDING_BILLS，账单分毫不动；COIN 账单点名凑单 400；参数非法 400', async () => {
    await fresh();
    await mk({ paymentType: 'HUG' });
    await mk({ paymentType: 'HUG' });
    const base0 = await pendingBase();
    const conv0 = await h.prisma.billConversion.count();
    const r = await conv(chef.token, { action: 'MERGE_UP', dinerId: diner.userId, fromType: 'HUG' });
    expectError(r, 400, 'INSUFFICIENT_PENDING_BILLS');
    expect(await pendingBase()).toBe(base0);
    expect(await h.prisma.billConversion.count()).toBe(conv0);
    // 3 个刚好够，但 targetCount=2 要 6 个 → 不足
    await mk({ paymentType: 'HUG' });
    expectError(await conv(chef.token, { action: 'MERGE_UP', dinerId: diner.userId, fromType: 'HUG', targetCount: 2 }), 400, 'INSUFFICIENT_PENDING_BILLS');
    await mk({ paymentType: 'HUG' });
    const coin = await mk({ paymentType: 'COIN', status: 'COMPLETED' });
    const twoHug = await Promise.all([mk({ dinerId: diner.userId }), mk({ dinerId: diner.userId })]);
    expectError(await conv(chef.token, { action: 'MERGE_UP', dinerId: diner.userId, fromType: 'HUG', billIds: [coin.id, ...twoHug.map((b) => b.id)] }), 400, 'VALIDATION_ERROR');
    expect((await bill(coin.id)).status).toBe('COMPLETED');
    expectError(await conv(chef.token, { action: 'MERGE_UP', dinerId: diner.userId, fromType: 'COIN' }), 400, 'VALIDATION_ERROR');
    expectError(await conv(chef.token, { action: 'MERGE_UP', dinerId: diner.userId, fromType: 'HUG', targetCount: 0 }), 400, 'VALIDATION_ERROR');
    expectError(await conv(chef.token, { action: 'MERGE_UP', dinerId: diner.userId, fromType: 'HUG', extra: 1 }), 400, 'VALIDATION_ERROR');
    expectError(await conv(chef.token, { action: 'NOPE' }), 400, 'VALIDATION_ERROR');
    // 点名不存在的账单 404
    expectError(await conv(chef.token, { action: 'MERGE_UP', dinerId: diner.userId, fromType: 'HUG', billIds: ['no-such-bill'] }), 404, 'NOT_FOUND');
  });

  it('跨欠账人 / 他人债主的账单绝不纳入：第三人 C 的应收不参与 B 的合成', async () => {
    await fresh();
    // C 是债主、A 欠 C 的账单
    const c1 = await mk({ creditorChefId: third.userId });
    const c2 = await mk({ creditorChefId: third.userId });
    const c3 = await mk({ creditorChefId: third.userId });
    const r = await conv(chef.token, { action: 'MERGE_UP', dinerId: diner.userId, fromType: 'HUG', billIds: [c1.id, c2.id, c3.id] });
    expectError(r, 403, 'FORBIDDEN_ROLE');
    for (const c of [c1, c2, c3]) expect((await bill(c.id)).status).toBe('PENDING');
  });
});

describe('SPLIT_DOWN 向下拆分', () => {
  it('1 SLEEP → 3 KISS；2 SLEEP 拆 1 个 → 3 KISS + 1 SLEEP；1 KISS → 3 HUG', async () => {
    await fresh();
    const s1 = await mk({ paymentType: 'SLEEP' });
    const before = await pendingBase();
    const r = await conv(chef.token, { action: 'SPLIT_DOWN', billId: s1.id });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().data).toMatchObject({ action: 'SPLIT_DOWN', sourceBillIds: [s1.id], base: 9 });
    expect(r.json().data.bills).toMatchObject([{ paymentType: 'KISS', amount: 3, status: 'PENDING', dinerId: diner.userId, creditorChefId: chef.userId }]);
    expect((await bill(s1.id)).status).toBe('CONVERTED');
    const log = await h.prisma.billConversion.findFirstOrThrow({ where: { operatorChefId: chef.userId, action: 'SPLIT_DOWN' }, orderBy: { createdAt: 'desc' } });
    expect(JSON.parse(log.sourceBillIds)).toEqual([s1.id]);

    const s2 = await mk({ paymentType: 'SLEEP', amount: 2 });
    const before2 = await pendingBase();
    const r2 = await conv(chef.token, { action: 'SPLIT_DOWN', billId: s2.id });
    expect(r2.statusCode, r2.body).toBe(200);
    expect(r2.json().data.bills.map((b: any) => [b.paymentType, b.amount])).toEqual([['KISS', 3], ['SLEEP', 1]]);
    expect(await pendingBase()).toBe(before2);
    const k1 = await mk({ paymentType: 'KISS' });
    const before3 = await pendingBase();
    const r3 = await conv(chef.token, { action: 'SPLIT_DOWN', billId: k1.id });
    expect(r3.json().data.bills).toMatchObject([{ paymentType: 'HUG', amount: 3 }]);
    expect(await pendingBase()).toBe(before3);
  });

  it('HUG / COIN 向下拆分 400；splitCount 越界 400；非 PENDING 400；跨厨房 404', async () => {
    await fresh();
    const hug = await mk();
    expectError(await conv(chef.token, { action: 'SPLIT_DOWN', billId: hug.id }), 400, 'VALIDATION_ERROR');
    const coin = await mk({ paymentType: 'COIN' });
    expectError(await conv(chef.token, { action: 'SPLIT_DOWN', billId: coin.id }), 400, 'VALIDATION_ERROR');
    const sl = await mk({ paymentType: 'SLEEP' });
    expectError(await conv(chef.token, { action: 'SPLIT_DOWN', billId: sl.id, splitCount: 2 }), 400, 'VALIDATION_ERROR');
    expectError(await conv(chef.token, { action: 'SPLIT_DOWN', billId: sl.id, splitCount: 0 }), 400, 'VALIDATION_ERROR');
    expect((await bill(sl.id)).status).toBe('PENDING');
    const done = await mk({ paymentType: 'SLEEP', status: 'COMPLETED' });
    expectError(await conv(chef.token, { action: 'SPLIT_DOWN', billId: done.id }), 400, 'VALIDATION_ERROR');
    expectError(await conv(chef.token, { action: 'SPLIT_DOWN', billId: 'nope' }), 404, 'NOT_FOUND');
  });
});

describe('PARTIAL_COMPLETE 部分核销', () => {
  it('amount=3 的 HUG 部分核销 1 → 1 COMPLETED（带 completedByChefId/completedAt）+ 2 PENDING；守恒', async () => {
    await fresh();
    const b = await mk({ amount: 3 });
    const before = await pendingBase();
    const r = await conv(chef.token, { action: 'PARTIAL_COMPLETE', billId: b.id, completeAmount: 1 });
    expect(r.statusCode, r.body).toBe(200);
    const d = r.json().data;
    expect(d.sourceBillIds).toEqual([b.id]);
    expect(d.bills.map((x: any) => [x.amount, x.status])).toEqual([[1, 'COMPLETED'], [2, 'PENDING']]);
    expect(d.bills[0]).toMatchObject({ paymentType: 'HUG', completedByChefId: chef.userId, dinerId: diner.userId, creditorChefId: chef.userId });
    expect(d.bills[0].completedAt).toBeTruthy();
    expect((await bill(b.id)).status).toBe('CONVERTED');
    const log = await h.prisma.billConversion.findUniqueOrThrow({ where: { id: d.conversionId } });
    expect(log.action).toBe('PARTIAL_COMPLETE');
    expect(JSON.parse(log.targetBillIds)).toEqual(d.targetBillIds);
    // 已完成的部分不再计入待核销；守恒按「待核销 + 已完成」口径
    const active = await h.prisma.customerBill.findMany({ where: { kitchenId: K, dinerId: diner.userId, status: { in: ['PENDING', 'COMPLETED'] }, paymentType: { in: ['HUG', 'KISS', 'SLEEP'] } } });
    expect(computeIntimateBase(active)).toBe(before); // 1 已完成 + 2 待核销 = 原 3 HUG
  });

  it('completeAmount >= bill.amount / <= 0 / 小数 400；amount=1 的账单 400；COIN 400；已完成账单 400', async () => {
    await fresh();
    const b = await mk({ amount: 3 });
    expectError(await conv(chef.token, { action: 'PARTIAL_COMPLETE', billId: b.id, completeAmount: 3 }), 400, 'VALIDATION_ERROR');
    expectError(await conv(chef.token, { action: 'PARTIAL_COMPLETE', billId: b.id, completeAmount: 0 }), 400, 'VALIDATION_ERROR');
    expectError(await conv(chef.token, { action: 'PARTIAL_COMPLETE', billId: b.id, completeAmount: 1.5 }), 400, 'VALIDATION_ERROR');
    expect((await bill(b.id)).status).toBe('PENDING');
    const one = await mk();
    expectError(await conv(chef.token, { action: 'PARTIAL_COMPLETE', billId: one.id, completeAmount: 1 }), 400, 'VALIDATION_ERROR');
    const coin = await mk({ paymentType: 'COIN', amount: 5 });
    expectError(await conv(chef.token, { action: 'PARTIAL_COMPLETE', billId: coin.id, completeAmount: 1 }), 400, 'VALIDATION_ERROR');
    const done = await mk({ amount: 2, status: 'COMPLETED' });
    expectError(await conv(chef.token, { action: 'PARTIAL_COMPLETE', billId: done.id, completeAmount: 1 }), 400, 'VALIDATION_ERROR');
    expectError(await conv(chef.token, { action: 'PARTIAL_COMPLETE', billId: 'nope', completeAmount: 1 }), 404, 'NOT_FOUND');
  });
});

describe('换算锁（第 3 轮收紧）：仅无订单或订单 SERVED（已开饭）可合成 / 拆分 / 部分核销；PENDING / PREPARING / COOKING 一律 400', () => {
  const LOCK_MSG = '订单已开饭后才可合成/拆分/部分核销账单';
  const flags = async (id: string) => {
    const rec = data(await h.call('GET', '/api/v1/bills?view=receivable', chef.token));
    return { item: rec.items.find((b: any) => b.id === id), rec };
  };
  /** 三种动作打同一条订单账单：全部 400 VALIDATION_ERROR、文案为换算锁、账单分毫不动、无留痕 */
  const expectAllLocked = async (billId: string, dinerId: string, paymentType: string) => {
    const conv0 = await h.prisma.billConversion.count();
    for (const payload of [
      { action: 'SPLIT_DOWN', billId },
      { action: 'PARTIAL_COMPLETE', billId, completeAmount: 1 },
      { action: 'MERGE_UP', dinerId, fromType: paymentType, billIds: [billId] },
    ]) {
      const r = await conv(chef.token, payload);
      expectError(r, 400, 'VALIDATION_ERROR');
      expect(r.json().error.message).toBe(LOCK_MSG);
    }
    // 自动凑单同样不从这条账单里挑 → 400，且点明是没开饭
    const auto = await conv(chef.token, { action: 'MERGE_UP', dinerId, fromType: paymentType });
    expect(auto.statusCode, auto.body).toBe(400);
    expect(auto.json().error.message).toContain(LOCK_MSG);
    expect((await bill(billId)).status).toBe('PENDING');
    expect(await h.prisma.billConversion.count()).toBe(conv0);
    // GET /bills 同步：不给拆 / 不给部分核销、给出锁定原因、不计入可合成
    const { item, rec } = await flags(billId);
    expect(item).toMatchObject({ canSplit: false, canPartialComplete: false, convertLockedReason: LOCK_MSG });
    expect(rec.convertibleByDiner.some((c: any) => c.dinerId === dinerId)).toBe(false);
  };
  /** 5 亲吻的订单账单（可拆、可部分核销、拆出的 3 拥抱可合成） */
  const kissOrder = async (status: 'PENDING' | 'PREPARING' | 'COOKING' | 'SERVED', who: Joined) => orderTo(status, [{ dishId: dishKiss, quantity: 5 }], 'KISS', who);
  /** 推到 SERVED 后：拆分 → 部分核销 → 合成 全部 200 且「待核销 + 已完成」基数守恒；返回每步账单供 GET 标志断言 */
  const expectAllUnlocked = async (o: { id: string }, k: { id: string }, who: Joined) => {
    const { item, rec } = await flags(k.id);
    expect(item).toMatchObject({ canSplit: true, canPartialComplete: true, convertLockedReason: null, orderStatus: 'SERVED' });
    expect(rec.convertibleByDiner.find((c: any) => c.dinerId === who.userId)).toMatchObject({ kiss: 5, canMergeKissToSleep: true });
    const before = await activeBase(who.userId);
    const split = await conv(chef.token, { action: 'SPLIT_DOWN', billId: k.id });
    expect(split.statusCode, split.body).toBe(200);
    const [hug3, kiss2] = split.json().data.bills;
    expect([hug3, kiss2].map((b: any) => [b.paymentType, b.amount, b.orderId, b.status])).toEqual([['HUG', 3, o.id, 'PENDING'], ['KISS', 4, o.id, 'PENDING']]);
    expect(await activeBase(who.userId)).toBe(before);
    expect((await flags(kiss2.id)).item).toMatchObject({ canSplit: true, canPartialComplete: true, convertLockedReason: null }); // 新账单继承 SERVED 订单 → 仍解锁
    const part = await conv(chef.token, { action: 'PARTIAL_COMPLETE', billId: kiss2.id, completeAmount: 3 });
    expect(part.statusCode, part.body).toBe(200);
    expect(part.json().data.bills.map((b: any) => [b.paymentType, b.amount, b.orderId, b.status])).toEqual([['KISS', 3, o.id, 'COMPLETED'], ['KISS', 1, o.id, 'PENDING']]);
    expect(await activeBase(who.userId)).toBe(before);
    const merge = await conv(chef.token, { action: 'MERGE_UP', dinerId: who.userId, fromType: 'HUG' });
    expect(merge.statusCode, merge.body).toBe(200);
    expect(merge.json().data.bills.map((b: any) => [b.paymentType, b.amount, b.orderId, b.remark])).toEqual([['KISS', 1, o.id, '由 1 条拥抱账单合成']]);
    expect((await bill(hug3.id)).status).toBe('CONVERTED');
    expect(await activeBase(who.userId)).toBe(before); // 1 已完成 + 其余待核销 = 15 = 原 5 KISS
    expect((await bill(k.id)).status).toBe('CONVERTED');
    return part.json().data.bills;
  };

  it('PENDING（未接单）订单的账单：三类动作 + 自动凑单全部 400；GET /bills 标志同步锁定', async () => {
    await fresh();
    // 未接单时债主为空本身就会 400（见下方用例）；这里把债主补成 B（等价于事后改派），只为单独验证换算锁对 PENDING 同样生效
    const { order: o, bill: k } = await kissOrder('PENDING', diner);
    await h.prisma.customerBill.update({ where: { id: k.id }, data: { creditorChefId: chef.userId } });
    expect(o.status).toBe('PENDING');
    await expectAllLocked(k.id, diner.userId, 'KISS');
  });

  it('PREPARING（备菜中）订单的账单：三类动作 + 自动凑单全部 400；GET /bills 标志同步锁定', async () => {
    await fresh();
    const { order: o, bill: k } = await kissOrder('PREPARING', diner);
    expect(o.status).toBe('PREPARING');
    expect(k).toMatchObject({ paymentType: 'KISS', amount: 5, creditorChefId: chef.userId, status: 'PENDING' });
    await expectAllLocked(k.id, diner.userId, 'KISS');
  });

  it('COOKING（烹饪中，大厨仍可兜底取消）订单的账单：三类动作 + 自动凑单全部 400；GET /bills 标志同步锁定', async () => {
    await fresh();
    const { order: o, bill: k } = await kissOrder('COOKING', diner);
    expect(o.status).toBe('COOKING');
    await expectAllLocked(k.id, diner.userId, 'KISS');
    // 第 2 轮误放行的根源：COOKING 时大厨确实还能兜底取消 → 金额会归零，所以此刻必须不许换算
    const cancel = await h.call('PATCH', `/api/v1/orders/${o.id}/cancel`, chef.token, {});
    expect(cancel.statusCode, cancel.body).toBe(200);
    expect((await bill(k.id)).status).toBe('VOIDED');
  });

  it('推到 SERVED（已开饭）后：拆分 / 部分核销 / 合成全部 200 且守恒；大厨与食客均无法再取消或加菜；GET /bills 标志精确到金额与类型', async () => {
    await fresh();
    const { order: o, bill: k } = await kissOrder('COOKING', diner);
    await expectAllLocked(k.id, diner.userId, 'KISS'); // COOKING：仍锁
    await advance(o.id, 'SERVED');
    // 绝对终态：大厨兜底取消 → 400；食客撤单 / 加菜 → 400；账单金额从此不再变化
    const chefCancel = await h.call('PATCH', `/api/v1/orders/${o.id}/cancel`, chef.token, {});
    expectError(chefCancel, 400, 'VALIDATION_ERROR');
    expectError(await h.call('PATCH', `/api/v1/orders/${o.id}/cancel`, diner.token, {}), 400, 'VALIDATION_ERROR');
    expectError(await h.call('POST', `/api/v1/orders/${o.id}/items`, diner.token, { items: [{ dishId: dishKiss, quantity: 1 }] }), 400, 'VALIDATION_ERROR');
    expect((await h.prisma.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe('SERVED');
    expect((await bill(k.id))).toMatchObject({ status: 'PENDING', amount: 5 });
    // 三类动作全部放行、守恒
    const [doneKiss, oneKiss] = await expectAllUnlocked(o, k, diner);
    // 标志精确断言：amount = 1 → canPartialComplete 必为 false（KISS 且 SERVED → canSplit 仍为 true）
    expect(oneKiss).toMatchObject({ paymentType: 'KISS', amount: 1, status: 'PENDING' });
    const one = (await flags(oneKiss.id)).item;
    expect(one.canPartialComplete).toBe(false);
    expect(one.canSplit).toBe(true);
    // 已完成的不给再换算
    expect((await flags(doneKiss.id)).item).toMatchObject({ canSplit: false, canPartialComplete: false, convertLockedReason: null });
    // 拆出的 3 拥抱（已被合成 → CONVERTED）：换算前 HUG 不可拆、amount >= 2 且 SERVED 可部分核销 —— 用一条无订单 HUG 对照同形状
    const hug3Free = await mk({ amount: 3 });
    const hugItem = (await flags(hug3Free.id)).item;
    expect(hugItem.canSplit).toBe(false);
    expect(hugItem.canPartialComplete).toBe(true);
    expect(hugItem.convertLockedReason).toBeNull();
    // HUG 且订单未开饭 → 两项都 false 且有锁定原因
    await fresh();
    const { bill: lockedHug } = await orderTo('COOKING', [{ dishId: dishKiss, quantity: 3 }], 'HUG');
    expect((await flags(lockedHug.id)).item).toMatchObject({ paymentType: 'HUG', canSplit: false, canPartialComplete: false, convertLockedReason: LOCK_MSG });
  });

  it('无订单账单（orderId = null）：不受换算锁影响，可拆 / 可部分核销 / 可合成', async () => {
    await fresh();
    const sl = await mk({ paymentType: 'SLEEP', amount: 2 });
    const hug2 = await mk({ amount: 2 });
    const { item } = await flags(sl.id);
    expect(item).toMatchObject({ orderId: null, canSplit: true, canPartialComplete: true, convertLockedReason: null });
    expect((await flags(hug2.id)).item).toMatchObject({ orderId: null, canSplit: false, canPartialComplete: true, convertLockedReason: null });
    expect((await conv(chef.token, { action: 'PARTIAL_COMPLETE', billId: hug2.id, completeAmount: 1 })).statusCode).toBe(200);
    expect((await conv(chef.token, { action: 'SPLIT_DOWN', billId: sl.id })).statusCode).toBe(200);
  });

  it('PENDING（未接单）订单的账单债主为空 → 不许 B 合成 / 拆分（400 / 403），且不计入可合成', async () => {
    await fresh();
    const o = (await h.call('POST', '/api/v1/orders', diner.token, { items: [{ dishId: dishKiss, quantity: 4 }], paymentType: 'HUG' })).json().data.order;
    const b = await h.prisma.customerBill.findFirstOrThrow({ where: { orderId: o.id } });
    expect(b.creditorChefId).toBeNull();
    expectError(await conv(chef.token, { action: 'MERGE_UP', dinerId: diner.userId, fromType: 'HUG', billIds: [b.id] }), 403, 'FORBIDDEN_ROLE');
    expectError(await conv(chef.token, { action: 'SPLIT_DOWN', billId: b.id }), 400, 'VALIDATION_ERROR');
    expectError(await conv(chef.token, { action: 'PARTIAL_COMPLETE', billId: b.id, completeAmount: 1 }), 400, 'VALIDATION_ERROR');
    const { rec } = await flags(b.id);
    expect(rec.convertibleByDiner.some((c: any) => c.dinerId === diner.userId)).toBe(false);
    // receivable 视角里根本不是我的应收 → 不出现
    expect((await flags(b.id)).item).toBeUndefined();
  });
});

describe('改判锁（第 4 轮闭环）：已开饭 / 已取消 / 已换算的订单不可再 PATCH /orders/:id/bill', () => {
  const reassign = (orderId: string, payload: unknown, by: Joined = chef) => h.call('PATCH', `/api/v1/orders/${orderId}/bill`, by.token, payload as never);
  const allBase = (dinerId: string) => activeBase(dinerId); // 与换算守恒同口径：待核销 + 已完成
  const snapshot = async (dinerId: string) => h.prisma.customerBill.findMany({ where: { kitchenId: K, dinerId }, orderBy: { createdAt: 'asc' } }).then((bs) => bs.map((b) => [b.id, b.paymentType, b.amount, b.status, b.orderId]));
  const SERVED_MSG = '已开饭或已取消的订单不可改判支付';
  const CONVERTED_MSG = '该订单账单已参与换算，不可再改判支付';

  it('G1&G2：同一食客两单（2 HUG + 4 HUG）推到 SERVED → 跨单合成 1 KISS + 找零 3 HUG（基数 6）→ 对任一来源订单改判（原样 / 改大 / 改小）均 400 且基数纹丝不动', async () => {
    await fresh();
    const o1 = (await orderTo('SERVED', [{ dishId: dishHug, quantity: 2 }], 'HUG')).order;
    const o2 = (await orderTo('SERVED', [{ dishId: dishHug, quantity: 4 }], 'HUG')).order;
    expect(await allBase(diner.userId)).toBe(6);
    const merge = await conv(chef.token, { action: 'MERGE_UP', dinerId: diner.userId, fromType: 'HUG' });
    expect(merge.statusCode, merge.body).toBe(200);
    expect(merge.json().data.bills.map((b: any) => [b.paymentType, b.amount, b.status])).toEqual([['KISS', 1, 'PENDING'], ['HUG', 3, 'PENDING']]);
    expect(await allBase(diner.userId)).toBe(6);
    const before = await snapshot(diner.userId);
    expect(before.filter(([, , , st]) => st === 'CONVERTED').length).toBe(2);
    for (const o of [o1, o2]) {
      for (const payload of [
        { paymentType: 'HUG', amount: 2 }, // 原样
        { paymentType: 'HUG', amount: 9 }, // 改大
        { paymentType: 'HUG', amount: 1 }, // 改小
        { paymentType: 'KISS', amount: 1 }, // 换类型
      ]) {
        const r = await reassign(o.id, payload);
        expectError(r, 400, 'VALIDATION_ERROR');
        // 已开饭与已换算两把锁同时命中；开饭锁先判（更严格），两文案任一即视为封死
        expect([SERVED_MSG, CONVERTED_MSG]).toContain(r.json().error.message);
        expect(await snapshot(diner.userId)).toEqual(before);
        expect(await allBase(diner.userId)).toBe(6);
      }
      expect((await h.prisma.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe('SERVED');
    }
  });

  it('订单未开饭但名下已有 CONVERTED 账单（数据层面构造）→ 400「已参与换算」，证明换算锁独立于开饭锁生效', async () => {
    await fresh();
    const { order: p, bill: pb } = await orderTo('PREPARING', [{ dishId: dishHug, quantity: 3 }], 'HUG');
    await h.prisma.customerBill.update({ where: { id: pb.id }, data: { status: 'CONVERTED' } });
    const before = await snapshot(diner.userId);
    const r = await reassign(p.id, { paymentType: 'HUG', amount: 3 });
    expectError(r, 400, 'VALIDATION_ERROR');
    expect(r.json().error.message).toBe(CONVERTED_MSG);
    expect(await snapshot(diner.userId)).toEqual(before);
  });

  it('未换算的 SERVED 订单改判 → 400（已开饭），账单分毫不动；已取消订单同样 400', async () => {
    await fresh();
    const { order: o, bill: b } = await orderTo('SERVED', [{ dishId: dishHug, quantity: 2 }], 'HUG');
    const before = await snapshot(diner.userId);
    for (const payload of [{ paymentType: 'HUG', amount: 2 }, { paymentType: 'KISS', amount: 1 }, { paymentType: 'COIN', amount: 1 }]) {
      const r = await reassign(o.id, payload);
      expectError(r, 400, 'VALIDATION_ERROR');
      expect(r.json().error.message).toBe(SERVED_MSG);
    }
    expect(await snapshot(diner.userId)).toEqual(before);
    expect((await bill(b.id)).status).toBe('PENDING');
    expect(await allBase(diner.userId)).toBe(2);
    await fresh();
    const c = (await orderTo('PREPARING', [{ dishId: dishHug, quantity: 1 }], 'HUG')).order;
    expect((await h.call('PATCH', `/api/v1/orders/${c.id}/cancel`, chef.token, {})).statusCode).toBe(200);
    const rc = await reassign(c.id, { paymentType: 'HUG', amount: 1 });
    expectError(rc, 400, 'VALIDATION_ERROR');
    expect(rc.json().error.message).toBe(SERVED_MSG);
  });

  it('PREPARING / COOKING 订单改判仍 200（接单后、开饭前），作废旧账单、金币原子退补', async () => {
    await fresh();
    const { order: p, bill: pb } = await orderTo('PREPARING', [{ dishId: dishHug, quantity: 2 }], 'HUG');
    const r1 = await reassign(p.id, { paymentType: 'KISS', amount: 1, remark: '接单时改判' });
    expect(r1.statusCode, r1.body).toBe(200);
    expect(r1.json().data.bill).toMatchObject({ paymentType: 'KISS', amount: 1, status: 'PENDING', orderId: p.id, creditorChefId: chef.userId });
    expect((await bill(pb.id)).status).toBe('VOIDED');
    const r2 = await reassign(p.id, { paymentType: 'COIN', amount: 2 });
    expect(r2.statusCode, r2.body).toBe(200);
    await advance(p.id, 'COOKING');
    const r3 = await reassign(p.id, { paymentType: 'HUG', amount: 3 });
    expect(r3.statusCode, r3.body).toBe(200);
    expect(await allBase(diner.userId)).toBe(3);
    // 推到 SERVED 后同一单立即锁死
    await advance(p.id, 'SERVED');
    const r4 = await reassign(p.id, { paymentType: 'HUG', amount: 3 });
    expectError(r4, 400, 'VALIDATION_ERROR');
    expect(r4.json().error.message).toBe(SERVED_MSG);
    expect(await allBase(diner.userId)).toBe(3);
  });
});

describe('防自销账铁律与越权', () => {
  it('食客 A 切 CHEF 合成 / 拆分 / 部分核销自己欠 B 的账单 → 全部 403 FORBIDDEN_SELF_BILL_VERIFY，账单不动', async () => {
    await fresh();
    const src = await Promise.all([mk(), mk(), mk()]);
    const sl = await mk({ paymentType: 'SLEEP', amount: 2 });
    const hug3 = await mk({ amount: 3 });
    const snap = await h.prisma.customerBill.findMany({ where: { kitchenId: K, status: 'PENDING' } });
    await asRole(diner, 'CHEF');
    try {
      expectError(await conv(diner.token, { action: 'MERGE_UP', dinerId: diner.userId, fromType: 'HUG' }), 403, 'FORBIDDEN_SELF_BILL_VERIFY');
      expectError(await conv(diner.token, { action: 'MERGE_UP', dinerId: diner.userId, fromType: 'HUG', billIds: src.map((b) => b.id) }), 403, 'FORBIDDEN_SELF_BILL_VERIFY');
      expectError(await conv(diner.token, { action: 'SPLIT_DOWN', billId: sl.id }), 403, 'FORBIDDEN_SELF_BILL_VERIFY');
      expectError(await conv(diner.token, { action: 'PARTIAL_COMPLETE', billId: hug3.id, completeAmount: 1 }), 403, 'FORBIDDEN_SELF_BILL_VERIFY');
    } finally {
      await asRole(diner, 'DINER');
    }
    expect(await h.prisma.customerBill.findMany({ where: { kitchenId: K, status: 'PENDING' } })).toEqual(snap);
    expect(await h.prisma.billConversion.count({ where: { operatorChefId: diner.userId } })).toBe(0);
  });

  it('第三人 C（食客 403 / 切 CHEF 仍 403）尝试合成 / 拆分 / 部分核销 B 的应收', async () => {
    await fresh();
    const src = await Promise.all([mk(), mk(), mk()]);
    const sl = await mk({ paymentType: 'SLEEP' });
    const hug3 = await mk({ amount: 3 });
    expectError(await conv(third.token, { action: 'MERGE_UP', dinerId: diner.userId, fromType: 'HUG' }), 403, 'FORBIDDEN_ROLE');
    await asRole(third, 'CHEF');
    try {
      expectError(await conv(third.token, { action: 'MERGE_UP', dinerId: diner.userId, fromType: 'HUG' }), 403, 'FORBIDDEN_ROLE'); // A 的欠账债主是 B，C 伸手 → 403
      expectError(await conv(third.token, { action: 'MERGE_UP', dinerId: diner.userId, fromType: 'HUG', billIds: src.map((b) => b.id) }), 403, 'FORBIDDEN_ROLE');
      expectError(await conv(third.token, { action: 'SPLIT_DOWN', billId: sl.id }), 403, 'FORBIDDEN_ROLE');
      expectError(await conv(third.token, { action: 'PARTIAL_COMPLETE', billId: hug3.id, completeAmount: 1 }), 403, 'FORBIDDEN_ROLE');
    } finally {
      await asRole(third, 'DINER');
    }
    for (const b of [...src, sl, hug3]) expect((await bill(b.id)).status).toBe('PENDING');
    expectError(await conv(diner.token, { action: 'MERGE_UP', dinerId: diner.userId, fromType: 'HUG' }), 403, 'FORBIDDEN_ROLE'); // 食客角色无权
    expectError(await h.call('POST', '/api/v1/bills/convert', undefined, { action: 'SPLIT_DOWN', billId: sl.id }), 401, 'UNAUTHORIZED');
  });

  it('跨厨房：别的厨房里的账单（哪怕债主 ID 相同）→ 404，账单不动', async () => {
    const sl = await mk({ paymentType: 'SLEEP', kitchenId: K2 });
    const h3 = await mk({ amount: 3, kitchenId: K2 });
    const [a1, a2, a3] = await Promise.all([mk({ kitchenId: K2 }), mk({ kitchenId: K2 }), mk({ kitchenId: K2 })]);
    expectError(await conv(chef.token, { action: 'SPLIT_DOWN', billId: sl.id }), 404, 'NOT_FOUND');
    expectError(await conv(chef.token, { action: 'PARTIAL_COMPLETE', billId: h3.id, completeAmount: 1 }), 404, 'NOT_FOUND');
    expectError(await conv(chef.token, { action: 'MERGE_UP', dinerId: diner.userId, fromType: 'HUG', billIds: [a1.id, a2.id, a3.id] }), 404, 'NOT_FOUND');
    for (const b of [sl, h3, a1, a2, a3]) expect((await bill(b.id)).status).toBe('PENDING');
  });

  it('DEV_ALLOW_SELF_VERIFY=true 才放行本地单号自合成（默认关闭）', async () => {
    process.env.DEV_ALLOW_SELF_VERIFY = 'true';
    try {
      const o = (await h.call('POST', '/api/v1/orders', diner.token, { items: [{ dishId: dishKiss }], paymentType: 'HUG' })).json().data.order;
      await asRole(diner, 'CHEF');
      await h.call('PATCH', `/api/v1/orders/${o.id}/status`, diner.token, { status: 'PREPARING' }); // 自己接自己的单 → 自己是债主
      await h.call('PATCH', `/api/v1/orders/${o.id}/status`, diner.token, { status: 'COOKING' });
      await h.call('PATCH', `/api/v1/orders/${o.id}/status`, diner.token, { status: 'SERVED' }); // 订单已开饭（绝对终态）后才允许换算
      const b = await h.prisma.customerBill.findFirstOrThrow({ where: { orderId: o.id, status: 'PENDING' } });
      await h.prisma.customerBill.update({ where: { id: b.id }, data: { amount: 3 } });
      const r = await conv(diner.token, { action: 'MERGE_UP', dinerId: diner.userId, fromType: 'HUG' });
      expect(r.statusCode, r.body).toBe(200);
    } finally {
      process.env.DEV_ALLOW_SELF_VERIFY = 'false';
      await asRole(diner, 'DINER');
    }
  });
});

describe('并发双转防印钱', () => {
  it('同一组 3 条 HUG 并发两次 MERGE_UP → 恰好 1 次 200 + 1 次 409/400，总基数不膨胀', async () => {
    const solo = await h.joined('cv-racer', 'DINER');
    await Promise.all([mk({ dinerId: solo.userId }), mk({ dinerId: solo.userId }), mk({ dinerId: solo.userId })]);
    const base0 = await pendingBase(solo.userId);
    const conv0 = await h.prisma.billConversion.count({ where: { operatorChefId: chef.userId, action: 'MERGE_UP' } });
    const rs = await Promise.all([conv(chef.token, { action: 'MERGE_UP', dinerId: solo.userId, fromType: 'HUG' }), conv(chef.token, { action: 'MERGE_UP', dinerId: solo.userId, fromType: 'HUG' })]);
    const codes = rs.map((r) => r.statusCode).sort();
    expect(codes[0], JSON.stringify(rs.map((r) => r.body))).toBe(200);
    expect([400, 409]).toContain(codes[1]);
    const loser = rs.find((r) => r.statusCode !== 200)!;
    expect(['INSUFFICIENT_PENDING_BILLS', 'IDEMPOTENCY_CONFLICT']).toContain(loser.json().error.code);
    expect(await pendingBase(solo.userId)).toBe(base0);
    expect(await h.prisma.billConversion.count({ where: { operatorChefId: chef.userId, action: 'MERGE_UP' } })).toBe(conv0 + 1);
    expect(await h.prisma.customerBill.count({ where: { dinerId: solo.userId, status: 'PENDING', paymentType: 'KISS' } })).toBe(1);
  });

  it('同一笔 SLEEP 并发拆分 / 部分核销 → 仅 1 次成功，守恒', async () => {
    const solo = await h.joined('cv-racer2', 'DINER');
    const s = await mk({ dinerId: solo.userId, paymentType: 'SLEEP' });
    const base0 = await pendingBase(solo.userId);
    const rs = await Promise.all([1, 2, 3, 4, 5].map(() => conv(chef.token, { action: 'SPLIT_DOWN', billId: s.id })));
    expect(rs.filter((r) => r.statusCode === 200)).toHaveLength(1);
    // 账单状态在事务内读取（第 3 轮）：输家要么读到已 CONVERTED → 400，要么在条件更新处落空 → 409；两者都绝不印钱
    const losers = rs.filter((r) => r.statusCode !== 200);
    expect(losers).toHaveLength(4);
    for (const r of losers) expect([400, 409]).toContain(r.statusCode);
    expect(rs.filter((r) => r.statusCode === 200 || r.statusCode === 400 || r.statusCode === 409)).toHaveLength(5);
    expect(await pendingBase(solo.userId)).toBe(base0);
    const h3 = await mk({ dinerId: solo.userId, amount: 5 });
    const rs2 = await Promise.all([conv(chef.token, { action: 'PARTIAL_COMPLETE', billId: h3.id, completeAmount: 2 }), conv(chef.token, { action: 'PARTIAL_COMPLETE', billId: h3.id, completeAmount: 3 })]);
    expect(rs2.filter((r) => r.statusCode === 200)).toHaveLength(1);
    expect(rs2.filter((r) => [400, 409].includes(r.statusCode))).toHaveLength(1);
    expect(await pendingBase(solo.userId) + (await h.prisma.customerBill.aggregate({ where: { dinerId: solo.userId, status: 'COMPLETED' }, _sum: { amount: true } }))._sum.amount!).toBe(base0 + 5);
  });
});

describe('GET /bills 扩展：convertibleByDiner + receiptSummary（既有字段兼容）', () => {
  it('receivable：按欠账人给出可合成提示与小票汇总；payable 恒为 null；既有字段原样', async () => {
    await fresh();
    await Promise.all([mk({ amount: 4 }), mk({ paymentType: 'KISS', amount: 2 }), mk({ paymentType: 'COIN', amount: 3, status: 'COMPLETED' })]);
    const rec = data(await h.call('GET', '/api/v1/bills?view=receivable', chef.token));
    expect(rec.view).toBe('receivable');
    expect(Object.keys(rec.pendingSummary).sort()).toEqual(['COIN', 'HUG', 'KISS', 'SLEEP']);
    expect(rec.summary).toEqual(rec.pendingSummary);
    expect(Array.isArray(rec.items)).toBe(true);
    const me = rec.convertibleByDiner.find((c: any) => c.dinerId === diner.userId);
    expect(me).toMatchObject({ hug: expect.any(Number), kiss: expect.any(Number), sleep: expect.any(Number), canMergeHugToKiss: me.hug >= 3, canMergeKissToSleep: me.kiss >= 3, equivalentText: expect.stringMatching(/^折合 /) });
    expect(me.nickname).toBeTruthy();
    expect(rec.receiptSummary.kitchenName).toBeTruthy();
    expect(rec.receiptSummary.exportedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const d = rec.receiptSummary.diners.find((x: any) => x.dinerId === diner.userId);
    expect(d.lines.length).toBeGreaterThan(0);
    expect(d.lines[0]).toMatchObject({ paymentType: expect.stringMatching(/^(HUG|KISS|SLEEP)$/), amount: expect.any(Number) });
    expect(d.hug + d.kiss * 3 + d.sleep * 9).toBe(d.base);
    // COIN 账单绝不进小票
    expect(rec.receiptSummary.diners.every((x: any) => x.lines.every((l: any) => l.paymentType !== 'COIN'))).toBe(true);
    // 小票总折合 = 各欠账人小票行之和；且 >= 可合成提示之和（小票含未锁定订单的欠账，可合成只算已锁定）
    const rsum = rec.receiptSummary.diners.reduce((n: number, c: any) => n + c.base, 0);
    expect(rec.receiptSummary.base).toBe(rsum);
    const sum = rec.convertibleByDiner.reduce((n: number, c: any) => n + c.base, 0);
    expect(rsum).toBeGreaterThanOrEqual(sum);
    const pay = data(await h.call('GET', '/api/v1/bills?view=payable', diner.token));
    expect(pay.view).toBe('payable');
    expect(pay.convertibleByDiner).toBeNull();
    expect(pay.receiptSummary).toBeNull();
    expect(pay.items.every((b: any) => b.canVerify === false)).toBe(true);
  });
});

describe('GET /bills 小票汇总严格隔离债主与自欠', () => {
  it('我欠别人的账单（我是 diner、债主是别人）绝不进我的 convertibleByDiner / receiptSummary；DEV_ALLOW_SELF_VERIFY 才放行自欠', async () => {
    const otherChef = third; // 同厨房的另一位大厨 D（第三人 C 切大厨视角）
    // 自欠：我（B）既是债主又是欠账人（本地单号自己接自己的单）—— 债主=我所以会进 receivable 查询，必须被过滤掉
    await Promise.all([mk({ dinerId: chef.userId, creditorChefId: chef.userId }), mk({ dinerId: chef.userId, creditorChefId: chef.userId }), mk({ dinerId: chef.userId, creditorChefId: chef.userId })]);
    // 我欠 D 的 2 拥抱：债主是 D，不是我的应收
    await Promise.all([mk({ dinerId: chef.userId, creditorChefId: otherChef.userId }), mk({ dinerId: chef.userId, creditorChefId: otherChef.userId })]);
    const rec = data(await h.call('GET', '/api/v1/bills?view=receivable', chef.token));
    expect(rec.items.length).toBeGreaterThanOrEqual(3); // 自欠账单确实在 receivable 列表里（下面是被过滤而非不存在）
    expect(rec.items.filter((b: any) => b.dinerId === chef.userId).every((b: any) => b.canVerify === false && b.canSplit === false && b.canPartialComplete === false)).toBe(true);
    expect(rec.convertibleByDiner.some((c: any) => c.dinerId === chef.userId)).toBe(false);
    expect(rec.receiptSummary.diners.some((d: any) => d.dinerId === chef.userId)).toBe(false);
    // D 自己看得到自己收的（含我欠 D 的）
    const d = data(await h.call('GET', '/api/v1/bills?view=receivable', otherChef.token));
    expect(d.receiptSummary.diners.some((x: any) => x.dinerId === chef.userId)).toBe(true);
    // 本地联调开关放行自欠：B 自欠的账单才进入 B 的汇总（证明上面是被过滤而非数据不存在）
    process.env.DEV_ALLOW_SELF_VERIFY = 'true';
    try {
      const self = data(await h.call('GET', '/api/v1/bills?view=receivable', chef.token));
      expect(self.receiptSummary.diners.some((x: any) => x.dinerId === chef.userId)).toBe(true);
    } finally {
      process.env.DEV_ALLOW_SELF_VERIFY = 'false';
    }
    const again = data(await h.call('GET', '/api/v1/bills?view=receivable', chef.token));
    expect(again.receiptSummary.diners.some((x: any) => x.dinerId === chef.userId)).toBe(false);
    await asRole(otherChef, 'DINER');
  });
});

// ---------- 小票纯布局（小程序 services/receipt-canvas.ts，变量路径动态 import 不进 tsc 范围） ----------
const RECEIPT = '../../miniprogram/services/receipt-canvas';
type Layout = { width: number; height: number; empty: boolean; blocks: Array<{ type: string; x: number; y: number; w: number; h: number }> };

/** 变量路径动态 import：TS 不跟进类型，避免把 miniprogram/ 拉进 server 的 tsc 范围 */
async function loadReceipt() {
  const path = RECEIPT;
  return import(path);
}
function payload(n: number, name = '番茄炒蛋') {
  return {
    kitchenName: '老王私家小馆',
    dateText: '2026-12-18 12:00',
    equivalentText: '折合 1 睡觉 + 2 亲吻',
    diners: n === 0 ? [] : [{
      nickname: '小饭', hug: 4, kiss: 2, sleep: 1, equivalentText: '折合 1 睡觉 + 2 亲吻 + 1 拥抱',
      lines: Array.from({ length: n }, (_, i) => ({ paymentType: ['HUG', 'KISS', 'SLEEP'][i % 3] as 'HUG' | 'KISS' | 'SLEEP', amount: (i % 4) + 1, dishSummary: name, timeText: '12-18 12:00' })),
    }],
  };
}

function assertNoOverlap(l: Layout) {
  expect(Number.isFinite(l.height) && l.height > 0).toBe(true);
  let bottom = 0;
  for (const b of l.blocks) {
    expect(b.y, `${b.type} y=${b.y} < prev bottom ${bottom}`).toBeGreaterThanOrEqual(bottom);
    expect(b.h).toBeGreaterThan(0);
    expect(b.w).toBeGreaterThan(0);
    expect(b.x).toBeGreaterThanOrEqual(0);
    expect(b.x + b.w).toBeLessThanOrEqual(l.width);
    bottom = b.y + b.h;
    expect(bottom).toBeLessThanOrEqual(l.height);
  }
  return bottom;
}

describe('小票纯布局 computeReceiptLayout', () => {
  it('0 条欠账 → 空态标记；1 条 / 15 条高度递增；块坐标严格单调递增不重叠', async () => {
    const mod = await loadReceipt();
    const empty = mod.computeReceiptLayout(payload(0)) as Layout;
    expect(empty.empty).toBe(true);
    assertNoOverlap(empty);
    const one = mod.computeReceiptLayout(payload(1)) as Layout;
    const fifteen = mod.computeReceiptLayout(payload(15)) as Layout;
    expect(one.empty).toBe(false);
    expect(fifteen.empty).toBe(false);
    expect(fifteen.height).toBeGreaterThan(one.height);
    expect(fifteen.height).toBeGreaterThan(600);
    assertNoOverlap(one);
    assertNoOverlap(fifteen);
    expect(fifteen.blocks.filter((b) => b.type === 'bill').length).toBeGreaterThanOrEqual(15);
  });

  it('超长中文 + Emoji 菜名自动折行、不溢出；含 3:1 折合汇总与印章坐标', async () => {
    const mod = await loadReceipt();
    const long = `${'🥘超大份番茄炒蛋配溏心蛋与手工面'.repeat(8)}😊`;
    const l = mod.computeReceiptLayout({ ...payload(3, long), diners: payload(3, long).diners.map((d) => ({ ...d, nickname: '小'.repeat(40) })) }) as Layout;
    expect(l.empty).toBe(false);
    const bottom = assertNoOverlap(l);
    expect(bottom).toBeLessThanOrEqual(l.height);
    const bills = l.blocks.filter((b) => b.type === 'bill');
    expect(bills.some((b) => b.h > (bills[0].h || 0) * 1.5 || bills.some((x) => x.h > 40))).toBe(true); // 至少有一块被折成多行
    expect(l.blocks.some((b) => b.type === 'equivalent')).toBe(true);
    const stamp = l.blocks.find((b) => b.type === 'stamp');
    expect(stamp).toBeTruthy();
    expect(stamp!.x + stamp!.w).toBeLessThanOrEqual(l.width);
    expect(stamp!.y + stamp!.h).toBeLessThanOrEqual(l.height);
    const brief = mod.computeReceiptLayout(payload(3)) as Layout;
    expect(l.height).toBeGreaterThan(brief.height);
  });

  type BillBlock = { type: 'bill'; x: number; y: number; w: number; h: number; text: string; indent: number; itemLines: string[]; lineH: number; timeText: string; timeX: number; timeY: number };
  const dishes = {
    three: '番茄炒蛋×1、清炒时蔬×1、紫菜蛋花汤×1',
    long: `${'🥘超大份番茄炒蛋配溏心蛋与手工面'.repeat(6)}😊`,
    emoji: '😘情侣套餐×2、🤗拥抱套餐×1、😴晚安甜品×1',
    pipe: '鱼香肉丝|免辣×1、宫保鸡丁|少油|多花生×2',
  };
  /** 每一行菜名右边缘 + 8 <= timeX（同行）或时间戳独占下一行；时间戳不越界；菜名原样完整保留 */
  function assertBillNoOverlap(l: Layout, mod: any, expectDish: string) {
    const bills = l.blocks.filter((b) => b.type === 'bill') as unknown as BillBlock[];
    expect(bills.length).toBeGreaterThan(0);
    for (const b of bills) {
      expect(b.itemLines.join('')).toBe(expectDish);
      expect(b.timeText).toBe('12-18 12:00');
      expect(b.timeX + mod.estimateTextWidth(b.timeText, 10)).toBeLessThanOrEqual(b.x + b.w + 1e-6);
      const ownLine = b.timeY >= b.y + b.itemLines.length * b.lineH;
      for (const [i, ln] of b.itemLines.entries()) {
        const right = b.x + b.indent + mod.estimateTextWidth(ln, 12);
        const lineBottom = b.y + i * b.lineH + 12; // 12px 字、textBaseline=top
        const timeTop = b.timeY;
        if (lineBottom <= timeTop) {
          // 该行在时间戳之上：竖直不相交（0px 重叠）
          continue;
        }
        // 与时间戳同行：右边缘必须严格 < timeX - 8
        expect(i).toBe(b.itemLines.length - 1);
        expect(right + mod.RECEIPT_TIME_GAP).toBeLessThan(b.timeX);
        expect(right).toBeLessThan(b.timeX - 8);
        expect(right).toBeLessThanOrEqual(b.x + b.w + 1e-6);
      }
      // 时间戳左边缘必须在菜名区之内（不被挤出纸外）
      expect(b.timeX).toBeGreaterThan(b.x);
      expect(b.timeY + 10).toBeLessThanOrEqual(b.y + b.h);
    }
  }
  it('三道菜 / 超长菜名 / 带 Emoji / 含「|」菜名：菜名行与时间戳 0px 重叠，含「|」菜名原样完整保留', async () => {
    const mod = await loadReceipt();
    expect(mod.RECEIPT_TIME_GAP).toBe(8);
    for (const [name, dish] of Object.entries(dishes)) {
      const l = mod.computeReceiptLayout({ ...payload(3), diners: [{ ...payload(3).diners[0], lines: payload(3).diners[0].lines.map((ln) => ({ ...ln, dishSummary: dish })) }] }) as Layout;
      assertNoOverlap(l);
      assertBillNoOverlap(l, mod, dish);
      // 任何块的 text（抬头 / 汇总）都不再携带拼接串：只有 itemLines 里允许出现菜名自带的「|」
      for (const b of l.blocks) expect((b as { text?: string }).text ?? '').not.toContain('|');
    }
    const pipe = mod.computeReceiptLayout({ ...payload(1), diners: [{ ...payload(1).diners[0], lines: [{ ...payload(1).diners[0].lines[0], dishSummary: dishes.pipe }] }] }) as Layout;
    const head = (pipe.blocks.find((b) => b.type === 'bill') as unknown as BillBlock).text;
    expect(head.startsWith('🤗 1 拥抱')).toBe(true);
    expect(head.includes('|')).toBe(false);
    // 时间戳不再是菜名的一部分：去掉 timeText 不影响 itemLines
    const noTime = mod.computeReceiptLayout({ ...payload(2), diners: [{ ...payload(2).diners[0], lines: payload(2).diners[0].lines.map((ln) => ({ ...ln, timeText: '' })) }] }) as Layout;
    assertNoOverlap(noTime);
    expect((noTime.blocks.find((b) => b.type === 'bill') as unknown as BillBlock).itemLines.join('')).toBe('番茄炒蛋');
  });

  it('可选 measure 回调参与宽度计算（真机用 ctx.measureText）', async () => {
    const mod = await loadReceipt();
    const p = payload(2);
    const a = mod.computeReceiptLayout(p) as Layout;
    const b = mod.computeReceiptLayout(p, () => 9999) as Layout;
    expect(b.height).toBeGreaterThan(a.height); // 每个字都超宽 → 每行 1 字 → 更高
    assertNoOverlap(b);
  });
});
