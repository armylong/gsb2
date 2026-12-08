/**
 * Render-time downsampling for the detail plot.
 *
 * At full scale one screen column can hold hundreds of readings. Per column we keep the
 * first and last reading plus the min and max *by index* (LTTB-style position retention),
 * so local peaks, troughs and dropped-reading holes stay findable after zooming out.
 * Emitted indices are the original index positions; nothing is averaged.
 */

export const COLUMN_PX = 2;

export interface DecimateInput {
  readonly values: Float32Array;
  readonly present: Uint8Array;
  readonly i0: number;
  readonly i1: number;
  readonly widthPx: number;
  readonly columnPx?: number;
}

export interface Decimated {
  /** Original index of every emitted point; strictly increasing. */
  readonly indices: Int32Array;
  readonly values: Float32Array;
  /** 1 = a dropped-reading gap lies between the previous point and this one. */
  readonly breaks: Uint8Array;
  /** Number of readings the input range nominally spans. */
  readonly sourceCount: number;
}

export function decimate(input: DecimateInput): Decimated {
  const { values, present, i0, i1, widthPx } = input;
  const columnPx = Math.max(1, input.columnPx ?? COLUMN_PX);
  const lo = Math.max(0, Math.min(i0, values.length - 1));
  const hi = Math.max(lo, Math.min(i1, values.length - 1));
  const count = hi - lo + 1;
  const columns = Math.max(1, Math.min(count, Math.ceil(Math.max(1, widthPx) / columnPx)));

  const indices: number[] = [];
  const outValues: number[] = [];
  const breaks: number[] = [];

  let lastEmitted = -1;

  /**
   * Emits a kept reading. A column may straddle a gap without the gap itself being
   * sampled as first/last/min/max, so the break is detected by scanning the short
   * interval between the previous emitted point and this one (amortised O(n) overall).
   */
  const emit = (index: number): void => {
    if (index === lastEmitted || present[index] !== 1) return;
    let broken = false;
    for (let j = lastEmitted + 1; j < index && !broken; j += 1) {
      if (present[j] !== 1) broken = true;
    }
    breaks.push(broken ? 1 : 0);
    indices.push(index);
    outValues.push(values[index] as number);
    lastEmitted = index;
  };

  for (let c = 0; c < columns; c += 1) {
    const c0 = lo + Math.floor((c * count) / columns);
    const c1 = Math.max(c0, lo + Math.floor(((c + 1) * count) / columns) - 1);
    let first = -1;
    let last = -1;
    let minI = -1;
    let maxI = -1;
    let minV = Infinity;
    let maxV = -Infinity;
    for (let i = c0; i <= c1; i += 1) {
      if (present[i] !== 1) continue;
      if (first < 0) first = i;
      last = i;
      const v = values[i] as number;
      if (v < minV) {
        minV = v;
        minI = i;
      }
      if (v >= maxV) {
        maxV = v;
        maxI = i;
      }
    }
    if (first < 0) {
      // Whole column is a gap; the next emit's interval scan will mark the break.
      continue;
    }
    // Emitted order must be strictly increasing; within a column min/max are not ordered.
    const picks = [first, minI, maxI, last].filter((i) => i >= 0).sort((a, b) => a - b);
    for (const i of picks) emit(i);
  }

  return {
    indices: Int32Array.from(indices),
    values: Float32Array.from(outValues),
    breaks: Uint8Array.from(breaks),
    sourceCount: count,
  };
}

/** Readings present in [i0, i1]. */
export function presentCount(present: Uint8Array, i0: number, i1: number): number {
  let n = 0;
  const lo = Math.max(0, i0);
  const hi = Math.min(present.length - 1, i1);
  for (let i = lo; i <= hi; i += 1) if (present[i] === 1) n += 1;
  return n;
}
