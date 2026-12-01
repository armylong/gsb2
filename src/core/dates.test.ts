import { describe, expect, it } from 'vitest';
import {
  civilToOrdinal,
  daysInMonth,
  formatPartial,
  intrinsicBounds,
  ordinalToCivil,
  parsePartialInput,
  partialHigh,
  partialLow,
  precisionOf,
} from './dates';

describe('公历序数日换算', () => {
  it('1970-01-01 为第 0 天且可逆', () => {
    const ord = civilToOrdinal(1970, 1, 1);
    expect(ord).toBe(0);
    expect(ordinalToCivil(0)).toEqual({ year: 1970, month: 1, day: 1 });
  });

  it('1928 年（演示数据年份）换算可逆，含闰年 2 月 29 日', () => {
    expect(daysInMonth(1928, 2)).toBe(29);
    expect(daysInMonth(1926, 2)).toBe(28);
    const cases: [number, number, number][] = [
      [1928, 9, 15],
      [1928, 2, 29],
      [1926, 12, 31],
      [1900, 3, 1], // 1900 不是闰年
      [2000, 2, 29], // 2000 是闰年
    ];
    for (const [y, m, d] of cases) {
      expect(ordinalToCivil(civilToOrdinal(y, m, d))).toEqual({ year: y, month: m, day: d });
    }
  });

  it('顺序保持：晚的日期序数日更大', () => {
    expect(civilToOrdinal(1928, 12, 3)).toBeGreaterThan(civilToOrdinal(1928, 9, 1));
    expect(civilToOrdinal(1929, 1, 1)).toBeGreaterThan(civilToOrdinal(1928, 12, 31));
  });
});

describe('部分日期的保守展开', () => {
  it('只知年份 -> 覆盖全年，不偷偷落成 1 月 1 日一个点', () => {
    const p = { year: 1928 };
    expect(precisionOf(p)).toBe('year');
    expect(partialLow(p)).toBe(civilToOrdinal(1928, 1, 1));
    expect(partialHigh(p)).toBe(civilToOrdinal(1928, 12, 31));
  });

  it('只知年月 -> 覆盖整月', () => {
    const p = { year: 1928, month: 9 };
    expect(precisionOf(p)).toBe('month');
    expect(partialLow(p)).toBe(civilToOrdinal(1928, 9, 1));
    expect(partialHigh(p)).toBe(civilToOrdinal(1928, 9, 30));
  });

  it('确知日 -> 上下界重合为同一天', () => {
    const p = { year: 1928, month: 12, day: 3 };
    expect(partialLow(p)).toBe(partialHigh(p));
  });

  it('order-only 事件没有固有边界', () => {
    expect(intrinsicBounds({ kind: 'order' })).toEqual({ low: null, high: null });
  });
});

describe('表单解析与展示', () => {
  it('空月/空日保留精度', () => {
    expect(parsePartialInput('1928', '', '')).toEqual({ year: 1928 });
    expect(parsePartialInput('1928', '9', '')).toEqual({ year: 1928, month: 9 });
    expect(parsePartialInput('1928', '9', '15')).toEqual({ year: 1928, month: 9, day: 15 });
  });

  it('非法日期被拒绝', () => {
    expect(parsePartialInput('1928', '13', '')).toBeNull();
    expect(parsePartialInput('1928', '2', '30')).toBeNull();
    expect(parsePartialInput('', '1', '')).toBeNull();
  });

  it('展示层明确标注精度', () => {
    expect(formatPartial({ year: 1928 })).toContain('月份不详');
    expect(formatPartial({ year: 1928, month: 9 })).toBe('1928年9月');
    expect(formatPartial({ year: 1928, month: 12, day: 3 })).toBe('1928年12月3日');
  });
});
