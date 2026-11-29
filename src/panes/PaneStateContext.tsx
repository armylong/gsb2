import React, { createContext, useContext, useMemo, useState } from 'react';

/**
 * 格子内容状态（选中项、文本等）按 paneId 存放在最外层，
 * 格子被换位、折叠重开、标签化切换后状态都还在。
 */
interface PaneStateStore {
  states: Record<string, unknown>;
  setState: (paneId: string, value: unknown) => void;
}

const PaneStateCtx = createContext<PaneStateStore | null>(null);

export function PaneStateProvider({ children }: { children: React.ReactNode }) {
  const [states, setStates] = useState<Record<string, unknown>>({});
  const store = useMemo<PaneStateStore>(
    () => ({
      states,
      setState: (paneId, value) =>
        setStates((prev) => ({
          ...prev,
          [paneId]: typeof value === 'function' ? (value as (p: unknown) => unknown)(prev[paneId]) : value,
        })),
    }),
    [states],
  );
  return <PaneStateCtx.Provider value={store}>{children}</PaneStateCtx.Provider>;
}

export function usePaneState<T>(paneId: string, init: T): [T, (v: T | ((p: T) => T)) => void] {
  const store = useContext(PaneStateCtx);
  if (!store) throw new Error('PaneStateProvider missing');
  const value = paneId in store.states ? (store.states[paneId] as T) : init;
  return [value, (v) => store.setState(paneId, v)];
}

export function usePaneStateValue<T>(paneId: string, init: T): T {
  const store = useContext(PaneStateCtx);
  if (!store) throw new Error('PaneStateProvider missing');
  return paneId in store.states ? (store.states[paneId] as T) : init;
}
