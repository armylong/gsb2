import { describe, expect, it } from 'vitest';
import {
  buildCutList,
  computeGaps,
  fitsInGap,
  gapCapacity,
  Placement,
  sanitizePlacements,
  snapInGap,
  Strip,
  usableRegions,
} from './geometry';

const strip: Strip = {
  id: 's1',
  name: '条1',
  length: 100,
  blocked: [{ id: 'b1', start: 40, end: 50 }],
};

describe('usableRegions', () => {
  it('用不可用区间把条子切成两个可用区域', () => {
    expect(usableRegions(strip)).toEqual([
      { start: 0, end: 40 },
      { start: 50, end: 100 },
    ]);
  });
});

describe('空档与容量', () => {
  it('空区域空档：两侧是条子端点时容量等于宽度', () => {
    const plain: Strip = { id: 'p', name: 'p', length: 60, blocked: [] };
    const gaps = computeGaps(plain, []);
    expect(gaps).toHaveLength(1);
    expect(gapCapacity(gaps[0], 2)).toBe(60);
    expect(fitsInGap(gaps[0], 60, 2)).toBe(true); // 等长恰好填满，免切
  });

  it('不可用区边缘的切口不占可用容量', () => {
    const gaps = computeGaps(strip, []);
    expect(gaps).toHaveLength(2);
    // 左区域 [0,40)：左端 strip-end，右端 blocked
    expect(gapCapacity(gaps[0], 3)).toBe(40);
    expect(fitsInGap(gaps[0], 40, 3)).toBe(true);
    // 右区域 [50,100)：左端 blocked，右端 strip-end
    expect(gapCapacity(gaps[1], 3)).toBe(50);
  });

  it('段间共享切口占一个 kerf', () => {
    const placements: Placement[] = [
      { id: 'a', stripId: 's1', typeId: 't', start: 0, length: 10, pinned: false },
      { id: 'b', stripId: 's1', typeId: 't', start: 23, length: 10, pinned: false },
    ];
    const gaps = computeGaps(strip, placements);
    // 区域 [0,40) 内：10~23 是段间空档，宽 13
    const between = gaps.find((g) => g.start === 10 && g.end === 23)!;
    expect(between.left).toBe('segment');
    expect(between.right).toBe('segment');
    // 宽 13、kerf 3：贴任一侧只需在内侧切一刀，容量 13-3=10
    expect(gapCapacity(between, 3)).toBe(10);
    expect(fitsInGap(between, 10, 3)).toBe(true);
    expect(fitsInGap(between, 11, 3)).toBe(false);
  });
});

describe('snapInGap', () => {
  it('贴条子左端摆放：条子端点免切，只给右侧切口', () => {
    const plain: Strip = { id: 'p', name: 'p', length: 60, blocked: [] };
    const [gap] = computeGaps(plain, []);
    const snap = snapInGap(gap, 20, 2, 'left');
    expect(snap.start).toBe(0);
    expect(snap.end).toBe(20);
    expect(snap.cuts).toEqual([{ pos: 20, label: 'right', kind: 'shared' }]);
  });

  it('贴不可用区边缘恰好填满：段占满整个可用区，分离刀由切割清单在缺口内标注', () => {
    const gaps = computeGaps(strip, []);
    const snap = snapInGap(gaps[0], 40, 3, 'left'); // 区域 [0,40)
    expect(snap.start).toBe(0);
    expect(snap.end).toBe(40);
    expect(snap.cuts).toEqual([]); // 净段位置上不扣刀口
  });

  it('未填满、右侧是不可用区时：分离刀位置在缺口内', () => {
    const gaps = computeGaps(strip, []);
    const snap = snapInGap(gaps[0], 30, 3, 'left'); // 区域 [0,40)
    expect(snap.start).toBe(0);
    expect(snap.end).toBe(30);
    expect(snap.cuts).toEqual([{ pos: 40, label: 'right', kind: 'blocked' }]);
  });

  it('段间空档贴左：左侧先留 kerf，右侧共享切口', () => {
    const placements: Placement[] = [
      { id: 'a', stripId: 's1', typeId: 't', start: 0, length: 10, pinned: false },
      { id: 'b', stripId: 's1', typeId: 't', start: 23, length: 10, pinned: false },
    ];
    const [gap] = computeGaps(strip, placements).filter((g) => g.start === 10);
    const snap = snapInGap(gap, 7, 3, 'left');
    expect(snap.start).toBe(13); // 10 + kerf
    expect(snap.end).toBe(20);
    expect(snap.cuts).toEqual([{ pos: 20, label: 'right', kind: 'shared' }]);
  });

  it('段间空档取最大容量贴左：净段结束于右邻段起点（恰好共刀）', () => {
    const placements: Placement[] = [
      { id: 'a', stripId: 's1', typeId: 't', start: 0, length: 10, pinned: false },
      { id: 'b', stripId: 's1', typeId: 't', start: 23, length: 10, pinned: false },
    ];
    const [gap] = computeGaps(strip, placements).filter((g) => g.start === 10);
    // 宽 13，kerf 3，容量 10
    expect(fitsInGap(gap, 10, 3)).toBe(true);
    const snap = snapInGap(gap, 10, 3, 'left');
    expect(snap.end - snap.start).toBe(10);
    expect(snap.start).toBe(13);
    expect(snap.end).toBe(23); // 顶到右邻段，右侧免再切
    expect(snap.cuts).toEqual([]);
  });
});

