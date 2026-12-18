import { Link, usePath } from '../lib/router';
import type { ReactNode } from 'react';

interface Tab { to: string; icon: string; label: string; match?: (p: string) => boolean; badge?: ReactNode }

export function TabBar({ tabs }: { tabs: Tab[] }) {
  const path = usePath();
  return (
    <nav className="tabbar" aria-label="主导航">
      {tabs.map((t) => {
        const on = t.match ? t.match(path) : path === t.to || path.startsWith(t.to + '/');
        return (
          <Link key={t.to} to={t.to} className={`tab ${on ? 'on' : ''}`} aria-current={on ? 'page' : undefined}>
            <span className="ico" style={{ position: 'relative' }}>{t.icon}{t.badge}</span>
            <span>{t.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
