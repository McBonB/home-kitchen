import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { InjectOptions } from 'fastify';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPrisma, SERVER_ROOT } from '../src/lib/prisma';
import { signToken } from '../src/lib/jwt';
import { addShanghaiDays, calcDaysLeft, calcExpiredDays, isValidDateKey, shanghaiDayDiff, shanghaiShelfLifeExpiresAt } from '../src/lib/time';
import { runExpirySweep } from '../src/jobs/expiry-job';
import { data, expectError, setupHarness, type Harness, type Joined } from './helpers';

/** v5：冰箱保质期按东八区自然日走 + 一键整理（真 SQLite + 真 Fastify inject，系统时间可控）。 */

// 时间轴：12-21 22:30 入库 3 天 → 12-24 00:00 到期
const T_IN = new Date('2026-12-21T22:30:00+08:00');
const T_LAST_DAY = new Date('2026-12-23T23:59:00+08:00');
const T_EXPIRED = new Date('2026-12-24T00:05:00+08:00');
const EXPIRES_AT = '2026-12-23T16:00:00.000Z'; // 2026-12-24T00:00:00+08:00

const sh = (dateKey: string) => new Date(`${dateKey}T00:00:00+08:00`).toISOString();

describe('time：东八区日期键工具', () => {
  it('isValidDateKey 拒绝不存在的日子与不合规写法', () => {
    expect(isValidDateKey('2026-02-30')).toBe(false);
    expect(isValidDateKey('2026-13-01')).toBe(false);
    expect(isValidDateKey('2026-04-31')).toBe(false);
    expect(isValidDateKey('2027-02-29')).toBe(false);
    expect(isValidDateKey('2026-12-21')).toBe(true);
    expect(isValidDateKey('2028-02-29')).toBe(true);
    for (const bad of ['2026-2-3', '20261221', '', '2026-12-21T00:00:00+08:00', ' 2026-12-21', '2026-12-21\n', 'abcd-ef-gh']) expect(isValidDateKey(bad), bad).toBe(false);
  });

  it('addShanghaiDays 跨月跨年加减，shanghaiDayDiff 算整天差', () => {
    expect(addShanghaiDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(addShanghaiDays('2026-12-21', 3)).toBe('2026-12-24');
    expect(addShanghaiDays('2027-03-01', -1)).toBe('2027-02-28');
    expect(() => addShanghaiDays('2026-02-30', 1)).toThrow();
    expect(shanghaiDayDiff('2026-12-21', '2026-12-24')).toBe(3);
    expect(shanghaiDayDiff('2026-12-24', '2026-12-21')).toBe(-3);
    expect(shanghaiDayDiff('2026-12-31', '2027-01-01')).toBe(1);
    expect(() => shanghaiDayDiff('2026-13-01', '2026-12-21')).toThrow();
  });

  it('shanghaiShelfLifeExpiresAt 对齐东八区 00:00；过期天数与剩余天数按自然日算', () => {
    // 东八区 12-21 22:30 = UTC 12-21 14:30：不能被宿主机时区或 UTC 日期带偏
    expect(shanghaiShelfLifeExpiresAt(T_IN, 3).toISOString()).toBe(EXPIRES_AT);
    expect(shanghaiShelfLifeExpiresAt(new Date('2026-12-21T00:01:00+08:00'), 3).toISOString()).toBe(EXPIRES_AT);
    expect(shanghaiShelfLifeExpiresAt(new Date('2026-12-21T23:59:59+08:00'), 3).toISOString()).toBe(EXPIRES_AT);
    const expiresAt = shanghaiShelfLifeExpiresAt(T_IN, 3);
    // 剩余天数（规格 §3：0 = 今日到期，N = 剩 N 天）：12-21 → 2，12-22 → 1，12-23 → 0（今日到期），12-24 → 0（已过期）
    expect(calcDaysLeft(expiresAt, T_IN)).toBe(2);
    expect(calcDaysLeft(expiresAt, new Date('2026-12-22T10:00:00+08:00'))).toBe(1);
    expect(calcDaysLeft(expiresAt, T_LAST_DAY)).toBe(0);
    expect(calcDaysLeft(expiresAt, T_EXPIRED)).toBe(0);
    // 过期天数：12-24 当天 = 1，12-25 = 2；没过期也至少报 1（调用方只对已过期批次调用）
    expect(calcExpiredDays(expiresAt, T_EXPIRED)).toBe(1);
    expect(calcExpiredDays(expiresAt, new Date('2026-12-25T23:59:00+08:00'))).toBe(2);
    expect(calcExpiredDays(expiresAt, new Date('2026-12-27T08:00:00+08:00'))).toBe(4);
  });
});

describe('v5 冰箱自然日保质期与一键整理', () => {
  let h: Harness;
  let chef: Joined;
  let diner: Joined;
  let chefB: Joined;
  let ing3d: string; // 保质 3 天的青菜（自然日入库）
  let ing2d: string; // 买菜入库路径
  let tofu: string; // 已 sweep 场景
  let milk: string; // 未 sweep 直接整理场景
  let good: string; // 未过期好菜
  let bad3dId: string;

  const at = (t: Date) => vi.setSystemTime(t);
  const status = async (token: string = chef.token) => data<any>(await h.call('GET', '/api/v1/inventory/fridge-status', token));
  const tidy = async (token: string, payload?: InjectOptions['payload']) => h.call('POST', '/api/v1/inventory/tidy', token, payload);
  const logs = (batchId: string) => h.prisma.inventoryLog.findMany({ where: { batchId, reason: 'EXPIRED_DESTROYED' }, orderBy: { createdAt: 'asc' } });
  const batch = (id: string) => h.prisma.inventoryBatch.findUniqueOrThrow({ where: { id } });

  async function ingredient(kitchenId: string, name: string, extra: Record<string, unknown> = {}) {
    return h.prisma.ingredient.create({ data: { kitchenId, name, unit: '份', storageZone: 'FRIDGE', trackingMode: 'BATCH', defaultShelfLifeDays: 7, expiryWarnDays: 2, ...extra } });
  }
  async function seedBatch(kitchenId: string, ingredientId: string, qty: number, expiresAt: Date, extra: Record<string, unknown> = {}) {
    return h.prisma.inventoryBatch.create({ data: { kitchenId, ingredientId, initialQty: qty, remainingQty: qty, expiresAt, ...extra } });
  }
  const qtyOf = async (ingId: string) => {
    const d = data<any>(await h.call('GET', '/api/v1/inventory?zone=FRIDGE', chef.token));
    return d.zones[0].items.find((x: any) => x.id === ingId)?.availableQty;
  };

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    at(T_IN);
    h = await setupHarness();
    chef = await h.joined('v5-chef-a', 'CHEF');
    diner = await h.joined('v5-diner-a', 'DINER');
    // 厨房 B：另建一个厨房，成员用 signToken 直发（join 只会进默认厨房）
    const kb = await h.prisma.kitchen.create({ data: { name: '隔壁厨房', isDefault: false } });
    const ub = await h.prisma.kitchenMember.create({ data: { kitchenId: kb.id, userId: diner.userId, currentRole: 'CHEF', allowedPaymentTypes: '[]' } });
    chefB = { ...diner, token: signToken({ userId: ub.userId, kitchenId: kb.id, role: 'CHEF', scope: 'member' }), kitchenId: kb.id, currentRole: 'CHEF' };
    expect(chefB.kitchenId).not.toBe(chef.kitchenId);
    ing3d = (await ingredient(chef.kitchenId, '青菜')).id;
    ing2d = (await ingredient(chef.kitchenId, '小菠菜')).id;
    tofu = (await ingredient(chef.kitchenId, '豆腐')).id;
    milk = (await ingredient(chef.kitchenId, '牛奶')).id;
    good = (await ingredient(chef.kitchenId, '好菜')).id;
    for (const t of [chef.token, diner.token]) expect((await h.call('GET', '/api/v1/inventory/fridge-status', t)).statusCode).toBe(200);
    vi.useRealTimers();
  });

  afterAll(async () => { await h?.cleanup(); });

  it('手工入库与买菜入库：未传 expiresAt 时到期时刻 = 入库日 + N 天的东八区 00:00；显式传则原样', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    at(T_IN);
    try {
      const r = data<any>(await h.call('POST', '/api/v1/inventory/batches', chef.token, { ingredientId: ing3d, qty: 5, shelfLifeDays: 3 }));
      bad3dId = r.batch.id;
      expect(r.batch.expiresAt).toBe(EXPIRES_AT);
      expect(data<any>(await h.call('POST', '/api/v1/inventory/batches', chef.token, { ingredientId: ing2d, qty: 2 })).batch.expiresAt).toBe(sh('2026-12-28'));

      // 显式 expiresAt：原样保存
      const explicit = data<any>(await h.call('POST', '/api/v1/inventory/batches', chef.token, { ingredientId: ing2d, qty: 1, expiresAt: '2026-12-25T12:00:00+08:00' }));
      expect(explicit.batch.expiresAt).toBe('2026-12-25T04:00:00.000Z');
      await h.prisma.inventoryBatch.delete({ where: { id: explicit.batch.id } });

      // 买菜一键入库同样对齐
      const co = data<any>(await h.call('POST', '/api/v1/shopping-list/checkout', chef.token, { batchItems: [{ ingredientId: ing2d, actualBoughtQty: 1, shelfLifeDays: 3 }] }));
      expect(co.batches).toHaveLength(1);
      expect(co.batches[0].expiresAt).toBe(EXPIRES_AT);
    } finally { vi.useRealTimers(); }
  });

  it('入库当天到最后一天：可用量正常，临期列表给出剩余自然日', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      at(T_IN);
      expect(await qtyOf(ing3d)).toBe(5);
      // 入库当天还剩 2 天：不临期、不进列表
      expect((await status()).expiringItems).toEqual([]);

      at(new Date('2026-12-22T23:00:00+08:00'));
      expect(await qtyOf(ing3d)).toBe(5);
      expect((await status()).expiringItems.find((x: any) => x.ingredientId === ing3d)).toMatchObject({ availableQty: 5, expiryDateKey: '2026-12-23', daysLeft: 1 });

      at(T_LAST_DAY);
      expect(await qtyOf(ing3d)).toBe(5);
      const s = await status(diner.token);
      expect(s.todayDateKey).toBe('2026-12-23');
      expect(s.expiredPendingCount).toBe(0);
      const item = s.expiringItems.find((x: any) => x.ingredientId === ing3d);
      expect(item).toMatchObject({ ingredientName: '青菜', unit: '份', storageZone: 'FRIDGE', availableQty: 5, expiryDateKey: '2026-12-23', daysLeft: 0 });
      expect(Object.keys(item).sort()).toEqual(['ingredientId', 'ingredientName', 'unit', 'iconKey', 'imageUrl', 'storageZone', 'availableQty', 'expiryDateKey', 'daysLeft'].sort());
    } finally { vi.useRealTimers(); }
  });

  it('东八区自然日入库 3 天后：12-24 00:05 可用量归 0，进入待整理列表且 expiredDays = 1', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      at(T_EXPIRED);
      expect(await qtyOf(ing3d)).toBe(0);
      // 菠菜：3 天批次归 0，默认 7 天的 2 份仍可用
      expect(await qtyOf(ing2d)).toBe(2);
      const s = await status();
      expect(s.todayDateKey).toBe('2026-12-24');
      const ids = s.expiredBatches.map((x: any) => x.id);
      expect(s.expiredPendingCount).toBe(2);
      expect(ids).toContain(bad3dId);
      const row = s.expiredBatches.find((x: any) => x.id === bad3dId);
      expect(row).toMatchObject({ ingredientId: ing3d, ingredientName: '青菜', unit: '份', storageZone: 'FRIDGE', qty: 5, expiryDateKey: '2026-12-23', expiresAt: EXPIRES_AT, expiredDays: 1, alreadySwept: false });
      expect(Object.keys(row).sort()).toEqual(['id', 'ingredientId', 'ingredientName', 'unit', 'iconKey', 'imageUrl', 'storageZone', 'qty', 'expiryDateKey', 'expiresAt', 'expiredDays', 'alreadySwept'].sort());
      // 同一天食客视角看到的和食客一致
      expect((await status(diner.token)).expiredPendingCount).toBe(2);
    } finally { vi.useRealTimers(); }
  });

  it('已 sweep 的批次仍列为待整理（alreadySwept + 销毁前数量）；整理只补 tidiedAt、不重记日志', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      at(T_EXPIRED);
      const tofuBatch = await seedBatch(chef.kitchenId, tofu, 2, new Date('2026-12-23T20:00:00+08:00'));
      const spin = await h.prisma.inventoryBatch.findFirstOrThrow({ where: { kitchenId: chef.kitchenId, ingredientId: ing2d, expiresAt: new Date(EXPIRES_AT) } });
      expect((await runExpirySweep(h.prisma, new Date())).destroyedCount).toBe(3);
      expect((await runExpirySweep(h.prisma, new Date())).destroyedCount).toBe(0);
      for (const id of [tofuBatch.id, bad3dId, spin.id]) expect(await logs(id)).toHaveLength(1);

      const s = await status(diner.token);
      expect(s.expiredPendingCount).toBe(3);
      // 按 expiresAt ASC：豆腐（12-23 20:00）在前，青菜与菠菜同为 12-24 00:00
      expect(s.expiredBatches.map((x: any) => [x.id, x.qty, x.alreadySwept, x.expiredDays])).toEqual([[tofuBatch.id, 2, true, 2], [bad3dId, 5, true, 1], [spin.id, 1, true, 1]]);

      const r = data<any>(await tidy(diner.token));
      expect(r).toEqual({ tidiedCount: 3, tidiedBatchIds: [bad3dId, spin.id, tofuBatch.id], expiredPendingCount: 0 });
      for (const id of [tofuBatch.id, bad3dId, spin.id]) {
        expect((await batch(id)).tidiedAt).toEqual(T_EXPIRED);
        expect(await logs(id)).toHaveLength(1);
      }
      expect(await h.prisma.inventoryBatch.count({ where: { kitchenId: chef.kitchenId, status: 'EXPIRED_DESTROYED', tidiedAt: null } })).toBe(0);
      expect((await status()).expiredPendingCount).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it('未 sweep 的过期 ACTIVE 批次：食客直接整理写恰好 1 条日志；再调（大厨）幂等为 0', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      at(T_EXPIRED);
      const milkBatch = await seedBatch(chef.kitchenId, milk, 1.5, new Date(sh('2026-12-22')));
      expect((await status()).expiredPendingCount).toBe(1);
      expect((await status()).expiredBatches[0]).toMatchObject({ qty: 1.5, expiredDays: 3, alreadySwept: false });

      const r1 = data<any>(await tidy(diner.token, {}));
      expect(r1).toEqual({ tidiedCount: 1, tidiedBatchIds: [milkBatch.id], expiredPendingCount: 0 });
      const b = await batch(milkBatch.id);
      expect(b).toMatchObject({ status: 'EXPIRED_DESTROYED', remainingQty: 0 });
      expect(b.tidiedAt).toEqual(T_EXPIRED);
      const l = await logs(milkBatch.id);
      expect(l).toHaveLength(1);
      expect(l[0]).toMatchObject({ deltaQty: -1.5, operatorId: diner.userId, note: '一键整理清理过期', orderId: null });

      const r2 = data<any>(await tidy(chef.token));
      expect(r2).toEqual({ tidiedCount: 0, tidiedBatchIds: [], expiredPendingCount: 0 });
      expect(await logs(milkBatch.id)).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });

  it('防误删：传未过期好菜 ID / 别厨房过期批次 ID / 不存在的 ID，都毫发无伤；传 ID 只整理交集内的过期批次', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      at(T_EXPIRED);
      const goodBatch = await seedBatch(chef.kitchenId, good, 4, new Date(sh('2027-01-10')));
      const ingB = (await ingredient(chefB.kitchenId, '厨房B的菜')).id;
      const batchB = await seedBatch(chefB.kitchenId, ingB, 9, new Date(sh('2026-12-20')));
      const pending = await seedBatch(chef.kitchenId, milk, 2, new Date(sh('2026-12-23')));

      const r0 = data<any>(await tidy(chef.token, { batchIds: [goodBatch.id, batchB.id, 'no-such-batch'] }));
      expect(r0).toEqual({ tidiedCount: 0, tidiedBatchIds: [], expiredPendingCount: 1 });
      expect(await batch(goodBatch.id)).toMatchObject({ status: 'ACTIVE', remainingQty: 4, tidiedAt: null });
      expect(await batch(batchB.id)).toMatchObject({ status: 'ACTIVE', remainingQty: 9, tidiedAt: null });

      const r1 = data<any>(await tidy(chef.token, { batchIds: [goodBatch.id, pending.id, pending.id] }));
      expect(r1).toEqual({ tidiedCount: 1, tidiedBatchIds: [pending.id], expiredPendingCount: 0 });
      expect(await batch(goodBatch.id)).toMatchObject({ status: 'ACTIVE', remainingQty: 4, tidiedAt: null });
      expect(await logs(goodBatch.id)).toHaveLength(0);
      expect(await qtyOf(good)).toBe(4);

      // 厨房 B 的过期批次只有厨房 B 自己能整理
      expect((await status(chefB.token)).expiredBatches.map((x: any) => x.id)).toEqual([batchB.id]);
      expect(data<any>(await tidy(chefB.token)).tidiedBatchIds).toEqual([batchB.id]);
      expect(await batch(batchB.id)).toMatchObject({ status: 'EXPIRED_DESTROYED', remainingQty: 0, tidiedAt: T_EXPIRED });
      expect(await logs(batchB.id)).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });

  it('边界：未登录 401；body 不认多余键 / 空数组整理 0 件；整理后临期与待整理均为空', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      at(T_EXPIRED);
      expectError(await h.call('GET', '/api/v1/inventory/fridge-status'), 401, 'UNAUTHORIZED');
      expectError(await h.call('POST', '/api/v1/inventory/tidy', undefined, {}), 401, 'UNAUTHORIZED');
      expectError(await tidy(chef.token, { batchIds: [], extra: 1 }), 400, 'VALIDATION_ERROR');
      expectError(await tidy(chef.token, { batchIds: [''] }), 400, 'VALIDATION_ERROR');
      expect(data<any>(await tidy(chef.token, { batchIds: [] })).tidiedCount).toBe(0);
      expect(data<any>(await tidy(chef.token)).tidiedCount).toBe(0);
      const s = await status();
      expect(s).toMatchObject({ expiredPendingCount: 0, expiredBatches: [], expiringSoonCount: 0, expiringItems: [] });
      expect(Object.keys(s).sort()).toEqual(['todayDateKey', 'expiredPendingCount', 'expiredBatches', 'expiringSoonCount', 'expiringItems'].sort());
    } finally { vi.useRealTimers(); }
  });
});

