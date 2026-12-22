import { Role, ROLES } from '../shared/constants';

/**
 * 自定义底部导航：按当前视角动态渲染 —— 食客 3 Tab（点菜/订单/我的），大厨 5 Tab（接单/账单/仓库/买菜/厨房）。
 * 图标一律用单个 BMP 内的安全字符（审核机没有彩色 Emoji 字体，高版本 Emoji 会渲染成方框豆腐块）。
 */
interface TabItem {
  key: string;
  /** 圆徽里的单字 */
  icon: string;
  text: string;
  url: string;
  /** true = 在 app.json tabBar.list 里，可以 switchTab；false = 普通页，用 reLaunch */
  isTab: boolean;
}

const DINER_TABS: TabItem[] = [
  { key: 'diner-menu', icon: '菜', text: '点菜', url: '/pages/diner/menu/index', isTab: true },
  { key: 'diner-order', icon: '单', text: '订单', url: '/pages/diner/order/index', isTab: true },
  { key: 'diner-mine', icon: '我', text: '我的', url: '/pages/diner/mine/index', isTab: true },
];

const CHEF_TABS: TabItem[] = [
  { key: 'chef-orders', icon: '接', text: '接单', url: '/pages/chef/orders/index', isTab: true },
  { key: 'chef-bills', icon: '账', text: '账单', url: '/pages/chef/bills/index', isTab: false },
  { key: 'chef-warehouse', icon: '库', text: '仓库', url: '/pages/chef/warehouse/index', isTab: false },
  { key: 'chef-shopping', icon: '买', text: '买菜', url: '/pages/chef/shopping/index', isTab: false },
  { key: 'chef-kitchen', icon: '厨', text: '厨房', url: '/pages/chef/kitchen/index', isTab: false },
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
