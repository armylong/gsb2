import { useMemo, useReducer } from 'react';
import {
  type Column,
  type EditImpact,
  type Lacing,
  type PendingEdit,
  simulateFlipDirection,
  simulateInsert,
  simulateRemove,
  withCrossingOver,
} from './lacing';

export type { PendingEdit } from './lacing';

export interface AppState {
  lacing: Lacing;
  /** 可视步数(0..passes.length), 与已编步骤解耦: 回退暂看不删后续 */
  cursor: number;
  /** 当前选中的步骤序号; -1 = 起点, null = 未选 */
  selectedStep: number | null;
  lifted: Column | null;
  pending: PendingEdit | null;
  /** 用户确认可以舍弃的交叉 key */
  acknowledged: string[];
  sourceName: string;
}

type Action =
  | { type: 'load'; lacing: Lacing; sourceName: string }
  | { type: 'setCursor'; cursor: number }
  | { type: 'selectStep'; index: number }
  | { type: 'toggleLift'; endId: Column }
  | { type: 'startEdit'; edit: PendingEdit }
  | { type: 'acknowledge'; key: string }
  | { type: 'cancelEdit' }
  | { type: 'commit'; impact: EditImpact }
  | { type: 'setCrossingOver'; key: string; over: Column };

const clamp = (n: number, max: number) => Math.max(0, Math.min(n, max));

function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'load':
      return {
        lacing: action.lacing,
        cursor: action.lacing.passes.length,
        selectedStep: null,
        lifted: null,
        pending: null,
        acknowledged: [],
        sourceName: action.sourceName,
      };
    case 'setCursor':
      return { ...state, cursor: clamp(action.cursor, state.lacing.passes.length) };
    case 'selectStep':
      return {
        ...state,
        selectedStep: action.index,
        cursor:
          action.index < 0
            ? 0
            : clamp(Math.max(state.cursor, action.index + 1), state.lacing.passes.length),
      };
    case 'toggleLift':
      return { ...state, lifted: state.lifted === action.endId ? null : action.endId };
    case 'startEdit':
      return { ...state, pending: action.edit, acknowledged: [] };
    case 'acknowledge': {
      const set = new Set(state.acknowledged);
      if (set.has(action.key)) set.delete(action.key);
      else set.add(action.key);
      return { ...state, acknowledged: [...set] };
    }
    case 'cancelEdit':
      return { ...state, pending: null, acknowledged: [] };
    case 'commit': {
      const next = action.impact.next;
      let cursor = state.cursor;
      if (state.pending?.kind === 'insert') {
        cursor = clamp(state.pending.index + 1, next.passes.length);
      } else if (state.pending?.kind === 'remove' && state.cursor > state.pending.index) {
        cursor = clamp(state.cursor - 1, next.passes.length);
      }
      const selected =
        state.selectedStep === null
          ? null
          : clamp(state.selectedStep, Math.max(0, next.passes.length - 1));
      return {
        ...state,
        lacing: next,
        cursor,
        selectedStep: selected,
        pending: null,
        acknowledged: [],
      };
    }
    case 'setCrossingOver':
      return { ...state, lacing: withCrossingOver(state.lacing, action.key, action.over) };
    default:
      return state;
  }
}

export function computeImpact(lacing: Lacing, edit: PendingEdit): EditImpact {
  switch (edit.kind) {
    case 'insert':
      return simulateInsert(lacing, edit.index, edit.draft);
    case 'remove':
      return simulateRemove(lacing, edit.index);
    case 'flip':
      return simulateFlipDirection(lacing, edit.index);
  }
}

export function useLacingApp(initial: Lacing, sourceName: string) {
  const [state, dispatch] = useReducer(reducer, {
    lacing: initial,
    cursor: initial.passes.length,
    selectedStep: null,
    lifted: null,
    pending: null,
    acknowledged: [],
    sourceName,
  });

  const impact = useMemo(
    () => (state.pending ? computeImpact(state.lacing, state.pending) : null),
    [state.lacing, state.pending],
  );

  const canCommit = useMemo(() => {
    if (!impact) return false;
    if (impact.errors.length > 0) return false;
    return impact.removed.every((c) => state.acknowledged.includes(c.key));
  }, [impact, state.acknowledged]);

  return { state, dispatch, impact, canCommit };
}
