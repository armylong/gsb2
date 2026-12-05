import { useCallback, useReducer } from 'react';
import type { ExhibitionState } from '../types';
import { createSampleState } from '../data/sample';

interface History {
  past: ExhibitionState[];
  present: ExhibitionState;
  future: ExhibitionState[];
}

type Action =
  | { type: 'commit'; next: ExhibitionState }
  | { type: 'replace'; state: ExhibitionState }
  | { type: 'reset' }
  | { type: 'undo' }
  | { type: 'redo' };

const HISTORY_LIMIT = 60;

function reducer(h: History, action: Action): History {
  switch (action.type) {
    case 'commit':
      return { past: [...h.past.slice(-(HISTORY_LIMIT - 1)), h.present], present: action.next, future: [] };
    case 'replace':
      // 导入外部数据: 清空历史, 避免 undo 回到不可信的旧状态
      return { past: [], present: action.state, future: [] };
    case 'reset':
      return {
        past: [...h.past.slice(-(HISTORY_LIMIT - 1)), h.present],
        present: createSampleState(),
        future: [],
      };
    case 'undo': {
      if (h.past.length === 0) return h;
      const prev = h.past[h.past.length - 1];
      return { past: h.past.slice(0, -1), present: prev, future: [h.present, ...h.future] };
    }
    case 'redo': {
      if (h.future.length === 0) return h;
      const next = h.future[0];
      return { past: [...h.past, h.present], present: next, future: h.future.slice(1) };
    }
    default:
      return h;
  }
}

export function useExhibition() {
  const [history, dispatch] = useReducer(reducer, undefined, () => ({
    past: [] as ExhibitionState[],
    present: createSampleState(),
    future: [] as ExhibitionState[],
  }));

  const commit = useCallback((next: ExhibitionState) => dispatch({ type: 'commit', next }), []);
  const replace = useCallback((state: ExhibitionState) => dispatch({ type: 'replace', state }), []);
  const reset = useCallback(() => dispatch({ type: 'reset' }), []);
  const undo = useCallback(() => dispatch({ type: 'undo' }), []);
  const redo = useCallback(() => dispatch({ type: 'redo' }), []);

  return {
    state: history.present,
    commit,
    replace,
    reset,
    undo,
    redo,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
  };
}