describe('老格式升级：只有 0001 的库带着无 tidiedAt 的旧批次，升级后旧过期批次进入待整理并可整理', () => {
  let tmp: string;
  let old: Awaited<ReturnType<typeof createPrisma>>;
  let upgraded: Awaited<ReturnType<typeof createPrisma>>;
  let savedUrl: string | undefined;

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-v5-upgrade-'));
    const url = `file:${path.join(tmp, 'kitchen.db')}`;
    savedUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = url;
    old = await createPrisma({ url, migrate: false });
    const sql = fs.readFileSync(path.join(SERVER_ROOT, 'prisma/migrations/0001_init/migration.sql'), 'utf8');
    const stmts = sql.split(/;\s*\n/).map((s) => s.replace(/^\s*--.*$/gm, '').trim()).filter(Boolean);
    expect(stmts.length).toBeGreaterThan(20);
    for (const stmt of stmts) await old.$executeRawUnsafe(stmt);
    await old.$executeRawUnsafe(`INSERT INTO Kitchen (id, name) VALUES ('k-old', '老家')`);
    // Prisma 6 在 SQLite 里把 DateTime 存成毫秒整数（老格式样例照此写）
    const ms = (iso: string) => new Date(iso).getTime();
    for (const [id, ing, expiresAt, status, initialQty, remainingQty] of [
      ['b-old-active', 'i-1', ms('2026-12-20T00:00:00+08:00'), 'ACTIVE', 3, 3],
      ['b-old-destroyed', 'i-2', ms('2026-12-19T00:00:00+08:00'), 'EXPIRED_DESTROYED', 2, 0],
      ['b-old-fresh', 'i-3', ms('2099-01-01T00:00:00+08:00'), 'ACTIVE', 8, 8],
    ] as const) {
      await old.$executeRawUnsafe(`INSERT INTO Ingredient (id, kitchenId, name) VALUES ('${ing}', 'k-old', '菜${ing}')`);
      await old.$executeRawUnsafe(`INSERT INTO InventoryBatch (id, kitchenId, ingredientId, initialQty, remainingQty, expiresAt, status) VALUES ('${id}', 'k-old', '${ing}', ${initialQty}, ${remainingQty}, ${expiresAt}, '${status}')`);
    }
    await old.$executeRawUnsafe(`INSERT INTO InventoryLog (id, kitchenId, ingredientId, batchId, deltaQty, reason) VALUES ('log-old', 'k-old', 'i-2', 'b-old-destroyed', -2, 'EXPIRED_DESTROYED')`);
    const cols = (await old.$queryRawUnsafe(`PRAGMA table_info(InventoryBatch)`) as Array<{ name: string }>).map((c) => c.name);
    expect(cols).not.toContain('tidiedAt');
    // 线上库是 `migrate deploy` 建的：带 _prisma_migrations 表且记录了 0001_init，这里照样子补上
    await old.$executeRawUnsafe(`CREATE TABLE "_prisma_migrations" ("id" TEXT NOT NULL PRIMARY KEY, "checksum" TEXT NOT NULL, "finished_at" DATETIME, "migration_name" TEXT NOT NULL, "logs" TEXT, "rolled_back_at" DATETIME, "started_at" DATETIME NOT NULL DEFAULT current_timestamp, "applied_steps_count" INTEGER UNSIGNED NOT NULL DEFAULT 0)`);
    await old.$executeRawUnsafe(`INSERT INTO "_prisma_migrations" (id, checksum, finished_at, migration_name, applied_steps_count) VALUES ('m1', 'x', current_timestamp, '0001_init', 1)`);
    await old.$disconnect();

    upgraded = await createPrisma({ url }); // 检测到 0002 未应用 → migrate deploy
    const cols2 = (await upgraded.$queryRawUnsafe(`PRAGMA table_info(InventoryBatch)`) as Array<{ name: string }>).map((c) => c.name);
    expect(cols2).toContain('tidiedAt');
    expect(await upgraded.$queryRawUnsafe(`SELECT name FROM sqlite_master WHERE type='table' AND name IN ('Restaurant','RestaurantDish','DiningOutRecord')`)).toHaveLength(3);
  });

  afterAll(async () => {
    await old.$disconnect();
    await upgraded.$disconnect();
    if (savedUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = savedUrl;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('旧批次 tidiedAt 为空：过期的进待整理（已销毁的显示销毁量），好菜不动；整理后补上 tidiedAt 且不重记日志', async () => {
    const { fridgeStatus, tidyFridge } = await import('../src/modules/inventory/fridge');
    const now = new Date('2026-12-24T00:05:00+08:00');
    const s = await fridgeStatus(upgraded, 'k-old', now);
    expect(s.expiredBatches.map((b) => [b.id, b.qty, b.alreadySwept])).toEqual([['b-old-destroyed', 2, true], ['b-old-active', 3, false]]);
    const r = await tidyFridge(upgraded, 'k-old', 'u1', now);
    expect(r).toEqual({ tidiedCount: 2, tidiedBatchIds: ['b-old-active', 'b-old-destroyed'], expiredPendingCount: 0 });
    expect(await upgraded.inventoryBatch.findUniqueOrThrow({ where: { id: 'b-old-fresh' } })).toMatchObject({ status: 'ACTIVE', remainingQty: 8, tidiedAt: null });
    expect(await upgraded.inventoryLog.count({ where: { batchId: 'b-old-destroyed', reason: 'EXPIRED_DESTROYED' } })).toBe(1);
    expect(await upgraded.inventoryLog.count({ where: { batchId: 'b-old-active', reason: 'EXPIRED_DESTROYED', note: '一键整理清理过期' } })).toBe(1);
    expect(await upgraded.inventoryLog.count({ where: { batchId: 'b-old-fresh' } })).toBe(0);
  });
});
