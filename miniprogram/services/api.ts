import { Role, ROLES, ORDER_STATUS } from '../shared/constants';

/** 默认生产域名；本地联调可在 onboarding 页改成 http://127.0.0.1:<PORT>/api/v1（持久化在本地存储） */
export const DEFAULT_BASE_URL = 'https://xiaofan.store/api/v1';
const K_BASE = 'hk_api_base';
const K_TOKEN = 'hk_token';
const K_ROLE = 'hk_role';

export interface ApiErrorPayload {
  code: string;
  message: string;
  details?: unknown;
}

export class ApiError extends Error {
  code: string;
  status: number;
  details?: unknown;
  constructor(status: number, payload: ApiErrorPayload) {
    super(payload?.message || `请求失败（${status}）`);
    this.name = 'ApiError';
    this.status = status;
    this.code = payload?.code || 'UNKNOWN';
    this.details = payload?.details;
  }
}

export function getBaseUrl(): string {
  const v = wx.getStorageSync<string>(K_BASE);
  return typeof v === 'string' && v ? v : DEFAULT_BASE_URL;
}
export function setBaseUrl(url: string): void {
  wx.setStorageSync(K_BASE, url.replace(/\/+$/, ''));
}
export function getToken(): string {
  const v = wx.getStorageSync<string>(K_TOKEN);
  return typeof v === 'string' ? v : '';
}
export function setToken(token: string): void {
  if (token) wx.setStorageSync(K_TOKEN, token);
  else wx.removeStorageSync(K_TOKEN);
}
export function getRole(): string {
  const v = wx.getStorageSync<string>(K_ROLE);
  return typeof v === 'string' ? v : '';
}
export function setRole(role: Role): void {
  wx.setStorageSync(K_ROLE, role);
}
export function isRole(v: string): v is Role {
  return (ROLES as readonly string[]).includes(v);
}

