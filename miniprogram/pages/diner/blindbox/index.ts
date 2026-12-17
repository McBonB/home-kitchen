import { v2, BLINDBOX_MODE_LABEL, PAYMENT_LABEL, type DrawnDish, type DrawResult } from '../../../services/api';

type Mode = 'RANDOM' | 'CLEAR_FRIDGE';
type Slot = 'MEAT' | 'VEGGIE' | 'SOUP' | 'STAPLE' | 'DRINK' | 'OTHER';
interface Template { key: string; label: string; slots: Slot[] }
interface ResultRow extends DrawnDish {
  priceText: string;
  slotLabel: string;
  fridgeText: string;
  locked: boolean;
}

const TEMPLATES: Template[] = [
  { key: '1荤1素1汤', label: '1 荤 1 素 1 汤', slots: ['MEAT', 'VEGGIE', 'SOUP'] },
  { key: '2荤1素', label: '2 荤 1 素', slots: ['MEAT', 'MEAT', 'VEGGIE'] },
];
const CUSTOM: Template = { key: 'custom', label: '自定义', slots: ['MEAT', 'VEGGIE', 'SOUP'] };
const ALL_SLOTS: Array<{ slot: Slot; label: string }> = [
  { slot: 'MEAT', label: '荤' }, { slot: 'VEGGIE', label: '素' }, { slot: 'SOUP', label: '汤' }, { slot: 'STAPLE', label: '主食' }, { slot: 'DRINK', label: '饮品' }, { slot: 'OTHER', label: '其他' },
];
const SLOT_LABEL: Record<string, string> = Object.fromEntries(ALL_SLOTS.map((s) => [s.slot, s.label]));
const AVOID_OPTIONS = [0, 1, 3, 7, 14];

function decorate(d: DrawnDish, result: DrawResult): ResultRow {
  const sr = result.slotResults.find((s) => s.dishId === d.dishId);
  return {
    ...d,
    priceText: d.defaultPrice === 0 ? '免单' : `${d.defaultPrice} ${PAYMENT_LABEL[d.defaultPaymentType] ?? d.defaultPaymentType}`,
    slotLabel: SLOT_LABEL[sr?.slot ?? d.slot] ?? d.slot,
    fridgeText: d.expiringHits ? `🔥 命中临期 ${d.expiringHits} 种` : d.activeHits ? `🧊 冰箱现有 ${d.activeHits} 种` : '',
    locked: false,
  };
}

/** 🎲 今天吃什么：模板槽位 / 普通随机或清冰箱优先 / 单道锁定重抽其余 / 一键全部加购回点菜页。 */
Page({
  data: {
    templates: TEMPLATES,
    templateKey: TEMPLATES[0].key,
    customSlots: ALL_SLOTS,
    customSelected: ['MEAT', 'VEGGIE', 'SOUP'] as string[],
    slotsLabel: '',
    mode: 'RANDOM' as Mode,
    modeLabels: Object.entries(BLINDBOX_MODE_LABEL).map(([key, label]) => ({ key, label })),
    avoidOptions: AVOID_OPTIONS,
    avoidIndex: 2,
    drawing: false,
    result: [] as ResultRow[],
    summaryText: '',
    emptySlots: [] as string[],
    adding: false,
  },
  onLoad() {
    this.syncSlots();
  },
  currentSlots(): string[] {
    if (this.data.templateKey !== 'custom') return TEMPLATES.find((t) => t.key === this.data.templateKey)?.slots ?? CUSTOM.slots;
    return this.data.customSelected;
  },
  syncSlots() {
    const slots = this.currentSlots();
    this.setData({ slotsLabel: slots.map((s) => SLOT_LABEL[s] ?? s).join(' · ') });
  },
  onPickTemplate(e: WechatMiniprogram.TouchEvent<{ key: string }>) {
    this.setData({ templateKey: e.currentTarget.dataset.key ?? '' });
    this.syncSlots();
  },
  onToggleCustomSlot(e: WechatMiniprogram.TouchEvent<{ slot: string }>) {
    const slot = e.currentTarget.dataset.slot ?? '';
    const cur = this.data.customSelected;
    const next = cur.includes(slot) ? cur.filter((s) => s !== slot) : cur.length >= 8 ? cur : [...cur, slot];
    this.setData({ customSelected: next });
    this.syncSlots();
  },
  onPickMode(e: WechatMiniprogram.TouchEvent<{ mode: Mode }>) {
    const mode = e.currentTarget.dataset.mode;
    if (mode === 'RANDOM' || mode === 'CLEAR_FRIDGE') this.setData({ mode });
  },
  onAvoidChange(e: WechatMiniprogram.PickerChange) {
    this.setData({ avoidIndex: Number(e.detail.value) });
  },
  onToggleLock(e: WechatMiniprogram.TouchEvent<{ id: string }>) {
    const id = e.currentTarget.dataset.id;
    this.setData({ result: this.data.result.map((r) => (r.dishId === id ? { ...r, locked: !r.locked } : r)) });
  },
  async onDraw() {
    if (this.data.drawing) return; // 防连点
    const slots = this.currentSlots();
    if (slots.length === 0) {
      wx.showToast({ title: '自定义至少选 1 个槽位', icon: 'none' });
      return;
    }
    this.setData({ drawing: true });
    try {
      const lockedDishIds = this.data.result.filter((r) => r.locked).map((r) => r.dishId);
      const r = await v2.drawBlindbox({ mode: this.data.mode, slots, avoidRecentDays: AVOID_OPTIONS[this.data.avoidIndex], ...(lockedDishIds.length ? { lockedDishIds } : {}) });
      this.setData({
        result: r.dishes.map((d) => decorate(d, r)),
        emptySlots: r.slotResults.filter((s) => !s.dishId).map((s) => SLOT_LABEL[s.slot] ?? s.slot),
        summaryText: `命中临期 ${r.fridgeMatchSummary.expiringDishCount} 道 · 冰箱现有 ${r.fridgeMatchSummary.activeDishCount} 道`,
      });
    } catch {
      /* handled */
    } finally {
      this.setData({ drawing: false });
    }
  },
  onAddAll() {
    if (this.data.adding || this.data.result.length === 0) return; // 防连点
    this.setData({ adding: true });
    const app = getApp<{ globalData: { pendingBlindbox: Array<{ dishId: string; quantity: number }> } }>();
    const byId = new Map<string, number>();
    for (const r of this.data.result) byId.set(r.dishId, (byId.get(r.dishId) ?? 0) + 1);
    app.globalData.pendingBlindbox = [...byId].map(([dishId, quantity]) => ({ dishId, quantity }));
    this.setData({ adding: false });
    wx.switchTab({ url: '/pages/diner/menu/index' });
  },
});
