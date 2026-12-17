/**
 * v2-02 小程序账单页守卫：合成 / 拆分 / 部分核销的防连点锁、「我欠 TA 的」只读、小票无欠账时优雅 Toast。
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
  PAYMENT_LABEL: { COIN: '金币', HUG: '拥抱', KISS: '亲吻', SLEEP: '睡觉' },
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
  const page: any = { ...pageOptions, data: JSON.parse(JSON.stringify(pageOptions.data)), setData(this: any, p: Record<string, unknown>) { Object.assign(this.data, p); } };
  return page;
}
const row = (p: Record<string, unknown>) => ({ id: 'b1', dinerId: 'd1', who: '小饭', dishSummary: '', paymentText: '亲吻', amountText: '2', statusText: '待核销', status: 'PENDING', remark: null, timeText: '', pending: true, showBox: true, checked: false, busy: false, canSplit: true, canPartial: true, amount: 2, paymentType: 'KISS', ...p });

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
    expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ title: '合成成功 😘' }));
  });

  it('取消确认框 → 不发任何请求', async () => {
    const page = await loadPage();
    page.setData({ view: 'receivable', convertible: [{ dinerId: 'd1', nickname: '小饭', canHug: true }] });
    showModal.mockImplementation((o: any) => o.success({ cancel: true }));
    await page.onMerge({ currentTarget: { dataset: { dinerId: 'd1', fromType: 'HUG', nickname: '小饭' } } } as never);
    expect(calls.convert).not.toHaveBeenCalled();
  });

  it('「我欠 TA 的」只读：onMerge / onBillMore / onReceipt 全部不发请求', async () => {
    const page = await loadPage();
    page.setData({ view: 'payable', items: [row({})], convertible: [{ dinerId: 'd1', canHug: true }] });
    showModal.mockImplementation((o: any) => o.success({ confirm: true }));
    await page.onMerge({ currentTarget: { dataset: { dinerId: 'd1', fromType: 'HUG', nickname: '小饭' } } } as never);
    page.onBillMore({ currentTarget: { dataset: { id: 'b1' } } } as never);
    await page.onReceipt();
    expect(calls.convert).not.toHaveBeenCalled();
    expect(showActionSheet).not.toHaveBeenCalled();
    expect(calls.bills).not.toHaveBeenCalled();
  });

  it('拆分与部分核销走 POST /bills/convert 的正确 action；部分核销数量被夹在 [1, max]', async () => {
    const page = await loadPage();
    calls.convert.mockResolvedValue({});
    calls.bills.mockResolvedValue({ view: 'receivable', pendingSummary: {}, summary: {}, items: [], convertibleByDiner: [], receiptSummary: null });
    showModal.mockImplementation((o: any) => o.success({ confirm: true }));
    page.setData({ view: 'receivable', items: [row({})] });
    page.onBillMore({ currentTarget: { dataset: { id: 'b1' } } } as never);
    expect(showActionSheet).toHaveBeenCalledWith(expect.objectContaining({ itemList: ['向下拆分（1 → 3）', '部分核销（共 2 个）'] }));
    await page.splitBill(page.data.items[0]);
    expect(calls.convert).toHaveBeenCalledWith({ action: 'SPLIT_DOWN', billId: 'b1' });
    page.setData({ view: 'receivable', items: [row({})] });
    page.openPartial(page.data.items[0]);
    expect(page.data.partial).toMatchObject({ open: true, billId: 'b1', max: 1, value: 1 });
    page.onPartialChange({ detail: { value: 9 } });
    await page.onPartialConfirm();
    expect(calls.convert).toHaveBeenLastCalledWith({ action: 'PARTIAL_COMPLETE', billId: 'b1', completeAmount: 1 });
  });

  it('无欠账时点「生成催账小票」→ Toast「TA 目前不欠账啦」，不打开弹窗', async () => {
    const page = await loadPage();
    page.setData({ view: 'receivable', items: [row({ status: 'COMPLETED', pending: false })] });
    await page.onReceipt();
    expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'TA 目前不欠账啦' }));
    expect(page.data.receiptOpen).toBe(false);
    expect(calls.bills).not.toHaveBeenCalled();
  });
});
