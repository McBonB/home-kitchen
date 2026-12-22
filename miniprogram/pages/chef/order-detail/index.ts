import { ORDER_FLOW, PAYMENT_TYPES, type PaymentType } from '../../../shared/constants';
import { v104, v2, resolveMediaUrl, type ChefViewV2, type CustomerBillView, type IngredientNeed, ORDER_STATUS_LABEL, PAYMENT_LABEL } from '../../../services/api';
import { BILL_STATUS_LABEL, fmtBillRemark, fmtTime, qtyText } from '../../../services/fmt';
import { fifoRow, pickPraise, stepQty, toConsumptions, type FifoRow } from '../orders/workbench';

/** 状态推进按钮：实耗确认后移到 SERVED（开火前不再弹扣库） */
const NEXT_LABEL: Record<string, string> = { PREPARING: '接单 · 开始备菜', COOKING: '开始做菜 · 烹饪中', SERVED: '制作完毕 · 上菜' };

interface Step {
  stepOrder: number;
  instruction: string;
  imageUrl: string | null;
}
interface ViewIngredient {
  ingredientId: string;
  name: string;
  unit: string;
  iconKey: string | null;
  imageUrl: string | null;
  quantityPerServing: number;
  requiredQty: number;
  isOptional: boolean;
}
interface ViewItem {
  id: string;
  dishId: string;
  dishNameSnapshot: string;
  quantity: number;
  tasteTags: string[];
  itemNote: string | null;
  coverUrl: string | null;
  slotType: string;
  steps: Array<Step & { imgSrc?: string }>;
  ingredients: ViewIngredient[];
}
interface Need extends IngredientNeed {
  storageZone?: string;
  requiredText: string;
  availableText: string;
  missingText: string;
}
interface BillRow {
  id: string;
  paymentType: string;
  amount: number;
  paymentText: string;
  statusText: string;
  status: string;
  remark: string;
  by: string;
}
interface UiItem extends ViewItem {
  tasteText: string;
  open: boolean;
  ingredientLines: string[];
}
interface UiOrder {
  id: string;
  status: string;
  inventoryDeducted: boolean;
  statusLabel: string;
  cancelled: boolean;
  dinerNickname: string;
  note: string | null;
  mealType: string;
  createdAt: string;
  timeText: string;
  step: number;
}

function decorateNeed(n: IngredientNeed): Need {
  const requiredText = `${qtyText(n.requiredQty)} ${n.unit}`;
  return {
    ...n,
    requiredText,
    availableText: `${qtyText(n.availableQty)} ${n.unit}`,
    missingText: n.missingQty !== undefined ? `缺 ${qtyText(n.missingQty)} ${n.unit}` : '',
  };
}

