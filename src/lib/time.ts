/**
 * 时间模型：不依赖运行环境时区，全部用 UTC 分量做"日历算术"。
 * 钟面时间 = 当地太阳时 + 固定偏移（可正可负），偏移把时区差与均时差
 * 合并成一个课堂可解释的常量。
 */

export interface CalendarDate {
  year: number;
  /** 1..12 */
  month: number;
  /** 1..31 */
  day: number;
}

export interface DateTime extends CalendarDate {
  /** 0..23 */
  hour: number;
  /** 0..59 */
  minute: number;
}

export const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseIsoDate(iso: string): CalendarDate {
  const m = ISO_DATE_RE.exec(iso);
  if (!m) throw new Error(`非法日期: ${iso}`);
  return {
    year: Number(m[1]),
    month: Number(m[2]),
    day: Number(m[3]),
  };
}

export function toIsoDate(d: CalendarDate): string {
  const mm = String(d.month).padStart(2, '0');
  const dd = String(d.day).padStart(2, '0');
  return `${d.year}-${mm}-${dd}`;
}

/** 年积日 1..366（UTC 日历算术，与本机时区无关） */
export function dayOfYear(d: CalendarDate): number {
  const utcDays = Date.UTC(d.year, d.month - 1, d.day) - Date.UTC(d.year, 0, 1);
  return Math.round(utcDays / 86_400_000) + 1;
}

/** 日期加 n 天 */
export function addDays(d: CalendarDate, n: number): CalendarDate {
  const t = Date.UTC(d.year, d.month - 1, d.day) + n * 86_400_000;
  const dt = new Date(t);
  return {
    year: dt.getUTCFullYear(),
    month: dt.getUTCMonth() + 1,
    day: dt.getUTCDate(),
  };
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export function weekday(d: CalendarDate): string {
  return WEEKDAYS[new Date(Date.UTC(d.year, d.month - 1, d.day)).getUTCDay()];
}

/**
 * 由钟面时间（日期 + 当天分钟数）与固定偏移，换算当地太阳时。
 * @returns 太阳时时刻（可能落在前一天/后一天）与时角
 */
export function clockToSolar(
  date: CalendarDate,
  clockMinuteOfDay: number,
  offsetMinutes: number,
): { solar: DateTime; hourAngle: number } {
  const base = Date.UTC(date.year, date.month - 1, date.day) +
    clockMinuteOfDay * 60_000 -
    offsetMinutes * 60_000;
  const dt = new Date(base);
  const solar: DateTime = {
    year: dt.getUTCFullYear(),
    month: dt.getUTCMonth() + 1,
    day: dt.getUTCDate(),
    hour: dt.getUTCHours(),
    minute: dt.getUTCMinutes(),
  };
  return { solar, hourAngle: (solar.hour + solar.minute / 60 - 12) * 15 };
}

/**
 * 由当地太阳时反推钟面时间（用于轨迹上标注钟面时刻）。
 */
export function solarToClock(
  date: CalendarDate,
  solarMinuteOfDay: number,
  offsetMinutes: number,
): { clock: DateTime; minuteOfDay: number } {
  const base = Date.UTC(date.year, date.month - 1, date.day) +
    solarMinuteOfDay * 60_000 +
    offsetMinutes * 60_000;
  const dt = new Date(base);
  return {
    clock: {
      year: dt.getUTCFullYear(),
      month: dt.getUTCMonth() + 1,
      day: dt.getUTCDate(),
      hour: dt.getUTCHours(),
      minute: dt.getUTCMinutes(),
    },
    minuteOfDay: dt.getUTCHours() * 60 + dt.getUTCMinutes(),
  };
}

/** 分钟数格式化为 HH:MM（24 小时制，不做进位处理） */
export function formatMinuteOfDay(minuteOfDay: number): string {
  const m = ((Math.round(minuteOfDay) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

export function formatDateTime(d: DateTime): string {
  return `${toIsoDate(d)} ${weekday(d)} ${formatMinuteOfDay(d.hour * 60 + d.minute)}`;
}

/** 带符号偏移文本，如 +48 分钟 */
export function formatOffset(offsetMinutes: number): string {
  const sign = offsetMinutes >= 0 ? '+' : '−';
  return `${sign}${Math.abs(offsetMinutes)} 分钟`;
}
