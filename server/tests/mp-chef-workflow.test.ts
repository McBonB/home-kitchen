/**
 * mp-22 大厨首页「当前该干嘛」一站式做饭工作台 + 制作完毕暖心表扬 + 重构实耗确认弹窗。
 * 用变量路径动态 import 加载 pages/chef/orders/index 与 pages/chef/order-detail/index（TS 不跟进类型，
 * 避免把 miniprogram/ 拉进 server 的 tsc 范围），接口层用 vi.mock 替身（只给真环境会回的字段）。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls = {
  orders: vi.fn(), menu: vi.fn(), switchRole: vi.fn(), setToken: vi.fn(), setRole: vi.fn(), goRoleHome: vi.fn(),
  chefViewV2: vi.fn(), shoppingList: vi.fn(), checkout: vi.fn(), updateOrderStatusWithDeduction: vi.fn(), kitchenStatusV2: vi.fn(), setChefStatus: vi.fn(),
  updateOrderStatus: vi.fn(), addOrderItems: vi.fn(), bills: vi.fn(),
};
vi.mock('../../miniprogram/services/api', () => ({
  ApiError: class ApiError extends Error {},
  api: { orders: calls.orders, menu: calls.menu, switchRole: calls.switchRole },
  setToken: calls.setToken,
  setRole: calls.setRole,
  goRoleHome: calls.goRoleHome,
  v104: { updateOrderStatus: calls.updateOrderStatus, addOrderItems: calls.addOrderItems, bills: calls.bills },
  v2: { chefViewV2: calls.chefViewV2, shoppingList: calls.shoppingList, checkout: calls.checkout, updateOrderStatusWithDeduction: calls.updateOrderStatusWithDeduction, kitchenStatusV2: calls.kitchenStatusV2, setChefStatus: calls.setChefStatus },
  resolveMediaUrl: (u: string | null) => (u ? `https://xiaofan.store/api/v1/media/${u}` : ''),
  ORDER_STATUS_LABEL: { PENDING: '待接单', PREPARING: '备菜中', COOKING: '烹饪中', SERVED: '已开饭', CANCELLED: '已取消' },
  PAYMENT_LABEL: { COIN: '金币', HUG: '拥抱', KISS: '亲吻', SLEEP: '哄睡' },
}));

const MP = (p: string) => resolve(__dirname, '../../miniprogram', p);
let pageOptions: any;
let showToast: ReturnType<typeof vi.fn>;
let storage: Map<string, unknown>;
const tick = async (n = 30) => { for (let i = 0; i < n; i++) await Promise.resolve(); };

function installWx() {
  showToast = vi.fn();
  storage = new Map();
  (globalThis as any).wx = {
    showToast,
    navigateTo: vi.fn(),
    getStorageSync: (k: string) => storage.get(k),
    setStorageSync: (k: string, v: unknown) => { storage.set(k, v); },
    removeStorageSync: (k: string) => { storage.delete(k); },
    setNavigationBarTitle: vi.fn(),
  };
  (globalThis as any).Page = (opts: any) => { pageOptions = opts; };
}
async function loadPage(rel: string) {
  vi.resetModules();
  installWx();
  pageOptions = undefined;
  await import(`../../miniprogram/${rel}`);
  if (!pageOptions) throw new Error(`页面没注册 Page：${rel}`);
  const page: any = { ...pageOptions, data: JSON.parse(JSON.stringify(pageOptions.data ?? {})), getTabBar: () => ({ init: vi.fn() }) };
  page.setData = function (this: any, p: Record<string, unknown>) { Object.assign(this.data, p); };
  for (const [k, v] of Object.entries(page)) if (typeof v === 'function') page[k] = (v as Function).bind(page);
  return page;
}
const ev = (dataset: Record<string, unknown>, detail: unknown = {}) => ({ currentTarget: { dataset }, detail } as never);

// ---------- 一桌真形状的数据（与 server/src/modules/order/service.ts chefView 的字段一致） ----------
const order = (id: string, status: string, createdAt: string) => ({ id, kitchenId: 'k1', dinerId: 'u1', chefId: null, mealType: 'DINNER', status, note: null, inventoryDeducted: false, createdAt, servedAt: null, items: [{ id: `i-${id}`, dishId: 'd1', dishNameSnapshot: '番茄炒蛋', paymentTypeSnapshot: 'HUG', unitPriceSnapshot: 1, quantity: 2, tasteTags: ['少辣'], itemNote: null }] });
const view = (id: string, status: string, extra: { planned?: unknown[]; missing?: unknown[]; steps?: unknown[] } = {}) => ({
  order: { id, status, statusLabel: status, dinerNickname: '小饭', note: null, mealType: 'DINNER', createdAt: '2026-12-18T04:00:00.000Z', inventoryDeducted: false },
  items: [{ id: `i-${id}`, dishId: 'd1', dishNameSnapshot: '番茄炒蛋', quantity: 2, tasteTags: ['少辣'], itemNote: null, coverUrl: null, slotType: 'MEAT',
    steps: extra.steps ?? [{ stepOrder: 1, instruction: '打蛋', imageUrl: null }, { stepOrder: 2, instruction: '下锅', imageUrl: null }],
    ingredients: [{ ingredientId: 'g1', name: '鸡蛋', unit: '个', iconKey: null, imageUrl: null, quantityPerServing: 2, requiredQty: 4, isOptional: false }] }],
  ingredientSummary: { availableIngredients: [], missingIngredients: extra.missing ?? [] },
  bills: [{ id: 'b1', orderId: id, dinerId: 'u1', dinerNickname: '小饭', creditorChefId: null, creditorChefNickname: null, paymentType: 'HUG', amount: 2, status: 'PENDING', remark: null, dishSummary: 'x', canVerify: false, canUnverify: false, createdAt: '2026-12-18T04:00:00.000Z', completedAt: null }],
  plannedConsumptions: extra.planned ?? [{ ingredientId: 'g1', name: '鸡蛋', unit: '个', iconKey: null, imageUrl: null, plannedQty: 4, availableQty: 10 }],
});
const LIST = {
  deficitItems: [{ ingredientId: 'g2', name: '番茄', unit: 'kg', iconKey: null, imageUrl: null, storageZone: 'FRIDGE', defaultShelfLifeDays: 5, totalNeeded: 0.6, availableQty: 0.2, netMissingQty: 0.4 }],
  seasoningItems: [{ ingredientId: 'g3', name: '生抽', unit: '瓶', iconKey: null, imageUrl: null, stockStatus: 'OUT' }],
  manualItems: [],
  summary: { deficitCount: 1, seasoningCount: 1, manualCount: 0, totalNeededKinds: 2 },
};
const MENU = { kitchen: { id: 'k1', name: '小馆', chefStatus: 'OPEN', chefStatusNote: null }, categories: [], dishes: [{ id: 'd9', categoryId: 'c1', name: '凉拌黄瓜', coverUrl: null, cookMinutes: 5, defaultPaymentType: 'HUG', defaultPrice: 1, tasteOptions: ['少辣', '多醋'], isActive: true, ingredientCount: 1, stepCount: 1 }] };

/** 用内存里的订单表驱动替身：状态推进 / 加菜后 refresh 看到新数据 */
function installBackend(orders: Array<ReturnType<typeof order>>) {
  const byId = new Map(orders.map((o) => [o.id, { ...o }]));
  calls.orders.mockImplementation(async () => ({ items: [...byId.values()] }));
  calls.kitchenStatusV2.mockImplementation(async () => ({ id: 'k1', name: '小馆', chefStatus: 'OPEN', chefStatusNote: null, rescueDiscountMode: 'OFF', allowCoinDebt: false, expiryDigestHour: 7 }));
  calls.bills.mockImplementation(async () => ({ view: 'receivable', pendingSummary: {}, summary: {}, items: [], convertibleByDiner: null, receiptSummary: null, statuses: [] }));
  calls.chefViewV2.mockImplementation(async (id: string) => view(id, byId.get(id)!.status));
  calls.shoppingList.mockImplementation(async () => JSON.parse(JSON.stringify(LIST)));
  calls.menu.mockImplementation(async () => MENU);
  calls.updateOrderStatus.mockImplementation(async (id: string, status: string) => { byId.get(id)!.status = status; return { order: { id, status } }; });
  calls.addOrderItems.mockImplementation(async (id: string) => ({ order: { id } }));
  calls.checkout.mockImplementation(async () => ({ batches: [], seasoningUpdated: 0, manualBought: 0, list: LIST }));
  calls.updateOrderStatusWithDeduction.mockImplementation(async (id: string, status: string) => { byId.get(id)!.status = status; return { order: { id, status, inventoryDeducted: true }, deduction: { deductedDetails: [], shortfalls: [] } }; });
  return byId;
}

