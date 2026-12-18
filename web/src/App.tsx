import { useEffect, useState } from 'react';
import type { Me } from './services/api';
import { AppProvider, bootstrap, useApp } from './lib/app-context';
import { BASE, matchPath, navigate, usePath } from './lib/router';
import { Toaster } from './components/Toast';
import { TabBar } from './components/TabBar';
import { LoginPage, installUnauthorizedHandler } from './pages/Login';
import { MenuPage } from './pages/Menu';
import { BlindboxPage } from './pages/Blindbox';
import { WishPage } from './pages/Wish';
import { OrdersPage } from './pages/Orders';
import { ReviewPage } from './pages/Review';
import { MinePage } from './pages/Mine';
import { RewardsPage } from './pages/Rewards';
import { ChefPlaceholderPage } from './pages/ChefPlaceholder';

const DINER_TABS = [
  { to: '/', icon: '🍽️', label: '点菜', match: (p: string) => p === '/' || p.startsWith('/blindbox') || p.startsWith('/wish') },
  { to: '/orders', icon: '🧾', label: '订单' },
  { to: '/review', icon: '📸', label: '打卡' },
  { to: '/mine', icon: '👤', label: '我的', match: (p: string) => p.startsWith('/mine') || p.startsWith('/rewards') },
];
const CHEF_TABS = [
  { to: '/chef/orders', icon: '📥', label: '接单' },
  { to: '/chef/bills', icon: '🧾', label: '账单' },
  { to: '/chef/inventory', icon: '🧊', label: '仓库' },
  { to: '/chef/shopping', icon: '🛒', label: '买菜' },
  { to: '/chef/kitchen', icon: '🍳', label: '厨房' },
];

function resolve(path: string) {
  if (path === '/' || path === '/menu') return { el: <MenuPage />, tab: true };
  if (path === '/blindbox') return { el: <BlindboxPage />, tab: true };
  if (path === '/wish') return { el: <WishPage />, tab: true };
  if (path === '/orders') return { el: <OrdersPage />, tab: true };
  if (path === '/review') return { el: <ReviewPage />, tab: true };
  if (path === '/mine') return { el: <MinePage />, tab: true };
  if (path === '/rewards') return { el: <RewardsPage />, tab: true };
  const chef = matchPath('/chef/:tab', path);
  if (chef) return { el: <ChefPlaceholderPage tab={chef.tab ?? ''} />, tab: true };
  return null;
}

function Shell() {
  const { me } = useApp();
  const path = usePath();
  const chef = me.currentRole === 'CHEF';
  const page = resolve(path);
  useEffect(() => {
    if (!page) navigate(chef ? '/chef/orders' : '/', true);
    else if (chef && !path.startsWith('/chef/')) navigate('/chef/orders', true);
    else if (!chef && path.startsWith('/chef/')) navigate('/', true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, chef, !!page]);
  const tabs = chef ? CHEF_TABS : DINER_TABS;
  return (
    <div className="app">
      <main className={`page ${page?.tab ? '' : 'no-tab'}`} key={path}>{page?.el ?? <div className="empty">页面不存在，正在回首页…</div>}</main>
      {page?.tab && <TabBar tabs={tabs} />}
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