describe('buildCutList', () => {
  it('相邻段只产生一个共享切口；段后留空隙时在段尾加一刀', () => {
    const plain: Strip = { id: 'p', name: 'p', length: 60, blocked: [] };
    const placements: Placement[] = [
      { id: 'a', stripId: 'p', typeId: 't', start: 0, length: 20, pinned: false },
      { id: 'b', stripId: 'p', typeId: 't', start: 22, length: 20, pinned: false },
    ];
    const cuts = buildCutList(plain, placements, 2);
    expect(cuts).toHaveLength(2);
    expect(cuts[0].kind).toBe('shared');
    expect(cuts[0].pos).toBe(20);
    expect(cuts[0].kerfTo).toBe(22);
    expect(cuts[0].leftPieceId).toBe('a');
    expect(cuts[0].rightPieceId).toBe('b');
    // 末段结束于 42，条子长 60 → 段尾一刀
    expect(cuts[1]).toMatchObject({ pos: 42, kerfTo: 44, kind: 'shared', leftPieceId: 'b' });
  });

  it('段从条子现成端点起头、末段顶到另一端点：两端都免切', () => {
    const plain: Strip = { id: 'p', name: 'p', length: 42, blocked: [] };
    const placements: Placement[] = [
      { id: 'a', stripId: 'p', typeId: 't', start: 0, length: 20, pinned: false },
      { id: 'b', stripId: 'p', typeId: 't', start: 22, length: 20, pinned: false },
    ];
    const cuts = buildCutList(plain, placements, 2);
    expect(cuts).toHaveLength(1);
    expect(cuts[0]).toMatchObject({ pos: 20, kerfTo: 22, kind: 'shared' });
  });

  it('不可用区两侧的段各有一把分离刀，条子端点不产生切口', () => {
    const placements: Placement[] = [
      { id: 'a', stripId: 's1', typeId: 't', start: 0, length: 40, pinned: false },
      { id: 'b', stripId: 's1', typeId: 't', start: 50, length: 50, pinned: false },
    ];
    const cuts = buildCutList(strip, placements, 3);
    expect(cuts).toHaveLength(2);
    // 缺口 [40,50)：左区域的分离刀贴缺口左缘（37→40），右区域的贴缺口右缘（50→53）
    expect(cuts[0]).toMatchObject({ pos: 37, kerfTo: 40, kind: 'blocked' });
    expect(cuts[1]).toMatchObject({ pos: 50, kerfTo: 53, kind: 'blocked' });
  });

  it('kerf 为 0 时切口退化为一条线', () => {
    const plain: Strip = { id: 'p', name: 'p', length: 60, blocked: [] };
    const placements: Placement[] = [
      { id: 'a', stripId: 'p', typeId: 't', start: 0, length: 20, pinned: false },
      { id: 'b', stripId: 'p', typeId: 't', start: 20, length: 20, pinned: false },
    ];
    const cuts = buildCutList(plain, placements, 0);
    expect(cuts).toHaveLength(2);
    expect(cuts[0].pos).toBe(20);
    expect(cuts[0].kerfTo).toBe(20);
    expect(cuts[1].pos).toBe(40);
    expect(cuts[1].kerfTo).toBe(40);
  });
});

describe('sanitizePlacements', () => {
  it('剔除压到不可用区或越界的摆放', () => {
    const placements: Placement[] = [
      { id: 'ok', stripId: 's1', typeId: 't', start: 0, length: 10, pinned: false },
      { id: 'bad', stripId: 's1', typeId: 't', start: 35, length: 10, pinned: false },
      { id: 'over', stripId: 's1', typeId: 't', start: 95, length: 10, pinned: false },
    ];
    expect(sanitizePlacements([strip], placements).map((p) => p.id)).toEqual(['ok']);
  });
});