beforeEach(() => { vi.resetModules(); installWx(); vi.clearAllMocks(); });

describe('mp-22 大厨首页工作台：自动锁定 / 采购 / 加菜', () => {
  it('① 自动按 COOKING > PREPARING > PENDING 选中当前订单并拉 chefViewV2 + shoppingList；多单出胶囊可切换；无进行中订单显示待命卡', async () => {
    installBackend([order('p1', 'PENDING', '2026-12-18T01:00:00.000Z'), order('r1', 'PREPARING', '2026-12-18T02:00:00.000Z'), order('c1', 'COOKING', '2026-12-18T03:00:00.000Z')]);
    const page = await loadPage('pages/chef/orders/index');
    page.onShow();
    expect(page.getTabBar).toBeTypeOf('function'); // 原生 Tab 页：onShow 同步自定义 TabBar
    await tick();
    expect(calls.chefViewV2).toHaveBeenCalledTimes(1);
    expect(calls.chefViewV2).toHaveBeenCalledWith('c1');
    expect(calls.shoppingList).toHaveBeenCalledTimes(1);
    expect(page.data).toMatchObject({ activeId: 'c1', stage: 'COOKING', stageCn: '第 3 步 · 制作菜品', loading: false });
    expect(page.data.active.dinerNickname).toBe('小饭');
    expect(page.data.pills.map((p: any) => p.id)).toEqual(['c1', 'r1', 'p1']); // 同级按优先级排
    expect(page.data.segs[1].list).toHaveLength(2); // 进行中段 = 备菜中 + 烹饪中
    // 切到备菜中的那单：重拉 chefView，进入采购阶段，清单 = 买菜清单（缺口 + 调料）
    page.onSwitchActive(ev({ id: 'r1' }));
    await tick();
    expect(calls.chefViewV2).toHaveBeenLastCalledWith('r1');
    expect(page.data.stage).toBe('PREPARING');
    expect(page.data.buy.map((b: any) => [b.ingredientId, b.qty, b.isSeasoning, b.gapText])).toEqual([['g2', 0.4, false, '缺 0.4 kg'], ['g3', 0, true, '已缺货']]);
    // 切到待接单：阶段 1，待买清空
    page.onSwitchActive(ev({ id: 'p1' }));
    await tick();
    expect(page.data).toMatchObject({ stage: 'PENDING', buy: [] });
    expect(page.data.active.dishes[0]).toMatchObject({ name: '番茄炒蛋', quantity: 2, tasteText: '少辣', slotType: 'MEAT' });
    // 空态：没有待接 / 进行中订单
    installBackend([order('s1', 'SERVED', '2026-12-18T03:00:00.000Z')]);
    const idle = await loadPage('pages/chef/orders/index');
    idle.onShow();
    await tick();
    expect(idle.data).toMatchObject({ stage: '', activeId: '', active: null, pills: [] });
    expect(calls.chefViewV2).toHaveBeenCalledTimes(3); // 空态不拉详情
  });

  it('② 采购阶段：单项「已采购」按缺口量 + 默认保质期调 v2.checkout（防连点锁）；调料走 seasoningIngredientIds；「全部已采购」一次入库；临时加菜调 v104.addOrderItems', async () => {
    installBackend([order('r1', 'PREPARING', '2026-12-18T02:00:00.000Z')]);
    const page = await loadPage('pages/chef/orders/index');
    page.onShow();
    await tick();
    expect(page.data.stage).toBe('PREPARING');
    // 单项：在途时连点只发 1 次
    let release!: (v: unknown) => void;
    calls.checkout.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    void page.onBuyOne(ev({ id: 'g2' }));
    void page.onBuyOne(ev({ id: 'g2' }));
    page.onBuyAll();
    expect(calls.checkout).toHaveBeenCalledTimes(1);
    expect(calls.checkout).toHaveBeenCalledWith({ batchItems: [{ ingredientId: 'g2', actualBoughtQty: 0.4, shelfLifeDays: 5 }], seasoningIngredientIds: [] });
    expect(page.data.buy.find((b: any) => b.ingredientId === 'g2').buying).toBe(true);
    release({ batches: [], seasoningUpdated: 0, manualBought: 0, list: LIST });
    await tick();
    expect(page.data.buyLock).toBe('');
    expect(page.data.buy.every((b: any) => !b.buying)).toBe(true);
    expect(showToast).toHaveBeenLastCalledWith({ title: '「番茄」已入库', icon: 'success' });
    // 调料：只复位，不建批次
    await page.onBuyOne(ev({ id: 'g3' }));
    expect(calls.checkout).toHaveBeenLastCalledWith({ batchItems: [], seasoningIngredientIds: ['g3'] });
    // 全部已采购：一次请求带上两项
    await page.onBuyAll();
    expect(calls.checkout).toHaveBeenLastCalledWith({ batchItems: [{ ingredientId: 'g2', actualBoughtQty: 0.4, shelfLifeDays: 5 }], seasoningIngredientIds: ['g3'] });
    // 临时加菜：拉菜单 → 步进器 + 预设口味 → addOrderItems(activeId, items)，0 自由文本
    page.onOpenAdd();
    await tick();
    expect(calls.menu).toHaveBeenCalledTimes(1);
    expect(page.data).toMatchObject({ addOpen: true, addCount: 0, menuDishes: [{ id: 'd9', name: '凉拌黄瓜', quantity: 0 }] });
    await page.onAddSubmit();
    expect(calls.addOrderItems).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenLastCalledWith({ title: '先选要加的菜和份数', icon: 'none' });
    page.onAddPlus(ev({ id: 'd9' }));
    page.onAddPlus(ev({ id: 'd9' }));
    page.onAddMinus(ev({ id: 'd9' }));
    page.onAddTaste(ev({ id: 'd9', tag: '多醋' }));
    page.onAddTaste(ev({ id: 'd9', tag: '少辣' }));
    page.onAddTaste(ev({ id: 'd9', tag: '多醋' })); // 再点一次取消
    expect(page.data.addCount).toBe(1);
    expect(page.data.menuDishes[0].tasteChips).toEqual([{ tag: '少辣', on: true }, { tag: '多醋', on: false }]);
    await page.onAddSubmit();
    expect(calls.addOrderItems).toHaveBeenCalledTimes(1);
    expect(calls.addOrderItems).toHaveBeenCalledWith('r1', [{ dishId: 'd9', quantity: 1, tasteTags: ['少辣'] }]);
    expect(page.data).toMatchObject({ addOpen: false, addCount: 0, addSubmitting: false });
    expect(showToast).toHaveBeenLastCalledWith({ title: '已加 1 道菜', icon: 'success' });
  });

  it('③ PREPARING → COOKING 直接推进，不弹实耗确认；PENDING 接单后无缝进入采购阶段', async () => {
    const byId = installBackend([order('r1', 'PREPARING', '2026-12-18T02:00:00.000Z'), order('p1', 'PENDING', '2026-12-18T01:00:00.000Z')]);
    const page = await loadPage('pages/chef/orders/index');
    page.onShow();
    await tick();
    // 阶段 1：接单 → 刷新后仍是这单，进入阶段 2
    page.onSwitchActive(ev({ id: 'p1' }));
    await tick();
    expect(page.data.stage).toBe('PENDING');
    await page.onAccept();
    expect(calls.updateOrderStatus).toHaveBeenLastCalledWith('p1', 'PREPARING');
    expect(byId.get('p1')!.status).toBe('PREPARING');
    expect(page.data).toMatchObject({ stage: 'PREPARING', activeId: 'p1', advancing: false });
    // 阶段 2：开始做菜 → COOKING，不弹扣库
    page.onSwitchActive(ev({ id: 'r1' }));
    await tick();
    await page.onStartCooking();
    expect(calls.updateOrderStatus).toHaveBeenLastCalledWith('r1', 'COOKING');
    expect(calls.updateOrderStatusWithDeduction).not.toHaveBeenCalled();
    expect(page.data).toMatchObject({ stage: 'COOKING', fifoOpen: false, praiseOpen: false, activeId: 'r1' });
    // 连点锁：推进中再点不发第二次
    let release!: (v: unknown) => void;
    calls.updateOrderStatus.mockClear();
    calls.updateOrderStatus.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    const pending = page.onAccept();
    await page.onAccept();
    expect(calls.updateOrderStatus).toHaveBeenCalledTimes(1); // 推进在途：第二次被防连点挡住
    release({ order: { id: 'r1', status: 'PREPARING' } });
    await pending;
  });
});

