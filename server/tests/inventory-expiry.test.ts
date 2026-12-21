import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance, InjectOptions, LightMyRequestResponse as InjectResponse } from 'fastify';
import { PrismaClient, type Ingredient } from '@prisma/client';
import { createPrisma } from '../src/lib/prisma';
import { buildApp } from '../src/app';
import { signToken } from '../src/lib/jwt';
import { getActiveInventoryMap } from '../src/modules/inventory/service';
import { runExpirySweep } from '../src/jobs/expiry-job';
import { shanghaiShelfLifeExpiresAt } from '../src/lib/time';

const PASSCODE = 'verify-local-passcode';
const DAY = 86_400_000;
const HOUR = 3_600_000;
let tmp: string;
let prisma: PrismaClient;
let app: FastifyInstance;

const env: Record<string, string | undefined> = {};
function setEnv(k: string, v: string | undefined) {
  env[k] = process.env[k];
  if (v === undefined) delete process.env[k];
  else process.env[k] = v;
}

async function joined(code: string, role: 'CHEF' | 'DINER') {
  const pre = await app.inject({ method: 'POST', url: '/api/v1/auth/wx-login', payload: { code } });
  const r = await app.inject({ method: 'POST', url: '/api/v1/auth/join', headers: { authorization: `Bearer ${pre.json().data.preToken}` }, payload: { passcode: PASSCODE, role } });
  expect(r.statusCode, r.body).toBe(200);
  return r.json().data as { token: string; user: { id: string }; kitchenId: string; currentRole: string };
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const at = (base: Date, ms: number) => new Date(base.getTime() + ms).toISOString();

async function ingredient(kitchenId: string, data: Partial<Ingredient> & { name: string }): Promise<Ingredient> {
  return prisma.ingredient.create({
    data: { kitchenId, unit: '个', storageZone: 'FRIDGE', trackingMode: 'BATCH', defaultShelfLifeDays: 7, expiryWarnDays: 2, ...data },
  });
}
async function batch(kitchenId: string, ingredientId: string, qty: number, expiresAt: Date, extra: Record<string, unknown> = {}) {
  return prisma.inventoryBatch.create({ data: { kitchenId, ingredientId, initialQty: qty, remainingQty: qty, expiresAt, ...extra } });
}

let chefA: Awaited<ReturnType<typeof joined>>;
let dinerA: Awaited<ReturnType<typeof joined>>;
let chefB: { token: string; kitchenId: string; userId: string };
let dOnId: string;
let expiredBatchId: string;
const T0 = Date.now();
let A: string;
let ingSolo: Ingredient; // 没有任何菜品引用
let ingLinked: Ingredient; // 被在售菜品引用
let ingOffShelf: Ingredient; // 只被已下架菜品引用
let ingSeasoning: Ingredient; // STATUS 模式
let ingExpired: Ingredient; // 临界秒
let ingB: Ingredient; // 厨房 B 的

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-inv-'));
  setEnv('DATABASE_URL', `file:${path.join(tmp, 'kitchen.db')}`);
  setEnv('JWT_SECRET', 'verify-local-secret-0123456789abcdef');
  setEnv('FAMILY_JOIN_PASSCODE', PASSCODE);
  setEnv('DEV_MOCK_WX_LOGIN', 'true');
  setEnv('DEV_ALLOW_SELF_VERIFY', 'false');
  setEnv('CATALOG_DIR', path.join(tmp, 'catalog'));
  fs.mkdirSync(path.join(tmp, 'catalog'), { recursive: true });
  fs.copyFileSync(path.resolve(__dirname, '../../data/catalog.json'), path.join(tmp, 'catalog', 'catalog.json'));
  prisma = await createPrisma();
  app = await buildApp({ prisma });

  chefA = await joined('chef-a', 'CHEF');
  dinerA = await joined('diner-a', 'DINER');
  A = chefA.kitchenId;

  const kb = await prisma.kitchen.create({ data: { name: '隔壁厨房', isDefault: false } });
  const ub = await prisma.user.create({ data: { openid: 'mock_b_chef' } });
  await prisma.kitchenMember.create({ data: { kitchenId: kb.id, userId: ub.id, currentRole: 'CHEF', allowedPaymentTypes: '[]' } });
  chefB = { token: signToken({ userId: ub.id, kitchenId: kb.id, role: 'CHEF', scope: 'member' }), kitchenId: kb.id, userId: ub.id };

  // 食材：全部手工建，不依赖种子（原材料 CRUD 是 v1-02 的）
  const now = new Date();
  ingSolo = await ingredient(A, { name: '测试莲藕', storageZone: 'PANTRY' });
  ingLinked = await ingredient(A, { name: '测试青椒', storageZone: 'FRIDGE' });
  ingOffShelf = await ingredient(A, { name: '测试冬瓜', storageZone: 'FREEZER' });
  ingSeasoning = await ingredient(A, { name: '测试香醋', storageZone: 'SEASONING', trackingMode: 'STATUS' });
  ingExpired = await ingredient(A, { name: '测试草莓', storageZone: 'FRIDGE', expiryWarnDays: 2 });
  ingB = await ingredient(kb.id, { name: '隔壁土豆', storageZone: 'PANTRY' });

  // 菜品：在售一道引用 ingLinked；下架一道引用 ingOffShelf
  const cat = await prisma.category.findFirstOrThrow({ where: { kitchenId: A } });
  const dOn = await prisma.dish.create({ data: { kitchenId: A, categoryId: cat.id, name: '青椒测试菜', defaultPaymentType: 'HUG', defaultPrice: 1, isActive: true, ingredients: { create: { ingredientId: ingLinked.id } } } });
  await prisma.dish.create({ data: { kitchenId: A, categoryId: cat.id, name: '冬瓜测试菜（下架）', defaultPaymentType: 'HUG', defaultPrice: 1, isActive: false, ingredients: { create: { ingredientId: ingOffShelf.id } } } });
  expect(dOn.isActive).toBe(true);
  dOnId = dOn.id;

  // 批次：临期 + 普通 + 临界过期
  await batch(A, ingSolo.id, 3, new Date(now.getTime() + 10 * HOUR)); // 临期（10h 后到期，无关联菜）
  await batch(A, ingLinked.id, 2, new Date(now.getTime() + 20 * HOUR)); // 临期（有在售菜）
  await batch(A, ingOffShelf.id, 5, new Date(now.getTime() + 30 * HOUR)); // 临期（只有下架菜）
  expiredBatchId = (await batch(A, ingExpired.id, 4, new Date(T0 - 1000))).id; // 已过期 1 秒，尚未销毁
  await batch(A, ingLinked.id, 8, new Date(now.getTime() + 5 * DAY)); // 普通
  await batch(kb.id as string, ingB.id, 99, new Date(now.getTime() + 5 * DAY));
});

afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
  fs.rmSync(tmp, { recursive: true, force: true });
  for (const k of Object.keys(env)) setEnv(k, env[k]);
});

interface ZoneGroup { zone: string; items: Array<Record<string, any>> }
interface InventoryData { zone: string; summary: Record<string, number>; zones: ZoneGroup[] }
const getInventory = async (token: string, q = ''): Promise<InventoryData> => (await app.inject({ method: 'GET', url: `/api/v1/inventory${q}`, headers: auth(token) })).json().data;
const call = (method: 'GET' | 'POST' | 'PATCH', url: string, token?: string, payload?: InjectOptions['payload']): Promise<InjectResponse> =>
  app.inject({ method, url, headers: token ? auth(token) : undefined, ...(payload === undefined ? {} : { payload }) });
function expectError(r: InjectResponse, status: number, code: string) {
  expect(r.statusCode, r.body).toBe(status);
  expect(r.json().error.code).toBe(code);
}
const allItems = (d: InventoryData) => d.zones.flatMap((z) => z.items);
const expiredLogs = (kitchenId: string, batchId?: string) =>
  prisma.inventoryLog.count({ where: { kitchenId, reason: 'EXPIRED_DESTROYED', ...(batchId ? { batchId } : {}) } });

describe('保质期双保险 ①：读时实时过滤（临界秒）', () => {
  it('expiresAt = now - 1s 不计入可用量；expiresAt = now + 1s 正常计入（定时销毁尚未执行）', async () => {
    const now = new Date(T0);
    const expiredRows = await prisma.inventoryBatch.findMany({ where: { ingredientId: ingExpired.id, expiresAt: { lt: now } } });
    expect(expiredRows).toHaveLength(1);
    expect(expiredRows[0]).toMatchObject({ status: 'ACTIVE', remainingQty: 4 }); // 仍是 ACTIVE 且有余量 —— 只靠 expiresAt 过滤

    const map = await getActiveInventoryMap(prisma, A, now);
    expect(map.has(ingExpired.id)).toBe(false); // -1s 那批不计

    // 同一食材：过期 1 秒的批次 + 1 秒后才过期的批次 → 只有后者计入
    const ingEdge = await ingredient(A, { name: '临界测试桑葚' });
    await batch(A, ingEdge.id, 4, new Date(Date.now() - 1000));
    const live = await batch(A, ingEdge.id, 6, new Date(Date.now() + 1000));
    const map2 = await getActiveInventoryMap(prisma, A, new Date());
    const e = map2.get(ingEdge.id)!;
    expect(e.totalQty).toBe(6);
    expect(e.batches.map((b) => b.id)).toEqual([live.id]);
    expect(e.earliestExpiresAt.getTime() - Date.now()).toBeLessThanOrEqual(1000);

    const d = await getInventory(chefA.token, '?zone=FRIDGE');
    const gone = allItems(d).find((x) => x.id === ingExpired.id)!;
    expect(gone).toMatchObject({ availableQty: 0, expiryBadge: 'EMPTY', batches: [], hoursLeft: null }); // GET 同样不计
    const it = allItems(d).find((x) => x.id === ingEdge.id)!;
    expect(it.availableQty).toBe(6);
    expect(it.batches).toHaveLength(1);
    expect(it.expiryBadge).toBe('CRITICAL');
    expect(it.hoursLeft).toBeLessThanOrEqual(1 / 3600);
    // 其它食材：各自只汇总有效批次；?zone 只回该区
    const solo = allItems(d).find((x) => x.id === ingSolo.id); // 在 PANTRY
    expect(solo).toBeUndefined();
    await prisma.inventoryBatch.deleteMany({ where: { ingredientId: ingEdge.id } }); // 清掉 1 秒临界的批次，后续销毁测试不受它影响
  });

  it('getActiveInventoryMap 按 expiresAt ASC 排明细、标临期、严格按 kitchenId 隔离', async () => {
    const now = new Date();
    const map = await getActiveInventoryMap(prisma, A, now);
    const linked = map.get(ingLinked.id)!;
    expect(linked.batches.map((b) => b.remainingQty)).toEqual([2, 8]); // 20h 的排在 5 天的前面
    expect(linked.totalQty).toBe(10);
    expect(linked.isExpiring).toBe(true);
    expect(map.get(ingSolo.id)!.isExpiring).toBe(true);
    expect(map.get(ingSolo.id)!.totalQty).toBe(3);
    expect(map.get(ingOffShelf.id)!.batches.map((b) => b.remainingQty)).toEqual([5]);
    expect(map.has(ingSeasoning.id)).toBe(false); // STATUS 模式没有批次
    const mapB = await getActiveInventoryMap(prisma, chefB.kitchenId, now);
    expect([...mapB.keys()]).toEqual([ingB.id]);
    expect(mapB.get(ingB.id)!.totalQty).toBe(99);
  });
});

