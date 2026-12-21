import type { Role } from '../../../shared/constants';
import { api, v104, type CustomerBillView, type Me, PAYMENT_LABEL, setRole, setToken, goRoleHome } from '../../../services/api';
import { BILL_STATUS_LABEL, COIN_REASON_LABEL, PAYMENT_EMOJI, fmtTime, summaryRows } from '../../../services/fmt';

interface LedgerItem {
  id: string;
  delta: number;
  balanceAfter: number;
  reason: string;
  createdAt: string;
}
interface LedgerRow {
  id: string;
  deltaText: string;
  pos: boolean;
  reasonText: string;
  balanceText: string;
  timeText: string;
}
interface BillRow {
  id: string;
  dishSummary: string;
  who: string;
  paymentText: string;
  statusText: string;
  status: string;
  remark: string | null;
  timeText: string;
  pending: boolean;
}
interface SummaryRow {
  key: string;
  emoji: string;
  label: string;
  value: number;
}

function decorateBill(b: CustomerBillView): BillRow {
  return {
    id: b.id,
    dishSummary: b.dishSummary,
    who: b.creditorChefNickname ?? '待接单',
    paymentText: `${b.amount} ${PAYMENT_LABEL[b.paymentType] ?? b.paymentType}`,
    statusText: BILL_STATUS_LABEL[b.status] ?? b.status,
    status: b.status,
    remark: b.remark,
    timeText: fmtTime(b.createdAt),
    pending: b.status === 'PENDING',
  };
}

function toLedgerRows(items: LedgerItem[]): LedgerRow[] {
  return items.map((t) => ({
    id: t.id,
    deltaText: `${t.delta > 0 ? '+' : ''}${t.delta}`,
    pos: t.delta > 0,
    reasonText: COIN_REASON_LABEL[t.reason] ?? t.reason,
    balanceText: `余 ${t.balanceAfter}`,
    timeText: fmtTime(t.createdAt),
  }));
}

function toSummaryRows(summary: Record<string, number>): SummaryRow[] {
  return summaryRows(summary).map((r) => ({ ...r, emoji: PAYMENT_EMOJI[r.key] ?? '', label: PAYMENT_LABEL[r.key] ?? r.key }));
}

/** 食客端「我的」：金币余额 / 一键领币 / 金币流水 / 我的账单（严格只读，没有任何核销按钮）/ 切换大厨视角。 */
Page({
  data: {
    me: null as Me | null,
    roleText: '',
    coinBalance: 0,
    claimed: false,
    allowCoinDebt: false,
    claiming: false,
    switching: false,
    ledger: [] as LedgerRow[],
    bills: [] as BillRow[],
    summaryRows: [] as SummaryRow[],
    pendingTotal: 0,
    loading: true,
    nickOpen: false,
    nickDraft: '',
    savingNick: false,
  },
  onShow() {
    // 原生 Tab 页：每次显示都同步自定义 TabBar 的角色 / 高亮
    this.getTabBar()?.init?.();
    void this.refresh();
  },
  onPullDownRefresh() {
    void this.refresh().finally(() => wx.stopPullDownRefresh());
  },
  async refresh() {
    try {
      const [me, daily, ledger, bills] = await Promise.all([api.me(), v104.dailyCoinStatus(), v104.coinLedger(), v104.bills('payable')]);
      const rows = toSummaryRows(bills.pendingSummary);
      this.setData({
        me,
        roleText: me.currentRole === 'CHEF' ? '大厨视角' : '食客视角',
        coinBalance: me.coinBalance,
        claimed: daily.claimedToday,
        allowCoinDebt: daily.allowCoinDebt,
        ledger: toLedgerRows(ledger.items),
        bills: bills.items.map(decorateBill),
        summaryRows: rows,
        pendingTotal: rows.reduce((s, r) => s + r.value, 0),
      });
    } catch {
      /* handled */
    } finally {
      this.setData({ loading: false });
    }
  },

  // ---------- 每日领币 ----------
  async onClaim() {
    if (this.data.claimed || this.data.claiming) return; // 防连点
    this.setData({ claiming: true });
    try {
      const r = await v104.claimDailyCoin();
      this.setData({ coinBalance: r.coinBalance, claimed: true, allowCoinDebt: r.allowCoinDebt });
      wx.showToast({ title: '领到 1 枚金币 🪙', icon: 'success' });
      const ledger = await v104.coinLedger();
      this.setData({ ledger: toLedgerRows(ledger.items) });
    } catch {
      /* 409 已领等：api 层已 Toast；以服务端为准刷新 */
      try {
        const d = await v104.dailyCoinStatus();
        this.setData({ coinBalance: d.coinBalance, claimed: d.claimedToday, allowCoinDebt: d.allowCoinDebt });
      } catch {
        /* handled */
      }
    } finally {
      this.setData({ claiming: false });
    }
  },

  // ---------- 修改昵称 ----------
  noop() {
    /* 阻止点击穿透关闭弹层 */
  },
  onOpenNick() {
    this.setData({ nickOpen: true, nickDraft: this.data.me?.user.nickname ?? '' });
  },
  onCloseNick() {
    if (this.data.savingNick) return;
    this.setData({ nickOpen: false });
  },
  onNickInput(e: WechatMiniprogram.Input) {
    this.setData({ nickDraft: e.detail.value });
  },
  async onSaveNick() {
    if (this.data.savingNick) return;
    const nick = this.data.nickDraft.trim();
    if (!nick) {
      wx.showToast({ title: '先写个昵称吧', icon: 'none' });
      return;
    }
    this.setData({ savingNick: true });
    try {
      await api.updateProfile(nick);
      wx.showToast({ title: '昵称改好了', icon: 'success' });
      this.setData({ nickOpen: false });
      await this.refresh();
    } catch {
      /* api 层已 Toast（含 409 重名提示） */
    } finally {
      this.setData({ savingNick: false });
    }
  },

  // ---------- 🎁 奖励商店 ----------
  onGoRewards() {
    wx.navigateTo({ url: '/pages/diner/rewards/index' });
  },

  // ---------- 今日我来掌勺 ----------
  async onSwitchChef() {
    if (this.data.switching) return; // 防连点
    this.setData({ switching: true });
    try {
      const role: Role = 'CHEF';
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