describe('mp-22 制作待办 / 暖心表扬 / 实耗确认', () => {
  it('④ 制作阶段：勾选配料与步骤更新进度计数并写入 storage；重新加载不丢；上菜后清理', async () => {
    const byId = installBackend([order('c1', 'COOKING', '2026-12-18T03:00:00.000Z')]);
    const page = await loadPage('pages/chef/orders/index');
    page.onShow();
    await tick();
    expect(page.data.stage).toBe('COOKING');
    expect(page.data.totalCount).toBe(3); // 1 配料 + 2 步骤
    const g = page.data.cook[0].ingredients[0];
    const s1 = page.data.cook[0].steps[0];
    expect(page.data.cook[0].steps.map((x: any) => x.stepLabel)).toEqual(['第一步', '第二步']);
    page.onToggleCheck(ev({ key: g.key }));
    expect(page.data).toMatchObject({ doneCount: 1, totalCount: 3, progressPct: 33 });
    expect(page.data.cook[0].ingredients[0].checked).toBe(true);
    expect(storage.get('hk_cook_checks_c1')).toEqual([g.key]);
    page.onToggleCheck(ev({ key: s1.key }));
    expect(page.data).toMatchObject({ doneCount: 2, progressPct: 67 });
    expect(storage.get('hk_cook_checks_c1')).toEqual([g.key, s1.key]);
    page.onToggleCheck(ev({ key: s1.key })); // 再点取消
    expect(page.data.doneCount).toBe(1);
    expect(storage.get('hk_cook_checks_c1')).toEqual([g.key]);
    // 切后台再回来（onShow 重拉）：勾选态从 storage 恢复
    page.onShow();
    await tick();
    expect(page.data.cook[0].ingredients[0].checked).toBe(true);
    expect(page.data.doneCount).toBe(1);
    // 上菜后清理
    await page.serve();
    expect(byId.get('c1')!.status).toBe('SERVED');
    expect(storage.has('hk_cook_checks_c1')).toBe(false);
    expect(page.data).toMatchObject({ stage: '', activeId: '' });
  });

  it('⑤ COOKING 点「制作完毕」先开暖心表扬弹窗，再「去确认食材消耗」开实耗弹窗，− / ＋ 微调后按实耗提交；「暂不扣库存，直接上菜」不扣库', async () => {
    installBackend([order('c1', 'COOKING', '2026-12-18T03:00:00.000Z')]);
    const page = await loadPage('pages/chef/orders/index');
    page.onShow();
    await tick();
    page.onFinishCooking();
    expect(page.data).toMatchObject({ praiseOpen: true, praiseHasDeduct: true, fifoOpen: false });
    expect(page.data.praiseText).toMatch(/你真棒|辛苦啦|色香味俱全|谢谢大厨/);
    expect(page.data.praiseDishes).toEqual(['番茄炒蛋 ×2']);
    expect(calls.updateOrderStatusWithDeduction).not.toHaveBeenCalled(); // 先夸夸，不直接扣库
    page.onPraiseClose();
    expect(page.data.praiseOpen).toBe(false);
    // 去确认食材消耗 → 实耗弹窗（不是扣库）
    page.onFinishCooking();
    page.onPraiseDeduct();
    expect(page.data).toMatchObject({ praiseOpen: false, fifoOpen: true });
    const row = () => page.data.planned[0];
    expect(row().qtyText).toBe('4');
    page.onFifoPlus(ev({ id: 'g1' })); // 计划 4：步长 1
    expect(row().qtyText).toBe('5');
    page.onFifoPlus(ev({ id: 'g1' }));
    page.onFifoMinus(ev({ id: 'g1' }));
    page.onFifoMinus(ev({ id: 'g1' }));
    expect(row().qtyText).toBe('4');
    page.onFifoQty(ev({ id: 'g1' }, { value: '3.5' }));
    expect(row().qtyText).toBe('3.5');
    // 非法数字：不发请求并点出是哪一项
    page.onFifoQty(ev({ id: 'g1' }, { value: 'abc' }));
    await page.onFifoConfirm();
    expect(calls.updateOrderStatusWithDeduction).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenLastCalledWith({ title: '「鸡蛋」实耗要填 0 到 99999 之间的数', icon: 'none' });
    page.onFifoQty(ev({ id: 'g1' }, { value: '3.5' }));
    await page.onFifoConfirm();
    expect(calls.updateOrderStatusWithDeduction).toHaveBeenCalledTimes(1);
    expect(calls.updateOrderStatusWithDeduction).toHaveBeenCalledWith('c1', 'SERVED', [{ ingredientId: 'g1', qty: 3.5 }]);
    expect(calls.updateOrderStatus).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenLastCalledWith({ title: '开饭啦，库存已更新', icon: 'none' });
    expect(page.data).toMatchObject({ praiseOpen: false, fifoOpen: false, fifoSubmitting: false, advancing: false, stage: '' });
    // 跳过 = qty 0；全部跳过 / 全部恢复；返回回到表扬
    const again = await loadPage('pages/chef/orders/index');
    calls.updateOrderStatusWithDeduction.mockClear();
    calls.orders.mockImplementation(async () => ({ items: [order('c2', 'COOKING', '2026-12-18T03:00:00.000Z')] }));
    calls.chefViewV2.mockImplementation(async () => view('c2', 'COOKING', { planned: [{ ingredientId: 'g1', name: '鸡蛋', unit: '个', iconKey: null, imageUrl: null, plannedQty: 0.5, availableQty: 1 }, { ingredientId: 'g9', name: '盐', unit: 'g', iconKey: null, imageUrl: null, plannedQty: 300, availableQty: 1 }] }));
    again.onShow();
    await tick();
    again.onFinishCooking();
    again.onPraiseDeduct();
    expect(again.data.planned.map((r: any) => r.qtyText)).toEqual(['0.5', '300']);
    again.onFifoMinus(ev({ id: 'g1' })); // 零头步长 0.1
    expect(again.data.planned[0].qtyText).toBe('0.4');
    again.onFifoMinus(ev({ id: 'g9' })); // 300：步长 50
    expect(again.data.planned[1].qtyText).toBe('250');
    again.onFifoSkipAll();
    expect(again.data).toMatchObject({ fifoAllSkipped: true });
    expect(again.data.planned.every((r: any) => r.skipped)).toBe(true);
    again.onFifoSkipAll();
    expect(again.data.planned.every((r: any) => !r.skipped)).toBe(true);
    again.onFifoBack();
    expect(again.data).toMatchObject({ fifoOpen: false, praiseOpen: true });
    // 暂不扣库存，直接上菜：只推 SERVED，不走扣库
    await again.onPraiseServe();
    expect(calls.updateOrderStatus).toHaveBeenLastCalledWith('c2', 'SERVED');
    expect(calls.updateOrderStatusWithDeduction).not.toHaveBeenCalled();
    // 没有可扣配料：表扬弹窗只有「开饭啦」
    const plain = await loadPage('pages/chef/orders/index');
    calls.orders.mockImplementation(async () => ({ items: [order('c3', 'COOKING', '2026-12-18T03:00:00.000Z')] }));
    calls.chefViewV2.mockImplementation(async () => view('c3', 'COOKING', { planned: [] }));
    plain.onShow();
    await tick();
    plain.onFinishCooking();
    expect(plain.data).toMatchObject({ praiseOpen: true, praiseHasDeduct: false });
    await plain.onPraiseServe();
    expect(calls.updateOrderStatus).toHaveBeenLastCalledWith('c3', 'SERVED');
  });
});

