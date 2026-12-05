import type { EngineState } from '../types';
import { SEED_VERSION } from './seed';

const KEY = 'wall-layout-board/v2';

export interface PersistedState {
  version: 2;
  seedVersion: number;
  scenarioId: string;
  state: EngineState;
}

export interface LoadedState {
  state: EngineState;
  scenarioId: string;
}

export function saveState(state: EngineState, scenarioId: string): void {
  try {
    localStorage.setItem(
      KEY,
      JSON.stringify({ version: 2, seedVersion: SEED_VERSION, scenarioId, state } satisfies PersistedState),
    );
  } catch (err) {
    console.warn('保存布局失败', err);
  }
}

export function loadState(): LoadedState | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedState;
    if (parsed.version !== 2 || !parsed.state) return null;
    if (parsed.seedVersion !== SEED_VERSION) {
      // Built-in layouts changed; keep the user's arrangement but tell them.
      console.info('内置板面版本已更新，保留当前保存的排法');
    }
    return { state: parsed.state, scenarioId: parsed.scenarioId };
  } catch {
    return null;
  }
}

export function clearState(): void {
  localStorage.removeItem(KEY);
}
