import { createContext, useContext, useMemo, useSyncExternalStore } from 'react';
import type { PracticeConfig } from '../core/types';
import { PageRuntime } from '../core/PageRuntime';

export const RuntimeContext = createContext<PageRuntime | null>(null);

export function useRuntime(): PageRuntime {
  const runtime = useContext(RuntimeContext);
  if (!runtime) throw new Error('RuntimeContext 未提供');
  return runtime;
}

/** 订阅运行时版本号，任何状态变化都会触发重渲染 */
export function useRuntimeVersion(runtime: PageRuntime): number {
  return useSyncExternalStore(runtime.subscribe, runtime.getSnapshot, runtime.getSnapshot);
}

export function useRuntimeState(runtime: PageRuntime) {
  useRuntimeVersion(runtime);
  return useMemo(
    () => ({
      focusId: runtime.getFocusId(),
      openDialogs: runtime.getOpenDialogs(),
      removedIds: runtime.getRemovedIds(),
      hiddenIds: runtime.getHiddenIds(),
      snapshot: runtime.snapshot(),
      tabbable: runtime.tabbableControls(),
      regions: runtime.availableRegions(),
      frames: runtime.getFrames(),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [runtime, useRuntimeVersion(runtime)],
  );
}

export function createRuntime(config: PracticeConfig): PageRuntime {
  return new PageRuntime(config);
}
