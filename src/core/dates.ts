import type { Dating, PartialDate } from './types';

/**
 * 日期引擎。
 * 序数日（ordinal day）只用于内部比较和时间线定位；
 * 对外展示一律回到 PartialDate，保留"年 / 年月 / 年月日"的原始精度。
 * 换算采用 Howard Hinnant 的公历算法（proleptic Gregorian）。
 */

export function isLeap(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

export function daysInMonth(y: number, m: number): number {
  if (m === 2) return isLeap(y) ? 29 : 28;
  return [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
}

/** 公历日期 -> 序数日（1970-01-01 为 0，向前为负） */
export function civilToOrdinal(y: number, m: number, d: number): number {
  const y2 = m <= 2 ? y - 1 : y;
  const era = Math.floor((y2 >= 0 ? y2 : y2 - 399) / 400);
  const yoe = y2 - era * 400;
  const doy = Math.floor((153 * (m > 2 ? m - 3 : m + 9) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

/** 序数日 -> 公历日期 */
export function ordinalToCivil(ord: number): { year: number; month: number; day: number } {
  const z = ord + 719468;
  const era = Math.floor((z >= 0 ? z : z - 146096) / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  return { year: y + (m <= 2 ? 1 : 0), month: m, day: d };
}

/** 精度等级：只知年 < 知年月 < 知年月日 */
export type Precision = 'year' | 'month' | 'day';

export function precisionOf(p: PartialDate): Precision {
  if (p.day !== undefined) return 'day';
  if (p.month !== undefined) return 'month';
  return 'year';
}

/** 部分日期的保守展开：下界取该精度区间的第一天 */
export function partialLow(p: PartialDate): number {
  const m = p.month ?? 1;
  const d = p.day ?? 1;
  return civilToOrdinal(p.year, m, d);
}

/** 部分日期的保守展开：上界取该精度区间的最后一天 */
export function partialHigh(p: PartialDate): number {
  if (p.day !== undefined && p.month !== undefined) {
    return civilToOrdinal(p.year, p.month, p.day);
  }
  if (p.month !== undefined) {
    return civilToOrdinal(p.year, p.month, daysInMonth(p.year, p.month));
  }
  return civilToOrdinal(p.year, 12, 31);
}

/** 事件自身纪年对应的固有上下界；order-only 事件两侧均为 null */
export function intrinsicBounds(dating: Dating): { low: number | null; high: number | null } {
  if (dating.kind === 'exact') {
    return { low: partialLow(dating.date), high: partialHigh(dating.date) };
  }
  if (dating.kind === 'range') {
    return { low: partialLow(dating.start), high: partialHigh(dating.end) };
  }
  return { low: null, high: null };
}

/** 把序数日按给定精度"还原"为部分日期，避免在展示层制造出不存在的日/月 */
export function ordinalToPartial(ord: number, precision: Precision): PartialDate {
  const c = ordinalToCivil(ord);
  if (precision === 'day') return { year: c.year, month: c.month, day: c.day };
  if (precision === 'month') return { year: c.year, month: c.month };
  return { year: c.year };
}

export function formatPartial(p: PartialDate): string {
  if (p.day !== undefined && p.month !== undefined) {
    return `${p.year}年${p.month}月${p.day}日`;
  }
  if (p.month !== undefined) return `${p.year}年${p.month}月`;
  return `${p.year}年（月份不详）`;
}

/** 用精度最低的那一侧描述一个有效区间，例如"1927年（月份不详）—1928年3月" */
export function formatOrdinalRange(low: number | null, high: number | null): string {
  if (low === null && high === null) return '无任何日期锚点';
  if (low === null) return `不晚于 ${formatPartial(ordinalToCivil(high!))}`;
  if (high === null) return `不早于 ${formatPartial(ordinalToCivil(low))}`;
  const lo = ordinalToCivil(low);
  const hi = ordinalToCivil(high);
  if (lo.year === hi.year && lo.month === hi.month && lo.day === hi.day) {
    return formatPartial({ year: lo.year, month: lo.month, day: lo.day });
  }
  // 展示时保留序数日落在的自然粒度
  return `${formatPartial({ year: lo.year, month: lo.month, day: lo.day })} — ${formatPartial({
    year: hi.year,
    month: hi.month,
    day: hi.day,
  })}`;
}

/** 纪年的原始写法（不做任何收紧后的改写） */
export function formatDating(dating: Dating): string {
  if (dating.kind === 'exact') return `确知：${formatPartial(dating.date)}`;
  if (dating.kind === 'range') {
    return `约 ${formatPartial(dating.start)} 至 ${formatPartial(dating.end)}`;
  }
  return `仅知先后${dating.note ? `（${dating.note}）` : ''}`;
}

/** 字符串 -> PartialDate，空段保持 undefined，用于表单 */
export function parsePartialInput(year: string, month: string, day: string): PartialDate | null {
  const y = Number.parseInt(year, 10);
  if (!Number.isFinite(y)) return null;
  const p: PartialDate = { year: y };
  const m = month.trim() === '' ? undefined : Number.parseInt(month, 10);
  const d = day.trim() === '' ? undefined : Number.parseInt(day, 10);
  if (m !== undefined && (m < 1 || m > 12)) return null;
  if (d !== undefined && (m === undefined || d < 1 || d > daysInMonth(y, m))) return null;
  if (m !== undefined) p.month = m;
  if (d !== undefined) p.day = d;
  return p;
}
