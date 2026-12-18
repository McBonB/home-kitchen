/**
 * v3-02：饭后打卡（成品照同步封面）+ 吃货日历 + 三大榜单 + 🏅 厨神成长徽章。
 * 真 SQLite + buildApp().inject()，不联网。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '../../shared/constants';
import { computeChefBadges, masteryTier, nextMasteryThreshold, nextMilestoneText, resolveTitle } from '../src/modules/review/badges';
import { signToken } from '../src/lib/jwt';
import { data, expectError, setupHarness, type Harness, type Joined } from './helpers';

let h: Harness;
let chefA: Joined; // 大厨 A
let chefB: Joined; // 大厨 B（与 A 互换掌勺）
let dinerA: Joined;
let dinerB: Joined;
let K: string;
let K2: string;
let k2Token: string;
let catId: string;
let X: string; // 番茄炒蛋
let Y: string; // 清炒时蔬
let Z: string; // 冬瓜汤
let W: string; // 待打卡专用菜（只出现在待打卡用例）
const DISH_NAMES: Record<string, string> = {};

const review = (token: string, orderId: string, payload: unknown) => h.call('POST', `/api/v1/orders/${orderId}/reviews`, token, payload as never);

/** 下单并由指定大厨一路推进到已开饭。servedAt 缺省固定为 2026-12-02（避免真实「现在」污染按月/按时间排序的断言），可显式指定（东八区跨日/连胜顺序用） */
const DEFAULT_SERVED_AT = new Date('2026-12-02T03:00:00Z');
async function serve(by: Joined, who: Joined, items: Array<{ dishId: string; quantity?: number }>, servedAt: Date = DEFAULT_SERVED_AT) {
  const o = (data(await h.call('POST', '/api/v1/orders', who.token, { items }))).order;
  for (const st of ['PREPARING', 'COOKING', 'SERVED']) {
    const r = await h.call('PATCH', `/api/v1/orders/${o.id}/status`, by.token, { status: st });
    expect(r.statusCode, r.body).toBe(200);
  }
  if (servedAt) await h.prisma.order.update({ where: { id: o.id }, data: { servedAt } });
  return h.prisma.order.findUniqueOrThrow({ where: { id: o.id } });
}
const mkDish = (name: string, extra: Record<string, unknown> = {}) => h.prisma.dish.create({ data: { kitchenId: K, categoryId: catId, name, defaultPaymentType: 'HUG', defaultPrice: 1, ...extra } });
const stats = (token: string, month?: string) => h.call('GET', `/api/v1/stats/dining${month ? `?month=${month}` : ''}`, token);

beforeAll(async () => {
  h = await setupHarness();
  chefA = await h.joined('rv-chef-a', 'CHEF');
  chefB = await h.joined('rv-chef-b', 'CHEF');
  dinerA = await h.joined('rv-diner-a', 'DINER');
  dinerB = await h.joined('rv-diner-b', 'DINER');
  K = chefA.kitchenId;
  // 另一个厨房：直接造成员并签 token（不经过默认厨房入驻）
  K2 = (await h.prisma.kitchen.create({ data: { name: '隔壁厨房', isDefault: false } })).id;
  const u2 = await h.prisma.user.create({ data: { openid: 'rv-k2-user', nickname: '隔壁食客' } });
  await h.prisma.kitchenMember.create({ data: { kitchenId: K2, userId: u2.id, currentRole: 'DINER', allowedPaymentTypes: '["COIN","HUG","KISS","SLEEP"]' } });
  k2Token = signToken({ userId: u2.id, kitchenId: K2, role: 'DINER', scope: 'member' });
  catId = (await h.prisma.category.findFirstOrThrow({ where: { kitchenId: K } })).id;
  X = (await mkDish('番茄炒蛋')).id;
  Y = (await mkDish('清炒时蔬')).id;
  Z = (await mkDish('冬瓜汤')).id;
  W = (await mkDish('白灼菜心')).id;
  for (const [id, n] of [[X, '番茄炒蛋'], [Y, '清炒时蔬'], [Z, '冬瓜汤'], [W, '白灼菜心']]) DISH_NAMES[id] = n;
});

afterAll(async () => {
  await h.cleanup();
});

