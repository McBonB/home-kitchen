import { rewards, rewardRedemptions, verifyRedemption, type RewardItem } from '../../../services/api';
import { fmtTime } from '../../../services/fmt';

type Seg = 'wallet' | 'config';
interface CardRow { id: string; rewardTitle: string; coinCost: number; dinerNickname: string; status: string; timeText: string; usedTimeText: string; verifiedByNickname: string | null }
interface ItemRow { id: string; title: string; description: string | null; coinCost: number; isActive: boolean; costText: string }

/** 大厨奖励商店（普通子页）：待兑现卡包 + 已兑现记录 / 特权券列表（查看 + 上下架）。 */
Page({
  data: {
    seg: 'wallet' as Seg,
    pending: [] as CardRow[],
    used: [] as CardRow[],
    items: [] as ItemRow[],
    loading: true,
    verifyingId: '' as string,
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

  // ---------- 兑现 ----------
  async onVerify(e: WechatMiniprogram.TouchEvent<{ id: string; title: string }>) {
    const { id, title } = e.currentTarget.dataset;
    if (!id || this.data.verifyingId) return; // 防双击
    this.setData({ verifyingId: id });
      try {
      await verifyRedemption(id);
      wx.showToast({ title: `「${title ?? ''}」已兑现 `, icon: 'success' });
        await this.refresh();
      } catch {
      /* 409 已兑现：Toast 已由 api 层处理；以服务端为准刷新 */
    try {
      await this.refresh();
    } catch {
        /* handled */
    }
    } finally {
      this.setData({ verifyingId: '' });
    }
  },

  async onToggleActive(e: WechatMiniprogram.TouchEvent<{ id: string; active: boolean; title: string }>) {
    const { id, active, title } = e.currentTarget.dataset;
    if (!id || this.data.togglingId) return;
    this.setData({ togglingId: id });
    try {
      await rewards.setActive(id, !active);
      wx.showToast({ title: active ? `「${title ?? ''}」已下架` : `「${title ?? ''}」已上架`, icon: 'none' });
      await this.refresh();
    } catch {
      /* handled */
    } finally {
      this.setData({ togglingId: '' });
    }
  },
});
