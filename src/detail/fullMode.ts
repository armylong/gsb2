/**
 * Unoptimised "full draw" path, used only by the benchmark page (`?mode=full`).
 *
 * This is what a naive renderer does at full volume: every reading in the window is
 * converted to pixels and every segment is stroked on its own (beginPath → stroke), with
 * no decimation and no batching. The produced shape is identical to the optimized path;
 * only the cost differs. It lives in its own module so the released detail bundle never
 * ships this code path (the benchmark shows the extra request).
 */

import type { BatchDataset } from '../core/batches';
import type { WindowRange } from '../core/domain';

export interface FullSeriesInput {
  readonly ctx: CanvasRenderingContext2D;
  readonly data: BatchDataset;
  readonly color: string;
  readonly window: WindowRange;
  readonly intervalMs: number;
  readonly xOf: (timeMs: number) => number;
  readonly yOf: (value: number) => number;
}

/** Draws every reading in [window]; returns how many readings were walked. */
export function drawFullSeries(input: FullSeriesInput): number {
  const { ctx, data, color, window, intervalMs, xOf, yOf } = input;
  const n = data.values.length;
  const i0 = Math.max(0, Math.floor(window.t0 / intervalMs));
  const i1 = Math.min(n - 1, Math.ceil(window.t1 / intervalMs));

  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  let prevX = 0;
  let prevY = 0;
  let have = false;
  for (let i = i0; i <= i1; i += 1) {
    if (data.present[i] !== 1) {
      have = false;
      continue;
    }
    const x = xOf(i * intervalMs);
    const y = yOf(data.values[i] as number);
    if (have) {
      // One path + stroke per segment: correct, and deliberately unbatched.
      ctx.beginPath();
      ctx.moveTo(prevX, prevY);
      ctx.lineTo(x, y);
      ctx.stroke();
    }
    prevX = x;
    prevY = y;
    have = true;
  }
  return Math.max(0, i1 - i0 + 1);
}