describe('纯函数 badges.ts', () => {
  it('段位与熟练度阈值', () => {
    expect(resolveTitle(0, 0, 0)).toEqual({ title: '见习小厨', level: 1 });
    expect(resolveTitle(4, 3, 0)).toEqual({ title: '私房能手', level: 2 });
    expect(resolveTitle(5, 0, 0)).toEqual({ title: '私房能手', level: 2 });
    expect(resolveTitle(20, 8, 0)).toEqual({ title: '家庭大厨', level: 3 });
    expect(resolveTitle(30, 15, 0)).toEqual({ title: '米其林私厨', level: 4 });
    expect(resolveTitle(2, 1, 5)).toEqual({ title: '米其林私厨', level: 4 }); // 连胜直通
    expect(resolveTitle(40, 14, 0)).toEqual({ title: '家庭大厨', level: 3 }); // 五星不够不升级
    expect(masteryTier(4)).toBeNull();
    expect(masteryTier(5)).toBe('SKILLED');
    expect(masteryTier(10)).toBe('EXPERT');
    expect(masteryTier(20)).toBe('MASTER');
    expect(nextMasteryThreshold(0)).toBe(5);
    expect(nextMasteryThreshold(5)).toBe(10);
    expect(nextMasteryThreshold(10)).toBe(20);
    expect(nextMasteryThreshold(20)).toBeNull();
    expect(nextMilestoneText(1, 2, 1)).toBe('再做 3 顿或收 2 个五星升级「私房能手」');
    expect(nextMilestoneText(2, 12, 6)).toBe('再做 3 顿且收 2 个五星升级「家庭大厨」');
    expect(nextMilestoneText(3, 30, 14)).toBe('再做 0 顿且收 1 个五星升级「米其林私厨」');
    expect(nextMilestoneText(4, 99, 99)).toBe('已登顶米其林私厨！');
  });

  it('连胜：全 5 星连着累加，出现非 5 星清零，没人评价的订单不打断', () => {
    const members = [{ userId: 'c', nickname: 'c', avatarUrl: null, currentRole: 'CHEF' }];
    const t = (i: number) => new Date(Date.UTC(2026, 0, 1 + i));
    const orders = [0, 1, 2, 3, 4, 5].map((i) => ({ id: `o${i}`, chefId: 'c', servedAt: t(i), createdAt: t(i), items: [{ dishId: 'd', quantity: 1 }] }));
    const reviews = [
      { orderId: 'o0', chefId: 'c', rating: 5 }, { orderId: 'o1', chefId: 'c', rating: 5 }, { orderId: 'o2', chefId: 'c', rating: 4 },
      { orderId: 'o4', chefId: 'c', rating: 5 }, { orderId: 'o5', chefId: 'c', rating: 5 },
    ];
    const [b] = computeChefBadges(members, orders, reviews, new Map([['d', '菜']]));
    expect(b).toMatchObject({ servedOrderCount: 6, reviewCount: 5, fiveStarCount: 4, maxFiveStarStreak: 2, avgRating: 4.8, title: '私房能手', level: 2 });
    expect(b.dishMasteries).toEqual([{ dishId: 'd', dishName: '菜', count: 6, tier: 'SKILLED', tierLabel: '🥉 熟练', threshold: 5 }]);
    expect(b.upcoming).toEqual([{ dishId: 'd', dishName: '菜', count: 6, nextThreshold: 10 }]);
  });
});

