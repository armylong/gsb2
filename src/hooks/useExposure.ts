import { useCallback, useEffect, useReducer } from 'react';
import type { Project } from '../model/types';
import { loadProject, saveProject } from '../model/persistence';

interface HistoryState {
  past: Project[];
  present: Project;
  future: Project[];
}

type Action =
  | { type: 'commit'; next: Project }
  | { type: 'patch'; next: Project }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'replace'; next: Project };

const HISTORY_LIMIT = 50;

function reducer(state: HistoryState, action: Action): HistoryState {
  switch (action.type) {
    case 'commit':
      return {
        past: [...state.past, state.present].slice(-HISTORY_LIMIT),
        present: action.next,
        future: [],
      };
    case 'patch':
      // 只更新当前快照、不进撤销栈（播放头移动 / lastFrame 这类高频变化用）
      return { ...state, present: action.next };
    case 'undo': {
      if (state.past.length === 0) return state;
      const previous = state.past[state.past.length - 1];
      return {
        past: state.past.slice(0, -1),
        present: previous,
        future: [state.present, ...state.future],
      };
    }
    case 'redo': {
      if (state.future.length === 0) return state;
      const [next, ...rest] = state.future;
      return {
        past: [...state.past, state.present].slice(-HISTORY_LIMIT),
        present: next,
        future: rest,
      };
    }
    case 'replace':
      // 载入存档/恢复草案：重置历史，不当作一次可撤销编辑
      return { past: [], present: action.next, future: [] };
    default:
      return state;
  }
}

/**
 * 项目状态 + 快照式撤销。
 * 双轨移动是一次 commit，撤一次就把两条轨和跟着段走的备注一起还原；
 * 拍板钉在帧号上、本来就不参与移动，撤销时同样随快照还原。
 */
export function useExposure() {
  const [state, dispatch] = useReducer(reducer, undefined, () => ({
    past: [],
    present: loadProject(),
    future: [],
  }));

  const project = state.present;

  // 每次变化都落盘，重新打开时恢复到最近编辑（含 lastFrame）
  useEffect(() => {
    saveProject(project);
  }, [project]);

  const commit = useCallback((next: Project) => {
    dispatch({ type: 'commit', next });
  }, []);

  /** 不进撤销栈的更新（播放头带来的 lastFrame 变化） */
  const patch = useCallback((next: Project) => {
    dispatch({ type: 'patch', next });
  }, []);

  const undo = useCallback(() => dispatch({ type: 'undo' }), []);
  const redo = useCallback(() => dispatch({ type: 'redo' }), []);
  const replace = useCallback((next: Project) => dispatch({ type: 'replace', next }), []);

  return {
    project,
    commit,
    patch,
    undo,
    redo,
    replace,
    canUndo: state.past.length > 0,
    canRedo: state.future.length > 0,
  };
}
