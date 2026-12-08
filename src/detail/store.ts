/**
 * Detail-layer singletons (readings cache, model) live here, not in `main.ts`: UI modules
 * can import them without a cycle, and the light layer still never imports this file.
 */

import { SEED, SAMPLE_INTERVAL_SEC, timeAt, type BatchCode } from '../core/catalog';
import { batchDurationMs } from '../core/model';
import { getBatch } from '../core/batches';
import { DetailModel } from './model';

const models = new Map<string, DetailModel>();

export function modelFor(code: BatchCode): DetailModel {
  const key = `${code}:${SAMPLE_INTERVAL_SEC}:${SEED}`;
  const hit = models.get(key);
  if (hit) return hit;
  const data = getBatch(code, SEED);
  const model = new DetailModel({
    primary: code,
    compare: null,
    durationMs: batchDurationMs(code),
    intervalMs: SAMPLE_INTERVAL_SEC * 1000,
    count: data.summary.count,
  });
  models.set(key, model);
  return model;
}

export { timeAt };
