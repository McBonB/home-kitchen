import { MEAL_TYPES, PAYMENT_TYPES, INTIMATE_BASE, type PaymentType } from '../../../shared/constants';
import { v104, v2, api, ApiError, type MenuV2, type MenuDish, type OrderItemInput, type RescueDish, newIdempotencyKey, PAYMENT_LABEL, CHEF_STATUS_LABEL, setRole, setToken, goRoleHome } from '../../../services/api';

const TIRED_TIP = '大厨今天有点累，先给你上快手菜，慢炖的明天见 💛';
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
  /** 🔥 冰箱急救区特惠：下单时后端实时重验，失效自动回退原价 */
  isRescueSpecial: boolean;
  /** 单价（特惠价 / 默认价）与支付方式，仅用于结算区展示 */
  unitPrice: number;
  paymentType: string;
}
interface RescueRow extends RescueDish {
  priceText: string; // 原价
  rescueText: string; // 特惠价
  expiringText: string;
  slotTypeUi: string;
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

function toUi(menu: MenuV2): UiDish[] {
  const slotByCat = new Map(menu.categories.map((c) => [c.id, c.slotType]));
  return menu.dishes.map((d) => ({ ...d, priceText: priceText(d), slotType: slotByCat.get(d.categoryId) ?? 'OTHER' }));
}
function payText(type: string, price: number): string {
  return price === 0 ? '免单' : `${price} ${PAYMENT_LABEL[type] ?? type}`;
}
function toRescueRow(r: RescueDish): RescueRow {
  const first = r.expiringIngredients[0];
  return {
    ...r,
    priceText: payText(r.originalPaymentType, r.originalPrice),
    rescueText: payText(r.rescuePaymentType, r.rescuePrice),
    expiringText: first ? `拯救临期：${first.name}（剩 ${Math.max(1, Math.round(first.hoursLeft))}h）${r.expiringIngredients.length > 1 ? ` 等 ${r.expiringIngredients.length} 种` : ''}` : '',
    slotTypeUi: r.slotType ?? 'OTHER',
  };
}
/** 结算区亲密折算提示：非特惠、菜品默认是亲密货币时的总基数 → 选定方式的折算预览 */
type Intimate = 'HUG' | 'KISS' | 'SLEEP';
const BASE: Record<string, number> = INTIMATE_BASE;
function conversionHint(cart: CartLine[], byId: Map<string, UiDish>, paymentType: string): string {
  if (!(paymentType in BASE)) return '';
  let base = 0;
  for (const l of cart) {
    if (l.isRescueSpecial) continue;
    const d = byId.get(l.dishId);
    if (d && d.defaultPaymentType in BASE) base += d.defaultPrice * l.quantity * BASE[d.defaultPaymentType];
  }
  if (base === 0) return '';
  const unit = BASE[paymentType];
  const label = PAYMENT_LABEL[paymentType];
  if (base % unit === 0) return paymentType === 'HUG' ? '' : `可折算：≈ ${base / unit} ${label}`;
  // 不整除：预览拆账（如 4 拥抱 选亲吻 → 1 亲吻 + 1 拥抱）
  const ladder: Intimate[] = paymentType === 'SLEEP' ? ['SLEEP', 'KISS', 'HUG'] : paymentType === 'KISS' ? ['KISS', 'HUG'] : ['HUG'];
  const parts: string[] = [];
  let left = base;
  for (const t of ladder) {
    const n = Math.floor(left / BASE[t]);
    if (n > 0) { parts.push(`${n} ${PAYMENT_LABEL[t]}`); left -= n * BASE[t]; }
  }
  return `可折算：${parts.join(' + ')}（总基数守恒）`;
}

/** 食客端「点菜」：领币 + 左右分栏菜单 + 选菜弹窗（口味/单菜备注）+ 悬浮购物车（仅 allowedPaymentTypes 内的支付方式、整单备注、幂等下单）。 */
Page({
  data: {
    categories: [] as MenuV2['categories'],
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
    chefStatus: '',
    chefStatusNote: '',
    tiredTip: '',
    kitchenName: '',
    quickFirst: false,
    rescue: [] as RescueRow[],
    rescueCount: 0,
    convertText: '',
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
    switchingChef: false,
  },
  onShow() {
    // 原生 Tab 页：每次显示都同步自定义 TabBar 的角色 / 高亮，并刷新领币态 / 余额 / 菜单
    this.getTabBar()?.init?.();
    void this.refresh();
  },
  /** 盲盒页「全部加购」回点菜页：把暂存的菜并进购物车（刷新后按最新菜单算价） */
  consumePendingBlindbox(dishes: UiDish[]) {
    const app = getApp<{ globalData: { pendingBlindbox: Array<{ dishId: string; quantity: number }> } }>();
    const pending = app.globalData.pendingBlindbox ?? [];
    if (pending.length === 0) return;
    app.globalData.pendingBlindbox = [];
    const byId = new Map(dishes.map((d) => [d.id, d]));
    const cart = [...this.data.cart];
    let added = 0;
    for (const p of pending) {
      const d = byId.get(p.dishId);
      if (!d) continue;
      const cur = cart.find((l) => l.dishId === d.id);
      const quantity = Math.min(MAX_QTY, (cur?.quantity ?? 0) + p.quantity);
      const next: CartLine = { dishId: d.id, name: d.name, quantity, tasteTags: cur?.tasteTags ?? [], itemNote: cur?.itemNote ?? '', priceText: d.priceText, tasteText: cur?.tasteText ?? '', isRescueSpecial: false, unitPrice: d.defaultPrice, paymentType: d.defaultPaymentType };
      const idx = cart.findIndex((l) => l.dishId === d.id);
      if (idx >= 0) cart[idx] = next; else cart.push(next);
      added += p.quantity;
    }
    this.setData({ cart });
    this.applyCart();
    if (added) wx.showToast({ title: `盲盒 ${added} 道已加购`, icon: 'success' });
  },
  async refresh() {
    this.setData({ loading: true });
    try {
      const [menu, me, daily] = await Promise.all([v2.menuV2(), api.me(), v104.dailyCoinStatus()]);
      const dishes = toUi(menu);
      const allowed = PAYMENT_TYPES.filter((t) => me.allowedPaymentTypes.includes(t));
      const cur = this.data.paymentType as PaymentType | '';
      const paymentType = cur && allowed.includes(cur) ? cur : allowed[0] ?? '';
      const activeCategory = this.data.activeCategory || dishes[0]?.categoryId || '';
      this.setData({
        categories: menu.categories,
        dishes,
        activeCategory,
        chefStatusText: CHEF_STATUS_LABEL[menu.kitchen.chefStatus] ?? menu.kitchen.chefStatus,
        chefStatus: menu.kitchen.chefStatus,
        chefStatusNote: menu.kitchen.chefStatusNote ?? '',
        tiredTip: menu.kitchen.chefStatus === 'TIRED_QUICK_ONLY' ? TIRED_TIP : '',
        kitchenName: menu.kitchen.name,
        quickFirst: !!menu.quickFirst,
        rescue: menu.rescueDishes.map(toRescueRow),
        rescueCount: menu.rescueDishes.length,
        payOptions: allowed.map((t) => ({ type: t, label: PAYMENT_LABEL[t] })),
        paymentType,
        coinBalance: daily.coinBalance,
        claimed: daily.claimedToday,
      });
      this.applyFilter();
      this.applyCart();
      this.consumePendingBlindbox(dishes);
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
    const rescueRow = this.data.rescue.find((r) => r.dishId === p.dish.id);
    const cart =
      p.quantity === 0
        ? rest
        : [...rest, { dishId: p.dish.id, name: p.dish.name, quantity: p.quantity, tasteTags, itemNote, priceText: rescueRow ? rescueRow.rescueText : p.dish.priceText, tasteText: tasteTags.join('、'), isRescueSpecial: !!rescueRow, unitPrice: rescueRow ? rescueRow.rescuePrice : p.dish.defaultPrice, paymentType: rescueRow ? rescueRow.rescuePaymentType : p.dish.defaultPaymentType }];
    this.setData({ cart, pickerOpen: false, picker: null });
    this.applyCart();
  },
  /** 🔥 急救区一键加购（1 份，带特惠标记） */
  onAddRescue(e: WechatMiniprogram.TouchEvent<{ id: string }>) {
    const id = e.currentTarget.dataset.id;
    const row = this.data.rescue.find((r) => r.dishId === id);
    if (!row) return;
    const cur = this.data.cart.find((l) => l.dishId === id);
    const quantity = Math.min(MAX_QTY, (cur?.quantity ?? 0) + 1);
    const cart = [...this.data.cart.filter((l) => l.dishId !== id), { dishId: row.dishId, name: row.name, quantity, tasteTags: cur?.tasteTags ?? [], itemNote: cur?.itemNote ?? '', priceText: row.rescueText, tasteText: cur?.tasteText ?? '', isRescueSpecial: true, unitPrice: row.rescuePrice, paymentType: row.rescuePaymentType }];
    this.setData({ cart });
    this.applyCart();
    wx.showToast({ title: `已加购 ${row.name}（特惠 ${row.rescueText}）`, icon: 'none' });
  },
  onGoBlindbox() {
    wx.navigateTo({ url: '/pages/diner/blindbox/index' });
  },
  /** ✨ 想吃许愿池（普通子页，不带 TabBar） */
  onGoWish() {
    wx.navigateTo({ url: '/pages/diner/wish/index' });
  },
  /** 罢工甩锅：我来接棒当大厨 */
  async onTakeOver() {
    if (this.data.switchingChef) return; // 防连点
    this.setData({ switchingChef: true });
    try {
      const res = await api.switchRole('CHEF');
      setToken(res.token);
      setRole(res.currentRole);
      wx.showToast({ title: '接棒！今日你掌勺', icon: 'success' });
      goRoleHome(res.currentRole);
    } catch {
      /* handled */
    } finally {
      this.setData({ switchingChef: false });
    }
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
      amount += l.unitPrice * l.quantity;
    }
    const label = PAYMENT_LABEL[this.data.paymentType] ?? this.data.paymentType;
    const rescueLines = this.data.cart.filter((l) => l.isRescueSpecial).length;
    this.setData({
      cartCount, count, paymentLabel: label,
      amountText: count === 0 ? '' : rescueLines ? `${amount} ${label} 起（含特惠）` : `${amount} ${label}`,
      convertText: conversionHint(this.data.cart, byId, this.data.paymentType),
    });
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
      const items: Array<OrderItemInput & { isRescueSpecial?: boolean }> = this.data.cart.map((l) => {
        const it: OrderItemInput & { isRescueSpecial?: boolean } = { dishId: l.dishId, quantity: l.quantity, tasteTags: l.tasteTags };
        if (l.itemNote) it.itemNote = l.itemNote;
        if (l.isRescueSpecial) it.isRescueSpecial = true;
        return it;
      });
      const note = this.data.orderNote.trim();
      const key = this.pendingKey ?? newIdempotencyKey();
      this.pendingKey = key;
      const res = await v2.createOrderV2(items, {
        mealType: this.data.mealType,
        paymentType: this.data.paymentType as PaymentType,
        ...(note ? { note } : {}),
      }, key);
      this.pendingKey = null;
      this.setData({ cart: [], cartCount: {}, count: 0, amountText: '', orderNote: '', cartOpen: false });
      if (res.rescueFallbackDishIds.length) {
        const names = res.rescueFallbackDishIds.map((id) => this.data.dishes.find((d) => d.id === id)?.name ?? '').filter(Boolean);
        wx.showToast({ title: `临期食材刚过期，${names.join('、') || '特惠菜'} 已按原价下单`, icon: 'none', duration: 2500 });
      } else wx.showToast({ title: res.replayed ? '这单已经下过啦' : '已下单，等大厨接单', icon: 'success' });
      wx.switchTab({ url: '/pages/diner/order/index' });
    } catch (e) {
      // 参数/菜品问题不值得重试，换新键；网络类错误保留键以便重试
      if (!(e instanceof ApiError) || (e.status >= 400 && e.status < 500)) this.pendingKey = null;
    } finally {
      this.setData({ submitting: false });
    }
  },
});
