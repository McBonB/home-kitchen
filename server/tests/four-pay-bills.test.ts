/**
 * v1-04 模块 C：东八区每日领币防重 / 金币赊账规则 / 成员支付方式分配 / 改判账单原子退补 / 取消退币 / 防自销账铁律 / me() 脏数据兜底。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_ALLOWED_PAYMENT_TYPES } from '../../shared/constants';
import { claimDailyCoin, refundCoins } from '../src/modules/coin/service';
import { createOrder } from '../src/modules/order/service';
import type { AuthContext } from '../src/plugins/auth';
import { shanghaiDateKey } from '../src/lib/time';
import { data, expectError, setupHarness, type Harness, type Joined } from './helpers';

let h: Harness;
let chef: Joined; // 大厨 B
let diner: Joined; // 食客 A
let third: Joined; // 第三人 C
let K: string;
let dishCoin: string; // 2 金币
let dishKiss: string; // 1 亲吻

const coin = (id: string) => h.prisma.kitchenMember.findUniqueOrThrow({ where: { kitchenId_userId: { kitchenId: K, userId: id } } }).then((m) => m.coinBalance);
const setDebt = async (allowCoinDebt: boolean) => {
  const r = await h.call('PATCH', '/api/v1/kitchen/settings/coin-debt', chef.token, { allowCoinDebt });
  expect(r.statusCode, r.body).toBe(200);
  expect(r.json().data.allowCoinDebt).toBe(allowCoinDebt);
};

beforeAll(async () => {
  h = await setupHarness();
  chef = await h.joined('fp-chef', 'CHEF');
  diner = await h.joined('fp-diner', 'DINER');
  third = await h.joined('fp-third', 'DINER');
  K = chef.kitchenId;
  const cat = await h.prisma.category.findFirstOrThrow({ where: { kitchenId: K } });
  dishCoin = (await h.prisma.dish.create({ data: { kitchenId: K, categoryId: cat.id, name: '金币牛排', defaultPaymentType: 'COIN', defaultPrice: 2 } })).id;
  dishKiss = (await h.prisma.dish.create({ data: { kitchenId: K, categoryId: cat.id, name: '亲吻布丁', defaultPaymentType: 'KISS', defaultPrice: 1 } })).id;
});

afterAll(async () => {
  await h.cleanup();
});

describe('东八区每日领 1 金币', () => {
  it('首次领取 +1 并写流水；同日再领 409 DAILY_COIN_ALREADY_CLAIMED；并发连点只成功 1 次', async () => {
    const s = data(await h.call('GET', '/api/v1/coins/daily-status', diner.token));
    expect(s).toMatchObject({ claimDate: shanghaiDateKey(), claimedToday: false, claimed: false, coinBalance: 0, allowCoinDebt: true });
    const c1 = data(await h.call('POST', '/api/v1/coins/daily-claim', diner.token));
    expect(c1).toMatchObject({ claimDate: shanghaiDateKey(), claimed: true, amount: 1, coinBalance: 1 });
    expectError(await h.call('POST', '/api/v1/coins/daily-claim', diner.token), 409, 'DAILY_COIN_ALREADY_CLAIMED');
    expect(await coin(diner.userId)).toBe(1);

    // 并发连点：50 个请求同时到，只有 1 个 200
    const u = await h.joined('fp-racer', 'DINER');
    const rs = await Promise.all(Array.from({ length: 50 }, () => h.call('POST', '/api/v1/coins/daily-claim', u.token)));
    expect(rs.filter((r) => r.statusCode === 200)).toHaveLength(1);
    expect(rs.filter((r) => r.statusCode === 409)).toHaveLength(49);
    expect(await coin(u.userId)).toBe(1);
    expect(await h.prisma.dailyCoinClaim.count({ where: { userId: u.userId } })).toBe(1);

    const d = data(await h.call('GET', '/api/v1/coins/daily-status', diner.token));
    expect(d).toMatchObject({ claimedToday: true, coinBalance: 1 });
  });

  it('跨东八区次日 00:00:01 可再领：同一 UTC 日期内跨东八区自然日也能领', async () => {
    const u = await h.joined('fp-midnight', 'DINER');
    // 东八区 2026-03-01 23:59:59 = UTC 15:59:59；次日 00:00:01 = UTC 16:00:01（仍是 UTC 的 3 月 1 日）
    const t1 = new Date('2026-03-01T15:59:59Z');
    const t2 = new Date('2026-03-01T16:00:01Z');
    const a = await claimDailyCoin(h.prisma, { kitchenId: K, userId: u.userId }, t1);
    expect(a).toMatchObject({ claimDate: '2026-03-01', coinBalance: 1 });
    await expect(claimDailyCoin(h.prisma, { kitchenId: K, userId: u.userId }, new Date(t1.getTime() + 500))).rejects.toMatchObject({ code: 'DAILY_COIN_ALREADY_CLAIMED', status: 409 });
    const b = await claimDailyCoin(h.prisma, { kitchenId: K, userId: u.userId }, t2);
    expect(b).toMatchObject({ claimDate: '2026-03-02', coinBalance: 2 });
    const ledger = data(await h.call('GET', '/api/v1/coins/ledger', u.token));
    expect(ledger.items).toHaveLength(2);
    expect(ledger.items.map((t: { delta: number }) => t.delta)).toEqual([1, 1]); // createdAt DESC
    expect(ledger.items[0]).toMatchObject({ reason: 'DAILY_CLAIM', balanceAfter: 2 });
  });

  it('未登录 401', async () => {
    expectError(await h.call('GET', '/api/v1/coins/daily-status'), 401, 'UNAUTHORIZED');
    expectError(await h.call('POST', '/api/v1/coins/daily-claim'), 401, 'UNAUTHORIZED');
  });
});

describe('支付方式配额与金币赊账', () => {
  it('成员列表与大厨分配：非空子集；空数组/非法值 400；食客无权 403；跨厨房目标 404', async () => {
    expectError(await h.call('GET', '/api/v1/kitchen/members', diner.token), 403, 'FORBIDDEN_ROLE');
    const m = data(await h.call('GET', '/api/v1/kitchen/members', chef.token));
    expect(m.items.find((x: any) => x.userId === diner.userId)).toMatchObject({ currentRole: 'DINER', coinBalance: 1, allowedPaymentTypes: [...DEFAULT_ALLOWED_PAYMENT_TYPES] });
    expect(m.items[0]).toEqual({ userId: expect.any(String), nickname: null, currentRole: expect.any(String), coinBalance: expect.any(Number), allowedPaymentTypes: expect.any(Array) });

    const p = data(await h.call('PATCH', `/api/v1/chef/members/${diner.userId}/payment-methods`, chef.token, { allowedPaymentTypes: ['HUG', 'KISS'] }));
    expect(p.allowedPaymentTypes).toEqual(['HUG', 'KISS']);
    expectError(await h.call('PATCH', `/api/v1/chef/members/${diner.userId}/payment-methods`, chef.token, { allowedPaymentTypes: [] }), 400, 'VALIDATION_ERROR');
    expectError(await h.call('PATCH', `/api/v1/chef/members/${diner.userId}/payment-methods`, chef.token, { allowedPaymentTypes: ['HUG', 'CASH'] }), 400, 'VALIDATION_ERROR');
    expectError(await h.call('PATCH', `/api/v1/chef/members/${diner.userId}/payment-methods`, diner.token, { allowedPaymentTypes: ['HUG'] }), 403, 'FORBIDDEN_ROLE');
    expectError(await h.call('PATCH', '/api/v1/chef/members/no-such-user/payment-methods', chef.token, { allowedPaymentTypes: ['HUG'] }), 404, 'NOT_FOUND');
    const me = data(await h.call('GET', '/api/v1/auth/me', diner.token));
    expect(me.allowedPaymentTypes).toEqual(['HUG', 'KISS']);
    expect(me.coinBalance).toBe(1);

    // 食客只能用被开放的方式：默认 COIN 的菜需要显式指定被开放的方式
    expectError(await h.call('POST', '/api/v1/orders', diner.token, { items: [{ dishId: dishCoin }] }), 400, 'VALIDATION_ERROR');
    expectError(await h.call('POST', '/api/v1/orders', diner.token, { items: [{ dishId: dishKiss }], paymentType: 'COIN' }), 400, 'VALIDATION_ERROR');
    const okr = await h.call('POST', '/api/v1/orders', diner.token, { items: [{ dishId: dishCoin }], paymentType: 'KISS' });
    expect(okr.statusCode, okr.body).toBe(201);
    expect(await h.prisma.customerBill.findMany({ where: { orderId: okr.json().data.order.id } })).toEqual([expect.objectContaining({ paymentType: 'KISS', amount: 2, status: 'PENDING' })]);
    // 恢复全部开放
    await h.call('PATCH', `/api/v1/chef/members/${diner.userId}/payment-methods`, chef.token, { allowedPaymentTypes: [...DEFAULT_ALLOWED_PAYMENT_TYPES] });
  });

  it('allowCoinDebt=false 且余额不足 → 400 INSUFFICIENT_COINS 且不建单；赊账开关仅大厨可改', async () => {
    expectError(await h.call('PATCH', '/api/v1/kitchen/settings/coin-debt', diner.token, { allowCoinDebt: false }), 403, 'FORBIDDEN_ROLE');
    await setDebt(false);
    expect((data(await h.call('GET', '/api/v1/coins/daily-status', diner.token))).allowCoinDebt).toBe(false);
    const before = await h.prisma.order.count();
    expectError(await h.call('POST', '/api/v1/orders', diner.token, { items: [{ dishId: dishCoin, quantity: 2 }] }), 400, 'INSUFFICIENT_COINS'); // 需 4，只有 1
    expect(await h.prisma.order.count()).toBe(before);
    expect(await coin(diner.userId)).toBe(1);
    expect(await h.prisma.coinTransaction.count({ where: { userId: diner.userId, reason: 'ORDER_PAY' } })).toBe(0);
  });

  it('allowCoinDebt=true 允许负余额：下单即扣币、账单直落 COMPLETED、写 ORDER_PAY', async () => {
    await setDebt(true);
    const r = await h.call('POST', '/api/v1/orders', diner.token, { items: [{ dishId: dishCoin, quantity: 2 }] }); // 需 4，余额 1 → -3
    expect(r.statusCode, r.body).toBe(201);
    const bill = await h.prisma.customerBill.findFirstOrThrow({ where: { orderId: r.json().data.order.id } });
    expect(bill).toMatchObject({ paymentType: 'COIN', amount: 4, status: 'COMPLETED', creditorChefId: null });
    expect(await coin(diner.userId)).toBe(-3);
    expect(await h.prisma.coinTransaction.findFirstOrThrow({ where: { userId: diner.userId, reason: 'ORDER_PAY' } })).toMatchObject({ delta: -4, balanceAfter: -3, refId: bill.id });
    // 接单后金币账单也回填收账大厨
    expect((await h.call('PATCH', `/api/v1/orders/${bill.orderId}/status`, chef.token, { status: 'PREPARING' })).statusCode).toBe(200);
    expect((await h.prisma.customerBill.findUniqueOrThrow({ where: { id: bill.id } })).creditorChefId).toBe(chef.userId);
  });
});

describe('大厨改判账单：2 COIN ↔ 1 KISS 金币原子退补', () => {
  let orderId: string;
  it('COIN → KISS：原币原路退回、原账单 VOIDED、新账单 PENDING(assignedByChefId)', async () => {
    const o = (await h.call('POST', '/api/v1/orders', diner.token, { items: [{ dishId: dishKiss, quantity: 2 }], paymentType: 'COIN' })).json().data.order; // 2 COIN
    orderId = o.id;
    expect(await coin(diner.userId)).toBe(-5);
    const r = await h.call('PATCH', `/api/v1/orders/${orderId}/bill`, chef.token, { paymentType: 'KISS', amount: 1, remark: '今天心情好' });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().data.bill).toMatchObject({ paymentType: 'KISS', amount: 1, status: 'PENDING', assignedByChefId: chef.userId, creditorChefId: chef.userId, remark: '今天心情好', dinerId: diner.userId });
    const bills = await h.prisma.customerBill.findMany({ where: { orderId }, orderBy: { createdAt: 'asc' } });
    expect(bills.map((b) => [b.paymentType, b.status])).toEqual([['COIN', 'VOIDED'], ['KISS', 'PENDING']]);
    expect(await coin(diner.userId)).toBe(-3); // 退回 2
    const refund = await h.prisma.coinTransaction.findFirstOrThrow({ where: { userId: diner.userId, reason: 'ORDER_REFUND', refId: bills[0].id } });
    expect(refund).toMatchObject({ delta: 2, balanceAfter: -3 });
    expect(await h.prisma.coinTransaction.count({ where: { reason: 'ORDER_REFUND', refId: bills[0].id } })).toBe(1);
    expect((await h.prisma.orderItem.findMany({ where: { orderId } })).every((i) => i.paymentTypeSnapshot === 'KISS')).toBe(true);
  });

  it('KISS → COIN：重新扣币、新账单 COMPLETED；余额不足 400 INSUFFICIENT_COINS 且原账单不动', async () => {
    await setDebt(false);
    const before = await h.prisma.customerBill.findMany({ where: { orderId } });
    expectError(await h.call('PATCH', `/api/v1/orders/${orderId}/bill`, chef.token, { paymentType: 'COIN', amount: 1 }), 400, 'INSUFFICIENT_COINS');
    expect(await h.prisma.customerBill.findMany({ where: { orderId } })).toEqual(before);
    expect(await coin(diner.userId)).toBe(-3);

    await setDebt(true);
    const r = await h.call('PATCH', `/api/v1/orders/${orderId}/bill`, chef.token, { paymentType: 'COIN', amount: 1 });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().data.bill).toMatchObject({ paymentType: 'COIN', amount: 1, status: 'COMPLETED' });
    expect(await coin(diner.userId)).toBe(-4);
    expect((await h.prisma.customerBill.findMany({ where: { orderId }, orderBy: { createdAt: 'asc' } })).map((b) => [b.paymentType, b.status])).toEqual([['COIN', 'VOIDED'], ['KISS', 'VOIDED'], ['COIN', 'COMPLETED']]);
    // 校验与权限
    expectError(await h.call('PATCH', `/api/v1/orders/${orderId}/bill`, diner.token, { paymentType: 'HUG', amount: 1 }), 403, 'FORBIDDEN_ROLE');
    expectError(await h.call('PATCH', `/api/v1/orders/${orderId}/bill`, chef.token, { paymentType: 'HUG', amount: -1 }), 400, 'VALIDATION_ERROR');
    expectError(await h.call('PATCH', '/api/v1/orders/nope/bill', chef.token, { paymentType: 'HUG', amount: 1 }), 404, 'NOT_FOUND');
  });

  it('加菜对 COIN 账单原子追加扣币；取消订单 → 账单 VOIDED + 原路退币（幂等，重复取消不重复退）', async () => {
    const bal = await coin(diner.userId);
    const add = await h.call('POST', `/api/v1/orders/${orderId}/items`, chef.token, { items: [{ dishId: dishKiss, quantity: 3 }] });
    expect(add.statusCode, add.body).toBe(201);
    expect(await coin(diner.userId)).toBe(bal - 3);
    expect(await h.prisma.coinTransaction.count({ where: { userId: diner.userId, reason: 'ORDER_PAY' } })).toBe(4);

    // 先撤单再验证退款恰好一次
    await h.prisma.order.update({ where: { id: orderId }, data: { status: 'PENDING', chefId: null } });
    const c = await h.call('PATCH', `/api/v1/orders/${orderId}/cancel`, diner.token);
    expect(c.statusCode, c.body).toBe(200);
    // 退的是当前有效 COIN 账单全额（改判的 1 + 加菜的 3 = 4）；之前已 VOIDED 的两笔不重复退
    expect(await coin(diner.userId)).toBe(bal + 1);
    const activeBill = (await h.prisma.customerBill.findMany({ where: { orderId }, orderBy: { createdAt: 'asc' } }))[2];
    expect(activeBill).toMatchObject({ status: 'VOIDED', amount: 4 });
    expect(await h.prisma.coinTransaction.count({ where: { reason: 'ORDER_REFUND', refId: activeBill.id } })).toBe(1);
    // 已取消订单不能再改判
    expectError(await h.call('PATCH', `/api/v1/orders/${orderId}/bill`, chef.token, { paymentType: 'HUG', amount: 1 }), 400, 'VALIDATION_ERROR');
  });
});

describe('防自销账铁律与顾客账单双视角', () => {
  let orderId: string;
  let billId: string;
  it('食客 A 下单、大厨 B 接单 → A 切 CHEF 自勾 403 FORBIDDEN_SELF_BILL_VERIFY；第三人 C 403；仅 B 可勾与反选', async () => {
    const o = (await h.call('POST', '/api/v1/orders', diner.token, { items: [{ dishId: dishKiss }], paymentType: 'SLEEP', amount: 1 })).json().data.order;
    orderId = o.id;
    billId = (await h.prisma.customerBill.findFirstOrThrow({ where: { orderId } })).id;
    expect((await h.call('PATCH', `/api/v1/orders/${orderId}/status`, chef.token, { status: 'PREPARING' })).statusCode).toBe(200);

    // A 切到大厨视角
    const sw = await h.call('PATCH', '/api/v1/auth/role', diner.token, { role: 'CHEF' });
    expect(sw.json().data.currentRole).toBe('CHEF');
    expectError(await h.call('PATCH', `/api/v1/bills/${billId}/status`, diner.token, { status: 'COMPLETED' }), 403, 'FORBIDDEN_SELF_BILL_VERIFY');
    // 第三人 C（食客）403 FORBIDDEN_ROLE；切到大厨仍是 403（不是收账大厨）
    expectError(await h.call('PATCH', `/api/v1/bills/${billId}/status`, third.token, { status: 'COMPLETED' }), 403, 'FORBIDDEN_ROLE');
    await h.call('PATCH', '/api/v1/auth/role', third.token, { role: 'CHEF' });
    expectError(await h.call('PATCH', `/api/v1/bills/${billId}/status`, third.token, { status: 'COMPLETED' }), 403, 'FORBIDDEN_ROLE');
    expect((await h.prisma.customerBill.findUniqueOrThrow({ where: { id: billId } })).status).toBe('PENDING');
    await h.call('PATCH', '/api/v1/auth/role', diner.token, { role: 'DINER' });
    await h.call('PATCH', '/api/v1/auth/role', third.token, { role: 'DINER' });

    // 只有 B 能勾
    const done = await h.call('PATCH', `/api/v1/bills/${billId}/status`, chef.token, { status: 'COMPLETED' });
    expect(done.statusCode, done.body).toBe(200);
    expect(done.json().data.bill).toMatchObject({ status: 'COMPLETED', completedByChefId: chef.userId });
    expect(done.json().data.bill.completedAt).toBeTruthy();
    // 误点反选
    const undo = await h.call('PATCH', `/api/v1/bills/${billId}/status`, chef.token, { status: 'PENDING' });
    expect(undo.json().data.bill).toMatchObject({ status: 'PENDING', completedByChefId: null, completedAt: null });
    // 已取消订单的作废账单不可改
    const voided = await h.prisma.customerBill.findFirstOrThrow({ where: { status: 'VOIDED' } });
    expectError(await h.call('PATCH', `/api/v1/bills/${voided.id}/status`, chef.token, { status: 'COMPLETED' }), 400, 'VALIDATION_ERROR');
    expectError(await h.call('PATCH', '/api/v1/bills/nope/status', chef.token, { status: 'COMPLETED' }), 404, 'NOT_FOUND');
    expectError(await h.call('PATCH', '/api/v1/bills/nope/status', chef.token, { status: 'COMPLETED' }), 404, 'NOT_FOUND');
  });

  it('未接单（creditorChefId 未绑定）的账单不能核销 400', async () => {
    const o = (await h.call('POST', '/api/v1/orders', diner.token, { items: [{ dishId: dishKiss }], paymentType: 'HUG' })).json().data.order;
    const b = await h.prisma.customerBill.findFirstOrThrow({ where: { orderId: o.id } });
    expectError(await h.call('PATCH', `/api/v1/bills/${b.id}/status`, chef.token, { status: 'COMPLETED' }), 400, 'VALIDATION_ERROR');
  });

  it('DEV_ALLOW_SELF_VERIFY=true 才放行自销账（本地联调开关）', async () => {
    process.env.DEV_ALLOW_SELF_VERIFY = 'true';
    try {
      const o = (await h.call('POST', '/api/v1/orders', diner.token, { items: [{ dishId: dishKiss }], paymentType: 'HUG' })).json().data.order;
      await h.call('PATCH', '/api/v1/auth/role', diner.token, { role: 'CHEF' });
      await h.call('PATCH', `/api/v1/orders/${o.id}/status`, diner.token, { status: 'PREPARING' }); // 自己接自己的单
      const b = await h.prisma.customerBill.findFirstOrThrow({ where: { orderId: o.id } });
      const r = await h.call('PATCH', `/api/v1/bills/${b.id}/status`, diner.token, { status: 'COMPLETED' });
      expect(r.statusCode, r.body).toBe(200);
    } finally {
      process.env.DEV_ALLOW_SELF_VERIFY = 'false';
      await h.call('PATCH', '/api/v1/auth/role', diner.token, { role: 'DINER' });
    }
  });

  it('GET /bills 双视角：TA 欠我的可勾选、我欠 TA 的只读；四维未完成汇总', async () => {
    await h.call('PATCH', `/api/v1/bills/${billId}/status`, chef.token, { status: 'PENDING' });
    const rec = data(await h.call('GET', '/api/v1/bills?view=receivable', chef.token));
    expect(rec.view).toBe('receivable');
    const mine = rec.items.find((b: any) => b.id === billId);
    expect(mine).toMatchObject({ dinerNickname: expect.any(String), creditorChefNickname: '我', paymentType: 'SLEEP', amount: 1, status: 'PENDING', canVerify: true });
    expect(mine.dishSummary).toContain('亲吻布丁');
    expect(rec.items.every((b: any) => b.creditorChefId === chef.userId)).toBe(true);
    expect(rec.pendingSummary).toEqual(rec.summary);
    expect(rec.pendingSummary.SLEEP).toBe(1);
    expect(Object.keys(rec.pendingSummary).sort()).toEqual(['COIN', 'HUG', 'KISS', 'SLEEP']);
    const filtered = data(await h.call('GET', '/api/v1/bills?view=receivable&status=COMPLETED', chef.token));
    expect(filtered.items.every((b: any) => b.status === 'COMPLETED')).toBe(true);

    const pay = data(await h.call('GET', '/api/v1/bills?view=payable', diner.token));
    expect(pay.view).toBe('payable');
    expect(pay.items.every((b: any) => b.dinerId === diner.userId && b.canVerify === false)).toBe(true);
    expect(pay.items.find((b: any) => b.id === billId)).toMatchObject({ creditorChefNickname: expect.any(String), canVerify: false });
    // 食客默认视角是 payable，大厨默认 receivable；?status 非法 400
    expect(data(await h.call('GET', '/api/v1/bills', diner.token)).view).toBe('payable');
    expect(data(await h.call('GET', '/api/v1/bills', chef.token)).view).toBe('receivable');
    expectError(await h.call('GET', '/api/v1/bills?status=VOIDED', chef.token), 400, 'VALIDATION_ERROR');
  });
});

describe('me() 脏数据兜底', () => {
  it('allowedPaymentTypes 是坏 JSON 时回 [] 不 500', async () => {
    await h.prisma.kitchenMember.update({ where: { kitchenId_userId: { kitchenId: K, userId: third.userId } }, data: { allowedPaymentTypes: '{not json' } });
    const r = await h.call('GET', '/api/v1/auth/me', third.token);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().data.allowedPaymentTypes).toEqual([]);
    // 同时：坏数据的成员下单会被拒（400），而不是 500
    expectError(await h.call('POST', '/api/v1/orders', third.token, { items: [{ dishId: dishKiss }] }), 400, 'VALIDATION_ERROR');
    await h.prisma.kitchenMember.update({ where: { kitchenId_userId: { kitchenId: K, userId: third.userId } }, data: { allowedPaymentTypes: JSON.stringify([...DEFAULT_ALLOWED_PAYMENT_TYPES]) } });
  });
});

describe('返工 R2-1：PATCH /orders/:id/bill 改判侧门封堵', () => {
  const asChef = async (who: Joined, role: 'CHEF' | 'DINER') => {
    const sw = await h.call('PATCH', '/api/v1/auth/role', who.token, { role });
    expect(sw.statusCode, sw.body).toBe(200);
  };
  /** 建一笔由 chef 接单的 KISS 账单（PENDING、creditor=chef） */
  const acceptedKissOrder = async () => {
    const o = (await h.call('POST', '/api/v1/orders', diner.token, { items: [{ dishId: dishKiss }], paymentType: 'KISS' })).json().data.order;
    expect((await h.call('PATCH', `/api/v1/orders/${o.id}/status`, chef.token, { status: 'PREPARING' })).statusCode).toBe(200);
    return o;
  };
  const snapshot = (orderId: string) => h.prisma.customerBill.findMany({ where: { orderId }, orderBy: { createdAt: 'asc' } });

  it('① 食客切 CHEF 给自己改判（未接单 / 已接单）→ 403 FORBIDDEN_SELF_BILL_VERIFY，账单与金币分毫不动', async () => {
    await setDebt(true);
    // 已接单：食客欠大厨 3 KISS
    const o1 = await acceptedKissOrder();
    await h.call('PATCH', `/api/v1/orders/${o1.id}/bill`, chef.token, { paymentType: 'KISS', amount: 3 });
    const before1 = await snapshot(o1.id);
    // 未接单：COIN 账单（已扣 2 币）
    const o2 = (await h.call('POST', '/api/v1/orders', diner.token, { items: [{ dishId: dishCoin }] })).json().data.order;
    const before2 = await snapshot(o2.id);
    const bal = await coin(diner.userId);
    const refunds = await h.prisma.coinTransaction.count({ where: { reason: 'ORDER_REFUND' } });

    await asChef(diner, 'CHEF');
    try {
      expectError(await h.call('PATCH', `/api/v1/orders/${o1.id}/bill`, diner.token, { paymentType: 'COIN', amount: 0 }), 403, 'FORBIDDEN_SELF_BILL_VERIFY');
      expectError(await h.call('PATCH', `/api/v1/orders/${o2.id}/bill`, diner.token, { paymentType: 'COIN', amount: 0 }), 403, 'FORBIDDEN_SELF_BILL_VERIFY');
    } finally {
      await asChef(diner, 'DINER');
    }
    expect(await snapshot(o1.id)).toEqual(before1);
    expect(await snapshot(o2.id)).toEqual(before2);
    expect(await coin(diner.userId)).toBe(bal);
    expect(await h.prisma.coinTransaction.count({ where: { reason: 'ORDER_REFUND' } })).toBe(refunds);
  });

  it('② 未接单订单：首位大厨改判绑定债主后，第三人（切 CHEF）改判 → 403 FORBIDDEN_ROLE；已接单第三人同样 403；接单大厨改判仍 200', async () => {
    const o = (await h.call('POST', '/api/v1/orders', diner.token, { items: [{ dishId: dishKiss }], paymentType: 'HUG' })).json().data.order;
    // 未接单、无债主：chef 改判 → 绑定 creditor=chef
    const first = await h.call('PATCH', `/api/v1/orders/${o.id}/bill`, chef.token, { paymentType: 'KISS', amount: 2 });
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json().data.bill).toMatchObject({ creditorChefId: chef.userId, assignedByChefId: chef.userId });
    expect((await h.prisma.order.findUniqueOrThrow({ where: { id: o.id } })).chefId).toBeNull();
    const before = await snapshot(o.id);

    await asChef(third, 'CHEF');
    try {
      expectError(await h.call('PATCH', `/api/v1/orders/${o.id}/bill`, third.token, { paymentType: 'COIN', amount: 0 }), 403, 'FORBIDDEN_ROLE');
      expect(await snapshot(o.id)).toEqual(before);
      // 接单后第三人仍 403
      expect((await h.call('PATCH', `/api/v1/orders/${o.id}/status`, chef.token, { status: 'PREPARING' })).statusCode).toBe(200);
      const accepted = await snapshot(o.id); // 接单会把历史 VOIDED 账单的空 creditor 回填，故以接单后为基线
      expectError(await h.call('PATCH', `/api/v1/orders/${o.id}/bill`, third.token, { paymentType: 'COIN', amount: 0 }), 403, 'FORBIDDEN_ROLE');
      expect(await snapshot(o.id)).toEqual(accepted);
    } finally {
      await asChef(third, 'DINER');
    }
    // 接单大厨改判照常 200
    const ok = await h.call('PATCH', `/api/v1/orders/${o.id}/bill`, chef.token, { paymentType: 'SLEEP', amount: 1 });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().data.bill).toMatchObject({ paymentType: 'SLEEP', amount: 1, creditorChefId: chef.userId, assignedByChefId: chef.userId });
    expect((await snapshot(o.id)).map((b) => [b.paymentType, b.status])).toEqual([['HUG', 'VOIDED'], ['KISS', 'VOIDED'], ['SLEEP', 'PENDING']]);
  });

  it('DEV_ALLOW_SELF_VERIFY=true 才放行食客自改判（本地联调开关，默认关）', async () => {
    const o = (await h.call('POST', '/api/v1/orders', diner.token, { items: [{ dishId: dishKiss }], paymentType: 'HUG' })).json().data.order;
    await asChef(diner, 'CHEF');
    process.env.DEV_ALLOW_SELF_VERIFY = 'true';
    try {
      const r = await h.call('PATCH', `/api/v1/orders/${o.id}/bill`, diner.token, { paymentType: 'KISS', amount: 1 });
      expect(r.statusCode, r.body).toBe(200);
    } finally {
      process.env.DEV_ALLOW_SELF_VERIFY = 'false';
      await asChef(diner, 'DINER');
    }
  });
});

