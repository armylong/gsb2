import { useSyncExternalStore } from 'react';
import { engine } from './engine';
import type { Snapshot } from './types';

export function useEngine(): Snapshot {
  return useSyncExternalStore(engine.subscribe, engine.getSnapshot);
}

export { engine };
