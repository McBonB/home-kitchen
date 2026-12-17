import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { PrismaClient } from '@prisma/client';
import { createPrisma, readJournalMode } from '../src/lib/prisma';
import { buildApp } from '../src/app';
import { signToken } from '../src/lib/jwt';
import { shanghaiDateKey, shanghaiHour } from '../src/lib/time';
import { INTIMATE_BASE } from '../../shared/constants';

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

  it('对口令 200 签发 JWT，种子菜单可见（6 分类 / 6 菜 / 12 原材料）', async () => {
    const a = await joined('diner-a', 'DINER');
    expect(a.token.split('.')).toHaveLength(3);
    expect(a.currentRole).toBe('DINER');
    const menu = await app.inject({ method: 'GET', url: '/api/v1/menu', headers: auth(a.token) });
    expect(menu.statusCode).toBe(200);
    const d = menu.json().data;
    expect(d.categories).toHaveLength(6);
    expect(d.dishes).toHaveLength(6);
    expect(d.dishes[0]).toMatchObject({ ingredientCount: expect.any(Number), stepCount: expect.any(Number) });
    const ingredients = await prisma.ingredient.count({ where: { kitchenId: a.kitchenId } });
    expect(ingredients).toBe(12);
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
    dishId = (await prisma.dish.findFirstOrThrow({ where: { kitchenId } })).id;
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
    expect(bills.json().data).toMatchObject({ view: 'payable', summary: { COIN: 0, HUG: 0, KISS: 0, SLEEP: 0 }, items: [] });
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
      expect(await counts(cat)).toEqual({ categories: 6, ingredients: 12, dishes: 6, links: 23, steps: 14 });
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
    expect(json.dishes).toHaveLength(6);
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
    expect(r1.created).toBe(24);
    const r2 = await importCatalogTo(prisma, k.id, 'json');
    expect(r2.created).toBe(0);
    expect(await counts(prisma, k.id)).toEqual({ categories: 6, ingredients: 12, dishes: 6, links: 23, steps: 14 });
    const k2 = await prisma.kitchen.create({ data: { name: '导入测试厨房2' } });
    const r3 = await importCatalogTo(prisma, k2.id, 'db');
    expect(r3.created).toBe(24);
    expect(await counts(prisma, k2.id)).toEqual({ categories: 6, ingredients: 12, dishes: 6, links: 23, steps: 14 });
    // 所有行都带 kitchenId，且物理 id 带厨房前缀互不冲突
    expect(await prisma.dish.count({ where: { kitchenId: { in: [k.id, k2.id] } } })).toBe(12);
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
