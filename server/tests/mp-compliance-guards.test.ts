/**
 * mp-21 小程序「2.1 纯工具」合规后的页面守卫：
 *  1. 真跑 scripts/check-mp-compliance.mjs，10 项门禁必须退出 0（CI 里删页面 / 漏闭合 / 残留 Emoji 都会被这里拦）。
 *  2. 保留页面的关键行为没被合规改造误伤：厨房一键上架 / 下架、我的页切大厨按钮只有 1 个且没有改昵称弹窗、登录页没有接口地址框。
 * 页面用变量路径动态 import（TS 不跟进类型，避免把 miniprogram/ 拉进 server 的 tsc 范围）。
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const calls = { menuWithInactive: vi.fn(), deactivateDish: vi.fn(), updateDish: vi.fn(), switchRole: vi.fn(), switchToChef: vi.fn() };
vi.mock('../../miniprogram/services/api', () => ({
  ApiError: class ApiError extends Error {},
  api: { menuWithInactive: calls.menuWithInactive, deactivateDish: calls.deactivateDish, updateDish: calls.updateDish, switchRole: calls.switchRole },
  v104: { switchToChef: calls.switchToChef },
  PAYMENT_LABEL: { COIN: '金币', HUG: '拥抱', KISS: '亲吻', SLEEP: '哄睡' },
  setRole: vi.fn(),
  setToken: vi.fn(),
  goRoleHome: vi.fn(),
}));

const MP = (p: string) => resolve(__dirname, '../../miniprogram', p);
let pageOptions: any;
let showToast: ReturnType<typeof vi.fn>;

function installWx() {
  showToast = vi.fn();
  (globalThis as any).wx = { showToast, navigateTo: vi.fn(), getStorageSync: () => undefined };
  (globalThis as any).Page = (opts: any) => { pageOptions = opts; };
}
async function loadPage(rel: string) {
  pageOptions = undefined;
  const path = `../../miniprogram/${rel}`;
  await import(path);
  if (!pageOptions) throw new Error(`页面没注册 Page：${rel}`);
  const page: any = { ...pageOptions, data: JSON.parse(JSON.stringify(pageOptions.data ?? {})) };
  page.setData = function (this: any, p: Record<string, unknown>) { Object.assign(this.data, p); };
  return page;
}

beforeEach(() => { vi.resetModules(); installWx(); vi.clearAllMocks(); });
afterEach(() => { vi.useRealTimers(); });

describe('mp-21 合规门禁', () => {
  it('node scripts/check-mp-compliance.mjs 真跑：10 项全过、退出 0', () => {
    const r = spawnSync(process.execPath, [resolve(__dirname, '../../scripts/check-mp-compliance.mjs')], { encoding: 'utf8', cwd: resolve(__dirname, '../..') });
    const out = `${r.stdout}${r.stderr}`;
    expect(r.status, out).toBe(0);
    expect(out).toContain('10/10 项全部通过');
    expect(out.match(/^✓ /gm)?.length).toBe(10);
    expect(out).not.toMatch(/^✗ /m);
  });
});

/**
 * 负向守卫：在 os.tmpdir() 的隔离沙箱里复制门禁脚本与 miniprogram/（不碰工作树），
 * 注入反例后真跑门禁，必须退出 1 且只有对应那 1 项打 ✗（证明是这一项拦的，不是别处误伤）。
 */
