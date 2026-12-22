// 页面共用的小工具：账单/金币文案与时间格式。只做展示层换算，不含任何业务规则。

export const BILL_STATUS_LABEL: Record<string, string> = { PENDING: '待收下', COMPLETED: '已收下', CONVERTED: '已换算', VOIDED: '已取消' };
/** 账单备注里的英文货币枚举词 → 中文（展示层换算；空值返回 ''） */
const BILL_REMARK_WORDS: Array<[RegExp, string]> = [
  [/\bCOIN\b/g, '金币'],
  [/\bHUG\b/g, '拥抱'],
  [/\bKISS\b/g, '亲吻'],
  [/\bSLEEP\b/g, '哄睡'],
];
export function fmtBillRemark(remark: string | null | undefined): string {
  if (!remark) return '';
  return BILL_REMARK_WORDS.reduce((s, [re, zh]) => s.replace(re, zh), remark);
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