describe('mp-22 返工第 2 轮：切单竞态 / 步骤图 URL / 加菜上限', () => {
  it('⑦ 切单时 chefViewV2 未回：旧单视图立即清空、弹层全关、activeLoading；期间推进 / 直接上菜 / 扣库 / 加菜 0 次请求；回包后恢复可操作', async () => {
    installBackend([order('c1', 'COOKING', '2026-12-18T03:00:00.000Z'), order('c2', 'COOKING', '2026-12-18T03:30:00.000Z')]);
    const page = await loadPage('pages/chef/orders/index');
    page.onShow();
    await tick();
    expect(page.data).toMatchObject({ activeId: 'c1', stage: 'COOKING', activeLoading: false });
    page.onFinishCooking();
    expect(page.data.praiseOpen).toBe(true); // 旧单表扬弹窗开着时切单
    let releaseB!: (v: unknown) => void;
    calls.chefViewV2.mockImplementationOnce(() => new Promise((r) => { releaseB = r; }));
    page.onSwitchActive(ev({ id: 'c2' }));
    expect(page.data).toMatchObject({ activeId: 'c2', activeLoading: true, active: null, stage: '', stageCn: '', cook: [], planned: [], buy: [], checks: {}, praiseOpen: false, fifoOpen: false, addOpen: false });
    vi.clearAllMocks();
    await page.onAccept();
    await page.onStartCooking();
    page.onFinishCooking();
    page.onPraiseDeduct();
    await page.onPraiseServe();
    await page.serve();
    await page.onFifoConfirm();
    page.onOpenAdd();
    await page.onAddSubmit();
    await tick();
    expect(calls.updateOrderStatus).toHaveBeenCalledTimes(0);
    expect(calls.updateOrderStatusWithDeduction).toHaveBeenCalledTimes(0);
    expect(calls.addOrderItems).toHaveBeenCalledTimes(0);
    expect(calls.menu).toHaveBeenCalledTimes(0);
    expect(page.data).toMatchObject({ activeLoading: true, active: null, praiseOpen: false, fifoOpen: false, addOpen: false, advancing: false });
    releaseB(view('c2', 'COOKING'));
    await tick();
    expect(page.data).toMatchObject({ activeLoading: false, stage: 'COOKING', activeId: 'c2' });
    expect(page.data.active.id).toBe('c2');
    await page.serve();
    expect(calls.updateOrderStatus).toHaveBeenCalledTimes(1);
    expect(calls.updateOrderStatus).toHaveBeenCalledWith('c2', 'SERVED');
  });

  it('⑧ 切单后又快速切回：更早那单的过期回包被丢弃，不覆盖当前单；详情拉失败时 activeLoading 也复位', async () => {
    installBackend([order('c1', 'COOKING', '2026-12-18T03:00:00.000Z'), order('r2', 'PREPARING', '2026-12-18T03:30:00.000Z')]);
    const page = await loadPage('pages/chef/orders/index');
    page.onShow();
    await tick();
    let releaseR2!: (v: unknown) => void;
    calls.chefViewV2.mockImplementationOnce(() => new Promise((r) => { releaseR2 = r; }));
    page.onSwitchActive(ev({ id: 'r2' }));
    page.onSwitchActive(ev({ id: 'c1' })); // r2 在途时切回 c1
    await tick();
    expect(page.data).toMatchObject({ activeId: 'c1', stage: 'COOKING', activeLoading: false });
    releaseR2(view('r2', 'PREPARING')); // 过期回包到达
    await tick();
    expect(page.data).toMatchObject({ activeId: 'c1', stage: 'COOKING', buy: [] });
    expect(page.data.active.id).toBe('c1');
    calls.chefViewV2.mockImplementationOnce(async () => { throw new Error('boom'); });
    page.onSwitchActive(ev({ id: 'r2' }));
    expect(page.data.activeLoading).toBe(true);
    await tick();
    expect(page.data).toMatchObject({ activeId: 'r2', activeLoading: false, wbError: true, active: null, stage: '' });
    await page.onStartCooking(); // 拉失败同样拦住写入
    expect(calls.updateOrderStatus).toHaveBeenCalledTimes(0);
    expect(showToast).toHaveBeenLastCalledWith({ title: '这一单的详情还在加载，稍等一下再点', icon: 'none' });
  });

  it('⑨ 制作步骤图经过 resolveMediaUrl，与订单详情一致；没有图时为空串不渲染', async () => {
    installBackend([order('c1', 'COOKING', '2026-12-18T03:00:00.000Z')]);
    calls.chefViewV2.mockImplementation(async () => view('c1', 'COOKING', { steps: [{ stepOrder: 1, instruction: '看图打蛋', imageUrl: '/uploads/2026-12/step.webp' }, { stepOrder: 2, instruction: '下锅', imageUrl: null }] }));
    const page = await loadPage('pages/chef/orders/index');
    page.onShow();
    await tick();
    const src = page.data.cook[0].steps[0].imgSrc;
    expect(src).toBe('https://xiaofan.store/api/v1/media//uploads/2026-12/step.webp');
    expect(src).not.toBe('/uploads/2026-12/step.webp');
    expect(page.data.cook[0].steps[1].imgSrc).toBe('');
  });

  it('⑩ 加菜上限：步进器封顶 20 可提交；手工改到 21 / 超 20 项 / 超 5 个口味在提交前被 Toast 拦截，不发 addOrderItems', async () => {
    installBackend([order('r1', 'PREPARING', '2026-12-18T02:00:00.000Z')]);
    const page = await loadPage('pages/chef/orders/index');
    page.onShow();
    await tick();
    page.onOpenAdd();
    await tick();
    for (let i = 0; i < 25; i++) page.onAddPlus(ev({ id: 'd9' }));
    expect(page.data.menuDishes[0].quantity).toBe(20);
    expect(page.data.addCount).toBe(20);
    await page.onAddSubmit();
    expect(calls.addOrderItems).toHaveBeenCalledTimes(1);
    expect(calls.addOrderItems).toHaveBeenCalledWith('r1', [{ dishId: 'd9', quantity: 20, tasteTags: [] }]);
    await tick();
    const chips = (n: number) => Array.from({ length: n }, (_, i) => ({ tag: `口味${i}`, on: true }));
    const dish = (i: string, quantity: number, tags = 0) => ({ id: i, name: `菜${i}`, coverUrl: null, quantity, tasteChips: chips(tags) });
    // 单项 21
    page.setData({ addOrderId: 'r1', menuDishes: [dish('a', 21)] });
    await page.onAddSubmit();
    expect(calls.addOrderItems).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenLastCalledWith({ title: '每道菜一次最多加 20 份', icon: 'none' });
    // 0 份（非正整数）
    page.setData({ addOrderId: 'r1', menuDishes: [dish('a', 0)] });
    await page.onAddSubmit();
    expect(showToast).toHaveBeenLastCalledWith({ title: '先选要加的菜和份数', icon: 'none' });
    // 21 项
    page.setData({ addOrderId: 'r1', menuDishes: Array.from({ length: 21 }, (_, i) => dish(String(i), 1)) });
    await page.onAddSubmit();
    expect(calls.addOrderItems).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenLastCalledWith({ title: '一次最多加 20 道菜', icon: 'none' });
    // 20 项正好放行
    page.setData({ addOrderId: 'r1', menuDishes: Array.from({ length: 20 }, (_, i) => dish(String(i), 1)) });
    await page.onAddSubmit();
    expect(calls.addOrderItems).toHaveBeenCalledTimes(2);
    await tick();
    // 6 个口味
    page.setData({ addOrderId: 'r1', menuDishes: [dish('a', 1, 6)] });
    await page.onAddSubmit();
    expect(calls.addOrderItems).toHaveBeenCalledTimes(2);
    expect(showToast).toHaveBeenLastCalledWith({ title: '每道菜最多选 5 个口味', icon: 'none' });
    page.setData({ addOrderId: 'r1', menuDishes: [dish('a', 1, 5)] });
    await page.onAddSubmit();
    expect(calls.addOrderItems).toHaveBeenCalledTimes(3);
    const wxml = readFileSync(MP('pages/chef/orders/index.wxml'), 'utf8');
    expect(wxml).toContain('加载本单详情中…');
    expect(wxml).toContain("item.quantity >= 20 ? 'off'");
  });
});

