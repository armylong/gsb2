import { describe, it, expect } from 'vitest';
import { DRAWINGS, DEFAULT_CHAINS } from './drawings';
import { computeChain, compareChains } from './calc';
import { parseValue, formatMm } from './exact';
import type { ChainDef, Drawing } from './model';

const d1 = DRAWINGS.find(d => d.id === 'd1')!;
const d2 = DRAWINGS.find(d => d.id === 'd2')!;
const d3 = DRAWINGS.find(d => d.id === 'd3')!;
const chain = (id: string) => DEFAULT_CHAINS.find(c => c.id === id)!;

describe('反向标注', () => {
  it('L→S 经由总长减反向尺寸', () => {
    const r = computeChain(d1, chain('c-d1-1'), {});
    expect(r.complete).toBe(true);
    expect(r.steps.map(s => s.sign)).toEqual([1, -1]); // D2 被反向使用
    expect(r.nominal).toBe(parseValue('65', 'mm'));
    expect(r.min).toBe(parseValue('64.85', 'mm'));
    expect(r.max).toBe(parseValue('65.15', 'mm'));
  });
  it('刚好卡在界限上判合格（界限包含）', () => {
    const r = computeChain(d1, chain('c-d1-1'), {});
    expect(r.max).toBe(parseValue('65.15', 'mm')); // 与 specMax 恰好相等
    expect(r.judgment).toBe('OK');
  });
});

describe('显示位数不影响判定', () => {
  const drawing: Drawing = {
    id: 't', name: 't', note: '',
    features: [{ id: 'a', label: 'a' }, { id: 'b', label: 'b' }],
    dims: [{ id: 'X', label: 'X', from: 'a', to: 'b', unit: 'mm', nominal: '10', tolPlus: '0.0049', tolMinus: '0' }],
  };
  const base: ChainDef = { id: 'c', drawingId: 't', from: 'a', to: 'b', specMax: '10.0048' };
  it('10.0049 对上限 10.0048 判超差，尽管两位小数下都显示 10.00', () => {
    const r = computeChain(drawing, base, {});
    expect(formatMm(r.max!, 2)).toBe('10.00');
    expect(formatMm(parseValue('10.0048', 'mm')!, 2)).toBe('10.00');
    expect(r.judgment).toBe('NG');
  });
  it('上限改为 10.0049（恰好相等）则判合格', () => {
    const r = computeChain(drawing, { ...base, specMax: '10.0049' }, {});
    expect(r.judgment).toBe('OK');
  });
});

describe('米制英制混合', () => {
  it('P→R 混合单位求和', () => {
    const r = computeChain(d2, chain('c-d2-1'), {});
    expect(r.nominal).toBe(parseValue('75.8', 'mm'));
    expect(r.min).toBe(parseValue('75.573', 'mm'));
    expect(r.max).toBe(parseValue('76.027', 'mm'));
    expect(r.judgment).toBe('OK'); // 界限恰好相等
  });
});

describe('共用尺寸', () => {
  it('两条链相减时共用尺寸抵消，不重复累积误差', () => {
    const res = compareChains(d2, chain('c-d2-2'), chain('c-d2-1'), {});
    expect(res.complete).toBe(true);
    const shared = res.steps.filter(s => s.shared);
    expect(shared.map(s => s.dimId).sort()).toEqual(['E1', 'E2']);
    expect(shared.every(s => s.cancelled)).toBe(true);
    // 差值只剩 E3：0.500 in +0.003/-0.001
    expect(res.nominal).toBe(parseValue('0.5', 'in'));
    expect(res.min).toBe(parseValue('0.499', 'in'));
    expect(res.max).toBe(parseValue('0.503', 'in'));
  });
});

describe('断链', () => {
  it('缺下偏差的链保留并指明缺项，其他链照常出数', () => {
    const broken = computeChain(d3, chain('c-d3-1'), {});
    expect(broken.complete).toBe(false);
    expect(broken.missingSummary.join()).toContain('F2');
    expect(broken.missingSummary.join()).toContain('下偏差');
    const ok = computeChain(d3, chain('c-d3-2'), {});
    expect(ok.complete).toBe(true);
    expect(ok.max).toBe(parseValue('30.1', 'mm'));
    expect(ok.judgment).toBe('OK'); // specMax 30.10 恰好相等
  });
  it('试算方案补齐缺值后链路恢复', () => {
    const r = computeChain(d3, chain('c-d3-1'), { F2: { tolMinus: '0.05' } });
    expect(r.complete).toBe(true);
    expect(r.nominal).toBe(parseValue('65', 'mm'));
    expect(r.min).toBe(parseValue('64.9', 'mm'));
    expect(r.max).toBe(parseValue('65.1', 'mm'));
  });
});
