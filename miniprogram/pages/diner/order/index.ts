import { ORDER_FLOW } from '../../../shared/constants';
import { api, Order, ORDER_STATUS_LABEL, PAYMENT_LABEL } from '../../../services/api';

function decorate(o: Order) {
  const idx = (ORDER_FLOW as readonly string[]).indexOf(o.status);
  return {
    ...o,
    statusText: ORDER_STATUS_LABEL[o.status] ?? o.status,
    step: o.status === 'CANCELLED' ? 0 : idx + 1,
    timeText: new Date(o.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }),
    items: o.items.map((it) => ({ ...it, paymentText: `${it.unitPriceSnapshot} ${PAYMENT_LABEL[it.paymentTypeSnapshot] ?? it.paymentTypeSnapshot}` })),
  };
}

Page({
  data: { orders: [] as Array<ReturnType<typeof decorate>>, loading: true },
  onShow() {
    this.getTabBar()?.init?.();
    void this.refresh();
  },
  async refresh() {
    try {
      const res = await api.orders();
      this.setData({ orders: res.items.map(decorate) });
    } catch {
      /* handled */
    } finally {
      this.setData({ loading: false });
    }
  },
  onPullDownRefresh() {
    void this.refresh().finally(() => wx.stopPullDownRefresh());
  },
});
