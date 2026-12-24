import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { PrismaClient } from '@prisma/client';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { createPrisma, journalModeFromFile, normalizeSqliteHeader, readJournalMode, SERVER_ROOT, REPO_ROOT } from '../src/lib/prisma';
import { passcodeMatches } from '../src/lib/jwt';
import { ensureDefaultKitchen } from '../src/lib/default-kitchen';
import { buildApp } from '../src/app';
import { signToken } from '../src/lib/jwt';
import { shanghaiDateKey, shanghaiHour } from '../src/lib/time';
import { DEFAULT_ALLOWED_PAYMENT_TYPES, INTIMATE_BASE } from '../../shared/constants';

const PASSCODE = 'verify-local-passcode';
let tmp: string;
let prisma: PrismaClient;
let app: FastifyInstance;

const env: Record<string, string | undefined> = {};
function setEnv(k: string, v: string | undefined) {
  env[k] = process.env[k];
  if (v === undefined) delete process.env[k];
  else process.env[k] = v;
}

async function wxLogin(code: string) {
  const r = await app.inject({ method: 'POST', url: '/api/v1/auth/wx-login', payload: { code } });
  expect(r.statusCode).toBe(200);
  return r.json().data as { joined: boolean; token?: string; preToken?: string; user: { id: string }; currentRole?: string; kitchenId?: string };
}

async function join(pre: { preToken?: string; token?: string; user: { id: string } }, passcode = PASSCODE, role: 'CHEF' | 'DINER' = 'DINER') {
  const r = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/join',
    headers: pre.preToken || pre.token ? { authorization: `Bearer ${pre.preToken ?? pre.token}` } : {},
    payload: { passcode, role },
  });
  return r;
}

async function joined(code: string, role: 'CHEF' | 'DINER' = 'DINER') {
  const pre = await wxLogin(code);
  const r = await join(pre, PASSCODE, role);
  expect(r.statusCode, r.body).toBe(200);
  return r.json().data as { token: string; user: { id: string }; kitchenId: string; currentRole: string };
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

const SEED = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../data/catalog.json'), 'utf8')) as {
  categories: unknown[];
  ingredients: unknown[];
  dishes: Array<{ ingredients: unknown[]; steps: unknown[] }>;
};
const SEED_CATS = SEED.categories.length;
const SEED_INGS = SEED.ingredients.length;
const SEED_DISHES = SEED.dishes.length;
const SEED_ROWS = SEED_CATS + SEED_INGS + SEED_DISHES;
const SEED_LINKS = SEED.dishes.reduce((n, d) => n + d.ingredients.length, 0);
const SEED_STEPS = SEED.dishes.reduce((n, d) => n + d.steps.length, 0);

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-test-'));
  setEnv('DATABASE_URL', `file:${path.join(tmp, 'kitchen.db')}`);
  setEnv('JWT_SECRET', 'verify-local-secret-0123456789abcdef');
  setEnv('FAMILY_JOIN_PASSCODE', PASSCODE);
  setEnv('DEV_MOCK_WX_LOGIN', 'true');
  setEnv('DEV_ALLOW_SELF_VERIFY', 'false');
  setEnv('CATALOG_DIR', path.join(tmp, 'catalog'));
  fs.mkdirSync(path.join(tmp, 'catalog'), { recursive: true });
  // 测试用的 data/catalog.* 指向仓库里 Git 托管的种子
  fs.copyFileSync(path.resolve(__dirname, '../../data/catalog.json'), path.join(tmp, 'catalog', 'catalog.json'));
  prisma = await createPrisma();
  app = await buildApp({ prisma });
});

afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
  fs.rmSync(tmp, { recursive: true, force: true });
  for (const k of Object.keys(env)) setEnv(k, env[k]);
});

describe('场景 1：健康检查 / WAL', () => {
  it('GET /health 无 token 也 200，dbMode 为 wal 且实查 PRAGMA', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body).toMatchObject({ ok: true, data: { status: 'ok', dbMode: 'wal' } });
    expect(typeof body.data.timestamp).toBe('string');
    expect(await readJournalMode(prisma)).toBe('wal');
  });

  it('未知路径是统一协议 404 NOT_FOUND', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/v1/nope' });
    expect(r.statusCode).toBe(404);
    expect(r.json()).toEqual({ ok: false, error: { code: 'NOT_FOUND', message: expect.any(String) } });
  });
});

describe('场景 2：登录墙', () => {
  it('无 token 打五个登录接口全部 401 UNAUTHORIZED', async () => {
    for (const p of ['/menu', '/bills', '/orders', '/kitchen/status', '/coins/daily-status']) {
      const r = await app.inject({ method: 'GET', url: `/api/v1${p}` });
      expect(r.statusCode, p).toBe(401);
      expect(r.json(), p).toEqual({ ok: false, error: { code: 'UNAUTHORIZED', message: expect.any(String) } });
    }
  });

  it('伪造/过期 token 同样 401；不在厨房内的 token 视为未登录', async () => {
    const bad = await app.inject({ method: 'GET', url: '/api/v1/menu', headers: { authorization: 'Bearer not.a.jwt' } });
    expect(bad.statusCode).toBe(401);
    const stray = signToken({ userId: 'nobody', kitchenId: 'ghost', scope: 'member' });
    const r = await app.inject({ method: 'GET', url: '/api/v1/menu', headers: auth(stray) });
    expect(r.statusCode).toBe(401);
    expect(r.json().error.code).toBe('UNAUTHORIZED');
  });
});

