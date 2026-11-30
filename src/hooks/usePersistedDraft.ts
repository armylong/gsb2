import { useEffect, useRef, useState } from 'react';
import type { DraftState } from '../types';

const STORAGE_KEY = 'bilingual-label-editor:draft:v1';

export function loadDraft(): DraftState | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as DraftState;
    if (!parsed.doc || !parsed.settings) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** 草稿自动保存到 localStorage（防抖），刷新后继续编辑 */
export function usePersistedDraft(initial: DraftState): {
  state: DraftState;
  setState: (updater: (prev: DraftState) => DraftState) => void;
  reset: (next: DraftState) => void;
} {
  const [state, setStateRaw] = useState<DraftState>(() => {
    if (typeof window === 'undefined') return initial;
    return loadDraft() ?? initial;
  });
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      } catch {
        // 存储满或被禁用时静默失败，不影响编辑
      }
    }, 250);
    return () => window.clearTimeout(timer.current);
  }, [state]);

  return {
    state,
    setState: (updater) => setStateRaw((prev) => updater(prev)),
    reset: (next) => setStateRaw(next),
  };
}