export function newIdempotencyKey(): string {
  return `idem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  data?: unknown;
  /** 为 true 时附带 Idempotency-Key（可用同一个键重试） */
  idempotencyKey?: string;
  /** false = 不带 token、不触发静默重登 */
  auth?: boolean;
  /** 静默：失败时不弹统一 Toast */
  silent?: boolean;
  /** true = 401 时不要 reLaunch 回入驻页（调用方就在入驻页，自己做后续处理） */
  noReenter?: boolean;
}

let reloginPromise: Promise<boolean> | null = null;

/** 微信静默登录：wx.login → POST /auth/wx-login；已入驻则换到新 token */
export async function silentRelogin(): Promise<boolean> {
  if (reloginPromise) return reloginPromise;
  reloginPromise = (async () => {
    try {
      const { code } = await wxLogin();
      const res = await request<{ joined: boolean; token?: string; currentRole?: string }>('/auth/wx-login', {
        method: 'POST',
        data: { code },
        auth: false,
        silent: true,
      });
      if (res.joined && res.token) {
        setToken(res.token);
        if (res.currentRole && isRole(res.currentRole)) setRole(res.currentRole);
        return true;
      }
      setToken('');
      return false;
    } catch {
      return false;
    } finally {
      reloginPromise = null;
    }
  })();
  return reloginPromise;
}

function wxLogin(): Promise<WechatMiniprogram.LoginSuccessCallbackResult> {
  return new Promise((resolve, reject) => wx.login({ success: resolve, fail: reject }));
}

export async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const method = opts.method ?? 'GET';
  const useAuth = opts.auth !== false;
  const header: Record<string, string> = { 'content-type': 'application/json' };
  if (useAuth) {
    const token = getToken();
    if (token) header.authorization = `Bearer ${token}`;
  }
  if (opts.idempotencyKey) header['idempotency-key'] = opts.idempotencyKey;

  const doRequest = () =>
    new Promise<WechatMiniprogram.RequestSuccessCallbackResult>((resolve, reject) =>
      wx.request({ url: `${getBaseUrl()}${path}`, method: method as WechatMiniprogram.RequestOption['method'], data: opts.data as string | WechatMiniprogram.IAnyObject | ArrayBuffer | undefined, header, success: resolve, fail: reject }),
    );

  let res: WechatMiniprogram.RequestSuccessCallbackResult;
  try {
    res = await doRequest();
  } catch (e) {
    if (!opts.silent) wx.showToast({ title: '网络不给力，稍后再试', icon: 'none' });
    throw new ApiError(0, { code: 'NETWORK_ERROR', message: '网络不给力，稍后再试' });
  }

  // 401：静默重登一次后重试；仍未登录则回入驻页
  if (res.statusCode === 401 && useAuth) {
    const ok = await silentRelogin();
    if (ok) {
      header.authorization = `Bearer ${getToken()}`;
      res = await new Promise<WechatMiniprogram.RequestSuccessCallbackResult>((resolve, reject) =>
        wx.request({ url: `${getBaseUrl()}${path}`, method: method as WechatMiniprogram.RequestOption['method'], data: opts.data as string | WechatMiniprogram.IAnyObject | ArrayBuffer | undefined, header, success: resolve, fail: reject }),
      );
      if (res.statusCode !== 401) return unwrap<T>(res, opts);
    }
    setToken('');
    if (!opts.noReenter) wx.reLaunch({ url: '/pages/onboarding/index' });
    throw new ApiError(401, { code: 'UNAUTHORIZED', message: '请先入驻小馆' });
  }
  return unwrap<T>(res, opts);
}

function unwrap<T>(res: WechatMiniprogram.RequestSuccessCallbackResult, opts: RequestOptions): T {
  const body = res.data as { ok?: boolean; data?: T; error?: ApiErrorPayload } | string;
  const parsed = typeof body === 'string' ? safeParse(body) : body;
  if (res.statusCode >= 200 && res.statusCode < 300 && parsed && parsed.ok) return parsed.data as T;
  const payload: ApiErrorPayload = parsed && parsed.error ? parsed.error : { code: 'HTTP_ERROR', message: `请求失败（${res.statusCode}）` };
  if (!opts.silent) wx.showToast({ title: payload.message, icon: 'none' });
  throw new ApiError(res.statusCode, payload);
}

function safeParse(s: string): { ok?: boolean; data?: unknown; error?: ApiErrorPayload } | null {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

// ---------- 类型（与后端 /api/v1 契约对应，本件只用到最薄闭环的部分） ----------
export interface Me {
  user: { id: string; nickname: string | null; avatarUrl: string | null };
  kitchen: { id: string; name: string; chefStatus: string; chefStatusNote: string | null };
  currentRole: Role;
  coinBalance: number;
  allowedPaymentTypes: string[];
}
export interface MenuDish {
  id: string;
  categoryId: string;
  name: string;
  coverUrl: string | null;
  cookMinutes: number;
  defaultPaymentType: string;
  defaultPrice: number;
  tasteOptions: string[];
  isActive: boolean;
  ingredientCount: number;
  stepCount: number;
}
export interface Menu {
  kitchen: { id: string; name: string; chefStatus: string; chefStatusNote: string | null };
  categories: Array<{ id: string; name: string; slotType: string; sortOrder: number }>;
  dishes: MenuDish[];
}
export interface OrderItem {
  id: string;
  dishId: string;
  dishNameSnapshot: string;
  paymentTypeSnapshot: string;
  unitPriceSnapshot: number;
  quantity: number;
  tasteTags: string[];
  itemNote: string | null;
}
export interface Order {
  id: string;
  kitchenId: string;
  dinerId: string;
  chefId: string | null;
  mealType: string;
  status: (typeof ORDER_STATUS)[number] | string;
  note: string | null;
  inventoryDeducted: boolean;
  createdAt: string;
  servedAt: string | null;
  items: OrderItem[];
}

export const ORDER_STATUS_LABEL: Record<string, string> = {
  PENDING: '待接单',
  PREPARING: '备菜中',
  COOKING: '烹饪中',
  SERVED: '已开饭',
  CANCELLED: '已取消',
};
export const PAYMENT_LABEL: Record<string, string> = { COIN: '金币', HUG: '拥抱', KISS: '亲吻', SLEEP: '睡觉' };

// ---------- 接口封装 ----------
export const api = {
  wxLogin: (code: string) =>
    request<{ joined: boolean; token?: string; preToken?: string; user: { id: string; nickname: string | null } }>('/auth/wx-login', {
      method: 'POST',
      data: { code },
      auth: false,
    }),
  me: () => request<Me>('/auth/me'),
  switchRole: (role: Role) => request<{ currentRole: Role; token: string; kitchenId: string }>('/auth/role', { method: 'PATCH', data: { role } }),
  menu: () => request<Menu>('/menu'),
  orders: () => request<{ items: Order[] }>('/orders'),
  createOrder: (payload: { mealType?: string; note?: string; items: Array<{ dishId: string; quantity: number; tasteTags?: string[] }> }, idempotencyKey: string) =>
    request<{ order: Order; replayed: boolean }>('/orders', { method: 'POST', data: payload, idempotencyKey }),
  updateOrderStatus: (id: string, status: string) =>
    request<{ order: Order }>(`/orders/${id}/status`, { method: 'PATCH', data: { status } }),
  kitchenStatus: () => request<{ id: string; name: string; chefStatus: string; chefStatusNote: string | null }>('/kitchen/status'),
  dailyCoinStatus: () => request<{ claimDate: string; claimed: boolean; amount: number; coinBalance: number }>('/coins/daily-status'),
};

/** 带 Authorization 头的 join（预登录态 token 走 header） */
export async function joinWithPreToken(preToken: string, passcode: string, role: Role) {
  const header: Record<string, string> = { 'content-type': 'application/json', authorization: `Bearer ${preToken}` };
  const res = await new Promise<WechatMiniprogram.RequestSuccessCallbackResult>((resolve, reject) =>
    wx.request({
      url: `${getBaseUrl()}/auth/join`,
      method: 'POST',
      data: { passcode, role },
      header,
      success: resolve,
      fail: reject,
    }),
  );
  const body = res.data as { ok?: boolean; data?: { token: string; kitchenId: string; currentRole: Role; user: { id: string } }; error?: ApiErrorPayload };
  if (res.statusCode === 200 && body?.ok && body.data?.token) return body.data;
  throw new ApiError(res.statusCode, body?.error ?? { code: 'HTTP_ERROR', message: `入驻失败（${res.statusCode}）` });
}

/** 视角切换后落到对应首页 */
export function goRoleHome(role: Role): void {
  if (role === 'CHEF') wx.switchTab({ url: '/pages/chef/orders/index' });
  else wx.switchTab({ url: '/pages/diner/menu/index' });
}
