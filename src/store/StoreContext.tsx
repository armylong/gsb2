import { createContext, useContext, useEffect, useMemo, useReducer, type ReactNode } from 'react';
import type { Action } from './reducer';
import { loadInitial, reducer, type StoreShape } from './reducer';
import { analyzeRelations } from '../core/graph';
import type { RelationAnalysis } from '../core/types';

const STORAGE_KEY = 'oral-chronicle:v1';

interface StoreContextValue {
  shape: StoreShape;
  dispatch: React.Dispatch<Action>;
  analysis: RelationAnalysis;
}

const StoreContext = createContext<StoreContextValue | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [shape, dispatch] = useReducer(reducer, undefined, loadInitial);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(shape.state));
    } catch {
      // 存储满或被禁用时静默降级，内存中的编辑不受影响
    }
  }, [shape.state]);

  const analysis = useMemo(
    () => analyzeRelations(shape.state.events, shape.state.relations),
    [shape.state.events, shape.state.relations]
  );

  const value = useMemo(() => ({ shape, dispatch, analysis }), [shape, analysis]);
  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore(): StoreContextValue {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error('useStore 必须在 StoreProvider 内使用');
  return ctx;
}