describe('饭后打卡：状态 / 当事人 / 本单菜品 / 防重复', () => {
  it('未开饭订单（PENDING / PREPARING / COOKING / CANCELLED）打卡一律 400', async () => {
    const o = (data(await h.call('POST', '/api/v1/orders', dinerA.token, { items: [{ dishId: Y }] }))).order;
    expectError(await review(dinerA.token, o.id, { dishId: Y, rating: 5 }), 400, ERROR_CODES.VALIDATION_ERROR);
    await h.call('PATCH', `/api/v1/orders/${o.id}/status`, chefA.token, { status: 'PREPARING' });
    expectError(await review(dinerA.token, o.id, { dishId: Y, rating: 5 }), 400, ERROR_CODES.VALIDATION_ERROR);
    await h.call('PATCH', `/api/v1/orders/${o.id}/status`, chefA.token, { status: 'COOKING' });
    expectError(await review(dinerA.token, o.id, { dishId: Y, rating: 5 }), 400, ERROR_CODES.VALIDATION_ERROR);
    const o2 = (data(await h.call('POST', '/api/v1/orders', dinerA.token, { items: [{ dishId: Y }] }))).order;
    expect((await h.call('PATCH', `/api/v1/orders/${o2.id}/cancel`, chefA.token)).statusCode).toBe(200);
    expect(await h.prisma.order.findUniqueOrThrow({ where: { id: o2.id } })).toMatchObject({ status: 'CANCELLED' });
    expectError(await review(dinerA.token, o2.id, { dishId: Y, rating: 5 }), 400, ERROR_CODES.VALIDATION_ERROR);
    expect(await h.prisma.review.count()).toBe(0);
  });

  it('非本单食客 403 FORBIDDEN；本单没有的菜 400；重复打卡 409 REVIEW_ALREADY_EXISTS', async () => {
    const o = await serve(chefA, dinerA, [{ dishId: X, quantity: 2 }, { dishId: Y }]);
    const r403 = await review(dinerB.token, o.id, { dishId: X, rating: 5 });
    expectError(r403, 403, ERROR_CODES.FORBIDDEN);
    expect(r403.json().error.message).toBe('只有本单食客可以打卡评价');
    expectError(await review(dinerA.token, o.id, { dishId: Z, rating: 5 }), 400, ERROR_CODES.VALIDATION_ERROR);
    expectError(await review(dinerA.token, 'no-such-order', { dishId: X, rating: 5 }), 404, ERROR_CODES.NOT_FOUND);
    const ok = await review(dinerA.token, o.id, { dishId: X, rating: 5, praiseTags: ['色香味俱全'], comment: '好', syncToCover: false });
    expect(ok.statusCode, ok.body).toBe(201);
    const dup = await review(dinerA.token, o.id, { dishId: X, rating: 3 });
    expectError(dup, 409, ERROR_CODES.REVIEW_ALREADY_EXISTS);
    expect(dup.json().error.message).toBe('这道菜已经打过卡啦');
    // 同单另一道菜仍可打卡；Review 记到大厨 A 名下
    expect((await review(dinerA.token, o.id, { dishId: Y, rating: 4 })).statusCode).toBe(201);
    expect(await h.prisma.review.findMany({ where: { orderId: o.id } })).toEqual(expect.arrayContaining([expect.objectContaining({ dishId: X, chefId: chefA.userId, dinerId: dinerA.userId, kitchenId: K })]));
  });

  it('Zod strict：多传字段 / 外链图片 / 星级越界 / 空 dishId → 400', async () => {
    const o = await serve(chefA, dinerB, [{ dishId: Z }]);
    expectError(await review(dinerB.token, o.id, { dishId: Z, rating: 5, hacker: true }), 400, ERROR_CODES.VALIDATION_ERROR);
    expectError(await review(dinerB.token, o.id, { dishId: Z, rating: 5, photoUrl: 'https://evil.example/x.jpg' }), 400, ERROR_CODES.VALIDATION_ERROR);
    expectError(await review(dinerB.token, o.id, { dishId: Z, rating: 5, photoUrl: '/uploads/../etc/passwd' }), 400, ERROR_CODES.VALIDATION_ERROR);
    expectError(await review(dinerB.token, o.id, { dishId: Z, rating: 0 }), 400, ERROR_CODES.VALIDATION_ERROR);
    expectError(await review(dinerB.token, o.id, { dishId: Z, rating: 6 }), 400, ERROR_CODES.VALIDATION_ERROR);
    expectError(await review(dinerB.token, o.id, { dishId: '', rating: 5 }), 400, ERROR_CODES.VALIDATION_ERROR);
    expectError(await review(dinerB.token, o.id, { dishId: Z, rating: 5, praiseTags: new Array(9).fill('好') }), 400, ERROR_CODES.VALIDATION_ERROR);
    expectError(await review(dinerB.token, o.id, { dishId: Z, rating: 5, praiseTags: ['一二三四五六七八九十一二三四五六七'] }), 400, ERROR_CODES.VALIDATION_ERROR);
    expectError(await review(dinerB.token, o.id, { dishId: Z, rating: 5, comment: '长'.repeat(301) }), 400, ERROR_CODES.VALIDATION_ERROR);
    expect(await h.prisma.review.count({ where: { dishId: Z } })).toBe(0);
  });
});

