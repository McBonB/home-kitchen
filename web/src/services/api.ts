/* H5 API 客户端：封装后端全部 v1–v4 接口（与 miniprogram/services/api.ts 同契约）。
 * - 自动附带 Bearer token；401 清空 token 并跳回登录页（由 onUnauthorized 回调交给 App 处理）
 * - 下单类接口自动生成唯一 Idempotency-Key（同一次提交重试复用同一个键）
 * - uploadMedia(file) 走 multipart POST /media/upload
 * 站内路径：/api/v1、/uploads 由同域反代（vite dev 用 server.proxy）；/kitchen/ 为本应用 base。 */
export type { Role, PaymentType } from '../../../shared/constants';
import { PAYMENT_TYPES, ROLES, type PaymentType, type Role } from '../../../shared/constants';

export const BASE_URL = '/api/v1';
export const ASSET_BASE = '/kitchen/assets';
const K_TOKEN = 'hk_token';

export class ApiError extends Error {
  code: string;
  status: number;
  /** Zod 校验失败时后端放在 details 里的逐字段说明（如「Webhook 地址不允许指向回环…」） */
  details: string[];
  constructor(status: number, payload: { code?: string; message?: string; details?: Array<{ message?: string }> }) {
    super(payload?.message || `请求失败（${status}）`);
    this.name = 'ApiError';
    this.status = status;
    this.code = payload?.code || 'UNKNOWN';
    // details 多数是 [{ message }] 数组；v7 彻底删除的 409 给的是计数对象 { orderItemCount, … }（原因在 message 里），不是数组就不取
    const raw = payload?.details;
    this.details = Array.isArray(raw) ? raw.map((d) => d?.message ?? '').filter(Boolean) : [];
  }
}

