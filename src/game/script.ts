import type {
  CellColor,
  ColorId,
  InkLayer,
  Orientation,
  StampRecord,
} from './types';
import {
  applyStamp,
  clearMasks,
  compilePlan,
  flipPlate,
  rotatePlate,
  selectInk,
  selectPlate,
  toggleMask,
  undoLastStamp,
  validate,
  type GameState,
} from './engine';

export interface DemoSnapshot {
  board: CellColor[][];
  ink: number;
  masks: string[];
  orientations: Record<string, Orientation>;
  layers: Record<string, InkLayer[]>;
  stamps: StampRecord[];
  selectedPlateId: string;
  selectedInk: ColorId;
}

export type StepExpectation = {
  ink?: number;
  solved?: boolean;
  /** Require this stamp to be accepted or rejected for lack of ink. */
  stampOutcome?: 'ok' | 'insufficient-ink';
  /** Exact number of cells charged by the stamp/preview. */
  inkCost?: number;
  /** Exact cells that would print. */
  printedCells?: ReadonlyArray<string>;
  /** Cells the plan reports as outside the paper. */
  outOfBounds?: ReadonlyArray<string>;
  /** Exact cells the plan reports as touching a keep-clean cell. */
  reservedHits?: ReadonlyArray<string>;
  /** Cells reported as extra ink by the sample check. */
  extraInk?: ReadonlyArray<string>;
  /** Cells reported as missing/wrong by the sample check. */
  badCells?: ReadonlyArray<string>;
};

export type ScriptOp =
  | { readonly kind: 'selectPlate'; readonly plate: string; readonly expect?: StepExpectation }
  | { readonly kind: 'selectInk'; readonly ink: ColorId; readonly expect?: StepExpectation }
  | { readonly kind: 'mask'; readonly cells: ReadonlyArray<string>; readonly expect?: StepExpectation }
  | { readonly kind: 'unmask'; readonly cells: ReadonlyArray<string>; readonly expect?: StepExpectation }
  | { readonly kind: 'clearMasks'; readonly expect?: StepExpectation }
  | {
      readonly kind: 'rotate';
      readonly plate: string;
      readonly times?: number;
      readonly expect?: StepExpectation;
    }
  | { readonly kind: 'flip'; readonly plate: string; readonly expect?: StepExpectation }
  | {
      readonly kind: 'preview';
      readonly plate: string;
      readonly ink: ColorId;
      readonly expect?: StepExpectation;
    }
  | {
      readonly kind: 'stamp';
      readonly plate: string;
      readonly ink: ColorId;
      readonly expect?: StepExpectation;
    }
  | { readonly kind: 'undo'; readonly expect?: StepExpectation }
  | { readonly kind: 'check'; readonly expect?: StepExpectation }
  | {
      readonly kind: 'layers';
      readonly cell: string;
      readonly expect: { readonly inks: ReadonlyArray<ColorId> };
    };

export interface StepResult {
  index: number;
  kind: ScriptOp['kind'];
  label: string;
  ok: boolean;
  detail: string;
  inkAfter: number;
  snapshot: DemoSnapshot;
}

export interface ScriptRun {
  ok: boolean;
  steps: StepResult[];
  initial: DemoSnapshot;
  finalInk: number;
  solved: boolean;
}

export interface ScriptDefinition {
  title: string;
  summary: string;
  ops: ReadonlyArray<ScriptOp>;
}

const joinCells = (cells: ReadonlyArray<string>): string =>
  cells.length ? cells.join('|') : '∅';

const sortedKey = (cells: ReadonlyArray<string>): string =>
  cells.slice().sort().join('|');

const setsMatch = (actual: ReadonlyArray<string>, expected: ReadonlyArray<string>): boolean =>
  sortedKey(actual) === sortedKey(expected);

