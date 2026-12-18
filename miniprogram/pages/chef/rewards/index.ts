import { rewards, rewardRedemptions, verifyRedemption } from '../../../services/api';
import { fmtTime } from '../../../services/fmt';

type Seg = 'wallet' | 'config';
interface CardRow { id: string; rewardTitle: string; coinCost: number; dinerNickname: string; status: string; timeText: string; usedTimeText: string; verifiedByNickname: string | null }
interface ItemRow { id: string; title: string; description: string | null; coinCost: number; isActive: boolean; costText: string }

function emptyForm() {
  return { id: '', title: '', description: '', coinCost: 1 };
}

/** 🎁 大厨奖励商店（普通子页）：待核销卡包 + 已核销记录 / 特权券配置（新增、编辑、上下架）。 */
Page({
  data: {
    seg: 'wallet' as Seg,
    pending: [] as CardRow[],
    used: [] as CardRow[],
    items: [] as ItemRow[],
    loading: true,
    verifyingId: '' as string,
    formOpen: false,
    form: emptyForm(),
    saving: false,
    togglingId: '' as string,
  },
  onShow() {
    void this.refresh();
  },
  onPullDownRefresh() {
    void this.refresh().finally(() => wx.stopPullDownRefresh());
  },
  async refresh() {
    this.setData({ loading: true });
    try {
      const [all, shop] = await Promise.all([rewardRedemptions({ view: 'all' }), rewards.list()]);
      const cards = all.items.map((c) => ({ id: c.id, rewardTitle: c.rewardTitle, coinCost: c.coinCost, dinerNickname: c.dinerNickname, status: c.status, timeText: fmtTime(c.createdAt), usedTimeText: fmtTime(c.usedAt), verifiedByNickname: c.verifiedByNickname }));
      this.setData({
        pending: cards.filter((c) => c.status === 'PENDING'),
        used: cards.filter((c) => c.status === 'USED'),
        items: shop.items.map((i) => ({ id: i.id, title: i.title, description: i.description, coinCost: i.coinCost, isActive: i.isActive, costText: `${i.coinCost} 金币` })),
      });
    } catch {
      /* Toast 已由 api 层处理 */
    } finally {
      this.setData({ loading: false });
    }
  },
  onSeg(e: WechatMiniprogram.TouchEvent<{ seg: Seg }>) {
    const seg = e.currentTarget.dataset.seg;
    if (seg === 'wallet' || seg === 'config') this.setData({ seg });
  },

  // ---------- 核销 ----------
  async onVerify(e: WechatMiniprogram.TouchEvent<{ id: string; title: string }>) {
    const { id, title } = e.currentTarget.dataset;
    if (!id || this.data.verifyingId) return; // 防双击
    this.setData({ verifyingId: id });
    try {
      await verifyRedemption(id);
      wx.showToast({ title: `「${title ?? ''}」已核销 ✓`, icon: 'success' });
      await this.refresh();
    } catch {
      /* 409 已核销：Toast 已由 api 层处理；以服务端为准刷新 */
      try {
        await this.refresh();
      } catch {
        /* handled */
      }
    } finally {
      this.setData({ verifyingId: '' });
    }
  },

  // ---------- 特权券配置 ----------
  onAdd() {
    this.setData({ formOpen: true, form: emptyForm() });
  },
  onEdit(e: WechatMiniprogram.TouchEvent<{ id: string }>) {
    const item = this.data.items.find((i) => i.id === e.currentTarget.dataset.id);
    if (!item) return;
    this.setData({ formOpen: true, form: { id: item.id, title: item.title, description: item.description ?? '', coinCost: item.coinCost } });
  },
  onCloseForm() {
    if (this.data.saving) return;
    this.setData({ formOpen: false });
  },
  noop() {},
  onInputTitle(e: WechatMiniprogram.Input) {
    this.setData({ form: { ...this.data.form, title: e.detail.value } });
  },
  onInputDesc(e: WechatMiniprogram.TextareaInput) {
    this.setData({ form: { ...this.data.form, description: e.detail.value } });
  },
  onInputCost(e: WechatMiniprogram.Input) {
    this.setData({ form: { ...this.data.form, coinCost: Number(e.detail.value) } });
  },
  async onSave() {
    if (!this.data.formOpen || this.data.saving) return; // 防双击
    const f = this.data.form;
    const title = f.title.trim();
    if (!title) return void wx.showToast({ title: '给特权券起个名字', icon: 'none' });
    if (!Number.isInteger(f.coinCost) || f.coinCost < 1 || f.coinCost > 999) return void wx.showToast({ title: '金币价要填 1~999 的整数', icon: 'none' });
    this.setData({ saving: true });
    try {
      const body = { title, description: f.description.trim() || null, coinCost: f.coinCost };
      await (f.id ? rewards.update(f.id, body) : rewards.create(body));
      wx.showToast({ title: f.id ? '已保存' : '已上架', icon: 'success' });
      this.setData({ formOpen: false });
      await this.refresh();
    } catch {
      /* Toast 已由 api 层处理 */
    } finally {
      this.setData({ saving: false });
    }
  },
  async onToggleActive(e: WechatMiniprogram.TouchEvent<{ id: string; active: boolean; title: string }>) {
    const { id, active, title } = e.currentTarget.dataset;
    if (!id || this.data.togglingId) return;
    this.setData({ togglingId: id });
    try {
      await rewards.update(id, { isActive: !active });
      wx.showToast({ title: active ? `「${title ?? ''}」已下架` : `「${title ?? ''}」已上架`, icon: 'none' });
      await this.refresh();
    } catch {
      /* handled */
    } finally {
      this.setData({ togglingId: '' });
    }
  },
});