describe('保质期双保险 ②：定时销毁严格幂等 + 并发安全', () => {
  it('第一次 runExpirySweep：过期批次变 EXPIRED_DESTROYED、余量 0、恰好 1 条损耗日志', async () => {
    const now = new Date();
    const r = await runExpirySweep(prisma, now, A);
    const expiredId = expiredBatchId;
    expect(r.destroyedCount).toBeGreaterThanOrEqual(1);
    expect(r.batchIds).toContain(expiredId);
    const b = await prisma.inventoryBatch.findUniqueOrThrow({ where: { id: expiredId } });
    expect(b).toMatchObject({ status: 'EXPIRED_DESTROYED', remainingQty: 0, initialQty: 4 });
    expect(await expiredLogs(A, expiredId)).toBe(1);
    const log = await prisma.inventoryLog.findFirstOrThrow({ where: { batchId: expiredId } });
    expect(log).toMatchObject({ kitchenId: A, ingredientId: ingExpired.id, deltaQty: -4, reason: 'EXPIRED_DESTROYED', note: '到期自动销毁' });
    // 本轮每个销毁的批次都恰好 1 条日志，且日志数 = 销毁数
    const destroyed = await prisma.inventoryBatch.findMany({ where: { kitchenId: A, status: 'EXPIRED_DESTROYED' } });
    expect(destroyed).toHaveLength(r.destroyedCount);
    for (const d of destroyed) expect(await expiredLogs(A, d.id)).toBe(1);
    // 未过期批次原样不动
    expect(await prisma.inventoryBatch.count({ where: { kitchenId: A, status: 'ACTIVE' } })).toBe(4);
    // 销毁后读时也彻底看不到了
    const map = await getActiveInventoryMap(prisma, A, now);
    expect(map.has(ingExpired.id)).toBe(false);
    expect(await expiredLogs(chefB.kitchenId)).toBe(0);
  });

  it('第二次 runExpirySweep：destroyedCount 0，日志条数不变', async () => {
    const before = await expiredLogs(A);
    const r = await runExpirySweep(prisma, new Date(), A);
    expect(r).toEqual({ destroyedCount: 0, batchIds: [] });
    expect(await expiredLogs(A)).toBe(before);
  });

  it('并发两次 Promise.all：总共只销毁 1 个批次、只写 1 条日志', async () => {
    const now = new Date();
    const fresh = await ingredient(A, { name: '并发测试杏鲍菇' });
    const b = await batch(A, fresh.id, 2.5, new Date(now.getTime() - 5 * 60_000));
    const [r1, r2] = await Promise.all([runExpirySweep(prisma, now, A), runExpirySweep(prisma, now, A)]);
    expect(r1.destroyedCount + r2.destroyedCount).toBe(1);
    expect([...r1.batchIds, ...r2.batchIds]).toEqual([b.id]);
    expect(await prisma.inventoryBatch.findUniqueOrThrow({ where: { id: b.id } })).toMatchObject({ status: 'EXPIRED_DESTROYED', remainingQty: 0 });
    expect(await expiredLogs(A, b.id)).toBe(1);
    expect(await expiredLogs(A)).toBe(2); // 第一轮 1 条 + 本轮 1 条
    // 再次并发也什么都不做
    const [r3, r4] = await Promise.all([runExpirySweep(prisma, now, A), runExpirySweep(prisma, now, A)]);
    expect(r3.destroyedCount + r4.destroyedCount).toBe(0);
    expect(await expiredLogs(A)).toBe(2);
  });

  it('传 kitchenId 只扫该厨房：厨房 B 的过期批次不动', async () => {
    const now = new Date();
    const b = await batch(chefB.kitchenId, ingB.id, 1, new Date(now.getTime() - 1000));
    const r = await runExpirySweep(prisma, now, A);
    expect(r.batchIds).not.toContain(b.id);
    expect((await prisma.inventoryBatch.findUniqueOrThrow({ where: { id: b.id } }))!.status).toBe('ACTIVE');
    const rb = await runExpirySweep(prisma, now, chefB.kitchenId);
    expect(rb.batchIds).toEqual([b.id]);
    expect(await expiredLogs(chefB.kitchenId, b.id)).toBe(1);
    expect(await expiredLogs(A)).toBe(2);
  });
});

