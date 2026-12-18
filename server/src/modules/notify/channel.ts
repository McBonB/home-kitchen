/**
 * 异步通知通道抽象。现有两种实现：Webhook（默认， 厨房的 webhookUrls）与可选的微信订阅消息（配齐 WX_APPID/WX_APPSECRET/WX_SUB_TEMPLATE_* 才启用）。
 * 两通道并联投递，订阅消息的成败不拖慢、不阻断 Webhook；见 notify/service.ts。
 */

export const NOTIFICATION_EVENTS = ['ORDER_CREATED', 'ORDER_ITEMS_ADDED', 'ORDER_SERVED', 'BILL_REASSIGNED', 'WEBHOOK_TEST', 'CHEF_STRIKE_SWAP', 'DAILY_EXPIRY_DIGEST', 'WISH_CREATED', 'WISH_RESOLVED', 'REWARD_REDEEMED'] as const;
export type NotificationEvent = (typeof NOTIFICATION_EVENTS)[number];

export const NOTIFICATION_CHANNELS = ['WEBHOOK', 'WECHAT_SUBSCRIBE'] as const;
export type NotificationChannelName = (typeof NOTIFICATION_CHANNELS)[number];

export interface NotifyMessage {
  event: NotificationEvent;
  title: string;
  /** 纯文本正文（各平台适配器各自包装） */
  text: string;
  /** 结构化业务载荷（进通用 Webhook body 与 NotificationLog.payload） */
  payload: Record<string, unknown>;
  /** 目标用户（食客），仅用于落库 */
  targetUserId?: string | null;
}

export const WX_SUBSCRIBE_TIMEOUT_MS = 5_000;
export const WX_SUBSCRIBE_MAX_RETRIES = 1;

/** 一次「对一个地址」的投递结果。 */
export interface DeliveryResult {
  channel: NotificationChannelName;
  url: string;
  status: 'SENT' | 'FAILED';
  retryCount: number;
  errorMessage?: string;
}

export const WEBHOOK_MAX_RETRIES = 2;
export const WEBHOOK_TIMEOUT_MS = 5_000;

/** 指数退避：第 1 次重试前等 base，第 2 次前等 2×base。 */
export function backoffMs(attempt: number, base: number): number {
  return base * 2 ** Math.max(0, attempt - 1);
}
