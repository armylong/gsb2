import { OBSERVATIONS_PER_BATCH, SAMPLE_INTERVAL_SEC, SEED, timeAt, type BatchCode } from './catalog';
import { batchDurationMs, moistureModel, PROFILES } from './model';
import { hashString, mulberry32 } from './rng';

export interface Gap {
  /** Index of the first observation that is missing. */
  readonly startIndex: number;
  readonly length: number;
}

export interface BatchSummary {
  readonly code: BatchCode;
  readonly title: string;
  readonly sampleIntervalSec: number;
  readonly count: number;
  /** Coverage of kept readings against the nominal sampling grid, 0..1. */
  readonly coverage: number;
  readonly gaps: number;
  readonly durationMs: number;
  readonly startMoisture: number;
  readonly endMoisture: number;
  readonly minMoisture: number;
  readonly maxMoisture: number;
  readonly avgMoisture: number;
  readonly dataId: string;
}

export interface BatchDataset {
  readonly summary: BatchSummary;
  /** Readings indexed by their position on the nominal sampling grid (t = index x interval). */
  readonly values: Float32Array;
  /** 1 = reading kept, 0 = dropped reading (a gap in the curve). */
  readonly present: Uint8Array;
  readonly gaps: readonly Gap[];
}

/** Gap lengths in the plan are seconds; readings-per-second is derived from the grid. */
const SECONDS_PER_GAP_UNIT = 1 / SAMPLE_INTERVAL_SEC;

const cache = new Map<string, BatchDataset>();

/** Builds (and memoises) a batch. Pure function of the seed and the batch code. */
export function getBatch(code: BatchCode, seed = SEED): BatchDataset {
  const key = `${code}:${seed}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const built = buildBatch(code, seed);
  cache.set(key, built);
  return built;
}

/**
 * 100 000 readings per batch at a 1-second grid. The curve is the shared model plus a
 * first-order lag, a slow air-cycle wobble (~0.16 pp) and reading-level noise (~0.09 pp).
 * The wobble is what makes zooming in worth doing: local bumps are real, not decoration.
 */
export function buildBatch(code: BatchCode, seed = SEED): BatchDataset {
  const profile = PROFILES[code];
  const rand = mulberry32(hashString(`${seed}:${code}`));
  const count = OBSERVATIONS_PER_BATCH;
  const values = new Float32Array(count);
  const present = new Uint8Array(count);
  const durationMs = batchDurationMs(code);

  // Two long oven-door checks plus short sensor dropouts, off the edges of the curve.
  // Gap lengths are expressed in seconds of missing readings, then converted to the grid.
  const gapPlan: Array<[number, number]> = [
    [Math.round(count * 0.18), 34 * SECONDS_PER_GAP_UNIT],
    [Math.round(count * 0.41), 11 * SECONDS_PER_GAP_UNIT],
    [Math.round(count * 0.58), 58 * SECONDS_PER_GAP_UNIT],
    [Math.round(count * 0.73), 18 * SECONDS_PER_GAP_UNIT],
    [Math.round(count * 0.84), 7 * SECONDS_PER_GAP_UNIT],
    [Math.round(count * 0.93), 39 * SECONDS_PER_GAP_UNIT],
  ];
  const gaps: Gap[] = gapPlan.map(([start, length]) => {
    const jitter = Math.round(rand() * 200 * SECONDS_PER_GAP_UNIT) - 100 * SECONDS_PER_GAP_UNIT;
    return { startIndex: Math.max(2, Math.min(count - length - 2, start + jitter)), length };
  });
  present.fill(1);
  for (const gap of gaps) {
    for (let i = gap.startIndex; i < gap.startIndex + gap.length; i += 1) present[i] = 0;
  }

  let moisture = profile.startMoisture;
  const phase = rand() * Math.PI * 2;
  let kept = 0;
  let minV = Infinity;
  let maxV = -Infinity;
  let sum = 0;

  for (let i = 0; i < count; i += 1) {
    const progress = i / (count - 1);
    const temp =
      progress < 0.03
        ? profile.startTempC - (0.03 - progress) * 900
        : profile.startTempC +
          Math.sin(progress * 41 + phase) * 0.7 +
          Math.sin(progress * 7.3) * 1.1;

    const target = moistureModel(code, progress);
    const wobble = Math.sin(progress * 1_900 + phase) * 0.0016;
    const sensorNoise = (rand() - 0.5) * 0.0018;
    const tempDrift = (temp - profile.startTempC) * 0.00001;

    // First-order lag: readings track the model but are not a smooth average of it.
    moisture += (target + wobble + sensorNoise + tempDrift - moisture) * 0.62;
    if (moisture < 0.004) moisture = 0.004;
    values[i] = moisture;

    if (present[i] === 1) {
      kept += 1;
      if (moisture < minV) minV = moisture;
      if (moisture > maxV) maxV = moisture;
      sum += moisture;
    }
  }

  const startMoisture = values[0] as number;
  const endMoisture = values[count - 1] as number;
  const summary: BatchSummary = {
    code,
    title: profile.title,
    sampleIntervalSec: SAMPLE_INTERVAL_SEC,
    count,
    coverage: kept / count,
    gaps: gaps.length,
    durationMs,
    startMoisture,
    endMoisture,
    minMoisture: minV,
    maxMoisture: maxV,
    avgMoisture: sum / Math.max(1, kept),
    dataId: `${code}-${seed}`,
  };

  return { summary, values, present, gaps };
}

export { timeAt };
