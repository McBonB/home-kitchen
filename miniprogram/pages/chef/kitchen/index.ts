import { api, PAYMENT_LABEL, setRole, setToken, goRoleHome, type Menu, type MenuCategory, type MenuDish } from '../../../services/api';

const SLOT_LABEL: Record<string, string> = { MEAT: '荤菜', VEGGIE: '素菜', SOUP: '汤羹', STAPLE: '主食', DRINK: '饮品', OTHER: '其他' };

interface UiDish extends MenuDish {
  priceText: string;
  categoryName: string;
  slotType: string;
}

interface UiCat extends MenuCategory {
  slotLabel: string;
  dishCount: number;
  tabCount: number;
}

/** 大厨「厨房」：分类胶囊筛选 + 菜品在售/已下架一键切换 + 奖励兑现与小馆设置入口 + 视角切换。 */
Page({
  data: {
    loading: true,
    categories: [] as UiCat[],
    dishes: [] as UiDish[],
    visible: [] as UiDish[],
    filter: 'active' as 'active' | 'inactive',
    selectedCat: '',
    catTouched: false,
    activeCount: 0,
    inactiveCount: 0,
    tabTotal: 0,
  },
  onShow() {
    const tabbar = this.selectComponent('#tabbar') as unknown as { init: () => void } | null;
    tabbar?.init();
    void this.refresh();
  },
  async refresh() {
    this.setData({ loading: true });
    try {
      this.applyMenu(await api.menuWithInactive());
    } catch {
      /* Toast 已由 api 层处理 */
    } finally {
      this.setData({ loading: false });
    }
  },
  applyMenu(menu: Menu) {
    const byId = new Map(menu.categories.map((c) => [c.id, c]));
    const dishes: UiDish[] = menu.dishes.map((d) => {
      const cat = byId.get(d.categoryId);
      const label = PAYMENT_LABEL[d.defaultPaymentType] ?? d.defaultPaymentType;
      return { ...d, categoryName: cat?.name ?? '', slotType: cat?.slotType ?? 'OTHER', priceText: d.defaultPrice === 0 ? '免单' : `${d.defaultPrice} ${label}` };
    });
    const count = (id: string) => dishes.filter((d) => d.categoryId === id).length;
    const categories: UiCat[] = menu.categories.map((c) => ({
      ...c,
      slotLabel: SLOT_LABEL[c.slotType] ?? c.slotType,
      dishCount: count(c.id),
      tabCount: 0,
    }));
    // 首次进入且在售菜较多时，默认落在第一个有菜的分类，避免一次渲染 200 个卡片节点
    let selectedCat = this.data.selectedCat;
    if (!this.data.catTouched) {
      const firstNonEmpty = categories.find((c) => dishes.some((d) => d.isActive && d.categoryId === c.id));
      selectedCat = firstNonEmpty?.id ?? '';
    } else if (selectedCat && !byId.has(selectedCat)) {
      selectedCat = '';
    }
    this.setData({
      categories,
      dishes,
      selectedCat,
      activeCount: dishes.filter((d) => d.isActive).length,
      inactiveCount: dishes.filter((d) => !d.isActive).length,
    });
    this.applyFilter();
  },
  applyFilter() {
    const active = this.data.filter === 'active';
    const tabDishes = this.data.dishes.filter((d) => d.isActive === active);
    const categories = this.data.categories.map((c) => ({
      ...c,
      tabCount: tabDishes.filter((d) => d.categoryId === c.id).length,
    }));
    let selectedCat = this.data.selectedCat;
    // 当前分类在当前在售/已下架页签下空了、但其他分类还有菜时，自动回落到「全部」
    if (selectedCat && tabDishes.length > 0 && !tabDishes.some((d) => d.categoryId === selectedCat)) {
      selectedCat = '';
    }
    const visible = selectedCat ? tabDishes.filter((d) => d.categoryId === selectedCat) : tabDishes;
    this.setData({ categories, selectedCat, visible, tabTotal: tabDishes.length });
  },
  onFilter(e: WechatMiniprogram.TouchEvent<{ filter: 'active' | 'inactive' }>) {
    const next = e.currentTarget.dataset.filter;
    // 切到「已下架」时默认展示全部分类下架菜，切回「在售」时保留用户选过的分类
    const selectedCat = next === 'inactive' ? '' : this.data.selectedCat;
    this.setData({ filter: next, selectedCat });
    this.applyFilter();
  },
  onCatFilter(e: WechatMiniprogram.TouchEvent<{ id: string }>) {
    this.setData({ selectedCat: e.currentTarget.dataset.id ?? '', catTouched: true });
    this.applyFilter();
  },

  // ---------- 菜品：一键上架 / 下架 ----------
  async onToggleDish(e: WechatMiniprogram.TouchEvent<{ id: string; active: boolean }>) {
    const { id, active } = e.currentTarget.dataset;
    try {
      if (active) {
        const r = await api.deactivateDish(id);
        if (!r.isActive) wx.showToast({ title: '已下架', icon: 'none' });
      } else {
        await api.updateDish(id, { isActive: true });
        wx.showToast({ title: '已上架', icon: 'success' });
      }
      } catch {
      /* Toast 已由 api 层处理；这里吞掉避免未处理的 Promise 拒绝 */
      }
        await this.refresh();
  },

  // ---------- 入口 ----------
  /** 奖励商店：待兑现卡包 + 特权券上下架 */
  onGoRewards() {
    wx.navigateTo({ url: '/pages/chef/rewards/index' });
  },
  /** 小馆设置：成员支付方式 / 金币预支开关 / 特惠单 / 临期播报时间 */
  onGoSettings() {
    wx.navigateTo({ url: '/pages/chef/settings/index' });
  },
  async onBackDiner() {
    const res = await api.switchRole('DINER');
    setToken(res.token);
    setRole(res.currentRole);
    goRoleHome(res.currentRole);
  },
});