describe('mp-21 合规门禁负向守卫（隔离沙箱）', () => {
  let box: string;
  const ITEM = {
    media: '✗ 0 处媒体采集 / 上传 API',
    input: '✗ <input> 只允许独立 password 属性',
    route: '✗ 路由完整：app.json pages / tabBar.list / usingComponents',
  };
  function runGate() {
    const r = spawnSync(process.execPath, [resolve(box, 'scripts/check-mp-compliance.mjs')], { encoding: 'utf8', cwd: box });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  }
  function expectOnly(out: string, item: string, hit: string) {
    const failed = out.split('\n').filter((l) => l.startsWith('✗'));
    expect(failed, out).toEqual([expect.stringContaining(item)]);
    expect(out, out).toContain(hit);
    expect(out).toContain('[check-mp-compliance] 1/10 项不通过');
  }
  beforeEach(() => {
    const repo = resolve(__dirname, '../..');
    box = mkdtempSync(join(tmpdir(), 'mp-gate-'));
    cpSync(resolve(repo, 'scripts/check-mp-compliance.mjs'), resolve(box, 'scripts/check-mp-compliance.mjs'), { recursive: true });
    cpSync(resolve(repo, 'miniprogram'), resolve(box, 'miniprogram'), { recursive: true, filter: (src) => !/(^|[\\/])node_modules([\\/]|$)/.test(src) });
  });
  afterEach(() => { rmSync(box, { recursive: true, force: true }); });

  it('沙箱原样真跑：10/10 退出 0（反例失败不是因为副本本身坏了）', () => {
    const { status, out } = runGate();
    expect(out).toContain('10/10 项全部通过');
    expect(status).toBe(0);
  });

  it('F1：<input type="text" placeholder="password" /> / name="password" / password="false" 都被第 5 项拦住', () => {
    const f = resolve(box, 'miniprogram/pages/diner/mine/index.wxml');
    for (const tag of ['<input type="text" placeholder="password" />', '<input type="text" name="password" />', '<input type="text" password="false" />', '<input type="text" password="{{false}}" />']) {
      const original = readFileSync(f, 'utf8');
      writeFileSync(f, `${original}\n${tag}\n`);
      const { status, out } = runGate();
      expect(status, `${tag}\n${out}`).toBe(1);
      expectOnly(out, ITEM.input, tag.slice(0, 20));
    }
  });

  it('F2：新增 miniprogram/utils/leak.js 写 wx.uploadFile 被第 1 项拦住（.js 也要扫）', () => {
    const dir = resolve(box, 'miniprogram/utils');
    mkdirSync(dir, { recursive: true });
    writeFileSync(resolve(dir, 'leak.js'), "wx.uploadFile({ url: '', filePath: '', name: 'f' });\n");
    const { status, out } = runGate();
    expect(status, out).toBe(1);
    expectOnly(out, ITEM.media, 'utils/leak.js:1');
  });

  it('F3：usingComponents 指向不存在的相对路径 / ../ 越界，被第 9 项拦住', () => {
    const f = resolve(box, 'miniprogram/pages/chef/kitchen/index.json');
    const original = JSON.parse(readFileSync(f, 'utf8'));
    for (const ghost of ['../../components/nonexistent/index', '../../../../../etc/passwd']) {
      writeFileSync(f, JSON.stringify({ ...original, usingComponents: { ...original.usingComponents, ghost } }, null, 2));
      const { status, out } = runGate();
      expect(status, `${ghost}\n${out}`).toBe(1);
      expectOnly(out, ITEM.route, `组件 ghost → ${ghost}`);
    }
  });
});

describe('mp-21 保留页面关键行为', () => {
  it('chef/kitchen：一键下架走 DELETE 封装、一键上架只发 { isActive: true }，之后刷新菜单', async () => {
    calls.menuWithInactive.mockResolvedValue({ categories: [{ id: 'c1', name: '荤菜', slotType: 'MEAT' }], dishes: [{ id: 'd1', categoryId: 'c1', name: '番茄炒蛋', isActive: true, defaultPrice: 1, defaultPaymentType: 'COIN' }] });
    calls.deactivateDish.mockResolvedValue({ id: 'd1', isActive: false });
    calls.updateDish.mockResolvedValue({ id: 'd1', isActive: true });
    const page = await loadPage('pages/chef/kitchen/index');
    await page.onToggleDish({ currentTarget: { dataset: { id: 'd1', active: true } } } as never);
    expect(calls.deactivateDish).toHaveBeenCalledTimes(1);
    expect(calls.deactivateDish).toHaveBeenCalledWith('d1');
    expect(calls.updateDish).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith({ title: '已下架', icon: 'none' });
    await page.onToggleDish({ currentTarget: { dataset: { id: 'd1', active: false } } } as never);
    expect(calls.updateDish).toHaveBeenCalledTimes(1);
    expect(calls.updateDish).toHaveBeenCalledWith('d1', { isActive: true }); // 只切 isActive，不带标题 / 菜谱等自由文本
    expect(showToast).toHaveBeenLastCalledWith({ title: '已上架', icon: 'success' });
    expect(calls.menuWithInactive).toHaveBeenCalledTimes(2); // 两次切换后各刷新 1 次
    // 分类是只读汇总：页面没有加分类 / 改名 / 删除的方法
    for (const k of Object.keys(page)) expect(/^on/.test(k) && /categor/i.test(k)).toBe(false);
  });

  it('diner/mine：WXML 只有 1 个切大厨按钮、标签闭合；页面挂 onSwitchChef、没有改昵称弹窗', async () => {
    const wxml = readFileSync(MP('pages/diner/mine/index.wxml'), 'utf8');
    expect(wxml.match(/bindtap="onSwitchChef"/g)?.length).toBe(1);
    expect(wxml).not.toMatch(/onOpenNick|nickOpen|nick-input/);
    const page = await loadPage('pages/diner/mine/index');
    expect(typeof page.onSwitchChef).toBe('function');
    expect(page.onOpenNick).toBeUndefined();
    expect(page.onSaveNick).toBeUndefined();
  });

  it('onboarding：没有接口地址卡片与 setBaseUrl，页面唯一 <input> 是 password 口令框', async () => {
    const wxml = readFileSync(MP('pages/onboarding/index.wxml'), 'utf8');
    const ts = readFileSync(MP('pages/onboarding/index.ts'), 'utf8');
    const api = readFileSync(MP('services/api.ts'), 'utf8');
    expect(wxml).not.toMatch(/接口地址|baseUrl|联调/);
    expect(ts).not.toMatch(/baseUrl|BaseUrl/i);
    expect(api).not.toMatch(/setBaseUrl/);
    const inputs = wxml.match(/<input\b[^>]*>/g) ?? [];
    expect(inputs.length).toBeGreaterThan(0);
    for (const tag of inputs) expect(tag).toMatch(/\bpassword\b/);
  });
});
