import { Role, ROLES } from '../../shared/constants';

/** 自定义底部导航：按当前视角动态渲染 —— 食客 4 Tab（点菜/订单/打卡/我的），大厨 5 Tab（接单/账单/仓库/买菜/厨房）。 */
interface TabItem {
  key: string;
  text: string;
  icon: string;
  url: string;
  /** true = 在 app.json tabBar.list 里，可以 switchTab；false = 普通页，用 reLaunch */
  isTab: boolean;
}

const DINER_TABS: TabItem[] = [
  { key: 'diner-menu', text: '点菜', icon: '🍜', url: '/pages/diner/menu/index', isTab: true },
  { key: 'diner-order', text: '订单', icon: '🧾', url: '/pages/diner/order/index', isTab: true },
  { key: 'diner-review', text: '打卡', icon: '📸', url: '/pages/diner/review/index', isTab: true },
  { key: 'diner-mine', text: '我的', icon: '🙂', url: '/pages/diner/mine/index', isTab: true },
];

const CHEF_TABS: TabItem[] = [
  { key: 'chef-orders', text: '接单', icon: '👨‍🍳', url: '/pages/chef/orders/index', isTab: true },
  { key: 'chef-bills', text: '账单', icon: '💰', url: '/pages/chef/bills/index', isTab: false },
  { key: 'chef-warehouse', text: '仓库', icon: '🧊', url: '/pages/chef/warehouse/index', isTab: false },
  { key: 'chef-shopping', text: '买菜', icon: '🛒', url: '/pages/chef/shopping/index', isTab: false },
  { key: 'chef-kitchen', text: '厨房', icon: '🍳', url: '/pages/chef/kitchen/index', isTab: false },
];

export function tabsFor(role: Role): TabItem[] {
  return role === 'CHEF' ? CHEF_TABS : DINER_TABS;
}

export function currentTabKey(role: Role, route: string): string | null {
  const hit = tabsFor(role).find((t) => t.url === `/${route}`);
  return hit ? hit.key : null;
}

export function normalizeRole(raw: string | undefined | null): Role {
  return raw && (ROLES as readonly string[]).includes(raw) ? (raw as Role) : 'DINER';
}

Component({
  data: {
    role: 'DINER' as Role,
    tabs: DINER_TABS,
    active: '',
  },
  methods: {
    /** 页面 onShow 时调用；不传则读本地存储的角色 */
    init(role?: Role) {
      const r = role ?? normalizeRole(wx.getStorageSync<string>('hk_role'));
      const pages = getCurrentPages();
      const route = pages.length ? pages[pages.length - 1].route ?? '' : '';
      this.setData({ role: r, tabs: tabsFor(r), active: currentTabKey(r, route) ?? '' });
    },
    onTap(e: WechatMiniprogram.TouchEvent<{ index: number }>) {
      const tab = this.data.tabs[e.currentTarget.dataset.index];
      if (!tab || tab.key === this.data.active) return;
      if (tab.isTab) {
        wx.switchTab({ url: tab.url });
        return;
      }
      // 微信 tabBar.list 最多 5 项：大厨后 4 个页面不在 list 里，用 reLaunch 整页切换（页面自身内嵌本导航）
      wx.reLaunch({ url: tab.url });
    },
  },
});
