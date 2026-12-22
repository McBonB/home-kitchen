/**
 * v2-02 小程序账单页守卫：合成 / 拆分 / 收下一部分的防连点锁、「我的心意」只读；mp-21 后小票已删干净。
 * 页面用变量路径动态 import（TS 不跟进类型，避免把 miniprogram/ 拉进 server 的 tsc 范围）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const calls = { convert: vi.fn(), bills: vi.fn(), updateStatus: vi.fn() };
vi.mock('../../miniprogram/services/api', () => ({
  ApiError: class ApiError extends Error {},
  v104: {
    convertBills: calls.convert,
    bills: calls.bills,
    updateBillStatus: calls.updateStatus,
  },
  api: {},
  PAYMENT_LABEL: { COIN: '金币', HUG: '拥抱', KISS: '亲吻', SLEEP: '哄睡' },
  setRole: vi.fn(),
  setToken: vi.fn(),
  goRoleHome: vi.fn(),
}));

let pageOptions: any;
let showToast: ReturnType<typeof vi.fn>;
let showModal: ReturnType<typeof vi.fn>;
let showActionSheet: ReturnType<typeof vi.fn>;

function installWx() {
  showToast = vi.fn();
  showModal = vi.fn((_o: unknown) => undefined);
  showActionSheet = vi.fn((_o: unknown) => undefined);
  (globalThis as any).wx = { showToast, showModal, showActionSheet, stopPullDownRefresh: vi.fn(), getStorageSync: () => undefined };
  (globalThis as any).Page = (opts: any) => { pageOptions = opts; };
}
async function loadPage() {
  pageOptions = undefined;
  const path = '../../miniprogram/pages/chef/bills/index';
  await import(path);
  // 与微信 setData 语义一致：支持 'a.b' / 'a[0].b' 点路径（真实 setData 会按路径写入嵌套对象）
  const setPath = (obj: any, path: string, v: unknown) => {
    const keys = path.replace(/\[(\d+)\]/g, '.$1').split('.');
    let o = obj;
    for (let i = 0; i < keys.length - 1; i++) {
      if (o[keys[i]] === undefined || o[keys[i]] === null) o[keys[i]] = /^\d+$/.test(keys[i + 1]) ? [] : {};
      o = o[keys[i]];
    }
    o[keys[keys.length - 1]] = v;
  };
  const page: any = {
    ...pageOptions,
    data: JSON.parse(JSON.stringify(pageOptions.data)),
    setData(this: any, p: Record<string, unknown>) {
      for (const [k, v] of Object.entries(p)) {
        if (k.includes('.')) setPath(this.data, k, v);
        else this.data[k] = v;
      }
    },
  };
  return page;
}
/** 服务端 GET /bills 行（含 v2-02 canSplit / canPartialComplete / convertLockedReason） */
const row = (p: Record<string, unknown>) => ({ id: 'b1', orderId: null, dinerId: 'd1', dinerNickname: '小饭', creditorChefId: 'me', creditorChefNickname: '我', dishSummary: '', paymentType: 'KISS', amount: 2, status: 'PENDING', remark: null, createdAt: '2026-12-18T04:00:00.000Z', completedAt: null, canVerify: true, canUnverify: false, canSplit: true, canPartialComplete: true, convertLockedReason: null, ...p });

beforeEach(() => { vi.resetModules(); installWx(); vi.clearAllMocks(); });
afterEach(() => { vi.useRealTimers(); });