describe('mp-22 返工第 3 轮：切单 / 自动换单隔离加菜草稿', () => {
  it('⑪ 手动切单：A 单加菜弹窗里选好 2 份，切到 B 单后弹窗关闭、草稿清空；强行提交 0 次调用 addOrderItems；回到 A 单重新打开是空草稿且仍提交到 A', async () => {
    installBackend([order('rA', 'PREPARING', '2026-12-18T02:00:00.000Z'), order('rB', 'PREPARING', '2026-12-18T02:30:00.000Z')]);
    const page = await loadPage('pages/chef/orders/index');
    page.onShow();
    await tick();
    expect(page.data.activeId).toBe('rA');
    page.onOpenAdd();
    await tick();
    page.onAddPlus(ev({ id: 'd9' }));
    page.onAddPlus(ev({ id: 'd9' }));
    expect(page.data).toMatchObject({ addOpen: true, addCount: 2, addOrderId: 'rA', activeId: 'rA' });
    page.onSwitchActive(ev({ id: 'rB' }));
    expect(page.data).toMatchObject({ activeId: 'rB', addOpen: false, addOrderId: '', addCount: 0, praiseOpen: false, fifoOpen: false });
    expect(page.data.menuDishes).toEqual([]);
    vi.clearAllMocks();
    await tick();
    expect(page.data).toMatchObject({ activeId: 'rB', activeLoading: false }); // B 单详情已就位，只剩草稿失配这一道防线
    page.onAddPlus(ev({ id: 'd9' })); // 草稿已空，步进器无从下手
    await page.onAddSubmit();
    expect(calls.addOrderItems).toHaveBeenCalledTimes(0);
    page.onSwitchActive(ev({ id: 'rA' }));
    await tick();
    page.onOpenAdd();
    await tick();
    expect(page.data).toMatchObject({ addOpen: true, addCount: 0, addOrderId: 'rA' });
    expect(page.data.menuDishes.map((d: any) => d.quantity)).toEqual([0]); // 上一轮 2 份不带进来
    page.onAddPlus(ev({ id: 'd9' }));
    await page.onAddSubmit();
    expect(calls.addOrderItems).toHaveBeenCalledTimes(1);
    expect(calls.addOrderItems).toHaveBeenCalledWith('rA', [{ dishId: 'd9', quantity: 1, tasteTags: [] }]);
    expect(page.data).toMatchObject({ addOpen: false, addOrderId: '', addCount: 0, menuDishes: [] });
  });

  it('⑫ 自动换单：A 单加菜弹窗选好菜，refresh 后 A 已不在进行中而自动换到 B → 弹窗关、草稿空；强行提交 0 次调用 addOrderItems；同一单 refresh 不动草稿，手动关掉后同样提交不了', async () => {
    const byId = installBackend([order('rA', 'PREPARING', '2026-12-18T02:00:00.000Z'), order('rB', 'PREPARING', '2026-12-18T02:30:00.000Z')]);
    const page = await loadPage('pages/chef/orders/index');
    page.onShow();
    await tick();
    expect(page.data.activeId).toBe('rA');
    page.onOpenAdd();
    await tick();
    page.onAddPlus(ev({ id: 'd9' }));
    expect(page.data).toMatchObject({ addOpen: true, addCount: 1, addOrderId: 'rA' });
    byId.get('rA')!.status = 'SERVED'; // 别处（订单详情页 / 另一台设备）把 A 单上菜了
    await page.refresh();
    expect(page.data).toMatchObject({ activeId: 'rB', stage: 'PREPARING', addOpen: false, addOrderId: '', addCount: 0 });
    expect(page.data.menuDishes).toEqual([]);
    vi.clearAllMocks();
    await page.onAddSubmit();
    expect(calls.addOrderItems).toHaveBeenCalledTimes(0); // A 的草稿绝不写进 B
    page.onOpenAdd();
    await tick();
    page.onAddPlus(ev({ id: 'd9' }));
    await page.refresh();
    expect(page.data).toMatchObject({ activeId: 'rB', addOpen: true, addOrderId: 'rB', addCount: 1 });
    page.onAddClose();
    expect(page.data).toMatchObject({ addOpen: false, addOrderId: '', addCount: 0, menuDishes: [] });
    page.onAddPlus(ev({ id: 'd9' }));
    await page.onAddSubmit();
    expect(calls.addOrderItems).toHaveBeenCalledTimes(0);
  });
});