describe('分组排序与无关联菜谱临期提醒', () => {
  it('按 4 分区分组、只带 ingredient 基础字段、?zone= 只回该区', async () => {
    const d = await getInventory(chefA.token);
    expect(d.zone).toBe('ALL');
    expect(d.zones.map((z) => z.zone)).toEqual(['FRIDGE', 'FREEZER', 'PANTRY', 'SEASONING']);
    const fridge = d.zones.find((z) => z.zone === 'FRIDGE')!.items;
    expect(fridge.find((x) => x.id === ingLinked.id)).toMatchObject({
      name: '测试青椒', unit: '个', storageZone: 'FRIDGE', trackingMode: 'BATCH', defaultShelfLifeDays: 7, expiryWarnDays: 2, stockStatus: 'SUFFICIENT',
      availableQty: 10, hasLinkedDish: true, unlinkedExpiringTip: false, isExpiring: true, expiryBadge: 'CRITICAL',
    });
    const seasoning = d.zones.find((z) => z.zone === 'SEASONING')!.items;
    expect(seasoning.find((x) => x.id === ingSeasoning.id)).toMatchObject({ id: ingSeasoning.id, trackingMode: 'STATUS', availableQty: null, expiryBadge: 'FRESH', isExpiring: false, unlinkedExpiringTip: false, batches: [] });
    expect(Object.keys(fridge[0]).sort()).toEqual(
      ['id', 'name', 'unit', 'iconKey', 'imageUrl', 'storageZone', 'trackingMode', 'defaultShelfLifeDays', 'expiryWarnDays', 'stockStatus', 'availableQty', 'earliestExpiresAt', 'hoursLeft', 'expiryBadge', 'isExpiring', 'hasLinkedDish', 'unlinkedExpiringTip', 'batches'].sort(),
    );
    const only = await getInventory(chefA.token, '?zone=PANTRY');
    expect(only.zones.map((z) => z.zone)).toEqual(['PANTRY']);
    expect(only.zones[0].items.map((x) => x.id)).toContain(ingSolo.id);
    expectError(await call('GET', '/api/v1/inventory?zone=NOPE', chefA.token), 400, 'VALIDATION_ERROR');
  });

  it('临期批次排在普通批次之前（越早到期越靠前）', async () => {
    const d = await getInventory(chefA.token, '?zone=FRIDGE');
    const ids = d.zones[0].items.map((x) => x.id);
    // FRIDGE：青椒（20h，临期置顶）；种子里无批次的食材排后面
    expect(ids[0]).toBe(ingLinked.id);
    const linked = allItems(d).find((x) => x.id === ingLinked.id)!;
    expect(linked.batches.map((b: any) => b.remainingQty)).toEqual([2, 8]);
    expect(linked.batches[0].isExpiring).toBe(true);
    expect(linked.batches[1].isExpiring).toBe(false);
    expect(linked.expiryBadge).toBe('CRITICAL'); // 20h ≤ 24h
    const noBatch = allItems(d).find((x) => x.id !== ingLinked.id)!;
    expect(noBatch).toMatchObject({ availableQty: 0, expiryBadge: 'EMPTY', hoursLeft: null, earliestExpiresAt: null, batches: [] });
    expect(ids.indexOf(ingLinked.id)).toBeLessThan(ids.indexOf(noBatch.id));
  });

  it('临期且无在售菜品 → hasLinkedDish false + unlinkedExpiringTip true；有在售菜 → true/false；只有下架菜 → 视为无关联', async () => {
    const d = await getInventory(chefA.token);
    const items = allItems(d);
    const solo = items.find((x) => x.id === ingSolo.id)!;
    expect(solo).toMatchObject({ isExpiring: true, hasLinkedDish: false, unlinkedExpiringTip: true, expiryBadge: 'CRITICAL' }); // 10h ≤ 24h → 红
    expect(items.find((x) => x.id === ingLinked.id)).toMatchObject({ isExpiring: true, hasLinkedDish: true, unlinkedExpiringTip: false });
    expect(items.find((x) => x.id === ingOffShelf.id)).toMatchObject({ isExpiring: true, hasLinkedDish: false, unlinkedExpiringTip: true, expiryBadge: 'WARNING' }); // 30h → 黄
    // 有菜关联但批次未临期 → 不提醒
    const fresh = await ingredient(A, { name: '测试Cc', expiryWarnDays: 0 });
    await prisma.dishIngredient.create({ data: { dishId: dOnId!, ingredientId: fresh.id } });
    await batch(A, fresh.id, 1, new Date(Date.now() + 3 * DAY));
    const again = allItems(await getInventory(chefA.token)).find((x) => x.id === fresh.id)!;
    expect(again).toMatchObject({ isExpiring: false, hasLinkedDish: true, unlinkedExpiringTip: false, expiryBadge: 'FRESH' });
    expect(d.summary).toMatchObject({ total: expect.any(Number), expiringCount: 3, outSeasoningCount: 0, unlinkedExpiringCount: 2 });
  });
});