describe('v2-02 账单页守卫', () => {
  it('onMerge：确认后只发一次 convert；处理中再次点击被锁；payload 与接口契约一致', async () => {
    const page = await loadPage();
    page.setData({ view: 'receivable', convertible: [{ dinerId: 'd1', nickname: '小饭', canHug: true, canKiss: false, hugCount: 3, kissCount: 0, equivalentText: '折合 1 亲吻' }] });
    let release!: (v: unknown) => void;
    calls.convert.mockReturnValue(new Promise((r) => { release = r; }));
    calls.bills.mockResolvedValue({ view: 'receivable', pendingSummary: {}, summary: {}, items: [], convertibleByDiner: [], receiptSummary: null });
    showModal.mockImplementation((o: any) => o.success({ confirm: true }));
    const ev = { currentTarget: { dataset: { dinerId: 'd1', fromType: 'HUG', nickname: '小饭' } } } as never;
    const p1 = page.onMerge(ev);
    const p2 = page.onMerge(ev); // 连点：第一次还在弹确认框时就再点 → 被 converting 锁拦住
    await p2;
    for (let i = 0; i < 5; i++) await Promise.resolve(); // 让确认框回调 → 发请求
    expect(page.data.converting).toBe('d1:HUG'); // 请求处理中仍上锁
    expect(showModal).toHaveBeenCalledTimes(1);
    expect(calls.convert).toHaveBeenCalledTimes(1);
    release({});
    await p1;
    expect(page.data.converting).toBe('');
    expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ title: '合成成功' }));
  });

  it('取消确认框 → 不发任何请求', async () => {
    const page = await loadPage();
    page.setData({ view: 'receivable', convertible: [{ dinerId: 'd1', nickname: '小饭', canHug: true }] });
    showModal.mockImplementation((o: any) => o.success({ cancel: true }));
    await page.onMerge({ currentTarget: { dataset: { dinerId: 'd1', fromType: 'HUG', nickname: '小饭' } } } as never);
    expect(calls.convert).not.toHaveBeenCalled();
  });

  it('「我的心意」只读：onMerge / onBillMore 全部不发请求，且页面上没有 onReceipt', async () => {
    const page = await loadPage();
    page.apply({ view: 'payable', pendingSummary: {}, summary: {}, items: [row({})], convertibleByDiner: [{ dinerId: 'd1', canHug: true }], receiptSummary: null });
    page.setData({ view: 'payable' });
    showModal.mockImplementation((o: any) => o.success({ confirm: true }));
    await page.onMerge({ currentTarget: { dataset: { dinerId: 'd1', fromType: 'HUG', nickname: '小饭' } } } as never);
    page.onBillMore({ currentTarget: { dataset: { id: 'b1' } } } as never);
    expect(page.onReceipt).toBeUndefined();
    expect(calls.convert).not.toHaveBeenCalled();
    expect(showActionSheet).not.toHaveBeenCalled();
    expect(calls.bills).not.toHaveBeenCalled();
  });

  it('拆分与收下一部分走 POST /bills/convert 的正确 action；部分核销数量被夹在 [1, max]', async () => {
    const page = await loadPage();
    calls.convert.mockResolvedValue({});
    calls.bills.mockResolvedValue({ view: 'receivable', pendingSummary: {}, summary: {}, items: [], convertibleByDiner: [], receiptSummary: null });
    showModal.mockImplementation((o: any) => o.success({ confirm: true }));
    page.apply({ view: 'receivable', pendingSummary: {}, summary: {}, items: [row({})], convertibleByDiner: [], receiptSummary: null });
    page.onBillMore({ currentTarget: { dataset: { id: 'b1' } } } as never);
    expect(showActionSheet).toHaveBeenCalledWith(expect.objectContaining({ itemList: ['向下拆分（1 → 3）', '收下一部分（共 2 个）'] }));
    await page.splitBill(page.data.items[0]);
    expect(calls.convert).toHaveBeenCalledWith({ action: 'SPLIT_DOWN', billId: 'b1' });
    page.apply({ view: 'receivable', pendingSummary: {}, summary: {}, items: [row({})], convertibleByDiner: [], receiptSummary: null });
    page.openPartial(page.data.items[0]);
    expect(page.data.partial).toMatchObject({ open: true, billId: 'b1', max: 1, value: 1 });
    page.onPartialChange({ detail: { value: 9 } });
    expect(page.data.partial.value).toBe(9); // 点路径真实写入后，夹值发生在 onPartialConfirm，而非 setData 桩丢字段
    await page.onPartialConfirm();
    expect(calls.convert).toHaveBeenLastCalledWith({ action: 'PARTIAL_COMPLETE', billId: 'b1', completeAmount: 1 });
  });

  it('每条账单渲染数量 + 单位（如「4 拥抱」），且 index.wxml 实际引用 amountText', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const wxml = readFileSync(resolve(__dirname, '../../miniprogram/pages/chef/bills/index.wxml'), 'utf8');
    const page = await loadPage();
    const items = [
      row({ id: 'h4', paymentType: 'HUG', amount: 4, canSplit: false, canPartialComplete: true }),
      row({ id: 'k2', paymentType: 'KISS', amount: 2 }),
      row({ id: 's1', paymentType: 'SLEEP', amount: 1 }),
    ];
    page.apply({ view: 'receivable', pendingSummary: {}, summary: {}, items, convertibleByDiner: [], receiptSummary: null });
    expect(page.data.items.map((r: any) => r.amountText)).toEqual(['4 拥抱', '2 亲吻', '1 哄睡']);
    expect(page.data.items[1].paymentText).toBe('亲吻');
    expect(page.data.items[0].canPartial).toBe(true);
    expect(page.data.items[0].canSplit).toBe(false);
    // 模板必须真的把数量 + 单位画出来（而不是只显示类型名）
    expect(wxml).toMatch(/<text class="bill-pay">\{\{item\.amountText\}\}<\/text>/);
    expect(wxml).not.toMatch(/<text class="bill-pay">\{\{item\.paymentText\}\}<\/text>/);
  });

  it('换算可用性以服务端为准：订单未锁定（convertLockedReason）→ 不给「更多」菜单并显示锁定原因；payable 视角一律只读', async () => {
    const page = await loadPage();
    const locked = '订单进入烹饪中或已开饭后才可合成/拆分/部分核销账单';
    page.apply({ view: 'receivable', pendingSummary: {}, summary: {}, items: [row({ paymentType: 'SLEEP', amount: 3, canSplit: false, canPartialComplete: false, convertLockedReason: locked })], convertibleByDiner: [], receiptSummary: null });
    // mp-23 返工：服务端锁定提示里的冷词在展示前暖化
    expect(page.data.items[0]).toMatchObject({ canSplit: false, canPartial: false, convertLockedReason: '订单进入烹饪中或已开饭后才可合成/拆分/收下一部分心意', showBox: true });
    expect(page.data.items[0].convertLockedReason).not.toMatch(/核销/);
    page.onBillMore({ currentTarget: { dataset: { id: 'b1' } } } as never);
    expect(showActionSheet).not.toHaveBeenCalled();
    page.setData({ view: 'payable' });
    page.apply({ view: 'payable', pendingSummary: {}, summary: {}, items: [row({ canSplit: true, canPartialComplete: true, convertLockedReason: locked })], convertibleByDiner: null, receiptSummary: null });
    expect(page.data.items[0]).toMatchObject({ canSplit: false, canPartial: false, convertLockedReason: null });
    // 已锁定：菜单与入口都给
    page.apply({ view: 'receivable', pendingSummary: {}, summary: {}, items: [row({})], convertibleByDiner: [], receiptSummary: null });
    expect(page.data.items[0]).toMatchObject({ canSplit: true, canPartial: true, convertLockedReason: null });
  });

  it('mp-23：温暖文案落地——大厨账单 / 食客我的 / 食客订单 0 处「欠我 / 我欠 / 欠账 / 核销 / 收账」，新口径都在', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const read = (rel: string) => readFileSync(resolve(__dirname, '../../miniprogram/pages', rel), 'utf8');
    for (const rel of ['chef/bills/index.wxml', 'chef/bills/index.ts', 'chef/bills/index.json', 'diner/mine/index.wxml', 'diner/mine/index.ts', 'diner/order/index.wxml', 'diner/order/index.ts']) {
      expect(read(rel), rel).not.toMatch(/欠我|我欠|欠账|核销|收账|赊账/);
    }
    const bills = read('chef/bills/index.wxml');
    expect(bills).toContain('data-view="receivable" bindtap="onView">TA 的心意<');
    expect(bills).toContain('data-view="payable" bindtap="onView">我的心意<');
    expect(bills).toContain('换个心意（3 : 1，总额不变）');
    expect(bills).toContain('拥抱 3 → 亲吻 1');
    expect(bills).toContain('亲吻 3 → 哄睡 1');
    expect(bills).toContain("'来自' : '送给'");
    expect(read('chef/bills/index.json')).toContain('"navigationBarTitleText": "心意账单"');
    expect(read('diner/mine/index.wxml')).toContain('<view class="title">我的心意</view>');
    expect(read('diner/mine/index.wxml')).toContain('<text class="muted">由大厨确认收下</text>');
    expect(read('diner/order/index.ts')).toContain('`待送出心意：${');
    expect(read('diner/order/index.ts')).toContain("'心意都送完啦'");
    expect(read('diner/order/index.ts')).toContain('本单待收下的心意也会一并取消。');
    // 展示层真的走了 fmtBillRemark：服务端回英文枚举备注，页面行里已是中文
    const page = await loadPage();
    page.apply({ view: 'receivable', pendingSummary: {}, summary: {}, items: [row({ remark: '下单折算：1 SLEEP × 1 → 3 KISS' })], convertibleByDiner: [], receiptSummary: null });
    expect(page.data.items[0].remark).toBe('下单折算：1 哄睡 × 1 → 3 亲吻');
    page.apply({ view: 'receivable', pendingSummary: {}, summary: {}, items: [row({ remark: null })], convertibleByDiner: [], receiptSummary: null });
    expect(page.data.items[0].remark).toBe('');
  });

  it('mp-23 返工：服务端动态备注 / 锁定提示里的「核销」不会透传到 page.data.items', async () => {
    const page = await loadPage();
    const locked = '订单进入烹饪中或已开饭后才可合成/拆分/部分核销账单';
    page.apply({
      view: 'receivable', pendingSummary: {}, summary: {}, convertibleByDiner: [], receiptSummary: null,
      items: [
        row({ id: 'r1', remark: '原单 3 亲吻，部分核销 1', canSplit: false, canPartialComplete: false, convertLockedReason: locked }),
        row({ id: 'r2', remark: '下单折算：1 SLEEP × 1 → 3 KISS', canSplit: true, canPartialComplete: true, convertLockedReason: '' }),
        row({ id: 'r3', remark: null, canSplit: false, canPartialComplete: false, convertLockedReason: '   ' }),
      ],
    });
    expect(page.data.items[0]).toMatchObject({ remark: '原单 3 亲吻，收下一部分 1', convertLockedReason: '订单进入烹饪中或已开饭后才可合成/拆分/收下一部分心意' });
    expect(page.data.items[1]).toMatchObject({ remark: '下单折算：1 哄睡 × 1 → 3 亲吻', convertLockedReason: null });
    expect(page.data.items[2]).toMatchObject({ remark: '', convertLockedReason: null }); // 空白提示按 null 不渲染
    for (const r of page.data.items) {
      expect(`${r.remark} ${r.convertLockedReason ?? ''}`).not.toMatch(/核销|欠账|赊账|收账/);
    }
  });

  it('mp-21：小票已删干净——index.wxml 不含 receiptCanvas / onReceipt / <canvas>，页面不挂 onReceipt', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const wxml = readFileSync(resolve(__dirname, '../../miniprogram/pages/chef/bills/index.wxml'), 'utf8');
    expect(wxml).not.toMatch(/receiptCanvas|onReceipt|<canvas/);
    const page = await loadPage();
    expect(page.onReceipt).toBeUndefined();
    expect(page.data.receiptOpen).toBeUndefined();
  });
});
