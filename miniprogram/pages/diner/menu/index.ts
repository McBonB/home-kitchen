import { MEAL_TYPES, PAYMENT_TYPES, type PaymentType } from '../../../shared/constants';
import { v104, api, ApiError, type Menu, type MenuDish, type OrderItemInput, newIdempotencyKey, PAYMENT_LABEL } from '../../../services/api';

const CHEF_STATUS_TEXT: Record<string, string> = { OPEN: '火力全开', TIRED_QUICK_ONLY: '有点累·优先快手菜', STRIKE_SWAP: '今日罢工' };
const MEAL_LABEL: Record<string, string> = { BREAKFAST: '早餐', LUNCH: '午餐', DINNER: '晚餐', SUPPER: '夜宵' };
const MAX_TASTE_TAGS = 5;
const MAX_QTY = 20;

interface UiDish extends MenuDish {
  priceText: string;
  slotType: string;
}
/** 购物车里的一行：同一道菜只占一行（口味/备注以最后一次选菜弹窗为准） */
interface CartLine {
  dishId: string;
  name: string;
  quantity: number;
  tasteTags: string[];
  itemNote: string;
  priceText: string;
  tasteText: string;
}
interface TasteChip {
  label: string;
  on: boolean;
}
interface Picker {
  dish: UiDish;
  quantity: number;
  tastes: TasteChip[];
  itemNote: string;
}

function priceText(d: MenuDish): string {
  const label = PAYMENT_LABEL[d.defaultPaymentType] ?? d.defaultPaymentType;
  return d.defaultPrice === 0 ? '免单' : `${d.defaultPrice} ${label}`;
}

function toUi(menu: Menu): UiDish[] {
  const slotByCat = new Map(menu.categories.map((c) => [c.id, c.slotType]));
  return menu.dishes.map((d) => ({ ...d, priceText: priceText(d), slotType: slotByCat.get(d.categoryId) ?? 'OTHER' }));
}

