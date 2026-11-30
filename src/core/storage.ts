import type { AcceptanceStep, PracticeConfig, RunRecord } from './types';

/**
 * localStorage 持久化。步骤与运行记录按练习页配置分键存放，
 * 切换练习页或增删步骤不会清空历史记录；刷新页面后仍可复核。
 */
const KEY_PREFIX = 'kb-acceptance:';
const STEPS_KEY = (configId: string) => `${KEY_PREFIX}steps:${configId}`;
const RUNS_KEY = (configId: string) => `${KEY_PREFIX}runs:${configId}`;
const CUSTOM_CONFIGS_KEY = `${KEY_PREFIX}custom-configs`;

function safeParse<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export const storage = {
  loadSteps(configId: string): AcceptanceStep[] | null {
    return safeParse<AcceptanceStep[] | null>(
      localStorage.getItem(STEPS_KEY(configId)),
      null,
    );
  },
  saveSteps(configId: string, steps: AcceptanceStep[]): void {
    localStorage.setItem(STEPS_KEY(configId), JSON.stringify(steps));
  },
  loadRuns(configId: string): RunRecord[] {
    return safeParse<RunRecord[]>(localStorage.getItem(RUNS_KEY(configId)), []);
  },
  saveRuns(configId: string, runs: RunRecord[]): void {
    localStorage.setItem(RUNS_KEY(configId), JSON.stringify(runs));
  },
  loadCustomConfigs(): PracticeConfig[] {
    return safeParse<PracticeConfig[]>(localStorage.getItem(CUSTOM_CONFIGS_KEY), []);
  },
  saveCustomConfigs(configs: PracticeConfig[]): void {
    localStorage.setItem(CUSTOM_CONFIGS_KEY, JSON.stringify(configs));
  },
};

export function downloadJson(filename: string, payload: unknown): void {
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
