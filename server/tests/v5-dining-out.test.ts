import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { InjectOptions } from 'fastify';
import { signToken } from '../src/lib/jwt';
import { PRIVATE_TABLES } from '../src/lib/catalog';
import { normalizeDishKey } from '../src/modules/dining/service';
import { data, expectError, setupHarness, type Harness, type Joined } from './helpers';

/** v5：出去吃 —— 宝藏餐厅 / 招牌菜反筛 / 东八区自然日外出记录（真 SQLite + 真 Fastify inject，系统时间可控）。 */

const T_NOW = new Date('2026-12-21T22:30:00+08:00'); // 东八区 12-21 深夜
const TODAY = '2026-12-21';

describe('normalizeDishKey', () => {
  it('去首尾、压空白、小写', () => {
    expect(normalizeDishKey('  毛血旺 ')).toBe('毛血旺');
    expect(normalizeDishKey('Mapo   Tofu')).toBe('mapo tofu');
  });
});

describe('v5 出去吃', () => {
  let h: Harness;
  let chef: Joined;
  let diner: Joined;
  let chefB: Joined;

  const R = '/api/v1/dining/restaurants';
  const REC = '/api/v1/dining/records';
  const list = async (qs = '', token = diner.token) => data<any>(await h.call('GET', `${R}${qs}`, token));
  const create = (payload: InjectOptions['payload'], token = diner.token) => h.call('POST', R, token, payload);
  const records = async (qs = '', token = diner.token) => data<any>(await h.call('GET', `${REC}${qs}`, token));

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T_NOW);
    h = await setupHarness();
    chef = await h.joined('chef-dining', 'CHEF');
    diner = await h.joined('diner-dining', 'DINER');
    const kb = await h.prisma.kitchen.create({ data: { name: '隔壁厨房', isDefault: false } });
    const mb = await h.prisma.kitchenMember.create({ data: { kitchenId: kb.id, userId: diner.userId, currentRole: 'CHEF', allowedPaymentTypes: '[]' } });
    chefB = { ...diner, token: signToken({ userId: mb.userId, kitchenId: kb.id, role: 'CHEF', scope: 'member' }), kitchenId: kb.id, currentRole: 'CHEF' };
  });
  afterAll(async () => { await h?.cleanup(); });

  let A: any; let B: any; let C: any;

  it('未登录一律 401', async () => {
    expectError(await h.call('GET', R), 401, 'UNAUTHORIZED');
    expectError(await h.call('POST', REC, undefined, { restaurantId: 'x' }), 401, 'UNAUTHORIZED');
  });

  it('食客建餐厅含初始招牌菜；大厨重名 409；非法字段 400', async () => {
    const r = await create({ name: ' 蜀大侠 ', cuisine: '川菜', area: '国贸', rating: 5, dishes: [{ name: '毛血旺' }, { name: '鸭肠', isMustOrder: false }] }, diner.token);
    expect(r.statusCode, r.body).toBe(201);
    A = r.json().data.restaurant;
    expect(A.name).toBe('蜀大侠');
    expect(A.dishes.map((d: any) => [d.name, d.isMustOrder])).toEqual([['毛血旺', true], ['鸭肠', false]]);
    expect(r.json().data.todayDateKey).toBe(TODAY);

    expectError(await create({ name: '蜀大侠', cuisine: '川菜' }, chef.token), 409, 'DUPLICATE_NAME');
    // 大厨也能建：店 B / 店 C
    B = data<any>(await create({ name: '太二酸菜鱼', cuisine: '川菜', area: '望京', rating: 4, dishes: [{ name: '毛血旺' }, { name: '酸菜鱼' }] }, chef.token)).restaurant;
    C = data<any>(await create({ name: '全聚德', cuisine: '京菜', area: '前门', isFavorite: true, rating: 3, dishes: [{ name: '烤鸭' }] }, chef.token)).restaurant;
    expect(B.id).toBeTruthy();

    expectError(await create({ name: '' }), 400, 'VALIDATION_ERROR');
    expectError(await create({ name: 'x', rating: 6 }), 400, 'VALIDATION_ERROR');
    expectError(await create({ name: 'x', avgPriceYuan: -1 }), 400, 'VALIDATION_ERROR');
    expectError(await create({ name: 'x', foo: 1 }), 400, 'VALIDATION_ERROR');
    // 同批内重名：按 nameLower 去重只写一条
    const dedup = await create({ name: 'x', dishes: [{ name: 'a' }, { name: ' a ' }] }, chefB.token);
    expect(dedup.statusCode, dedup.body).toBe(201);
    expect(dedup.json().data.restaurant.dishes.map((d: any) => d.name)).toEqual(['a']);
  });

  it('按菜品反筛 + 命中高亮 + 热门胶囊', async () => {
    const d = await list(`?dish=${encodeURIComponent(' 毛血旺 ')}`);
    expect(d.restaurants.map((r: any) => r.name).sort()).toEqual(['太二酸菜鱼', '蜀大侠']);
    for (const r of d.restaurants) expect(r.matchedDishes.map((x: any) => x.name)).toEqual(['毛血旺']);
    expect(d.todayDateKey).toBe(TODAY);
    expect(d.popularDishes[0]).toEqual({ name: '毛血旺', restaurantCount: 2, mustOrderCount: 2 });
    expect(d.cuisines).toEqual(['川菜', '京菜']);
    // 反筛时热门胶囊与菜系仍基于全厨房，不受筛选影响
    expect(d.popularDishes.map((x: any) => x.name)).toContain('烤鸭');
    // 无筛选词 matchedDishes 为空
    expect((await list()).restaurants.every((r: any) => r.matchedDishes.length === 0)).toBe(true);
  });

  it('菜系 / 关键词 / 最爱组合筛选与排序', async () => {
    const all = await list();
    // 库里 C 最爱、B 评分 4、A 评分 5 → 最爱优先，再评分
    expect(all.restaurants.map((r: any) => r.name)).toEqual(['全聚德', '蜀大侠', '太二酸菜鱼']);
    expect((await list('?cuisine=川菜&favoriteOnly=1')).restaurants).toEqual([]);
    data<any>(await h.call('PATCH', `${R}/${B.id}`, diner.token, { isFavorite: true }));
    const fav = await list('?cuisine=川菜&favoriteOnly=1');
    expect(fav.restaurants.map((r: any) => r.name)).toEqual(['太二酸菜鱼']);
    expect((await list('?q=国贸')).restaurants.map((r: any) => r.name)).toEqual(['蜀大侠']);
    expect((await list('?q=烤鸭')).restaurants.map((r: any) => r.name)).toEqual(['全聚德']); // q 也匹配招牌菜名
    expect((await list('?q=不存在')).restaurants).toEqual([]);
    expectError(await h.call('GET', `${R}?favoriteOnly=maybe`, diner.token), 400, 'VALIDATION_ERROR');
  });

  it('同餐厅招牌菜去重 + 删菜保快照', async () => {
    const r = await h.call('POST', `${R}/${A.id}/dishes`, chef.token, { name: '口水鸡', priceYuan: 38, note: '微辣' });
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json().data.dish.nameLower).toBe('口水鸡');
    expectError(await h.call('POST', `${R}/${A.id}/dishes`, chef.token, { name: '毛血旺' }), 409, 'DUPLICATE_NAME');
    expectError(await h.call('POST', `${R}/${A.id}/dishes`, chef.token, { name: ' 毛血旺  ' }), 409, 'DUPLICATE_NAME');
    const mxw = A.dishes[0];
    // 改名成已有菜 → 409；改成自己 → 放行
    expectError(await h.call('PATCH', `/api/v1/dining/dishes/${A.dishes[1].id}`, chef.token, { name: '口水鸡' }), 409, 'DUPLICATE_NAME');
    expect((await h.call('PATCH', `/api/v1/dining/dishes/${A.dishes[1].id}`, chef.token, { name: '鸭肠 ', isMustOrder: true })).statusCode).toBe(200);

    // 记一笔吃了毛血旺 → 再删招牌菜 → 快照仍在
    const rec = await h.call('POST', REC, diner.token, { restaurantId: A.id, orderedDishes: ['毛血旺', ' 鸭肠 ', '毛血旺', '   '], costYuan: 128 });
    expect(rec.statusCode, rec.body).toBe(201);
    expect(rec.json().data.record.orderedDishes).toEqual(['毛血旺', '鸭肠']);
    expect(rec.json().data.record.costCents).toBe(12800);
    expect((await h.call('DELETE', `/api/v1/dining/dishes/${mxw.id}`, diner.token)).statusCode).toBe(200);
    const after = await list('', chef.token);
    const a = after.restaurants.find((x: any) => x.id === A.id);
    expect(a.dishes.map((d: any) => d.name)).toEqual(['鸭肠', '口水鸡']); // 必点优先
    expect(a.visitCount).toBe(1);
    expect(a.lastVisitDate).toBe(TODAY);
    expect((await records('', chef.token)).days[0].records[0].orderedDishes).toEqual(['毛血旺', '鸭肠']);
    expect(after.popularDishes.find((x: any) => x.name === '毛血旺').restaurantCount).toBe(1);
  });

  it('自然日记录：默认今天、历史补录、月统计、非法日期/金额', async () => {
    // 默认今天（东八区 12-21 22:30）
    expect((await records()).month).toBe('2026-12');
    expect((await records()).summary).toEqual({ visitCount: 1, restaurantCount: 1, totalCostCents: 12800, recordedCostCount: 1 });
    // 补录两笔到 11 月：12.5 元 + 不填金额
    // mock 登录没昵称 → payerName 兜底「小馆成员」
    const r1 = await h.call('POST', REC, chef.token, { restaurantId: B.id, visitDate: '2026-11-15', orderedDishes: ['酸菜鱼'], costYuan: 12.5, payerUserId: chef.userId, note: ' AA ' });
    expect(r1.statusCode, r1.body).toBe(201);
    expect(r1.json().data.record).toMatchObject({ visitDate: '2026-11-15', costCents: 1250, payerName: '小馆成员', note: 'AA', restaurantName: '太二酸菜鱼', cuisine: '川菜', area: '望京' });
    await h.call('POST', REC, chef.token, { restaurantId: B.id, visitDate: '2026-11-03', costYuan: null });
    await h.call('POST', REC, chef.token, { restaurantId: C.id, visitDate: '2026-12-05', costYuan: 0 });

    const nov = await records('?month=2026-11');
    expect(nov.month).toBe('2026-11');
    expect(nov.summary).toEqual({ visitCount: 2, restaurantCount: 1, totalCostCents: 1250, recordedCostCount: 1 });
    expect(nov.days.map((d: any) => d.dateKey)).toEqual(['2026-11-15', '2026-11-03']);
    const dec = await records('?month=2026-12');
    expect(dec.summary).toEqual({ visitCount: 2, restaurantCount: 2, totalCostCents: 12800, recordedCostCount: 2 });
    const all = await records('?month=ALL');
    expect(all.month).toBe('ALL');
    expect(all.summary).toEqual({ visitCount: 4, restaurantCount: 3, totalCostCents: 14050, recordedCostCount: 3 });
    expect(all.days.map((d: any) => d.dateKey)).toEqual(['2026-12-21', '2026-12-05', '2026-11-15', '2026-11-03']);
    expect((await records(`?restaurantId=${C.id}`)).summary.visitCount).toBe(1);

    // 非法：日期 / 金额 / 月份 / 多余字段 / 付款人不在本厨房
    for (const bad of [
      { restaurantId: A.id, visitDate: '2026-02-30' }, { restaurantId: A.id, visitDate: '2026-13-01' }, { restaurantId: A.id, visitDate: '2026-4-1' },
      { restaurantId: A.id, costYuan: -5 }, { restaurantId: A.id, costYuan: 12.345 }, { restaurantId: A.id, costYuan: '12.5' }, { restaurantId: A.id, costYuan: 'abc' },
      { restaurantId: A.id, payerUserId: 'nobody' }, { restaurantId: A.id, foo: 1 }, { visitDate: TODAY },
    ]) expectError(await h.call('POST', REC, diner.token, bad), 400, 'VALIDATION_ERROR');
    expectError(await h.call('GET', `${REC}?month=2026-13`, diner.token), 400, 'VALIDATION_ERROR');
    expectError(await h.call('GET', `${REC}?month=202612`, diner.token), 400, 'VALIDATION_ERROR');
    expect(await h.prisma.diningOutRecord.count({ where: { kitchenId: chef.kitchenId } })).toBe(4);

    // 改记录：清空金额、换付款人；删记录
    const rid = r1.json().data.record.id;
    const upd = await h.call('PATCH', `${REC}/${rid}`, diner.token, { costYuan: null, payerUserId: null, orderedDishes: ['酸菜鱼', '毛血旺'] });
    expect(upd.json().data.record).toMatchObject({ costCents: null, payerUserId: null, payerName: null, orderedDishes: ['酸菜鱼', '毛血旺'] });
    expect((await h.call('DELETE', `${REC}/${rid}`, diner.token)).statusCode).toBe(200);
    expect((await records('?month=2026-11')).summary.visitCount).toBe(1);
    expectError(await h.call('DELETE', `${REC}/${rid}`, diner.token), 404, 'NOT_FOUND');
    expectError(await h.call('PATCH', `${REC}/${rid}`, diner.token, { costYuan: -1 }), 400, 'VALIDATION_ERROR');
  });

  it('跨厨房隔离：厨房 B 碰厨房 A 的餐厅 / 招牌菜 / 记录一律 404', async () => {
    const t = chefB.token;
    const a = (await list('', chef.token)).restaurants.find((x: any) => x.id === A.id);
    const recA = (await records('?month=ALL', chef.token)).days.flatMap((d: any) => d.records)[0];
    expectError(await h.call('PATCH', `${R}/${A.id}`, t, { name: '改名' }), 404, 'NOT_FOUND');
    expectError(await h.call('DELETE', `${R}/${A.id}`, t), 404, 'NOT_FOUND');
    expectError(await h.call('POST', `${R}/${A.id}/dishes`, t, { name: '偷加菜' }), 404, 'NOT_FOUND');
    expectError(await h.call('PATCH', `/api/v1/dining/dishes/${a.dishes[0].id}`, t, { name: 'x' }), 404, 'NOT_FOUND');
    expectError(await h.call('DELETE', `/api/v1/dining/dishes/${a.dishes[0].id}`, t), 404, 'NOT_FOUND');
    expectError(await h.call('POST', REC, t, { restaurantId: A.id }), 404, 'NOT_FOUND');
    expectError(await h.call('PATCH', `${REC}/${recA.id}`, t, { note: 'x' }), 404, 'NOT_FOUND');
    expectError(await h.call('DELETE', `${REC}/${recA.id}`, t), 404, 'NOT_FOUND');
    expectError(await h.call('GET', `${REC}?restaurantId=${A.id}`, t), 404, 'NOT_FOUND');
    // 厨房 B 用厨房 A 的成员当付款人 → 400
    expectError(await h.call('POST', REC, t, { restaurantId: (await create({ name: 'B 的店' }, t)).json().data.restaurant.id, payerUserId: chef.userId }), 400, 'VALIDATION_ERROR');

    // 厨房 A 数据毫发无伤
    const after = await list('', chef.token);
    expect(after.restaurants.map((r: any) => r.name)).toEqual(['太二酸菜鱼', '全聚德', '蜀大侠']);
    expect(after.restaurants.find((x: any) => x.id === A.id).dishes.length).toBe(2);
    expect((await records('?month=ALL', chef.token)).summary.visitCount).toBe(3);
    // 厨房 B 列表看不到 A
    const b = await list('', t);
    expect(b.restaurants.map((r: any) => r.name)).toEqual(['B 的店', 'x']);
    expect(b.popularDishes).toEqual([{ name: 'a', restaurantCount: 1, mustOrderCount: 1 }]);
    expect((await records('', t)).summary.visitCount).toBe(0);
  });

  it('改记录切换餐厅落库（同厨房成功 / 跨厨房 404 / 记录不动）', async () => {
    const before = (await records('?month=ALL', chef.token)).days.flatMap((d: any) => d.records).find((r: any) => r.restaurantId === A.id);
    expect(before).toBeTruthy();
    // 同厨房：从店 A 切到店 C，餐厅快照信息跟着变
    const okRes = await h.call('PATCH', `${REC}/${before.id}`, diner.token, { restaurantId: C.id });
    expect(okRes.statusCode, okRes.body).toBe(200);
    expect(okRes.json().data.record).toMatchObject({ id: before.id, restaurantId: C.id, restaurantName: '全聚德', cuisine: '京菜', area: '前门' });
    expect((await h.prisma.diningOutRecord.findUnique({ where: { id: before.id } }))?.restaurantId).toBe(C.id);
    // 跨厨房：切到厨房 B 的店 → 404，记录仍挂在店 C
    const bShop = (await list('', chefB.token)).restaurants.find((r: any) => r.name === 'B 的店');
    expectError(await h.call('PATCH', `${REC}/${before.id}`, diner.token, { restaurantId: bShop.id }), 404, 'NOT_FOUND');
    expect((await h.prisma.diningOutRecord.findUnique({ where: { id: before.id } }))?.restaurantId).toBe(C.id);
    // 切回店 A，后面的用例沿用原计数
    expect((await h.call('PATCH', `${REC}/${before.id}`, diner.token, { restaurantId: A.id })).statusCode).toBe(200);
    expect((await records('?month=ALL', chef.token)).summary.visitCount).toBe(3);
  });

  it('金额上限：costYuan 超 10_000_000 元 POST / PATCH 一律 400', async () => {
    expectError(await h.call('POST', REC, diner.token, { restaurantId: A.id, costYuan: 10_000_000.01 }), 400, 'VALIDATION_ERROR');
    expectError(await h.call('POST', REC, diner.token, { restaurantId: A.id, costYuan: 21_474_836.48 }), 400, 'VALIDATION_ERROR'); // 刚好撑爆 Int32 分
    expectError(await h.call('POST', REC, diner.token, { restaurantId: A.id, costYuan: Number.MAX_SAFE_INTEGER }), 400, 'VALIDATION_ERROR');
    const recA = (await records('', chef.token)).days.flatMap((d: any) => d.records)[0];
    expectError(await h.call('PATCH', `${REC}/${recA.id}`, diner.token, { costYuan: 10_000_001 }), 400, 'VALIDATION_ERROR');
    expect((await h.prisma.diningOutRecord.findUnique({ where: { id: recA.id } }))?.costCents).toBe(recA.costCents);
    // 上限本身放行；餐厅 / 招牌菜单价同样设限
    const cap = await h.call('POST', REC, diner.token, { restaurantId: A.id, visitDate: '2026-10-01', costYuan: 10_000_000 });
    expect(cap.statusCode, cap.body).toBe(201);
    expect(cap.json().data.record.costCents).toBe(1_000_000_000);
    expectError(await create({ name: 'y', avgPriceYuan: 10_000_001 }, chefB.token), 400, 'VALIDATION_ERROR');
    expectError(await h.call('POST', `${R}/${A.id}/dishes`, diner.token, { name: 'z', priceYuan: 10_000_001 }), 400, 'VALIDATION_ERROR');
    expect((await h.call('DELETE', `${REC}/${cap.json().data.record.id}`, diner.token)).statusCode).toBe(200);
  });

  it('改餐厅不收 dishes：传了 400 且餐厅不变', async () => {
    expectError(await h.call('PATCH', `${R}/${A.id}`, diner.token, { dishes: [{ name: '偷偷加菜' }] }), 400, 'VALIDATION_ERROR');
    expectError(await h.call('PATCH', `${R}/${A.id}`, diner.token, { note: 'x', foo: 1 }), 400, 'VALIDATION_ERROR');
    expect((await list('', chef.token)).restaurants.find((x: any) => x.id === A.id).dishes.length).toBe(2);
  });

  it('改餐厅：重名 409、改最爱与评分反映到排序；删餐厅级联', async () => {
    expectError(await h.call('PATCH', `${R}/${C.id}`, diner.token, { name: '蜀大侠' }), 409, 'DUPLICATE_NAME');
    const u = await h.call('PATCH', `${R}/${C.id}`, diner.token, { name: '全聚德', rating: 5, note: '排队久' });
    expect(u.json().data.restaurant).toMatchObject({ name: '全聚德', rating: 5, note: '排队久' });
    expectError(await h.call('PATCH', `${R}/${C.id}`, diner.token, { rating: 0 }), 400, 'VALIDATION_ERROR');
    expect((await list()).restaurants[0].name).toBe('全聚德');
    expectError(await h.call('DELETE', `${R}/nope`, diner.token), 404, 'NOT_FOUND');
    expectError(await h.call('DELETE', '/api/v1/dining/dishes/nope', diner.token), 404, 'NOT_FOUND');
    expectError(await h.call('POST', `${R}/nope/dishes`, diner.token, { name: 'x' }), 404, 'NOT_FOUND');
  });

  it('目录隐私门禁：私人表清单含 3 张 dining 表', () => {
    for (const t of ['Restaurant', 'RestaurantDish', 'DiningOutRecord']) expect(PRIVATE_TABLES).toContain(t);
  });
});
