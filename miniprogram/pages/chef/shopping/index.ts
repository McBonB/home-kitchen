import { CHEF_STATUS_LABEL, RESCUE_MODE_LABEL, v2, type DeficitItem, type ManualItem, type SeasoningItem } from '../../../services/api';
import { qtyText } from '../../../services/fmt';

interface DeficitRow extends DeficitItem {
  boughtText: string;
  shelfText: string;
  checked: boolean;
  needText: string;
  haveText: string;
}
interface SeasoningRow extends SeasoningItem { checked: boolean; statusText: string }
interface ManualRow extends ManualItem { checked: boolean; qtyText: string }

function decorateDeficit(d: DeficitItem): DeficitRow {
  return { ...d, boughtText: qtyText(d.netMissingQty), shelfText: String(d.defaultShelfLifeDays), checked: true, needText: `${qtyText(d.totalNeeded)} ${d.unit}`, haveText: `${qtyText(d.availableQty)} ${d.unit}` };
}
const STATUS_TEXT: Record<string, string> = { OUT: '已缺货', LOW: '快用完', SUFFICIENT: '充足' };

/** 大厨「买菜」（非原生 Tab 页）：净缺口 + 调料缺货 + 手加杂项；勾选后按实买量一键入库。 */
Page({
  data: {
    loading: true,
    submitting: false,
    deficit: [] as DeficitRow[],
    seasoning: [] as SeasoningRow[],
    manual: [] as ManualRow[],
    summary: { deficitCount: 0, seasoningCount: 0, manualCount: 0 },
    selectedCount: 0,
    // 手加杂项弹窗
    addOpen: false,
    addForm: { customName: '', unit: '份', neededQty: '1' },
    adding: false,
    chefStatusText: '',
    rescueModeText: '',
  },
  onShow() {
    // 非原生 Tab 页：只走 selectComponent，严禁裸调 getTabBar()
    const tabbar = this.selectComponent('#tabbar') as unknown as { init: () => void } | null;
    tabbar?.init();
    void this.refresh();
  },
  onPullDownRefresh() {
    void this.refresh().finally(() => wx.stopPullDownRefresh());
  },
  async refresh() {
    this.setData({ loading: true });
    try {
      const [list, kitchen] = await Promise.all([v2.shoppingList(), v2.kitchenStatusV2()]);
      this.setData({
        deficit: list.deficitItems.map(decorateDeficit),
        seasoning: list.seasoningItems.map((s) => ({ ...s, checked: true, statusText: STATUS_TEXT[s.stockStatus] ?? s.stockStatus })),
        manual: list.manualItems.map((m) => ({ ...m, checked: true, qtyText: `${qtyText(m.neededQty)} ${m.unit}` })),
        summary: list.summary,
        chefStatusText: CHEF_STATUS_LABEL[kitchen.chefStatus] ?? kitchen.chefStatus,
        rescueModeText: RESCUE_MODE_LABEL[kitchen.rescueDiscountMode] ?? kitchen.rescueDiscountMode,
      });
      this.applyCount();
    } catch {
      /* handled */
    } finally {
      this.setData({ loading: false });
    }
  },
  applyCount() {
    const n = this.data.deficit.filter((d) => d.checked).length + this.data.seasoning.filter((d) => d.checked).length + this.data.manual.filter((d) => d.checked).length;
    this.setData({ selectedCount: n });
  },
  onToggle(e: WechatMiniprogram.TouchEvent<{ kind: string; id: string }>) {
    const { kind, id } = e.currentTarget.dataset;
    if (kind === 'deficit') this.setData({ deficit: this.data.deficit.map((r) => (r.ingredientId === id ? { ...r, checked: !r.checked } : r)) });
    else if (kind === 'seasoning') this.setData({ seasoning: this.data.seasoning.map((r) => (r.ingredientId === id ? { ...r, checked: !r.checked } : r)) });
    else this.setData({ manual: this.data.manual.map((r) => (r.id === id ? { ...r, checked: !r.checked } : r)) });
    this.applyCount();
  },
  onToggleAll() {
    const all = this.selectedCount() === this.total();
    this.setData({
      deficit: this.data.deficit.map((r) => ({ ...r, checked: !all })),
      seasoning: this.data.seasoning.map((r) => ({ ...r, checked: !all })),
      manual: this.data.manual.map((r) => ({ ...r, checked: !all })),
    });
    this.applyCount();
  },
  selectedCount() {
    return this.data.selectedCount;
  },
  total() {
    return this.data.deficit.length + this.data.seasoning.length + this.data.manual.length;
  },
  onBoughtInput(e: WechatMiniprogram.Input<{ id: string }>) {
    const id = e.currentTarget.dataset.id;
    this.setData({ deficit: this.data.deficit.map((r) => (r.ingredientId === id ? { ...r, boughtText: e.detail.value } : r)) });
  },
  onShelfInput(e: WechatMiniprogram.Input<{ id: string }>) {
    const id = e.currentTarget.dataset.id;
    this.setData({ deficit: this.data.deficit.map((r) => (r.ingredientId === id ? { ...r, shelfText: e.detail.value } : r)) });
  },

  // ---------- 手加杂项 ----------
  onOpenAdd() {
    this.setData({ addOpen: true, addForm: { customName: '', unit: '份', neededQty: '1' } });
  },
  onCloseAdd() {
    if (!this.data.adding) this.setData({ addOpen: false });
  },
  noop() {},
  onAddField(e: WechatMiniprogram.Input<{ field: 'customName' | 'unit' | 'neededQty' }>) {
    const field = e.currentTarget.dataset.field;
    this.setData({ addForm: { ...this.data.addForm, [field]: e.detail.value } });
  },
  async onAddManual() {
    if (this.data.adding) return; // 防连点
    const customName = this.data.addForm.customName.trim();
    if (!customName) {
      wx.showToast({ title: '写点要买的什么', icon: 'none' });
      return;
    }
    const neededQty = Number(this.data.addForm.neededQty);
    if (!(neededQty > 0)) {
      wx.showToast({ title: '数量要大于 0', icon: 'none' });
      return;
    }
    const unit = this.data.addForm.unit.trim() || '份';
    this.setData({ adding: true });
    try {
      await v2.addManualItem({ customName, unit, neededQty });
      this.setData({ addOpen: false });
      wx.showToast({ title: '已加到清单', icon: 'success' });
      await this.refresh();
    } catch {
      /* handled */
    } finally {
      this.setData({ adding: false });
    }
  },
  onDeleteManual(e: WechatMiniprogram.TouchEvent<{ id: string }>) {
    const id = e.currentTarget.dataset.id;
    wx.showModal({
      title: '从清单删掉这项？',
      success: async (r) => {
        if (!r.confirm) return;
        try {
          await v2.deleteManualItem(id);
          await this.refresh();
        } catch {
          /* handled */
        }
      },
    });
  },

  // ---------- 采购完成一键入库 ----------
  async onCheckout() {
    if (this.data.submitting) return; // 防连点
    const batchItems: Array<{ ingredientId: string; actualBoughtQty: number; shelfLifeDays?: number }> = [];
    for (const r of this.data.deficit) {
      if (!r.checked) continue;
      const qty = Number(r.boughtText);
      if (!(qty > 0)) {
        wx.showToast({ title: `「${r.name}」实买数量要大于 0`, icon: 'none' });
        return;
      }
      const days = Number(r.shelfText);
      if (!Number.isInteger(days) || days <= 0) {
        wx.showToast({ title: `「${r.name}」保质天数要填正整数`, icon: 'none' });
        return;
      }
      batchItems.push({ ingredientId: r.ingredientId, actualBoughtQty: qty, shelfLifeDays: days });
    }
    const seasoningIngredientIds = this.data.seasoning.filter((s) => s.checked).map((s) => s.ingredientId);
    const manualItemIds = this.data.manual.filter((m) => m.checked).map((m) => m.id);
    if (batchItems.length + seasoningIngredientIds.length + manualItemIds.length === 0) {
      wx.showToast({ title: '先勾选买到的项', icon: 'none' });
      return;
    }
    this.setData({ submitting: true });
    try {
      const r = await v2.checkout({ batchItems, seasoningIngredientIds, manualItemIds });
      wx.showToast({ title: `入库 ${r.batches.length} 批，清单已更新`, icon: 'success' });
      await this.refresh();
    } catch {
      /* handled */
    } finally {
      this.setData({ submitting: false });
    }
  },
});
