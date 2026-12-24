/** v7-01：管理后台后端补齐——菜品彻底删除、食材彻底删除、邀请码登录 Web 后台。真 SQLite + app.inject()，不联网。 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupHarness, data, expectError, type Harness } from './helpers';
import { DISH_HAS_HISTORY_MESSAGE } from '../src/modules/menu/service';
import { INGREDIENT_IN_USE_MESSAGE } from '../src/modules/ingredient/service';
import { WEB_INVITE_INVALID_MESSAGE } from '../src/modules/auth/invite';

let h: Harness;
type WebLogin = { token: string; userId: string; kitchenId: string; currentRole: string; kitchen: { id: string; name: string }; user: { id: string; nickname: string | null } };

async function pre(code: string) {
  const r = await h.call('POST', '/api/v1/auth/wx-login', undefined, { code });
  expect(r.statusCode, r.body).toBe(200);
  expect(r.json().data.joined, r.body).toBe(false);
  return r.json().data.preToken as string;
}
async function createKitchen(code: string, name: string) {
  const r = await h.call('POST', '/api/v1/auth/create-kitchen', await pre(code), { name });
  expect(r.statusCode, r.body).toBe(200);
  return r.json().data as WebLogin;
}
async function byInvite(payload: Record<string, unknown>) {
  const r = await h.call('POST', '/api/v1/auth/web-login-by-invite', undefined, payload);
  return { r, d: r.statusCode === 200 ? ({ ...(r.json().data as WebLogin), userId: (r.json().data as WebLogin).user.id }) : undefined };
}
async function inviteOf(token: string) {
  const r = await h.call('GET', '/api/v1/kitchen/invite', token);
  expect(r.statusCode, r.body).toBe(200);
  return r.json().data as { kitchenId: string; inviteCode: string };
}

beforeAll(async () => {
  h = await setupHarness();
});
afterAll(async () => {
  await h.cleanup();
});

// ---------------------------------------------------------------- 菜品
describe('DELETE /dishes/:id（软下架不变 / hard=true 彻底删除）', () => {
  const mkDish = (name: string, kitchenId: string, categoryId: string) =>
    h.prisma.dish.create({ data: { kitchenId, categoryId, name, defaultPaymentType: 'HUG', defaultPrice: 1 } });
  const mkIngredient = (name: string, kitchenId: string) => h.prisma.ingredient.create({ data: { kitchenId, name, unit: '个', storageZone: 'FRIDGE', trackingMode: 'BATCH', defaultShelfLifeDays: 3, expiryWarnDays: 1, stockStatus: 'SUFFICIENT' } });
  const dishIds = { soft: '', hard: '', ordered: '', reviewed: '', wish: '' } as Record<string, string>;
  let K: string, catId: string, chefToken: string, dinerToken: string;

  beforeAll(async () => {
    const chef = await h.joined('v7-dish-chef', 'CHEF');
    const diner = await h.joined('v7-dish-diner', 'DINER');
    K = chef.kitchenId;
    chefToken = chef.token;
    dinerToken = diner.token;
    catId = (await h.prisma.category.findFirstOrThrow({ where: { kitchenId: K } })).id;
    for (const k of Object.keys(dishIds)) {
      const d = await mkDish(`v7-${k}`, K, catId);
      dishIds[k] = d.id;
      const ing = await mkIngredient(`v7-原料-${k}`, K);
      await h.prisma.dishIngredient.create({ data: { dishId: d.id, ingredientId: ing.id, quantity: 1 } });
      await h.prisma.recipeStep.create({ data: { dishId: d.id, stepOrder: 1, instruction: '切' } });
      await h.prisma.recipeStep.create({ data: { dishId: d.id, stepOrder: 2, instruction: '炒' } });
    }
    // 一道有历史订单、一道有打卡记录、一道被许愿「已转菜品」引用
    const o1 = data(await h.call('POST', '/api/v1/orders', dinerToken, { items: [{ dishId: dishIds.ordered }] })).order;
    const o2 = data(await h.call('POST', '/api/v1/orders', dinerToken, { items: [{ dishId: dishIds.reviewed }] })).order;
    for (const o of [o1, o2]) for (const st of ['PREPARING', 'COOKING', 'SERVED']) expect((await h.call('PATCH', `/api/v1/orders/${o.id}/status`, chefToken, { status: st })).statusCode).toBe(200);
    expect((await h.call('POST', `/api/v1/orders/${o2.id}/reviews`, dinerToken, { dishId: dishIds.reviewed, rating: 5 })).statusCode).toBe(201);
    await h.prisma.dishWish.create({ data: { kitchenId: K, dinerId: diner.userId, dishName: 'v7-wish', status: 'ACCEPTED', convertedDishId: dishIds.wish } });
  });

  it('不带 hard：仍是软下架，回 { id, isActive:false }，配料与步骤保留', async () => {
    const r = await h.call('DELETE', `/api/v1/dishes/${dishIds.soft}`, chefToken);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().data).toEqual({ id: dishIds.soft, isActive: false });
    expect(await h.prisma.dish.findUnique({ where: { id: dishIds.soft } })).toMatchObject({ isActive: false });
    expect(await h.prisma.dishIngredient.count({ where: { dishId: dishIds.soft } })).toBe(1);
    expect(await h.prisma.recipeStep.count({ where: { dishId: dishIds.soft } })).toBe(2);
    // hard 的其它写法（true 之外的任何值）一律按软下架处理
    const r2 = await h.call('DELETE', `/api/v1/dishes/${dishIds.soft}?hard=1`, chefToken);
    expect(r2.statusCode).toBe(200);
    expect(r2.json().data).toEqual({ id: dishIds.soft, isActive: false });
    expect(await h.prisma.dish.findUnique({ where: { id: dishIds.soft } })).not.toBeNull();
  });

  it('hard=true 且无订单 / 打卡：菜品、配料、步骤彻底消失；引用它的许愿 convertedDishId 被解绑', async () => {
    expect(await h.prisma.dishWish.count({ where: { convertedDishId: dishIds.wish } })).toBe(1);
    const r = await h.call('DELETE', `/api/v1/dishes/${dishIds.wish}?hard=true`, chefToken);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().data).toEqual({ id: dishIds.wish, deleted: true });
    expect(await h.prisma.dish.findUnique({ where: { id: dishIds.wish } })).toBeNull();
    expect(await h.prisma.dishIngredient.count({ where: { dishId: dishIds.wish } })).toBe(0);
    expect(await h.prisma.recipeStep.count({ where: { dishId: dishIds.wish } })).toBe(0);
    const wish = await h.prisma.dishWish.findFirstOrThrow({ where: { kitchenId: K, dishName: 'v7-wish' } });
    expect(wish.convertedDishId).toBeNull();
    expect(wish.status).toBe('ACCEPTED');
    // 原材料本身不被连坐
    expect(await h.prisma.ingredient.count({ where: { kitchenId: K, name: 'v7-原料-wish' } })).toBe(1);
    // 再删一次 → 404
    expectError(await h.call('DELETE', `/api/v1/dishes/${dishIds.wish}?hard=true`, chefToken), 404, 'NOT_FOUND');
  });

  it('有历史订单 → 409 VALIDATION_ERROR 并带计数，菜品与订单原样保留', async () => {
    const r = await h.call('DELETE', `/api/v1/dishes/${dishIds.ordered}?hard=true`, chefToken);
    expectError(r, 409, 'VALIDATION_ERROR');
    expect(r.json().error.message).toBe(DISH_HAS_HISTORY_MESSAGE);
    expect(r.json().error.details).toEqual({ orderItemCount: 1, reviewCount: 0 });
    expect(await h.prisma.dish.findUnique({ where: { id: dishIds.ordered } })).toMatchObject({ isActive: true });
    expect(await h.prisma.orderItem.count({ where: { dishId: dishIds.ordered } })).toBe(1);
    // 带订单的菜照样能软下架
    expect((await h.call('DELETE', `/api/v1/dishes/${dishIds.ordered}`, chefToken)).statusCode).toBe(200);
    expect(await h.prisma.dish.findUnique({ where: { id: dishIds.ordered } })).toMatchObject({ isActive: false });
  });

  it('有打卡记录 → 409；跨厨房 → 404；食客 → 403；未登录 → 401', async () => {
    const r = await h.call('DELETE', `/api/v1/dishes/${dishIds.reviewed}?hard=true`, chefToken);
    expectError(r, 409, 'VALIDATION_ERROR');
    expect(r.json().error.details).toEqual({ orderItemCount: 1, reviewCount: 1 });
    expect(await h.prisma.dish.findUnique({ where: { id: dishIds.reviewed } })).not.toBeNull();

    const other = await createKitchen('v7-dish-other', '隔壁厨房');
    const foreign = await mkDish('隔壁的菜', other.kitchenId, (await h.prisma.category.findFirstOrThrow({ where: { kitchenId: other.kitchenId } })).id);
    expectError(await h.call('DELETE', `/api/v1/dishes/${foreign.id}?hard=true`, chefToken), 404, 'NOT_FOUND');
    expectError(await h.call('DELETE', `/api/v1/dishes/${foreign.id}`, chefToken), 404, 'NOT_FOUND');
    expect(await h.prisma.dish.findUnique({ where: { id: foreign.id } })).not.toBeNull();

    expectError(await h.call('DELETE', `/api/v1/dishes/${dishIds.hard}?hard=true`, dinerToken), 403, 'FORBIDDEN_ROLE');
    expectError(await h.call('DELETE', `/api/v1/dishes/${dishIds.hard}?hard=true`), 401, 'UNAUTHORIZED');
    expect(await h.prisma.dish.findUnique({ where: { id: dishIds.hard } })).toMatchObject({ isActive: true });
  });
});

// ---------------------------------------------------------------- 食材
describe('DELETE /ingredients/:id（彻底删除）', () => {
  const mk = (kitchenId: string, name: string) =>
    h.prisma.ingredient.create({ data: { kitchenId, name, unit: '个', storageZone: 'FRIDGE', trackingMode: 'BATCH', defaultShelfLifeDays: 3, expiryWarnDays: 1, stockStatus: 'SUFFICIENT' } });
  let K: string, chefToken: string, dinerToken: string;

  beforeAll(async () => {
    const chef = await h.joined('v7-ing-chef', 'CHEF');
    const diner = await h.joined('v7-ing-diner', 'DINER');
    K = chef.kitchenId;
    chefToken = chef.token;
    dinerToken = diner.token;
  });

  it('无任何引用 → 200 { deleted:true }，行消失；再删 404', async () => {
    const ing = await mk(K, 'v7-自由食材');
    const r = await h.call('DELETE', `/api/v1/ingredients/${ing.id}`, chefToken);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().data).toEqual({ id: ing.id, deleted: true });
    expect(await h.prisma.ingredient.findUnique({ where: { id: ing.id } })).toBeNull();
    expectError(await h.call('DELETE', `/api/v1/ingredients/${ing.id}`, chefToken), 404, 'NOT_FOUND');
  });

  it('分别被 菜谱 / 库存批次 / 出入库日志 / 买菜清单 引用 → 都是 409 并带各项计数，食材保留', async () => {
    const catId = (await h.prisma.category.findFirstOrThrow({ where: { kitchenId: K } })).id;
    const dish = (data(await h.call('POST', '/api/v1/dishes', chefToken, {
      name: 'v7-引用菜', categoryId: catId, ingredients: [{ ingredientId: (await mk(K, 'v7-垫底')).id, quantity: 1 }], steps: [{ instruction: '烧' }],
    })));
    const cases: Array<[string, (id: string) => Promise<unknown>, Record<string, number>]> = [
      ['菜谱', async (id) => h.prisma.dishIngredient.create({ data: { dishId: dish.id, ingredientId: id, quantity: 1 } }), { dishCount: 1, batchCount: 0, logCount: 0, shoppingCount: 0 }],
      ['库存批次', async (id) => h.prisma.inventoryBatch.create({ data: { kitchenId: K, ingredientId: id, initialQty: 1, remainingQty: 1, expiresAt: new Date(Date.now() + 86_400_000) } }), { dishCount: 0, batchCount: 1, logCount: 0, shoppingCount: 0 }],
      ['出入库日志', async (id) => h.prisma.inventoryLog.create({ data: { kitchenId: K, ingredientId: id, deltaQty: 1, reason: 'MANUAL_IN' } }), { dishCount: 0, batchCount: 0, logCount: 1, shoppingCount: 0 }],
      ['买菜清单', async (id) => h.prisma.shoppingItem.create({ data: { kitchenId: K, ingredientId: id, customName: 'v7-清单项', neededQty: 1, unit: '个' } }), { dishCount: 0, batchCount: 0, logCount: 0, shoppingCount: 1 }],
    ];
    for (const [label, seed, details] of cases) {
      const ing = await mk(K, `v7-被${label}引用`);
      await seed(ing.id);
      const r = await h.call('DELETE', `/api/v1/ingredients/${ing.id}`, chefToken);
      expectError(r, 409, 'VALIDATION_ERROR');
      expect(r.json().error.message, label).toBe(INGREDIENT_IN_USE_MESSAGE);
      expect(r.json().error.details, label).toEqual(details);
      expect(await h.prisma.ingredient.findUnique({ where: { id: ing.id } }), label).not.toBeNull();
    }
    // 厨房里其它食材不受影响
    expect(await h.prisma.ingredient.count({ where: { kitchenId: K } })).toBeGreaterThanOrEqual(5);
  });

  it('跨厨房 → 404；食客 → 403；未登录 → 401', async () => {
    const other = await createKitchen('v7-ing-other', '隔壁厨房');
    const foreign = await mk(other.kitchenId, '隔壁的食材');
    expectError(await h.call('DELETE', `/api/v1/ingredients/${foreign.id}`, chefToken), 404, 'NOT_FOUND');
    expect(await h.prisma.ingredient.findUnique({ where: { id: foreign.id } })).not.toBeNull();
    const mine = await mk(K, 'v7-没权限时删不掉');
    expectError(await h.call('DELETE', `/api/v1/ingredients/${mine.id}`, dinerToken), 403, 'FORBIDDEN_ROLE');
    expectError(await h.call('DELETE', `/api/v1/ingredients/${mine.id}`), 401, 'UNAUTHORIZED');
    expect(await h.prisma.ingredient.findUnique({ where: { id: mine.id } })).not.toBeNull();
  });
});

// ---------------------------------------------------------------- 邀请码登录后台
describe('POST /auth/web-login-by-invite', () => {
  it('默认 CHEF 落入目标新建家庭，no-store；与默认厨房数据隔离', async () => {
    const owner = await createKitchen('v7-inv-owner', '我和她的深夜小馆');
    const { inviteCode, kitchenId } = await inviteOf(owner.token);
    const before = await h.prisma.kitchen.findUniqueOrThrow({ where: { id: kitchenId } });

    const { r, d } = await byInvite({ inviteCode, nickname: '  管理员阿花  ' });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(Object.keys(r.json().data).sort()).toEqual(['currentRole', 'kitchen', 'kitchenId', 'token', 'user']);
    expect(d!).toMatchObject({ kitchenId, currentRole: 'CHEF', kitchen: { id: kitchenId, name: '我和她的深夜小馆' }, user: { nickname: '管理员阿花' } });
    expect(d!.userId).not.toBe(owner.userId);
    const me = await h.call('GET', '/api/v1/auth/me', d!.token);
    expect(me.json().data).toMatchObject({ user: { id: d!.userId, nickname: '管理员阿花' }, currentRole: 'CHEF', kitchen: { id: kitchenId } });
    // 只进了目标厨房：默认厨房还没被这个接口顺带建出来；目标厨房邀请码 / 有效期原样
    expect(await h.prisma.kitchenMember.count({ where: { userId: d!.userId } })).toBe(1);
    expect(await h.prisma.kitchenMember.count({ where: { kitchenId } })).toBe(2);
    const after = await h.prisma.kitchen.findUniqueOrThrow({ where: { id: kitchenId } });
    expect(after.inviteCode).toBe(before.inviteCode);
    expect(after.inviteExpiresAt?.getTime()).toBe(before.inviteExpiresAt?.getTime());
    // 显式 DINER 也行
    const diner = await byInvite({ inviteCode, nickname: '食客小花', role: 'DINER' });
    expect(diner.d!.currentRole).toBe('DINER');
    expect(diner.d!.kitchenId).toBe(kitchenId);
  });

  it('无效 / 过期 / 重置后的邀请码 → 400，同一文案，不建用户、不建成员', async () => {
    const owner = await createKitchen('v7-inv-bad', '校验厨房');
    const { inviteCode, kitchenId } = await inviteOf(owner.token);
    const msg = WEB_INVITE_INVALID_MESSAGE;
    const usersBefore = await h.prisma.user.count();
    const membersBefore = await h.prisma.kitchenMember.count({ where: { kitchenId } });

    const unknown = await byInvite({ inviteCode: 'no-such-code-000000', nickname: '随便' });
    expectError(unknown.r, 400, 'VALIDATION_ERROR');
    expect(unknown.r.json().error.message).toBe(msg);
    expect(await h.prisma.user.count(), '不存在的码不能留下孤儿 User').toBe(usersBefore);

    await h.prisma.kitchen.update({ where: { id: kitchenId }, data: { inviteExpiresAt: new Date(Date.now() - 1000) } });
    const expired = await byInvite({ inviteCode, nickname: '随便' });
    expectError(expired.r, 400, 'VALIDATION_ERROR');
    expect(expired.r.json().error.message).toBe(msg);
    expect(await h.prisma.user.count(), '过期码不能留下孤儿 User').toBe(usersBefore);
    expect(await h.prisma.kitchenMember.count({ where: { kitchenId } })).toBe(membersBefore);

    const rotated = await h.call('POST', '/api/v1/kitchen/invite/rotate', owner.token, {});
    expect(rotated.statusCode, rotated.body).toBe(200);
    const newCode = rotated.json().data.inviteCode as string;
    expect(newCode).not.toBe(inviteCode);
    const old = await byInvite({ inviteCode, nickname: '随便' });
    expectError(old.r, 400, 'VALIDATION_ERROR');
    expect(old.r.json().error.message).toBe(msg);
    expect(await h.prisma.user.count(), '重置后的旧码不能留下孤儿 User').toBe(usersBefore);
    // 重置后的新码能进，且拿回同一个 userId（认人不受重置影响）
    const fresh = await byInvite({ inviteCode: newCode, nickname: '随便' });
    expect(fresh.r.statusCode, fresh.r.body).toBe(200);

    expect(await h.prisma.user.count()).toBe(usersBefore + 1); // 只有「随便」这一个新用户
    expect(await h.prisma.kitchenMember.count({ where: { kitchenId } })).toBe(membersBefore + 1);

    // 校验：空码 / 超长码 / 空昵称 / 非法身份 / 多余字段 → 400；未带 body → 400
    for (const body of [
      { inviteCode: '   ', nickname: 'ok' }, { inviteCode: 'x'.repeat(65), nickname: 'ok' },
      { inviteCode: newCode, nickname: '' }, { inviteCode: newCode, nickname: '一'.repeat(25) },
      { inviteCode: newCode, nickname: 'ok', role: 'ADMIN' }, { inviteCode: newCode, nickname: 'ok', extra: 1 },
    ]) {
      const { r } = await byInvite(body);
      expect(r.statusCode, JSON.stringify(body)).toBe(400);
      expect(r.json().error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('同昵称跨端互通：小程序 join-by-invite 进来的成员，H5 用同昵称拿到同一 userId；历史重名 → 409 NICKNAME_TAKEN', async () => {
    const owner = await createKitchen('v7-inv-interop', '互通厨房');
    const { inviteCode, kitchenId } = await inviteOf(owner.token);
    // 小程序用户凭码加入并把昵称设为「老王」
    const preToken = await pre('v7-inv-wx-laowang');
    const joined = await h.call('POST', '/api/v1/auth/join-by-invite', preToken, { inviteCode, role: 'CHEF' });
    expect(joined.statusCode, joined.body).toBe(200);
    const laowangId = joined.json().data.user.id;
    expect((await h.call('PATCH', '/api/v1/auth/profile', joined.json().data.token, { nickname: '老王' })).statusCode).toBe(200);
    const usersBefore = await h.prisma.user.count();

    const web = await byInvite({ inviteCode, nickname: ' 老王 ', role: 'DINER' });
    expect(web.r.statusCode, web.r.body).toBe(200);
    expect(web.d!.userId).toBe(laowangId);
    expect(web.d!.kitchenId).toBe(kitchenId);
    expect(await h.prisma.user.count()).toBe(usersBefore);
    expect(await h.prisma.kitchenMember.count({ where: { kitchenId, userId: laowangId } })).toBe(1);
    expect((await h.call('GET', '/api/v1/auth/me', web.d!.token)).json().data.currentRole).toBe('DINER');

    // 目标厨房里出现两位同昵称成员 → 分不清是谁 → 409，且不建新用户
    const dupA = await h.prisma.user.create({ data: { openid: 'v7-dup-a', nickname: '重名人' } });
    const dupB = await h.prisma.user.create({ data: { openid: 'v7-dup-b', nickname: '重名人' } });
    for (const u of [dupA, dupB]) await h.prisma.kitchenMember.create({ data: { kitchenId, userId: u.id, currentRole: 'DINER', allowedPaymentTypes: '["COIN"]' } });
    const n = await h.prisma.user.count();
    const clash = await byInvite({ inviteCode, nickname: '重名人' });
    expectError(clash.r, 409, 'NICKNAME_TAKEN');
    expect(await h.prisma.user.count()).toBe(n);
    // 同一个昵称在别的厨房里重名，不影响本厨房认人
    const otherKitchen = await createKitchen('v7-inv-other-dup', '另一个重名厨房');
    await h.prisma.user.create({ data: { openid: 'v7-other-dup-a', nickname: 'v7-独一份' } });
    await h.prisma.user.create({ data: { openid: 'v7-other-dup-b', nickname: 'v7-独一份' } });
    const solo = await byInvite({ inviteCode: (await inviteOf(owner.token)).inviteCode, nickname: 'v7-独一份' });
    expect(solo.r.statusCode, solo.r.body).toBe(200);
    expect(solo.d!.kitchenId).toBe(kitchenId);
    // 默认厨房里的「老王」不会被这个厨房的登录顶替：默认厨房仍不存在该成员
    expect(await h.prisma.kitchenMember.count({ where: { userId: laowangId, kitchenId: { not: kitchenId } } })).toBe(0);
  });

  it('并发重复登录幂等：同一昵称 6 个并发请求全部 200、同一 userId、只建 1 个用户与 1 条成员；重复登录不 500', async () => {
    const owner = await createKitchen('v7-inv-concurrent', '并发厨房');
    const { inviteCode, kitchenId } = await inviteOf(owner.token);
    const results = await Promise.all(Array.from({ length: 6 }, () => byInvite({ inviteCode, nickname: '并发小张' })));
    for (const x of results) expect(x.r.statusCode, x.r.body).toBe(200);
    const ids = new Set(results.map((x) => x.d!.userId));
    expect(ids.size).toBe(1);
    expect(await h.prisma.user.count({ where: { nickname: '并发小张' } })).toBe(1);
    expect(await h.prisma.kitchenMember.count({ where: { kitchenId } })).toBe(2);
    // 再来一轮（已是成员）同样全 200
    const again = await Promise.all(Array.from({ length: 4 }, () => byInvite({ inviteCode, nickname: '并发小张', role: 'DINER' })));
    for (const x of again) expect(x.r.statusCode, x.r.body).toBe(200);
    expect(await h.prisma.kitchenMember.count({ where: { kitchenId } })).toBe(2);
    expect(await h.prisma.user.count({ where: { nickname: '并发小张' } })).toBe(1);
  });
});
