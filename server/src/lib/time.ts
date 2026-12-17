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

export const BUSINESS_TIME_ZONE_NAME = BUSINESS_TIME_ZONE;
