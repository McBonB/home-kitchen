import { useApp } from '../lib/app-context';
import { useLock } from '../lib/hooks';
import { navigate } from '../lib/router';
import { toast, toastError } from '../components/Toast';
import { PageHead } from './Menu';

const NAMES: Record<string, string> = { orders: '接单', bills: '账单', inventory: '仓库', shopping: '买菜', kitchen: '厨房' };

/** 大厨视角过渡页：5 Tab 框架已就位，具体页面由 v4-02 落地。 */
export function ChefPlaceholderPage({ tab }: { tab: string }) {
  const { refreshMe, switchRole, me } = useApp();
  const [busy, run] = useLock();
  return (
    <>
      <PageHead title={NAMES[tab] ?? '大厨'} sub="大厨视角 · 这一页还在备菜中" />
      <div className="stack">
        <div className="card stack" style={{ textAlign: 'center', padding: 28, gap: 8 }}>
          <span style={{ fontSize: 44 }}>👨‍🍳</span>
          <div style={{ fontWeight: 700, fontSize: 16 }}>「{NAMES[tab] ?? tab}」页马上就好</div>
          <p className="small muted">大厨端的接单、账单、仓库、买菜、厨房 5 个页面正在 v4-02 里做，先切回食客视角点菜吃饭吧。</p>
          <button type="button" className="btn secondary" disabled={busy} onClick={() => run(async () => {
            try { await switchRole('DINER'); await refreshMe(); toast('已切回食客视角', 'ok'); navigate('/'); }
            catch (e) { toastError(e); }
          })}>🍽 切回食客视角</button>
        </div>
        <p className="tiny" style={{ textAlign: 'center', color: 'var(--text-3)' }}>当前身份：{me.user.nickname || '—'} · {me.kitchen.name}</p>
      </div>
    </>
  );
}