describe('手工入库、盘点、报废与调料三态', () => {
  it('POST /inventory/batches 按 defaultShelfLifeDays 算 expiresAt 并写 MANUAL_IN 日志（operatorId = 当前大厨）', async () => {
    const before = Date.now();
    const r = await app.inject({ method: 'POST', url: '/api/v1/inventory/batches', headers: auth(chefA.token), payload: { ingredientId: ingSolo.id, qty: 2.5, note: '早上买的' } });
    expect(r.statusCode, r.body).toBe(200);
    const b = r.json().data.batch;
    expect(b).toMatchObject({ kitchenId: A, ingredientId: ingSolo.id, initialQty: 2.5, remainingQty: 2.5, status: 'ACTIVE' });
    // v5：默认保质期按东八区自然日对齐 = 入库当天 + 7 天的东八区 00:00（不再是从此刻起满 7×24h）
    expect(new Date(b.expiresAt).getTime()).toBe(shanghaiShelfLifeExpiresAt(new Date(before), 7).getTime());
    const days = (new Date(b.expiresAt).getTime() - before) / DAY;
    expect(days).toBeGreaterThan(6);
    expect(days).toBeLessThanOrEqual(7);
    const logs = await prisma.inventoryLog.findMany({ where: { batchId: b.id } });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ kitchenId: A, ingredientId: ingSolo.id, deltaQty: 2.5, reason: 'MANUAL_IN', operatorId: chefA.user.id, note: '早上买的' });

    const r2 = await app.inject({ method: 'POST', url: '/api/v1/inventory/batches', headers: auth(chefA.token), payload: { ingredientId: ingSolo.id, qty: 1, shelfLifeDays: 3 } });
    expect(new Date(r2.json().data.batch.expiresAt).getTime()).toBe(shanghaiShelfLifeExpiresAt(new Date(before), 3).getTime());
    const r3 = await app.inject({ method: 'POST', url: '/api/v1/inventory/batches', headers: auth(chefA.token), payload: { ingredientId: ingSolo.id, qty: 1, expiresAt: at(new Date(before), 2 * DAY), purchasedAt: at(new Date(before), -HOUR) } });
    expect(r3.statusCode, r3.body).toBe(200);
    expect(new Date(r3.json().data.batch.expiresAt).getTime()).toBe(before + 2 * DAY);
    expect(new Date(r3.json().data.batch.purchasedAt).getTime()).toBe(before - HOUR);
    // 入库后 GET 立刻可见
    const solo = allItems(await getInventory(chefA.token, '?zone=PANTRY')).find((x) => x.id === ingSolo.id)!;
    expect(solo.availableQty).toBe(7.5); // 3 + 2.5 + 1 + 1
    expect(solo.batches).toHaveLength(4);
  });

  it('POST 校验：qty ≤ 0 / 非法字段 → 400，且不落库', async () => {
    for (const payload of [{ ingredientId: ingSolo.id, qty: 0 }, { ingredientId: ingSolo.id, qty: -1 }, { ingredientId: ingSolo.id }, { ingredientId: ingSolo.id, qty: 1, shelfLifeDays: 0 }, { ingredientId: ingSolo.id, qty: 1, expiresAt: '不是时间' }]) {
      const r = await app.inject({ method: 'POST', url: '/api/v1/inventory/batches', headers: auth(chefA.token), payload });
      expect(r.statusCode, JSON.stringify(payload)).toBe(400);
      expect(r.json().error.code).toBe('VALIDATION_ERROR');
    }
    expect(await prisma.inventoryBatch.count({ where: { ingredientId: ingSolo.id } })).toBe(4);
  });

  it('PATCH /inventory/batches/:id 盘点减量 / 增量 / 回 0 / 恢复 / 提前报废精确写 MANUAL_ADJUST', async () => {
    const b = await batch(A, ingLinked.id, 10, new Date(Date.now() + 6 * DAY));
    const patch = (id: string, payload: InjectOptions['payload']) => call('PATCH', `/api/v1/inventory/batches/${id}`, chefA.token, payload);
    const logsOf = (id: string) => prisma.inventoryLog.findMany({ where: { batchId: id }, orderBy: { createdAt: 'asc' } });

    let r = await patch(b.id, { remainingQty: 7, note: '数了一下少了' });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().data.batch).toMatchObject({ remainingQty: 7, status: 'ACTIVE' });
    r = await patch(b.id, { remainingQty: 9 });
    expect(r.json().data.batch).toMatchObject({ remainingQty: 9, status: 'ACTIVE' });
    r = await patch(b.id, { remainingQty: 9 }); // 没变化 → 不写日志
    expect(r.statusCode).toBe(200);
    r = await patch(b.id, { remainingQty: 0 });
    expect(r.json().data.batch).toMatchObject({ remainingQty: 0, status: 'DEPLETED' });
    r = await patch(b.id, { remainingQty: 4 }); // 已 DEPLETED 盘点回调 > 0 且未过期 → 恢复 ACTIVE
    expect(r.json().data.batch).toMatchObject({ remainingQty: 4, status: 'ACTIVE' });
    let logs = await logsOf(b.id);
    expect(logs.map((l) => [l.deltaQty, l.reason, l.operatorId, l.note])).toEqual([[-3, 'MANUAL_ADJUST', chefA.user.id, '数了一下少了'], [2, 'MANUAL_ADJUST', chefA.user.id, null], [-9, 'MANUAL_ADJUST', chefA.user.id, null], [4, 'MANUAL_ADJUST', chefA.user.id, null]]);

    // 改到期时间
    const t = Date.now() + 12 * DAY;
    r = await patch(b.id, { remainingQty: 4, expiresAt: new Date(t).toISOString() });
    expect(new Date(r.json().data.batch.expiresAt).getTime()).toBe(t);
    expect(await logsOf(b.id)).toHaveLength(4);

    // 提前报废
    const b2 = await batch(A, ingLinked.id, 3, new Date(Date.now() + 6 * DAY));
    r = await patch(b2.id, { remainingQty: 3, discard: true });
    expect(r.json().data.batch).toMatchObject({ remainingQty: 0, status: 'DEPLETED', initialQty: 3 });
    logs = await logsOf(b2.id);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ deltaQty: -3, reason: 'MANUAL_ADJUST', operatorId: chefA.user.id, note: '提前报废' });
    const b3 = await batch(A, ingLinked.id, 3, new Date(Date.now() + 6 * DAY));
    await patch(b3.id, { remainingQty: 1, discard: true, note: '坏了' });
    logs = await logsOf(b3.id);
    expect(logs).toMatchObject([{ deltaQty: -3, note: '坏了' }]);
    // 负数 / 缺字段 → 400
    expect((await patch(b3.id, { remainingQty: -1 })).statusCode).toBe(400);
    expect((await patch(b3.id, {})).statusCode).toBe(400);
  });

  it('PATCH /inventory/ingredients/:id/status：SUFFICIENT ↔ LOW ↔ OUT；对 BATCH 食材误调 400', async () => {
    const url = `/api/v1/inventory/ingredients/${ingSeasoning.id}/status`;
    for (const s of ['LOW', 'OUT', 'SUFFICIENT', 'OUT']) {
      const r = await app.inject({ method: 'PATCH', url, headers: auth(chefA.token), payload: { stockStatus: s } });
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json().data.ingredient).toEqual({ id: ingSeasoning.id, stockStatus: s });
      expect((await prisma.ingredient.findUniqueOrThrow({ where: { id: ingSeasoning.id } })).stockStatus).toBe(s);
      const d = await getInventory(chefA.token, '?zone=SEASONING');
      const it = d.zones[0].items.find((x) => x.id === ingSeasoning.id)!;
      expect(it.stockStatus).toBe(s);
      expect(it.expiryBadge).toBe(s === 'OUT' ? 'EMPTY' : s === 'LOW' ? 'WARNING' : 'FRESH');
      expect(d.summary.outSeasoningCount).toBe(s === 'OUT' ? 1 : 0);
    }
    const bad = await app.inject({ method: 'PATCH', url: `/api/v1/inventory/ingredients/${ingLinked.id}/status`, headers: auth(chefA.token), payload: { stockStatus: 'LOW' } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe('VALIDATION_ERROR');
    const bad2 = await app.inject({ method: 'PATCH', url, headers: auth(chefA.token), payload: { stockStatus: 'NOPE' } });
    expect(bad2.statusCode).toBe(400);
    expect((await prisma.ingredient.findUniqueOrThrow({ where: { id: ingSeasoning.id } })).stockStatus).toBe('OUT');
  });

  it('对 STATUS 调料入批次 → 400 VALIDATION_ERROR，且不写批次与日志', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/v1/inventory/batches', headers: auth(chefA.token), payload: { ingredientId: ingSeasoning.id, qty: 1 } });
    expect(r.statusCode).toBe(400);
    expect(r.json().error.code).toBe('VALIDATION_ERROR');
    expect(await prisma.inventoryBatch.count({ where: { ingredientId: ingSeasoning.id } })).toBe(0);
    expect(await prisma.inventoryLog.count({ where: { ingredientId: ingSeasoning.id } })).toBe(0);
  });

  it('GET /inventory/logs 按 createdAt DESC 返回本厨房日志（带食材图示字段），支持 ingredientId / reason / limit', async () => {
    const items = (await call('GET', '/api/v1/inventory/logs', chefA.token)).json().data.items as Array<Record<string, any>>;
    expect(items.length).toBeGreaterThan(5);
    expect(items.length).toBeLessThanOrEqual(50);
    for (let i = 1; i < items.length; i++) expect(new Date(items[i - 1].createdAt).getTime()).toBeGreaterThanOrEqual(new Date(items[i].createdAt).getTime());
    expect(items.every((l) => l.kitchenId === A)).toBe(true);
    expect(items[0].ingredient).toMatchObject({ name: expect.any(String), iconKey: null, imageUrl: null, unit: '个' });
    expect(items.map((l) => l.reason)).toEqual(expect.arrayContaining(['MANUAL_IN', 'MANUAL_ADJUST', 'EXPIRED_DESTROYED']));
    expect(items.every((l) => l.kitchenId !== chefB.kitchenId)).toBe(true);
    expect(items.some((l) => l.ingredientId === ingB.id)).toBe(false);

    const fi = (await call('GET', `/api/v1/inventory/logs?ingredientId=${ingSolo.id}&reason=MANUAL_IN&limit=1`, chefA.token)).json().data.items;
    expect(fi).toHaveLength(1);
    expect(fi[0]).toMatchObject({ ingredientId: ingSolo.id, reason: 'MANUAL_IN', operatorId: chefA.user.id });
    const f2 = (await call('GET', '/api/v1/inventory/logs?reason=EXPIRED_DESTROYED&limit=200', chefA.token)).json().data.items as Array<{ note: string }>;
    expect(f2).toHaveLength(2);
    expect(f2.every((l) => l.note === '到期自动销毁')).toBe(true);
    expectError(await call('GET', '/api/v1/inventory/logs?limit=999', chefA.token), 400, 'VALIDATION_ERROR');
  });
});