export function getToken(): string {
  return localStorage.getItem(K_TOKEN) ?? '';
}
export function setToken(token: string): void {
  if (token) localStorage.setItem(K_TOKEN, token);
  else localStorage.removeItem(K_TOKEN);
}
export function newIdempotencyKey(): string {
  return `web-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
export function isRole(v: unknown): v is Role {
  return (ROLES as readonly string[]).includes(v as string);
}
export function isPaymentType(v: unknown): v is PaymentType {
  return (PAYMENT_TYPES as readonly string[]).includes(v as string);
}

let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: (() => void) | null): void {
  onUnauthorized = fn;
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  data?: unknown;
  idempotencyKey?: string;
  auth?: boolean;
}

export async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const method = opts.method ?? 'GET';
  const useAuth = opts.auth !== false;
  const headers: Record<string, string> = opts.data !== undefined ? { 'content-type': 'application/json' } : {};
  if (useAuth) {
    const token = getToken();
    if (token) headers.authorization = `Bearer ${token}`;
  }
  if (opts.idempotencyKey) headers['idempotency-key'] = opts.idempotencyKey;

  let res: Response;
  try {
    res = await fetch(`${BASE_URL}${path}`, { method, headers, body: opts.data === undefined ? undefined : JSON.stringify(opts.data) });
  } catch {
    throw new ApiError(0, { code: 'NETWORK_ERROR', message: '网络不给力，稍后再试' });
  }
  if (res.status === 401 && useAuth) {
    setToken('');
    onUnauthorized?.();
    throw new ApiError(401, { code: 'UNAUTHORIZED', message: '登录已过期，请重新登录' });
  }
  return unwrap<T>(res);
}

async function unwrap<T>(res: Response): Promise<T> {
  const text = await res.text();
  let parsed: { ok?: boolean; data?: T; error?: { code?: string; message?: string; details?: Array<{ message?: string }> } } | null = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
  if (res.status >= 200 && res.status < 300 && parsed && parsed.ok) return parsed.data as T;
  throw new ApiError(res.status, parsed?.error ?? { code: 'HTTP_ERROR', message: `请求失败（${res.status}）` });
}

/** 站内图片地址：/uploads/… 与 http(s) 原样；空值返回 '' */
export function resolveMediaUrl(url: string | null | undefined): string {
  return url ? url : '';
}

export async function uploadMedia(file: File): Promise<UploadedMedia> {
  const token = getToken();
  const form = new FormData();
  form.append('file', file, file.name || 'photo.jpg');
  const doUpload = () => fetch(`${BASE_URL}/media/upload`, { method: 'POST', headers: token ? { authorization: `Bearer ${token}` } : {}, body: form });
  let res: Response;
  try { res = await doUpload(); } catch { throw new ApiError(0, { code: 'NETWORK_ERROR', message: '网络不给力，稍后再试' }); }
  if (res.status === 401) {
    setToken('');
    onUnauthorized?.();
    throw new ApiError(401, { code: 'UNAUTHORIZED', message: '登录已过期，请重新登录' });
  }
  return unwrap<UploadedMedia>(res);
}

// ---------- 类型 ----------
export interface Me {
  user: { id: string; nickname: string | null; avatarUrl: string | null };
  kitchen: { id: string; name: string; chefStatus: string; chefStatusNote: string | null };
  currentRole: Role;
  coinBalance: number;
  allowedPaymentTypes: string[];
}
export interface LoginResult {
  token: string;
  user: { id: string; nickname: string | null; avatarUrl: string | null };
  kitchen: { id: string; name: string };
  kitchenId: string;
  currentRole: Role;
}
export interface MenuCategory { id: string; name: string; slotType: string; sortOrder: number }
export interface MenuDish {
  id: string; categoryId: string; name: string; coverUrl: string | null; cookMinutes: number;
  defaultPaymentType: string; defaultPrice: number; tasteOptions: string[]; isActive: boolean; ingredientCount: number; stepCount: number;
}
export interface RescueDish {
  dishId: string; name: string; coverUrl: string | null; cookMinutes: number; categoryId: string; slotType: string | null;
  originalPaymentType: string; originalPrice: number; rescuePaymentType: PaymentType; rescuePrice: number;
  expiringIngredients: Array<{ ingredientId: string; name: string; iconKey: string | null; imageUrl: string | null; hoursLeft: number; remainingQty: number }>;
  coverageRatio: number; expiringHits: number; minHoursLeft: number;
}
export interface MenuV2 {
  kitchen: { id: string; name: string; chefStatus: string; chefStatusNote: string | null; rescueDiscountMode: string };
  categories: MenuCategory[];
  dishes: MenuDish[];
  quickFirst: boolean; now: string; rescueDishes: RescueDish[];
}
export interface OrderItemInput { dishId: string; quantity?: number; tasteTags?: string[]; itemNote?: string; isRescueSpecial?: boolean }
export interface OrderItem {
  id: string; dishId: string; dishNameSnapshot: string; paymentTypeSnapshot: string; unitPriceSnapshot: number; quantity: number; tasteTags: string[]; itemNote: string | null;
}
export interface Order {
  id: string; kitchenId: string; dinerId: string; chefId: string | null; mealType: string; status: string; note: string | null;
  inventoryDeducted: boolean; createdAt: string; servedAt: string | null; items: OrderItem[];
}
export interface CreateOrderResult { order: Order; replayed: boolean; rescueFallbackDishIds: string[]; conversion: Array<{ dishId: string; from: string; to: string }> }
export interface CustomerBillView {
  id: string; orderId: string | null; dinerId: string; dinerNickname: string; creditorChefId: string | null; creditorChefNickname: string | null;
  paymentType: PaymentType; amount: number; status: 'PENDING' | 'COMPLETED' | 'CONVERTED' | 'VOIDED'; remark: string | null; dishSummary: string;
  canVerify: boolean; canUnverify: boolean; createdAt: string; completedAt: string | null;
  orderStatus?: string | null; canSplit?: boolean; canPartialComplete?: boolean; convertLockedReason?: string | null;
}
export interface BillsView {
  view: 'receivable' | 'payable'; pendingSummary: Record<PaymentType, number>; summary: Record<PaymentType, number>;
  items: CustomerBillView[]; statuses: string[];
  orderStatus?: 'PENDING' | 'COMPLETED' | null;
  convertibleByDiner: ConvertibleDiner[] | null;
  receiptSummary: ReceiptSummary | null;
}
export interface ConvertibleDiner {
  dinerId: string; nickname: string; hug: number; kiss: number; sleep: number; base: number;
  canMergeHugToKiss: boolean; canMergeKissToSleep: boolean; mergeHugToKissCount: number; mergeKissToSleepCount: number; equivalentText: string;
}
export interface ReceiptSummary {
  kitchenName: string; exportedAt: string; hug: number; kiss: number; sleep: number; base: number; equivalentText: string;
  diners: Array<{ dinerId: string; nickname: string; hug: number; kiss: number; sleep: number; base: number; equivalentText: string; lines: Array<{ billId: string; paymentType: PaymentType; amount: number; remark: string | null; createdAt: string; dishSummary: string }> }>;
}
export interface CoinTx { id: string; delta: number; balanceAfter: number; reason: string; refId: string | null; createdAt: string }
export interface DailyCoinStatus { claimDate: string; claimed: boolean; claimedToday: boolean; amount: number; coinBalance: number; allowCoinDebt: boolean }
export interface DrawnDish { dishId: string; name: string; coverUrl: string | null; cookMinutes: number; defaultPaymentType: string; defaultPrice: number; slot: string; locked: boolean; weight: number; expiringHits: number; activeHits: number }
export interface DrawResult { dishes: DrawnDish[]; mode: 'RANDOM' | 'CLEAR_FRIDGE'; slotResults: Array<{ slot: string; dishId: string | null; locked: boolean; relaxed: boolean }>; fridgeMatchSummary: { expiringDishCount: number; activeDishCount: number; avgWeight: number } }
export interface KitchenStatusV2 { id: string; name: string; chefStatus: string; chefStatusNote: string | null; rescueDiscountMode: string; allowCoinDebt: boolean; expiryDigestHour: number }
export type WishStatus = 'OPEN' | 'ACCEPTED' | 'DECLINED';
export interface Wish {
  id: string; dishName: string; referenceImageUrl: string | null; bountyPaymentType: PaymentType; bountyAmount: number; note: string | null;
  status: WishStatus; chefReply: string | null; convertedDishId: string | null; createdAt: string; dinerId: string; dinerNickname: string;
  convertedDish: { id: string; name: string; coverUrl: string | null; isActive: boolean } | null;
}
export interface WishList { items: Wish[]; openCount: number }
export interface RewardItem { id: string; title: string; description: string | null; coinCost: number; isActive: boolean }
export interface RewardList { items: RewardItem[]; coinBalance: number; allowCoinDebt: boolean }
export interface RewardRedemption { id: string; rewardItemId: string; dinerId: string; status: 'PENDING' | 'USED'; verifiedByChefId: string | null; createdAt: string; usedAt: string | null; rewardTitle: string; coinCost: number; dinerNickname: string; verifiedByNickname: string | null }
export interface PendingReviewOrder { id: string; servedAt: string | null; createdAt: string; chefId: string | null; chefNickname: string; dishes: Array<{ dishId: string; dishName: string; coverUrl: string | null; slotType: string; quantity: number; reviewed: boolean }> }
export interface ReviewView { id: string; orderId: string; dishId: string; dishName: string; dishCoverUrl: string | null; dinerNickname: string; chefNickname: string; rating: number; praiseTags: string[]; comment: string | null; photoUrl: string | null; syncedToCover: boolean; dateKey: string; createdAt: string }
export interface CalendarDay { date: string; mealCount: number; reviewCount: number; dishes: string[]; photos: string[] }
export interface DiningStats {
  calendar: { month: string; totalMeals: number; totalReviews: number; avgRating: number; days: CalendarDay[] };
  rankings: {
    mostOrdered: Array<{ dishId: string; name: string; coverUrl: string | null; slotType: string; totalQuantity: number; orderTimes: number }>;
    topRated: Array<{ dishId: string; name: string; coverUrl: string | null; slotType: string; avgRating: number; reviewCount: number }>;
    longTimeNoCook: Array<{ dishId: string; name: string; coverUrl: string | null; slotType: string; lastOrderedAt: string | null; daysSince: number | null }>;
  };
  chefBadges: Array<{
    userId: string; nickname: string | null; avatarUrl: string | null; currentRole: string; servedOrderCount: number; reviewCount: number; fiveStarCount: number; avgRating: number; maxFiveStarStreak: number;
    title: string; level: 1 | 2 | 3 | 4; nextMilestoneText: string;
    dishMasteries: Array<{ dishId: string; dishName: string; count: number; tier: string; tierLabel: string; threshold: number }>;
    upcoming: Array<{ dishId: string; dishName: string; count: number; nextThreshold: number }>;
  }>;
}
export interface UploadedMedia { url: string; width: number; height: number; size: number }
export interface Ingredient { id: string; name: string; unit: string; iconKey: string | null; imageUrl: string | null; storageZone: string; trackingMode: string; defaultShelfLifeDays: number; expiryWarnDays: number; stockStatus: string; dishCount: number }
export interface DishIngredient { id: string; ingredientId: string; name: string; unit: string; iconKey: string | null; imageUrl: string | null; quantity: number; isOptional: boolean }
export interface RecipeStep { id: string; stepOrder: number; instruction: string; imageUrl: string | null }
export interface DishDetail {
  id: string; kitchenId: string; categoryId: string; categoryName: string | null; slotType: string | null; name: string; coverUrl: string | null; cookMinutes: number;
  defaultPaymentType: string; defaultPrice: number; tasteOptions: string[]; isActive: boolean; createdAt: string; ingredients: DishIngredient[]; steps: RecipeStep[];
}
export interface InventoryItem {
  id: string; name: string; unit: string; iconKey: string | null; imageUrl: string | null; storageZone: string; trackingMode: string; defaultShelfLifeDays: number; expiryWarnDays: number; stockStatus: string;
  availableQty: number | null; earliestExpiresAt: string | null; hoursLeft: number | null; expiryBadge: string; isExpiring: boolean; hasLinkedDish: boolean; unlinkedExpiringTip: boolean;
  batches: Array<{ id: string; initialQty: number; remainingQty: number; purchasedAt: string; expiresAt: string; isExpiring: boolean }>;
}
export interface Inventory { now: string; zone: string; summary: { total: number; expiringCount: number; outSeasoningCount: number; lowSeasoningCount: number; unlinkedExpiringCount: number }; zones: Array<{ zone: string; label: string; items: InventoryItem[] }> }
export interface InventoryLogItem { id: string; kitchenId: string; ingredientId: string; batchId: string | null; deltaQty: number; reason: string; operatorId: string | null; note: string | null; createdAt: string; ingredient: { name: string; iconKey: string | null; imageUrl: string | null; unit: string; storageZone: string; trackingMode: string } }
export interface ShoppingList {
  deficitItems: Array<{ ingredientId: string; name: string; unit: string; iconKey: string | null; imageUrl: string | null; storageZone: string; defaultShelfLifeDays: number; totalNeeded: number; availableQty: number; netMissingQty: number }>;
  seasoningItems: Array<{ ingredientId: string; name: string; unit: string; iconKey: string | null; imageUrl: string | null; stockStatus: string }>;
  manualItems: Array<{ id: string; customName: string | null; unit: string; neededQty: number; name: string; iconKey: string | null; imageUrl: string | null; ingredientId: string | null }>;
  summary: { deficitCount: number; seasoningCount: number; manualCount: number; totalNeededKinds: number };
}
export interface ChefView {
  order: ChefOrderView;
  items: ChefOrderItem[];
  ingredientSummary: { availableIngredients: ChefViewIngredient[]; missingIngredients: (ChefViewIngredient & { missingQty: number })[]; checkedAt: string };
  /** FIFO 扣库确认弹窗用：已扣过库则为空数组 */
  plannedConsumptions: PlannedConsumption[];
  bills: CustomerBillView[];
}
export interface ChefViewIngredient { ingredientId: string; name: string; unit: string; iconKey: string | null; imageUrl: string | null; storageZone: string; trackingMode: string; stockStatus: string; requiredQty: number; availableQty: number }
export interface PlannedConsumption { ingredientId: string; name: string; unit: string; iconKey: string | null; imageUrl: string | null; plannedQty: number; availableQty: number }
export interface Deduction { deductedDetails: Array<{ ingredientId: string; plannedQty: number; deductedQty: number; shortfallQty: number }>; shortfalls: Array<{ ingredientId: string; plannedQty: number; deductedQty: number; shortfallQty: number }> }
export interface ChefOrderItem {
  id: string; dishId: string; dishNameSnapshot: string; paymentTypeSnapshot: string; unitPriceSnapshot: number; quantity: number; tasteTags: string[]; itemNote: string | null;
  coverUrl: string | null; slotType: string;
  steps: Array<{ stepOrder: number; instruction: string; imageUrl: string | null }>;
  ingredients: Array<{ ingredientId: string; name: string; unit: string; iconKey: string | null; imageUrl: string | null; quantityPerServing: number; requiredQty: number; isOptional: boolean }>;
}
export interface ChefOrderView { id: string; status: string; note: string | null; dinerNickname: string; statusLabel: string; mealType: string; inventoryDeducted: boolean; createdAt: string }
export interface CategoryDetail { id: string; name: string; slotType: string; sortOrder: number; dishCount?: number }
export interface ConvertResult { action: 'MERGE_UP' | 'SPLIT_DOWN' | 'PARTIAL_COMPLETE'; conversionId: string; sourceBillIds: string[]; targetBillIds: string[]; base: number; bills: CustomerBillView[] }
export type ConvertPayload =
  | { action: 'MERGE_UP'; dinerId: string; fromType: 'HUG' | 'KISS'; targetCount?: number; billIds?: string[] }
  | { action: 'SPLIT_DOWN'; billId: string; splitCount?: number }
  | { action: 'PARTIAL_COMPLETE'; billId: string; completeAmount: number };
// ---- v7 宽屏管理后台 ----
export interface KitchenInviteInfo { kitchenId: string; kitchenName: string; memberCount: number; inviteCode: string; expiresAt: string }
export interface KitchenMemberView { userId: string; nickname: string | null; currentRole: Role; coinBalance: number; allowedPaymentTypes: PaymentType[] }
// ---- v5 冰箱自然日 + 出去吃 ----
export interface ExpiredBatchView { id: string; ingredientId: string; ingredientName: string; unit: string; iconKey: string | null; imageUrl: string | null; storageZone: string; qty: number; expiryDateKey: string; expiresAt: string; expiredDays: number; alreadySwept: boolean }
export interface ExpiringItemView { ingredientId: string; ingredientName: string; unit: string; iconKey: string | null; imageUrl: string | null; storageZone: string; availableQty: number; expiryDateKey: string; daysLeft: number }
export interface FridgeStatus { todayDateKey: string; expiredPendingCount: number; expiredBatches: ExpiredBatchView[]; expiringSoonCount: number; expiringItems: ExpiringItemView[] }
export interface TidyResult { tidiedCount: number; tidiedBatchIds: string[]; expiredPendingCount: number }
export interface RestaurantDish { id: string; restaurantId: string; name: string; nameLower: string; isMustOrder: boolean; priceYuan: number | null; note: string | null; photoUrl: string | null; sortOrder: number; createdAt: string }
export interface Restaurant {
  id: string; name: string; cuisine: string; area: string | null; avgPriceYuan: number | null; rating: number; isFavorite: boolean; coverUrl: string | null; note: string | null; createdAt: string; updatedAt: string;
  dishes: RestaurantDish[]; matchedDishes: RestaurantDish[]; visitCount: number; lastVisitDate: string | null;
}
export interface PopularDish { name: string; restaurantCount: number; mustOrderCount: number }
export interface RestaurantList { todayDateKey: string; restaurants: Restaurant[]; popularDishes: PopularDish[]; cuisines: string[] }
export interface RestaurantListQuery { q?: string; dish?: string; cuisine?: string; favoriteOnly?: '1' }
export type RestaurantDishInput = { name: string; isMustOrder?: boolean; priceYuan?: number | null; note?: string | null; photoUrl?: string | null };
export type RestaurantInput = { name: string; cuisine: string; area?: string | null; avgPriceYuan?: number | null; rating?: number; isFavorite?: boolean; coverUrl?: string | null; note?: string | null };
export interface DiningRecord {
  id: string; restaurantId: string; visitDate: string; restaurantName: string; cuisine: string; area: string | null; orderedDishes: string[];
  costCents: number | null; payerUserId: string | null; payerName: string | null; note: string | null; photoUrl: string | null; createdByUserId: string | null; createdAt: string;
}
export interface DiningRecords { todayDateKey: string; month: string; summary: { visitCount: number; restaurantCount: number; totalCostCents: number; recordedCostCount: number }; days: Array<{ dateKey: string; records: DiningRecord[] }> }
export type RecordInput = { restaurantId: string; visitDate?: string; orderedDishes?: string[]; costYuan?: number | null; payerUserId?: string | null; note?: string | null; photoUrl?: string | null };

// ---------- 文案 ----------
export const ORDER_STATUS_LABEL: Record<string, string> = { PENDING: '待接单', PREPARING: '备菜中', COOKING: '烹饪中', SERVED: '已开饭', CANCELLED: '已取消' };
export const PAYMENT_LABEL: Record<string, string> = { COIN: '金币', HUG: '拥抱', KISS: '亲吻', SLEEP: '哄睡' };
export const PAYMENT_EMOJI: Record<string, string> = { COIN: '🪙', HUG: '🤗', KISS: '😘', SLEEP: '😴' };
export const MEAL_LABEL: Record<string, string> = { BREAKFAST: '早餐', LUNCH: '午餐', DINNER: '晚餐', SUPPER: '夜宵' };
export const CHEF_STATUS_LABEL: Record<string, string> = { OPEN: '火力全开', TIRED_QUICK_ONLY: '有点累·快手菜已置顶', STRIKE_SWAP: '罢工甩锅' };
export const SLOT_LABEL: Record<string, string> = { MEAT: '荤菜', VEGGIE: '素菜', SOUP: '汤', STAPLE: '主食', DRINK: '饮品', OTHER: '其他' };
export const WISH_STATUS_LABEL: Record<string, string> = { OPEN: '待接招', ACCEPTED: '已接招', DECLINED: '已退回' };
export const COIN_REASON_LABEL: Record<string, string> = { DAILY_CLAIM: '每日领币', ORDER_PAY: '下单支付', ORDER_REFUND: '撤单退款', REWARD_REDEEM: '兑换特权券', CHEF_ADJUST: '大厨调整' };
export const BILL_STATUS_LABEL: Record<string, string> = { PENDING: '待核销', COMPLETED: '已核销', CONVERTED: '已换算', VOIDED: '已作废' };
export const INTIMATE_HINT = '3 🤗拥抱 = 1 😘亲吻，3 😘亲吻 = 1 😴哄睡';

// ---------- 接口封装 ----------
const ZONE_LABEL: Record<string, string> = { FRIDGE: '冷藏', FREEZER: '冷冻', PANTRY: '常温', SEASONING: '调料' };
const STOCK_LABEL: Record<string, string> = { SUFFICIENT: '充足', LOW: '快用完', OUT: '缺货' };
const LOG_REASON_LABEL: Record<string, string> = { PURCHASE_IN: '采购入库', MANUAL_IN: '手工入库', ORDER_DEDUCT: '做菜扣库', MANUAL_ADJUST: '盘点调整', EXPIRED_DESTROYED: '过期销毁' };

/** 买菜清单一键入库（唯一实现；api.checkout 是同一函数的旧名） */
export function checkoutShopping(data: CheckoutShoppingInput) {
  return request<{ batches: unknown[]; seasoningUpdated: number; manualBought: number; list: ShoppingList }>('/shopping-list/checkout', { method: 'POST', data });
}
type CheckoutShoppingInput = { batchItems?: Array<{ ingredientId: string; actualBoughtQty: number; shelfLifeDays?: number; note?: string }>; seasoningIngredientIds?: string[]; manualItemIds?: string[] };

export const api = {
  // ---- 登录 / 身份 ----
  webLogin: (data: { passcode: string; nickname: string; role: Role }) =>
    request<LoginResult>('/auth/web-login', { method: 'POST', data, auth: false }),
  /** 凭 7 天家庭邀请码登录（任意家庭；role 缺省 CHEF） */
  webLoginByInvite: (body: { inviteCode: string; nickname: string; role?: Role }) => request<LoginResult>('/auth/web-login-by-invite', { method: 'POST', data: body, auth: false }),
  me: () => request<Me>('/auth/me'),
  updateProfile: (nickname: string) => request<{ user: { id: string; nickname: string | null; avatarUrl: string | null } }>('/auth/profile', { method: 'PATCH', data: { nickname } }),
  switchRole: (role: Role) => request<{ currentRole: Role; token: string; kitchenId: string }>('/auth/role', { method: 'PATCH', data: { role } }),

  // ---- 菜单 / 分类 / 菜品 / 原材料 ----
  menu: () => request<MenuV2>('/menu'),
  menuWithInactive: () => request<MenuV2>('/menu?includeInactive=true'),
  categories: () => request<{ items: MenuCategory[] }>('/categories'),
  createCategory: (data: { name: string; slotType?: string; sortOrder?: number }) => request<MenuCategory>('/categories', { method: 'POST', data }),
  updateCategory: (id: string, data: Partial<{ name: string; slotType: string; sortOrder: number }>) => request<MenuCategory>(`/categories/${id}`, { method: 'PATCH', data }),
  deleteCategory: (id: string) => request<{ id: string }>(`/categories/${id}`, { method: 'DELETE' }),
  dish: (id: string) => request<DishDetail>(`/dishes/${id}`),
  createDish: (data: unknown) => request<DishDetail>('/dishes', { method: 'POST', data }),
  updateDish: (id: string, data: unknown) => request<DishDetail>(`/dishes/${id}`, { method: 'PATCH', data }),
  deactivateDish: (id: string) => request<{ id: string; isActive: boolean }>(`/dishes/${id}`, { method: 'DELETE' }),
  /** 彻底删除菜品：有历史订单 / 打卡 → 409，应改用下架 */
  hardDeleteDish: (id: string) => request<{ id: string; deleted: boolean }>(`/dishes/${id}?hard=true`, { method: 'DELETE' }),
  ingredients: (q: { storageZone?: string; trackingMode?: string; q?: string } = {}) => {
    const qs = Object.entries(q).filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v!)}`).join('&');
    return request<{ items: Ingredient[] }>(`/ingredients${qs ? `?${qs}` : ''}`);
  },
  createIngredient: (data: unknown) => request<Ingredient>('/ingredients', { method: 'POST', data }),
  updateIngredient: (id: string, data: unknown) => request<Ingredient>(`/ingredients/${id}`, { method: 'PATCH', data }),
  /** 彻底删除食材：仍被菜谱 / 库存 / 买菜清单引用 → 409 */
  deleteIngredient: (id: string) => request<{ id: string; deleted: boolean }>(`/ingredients/${id}`, { method: 'DELETE' }),

  // ---- 订单 ----
  orders: () => request<{ items: Order[] }>('/orders'),
  createOrder: (items: OrderItemInput[], extra: { mealType?: string; note?: string; paymentType?: PaymentType } = {}, idempotencyKey = newIdempotencyKey()) =>
    request<CreateOrderResult>('/orders', { method: 'POST', data: { items, ...extra }, idempotencyKey }),
  addOrderItems: (orderId: string, items: OrderItemInput[]) => request<{ order: Order; addedCount: number }>(`/orders/${orderId}/items`, { method: 'POST', data: { items } }),
  cancelOrder: (orderId: string) => request<{ order: Order }>(`/orders/${orderId}/cancel`, { method: 'PATCH' }),
  chefView: (orderId: string) => request<ChefView>(`/orders/${orderId}/chef-view`),
  updateOrderStatus: (orderId: string, status: string, extra: { deductInventory?: boolean; consumptions?: Array<{ ingredientId: string; qty: number }> } = {}) =>
    request<{ order: Order; deduction?: Deduction }>(`/orders/${orderId}/status`, { method: 'PATCH', data: { status, ...extra } }),
  reassignBill: (orderId: string, data: { paymentType: PaymentType; amount: number; remark?: string }) => request<{ bill: CustomerBillView }>(`/orders/${orderId}/bill`, { method: 'PATCH', data }),

  // ---- 厨房 / 营业牌 / 成员 / Webhook ----
  kitchenStatus: () => request<KitchenStatusV2>('/kitchen/status'),
  setChefStatus: (data: { chefStatus: string; chefStatusNote?: string }) => request<KitchenStatusV2>('/kitchen/chef-status', { method: 'PATCH', data }),
  setV2Settings: (data: { rescueDiscountMode?: string; expiryDigestHour?: number }) => request<{ id: string; rescueDiscountMode: string; expiryDigestHour: number }>('/kitchen/settings/v2', { method: 'PATCH', data }),
  /** 当前小馆的 7 天家庭邀请码（过期会自动换新） */
  kitchenInvite: () => request<KitchenInviteInfo>('/kitchen/invite'),
  rotateKitchenInvite: () => request<KitchenInviteInfo>('/kitchen/invite/rotate', { method: 'POST' }),
  kitchenMembers: () => request<{ items: KitchenMemberView[] }>('/kitchen/members'),
  setMemberPaymentMethods: (userId: string, allowedPaymentTypes: PaymentType[]) => request<{ userId: string; allowedPaymentTypes: PaymentType[] }>(`/chef/members/${userId}/payment-methods`, { method: 'PATCH', data: { allowedPaymentTypes } }),
  setCoinDebt: (allowCoinDebt: boolean) => request<{ allowCoinDebt: boolean }>('/kitchen/settings/coin-debt', { method: 'PATCH', data: { allowCoinDebt } }),
  getWebhooks: () => request<{ webhookUrls: string[]; recentLogs: Array<{ id: string; eventType: string; status: string; retryCount: number; errorMessage: string | null; createdAt: string }> }>('/kitchen/webhooks'),
  setWebhooks: (webhookUrls: string[]) => request<{ webhookUrls: string[] }>('/kitchen/webhooks', { method: 'PATCH', data: { webhookUrls } }),
  testWebhook: () => request<{ sent: boolean; results: Array<{ url: string; status: string; retryCount: number; errorMessage?: string }> }>('/kitchen/webhooks/test', { method: 'POST' }),

  // ---- 金币 ----
  dailyCoinStatus: () => request<DailyCoinStatus>('/coins/daily-status'),
  claimDailyCoin: () => request<{ claimDate: string; amount: number; coinBalance: number; allowCoinDebt: boolean }>('/coins/daily-claim', { method: 'POST' }),
  coinLedger: () => request<{ items: CoinTx[] }>('/coins/ledger'),

  // ---- 账单 ----
  bills: (view: 'receivable' | 'payable', status?: 'PENDING' | 'COMPLETED') => request<BillsView>(`/bills?view=${view}${status ? `&status=${status}` : ''}`),
  updateBillStatus: (billId: string, status: 'PENDING' | 'COMPLETED') => request<{ bill: CustomerBillView }>(`/bills/${billId}/status`, { method: 'PATCH', data: { status } }),
  /** 亲密账单 3:1 换算：合成升级 / 向下拆分 / 部分核销（仅大厨；防自销账与守恒断言在后端） */
  convertBills: (payload: ConvertPayload) => request<ConvertResult>('/bills/convert', { method: 'POST', data: payload }),

  // ---- 仓库 / 买菜 ----
  inventory: (zone?: string) => request<Inventory>(`/inventory${zone ? `?zone=${zone}` : ''}`),
  addInventoryBatch: (payload: { ingredientId: string; qty: number; shelfLifeDays?: number; expiresAt?: string; purchasedAt?: string; note?: string }) => request<{ batch: unknown }>('/inventory/batches', { method: 'POST', data: payload }),
  updateInventoryBatch: (id: string, payload: { remainingQty: number; discard?: boolean; expiresAt?: string; note?: string }) => request<{ batch: unknown }>(`/inventory/batches/${id}`, { method: 'PATCH', data: payload }),
  updateIngredientStockStatus: (id: string, stockStatus: string) => request<{ ingredient: { id: string; stockStatus: string } }>(`/inventory/ingredients/${id}/status`, { method: 'PATCH', data: { stockStatus } }),
  inventoryLogs: (q?: { ingredientId?: string; reason?: string; limit?: number }) => {
    const parts: string[] = [];
    if (q?.ingredientId) parts.push(`ingredientId=${encodeURIComponent(q.ingredientId)}`);
    if (q?.reason) parts.push(`reason=${encodeURIComponent(q.reason)}`);
    if (q?.limit) parts.push(`limit=${q.limit}`);
    return request<{ items: InventoryLogItem[]; now: string }>(`/inventory/logs${parts.length ? `?${parts.join('&')}` : ''}`);
  },
  shoppingList: () => request<ShoppingList>('/shopping-list'),
  addManualItem: (data: { customName: string; unit?: string; neededQty?: number; ingredientId?: string }) => request<{ item: unknown }>('/shopping-list/items', { method: 'POST', data }),
  deleteManualItem: (id: string) => request<{ id: string }>(`/shopping-list/items/${id}`, { method: 'DELETE' }),
  /** 任务书别名：采购完成一键入库（单事务） */
  checkoutShopping,
  /** 与 checkoutShopping 同一实现（旧名保留） */
  checkout: checkoutShopping,

  // ---- 盲盒 ----
  drawBlindbox: (data: { mode?: 'RANDOM' | 'CLEAR_FRIDGE'; slots?: string[]; avoidRecentDays?: number; lockedDishIds?: string[] }) => request<DrawResult>('/blindbox/draw', { method: 'POST', data }),

  // ---- 许愿池 ----
  wishes: {
    list: (status?: WishStatus) => request<WishList>(`/wishes${status ? `?status=${status}` : ''}`),
    create: (data: { dishName: string; referenceImageUrl?: string | null; bountyPaymentType?: PaymentType; bountyAmount?: number; note?: string | null }) => request<{ wish: Wish }>('/wishes', { method: 'POST', data }),
    resolve: (id: string, data: unknown) => request<{ wish: Wish }>(`/wishes/${id}/resolve`, { method: 'PATCH', data }),
  },

  // ---- 奖励商店 ----
  rewards: {
    list: (activeOnly = false) => request<RewardList>(`/rewards${activeOnly ? '?activeOnly=true' : ''}`),
    create: (data: { title: string; description?: string | null; coinCost: number; isActive?: boolean }) => request<{ item: RewardItem }>('/rewards', { method: 'POST', data }),
    update: (id: string, data: unknown) => request<{ item: RewardItem }>(`/rewards/${id}`, { method: 'PATCH', data }),
    redeem: (id: string) => request<{ redemption: RewardRedemption; coinBalance: number }>(`/rewards/${id}/redeem`, { method: 'POST' }),
    redemptions: (q?: { view?: 'mine' | 'all'; status?: 'PENDING' | 'USED' }) => {
      const p: Array<[string, string]> = [];
      if (q?.view) p.push(['view', q.view]);
      if (q?.status) p.push(['status', q.status]);
      const qs = p.map(([k, v]) => `${k}=${v}`).join('&');
      return request<{ items: RewardRedemption[] }>(`/rewards/redemptions${qs ? `?${qs}` : ''}`);
    },
    verify: (id: string) => request<{ redemption: RewardRedemption }>(`/rewards/redemptions/${id}/verify`, { method: 'PATCH' }),
  },

  // ---- 打卡 / 日历 / 榜单 / 徽章 ----
  pendingReviewOrders: () => request<{ items: PendingReviewOrder[] }>('/reviews/pending-orders'),
  createOrderReview: (orderId: string, payload: { dishId: string; rating: number; praiseTags?: string[]; comment?: string | null; photoUrl?: string | null; syncToCover?: boolean }) =>
    request<{ review: { id: string }; dishAvgRating: number; coverSynced: boolean }>(`/orders/${orderId}/reviews`, { method: 'POST', data: payload }),
  reviews: (q: { month?: string; dishId?: string; limit?: number } = {}) => {
    const parts: string[] = [];
    if (q.month) parts.push(`month=${encodeURIComponent(q.month)}`);
    if (q.dishId) parts.push(`dishId=${encodeURIComponent(q.dishId)}`);
    if (q.limit) parts.push(`limit=${q.limit}`);
    return request<{ items: ReviewView[] }>(`/reviews${parts.length ? `?${parts.join('&')}` : ''}`);
  },
  diningStats: (month?: string) => request<DiningStats>(`/stats/dining${month ? `?month=${encodeURIComponent(month)}` : ''}`),

  // ---- v5 冰箱自然日状态 / 一键整理 ----
  fridgeStatus: () => request<FridgeStatus>('/inventory/fridge-status'),
  /** 一键整理冰箱：不传 batchIds 整理本厨房全部未整理过期批次（后端单事务，未过期的好菜不会被碰） */
  tidyFridge: (batchIds?: string[]) => request<TidyResult>('/inventory/tidy', { method: 'POST', data: batchIds?.length ? { batchIds } : {} }),

  // ---- v5 出去吃：宝藏餐厅 / 招牌菜 / 自然日记录 ----
  dining: {
    listRestaurants: (q: RestaurantListQuery = {}) => {
      const qs = Object.entries(q).filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v!)}`).join('&');
      return request<RestaurantList>(`/dining/restaurants${qs ? `?${qs}` : ''}`);
    },
    createRestaurant: (data: RestaurantInput & { dishes?: RestaurantDishInput[] }) => request<{ todayDateKey: string; restaurant: Restaurant }>('/dining/restaurants', { method: 'POST', data }),
    updateRestaurant: (id: string, data: RestaurantInput) => request<{ restaurant: Restaurant }>(`/dining/restaurants/${id}`, { method: 'PATCH', data }),
    deleteRestaurant: (id: string) => request<{ id: string }>(`/dining/restaurants/${id}`, { method: 'DELETE' }),
    createDish: (restaurantId: string, data: RestaurantDishInput) => request<{ dish: RestaurantDish }>(`/dining/restaurants/${restaurantId}/dishes`, { method: 'POST', data }),
    updateDish: (id: string, data: Partial<RestaurantDishInput>) => request<{ dish: RestaurantDish }>(`/dining/dishes/${id}`, { method: 'PATCH', data }),
    deleteDish: (id: string) => request<{ id: string }>(`/dining/dishes/${id}`, { method: 'DELETE' }),
    listRecords: (q: { month?: string; restaurantId?: string } = {}) => {
      const qs = Object.entries(q).filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v!)}`).join('&');
      return request<DiningRecords>(`/dining/records${qs ? `?${qs}` : ''}`);
    },
    createRecord: (data: RecordInput) => request<{ todayDateKey: string; record: DiningRecord }>('/dining/records', { method: 'POST', data }),
    updateRecord: (id: string, data: RecordInput) => request<{ record: DiningRecord }>(`/dining/records/${id}`, { method: 'PATCH', data }),
    deleteRecord: (id: string) => request<{ id: string }>(`/dining/records/${id}`, { method: 'DELETE' }),
  },
};

