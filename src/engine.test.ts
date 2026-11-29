import { describe, expect, it } from 'vitest';
import { dataset } from './data/dataset';
import type { BatchFilter } from './types';
import { buildCommonPairs, cloneFilter, computeParticipation, computeStats, createEmptyFilters } from './lib/engine';
import { compareBatches } from './lib/compare';
import { decodeShare, encodeShare } from './lib/share';
import { cellCenterInBox, fitView, normalizeBox, toDataX, toScreenX } from './lib/geometry';

const [b1, b2, b3] = dataset.batches;
const empty = (): Record<string, BatchFilter> => createEmptyFilters(dataset.batches);

describe('内置数据完整性', () => {
  it('三个批次分别覆盖重复采样、边界变更与全未测', () => {
    expect(b1.readings.length).toBe(24);
    expect(b2.removed['Q-A01']).toBeDefined();
    expect(b2.cells.find((c) => c.cellId === 'Q-A03')?.movedFrom).toEqual({ x: 2, y: 0 });
    expect(b2.cells.find((c) => c.cellId === 'Q-B01')?.isNew).toBe(true);
    expect(b3.readings.every((r) => r.status === 'unmeasured')).toBe(true);
  });

  it('明确为 0 的读数状态是 ok 而不是未测', () => {
    const a03 = b1.readings.find((r) => r.cellId === 'Q-A03')!;
    expect(a03.status).toBe('ok');
    expect(a03.value).toBe(0);
  });
});

describe('参与计算与读数状态', () => {
  it('未测/不能用被排除,0 值照常参与', () => {
    const p = computeParticipation(b1, empty()[b1.id], dataset.cellAreaM2);
    expect(p.effective.length).toBe(20);
    expect(p.effective.find((c) => c.cellId === 'Q-A03')?.value).toBe(0);
    expect(p.excluded.map((e) => e.cellId).sort()).toEqual(['Q-A05', 'Q-A09', 'Q-A17', 'Q-A19']);
    expect(p.effectiveAreaM2).toBe(20);
  });

  it('不能用的格带着原理由展示', () => {
    const p = computeParticipation(b1, empty()[b1.id], dataset.cellAreaM2);
    const a05 = p.excluded.find((e) => e.cellId === 'Q-A05')!;
    expect(a05.reason).toBe('unusable');
    expect(a05.originalReason).toContain('踩踏');
  });

  it('手动勾掉的格进入排除清单', () => {
    const f = cloneFilter(empty()[b1.id]);
    f.excludedCellIds = ['Q-A02', 'Q-A04'];
    const p = computeParticipation(b1, f, dataset.cellAreaM2);
    expect(p.effective.find((c) => c.cellId === 'Q-A02')).toBeUndefined();
    expect(p.excluded.find((e) => e.cellId === 'Q-A02')?.reason).toBe('manual-excluded');
  });

  it('框选 include 只收框内格,exclude 剔除框内格', () => {
    const f = cloneFilter(empty()[b1.id]);
    f.boxMode = 'include';
    f.box = { x: 1, y: 0, w: 2, h: 2 };
    const p = computeParticipation(b1, f, dataset.cellAreaM2);
    const ids = p.effective.map((c) => c.cellId);
    // 中心落在 x∈[1,3], y∈[0,2] 的格: col 1,2 × row 0,1 → A02,A03,A08,A09(A09 未测仍排除)
    expect(ids.sort()).toEqual(['Q-A02', 'Q-A03', 'Q-A08']);
    expect(p.excluded.some((e) => e.reason === 'outside-include-box')).toBe(true);

    const f2 = cloneFilter(empty()[b1.id]);
    f2.boxMode = 'exclude';
    f2.box = { x: 1, y: 0, w: 2, h: 2 };
    const p2 = computeParticipation(b1, f2, dataset.cellAreaM2);
    expect(p2.effective.find((c) => c.cellId === 'Q-A02')).toBeUndefined();
    expect(p2.excluded.find((e) => e.cellId === 'Q-A02')?.reason).toBe('inside-exclude-box');
  });

  it('补测后原始状态与理由保留,来源标记为 remeasure', () => {
    const f = cloneFilter(empty()[b1.id]);
    f.remeasures = [{ cellId: 'Q-A09', value: 6, note: '5 月 3 日补测' }];
    const p = computeParticipation(b1, f, dataset.cellAreaM2);
    const a09 = p.effective.find((c) => c.cellId === 'Q-A09')!;
    expect(a09.value).toBe(6);
    expect(a09.source).toBe('remeasure');
    expect(a09.originalStatus).toBe('unmeasured');
    expect(a09.originalReason).toContain('时间不够');
  });
});

