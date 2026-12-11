import type { PointDef, ToleranceSet, Verdict } from './types';
import { judge } from './units';

export interface BatchItem {
  pointId: string;
  verdict: Verdict;
  readingSnapshot: number | null;
}

/**
 * 单测点判定：纯函数，单条复核（主线程）与整批 worker 共用同一份口径。
 * 公差限值是相对公称值的偏差限（微米），故比较 reading - nominal。
 */
export function judgeOne(
  readingUm: number | null,
  nominalUm: number,
  tolerance: ToleranceSet,
  toleranceKey: string
): Verdict {
  const limit = tolerance.limits[toleranceKey];
  if (!limit) return 'missing';
  if (readingUm === null) return 'missing';
  return judge(readingUm - nominalUm, limit.lowerUm, limit.upperUm);
}

/** 批量判定的纯计算部分。50,000 条在主线程也只是一次短循环；分块回调用于 worker 进度。 */
export function judgeBatch(
  defs: ReadonlyArray<PointDef>,
  readings: ReadonlyMap<string, number | null>,
  tolerance: ToleranceSet,
  onProgress?: (done: number, total: number) => void
): Map<string, BatchItem> {
  const out = new Map<string, BatchItem>();
  const total = defs.length;
  for (let i = 0; i < total; i++) {
    const def = defs[i]!;
    const reading = readings.has(def.pointId) ? (readings.get(def.pointId) ?? null) : null;
    out.set(def.pointId, {
      pointId: def.pointId,
      verdict: judgeOne(reading, def.nominalUm, tolerance, def.toleranceKey),
      readingSnapshot: reading
    });
    if (onProgress && (i & 1023) === 0) onProgress(i, total);
  }
  onProgress?.(total, total);
  return out;
}
