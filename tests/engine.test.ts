import { describe, expect, it } from 'vitest';
import {
  applyStamp,
  buildPlan,
  canUndo,
  compilePlan,
  flipPlate,
  newGameState,
  toggleMask,
  undoLastStamp,
  validate,
} from '../src/game/engine';
import { keyOf, orientLocal } from '../src/game/board';
import { LEVELS, getLevel } from '../src/levels/levels';
import { FOLD_SCRIPT, STACK_SCRIPT } from '../src/levels/scripts';
import { runScript } from '../src/game/script';

const fold = getLevel('fold');
const stack = getLevel('stack');

describe('plate orientation', () => {
  it('mirrors then rotates holes', () => {
    const size = 3;
    const hole = [0, 1] as const;
    expect(orientLocal(size, hole, { rotation: 0, flipped: false })).toEqual([0, 1]);
    expect(orientLocal(size, hole, { rotation: 1, flipped: false })).toEqual([1, 2]);
    expect(orientLocal(size, hole, { rotation: 2, flipped: false })).toEqual([2, 1]);
    expect(orientLocal(size, hole, { rotation: 3, flipped: false })).toEqual([1, 0]);
    // A distinct hole makes the mirror visible.
    expect(orientLocal(size, [0, 0], { rotation: 0, flipped: true })).toEqual([0, 2]);
    // Four quarter turns return to the mirrored starting point.
    expect(orientLocal(size, [0, 2], { rotation: 0, flipped: true })).toEqual([0, 0]);
    let o: { rotation: 0 | 1 | 2 | 3; flipped: boolean } = { rotation: 0, flipped: true };
    for (let i = 0; i < 4; i += 1) o = { rotation: ((o.rotation + 1) % 4) as 0 | 1 | 2 | 3, flipped: true };
    expect(orientLocal(size, [0, 2], o)).toEqual([0, 0]);
  });

  it('changes which cells a plate prints', () => {
    const state = newGameState(fold);
    const before = buildPlan(state, 'fold-a', 'red', { rotation: 0, flipped: false });
    const after = buildPlan(state, 'fold-a', 'red', { rotation: 0, flipped: true });
    expect(before.prints.map((p) => p.key).sort()).toEqual(['1,1', '1,3', '2,2', '3,1'].sort());
    expect(after.prints.map((p) => p.key).sort()).toEqual(['1,1', '1,3', '2,2', '3,3'].sort());
  });
});

describe('atomic ink spending', () => {
  it('rejects the whole stamp when ink is short and leaves the board untouched', () => {
    const state = newGameState(stack);
    state.ink = 4;
    const boardBefore = state.board.map((row) => row.slice());
    const layersBefore = structuredClone(state.layers);
    const undoBefore = state.undoStack.length;

    const outcome = applyStamp(state, 'ring', 'yellow');

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.plan.inkCost).toBe(5);
    expect(state.ink).toBe(4);
    expect(state.board).toEqual(boardBefore);
    expect(state.layers).toEqual(layersBefore);
    expect(state.undoStack.length).toBe(undoBefore);
    expect(state.stamps).toEqual([]);
  });

  it('allows the stamp when cost exactly equals the remaining ink', () => {
    const state = newGameState(fold);
    state.ink = 3;
    toggleMask(state, 2, 2);
    state.orientations['fold-a'] = { rotation: 0, flipped: true };
    const outcome = applyStamp(state, 'fold-a', 'blue');
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.plan.inkCost).toBe(3);
      expect(outcome.inkAfter).toBe(0);
    }
    expect(state.ink).toBe(0);
  });

  it('charges every printed cell, including repeated cells', () => {
    const state = newGameState(stack);
    const first = applyStamp(state, 'wedge', 'red');
    const second = applyStamp(state, 'wedge', 'blue');
    expect(first.ok && second.ok).toBe(true);
    if (first.ok && second.ok) {
      expect(first.plan.inkCost).toBe(5);
      expect(second.plan.inkCost).toBe(5);
      expect(second.inkBefore - second.inkAfter).toBe(5);
    }
    expect(state.ink).toBe(stack.inkStart - 10);
  });

  it('does not deduct ink for a preview', () => {
    const state = newGameState(fold);
    const ink = state.ink;
    const plan = compilePlan(state, 'fold-a', 'red');
    expect(plan.inkCost).toBe(4);
    expect(state.ink).toBe(ink);
  });
});

