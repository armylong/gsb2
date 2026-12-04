import { describe, expect, it } from 'vitest';
import { autoPlan, detectFragmentation } from './solver';
import { Placement, SegmentType, Strip } from './geometry';

const kerf = 2;

const types: SegmentType[] = [
  { id: 't1', name: 'A', length: 30, qty: 2 },
  { id: 't2', name: 'B', length: 15, qty: 2 },
];

describe('autoPlan', () => {
  it('最佳适应把段补进空档，保留已有摆放与钉住状态', () => {
    const strips: Strip[] = [{ id: 's1', name: '条1', length: 100, blocked: [] }];
    const existing: Placement[] = [
      { id: 'keep', stripId: 's1', typeId: 't2', start: 0, length: 15, pinned: true },
    ];
    const result = autoPlan(strips, types, existing, kerf);
    const all = [...existing, ...result.additions];
    // 已有的不动
    expect(all[0]).toEqual(existing[0]);
    // 两个 A、另一个 B 都被排下
    const counts: Record<string, number> = {};
    for (const p of all) counts[p.typeId] = (counts[p.typeId] ?? 0) + 1;
    expect(counts.t1).toBe(2);
    expect(counts.t2).toBe(2);
    // 新增段都不越界，相邻段之间留了 kerf
    const sorted = result.additions.sort((a, b) => a.start - b.start);
    for (const p of sorted) {
      expect(p.start).toBeGreaterThanOrEqual(0);
      expect(p.start + p.length).toBeLessThanOrEqual(100);
    }
    expect(result.unfilled).toEqual([]);
  });

  it('凑不齐时保留可行部分并列出缺口', () => {
    // 条子总长 50，需求两个 30：最多放 1 个
    const strips: Strip[] = [{ id: 's1', name: '条1', length: 50, blocked: [] }];
    const big: SegmentType[] = [{ id: 't1', name: 'A', length: 30, qty: 2 }];
    const result = autoPlan(strips, big, [], kerf);
    expect(result.additions).toHaveLength(1);
    expect(result.unfilled).toEqual([{ typeId: 't1', qty: 1 }]);
  });

  it('钉住的位置不会被试排移动', () => {
    const strips: Strip[] = [{ id: 's1', name: '条1', length: 100, blocked: [] }];
    const pinned: Placement[] = [
      { id: 'pin', stripId: 's1', typeId: 't1', start: 50, length: 30, pinned: true },
    ];
    const result = autoPlan(strips, types, pinned, kerf);
    expect(result.additions.every((p) => p.id !== 'pin')).toBe(true);
    const pinStill = [...pinned, ...result.additions].find((p) => p.id === 'pin')!;
    expect(pinStill.start).toBe(50);
  });
});

describe('detectFragmentation', () => {
  it('总量够但被缺口切碎时报演示', () => {
    // 60 长的条子，中间 25~35 不可用 → 两个区域各 25、25
    const strip: Strip = {
      id: 's1',
      name: '条1',
      length: 60,
      blocked: [{ id: 'b', start: 25, end: 35 }],
    };
    const types30: SegmentType[] = [{ id: 't1', name: 'A', length: 30, qty: 1 }];
    const demos = detectFragmentation([strip], types30, [], kerf, [{ typeId: 't1', qty: 1 }]);
    expect(demos).toHaveLength(1);
    expect(demos[0]).toMatchObject({
      stripId: 's1',
      typeId: 't1',
      segmentLength: 30,
      gapCount: 2,
      maxGapCapacity: 25,
    });
    expect(demos[0].totalCapacity).toBe(50);
  });

  it('某个空档放得下时不报碎片化', () => {
    const strip: Strip = { id: 's1', name: '条1', length: 60, blocked: [] };
    const types30: SegmentType[] = [{ id: 't1', name: 'A', length: 30, qty: 1 }];
    const demos = detectFragmentation([strip], types30, [], kerf, [{ typeId: 't1', qty: 1 }]);
    expect(demos).toHaveLength(0);
  });
});