describe('权限与跨厨房隔离', () => {
  it('DINER 访问全部 /inventory* 接口均 403 FORBIDDEN_ROLE；无 token 401', async () => {
    const calls: Array<[method: 'GET' | 'POST' | 'PATCH', url: string, payload?: InjectOptions['payload']]> = [
      ['GET', '/api/v1/inventory'],
      ['GET', '/api/v1/inventory?zone=FRIDGE'],
      ['POST', '/api/v1/inventory/batches', { ingredientId: ingSolo.id, qty: 1 }],
      ['PATCH', '/api/v1/inventory/batches/nope', { remainingQty: 1 }],
      ['PATCH', `/api/v1/inventory/ingredients/${ingSeasoning.id}/status`, { stockStatus: 'LOW' }],
      ['GET', '/api/v1/inventory/logs'],
    ];
    for (const [method, url, payload] of calls) {
      const r = await call(method, url, dinerA.token, payload);
      expect(r.statusCode, `${method} ${url}`).toBe(403);
      expect(r.json().error.code, url).toBe('FORBIDDEN_ROLE');
      expectError(await call(method, url, undefined, payload), 401, 'UNAUTHORIZED');
    }
  });

  it('厨房 B 看不到厨房 A 的库存与日志；对 A 的食材入库 / 改状态 / 改 A 的批次均 404 且不落库', async () => {
    const d = await getInventory(chefB.token);
    expect(d.summary.total).toBe(1);
    const items = allItems(d);
    expect(items.map((x) => x.id)).toEqual([ingB.id]);
    const logsB = (await call('GET', '/api/v1/inventory/logs', chefB.token)).json().data.items as Array<{ kitchenId: string }>;
    expect(logsB.every((l) => l.kitchenId === chefB.kitchenId)).toBe(true);
    expect(logsB).toHaveLength(1); // 只有厨房 B 自己那 1 条销毁日志
    const logsA = (await call('GET', '/api/v1/inventory/logs?limit=200', chefA.token)).json().data.items as Array<{ kitchenId: string }>;
    expect(logsA.every((l) => l.kitchenId === A)).toBe(true);
    expect(logsA.length).toBeGreaterThan(logsB.length);

    const [cntB, cntLogB, cntA, cntLogA] = await Promise.all([
      prisma.inventoryBatch.count({ where: { kitchenId: chefB.kitchenId } }),
      prisma.inventoryLog.count({ where: { kitchenId: chefB.kitchenId } }),
      prisma.inventoryBatch.count({ where: { kitchenId: A } }),
      prisma.inventoryLog.count({ where: { kitchenId: A } }),
    ]);
    const aBatch = await prisma.inventoryBatch.findFirstOrThrow({ where: { kitchenId: A, status: 'ACTIVE' } });
    expectError(await call('POST', '/api/v1/inventory/batches', chefB.token, { ingredientId: ingSolo.id, qty: 100 }), 404, 'NOT_FOUND');
    expectError(await call('PATCH', `/api/v1/inventory/ingredients/${ingSeasoning.id}/status`, chefB.token, { stockStatus: 'SUFFICIENT' }), 404, 'NOT_FOUND');
    expect((await prisma.ingredient.findUniqueOrThrow({ where: { id: ingSeasoning.id } })).stockStatus).toBe('OUT');
    expectError(await call('PATCH', `/api/v1/inventory/batches/${aBatch.id}`, chefB.token, { remainingQty: 0, discard: true }), 404, 'NOT_FOUND');
    expect((await prisma.inventoryBatch.findUniqueOrThrow({ where: { id: aBatch.id } })).status).toBe('ACTIVE');
    expectError(await call('PATCH', '/api/v1/inventory/batches/ghost', chefA.token, { remainingQty: 1 }), 404, 'NOT_FOUND');
    expectError(await call('PATCH', '/api/v1/inventory/ingredients/ghost/status', chefA.token, { stockStatus: 'LOW' }), 404, 'NOT_FOUND');
    expect([cntB, cntLogB, cntA, cntLogA]).toEqual([
      await prisma.inventoryBatch.count({ where: { kitchenId: chefB.kitchenId } }),
      await prisma.inventoryLog.count({ where: { kitchenId: chefB.kitchenId } }),
      await prisma.inventoryBatch.count({ where: { kitchenId: A } }),
      await prisma.inventoryLog.count({ where: { kitchenId: A } }),
    ]);
  });

  it('已销毁批次不可再改：400 VALIDATION_ERROR', async () => {
    const destroyed = await prisma.inventoryBatch.findFirstOrThrow({ where: { kitchenId: A, status: 'EXPIRED_DESTROYED' } });
    const r = await app.inject({ method: 'PATCH', url: `/api/v1/inventory/batches/${destroyed.id}`, headers: auth(chefA.token), payload: { remainingQty: 2 } });
    expect(r.statusCode).toBe(400);
    expect(r.json().error.code).toBe('VALIDATION_ERROR');
    const b = await prisma.inventoryBatch.findUniqueOrThrow({ where: { id: destroyed.id } });
    expect(b).toMatchObject({ status: 'EXPIRED_DESTROYED', remainingQty: 0 });
  });
});

