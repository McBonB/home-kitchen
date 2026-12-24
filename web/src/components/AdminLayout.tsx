import { useApp } from '../lib/app-context';
import { Link, navigate, usePath } from '../lib/router';
import { useLock } from '../lib/hooks';
import { toast, toastError } from './Toast';

export const PREVIEW_KEY = 'hk_admin_preview';
export const isPreviewing = (): boolean => sessionStorage.getItem(PREVIEW_KEY) === '1';

interface NavItem { to: string; label: string; match: (p: string) => boolean }
const NAV_GROUPS: Array<{ title: string; items: NavItem[] }> = [
  {
    title: '菜单管理', items: [
      { to: '/chef/kitchen', label: '🍳 菜单与菜谱', match: (p) => p.startsWith('/chef/kitchen') || p.startsWith('/chef/dish-edit') },
      { to: '/chef/ingredients', label: '🥬 原材料字典', match: (p) => p.startsWith('/chef/ingredients') },
      { to: '/chef/rewards', label: '🎁 奖励商店', match: (p) => p.startsWith('/chef/rewards') },
    ],
  },
  {
    title: '厨房日常', items: [
      { to: '/chef/orders', label: '📥 接单与做饭', match: (p) => p.startsWith('/chef/orders') },
      { to: '/chef/inventory', label: '🧊 仓库与冰箱', match: (p) => p.startsWith('/chef/inventory') },
      { to: '/chef/shopping', label: '🛒 买菜清单', match: (p) => p.startsWith('/chef/shopping') },
      { to: '/chef/bills', label: '🧾 心意账单', match: (p) => p.startsWith('/chef/bills') },
      { to: '/dining', label: '🍜 出去吃', match: (p) => p.startsWith('/dining') },
    ],
  },
  { title: '系统设置', items: [{ to: '/chef/settings', label: '⚙️ 小馆设置', match: (p) => p.startsWith('/chef/settings') }] },
];

/** 「预览食客端」：先记标记再换视角，落回食客首页；标记在「返回后台」或以大厨身份进站时清掉 */
export function useEnterPreview(): [boolean, () => void] {
  const { switchRole, refreshMe } = useApp();
  const [busy, run] = useLock();
  const go = () => run(async () => {
    try {
      sessionStorage.setItem(PREVIEW_KEY, '1');
      await switchRole('DINER');
      await refreshMe();
      toast('已进入食客端预览', 'ok');
      navigate('/', true);
    } catch (e) { sessionStorage.removeItem(PREVIEW_KEY); toastError(e); }
  });
  return [busy, go];
}

/** 宽屏大厨后台左侧固定导航（< 960px 由 CSS 隐藏，手机走底部 TabBar） */
export function AdminSidebar() {
  const { me, logout } = useApp();
  const path = usePath();
  const [busy, preview] = useEnterPreview();
  return (
    <aside className="admin-side" aria-label="后台导航">
      <div className="admin-brand">
        <img src="/kitchen/icon.svg" alt="" />
        <div>
          <div className="admin-brand-name">私家小馆</div>
          <div className="admin-brand-sub">管理后台</div>
        </div>
      </div>
      <div className="admin-kitchen">
        <div className="admin-kitchen-name ellipsis" title={me.kitchen.name}>{me.kitchen.name}</div>
        <div className="admin-kitchen-user tiny">{me.user.nickname ?? '（未命名）'} · 大厨</div>
      </div>
      <nav className="admin-nav">
        {NAV_GROUPS.map((g) => (
          <div key={g.title} className="admin-nav-group">
            <div className="admin-nav-title">{g.title}</div>
            {g.items.map((it) => {
              const on = it.match(path);
              return (
                <Link key={it.to} to={it.to} className={`admin-nav-item ${on ? 'on' : ''}`} aria-current={on ? 'page' : undefined}>
                  <span>{it.label}</span>
                </Link>
              );
            })}
          </div>
        ))}
      </nav>
      <div className="admin-side-foot">
        <button type="button" className="btn secondary sm admin-side-btn" disabled={busy} onClick={preview}>👁 预览食客端</button>
        <button type="button" className="btn ghost sm admin-side-btn" onClick={logout}>退出登录</button>
      </div>
    </aside>
  );
}

/** 食客端预览时顶部的细条：一键切回大厨后台 */
export function PreviewBanner() {
  const { switchRole, refreshMe } = useApp();
  const [busy, run] = useLock();
  /** 切回大厨：先换 token 成功再清标记，换失败时仍留在预览态可重试 */
  const back = () => run(async () => {
    try {
      await switchRole('CHEF');
      sessionStorage.removeItem(PREVIEW_KEY);
      await refreshMe();
      toast('已回到大厨管理后台', 'ok');
      navigate('/chef/kitchen', true);
    } catch (e) { toastError(e); }
  });
  return (
    <div className="preview-bar" role="status">
      <span>当前为食客端预览</span>
      <button type="button" className="btn sm" disabled={busy} onClick={back}>返回大厨管理后台</button>
    </div>
  );
}
