// 页面共用的小工具：账单/金币文案与时间格式。只做展示层换算，不含任何业务规则。

export const BILL_STATUS_LABEL: Record<string, string> = { PENDING: '待收下', COMPLETED: '已收下', CONVERTED: '已换算', VOIDED: '已取消' };
/**
 * 展示层暖化：后端动态文案（账单备注 / 换算锁定提示 / 报错消息）里的英文货币枚举词与冷词 → 小程序口径。
 * 长词在前、短词在后（较长的冷词要先于它包含的短词命中）。纯文本换算，不含业务规则。
 */
const WARM_WORDS: Array<[RegExp, string]> = [
  [/\bCOIN\b/g, '金币'],
  [/\bHUG\b/g, '拥抱'],
  [/\bKISS\b/g, '亲吻'],
  [/\bSLEEP\b/g, '哄睡'],
  [/特权券已核销/g, '特权券已兑现'],
  [/部分核销账单/g, '收下一部分心意'],
  [/部分核销/g, '收下一部分'],
  [/不能给自己销账/g, '不能自己收下这份心意'],
  [/这笔是你欠的/g, '这份是你送出的心意'],
  [/不欠啦/g, '心意都收完啦'],
  [/接单的收账大厨/g, '接单大厨'], // 长词在前：先于「收账大厨」命中，避免「接单的接单大厨」
  [/收账大厨/g, '接单大厨'],
  [/你自己收账的/g, '你接单收下的'],
  [/核销/g, '收下'],
  [/收账/g, '收下'],
  [/销账/g, '收下'],
  [/赊账/g, '预支'],
  [/欠账/g, '待收心意'],
  [/欠/g, '待收心意'],
];
/** 任意后端文案暖化；空值 / 非字符串返回 '' */
export function fmtWarmCopy(text: string | null | undefined): string {
  if (!text) return '';
  return WARM_WORDS.reduce((s, [re, zh]) => s.replace(re, zh), text);
}
/** 账单备注：英文货币枚举词与冷词一并暖化（空值返回 ''） */
export function fmtBillRemark(remark: string | null | undefined): string {
  return fmtWarmCopy(remark);
}
export const COIN_REASON_LABEL: Record<string, string> = {
  DAILY_CLAIM: '每日领币',
  ORDER_PAY: '点菜支付',
  ORDER_REFUND: '撤单退回',
  REWARD_REDEEM: '奖励兑换',
  CHEF_ADJUST: '大厨调整',
};
/** 支付方式徽字：只用基本区汉字，审核机无 Emoji 字体也不会出方框 */
export const PAYMENT_EMOJI: Record<string, string> = { COIN: '币', HUG: '抱', KISS: '亲', SLEEP: '睡' };
export const PAYMENT_ORDER = ['COIN', 'HUG', 'KISS', 'SLEEP'] as const;

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function toDate(iso: string | Date | null | undefined): Date | null {
  if (!iso) return null;
  const d = iso instanceof Date ? iso : new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** MM-DD HH:mm */
export function fmtTime(iso: string | Date | null | undefined): string {
  const d = toDate(iso);
  if (!d) return '';
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function isToday(iso: string | Date | null | undefined): boolean {
  const d = toDate(iso);
  if (!d) return false;
  const now = new Date();
  return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
}

/** 数量展示：去掉浮点噪音（1.0000000001 → 1，0.5 保留） */
export function qtyText(n: number | null | undefined): string {
  if (n === null || n === undefined) return '';
  return String(Math.round(n * 1000) / 1000);
}

/** 四维待收下心意汇总 → 固定顺序的展示行（金币 / 拥抱 / 亲吻 / 睡觉） */
export function summaryRows(summary: Record<string, number> | null | undefined): Array<{ key: string; value: number }> {
  return PAYMENT_ORDER.map((key) => ({ key, value: Number(summary?.[key] ?? 0) }));
}
