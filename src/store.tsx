import { createContext, useContext, useEffect, useMemo, useReducer } from 'react';
import type { ReactNode } from 'react';
import type { AppState, Doc } from './types';
import { INITIAL_DOC_IDS, SAMPLE_DOCS } from './samples';

const STORAGE_KEY = 'doc-link-checker-v1';
const UNDO_LIMIT = 100;

export type Action =
  | { type: 'select'; docId: string; paraId: string }
  | { type: 'setActiveDoc'; docId: string }
  | { type: 'toggleDocOpen'; docId: string }
  | { type: 'addDocs'; docs: Doc[]; activate?: string }
  | { type: 'removeDoc'; docId: string }
  | { type: 'batch'; next: Doc[]; label: string } // 一次批改 = 一组撤销
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'reset' };

function initialState(): AppState {
  const docs = SAMPLE_DOCS.filter((d) => INITIAL_DOC_IDS.includes(d.id));
  const first = docs[0];
  const firstPara = first?.chapters[0]?.paras[0];
  return {
    docs,
    ui: {
      openDocIds: docs.map((d) => d.id),
      activeDocId: first?.id ?? null,
      selected: first && firstPara ? { docId: first.id, paraId: firstPara.id } : null,
    },
    past: [],
    future: [],
  };
}

function loadState(): AppState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return initialState();
    const s = JSON.parse(raw) as AppState;
    if (!Array.isArray(s.docs) || !s.ui) return initialState();
    return { ...s, past: s.past ?? [], future: s.future ?? [] };
  } catch {
    return initialState();
  }
}

function reducer(state: AppState, a: Action): AppState {
  switch (a.type) {
    case 'select':
      return {
        ...state,
        ui: {
          ...state.ui,
          activeDocId: a.docId,
          selected: { docId: a.docId, paraId: a.paraId },
          openDocIds: state.ui.openDocIds.includes(a.docId)
            ? state.ui.openDocIds
            : [...state.ui.openDocIds, a.docId],
        },
      };
    case 'setActiveDoc':
      return {
        ...state,
        ui: {
          ...state.ui,
          activeDocId: a.docId,
          openDocIds: state.ui.openDocIds.includes(a.docId)
            ? state.ui.openDocIds
            : [...state.ui.openDocIds, a.docId],
        },
      };
    case 'toggleDocOpen': {
      const open = state.ui.openDocIds.includes(a.docId);
      const openDocIds = open
        ? state.ui.openDocIds.filter((id) => id !== a.docId)
        : [...state.ui.openDocIds, a.docId];
      return {
        ...state,
        ui: {
          ...state.ui,
          openDocIds,
          activeDocId:
            open && state.ui.activeDocId === a.docId
              ? openDocIds[openDocIds.length - 1] ?? null
              : state.ui.activeDocId,
        },
      };
    }
    case 'addDocs': {
      const existing = new Set(state.docs.map((d) => d.id));
      const fresh = a.docs.filter((d) => !existing.has(d.id));
      const replaced = state.docs.map((d) => a.docs.find((n) => n.id === d.id) ?? d);
      const docs = [...replaced, ...fresh];
      return {
        ...state,
        docs,
        ui: {
          ...state.ui,
          openDocIds: [...new Set([...state.ui.openDocIds, ...a.docs.map((d) => d.id)])],
          activeDocId: a.activate ?? state.ui.activeDocId ?? a.docs[0]?.id ?? null,
        },
      };
    }
    case 'removeDoc': {
      const docs = state.docs.filter((d) => d.id !== a.docId);
      const openDocIds = state.ui.openDocIds.filter((id) => id !== a.docId);
      return {
        ...state,
        docs,
        ui: {
          ...state.ui,
          openDocIds,
          activeDocId:
            state.ui.activeDocId === a.docId ? openDocIds[0] ?? docs[0]?.id ?? null : state.ui.activeDocId,
          selected: state.ui.selected?.docId === a.docId ? null : state.ui.selected,
        },
      };
    }
    case 'batch':
      return {
        ...state,
        docs: a.next,
        past: [...state.past, { docs: state.docs, label: a.label }].slice(-UNDO_LIMIT),
        future: [],
      };
    case 'undo': {
      const prev = state.past[state.past.length - 1];
      if (!prev) return state;
      return {
        ...state,
        docs: prev.docs,
        past: state.past.slice(0, -1),
        future: [...state.future, { docs: state.docs, label: prev.label }],
      };
    }
    case 'redo': {
      const next = state.future[state.future.length - 1];
      if (!next) return state;
      return {
        ...state,
        docs: next.docs,
        future: state.future.slice(0, -1),
        past: [...state.past, { docs: state.docs, label: next.label }],
      };
    }
    case 'reset':
      return initialState();
  }
}

const StoreCtx = createContext<{ state: AppState; dispatch: React.Dispatch<Action> } | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, undefined, loadState);

  // 草稿 / 链接状态 / 打开位置 / 撤销栈:刷新后全部恢复
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      /* 存储满时静默失败 */
    }
  }, [state]);

  const value = useMemo(() => ({ state, dispatch }), [state]);
  return <StoreCtx.Provider value={value}>{children}</StoreCtx.Provider>;
}

export function useStore() {
  const ctx = useContext(StoreCtx);
  if (!ctx) throw new Error('StoreProvider missing');
  return ctx;
}