const demoSnapshot = (state: GameState): DemoSnapshot => ({
  board: state.board.map((row) => row.slice()),
  ink: state.ink,
  masks: state.masks.slice(),
  orientations: structuredClone(state.orientations),
  layers: structuredClone(state.layers),
  stamps: structuredClone(state.stamps),
  selectedPlateId: state.selectedPlateId,
  selectedInk: state.selectedInk,
});

interface StepDraft {
  ok: boolean;
  detail: string;
  problems: string[];
}

const expectInk = (draft: StepDraft, expected: number | undefined, actual: number): void => {
  if (expected !== undefined && expected !== actual) {
    draft.ok = false;
    draft.problems.push(`墨量应为 ${expected}，实际 ${actual}`);
  }
};

const expectCheck = (
  draft: StepDraft,
  expected: StepExpectation | undefined,
  state: GameState,
): void => {
  if (!expected) return;
  const result = validate(state);
  if (expected.solved !== undefined && expected.solved !== result.solved) {
    draft.ok = false;
    draft.problems.push(`校验结果应为${expected.solved ? '通过' : '失败'}`);
  }
  if (expected.extraInk) {
    const actual = result.extraInk.map((issue) => issue.key);
    if (!setsMatch(actual, expected.extraInk)) {
      draft.ok = false;
      draft.problems.push(`多墨格应为 ${joinCells(expected.extraInk)}，实际 ${joinCells(actual)}`);
    }
  }
  if (expected.badCells) {
    const actual = result.issues.filter((issue) => issue.type !== 'extra-ink').map((issue) => issue.key);
    if (!setsMatch(actual, expected.badCells)) {
      draft.ok = false;
      draft.problems.push(`缺色/错色格应为 ${joinCells(expected.badCells)}，实际 ${joinCells(actual)}`);
    }
  }
  if (result.solved) {
    draft.detail = `与样图一致（剩余墨 ${state.ink}）`;
    return;
  }
  if (result.issues.length > 0) {
    const shown = result.issues.slice(0, 3).map((issue) => {
      const tag = {
        'extra-ink': '多墨',
        missing: '缺色',
        wrong: '错色',
      }[issue.type];
      const expect = issue.type === 'extra-ink' ? '应保持空白' : `应为 ${issue.expected ?? '空白'}`;
      return `(${issue.key}) ${tag}（${expect}）`;
    });
    draft.detail = `不符 ${result.issues.length} 格：${shown.join('，')}${result.issues.length > 3 ? '…' : ''}`;
    const extra = result.extraInk.length
      ? `；其中保留格多墨 ${result.extraInk.map((issue) => `(${issue.key})`).join('')}`
      : '';
    draft.detail += extra;
  }
};

/**
 * Runs a declarative operation script against its own fresh game state.
 * The resulting trace is verifiable in tests and replayable in the app
 * without touching the player's board.
 */
