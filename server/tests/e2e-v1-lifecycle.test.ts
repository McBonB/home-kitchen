/**
 * v1 全链路：口令入驻 → 录菜/菜谱 → 仓库入库 → 领金币 → 下单加菜 → 三联动查缺口 → 改判账单 → 接单开饭 → 收账大厨核销；
 * 以及第二个独立厨房 kitchenId 零越权。独立临时 SQLite，不联网。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { data, expectError, setupHarness, type Harness, type Joined } from './helpers';

let h: Harness;
let A: Joined; // 食客
let B: Joined; // 大厨
let K: string;
let dishId: string;
let orderId: string;
let billId: string;

beforeAll(async () => {
  h = await setupHarness();
  B = await h.joined('e2e-chef', 'CHEF');
  A = await h.joined('e2e-diner', 'DINER');
  K = B.kitchenId;
});

afterAll(async () => {
  await h.cleanup();
});

describe('双人互换视角生命周期', () => {
  it('录菜/菜谱（配料 + 步骤）与仓库入库', async () => {
    const cat = data(await h.call('POST', '/api/v1/categories', B.token, { name: '家常', slotType: 'MEAT' }));
    const ing = data(await h.call('POST', '/api/v1/ingredients', B.token, { name: 'e2e 排骨', unit: '斤', storageZone: 'FRIDGE' }));
    const dish = data(await h.call('POST', '/api/v1/dishes', B.token, {
      name: '红烧排骨', categoryId: cat.id, defaultPaymentType: 'HUG', defaultPrice: 2,
      ingredients: [{ ingredientId: ing.id, quantity: 2 }], steps: [{ instruction: '焯水' }, { instruction: '炖 40 分钟' }],
    }));
    dishId = dish.id;
    const batch = await h.call('POST', '/api/v1/inventory/batches', B.token, { ingredientId: ing.id, qty: 1, shelfLifeDays: 3 });
    expect(batch.statusCode, batch.body).toBe(200);
    // 食客不能录菜
    expectError(await h.call('POST', '/api/v1/dishes', A.token, { name: 'x', categoryId: cat.id }), 403, 'FORBIDDEN_ROLE');
  });

  it('领金币 → 下单（默认 HUG）→ 加菜 → 三联动看到缺口 → 改判 → 接单开饭 → 核销', async () => {
    expect(data(await h.call('POST', '/api/v1/coins/daily-claim', A.token)).coinBalance).toBe(1);
    const o = await h.call('POST', '/api/v1/orders', A.token, { mealType: 'DINNER', note: '多煮点饭', items: [{ dishId, quantity: 1 }] }, { 'idempotency-key': 'e2e-1' });
    expect(o.statusCode, o.body).toBe(201);
    orderId = o.json().data.order.id;
    billId = (await h.prisma.customerBill.findFirstOrThrow({ where: { orderId } })).id;
    const add = await h.call('POST', `/api/v1/orders/${orderId}/items`, A.token, { items: [{ dishId, quantity: 1, itemNote: '第二份少糖' }] });
    expect(add.statusCode, add.body).toBe(201);
    expect(await h.prisma.customerBill.findUniqueOrThrow({ where: { id: billId } })).toMatchObject({ amount: 4, status: 'PENDING', paymentType: 'HUG' });

    // 三联动：需 2 斤×2=4，仓库只有 1 斤 → 缺 3
    const v = data(await h.call('GET', `/api/v1/orders/${orderId}/chef-view`, B.token));
    expect(v.order.note).toBe('多煮点饭');
    expect(v.items[0].steps.map((s: any) => s.instruction)).toEqual(['焯水', '炖 40 分钟']);
    expect(v.ingredientSummary.missingIngredients[0]).toMatchObject({ name: 'e2e 排骨', requiredQty: 4, availableQty: 1, missingQty: 3, unit: '斤' });
    expect(v.bills[0]).toMatchObject({ id: billId, creditorChefId: null });

    // 改判为 1 KISS（大厨尚未接单，creditor = 大厨本人）
    const re = await h.call('PATCH', `/api/v1/orders/${orderId}/bill`, B.token, { paymentType: 'KISS', amount: 1 });
    expect(re.statusCode, re.body).toBe(200);
    expect(re.json().data.bill).toMatchObject({ paymentType: 'KISS', amount: 1, status: 'PENDING', creditorChefId: B.userId });
    billId = re.json().data.bill.id;

    for (const status of ['PREPARING', 'COOKING', 'SERVED']) {
      const r = await h.call('PATCH', `/api/v1/orders/${orderId}/status`, B.token, { status });
      expect(r.statusCode, r.body).toBe(200);
    }
    // 开饭后不能再加菜
    expectError(await h.call('POST', `/api/v1/orders/${orderId}/items`, A.token, { items: [{ dishId }] }), 400, 'VALIDATION_ERROR');

    // 食客看「我欠 TA 的」只读；大厨看「TA 欠我的」可核销并勾选完成
    const pay = data(await h.call('GET', '/api/v1/bills?view=payable', A.token));
    expect(pay.items.find((b: any) => b.id === billId)).toMatchObject({ canVerify: false, creditorChefNickname: expect.any(String) });
    const rec = data(await h.call('GET', '/api/v1/bills?view=receivable', B.token));
    expect(rec.items.find((b: any) => b.id === billId)).toMatchObject({ canVerify: true, paymentType: 'KISS' });
    expect(rec.pendingSummary.KISS).toBe(1);
    const done = await h.call('PATCH', `/api/v1/bills/${billId}/status`, B.token, { status: 'COMPLETED' });
    expect(done.statusCode, done.body).toBe(200);
    expect(data(await h.call('GET', '/api/v1/bills?view=receivable', B.token)).pendingSummary).toEqual({ COIN: 0, HUG: 0, KISS: 0, SLEEP: 0 });
  });

  it('互换视角：A 切大厨、B 切食客后 B 下单，A 接单收账并核销；A 不能核销自己欠的', async () => {
    await h.call('PATCH', '/api/v1/auth/role', A.token, { role: 'CHEF' });
    await h.call('PATCH', '/api/v1/auth/role', B.token, { role: 'DINER' });
    const o = await h.call('POST', '/api/v1/orders', B.token, { items: [{ dishId, quantity: 1 }], paymentType: 'SLEEP' });
    expect(o.statusCode, o.body).toBe(201);
    const id = o.json().data.order.id;
    const bid = (await h.prisma.customerBill.findFirstOrThrow({ where: { orderId: id } })).id;
    // A 自己上一单（欠 B）现在虽在大厨视角也不能勾
    expectError(await h.call('PATCH', `/api/v1/bills/${billId}/status`, A.token, { status: 'PENDING' }), 403, 'FORBIDDEN_SELF_BILL_VERIFY');
    // A 接单 → 回填 creditor，然后核销 B 欠的 SLEEP
    expect((await h.call('PATCH', `/api/v1/orders/${id}/status`, A.token, { status: 'PREPARING' })).statusCode).toBe(200);
    expect((await h.prisma.customerBill.findUniqueOrThrow({ where: { id: bid } })).creditorChefId).toBe(A.userId);
    expect((await h.call('PATCH', `/api/v1/bills/${bid}/status`, A.token, { status: 'COMPLETED' })).statusCode).toBe(200);
    await h.call('PATCH', '/api/v1/auth/role', A.token, { role: 'DINER' });
    await h.call('PATCH', '/api/v1/auth/role', B.token, { role: 'CHEF' });
  });
});

describe('第二个独立厨房零越权', () => {
  it('厨房 2 的大厨/食客读不到也写不进厨房 1 的订单、账单、仓库、成员配置', async () => {
    const k2 = await h.prisma.kitchen.create({ data: { name: '厨房 2', isDefault: false } });
    const u = await h.prisma.user.create({ data: { openid: 'mock_e2e_k2_chef' } });
    await h.prisma.kitchenMember.create({ data: { kitchenId: k2.id, userId: u.id, currentRole: 'CHEF', allowedPaymentTypes: '["HUG"]' } });
    const { signToken } = await import('../src/lib/jwt');
    const t2 = signToken({ userId: u.id, kitchenId: k2.id, role: 'CHEF', scope: 'member' });
    const o2 = await h.call('POST', '/api/v1/orders', t2, { items: [{ dishId }] });
    expectError(o2, 404, 'NOT_FOUND');
    expectError(await h.call('GET', `/api/v1/orders/${orderId}/chef-view`, t2), 404, 'NOT_FOUND');
    expectError(await h.call('PATCH', `/api/v1/orders/${orderId}/status`, t2, { status: 'COOKING' }), 404, 'NOT_FOUND');
    expectError(await h.call('PATCH', `/api/v1/orders/${orderId}/cancel`, t2), 404, 'NOT_FOUND');
    expectError(await h.call('PATCH', `/api/v1/orders/${orderId}/bill`, t2, { paymentType: 'HUG', amount: 1 }), 404, 'NOT_FOUND');
    expectError(await h.call('PATCH', `/api/v1/bills/${billId}/status`, t2, { status: 'COMPLETED' }), 404, 'NOT_FOUND');
    expect(data(await h.call('GET', '/api/v1/bills?view=receivable', t2)).items).toEqual([]);
    expect(data(await h.call('GET', '/api/v1/orders', t2)).items).toEqual([]);
    expect(data(await h.call('GET', '/api/v1/kitchen/members', t2)).items.map((m: any) => m.userId)).toEqual([u.id]);
    expectError(await h.call('PATCH', `/api/v1/chef/members/${A.userId}/payment-methods`, t2, { allowedPaymentTypes: ['HUG'] }), 404, 'NOT_FOUND');
    expectError(await h.call('PATCH', `/api/v1/inventory/batches`, t2, { ingredientId: (await h.prisma.ingredient.findFirstOrThrow({ where: { kitchenId: K } })).id, qty: 1 }), 404, 'NOT_FOUND');
    // 厨房 1 的账单/订单状态原封不动
    expect((await h.prisma.customerBill.findUniqueOrThrow({ where: { id: billId } })).status).toBe('COMPLETED');
    expect(await h.prisma.order.count({ where: { kitchenId: k2.id } })).toBe(0);
  });
});
