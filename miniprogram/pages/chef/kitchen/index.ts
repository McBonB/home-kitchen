import { SLOT_TYPES } from '../../../shared/constants';
import { api, setRole, setToken, goRoleHome, Menu, MenuCategory, MenuDish } from '../../../services/api';

const SLOT_LABEL: Record<string, string> = { MEAT: '荤菜', VEGGIE: '素菜', SOUP: '汤羹', STAPLE: '主食', DRINK: '饮品', OTHER: '其他' };
const SLOT_LABELS = SLOT_TYPES.map((s) => SLOT_LABEL[s]);
const PAYMENT_LABEL: Record<string, string> = { COIN: '金币', HUG: '拥抱', KISS: '亲吻', SLEEP: '哄睡' };

interface UiDish extends MenuDish {
  priceText: string;
  categoryName: string;
  slotType: string;
}

/** 大厨「厨房」：分类与菜品列表入口、下架/上架、跳菜品编辑与原材料字典管理、视角切换。 */
Page({
  data: {
    loading: true,
    categories: [] as Array<MenuCategory & { slotLabel: string; dishCount: number }>,
    dishes: [] as UiDish[],
    visible: [] as UiDish[],
    filter: 'active',
    activeCount: 0,
    inactiveCount: 0,
    addingCategory: false,
    savingCategory: false,
    newCatName: '',
    slotLabels: SLOT_LABELS,
    slotIndex: SLOT_TYPES.length - 1,
  },
  onShow() {
    const tabbar = this.selectComponent('#tabbar') as unknown as { init: () => void } | null;
    tabbar?.init();
    void this.refresh();
  },
  async refresh() {
    this.setData({ loading: true });
    try {
      const menu = await api.menuWithInactive();
      this.applyMenu(menu);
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

  // ---------- 菜品 ----------
  onNewDish() {
    wx.navigateTo({ url: '/pages/chef/dish-edit/index' });
  },
  onEditDish(e: WechatMiniprogram.TouchEvent<{ id: string }>) {
    wx.navigateTo({ url: `/pages/chef/dish-edit/index?id=${e.currentTarget.dataset.id}` });
  },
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

  // ---------- 分类 ----------
  onToggleAddCategory() {
    this.setData({ addingCategory: !this.data.addingCategory, newCatName: '' });
  },
  onNewCatName(e: WechatMiniprogram.Input) {
    this.setData({ newCatName: e.detail.value });
  },
  onPickSlot(e: WechatMiniprogram.PickerChange) {
    this.setData({ slotIndex: Number(e.detail.value) });
  },
  async onSaveCategory() {
    // 重入守卫：连点两下只发一次 POST /categories，不会让用户先看到一个假的「分类已存在」
    if (this.data.savingCategory) return;
    const name = this.data.newCatName.trim();
    if (!name) return void wx.showToast({ title: '先写分类名', icon: 'none' });
    this.setData({ savingCategory: true });
    try {
      await api.createCategory({ name, slotType: SLOT_TYPES[this.data.slotIndex] });
      this.setData({ addingCategory: false, newCatName: '' });
      await this.refresh();
    } catch {
      /* Toast 已由 api 层处理 */
    } finally {
      this.setData({ savingCategory: false });
    }
  },
  onRenameCategory(e: WechatMiniprogram.TouchEvent<{ id: string }>) {
    const cat = this.data.categories.find((c) => c.id === e.currentTarget.dataset.id);
    if (!cat) return;
    wx.showModal({ title: '给分类改名', editable: true, placeholderText: cat.name, success: async (res) => {
      const name = res.content?.trim();
      if (!res.confirm || !name || name === cat.name) return;
      try {
        await api.updateCategory(cat.id, { name });
        await this.refresh();
      } catch {
        /* Toast 已由 api 层处理 */
      }
    } });
  },
  onDeleteCategory(e: WechatMiniprogram.TouchEvent<{ id: string }>) {
    const cat = this.data.categories.find((c) => c.id === e.currentTarget.dataset.id);
    if (!cat) return;
    wx.showModal({ title: `删除分类「${cat.name}」？`, content: '分类下没有菜品才能删。', success: async (res) => {
      if (!res.confirm) return;
      try {
        await api.deleteCategory(cat.id);
        await this.refresh();
      } catch {
        /* Toast 已由 api 层处理 */
      }
    } });
  },

  // ---------- 入口 ----------
  /** 🎁 奖励商店：特权券配置 + 待核销卡包 */
  onGoRewards() {
    wx.navigateTo({ url: '/pages/chef/rewards/index' });
  },
  onGoIngredients() {
    wx.navigateTo({ url: '/pages/chef/ingredient-manage/index' });
  },
  /** 小馆设置：Webhook 推送 / 成员支付方式 / 金币赊账开关 */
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
