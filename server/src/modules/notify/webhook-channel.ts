import { env } from '../../lib/env';
import { backoffMs, WEBHOOK_MAX_RETRIES, WEBHOOK_TIMEOUT_MS, type DeliveryResult, type NotifyMessage } from './channel';

const PRIVATE_IPV4: Array<(a: number, b: number, c: number, d: number) => boolean> = [
  (a) => a === 0, // 0.0.0.0/8（含未指定地址）
  (a) => a === 10, // 10.0.0.0/8
  (a, b) => a === 127, // 127.0.0.0/8 回环
  (a, b) => a === 172 && b >= 16 && b <= 31, // 172.16.0.0/12
  (a, b) => a === 192 && b === 168, // 192.168.0.0/16
  (a, b) => a === 169 && b === 254, // 169.254.0.0/16 链路本地（云元数据）
];

function isPrivateIPv4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number);
  return PRIVATE_IPV4.some((rule) => rule(a, b, c, d));
}

/** IPv6 文本（已去掉方括号、小写）：回环 / 未指定 / fc00::/7 / fe80::/10 / IPv4 映射地址。 */
function isPrivateIPv6(host: string): boolean {
  if (host === '::' || host === '::1') return true;
  // IPv4 映射（::ffff:7f00:1 / ::ffff:127.0.0.1）按内嵌 IPv4 判定
  // 前缀必须是纯零组（::ffff:7f00:1 / 0:0:0:0:0:ffff:7f00:1），按内嵌 IPv4 判定
  const mapped = /^(?:::|(?:0{1,4}:)+)ffff:(.+)$/.exec(host);
  if (mapped) {
    const tail = mapped[1];
    if (isPrivateIPv4(tail)) return true;
    const h = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
    if (!h) return false;
    const a = parseInt(h[1], 16);
    const b = parseInt(h[2], 16);
    return isPrivateIPv4(`${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`);
  }
  const first = parseInt(host.split(':')[0] || '0', 16);
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 唯一本地
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 链路本地
  return false;
}

/**
 * Webhook 盲 SSRF 防护：只允许 http:/https:，默认拒绝回环、私网、链路本地（含云元数据 169.254.169.254）与 localhost；
 * 仅 DEV_ALLOW_LOCAL_WEBHOOK=true 时放行。URL 解析用 WHATWG 规范化（127.1、十进制 IP 等变体都会被归一成点分 IPv4）。
 */
export function isSafeWebhookUrl(raw: string): boolean {
  if (env.devAllowLocalWebhook) return true;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  if (u.username || u.password) return false;
  let host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  while (host.endsWith('.')) host = host.slice(0, -1); // localhost. 变体
  if (!host) return false;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return false;
  if (host.includes(':')) return !isPrivateIPv6(host);
  if (host.includes('.')) {
    const labels = host.split('.');
    if (labels.every((x) => /^\d+$/.test(x))) return !isPrivateIPv4(host);
  }
  return true;
}

export const UNSAFE_WEBHOOK_REASON = 'Webhook 地址不允许指向回环 / 私网 / 链路本地地址（本地联调请设 DEV_ALLOW_LOCAL_WEBHOOK=true）';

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

export type FetchLike = (input: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal; redirect?: 'manual' | 'follow' | 'error' }) => Promise<{ ok?: boolean; status: number }>;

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
      // 不自动跟随重定向：防止公网地址 302 跳到内网
      redirect: 'manual',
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
      // 投递前再守一道（库里可能存有旧数据 / 绕过接口写入的地址）
      if (!isSafeWebhookUrl(url)) return { channel: 'WEBHOOK', url, status: 'FAILED', retryCount: 0, errorMessage: UNSAFE_WEBHOOK_REASON };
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
