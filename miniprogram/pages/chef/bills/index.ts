import { v104, api, type BillsView, type CustomerBillView, type ConvertibleDiner, type ConvertBillsPayload, setRole, setToken, goRoleHome } from '../../../services/api';
import { BILL_STATUS_LABEL, fmtTime, summaryRows, PAYMENT_EMOJI } from '../../../services/fmt';
import { PAYMENT_LABEL } from '../../../services/api';
import { Role } from '../../../shared/constants';
import { renderReceiptToTempFile, saveReceiptToAlbum, shareReceiptImage, type ReceiptPayload, type ReceiptPaymentType } from '../../../services/receipt-canvas';

type View = 'receivable' | 'payable';

interface BillRow {
  id: string;
  dinerId: string;
  who: string;
  dishSummary: string;
  paymentText: string;
  /** 「1 睡觉」这类大字 */
  amountText: string;
  statusText: string;
  status: string;
  remark: string | null;
  timeText: string;
  pending: boolean;
  /** 只有「TA 欠我的」里 PENDING / COMPLETED 且后端 canVerify / canUnverify 的才显示勾选框 */
  showBox: boolean;
  checked: boolean;
  busy: boolean;
  /** 向下拆分：服务端 canSplit（PENDING + 已锁定 + KISS / SLEEP） */
  canSplit: boolean;
  /** 部分核销：服务端 canPartialComplete（PENDING + 已锁定 + amount >= 2） */
  canPartial: boolean;
  /** 订单尚未烹饪 / 已开饭 → 服务端给出的不可换算原因（提示用） */
  convertLockedReason: string | null;
  amount: number;
  paymentType: string;
}
interface SummaryRow {
  key: string;
  emoji: string;
  label: string;
  value: number;
}
interface ConvertibleRow {
  dinerId: string;
  nickname: string;
  canHug: boolean;
  canKiss: boolean;
  hugCount: number;
  kissCount: number;
  equivalentText: string;
}

/** v2-02 服务端换算可用性字段（GET /bills 返回；与 POST /bills/convert 的换算锁一致，页面不再自行推导） */
type BillWithConvertFlags = CustomerBillView & { canSplit?: boolean; canPartialComplete?: boolean; convertLockedReason?: string | null };

function decorate(b: BillWithConvertFlags, view: View): BillRow {
  const pending = b.status === 'PENDING';
  const completed = b.status === 'COMPLETED';
  const showBox = view === 'receivable' && (pending || completed) && (b.canVerify || b.canUnverify);
  // 以服务端为准：仅已锁定（无订单 / 订单 COOKING、SERVED）的待核销亲密账单才给「更多」菜单
  const canSplit = view === 'receivable' && pending && b.canSplit === true;
  const canPartial = view === 'receivable' && pending && b.canPartialComplete === true;
  const convertLockedReason = view === 'receivable' && pending && !canSplit && !canPartial ? b.convertLockedReason ?? null : null;
  return {
    id: b.id,
    dinerId: b.dinerId,
    who: view === 'receivable' ? b.dinerNickname : b.creditorChefNickname ?? '待接单',
    dishSummary: b.dishSummary,
    paymentText: PAYMENT_LABEL[b.paymentType] ?? b.paymentType,
    amountText: `${b.amount} ${PAYMENT_LABEL[b.paymentType] ?? b.paymentType}`,
    statusText: BILL_STATUS_LABEL[b.status] ?? b.status,
    status: b.status,
    remark: b.remark,
    timeText: fmtTime(b.createdAt),
    pending,
    showBox,
    checked: showBox && completed,
    busy: false,
    canSplit,
    canPartial,
    convertLockedReason,
    amount: b.amount,
    paymentType: b.paymentType,
  };
}

function toSummaryRows(summary: Record<string, number>): SummaryRow[] {
  return summaryRows(summary).map((r) => ({ ...r, emoji: PAYMENT_EMOJI[r.key] ?? '', label: PAYMENT_LABEL[r.key] ?? r.key }));
}

function toConvertible(list: ConvertibleDiner[] | null): ConvertibleRow[] {
  return (list ?? []).map((c) => ({
    dinerId: c.dinerId,
    nickname: c.nickname,
    canHug: c.canMergeHugToKiss,
    canKiss: c.canMergeKissToSleep,
    hugCount: c.hug,
    kissCount: c.kiss,
    equivalentText: c.equivalentText,
  }));
}

