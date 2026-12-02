import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppState } from '../store';
import { DRAFT_KEY, draftIsEmpty, parseDraft, toDraft } from '../store';
import type { DraftPayload } from '../store';

interface UseDraftOptions {
  state: AppState;
  dispatch: (action: { type: 'restore-draft'; draft: DraftPayload }) => void;
}

export interface DraftStatus {
  savedAt: string | null;
  restored: boolean;
  found: DraftPayload | null;
  dismissFound: () => void;
  clear: () => void;
}

const STORAGE: Storage | null = (() => {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
})();

export function readDraft(): DraftPayload | null {
  if (!STORAGE) return null;
  try {
    const draft = parseDraft(STORAGE.getItem(DRAFT_KEY));
    if (!draft || draftIsEmpty(draft)) return null;
    return draft;
  } catch {
    return null;
  }
}

export function useDraft({ state, dispatch }: UseDraftOptions): DraftStatus {
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [found, setFound] = useState<DraftPayload | null>(() => readDraft());
  const [restored, setRestored] = useState(false);
  const restoredRef = useRef(false);
  const readyRef = useRef(false);
  const timer = useRef<number | null>(null);
  const latest = useRef(state);
  latest.current = state;

  useEffect(() => {
    if (readyRef.current) return;
    readyRef.current = true;
    const draft = found;
    if (!draft) return;
    restoredRef.current = true;
    setSavedAt(draft.savedAt);
    setRestored(true);
    dispatch({ type: 'restore-draft', draft });
  }, [dispatch, found]);

  useEffect(() => {
    if (!STORAGE) return;
    if (!readyRef.current) return;
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      try {
        const draft = toDraft(latest.current);
        STORAGE.setItem(DRAFT_KEY, JSON.stringify(draft));
        setSavedAt(draft.savedAt);
      } catch {
        // 存储不可用（隐私模式/配额）时静默降级，不影响录单。
      }
    }, 250);
    return () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, [state.sheet]);

  useEffect(() => {
    if (!STORAGE) return;
    const flush = () => {
      if (!readyRef.current) return;
      try {
        STORAGE.setItem(DRAFT_KEY, JSON.stringify(toDraft(latest.current)));
      } catch {
        // ignore
      }
    };
    window.addEventListener('beforeunload', flush);
    document.addEventListener('visibilitychange', flush);
    return () => {
      window.removeEventListener('beforeunload', flush);
      document.removeEventListener('visibilitychange', flush);
    };
  }, []);

  const dismissFound = useCallback(() => setFound(null), []);
  const clear = useCallback(() => {
    try {
      STORAGE?.removeItem(DRAFT_KEY);
    } catch {
      // ignore
    }
    setSavedAt(null);
    setFound(null);
  }, []);

  return { savedAt, restored, found, dismissFound, clear };
}
