// 两套虚构历法的规则与换算引擎。
// 换算原理：两套历法共用同一个"第 1 天"（纪元），
// 任何日期都先换算成"从起点起过了多少天"（abs，从 0 计），再换算到另一套历法。

export interface LeapRule {
  every: number;      // 每隔几年加一个闰月（年份能被整除即为闰年）
  afterMonth: number; // 在第几个月之后插入（1 起）
  days: number;       // 闰月长度（天）
}

export interface MonthInfo {
  name: string;
  days: number;
  leap: boolean;
  start: number;  // 本月第 1 天在年内的偏移（0 起）
  index: number;  // 在当年月份序列里的序号（0 起）
}

export interface CalendarDef {
  id: 'A' | 'B';
  name: string;
  monthNames: string[];
  monthDays: number[];
  hasLeap: boolean;
}

export interface CalDate {
  year: number;       // 1 起
  month: MonthInfo;
  day: number;        // 1 起
  dayOfYear: number;  // 1 起
  yearLen: number;
}

/** 课堂演示够用即可：第 1 年到第 40 年 */
export const MAX_YEAR = 40;

const CN = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'];

/** 山历：12 个月，单数月 31 天、双数月 30 天，每年固定 366 天，没有闰月 */
export const CAL_A: CalendarDef = {
  id: 'A',
  name: '山历',
  monthNames: CN.map((n) => `山${n}月`),
  monthDays: [31, 30, 31, 30, 31, 30, 31, 30, 31, 30, 31, 30],
  hasLeap: false,
};

/** 潮历：12 个月，每月 29 天，平年 348 天；按闰月规则不定期插入一个短月 */
export const CAL_B: CalendarDef = {
  id: 'B',
  name: '潮历',
  monthNames: CN.map((n) => `潮${n}月`),
  monthDays: [29, 29, 29, 29, 29, 29, 29, 29, 29, 29, 29, 29],
  hasLeap: true,
};

/** 默认闰月规则：每隔 3 年，在潮六月之后加一个 9 天的短月"闰潮六月" */
export const DEFAULT_RULE: LeapRule = { every: 3, afterMonth: 6, days: 9 };

export function sameRule(a: LeapRule, b: LeapRule): boolean {
  return a.every === b.every && a.afterMonth === b.afterMonth && a.days === b.days;
}

export function isLeapYear(rule: LeapRule, year: number): boolean {
  return year >= 1 && year % rule.every === 0;
}

/** 某一年按规则排出来的完整月份序列（含闰月） */
export function monthsOfYear(cal: CalendarDef, rule: LeapRule | null, year: number): MonthInfo[] {
  const months: MonthInfo[] = [];
  let start = 0;
  let index = 0;
  for (let i = 0; i < cal.monthNames.length; i++) {
    months.push({ name: cal.monthNames[i], days: cal.monthDays[i], leap: false, start, index: index++ });
    start += cal.monthDays[i];
    if (cal.hasLeap && rule && isLeapYear(rule, year) && i + 1 === rule.afterMonth) {
      months.push({ name: `闰${cal.monthNames[i]}`, days: rule.days, leap: true, start, index: index++ });
      start += rule.days;
    }
  }
  return months;
}

export function yearLength(cal: CalendarDef, rule: LeapRule | null, year: number): number {
  return monthsOfYear(cal, rule, year).reduce((s, m) => s + m.days, 0);
}

// 每年起始 abs 的缓存，键为 历法 + 规则
const startCache = new Map<string, number[]>();

function yearStarts(cal: CalendarDef, rule: LeapRule | null): number[] {
  const key = cal.id + JSON.stringify(rule);
  let arr = startCache.get(key);
  if (!arr) {
    arr = [0];
    let s = 0;
    for (let y = 1; y <= MAX_YEAR; y++) {
      s += yearLength(cal, rule, y);
      arr.push(s);
    }
    startCache.set(key, arr);
  }
  return arr;
}

/** 某年第 1 天的 abs（0 起） */
export function yearStartAbs(cal: CalendarDef, rule: LeapRule | null, year: number): number {
  return yearStarts(cal, rule)[year - 1];
}

/** 整套历法覆盖的总天数 */
export function totalDays(cal: CalendarDef, rule: LeapRule | null): number {
  return yearStarts(cal, rule)[MAX_YEAR];
}

/** 日期 → abs；日期不存在时返回 null */
export function dateToAbs(
  cal: CalendarDef,
  rule: LeapRule | null,
  year: number,
  monthIndex: number,
  day: number,
): number | null {
  if (!Number.isInteger(year) || !Number.isInteger(monthIndex) || !Number.isInteger(day)) return null;
  if (year < 1 || year > MAX_YEAR) return null;
  const months = monthsOfYear(cal, rule, year);
  if (monthIndex < 0 || monthIndex >= months.length) return null;
  const m = months[monthIndex];
  if (day < 1 || day > m.days) return null;
  return yearStartAbs(cal, rule, year) + m.start + day - 1;
}

/** abs → 日期；超出本历法范围时返回 null */
export function absToDate(cal: CalendarDef, rule: LeapRule | null, abs: number): CalDate | null {
  if (!Number.isInteger(abs) || abs < 0 || abs >= totalDays(cal, rule)) return null;
  const starts = yearStarts(cal, rule);
  let year = 1;
  for (let y = 1; y <= MAX_YEAR; y++) {
    if (abs < starts[y]) {
      year = y;
      break;
    }
  }
  const inYear = abs - starts[year - 1];
  const months = monthsOfYear(cal, rule, year);
  const month = months.find((m) => inYear >= m.start && inYear < m.start + m.days);
  if (!month) return null;
  return {
    year,
    month,
    day: inYear - month.start + 1,
    dayOfYear: inYear + 1,
    yearLen: yearLength(cal, rule, year),
  };
}

/**
 * 对比新旧两条闰月规则，找出所有"长变了"的月份。
 * 返回键集合：`${year}:${monthIndex}`，用于在月份小格上打 ⚠ 标记。
 */
export function affectedMonths(cal: CalendarDef, oldRule: LeapRule, newRule: LeapRule): Set<string> {
  const set = new Set<string>();
  for (let y = 1; y <= MAX_YEAR; y++) {
    const a = monthsOfYear(cal, oldRule, y);
    const b = monthsOfYear(cal, newRule, y);
    const n = Math.max(a.length, b.length);
    for (let i = 0; i < n; i++) {
      const ma = a[i];
      const mb = b[i];
      if (!ma || !mb || ma.name !== mb.name || ma.days !== mb.days || ma.start !== mb.start) {
        set.add(`${y}:${i}`);
      }
    }
  }
  return set;
}

export function formatDate(d: CalDate): string {
  return `第${d.year}年 ${d.month.name} ${d.day}日`;
}
