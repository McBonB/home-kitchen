import { rewards, rewardRedemptions, PAYMENT_LABEL, type RewardItem, type RewardRedemption } from '../../../services/api';
import { fmtTime } from '../../../services/fmt';

type Seg = 'shop' | 'wallet';
type WalletSeg = 'PENDING' | 'USED';

interface ItemRow extends RewardItem { costText: string; affordable: boolean; off: boolean }
interface CardRow extends RewardRedemption { timeText: string; usedTimeText: string }

/** 🎁 食客奖励商店（普通子页）：金币余额 / 赊账提示 + 可兑特权券 + 我的卡包。 */
Page({
  data: {
    coinBalance: 0,
    allowCoinDebt: false,
    seg: 'shop' as Seg,
    walletSeg: 'PENDING' as WalletSeg,
    items: [] as ItemRow[],
    cards: [] as CardRow[],
    loading: true,
    redeemingId: '' as string,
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
      const [shop, mine] = await Promise.all([rewards.list(), rewardRedemptions()]);
      this.setData({
        coinBalance: shop.coinBalance,
        allowCoinDebt: shop.allowCoinDebt,
        items: shop.items.map((i) => ({ ...i, costText: `${i.coinCost} 金币`, affordable: shop.allowCoinDebt || shop.coinBalance >= i.coinCost, off: !i.isActive })),
        cards: mine.items.map(decorateCard),
      });
    } catch {
      /* Toast 已由 api 层处理 */
    } finally {
      this.setData({ loading: false });
    }
  },
  onSeg(e: WechatMiniprogram.TouchEvent<{ seg: Seg }>) {
    const seg = e.currentTarget.dataset.seg;
    if (seg === 'shop' || seg === 'wallet') this.setData({ seg });
  },
  onWalletSeg(e: WechatMiniprogram.TouchEvent<{ seg: WalletSeg }>) {
    const seg = e.currentTarget.dataset.seg;
    if (seg === 'PENDING' || seg === 'USED') this.setData({ walletSeg: seg });
  },
  onRedeem(e: WechatMiniprogram.TouchEvent<{ id: string; title: string; cost: number; off: boolean; affordable: boolean }>) {
    const { id, title, cost, off, affordable } = e.currentTarget.dataset;
    if (!id || this.data.redeemingId) return; // 防双击
    if (off) return void wx.showToast({ title: '这张特权券已下架', icon: 'none' });
    if (!affordable) return void wx.showToast({ title: '金币不够，先去「我的」领今日金币', icon: 'none' });
    wx.showModal({
      title: '确认兑换',
      content: `用 ${cost} 金币兑换「${title}」？兑换后等大厨核销。`,
      success: (res) => {
        if (res.confirm) void this.doRedeem(id);
      },
    });
  },
  async doRedeem(id: string) {
    this.setData({ redeemingId: id });
    try {
      const r = await rewards.redeem(id);
      wx.showToast({ title: '兑换成功，已放进卡包 🎫', icon: 'success' });
      this.setData({ coinBalance: r.coinBalance, seg: 'wallet', walletSeg: 'PENDING' });
      await this.refresh();
    } catch {
      /* 400 余额不足 / 已下架：Toast 已由 api 层处理；以服务端为准刷新 */
      try {
        await this.refresh();
      } catch {
        /* handled */
      }
    } finally {
      this.setData({ redeemingId: '' });
    }
  },
});

function decorateCard(c: RewardRedemption): CardRow {
  return { ...c, timeText: fmtTime(c.createdAt), usedTimeText: fmtTime(c.usedAt) };
}
