import { v104, api, type BillsView, type CustomerBillView, setRole, setToken, goRoleHome } from '../../../services/api';
import { BILL_STATUS_LABEL, fmtTime, summaryRows, PAYMENT_EMOJI } from '../../../services/fmt';
import { PAYMENT_LABEL } from '../../../services/api';
import { Role } from '../../../shared/constants';

type View = 'receivable' | 'payable';

interface BillRow {
  id: string;
  who: string;
  dishSummary: string;
  paymentText: string;
  statusText: string;
  status: string;
  remark: string | null;
  timeText: string;
  pending: boolean;
  /** 只有「TA 欠我的」里 PENDING / COMPLETED 且后端 canVerify / canUnverify 的才显示勾选框 */
  showBox: boolean;
  checked: boolean;
  busy: boolean;
}
interface SummaryRow {
  key: string;
  emoji: string;
  label: string;
  value: number;
}

function decorate(b: CustomerBillView, view: View): BillRow {
  const pending = b.status === 'PENDING';
  const completed = b.status === 'COMPLETED';
  const showBox = view === 'receivable' && (pending || completed) && (b.canVerify || b.canUnverify);
  return {
    id: b.id,
    who: view === 'receivable' ? b.dinerNickname : b.creditorChefNickname ?? '待接单',
    dishSummary: b.dishSummary,
    paymentText: `${b.amount} ${PAYMENT_LABEL[b.paymentType] ?? b.paymentType}`,
    statusText: BILL_STATUS_LABEL[b.status] ?? b.status,
    status: b.status,
    remark: b.remark,
    timeText: fmtTime(b.createdAt),
    pending,
    showBox,
    checked: showBox && completed,
    busy: false,
  };
}

function toSummaryRows(summary: Record<string, number>): SummaryRow[] {
  return summaryRows(summary).map((r) => ({ ...r, emoji: PAYMENT_EMOJI[r.key] ?? '', label: PAYMENT_LABEL[r.key] ?? r.key }));
}

/**
 * 大厨「账单」（非原生 Tab 页，内嵌 <hk-tab-bar>；绝不能裸调 this.getTabBar()）：
 * 「TA 欠我的（可核销）」/「我欠 TA 的（只读）」双视角 + 四维未完成欠账汇总 + 明细。
 * 核销只能勾 PENDING ↔ COMPLETED（PATCH /bills/:id/status），防自销账由后端铁律兜底（403）。
 */
Page({
  data: {
    view: 'receivable' as View,
    summaryRows: [] as SummaryRow[],
    pendingTotal: 0,
    items: [] as BillRow[],
    loading: true,
    switching: false,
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
  async refresh() {
    const view = this.data.view;
    this.setData({ loading: true });
    try {
      const res: BillsView = await v104.bills(view);
      if (view !== this.data.view) return; // 切页签竞态：丢弃旧视角的回包
      const rows = toSummaryRows(res.pendingSummary);
      this.setData({ summaryRows: rows, pendingTotal: rows.reduce((s, r) => s + r.value, 0), items: res.items.map((b) => decorate(b, view)) });
    } catch {
      /* handled */
    } finally {
      this.setData({ loading: false });
    }
  },
  onView(e: WechatMiniprogram.TouchEvent<{ view: View }>) {
    const view = e.currentTarget.dataset.view;
    if (!view || view === this.data.view) return;
    this.setData({ view, items: [], summaryRows: [], pendingTotal: 0 });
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
