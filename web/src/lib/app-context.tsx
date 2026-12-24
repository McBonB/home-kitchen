import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { api, setToken, setUnauthorizedHandler, type Me } from '../services/api';
import { navigate } from './router';

/** 购物车条目：同一菜品 + 同口味 + 同备注合并；rescue = 走冰箱急救特惠 */
export interface CartLine {
  key: string;
  dishId: string;
  name: string;
  coverUrl: string | null;
  slotType: string | null;
  paymentType: string;
  unitPrice: number;
  quantity: number;
  tasteTags: string[];
  itemNote: string;
  rescue?: boolean;
}

interface AppState {
  me: Me;
  refreshMe: () => Promise<Me>;
  switchRole: (role: 'CHEF' | 'DINER') => Promise<void>;
  logout: () => void;
  cart: CartLine[];
  addToCart: (line: Omit<CartLine, 'key'>) => void;
  setCartQty: (key: string, qty: number) => void;
  removeFromCart: (key: string) => void;
  clearCart: () => void;
}

const Ctx = createContext<AppState | null>(null);

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useApp 必须在 AppProvider 内使用');
  return v;
}

function lineKey(l: Omit<CartLine, 'key'>): string {
  return [l.dishId, [...l.tasteTags].sort().join('|'), l.itemNote.trim(), l.rescue ? 'r' : 'n'].join('::');
}

export function AppProvider({ initial, children }: { initial: Me; children: ReactNode }) {
  const [me, setMe] = useState<Me>(initial);
  const [cart, setCart] = useState<CartLine[]>([]);

  const value = useMemo<AppState>(() => ({
    me,
    refreshMe: async () => { const m = await api.me(); setMe(m); return m; },
    switchRole: async (role) => {
      const r = await api.switchRole(role);
      setToken(r.token);
      setMe((m) => ({ ...m, currentRole: r.currentRole }));
    },
    /** 退出：清 token 并把地址重置回首页，避免下次登录落到退出前的深链 */
  logout: () => { sessionStorage.removeItem('hk_admin_preview'); setToken(''); navigate('/', true); window.location.reload(); },
    cart,
    addToCart: (line) => {
      const key = lineKey(line);
      setCart((c) => {
        const i = c.findIndex((x) => x.key === key);
        if (i >= 0) { const n = [...c]; n[i] = { ...n[i]!, quantity: n[i]!.quantity + line.quantity }; return n; }
        return [...c, { ...line, key }];
      });
    },
    setCartQty: (key, qty) => setCart((c) => c.flatMap((x) => x.key === key ? (qty <= 0 ? [] : [{ ...x, quantity: qty }]) : [x])),
    removeFromCart: (key) => setCart((c) => c.filter((x) => x.key !== key)),
    clearCart: () => setCart([]),
  }), [me, cart]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** 二次打开：有 token 则调 /auth/me 恢复；失败（401 已自动清 token）回登录页 */
export async function bootstrap(): Promise<Me | null> {
  const token = localStorage.getItem('hk_token');
  if (!token) return null;
  setUnauthorizedHandler(null);
  try {
    return await api.me();
  } catch {
    setToken('');
    return null;
  }
}
