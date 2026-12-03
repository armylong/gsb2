import { createContext, useContext, useMemo, useReducer } from 'react';
import type { ReactNode } from 'react';
import type { ShelfSample, Split } from '../model/types';
import { samples as builtinSamples } from '../model/samples';
import {
  clonePlacement,
  moveBookToCanonical,
  swapBooks,
} from '../model/checker';
import { canonicalLayers } from '../model/locate';
import { compareCallNumber } from '../model/callNumber';
import type { DraftEvaluation } from '../model/boundary';

export type TabId = 'rules' | 'pending' | 'boundary' | 'check';

interface UndoEntry {
  id: number;
  label: string;
  placement: Record<string, string[]>;
  splits: Split[];
}

export interface AppState {
  /** 当前样例的工作副本（摆放与分界可被修改，初始值来自内置样例） */
  sample: ShelfSample;
  selectedBookId: string | null;
  tab: TabId;
  draftSplitId: string | null;
  draftRaw: string;
  activePendingId: string | null;
  freeInput: string;
  undoStack: UndoEntry[];
  notice: string | null;
}

type Action =
  | { type: 'SELECT_BOOK'; id: string | null }
  | { type: 'SET_TAB'; tab: TabId }
  | { type: 'SWITCH_SAMPLE'; sampleId: string }
  | { type: 'OPEN_DRAFT'; splitId: string; raw: string }
  | { type: 'EDIT_DRAFT'; raw: string }
  | { type: 'CLOSE_DRAFT' }
  | { type: 'APPLY_DRAFT'; evaluation: DraftEvaluation; label: string }
  | { type: 'SELECT_PENDING'; id: string | null }
  | { type: 'SET_FREE_INPUT'; value: string }
  | { type: 'FIX_CROSS'; bookId: string }
  | { type: 'FIX_INLAYER'; layerId: string; aId: string; bId: string }
  | { type: 'FIX_ALL' }
  | { type: 'UNDO' }
  | { type: 'RESET_SAMPLE' };

let undoSeq = 0;

function freshSample(sampleId: string): ShelfSample {
  const s = builtinSamples.find((x) => x.id === sampleId);
  if (!s) throw new Error(`未知样例: ${sampleId}`);
  return structuredClone(s);
}

function snapshotSplits(splits: Split[]): Split[] {
  return splits.map((s) => ({ ...s, at: { ...s.at, subs: [...s.at.subs] } }));
}

function init(sampleId: string): AppState {
  return {
    sample: freshSample(sampleId),
    selectedBookId: null,
    tab: 'rules',
    draftSplitId: null,
    draftRaw: '',
    activePendingId: null,
    freeInput: '',
    undoStack: [],
    notice: null,
  };
}

function pushUndo(state: AppState, label: string): UndoEntry[] {
  const entry: UndoEntry = {
    id: ++undoSeq,
    label,
    placement: clonePlacement(state.sample.placement),
    splits: snapshotSplits(state.sample.splits),
  };
  return [...state.undoStack, entry];
}

/** 应用分界草稿：只搬“跟着换层”的书，其余书的相对顺序保持不变 */
function applyDraftPlacement(
  sample: ShelfSample,
  evaluation: DraftEvaluation,
): Record<string, string[]> {
  const moving = new Set([
    ...evaluation.moveDown.map((b) => b.id),
    ...evaluation.moveUp.map((b) => b.id),
  ]);
  const next = clonePlacement(sample.placement);
  for (const layerId of Object.keys(next)) {
    next[layerId] = next[layerId].filter((id) => !moving.has(id));
  }
  const movers = [...evaluation.moveDown, ...evaluation.moveUp].sort((a, b) =>
    compareCallNumber(a.call, b.call),
  );
  const previewSample: ShelfSample = { ...sample, splits: evaluation.previewSplits };
  for (const book of movers) {
    const moved = moveBookToCanonical(next, previewSample, book.id);
    for (const k of Object.keys(next)) next[k] = moved[k];
  }
  return next;
}

/** 全部修正：每一层还原成基准顺序，作为一批可整体撤回 */
function fullyCanonicalPlacement(sample: ShelfSample): Record<string, string[]> {
  const canonical = canonicalLayers(sample);
  const out: Record<string, string[]> = {};
  sample.layers.forEach((layer, i) => {
    out[layer.id] = canonical[i].map((b) => b.id);
  });
  return out;
}

