/**
 * Batch catalog: names, counts and the generator seed only. This module allocates no
 * readings, so the home page can paint every batch name before any curve work starts.
 */

import { batchDurationMs, PROFILES } from './model';

export type BatchCode = 'A' | 'B' | 'C';

export const BATCH_CODES: readonly BatchCode[] = ['A', 'B', 'C'];

export const SAMPLE_INTERVAL_SEC = 1;
export const OBSERVATIONS_PER_BATCH = 100_000;
export const SEED = 20_261_209;

export interface BatchMeta {
  readonly code: BatchCode;
  readonly title: string;
  readonly count: number;
  readonly sampleIntervalSec: number;
  readonly durationMs: number;
}

export const BATCH_META: Record<BatchCode, BatchMeta> = {
  A: { code: 'A', title: PROFILES.A.title, count: OBSERVATIONS_PER_BATCH, sampleIntervalSec: SAMPLE_INTERVAL_SEC, durationMs: batchDurationMs('A') },
  B: { code: 'B', title: PROFILES.B.title, count: OBSERVATIONS_PER_BATCH, sampleIntervalSec: SAMPLE_INTERVAL_SEC, durationMs: batchDurationMs('B') },
  C: { code: 'C', title: PROFILES.C.title, count: OBSERVATIONS_PER_BATCH, sampleIntervalSec: SAMPLE_INTERVAL_SEC, durationMs: batchDurationMs('C') },
};

export function isBatchCode(value: string | null | undefined): value is BatchCode {
  return value === 'A' || value === 'B' || value === 'C';
}

/** Time of observation `i` on the batch clock, in ms. The grid is never sparse. */
export function timeAt(index: number): number {
  return index * SAMPLE_INTERVAL_SEC * 1000;
}