// ---------- 东八区自然日 ----------
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 86_400_000;
const pad2 = (n: number) => String(n).padStart(2, '0');
/** 东八区自然日键 YYYY-MM-DD（UTC+8 固定偏移，不依赖宿主机时区；绝不用 toISOString().slice(0,10)） */
export function shanghaiTodayKey(date: Date = new Date()): string {
  const w = new Date(date.getTime() + SHANGHAI_OFFSET_MS);
  return `${w.getUTCFullYear()}-${pad2(w.getUTCMonth() + 1)}-${pad2(w.getUTCDate())}`;
}
function keyToUtc(key: string): number { return new Date(`${key}T00:00:00Z`).getTime(); }
/** 两个东八区日期键相差的整天数（to - from） */
export function shanghaiDayDiff(fromKey: string, toKey: string): number {
  return Math.round((keyToUtc(toKey) - keyToUtc(fromKey)) / DAY_MS);
}
/** 月份键 YYYY-MM 加减整数月，返回 YYYY-MM */
export function shiftMonthKey(key: string, n: number): string {
  const [y, m] = key.split('-').map(Number);
  const idx = y! * 12 + (m! - 1) + n;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, '0')}`;
}
/** 日期键加减整数天，返回日期键 */
export function shiftDateKey(key: string, days: number): string {
  const d = new Date(keyToUtc(key) + days * DAY_MS);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}
/**
 * 保质期自然日倒计时：expiresAt 是「次日 00:00 起不可用」，减 1 毫秒回到最后可用日。
 * 输出「今日到期」/「明日到期」/「剩 N 天」；已经过去则「已过期 N 天」。
 */
export function fmtNaturalDaysLeft(expiresAtIso: string | null | undefined, todayDateKey: string = shanghaiTodayKey()): string {
  if (!expiresAtIso) return '';
  const lastUsable = shanghaiTodayKey(new Date(new Date(expiresAtIso).getTime() - 1));
  const d = shanghaiDayDiff(todayDateKey, lastUsable);
  if (d < 0) return `已过期 ${-d} 天`;
  if (d === 0) return '今日到期';
  if (d === 1) return '明日到期';
  return `剩 ${d} 天`;
}
/** 分 → 元：整元不带 .00，有角分留两位 */
export function fmtYuanFromCents(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return '';
  return Number.isInteger(cents / 100) ? String(cents / 100) : (cents / 100).toFixed(2);
}
/** 元（用户输入串）→ 合法数字；空串/null 表示没填；不合法返回 undefined */
export function parseYuanInput(raw: string): number | null | undefined {
  const s = raw.trim();
  if (!s) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return undefined;
  const n = Number(s);
  return n > 10_000_000 ? undefined : n;
}

export function zoneLabel(z: string | null | undefined): string { return (z && ZONE_LABEL[z]) || z || ''; }
export function stockLabel(s: string | null | undefined): string { return (s && STOCK_LABEL[s]) || s || ''; }
export function logReasonLabel(r: string): string { return LOG_REASON_LABEL[r] ?? r; }
export function paymentLabel(type: string): string {
  return PAYMENT_LABEL[type] ?? type;
}
export function paymentEmoji(type: string): string {
  return PAYMENT_EMOJI[type] ?? '';
}
export function fmtTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
export function fmtHoursLeft(h: number | null | undefined): string {
  if (h === null || h === undefined) return '';
  if (h < 1) return '不到 1 小时';
  if (h < 24) return `剩 ${Math.floor(h)} 小时`;
  return `剩 ${Math.floor(h / 24)} 天`;
}