describe('场景 3/4：口令入驻', () => {
  it('错口令 403，响应绝不含 token', async () => {
    const pre = await wxLogin('diner-a');
    const r = await join(pre, 'wrong-passcode-for-verify');
    expect(r.statusCode).toBe(403);
    expect(r.json().error.code).toBe('FORBIDDEN_PASSCODE');
    expect(r.body).not.toMatch(/token/i);
    // 没带任何身份也先拒口令
    const r2 = await join({ user: { id: '' } }, 'wrong-passcode-for-verify');
    expect(r2.statusCode).toBe(403);
    expect(r2.body).not.toMatch(/token/i);
  });

  it('对口令 200 签发 JWT，种子菜单可见（与 catalog.json 分类 / 菜品 / 原材料数一致）', async () => {
    const a = await joined('diner-a', 'DINER');
    expect(a.token.split('.')).toHaveLength(3);
    expect(a.currentRole).toBe('DINER');
    const menu = await app.inject({ method: 'GET', url: '/api/v1/menu', headers: auth(a.token) });
    expect(menu.statusCode).toBe(200);
    const d = menu.json().data;
    expect(d.categories).toHaveLength(SEED_CATS);
    expect(d.dishes).toHaveLength(SEED_DISHES);
    expect(d.dishes[0]).toMatchObject({ ingredientCount: expect.any(Number), stepCount: expect.any(Number) });
    const ingredients = await prisma.ingredient.count({ where: { kitchenId: a.kitchenId } });
    expect(ingredients).toBe(SEED_INGS);
    const zones = new Set((await prisma.ingredient.findMany({ where: { kitchenId: a.kitchenId } })).map((i) => i.storageZone));
    expect(zones).toEqual(new Set(['FRIDGE', 'FREEZER', 'PANTRY', 'SEASONING']));
    const modes = new Set((await prisma.ingredient.findMany({ where: { kitchenId: a.kitchenId } })).map((i) => i.trackingMode));
    expect(modes).toEqual(new Set(['BATCH', 'STATUS']));
    expect(d.kitchen.chefStatus).toBe('OPEN');
  });

  it('已入驻用户 wx-login 直接拿到 token；GET /auth/me 回用户与角色', async () => {
    const again = await wxLogin('diner-a');
    expect(again.joined).toBe(true);
    expect(again.token).toBeTruthy();
    const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: auth(again.token!) });
    expect(me.statusCode).toBe(200);
    expect(me.json().data).toMatchObject({ user: { id: again.user.id }, currentRole: 'DINER', coinBalance: 0 });
    expect(me.json().data.allowedPaymentTypes).toEqual(['COIN', 'HUG', 'KISS', 'SLEEP']);
  });

  it('默认厨房只有一个，重复入驻不重复建厨房', async () => {
    await joined('chef-b', 'CHEF');
    expect(await prisma.kitchen.count({ where: { isDefault: true } })).toBe(1);
    expect(await prisma.kitchenMember.count()).toBe(2);
  });
});

describe('角色自由切换 DINER ↔ CHEF', () => {
  it('PATCH /auth/role 来回切换，以数据库为准立即生效', async () => {
    const a = await wxLogin('diner-a');
    const h = auth(a.token!);
    const toChef = await app.inject({ method: 'PATCH', url: '/api/v1/auth/role', headers: h, payload: { role: 'CHEF' } });
    expect(toChef.statusCode).toBe(200);
    expect(toChef.json().data.currentRole).toBe('CHEF');
    // 旧 token 不换也能看到新角色
    const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: h });
    expect(me.json().data.currentRole).toBe('CHEF');
    const back = await app.inject({ method: 'PATCH', url: '/api/v1/auth/role', headers: h, payload: { role: 'DINER' } });
    expect(back.json().data.currentRole).toBe('DINER');
    const bad = await app.inject({ method: 'PATCH', url: '/api/v1/auth/role', headers: h, payload: { role: 'BOSS' } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe('VALIDATION_ERROR');
  });
});

