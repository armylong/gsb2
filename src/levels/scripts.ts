import type { ColorId } from '../game/types';
import type { ScriptDefinition, ScriptOp } from '../game/script';

const cell = (row: number, col: number): string => `${row},${col}`;

/**
 * Level 1 · 双折
 *
 * Deliberately starts with the mistake the sample warns about: an unmasked
 * print touching the keep-clean cell (3,1), which the check reports as
 * extra ink. It is undone (ink refunded) before the real solution, which
 * flips plate A and uses exactly 9 ink.
 */
export const FOLD_SCRIPT: ScriptDefinition = {
  title: '第一关 · 可验证操作串',
  summary:
    '先演示“落到保留格被判失败”，撤回后按挡墨＋翻面＋刚好用尽墨的顺序完成样图。每一步都带预期值，可在界面逐步回放。',
  ops: [
    { kind: 'check', expect: { solved: false, badCells: ['1,1', '1,3', '2,2', '3,3', '0,4', '1,5', '2,4'] } },
    {
      kind: 'preview',
      plate: 'fold-a',
      ink: 'red',
      expect: {
        ink: 9,
        inkCost: 4,
        printedCells: [cell(1, 1), cell(1, 3), cell(2, 2), cell(3, 1)],
        reservedHits: [cell(3, 1)],
      },
    },
    {
      kind: 'stamp',
      plate: 'fold-a',
      ink: 'red',
      expect: { inkCost: 4, ink: 5, reservedHits: [cell(3, 1)] },
    },
    {
      kind: 'check',
      expect: {
        solved: false,
        extraInk: [cell(3, 1)],
        badCells: ['1,1', '1,3', '3,3', '0,4', '1,5', '2,4'],
        ink: 5,
      },
    },
    { kind: 'undo', expect: { ink: 9 } },
    {
      kind: 'check',
      expect: {
        solved: false,
        extraInk: [],
        badCells: ['1,1', '1,3', '2,2', '3,3', '0,4', '1,5', '2,4'],
        ink: 9,
      },
    },
    { kind: 'mask', cells: [cell(3, 1)] },
    {
      kind: 'preview',
      plate: 'fold-a',
      ink: 'red',
      expect: {
        inkCost: 3,
        printedCells: [cell(1, 1), cell(1, 3), cell(2, 2)],
        reservedHits: [],
      },
    },
    { kind: 'stamp', plate: 'fold-a', ink: 'red', expect: { inkCost: 3, ink: 6 } },
    { kind: 'mask', cells: [cell(2, 2)] },
    { kind: 'flip', plate: 'fold-a' },
    {
      kind: 'preview',
      plate: 'fold-a',
      ink: 'blue',
      expect: {
        inkCost: 3,
        printedCells: [cell(1, 1), cell(1, 3), cell(3, 3)],
      },
    },
    { kind: 'stamp', plate: 'fold-a', ink: 'blue', expect: { inkCost: 3, ink: 3 } },
    { kind: 'clearMasks' },
    {
      kind: 'preview',
      plate: 'fold-b',
      ink: 'blue',
      expect: {
        inkCost: 3,
        printedCells: [cell(0, 4), cell(1, 5), cell(2, 4)],
        outOfBounds: [cell(2, 6)],
      },
    },
    { kind: 'stamp', plate: 'fold-b', ink: 'blue', expect: { inkCost: 3, ink: 0 } },
    { kind: 'layers', cell: cell(2, 2), expect: { inks: ['red'] } },
    { kind: 'layers', cell: cell(1, 1), expect: { inks: ['red', 'blue'] } },
    { kind: 'check', expect: { solved: true, ink: 0 } },
  ],
};

/**
 * Level 2 · 三叠
 *
 * Covers the atomic ink rule: the first unmasked ring attempt would cost 5
 * but only 4 ink remain, so the entire stamp is rejected and the board is
 * byte-for-byte unchanged. The masked retry then lands the third layer and
 * leaves exactly 0 ink.
 */
export const STACK_SCRIPT: ScriptDefinition = {
  title: '第二关 · 可验证操作串',
  summary:
    '先盖小方片，再盖楔片；随后以 4 格墨尝试 5 格的环片——整次被拒、纸面不变。补上挡墨纸后环片只用 4 格，正好把 12 格墨用尽。',
  ops: [
    {
      kind: 'check',
      expect: {
        solved: false,
        badCells: ['1,1', '1,2', '2,3', '3,1', '2,2', '4,2', '4,4', '3,4', '4,3', '3,3'],
      },
    },
    {
      kind: 'stamp',
      plate: 'chip',
      ink: 'blue',
      expect: { inkCost: 3, ink: 9, printedCells: [cell(3, 3), cell(3, 4), cell(4, 3)] },
    },
    {
      kind: 'stamp',
      plate: 'wedge',
      ink: 'red',
      expect: {
        inkCost: 5,
        ink: 4,
        printedCells: [cell(1, 1), cell(1, 2), cell(2, 3), cell(3, 1), cell(3, 3)],
      },
    },
    {
      kind: 'stamp',
      plate: 'ring',
      ink: 'yellow',
      expect: { stampOutcome: 'insufficient-ink', inkCost: 5, ink: 4 },
    },
    { kind: 'layers', cell: cell(3, 3), expect: { inks: ['blue', 'red'] } },
    { kind: 'mask', cells: [cell(2, 4)] },
    {
      kind: 'preview',
      plate: 'ring',
      ink: 'yellow',
      expect: {
        inkCost: 4,
        printedCells: [cell(2, 2), cell(3, 3), cell(4, 2), cell(4, 4)],
        reservedHits: [],
      },
    },
    { kind: 'stamp', plate: 'ring', ink: 'yellow', expect: { inkCost: 4, ink: 0 } },
    {
      kind: 'layers',
      cell: cell(3, 3),
      expect: { inks: ['blue', 'red', 'yellow'] as ReadonlyArray<ColorId> },
    },
    { kind: 'check', expect: { solved: true, ink: 0, extraInk: [] } },
  ],
};

export const SCRIPTS: Readonly<Record<string, ScriptDefinition>> = {
  fold: FOLD_SCRIPT,
  stack: STACK_SCRIPT,
};

export const scriptForLevel = (levelId: string): ScriptDefinition => {
  const script = SCRIPTS[levelId];
  if (!script) throw new Error(`No script for level ${levelId}`);
  return script;
};

export type { ScriptOp };
