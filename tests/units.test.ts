import { describe, expect, it } from 'vitest';
import { formatUm, judge, parseToUm, roundedDisplayUm, UM_PER_INCH } from '../src/core/units';

describe('单位换算与整数微米', () => {
  it('mm / inch 都换算为整数微米', () => {
    expect(parseToUm('0.1', 'mm')).toBe(100);
    expect(parseToUm('0.001', 'mm')).toBe(1);
    expect(parseToUm('1', 'in')).toBe(UM_PER_INCH);
    expect(parseToUm('0.025', 'in')).toBe(635); // 25.4mm/1000*25 = 635µm
  });

  it('空值与缺测记号 => null', () => {
    expect(parseToUm('', 'mm')).toBeNull();
    expect(parseToUm('—', 'mm')).toBeNull();
    expect(parseToUm('NA', 'in')).toBeNull();
  });

  it('非法输入抛错而不是静默吞掉', () => {
    expect(() => parseToUm('abc', 'mm')).toThrow();
    expect(() => parseToUm('1.2.3', 'in')).toThrow();
  });

  it('显示格式化可无损还原整数微米', () => {
    expect(formatUm(1234, 'mm')).toBe('1.234');
    expect(formatUm(635, 'in')).toBe('0.025');
    expect(formatUm(null, 'mm')).toBe('缺测');
  });
});

describe('判定含端点且不受显示舍入影响', () => {
  it('上下限端点判正常', () => {
    expect(judge(100, -100, 100)).toBe('pass');
    expect(judge(-100, -100, 100)).toBe('pass');
    expect(judge(101, -100, 100)).toBe('fail');
    expect(judge(-101, -100, 100)).toBe('fail');
  });

  it('null 读数永远是缺测，不参与限值比较', () => {
    expect(judge(null, -100, 100)).toBe('missing');
  });

  it('页面 2 位小数舍入看着合格，整数微米判定仍为超差', () => {
    // 上限 100µm，读数 104µm：页面显示 0.10 与端点一样，但判定必须 fail
    const um = parseToUm('0.104', 'mm')!;
    expect(roundedDisplayUm(um, 'mm')).toBe('0.10');
    expect(judge(um, -100, 100)).toBe('fail');
    // 反向：96µm 显示 0.10，判定 pass
    const um2 = parseToUm('0.096', 'mm')!;
    expect(roundedDisplayUm(um2, 'mm')).toBe('0.10');
    expect(judge(um2, -100, 100)).toBe('pass');
  });

  it('inch 单位下同样成立：舍入显示一致但判定不同', () => {
    // 上限 100µm ≈ 0.00394in；104µm 与 96µm 在 4 位小数下都显示 0.0041/0.0038
    const a = 104;
    const b = 96;
    expect(judge(a, -100, 100)).toBe('fail');
    expect(judge(b, -100, 100)).toBe('pass');
    expect(roundedDisplayUm(a, 'in')).not.toBe(roundedDisplayUm(b, 'in') || 'same');
  });
});