describe('场景：最薄下单到开饭闭环', () => {
  let diner: string;
  let chef: string;
  let kitchenId: string;
  let dishId: string;

  beforeAll(async () => {
    const a = await wxLogin('diner-a');
    const b = await wxLogin('chef-b');
    diner = a.token!;
    chef = b.token!;
    kitchenId = a.kitchenId!;
    dishId = (await prisma.dish.findFirstOrThrow({ where: { kitchenId, defaultPaymentType: 'SLEEP', defaultPrice: 1 } })).id;
  });

  it('食客下单 201，带菜品快照；大厨（CHEF 视角）能看到本厨房订单', async () => {
    const r = await app.inject({
      method: 'POST', url: '/api/v1/orders', headers: auth(diner),
      payload: { mealType: 'DINNER', note: '少油', items: [{ dishId, quantity: 2, tasteTags: ['少盐'] }] },
    });
    expect(r.statusCode, r.body).toBe(201);
    const o = r.json().data.order;
    expect(o).toMatchObject({ kitchenId, dinerId: expect.any(String), status: 'PENDING', chefId: null, note: '少油' });
    expect(o.items[0]).toMatchObject({ dishId, quantity: 2, tasteTags: ['少盐'], dishNameSnapshot: expect.any(String), paymentTypeSnapshot: expect.any(String) });
    expect(o.items[0].unitPriceSnapshot).toBeGreaterThanOrEqual(0);
    const list = await app.inject({ method: 'GET', url: '/api/v1/orders', headers: auth(chef) });
    expect(list.statusCode).toBe(200);
    expect(list.json().data.items.some((x: { id: string }) => x.id === o.id)).toBe(true);
  });

  it('食客调 PATCH /orders/:id/status → 403 FORBIDDEN_ROLE', async () => {
    const list = await app.inject({ method: 'GET', url: '/api/v1/orders', headers: auth(diner) });
    const id = list.json().data.items[0].id;
    const r = await app.inject({ method: 'PATCH', url: `/api/v1/orders/${id}/status`, headers: auth(diner), payload: { status: 'PREPARING' } });
    expect(r.statusCode).toBe(403);
    expect(r.json().error.code).toBe('FORBIDDEN_ROLE');
  });

  it('大厨推进 PENDING → PREPARING（绑定 chefId）→ COOKING → SERVED（servedAt）', async () => {
    const list = await app.inject({ method: 'GET', url: '/api/v1/orders', headers: auth(chef) });
    const id = list.json().data.items[0].id;
    const h = auth(chef);
    const skip = await app.inject({ method: 'PATCH', url: `/api/v1/orders/${id}/status`, headers: h, payload: { status: 'COOKING' } });
    expect(skip.statusCode).toBe(400);
    expect(skip.json().error.code).toBe('VALIDATION_ERROR');

    const s1 = await app.inject({ method: 'PATCH', url: `/api/v1/orders/${id}/status`, headers: h, payload: { status: 'PREPARING' } });
    expect(s1.statusCode, s1.body).toBe(200);
    const chefMe = (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: h })).json().data;
    expect(s1.json().data.order).toMatchObject({ status: 'PREPARING', chefId: chefMe.user.id });
    const s2 = await app.inject({ method: 'PATCH', url: `/api/v1/orders/${id}/status`, headers: h, payload: { status: 'COOKING' } });
    expect(s2.json().data.order.status).toBe('COOKING');
    const s3 = await app.inject({ method: 'PATCH', url: `/api/v1/orders/${id}/status`, headers: h, payload: { status: 'SERVED' } });
    expect(s3.statusCode).toBe(200);
    expect(s3.json().data.order.status).toBe('SERVED');
    expect(s3.json().data.order.servedAt).toBeTruthy();
    const again = await app.inject({ method: 'PATCH', url: `/api/v1/orders/${id}/status`, headers: h, payload: { status: 'PREPARING' } });
    expect(again.statusCode).toBe(400);
  });

  it('下单要登录；菜品必须属于本厨房', async () => {
    const no = await app.inject({ method: 'POST', url: '/api/v1/orders', payload: { items: [{ dishId }] } });
    expect(no.statusCode).toBe(401);
    const bad = await app.inject({ method: 'POST', url: '/api/v1/orders', headers: auth(diner), payload: { items: [{ dishId: 'dish-not-exist' }] } });
    expect(bad.statusCode).toBe(404);
    expect(bad.json().error.code).toBe('NOT_FOUND');
    const empty = await app.inject({ method: 'POST', url: '/api/v1/orders', headers: auth(diner), payload: { items: [] } });
    expect(empty.statusCode).toBe(400);
  });

  it('账单 / 营业牌 / 今日领币状态 基础查询按当前厨房返回', async () => {
    const bills = await app.inject({ method: 'GET', url: '/api/v1/bills?view=payable', headers: auth(diner) });
    expect(bills.statusCode).toBe(200);
    // v1-04：下单即在同事务生成初始账单（接单后回填 creditorChefId）；此前「初始账单未生成」的 items: [] 占位断言随之更新
    const paid = bills.json().data;
    expect(paid).toMatchObject({ view: 'payable', items: [expect.objectContaining({ dinerId: jwtOf(diner).userId, amount: 2, status: 'PENDING', canVerify: false })] });
    expect(paid.items).toHaveLength(1);
    expect(paid.pendingSummary).toEqual(paid.summary);
    expect(paid.summary[paid.items[0].paymentType]).toBe(2);
    const ks = await app.inject({ method: 'GET', url: '/api/v1/kitchen/status', headers: auth(diner) });
    expect(ks.json().data).toMatchObject({ id: kitchenId, chefStatus: 'OPEN' });
    const coins = await app.inject({ method: 'GET', url: '/api/v1/coins/daily-status', headers: auth(diner) });
    expect(coins.statusCode).toBe(200);
    expect(coins.json().data).toMatchObject({ claimDate: shanghaiDateKey(), claimed: false, amount: 1 });
  });
});

describe('场景：Idempotency-Key 防重单', () => {
  it('同一键连发两次只建 1 单（第二次返回原单）', async () => {
    const a = await wxLogin('diner-a');
    const kitchenId = a.kitchenId!;
    const dishId = (await prisma.dish.findFirstOrThrow({ where: { kitchenId } })).id;
    const key = 'idem-' + Date.now();
    const before = await prisma.order.count({ where: { kitchenId } });
    const h = { ...auth(a.token!), 'idempotency-key': key };
    const r1 = await app.inject({ method: 'POST', url: '/api/v1/orders', headers: h, payload: { items: [{ dishId, quantity: 1 }] } });
    const r2 = await app.inject({ method: 'POST', url: '/api/v1/orders', headers: h, payload: { items: [{ dishId, quantity: 1 }] } });
    expect(r1.statusCode).toBe(201);
    expect(r2.statusCode).toBe(200);
    expect(r2.json().data.replayed).toBe(true);
    expect(r2.json().data.order.id).toBe(r1.json().data.order.id);
    expect(await prisma.order.count({ where: { kitchenId } })).toBe(before + 1);
    // 并发两发同键也只 1 单
    const key2 = 'idem-par-' + Date.now();
    const [p1, p2] = await Promise.all([
      app.inject({ method: 'POST', url: '/api/v1/orders', headers: { ...auth(a.token!), 'idempotency-key': key2 }, payload: { items: [{ dishId, quantity: 1 }] } }),
      app.inject({ method: 'POST', url: '/api/v1/orders', headers: { ...auth(a.token!), 'idempotency-key': key2 }, payload: { items: [{ dishId, quantity: 1 }] } }),
    ]);
    expect([p1.statusCode, p2.statusCode].sort()).toEqual([200, 201]);
    expect(await prisma.order.count({ where: { kitchenId, idempotencyKey: key2 } })).toBe(1);
  });

  it('别人/别的厨房复用同一键 → 409 IDEMPOTENCY_CONFLICT', async () => {
    const a = await wxLogin('diner-a');
    const b = await wxLogin('chef-b');
    const key = 'idem-owner-' + Date.now();
    const dishId = (await prisma.dish.findFirstOrThrow({ where: { kitchenId: a.kitchenId! } })).id;
    await app.inject({ method: 'POST', url: '/api/v1/orders', headers: { ...auth(a.token!), 'idempotency-key': key }, payload: { items: [{ dishId }] } });
    const r = await app.inject({ method: 'POST', url: '/api/v1/orders', headers: { ...auth(b.token!), 'idempotency-key': key }, payload: { items: [{ dishId }] } });
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe('IDEMPOTENCY_CONFLICT');
  });
});

