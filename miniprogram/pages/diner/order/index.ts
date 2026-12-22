import { ORDER_FLOW } from '../../../shared/constants';
import { v104, api, ApiError, type BillsView, type CustomerBillView, type MenuDish, type Order, type OrderItemInput, ORDER_STATUS_LABEL, PAYMENT_LABEL } from '../../../services/api';
import { BILL_STATUS_LABEL, fmtBillRemark, fmtTime, isToday, summaryRows } from '../../../services/fmt';

interface BillRow {
  id: string;
  orderId: string | null;
  paymentText: string;
  statusText: string;
  status: string;
  remark: string;
}

interface AddLine {
  dishId: string;
  name: string;
  quantity: number;
  tastes: TasteChip[];
  priceText: string;
}
interface TasteChip {
  label: string;
  on: boolean;
}
const MAX_TASTE_TAGS = 5;

function decorateBill(b: CustomerBillView): BillRow {
  return { id: b.id, orderId: b.orderId, paymentText: `${b.amount} ${PAYMENT_LABEL[b.paymentType] ?? b.paymentType}`, statusText: BILL_STATUS_LABEL[b.status] ?? b.status, status: b.status, remark: fmtBillRemark(b.remark) };
}

function decorate(o: Order, bills: BillRow[]) {
  const idx = (ORDER_FLOW as readonly string[]).indexOf(o.status);
  const cancelled = o.status === 'CANCELLED';
  return {
    ...o,
    statusText: ORDER_STATUS_LABEL[o.status] ?? o.status,
    cancelled,
    step: cancelled ? 0 : idx + 1,
    canAdd: o.status === 'PENDING' || o.status === 'PREPARING',
    timeText: fmtTime(o.createdAt),
    today: isToday(o.createdAt),
    items: o.items.map((it) => ({
      ...it,
      tasteText: it.tasteTags.join('、'),
      paymentText: `${it.unitPriceSnapshot} ${PAYMENT_LABEL[it.paymentTypeSnapshot] ?? it.paymentTypeSnapshot}`,
    })),
    bills: bills.filter((b) => b.orderId === o.id),
  };
}