/** 把后端 receiptSummary 拼成小票绘制入参（只做展示层整理，不重复算任何业务规则）。 */
function toReceiptPayload(res: BillsView): ReceiptPayload | null {
  const s = res.receiptSummary;
  if (!s || s.diners.length === 0) return null;
  return {
    kitchenName: s.kitchenName,
    dateText: fmtDate(s.exportedAt),
    equivalentText: s.equivalentText,
    diners: s.diners.map((d) => ({
      nickname: d.nickname,
      hug: d.hug,
      kiss: d.kiss,
      sleep: d.sleep,
      equivalentText: d.equivalentText,
      lines: d.lines.map((l) => ({ paymentType: l.paymentType as ReceiptPaymentType, amount: l.amount, dishSummary: l.dishSummary, timeText: fmtTime(l.createdAt) })),
    })),
  };
}

function fmtDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => (n < 10 ? `0${n}` : String(n));
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function confirm(title: string, content: string, confirmText = '确定'): Promise<boolean> {
  return new Promise((resolve) => {
    wx.showModal({ title, content, confirmText, success: (r) => resolve(!!r.confirm), fail: () => resolve(false) });
  });
}

/**
 * 大厨「账单」（非原生 Tab 页，内嵌 <hk-tab-bar>；绝不能裸调 this.getTabBar()）：
 * 「TA 欠我的（可核销）」/「我欠 TA 的（只读）」双视角 + 四维未完成欠账汇总 + 明细。
 * v2-02：3:1 一键合成（🤗×3 → 😘 / 😘×3 → 😴）、向下拆分、部分核销、🧾 复古热敏小票催账图。
 * 所有写操作只走后端 POST /bills/convert，防自销账由后端 403 铁律兜底；「我欠 TA 的」视图没有任何操作按钮。
 */
