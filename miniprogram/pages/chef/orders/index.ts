import { ORDER_FLOW, OrderStatus } from '../../../shared/constants';
import { api, Order, ORDER_STATUS_LABEL, PAYMENT_LABEL } from '../../../services/api';

const NEXT_LABEL: Record<string, string> = { PREPARING: '接单 · 开始备菜', COOKING: '开火 · 烹饪中', SERVED: '开饭啦' };
const CHEF_STATUS_TEXT: Record<string, string> = { OPEN: '火力全开', TIRED_QUICK_ONLY: '有点累·优先快手菜', STRIKE_SWAP: '今日罢工' };

function decorate(o: Order) {
  const idx = (ORDER_FLOW as readonly string[]).indexOf(o.status);
  const next = idx >= 0 && idx + 1 < ORDER_FLOW.length ? ORDER_FLOW[idx + 1] : null;
  return {
    ...o,
    statusText: ORDER_STATUS_LABEL[o.status] ?? o.status,
    nextStatus: next as OrderStatus | null,
    nextLabel: next ? NEXT_LABEL[next] : '',
    timeText: new Date(o.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }),
    paymentText: [...new Set(o.items.map((it) => PAYMENT_LABEL[it.paymentTypeSnapshot] ?? it.paymentTypeSnapshot))].join(' / '),
  };
}

Page({
  data: { orders: [] as Array<ReturnType<typeof decorate>>, loading: true, kitchen: null as { name: string } | null, chefStatusText: '' },
  onShow() {
    this.getTabBar()?.init?.();
    void this.refresh();
  },
  async refresh() {
    this.setData({ loading: true });
    try {
      const [res, kitchen] = await Promise.all([api.orders(), api.kitchenStatus()]);
      this.setData({ orders: res.items.map(decorate), kitchen, chefStatusText: CHEF_STATUS_TEXT[kitchen.chefStatus] ?? kitchen.chefStatus });
    } catch {
      /* handled */
    } finally {
      this.setData({ loading: false });
    }
  },
  onPullDownRefresh() {
    void this.refresh().finally(() => wx.stopPullDownRefresh());
  },
  async onAdvance(e: WechatMiniprogram.TouchEvent<{ id: string; status: OrderStatus }>) {
    const { id, status } = e.currentTarget.dataset;
    try {
      await api.updateOrderStatus(id, status);
      wx.showToast({ title: status === 'SERVED' ? '开饭啦！' : '已推进', icon: 'success' });
      await this.refresh();
    } catch {
      /* handled */
    }
  },
});
