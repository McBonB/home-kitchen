/**
 * v1-02：72 内置图标字典、媒体上传（Sharp → WebP）、菜单/菜谱/原材料字典 CRUD、权限与多租户隔离。
 * 上传目录用临时 UPLOAD_DIR，绝不碰工作树 uploads/。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import type { FastifyInstance } from 'fastify';
import { PrismaClient } from '@prisma/client';
import { createPrisma, REPO_ROOT } from '../src/lib/prisma';
import { buildApp } from '../src/app';
import { signToken } from '../src/lib/jwt';
import { ERROR_CODES } from '../../shared/constants';
import {
  INGREDIENT_ICONS, INGREDIENT_ICON_COUNT, getDefaultDishCover, getDefaultIngredientCover, matchIngredientIcon, normalizeIngredientName,
} from '../../shared/ingredient-icons';
import { saveUpload, sniffImageFormat, UPLOAD_MAX_BYTES } from '../src/modules/media/service';
import { buildIngredientSavePayload } from '../../miniprogram/pages/chef/ingredient-manage/payload';

const PASSCODE = 'verify-local-passcode';
let tmp: string;
let uploadDir: string;
let prisma: PrismaClient;
let app: FastifyInstance;
const env: Record<string, string | undefined> = {};
function setEnv(k: string, v: string | undefined) {
  env[k] = process.env[k];
  if (v === undefined) delete process.env[k];
  else process.env[k] = v;
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const uploadHasRepoDir = fs.existsSync(path.join(REPO_ROOT, 'uploads'));

function listUploadFiles(): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    if (!fs.existsSync(d)) return;
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) walk(p);
      else out.push(path.relative(uploadDir, p));
    }
  };
  walk(uploadDir);
  return out.sort();
}

/** 手工拼 multipart/form-data（app.inject 不支持 FormData） */
function multipart(file: { name: string; data: Buffer; type: string }, field = 'file') {
  const boundary = `----hkboundary${Math.random().toString(36).slice(2)}`;
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`);
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return { payload: Buffer.concat([head, file.data, tail]), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

async function upload(token: string | null, file: { name: string; data: Buffer; type: string }) {
  const { payload, headers } = multipart(file);
  return app.inject({ method: 'POST', url: '/api/v1/media/upload', headers: token ? { ...headers, ...auth(token) } : headers, payload });
}

async function png(width: number, height: number, color: { r: number; g: number; b: number }) {
  return sharp({ create: { width, height, channels: 3, background: color } }).png().toBuffer();
}

async function member(kitchenId: string, tag: string, role: 'CHEF' | 'DINER') {
  const u = await prisma.user.create({ data: { openid: `mock_cm_${tag}` } });
  await prisma.kitchenMember.create({ data: { kitchenId, userId: u.id, currentRole: role, allowedPaymentTypes: '[]' } });
  return { token: signToken({ userId: u.id, kitchenId, role, scope: 'member' }), userId: u.id };
}

async function joined(code: string, role: 'CHEF' | 'DINER') {
  const pre = await app.inject({ method: 'POST', url: '/api/v1/auth/wx-login', payload: { code } });
  const r = await app.inject({ method: 'POST', url: '/api/v1/auth/join', headers: auth(pre.json().data.preToken ?? pre.json().data.token), payload: { passcode: PASSCODE, role } });
  expect(r.statusCode, r.body).toBe(200);
  return r.json().data as { token: string; kitchenId: string };
}

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-cm-'));
  uploadDir = path.join(tmp, 'uploads');
  setEnv('DATABASE_URL', `file:${path.join(tmp, 'kitchen.db')}`);
  setEnv('JWT_SECRET', 'verify-local-secret-0123456789abcdef');
  setEnv('FAMILY_JOIN_PASSCODE', PASSCODE);
  setEnv('DEV_MOCK_WX_LOGIN', 'true');
  setEnv('DEV_ALLOW_SELF_VERIFY', 'false');
  setEnv('CATALOG_DIR', path.join(tmp, 'catalog'));
  setEnv('UPLOAD_DIR', uploadDir);
  fs.mkdirSync(uploadDir, { recursive: true }); // 目录先在，buildApp 才会挂 /uploads/ 静态托管（与主服务一致）
  fs.mkdirSync(path.join(tmp, 'catalog'), { recursive: true });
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

describe('72 个内置食材图标字典', () => {
  it('正好 72 个、iconKey 唯一、字段齐全、assetPath 指向包内', () => {
    expect(INGREDIENT_ICONS).toHaveLength(72);
    expect(INGREDIENT_ICON_COUNT).toBe(72);
    const keys = INGREDIENT_ICONS.map((i) => i.iconKey);
    expect(new Set(keys).size).toBe(72);
    for (const i of INGREDIENT_ICONS) {
      expect(i.iconKey).toMatch(/^[a-z0-9-]+$/);
      expect(i.name.length).toBeGreaterThan(0);
      expect(['VEGETABLE', 'PROTEIN', 'STAPLE', 'DAIRY', 'SEASONING']).toContain(i.category);
      expect(i.keywords.length, i.iconKey).toBeGreaterThan(0);
      expect(i.assetPath).toBe(`/assets/ingredients/${i.iconKey}.svg`);
    }
    // 五大类都有，覆盖常见家庭食材
    const cats = new Set(INGREDIENT_ICONS.map((i) => i.category));
    expect(cats).toEqual(new Set(['VEGETABLE', 'PROTEIN', 'STAPLE', 'DAIRY', 'SEASONING']));
    for (const k of ['tomato', 'pork', 'rice', 'egg', 'soy-sauce', 'milk', 'shrimp', 'tofu']) expect(keys, k).toContain(k);
  });

  it('72 个 SVG 资产真实存在、有效，目录内零缺失零冗余；镜像与源字节一致', () => {
    const dir = path.resolve(__dirname, '../../miniprogram/assets/ingredients');
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.svg')).sort();
    expect(files).toEqual(INGREDIENT_ICONS.map((i) => `${i.iconKey}.svg`).sort());
    for (const f of files) {
      const s = fs.readFileSync(path.join(dir, f), 'utf8');
      expect(s.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'), f).toBe(true);
      expect(s.trimEnd().endsWith('</svg>'), f).toBe(true);
      expect(Buffer.byteLength(s), f).toBeLessThan(1500);
    }
    for (const st of ['meat', 'veggie', 'soup', 'staple', 'drink', 'other']) {
      expect(fs.existsSync(path.resolve(__dirname, `../../miniprogram/assets/dishes/default-${st}.svg`)), st).toBe(true);
    }
    for (const z of ['fridge', 'freezer', 'pantry', 'seasoning']) {
      expect(fs.existsSync(path.resolve(__dirname, `../../miniprogram/assets/storage-zones/default-${z}.svg`)), z).toBe(true);
    }
    for (const f of ['constants.ts', 'ingredient-icons.ts']) {
      expect(fs.readFileSync(path.resolve(__dirname, `../../miniprogram/shared/${f}`)).equals(fs.readFileSync(path.resolve(__dirname, `../../shared/${f}`))), f).toBe(true);
    }
  });

  it('matchIngredientIcon：精确名与关键词命中，长关键词优先，未知返回 null', () => {
    expect(matchIngredientIcon('西红柿')?.iconKey).toBe('tomato');
    expect(matchIngredientIcon('番茄')?.iconKey).toBe('tomato');
    expect(matchIngredientIcon('五花肉')?.iconKey).toBe('pork');
    expect(matchIngredientIcon(' 鸡翅 ')?.iconKey).toBe('chicken');
    expect(matchIngredientIcon('生抽')?.iconKey).toBe('soy-sauce');
    expect(matchIngredientIcon('可乐')?.iconKey).toBe('cola');
    // 「生抽」同时含「酱」类短词？不：精确/最长关键词优先，酱油 2 字 > 任何 1 字词
    expect(matchIngredientIcon('蒸鱼豉油')?.iconKey).toBe('soy-sauce');
    expect(matchIngredientIcon('老干妈')?.iconKey).toBe('chili-sauce');
    expect(matchIngredientIcon('新鲜 土鸡蛋（盒装）')?.iconKey).toBe('egg');
    expect(normalizeIngredientName(' 有机 西红柿 ')).toBe('西红柿');
    expect(matchIngredientIcon('')).toBeNull();
    expect(matchIngredientIcon('量子纠缠液')).toBeNull();
    // 归一化剥掉结尾数字后只剩单个拉丁字母的关键词（牛奶的「A2」→「a」）不做包含匹配
    expect(normalizeIngredientName('A2')).toBe('a');
    expect(matchIngredientIcon('维生素A')).toBeNull();
    expect(matchIngredientIcon('bacon')?.iconKey).not.toBe('milk');
    expect(matchIngredientIcon('A2牛奶')?.iconKey).toBe('milk');
    expect(matchIngredientIcon('A2')?.iconKey).toBe('milk');
    // 单个汉字关键词兜底不受影响
    expect(matchIngredientIcon('鲷鱼')?.iconKey).toBe('fish');
    expect(matchIngredientIcon('基围虾')?.iconKey).toBe('shrimp');
  });

  it('72 个图标的 preset.name 100% 精准匹配到自身；「面包/面条/粉丝/淀粉/泡打粉」不再错配', () => {
    for (const p of INGREDIENT_ICONS) expect(matchIngredientIcon(p.name)?.iconKey, p.name).toBe(p.iconKey);
    expect(matchIngredientIcon('面包')?.iconKey).toBe('bread');
    expect(matchIngredientIcon('面条')?.iconKey).toBe('noodles');
    expect(matchIngredientIcon('西红柿')?.iconKey).toBe('tomato');
    expect(matchIngredientIcon('粉丝')?.iconKey).toBe('vermicelli');
    expect(matchIngredientIcon('粉条')?.iconKey).toBe('vermicelli');
    // 「粉」「面」这类泛字绝不做包含匹配：淀粉 / 泡打粉 / 面包糠 不会落到 粉丝 / 面条
    for (const n of ['淀粉', '泡打粉', '小麦淀粉', '玉米淀粉', '木薯淀粉', '吉士粉', '面包糠', '面筋']) {
      expect(matchIngredientIcon(n)?.iconKey, n).not.toBe('vermicelli');
      expect(matchIngredientIcon(n)?.iconKey, n).not.toBe('noodles');
    }
    expect(matchIngredientIcon('淀粉')).toBeNull();
    expect(matchIngredientIcon('泡打粉')).toBeNull();
    // 归一化不再剥掉构成实词的后缀
    expect(normalizeIngredientName('面包')).toBe('面包');
    expect(normalizeIngredientName('面条')).toBe('面条');
    expect(normalizeIngredientName('鸡蛋 3个')).toBe('鸡蛋');
  });

  it('默认占位图：按 slotType / storageZone 映射，未知值落到 other / pantry', () => {
    expect(getDefaultDishCover('MEAT')).toBe('/assets/dishes/default-meat.svg');
    expect(getDefaultDishCover('SOUP')).toBe('/assets/dishes/default-soup.svg');
    expect(getDefaultDishCover('DRINK')).toBe('/assets/dishes/default-drink.svg');
    expect(getDefaultDishCover(null)).toBe('/assets/dishes/default-other.svg');
    expect(getDefaultDishCover('WHAT')).toBe('/assets/dishes/default-other.svg');
    expect(getDefaultIngredientCover('FRIDGE')).toBe('/assets/storage-zones/default-fridge.svg');
    expect(getDefaultIngredientCover('SEASONING')).toBe('/assets/storage-zones/default-seasoning.svg');
    expect(getDefaultIngredientCover(undefined)).toBe('/assets/storage-zones/default-pantry.svg');
  });
});

describe('POST /media/upload（Sharp 自动旋正、最大宽 1200、转 WebP）', () => {
  let chef: string;
  let diner: string;
  beforeAll(async () => {
    const a = await joined('cm-chef', 'CHEF');
    chef = a.token;
    diner = (await joined('cm-diner', 'DINER')).token;
  });

  it('无 token 401，且不落任何文件', async () => {
    const r = await upload(null, { name: 'a.png', data: await png(10, 10, { r: 1, g: 2, b: 3 }), type: 'image/png' });
    expect(r.statusCode).toBe(401);
    expect(r.json().error.code).toBe('UNAUTHORIZED');
    expect(listUploadFiles()).toEqual([]);
  });

  it('1800x1200 PNG 上传 → .webp，实测宽 1200，GET /uploads/... 读得回', async () => {
    const before = listUploadFiles().length;
    const r = await upload(chef, { name: 'big.png', data: await png(1800, 1200, { r: 230, g: 120, b: 40 }), type: 'image/png' });
    expect(r.statusCode, r.body).toBe(200);
    const d = r.json().data;
    expect(d.url).toMatch(/^\/uploads\/\d{4}-\d{2}\/[0-9a-f-]{36}\.webp$/);
    expect(d.width).toBe(1200);
    expect(d.height).toBe(800);
    expect(d.size).toBeGreaterThan(100);
    const file = path.join(uploadDir, d.url.replace('/uploads/', ''));
    expect(fs.existsSync(file)).toBe(true);
    expect(sniffImageFormat(fs.readFileSync(file))).toBe('webp');
    const meta = await sharp(file).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.width).toBeLessThanOrEqual(1200);
    expect(listUploadFiles()).toHaveLength(before + 1);

    const got = await app.inject({ method: 'GET', url: d.url });
    expect(got.statusCode).toBe(200);
    expect(got.headers['content-type']).toContain('image/webp');
    expect(got.rawPayload.length).toBe(fs.statSync(file).size);
  });

  it('小图不放大；EXIF 方向自动旋正', async () => {
    const small = await upload(chef, { name: 's.jpg', data: await sharp({ create: { width: 300, height: 200, channels: 3, background: 'red' } }).jpeg().toBuffer(), type: 'image/jpeg' });
    expect(small.json().data.width).toBe(300);
    // 400x200 原图打上 EXIF Orientation=6（需要顺时针转 90°），旋正后应为 200x400
    const withExif = await sharp({ create: { width: 400, height: 200, channels: 3, background: 'blue' } }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    const r = await upload(chef, { name: 'rot.jpg', data: withExif, type: 'image/jpeg' });
    expect(r.statusCode, r.body).toBe(200);
    expect([r.json().data.width, r.json().data.height]).toEqual([200, 400]);
  });

  it('伪造图片 / 非法格式 / 超限 → 400，临时 UPLOAD_DIR 零残留', async () => {
    const before = listUploadFiles().length;
    const fake = await upload(chef, { name: 'fake.png', data: Buffer.from('<?php echo "hi"; system($_GET[0]);'), type: 'image/png' });
    expect(fake.statusCode).toBe(400);
    expect(fake.json().error.code).toBe('VALIDATION_ERROR');
    const txt = await upload(chef, { name: 'notes.txt', data: Buffer.from('hello world, definitely not an image'), type: 'text/plain' });
    expect(txt.statusCode).toBe(400);
    const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(40, 0)]);
    const badGif = await upload(chef, { name: 'a.gif', data: gif, type: 'image/gif' });
    expect(badGif.statusCode).toBe(400);
    const truncated = await upload(chef, { name: 'cut.png', data: (await png(64, 64, { r: 9, g: 9, b: 9 })).subarray(0, 40), type: 'image/png' });
    expect(truncated.statusCode).toBe(400);
    // 真 PNG 魔数但后面是垃圾：sharp 以 failOn:'error' 解码必须失败
    const lie = Buffer.concat([(await png(8, 8, { r: 9, g: 9, b: 9 })).subarray(0, 16), Buffer.alloc(64, 0x41)]);
    const bad = await upload(chef, { name: 'lie.png', data: lie, type: 'image/png' });
    expect(bad.statusCode).toBe(400);
    // 超 10MB
    const big = Buffer.alloc(10 * 1024 * 1024 + 1, 0);
    const tooBig = await upload(chef, { name: 'huge.png', data: big, type: 'image/png' });
    expect(tooBig.statusCode).toBe(400);
    expect(tooBig.json().error.code).toBe('VALIDATION_ERROR');
    // 不是 multipart / 没带 file 字段
    const noFile = await app.inject({ method: 'POST', url: '/api/v1/media/upload', headers: { ...auth(chef), 'content-type': 'multipart/form-data; boundary=x' }, payload: Buffer.from('--x--\r\n') });
    expect(noFile.statusCode).toBe(400);
    // 请求体根本不是 multipart（如 JSON）→ @fastify/multipart 抛 FST_INVALID_MULTIPART_CONTENT_TYPE_ERROR 406
    const notMultipart = await app.inject({ method: 'POST', url: '/api/v1/media/upload', headers: { ...auth(chef), 'content-type': 'application/json' }, payload: JSON.stringify({ file: 'x' }) });
    expect(notMultipart.statusCode).toBe(406);
    expect(listUploadFiles()).toHaveLength(before);
  });

  it('超 10MB：HTTP 与直调 saveUpload 都回 400 且文案明确「不能超过 10MB」；SVG 被魔数白名单拒收；零残余', async () => {
    const before = listUploadFiles().length;
    // 真实 PNG 头 + 超限填充：确保走的是「体积超限」而不是「不是图片」
    const head = await png(64, 64, { r: 9, g: 9, b: 9 });
    const big = Buffer.concat([head, Buffer.alloc(UPLOAD_MAX_BYTES + 1 - head.length, 0)]);
    expect(big.length).toBeGreaterThan(UPLOAD_MAX_BYTES);
    const tooBig = await upload(chef, { name: 'huge.png', data: big, type: 'image/png' });
    expect(tooBig.statusCode, tooBig.body).toBe(400);
    expect(tooBig.json().error.code).toBe('VALIDATION_ERROR');
    expect(tooBig.json().error.message).toContain('10MB');
    expect(tooBig.json().error.message).toContain('不能超过');

    await expect(saveUpload(big)).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR', message: expect.stringContaining('10MB') });
    // 正好卡在边界（= UPLOAD_MAX_BYTES）的体积检查不拦（是否真实图片由 sharp 决定）
    await expect(saveUpload(Buffer.alloc(UPLOAD_MAX_BYTES, 0))).rejects.toMatchObject({ code: 'VALIDATION_ERROR', message: expect.not.stringContaining('10MB') });

    // SVG 不是图片格式白名单成员：HTTP 与直调都拒
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const viaHttp = await upload(chef, { name: 'x.svg', data: svg, type: 'image/svg+xml' });
    expect(viaHttp.statusCode).toBe(400);
    expect(viaHttp.json().error.code).toBe('VALIDATION_ERROR');
    expect(viaHttp.json().error.message).toContain('只支持');
    await expect(saveUpload(svg)).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    // 伪装成 png 的 svg 同样拒
    const lie = await upload(chef, { name: 'x.png', data: svg, type: 'image/png' });
    expect(lie.statusCode).toBe(400);

    expect(listUploadFiles()).toHaveLength(before);
  });

  it('/uploads/ 不开放目录遍历，未登录也能读公开静态图（登录后才能上传）', async () => {
    // 目录本身不列文件（@fastify/static list:false：目录 URL 回 403/404，绝不回文件清单）
    for (const u of ['/uploads/', `/uploads/${fs.readdirSync(uploadDir)[0]}/`]) {
      const r = await app.inject({ method: 'GET', url: u });
      expect([403, 404], u).toContain(r.statusCode);
      expect(r.body).not.toMatch(/\.webp/);
    }
    // 食客（已登录）也能上传（打卡图等），权限只要求登录
    const r = await upload(diner, { name: 'd.png', data: await png(20, 20, { r: 1, g: 2, b: 3 }), type: 'image/png' });
    expect(r.statusCode).toBe(200);
  });

  it('测试没碰工作树 uploads/', () => {
    if (!uploadHasRepoDir) expect(fs.existsSync(path.join(REPO_ROOT, 'uploads'))).toBe(false);
  });
});

describe('分类 / 菜品 / 菜谱 / 原材料 CRUD 闭环', () => {
  let chef: string;
  let diner: string;
  let kitchenId: string;
  let tomatoId: string;
  let eggId: string;
  let catId: string;
  let dishId: string;

  beforeAll(async () => {
    const a = await joined('cm-crud-chef', 'CHEF');
    chef = a.token;
    kitchenId = a.kitchenId;
    diner = (await joined('cm-crud-diner', 'DINER')).token;
    // 本组用新建的原材料，dishCount 断言不被种子菜单影响
    tomatoId = (await app.inject({ method: 'POST', url: '/api/v1/ingredients', headers: auth(chef), payload: { name: '西红柿', unit: '个' } })).json().data.id;
    eggId = (await app.inject({ method: 'POST', url: '/api/v1/ingredients', headers: auth(chef), payload: { name: '土鸡蛋', unit: '枚' } })).json().data.id;
  });

  it('原材料：未传 iconKey 自动匹配推荐图标；重名 409 DUPLICATE_NAME；非法 iconKey 400', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/v1/ingredients', headers: auth(chef), payload: { name: '圣女果', unit: '盒' } });
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json().data).toMatchObject({ name: '圣女果', unit: '盒', iconKey: 'tomato', imageUrl: null, storageZone: 'FRIDGE', trackingMode: 'BATCH', defaultShelfLifeDays: 7, expiryWarnDays: 2, dishCount: 0 });
    const dup = await app.inject({ method: 'POST', url: '/api/v1/ingredients', headers: auth(chef), payload: { name: '圣女果' } });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error.code).toBe(ERROR_CODES.DUPLICATE_NAME);
    const badIcon = await app.inject({ method: 'POST', url: '/api/v1/ingredients', headers: auth(chef), payload: { name: '神秘果', iconKey: 'not-an-icon' } });
    expect(badIcon.statusCode).toBe(400);
    const weird = await app.inject({ method: 'POST', url: '/api/v1/ingredients', headers: auth(chef), payload: { name: '量子纠缠液', storageZone: 'FREEZER' } });
    expect(weird.statusCode).toBe(201);
    expect(weird.json().data).toMatchObject({ iconKey: null, storageZone: 'FREEZER' });
    await prisma.ingredient.deleteMany({ where: { id: { in: [r.json().data.id, weird.json().data.id] } } });
  });

  it('分类：新增 / 列表 / 更新 / 重名 409 / 非空拒删 400 / 空分类可删', async () => {
    const c = await app.inject({ method: 'POST', url: '/api/v1/categories', headers: auth(chef), payload: { name: '快手菜', slotType: 'OTHER' } });
    expect(c.statusCode, c.body).toBe(201);
    catId = c.json().data.id;
    expect(c.json().data).toMatchObject({ name: '快手菜', slotType: 'OTHER', sortOrder: 0 });
    const dup = await app.inject({ method: 'POST', url: '/api/v1/categories', headers: auth(chef), payload: { name: '快手菜' } });
    expect(dup.statusCode).toBe(409);
    const up = await app.inject({ method: 'PATCH', url: `/api/v1/categories/${catId}`, headers: auth(chef), payload: { sortOrder: 9, slotType: 'MEAT' } });
    expect(up.statusCode).toBe(200);
    expect(up.json().data).toMatchObject({ sortOrder: 9, slotType: 'MEAT', name: '快手菜' });
    const list = await app.inject({ method: 'GET', url: '/api/v1/categories', headers: auth(diner) });
    expect(list.statusCode).toBe(200);
    expect(list.json().data.items.map((x: { id: string }) => x.id)).toContain(catId);
    const tmpCat = await app.inject({ method: 'POST', url: '/api/v1/categories', headers: auth(chef), payload: { name: '待删分类' } });
    const del = await app.inject({ method: 'DELETE', url: `/api/v1/categories/${tmpCat.json().data.id}`, headers: auth(chef) });
    expect(del.statusCode).toBe(200);
    expect(await prisma.category.findUnique({ where: { id: tmpCat.json().data.id } })).toBeNull();
  });

  it('菜品：创建含多条配料与多步菜谱 → GET /dishes/:id 完整返回图示字段与 stepOrder', async () => {
    const r = await app.inject({
      method: 'POST', url: '/api/v1/dishes', headers: auth(chef),
      payload: {
        name: '番茄滑蛋', categoryId: catId, cookMinutes: 10, defaultPaymentType: 'KISS', defaultPrice: 2, tasteOptions: ['少盐', '加糖'],
        coverUrl: '/uploads/2026-12/abc.webp',
        ingredients: [{ ingredientId: [tomatoId, eggId].sort()[0], quantity: 2, isOptional: false }, { ingredientId: [tomatoId, eggId].sort()[1], quantity: 3, isOptional: true }],
        steps: [{ instruction: '番茄切块' }, { instruction: '打散鸡蛋', imageUrl: '/uploads/2026-12/step.webp' }, { instruction: '下锅翻炒' }],
      },
    });
    expect(r.statusCode, r.body).toBe(201);
    dishId = r.json().data.id;
    const d = (await app.inject({ method: 'GET', url: `/api/v1/dishes/${dishId}`, headers: auth(diner) })).json().data;
    expect(d).toMatchObject({ id: dishId, kitchenId, categoryId: catId, categoryName: '快手菜', slotType: 'MEAT', name: '番茄滑蛋', cookMinutes: 10, defaultPaymentType: 'KISS', defaultPrice: 2, tasteOptions: ['少盐', '加糖'], isActive: true, coverUrl: '/uploads/2026-12/abc.webp' });
    expect(d.ingredients).toHaveLength(2);
    const byId = Object.fromEntries(d.ingredients.map((x: { ingredientId: string }) => [x.ingredientId, x]));
    expect(byId[tomatoId]).toMatchObject({ name: '西红柿', unit: '个', iconKey: 'tomato', imageUrl: null, quantity: 2, isOptional: false });
    expect(byId[eggId]).toMatchObject({ name: '土鸡蛋', unit: '枚', iconKey: 'egg', quantity: 3, isOptional: true });
    expect(d.steps.map((s: { stepOrder: number; instruction: string }) => [s.stepOrder, s.instruction])).toEqual([[1, '番茄切块'], [2, '打散鸡蛋'], [3, '下锅翻炒']]);
    expect(d.steps[1].imageUrl).toBe('/uploads/2026-12/step.webp');
    // 有效关联菜品数跟着涨
    const ings = (await app.inject({ method: 'GET', url: '/api/v1/ingredients?q=西红柿', headers: auth(diner) })).json().data.items;
    expect(ings.find((i: { id: string }) => i.id === tomatoId).dishCount).toBe(1);
  });

  it('GET /menu 默认只在售，includeInactive=true 才见已下架菜；GET /ingredients 支持分区/模式/关键字筛选', async () => {
    const menu = (await app.inject({ method: 'GET', url: '/api/v1/menu', headers: auth(diner) })).json().data;
    expect(menu.dishes.some((d: { id: string }) => d.id === dishId)).toBe(true);
    expect(menu.dishes.every((d: { isActive: boolean }) => d.isActive)).toBe(true);
    // 食客传 includeInactive=true 也只拿到在售菜（该参数仅对 CHEF 生效）
    const all = (await app.inject({ method: 'GET', url: '/api/v1/menu?includeInactive=true', headers: auth(diner) })).json().data;
    expect(all.dishes.every((d: { isActive: boolean }) => d.isActive)).toBe(true);
    expect(all.dishes.map((d: { id: string }) => d.id).sort()).toEqual(menu.dishes.map((d: { id: string }) => d.id).sort());
    const season = (await app.inject({ method: 'GET', url: '/api/v1/ingredients?storageZone=SEASONING', headers: auth(diner) })).json().data.items;
    expect(season.length).toBeGreaterThan(0);
    expect(season.every((i: { storageZone: string }) => i.storageZone === 'SEASONING')).toBe(true);
    expect(season[0]).toMatchObject({ iconKey: expect.any(String), imageUrl: null, dishCount: expect.any(Number) });
    const status = (await app.inject({ method: 'GET', url: '/api/v1/ingredients?trackingMode=STATUS', headers: auth(diner) })).json().data.items;
    expect(status.length).toBeGreaterThan(0);
    expect(status.every((i: { trackingMode: string }) => i.trackingMode === 'STATUS')).toBe(true);
    const q = (await app.inject({ method: 'GET', url: '/api/v1/ingredients?q=西兰花', headers: auth(diner) })).json().data.items;
    expect(q.map((i: { name: string }) => i.name)).toEqual(['西兰花']);
    expect(q[0].iconKey).toBe('broccoli');
  });

  it('PATCH /dishes/:id 整体替换配料与步骤；软下架后食客 /menu 不可见、大厨 includeInactive 可见', async () => {
    const up = await app.inject({
      method: 'PATCH', url: `/api/v1/dishes/${dishId}`, headers: auth(chef),
      payload: { name: '番茄滑蛋（改）', tasteOptions: ['少盐'], coverUrl: null, ingredients: [{ ingredientId: eggId, quantity: 4 }], steps: [{ instruction: '一锅端' }] },
    });
    expect(up.statusCode, up.body).toBe(200);
    expect(up.json().data.name).toBe('番茄滑蛋（改）');
    expect(up.json().data.ingredients).toHaveLength(1);
    expect(up.json().data.ingredients[0]).toMatchObject({ ingredientId: eggId, quantity: 4 });
    expect(up.json().data.steps.map((s: { stepOrder: number }) => s.stepOrder)).toEqual([1]);
    expect(up.json().data.cookMinutes).toBe(10); // 未传字段保持不变
    expect(up.json().data.coverUrl).toBeNull();
    const dupIng = await app.inject({ method: 'PATCH', url: `/api/v1/dishes/${dishId}`, headers: auth(chef), payload: { ingredients: [{ ingredientId: eggId }, { ingredientId: eggId, quantity: 2 }] } });
    expect(dupIng.statusCode).toBe(400);

    const del = await app.inject({ method: 'DELETE', url: `/api/v1/dishes/${dishId}`, headers: auth(chef) });
    expect(del.statusCode).toBe(200);
    expect(del.json().data).toMatchObject({ id: dishId, isActive: false });
    expect((await prisma.dish.findUniqueOrThrow({ where: { id: dishId } })).isActive).toBe(false);
    expect(await prisma.recipeStep.count({ where: { dishId } })).toBe(1); // 菜谱保留
    const menu = (await app.inject({ method: 'GET', url: '/api/v1/menu', headers: auth(diner) })).json().data;
    expect(menu.dishes.some((d: { id: string }) => d.id === dishId)).toBe(false);
    const dinerAll = (await app.inject({ method: 'GET', url: '/api/v1/menu?includeInactive=true', headers: auth(diner) })).json().data;
    expect(dinerAll.dishes.some((d: { id: string }) => d.id === dishId)).toBe(false);
    const all = (await app.inject({ method: 'GET', url: '/api/v1/menu?includeInactive=true', headers: auth(chef) })).json().data;
    expect(all.dishes.find((d: { id: string }) => d.id === dishId)).toMatchObject({ isActive: false });

    // 下架菜不算有效关联：dishCount 回到 0
    const ings = (await app.inject({ method: 'GET', url: '/api/v1/ingredients?q=土鸡蛋', headers: auth(chef) })).json().data.items;
    expect(ings[0]).toMatchObject({ id: eggId, dishCount: 0 });
    // 上架回来
    const back = await app.inject({ method: 'PATCH', url: `/api/v1/dishes/${dishId}`, headers: auth(chef), payload: { isActive: true } });
    expect(back.json().data.isActive).toBe(true);
  });

  it('并发 5 路新建同名分类：恰好 1 个 201 + 4 个 409，0 个 500', async () => {
    const rs = await Promise.all(Array.from({ length: 5 }, () => app.inject({ method: 'POST', url: '/api/v1/categories', headers: auth(chef), payload: { name: '并发同名分类' } })));
    const codes = rs.map((r) => r.statusCode).sort();
    expect(codes).toEqual([201, 409, 409, 409, 409]);
    for (const r of rs.filter((x) => x.statusCode === 409)) expect(r.json().error.code).toBe(ERROR_CODES.DUPLICATE_NAME);
    expect(await prisma.category.count({ where: { kitchenId, name: '并发同名分类' } })).toBe(1);
    // PATCH 改成已存在的名字同样 409（唯一约束兜底，而不是 500）
    const other = await app.inject({ method: 'POST', url: '/api/v1/categories', headers: auth(chef), payload: { name: '另一个分类' } });
    const rename = await app.inject({ method: 'PATCH', url: `/api/v1/categories/${other.json().data.id}`, headers: auth(chef), payload: { name: '并发同名分类' } });
    expect(rename.statusCode, rename.body).toBe(409);
    expect(rename.json().error.code).toBe(ERROR_CODES.DUPLICATE_NAME);
  });

  it('有菜品的分类拒删 400 VALIDATION_ERROR', async () => {
    const del = await app.inject({ method: 'DELETE', url: `/api/v1/categories/${catId}`, headers: auth(chef) });
    expect(del.statusCode).toBe(400);
    expect(del.json().error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
    expect(await prisma.category.findUnique({ where: { id: catId } })).not.toBeNull();
  });

  it('PATCH /ingredients/:id 更新名称/单位/图标/实拍图/分区/模式/保质期', async () => {
    const c = await app.inject({ method: 'POST', url: '/api/v1/ingredients', headers: auth(chef), payload: { name: '小米辣' } });
    const id = c.json().data.id;
    expect(c.json().data.iconKey).toBe('pepper');
    const up = await app.inject({
      method: 'PATCH', url: `/api/v1/ingredients/${id}`, headers: auth(chef),
      payload: { name: '朝天椒', unit: '克', iconKey: 'chili-sauce', imageUrl: '/uploads/2026-12/x.webp', storageZone: 'PANTRY', trackingMode: 'STATUS', defaultShelfLifeDays: 30, expiryWarnDays: 5 },
    });
    expect(up.statusCode, up.body).toBe(200);
    expect(up.json().data).toMatchObject({ id, name: '朝天椒', unit: '克', iconKey: 'chili-sauce', imageUrl: '/uploads/2026-12/x.webp', storageZone: 'PANTRY', trackingMode: 'STATUS', defaultShelfLifeDays: 30, expiryWarnDays: 5 });
    const cleared = await app.inject({ method: 'PATCH', url: `/api/v1/ingredients/${id}`, headers: auth(chef), payload: { iconKey: null, imageUrl: null } });
    expect(cleared.json().data).toMatchObject({ iconKey: null, imageUrl: null, name: '朝天椒' });
    const empty = await app.inject({ method: 'PATCH', url: `/api/v1/ingredients/${id}`, headers: auth(chef), payload: {} });
    expect(empty.statusCode).toBe(400);
    await prisma.ingredient.delete({ where: { id } });
  });

  it('PATCH /ingredients/:id 是 strict 的：带 id 等额外字段 400；小程序保存 payload 不含 id 且能 200', async () => {
    const c = await app.inject({ method: 'POST', url: '/api/v1/ingredients', headers: auth(chef), payload: { name: '合同食材' } });
    const id = c.json().data.id;
    // 验收 D3 复现：整份 form（含 id）发出去 → 400 VALIDATION_ERROR (unrecognized_keys)
    const withId = await app.inject({ method: 'PATCH', url: `/api/v1/ingredients/${id}`, headers: auth(chef), payload: { id, name: '合同食材', unit: '份' } });
    expect(withId.statusCode).toBe(400);
    expect(withId.json().error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
    expect(JSON.stringify(withId.json().error)).toContain('id');
    // 小程序 ingredient-manage 的 onSave 构造的 payload：白名单字段、没有 id
    const form = { id, name: ' 合同食材 ', unit: '克', iconKey: 'tofu', imageUrl: null, storageZone: 'FRIDGE', trackingMode: 'BATCH', defaultShelfLifeDays: 3, expiryWarnDays: 1 };
    const payload = buildIngredientSavePayload(form);
    expect(Object.keys(payload).sort()).toEqual(['defaultShelfLifeDays', 'expiryWarnDays', 'iconKey', 'imageUrl', 'name', 'storageZone', 'trackingMode', 'unit']);
    expect(payload).not.toHaveProperty('id');
    expect(payload.name).toBe('合同食材');
    const okR = await app.inject({ method: 'PATCH', url: `/api/v1/ingredients/${id}`, headers: auth(chef), payload });
    expect(okR.statusCode, okR.body).toBe(200);
    expect(okR.json().data).toMatchObject({ id, unit: '克', iconKey: 'tofu' });
    // 新增走的也是同一份 payload 构造（无 id），同样被接受
    const created = await app.inject({ method: 'POST', url: '/api/v1/ingredients', headers: auth(chef), payload: buildIngredientSavePayload({ ...form, id: '', name: '合同食材二' }) });
    expect(created.statusCode, created.body).toBe(201);
    await prisma.ingredient.deleteMany({ where: { id: { in: [id, created.json().data.id] } } });
  });
});

describe('catalog-sync：内容不变不重写 data/catalog.*，变了才换 exportedAt', () => {
  it('同一厨房连导两次：第二次保留旧 exportedAt、json 与 db 字节不变；改了菜单后 exportedAt 更新', async () => {
    const dir = path.join(tmp, 'catalog-sync');
    fs.mkdirSync(dir, { recursive: true });
    setEnv('CATALOG_DIR', dir);
    const { exportCatalog } = await import('../src/lib/catalog-sync');
    const k = await prisma.kitchen.create({ data: { name: '导出稳定性厨房', isDefault: false } });
    const { importCatalog, loadCatalog } = await import('../src/lib/catalog');
    await importCatalog(prisma, k.id, loadCatalog(path.join(tmp, 'catalog', 'catalog.json')));
    const first = await exportCatalog(prisma, k.id);
    const json1 = fs.readFileSync(path.join(dir, 'catalog.json'));
    const db1 = fs.readFileSync(path.join(dir, 'catalog.db'));
    const second = await exportCatalog(prisma, k.id);
    expect(second.exportedAt).toBe(first.exportedAt);
    expect(fs.readFileSync(path.join(dir, 'catalog.json')).equals(json1)).toBe(true);
    expect(fs.readFileSync(path.join(dir, 'catalog.db')).equals(db1)).toBe(true);
    // 等 1ms 保证时间戳真会变，然后改一道菜
    await new Promise((r) => setTimeout(r, 5));
    const d = await prisma.dish.findFirstOrThrow({ where: { kitchenId: k.id } });
    await prisma.dish.update({ where: { id: d.id }, data: { name: '改名后的菜' } });
    const third = await exportCatalog(prisma, k.id);
    expect(third.exportedAt).not.toBe(first.exportedAt);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'catalog.json'), 'utf8')).dishes.some((x: { name: string }) => x.name === '改名后的菜')).toBe(true);
    setEnv('CATALOG_DIR', path.join(tmp, 'catalog'));
  });
});

describe('权限与多租户隔离', () => {
  let chefA: string;
  let dinerA: string;
  let chefB: string;
  let dinerB: string;
  let kitchenB: string;
  let catA: string;
  let ingA: string;
  let dishA: string;
  let catB: string;

  beforeAll(async () => {
    const a = await joined('cm-iso-chef', 'CHEF');
    chefA = a.token;
    dinerA = (await joined('cm-iso-diner', 'DINER')).token;
    const kb = await prisma.kitchen.create({ data: { name: '隔壁厨房 B', isDefault: false } });
    kitchenB = kb.id;
    chefB = (await member(kitchenB, 'b-chef', 'CHEF')).token;
    const c = await app.inject({ method: 'POST', url: '/api/v1/categories', headers: auth(chefA), payload: { name: 'A 的分类' } });
    catA = c.json().data.id;
    const i = await app.inject({ method: 'POST', url: '/api/v1/ingredients', headers: auth(chefA), payload: { name: 'A 独门酱' } });
    ingA = i.json().data.id;
    const d = await app.inject({ method: 'POST', url: '/api/v1/dishes', headers: auth(chefA), payload: { name: 'A 的菜', categoryId: catA, ingredients: [{ ingredientId: ingA }] } });
    dishA = d.json().data.id;
    const cb = await app.inject({ method: 'POST', url: '/api/v1/categories', headers: auth(chefB), payload: { name: 'B 的分类' } });
    catB = cb.json().data.id;
  });

  it('DINER 调全部写接口 403 FORBIDDEN_ROLE', async () => {
    const pngBuf = await png(10, 10, { r: 1, g: 2, b: 3 });
    const writes: Array<[string, string, unknown]> = [
      ['POST', '/categories', { name: '食客建分类' }],
      ['PATCH', `/categories/${catA}`, { name: 'x' }],
      ['DELETE', `/categories/${catA}`, undefined],
      ['POST', '/dishes', { name: '食客建菜', categoryId: catA }],
      ['PATCH', `/dishes/${dishA}`, { name: 'x' }],
      ['DELETE', `/dishes/${dishA}`, undefined],
      ['POST', '/ingredients', { name: '食客建食材' }],
      ['PATCH', `/ingredients/${ingA}`, { name: 'x' }],
    ];
    for (const [m, u, body] of writes) {
      const r = await app.inject({ method: m as 'POST', url: `/api/v1${u}`, headers: auth(dinerA), payload: body === undefined ? undefined : (body as object) });
      expect(r.statusCode, `${m} ${u} ${r.body}`).toBe(403);
      expect(r.json().error.code, `${m} ${u}`).toBe(ERROR_CODES.FORBIDDEN_ROLE);
    }
    // 登录即可的读接口与上传对食客放开
    expect((await app.inject({ method: 'GET', url: '/api/v1/categories', headers: auth(dinerA) })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/v1/ingredients', headers: auth(dinerA) })).statusCode).toBe(200);
  });

  it('无 token：读 401、写 401', async () => {
    for (const u of ['/menu', '/categories', '/ingredients', `/dishes/${dishA}`]) {
      expect((await app.inject({ method: 'GET', url: `/api/v1${u}` })).statusCode, u).toBe(401);
    }
    expect((await app.inject({ method: 'POST', url: '/api/v1/dishes', payload: {} })).statusCode).toBe(401);
  });

  it('厨房 B 读/改/删厨房 A 的菜品、分类、原材料一律 404', async () => {
    for (const [m, u] of [['GET', `/dishes/${dishA}`], ['PATCH', `/dishes/${dishA}`], ['DELETE', `/dishes/${dishA}`], ['PATCH', `/categories/${catA}`], ['DELETE', `/categories/${catA}`], ['PATCH', `/ingredients/${ingA}`]] as const) {
      const r = await app.inject({ method: m, url: `/api/v1${u}`, headers: auth(chefB), payload: m === 'GET' ? undefined : { name: 'B 改 A' } });
      expect(r.statusCode, `${m} ${u} ${r.body}`).toBe(404);
      expect(r.json().error.code).toBe(ERROR_CODES.NOT_FOUND);
    }
    expect((await prisma.dish.findUniqueOrThrow({ where: { id: dishA } })).name).toBe('A 的菜');
    expect((await prisma.category.findUniqueOrThrow({ where: { id: catA } })).name).toBe('A 的分类');
    // B 的列表里看不到 A 的任何东西
    const menuB = (await app.inject({ method: 'GET', url: '/api/v1/menu?includeInactive=true', headers: auth(chefB) })).json().data;
    expect(menuB.dishes).toHaveLength(0);
    expect(menuB.categories.map((c: { id: string }) => c.id)).toEqual([catB]);
    expect((await app.inject({ method: 'GET', url: '/api/v1/ingredients', headers: auth(chefB) })).json().data.items).toHaveLength(0);

    const menuA = (await app.inject({ method: 'GET', url: '/api/v1/menu', headers: auth(dinerA) })).json().data;
    expect(menuA.dishes.some((d: { id: string }) => d.id === dishA)).toBe(true);
  });

  it('厨房 B 建菜/改菜时引用厨房 A 的 categoryId 或 ingredientId 必被拒（400）', async () => {
    const cases: Array<[string, Record<string, unknown> | undefined]> = [
      ['POST /dishes 引用 A 的 categoryId', { name: 'B 偷分类', categoryId: catA }],
      ['POST /dishes 引用 A 的 ingredientId', { name: 'B 偷食材', categoryId: catB, ingredients: [{ ingredientId: ingA }] }],
      ['PATCH /dishes 改成 A 的 categoryId', { categoryId: catA }],
      ['PATCH /dishes 配料换成 A 的 ingredientId', { ingredients: [{ ingredientId: ingA }] }],
      ['POST /dishes 配料同时混入 A 的 ingredientId', { name: 'B 混食材', categoryId: catB, ingredients: [{ ingredientId: ingA }, { ingredientId: 'nope' }] }],
    ];
    const dishB = (await app.inject({ method: 'POST', url: '/api/v1/dishes', headers: auth(chefB), payload: { name: 'B 的菜', categoryId: catB } })).json().data.id;
    for (const [label, body] of cases) {
      const url = label.startsWith('PATCH') ? `/api/v1/dishes/${dishB}` : '/api/v1/dishes';
      const r = await app.inject({ method: label.startsWith('PATCH') ? 'PATCH' : 'POST', url, headers: auth(chefB), payload: body ?? undefined });
      // 引用别家的 categoryId → 分类在本厨房查不到 404；引用别家的 ingredientId → 400 VALIDATION_ERROR
      const isCategory = !label.includes('ingredientId');
      expect(r.statusCode, `${label} ${r.body}`).toBe(isCategory ? 404 : 400);
      expect(r.json().error.code, label).toBe(isCategory ? ERROR_CODES.NOT_FOUND : ERROR_CODES.VALIDATION_ERROR);
    }
    // 拒绝后库里没有半截数据
    expect(await prisma.dish.count({ where: { kitchenId: kitchenB } })).toBe(1);
    expect(await prisma.dishIngredient.count({ where: { dish: { kitchenId: kitchenB } } })).toBe(0);
    expect(await prisma.dish.findUniqueOrThrow({ where: { id: dishB } })).toMatchObject({ categoryId: catB, name: 'B 的菜' });
    // 同厨房引用就正常
    const i = await app.inject({ method: 'POST', url: '/api/v1/ingredients', headers: auth(chefB), payload: { name: 'B 土豆' } });
    const ok = await app.inject({ method: 'PATCH', url: `/api/v1/dishes/${dishB}`, headers: auth(chefB), payload: { ingredients: [{ ingredientId: i.json().data.id, quantity: 2 }] } });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().data.ingredients[0]).toMatchObject({ name: 'B 土豆', iconKey: 'potato' });
  });

  it('跨厨房重名互不影响：B 也可以叫「A 独门酱」', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/v1/ingredients', headers: auth(chefB), payload: { name: 'A 独门酱' } });
    expect(r.statusCode, r.body).toBe(201);
    void chefA;
  });
});