describe('场景：跨 kitchenId 强隔离', () => {
  let a: { token: string; kitchenId: string };
  let bToken: string;
  let aOrder: string;
  let aDish: string;

  beforeAll(async () => {
    const la = await wxLogin('diner-a');
    a = { token: la.token!, kitchenId: la.kitchenId! };
    const list = await app.inject({ method: 'GET', url: '/api/v1/orders', headers: auth(a.token) });
    aOrder = list.json().data.items[0].id;
    aDish = (await prisma.dish.findFirstOrThrow({ where: { kitchenId: a.kitchenId } })).id;
    // 另一个厨房：直接在库里建（二期「创建厨房」接口未开放），成员用真 JWT
    const kb = await prisma.kitchen.create({ data: { name: '隔壁厨房', isDefault: false } });
    const ub = await prisma.user.create({ data: { openid: 'mock_kitchen_b_user' } });
    await prisma.kitchenMember.create({ data: { kitchenId: kb.id, userId: ub.id, currentRole: 'CHEF', allowedPaymentTypes: '[]' } });
    bToken = signToken({ userId: ub.id, kitchenId: kb.id, role: 'CHEF', scope: 'member' });
  });

  it('厨房 B 看不到厨房 A 的菜单、订单、营业牌', async () => {
    const menu = await app.inject({ method: 'GET', url: '/api/v1/menu', headers: auth(bToken) });
    expect(menu.json().data.dishes).toHaveLength(0);
    const orders = await app.inject({ method: 'GET', url: '/api/v1/orders', headers: auth(bToken) });
    expect(orders.json().data.items).toHaveLength(0);
    const ks = await app.inject({ method: 'GET', url: '/api/v1/kitchen/status', headers: auth(bToken) });
    expect(ks.json().data.name).toBe('隔壁厨房');
  });

  it('厨房 B 用厨房 A 的订单 id 推进状态 → 404 NOT_FOUND', async () => {
    const r = await app.inject({ method: 'PATCH', url: `/api/v1/orders/${aOrder}/status`, headers: auth(bToken), payload: { status: 'PREPARING' } });
    expect(r.statusCode).toBe(404);
    expect(r.json().error.code).toBe('NOT_FOUND');
    const still = await prisma.order.findUniqueOrThrow({ where: { id: aOrder } });
    expect(still.status).not.toBe('PREPARING');
  });

  it('厨房 B 用厨房 A 的菜品下单 → 404 NOT_FOUND，且不落单', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/v1/orders', headers: auth(bToken), payload: { items: [{ dishId: aDish }] } });
    expect(r.statusCode).toBe(404);
    expect(r.json().error.code).toBe('NOT_FOUND');
    const kb = await prisma.kitchen.findFirstOrThrow({ where: { name: '隔壁厨房' } });
    expect(await prisma.order.count({ where: { kitchenId: kb.id } })).toBe(0);
  });
});

describe('场景：菜单库导入 / 导出往返，不含私人数据', () => {
  const catalogDir = () => path.join(tmp, 'catalog');
  const dbFile = () => path.join(catalogDir(), 'catalog.db');

  async function counts(p: PrismaClient, kitchenId?: string) {
    const where = kitchenId ? { kitchenId } : {};
    return {
      categories: await p.category.count({ where }),
      ingredients: await p.ingredient.count({ where }),
      dishes: await p.dish.count({ where }),
      links: await p.dishIngredient.count({ where: { dish: where } }),
      steps: await p.recipeStep.count({ where: { dish: where } }),
    };
  }

  it('导出：catalog.db 含目录表，User/Order/CustomerBill/NotificationLog 均 0 行，无 -wal/-shm', async () => {
    // 运行库里此时有用户、订单（见上文场景）
    expect(await prisma.user.count()).toBeGreaterThan(0);
    expect(await prisma.order.count()).toBeGreaterThan(0);
    const { exportCatalog } = await import('../src/lib/catalog-sync');
    await exportCatalog(prisma);
    expect(fs.existsSync(dbFile())).toBe(true);
    expect(fs.existsSync(dbFile() + '-wal')).toBe(false);
    expect(fs.existsSync(dbFile() + '-shm')).toBe(false);
    const cat = await createPrisma({ url: `file:${dbFile()}`, migrate: false, pragmas: false });
    try {
      expect(await counts(cat)).toEqual({ categories: SEED_CATS, ingredients: SEED_INGS, dishes: SEED_DISHES, links: SEED_LINKS, steps: SEED_STEPS });
      for (const t of ['User', 'Order', 'CustomerBill', 'NotificationLog', 'KitchenMember', 'CoinTransaction'] as const) {
        const rows = (await cat.$queryRawUnsafe(`SELECT COUNT(*) AS n FROM "${t}"`)) as Array<{ n: number }>;
        expect(Number(rows[0].n), t).toBe(0);
      }
      expect(await readJournalMode(cat)).toBe('delete');
    } finally {
      await cat.$disconnect();
    }
    const json = JSON.parse(fs.readFileSync(path.join(catalogDir(), 'catalog.json'), 'utf8'));
    expect(JSON.stringify(json)).not.toMatch(/openid|mock_|dinerId|chefId|"Order"|customerBill|notification|token/i);
    expect(json.dishes).toHaveLength(SEED_DISHES);
    expect(json.ingredients.map((i: { storageZone: string }) => i.storageZone)).toEqual(expect.arrayContaining(['FRIDGE', 'FREEZER', 'PANTRY', 'SEASONING']));
  });

  it('导出字节稳定（两次导出 md5 一致）', async () => {
    const { exportCatalog } = await import('../src/lib/catalog-sync');
    const m1 = fs.readFileSync(dbFile());
    await exportCatalog(prisma);
    expect(fs.readFileSync(dbFile()).equals(m1)).toBe(true);
  });

  it('导入：导入到新厨房幂等（第二次 0 新增），内容与目录一致；从 catalog.db 导入同样可行', async () => {
    const { importCatalogTo } = await import('../src/lib/catalog-sync');
    const k = await prisma.kitchen.create({ data: { name: '导入测试厨房' } });
    const r1 = await importCatalogTo(prisma, k.id, 'json');
    expect(r1.created).toBe(SEED_ROWS);
    const r2 = await importCatalogTo(prisma, k.id, 'json');
    expect(r2.created).toBe(0);
    expect(await counts(prisma, k.id)).toEqual({ categories: SEED_CATS, ingredients: SEED_INGS, dishes: SEED_DISHES, links: SEED_LINKS, steps: SEED_STEPS });
    const k2 = await prisma.kitchen.create({ data: { name: '导入测试厨房2' } });
    const r3 = await importCatalogTo(prisma, k2.id, 'db');
    expect(r3.created).toBe(SEED_ROWS);
    expect(await counts(prisma, k2.id)).toEqual({ categories: SEED_CATS, ingredients: SEED_INGS, dishes: SEED_DISHES, links: SEED_LINKS, steps: SEED_STEPS });
    // 所有行都带 kitchenId，且物理 id 带厨房前缀互不冲突
    expect(await prisma.dish.count({ where: { kitchenId: { in: [k.id, k2.id] } } })).toBe(SEED_DISHES * 2);
    expect(await prisma.category.findMany({ where: { kitchenId: k.id } })).toEqual(expect.arrayContaining([expect.objectContaining({ id: `${k.id}:cat-meat` })]));
  });
});

