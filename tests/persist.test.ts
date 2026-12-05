import { beforeEach, describe, expect, it } from 'vitest';
import { blankState, commitMove } from '../src/core/engine';
import { createSeed } from '../src/core/seed';
import { loadState, saveState } from '../src/core/persist';
import { buildScenario } from '../src/core/scenarios';

describe('persistence', () => {
  beforeEach(() => localStorage.clear());

  it('round-trips boards, history and per-board views', () => {
    const { boards, groups } = createSeed();
    const state = blankState(boards, groups);
    const east = state.boards.find((b) => b.id === 'east')!;
    commitMove(state, 'east', [{ id: east.items[0].id, before: { x: east.items[0].x, y: east.items[0].y }, after: { x: 1234, y: 777 } }]);
    state.boards[0].view = { scale: 0.08, panX: 40, panY: -20, viewportW: 800, viewportH: 500 };
    state.boards[1].view = { scale: 0.25, panX: -5, panY: 10, viewportW: 900, viewportH: 400 };
    saveState(state, 'clean');
    const loaded = loadState()!;
    expect(loaded.scenarioId).toBe('clean');
    expect(loaded.state.ops).toHaveLength(1);
    expect(loaded.state.boards[0].view.scale).toBe(0.08);
    expect(loaded.state.boards[1].view.scale).toBe(0.25);
    expect(loaded.state.boards[0].items.find((i) => i.x === 1234)).toBeTruthy();
  });

  it('keeps the cross-board example across a save/load cycle', () => {
    const state = buildScenario('cross-board');
    saveState(state, 'cross-board');
    const loaded = loadState()!;
    expect(loaded.scenarioId).toBe('cross-board');
    expect(loaded.state.ops.filter((o) => o.kind === 'move-group')).toHaveLength(1);
    expect(loaded.state.archive).toHaveLength(0);
    const west = loaded.state.boards.find((b) => b.id === 'west')!;
    expect(west.items.some((i) => i.groupId === 'g-east-title')).toBe(true);
  });
});
