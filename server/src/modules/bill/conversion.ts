/**
 * v2-02 亲密货币 3:1 换算引擎（纯计算，无 IO）。
 * 规则：3 拥抱 = 1 亲吻，3 亲吻 = 1 睡觉（HUG=1, KISS=3, SLEEP=9）；COIN 独立，绝不参与换算。
 * 设计权威源：docs/superpowers/specs/2026-12-17-home-kitchen-design.md §3.1 第 4 条。
 */
import { ERROR_CODES, INTIMATE_BASE, INTIMATE_RATIO, PAYMENT_TYPES } from '../../../../shared/constants';
import { AppError } from '../../lib/errors';

export type IntimateType = 'HUG' | 'KISS' | 'SLEEP';
export type UpgradableType = 'HUG' | 'KISS';
export type DowngradableType = 'KISS' | 'SLEEP';

export interface BaseItem {
  paymentType: string;
  amount: number;
}

/** 仅 HUG | KISS | SLEEP 为亲密货币；COIN 恒为 false。 */
export function isIntimateType(t: string): t is IntimateType {
  return t === 'HUG' || t === 'KISS' || t === 'SLEEP';
}

/** 亲密总基数：HUG=1、KISS=3、SLEEP=9。遇 COIN / 未知类型 / 非正整数数量立即抛错（内部保护，事务回滚）。 */
export function computeIntimateBase(items: readonly BaseItem[]): number {
  let base = 0;
  for (const it of items) {
    if (!isIntimateType(it.paymentType)) {
      throw new AppError(ERROR_CODES.INTERNAL_ERROR, `内部保护：${it.paymentType} 不是亲密货币，不能参与换算`, { paymentType: it.paymentType }, 500);
    }
    if (!Number.isInteger(it.amount) || it.amount <= 0) {
      throw new AppError(ERROR_CODES.INTERNAL_ERROR, '内部保护：亲密货币数量必须是正整数', { paymentType: it.paymentType, amount: it.amount });
    }
    base += INTIMATE_BASE[it.paymentType] * it.amount;
  }
  return base;
}

/**
 * 守恒断言：转换前后亲密总基数必须严格相等，否则抛内部保护错误（调用方在 $transaction 内，抛错即回滚）。
 * @returns 转换前后（相等的）总基数
 */
export function assertBaseConserved(source: readonly BaseItem[], target: readonly BaseItem[]): number {
  const before = computeIntimateBase(source);
  const after = computeIntimateBase(target);
  if (before !== after) {
    throw new AppError(ERROR_CODES.INTERNAL_ERROR, '内部保护：换算前后亲密总基数不守恒，已回滚', { before, after });
  }
  return before;
}

/** 把亲密基数折合成「睡觉 + 亲吻 + 拥抱」的最高档表达：如 base=15 →「1 睡觉 + 2 亲吻」。 */
export function formatEquivalent(base: number): string {
  const sleep = Math.floor(base / INTIMATE_BASE.SLEEP);
  const kiss = Math.floor((base - sleep * INTIMATE_BASE.SLEEP) / INTIMATE_BASE.KISS);
  const hug = base - sleep * INTIMATE_BASE.SLEEP - kiss * INTIMATE_BASE.KISS;
  const parts: string[] = [];
  if (sleep > 0) parts.push(`${sleep} 睡觉`);
  if (kiss > 0) parts.push(`${kiss} 亲吻`);
  if (hug > 0) parts.push(`${hug} 拥抱`);
  return parts.length ? `折合 ${parts.join(' + ')}` : '不欠啦';
}

export interface ConvertibleDinerSummary {
  dinerId: string;
  hug: number;
  kiss: number;
  sleep: number;
  /** 亲密总基数 */
  base: number;
  canMergeHugToKiss: boolean;
  canMergeKissToSleep: boolean;
  /** 最多可合成几次（每次 3 个换 1 个） */
  mergeHugToKissCount: number;
  mergeKissToSleepCount: number;
  equivalentText: string;
}

/**
 * 按欠账人汇总「可合成」提示。只统计 PENDING 的亲密账单（调用方负责筛 PENDING 与债主）；COIN 自动忽略。
 * 因凑单支持找零（如 1 条 amount=4 的 HUG → 1 KISS + 1 HUG），只要总量 >= 3 就能合成，次数 = floor(总量 / 3)。
 */
export function computeConvertibleSummary(pendingBills: ReadonlyArray<BaseItem & { dinerId: string }>): ConvertibleDinerSummary[] {
  const byDiner = new Map<string, { hug: number; kiss: number; sleep: number }>();
  for (const b of pendingBills) {
    if (!isIntimateType(b.paymentType)) continue;
    const amount = Number.isInteger(b.amount) && b.amount > 0 ? b.amount : 0;
    const slot = byDiner.get(b.dinerId) ?? { hug: 0, kiss: 0, sleep: 0 };
    if (b.paymentType === 'HUG') slot.hug += amount;
    else if (b.paymentType === 'KISS') slot.kiss += amount;
    else slot.sleep += amount;
    byDiner.set(b.dinerId, slot);
  }
  return [...byDiner.entries()].map(([dinerId, s]) => {
    const base = s.hug * INTIMATE_BASE.HUG + s.kiss * INTIMATE_BASE.KISS + s.sleep * INTIMATE_BASE.SLEEP;
    const mergeHugToKissCount = Math.floor(s.hug / INTIMATE_RATIO);
    const mergeKissToSleepCount = Math.floor(s.kiss / INTIMATE_RATIO);
    return {
      dinerId, ...s, base,
      canMergeHugToKiss: mergeHugToKissCount >= 1,
      canMergeKissToSleep: mergeKissToSleepCount >= 1,
      mergeHugToKissCount,
      mergeKissToSleepCount,
      equivalentText: formatEquivalent(base),
    };
  });
}

/** 空的四维汇总（COIN / HUG / KISS / SLEEP 四键齐全，值为 0）。 */
export function emptyTypeTotals(): Record<string, number> {
  return Object.fromEntries(PAYMENT_TYPES.map((t) => [t, 0]));
}