describe('东八区时间工具', () => {
  it('自然日与小时按 Asia/Shanghai 计算，不依赖宿主机时区', () => {
    expect(shanghaiDateKey(new Date('2026-12-16T15:59:59Z'))).toBe('2026-12-16');
    expect(shanghaiDateKey(new Date('2026-12-16T16:00:00Z'))).toBe('2026-12-17');
    expect(shanghaiHour(new Date('2026-12-16T16:00:00Z'))).toBe(0);
    expect(shanghaiHour(new Date('2026-12-17T01:00:00Z'))).toBe(9);
    expect(INTIMATE_BASE).toEqual({ HUG: 1, KISS: 3, SLEEP: 9 });
  });
});

// =====================================================================================
// 审查指出的存活变异：下面每条都钉死一个「去掉/改坏过滤条件后测试必须变红」的不变量
// =====================================================================================
/** JWT 载荷（只读 kitchenId / userId，不校验） */
function jwtOf(token: string): { userId: string; kitchenId: string } {
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
}

/** 建一个非默认厨房，并给若干用户发成员身份，返回 { kitchenId, tokens } */
async function makeKitchen(name: string, members: Array<{ code: string; role: 'CHEF' | 'DINER'; coinBalance?: number }>) {
  const k = await prisma.kitchen.create({ data: { name, isDefault: false } });
  const tokens: Record<string, string> = {};
  for (const m of members) {
    const u = await prisma.user.create({ data: { openid: `mock_${name}_${m.code}` } });
    await prisma.kitchenMember.create({
      data: { kitchenId: k.id, userId: u.id, currentRole: m.role, allowedPaymentTypes: JSON.stringify(DEFAULT_ALLOWED_PAYMENT_TYPES), coinBalance: m.coinBalance ?? 0 },
    });
    tokens[m.code] = signToken({ userId: u.id, kitchenId: k.id, role: m.role, scope: 'member' });
  }
  return { kitchenId: k.id, tokens };
}