describe('饭后打卡：成品照同步封面 + avgRating 精度', () => {
  it('传图 + syncToCover → Dish.coverUrl 更新且 syncedToCover=true；不传图即使 syncToCover=true 也不覆盖', async () => {
    await h.prisma.dish.update({ where: { id: Y }, data: { coverUrl: '/uploads/2026-12/old.webp' } });
    // 此前 Y 只有 A 的一个 4 星；B 再打 5 星 → (4+5)/2 = 4.5
    const oSync = await serve(chefB, dinerB, [{ dishId: Y }]);
    const r = await review(dinerB.token, oSync.id, { dishId: Y, rating: 5, photoUrl: '/uploads/2026-12/new.webp', syncToCover: true, comment: null, praiseTags: [] });
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json().data).toMatchObject({ coverSynced: true, dishAvgRating: 4.5 });
    expect(await h.prisma.dish.findUniqueOrThrow({ where: { id: Y } })).toMatchObject({ coverUrl: '/uploads/2026-12/new.webp' });
    expect(await h.prisma.review.findFirstOrThrow({ where: { orderId: oSync.id } })).toMatchObject({ photoUrl: '/uploads/2026-12/new.webp', syncedToCover: true, comment: null });

    const oNo = await serve(chefB, dinerA, [{ dishId: Y }]);
    const r2 = await review(dinerA.token, oNo.id, { dishId: Y, rating: 5, syncToCover: true });
    expect(r2.json().data).toMatchObject({ coverSynced: false });
    expect(await h.prisma.dish.findUniqueOrThrow({ where: { id: Y } })).toMatchObject({ coverUrl: '/uploads/2026-12/new.webp' });
    expect(await h.prisma.review.findFirstOrThrow({ where: { orderId: oNo.id } })).toMatchObject({ syncedToCover: false, photoUrl: null });

    // 传图但不同步：封面不动，syncedToCover=false
    const oKeep = await serve(chefB, dinerB, [{ dishId: Z }]);
    await review(dinerB.token, oKeep.id, { dishId: Z, rating: 5, photoUrl: '/uploads/2026-12/z.webp', syncToCover: false });
    expect(await h.prisma.dish.findUniqueOrThrow({ where: { id: Z } })).toMatchObject({ coverUrl: null, avgRating: 5 });
    expect(await h.prisma.review.findFirstOrThrow({ where: { orderId: oKeep.id } })).toMatchObject({ photoUrl: '/uploads/2026-12/z.webp', syncedToCover: false });
  });

  it('多条评价后 Dish.avgRating 四舍五入保留 1 位小数', async () => {
    // X：A 已打 5 星（A 的 o），再由 B 打 4、4 → (5+4+4)/3 = 4.333 → 4.3
    const o1 = await serve(chefA, dinerB, [{ dishId: X }]);
    await review(dinerB.token, o1.id, { dishId: X, rating: 4 });
    expect(await h.prisma.dish.findUniqueOrThrow({ where: { id: X } })).toMatchObject({ avgRating: 4.5 });
    const o2 = await serve(chefA, dinerA, [{ dishId: X }]);
    const r = await review(dinerA.token, o2.id, { dishId: X, rating: 4 });
    expect(r.json().data.dishAvgRating).toBe(4.3);
    expect(await h.prisma.dish.findUniqueOrThrow({ where: { id: X } })).toMatchObject({ avgRating: 4.3 });
  });
});