describe('返工第 2 轮钉死：零余量过滤 / 过期禁止恢复 / 入库过期时间 / 事务内精确损耗', () => {
  it('status = ACTIVE 但 remainingQty = 0 的批次绝不计入 getActiveInventoryMap 与 GET /inventory', async () => {
    const ing = await ingredient(A, { name: '零余量测试芋头' });
    await batch(A, ing.id, 5, new Date(Date.now() + 3 * DAY), { remainingQty: 0 }); // ACTIVE + 0（绕过接口直接造）
    await batch(A, ing.id, 2, new Date(Date.now() + 3 * DAY), { remainingQty: 0 });
    const row = await prisma.inventoryBatch.findMany({ where: { ingredientId: ing.id } });
    expect(row).toHaveLength(2);
    expect(row.every((b) => b.status === 'ACTIVE' && b.remainingQty === 0)).toBe(true);

    const map = await getActiveInventoryMap(prisma, A, new Date());
    expect(map.has(ing.id)).toBe(false);
    const it = allItems(await getInventory(chefA.token, '?zone=FRIDGE')).find((x) => x.id === ing.id)!;
    expect(it).toMatchObject({ availableQty: 0, expiryBadge: 'EMPTY', hoursLeft: null, earliestExpiresAt: null, batches: [] });
    await prisma.inventoryBatch.deleteMany({ where: { ingredientId: ing.id } }); // 不影响后续用例的计数
  });

  it('DEPLETED 且已过期批次 PATCH 回 > 0 必返 400 VALIDATION_ERROR 且原样不动；未过期 DEPLETED 仍可恢复', async () => {
    const past = new Date(Date.now() - 60_000);
    const gone = await batch(A, ingLinked.id, 3, past, { remainingQty: 0, status: 'DEPLETED' }); // 盘点清零后又放到期
    const r = await call('PATCH', `/api/v1/inventory/batches/${gone.id}`, chefA.token, { remainingQty: 2, note: '试着恢复' });
    expectError(r, 400, 'VALIDATION_ERROR');
    expect((await prisma.inventoryBatch.findUniqueOrThrow({ where: { id: gone.id } }))).toMatchObject({ status: 'DEPLETED', remainingQty: 0, expiresAt: past });
    expect(await prisma.inventoryLog.count({ where: { batchId: gone.id } })).toBe(0); // 没写日志
    // 把到期时间改到未来再恢复 → 允许（人工核实延期后才可复活）
    const r2 = await call('PATCH', `/api/v1/inventory/batches/${gone.id}`, chefA.token, { remainingQty: 2, expiresAt: new Date(Date.now() + 2 * DAY).toISOString() });
    expect(r2.statusCode, r2.body).toBe(200);
    expect(r2.json().data.batch).toMatchObject({ status: 'ACTIVE', remainingQty: 2 });
    // 未过期 DEPLETED 回 > 0 仍 200
    const live = await batch(A, ingLinked.id, 1, new Date(Date.now() + 4 * DAY));
    expect((await call('PATCH', `/api/v1/inventory/batches/${live.id}`, chefA.token, { remainingQty: 0 })).statusCode).toBe(200);
    expect((await call('PATCH', `/api/v1/inventory/batches/${live.id}`, chefA.token, { remainingQty: 1 })).statusCode).toBe(200);
    // 过期 DEPLETED 填 0（保持 DEPLETED）/ 报废 → 不算恢复，200
    expect((await call('PATCH', `/api/v1/inventory/batches/${gone.id}`, chefA.token, { remainingQty: 0, discard: true })).statusCode).toBe(200);
  });

  it('POST /inventory/batches 传入已过期 expiresAt 必返 400 且不落库', async () => {
    const n0 = await prisma.inventoryBatch.count({ where: { kitchenId: A } });
    const l0 = await prisma.inventoryLog.count({ where: { kitchenId: A } });
    const past = new Date(Date.now() - 1000).toISOString();
    const r = await call('POST', '/api/v1/inventory/batches', chefA.token, { ingredientId: ingSolo.id, qty: 1, expiresAt: past });
    expectError(r, 400, 'VALIDATION_ERROR');
    expect(await prisma.inventoryBatch.count({ where: { kitchenId: A } })).toBe(n0);
    expect(await prisma.inventoryLog.count({ where: { kitchenId: A } })).toBe(l0);
  });

  it('销毁日志按事务内最新余量写：候选快照与库内余量不一致时，deltaQty 仍是真实扣掉的量', async () => {
    const now = new Date();
    const ing = await ingredient(A, { name: '并发损耗测试口蘑' });
    const b = await batch(A, ing.id, 3, new Date(now.getTime() - 1000));
    // 模拟：候选查询拿到的是盘点前的旧快照（9），而库里此刻已被盘点成 3
    // 只动回参里的 remainingQty，其余交给原实现（类型上用 unknown 过桥，避免 PrismaPromise 泛型纠缠）
    // Prisma client 是 Proxy，先在 spy 之前抓住原实现
    const orig: (args: never) => Promise<Array<{ id: string; remainingQty: number }>> = prisma.inventoryBatch.findMany.bind(prisma.inventoryBatch) as never;
    // 用手工替换而非 vi.spyOn：Prisma 6 的模型代理是 Proxy，spyOn.mockRestore 会把 findMany 还原成 undefined，污染后续用例
    const delegate = prisma.inventoryBatch as unknown as { findMany: (args: never) => Promise<unknown> };
    delegate.findMany = (async (args: never) => {
      const rows = (await orig(args)) as unknown as Array<{ id: string; remainingQty: number }>;
      return rows.map((x) => (x.id === b.id ? { ...x, remainingQty: 9 } : x));
    }) as never;
    let r: Awaited<ReturnType<typeof runExpirySweep>>;
    try {
      r = await runExpirySweep(prisma, now, A);
    } finally {
      delegate.findMany = orig as never;
    }
    expect(r.batchIds).toContain(b.id);
    expect(await prisma.inventoryBatch.findUniqueOrThrow({ where: { id: b.id } })).toMatchObject({ status: 'EXPIRED_DESTROYED', remainingQty: 0 });
    const log = await prisma.inventoryLog.findFirstOrThrow({ where: { batchId: b.id, reason: 'EXPIRED_DESTROYED' } });
    expect(log.deltaQty).toBe(-3); // 不是旧快照的 -9
    expect(await expiredLogs(A, b.id)).toBe(1);
  });
});