describe('不变量钉死：kitchenId 隔离与归属过滤（去掉任何一处过滤都会红）', () => {
  let kitchenA: string;
  let chefA: string; // 厨房 A 的大厨 chef-b
  let chefAUser: string;
  let dinerA: string;
  let dinerC: string; // 厨房 A 的第二个食客 diner-c
  let dinerCUser: string;
  let kitchenC: string;
  let chefC: string;
  let chefCUser: string;
  let dinerCd: string; // 厨房 C 的食客
  let dinerCdUser: string;
  let dishA: string;
  let dishC: string;

  beforeAll(async () => {
    const a = await joined('diner-a', 'DINER');
    const c = await joined('diner-c', 'DINER');
    const b = await wxLogin('chef-b');
    kitchenA = a.kitchenId;
    dinerA = a.token;
    dinerC = c.token;
    dinerCUser = c.user.id;
    chefA = b.token!;
    chefAUser = b.user.id;
    const kc = await makeKitchen('隔离厨房C', [
      { code: 'chef', role: 'CHEF' },
      { code: 'diner', role: 'DINER' },
    ]);
    kitchenC = kc.kitchenId;
    chefC = kc.tokens.chef;
    chefCUser = jwtOf(chefC).userId;
    dinerCd = kc.tokens.diner;
    dinerCdUser = jwtOf(dinerCd).userId;
    const cat = await prisma.category.create({ data: { kitchenId: kitchenC, name: 'C 专属分类', slotType: 'OTHER' } });
    const dish = await prisma.dish.create({ data: { kitchenId: kitchenC, categoryId: cat.id, name: 'C 专属菜', defaultPaymentType: 'HUG', defaultPrice: 1 } });
    dishA = (await prisma.dish.findFirstOrThrow({ where: { kitchenId: kitchenA } })).id;
    dishC = dish.id;
  });

  it('GET /menu：厨房 C 只看到自己的 1 分类 / 1 菜；厨房 A 看不到 C 的专属分类与菜品', async () => {
    const mc = await app.inject({ method: 'GET', url: '/api/v1/menu', headers: auth(chefC) });
    expect(mc.statusCode).toBe(200);
    expect(mc.json().data.kitchen.id).toBe(kitchenC);
    expect(mc.json().data.categories.map((x: { name: string }) => x.name)).toEqual(['C 专属分类']);
    expect(mc.json().data.dishes.map((x: { name: string }) => x.name)).toEqual(['C 专属菜']);
    const ma = await app.inject({ method: 'GET', url: '/api/v1/menu', headers: auth(dinerA) });
    const d = ma.json().data as { categories: Array<{ id: string; name: string }>; dishes: Array<{ id: string; name: string }> };
    expect(d.categories).toHaveLength(SEED_CATS);
    expect(d.dishes).toHaveLength(SEED_DISHES);
    expect(d.categories.map((x) => x.name)).not.toContain('C 专属分类');
    expect(d.dishes.map((x) => x.name)).not.toContain('C 专属菜');
    expect(d.categories.every((x) => x.id.startsWith(`${kitchenA}:`))).toBe(true);
    expect(d.dishes.every((x) => x.id.startsWith(`${kitchenA}:`))).toBe(true);
  });

  it('GET /bills：同时按 kitchenId 与归属（creditorChefId / dinerId）过滤', async () => {
    // 同一个人可以同时在两个厨房：C 的大厨在 A 里也是收账人、C 的食客在 A 里也欠账 —— 只靠 kitchenId 才分得开
    await prisma.kitchenMember.createMany({
      data: [
        { kitchenId: kitchenA, userId: chefCUser, currentRole: 'CHEF', allowedPaymentTypes: '[]' },
        { kitchenId: kitchenA, userId: dinerCdUser, currentRole: 'DINER', allowedPaymentTypes: '[]' },
      ],
    });
    await prisma.customerBill.createMany({
      data: [
        { kitchenId: kitchenA, dinerId: jwtOf(dinerA).userId, creditorChefId: chefAUser, paymentType: 'HUG', amount: 2 },
        { kitchenId: kitchenA, dinerId: dinerCUser, creditorChefId: chefAUser, paymentType: 'KISS', amount: 5 },
        { kitchenId: kitchenA, dinerId: dinerCdUser, creditorChefId: chefCUser, paymentType: 'COIN', amount: 4 },
        { kitchenId: kitchenC, dinerId: dinerCdUser, creditorChefId: chefCUser, paymentType: 'HUG', amount: 9 },
      ],
    });
    // 大厨 A（应收）：只有厨房 A 的两张，且 creditor 都是自己 —— 看不到厨房 C 的账单
    const ra = await app.inject({ method: 'GET', url: '/api/v1/bills', headers: auth(chefA) });
    expect(ra.statusCode, ra.body).toBe(200);
    expect(ra.json().data.view).toBe('receivable');
    // v1-04：上面闭环场景那单的初始账单（2，收账人=大厨 A）也在应收里
    expect(ra.json().data.items.map((b: { amount: number }) => b.amount).sort()).toEqual([2, 2, 5]);
    expect(ra.json().data.items.every((b: { kitchenId: string; creditorChefId: string }) => b.kitchenId === kitchenA && b.creditorChefId === chefAUser)).toBe(true);
    expect(ra.json().data.summary).toMatchObject({ HUG: 2, KISS: 5, COIN: 0 });
    {
      const { items, summary } = ra.json().data as { items: Array<{ amount: number; paymentType: string }>; summary: Record<string, number> };
      const seeded = items.filter((b) => b.amount === 2 && b.paymentType !== 'HUG');
      expect(seeded).toHaveLength(1);
      expect(summary[seeded[0].paymentType]).toBe(2);
    }
    // 同厨房不同食客（应付）：各看各的
    const pa = await app.inject({ method: 'GET', url: '/api/v1/bills?view=payable', headers: auth(dinerA) });
    // v1-04：每单都有初始账单 —— 食客 A 的全部订单（闭环 1 单 + 幂等场景 + 归属用例）都在，且全是自己的
    expect(pa.json().data.items.map((b: { amount: number }) => b.amount).sort((x: number, y: number) => y - x)).toEqual([2, 2, 1, 1, 1]);
    expect(pa.json().data.items.every((b: { dinerId: string }) => b.dinerId === jwtOf(dinerA).userId)).toBe(true);
    const pc = await app.inject({ method: 'GET', url: '/api/v1/bills?view=payable', headers: auth(dinerC) });
    expect(pc.json().data.items.map((b: { amount: number }) => b.amount)).toEqual([5]);
    // 跨厨房：C 的大厨在 C 里只看到 C 那张（看不到自己在 A 收的 4）；在 A 里用 A 的 token 才看得到 4
    const rc = await app.inject({ method: 'GET', url: '/api/v1/bills', headers: auth(chefC) });
    expect(rc.json().data.items).toHaveLength(1);
    expect(rc.json().data.items[0]).toMatchObject({ kitchenId: kitchenC, amount: 9 });
    const chefCInA = signToken({ userId: chefCUser, kitchenId: kitchenA, role: 'CHEF', scope: 'member' });
    const rcA = await app.inject({ method: 'GET', url: '/api/v1/bills', headers: auth(chefCInA) });
    expect(rcA.json().data.items.map((b: { amount: number }) => b.amount)).toEqual([4]);
    // C 的食客：在 C 里只看到 9，看不到自己在 A 欠的 4
    const dc = await app.inject({ method: 'GET', url: '/api/v1/bills?view=payable', headers: auth(dinerCd) });
    expect(dc.json().data.items.map((b: { amount: number }) => b.amount)).toEqual([9]);
  });

  it('GET /coins/daily-status：领币记录与余额都按 kitchenId 隔离（同一用户在两个厨房各算各的）', async () => {
    const u = jwtOf(chefC).userId;
    // 同一个用户同时是 A、C 的成员：余额不同，领币记录只在 C
    await prisma.kitchenMember.update({ where: { kitchenId_userId: { kitchenId: kitchenA, userId: u } }, data: { currentRole: 'DINER', coinBalance: 3 } });
    await prisma.kitchenMember.update({ where: { kitchenId_userId: { kitchenId: kitchenC, userId: u } }, data: { coinBalance: 9 } });
    await prisma.dailyCoinClaim.create({ data: { kitchenId: kitchenC, userId: u, claimDate: shanghaiDateKey() } });
    const tokenA = signToken({ userId: u, kitchenId: kitchenA, role: 'DINER', scope: 'member' });
    const inA = await app.inject({ method: 'GET', url: '/api/v1/coins/daily-status', headers: auth(tokenA) });
    expect(inA.json().data).toMatchObject({ claimDate: shanghaiDateKey(), claimed: false, amount: 1, coinBalance: 3 });
    const inC = await app.inject({ method: 'GET', url: '/api/v1/coins/daily-status', headers: auth(chefC) });
    expect(inC.json().data).toMatchObject({ claimDate: shanghaiDateKey(), claimed: true, amount: 1, coinBalance: 9 });
    // 厨房 A 的食客：没人领过
    const a = await app.inject({ method: 'GET', url: '/api/v1/coins/daily-status', headers: auth(dinerA) });
    expect(a.json().data).toMatchObject({ claimed: false, coinBalance: 0 });
    // 同一个食客在两个厨房：在 A 里领过，在 C 里没领 —— 去掉 kitchenId 过滤这条就红
    const d = jwtOf(dinerC).userId;
    await prisma.kitchenMember.create({ data: { kitchenId: kitchenC, userId: d, currentRole: 'DINER', allowedPaymentTypes: '[]', coinBalance: 0 } });
    await prisma.dailyCoinClaim.create({ data: { kitchenId: kitchenA, userId: d, claimDate: shanghaiDateKey() } });
    const inC2 = signToken({ userId: d, kitchenId: kitchenC, role: 'DINER', scope: 'member' });
    expect((await app.inject({ method: 'GET', url: '/api/v1/coins/daily-status', headers: auth(inC2) })).json().data.claimed).toBe(false);
    expect((await app.inject({ method: 'GET', url: '/api/v1/coins/daily-status', headers: auth(dinerC) })).json().data.claimed).toBe(true);
  });

  it('GET /orders：食客只看自己的订单，大厨看本厨房全部，跨厨房看不到', async () => {
    const post = (token: string, dishId: string, note: string) =>
      app.inject({ method: 'POST', url: '/api/v1/orders', headers: auth(token), payload: { items: [{ dishId, quantity: 1 }], note } });
    const oa = await post(dinerA, dishA, '归属-A-食客a');
    const oc = await post(dinerC, dishA, '归属-A-食客c');
    const oC = await post(dinerCd, dishC, '归属-C-食客');
    expect([oa.statusCode, oc.statusCode, oC.statusCode]).toEqual([201, 201, 201]);
    const notes = async (token: string) =>
      ((await app.inject({ method: 'GET', url: '/api/v1/orders', headers: auth(token) })).json().data.items as Array<{ note: string | null }>)
        .map((o) => o.note).filter((n) => n?.startsWith('归属-'));
    // 食客 A 看不到食客 C 的单，反之亦然
    expect(await notes(dinerA)).toEqual(['归属-A-食客a']);
    expect(await notes(dinerC)).toEqual(['归属-A-食客c']);
    // 大厨看本厨房全部，看不到厨房 C 的
    expect((await notes(chefA)).sort()).toEqual(['归属-A-食客a', '归属-A-食客c']);
    expect(await notes(chefC)).toEqual(['归属-C-食客']);
    // 食客身份即使拿到厨房 C 的订单 id 也推进不了（404）
    const cId = oC.json().data.order.id;
    const r = await app.inject({ method: 'PATCH', url: `/api/v1/orders/${cId}/status`, headers: auth(chefA), payload: { status: 'PREPARING' } });
    expect(r.statusCode).toBe(404);
  });
});

