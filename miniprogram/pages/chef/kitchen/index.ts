import { api, PAYMENT_LABEL, setRole, setToken, goRoleHome, type Menu, type MenuCategory, type MenuDish } from '../../../services/api';

const SLOT_LABEL: Record<string, string> = { MEAT: '荤菜', VEGGIE: '素菜', SOUP: '汤羹', STAPLE: '主食', DRINK: '饮品', OTHER: '其他' };

interface UiDish extends MenuDish {
  priceText: string;
  categoryName: string;
  slotType: string;
}

/** 大厨「厨房」：菜品在售/已下架一键切换、分类只读汇总、奖励核销与小馆设置入口、视角切换。 */
Page({
  data: {
    loading: true,
    categories: [] as Array<MenuCategory & { slotLabel: string; dishCount: number }>,
    dishes: [] as UiDish[],
    visible: [] as UiDish[],
    filter: 'active',
    activeCount: 0,
    inactiveCount: 0,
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
    this.setData({
      categories: menu.categories.map((c) => ({ ...c, slotLabel: SLOT_LABEL[c.slotType] ?? c.slotType, dishCount: count(c.id) })),
      dishes,
      activeCount: dishes.filter((d) => d.isActive).length,
      inactiveCount: dishes.filter((d) => !d.isActive).length,
    });
    this.applyFilter();
  },
  applyFilter() {
    const active = this.data.filter === 'active';
    this.setData({ visible: this.data.dishes.filter((d) => d.isActive === active) });
  },
  onFilter(e: WechatMiniprogram.TouchEvent<{ filter: 'active' | 'inactive' }>) {
    this.setData({ filter: e.currentTarget.dataset.filter });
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
  /** 奖励商店：待核销卡包 + 特权券上下架 */
  onGoRewards() {
    wx.navigateTo({ url: '/pages/chef/rewards/index' });
  },
  /** 小馆设置：成员支付方式 / 金币赊账开关 / 特惠单 / 临期播报时间 */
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