export const runScript = (state: GameState, script: ReadonlyArray<ScriptOp>): ScriptRun => {
  const steps: StepResult[] = [];
  const failures: string[] = [];
  const initial = demoSnapshot(state);

  script.forEach((op, index) => {
    const draft: StepDraft = { ok: true, detail: '', problems: [] };
    let label: string = op.kind;

    switch (op.kind) {
      case 'selectPlate':
        selectPlate(state, op.plate);
        label = `选择模板 ${op.plate}`;
        draft.detail = `当前模板：${state.selectedPlateId}`;
        break;
      case 'selectInk':
        selectInk(state, op.ink);
        label = `选择墨色 ${op.ink}`;
        draft.detail = `当前墨色：${state.selectedInk}`;
        break;
      case 'mask': {
        const rejected: string[] = [];
        for (const cell of op.cells) {
          const [row, col] = cell.split(',').map(Number);
          if (!toggleMask(state, row, col)) rejected.push(cell);
        }
        label = `放挡墨纸 ${joinCells(op.cells)}`;
        draft.detail = `当前挡墨纸：${joinCells(state.masks)}`;
        if (rejected.length) {
          draft.ok = false;
          draft.problems.push(`挡墨配额不足，未能放下 ${joinCells(rejected)}`);
        }
        break;
      }
      case 'unmask': {
        for (const cell of op.cells) {
          const [row, col] = cell.split(',').map(Number);
          toggleMask(state, row, col);
        }
        label = `撤走挡墨纸 ${joinCells(op.cells)}`;
        draft.detail = `当前挡墨纸：${joinCells(state.masks)}`;
        break;
      }
      case 'clearMasks':
        clearMasks(state);
        label = '清空挡墨纸';
        draft.detail = '当前挡墨纸：∅';
        break;
      case 'rotate': {
        const times = op.times ?? 1;
        for (let turn = 0; turn < times; turn += 1) rotatePlate(state, op.plate);
        const orientation = state.orientations[op.plate];
        label = `转动 ${op.plate} ×${times}`;
        draft.detail = `朝向：${orientation.rotation * 90}°${orientation.flipped ? '（翻面）' : ''}`;
        break;
      }
      case 'flip': {
        flipPlate(state, op.plate);
        const orientation = state.orientations[op.plate];
        label = `翻面 ${op.plate}`;
        draft.detail = `朝向：${orientation.flipped ? '翻面' : '正面'} · ${orientation.rotation * 90}°`;
        break;
      }
      case 'preview': {
        const inkBefore = state.ink;
        const plan = compilePlan(state, op.plate, op.ink);
        label = `预览 ${op.plate} · ${op.ink}`;
        draft.detail = `预计耗墨 ${plan.inkCost} 格，不扣墨；落点 ${joinCells(plan.prints.map((print) => print.key))}`;
        if (plan.outOfBounds.length) {
          draft.detail += `；出界 ${joinCells(plan.outOfBounds.map((hole) => `${hole.row},${hole.col}`))}`;
        }
        if (plan.reservedHits.length) {
          draft.detail += `；碰到保留格 ${joinCells(plan.reservedHits)}`;
        }
        if (op.expect?.inkCost !== undefined && op.expect.inkCost !== plan.inkCost) {
          draft.ok = false;
          draft.problems.push(`预计耗墨应为 ${op.expect.inkCost}，实际 ${plan.inkCost}`);
        }
        if (op.expect?.printedCells && !setsMatch(plan.prints.map((p) => p.key), op.expect.printedCells)) {
          draft.ok = false;
          draft.problems.push(`落点不符：${joinCells(plan.prints.map((p) => p.key))}`);
        }
        if (op.expect?.outOfBounds) {
          const actual = plan.outOfBounds.map((hole) => `${hole.row},${hole.col}`);
          if (!setsMatch(actual, op.expect.outOfBounds)) {
            draft.ok = false;
            draft.problems.push(`出界格不符：${joinCells(actual)}`);
          }
        }
        if (op.expect?.reservedHits && !setsMatch(plan.reservedHits, op.expect.reservedHits)) {
          draft.ok = false;
          draft.problems.push(`保留格命中不符：${joinCells(plan.reservedHits)}`);
        }
        if (state.ink !== inkBefore) {
          draft.ok = false;
          draft.problems.push('预览不应改变墨量');
        }
        expectInk(draft, op.expect?.ink, state.ink);
        break;
      }
      case 'stamp': {
        const outcome = applyStamp(state, op.plate, op.ink);
        label = `盖印 ${op.plate} · ${op.ink}`;
        if (outcome.ok) {
          draft.detail = `耗墨 ${outcome.plan.inkCost}（${outcome.inkBefore} → ${outcome.inkAfter}），落点 ${joinCells(outcome.plan.prints.map((p) => p.key))}`;
        } else {
          draft.detail = outcome.message;
        }
        if (op.expect?.stampOutcome) {
          const actual = outcome.ok ? 'ok' : 'insufficient-ink';
          if (actual !== op.expect.stampOutcome) {
            draft.ok = false;
            draft.problems.push(`盖印结果应为 ${op.expect.stampOutcome}`);
          }
        }
        if (op.expect?.inkCost !== undefined && op.expect.inkCost !== outcome.plan.inkCost) {
          draft.ok = false;
          draft.problems.push(`耗墨应为 ${op.expect.inkCost}，实际 ${outcome.plan.inkCost}`);
        }
        if (op.expect?.printedCells && !setsMatch(outcome.plan.prints.map((p) => p.key), op.expect.printedCells)) {
          draft.ok = false;
          draft.problems.push(`落点不符：${joinCells(outcome.plan.prints.map((p) => p.key))}`);
        }
        if (op.expect?.outOfBounds) {
          const actual = outcome.plan.outOfBounds.map((hole) => `${hole.row},${hole.col}`);
          if (!setsMatch(actual, op.expect.outOfBounds)) {
            draft.ok = false;
            draft.problems.push(`出界格不符：${joinCells(actual)}`);
          }
        }
        if (op.expect?.reservedHits && !setsMatch(outcome.plan.reservedHits, op.expect.reservedHits)) {
          draft.ok = false;
          draft.problems.push(`保留格命中不符：${joinCells(outcome.plan.reservedHits)}`);
        }
        expectInk(draft, op.expect?.ink, state.ink);
        break;
      }
      case 'undo': {
        const undone = undoLastStamp(state);
        label = '撤回上一整次盖印';
        if (undone) {
          draft.detail = `返还 ${undone.cost} 格墨，剩余 ${state.ink}`;
        } else {
          draft.detail = '没有可撤回的盖印';
        }
        expectInk(draft, op.expect?.ink, state.ink);
        break;
      }
      case 'check': {
        label = '检查样图';
        expectCheck(draft, { solved: op.expect?.solved, extraInk: op.expect?.extraInk, badCells: op.expect?.badCells }, state);
        expectInk(draft, op.expect?.ink, state.ink);
        break;
      }
      case 'layers': {
        const layers = state.layers[op.cell] ?? [];
        label = `查看叠色 ${op.cell}`;
        draft.detail = layers.length
          ? layers.map((layer) => `#${layer.stamp} ${layer.plateName} ${layer.ink} ${layer.from ?? '空白'}→${layer.to}`).join('；')
          : '该格没有墨层';
        const actual = layers.map((layer) => layer.ink);
        const orderedMatch =
          actual.length === op.expect.inks.length &&
          actual.every((ink, i) => ink === op.expect.inks[i]);
        if (!orderedMatch) {
          draft.ok = false;
          draft.problems.push(`该格墨层应为 ${op.expect.inks.join('→')}，实际 ${actual.join('→') || '∅'}`);
        }
        break;
      }
    }

    // Expectations valid for every kind of step.
    if (op.kind !== 'check') {
      const expected: StepExpectation | undefined =
        op.kind === 'layers' ? undefined : op.expect;
      if (expected?.solved !== undefined) {
        const result = validate(state);
        if (expected.solved !== result.solved) {
          draft.ok = false;
          draft.problems.push(`校验结果应为${expected.solved ? '通过' : '失败'}`);
        }
      }
      if (op.kind !== 'stamp' && op.kind !== 'preview' && op.kind !== 'undo') {
        expectInk(draft, expected?.ink, state.ink);
      }
    }

    if (draft.problems.length) draft.detail = `${draft.detail}｜${draft.problems.join('；')}`;
    const result: StepResult = {
      index,
      kind: op.kind,
      label,
      ok: draft.ok,
      detail: draft.detail,
      inkAfter: state.ink,
      snapshot: demoSnapshot(state),
    };
    if (!draft.ok) failures.push(`第 ${index + 1} 步（${label}）：${draft.detail}`);
    steps.push(result);
  });

  const final = validate(state);
  return {
    ok: failures.length === 0,
    steps,
    initial,
    finalInk: state.ink,
    solved: final.solved,
  };
};
