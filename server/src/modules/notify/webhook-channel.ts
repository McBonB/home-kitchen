import { backoffMs, WEBHOOK_MAX_RETRIES, WEBHOOK_TIMEOUT_MS, type DeliveryResult, type NotifyMessage } from './channel';

export type WebhookProvider = 'WECOM_BOT' | 'FEISHU_BOT' | 'BARK' | 'SERVERCHAN' | 'GENERIC';

/** 按域名识别平台（顺序有意义：先匹配专属域名，再落到通用）。 */
export function detectProvider(raw: string): WebhookProvider {
  let host = '';
  try {
    host = new URL(raw).host.toLowerCase();
  } catch {
    return 'GENERIC';
  }
  if (host === 'qyapi.weixin.qq.com') return 'WECOM_BOT';
  if (host === 'open.feishu.cn' || host === 'open.larksuite.com') return 'FEISHU_BOT';
  if (host === 'api.day.app' || new URL(raw).pathname.endsWith('/push')) return 'BARK';
  if (host === 'sctapi.ftqq.com') return 'SERVERCHAN';
  return 'GENERIC';
}

/** 各平台请求体：企微/飞书是 text 消息，Bark/Server酱 是 title+body，通用则原样带 event 与 payload。 */
export function buildWebhookBody(provider: WebhookProvider, msg: NotifyMessage): Record<string, unknown> {
  switch (provider) {
    case 'WECOM_BOT':
      return { msgtype: 'text', text: { content: `${msg.title}\n${msg.text}`.trim() } };
    case 'FEISHU_BOT':
      return { msg_type: 'text', content: { text: `${msg.title}\n${msg.text}`.trim() } };
    case 'BARK':
      return { title: msg.title, body: msg.text, group: 'home-kitchen' };
    case 'SERVERCHAN':
      return { title: msg.title, desp: msg.text };
    default:
      return { event: msg.event, title: msg.title, text: msg.text, payload: msg.payload, timestamp: Date.now() };
  }
}

export type FetchLike = (input: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ ok?: boolean; status: number }>;

export interface WebhookChannelOptions {
  fetch?: FetchLike;
  timeoutMs?: number;
  /** 重试基准延迟（毫秒）；测试注入 0 即零等待 */
  retryDelayMs?: number;
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface WebhookChannel {
  /** 对单个地址投递：失败按指数退避自动重试，返回最终结果。 */
  deliver(url: string, msg: NotifyMessage): Promise<DeliveryResult>;
}

const defaultFetch: FetchLike = (input, init) => fetch(input, init);

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** 单次 HTTP 投递，带超时；2xx 视为成功，其余抛错给重试层。 */
async function postOnce(url: string, body: Record<string, unknown>, fetchImpl: FetchLike, timeoutMs: number): Promise<void> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: ac.signal,
    });
    if (!(res.ok ?? (res.status >= 200 && res.status < 300))) throw new Error(`HTTP ${res.status}`);
  } finally {
    clearTimeout(timer);
  }
}

export function createWebhookChannel(opts: WebhookChannelOptions = {}): WebhookChannel {
  const fetchImpl = opts.fetch ?? defaultFetch;
  const timeoutMs = opts.timeoutMs ?? WEBHOOK_TIMEOUT_MS;
  const retryDelayMs = opts.retryDelayMs ?? 500;
  const maxRetries = opts.maxRetries ?? WEBHOOK_MAX_RETRIES;
  const wait = opts.sleep ?? sleep;

  return {
    async deliver(url, msg) {
      const provider = detectProvider(url);
      const body = buildWebhookBody(provider, msg);
      let retryCount = 0;
      let lastError = '';
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        if (attempt > 0) {
          retryCount = attempt;
          await wait(backoffMs(attempt, retryDelayMs));
        }
        try {
          await postOnce(url, body, fetchImpl, timeoutMs);
          return { channel: 'WEBHOOK', url, status: 'SENT', retryCount };
        } catch (e) {
          lastError = e instanceof Error ? e.message : String(e);
        }
      }
      return { channel: 'WEBHOOK', url, status: 'FAILED', retryCount, errorMessage: lastError };
    },
  };
}