describe('masks', () => {
  it('keeps the earlier colour when the mask is lifted', () => {
    const state = newGameState(fold);
    toggleMask(state, 3, 1);
    applyStamp(state, 'fold-a', 'red');
    toggleMask(state, 3, 1);
    toggleMask(state, 2, 2);
    flipPlate(state, 'fold-a');
    applyStamp(state, 'fold-a', 'blue');
    toggleMask(state, 2, 2);
    applyStamp(state, 'fold-b', 'blue');

    expect(state.board[2][2]).toBe('red');
    expect(state.layers[keyOf(2, 2)].map((layer) => layer.ink)).toEqual(['red']);
    const result = validate(state);
    expect(result.solved).toBe(true);
  });

  it('reports the keep-clean cell as extra ink when unmasked', () => {
    const state = newGameState(fold);
    // Unflipped plate A prints on (3,1) as well, which the sample wants clean.
    const plan = compilePlan(state, 'fold-a', 'red');
    expect(plan.reservedHits).toEqual([keyOf(3, 1)]);
    applyStamp(state, 'fold-a', 'red');
    const result = validate(state);
    expect(result.extraInk.map((issue) => issue.key)).toEqual([keyOf(3, 1)]);
  });

  it('respects the mask quota', () => {
    const state = newGameState(fold);
    expect(toggleMask(state, 0, 0)).toBe(true);
    expect(toggleMask(state, 0, 1)).toBe(true);
    expect(toggleMask(state, 0, 2)).toBe(false);
    expect(state.masks).toHaveLength(2);
  });
});

describe('undo', () => {
  it('refunds the whole stamp and restores layers', () => {
    const state = newGameState(fold);
    const record = applyStamp(state, 'fold-a', 'red');
    expect(record.ok).toBe(true);
    expect(state.ink).toBe(5);
    const undone = undoLastStamp(state);
    expect(undone?.cost).toBe(4);
    expect(state.ink).toBe(9);
    expect(state.board.flat().every((cell) => cell === null)).toBe(true);
    expect(Object.keys(state.layers)).toHaveLength(0);
    expect(canUndo(state)).toBe(false);
  });

  it('restores the stamp sequence after multiple stamps', () => {
    const state = newGameState(fold);
    applyStamp(state, 'fold-a', 'red');
    applyStamp(state, 'fold-b', 'blue');
    const before = state.stamps.map((stamp) => stamp.id);
    undoLastStamp(state);
    expect(state.stamps.map((stamp) => stamp.id)).toEqual(before.slice(0, 1));
    applyStamp(state, 'fold-b', 'blue');
    expect(state.stamps.map((stamp) => stamp.id)).toEqual(before.slice(0, 1).concat(2));
  });
});

describe('level definitions', () => {
  it('has two solvable levels with the expected ink budget', () => {
    expect(LEVELS).toHaveLength(2);
    expect(fold.inkStart).toBe(9);
    expect(stack.inkStart).toBe(12);
  });

  it('keeps required cells inside the sheet', () => {
    for (const level of LEVELS) {
      for (const key of Object.keys(level.target.goal)) {
        const [row, col] = key.split(',').map(Number);
        expect(row).toBeGreaterThanOrEqual(0);
        expect(row).toBeLessThan(level.height);
        expect(col).toBeGreaterThanOrEqual(0);
        expect(col).toBeLessThan(level.width);
      }
      for (const key of level.target.keepClean) {
        const [row, col] = key.split(',').map(Number);
        expect(row).toBeGreaterThanOrEqual(0);
        expect(row).toBeLessThan(level.height);
        expect(col).toBeGreaterThanOrEqual(0);
        expect(col).toBeLessThan(level.width);
      }
    }
  });
});

describe('verification scripts', () => {
  it('solves level 1 and covers flip, exact ink, and keep-clean failure', () => {
    const run = runScript(newGameState(fold), FOLD_SCRIPT.ops);
    expect(run.ok).toBe(true);
    expect(run.solved).toBe(true);
    expect(run.finalInk).toBe(0);
    expect(run.steps.some((step) => step.kind === 'flip')).toBe(true);
    expect(run.steps.some((step) => step.kind === 'undo')).toBe(true);
    const failing = run.steps.find((step) => step.detail.includes('多墨') || step.detail.includes('extra'));
    expect(failing).toBeDefined();
  });

  it('solves level 2 and rejects an unaffordable stamp atomically', () => {
    const run = runScript(newGameState(stack), STACK_SCRIPT.ops);
    expect(run.ok).toBe(true);
    expect(run.solved).toBe(true);
    expect(run.finalInk).toBe(0);
    const rejected = run.steps.find((step) => step.label.includes('盖印 ring'));
    expect(rejected?.detail).toContain('墨量不足');
  });

  it('reports a broken expectation as a failed step', () => {
    const ops = [
      { kind: 'stamp' as const, plate: 'fold-a', ink: 'red' as const, expect: { ink: 8 } },
    ];
    const run = runScript(newGameState(fold), ops);
    expect(run.ok).toBe(false);
    expect(run.steps[0].detail).toContain('墨量应为 8');
  });
});