describe('共同范围按稳定编号配对', () => {
  it('位移格按 cellId 配对,不按邻近位置;新增格不混入', () => {
    const pa = computeParticipation(b1, empty()[b1.id], dataset.cellAreaM2);
    const pb = computeParticipation(b2, empty()[b2.id], dataset.cellAreaM2);
    const pairs = buildCommonPairs(pa.effective, pb.effective);
    const ids = pairs.map((p) => p.cellId);
    // A03 在批次二东移了 1 米,仍与批次一的 A03 配对
    const a03 = pairs.find((p) => p.cellId === 'Q-A03')!;
    expect(a03.valueA).toBe(0);
    expect(a03.valueB).toBe(2);
    // 新增的 B 系列格在批次一中不存在,不进入共同范围
    expect(ids.some((id) => id.startsWith('Q-B'))).toBe(false);
    // 批次二被移除的西列格(A01 等)不参与
    expect(ids).not.toContain('Q-A01');
  });

  it('全未测批次没有共同范围,统计为 null;补测后恢复', () => {
    const filters = empty();
    const cmp = compareBatches(dataset, b2, b3, filters);
    expect(cmp.common.pairs).toHaveLength(0);
    expect(cmp.common.statsA).toBeNull();
    expect(cmp.common.statsB).toBeNull();
    expect(cmp.full.statsB.effectiveCount).toBe(0);
    expect(cmp.full.statsB.density).toBeNull();

    filters[b3.id].remeasures = [
      { cellId: 'Q-A08', value: 5, note: '补测' },
      { cellId: 'Q-A09', value: 6, note: '补测' },
    ];
    const cmp2 = compareBatches(dataset, b2, b3, filters);
    expect(cmp2.common.pairs.map((p) => p.cellId).sort()).toEqual(['Q-A08', 'Q-A09']);
    expect(cmp2.common.statsB?.effectiveCount).toBe(2);
  });
});

describe('统计与差值', () => {
  it('全范围密度按实际参与面积折算', () => {
    const p = computeParticipation(b1, empty()[b1.id], dataset.cellAreaM2);
    const s = computeStats(b1.id, b1, p);
    const expectedSum = b1.readings.filter((r) => r.status === 'ok').reduce((sum, r) => sum + (r.value ?? 0), 0);
    expect(s.sumValue).toBe(expectedSum);
    expect(s.density).toBeCloseTo(expectedSum / 20, 10);
    expect(s.zeros).toBe(2);
  });

  it('共同范围差值按绝对值降序,首位可回溯到小格', () => {
    const cmp = compareBatches(dataset, b1, b2, empty());
    const diffs = cmp.common.pairs.map((p) => Math.abs(p.diff));
    expect(diffs.every((d, i) => i === 0 || diffs[i - 1] >= d)).toBe(true);
    expect(cmp.common.pairs[0].cellId).toMatch(/^Q-/);
  });
});

describe('分享条件可重现', () => {
  it('编码往返后条件完全一致', () => {
    const filters = empty();
    filters[b1.id].boxMode = 'include';
    filters[b1.id].box = { x: 1, y: 0, w: 2, h: 2 };
    filters[b1.id].excludedCellIds = ['Q-A06'];
    filters[b2.id].remeasures = [{ cellId: 'Q-B01', value: 4, note: '补测' }];
    const state = {
      datasetId: dataset.id,
      datasetVersion: dataset.version,
      batchA: b1.id,
      batchB: b2.id,
      filters,
    };
    const back = decodeShare(encodeShare(state));
    expect(back).toEqual(state);
    // token 是 URL 安全的
    expect(encodeShare(state)).not.toMatch(/[+\/=]/);
  });

  it('同一数据同一条件两次对照结果一致', () => {
    const f1 = empty();
    f1[b1.id].excludedCellIds = ['Q-A06'];
    const f2 = empty();
    f2[b1.id].excludedCellIds = ['Q-A06'];
    expect(compareBatches(dataset, b1, b2, f1)).toEqual(compareBatches(dataset, b1, b2, f2));
  });
});

describe('几何与缩放', () => {
  it('normalizeBox 规整任意拖拽方向', () => {
    expect(normalizeBox(3, 3, 1, 1)).toEqual({ x: 1, y: 1, w: 2, h: 2 });
  });

  it('缩放只改屏幕映射,数据坐标往返不变', () => {
    const view = { x: 0, y: 0, w: 8, h: 4 };
    const m1 = fitView(view, 800, 400);
    const m2 = fitView(view, 1200, 600);
    expect(toDataX(toScreenX(2.5, m1.scale, m1.tx), m1.scale, m1.tx)).toBeCloseTo(2.5, 10);
    expect(toDataX(toScreenX(2.5, m2.scale, m2.tx), m2.scale, m2.tx)).toBeCloseTo(2.5, 10);
    expect(m2.scale).not.toBe(m1.scale);
  });

  it('中心判定:边界格按中心归属,不会被框切成两半', () => {
    const cell = { cellId: 'x', col: 0, row: 0, x: 1, y: 0, w: 1, h: 1, isNew: false, movedFrom: null };
    // 格中心 x=1.5:框右边越过中心才算框住,仅相交不够
    expect(cellCenterInBox(cell, { x: 0, y: 0, w: 1.6, h: 1 })).toBe(true);
    expect(cellCenterInBox(cell, { x: 0, y: 0, w: 1.5, h: 1 })).toBe(true);
    expect(cellCenterInBox(cell, { x: 0, y: 0, w: 1.4, h: 1 })).toBe(false);
  });
});
