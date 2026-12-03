import { describe, expect, it } from 'vitest';
import { parseDelimitedText, simplifyBlock } from '../clipboard';
import { demoBlockPayload, destFixture, DEMO_HALF_COVER_START, DEMO_TARGET_MERGE, DEMO_TEXT_SAMPLE, demoTextPayload } from '../fixtures';
import { assertTiled, cellAt, gridSignature, rectFromSelection, settleRectToMerges, extractBlock } from '../gridOps';
import { buildPastePlan, commitPastePlan, splitRemainder } from '../paste';

describe('selection normalization', () => {
  it('keeps drag direction out of the rect', () => {
    const g = destFixture();
    expect(rectFromSelection(g, { r: 4, c: 3 }, { r: 1, c: 1 })).toEqual({ r: 1, c: 1, rows: 4, cols: 3 });
  });

  it('pulls a half-merged selection out to the whole merged block', () => {
    const g = destFixture();
    const half = { r: 2, c: 2, rows: 1, cols: 1 };
    expect(cellAt(g, 2, 2).rows).toBe(2);
    expect(settleRectToMerges(g, half)).toEqual({ r: 2, c: 1, rows: 2, cols: 2 });
  });

  it('extracts a block that tiles its own rect', () => {
    const g = destFixture();
    const { block } = extractBlock(g, { r: 2, c: 1, rows: 2, cols: 2 });
    expect(block.rows).toBe(2);
    expect(block.cells[0]).toMatchObject({ r: 0, c: 0, rows: 2, cols: 2, text: '合计', value: 0 });
  });
});

describe('splitRemainder', () => {
  it('returns non-overlapping leftovers in a fixed order', () => {
    const cell = { id: 'x', r: 2, c: 1, rows: 2, cols: 2, text: '待填', value: null as number | null };
    const parts = splitRemainder(cell, { r: 2, c: 2, rows: 2, cols: 1 });
    expect(parts).toEqual([{ r: 2, c: 1, rows: 2, cols: 1 }]);
  });

  it('handles a middle cut with four pieces', () => {
    const cell = { id: 'y', r: 0, c: 0, rows: 3, cols: 3, text: 'T', value: 0 as number | null };
    const parts = splitRemainder(cell, { r: 1, c: 1, rows: 1, cols: 1 });
    expect(parts).toHaveLength(4);
    const area = parts.reduce((s, p) => s + p.rows * p.cols, 0);
    expect(area).toBe(9 - 1);
  });
});

describe('buildPastePlan on the built-in half-cover case', () => {
  const grid = destFixture();

  it('move mode snaps away from the 2×2 merge and keeps preview equal to commit', () => {
    const plan = buildPastePlan(grid, demoBlockPayload(), { start: DEMO_HALF_COVER_START, mode: 'move', simplify: false });
    expect(plan.ok).toBe(true);
    expect(plan.anchor).not.toEqual(DEMO_HALF_COVER_START);
    expect(plan.resultingGrid).not.toBeNull();
    const signature = gridSignature(plan.resultingGrid!);
    commitPastePlan(plan);
    expect(gridSignature(plan.resultingGrid!)).toBe(signature);
    assertTiled(plan.resultingGrid!, 'plan');
  });

  it('split mode cuts the merge but keeps text and 0 value on a fragment', () => {
    const plan = buildPastePlan(grid, demoBlockPayload(), { start: DEMO_HALF_COVER_START, mode: 'split', simplify: false });
    expect(plan.ok).toBe(true);
    expect(plan.conflicts).toHaveLength(1);
    const target = plan.conflicts[0].cell;
    expect(target.r === DEMO_TARGET_MERGE.r && target.c === DEMO_TARGET_MERGE.c).toBe(true);
    // 2×2 合并块只被盖住右半，左半应拆成碎片，并保留文字与数值 0。
    expect(plan.fragments).toHaveLength(1);
    const fragment = plan.fragments[0];
    expect(fragment).toMatchObject({ r: 2, c: 1, rows: 2, cols: 1, text: '合计', value: 0 });
    const g = plan.resultingGrid!;
    expect(cellAt(g, 2, 1)).toMatchObject({ text: '合计', value: 0 });
    expect(cellAt(g, 3, 1)).toMatchObject({ text: '合计', value: 0 });
    assertTiled(g, 'split plan');
  });

  it('growth is reported for a paste past the tail', () => {
    const plan = buildPastePlan(grid, demoBlockPayload(), { start: { r: 7, c: 0 }, mode: 'move', simplify: false });
    expect(plan.ok).toBe(true);
    expect(plan.growth).toEqual({ rows: Math.max(0, plan.anchor.r + plan.block.rows - grid.rows), cols: 0 });
  });
});

describe('text clipboard', () => {
  it('parses tab-separated lines', () => {
    const block = parseDelimitedText(DEMO_TEXT_SAMPLE);
    expect(block.rows).toBe(2);
    expect(block.cols).toBe(4);
    expect(block.cells.filter((c) => c.value === 0)).toHaveLength(1);
  });

  it('keeps zeros when pasting text at the dest tail', () => {
    const plan = buildPastePlan(destFixture(), demoTextPayload(), { start: { r: 7, c: 0 }, mode: 'move', simplify: false });
    expect(plan.ok).toBe(true);
    expect(plan.growth.rows).toBe(1);
    const g = plan.resultingGrid!;
    // 起点在表尾之后，只会扩行、不会碰到已有内容。
    expect(cellAt(g, 7, 0).text).toBe('语文组');
    expect(cellAt(g, 7, 3).text).toBe('2');
    expect(cellAt(g, 8, 3).text).toBe('0');
    expect(cellAt(g, 8, 3).value).toBe(0);
    assertTiled(g, 'text plan');
  });
});

describe('simplify', () => {
  it('flattens merged cells but keeps every text', () => {
    const block = demoBlockPayload().block;
    const { block: flat, flattened } = simplifyBlock(block);
    // 示例块里只有“古诗文阅读”和“函数专题”两个 1×2 合并块。
    expect(flattened).toBe(2);
    expect(flat.cells.every((c) => c.rows === 1 && c.cols === 1)).toBe(true);
    expect(flat.cells.map((c) => c.text)).toEqual(['语文组', '古诗文阅读', '数学组', '函数专题']);
  });
});
