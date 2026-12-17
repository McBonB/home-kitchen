import { MEAL_TYPES, PAYMENT_TYPES } from '../../../shared/constants';
import { api, ApiError, Menu, MenuDish, newIdempotencyKey } from '../../../services/api';

const CHEF_STATUS_TEXT: Record<string, string> = { OPEN: '火力全开', TIRED_QUICK_ONLY: '有点累·优先快手菜', STRIKE_SWAP: '今日罢工' };
const PAYMENT_LABEL: Record<string, string> = { COIN: '金币', HUG: '拥抱', KISS: '亲吻', SLEEP: '睡觉' };

interface UiDish extends MenuDish {
  priceText: string;
  slotType: string;
}

function priceText(d: MenuDish): string {
  const label = PAYMENT_LABEL[d.defaultPaymentType] ?? d.defaultPaymentType;
  return d.defaultPrice === 0 ? '免单' : `${d.defaultPrice} ${label}`;
}

Page({
  data: {
    categories: [] as Menu['categories'],
    dishes: [] as UiDish[],
    visibleDishes: [] as UiDish[],
    activeCategory: '',
    cart: {} as Record<string, number>,
    count: 0,
    loading: true,
    submitting: false,
    chefStatusText: '',
    mealType: 'DINNER',
    meals: MEAL_TYPES as readonly string[],
  },
  onShow() {
    // 原生 Tab 页：每次显示都同步自定义 TabBar 的角色 / 高亮
    this.getTabBar()?.init?.();
    void this.refresh();
  },
  async refresh() {
    this.setData({ loading: true });
    try {
      const menu = await api.menu();
      const slotByCat = new Map(menu.categories.map((c) => [c.id, c.slotType]));
      const dishes = menu.dishes.map((d) => ({ ...d, priceText: priceText(d), slotType: slotByCat.get(d.categoryId) ?? 'OTHER' }));
      const activeCategory = this.data.activeCategory || dishes[0]?.categoryId || '';
      this.setData({ categories: menu.categories, dishes, activeCategory, chefStatusText: CHEF_STATUS_TEXT[menu.kitchen.chefStatus] ?? menu.kitchen.chefStatus });
      this.applyFilter();
    } catch {
      /* 统一 Toast 已由 api 层处理 */
    } finally {
      this.setData({ loading: false });
    }
  },
  applyFilter() {
    const id = this.data.activeCategory;
    this.setData({ visibleDishes: id ? this.data.dishes.filter((d) => d.categoryId === id) : this.data.dishes });
  },
  onPickCategory(e: WechatMiniprogram.TouchEvent<{ id: string }>) {
    this.setData({ activeCategory: e.currentTarget.dataset.id });
    this.applyFilter();
  },
  change(dishId: string, delta: number) {
    const cart = { ...this.data.cart };
    const next = Math.max(0, (cart[dishId] ?? 0) + delta);
    if (next === 0) delete cart[dishId];
    else cart[dishId] = next;
    this.setData({ cart, count: Object.values(cart).reduce((a, b) => a + b, 0) });
  },
  onPlus(e: WechatMiniprogram.TouchEvent<{ id: string }>) {
    this.change(e.currentTarget.dataset.id, 1);
  },
  onMinus(e: WechatMiniprogram.TouchEvent<{ id: string }>) {
    this.change(e.currentTarget.dataset.id, -1);
  },
  // 同一次结算复用同一个幂等键：网络重试不会重复下单
  pendingKey: null as string | null,
  async onSubmit() {
    const items = Object.entries(this.data.cart).map(([dishId, quantity]) => ({ dishId, quantity }));
    if (items.length === 0 || this.data.submitting) return;
    this.setData({ submitting: true });
    try {
      const key = this.pendingKey ?? newIdempotencyKey();
      this.pendingKey = key;
      const res = await api.createOrder({ mealType: this.data.mealType, items }, key);
      this.pendingKey = null;
      this.setData({ cart: {}, count: 0 });
      wx.showToast({ title: res.replayed ? '这单已经下过啦' : '已下单，等大厨接单', icon: 'success' });
      wx.switchTab({ url: '/pages/diner/order/index' });
    } catch (e) {
      // 参数/菜品问题不值得重试，换新键；网络类错误保留键以便重试
      if (e instanceof ApiError && e.status >= 400 && e.status < 500) this.pendingKey = null;
      else if (!(e instanceof ApiError)) this.pendingKey = null;
    } finally {
      this.setData({ submitting: false });
    }
  },
  _PAYMENT_TYPES: PAYMENT_TYPES,
});
