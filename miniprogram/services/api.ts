import { Role, ROLES, ORDER_STATUS, STORAGE_ZONES, STOCK_STATUS, PAYMENT_TYPES, type OrderStatus, type PaymentType } from '../shared/constants';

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
  const header: Record<string, string> = opts.data !== undefined ? { 'content-type': 'application/json' } : {};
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

function safeParse<T = unknown>(s: string): { ok?: boolean; data?: T; error?: ApiErrorPayload } | null {
  try {
    return JSON.parse(s) as { ok?: boolean; data?: T; error?: ApiErrorPayload } | null;
  } catch {
    return null;
  }
}

/** 把后端返回的站内图片地址（/uploads/…）拼成可访问的绝对地址；已是 http(s) 的原样返回 */
export function resolveMediaUrl(url: string | null | undefined): string {
  if (!url) return '';
  if (/^https?:\/\//.test(url)) return url;
  if (url.startsWith('/uploads/')) {
    const base = getBaseUrl().replace(/\/api\/v1\/?$/, '');
    return `${base}${url}`;
  }
  if (url.startsWith('/assets/')) return url;
  return url;
}

/** 服务端上传目录的站内路径前缀（后端 POST /media/upload 的 url 都以它开头） */
export const UPLOAD_URL_PREFIX = '/uploads/';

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
  categories: MenuCategory[];
  dishes: MenuDish[];
}
export interface MenuCategory { id: string; name: string; slotType: string; sortOrder: number }
export interface Ingredient {
  id: string;
  name: string;
  unit: string;
  iconKey: string | null;
  imageUrl: string | null;
  storageZone: string;
  trackingMode: string;
  defaultShelfLifeDays: number;
  expiryWarnDays: number;
  stockStatus: string;
  dishCount: number;
}
export type IngredientInput = Omit<Ingredient, 'id' | 'stockStatus' | 'dishCount'>;
export interface DishIngredient { id: string; ingredientId: string; name: string; unit: string; iconKey: string | null; imageUrl: string | null; quantity: number; isOptional: boolean }
export interface RecipeStep { id: string; stepOrder: number; instruction: string; imageUrl: string | null }
export interface DishDetail {
  id: string; kitchenId: string; categoryId: string; categoryName: string | null; slotType: string | null; name: string; coverUrl: string | null;
  cookMinutes: number; defaultPaymentType: string; defaultPrice: number; tasteOptions: string[]; isActive: boolean; createdAt: string;
  ingredients: DishIngredient[]; steps: RecipeStep[];
}
export interface DishIngredientInput { ingredientId: string; quantity: number; isOptional: boolean }
export interface RecipeStepInput { instruction: string; imageUrl: string | null }
export type DishInput = Omit<DishDetail, 'id' | 'kitchenId' | 'categoryName' | 'slotType' | 'createdAt' | 'ingredients' | 'steps'> & {
  ingredients: DishIngredientInput[]; steps: RecipeStepInput[];
};
export interface UploadedMedia { url: string; width: number; height: number; size: number }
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
  // ---------- 菜单 / 分类 / 菜品 / 原材料 ----------
  menuWithInactive: () => request<Menu>('/menu?includeInactive=true'),
  categories: () => request<{ items: MenuCategory[] }>('/categories'),
  createCategory: (data: { name: string; slotType?: string; sortOrder?: number }) => request<MenuCategory>('/categories', { method: 'POST', data }),
  updateCategory: (id: string, data: Partial<{ name: string; slotType: string; sortOrder: number }>) => request<MenuCategory>(`/categories/${id}`, { method: 'PATCH', data }),
  deleteCategory: (id: string) => request<{ id: string }>(`/categories/${id}`, { method: 'DELETE' }),
  dish: (id: string) => request<DishDetail>(`/dishes/${id}`),
  createDish: (data: DishInput) => request<DishDetail>('/dishes', { method: 'POST', data }),
  updateDish: (id: string, data: Partial<DishInput>) => request<DishDetail>(`/dishes/${id}`, { method: 'PATCH', data }),
  deactivateDish: (id: string) => request<{ id: string; isActive: boolean }>(`/dishes/${id}`, { method: 'DELETE' }),
  ingredients: (q: { storageZone?: string; trackingMode?: string; q?: string } = {}) =>
    request<{ items: Ingredient[] }>(`/ingredients?${Object.entries(q).filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v!)}`).join('&')}`),
  createIngredient: (data: IngredientInput) => request<Ingredient>('/ingredients', { method: 'POST', data }),
  updateIngredient: (id: string, data: Partial<IngredientInput>) => request<Ingredient>(`/ingredients/${id}`, { method: 'PATCH', data }),
  dailyCoinStatus: () => request<{ claimDate: string; claimed: boolean; amount: number; coinBalance: number }>('/coins/daily-status'),
  getInventory: (zone?: StorageZone) => request<Inventory>(`/inventory${zone ? `?zone=${zone}` : ''}`),
  addInventoryBatch: (payload: { ingredientId: string; qty: number; shelfLifeDays?: number; expiresAt?: string; purchasedAt?: string; note?: string }) =>
    request<{ batch: InventoryBatch }>('/inventory/batches', { method: 'POST', data: payload }),
  updateInventoryBatch: (id: string, payload: { remainingQty: number; discard?: boolean; expiresAt?: string; note?: string }) =>
    request<{ batch: InventoryBatch }>(`/inventory/batches/${id}`, { method: 'PATCH', data: payload }),
  updateIngredientStockStatus: (id: string, stockStatus: StockStatus) =>
    request<{ ingredient: { id: string; stockStatus: StockStatus } }>(`/inventory/ingredients/${id}/status`, { method: 'PATCH', data: { stockStatus } }),
  getInventoryLogs: (q?: { ingredientId?: string; reason?: string; limit?: number }) => {
    const parts: string[] = [];
    if (q?.ingredientId) parts.push(`ingredientId=${encodeURIComponent(q.ingredientId)}`);
    if (q?.reason) parts.push(`reason=${encodeURIComponent(q.reason)}`);
    if (q?.limit) parts.push(`limit=${q.limit}`);
    return request<{ items: InventoryLogItem[]; now: string }>(`/inventory/logs${parts.length ? `?${parts.join('&')}` : ''}`);
  },
};

// ---------- 仓库（保质期食材库） ----------
export type StorageZone = (typeof STORAGE_ZONES)[number];
export type ExpiryBadge = 'CRITICAL' | 'WARNING' | 'FRESH' | 'EMPTY';
export type StockStatus = (typeof STOCK_STATUS)[number];
export const STORAGE_ZONE_LABEL: Record<StorageZone, string> = { FRIDGE: '冷藏', FREEZER: '冷冻', PANTRY: '室温', SEASONING: '调料' };
export const STOCK_STATUS_LABEL: Record<StockStatus, string> = { SUFFICIENT: '充足', LOW: '快用完', OUT: '已缺货' };
export const INVENTORY_LOG_REASON_LABEL: Record<string, string> = {
  PURCHASE_IN: '采购入库',
  MANUAL_IN: '手工入库',
  ORDER_DEDUCT: '做饭扣库',
  MANUAL_ADJUST: '盘点调整',
  EXPIRED_DESTROYED: '到期销毁',
};
export interface InventoryBatchView {
  id: string;
  initialQty: number;
  remainingQty: number;
  purchasedAt: string;
  expiresAt: string;
  isExpiring: boolean;
}
export interface InventoryItem {
  id: string;
  name: string;
  unit: string;
  iconKey: string | null;
  imageUrl: string | null;
  storageZone: StorageZone;
  trackingMode: 'BATCH' | 'STATUS';
  defaultShelfLifeDays: number;
  expiryWarnDays: number;
  stockStatus: StockStatus;
  /** BATCH：有效批次可用总量；STATUS：null */
  availableQty: number | null;
  earliestExpiresAt: string | null;
  hoursLeft: number | null;
  expiryBadge: ExpiryBadge;
  isExpiring: boolean;
  hasLinkedDish: boolean;
  unlinkedExpiringTip: boolean;
  batches: InventoryBatchView[];
}
export interface InventoryBatch {
  id: string;
  kitchenId: string;
  ingredientId: string;
  initialQty: number;
  remainingQty: number;
  purchasedAt: string;
  expiresAt: string;
  status: 'ACTIVE' | 'DEPLETED' | 'EXPIRED_DESTROYED';
}
export interface InventoryLogItem {
  id: string;
  kitchenId: string;
  ingredientId: string;
  batchId: string | null;
  deltaQty: number;
  reason: string;
  operatorId: string | null;
  note: string | null;
  createdAt: string;
  ingredient: { name: string; iconKey: string | null; imageUrl: string | null; unit: string; storageZone: StorageZone; trackingMode: string };
}
export interface Inventory {
  now: string;
  zone: StorageZone | 'ALL';
  summary: { total: number; expiringCount: number; outSeasoningCount: number; lowSeasoningCount: number; unlinkedExpiringCount: number };
  zones: Array<{ zone: StorageZone; label: string; items: InventoryItem[] }>;
}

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

/**
 * 图片上传：POST /media/upload（multipart 字段 file）。自动带 JWT；401 先静默续登再重试一次；
 * 后端统一压缩成 WebP，返回 { url: "/uploads/YYYY-MM/<uuid>.webp", width, height, size }。
 */
export async function uploadMedia(filePath: string): Promise<UploadedMedia> {
  const doUpload = (token: string) =>
    new Promise<WechatMiniprogram.UploadFileSuccessCallbackResult>((resolve, reject) =>
      wx.uploadFile({ url: `${getBaseUrl()}/media/upload`, filePath, name: 'file', header: { authorization: `Bearer ${token}` }, success: resolve, fail: reject }),
    );
  let res: WechatMiniprogram.UploadFileSuccessCallbackResult;
  try {
    res = await doUpload(getToken());
  } catch {
    wx.showToast({ title: '网络不给力，稍后再试', icon: 'none' });
    throw new ApiError(0, { code: 'NETWORK_ERROR', message: '网络不给力，稍后再试' });
  }
  if (res.statusCode === 401) {
    if (await silentRelogin()) res = await doUpload(getToken());
    else {
      setToken('');
      throw new ApiError(401, { code: 'UNAUTHORIZED', message: '请先入驻小馆' });
    }
  }
  const body = typeof res.data === 'string' ? safeParse<UploadedMedia>(res.data) : (res.data as { ok?: boolean; data?: UploadedMedia; error?: ApiErrorPayload } | null);
  if (res.statusCode >= 200 && res.statusCode < 300 && body?.ok && body.data) return body.data;
  const payload: ApiErrorPayload = body?.error ?? { code: 'HTTP_ERROR', message: `上传失败（${res.statusCode}）` };
  wx.showToast({ title: payload.message, icon: 'none' });
  throw new ApiError(res.statusCode, payload);
}

/** 视角切换后落到对应首页 */
export function goRoleHome(role: Role): void {
  if (role === 'CHEF') wx.switchTab({ url: '/pages/chef/orders/index' });
  else wx.switchTab({ url: '/pages/diner/menu/index' });
}

// ============ v1-04：点菜三联动 / Webhook / 四维支付与顾客账单 ============

export interface OrderItemInput {
  dishId: string;
  quantity?: number;
  tasteTags?: string[];
  itemNote?: string;
}
export interface CustomerBillView {
  id: string;
  orderId: string | null;
  dinerId: string;
  dinerNickname: string;
  creditorChefId: string | null;
  creditorChefNickname: string | null;
  paymentType: PaymentType;
  amount: number;
  status: 'PENDING' | 'COMPLETED' | 'CONVERTED' | 'VOIDED';
  remark: string | null;
  dishSummary: string;
  canVerify: boolean;
  canUnverify: boolean;
  createdAt: string;
  completedAt: string | null;
}
export interface BillsView {
  view: 'receivable' | 'payable';
  pendingSummary: Record<PaymentType, number>;
  summary: Record<PaymentType, number>;
  items: CustomerBillView[];
}
export interface IngredientNeed {
  ingredientId: string;
  name: string;
  unit: string;
  iconKey: string | null;
  imageUrl: string | null;
  requiredQty: number;
  availableQty: number;
  missingQty?: number;
  stockStatus?: string;
}
export interface ChefView {
  order: Record<string, unknown> & { id: string; status: string; note: string | null; dinerNickname: string; statusLabel: string };
  items: Array<Record<string, unknown> & { steps: Array<{ stepOrder: number; instruction: string; imageUrl: string | null }>; ingredients: Array<Record<string, unknown>> }>;
  ingredientSummary: { availableIngredients: IngredientNeed[]; missingIngredients: IngredientNeed[] };
  bills: CustomerBillView[];
}

export const v104 = {
  // ---- 订单 ----
  createOrder(items: OrderItemInput[], extra: { mealType?: string; note?: string; paymentType?: PaymentType } = {}, idempotencyKey = newIdempotencyKey()) {
    return request<{ order: { id: string }; replayed: boolean }>('/orders', { method: 'POST', data: { items, ...extra }, idempotencyKey });
  },
  addOrderItems: (orderId: string, items: OrderItemInput[]) => request<{ order: { id: string } }>(`/orders/${orderId}/items`, { method: 'POST', data: { items } }),
  cancelOrder: (orderId: string) => request<{ order: { id: string; status: string } }>(`/orders/${orderId}/cancel`, { method: 'PATCH' }),
  chefView: (orderId: string) => request<ChefView>(`/orders/${orderId}/chef-view`),
  updateOrderStatus: (orderId: string, status: OrderStatus) => request<{ order: { id: string; status: string } }>(`/orders/${orderId}/status`, { method: 'PATCH', data: { status } }),
  reassignBill: (orderId: string, data: { paymentType: PaymentType; amount: number; remark?: string }) => request<{ bill: CustomerBillView }>(`/orders/${orderId}/bill`, { method: 'PATCH', data }),

  // ---- Webhook ----
  getWebhooks: () => request<{ webhookUrls: string[]; recentLogs: Array<{ id: string; eventType: string; status: string; retryCount: number; errorMessage: string | null; createdAt: string }> }>('/kitchen/webhooks'),
  setWebhooks: (webhookUrls: string[]) => request<{ webhookUrls: string[] }>('/kitchen/webhooks', { method: 'PATCH', data: { webhookUrls } }),
  testWebhook: () => request<{ sent: boolean; results: Array<{ url: string; status: string; retryCount: number; errorMessage?: string }> }>('/kitchen/webhooks/test', { method: 'POST' }),

  // ---- 金币 ----
  dailyCoinStatus: () => request<{ claimDate: string; claimedToday: boolean; coinBalance: number; allowCoinDebt: boolean }>('/coins/daily-status'),
  claimDailyCoin: () => request<{ claimDate: string; coinBalance: number; allowCoinDebt: boolean }>('/coins/daily-claim', { method: 'POST' }),
  coinLedger: () => request<{ items: Array<{ id: string; delta: number; balanceAfter: number; reason: string; refId: string | null; createdAt: string }> }>('/coins/ledger'),
  setCoinDebt: (allowCoinDebt: boolean) => request<{ allowCoinDebt: boolean }>('/kitchen/settings/coin-debt', { method: 'PATCH', data: { allowCoinDebt } }),

  // ---- 成员支付方式 / 账单 ----
  kitchenMembers: () => request<{ items: Array<{ userId: string; nickname: string | null; currentRole: Role; coinBalance: number; allowedPaymentTypes: PaymentType[] }> }>('/kitchen/members'),
  setMemberPaymentMethods: (userId: string, allowedPaymentTypes: PaymentType[]) =>
    request<{ userId: string; allowedPaymentTypes: PaymentType[] }>(`/chef/members/${userId}/payment-methods`, { method: 'PATCH', data: { allowedPaymentTypes } }),
  bills: (view: 'receivable' | 'payable', status?: 'PENDING' | 'COMPLETED') =>
    request<BillsView & { statuses: string[] }>(`/bills?view=${view}${status ? `&status=${status}` : ''}`),
  updateBillStatus: (billId: string, status: 'PENDING' | 'COMPLETED') => request<{ bill: CustomerBillView }>(`/bills/${billId}/status`, { method: 'PATCH', data: { status } }),
};
