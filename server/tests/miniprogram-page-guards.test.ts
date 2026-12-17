/**
 * 小程序页面的重入守卫：把 Page() 选项接到一个假页面实例上，用假时钟推进，统计真实发出的请求数与 navigateBack 次数。
 * 页面文件用「变量路径的动态 import」加载（TS 不跟进类型，避免把 miniprogram/ 拉进 server 的 tsc 范围）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiState = { createDish: vi.fn(), updateDish: vi.fn(), createCategory: vi.fn(), categories: vi.fn(), menu: vi.fn() };

vi.mock('../../miniprogram/services/api', () => ({
  ApiError: class ApiError extends Error { constructor(public status: number, msg?: string) { super(msg); } },
  resolveMediaUrl: (u: string | null) => u ?? '',
  uploadMedia: vi.fn(),
  api: apiState,
}));

type Deferred = { resolve: (v: unknown) => void; reject: (e: unknown) => void; promise: Promise<unknown> };
function deferred(): Deferred {
  let resolve!: Deferred['resolve'];
  let reject!: Deferred['reject'];
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { resolve, reject, promise };
}

type PageInstance = Record<string, any>;
let navigateBack = vi.fn();
let showToast = vi.fn();
let pageOptions: any;

function installWx() {
  navigateBack = vi.fn();
  showToast = vi.fn();
  (globalThis as any).wx = {
    navigateBack,
    showToast,
    setNavigationBarTitle: vi.fn(),
    getStorageSync: () => undefined,
  };
  (globalThis as any).Page = (opts: any) => { pageOptions = opts; };
}

function instantiate(): PageInstance {
  const page: PageInstance = { ...pageOptions, data: JSON.parse(JSON.stringify(pageOptions.data)) };
  page.setData = (patch: Record<string, unknown>) => { Object.assign(page.data, patch); };
  return page;
}

async function loadPage(rel: string) {
  pageOptions = undefined;
  const path = rel;
  await import(path);
  if (!pageOptions) throw new Error(`Page() 未被调用：${rel}`);
  return pageOptions;
}

const DISH_EDIT = '../../miniprogram/pages/chef/dish-edit/index';
const KITCHEN = '../../miniprogram/pages/chef/kitchen/index';

function readyDishForm(id: string) {
  return {
    form: {
      id, name: '番茄炒蛋', categoryId: 'c1', coverUrl: null, cookMinutes: 10, defaultPaymentType: 'HUG', defaultPrice: 1, isActive: true,
      ingredients: [{ ingredientId: 'i1', quantity: 1, isOptional: false, name: '番茄', unit: '个', iconKey: null, imageUrl: null }],
      steps: [{ instruction: '下锅', imageUrl: null, imgSrc: '' }],
    },
    tasteText: '',
  };
}

async function flush() { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); }

describe.each([['新增', ''], ['编辑', 'd1']])('dish-edit onSave（%s模式）', (_label, id) => {
  beforeEach(() => { vi.useFakeTimers(); installWx(); vi.resetModules(); apiState.createDish.mockReset(); apiState.updateDish.mockReset(); });
  afterEach(() => { vi.useRealTimers(); });

  async function mount() {
    await loadPage(DISH_EDIT);
    const page = instantiate();
    page.setData(readyDishForm(id));
    const d = deferred();
    apiState.createDish.mockReturnValue(d.promise);
    apiState.updateDish.mockReturnValue(d.promise);
    return { page, d, requests: () => apiState.createDish.mock.calls.length + apiState.updateDish.mock.calls.length };
  }

  it('时序 1：请求进行中（150ms）连点 → 只发 1 次请求、只退 1 次', async () => {
    const { page, d, requests } = await mount();
    void page.onSave(); await flush();
    vi.advanceTimersByTime(150);
    void page.onSave(); await flush();
    expect(requests()).toBe(1);
    d.resolve({}); await flush();
    vi.advanceTimersByTime(500);
    expect(requests()).toBe(1);
    expect(navigateBack).toHaveBeenCalledTimes(1);
  });

  it('时序 2：请求 100ms 返回，200ms 再点（上一轮的 500ms 窗口）→ 不发第 2 次、不多退', async () => {
    const { page, d, requests } = await mount();
    void page.onSave(); await flush();
    vi.advanceTimersByTime(100); d.resolve({}); await flush();
    expect(page.data.saving).toBe(true);
    vi.advanceTimersByTime(100);
    void page.onSave(); await flush();
    expect(requests()).toBe(1);
    vi.advanceTimersByTime(400);
    expect(navigateBack).toHaveBeenCalledTimes(1);
  });

  it('时序 3：返回后 400ms 再点，再过 100ms 退出 → 1 次请求、1 次 navigateBack', async () => {
    const { page, d, requests } = await mount();
    void page.onSave(); await flush();
    vi.advanceTimersByTime(50); d.resolve({}); await flush();
    vi.advanceTimersByTime(400);
    void page.onSave(); await flush();
    vi.advanceTimersByTime(100);
    expect(requests()).toBe(1);
    expect(navigateBack).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledTimes(1);
  });

  it('时序 4：返回后 499ms 再点仍被拒，第 500ms 恰好退出一次', async () => {
    const { page, d, requests } = await mount();
    void page.onSave(); await flush();
    d.resolve({}); await flush();
    vi.advanceTimersByTime(499);
    void page.onSave(); await flush();
    expect(requests()).toBe(1);
    expect(navigateBack).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(navigateBack).toHaveBeenCalledTimes(1);
    expect(page.data.saving).toBe(true); // 终态：成功后绝不再释放
  });

  it('时序 5：保存失败 → 解锁、不退出；用户再点会重新发请求', async () => {
    const { page, d, requests } = await mount();
    void page.onSave(); await flush();
    d.reject(new Error('500')); await flush();
    expect(page.data.saving).toBe(false);
    expect(navigateBack).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(navigateBack).not.toHaveBeenCalled();
    const d2 = deferred();
    apiState.createDish.mockReturnValue(d2.promise); apiState.updateDish.mockReturnValue(d2.promise);
    void page.onSave(); await flush();
    expect(requests()).toBe(2);
    d2.resolve({}); await flush();
    vi.advanceTimersByTime(500);
    expect(navigateBack).toHaveBeenCalledTimes(1);
  });

  it('时序 6：成功后窗口内页面被卸载（onUnload）→ 清掉定时器、不再 navigateBack', async () => {
    const { page, d, requests } = await mount();
    void page.onSave(); await flush();
    d.resolve({}); await flush();
    vi.advanceTimersByTime(200);
    page.onUnload();
    void page.onSave(); await flush();
    vi.advanceTimersByTime(1000);
    expect(requests()).toBe(1);
    expect(navigateBack).not.toHaveBeenCalled();
  });
});

describe('kitchen「保存分类」重入守卫', () => {
  beforeEach(() => { installWx(); vi.resetModules(); apiState.createCategory.mockReset(); apiState.categories.mockReset(); apiState.menu.mockReset(); });

  it('连点两下只发 1 次 POST /categories；完成后解锁，失败也解锁', async () => {
    await loadPage(KITCHEN);
    const page = instantiate();
    page.setData({ newCatName: ' 招牌菜 ', slotIndex: 0 });
    page.refresh = vi.fn().mockResolvedValue(undefined);
    const d = deferred();
    apiState.createCategory.mockReturnValue(d.promise);
    void page.onSaveCategory(); await flush();
    void page.onSaveCategory(); await flush();
    expect(apiState.createCategory).toHaveBeenCalledTimes(1);
    expect(apiState.createCategory).toHaveBeenCalledWith({ name: '招牌菜', slotType: expect.any(String) });
    d.resolve({}); await flush(); await flush();
    expect(page.data.savingCategory).toBe(false);
    expect(page.data.addingCategory).toBe(false);
    expect(page.refresh).toHaveBeenCalledTimes(1);

    page.setData({ newCatName: '汤品' });
    apiState.createCategory.mockRejectedValueOnce(new Error('409')); apiState.createCategory.mockResolvedValueOnce({});
    await page.onSaveCategory();
    expect(page.data.savingCategory).toBe(false);
  });
});
