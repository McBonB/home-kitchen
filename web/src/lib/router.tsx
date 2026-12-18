import { useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';

/** 极简 history 路由（无依赖）：路径以 BASE（/kitchen）为前缀。 */
const BASE = import.meta.env.BASE_URL.replace(/\/$/, '');
const subscribe = (cb: () => void) => {
  window.addEventListener('popstate', cb);
  return () => window.removeEventListener('popstate', cb);
};
export function currentPath(): string {
  const p = window.location.pathname;
  if (BASE && p.startsWith(BASE)) return p.slice(BASE.length) || '/';
  return p || '/';
}
export function usePath(): string {
  return useSyncExternalStore(subscribe, currentPath, () => '/');
}
export function navigate(to: string, replace = false): void {
  const url = to.startsWith('/') ? `${BASE}${to === '/' ? '/' : to}` : `${BASE}/${to}`;
  if (replace) window.history.replaceState(null, '', url);
  else window.history.pushState(null, '', url);
  window.dispatchEvent(new PopStateEvent('popstate'));
}
export function Link({ to, children, className, ...rest }: { to: string; children: ReactNode; className?: string } & Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, 'href'>) {
  return (
    <a href={`${BASE}${to}`} className={className} {...rest} onClick={(e) => {
      if (e.metaKey || e.ctrlKey || e.button !== 0) return;
      e.preventDefault();
      navigate(to);
    }}>{children}</a>
  );
}
/** 路由表：精确匹配优先，其次「前缀 + :param」 */
export type Route = { path: string; element: ReactNode };
export function matchPath(pattern: string, path: string): Record<string, string> | null {
  if (pattern === path) return {};
  const pp = pattern.split('/'); const xp = path.split('/');
  if (pp.length !== xp.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < pp.length; i++) {
    const a = pp[i] ?? ''; const b = xp[i] ?? '';
    if (a.startsWith(':')) { if (!b) return null; params[a.slice(1)] = decodeURIComponent(b); }
    else if (a !== b) return null;
  }
  return params;
}
export { BASE };

/** 当前地址的查询参数（裸路径，不含 hash）；地址变化时重渲染 */
let qCacheKey = '';
let qCache: Record<string, string> = {};
export function currentQuery(): Record<string, string> {
  // getSnapshot 必须在地址不变时返回同一个引用，否则 useSyncExternalStore 会无限重渲染
  const key = window.location.search;
  if (key !== qCacheKey) {
    const out: Record<string, string> = {};
    new URLSearchParams(key).forEach((v, k) => { out[k] = v; });
    qCacheKey = key;
    qCache = out;
  }
  return qCache;
}
export function useQuery(): Record<string, string> {
  return useSyncExternalStore(subscribe, currentQuery, () => ({}));
}