describe('返工 R2-2：COIN 账单禁止手动核销 + 权校验先于同状态幂等', () => {
  const asChef = async (who: Joined, role: 'CHEF' | 'DINER') => {
    const sw = await h.call('PATCH', '/api/v1/auth/role', who.token, { role });
    expect(sw.statusCode, sw.body).toBe(200);
  };

  it('① 大厨把 COIN 账单改回 PENDING / 同状态再确认 → 400；GET /bills 的 COIN canVerify/canUnverify=false；撤单原路退回全额', async () => {
    await setDebt(true);
    const bal0 = await coin(diner.userId);
    const o = (await h.call('POST', '/api/v1/orders', diner.token, { items: [{ dishId: dishCoin, quantity: 3 }] })).json().data.order; // 6 COIN
    const bill = await h.prisma.customerBill.findFirstOrThrow({ where: { orderId: o.id } });
    expect(bill).toMatchObject({ paymentType: 'COIN', amount: 6, status: 'COMPLETED' });
    expect(await coin(diner.userId)).toBe(bal0 - 6);
    expect((await h.call('PATCH', `/api/v1/orders/${o.id}/status`, chef.token, { status: 'PREPARING' })).statusCode).toBe(200);
    expect((await h.prisma.customerBill.findUniqueOrThrow({ where: { id: bill.id } })).creditorChefId).toBe(chef.userId);

    const back = await h.call('PATCH', `/api/v1/bills/${bill.id}/status`, chef.token, { status: 'PENDING' });
    expectError(back, 400, 'VALIDATION_ERROR');
    expect(back.json().error.message).toContain('金币账单由系统自动扣缴');
    expectError(await h.call('PATCH', `/api/v1/bills/${bill.id}/status`, chef.token, { status: 'COMPLETED' }), 400, 'VALIDATION_ERROR');
    expect((await h.prisma.customerBill.findUniqueOrThrow({ where: { id: bill.id } })).status).toBe('COMPLETED');

    const rec = data(await h.call('GET', '/api/v1/bills?view=receivable', chef.token));
    expect(rec.items.find((b: any) => b.id === bill.id)).toMatchObject({ paymentType: 'COIN', canVerify: false, canUnverify: false });
    const pay = data(await h.call('GET', '/api/v1/bills?view=payable', diner.token));
    expect(pay.items.find((b: any) => b.id === bill.id)).toMatchObject({ canVerify: false, canUnverify: false });

    // 撤单 → 全额 6 币原路退回、恰好一条 ORDER_REFUND
    const c = await h.call('PATCH', `/api/v1/orders/${o.id}/cancel`, chef.token);
    expect(c.statusCode, c.body).toBe(200);
    expect(await coin(diner.userId)).toBe(bal0);
    expect(await h.prisma.customerBill.findUniqueOrThrow({ where: { id: bill.id } })).toMatchObject({ status: 'VOIDED' });
    expect(await h.prisma.coinTransaction.count({ where: { reason: 'ORDER_REFUND', refId: bill.id } })).toBe(1);
    // 改判同样退币
    const o2 = (await h.call('POST', '/api/v1/orders', diner.token, { items: [{ dishId: dishCoin }] })).json().data.order;
    expect((await h.call('PATCH', `/api/v1/orders/${o2.id}/bill`, chef.token, { paymentType: 'KISS', amount: 1 })).statusCode).toBe(200);
    expect(await coin(diner.userId)).toBe(bal0);
  });

  it('② 食客切 CHEF / 第三人（切 CHEF）用相同 status 调 PATCH /bills/:id/status 仍 403，不能借幂等读账', async () => {
    const o = (await h.call('POST', '/api/v1/orders', diner.token, { items: [{ dishId: dishKiss }], paymentType: 'SLEEP' })).json().data.order;
    const b = await h.prisma.customerBill.findFirstOrThrow({ where: { orderId: o.id } });
    expect((await h.call('PATCH', `/api/v1/orders/${o.id}/status`, chef.token, { status: 'PREPARING' })).statusCode).toBe(200);
    // 让它成为 COMPLETED，再用同状态 COMPLETED 试探
    expect((await h.call('PATCH', `/api/v1/bills/${b.id}/status`, chef.token, { status: 'COMPLETED' })).statusCode).toBe(200);

    await asChef(diner, 'CHEF');
    try {
      const same = await h.call('PATCH', `/api/v1/bills/${b.id}/status`, diner.token, { status: 'COMPLETED' });
      expectError(same, 403, 'FORBIDDEN_SELF_BILL_VERIFY');
      expect(same.json().data).toBeUndefined();
    } finally {
      await asChef(diner, 'DINER');
    }
    await asChef(third, 'CHEF');
    try {
      expectError(await h.call('PATCH', `/api/v1/bills/${b.id}/status`, third.token, { status: 'COMPLETED' }), 403, 'FORBIDDEN_ROLE');
      expectError(await h.call('PATCH', `/api/v1/bills/${b.id}/status`, third.token, { status: 'PENDING' }), 403, 'FORBIDDEN_ROLE');
    } finally {
      await asChef(third, 'DINER');
    }
    // 债主本人同状态仍幂等 200（非 COIN）
    const mine = await h.call('PATCH', `/api/v1/bills/${b.id}/status`, chef.token, { status: 'COMPLETED' });
    expect(mine.statusCode, mine.body).toBe(200);
    expect(mine.json().data.bill).toMatchObject({ id: b.id, status: 'COMPLETED' });
  });

  it('双保险：账单被置成 PENDING 的 COIN（非 COMPLETED）作废时也原路退币，不吞币', async () => {
    await setDebt(true);
    const bal0 = await coin(diner.userId);
    const o = (await h.call('POST', '/api/v1/orders', diner.token, { items: [{ dishId: dishCoin, quantity: 2 }] })).json().data.order; // 4 COIN
    const bill = await h.prisma.customerBill.findFirstOrThrow({ where: { orderId: o.id } });
    await h.prisma.customerBill.update({ where: { id: bill.id }, data: { status: 'PENDING' } }); // 模拟脏状态
    expect(await coin(diner.userId)).toBe(bal0 - 4);
    const c = await h.call('PATCH', `/api/v1/orders/${o.id}/cancel`, diner.token);
    expect(c.statusCode, c.body).toBe(200);
    expect(await coin(diner.userId)).toBe(bal0);
    expect(await h.prisma.coinTransaction.count({ where: { reason: 'ORDER_REFUND', refId: bill.id } })).toBe(1);
  });
});