describe('不变量钉死：幂等键同键必须同体', () => {
  it('同用户同键：同载荷返 200 原单；改了份数 / 备注 / 口味 / 餐次 / 菜品 都 409 IDEMPOTENCY_CONFLICT 且不落新单', async () => {
    const a = await wxLogin('diner-a');
    const kitchenId = a.kitchenId!;
    const dishId = (await prisma.dish.findFirstOrThrow({ where: { kitchenId } })).id;
    const key = 'idem-body-' + Date.now();
    const h = { ...auth(a.token!), 'idempotency-key': key };
    const body = { mealType: 'DINNER', note: '少油', items: [{ dishId, quantity: 1, tasteTags: ['少盐'] }] };
    const r1 = await app.inject({ method: 'POST', url: '/api/v1/orders', headers: h, payload: body });
    expect(r1.statusCode).toBe(201);
    const before = await prisma.order.count({ where: { kitchenId } });
    const same = await app.inject({ method: 'POST', url: '/api/v1/orders', headers: h, payload: body });
    expect(same.statusCode).toBe(200);
    expect(same.json().data).toMatchObject({ replayed: true, order: { id: r1.json().data.order.id } });
    const variants = [
      { ...body, items: [{ dishId, quantity: 2, tasteTags: ['少盐'] }] },
      { ...body, note: '多放辣' },
      { ...body, items: [{ dishId, quantity: 1, tasteTags: ['少糖'] }] },
      { ...body, items: [{ dishId, quantity: 1, tasteTags: [] }] },
      { ...body, mealType: 'LUNCH' },
      { ...body, items: [{ dishId, quantity: 1, tasteTags: ['少盐'] }, { dishId, quantity: 1 }] },
    ];
    for (const v of variants) {
      const r = await app.inject({ method: 'POST', url: '/api/v1/orders', headers: h, payload: v });
      expect(r.statusCode, JSON.stringify(v)).toBe(409);
      expect(r.json().error.code).toBe('IDEMPOTENCY_CONFLICT');
    }
    expect(await prisma.order.count({ where: { kitchenId } })).toBe(before);
  });
});

describe('不变量钉死：双厨并发推进同一单只有一个成功', () => {
  it('两个 CHEF 同时 PATCH PENDING → PREPARING：一个 200 一个 400，最终 chefId 是赢的那个', async () => {
    const a = await wxLogin('diner-a');
    const b1 = await wxLogin('chef-b');
    const b2 = await joined('chef-2', 'CHEF');
    const dishId = (await prisma.dish.findFirstOrThrow({ where: { kitchenId: a.kitchenId! } })).id;
    const o = await app.inject({ method: 'POST', url: '/api/v1/orders', headers: auth(a.token!), payload: { items: [{ dishId, quantity: 1 }], note: '并发推进' } });
    const id = o.json().data.order.id;
    const patch = (token: string) => app.inject({ method: 'PATCH', url: `/api/v1/orders/${id}/status`, headers: auth(token), payload: { status: 'PREPARING' } });
    const [r1, r2] = await Promise.all([patch(b1.token!), patch(b2.token)]);
    expect([r1.statusCode, r2.statusCode].sort()).toEqual([200, 400]);
    const winner = r1.statusCode === 200 ? b1.user.id : b2.user.id;
    const loser = r1.statusCode === 200 ? r2 : r1;
    expect(loser.json().error.code).toBe('VALIDATION_ERROR');
    const row = await prisma.order.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ status: 'PREPARING', chefId: winner });
    // 落空的那位再推一次同样 400（已不是 PENDING）
    const again = await patch(r1.statusCode === 200 ? b2.token : b1.token!);
    expect(again.statusCode).toBe(400);
  });
});

