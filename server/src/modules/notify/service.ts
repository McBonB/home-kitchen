import type { PrismaClient } from '@prisma/client';
import { safeJson } from '../menu/view';
import { createWebhookChannel, type FetchLike, type WebhookChannel, type WebhookChannelOptions } from './webhook-channel';
import type { DeliveryResult, NotificationEvent, NotifyMessage } from './channel';
import { createWechatSubscribeChannel, type WechatSubscribeChannel, type WechatSubscribeChannelOptions } from './wechat-subscribe-channel';

export interface NotifyServiceOptions extends WebhookChannelOptions {
  fetch?: FetchLike;
  /** 可选微信订阅消息通道：默认读环境变量；未配置时完全静默。测试可注入假 fetch 与模板。 */
  wechatSubscribe?: WechatSubscribeChannelOptions;
}

/** 读厨房 webhookUrls：兼容 JSON 数组或 { CHEF: [], DINER: [] } 按角色分组，坏数据兜底为空数组。 */
export function parseWebhookUrls(raw: string | null | undefined): string[] {
  const v = safeJson<unknown>(raw ?? '[]', []);
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string' && /^https?:\/\//.test(x));
  if (v && typeof v === 'object') {
    return Object.values(v as Record<string, unknown>)
      .flatMap((x) => (Array.isArray(x) ? x : []))
      .filter((x): x is string => typeof x === 'string' && /^https?:\/\//.test(x));
  }
  return [];
}

export type NotifyBody = Omit<NotifyMessage, 'event'>;
export type LazyNotifyBody = NotifyBody | (() => Promise<NotifyBody>);

export interface NotifyService {
  /** 异步非阻塞：立刻返回，投递与落库在后台进行；绝不能在事务/HTTP 路径里 await 它。 */
  notify(kitchenId: string, event: NotificationEvent, msg: LazyNotifyBody, opts?: { targetUserId?: string | null }): void;

  /** 同步：对当前厨房全部地址投递并落库，返回每个地址的实测结果（Webhook 一键测通用）。 */
  sendSync(kitchenId: string, msg: NotifyMessage): Promise<DeliveryResult[]>;
  /** 等后台尚未完成的投递全部落库（测试与优雅退出用）。 */
  onIdle(): Promise<void>;
}

export function createNotifyService(prisma: PrismaClient, opts: NotifyServiceOptions = {}): NotifyService {
  const channel: WebhookChannel = createWebhookChannel(opts);
  const wxChannel: WechatSubscribeChannel = createWechatSubscribeChannel(opts.wechatSubscribe ?? {});
  const pending = new Set<Promise<unknown>>();

  /**
   * 可选微信订阅消息：与 Webhook 并联、互不影响。
   * 未配置凭证 / 该事件无模板 / 解析不到可投递的 openid → 完全静默（不发请求、不写日志）；只有真正发出去的尝试才落 NotificationLog。
   */
  async function deliverSubscribe(kitchenId: string, msg: NotifyMessage): Promise<DeliveryResult[]> {
    if (!wxChannel.isConfiguredFor(msg.event)) return [];
    let targetUserIds: string[];
    if (msg.targetUserId) {
      targetUserIds = [msg.targetUserId];
    } else {
      // 没指定目标（下单 / 许愿 / 兑换 → 大厨）：投给本厨房当前大厨视角的成员
      const chefs = await prisma.kitchenMember.findMany({ where: { kitchenId, currentRole: 'CHEF' }, select: { userId: true } });
      targetUserIds = chefs.map((c) => c.userId);
    }
    if (targetUserIds.length === 0) return [];
    const users = await prisma.user.findMany({ where: { id: { in: targetUserIds } }, select: { id: true, openid: true } });
    const openids = users.map((u) => u.openid).filter((o) => wxChannel.canDeliverTo(o));
    if (openids.length === 0) return [];
    const results = await Promise.all(openids.map((openid) => wxChannel.deliver(openid, msg)));
    await Promise.all(results.map((r) => prisma.notificationLog.create({ data: logData(kitchenId, msg, r) })));
    return results;
  }

  async function deliverAll(kitchenId: string, msg: NotifyMessage): Promise<DeliveryResult[]> {
    const kitchen = await prisma.kitchen.findUnique({ where: { id: kitchenId }, select: { webhookUrls: true } });
    const urls = parseWebhookUrls(kitchen?.webhookUrls);
    if (urls.length === 0) {
      const result: DeliveryResult = { channel: 'WEBHOOK', url: '', status: 'FAILED', retryCount: 0, errorMessage: '未配置 Webhook 地址' };
      await prisma.notificationLog.create({ data: logData(kitchenId, msg, result) });
      return [result];
    }
    const results = await Promise.all(urls.map((url) => channel.deliver(url, msg)));
    await Promise.all(results.map((r) => prisma.notificationLog.create({ data: logData(kitchenId, msg, r) })));
    return results;
  }

  function track(p: Promise<unknown>): void {
    pending.add(p);
    p.catch(() => undefined).finally(() => pending.delete(p));
  }

  return {
    notify(kitchenId, event, msg, o) {
      track(
        (async () => {
          const body = typeof msg === 'function' ? await msg() : msg;
          const message: NotifyMessage = { event, ...body, targetUserId: o?.targetUserId ?? null };
          // 并联执行：订阅消息的成败都不能影响 Webhook
          await Promise.all([deliverAll(kitchenId, message), deliverSubscribe(kitchenId, message).catch(() => undefined)]);
        })().catch(() => undefined),
      );
    },
    sendSync(kitchenId, msg) {
      return deliverAll(kitchenId, msg);
    },
    onIdle() {
      return (async () => {
        while (pending.size > 0) await Promise.all([...pending]);
      })();
    },
  };
}

function logData(kitchenId: string, msg: NotifyMessage, r: DeliveryResult) {
  return {
    kitchenId,
    eventType: msg.event,
    targetUserId: msg.targetUserId ?? null,
    channel: r.channel,
    payload: JSON.stringify({ url: r.url, title: msg.title, text: msg.text, data: msg.payload }),
    status: r.status,
    retryCount: r.retryCount,
    errorMessage: r.errorMessage ?? null,
  };
}
