/**
 * v3-02 小程序「打卡」页逻辑检查（无开发者工具时的轻量检查）：
 * - 原生 tabBar 页：onShow 必须初始化自定义 tabBar，WXML 里不许放 <hk-tab-bar>；
 * - 弹层层级：.mask z-index 200、.sheet 带安全区 padding；
 * - 月历格子 / 切月 / 当前东八区月份 纯函数；
 * - 打卡提交防双击：请求进行中连点只发 1 次；失败解锁；没打星不发请求。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiState = { pendingReviewOrders: vi.fn(), reviews: vi.fn(), createOrderReview: vi.fn(), diningStats: vi.fn() };
vi.mock('../../miniprogram/services/api', () => ({
  ApiError: class ApiError extends Error { constructor(public status: number, msg?: string) { super(msg); } },
  resolveMediaUrl: (u: string | null) => u ?? '',
  uploadMedia: vi.fn(),
  v3: apiState,
}));

const PAGE_DIR = resolve(__dirname, '../../miniprogram/pages/diner/review');
const MP_DIR = resolve(__dirname, '../../miniprogram');

describe('打卡页静态契约', () => {
  it('app.json 原生 tabBar 第 3 项就是本页；onShow 调 getTabBar().init()，WXML 不放自定义 tabBar 组件、不 selectComponent', async () => {
    const app = JSON.parse(readFileSync(resolve(MP_DIR, 'app.json'), 'utf8'));
    expect(app.tabBar.list.map((x: any) => x.pagePath)).toContain('pages/diner/review/index');
    const ts = readFileSync(resolve(PAGE_DIR, 'index.ts'), 'utf8');
    expect(ts).toMatch(/onShow\(\)\s*\{[^}]*this\.getTabBar\(\)\?\.init\?\.\(\)/);
    expect(ts).not.toMatch(/selectComponent/);
    const wxml = readFileSync(resolve(PAGE_DIR, 'index.wxml'), 'utf8');
    expect(wxml).not.toMatch(/<hk-tab-bar|<custom-tab-bar/);
    expect(wxml).toMatch(/<dish-cover/);
    // 所有 import 都落在 miniprogram/ 内
    for (const m of ts.matchAll(/from\s+'([^']+)'/g)) expect(m[1].startsWith('.')).toBe(true);
  });

  it('弹窗层级：.mask z-index 200，.sheet 底部安全区 padding', () => {
    const css = readFileSync(resolve(PAGE_DIR, 'index.wxss'), 'utf8');
    const mask = css.match(/\.mask\s*\{[^}]*\}/)![0];
    expect(mask).toMatch(/z-index:\s*200/);
    const sheet = css.match(/\.sheet\s*\{[^}]*\}/)![0];
    expect(sheet).toMatch(/padding:\s*32rpx 32rpx calc\(140rpx \+ env\(safe-area-inset-bottom\)\)/);
    const wxml = readFileSync(resolve(PAGE_DIR, 'index.wxml'), 'utf8');
    expect(wxml).toMatch(/<view wx:if="\{\{target\}\}" class="mask"/);
  });
});

// 页面文件用「变量路径的动态 import」加载（TS 不跟进类型，避免把 miniprogram/ 拉进 server 的 tsc 范围）
const PAGE_MOD = '../../miniprogram/pages/diner/review/index';
function installPage(): void { (globalThis as any).Page = (o: any) => { (globalThis as any).__page = o; }; }
async function loadMod(): Promise<Record<string, any>> {
  vi.resetModules();
  const path = PAGE_MOD;
  return (await import(path)) as Record<string, any>;
}

describe('月历纯函数', () => {
  beforeEach(installPage);

  it('buildMonthCells：周一起始、整周补齐、有记录的日期带圆点', async () => {
    const page = await loadMod();
    // 2026-12-01 是周二 → 前面补 1 格（11-30）；31 天 → 共 1 + 31 = 32，补到 35
    const cells = page.buildMonthCells('2026-12', { '2026-12-18': 2 }, '2026-12-18');
    expect(cells).toHaveLength(35);
    expect(cells[0]).toMatchObject({ inMonth: false, day: '30', hasDot: false });
    expect(cells[1]).toMatchObject({ date: '2026-12-01', day: '1', inMonth: true, hasDot: false });
    expect(cells.find((c: any) => c.date === '2026-12-18')).toMatchObject({ hasDot: true, selected: true, mealCount: 2 });
    expect(cells[34]).toMatchObject({ inMonth: false, day: '3' }); // 补到 1、2、3
    // 2027-02-01 是周一、28 天 → 恰好 4 周 28 格
    expect(page.buildMonthCells('2027-02', {}, '')).toHaveLength(28);
  });

  it('shiftMonth 跨年与 currentShanghaiMonth 东八区月份', async () => {
    const page = await loadMod();
    expect(page.shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(page.shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(page.shiftMonth('2026-12', -1)).toBe('2026-11');
    // UTC 12-31 16:30 = 东八区 2027-01-01 00:30
    expect(page.currentShanghaiMonth(new Date('2026-12-31T16:30:00Z'))).toBe('2027-01');
    expect(page.currentShanghaiMonth(new Date('2026-12-31T15:59:00Z'))).toBe('2026-12');
  });
});

describe('打卡提交防双击', () => {
  let page: any;
  let deferred: { resolve: (v: unknown) => void; reject: (e: unknown) => void; promise: Promise<unknown> };
  beforeEach(async () => {
    (globalThis as any).wx = { showToast: vi.fn(), stopPullDownRefresh: vi.fn(), previewImage: vi.fn() };
    installPage();
    vi.resetModules();
    for (const k of Object.values(apiState)) k.mockReset();
    const path = PAGE_MOD;
    await import(path);
    page = { ...(globalThis as any).__page, data: JSON.parse(JSON.stringify((globalThis as any).__page.data)) };
    // 支持小程序的 'a.b' 路径写法
    page.setData = (patch: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(patch)) {
        if (k.includes('.')) { const [a, ...rest] = k.split('.'); let o = page.data[a]; for (const r of rest.slice(0, -1)) o = o[r]; o[rest[rest.length - 1]] = v; }
        else (page.data as Record<string, unknown>)[k] = v;
      }
    };
    page.getTabBar = () => ({ init: vi.fn() });
  });
  afterEach(() => { delete (globalThis as any).wx; });

  function prepare() {
    let resolve!: (v: unknown) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    deferred = { resolve, reject, promise };
    apiState.pendingReviewOrders.mockResolvedValue({ items: [] });
    apiState.reviews.mockResolvedValue({ items: [] });
    apiState.createOrderReview.mockReturnValue(promise);
    page.setData({ target: { orderId: 'o1', chefNickname: '', dishId: 'd1', dishName: '番茄炒蛋', slotType: 'MEAT', coverUrl: null }, form: { rating: 5, tags: ['火候绝了'], comment: '好', photoUrl: '/uploads/2026-12/a.webp', syncToCover: true } });
  }
  async function flush() { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); }

  it('onShow 初始化 tabBar 并拉待打卡与动态流', async () => {
    page.getTabBar = vi.fn().mockReturnValue({ init: vi.fn() });
    apiState.pendingReviewOrders.mockResolvedValue({ items: [{ id: 'o1' }] });
    apiState.reviews.mockResolvedValue({ items: [] });
    page.onShow();
    await flush();
    expect(page.getTabBar).toHaveBeenCalled();
    expect(apiState.pendingReviewOrders).toHaveBeenCalledTimes(1);
    expect(apiState.reviews).toHaveBeenCalledWith({ limit: 30 });
    expect(page.data.pending).toHaveLength(1);
  });

  it('请求进行中连点 → 只发 1 次；载荷带 photoUrl + syncToCover', async () => {
    prepare();
    void page.onSubmitReview(); await flush();
    void page.onSubmitReview(); await flush();
    expect(apiState.createOrderReview).toHaveBeenCalledTimes(1);
    expect(apiState.createOrderReview).toHaveBeenCalledWith('o1', { dishId: 'd1', rating: 5, praiseTags: ['火候绝了'], comment: '好', photoUrl: '/uploads/2026-12/a.webp', syncToCover: true });
    expect(page.data.submitting).toBe(true);
    deferred.resolve({ coverSynced: true }); await flush(); await flush();
    expect(page.data.submitting).toBe(false);
    expect(page.data.target).toBeNull();
  });

  it('没传图时 syncToCover 原样透传（后端兜底不覆盖封面）；失败后解锁可重提；没打星不发请求', async () => {
    prepare();
    page.setData({ 'form.photoUrl': null, 'form.syncToCover': true });
    void page.onSubmitReview(); await flush();
    expect(apiState.createOrderReview.mock.calls[0][1]).toMatchObject({ photoUrl: null, syncToCover: true });
    deferred.reject(new Error('409')); await flush();
    expect(page.data.submitting).toBe(false);
    expect(page.data.target).not.toBeNull();
    page.setData({ 'form.rating': 0 });
    apiState.createOrderReview.mockClear();
    await page.onSubmitReview();
    expect(apiState.createOrderReview).not.toHaveBeenCalled();
    expect((globalThis as any).wx.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: '先打个星吧' }));
  });
});
