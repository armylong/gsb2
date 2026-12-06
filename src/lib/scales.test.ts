import { describe, expect, it } from 'vitest';
import {
  assignReadings,
  equalWidthScale,
  fmtEdge,
  initialSeedText,
  manualScale,
  parseEdges,
  quantileScale,
  quant,
} from './scales.ts';
import { readBlock, readingsForMonth, BLOCKS } from './model.ts';

describe('归段：相同的数不拆', () => {
  it('边界相等会被明确拒绝', () => {
    const r = manualScale('0, 5, 5, 10');
    expect(r.ok).toBe(false);
    expect(r.error).toContain('相等');
  });

  it('边界倒序被拒绝', () => {
    const r = manualScale('10, 5, 0');
    expect(r.ok).toBe(false);
    expect(r.error).toContain('从低到高');
  });

  it('非数字被拒绝', () => {
    const r = manualScale('0, abc, 10');
    expect(r.ok).toBe(false);
    expect(r.error).toContain('不是数字');
  });

  it('恰好落在分段边界值的读数只进一段（左含右不含）', () => {
    const scale = manualScale('0, 12, 24');
    const rows = [
      readBlock(BLOCKS[0], 12, 'count', 'mar'),
      readBlock(BLOCKS[1], 12, 'count', 'mar'),
    ];
    const assigned = assignReadings('mar', rows, scale.scale!);
    expect(assigned.every((a) => a.binIndex === 1)).toBe(true);
  });

  it('最后一段两端都含', () => {
    const scale = manualScale('0, 12, 24').scale!;
    const top = readBlock(BLOCKS[0], 24, 'count', 'mar');
    expect(assignReadings('mar', [top], scale)[0].binIndex).toBe(1);
  });

  it('浮点折算值量化后同值同段', () => {
    const a = assignReadings(
      'mar',
      [
        readBlock(BLOCKS[0], 1, 'rate'),
        readBlock(BLOCKS[1], 3, 'rate'),
      ],
      { method: 'equal', requested: 2, bins: [{ lo: 0, hi: 2, loInc: true, hiInc: false }, { lo: 2, hi: 3, loInc: true, hiInc: true }], dropped: [], singleton: false },
    );
    expect(a[0].binIndex).toBe(0);
    expect(a[1].binIndex).toBe(1);
  });
});

describe('等宽 / 数量分段的实际区间数', () => {
  it('等宽请求多于数据可支持的段数时报告实际段数', () => {
    const values = [0, 0, 0, 1];
    const s = equalWidthScale(values, 5);
    expect(s.bins.length).toBeLessThanOrEqual(5);
    expect(s.requested).toBe(5);
    expect(s.bins.length).toBeGreaterThan(0);
    // 实际区间应覆盖每个值
    for (const v of values) {
      const idx = s.bins.findIndex((b) => quant(v) >= b.lo && (b.hiInc ? quant(v) <= b.hi : quant(v) < b.hi));
      expect(idx).toBeGreaterThanOrEqual(0);
    }
  });

  it('所有值相同时退化为单段', () => {
    const s = equalWidthScale([7, 7, 7], 4);
    expect(s.bins.length).toBe(1);
    expect(s.bins[0]).toMatchObject({ lo: 7, hi: 7, loInc: true, hiInc: true });
  });

  it('数量分段不把并列值拆到两段', () => {
    const values = [10, 10, 10, 10, 1, 1];
    const s = quantileScale(values, 3);
    for (const v of values) {
      const hit = s.bins.filter((b) => quant(v) >= b.lo && (b.hiInc ? quant(v) <= b.hi : quant(v) < b.hi));
      expect(hit.length).toBe(1);
    }
    expect(s.bins.length).toBeLessThan(3);
  });
});

describe('边界外与缺数', () => {
  it('手工边界外的读数被单独标记', () => {
    const scale = manualScale('10, 15, 20').scale!;
    const rows = readingsForMonth('mar', 'count');
    const assigned = assignReadings('mar', rows, scale);
    const outside = assigned.filter((a) => a.outside !== null);
    expect(outside.length).toBeGreaterThan(0);
    expect(outside.every((a) => a.binIndex === null)).toBe(true);
  });

  it('缺数与无伞站不参与分段', () => {
    const apr = readingsForMonth('apr', 'rate');
    const missing = apr.filter((r) => r.state === 'missing');
    const noStations = apr.filter((r) => r.state === 'no-stations');
    expect(missing.length).toBeGreaterThan(0);
    expect(noStations.length).toBeGreaterThan(0);
    const scale = equalWidthScale([], 3);
    expect(scale.bins.length).toBe(0);
  });
});

describe('解析边界文本', () => {
  it('支持中文逗号与空白', () => {
    const r = parseEdges('0，5 10；15');
    expect(r.error).toBeUndefined();
    expect(r.edges).toEqual([0, 5, 10, 15]);
  });
  it('种子边界能解析', () => {
    const r = parseEdges(initialSeedText([0, 25]));
    expect(r.error).toBeUndefined();
    expect(r.edges.length).toBe(5);
  });
  it('格式化边界', () => {
    expect(fmtEdge(12.5)).toBe('12.5');
    expect(fmtEdge(12)).toBe('12');
  });
});