/** 食客端「点菜」：领币 + 左右分栏菜单 + 选菜弹窗（口味/单菜备注）+ 悬浮购物车（仅 allowedPaymentTypes 内的支付方式、整单备注、幂等下单）。 */
Page({
  data: {
    categories: [] as Menu['categories'],
    dishes: [] as UiDish[],
    visibleDishes: [] as UiDish[],
    activeCategory: '',
    cart: [] as CartLine[],
    cartCount: {} as Record<string, number>,
    count: 0,
    amountText: '',
    paymentLabel: '',
    loading: true,
    submitting: false,
    chefStatusText: '',
    kitchenName: '',
    coinBalance: 0,
    claimed: false,
    claiming: false,
    payOptions: [] as Array<{ type: string; label: string }>,
    paymentType: '',
    mealType: 'DINNER',
    mealLabels: MEAL_TYPES.map((m) => MEAL_LABEL[m]),
    mealIndex: MEAL_TYPES.indexOf('DINNER'),
    orderNote: '',
    cartOpen: false,
    pickerOpen: false,
    picker: null as Picker | null,
  },
  onShow() {
    // 原生 Tab 页：每次显示都同步自定义 TabBar 的角色 / 高亮，并刷新领币态 / 余额 / 菜单
    this.getTabBar()?.init?.();
    void this.refresh();
  },
  async refresh() {
    this.setData({ loading: true });
    try {
      const [menu, me, daily] = await Promise.all([api.menu(), api.me(), v104.dailyCoinStatus()]);
      const dishes = toUi(menu);
      const allowed = PAYMENT_TYPES.filter((t) => me.allowedPaymentTypes.includes(t));
      const cur = this.data.paymentType as PaymentType | '';
      const paymentType = cur && allowed.includes(cur) ? cur : allowed[0] ?? '';
      const activeCategory = this.data.activeCategory || dishes[0]?.categoryId || '';
      this.setData({
        categories: menu.categories,
        dishes,
        activeCategory,
        chefStatusText: CHEF_STATUS_TEXT[menu.kitchen.chefStatus] ?? menu.kitchen.chefStatus,
        kitchenName: menu.kitchen.name,
        payOptions: allowed.map((t) => ({ type: t, label: PAYMENT_LABEL[t] })),
        paymentType,
        coinBalance: daily.coinBalance,
        claimed: daily.claimedToday,
      });
      this.applyFilter();
      this.applyCart();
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

  // ---------- 每日领币 ----------
  async onClaim() {
    if (this.data.claimed || this.data.claiming) return; // 防连点
    this.setData({ claiming: true });
    try {
      const r = await v104.claimDailyCoin();
      this.setData({ coinBalance: r.coinBalance, claimed: true });
      wx.showToast({ title: '领到 1 枚金币 🪙', icon: 'success' });
    } catch (e) {
      // 409：别处已领过 → 以服务端为准刷新领币态
      if (e instanceof ApiError && e.code === 'DAILY_COIN_ALREADY_CLAIMED') this.setData({ claimed: true });
    } finally {
      this.setData({ claiming: false });
    }
  },

  // ---------- 选菜弹窗：口味标签 + 单菜备注 ----------
  onOpenPicker(e: WechatMiniprogram.TouchEvent<{ id: string }>) {
    const dish = this.data.dishes.find((d) => d.id === e.currentTarget.dataset.id);
    if (!dish) return;
    const line = this.data.cart.find((l) => l.dishId === dish.id);
    this.setData({
      pickerOpen: true,
      picker: {
        dish,
        quantity: line?.quantity ?? 1,
        tastes: dish.tasteOptions.map((t) => ({ label: t, on: !!line?.tasteTags.includes(t) })),
        itemNote: line?.itemNote ?? '',
      },
    });
  },
  onClosePicker() {
    this.setData({ pickerOpen: false, picker: null });
  },
  onPickerQty(e: WechatMiniprogram.TouchEvent<{ delta: number }>) {
    const p = this.data.picker;
    if (!p) return;
    const quantity = Math.min(MAX_QTY, Math.max(0, p.quantity + Number(e.currentTarget.dataset.delta)));
    this.setData({ picker: { ...p, quantity } });
  },
  onToggleTaste(e: WechatMiniprogram.TouchEvent<{ index: number }>) {
    const p = this.data.picker;
    if (!p) return;
    const i = Number(e.currentTarget.dataset.index);
    const chip = p.tastes[i];
    if (!chip) return;
    if (!chip.on && p.tastes.filter((t) => t.on).length >= MAX_TASTE_TAGS) {
      wx.showToast({ title: `口味最多选 ${MAX_TASTE_TAGS} 个`, icon: 'none' });
      return;
    }
    const tastes = p.tastes.map((t, idx) => (idx === i ? { ...t, on: !t.on } : t));
    this.setData({ picker: { ...p, tastes } });
  },
  onPickerNote(e: WechatMiniprogram.Input) {
    const p = this.data.picker;
    if (p) this.setData({ picker: { ...p, itemNote: e.detail.value } });
  },
  onPickerConfirm() {
    const p = this.data.picker;
    if (!p) return;
    const tasteTags = p.tastes.filter((t) => t.on).map((t) => t.label);
    const itemNote = p.itemNote.trim();
    const rest = this.data.cart.filter((l) => l.dishId !== p.dish.id);
    const cart =
      p.quantity === 0
        ? rest
        : [...rest, { dishId: p.dish.id, name: p.dish.name, quantity: p.quantity, tasteTags, itemNote, priceText: p.dish.priceText, tasteText: tasteTags.join('、') }];
    this.setData({ cart, pickerOpen: false, picker: null });
    this.applyCart();
  },
  onRemoveLine(e: WechatMiniprogram.TouchEvent<{ dishId: string }>) {
    this.setData({ cart: this.data.cart.filter((l) => l.dishId !== e.currentTarget.dataset.dishId) });
    this.applyCart();
  },
  applyCart() {
    const byId = new Map(this.data.dishes.map((d) => [d.id, d]));
    const cartCount: Record<string, number> = {};
    let count = 0;
    let amount = 0;
    for (const l of this.data.cart) {
      cartCount[l.dishId] = (cartCount[l.dishId] ?? 0) + l.quantity;
      count += l.quantity;
      amount += (byId.get(l.dishId)?.defaultPrice ?? 0) * l.quantity;
    }
    const label = PAYMENT_LABEL[this.data.paymentType] ?? this.data.paymentType;
    this.setData({ cartCount, count, paymentLabel: label, amountText: amount === 0 ? '' : `${amount} ${label}` });
  },

  // ---------- 购物车结算区 ----------
  onOpenCart() {
    if (this.data.count === 0) {
      wx.showToast({ title: '先挑几道菜吧', icon: 'none' });
      return;
    }
    this.setData({ cartOpen: true });
  },
  onCloseCart() {
    if (!this.data.submitting) this.setData({ cartOpen: false });
  },
  onMealChange(e: WechatMiniprogram.PickerChange) {
    const mealIndex = Number(e.detail.value);
    this.setData({ mealIndex, mealType: MEAL_TYPES[mealIndex] ?? 'DINNER' });
  },
  onPayChange(e: WechatMiniprogram.TouchEvent<{ type: string }>) {
    const type = e.currentTarget.dataset.type;
    if (!this.data.payOptions.some((o) => o.type === type)) return;
    this.setData({ paymentType: type });
    this.applyCart();
  },
  onOrderNote(e: WechatMiniprogram.TextareaInput) {
    this.setData({ orderNote: e.detail.value });
  },
  noop() {},
  // 同一次结算复用同一个幂等键：网络重试不会重复下单
  pendingKey: null as string | null,
  async onSubmit() {
    if (this.data.count === 0 || this.data.submitting) return; // 防连点
    this.setData({ submitting: true });
    try {
      const items: OrderItemInput[] = this.data.cart.map((l) => {
        const it: OrderItemInput = { dishId: l.dishId, quantity: l.quantity, tasteTags: l.tasteTags };
        if (l.itemNote) it.itemNote = l.itemNote;
        return it;
      });
      const note = this.data.orderNote.trim();
      const key = this.pendingKey ?? newIdempotencyKey();
      this.pendingKey = key;
      const res = await v104.createOrder(items, {
        mealType: this.data.mealType,
        paymentType: this.data.paymentType as PaymentType,
        ...(note ? { note } : {}),
      }, key);
      this.pendingKey = null;
      this.setData({ cart: [], cartCount: {}, count: 0, amountText: '', orderNote: '', cartOpen: false });
      wx.showToast({ title: res.replayed ? '这单已经下过啦' : '已下单，等大厨接单', icon: 'success' });
      wx.switchTab({ url: '/pages/diner/order/index' });
    } catch (e) {
      // 参数/菜品问题不值得重试，换新键；网络类错误保留键以便重试
      if (!(e instanceof ApiError) || (e.status >= 400 && e.status < 500)) this.pendingKey = null;
    } finally {
      this.setData({ submitting: false });
    }
  },
});