/** 食客端「我的订单」：今日 / 历史订单 + 4 阶段进度条 + 本单心意；烹饪前可加菜 / 撤单。 */
Page({
  data: {
    today: [] as Array<ReturnType<typeof decorate>>,
    history: [] as Array<ReturnType<typeof decorate>>,
    summaryRows: [] as Array<{ key: string; value: number }>,
    summaryText: '',
    loading: true,
    // 加菜弹窗
    addOpen: false,
    addOrderId: '',
    addLines: [] as AddLine[],
    addCount: 0,
    addSubmitting: false,
    // 撤单防连点
    cancelId: '',
  },
  onShow() {
    // 原生 Tab 页：每次显示都同步自定义 TabBar 的角色 / 高亮
    this.getTabBar()?.init?.();
    void this.refresh();
  },
  async refresh() {
    try {
      const [res, bills] = await Promise.all([api.orders(), v104.bills('payable')]);
      const rows = bills.items.map(decorateBill);
      const all = res.items.map((o) => decorate(o, rows));
      const summary = summaryRows(bills.pendingSummary).filter((r) => r.value > 0);
      this.setData({
        today: all.filter((o) => o.today),
        history: all.filter((o) => !o.today),
        summaryRows: summary,
        summaryText: summary.length ? `待送出心意：${summary.map((r) => `${r.value} ${PAYMENT_LABEL[r.key] ?? r.key}`).join(' · ')}` : '心意都送完啦',
      });
    } catch {
      /* handled */
    } finally {
      this.setData({ loading: false });
    }
  },
  onPullDownRefresh() {
    void this.refresh().finally(() => wx.stopPullDownRefresh());
  },

  // ---------- 加菜：仅 PENDING / PREPARING ----------
  async onOpenAdd(e: WechatMiniprogram.TouchEvent<{ id: string }>) {
    const id = e.currentTarget.dataset.id;
    const order = [...this.data.today, ...this.data.history].find((o) => o.id === id);
    if (!order || !order.canAdd) return;
    try {
      const menu = await api.menu();
      const lines: AddLine[] = menu.dishes
        .filter((d) => d.isActive)
        .map((d: MenuDish) => ({ dishId: d.id, name: d.name, quantity: 0, tastes: d.tasteOptions.map((t) => ({ label: t, on: false })), priceText: d.defaultPrice === 0 ? '免单' : `${d.defaultPrice} ${PAYMENT_LABEL[d.defaultPaymentType] ?? d.defaultPaymentType}` }));
      this.setData({ addOpen: true, addOrderId: id, addLines: lines, addCount: 0 });
    } catch {
      /* handled */
    }
  },
  onCloseAdd() {
    if (!this.data.addSubmitting) this.setData({ addOpen: false });
  },
  onAddQty(e: WechatMiniprogram.TouchEvent<{ dishId: string; delta: number }>) {
    const { dishId, delta } = e.currentTarget.dataset;
    const lines = this.data.addLines.map((l) => (l.dishId === dishId ? { ...l, quantity: Math.min(20, Math.max(0, l.quantity + Number(delta))) } : l));
    this.setAddLines(lines);
  },
  onAddTaste(e: WechatMiniprogram.TouchEvent<{ dishId: string; taste: string }>) {
    const { dishId, taste } = e.currentTarget.dataset;
    this.setAddLines(
      this.data.addLines.map((l) => {
        if (l.dishId !== dishId) return l;
        const chip = l.tastes.find((t) => t.label === taste);
        if (!chip) return l;
        if (!chip.on && l.tastes.filter((t) => t.on).length >= MAX_TASTE_TAGS) {
          wx.showToast({ title: `口味最多选 ${MAX_TASTE_TAGS} 个`, icon: 'none' });
          return l;
        }
        return { ...l, tastes: l.tastes.map((t) => (t.label === taste ? { ...t, on: !t.on } : t)) };
      }),
    );
  },
  onRemoveAddLine(e: WechatMiniprogram.TouchEvent<{ dishId: string }>) {
    const dishId = e.currentTarget.dataset.dishId;
    this.setAddLines(this.data.addLines.map((l) => (l.dishId === dishId ? { ...l, quantity: 0, tastes: l.tastes.map((t) => ({ ...t, on: false })) } : l)));
  },
  setAddLines(lines: AddLine[]) {
    this.setData({ addLines: lines, addCount: lines.reduce((s, l) => s + l.quantity, 0) });
  },
  noop() {},
  async onSubmitAdd() {
    if (this.data.addSubmitting || this.data.addCount === 0) return; // 防连点
    const items: OrderItemInput[] = this.data.addLines.filter((l) => l.quantity > 0).map((l) => ({ dishId: l.dishId, quantity: l.quantity, tasteTags: l.tastes.filter((t) => t.on).map((t) => t.label) }));
    this.setData({ addSubmitting: true });
    try {
      await v104.addOrderItems(this.data.addOrderId, items);
      this.setData({ addOpen: false, addOrderId: '' });
      wx.showToast({ title: '加菜成功，心意已同步', icon: 'success' });
      await this.refresh();
    } catch {
      /* handled */
    } finally {
      this.setData({ addSubmitting: false });
    }
  },

  // ---------- 撤单：二次确认，仅烹饪前 ----------
  onCancel(e: WechatMiniprogram.TouchEvent<{ id: string }>) {
    const id = e.currentTarget.dataset.id;
    if (this.data.cancelId) return;
    wx.showModal({
      title: '取消这单？',
      content: '还没开火，撤单后已付金币原路退回，本单待收下的心意也会一并取消。',
      confirmText: '确认撤单',
      confirmColor: '#dc2626',
      success: async (r) => {
        if (!r.confirm || this.data.cancelId) return;
        this.setData({ cancelId: id }); // 防连点
        try {
          await v104.cancelOrder(id);
          wx.showToast({ title: '已撤单', icon: 'success' });
          await this.refresh();
        } catch (err) {
          // 状态已被推进等 400：刷新列表以服务端为准
          if (err instanceof ApiError && err.status === 400) await this.refresh();
        } finally {
          this.setData({ cancelId: '' });
        }
      },
    });
  },
});
