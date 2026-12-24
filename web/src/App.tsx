import { useEffect, useState } from 'react';
import type { Me } from './services/api';
import { AppProvider, bootstrap, useApp } from './lib/app-context';
import { BASE, matchPath, navigate, usePath } from './lib/router';
import { Toaster } from './components/Toast';
import { TabBar } from './components/TabBar';
import { AdminSidebar, PreviewBanner, isPreviewing, PREVIEW_KEY } from './components/AdminLayout';
import { LoginPage, installUnauthorizedHandler } from './pages/Login';
import { MenuPage } from './pages/Menu';
import { DiningOutPage } from './pages/DiningOut';
import { BlindboxPage } from './pages/Blindbox';
import { WishPage } from './pages/Wish';
import { OrdersPage } from './pages/Orders';
import { ReviewPage } from './pages/Review';
import { MinePage } from './pages/Mine';
import { RewardsPage } from './pages/Rewards';
import { ChefOrdersPage } from './pages/chef/Orders';
import { ChefOrderDetailPage } from './pages/chef/OrderDetail';
import { ChefBillsPage } from './pages/chef/Bills';
import { ChefWarehousePage } from './pages/chef/Warehouse';
import { ChefShoppingPage } from './pages/chef/Shopping';
import { ChefKitchenPage } from './pages/chef/Kitchen';
import { ChefDishEditPage } from './pages/chef/DishEdit';
import { ChefIngredientManagePage } from './pages/chef/IngredientManage';
import { ChefSettingsPage } from './pages/chef/Settings';
import { ChefRewardsPage } from './pages/chef/ChefRewards';
import './styles/admin.css';

const DINER_TABS = [
  { to: '/', icon: '🍽️', label: '点菜', match: (p: string) => p === '/' || p.startsWith('/blindbox') || p.startsWith('/wish') },
  { to: '/dining', icon: '🍜', label: '出去吃' },
  { to: '/orders', icon: '🧾', label: '订单' },
  { to: '/review', icon: '📸', label: '打卡' },
  { to: '/mine', icon: '👤', label: '我的', match: (p: string) => p.startsWith('/mine') || p.startsWith('/rewards') },
];
/** 大厨 5 Tab：默认首页是「厨房」；厨房的子页（菜谱编辑 / 原材料 / 设置 / 奖励商店）都归「厨房」高亮 */
const CHEF_HOME = '/chef/kitchen';
const CHEF_TABS = [
  { to: CHEF_HOME, icon: '🍳', label: '厨房', match: (p: string) => p.startsWith('/chef/kitchen') || ['/chef/dish-edit', '/chef/ingredients', '/chef/settings', '/chef/rewards'].some((x) => p.startsWith(x)) },
  { to: '/chef/orders', icon: '📥', label: '接单', match: (p: string) => p.startsWith('/chef/orders') },
  { to: '/chef/bills', icon: '🧾', label: '账单' },
  { to: '/chef/inventory', icon: '🧊', label: '仓库' },
  { to: '/chef/shopping', icon: '🛒', label: '买菜' },
];

function resolve(path: string) {
  if (path === '/' || path === '/menu') return { el: <MenuPage />, tab: true };
  if (path === '/blindbox') return { el: <BlindboxPage />, tab: true };
  if (path === '/wish') return { el: <WishPage />, tab: true };
  if (path === '/dining') return { el: <DiningOutPage />, tab: true };
  if (path === '/orders') return { el: <OrdersPage />, tab: true };
  if (path === '/review') return { el: <ReviewPage />, tab: true };
  if (path === '/mine') return { el: <MinePage />, tab: true };
  if (path === '/rewards') return { el: <RewardsPage />, tab: true };
  // 大厨 5 Tab
  if (path === '/chef/orders') return { el: <ChefOrdersPage />, tab: true };
  if (path === '/chef/bills') return { el: <ChefBillsPage />, tab: true };
  if (path === '/chef/inventory') return { el: <ChefWarehousePage />, tab: true };
  if (path === '/chef/shopping') return { el: <ChefShoppingPage />, tab: true };
  if (path === '/chef/kitchen') return { el: <ChefKitchenPage />, tab: true };
  // 大厨子页（无 TabBar，底部只留安全区）
  const order = matchPath('/chef/orders/:id', path);
  if (order) return { el: <ChefOrderDetailPage />, tab: false };
  if (path === '/chef/dish-edit') return { el: <ChefDishEditPage />, tab: false };
  if (path === '/chef/ingredients') return { el: <ChefIngredientManagePage />, tab: false };
  if (path === '/chef/settings') return { el: <ChefSettingsPage />, tab: false };
  if (path === '/chef/rewards') return { el: <ChefRewardsPage />, tab: false };
  return null;
}

function Shell() {
  const { me } = useApp();
  const path = usePath();
  const chef = me.currentRole === 'CHEF';
  const page = resolve(path);
  useEffect(() => {
    if (!page) navigate(chef ? CHEF_HOME : '/', true);
    // /dining 是双视角共享页：大厨进得去（页内自带返回 /chef/kitchen），其余非 /chef/ 路径才踢回厨房
    else if (chef && !path.startsWith('/chef/') && path !== '/dining') navigate(CHEF_HOME, true);
    else if (!chef && path.startsWith('/chef/')) navigate('/', true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, chef, !!page]);
  const tabs = chef ? CHEF_TABS : DINER_TABS;
  const showTabs = !!page?.tab && !(chef && path === '/dining');
  /** 食客端预览：后台点了「预览食客端」才记标记；以大厨身份进站即清，避免标记残留到下次正常切视角 */
  const preview = !chef && isPreviewing();
  useEffect(() => { if (chef) sessionStorage.removeItem(PREVIEW_KEY); }, [chef]);
  return (
    <div className={`app ${chef ? 'app-admin' : ''}`}>
      {chef && <AdminSidebar />}
      {preview && <PreviewBanner />}
      <main className={`page ${showTabs ? '' : 'no-tab'}`} key={path}>{page?.el ?? <div className="empty">页面不存在，正在回首页…</div>}</main>
      {showTabs && <TabBar tabs={tabs} />}
    </div>
  );
}

export default function App() {
  const [me, setMe] = useState<Me | null | 'loading'>('loading');
  useEffect(() => {
    let alive = true;
    installUnauthorizedHandler(() => { if (alive) setMe(null); });
    void bootstrap().then((m) => { if (alive) setMe(m); });
    return () => { alive = false; };
  }, []);
  useEffect(() => {
    // 去掉 base 后的裸路径（/kitchen/x）也能打开
    if (!window.location.pathname.startsWith(BASE)) navigate(window.location.pathname, true);
  }, []);
  if (me === 'loading') return <div className="app"><div className="page"><div className="skeleton" style={{ marginTop: 20 }} /></div></div>;
  if (me === null) return (
    <div className="app">
      <LoginPage onLoggedIn={() => { void bootstrap().then(setMe); }} />
      <Toaster />
    </div>
  );
  return (
    <AppProvider initial={me}>
      <Shell />
      <Toaster />
    </AppProvider>
  );
}