function reducer(state: AppState, action: Action): AppState {
  const { sample } = state;

  switch (action.type) {
    case 'SELECT_BOOK':
      return { ...state, selectedBookId: action.id, notice: null };

    case 'SET_TAB':
      return { ...state, tab: action.tab };

    case 'SWITCH_SAMPLE': {
      if (action.sampleId === state.sample.id) return state;
      const fresh = freshSample(action.sampleId);
      // 选中身份只按稳定 id 延续，绝不按编号重新匹配，避免落到同号的另一本书上
      const survives =
        state.selectedBookId !== null &&
        fresh.books.some((b) => b.id === state.selectedBookId);
      return {
        ...init(action.sampleId),
        selectedBookId: survives ? state.selectedBookId : null,
        notice: survives
          ? '已切换样例：选中按稳定 ID 跟随的是同一本书，不是同号的另一本。'
          : '已切换样例：旧选中在新样例中不存在，已清空。',
      };
    }

    case 'OPEN_DRAFT':
      return {
        ...state,
        tab: 'boundary',
        draftSplitId: action.splitId,
        draftRaw: action.raw,
      };

    case 'EDIT_DRAFT':
      return { ...state, draftRaw: action.raw };

    case 'CLOSE_DRAFT':
      return { ...state, draftSplitId: null, draftRaw: '' };

    case 'APPLY_DRAFT': {
      if (action.evaluation.conflicts.length > 0 || !action.evaluation.draftAt) return state;
      const undoStack = pushUndo(state, action.label);
      return {
        ...state,
        sample: {
          ...sample,
          splits: snapshotSplits(action.evaluation.previewSplits),
          placement: applyDraftPlacement(sample, action.evaluation),
        },
        undoStack,
        draftSplitId: null,
        draftRaw: '',
        notice: `已应用分界修改（${action.label}），已摆好的其他书不受影响，可整批撤回。`,
      };
    }

    case 'SELECT_PENDING':
      return { ...state, activePendingId: action.id, tab: 'pending' };

    case 'SET_FREE_INPUT':
      return { ...state, freeInput: action.value, activePendingId: null };

    case 'FIX_CROSS': {
      const title = sample.books.find((b) => b.id === action.bookId)?.title ?? '';
      return {
        ...state,
        sample: {
          ...sample,
          placement: moveBookToCanonical(sample.placement, sample, action.bookId),
        },
        undoStack: pushUndo(state, `归位《${title}》`),
        selectedBookId: action.bookId,
        notice: '已把这本书归位，记住的还是它，可撤回。',
      };
    }

    case 'FIX_INLAYER': {
      const title = sample.books.find((b) => b.id === action.aId)?.title ?? '';
      return {
        ...state,
        sample: {
          ...sample,
          placement: swapBooks(sample.placement, action.layerId, action.aId, action.bId),
        },
        undoStack: pushUndo(state, `交换《${title}》这对倒置`),
        selectedBookId: action.aId,
        notice: '已交换这对倒置书，记住的还是刚选中的那本，可撤回。',
      };
    }

    case 'FIX_ALL':
      return {
        ...state,
        sample: { ...sample, placement: fullyCanonicalPlacement(sample) },
        undoStack: pushUndo(state, '全部修正（跨层 + 层内）'),
        notice: '所有错位已作为一批修正，可整批撤回后重新走查。',
      };

    case 'UNDO': {
      const last = state.undoStack[state.undoStack.length - 1];
      if (!last) return state;
      return {
        ...state,
        sample: {
          ...sample,
          placement: clonePlacement(last.placement),
          splits: snapshotSplits(last.splits),
        },
        undoStack: state.undoStack.slice(0, -1),
        notice: `已撤回一批：${last.label}，请重新走查。`,
      };
    }

    case 'RESET_SAMPLE':
      return {
        ...init(state.sample.id),
        notice: '样例已还原到初始状态（撤回记录一并清空）。',
      };

    default:
      return state;
  }
}

interface AppContextValue {
  state: AppState;
  dispatch: React.Dispatch<Action>;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, builtinSamples[0].id, init);
  const value = useMemo(() => ({ state, dispatch }), [state]);
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp 必须在 AppProvider 内使用');
  return ctx;
}
