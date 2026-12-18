// 私家小馆（home-kitchen）前后端共享常量层。
// 设计权威源：docs/superpowers/specs/2026-12-17-home-kitchen-design.md（v2）§3 / §4 / 实施计划 §2。

// ---------- 四维支付 ----------
export const PAYMENT_TYPES = ['COIN', 'HUG', 'KISS', 'SLEEP'] as const;
export type PaymentType = (typeof PAYMENT_TYPES)[number];
export const DEFAULT_ALLOWED_PAYMENT_TYPES: readonly PaymentType[] = PAYMENT_TYPES;

/** 亲密货币最小换算基数：3 拥抱 = 1 亲吻，3 亲吻 = 1 睡觉；COIN 独立不参与换算。 */
export const INTIMATE_BASE = { HUG: 1, KISS: 3, SLEEP: 9 } as const;
export const INTIMATE_RATIO = 3;

// ---------- 角色 ----------
export const ROLES = ['CHEF', 'DINER'] as const;
export type Role = (typeof ROLES)[number];

// ---------- 营业牌 ----------
export const CHEF_STATUS = ['OPEN', 'TIRED_QUICK_ONLY', 'STRIKE_SWAP'] as const;
export type ChefStatus = (typeof CHEF_STATUS)[number];

/** 临期特惠策略 */
export const RESCUE_DISCOUNT_MODES = ['DOWNGRADE_ONE', 'FREE', 'OFF'] as const;

// ---------- 餐次 ----------
export const MEAL_TYPES = ['BREAKFAST', 'LUNCH', 'DINNER', 'SUPPER'] as const;
export type MealType = (typeof MEAL_TYPES)[number];

// ---------- 订单 ----------
export const ORDER_STATUS = ['PENDING', 'PREPARING', 'COOKING', 'SERVED', 'CANCELLED'] as const;
export type OrderStatus = (typeof ORDER_STATUS)[number];
/** 合法推进顺序（大厨接单 → 备菜中 → 烹饪中 → 已开饭） */
export const ORDER_FLOW: readonly OrderStatus[] = ['PENDING', 'PREPARING', 'COOKING', 'SERVED'];

// ---------- 菜品分类槽位 ----------
export const SLOT_TYPES = ['MEAT', 'VEGGIE', 'SOUP', 'STAPLE', 'DRINK', 'OTHER'] as const;

// ---------- 食材仓库 ----------
export const STORAGE_ZONES = ['FRIDGE', 'FREEZER', 'PANTRY', 'SEASONING'] as const;
export const TRACKING_MODES = ['BATCH', 'STATUS'] as const;
export const BATCH_STATUS = ['ACTIVE', 'DEPLETED', 'EXPIRED_DESTROYED'] as const;
export const STOCK_STATUS = ['SUFFICIENT', 'LOW', 'OUT'] as const;
export const INVENTORY_LOG_REASONS = [
  'PURCHASE_IN',
  'MANUAL_IN',
  'ORDER_DEDUCT',
  'MANUAL_ADJUST',
  'EXPIRED_DESTROYED',
] as const;

/** 保质期双保险：可用库存必须实时满足的过滤条件（各查询必须原样带上）。 */
export const AVAILABLE_BATCH_WHERE = {
  status: 'ACTIVE',
  remainingQtyGt: 0,
  expiresAtGtNow: true,
} as const;

// ---------- 账单 / 换算 / 金币 ----------
export const BILL_STATUS = ['PENDING', 'COMPLETED', 'CONVERTED', 'VOIDED'] as const;
export const BILL_CONVERSION_ACTIONS = ['MERGE_UP', 'SPLIT_DOWN', 'PARTIAL_COMPLETE'] as const;
export const COIN_TRANSACTION_REASONS = [
  'DAILY_CLAIM',
  'ORDER_PAY',
  'ORDER_REFUND',
  'REWARD_REDEEM',
  'CHEF_ADJUST',
] as const;
export const DAILY_COIN_AMOUNT = 1;

/** 时区：每日领币自然日 / 每日播报统一按东八区计算 */
export const BUSINESS_TIME_ZONE = 'Asia/Shanghai';

// ---------- 统一标准错误码 ----------
export const ERROR_CODES = {
  UNAUTHORIZED: 'UNAUTHORIZED', // 401
  FORBIDDEN_ROLE: 'FORBIDDEN_ROLE', // 403
  FORBIDDEN: 'FORBIDDEN', // 403 登录了但不是当事人（如非本单食客打卡）
  FORBIDDEN_SELF_BILL_VERIFY: 'FORBIDDEN_SELF_BILL_VERIFY', // 403
  FORBIDDEN_PASSCODE: 'FORBIDDEN_PASSCODE', // 403 家庭口令错误
  NOT_FOUND: 'NOT_FOUND', // 404
  IDEMPOTENCY_CONFLICT: 'IDEMPOTENCY_CONFLICT', // 409
  INVENTORY_ALREADY_DEDUCTED: 'INVENTORY_ALREADY_DEDUCTED', // 409
  DAILY_COIN_ALREADY_CLAIMED: 'DAILY_COIN_ALREADY_CLAIMED', // 409
  REVIEW_ALREADY_EXISTS: 'REVIEW_ALREADY_EXISTS', // 409 同单同菜重复打卡
  DUPLICATE_NAME: 'DUPLICATE_NAME', // 409 同厨房内重名（如原材料字典）
  NICKNAME_TAKEN: 'NICKNAME_TAKEN', // 409 昵称已被本厨房其他成员占用 / 同昵称有多位成员无法判定
  REWARD_ALREADY_USED: 'REWARD_ALREADY_USED', // 409 特权券已被核销
  INSUFFICIENT_COINS: 'INSUFFICIENT_COINS', // 400
  INSUFFICIENT_PENDING_BILLS: 'INSUFFICIENT_PENDING_BILLS', // 400
  VALIDATION_ERROR: 'VALIDATION_ERROR', // 400
  INTERNAL_ERROR: 'INTERNAL_ERROR', // 500
} as const;
export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

export const ERROR_STATUS: Record<ErrorCode, number> = {
  UNAUTHORIZED: 401,
  FORBIDDEN_ROLE: 403,
  FORBIDDEN: 403,
  FORBIDDEN_SELF_BILL_VERIFY: 403,
  FORBIDDEN_PASSCODE: 403,
  NOT_FOUND: 404,
  IDEMPOTENCY_CONFLICT: 409,
  INVENTORY_ALREADY_DEDUCTED: 409,
  DAILY_COIN_ALREADY_CLAIMED: 409,
  REVIEW_ALREADY_EXISTS: 409,
  DUPLICATE_NAME: 409,
  NICKNAME_TAKEN: 409,
  REWARD_ALREADY_USED: 409,
  INSUFFICIENT_COINS: 400,
  INSUFFICIENT_PENDING_BILLS: 400,
  VALIDATION_ERROR: 400,
  INTERNAL_ERROR: 500,
};
