import { BUSINESS_TIME_ZONE } from '../../../shared/constants';

/** 东八区固定偏移（无夏令时）：UTC+8 */
const OFFSET_MS = 8 * 60 * 60 * 1000;

/** 把任意时刻换成东八区「墙上时间」的 Date（各 getUTC* 字段即东八区字段）。 */
export function toShanghaiWall(date: Date = new Date()): Date {
  return new Date(date.getTime() + OFFSET_MS);
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** 东八区自然日 YYYY-MM-DD（不依赖宿主机时区）。 */
export function shanghaiDateKey(date: Date = new Date()): string {
  const w = toShanghaiWall(date);
  return `${w.getUTCFullYear()}-${pad(w.getUTCMonth() + 1)}-${pad(w.getUTCDate())}`;
}

/** 东八区当天的小时 0~23。 */
export function shanghaiHour(date: Date = new Date()): number {
  return toShanghaiWall(date).getUTCHours();
}

/** 东八区日期回盘：某自然日 00:00（东八区）对应的 UTC 时刻。 */
export function shanghaiDayStart(dateKey: string): Date {
  return new Date(`${dateKey}T00:00:00+08:00`);
}

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

/** 解析东八区日期键为「墙上时间」Date（getUTC* 字段即日期键各段）；格式或日历不合法返回 null。 */
function parseDateKey(dateKey: string): Date | null {
  if (!DATE_KEY_RE.test(dateKey)) return null;
  const w = toShanghaiWall(shanghaiDayStart(dateKey));
  return Number.isNaN(w.getTime()) || shanghaiDateKey(w) !== dateKey ? null : w;
}

/** 严格校验 YYYY-MM-DD 且为真实公历日：拒绝 2026-02-30、2026-13-01、2026-4-1。 */
export function isValidDateKey(dateKey: string): boolean {
  return parseDateKey(dateKey) !== null;
}

/** 东八区自然日加减整数天（days 可为负），返回新的日期键。入参必须是合法日期键。 */
export function addShanghaiDays(dateKey: string, days: number): string {
  const w = parseDateKey(dateKey);
  if (!w) throw new Error(`非法日期键：${dateKey}`);
  return shanghaiDateKey(new Date(w.getTime() + days * DAY_MS));
}

/** 两个东八区自然日相差的整天数（to - from）。 */
export function shanghaiDayDiff(fromKey: string, toKey: string): number {
  const a = parseDateKey(fromKey);
  const b = parseDateKey(toKey);
  if (!a || !b) throw new Error(`非法日期键：${fromKey} / ${toKey}`);
  return Math.round((b.getTime() - a.getTime()) / DAY_MS);
}

/**
 * 保质期按东八区自然日对齐：入库当天算第 1 天，shelfLifeDays 天后的东八区 00:00 到期。
 * 例：12-21 任意时刻入库 3 天 → 12-24T00:00:00+08:00 到期（12-24 一打开就是过期第 1 天）。
 */
export function shanghaiShelfLifeExpiresAt(now: Date, shelfLifeDays: number): Date {
  return shanghaiDayStart(addShanghaiDays(shanghaiDateKey(now), shelfLifeDays));
}

/** 已过期天数：到期当天刚过时刻为 1，跨 1 个自然日为 2。 */
export function calcExpiredDays(expiresAt: Date, now: Date): number {
  return Math.max(1, shanghaiDayDiff(shanghaiDateKey(expiresAt), shanghaiDateKey(now)) + 1);
}

/** 剩余自然天数：0 = 今日到期，1 = 明日到期，N = 展示「剩 N 天」。 */
export function calcDaysLeft(expiresAt: Date, now: Date): number {
  return Math.max(0, shanghaiDayDiff(shanghaiDateKey(now), shanghaiDateKey(new Date(expiresAt.getTime() - 1))));
}

export const BUSINESS_TIME_ZONE_NAME = BUSINESS_TIME_ZONE;