describe('返工第 3 轮钉死：DEPLETED 不计入可用 / 盘点日志守恒 / 排序口径', () => {
  it('status = DEPLETED 但 remainingQty > 0 的异常批次绝不计入 getActiveInventoryMap 与 GET /inventory', async () => {
    const ing = await ingredient(A, { name: '异常 depleted 测试山药' });
    await batch(A, ing.id, 4, new Date(Date.now() + 3 * DAY), { status: 'DEPLETED', remainingQty: 3 }); // 直接造库：状态非 ACTIVE 却有余量
    await batch(A, ing.id, 2, new Date(Date.now() + 3 * DAY), { status: 'EXPIRED_DESTROYED', remainingQty: 1 });
    const rows = await prisma.inventoryBatch.findMany({ where: { ingredientId: ing.id } });
    expect(rows.map((b) => [b.status, b.remainingQty]).sort()).toEqual([['DEPLETED', 3], ['EXPIRED_DESTROYED', 1]].sort());

    const map = await getActiveInventoryMap(prisma, A, new Date());
    expect(map.has(ing.id)).toBe(false);
    const it = allItems(await getInventory(chefA.token, '?zone=FRIDGE')).find((x) => x.id === ing.id)!;
    expect(it).toMatchObject({ availableQty: 0, expiryBadge: 'EMPTY', hoursLeft: null, earliestExpiresAt: null, batches: [] });
    await prisma.inventoryBatch.deleteMany({ where: { ingredientId: ing.id } });
  });

  it('顺序盘点与并发盘点后：InventoryLog 累计 deltaQty 守恒于 remainingQty - initialQty', async () => {
    const sum = (batchId: string) =>
      prisma.inventoryLog.aggregate({ where: { kitchenId: A, batchId, reason: 'MANUAL_ADJUST' }, _sum: { deltaQty: true } }).then((r) => r._sum.deltaQty ?? 0);
    const finalOf = async (batchId: string) => {
      const b = await prisma.inventoryBatch.findUniqueOrThrow({ where: { id: batchId } });
      return b.remainingQty - b.initialQty;
    };

    // 顺序：5 → 2 → 7 → 0 → 4，逐步守恒
    const seq = await batch(A, ingSolo.id, 5, new Date(Date.now() + 6 * DAY), {});
    for (const [step, q] of [2, 7, 0, 4].entries()) {
      const r = await call('PATCH', `/api/v1/inventory/batches/${seq.id}`, chefA.token, { remainingQty: q });
      expect(r.statusCode, r.body).toBe(200);
      expect((await prisma.inventoryBatch.findUniqueOrThrow({ where: { id: seq.id } })).remainingQty).toBe(q);
      expect(await sum(seq.id)).toBe(await finalOf(seq.id));
      if (step === 0) expect(await sum(seq.id)).toBe(-3);
    }
    expect(await sum(seq.id)).toBe(-1);

    // 并发：同一批次同时发 6 次互相交错的盘点，所有成功请求的日志 deltaQty 之和仍等于真实变动
    const con = await batch(A, ingSolo.id, 10, new Date(Date.now() + 6 * DAY));
    const targets = [7, 13, 4, 10, 1, 9];
    const rs = await Promise.all(targets.map((q) => call('PATCH', `/api/v1/inventory/batches/${con.id}`, chefA.token, { remainingQty: q })));
    const okCount = rs.filter((r) => r.statusCode === 200).length;
    expect(okCount, JSON.stringify(rs.filter((r) => r.statusCode !== 200).map((r) => r.body))).toBe(targets.length); // SQLite 串行化下 6 次都应成功
    expect(await sum(con.id)).toBe(await finalOf(con.id));
    const logs = await prisma.inventoryLog.findMany({ where: { batchId: con.id, reason: 'MANUAL_ADJUST' }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    // 每条日志的 deltaQty = 该次目标值 - 上一条日志后的余量（链式可重放，最终落到库内余量）
    let cursor = 10;
    for (const l of logs) {
      expect(targets).toContain(cursor + l.deltaQty);
      cursor += l.deltaQty;
    }
    expect(cursor).toBe((await prisma.inventoryBatch.findUniqueOrThrow({ where: { id: con.id } })).remainingQty);
    // 增量为 0 的那次（目标恰等于当时余量）不写日志，属预期；成功请求数与日志数至多差 1
    expect(okCount - logs.length).toBeLessThanOrEqual(1);
  });

  it('排序口径与小程序「全部」视图一致：CRITICAL → WARNING → EMPTY → FRESH', async () => {
    const d = await getInventory(chefA.token, '?zone=FRIDGE');
    const badges = d.zones[0].items.map((x) => x.expiryBadge) as string[];
    const rank = (b: string) => ({ CRITICAL: 0, WARNING: 1, EMPTY: 2, FRESH: 3 } as Record<string, number>)[b];
    expect(badges.map(rank)).toEqual([...badges.map(rank)].sort((a, b) => a - b));
    expect(badges[0]).toBe('CRITICAL'); // 最临期红牌置顶
    expect(badges.lastIndexOf('EMPTY')).toBeLessThan(badges.indexOf('FRESH') === -1 ? Infinity : badges.indexOf('FRESH'));
  });
});
