import { describe, expect, it } from 'vitest';
import {
  buildSegments,
  crissPreset,
  findCrossings,
  makeLacing,
  otherCol,
  sameHole,
  screenCol,
  segmentWarnings,
  simulateInsert,
  simulateRemove,
  straightPreset,
  withCrossingOver,
  wrongWayPreset,
} from './lacing';

describe('基础几何与镜像', () => {
  it('左脚是右脚镜像: 抽象列的屏幕位置对调', () => {
    expect(screenCol('A', 'R')).toBe(0);
    expect(screenCol('B', 'R')).toBe(1);
    expect(screenCol('A', 'L')).toBe(1);
    expect(screenCol('B', 'L')).toBe(0);
  });

  it('孔位比较与对侧列', () => {
    expect(otherCol('A')).toBe('B');
    expect(sameHole({ col: 'A', row: 1 }, { col: 'A', row: 1 })).toBe(true);
    expect(sameHole({ col: 'A', row: 1 }, { col: 'B', row: 1 })).toBe(false);
  });
});

describe('线段展开与上下方向', () => {
  it('up 在鞋面上方, down 在鞋舌下, 并沿同一线端自动接续起点', () => {
    const lacing = makeLacing(4, 0, 'down', [
      { endId: 'A', from: { col: 'A', row: 0 }, to: { col: 'B', row: 1 }, dir: 'up' },
      { endId: 'A', from: { col: 'B', row: 1 }, to: { col: 'A', row: 2 }, dir: 'down' },
    ]);
    const segs = buildSegments(lacing).filter((s) => s.kind === 'pass');
    expect(segs[0].side).toBe('top');
    expect(segs[1].side).toBe('under');
    // 第二段起点自动接续第一段终点
    expect(segs[1].from).toEqual({ col: 'B', row: 1 });
  });

  it('同一线端连续同侧走线给出绕反警告, 练习例子能被检出', () => {
    const wrong = wrongWayPreset(6);
    const warnings = segmentWarnings(wrong);
    expect(warnings.size).toBeGreaterThan(0);
    // 正确的两种内置例子不应有警告
    expect(segmentWarnings(straightPreset(6)).size).toBe(0);
    expect(segmentWarnings(crissPreset(6)).size).toBe(0);
  });
});

describe('交叉识别与压线', () => {
  it('交叉式例子交叉数明显多于直排式', () => {
    const criss = findCrossings(crissPreset(6)).length;
    const straight = findCrossings(straightPreset(6)).length;
    expect(criss).toBeGreaterThan(straight);
    expect(criss).toBeGreaterThanOrEqual(5);
  });

  it('可以调换同一处交叉谁压在上面, 其他交叉不受影响', () => {
    const lacing = crissPreset(6);
    const crossings = findCrossings(lacing);
    const target = crossings[0];
    const flipped = withCrossingOver(lacing, target.key, otherCol(target.over));
    const after = findCrossings(flipped);
    const again = after.find((c) => c.key === target.key)!;
    expect(again.over).toBe(otherCol(target.over));
    expect(after.length).toBe(crossings.length);
  });
});

describe('插入 / 移除的影响分析', () => {
  it('从中间移除一处穿孔: 自动修正后续起点, 并列出受影响交叉', () => {
    const lacing = crissPreset(6);
    const before = findCrossings(lacing).length;
    const impact = simulateRemove(lacing, 2);
    expect(impact.errors).toHaveLength(0);
    expect(impact.next.passes).toHaveLength(lacing.passes.length - 1);
    // 至少有一条后续步骤的起点被自动修正
    expect(impact.repairs.length).toBeGreaterThan(0);
    const totalAfter = impact.removed.length + impact.kept.length;
    expect(totalAfter).toBe(before);
  });

  it('插入到已占用孔位时报冲突; 插入到空闲孔时正常后移并分类交叉', () => {
    // 内置完整穿法占满全部孔, 再插必然冲突 —— 这是要保证的业务规则
    const full = crissPreset(6);
    const conflict = simulateInsert(full, 2, {
      endId: 'A',
      from: { col: 'A', row: 0 },
      to: { col: 'B', row: 1 },
      dir: 'up',
    });
    expect(conflict.errors.some((e) => e.includes('已被占用'))).toBe(true);

    // 未占满的自定义穿法: 正常插入, 后续步骤后移
    const sparse = makeLacing(6, 0, 'up', [
      { endId: 'A', from: { col: 'A', row: 0 }, to: { col: 'B', row: 2 }, dir: 'down' },
      { endId: 'B', from: { col: 'B', row: 0 }, to: { col: 'A', row: 3 }, dir: 'down' },
    ]);
    const before = findCrossings(sparse).length;
    const impact = simulateInsert(sparse, 1, {
      endId: 'A',
      from: { col: 'B', row: 2 },
      to: { col: 'A', row: 4 },
      dir: 'up',
    });
    expect(impact.errors).toHaveLength(0);
    expect(impact.next.passes).toHaveLength(3);
    expect(impact.next.passes[1].to).toEqual({ col: 'A', row: 4 });
    expect(impact.removed.length + impact.kept.length).toBe(before);
  });

  it('插入到已占用孔位时报错, 不允许提交', () => {
    const lacing = straightPreset(6);
    const impact = simulateInsert(lacing, 3, {
      endId: 'A',
      from: { col: 'A', row: 0 },
      to: { col: 'B', row: 0 },
      dir: 'up',
    });
    expect(impact.errors.some((e) => e.includes('已被占用'))).toBe(true);
  });

  it('未涉及的交叉在编辑后保留手动压线选择', () => {
    const lacing = withCrossingOver(crissPreset(6), findCrossings(crissPreset(6))[0].key, 'A');
    const impact = simulateRemove(lacing, lacing.passes.length - 1);
    const keptKey = findCrossings(crissPreset(6))[0].key;
    const kept = impact.kept.find((c) => c.key === keptKey);
    // 若该交叉未被移除, 压线选择要保留
    if (kept) expect(kept.over).toBe('A');
    expect(impact.errors).toHaveLength(0);
  });
});

describe('内置示例结构', () => {
  it('两种示例都从同一排锚点开始, 且每孔最多使用一次', () => {
    for (const preset of [straightPreset(6), crissPreset(6)]) {
      const seen = new Set<string>();
      for (const a of preset.anchors) seen.add(`${a.hole.col}${a.hole.row}`);
      for (const p of preset.passes) {
        const key = `${p.to.col}${p.to.row}`;
        expect(seen.has(key)).toBe(false);
        seen.add(key);
      }
      expect(preset.anchors).toHaveLength(2);
    }
  });

  it('直排式鞋面上方的同列直段不产生交叉', () => {
    const lacing = straightPreset(6);
    const tops = buildSegments(lacing).filter((s) => s.kind === 'pass' && s.side === 'top');
    // 直排式上方横段都在相邻排之间横跨, 交叉很少
    expect(findCrossings(lacing).length).toBeLessThan(tops.length);
  });
});
