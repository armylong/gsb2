import type { BatchCode } from './catalog';

export interface BatchProfile {
  readonly title: string;
  readonly startTempC: number;
  readonly startRh: number;
  readonly startMoisture: number;
}

export const DRYING_FLOOR = 0.015;

export const PROFILES: Record<BatchCode, BatchProfile> = {
  A: { title: '苹果片 · 55 °C 热风', startTempC: 55, startRh: 38, startMoisture: 0.861 },
  B: { title: '苹果片 · 62 °C 循环风', startTempC: 62, startRh: 30, startMoisture: 0.872 },
  C: { title: '苹果片 · 50 °C 夜间慢烘', startTempC: 50, startRh: 46, startMoisture: 0.834 },
};

/** Shared smooth drying model (constant-rate, falling-rate, plateau). */
export function moistureModel(code: BatchCode, progress: number): number {
  const p = Math.max(0, Math.min(1, progress));
  const profile = PROFILES[code];
  return DRYING_FLOOR + (profile.startMoisture - DRYING_FLOOR) * Math.pow(1 - p, 1.55);
}

/** Nominal batch duration in ms; deterministic per batch code. */
export function batchDurationMs(code: BatchCode): number {
  return { A: 97_200_000, B: 97_300_000, C: 97_400_000 }[code];
}
