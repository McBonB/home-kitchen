import { env } from '../../lib/env';
import { WX_SUBSCRIBE_MAX_RETRIES, WX_SUBSCRIBE_TIMEOUT_MS, type DeliveryResult, type NotificationEvent, type NotifyMessage } from './channel';

const TOKEN_URL = 'https://api.weixin.qq.com/cgi-bin/token';
const SEND_URL = 'https://api.weixin.qq.com/cgi-bin/message/subscribe/send';

/** 微信接口响应：errcode === 0 才算成功。 */
interface WxResponse {
  errcode?: number;
  errmsg?: string;
  access_token?: string;
  expires_in?: number;
}

export type WxFetchLike = (input: string, init?: { method: 'GET' | 'POST'; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ ok?: boolean; status: number; json: () => Promise<unknown> }>;

/** 订阅消息模板 ID：按事件族分配，缺哪个事件族就静默跳过哪个。 */
export interface WxSubscribeTemplates {
  /** 下单 / 加菜 → 大厨 */
  order?: string;
  /** 开饭 → 食客 */
  served?: string;
  /** 许愿 / 接招回复 */
  wish?: string;
  /** 兑换特权券 → 大厨 */
  reward?: string;
}

export interface WechatSubscribeChannelOptions {
  appid?: string;
  appsecret?: string;
  templates?: WxSubscribeTemplates;
  fetch?: WxFetchLike;
  timeoutMs?: number;
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
  retryDelayMs?: number;
  /** 测试 / 本地联调：允许向 mock_* 开头的假 openid 投递（线上保持 false） */
  allowMockOpenid?: boolean;
  /** 模板字段名（thing 类型值截 20 字） */
  dataKeys?: { title: string; text: string };
}

export interface WechatSubscribeChannel {
  /** 凭证 + 该事件模板 ID 都齐全才为 true；false 时调用方必须完全静默跳过。 */
  isConfiguredFor(event: NotificationEvent): boolean;
  /** 该 openid 是否允许投递（线上拒绝 mock_* 假 openid）。 */
  canDeliverTo(openid: string | null | undefined): boolean;
  deliver(openid: string, msg: NotifyMessage): Promise<DeliveryResult>;
}

const EVENT_FAMILY: Partial<Record<NotificationEvent, keyof WxSubscribeTemplates>> = {
  ORDER_CREATED: 'order',
  ORDER_ITEMS_ADDED: 'order',
  ORDER_SERVED: 'served',
  WISH_CREATED: 'wish',
  WISH_RESOLVED: 'wish',
  REWARD_REDEEMED: 'reward',
};

const defaultFetch: WxFetchLike = (input, init) => fetch(input, init);

function clip(value: string, max: number): string {
  const s = value.replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max) : s;
}

export function createWechatSubscribeChannel(opts: WechatSubscribeChannelOptions = {}): WechatSubscribeChannel {
  const appid = opts.appid ?? env.wxAppid;
  const appsecret = opts.appsecret ?? env.wxAppsecret;
  const templates: WxSubscribeTemplates = opts.templates ?? { order: env.wxSubTemplateOrder, served: env.wxSubTemplateServed, wish: env.wxSubTemplateWish, reward: env.wxSubTemplateReward };
  const fetchImpl = opts.fetch ?? defaultFetch;
  const timeoutMs = opts.timeoutMs ?? WX_SUBSCRIBE_TIMEOUT_MS;
  const maxRetries = opts.maxRetries ?? WX_SUBSCRIBE_MAX_RETRIES;
  const retryDelayMs = opts.retryDelayMs ?? 500;
  const sleep = opts.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const dataKeys = opts.dataKeys ?? { title: 'thing1', text: 'thing2' };
  const hasCredentials = !!appid && !!appsecret;

  let tokenCache: { token: string; expiresAt: number } | null = null;
  let tokenInflight: Promise<string> | null = null;

  async function withTimeout<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      return await run(ac.signal);
    } finally {
      clearTimeout(timer);
    }
  }

  /** 取 access_token：内存缓存，提前 5 分钟过期刷新；并发请求共用同一个在途请求。 */
  async function getAccessToken(): Promise<string> {
    if (tokenCache && Date.now() < tokenCache.expiresAt - 5 * 60_000) return tokenCache.token;
    if (tokenInflight) return tokenInflight;
    tokenInflight = (async () => {
      const res = await withTimeout((signal) =>
        fetchImpl(`${TOKEN_URL}?grant_type=client_credential&appid=${encodeURIComponent(appid!)}&secret=${encodeURIComponent(appsecret!)}`, { method: 'GET', signal }),
      );
      const data = (await res.json().catch(() => ({}))) as WxResponse;
      if (!data.access_token) throw new Error(`微信 access_token 获取失败：${data.errcode ?? res.status} ${data.errmsg ?? ''}`.trim());
      tokenCache = { token: data.access_token, expiresAt: Date.now() + (data.expires_in && data.expires_in > 0 ? data.expires_in : 7200) * 1000 };
      return tokenCache.token;
    })();
    try {
      return await tokenInflight;
    } finally {
      tokenInflight = null;
    }
  }

  function templateIdFor(event: NotificationEvent): string {
    const family = EVENT_FAMILY[event];
    if (!family) return '';
    return (templates[family] ?? '').trim();
  }

  return {
    isConfiguredFor(event) {
      return hasCredentials && templateIdFor(event) !== '';
    },
    canDeliverTo(openid) {
      return !!openid && (opts.allowMockOpenid === true || !openid.startsWith('mock_'));
    },
    async deliver(openid, msg) {
      const templateId = templateIdFor(msg.event);
      const body = {
        touser: openid,
        template_id: templateId,
        page: 'pages/diner/menu/index',
        data: { [dataKeys.title]: { value: clip(msg.title, 20) }, [dataKeys.text]: { value: clip(msg.text, 20) } },
      };
      let retryCount = 0;
      let lastError = '';
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        if (attempt > 0) {
          retryCount = attempt;
          await sleep(retryDelayMs);
        }
        try {
          const token = await getAccessToken();
          const res = await withTimeout((signal) =>
            fetchImpl(`${SEND_URL}?access_token=${encodeURIComponent(token)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal }),
          );
          const data = (await res.json().catch(() => ({}))) as WxResponse;
          if (data.errcode === 0) return { channel: 'WECHAT_SUBSCRIBE', url: SEND_URL, status: 'SENT', retryCount };
          lastError = `微信订阅消息失败：${data.errcode ?? res.status} ${data.errmsg ?? ''}`.trim();
        } catch (e) {
          lastError = e instanceof Error ? e.message : String(e);
        }
      }
      return { channel: 'WECHAT_SUBSCRIBE', url: SEND_URL, status: 'FAILED', retryCount, errorMessage: lastError };
    },
  };
}
