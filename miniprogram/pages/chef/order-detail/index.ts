import { ORDER_FLOW, PAYMENT_TYPES, type PaymentType } from '../../../shared/constants';
import { v104, api, resolveMediaUrl, type ChefView, type CustomerBillView, type IngredientNeed, ORDER_STATUS_LABEL, PAYMENT_LABEL } from '../../../services/api';
import { BILL_STATUS_LABEL, fmtTime, qtyText } from '../../../services/fmt';

const NEXT_LABEL: Record<string, string> = { PREPARING: '接单 · 开始备菜', COOKING: '开火 · 烹饪中', SERVED: '开饭啦' };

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
  remark: string | null;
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
    cancelling: false,
    // 改判支付弹窗
    billOpen: false,
    billOptions: PAYMENT_TYPES.map((t) => ({ type: t, label: PAYMENT_LABEL[t] })),
    billForm: { paymentType: 'HUG' as PaymentType, amount: '', remark: '' },
    billSubmitting: false,
  },
  onLoad(q: Record<string, string | undefined>) {
    this.setData({ id: q.id ?? '' });
  },
  onPullDownRefresh() {
    void this.refresh().finally(() => wx.stopPullDownRefresh());
  },
  async refresh() {
    const id = this.data.id;
    if (!id) return;
    this.setData({ loading: true });
    try {
      const v: ChefView = await v104.chefView(id);
      const raw = v.order;
      const idx = (ORDER_FLOW as readonly string[]).indexOf(raw.status);
      const next = idx >= 0 && idx + 1 < ORDER_FLOW.length ? ORDER_FLOW[idx + 1] : '';
      const prevOpen = new Map(this.data.items.map((it) => [it.id, it.open]));
      const items = (v.items as unknown as ViewItem[]).map((it) => ({
        ...it,
        tasteText: it.tasteTags.join('、'),
        open: prevOpen.get(it.id) ?? false,
        steps: it.steps.map((s) => ({ ...s, imgSrc: resolveMediaUrl(s.imageUrl) })),
        ingredientLines: it.ingredients.map((g) => `${g.isOptional ? '（可选）' : ''}${g.name} ${qtyText(g.requiredQty)} ${g.unit}`),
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
          remark: b.remark,
          by: b.creditorChefNickname ?? '',
        })),
        nextStatus: next,
        nextLabel: next ? NEXT_LABEL[next] : '',
      });
      wx.setNavigationBarTitle({ title: `${raw.dinerNickname} 的订单` });
    } catch {
      /* handled */
    } finally {
      this.setData({ loading: false });
    }
  },

  // ---------- 状态推进：接单 → 开始烹饪 → 开饭啦 ----------
  async onAdvance() {
    if (this.data.submitting || !this.data.nextStatus) return; // 防连点
    const next = this.data.nextStatus as (typeof ORDER_FLOW)[number];
    this.setData({ submitting: true });
    try {
      await v104.updateOrderStatus(this.data.id, next);
      wx.showToast({ title: next === 'SERVED' ? '开饭啦！' : '已推进', icon: 'success' });
      await this.refresh();
    } catch {
      /* handled */
    } finally {
      this.setData({ submitting: false });
    }
  },
  onCancel() {
    if (this.data.cancelling) return;
    wx.showModal({
      title: '大厨兜底取消这单？',
      content: '未作废的账单会全部作废，已扣金币原路退回。',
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
        remark: last?.remark ?? '',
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
  onBillRemark(e: WechatMiniprogram.TextareaInput) {
    this.setData({ billForm: { ...this.data.billForm, remark: e.detail.value } });
  },
  noop() {},
  async onSubmitBill() {
    if (this.data.billSubmitting) return; // 防连点
    const amount = Number(this.data.billForm.amount);
    if (!Number.isInteger(amount) || amount < 0 || amount > 9999) {
      wx.showToast({ title: '数量要填 0–9999 的整数', icon: 'none' });
      return;
    }
    const remark = this.data.billForm.remark.trim();
    this.setData({ billSubmitting: true });
    try {
      await v104.reassignBill(this.data.id, { paymentType: this.data.billForm.paymentType, amount, ...(remark ? { remark } : {}) });
      this.setData({ billOpen: false });
      wx.showToast({ title: '账单已改判', icon: 'success' });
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