describe('mp-22 订单详情：实耗确认后移到 SERVED + 两行分排按钮', () => {
  it('PENDING → PREPARING → COOKING 直接推进不弹扣库；COOKING 推进先表扬，再去实耗弹窗微调确认', async () => {
    installBackend([order('p1', 'PENDING', '2026-12-18T01:00:00.000Z')]);
    const page = await loadPage('pages/chef/order-detail/index');
    page.onLoad({ id: 'p1' });
    page.onShow();
    await tick();
    expect(page.data.nextStatus).toBe('PREPARING');
    await page.onAdvance();
    expect(calls.updateOrderStatus).toHaveBeenLastCalledWith('p1', 'PREPARING');
    expect(page.data).toMatchObject({ fifoOpen: false, praiseOpen: false, nextStatus: 'COOKING' });
    await page.onAdvance(); // 开始做菜：开火前不再弹实耗确认
    expect(calls.updateOrderStatus).toHaveBeenLastCalledWith('p1', 'COOKING');
    expect(page.data).toMatchObject({ fifoOpen: false, praiseOpen: false, nextStatus: 'SERVED', nextLabel: '制作完毕 · 上菜' });
    expect(calls.updateOrderStatusWithDeduction).not.toHaveBeenCalled();
    // 制作完毕 → 表扬 → 去确认食材消耗 → − / ＋ → 确认消耗 · 开饭啦
    page.onAdvance();
    expect(page.data).toMatchObject({ praiseOpen: true, fifoOpen: false });
    expect(calls.updateOrderStatusWithDeduction).not.toHaveBeenCalled();
    page.onPraiseDeduct();
    expect(page.data).toMatchObject({ praiseOpen: false, fifoOpen: true });
    page.onFifoMinus(ev({ id: 'g1' }));
    page.onFifoMinus(ev({ id: 'g1' }));
    expect(page.data.planned[0].qtyText).toBe('2');
    await page.onFifoConfirm();
    expect(calls.updateOrderStatusWithDeduction).toHaveBeenCalledWith('p1', 'SERVED', [{ ingredientId: 'g1', qty: 2 }]);
    expect(page.data).toMatchObject({ fifoOpen: false, fifoSubmitting: false, submitting: false, nextStatus: '' });
    // 「暂不扣库存，直接上菜」在详情页同样只推 SERVED
    calls.orders.mockImplementation(async () => ({ items: [order('c7', 'COOKING', '2026-12-18T01:00:00.000Z')] }));
    calls.chefViewV2.mockImplementation(async () => view('c7', 'COOKING'));
    const other = await loadPage('pages/chef/order-detail/index');
    other.onLoad({ id: 'c7' });
    other.onShow();
    await tick();
    other.onAdvance();
    other.onPraiseDeduct();
    other.onFifoBack();
    expect(other.data).toMatchObject({ fifoOpen: false, praiseOpen: true });
    await other.onPraiseServe();
    expect(calls.updateOrderStatus).toHaveBeenLastCalledWith('c7', 'SERVED');
  });

  it('⑥ 静态：两页实耗确认底部都是「单行主按钮 + 次要行」结构，没有 3 个按钮挤同一行；表扬文案与按钮 0 Emoji；首页注册封面 / 食材徽章组件', () => {
    for (const p of ['pages/chef/orders', 'pages/chef/order-detail']) {
      const wxml = readFileSync(MP(`${p}/index.wxml`), 'utf8');
      const wxss = readFileSync(MP(`${p}/index.wxss`), 'utf8');
      const fifo = wxml.slice(wxml.indexOf('确认本次食材消耗'));
      const rows = fifo.match(/<view class="sheet-actions-row( sec)?">/g) ?? [];
      expect(rows, p).toEqual(['<view class="sheet-actions-row">', '<view class="sheet-actions-row sec">']);
      const row1 = fifo.slice(fifo.indexOf('<view class="sheet-actions-row">'), fifo.indexOf('<view class="sheet-actions-row sec">'));
      expect(row1.match(/<button\b/g)?.length, p).toBe(1);
      expect(row1).toContain('确认消耗 · 开饭啦');
      const row2 = fifo.slice(fifo.indexOf('<view class="sheet-actions-row sec">'));
      expect(row2.match(/<button\b/g)?.length, p).toBe(2);
      expect(row2).toContain('返回');
      expect(row2).toContain('全部跳过');
      expect(fifo).not.toContain('sheet-actions">'); // 实耗弹窗里旧的 3 按钮平排容器已删
      expect(wxss).toMatch(/\.sheet \.btn-main \{ width: 100%; height: 88rpx; line-height: 88rpx; border-radius: 20rpx; font-size: 30rpx;/);
      expect(wxss).toMatch(/\.sheet-actions-row \.btn-sec \{ flex: 1; height: 76rpx; line-height: 76rpx; border-radius: 18rpx; font-size: 26rpx;/);
      expect(fifo).toContain('bindtap="onFifoMinus">−</view>');
      expect(fifo).toContain('bindtap="onFifoPlus">＋</view>');
      expect(fifo).toContain('type="digit"');
      // 表扬弹窗：两行按钮（去确认食材消耗 / 暂不扣库存，直接上菜），0 个非白名单符号
      const praise = wxml.slice(wxml.indexOf('praise-badge'));
      expect(praise).toContain('去确认食材消耗');
      expect(praise).toContain('暂不扣库存，直接上菜');
      expect(wxml.replace(/[›‹✓×＋−●▲▼→⋯·]/g, '')).not.toMatch(/[\u2190-\u2BFF\uFE0F\u200D]/);
    }
    const json = JSON.parse(readFileSync(MP('pages/chef/orders/index.json'), 'utf8'));
    expect(json.usingComponents).toEqual({ 'dish-cover': '/components/dish-cover/index', 'ingredient-badge': '/components/ingredient-badge/index' });
    const wxml = readFileSync(MP('pages/chef/orders/index.wxml'), 'utf8');
    expect(wxml).not.toContain('<hk-tab-bar');
    expect(wxml).toContain('bindtap="onAccept">');
    expect(wxml).toContain('接单 · 去备料');
    expect(wxml).toContain('买齐了 · 开始做菜');
    expect(wxml).toContain('制作完毕 · 上菜！');
    expect(wxml).toContain('全部已采购（');
    expect(wxml).toContain('＋ 临时加道菜');
    expect(wxml).toContain('厨房现在很安静，等家人点菜开饭吧');
    expect(wxml).toContain('食材都齐啦，随时可以开始做菜');
    expect(wxml).toContain('全部步骤已完成，可以上菜啦');
    expect(readFileSync(MP('pages/chef/orders/index.wxss'), 'utf8')).toMatch(/\.mask \{[^}]*z-index: 200/);
    // 营业牌默认收起、切单弹层替代横滑胶囊、全局 button.btn 覆盖微信 v2 默认 184px
    expect(wxml).toContain('boardOpen');
    expect(wxml).not.toContain('class="pills"');
    expect(wxml).toContain('切换当前处理的订单');
    const appWxss = readFileSync(MP('app.wxss'), 'utf8');
    expect(appWxss).toMatch(/button\.btn:not\(\[size="mini"\]\)[\s\S]*width:\s*100%/);
    expect(appWxss).toMatch(/button\.btn:not\(\[size="mini"\]\)[\s\S]*display:\s*flex/);
  });

  it('⑬ 营业牌默认收起，点开切换状态后自动收起；多单支持 ‹ / › 步进切换与竖向切单弹层', async () => {
    installBackend([order('c1', 'COOKING', '2026-12-18T03:00:00.000Z'), order('r2', 'PREPARING', '2026-12-18T03:30:00.000Z')]);
    calls.setChefStatus.mockResolvedValue({ chefStatus: 'TIRED_QUICK_ONLY' });
    const page = await loadPage('pages/chef/orders/index');
    page.onShow();
    await tick();
    expect(page.data.boardOpen).toBe(false);
    page.onToggleBoard();
    expect(page.data.boardOpen).toBe(true);
    page.onBoardPick(ev({ key: 'TIRED_QUICK_ONLY' }));
    await tick();
    expect(calls.setChefStatus).toHaveBeenCalledWith({ chefStatus: 'TIRED_QUICK_ONLY' });
    expect(page.data.boardOpen).toBe(false);
    expect(page.data.activeIndex).toBe(0);
    page.onOpenSwitcher();
    expect(page.data.switcherOpen).toBe(true);
    page.onStepActive(ev({ dir: 1 }));
    await tick();
    expect(page.data.activeId).toBe('r2');
    expect(page.data.activeIndex).toBe(1);
    expect(page.data.switcherOpen).toBe(false);
  });

  it('⑭ 营业牌点「罢工甩锅」保存 STRIKE_SWAP 后自动切回食客视角并跳食客首页', async () => {
    installBackend([order('c1', 'COOKING', '2026-12-18T03:00:00.000Z')]);
    calls.setChefStatus.mockResolvedValue({ chefStatus: 'STRIKE_SWAP' });
    calls.switchRole.mockResolvedValue({ token: 'tok-diner', currentRole: 'DINER', kitchenId: 'k1' });
    const page = await loadPage('pages/chef/orders/index');
    page.onShow();
    await tick();
    page.onBoardPick(ev({ key: 'STRIKE_SWAP' }));
    await tick();
    expect(calls.setChefStatus).toHaveBeenCalledWith({ chefStatus: 'STRIKE_SWAP' });
    expect(calls.switchRole).toHaveBeenCalledWith('DINER');
    expect(calls.setToken).toHaveBeenCalledWith('tok-diner');
    expect(calls.setRole).toHaveBeenCalledWith('DINER');
    expect(calls.goRoleHome).toHaveBeenCalledWith('DINER');
  });
});