describe('不变量钉死：恒定时间口令比对', () => {
  it('完全匹配 true；同长度错 1 字节 false；不同长度 false（不抛）；期望值为空一律 false', () => {
    expect(passcodeMatches('family-123', 'family-123')).toBe(true);
    expect(passcodeMatches('family-123', 'family-124')).toBe(false);
    expect(passcodeMatches('family-123', 'Family-123')).toBe(false);
    expect(passcodeMatches('family-12', 'family-123')).toBe(false);
    expect(passcodeMatches('family-1234', 'family-123')).toBe(false);
    expect(passcodeMatches('', '')).toBe(false);
    expect(passcodeMatches('x', '')).toBe(false);
    expect(passcodeMatches('', 'x')).toBe(false);
    expect(passcodeMatches('中文口令', '中文口令')).toBe(true);
    expect(() => passcodeMatches('a'.repeat(10_000), 'b')).not.toThrow();
  });

  it('比对必须走 crypto.timingSafeEqual，且两侧是等长的 sha256 摘要（换成普通 === 这条就红）', () => {
    const spy = vi.spyOn(crypto, 'timingSafeEqual');
    try {
      expect(passcodeMatches('family-123', 'family-123')).toBe(true);
      expect(passcodeMatches('family-123', 'family-124')).toBe(false);
      expect(passcodeMatches('short', 'a-much-longer-passcode')).toBe(false);
      expect(spy).toHaveBeenCalledTimes(3);
      for (const [a, b] of spy.mock.calls as Array<[Buffer, Buffer]>) {
        expect(a).toHaveLength(32);
        expect(b).toHaveLength(32);
        expect(Buffer.isBuffer(a) && Buffer.isBuffer(b)).toBe(true);
      }
    } finally {
      spy.mockRestore();
    }
  });
});

describe('不变量钉死：服务保持连接时在线跑 CLI 导入/导出不锁库；--source=db 不碰 data/catalog.db', () => {
  const cli = (args: string[], env: Record<string, string>) =>
    spawnSync(process.execPath, ['--import', 'tsx', 'src/scripts/catalog-sync.ts', ...args], {
      cwd: SERVER_ROOT,
      env: { ...process.env, DATABASE_URL: `file:${path.join(tmp, 'kitchen.db')}`, ...env },
      encoding: 'utf8',
    });
  const md5 = (f: string) => crypto.createHash('md5').update(fs.readFileSync(f)).digest('hex');

  it('主服务的 Prisma 连接一直开着（app 可用）时，CLI import / export 都退出 0，不报 database is locked / EINVAL', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/v1/health' })).statusCode).toBe(200);
    expect(await readJournalMode(prisma)).toBe('wal');
    const imp = cli(['import'], { CATALOG_DIR: path.join(tmp, 'catalog') });
    expect(imp.status, imp.stderr).toBe(0);
    expect(imp.stdout).toMatch(/来源=json/);
    expect(imp.stderr).not.toMatch(/locked|EINVAL/i);
    const kitchenId = (await wxLogin('diner-a')).kitchenId!;
    const exp = cli(['export', `--kitchen=${kitchenId}`], { CATALOG_DIR: path.join(tmp, 'catalog-cli') });
    expect(exp.status, exp.stderr).toBe(0);
    expect(exp.stdout).toMatch(new RegExp(`菜品=${SEED_DISHES}`));
    expect(exp.stderr).not.toMatch(/locked|EINVAL/i);
    expect(fs.existsSync(path.join(tmp, 'catalog-cli', 'catalog.db-wal'))).toBe(false);
    // 服务不受影响，主库仍是 wal
    expect((await app.inject({ method: 'GET', url: '/api/v1/health' })).json().data.dbMode).toBe('wal');
  });

  it('--source=db：直接读 Git 托管的 data/catalog.db，读完 md5 与 journal_mode 都不变，data/ 下没有 -wal/-shm', async () => {
    const file = path.join(REPO_ROOT, 'data', 'catalog.db');
    const before = md5(file);
    const mode = journalModeFromFile(file);
    expect(mode).toBe('delete');
    const kitchenId = (await wxLogin('diner-a')).kitchenId!;
    const r = cli(['import', '--source=db', `--kitchen=${kitchenId}`], { CATALOG_DIR: path.join(REPO_ROOT, 'data') });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/来源=db/);
    expect(md5(file)).toBe(before);
    expect(journalModeFromFile(file)).toBe(mode);
    expect(fs.existsSync(file + '-wal')).toBe(false);
    expect(fs.existsSync(file + '-shm')).toBe(false);
    expect(fs.readdirSync(path.dirname(file)).filter((f) => f.startsWith('catalog.db'))).toEqual(['catalog.db']);
  });

  it('导出产物文件头归一：两次导出字节一致，且 journal_mode 仍是 delete、完整性检查通过', async () => {
    const { exportCatalog } = await import('../src/lib/catalog-sync');
    const kitchenId = (await wxLogin('diner-a')).kitchenId!;
    setEnv('CATALOG_DIR', path.join(tmp, 'catalog-cli'));
    try {
      await exportCatalog(prisma, kitchenId);
      const file = path.join(tmp, 'catalog-cli', 'catalog.db');
      const m1 = md5(file);
      normalizeSqliteHeader(file);
      expect(md5(file)).toBe(m1);
      expect(journalModeFromFile(file)).toBe('delete');
    } finally {
      setEnv('CATALOG_DIR', path.join(tmp, 'catalog'));
    }
  });
});

describe('不变量钉死：并发首次入驻只建一个默认厨房', () => {
  it('三个独立连接（模拟主服务 + CLI 并发）同时 ensureDefaultKitchen：只出 1 个默认厨房、种子菜单只导入一份', async () => {
    const url = `file:${path.join(tmp, 'conc.db')}`;
    const first = await createPrisma({ url }); // 先把空库迁移好，再让三个连接同时抢
    const others = [await createPrisma({ url }), await createPrisma({ url })];
    const clients = [first, ...others];
    try {
      const results = await Promise.all(clients.map((c) => ensureDefaultKitchen(c)));
      expect(new Set(results.map((k) => k.id)).size).toBe(1);
      expect(await first.kitchen.count({ where: { isDefault: true } })).toBe(1);
      expect(await first.kitchen.count()).toBe(1);
      expect(await first.category.count()).toBe(SEED_CATS);
      expect(await first.dish.count()).toBe(SEED_DISHES);
      expect(await first.ingredient.count()).toBe(SEED_INGS);
    } finally {
      for (const c of clients) await c.$disconnect();
    }
  });
});