describe('返工 R2-3：refundCoins 按 bill.id 幂等', () => {
  it('同一 refId 连退两次：第 1 次 true、第 2 次 false，余额与 ORDER_REFUND 流水条数不变', async () => {
    const dinerAuth: AuthContext = { userId: diner.userId, kitchenId: K, currentRole: 'DINER' } as AuthContext;
    const paid = await createOrder(h.prisma, dinerAuth, { mealType: 'DINNER', items: [{ dishId: dishCoin, quantity: 2, tasteTags: [], itemNote: undefined }] });
    const bill = await h.prisma.customerBill.findFirstOrThrow({ where: { orderId: paid.order.id } });
    const afterPay = await coin(diner.userId);
    const p = { kitchenId: K, userId: diner.userId, amount: bill.amount, refId: bill.id };
    const first = await h.prisma.$transaction((tx) => refundCoins(tx, p));
    expect(first).toBe(true);
    const afterRefund = await coin(diner.userId);
    expect(afterRefund).toBe(afterPay + bill.amount);
    const second = await h.prisma.$transaction((tx) => refundCoins(tx, p));
    expect(second).toBe(false);
    expect(await coin(diner.userId)).toBe(afterRefund);
    expect(await h.prisma.coinTransaction.count({ where: { userId: diner.userId, reason: 'ORDER_REFUND', refId: bill.id } })).toBe(1);
  });
});
