import { PAYMENT_TYPES, type PaymentType } from '../../../shared/constants';
import { api, v104, v2, setRole, setToken, goRoleHome, PAYMENT_LABEL, RESCUE_MODE_LABEL, type RescueDiscountMode } from '../../../services/api';

interface MemberRow {
  userId: string;
  nickname: string;
  roleText: string;
  coinBalance: number;
  types: Array<{ type: PaymentType; label: string; on: boolean }>;
  dirty: boolean;
}

const ROLE_TEXT: Record<string, string> = { CHEF: '大厨', DINER: '食客' };
const RESCUE_OPTIONS: RescueDiscountMode[] = ['DOWNGRADE_ONE', 'FREE', 'OFF'];
const HOURS = Array.from({ length: 24 }, (_, i) => i);

/** 大厨「小馆设置」：家庭成员与微信邀请；成员可用支付方式分配；金币预支开关；冰箱急救区特惠；每日临期播报时间。 */
Page({
  data: {
    loading: true,
    // v6：家庭成员与邀请
    inviteCode: '',
    inviteKitchenName: '',
    inviteMemberCount: 0,
    rotatingInvite: false,
    // 成员支付方式
    members: [] as MemberRow[],
    savingMember: '',
    // 预支
    allowCoinDebt: false,
    savingDebt: false,
    // v2：急救区特惠 / 每日播报
    rescueOptions: RESCUE_OPTIONS.map((m) => ({ mode: m, label: RESCUE_MODE_LABEL[m] })),
    rescueMode: 'DOWNGRADE_ONE' as RescueDiscountMode,
    savingRescue: false,
    hours: HOURS,
    digestHourIndex: 9,
    savingHour: false,
    switching: false,
  },
  onShow() {
    void this.refresh();
  },
  async refresh() {
    this.setData({ loading: true });
    try {
      // 邀请码只静默预热；拿不到（含刷新失败）就清空旧码，「微信邀请」按钮禁用、分享退化为普通入驻页，不发失效或错家庭的码
      const [members, daily, kitchen, invite] = await Promise.all([v104.kitchenMembers(), v104.dailyCoinStatus(), v2.kitchenStatusV2(), api.kitchenInvite().catch(() => null)]);
      this.setData({
        inviteCode: invite?.inviteCode ?? '',
        inviteKitchenName: invite?.kitchenName ?? '',
        inviteMemberCount: invite?.memberCount ?? 0,
        members: members.items.map((m) => ({
          userId: m.userId,
          nickname: m.nickname || '小馆成员',
          roleText: ROLE_TEXT[m.currentRole] ?? m.currentRole,
          coinBalance: m.coinBalance,
          types: PAYMENT_TYPES.map((t) => ({ type: t, label: PAYMENT_LABEL[t], on: (m.allowedPaymentTypes as readonly string[]).includes(t) })),
          dirty: false,
        })),
        allowCoinDebt: daily.allowCoinDebt,
        rescueMode: kitchen.rescueDiscountMode,
        digestHourIndex: Math.max(0, Math.min(23, kitchen.expiryDigestHour)),
      });
    } catch {
      /* handled */
    } finally {
      this.setData({ loading: false });
    }
  },

  // ---------- v6：家庭成员与邀请 ----------
  /** 微信分享邀请卡片：path 带邀请码，家人点开即进入驻页场景 A；没码时退化为普通入驻页 */
  onShareAppMessage() {
    return {
      title: '邀请你加入「' + (this.data.inviteKitchenName || '私家小馆') + '」，今天吃什么由你点',
      path: this.data.inviteCode ? '/pages/onboarding/index?invite=' + encodeURIComponent(this.data.inviteCode) : '/pages/onboarding/index',
    };
  },
  /** 重置邀请链接：先二次确认；从点第一下起就上锁，防连点把新码再重置掉 */
  onRotateInvite() {
    if (this.data.rotatingInvite) return; // 防连点
    this.setData({ rotatingInvite: true });
    wx.showModal({
      title: '重置邀请链接',
      content: '旧邀请会立刻作废，已发出去的卡片打不开。确定重置吗？',
      confirmText: '重置',
      success: (r) => {
        if (r.confirm) void this.doRotateInvite();
        else this.setData({ rotatingInvite: false });
      },
      fail: () => this.setData({ rotatingInvite: false }),
    });
  },
  async doRotateInvite() {
    try {
      const r = await api.rotateKitchenInvite();
      this.setData({ inviteCode: r.inviteCode, inviteKitchenName: r.kitchenName, inviteMemberCount: r.memberCount });
      wx.showToast({ title: '旧邀请已作废，已生成新邀请', icon: 'none' });
    } catch {
      /* handled */
    } finally {
      this.setData({ rotatingInvite: false });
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

  // ---------- 金币预支开关 ----------
  async onCoinDebt(e: WechatMiniprogram.SwitchChange) {
    if (this.data.savingDebt) return; // 防连点
    const allowCoinDebt = !!e.detail.value;
    this.setData({ savingDebt: true });
    try {
      const r = await v104.setCoinDebt(allowCoinDebt);
      this.setData({ allowCoinDebt: r.allowCoinDebt });
      wx.showToast({ title: allowCoinDebt ? '已开放金币预支' : '已关闭金币预支', icon: 'none' });
    } catch {
      // 失败：把开关拨回服务端现状
      this.setData({ allowCoinDebt: !allowCoinDebt });
    } finally {
      this.setData({ savingDebt: false });
    }
  },

  // ---------- v2：冰箱急救区特惠模式 ----------
  async onPickRescue(e: WechatMiniprogram.TouchEvent<{ mode: RescueDiscountMode }>) {
    const mode = e.currentTarget.dataset.mode;
    if (!mode || mode === this.data.rescueMode || this.data.savingRescue) return; // 防连点
    const prev = this.data.rescueMode;
    this.setData({ rescueMode: mode, savingRescue: true });
    try {
      const r = await v2.setV2Settings({ rescueDiscountMode: mode });
      this.setData({ rescueMode: r.rescueDiscountMode });
      wx.showToast({ title: `急救区：${RESCUE_MODE_LABEL[r.rescueDiscountMode]}`, icon: 'none' });
    } catch {
      this.setData({ rescueMode: prev }); // 失败拨回
    } finally {
      this.setData({ savingRescue: false });
    }
  },
  // ---------- v2：每日临期播报时间（东八区 0–23 点） ----------
  async onPickHour(e: WechatMiniprogram.PickerChange) {
    const hour = Number(e.detail.value);
    if (!Number.isInteger(hour) || hour < 0 || hour > 23 || hour === this.data.digestHourIndex || this.data.savingHour) return;
    this.setData({ digestHourIndex: hour, savingHour: true });
    try {
      const r = await v2.setV2Settings({ expiryDigestHour: hour });
      this.setData({ digestHourIndex: r.expiryDigestHour });
      wx.showToast({ title: `每天 ${r.expiryDigestHour} 点播报`, icon: 'none' });
    } catch {
      /* handled */
    } finally {
      this.setData({ savingHour: false });
    }
  },
  async onBackDiner() {
    if (this.data.switching) return;
    this.setData({ switching: true });
    try {
      const res = await api.switchRole('DINER');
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
