import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { createInitialState, labReducer } from '../engine/reducer.js';
import { getLayout } from '../engine/layouts.js';
import type {
  EngineAction,
  EngineNotice,
  ReplayEvent,
} from '../engine/types.js';

export interface LogEntry {
  id: number;
  notice: EngineNotice;
  /** 动作之后的文字快照 */
  text: string;
  layoutId: string;
}

let eventSeq = 0;
let logId = 0;

export function makeKeyEvent(code: string, shifted: boolean): ReplayEvent {
  return { seq: ++eventSeq, type: 'key', code, shifted, at: Date.now() };
}

export function makeBackspaceEvent(): ReplayEvent {
  return { seq: ++eventSeq, type: 'backspace', at: Date.now() };
}

export function useLab() {
  const [state, dispatchReducer] = useReducer(labReducer, undefined, () =>
    createInitialState(),
  );
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [stickyShift, setStickyShift] = useState(false);
  const [flashCode, setFlashCode] = useState<string | null>(null);
  const flashTimer = useRef<number | null>(null);
  const prevLogSeq = useRef(0);

  const dispatch = useCallback((action: EngineAction) => {
    dispatchReducer(action);
  }, []);

  /** reducer 产生新日志时同步到日志面板（依据 logSeq 去重） */
  useEffect(() => {
    if (state.logSeq !== prevLogSeq.current && state.notice) {
      prevLogSeq.current = state.logSeq;
      setLogs((prev) => {
        const entry: LogEntry = {
          id: ++logId,
          notice: state.notice!,
          text: state.doc.text,
          layoutId: state.layoutId,
        };
        const merged = [...prev, entry];
        return merged.length > 120 ? merged.slice(merged.length - 120) : merged;
      });
    }
  }, [state]);

  const flash = useCallback((code: string | null) => {
    setFlashCode(code);
    if (flashTimer.current) window.clearTimeout(flashTimer.current);
    if (code) {
      flashTimer.current = window.setTimeout(() => setFlashCode(null), 180);
    }
  }, []);

  /** 虚拟键/实体键统一入口：返回这次实际使用的换挡状态 */
  const pressKey = useCallback(
    (code: string, physicalShift: boolean) => {
      const layout = getLayout(state.layoutId);
      const keyDef = layout.rows
        .flatMap((r) => r.keys)
        .find((k) => k.code === code);
      if (!keyDef) return;
      const shifted = physicalShift || stickyShift;
      const event = makeKeyEvent(code, shifted);
      dispatch({ type: 'key', keyId: keyDef.id, shifted, event });
      flash(code);
      if (stickyShift) setStickyShift(false);
    },
    [state.layoutId, stickyShift, dispatch, flash],
  );

  const pressBackspace = useCallback(() => {
    dispatch({ type: 'backspace', event: makeBackspaceEvent() });
    flash('Backspace');
  }, [dispatch, flash]);

  const toggleStickyShift = useCallback(() => {
    setStickyShift((v) => !v);
  }, []);

  const undo = useCallback(() => dispatch({ type: 'undo' }), [dispatch]);
  const redo = useCallback(() => dispatch({ type: 'redo' }), [dispatch]);

  const syncSelection = useCallback(
    (anchor: number, focus: number) => dispatch({ type: 'selection', anchor, focus }),
    [dispatch],
  );

  /** 中文 IME / 粘贴等外部输入：绕开重音规则 */
  const applyExternal = useCallback(
    (text: string, anchor: number, focus: number, message: string) => {
      dispatch({ type: 'external', text, anchor, focus, message });
    },
    [dispatch],
  );

  const switchLayout = useCallback(
    (layoutId: string, flush: 'standalone' | 'discard' | null) => {
      dispatch({ type: 'switch-layout', layoutId, flush });
    },
    [dispatch],
  );

  const reset = useCallback(() => {
    dispatch({ type: 'reset' });
    setLogs([]);
    prevLogSeq.current = 0;
  }, [dispatch]);

  const clearLogs = useCallback(() => setLogs([]), []);

  /** 可回放的事件序列（与日志同源，只取 replayable 且带 event 的记录） */
  const replayEvents = useMemo<ReplayEvent[]>(
    () =>
      logs
        .filter((l) => l.notice.replayable && l.notice.event)
        .map((l) => l.notice.event as ReplayEvent),
    [logs],
  );

  return {
    state,
    logs,
    stickyShift,
    flashCode,
    replayEvents,
    pressKey,
    pressBackspace,
    toggleStickyShift,
    undo,
    redo,
    syncSelection,
    applyExternal,
    switchLayout,
    reset,
    clearLogs,
  };
}

export type LabController = ReturnType<typeof useLab>;
