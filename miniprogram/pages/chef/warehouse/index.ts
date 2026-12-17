import { api, setRole, setToken, goRoleHome, STORAGE_ZONE_LABEL, STOCK_STATUS_LABEL, INVENTORY_LOG_REASON_LABEL, Inventory, InventoryItem, InventoryBatchView, InventoryLogItem, StorageZone, StockStatus } from '../../../services/api';
import { STORAGE_ZONES, STOCK_STATUS } from '../../../shared/constants';

const ZONES: StorageZone[] = [...STORAGE_ZONES];
const STOCK_STATES: StockStatus[] = [...STOCK_STATUS];
const BADGE_TEXT: Record<string, string> = { CRITICAL: '快到期', WARNING: '临期', FRESH: '新鲜', EMPTY: '没货了' };

interface ItemView extends InventoryItem {
  qtyText: string;
  badgeText: string;
  badgeClass: string;
  leftText: string;
  initial: string;
  batchViews: BatchView[];
  isBatch: boolean;
  stockText: string;
}
interface BatchView extends InventoryBatchView {
  qtyText: string;
  expireText: string;
  badgeClass: string;
}
interface LogView extends InventoryLogItem {
  deltaText: string;
  reasonText: string;
  timeText: string;
  initial: string;
}

function fmtQty(n: number | null | undefined): string {
  if (n === null || n === undefined) return '';
  const r = Math.round(n * 100) / 100;
  return String(r);
}
function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}
function fmtTime(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function fmtLeft(hours: number | null): string {
  if (hours === null) return '';
  if (hours < 1) return '不到 1 小时';
  if (hours < 48) return `${Math.round(hours)} 小时`;
  return `${Math.round(hours / 24)} 天`;
}

/** 「全部」视图全局排序：红牌 → 黄牌 → 没货 → 新鲜，同级越早到期越靠前。与 server `GET /inventory` 各分区的 rank 口径完全一致，切换分区不乱跳位。 */
const URGENCY_RANK: Record<string, number> = { CRITICAL: 0, WARNING: 1, EMPTY: 2, FRESH: 3 };
/** 盘点余量输入为空时的提示（不再静默当成 0 清空批次） */
const ADJUST_EMPTY_TIP = '请输入有效余量（清零请填 0 或点报废）';

// 大厨「仓库」Tab：4 分区切换 + 汇总条 + 保质期徽章 + 手工入库 / 盘点报废 / 调料三态；内嵌自定义底部导航
Page({
  data: {
    zones: ZONES.map((z) => ({ key: z, label: STORAGE_ZONE_LABEL[z] })),
    zone: 'ALL' as 'ALL' | StorageZone,
    summary: { total: 0, expiringCount: 0, outSeasoningCount: 0, lowSeasoningCount: 0, unlinkedExpiringCount: 0 },
    items: [] as ItemView[],
    loading: false,
    loaded: false,
    errorMsg: '',
    // 入库弹窗
    stockOpen: false,
    batchOptions: [] as Array<{ id: string; name: string; unit: string; defaultShelfLifeDays: number }>,
    stockIndex: -1,
    stockQty: '',
    stockDays: '',
    stockNote: '',
    submitting: false,
    // 盘点 / 报废弹窗
    adjustOpen: false,
    adjustTarget: null as null | { id: string; name: string; unit: string; batchId: string; remainingQty: number; expireText: string },
    adjustQty: '',
    adjustNote: '',
    adjustDiscard: false,
    // 日志弹窗
    logsOpen: false,
    logs: [] as LogView[],
  },

  onShow() {
    // 本页不在 app.json tabBar.list 里（reLaunch + 内嵌 <hk-tab-bar>），页面实例上没有 getTabBar，裸调会 TypeError 白屏；
    // 只有真被注册成 TabBar 页时才走 getTabBar，其余一律刷新内嵌底部栏。
    if (typeof this.getTabBar === 'function') this.getTabBar()?.init?.();
    const tabbar = this.selectComponent('#tabbar') as unknown as { init: () => void } | null;
    tabbar?.init();
    void this.reload();
  },

  async reload() {
    this.setData({ loading: true, errorMsg: '' });
    try {
      const inv = await api.getInventory();
      const zone = this.data.zone;
      const raw = zone === 'ALL' ? inv.zones.flatMap((z) => z.items) : inv.zones.find((z) => z.zone === zone)?.items ?? [];
      const items = raw.map((it) => this.toView(it));
      if (zone === 'ALL') items.sort((a, b) => URGENCY_RANK[a.expiryBadge] - URGENCY_RANK[b.expiryBadge] || (a.earliestExpiresAt ?? '').localeCompare(b.earliestExpiresAt ?? '') || a.name.localeCompare(b.name));
      this.setData({
        summary: inv.summary,
        items,
        batchOptions: inv.zones.flatMap((z) => z.items).filter((it) => it.trackingMode === 'BATCH').map((it) => ({ id: it.id, name: it.name, unit: it.unit, defaultShelfLifeDays: it.defaultShelfLifeDays })),
        loaded: true,
      });
    } catch (e) {
      this.setData({ errorMsg: (e as Error)?.message || '加载失败' });
    } finally {
      this.setData({ loading: false });
    }
  },

  toView(it: InventoryItem): ItemView {
    const isBatch = it.trackingMode === 'BATCH';
    return {
      ...it,
      isBatch,
      qtyText: isBatch ? `${fmtQty(it.availableQty)} ${it.unit}` : STOCK_STATUS_LABEL[it.stockStatus],
      badgeText: isBatch ? BADGE_TEXT[it.expiryBadge] : STOCK_STATUS_LABEL[it.stockStatus],
      badgeClass: `badge-${it.expiryBadge.toLowerCase()}`,
      leftText: isBatch && it.hoursLeft !== null ? `剩 ${fmtLeft(it.hoursLeft)}` : '',
      initial: (it.name || '?').slice(0, 1),
      stockText: STOCK_STATUS_LABEL[it.stockStatus],
      batchViews: it.batches.map((b) => ({
        ...b,
        qtyText: `${fmtQty(b.remainingQty)} / ${fmtQty(b.initialQty)} ${it.unit}`,
        expireText: `${fmtTime(b.expiresAt)} 到期`,
        badgeClass: b.isExpiring ? 'batch-expiring' : '',
      })),
    };
  },

  onZoneTap(e: WechatMiniprogram.TouchEvent<{ zone: 'ALL' | StorageZone }>) {
    if (this.data.zone === e.currentTarget.dataset.zone) return;
    this.setData({ zone: e.currentTarget.dataset.zone });
    void this.reload();
  },

  // ---------- 手工入库 ----------
  onOpenStock() {
    const first = this.data.batchOptions[0];
    this.setData({ stockOpen: true, stockIndex: first ? 0 : -1, stockQty: '', stockDays: first ? String(first.defaultShelfLifeDays) : '', stockNote: '' });
  },
  onCloseStock() {
    if (!this.data.submitting) this.setData({ stockOpen: false });
  },
  onStockPick(e: WechatMiniprogram.PickerChange) {
    const idx = Number(e.detail.value);
    const opt = this.data.batchOptions[idx];
    this.setData({ stockIndex: idx, stockDays: opt ? String(opt.defaultShelfLifeDays) : '' });
  },
  onStockQty(e: WechatMiniprogram.Input) {
    this.setData({ stockQty: e.detail.value });
  },
  onStockDays(e: WechatMiniprogram.Input) {
    this.setData({ stockDays: e.detail.value });
  },
  onStockNote(e: WechatMiniprogram.Input) {
    this.setData({ stockNote: e.detail.value });
  },
  async onSubmitStock() {
    if (this.data.submitting) return; // 重入守卫：连点只记一批
    const opt = this.data.batchOptions[this.data.stockIndex];
    const qty = Number(this.data.stockQty);
    const days = Number(this.data.stockDays);
    if (!opt) {
      wx.showToast({ title: '先选一个按批次管理的食材', icon: 'none' });
      return;
    }
    if (!(qty > 0) || !Number.isFinite(qty)) {
      wx.showToast({ title: '数量要大于 0', icon: 'none' });
      return;
    }
    if (!(days > 0) || !Number.isInteger(days)) {
      wx.showToast({ title: '保质天数要是不小于 1 的整数', icon: 'none' });
      return;
    }
    this.setData({ submitting: true });
    try {
      await api.addInventoryBatch({ ingredientId: opt.id, qty, shelfLifeDays: days, note: this.data.stockNote || undefined });
      this.setData({ stockOpen: false });
      wx.showToast({ title: '已入库', icon: 'success' });
      await this.reload();
    } catch {
      /* ApiError 已统一 Toast */
    } finally {
      this.setData({ submitting: false });
    }
  },

  // ---------- 盘点 / 报废 ----------
  onOpenAdjust(e: WechatMiniprogram.TouchEvent<{ item: number; batch: number; discard?: string }>) {
    const it = this.data.items[e.currentTarget.dataset.item];
    const b = it?.batchViews[e.currentTarget.dataset.batch];
    if (!it || !b) return;
    this.setData({ adjustOpen: true, adjustQty: fmtQty(b.remainingQty), adjustNote: '', adjustDiscard: e.currentTarget.dataset.discard === '1', adjustTarget: { id: it.id, name: it.name, unit: it.unit, batchId: b.id, remainingQty: b.remainingQty, expireText: b.expireText } });
  },
  onCloseAdjust() {
    if (!this.data.submitting) this.setData({ adjustOpen: false });
  },
  onAdjustQty(e: WechatMiniprogram.Input) {
    this.setData({ adjustQty: e.detail.value, adjustDiscard: false });
  },
  onAdjustNote(e: WechatMiniprogram.Input) {
    this.setData({ adjustNote: e.detail.value });
  },
  onAdjustDiscard(e: WechatMiniprogram.SwitchChange) {
    this.setData({ adjustDiscard: e.detail.value });
  },
  async onSubmitAdjust() {
    if (this.data.submitting) return; // 重入守卫
    const t = this.data.adjustTarget;
    if (!t) return;
    const discard = this.data.adjustDiscard;
    const qtyText = String(this.data.adjustQty ?? '').trim();
    if (!discard && qtyText === '') {
      wx.showToast({ title: ADJUST_EMPTY_TIP, icon: 'none' });
      return;
    }
    const qty = Number(qtyText);
    if (!discard && !Number.isFinite(qty)) {
      wx.showToast({ title: '请输入合法数字', icon: 'none' });
      return;
    }
    if (!discard && qty < 0) {
      wx.showToast({ title: '余量不能是负数', icon: 'none' });
      return;
    }
    this.setData({ submitting: true });
    try {
      await api.updateInventoryBatch(t.batchId, discard ? { remainingQty: t.remainingQty, discard: true, note: this.data.adjustNote || undefined } : { remainingQty: qty, note: this.data.adjustNote || undefined });
      this.setData({ adjustOpen: false });
      wx.showToast({ title: discard ? '已报废' : qty === 0 ? '已清零' : '已盘点', icon: 'success' });
      await this.reload();
    } catch {
      /* ApiError 已统一 Toast */
    } finally {
      this.setData({ submitting: false });
    }
  },

  // ---------- 常备调料三态 ----------
  async onStockStatus(e: WechatMiniprogram.TouchEvent<{ item: number; status: StockStatus }>) {
    const it = this.data.items[e.currentTarget.dataset.item];
    const status = e.currentTarget.dataset.status;
    if (!it || it.trackingMode !== 'STATUS' || it.stockStatus === status) return;
    if (!STOCK_STATES.includes(status)) return;
    try {
      await api.updateIngredientStockStatus(it.id, status);
      await this.reload();
    } catch {
      /* ApiError 已统一 Toast */
    }
  },

  // ---------- 日志 ----------
  async onOpenLogs() {
    this.setData({ logsOpen: true, logs: [] });
    try {
      const res = await api.getInventoryLogs({ limit: 50 });
      this.setData({
        logs: res.items.map((l) => ({ ...l, deltaText: `${l.deltaQty > 0 ? '+' : ''}${fmtQty(l.deltaQty)} ${l.ingredient.unit}`, reasonText: INVENTORY_LOG_REASON_LABEL[l.reason] ?? l.reason, timeText: fmtTime(l.createdAt), initial: (l.ingredient.name || '?').slice(0, 1) })),
      });
    } catch {
      /* ApiError 已统一 Toast */
    }
  },
  onCloseLogs() {
    this.setData({ logsOpen: false });
  },
  noop() {},

  /** 「去录一道新菜」：菜品编辑页在 v1-02 落地后接上，这里先给引导 */
  onAddDish() {
    wx.showToast({ title: '录新菜入口将在「厨房」Tab 开放', icon: 'none' });
  },

  async onBackDiner() {
    const res = await api.switchRole('DINER');
    setToken(res.token);
    setRole(res.currentRole);
    goRoleHome(res.currentRole);
  },
});
