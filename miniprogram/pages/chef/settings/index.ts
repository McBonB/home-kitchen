import { PAYMENT_TYPES, type PaymentType } from '../../../shared/constants';
import { v104, api, PAYMENT_LABEL } from '../../../services/api';
import { fmtTime } from '../../../services/fmt';

interface LogRow {
  id: string;
  eventType: string;
  status: string;
  ok: boolean;
  retryText: string;
  errorMessage: string | null;
  timeText: string;
}
interface MemberRow {
  userId: string;
  nickname: string;
  roleText: string;
  coinBalance: number;
  types: Array<{ type: PaymentType; label: string; on: boolean }>;
  dirty: boolean;
}
interface TestRow {
  url: string;
  status: string;
  ok: boolean;
  retryText: string;
  errorMessage?: string;
}

const ROLE_TEXT: Record<string, string> = { CHEF: '大厨', DINER: '食客' };
const EVENT_TEXT: Record<string, string> = {
  WEBHOOK_TEST: '测通',
  ORDER_CREATED: '新订单',
  ORDER_ITEMS_ADDED: '加菜',
  ORDER_SERVED: '已开饭',
  BILL_REASSIGNED: '改判账单',
};

function parseUrls(text: string): string[] {
  return [...new Set(text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean))];
}

/** 大厨「小馆设置」：Webhook 地址 / 一键测试 / 最近推送；成员可用支付方式分配；金币赊账开关。 */
Page({
  data: {
    loading: true,
    // Webhook
    webhookText: '',
    webhookSaved: [] as string[],
    savingHook: false,
    testingHook: false,
    testSent: null as boolean | null,
    testRows: [] as TestRow[],
    logs: [] as LogRow[],
    // 成员支付方式
    members: [] as MemberRow[],
    savingMember: '',
    // 赊账
    allowCoinDebt: false,
    savingDebt: false,
  },
  onShow() {
    void this.refresh();
  },
  async refresh() {
    this.setData({ loading: true });
    try {
      const [hooks, members, daily] = await Promise.all([v104.getWebhooks(), v104.kitchenMembers(), v104.dailyCoinStatus()]);
      this.setData({
        webhookText: hooks.webhookUrls.join('\n'),
        webhookSaved: hooks.webhookUrls,
        logs: hooks.recentLogs.map((l) => ({
          id: l.id,
          eventType: EVENT_TEXT[l.eventType] ?? l.eventType,
          status: l.status,
          ok: l.status === 'SENT',
          retryText: l.retryCount ? `重试 ${l.retryCount}` : '',
          errorMessage: l.errorMessage,
          timeText: fmtTime(l.createdAt),
        })),
        members: members.items.map((m) => ({
          userId: m.userId,
          nickname: m.nickname || '小馆成员',
          roleText: ROLE_TEXT[m.currentRole] ?? m.currentRole,
          coinBalance: m.coinBalance,
          types: PAYMENT_TYPES.map((t) => ({ type: t, label: PAYMENT_LABEL[t], on: (m.allowedPaymentTypes as readonly string[]).includes(t) })),
          dirty: false,
        })),
        allowCoinDebt: daily.allowCoinDebt,
      });
    } catch {
      /* handled */
    } finally {
      this.setData({ loading: false });
    }
  },

  // ---------- Webhook 地址 ----------
  onWebhookInput(e: WechatMiniprogram.TextareaInput) {
    this.setData({ webhookText: e.detail.value, testSent: null, testRows: [] });
  },
  async onSaveWebhooks() {
    if (this.data.savingHook) return; // 防连点
    const urls = parseUrls(this.data.webhookText);
    if (urls.length > 5) {
      wx.showToast({ title: '最多 5 个地址', icon: 'none' });
      return;
    }
    const bad = urls.find((u) => !/^https?:\/\/\S+$/.test(u));
    if (bad) {
      wx.showToast({ title: '地址要以 http:// 或 https:// 开头', icon: 'none' });
      return;
    }
    this.setData({ savingHook: true });
    try {
      const r = await v104.setWebhooks(urls);
      this.setData({ webhookText: r.webhookUrls.join('\n'), webhookSaved: r.webhookUrls });
      wx.showToast({ title: '已保存', icon: 'success' });
    } catch {
      /* handled */
    } finally {
      this.setData({ savingHook: false });
    }
  },
  async onTestWebhook() {
    if (this.data.testingHook) return; // 防连点
    if (this.data.webhookSaved.length === 0) {
      wx.showToast({ title: '先保存至少一个地址', icon: 'none' });
      return;
    }
    this.setData({ testingHook: true, testSent: null });
    try {
      const r = await v104.testWebhook();
      this.setData({
        testSent: r.sent,
        testRows: r.results.map((x) => ({ url: x.url, status: x.status, ok: x.status === 'SENT', retryText: x.retryCount ? `重试 ${x.retryCount}` : '', errorMessage: x.errorMessage })),
      });
      wx.showToast({ title: r.sent ? '推送成功，去看看群' : '没推出去，看下方原因', icon: r.sent ? 'success' : 'none' });
      const hooks = await v104.getWebhooks();
      this.setData({ logs: hooks.recentLogs.map((l) => ({ id: l.id, eventType: EVENT_TEXT[l.eventType] ?? l.eventType, status: l.status, ok: l.status === 'SENT', retryText: l.retryCount ? `重试 ${l.retryCount}` : '', errorMessage: l.errorMessage, timeText: fmtTime(l.createdAt) })) });
    } catch {
      /* handled */
    } finally {
      this.setData({ testingHook: false });
    }
  },

  // ---------- 成员可用支付方式 ----------
  onToggleType(e: WechatMiniprogram.TouchEvent<{ userId: string; type: string }>) {
    const { userId, type } = e.currentTarget.dataset;
    this.setData({
      members: this.data.members.map((m) => {
        if (m.userId !== userId) return m;
        const t = m.types.find((x) => x.type === type);
        if (!t) return m;
        if (t.on && m.types.filter((x) => x.on).length === 1) {
          wx.showToast({ title: '至少保留一种支付方式', icon: 'none' });
          return m;
        }
        return { ...m, dirty: true, types: m.types.map((x) => (x.type === type ? { ...x, on: !x.on } : x)) };
      }),
    });
  },
  async onSaveMember(e: WechatMiniprogram.TouchEvent<{ userId: string }>) {
    const userId = e.currentTarget.dataset.userId;
    const m = this.data.members.find((x) => x.userId === userId);
    if (!m || this.data.savingMember) return; // 防连点
    const types = m.types.filter((x) => x.on).map((x) => x.type);
    this.setData({ savingMember: userId });
    try {
      const r = await v104.setMemberPaymentMethods(userId, types);
      this.setData({ members: this.data.members.map((x) => (x.userId === userId ? { ...x, dirty: false, types: x.types.map((t) => ({ ...t, on: r.allowedPaymentTypes.includes(t.type) })) } : x)) });
      wx.showToast({ title: `已更新 ${m.nickname}`, icon: 'success' });
    } catch {
      /* handled */
    } finally {
      this.setData({ savingMember: '' });
    }
  },

  // ---------- 金币赊账开关 ----------
  async onCoinDebt(e: WechatMiniprogram.SwitchChange) {
    if (this.data.savingDebt) return; // 防连点
    const allowCoinDebt = !!e.detail.value;
    this.setData({ savingDebt: true });
    try {
      const r = await v104.setCoinDebt(allowCoinDebt);
      this.setData({ allowCoinDebt: r.allowCoinDebt });
      wx.showToast({ title: allowCoinDebt ? '已开放金币赊账' : '已关闭金币赊账', icon: 'none' });
    } catch {
      // 失败：把开关拨回服务端现状
      this.setData({ allowCoinDebt: !allowCoinDebt });
    } finally {
      this.setData({ savingDebt: false });
    }
  },
});
