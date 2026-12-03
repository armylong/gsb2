import { describe, expect, it } from 'vitest';
import { destFixture } from '../fixtures';
import { assertTiled, cellAt, gridSignature } from '../gridOps';
import { buildPastePlan } from '../paste';
import { initialSession, reducer, selectionRect, type SessionState } from '../session';
import type { Coord, TableId } from '../types';

function run(state: SessionState, ...actions: Parameters<typeof reducer>[1][]): SessionState {
  return actions.reduce(reducer, state);
}

function select(state: SessionState, table: TableId, anchor: Coord, focus: Coord = anchor): SessionState {
  return reducer(state, { type: 'SELECT', table, anchor, focus });
}

function previewFor(state: SessionState) {
  if (!state.preview || !state.clipboard) throw new Error('missing preview');
  return buildPastePlan(state.tables[state.preview.table].grid, state.clipboard, state.preview.request);
}

describe('merge / split undo', () => {
  it('merges text and keeps numeric 0', () => {
    let state = initialSession();
    state = select(state, 'dest', { r: 2, c: 3 }, { r: 2, c: 4 });
    state = reducer(state, { type: 'MERGE', table: 'dest' });
    const merged = cellAt(state.tables.dest.grid, 2, 3);
    expect(merged.cols).toBe(2);
    expect(merged.text).toContain('张老师');
    // 右侧格是文字空、值为 2 的格子
    expect(merged.value).toBe(2);
    assertTiled(state.tables.dest.grid, 'merge');
  });

  it('keeps the 0 value when merging a text-empty but zero-valued cell', () => {
    let state = initialSession();
    state = select(state, 'dest', { r: 2, c: 4 }, { r: 3, c: 4 });
    state = reducer(state, { type: 'MERGE', table: 'dest' });
    const merged = cellAt(state.tables.dest.grid, 2, 4);
    expect(merged.value).toBe(2);
    expect(merged.rows).toBe(2);
  });

  it('split keeps text and 0 on the top-left cell', () => {
    let state = initialSession();
    state = select(state, 'dest', { r: 2, c: 1 }, { r: 3, c: 2 });
    state = reducer(state, { type: 'SPLIT', table: 'dest' });
    const g = state.tables.dest.grid;
    expect(cellAt(g, 2, 1)).toMatchObject({ text: '合计', value: 0 });
    expect(cellAt(g, 2, 2)).toMatchObject({ text: '', value: null });
    expect(cellAt(g, 3, 1)).toMatchObject({ text: '', value: null });
    assertTiled(g, 'split');
  });

  it('undo and redo restore the exact grid', () => {
    let state = initialSession();
    const before = gridSignature(state.tables.dest.grid);
    state = select(state, 'dest', { r: 2, c: 1 }, { r: 3, c: 2 });
    state = reducer(state, { type: 'SPLIT', table: 'dest' });
    const after = gridSignature(state.tables.dest.grid);
    expect(after).not.toBe(before);
    state = reducer(state, { type: 'UNDO', table: 'dest' });
    expect(gridSignature(state.tables.dest.grid)).toBe(before);
    expect(state.tables.dest.selection.anchor).toEqual({ r: 2, c: 1 });
    state = reducer(state, { type: 'REDO', table: 'dest' });
    expect(gridSignature(state.tables.dest.grid)).toBe(after);
  });

  it('undo restores the previous selection too', () => {
    let state = initialSession();
    state = select(state, 'dest', { r: 4, c: 0 }, { r: 4, c: 1 });
    const rect = selectionRect(state, 'dest');
    state = reducer(state, { type: 'MERGE', table: 'dest' });
    state = reducer(state, { type: 'UNDO', table: 'dest' });
    expect(selectionRect(state, 'dest')).toEqual(rect);
  });
});