describe('待打卡订单与打卡流', () => {
  it('pending-orders：只出我的已开饭且至少 1 道未打卡的订单；同单同菜合并；打完卡消失', async () => {
    // 评价按「单」算：B 在别的单夸过 Y，不影响这一单的 Y 待打卡状态
    const o = await serve(chefA, dinerB, [{ dishId: Y }, { dishId: Y, quantity: 2 }, { dishId: W }], new Date('2026-12-05T03:00:00Z'));
    let items = data(await h.call('GET', '/api/v1/reviews/pending-orders', dinerB.token)).items;
    const row = items.find((x: any) => x.id === o.id);
    expect(row).toMatchObject({ chefId: chefA.userId, servedAt: expect.any(String) });
    expect(typeof row.chefNickname).toBe('string');
    expect(row.dishes).toHaveLength(2);
    expect(row.dishes.find((d: any) => d.dishId === Y)).toMatchObject({ dishName: '清炒时蔬', quantity: 3, reviewed: false, slotType: 'STAPLE', coverUrl: '/uploads/2026-12/new.webp' });
    expect(row.dishes.find((d: any) => d.dishId === W)).toMatchObject({ dishName: '白灼菜心', quantity: 1, reviewed: false, coverUrl: null });
    // 其他食客看不到我的订单
    expect(data(await h.call('GET', '/api/v1/reviews/pending-orders', dinerA.token)).items.some((x: any) => x.id === o.id)).toBe(false);
    await review(dinerB.token, o.id, { dishId: W, rating: 5 });
    items = data(await h.call('GET', '/api/v1/reviews/pending-orders', dinerB.token)).items;
    const mid = items.find((x: any) => x.id === o.id);
    expect(mid.dishes.find((d: any) => d.dishId === Y).reviewed).toBe(false); // Y 仍待打卡
    expect(mid.dishes.find((d: any) => d.dishId === W).reviewed).toBe(true);
    await review(dinerB.token, o.id, { dishId: Y, rating: 5 });
    items = data(await h.call('GET', '/api/v1/reviews/pending-orders', dinerB.token)).items;
    expect(items.some((x: any) => x.id === o.id)).toBe(false);
  });

  it('GET /reviews：按时间倒序、字段齐全、month/dishId/limit 过滤；非法 month 400', async () => {
    const items = data(await h.call('GET', '/api/v1/reviews', dinerA.token)).items;
    expect(items.length).toBeGreaterThanOrEqual(7);
    expect(items[0]).toMatchObject({ dishName: expect.any(String), dinerNickname: expect.any(String), praiseTags: expect.any(Array), dateKey: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
    expect(new Date(items[0].createdAt).getTime()).toBeGreaterThanOrEqual(new Date(items[1].createdAt).getTime());
    const onlyX = data(await h.call('GET', '/api/v1/reviews?dishId=' + X, dinerA.token)).items;
    expect(onlyX.length).toBeGreaterThan(0);
    expect(onlyX.every((x: any) => x.dishId === X)).toBe(true);
    const limited = data(await h.call('GET', '/api/v1/reviews?limit=2', dinerA.token)).items;
    expect(limited).toHaveLength(2);
    const future = data(await h.call('GET', '/api/v1/reviews?month=2030-01', dinerA.token)).items;
    expect(future).toEqual([]);
    expectError(await h.call('GET', '/api/v1/reviews?month=2026-13', dinerA.token), 400, ERROR_CODES.VALIDATION_ERROR);
    expectError(await h.call('GET', '/api/v1/reviews?month=abc', dinerA.token), 400, ERROR_CODES.VALIDATION_ERROR);
    expectError(await h.call('GET', '/api/v1/reviews?limit=101', dinerA.token), 400, ERROR_CODES.VALIDATION_ERROR);
  });
});

describe('GET /stats/dining：吃货日历 + 三大榜单', () => {
  it('东八区跨日边界：UTC 16:00+ 算次日；月份按东八区整月筛选', async () => {
    const T = (s: string) => new Date(s);
    // 之前用例的订单都是「现在」开饭：统一改到 far past，保证本月统计只含下面几单
    await h.prisma.order.updateMany({ where: { kitchenId: K, status: 'SERVED' }, data: { servedAt: T('2026-06-01T03:00:00Z') } });
    await h.prisma.review.updateMany({ where: { kitchenId: K }, data: { createdAt: T('2026-06-01T03:00:00Z') } });
    // 12-17 16:30Z = 东八区 12-18 01:30；12-15 02:00Z = 东八区 12-15 10:00；11-30 16:00Z = 东八区 12-01 00:00；12-31 16:00Z = 东八区 2027-01-01
    const o1 = await serve(chefA, dinerA, [{ dishId: X }], T('2026-12-17T16:30:00Z'));
    await serve(chefA, dinerA, [{ dishId: Y }], T('2026-12-15T02:00:00Z'));
    await serve(chefA, dinerB, [{ dishId: Z }], T('2026-11-30T16:00:00Z'));
    await serve(chefA, dinerB, [{ dishId: Z }], T('2026-12-31T16:00:00Z'));
    await h.prisma.review.create({ data: { kitchenId: K, orderId: o1.id, dishId: X, dinerId: dinerA.userId, chefId: chefA.userId, rating: 4, createdAt: T('2026-12-17T16:45:00Z'), photoUrl: '/uploads/2026-12/p.webp' } });
    const d = data(await stats(chefA.token, '2026-12'));
    const cal = d.calendar;
    expect(cal.month).toBe('2026-12');
    const day18 = cal.days.find((x: any) => x.date === '2026-12-18');
    expect(day18).toMatchObject({ mealCount: 1, reviewCount: 1, dishes: ['番茄炒蛋'], photos: ['/uploads/2026-12/p.webp'] });
    expect(cal.days.some((x: any) => x.date === '2026-12-01')).toBe(true);
    expect(cal.days.some((x: any) => x.date === '2026-12-15')).toBe(true);
    expect(cal.days.some((x: any) => x.date === '2027-01-01')).toBe(false);
    expect(cal.days.some((x: any) => x.date === '2026-11-30')).toBe(false);
    expect(cal.days.map((x: any) => x.date)).toEqual([...cal.days.map((x: any) => x.date)].sort());
    expect(cal.totalMeals).toBe(3);
    expect(cal.totalReviews).toBe(1);
    expect(cal.avgRating).toBe(4);
    // 1 月（2027）只有跨年那单
    const jan = data(await stats(chefA.token, '2027-01')).calendar;
    expect(jan).toMatchObject({ month: '2027-01', totalMeals: 1, totalReviews: 0, avgRating: 0, days: [expect.objectContaining({ date: '2027-01-01', mealCount: 1 })] });
    // 不传 month：当前东八区月份，结构完整
    const cur = data(await stats(chefA.token));
    expect(cur.calendar.month).toMatch(/^\d{4}-(0[1-9]|1[0-2])$/);
    expect(cur.calendar.days.every((x: any) => x.date.startsWith(cur.calendar.month))).toBe(true);
    expectError(await stats(chefA.token, '2026-12-01'), 400, ERROR_CODES.VALIDATION_ERROR);
    expectError(await stats(chefA.token, '202613'), 400, ERROR_CODES.VALIDATION_ERROR);
  });

  it('三大榜单：排除已取消订单；久未做榜单未做过的在售菜排最前且不含已下架菜', async () => {
    // 默认厨房自带整本菜单（全是「从未做过」）：先下架其余菜，让榜单只看这几道
    await h.prisma.dish.updateMany({ where: { kitchenId: K, isActive: true, id: { notIn: [X, Y, Z] } }, data: { isActive: false } });
    const R1 = (await mkDish('榜单菜一')).id;
    const R2 = (await mkDish('榜单菜二')).id;
    const R3 = (await mkDish('榜单菜三')).id;
    const R4 = (await mkDish('榜单菜四(将下架)')).id;
    const R5 = (await mkDish('榜单菜五(从未做)')).id;
    for (const [id, n] of [[R1, '榜单菜一'], [R2, '榜单菜二'], [R3, '榜单菜三'], [R5, '榜单菜五(从未做)']]) DISH_NAMES[id] = n;
    const T = (s: string) => new Date(s);
    await serve(chefA, dinerA, [{ dishId: R1, quantity: 2 }], T('2026-12-10T03:00:00Z'));
    await serve(chefA, dinerB, [{ dishId: R1 }], T('2026-12-12T03:00:00Z'));
    await serve(chefA, dinerA, [{ dishId: R2 }], T('2026-12-11T03:00:00Z'));
    await serve(chefA, dinerB, [{ dishId: R4 }], T('2026-12-01T03:00:00Z'));
    // 取消的单不算
    const oc = (data(await h.call('POST', '/api/v1/orders', dinerA.token, { items: [{ dishId: R3, quantity: 9 }] }))).order;
    await h.call('PATCH', `/api/v1/orders/${oc.id}/cancel`, chefA.token);
    await h.prisma.dish.update({ where: { id: R4 }, data: { isActive: false } });
    // R2 一个 5 星，R1 一个 3 星
    await review(dinerA.token, (await serve(chefA, dinerA, [{ dishId: R2 }], T('2026-12-13T03:00:00Z'))).id, { dishId: R2, rating: 5 });
    await review(dinerB.token, (await serve(chefA, dinerB, [{ dishId: R2 }], T('2026-12-09T03:00:00Z'))).id, { dishId: R2, rating: 5 });
    const oR1 = await serve(chefA, dinerB, [{ dishId: R1 }], T('2026-12-14T03:00:00Z'));
    await review(dinerB.token, oR1.id, { dishId: R1, rating: 3 });

    const { rankings } = data(await stats(chefA.token, '2026-12'));
    const m = rankings.mostOrdered;
    expect(m.find((x: any) => x.dishId === R1)).toMatchObject({ name: '榜单菜一', totalQuantity: 4, orderTimes: 3, slotType: expect.any(String) });
    expect(m.find((x: any) => x.dishId === R3)).toBeUndefined();
    for (let i = 1; i < m.length; i++) expect(m[i - 1].totalQuantity).toBeGreaterThanOrEqual(m[i].totalQuantity);
    expect(m.length).toBeLessThanOrEqual(10);

    const t = rankings.topRated;
    expect(t.find((x: any) => x.dishId === R2)).toMatchObject({ avgRating: 5, reviewCount: 2, slotType: expect.any(String) });
    expect(t.find((x: any) => x.dishId === R1)).toMatchObject({ avgRating: 3, reviewCount: 1 });
    expect(t[0].dishId).toBe(R2);
    for (let i = 1; i < t.length; i++) {
      expect(t[i - 1].avgRating).toBeGreaterThanOrEqual(t[i].avgRating);
      if (t[i - 1].avgRating === t[i].avgRating) expect(t[i - 1].reviewCount).toBeGreaterThanOrEqual(t[i].reviewCount);
    }
    expect(t.length).toBeLessThanOrEqual(10);

    const l = rankings.longTimeNoCook;
    // R5、R3 从未做过（R3 的单被取消不算）→ 并列按名字升序排最前；R4 已下架不出现
    const nulls = l.slice(0, 2).map((x: any) => x.dishId);
    expect(nulls).toEqual([R3, R5].sort((a, b) => DISH_NAMES[a].localeCompare(DISH_NAMES[b], 'zh-Hans-CN')));
    for (const id of nulls) expect(l.find((x: any) => x.dishId === id)).toMatchObject({ lastOrderedAt: null, daysSince: null, slotType: expect.any(String) });
    expect(l.some((x: any) => x.dishId === R4)).toBe(false);
    const rest = l.slice(2);
    // 剩下按最近一次非取消订单（含未开饭的，取 servedAt ?? createdAt）时间升序：
    // R2(12-13) → R1(12-14) → X(12-17) → Y(第一个用例里那单 COOKING，刚刚下的) → Z(跨年那单 12-31T16Z)
    expect(rest.map((x: any) => x.dishId)).toEqual([R2, R1, X, Y, Z]);
    expect(new Date(rest[4].lastOrderedAt).toISOString()).toBe('2026-12-31T16:00:00.000Z');
    expect(l).toHaveLength(7);
    const ts = rest.map((x: any) => new Date(x.lastOrderedAt).getTime());
    for (let i = 1; i < ts.length; i++) expect(ts[i - 1]).toBeLessThanOrEqual(ts[i]);
    expect(rest.every((x: any) => x.daysSince !== null && x.daysSince >= 0)).toBe(true);
  });
});

describe('厨神徽章：A / B 互换掌勺成绩完全隔离', () => {
  it('各自 servedOrderCount / fiveStarCount / maxFiveStarStreak（连 5 顿五星解锁米其林私厨）/ 单菜熟练度互不混淆', async () => {
    // 全新的两位大厨、两位食客与一道菜，保证计数不受前面用例污染
    const A2 = await h.joined('rv-chef-swapa', 'CHEF');
    const B2 = await h.joined('rv-chef-swapb', 'CHEF');
    const dC = await h.joined('rv-diner-c', 'DINER');
    const dD = await h.joined('rv-diner-d', 'DINER');
    const S = (await mkDish('红烧肉')).id;
    const T = (d: number, h: number) => new Date(Date.UTC(2026, 10, d, h));
    // 两人交替掌勺（时间上交错），互换时成绩必须彻底隔离
    // A2：连 5 顿全 5 星，每顿 S ×4 → S 熟练度 20（大师）；连胜直通 Level 4
    // B2：6 顿，评价 5,4,5,5,5,5 → 连胜 4、五星 5；每顿 S ×1 → S 熟练度 6（熟练）
    const bRatings = [5, 4, 5, 5, 5, 5];
    for (let i = 0; i < 6; i++) {
      if (i < 5) {
        const o = await serve(A2, dC, [{ dishId: S, quantity: 4 }], T(1 + i * 2, 2));
        await review(dC.token, o.id, { dishId: S, rating: 5 });
      }
      const ob = await serve(B2, dD, [{ dishId: S, quantity: 1 }], T(1 + i * 2 + 1, 2));
      await review(dD.token, ob.id, { dishId: S, rating: bRatings[i] });
    }
    const { chefBadges } = data(await stats(A2.token));
    const a = chefBadges.find((x: any) => x.userId === A2.userId);
    const b = chefBadges.find((x: any) => x.userId === B2.userId);
    expect(a).toMatchObject({ currentRole: 'CHEF', servedOrderCount: 5, reviewCount: 5, avatarUrl: null, userId: A2.userId });
    expect(b).toMatchObject({ currentRole: 'CHEF', servedOrderCount: 6 });
    // A 的 S 熟练度只算 A 自己的已开饭单：5 顿 × 4 = 20；B 的 S 只算 B 的 6 顿 × 1 = 6
    const aX = a.dishMasteries.find((x: any) => x.dishId === S);
    const bX = b.dishMasteries.find((x: any) => x.dishId === S);
    expect(aX).toMatchObject({ dishName: '红烧肉', count: 20, tier: 'MASTER', tierLabel: '🥇 大师', threshold: 20 });
    expect(bX).toMatchObject({ dishName: '红烧肉', count: 6, tier: 'SKILLED', tierLabel: '🥉 熟练', threshold: 5 });
    expect(b.dishMasteries.find((x: any) => x.dishId === S && x.tier === 'MASTER')).toBeUndefined();
    expect(a.dishMasteries.find((x: any) => x.dishId === S && x.tier === 'SKILLED')).toBeUndefined();
    // 评价里的 chefId 决定归属：A 的 5 条 5 星全在 A 名下；B 的 6 条（含 1 个 4 星）在 B 名下
    expect(a.fiveStarCount).toBe(5);
    expect(a.maxFiveStarStreak).toBe(5);
    expect(a.title).toBe('米其林私厨');
    expect(a.level).toBe(4);
    expect(a.nextMilestoneText).toBe('已登顶米其林私厨！');
    expect(b.servedOrderCount).toBe(6);
    expect(b.reviewCount).toBe(6);
    expect(b.fiveStarCount).toBe(5);
    expect(b.avgRating).toBe(4.8);
    expect(b.maxFiveStarStreak).toBe(4);
    expect(b.title).toBe('私房能手');
    expect(b.level).toBe(2);
    expect(b.dishMasteries.every((x: any) => x.count <= 6)).toBe(true);
    expect(b.upcoming).toEqual([{ dishId: S, dishName: '红烧肉', count: 6, nextThreshold: 10 }]);
    expect(a.upcoming).toEqual([]); // 20 已是最高档
    // 段位提示：B 再做 9 顿且收 3 个五星升「家庭大厨」
    expect(b.nextMilestoneText).toBe('再做 9 顿且收 3 个五星升级「家庭大厨」');
    // 其他大厨（chefA / chefB）也有自己的卡，且不含 A2/B2 的菜的成绩
    const other = chefBadges.find((x: any) => x.userId === chefB.userId);
    expect(other.servedOrderCount).toBeGreaterThan(0);
    expect(other.dishMasteries.some((x: any) => x.dishId === S)).toBe(false);
  });
});

describe('跨厨房隔离与登录墙', () => {
  it('另一厨房 token：打卡 404、待打卡 / 打卡流 / 统计零串数据', async () => {
    const orderInK = await h.prisma.order.findFirstOrThrow({ where: { kitchenId: K, status: 'SERVED', dinerId: dinerB.userId }, orderBy: { createdAt: 'desc' } });
    expectError(await review(k2Token, orderInK.id, { dishId: X, rating: 5 }), 404, ERROR_CODES.NOT_FOUND);
    expect(data(await h.call('GET', '/api/v1/reviews/pending-orders', k2Token)).items).toEqual([]);
    expect(data(await h.call('GET', '/api/v1/reviews', k2Token)).items).toEqual([]);
    const d = data(await stats(k2Token));
    expect(d.calendar).toMatchObject({ totalMeals: 0, totalReviews: 0, avgRating: 0, days: [] });
    expect(d.rankings).toEqual({ mostOrdered: [], topRated: [], longTimeNoCook: [] });
    expect(d.chefBadges.map((x: any) => x.userId)).toEqual([expect.any(String)]);
    expect(d.chefBadges.some((x: any) => x.userId === chefA.userId || x.userId === chefB.userId)).toBe(false);
    expect(await h.prisma.review.count({ where: { kitchenId: K2 } })).toBe(0);
  });

  it('无 token → 401', async () => {
    for (const [m, u] of [['GET', '/api/v1/reviews/pending-orders'], ['GET', '/api/v1/reviews'], ['GET', '/api/v1/stats/dining']] as const) expectError(await h.call(m, u), 401, ERROR_CODES.UNAUTHORIZED);
    expectError(await h.call('POST', '/api/v1/orders/x/reviews', undefined, { dishId: X, rating: 5 }), 401, ERROR_CODES.UNAUTHORIZED);
  });
});
