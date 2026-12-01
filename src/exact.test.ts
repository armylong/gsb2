import { describe, it, expect } from 'vitest';
import { parseValue, formatMm } from './exact';

describe('parseValue', () => {
  it('精确解析 mm', () => {
    expect(parseValue('25.4', 'mm')).toBe(25_400_000_000n);
    expect(parseValue('-0.05', 'mm')).toBe(-50_000_000n);
    expect(parseValue('100', 'mm')).toBe(100_000_000_000n);
  });
  it('英制按 1 in = 25.4 mm 精确换算', () => {
    expect(parseValue('1', 'in')).toBe(25_400_000_000n);
    expect(parseValue('0.005', 'in')).toBe(127_000_000n);
    expect(parseValue('2.000', 'in')).toBe(50_800_000_000n);
    expect(parseValue('0.499', 'in')).toBe(12_674_600_000n);
  });
  it('拒绝无法精确表示的输入', () => {
    expect(parseValue('0.000000001', 'in')).toBeNull(); // 英制超过 8 位小数
    expect(parseValue('abc', 'mm')).toBeNull();
    expect(parseValue('', 'mm')).toBeNull();
  });
});

describe('formatMm', () => {
  it('按指定小数位格式化', () => {
    expect(formatMm(127_000_000n, 3)).toBe('0.127');
    expect(formatMm(-50_000_000n, 2)).toBe('-0.05');
    expect(formatMm(65_150_000_000n, 2)).toBe('65.15');
  });
  it('四舍五入只发生在显示层', () => {
    expect(formatMm(10_005_000_000n, 2)).toBe('10.01'); // 10.005 显示为 10.01
    expect(formatMm(10_005_000_000n, 3)).toBe('10.005'); // 原值不变
  });
});