describe('paste preview lifecycle', () => {
  it('cancel keeps the grid and selection exactly as they were', () => {
    let state = initialSession();
    state = reducer(state, { type: 'LOAD_DEMO', demo: 'half-split' });
    const gridBefore = gridSignature(state.tables.dest.grid);
    const selectionBefore = state.tables.dest.selection;
    const plan = previewFor(state);
    expect(plan.ok).toBe(true);
    state = reducer(state, { type: 'CANCEL_PREVIEW' });
    expect(state.preview).toBeNull();
    expect(gridSignature(state.tables.dest.grid)).toBe(gridBefore);
    expect(state.tables.dest.selection).toEqual(selectionBefore);
  });

  it('commit lands exactly what the preview showed', () => {
    let state = initialSession();
    state = reducer(state, { type: 'LOAD_DEMO', demo: 'half-split' });
    const plan = previewFor(state);
    const previewSignature = gridSignature(plan.resultingGrid!);
    state = reducer(state, { type: 'COMMIT_PREVIEW' });
    expect(gridSignature(state.tables.dest.grid)).toBe(previewSignature);
    expect(state.tables.dest.past.at(-1)?.label).toContain('粘贴');
  });

  it('undo after commit returns to the pre-paste grid', () => {
    let state = initialSession();
    const before = gridSignature(state.tables.dest.grid);
    state = reducer(state, { type: 'LOAD_DEMO', demo: 'half-move' });
    state = reducer(state, { type: 'COMMIT_PREVIEW' });
    state = reducer(state, { type: 'UNDO', table: 'dest' });
    expect(gridSignature(state.tables.dest.grid)).toBe(before);
  });

  it('switching mode recomputes the preview without touching the grid', () => {
    let state = initialSession();
    state = reducer(state, { type: 'LOAD_DEMO', demo: 'half-move' });
    const before = gridSignature(state.tables.dest.grid);
    const movePlan = previewFor(state);
    state = reducer(state, { type: 'UPDATE_PREVIEW', patch: { mode: 'split', candidateIndex: 0 } });
    const splitPlan = previewFor(state);
    expect(splitPlan.splitCount).toBeGreaterThan(0);
    expect(gridSignature(state.tables.dest.grid)).toBe(before);
    expect(movePlan.anchor).not.toEqual(splitPlan.anchor);
  });

  it('switching a candidate start changes the preview anchor', () => {
    let state = initialSession();
    state = reducer(state, { type: 'LOAD_DEMO', demo: 'half-move' });
    const first = previewFor(state);
    expect(first.candidates.length).toBeGreaterThan(0);
    state = reducer(state, { type: 'UPDATE_PREVIEW', patch: { candidateIndex: 1 } });
    const second = previewFor(state);
    expect(second.anchor).toEqual(first.candidates[1].anchor);
  });
});

describe('tail growth', () => {
  it('reports rows and cols to add without touching the grid', () => {
    let state = initialSession();
    state = reducer(state, { type: 'LOAD_DEMO', demo: 'text-growth' });
    const plan = previewFor(state);
    expect(plan.growth.rows).toBeGreaterThan(0);
    expect(plan.growth.rows).toBe(2);
    expect(plan.region.rows).toBe(2);
    expect(state.tables.dest.grid.rows).toBe(8);
  });

  it('cancel after a growth preview keeps the original table size and selection', () => {
    let state = initialSession();
    state = reducer(state, { type: 'LOAD_DEMO', demo: 'text-growth' });
    const gridBefore = gridSignature(state.tables.dest.grid);
    const selectionBefore = state.tables.dest.selection;
    const rowsBefore = state.tables.dest.grid.rows;
    state = reducer(state, { type: 'CANCEL_PREVIEW' });
    expect(state.tables.dest.grid.rows).toBe(rowsBefore);
    expect(gridSignature(state.tables.dest.grid)).toBe(gridBefore);
    expect(state.tables.dest.selection).toEqual(selectionBefore);
  });
});

describe('text paste', () => {
  it('parses several plain lines and creates a preview', () => {
    let state = initialSession();
    state = reducer(state, {
      type: 'PASTE_TEXT',
      table: 'dest',
      text: 'A组\tB组\tC组\n1\t2\t0',
      start: { r: 8, c: 0 },
    });
    const plan = previewFor(state);
    expect(plan.ok).toBe(true);
    expect(plan.block.rows).toBe(2);
    expect(plan.block.cols).toBe(3);
    expect(plan.growth).toEqual({ rows: 2, cols: 0 });
    state = reducer(state, { type: 'COMMIT_PREVIEW' });
    expect(cellAt(state.tables.dest.grid, 9, 0).text).toBe('1');
    expect(cellAt(state.tables.dest.grid, 9, 2).text).toBe('0');
    expect(cellAt(state.tables.dest.grid, 9, 2).value).toBe(0);
  });
});

describe('built-in half-cover fixture', () => {
  it('move mode preview differs from the half-cover request point', () => {
    let state = initialSession();
    state = reducer(state, { type: 'LOAD_DEMO', demo: 'half-move' });
    const plan = previewFor(state);
    expect(plan.conflicts.length).toBe(1);
    expect(plan.moved.dr !== 0 || plan.moved.dc !== 0).toBe(true);
    expect(plan.candidates.length).toBeGreaterThan(0);
  });

  it('half-cover case uses the 2×2 merge from the dest fixture', () => {
    const grid = destFixture();
    const cell = cellAt(grid, 2, 1);
    expect(cell.rows).toBe(2);
    expect(cell.cols).toBe(2);
    expect(cell.value).toBe(0);
  });
});

describe('error paths', () => {
  it('refuses a preview without clipboard content', () => {
    const state = reducer(initialSession(), { type: 'OPEN_PREVIEW', table: 'dest' });
    expect(state.preview).toBeNull();
    expect(state.notice?.tone).toBe('warn');
  });

  it('refuses an empty text paste', () => {
    const state = reducer(initialSession(), { type: 'PASTE_TEXT', table: 'dest', text: '   \n\n' });
    expect(state.preview).toBeNull();
    expect(state.notice?.tone).toBe('warn');
  });
});