/** 大厨「订单详情」：一页三联动（订单备注 / 图文菜谱步骤 / 仓库已有与缺口）+ 本单账单 + 状态推进 / 兜底取消 / 改判支付。 */
Page({
  data: {
    id: '',
    loading: true,
    order: null as UiOrder | null,
    items: [] as UiItem[],
    available: [] as Need[],
    missing: [] as Need[],
    bills: [] as BillRow[],
    nextStatus: '',
    nextLabel: '',
    submitting: false,
    // FIFO 实耗确认弹窗
    inventoryDeducted: false,
    planned: [] as FifoRow[],
    fifoOpen: false,
    fifoAllSkipped: false,
    // 制作完毕 → 暖心表扬弹窗（再选去确认实耗 / 直接上菜）
    praiseOpen: false,
    praiseText: '',
    praiseDishes: [] as string[],
    fifoSubmitting: false,
    fifoNextLabel: '',
    cancelling: false,
    // 改判支付弹窗
    billOpen: false,
    billOptions: PAYMENT_TYPES.map((t) => ({ type: t, label: PAYMENT_LABEL[t] })),
    billForm: { paymentType: 'HUG' as PaymentType, amount: '' },
    billSubmitting: false,
  },
  /** 实例级在途锁：refresh 进行中再次触发（onShow / 下拉 / 操作后刷新重叠）直接返回，不并发双 GET */
  _refreshing: false,
  onLoad(q: Record<string, string | undefined>) {
    let id = q.id ?? '';
    try {
      id = decodeURIComponent(id);
    } catch {
      // 非法转义序列（坏深链）：不把坏串发给后端，直接收起「加载中」并提示
      this.setData({ id: '', loading: false });
      wx.showToast({ title: '订单链接无效', icon: 'none' });
      return;
    }
    this.setData({ id });
  },
  onShow() {
    // 列表点进来只带 id：每次显示都拉详情；缺 id 直接收起「加载中」，不卡死
    if (this.data.id) void this.refresh();
    else this.setData({ loading: false });
  },
  onPullDownRefresh() {
    void this.refresh().finally(() => wx.stopPullDownRefresh());
  },
  async refresh() {
    const id = this.data.id;
    if (!id) {
      this.setData({ loading: false });
      return;
    }
    if (this._refreshing) return; // 在途去重
    this._refreshing = true;
    // 只有首次（还没有任何数据）才亮整页「加载中」；已加载过后的 onShow 走静默刷新
    if (!this.data.order) this.setData({ loading: true });
    try {
      const v: ChefViewV2 = await v2.chefViewV2(id);
      const raw = v.order;
      const idx = (ORDER_FLOW as readonly string[]).indexOf(raw.status);
      const next = idx >= 0 && idx + 1 < ORDER_FLOW.length ? ORDER_FLOW[idx + 1] : '';
      const prevOpen = new Map(this.data.items.map((it) => [it.id, it.open]));
      const items = (v.items as unknown as ViewItem[]).map((it) => ({
        ...it,
        tasteText: (it.tasteTags ?? []).join('、'),
        open: prevOpen.get(it.id) ?? false,
        steps: (it.steps ?? []).map((s) => ({ ...s, imgSrc: resolveMediaUrl(s.imageUrl) })),
        ingredientLines: (it.ingredients ?? []).map((g) => `${g.isOptional ? '（可选）' : ''}${g.name} ${qtyText(g.requiredQty)} ${g.unit}`),
      }));
      this.setData({
        order: {
          id: String(raw.id),
          status: raw.status,
          statusLabel: ORDER_STATUS_LABEL[raw.status] ?? raw.statusLabel,
          cancelled: raw.status === 'CANCELLED',
          dinerNickname: raw.dinerNickname,
          note: raw.note,
          mealType: String(raw.mealType ?? ''),
          createdAt: String(raw.createdAt ?? ''),
          timeText: fmtTime(raw.createdAt as string),
          step: raw.status === 'CANCELLED' ? 0 : idx + 1,
          inventoryDeducted: !!raw.inventoryDeducted,
        },
        items,
        available: v.ingredientSummary.availableIngredients.map(decorateNeed),
        missing: v.ingredientSummary.missingIngredients.map(decorateNeed),
        bills: (v.bills as CustomerBillView[]).map((b) => ({
          id: b.id,
          paymentType: b.paymentType,
          amount: b.amount,
          paymentText: `${b.amount} ${PAYMENT_LABEL[b.paymentType] ?? b.paymentType}`,
          statusText: BILL_STATUS_LABEL[b.status] ?? b.status,
          status: b.status,
          remark: fmtBillRemark(b.remark),
          by: b.creditorChefNickname ?? '',
        })),
        nextStatus: next,
        nextLabel: next ? NEXT_LABEL[next] : '',
        inventoryDeducted: !!raw.inventoryDeducted,
        planned: (v.plannedConsumptions ?? []).map(fifoRow),
      });
      wx.setNavigationBarTitle({ title: `${raw.dinerNickname} 的订单` });
    } catch {
      /* handled */
    } finally {
      this._refreshing = false;
      this.setData({ loading: false });
    }
  },

  // ---------- 状态推进：接单 → 开始做菜（不弹扣库）→ 制作完毕（表扬 → 可选实耗确认）→ 开饭啦 ----------
  async onAdvance() {
    if (this.data.submitting || !this.data.nextStatus) return; // 防连点
    const next = this.data.nextStatus as (typeof ORDER_FLOW)[number];
    // 推到「开饭啦」且还有可扣批次配料：先弹暖心表扬，再由大厨选是否核实实耗
    if (next === 'SERVED' && !this.data.inventoryDeducted && this.data.planned.length > 0) {
      this.openPraise();
      return;
    }
    await this.doAdvance(next);
  },
  openPraise() {
    this.setData({
      praiseOpen: true,
      praiseText: pickPraise(),
      praiseDishes: this.data.items.map((it) => `${it.dishNameSnapshot} ×${it.quantity}`),
    });
  },
  onPraiseClose() {
    if (!this.data.submitting) this.setData({ praiseOpen: false });
  },
  onPraiseDeduct() {
    this.setData({ praiseOpen: false, fifoOpen: true, fifoAllSkipped: false, planned: this.data.planned.map((r) => ({ ...r, skipped: false })) });
  },
  async onPraiseServe() {
    this.setData({ praiseOpen: false });
    await this.doAdvance('SERVED');
  },
  async doAdvance(next: (typeof ORDER_FLOW)[number], consumptions?: Array<{ ingredientId: string; qty: number }>) {
    this.setData({ submitting: true });
    try {
      if (consumptions) {
        await v2.updateOrderStatusWithDeduction(this.data.id, next, consumptions);
        wx.showToast({ title: '开饭啦，库存已更新', icon: 'none' });
      } else {
        await v104.updateOrderStatus(this.data.id, next);
        wx.showToast({ title: next === 'SERVED' ? '开饭啦！' : next === 'COOKING' ? '开始做菜啦' : '已接单', icon: 'success' });
      }
      await this.refresh();
    } catch {
      /* handled */
    } finally {
      this.setData({ submitting: false });
    }
  },
  // ---------- 实耗确认（两行按钮 + − / ＋ 微调） ----------
  onFifoMinus(e: WechatMiniprogram.TouchEvent<{ id: string }>) {
    this.stepFifo(e.currentTarget.dataset.id, -1);
  },
  onFifoPlus(e: WechatMiniprogram.TouchEvent<{ id: string }>) {
    this.stepFifo(e.currentTarget.dataset.id, 1);
  },
  stepFifo(id: string | undefined, dir: -1 | 1) {
    if (!id) return;
    this.setData({ planned: this.data.planned.map((r) => (r.ingredientId === id && !r.skipped ? { ...r, qtyText: stepQty(Number(r.qtyText), r.step * dir) } : r)) });
  },
  onFifoQty(e: WechatMiniprogram.Input<{ id: string }>) {
    const id = e.currentTarget.dataset.id;
    this.setData({ planned: this.data.planned.map((r) => (r.ingredientId === id && !r.skipped ? { ...r, qtyText: e.detail.value } : r)) });
  },
  onFifoSkip(e: WechatMiniprogram.TouchEvent<{ id: string }>) {
    const id = e.currentTarget.dataset.id;
    this.patchFifo((r) => (r.ingredientId === id ? { ...r, skipped: !r.skipped } : r));
  },
  onFifoSkipAll() {
    const all = this.data.planned.every((r) => r.skipped);
    this.patchFifo((r) => ({ ...r, skipped: !all }));
  },
  patchFifo(fn: (r: FifoRow) => FifoRow) {
    const planned = this.data.planned.map(fn);
    this.setData({ planned, fifoAllSkipped: planned.length > 0 && planned.every((r) => r.skipped) });
  },
  onFifoClose() {
    if (!this.data.fifoSubmitting) this.setData({ fifoOpen: false });
  },
  /** 返回：实耗弹窗 → 回到表扬弹窗 */
  onFifoBack() {
    if (!this.data.fifoSubmitting) this.setData({ fifoOpen: false, praiseOpen: true });
  },
  async onFifoConfirm() {
    if (this.data.fifoSubmitting || this.data.submitting) return; // 防连点
    const { consumptions, badName } = toConsumptions(this.data.planned);
    if (badName) {
      wx.showToast({ title: `「${badName}」实耗要填 0 到 99999 之间的数`, icon: 'none' });
      return;
    }
    this.setData({ fifoSubmitting: true, fifoOpen: false });
    try {
      await this.doAdvance('SERVED', consumptions);
    } catch {
      /* handled */
    } finally {
      this.setData({ fifoSubmitting: false });
    }
  },
  onCancel() {
    if (this.data.cancelling) return;
    wx.showModal({
      title: '大厨兜底取消这单？',
      content: '未取消的心意记录会全部取消，已扣金币原路退回。',
      confirmText: '确认取消',
      confirmColor: '#dc2626',
      success: async (r) => {
        if (!r.confirm || this.data.cancelling) return;
        this.setData({ cancelling: true }); // 防连点
        try {
          await v104.cancelOrder(this.data.id);
          wx.showToast({ title: '已取消', icon: 'success' });
          await this.refresh();
        } catch {
          /* handled */
        } finally {
          this.setData({ cancelling: false });
        }
  },
    });
  },

  // ---------- 改判本单支付 ----------
  onOpenBill() {
    const live = this.data.bills.filter((b) => b.status === 'PENDING' || b.status === 'COMPLETED');
    const last = live[live.length - 1];
    this.setData({
      billOpen: true,
      billForm: {
        paymentType: (PAYMENT_TYPES as readonly string[]).includes(last?.paymentType ?? '') ? (last!.paymentType as PaymentType) : 'HUG',
        amount: last ? String(last.amount) : String(this.data.items.reduce((s, it) => s + it.quantity, 0)),
  },
    });
  },
  onCloseBill() {
    if (!this.data.billSubmitting) this.setData({ billOpen: false });
  },
  onBillType(e: WechatMiniprogram.TouchEvent<{ type: string }>) {
    const type = e.currentTarget.dataset.type;
    if (!(PAYMENT_TYPES as readonly string[]).includes(type)) return;
    this.setData({ billForm: { ...this.data.billForm, paymentType: type as PaymentType } });
  },
  onBillAmount(e: WechatMiniprogram.Input) {
    this.setData({ billForm: { ...this.data.billForm, amount: e.detail.value } });
  },
  noop() {},
  async onSubmitBill() {
    if (this.data.billSubmitting) return; // 防连点
    const amount = Number(this.data.billForm.amount);
    if (!Number.isInteger(amount) || amount < 0 || amount > 9999) {
      wx.showToast({ title: '数量要填 0–9999 的整数', icon: 'none' });
      return;
    }
    this.setData({ billSubmitting: true });
    try {
      await v104.reassignBill(this.data.id, { paymentType: this.data.billForm.paymentType, amount });
      this.setData({ billOpen: false });
      wx.showToast({ title: '心意已改判', icon: 'success' });
      await this.refresh();
    } catch {
      /* handled */
    } finally {
      this.setData({ billSubmitting: false });
    }
  },

  // ---------- 菜谱折叠 ----------
  onToggleRecipe(e: WechatMiniprogram.TouchEvent<{ id: string }>) {
    const id = e.currentTarget.dataset.id;
    this.setData({ items: this.data.items.map((it) => (it.id === id ? { ...it, open: !it.open } : it)) });
  },
});