Page({
  data: {
    view: 'receivable' as View,
    summaryRows: [] as SummaryRow[],
    pendingTotal: 0,
    items: [] as BillRow[],
    loading: true,
    switching: false,
    /** 一键合成区（仅 receivable） */
    convertible: [] as ConvertibleRow[],
    converting: '' as string,
    /** 🧾 小票预览弹窗 */
    receiptOpen: false,
    receiptImg: '',
    receiptBusy: false,
    receiptSaving: false,
    receiptSharing: false,
    /** 部分核销选数量弹窗 */
    partial: { open: false, billId: '', label: '', max: 2, value: 1, busy: false },
  },

  onShow() {
    // 本页不在 app.json tabBar.list 里，页面实例上没有 getTabBar：只同步内嵌底部栏
    const tabbar = this.selectComponent('#tabbar') as unknown as { init: () => void } | null;
    tabbar?.init();
    void this.refresh();
  },
  onPullDownRefresh() {
    void this.refresh().finally(() => wx.stopPullDownRefresh());
  },
  apply(res: BillsView) {
    const view = res.view;
    const rows = toSummaryRows(res.pendingSummary);
    this.setData({
      summaryRows: rows,
      pendingTotal: rows.reduce((s, r) => s + r.value, 0),
      items: res.items.map((b) => decorate(b, view)),
      convertible: view === 'receivable' ? toConvertible(res.convertibleByDiner) : [],
    });
  },
  async refresh() {
    const view = this.data.view;
    this.setData({ loading: true });
    try {
      const res: BillsView = await v104.bills(view);
      if (view !== this.data.view) return; // 切页签竞态：丢弃旧视角的回包
      this.apply(res);
    } catch {
      /* handled */
    } finally {
      this.setData({ loading: false });
    }
  },
  onView(e: WechatMiniprogram.TouchEvent<{ view: View }>) {
    const view = e.currentTarget.dataset.view;
    if (!view || view === this.data.view) return;
    this.setData({ view, items: [], summaryRows: [], pendingTotal: 0, convertible: [] });
    void this.refresh();
  },

  // ---------- 核销 / 反选（仅「TA 欠我的」） ----------
  async onToggle(e: WechatMiniprogram.TouchEvent<{ id: string; checked: boolean }>) {
    const { id, checked } = e.currentTarget.dataset;
    const bill = this.data.items.find((b) => b.id === id);
    if (!bill || !bill.showBox || bill.busy) return; // 防连点锁
    const next = checked ? 'PENDING' : 'COMPLETED';
    this.patch(id, { busy: true });
    try {
      const res = await v104.updateBillStatus(id, next);
      this.patch(id, { busy: false, status: res.bill.status, statusText: BILL_STATUS_LABEL[res.bill.status] ?? res.bill.status, checked: res.bill.status === 'COMPLETED', pending: res.bill.status === 'PENDING' });
      wx.showToast({ title: next === 'COMPLETED' ? '已核销 ✔' : '已取消勾选', icon: 'none' });
      // 汇总随核销变化：静默重拉
      void this.reloadSummary();
    } catch {
      this.patch(id, { busy: false }); // 失败不动勾选态（从未乐观更新），Toast 由 api 层给出
    }
  },
  async reloadSummary() {
    try {
      const res = await v104.bills(this.data.view);
      const rows = toSummaryRows(res.pendingSummary);
      this.setData({ summaryRows: rows, pendingTotal: rows.reduce((s, r) => s + r.value, 0) });
    } catch {
      /* handled */
    }
  },
  patch(id: string, p: Partial<BillRow>) {
    this.setData({ items: this.data.items.map((b) => (b.id === id ? { ...b, ...p } : b)) });
  },

  // ---------- v2-02：一键 3:1 合成 ----------
  async onMerge(e: WechatMiniprogram.TouchEvent<{ dinerId: string; fromType: 'HUG' | 'KISS'; nickname: string }>) {
    const { dinerId, fromType, nickname } = e.currentTarget.dataset;
    if (this.data.view !== 'receivable' || !dinerId || !fromType || this.data.converting) return; // 防连点锁（确认框期间也锁）
    const what = fromType === 'HUG' ? '3 个拥抱 → 1 个亲吻' : '3 个亲吻 → 1 次睡觉';
    this.setData({ converting: `${dinerId}:${fromType}` });
    const ok = await confirm('合成账单', `把 ${nickname} 欠你的 ${what}？（总额守恒，只是换了零钱）`);
    if (!ok) {
      this.setData({ converting: '' });
      return;
    }
    try {
      const payload: ConvertBillsPayload = { action: 'MERGE_UP', dinerId, fromType };
      await v104.convertBills(payload);
      wx.showToast({ title: '合成成功 😘', icon: 'none' });
      await this.refresh();
    } catch {
      /* handled */
    } finally {
      this.setData({ converting: '' });
    }
  },

  // ---------- v2-02：单条账单的拆分 / 部分核销 ----------
  onBillMore(e: WechatMiniprogram.TouchEvent<{ id: string }>) {
    const { id } = e.currentTarget.dataset;
    const bill = this.data.items.find((b) => b.id === id);
    if (!bill || this.data.view !== 'receivable' || bill.busy) return;
    const options: Array<{ label: string; run: () => void }> = [];
    if (bill.canSplit) options.push({ label: '向下拆分（1 → 3）', run: () => void this.splitBill(bill) });
    if (bill.canPartial) options.push({ label: `部分核销（共 ${bill.amount} 个）`, run: () => this.openPartial(bill) });
    if (options.length === 0) return;
    if (options.length === 1) {
      options[0].run();
      return;
    }
    wx.showActionSheet({ itemList: options.map((o) => o.label), success: (r) => options[r.tapIndex]?.run() });
  },
  async splitBill(bill: BillRow) {
    if (this.data.converting) return;
    const what = bill.paymentType === 'SLEEP' ? '1 次睡觉 → 3 个亲吻' : '1 个亲吻 → 3 个拥抱';
    this.patch(bill.id, { busy: true });
    this.setData({ converting: bill.id });
    const ok = await confirm('向下拆分', `把 ${bill.who} 欠你的 ${what}？（总额守恒）`);
    if (!ok) {
      this.patch(bill.id, { busy: false });
      this.setData({ converting: '' });
      return;
    }
    try {
      await v104.convertBills({ action: 'SPLIT_DOWN', billId: bill.id });
      wx.showToast({ title: '已拆分 ✨', icon: 'none' });
      await this.refresh();
    } catch {
      this.patch(bill.id, { busy: false });
    } finally {
      this.setData({ converting: '' });
    }
  },
  openPartial(bill: BillRow) {
    this.setData({ partial: { open: true, billId: bill.id, label: `${bill.who} · ${bill.amount} ${bill.paymentText}`, max: bill.amount - 1, value: 1, busy: false } });
  },
  onPartialChange(e: WechatMiniprogram.SliderChange) {
    this.setData({ 'partial.value': Number(e.detail.value) || 1 });
  },
  onPartialClose() {
    if (this.data.partial.busy) return;
    this.setData({ 'partial.open': false });
  },
  async onPartialConfirm() {
    const p = this.data.partial;
    if (p.busy || this.data.converting) return;
    const value = Math.min(Math.max(1, Math.floor(p.value)), p.max);
    this.setData({ 'partial.busy': true, converting: p.billId });
    try {
      await v104.convertBills({ action: 'PARTIAL_COMPLETE', billId: p.billId, completeAmount: value });
      this.setData({ 'partial.open': false });
      wx.showToast({ title: `已核销 ${value} 个 ✔`, icon: 'none' });
      await this.refresh();
    } catch {
      /* handled */
    } finally {
      this.setData({ 'partial.busy': false, converting: '' });
    }
  },
  noop() {
    /* 阻止弹窗内容区点击冒泡到遮罩 */
  },

  // ---------- v2-02：🧾 复古热敏小票催账图 ----------
  async onReceipt() {
    if (this.data.view !== 'receivable' || this.data.receiptBusy) return;
    const owed = this.data.items.some((b) => b.pending && b.paymentType !== 'COIN');
    if (!owed) {
      wx.showToast({ title: 'TA 目前不欠账啦', icon: 'none' });
      return;
    }
    this.setData({ receiptOpen: true, receiptBusy: true, receiptImg: '' });
    try {
      const res = await v104.bills('receivable');
      const payload = toReceiptPayload(res);
      if (!payload) {
        this.setData({ receiptOpen: false });
        wx.showToast({ title: 'TA 目前不欠账啦', icon: 'none' });
        return;
      }
      const filePath = await this.renderReceipt(payload);
      this.setData({ receiptImg: filePath });
    } catch {
      wx.showToast({ title: '小票生成失败，稍后再试', icon: 'none' });
      this.setData({ receiptOpen: false });
    } finally {
      this.setData({ receiptBusy: false });
    }
  },
  renderReceipt(payload: ReceiptPayload): Promise<string> {
    return new Promise((resolve, reject) => {
      this.createSelectorQuery()
        .select('#receiptCanvas')
        .fields({ node: true, size: true })
        .exec((qr) => {
          const canvas = (qr as Array<{ node?: WechatMiniprogram.Canvas }>)[0]?.node;
          if (!canvas) return reject(new Error('canvas 未就绪'));
          try {
            const ctx = canvas.getContext('2d');
            resolve(renderReceiptToTempFile(canvas as unknown as Parameters<typeof renderReceiptToTempFile>[0], ctx as unknown as Parameters<typeof renderReceiptToTempFile>[1], payload));
          } catch (e) {
            reject(e);
          }
        });
    });
  },
  onReceiptClose() {
    if (this.data.receiptSaving) return;
    this.setData({ receiptOpen: false });
  },
  onPreviewReceipt() {
    if (this.data.receiptImg) wx.previewImage({ urls: [this.data.receiptImg] });
  },
  async onSaveReceipt() {
    if (!this.data.receiptImg || this.data.receiptSaving) return;
    this.setData({ receiptSaving: true });
    try {
      const saved = await saveReceiptToAlbum(this.data.receiptImg);
      if (saved) wx.showToast({ title: '已保存到相册 🧾', icon: 'none' });
    } catch {
      wx.showToast({ title: '保存失败，稍后再试', icon: 'none' });
    } finally {
      this.setData({ receiptSaving: false });
    }
  },
  async onShareReceipt() {
    if (!this.data.receiptImg || this.data.receiptSharing) return;
    this.setData({ receiptSharing: true });
    try {
      await shareReceiptImage(this.data.receiptImg);
    } catch {
      /* 低版本已降级提示 */
    } finally {
      this.setData({ receiptSharing: false });
    }
  },

  async onBackDiner() {
    if (this.data.switching) return;
    this.setData({ switching: true });
    try {
      const role: Role = 'DINER';
      const res = await api.switchRole(role);
      setToken(res.token);
      setRole(res.currentRole);
      goRoleHome(res.currentRole);
    } catch {
      /* handled */
    } finally {
      this.setData({ switching: false });
    }
  },
});
