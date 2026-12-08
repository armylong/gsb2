/** Shared arithmetic + labels used by the home overview and the detail surface. */

export const SECOND = 1_000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;

export const MIN_WINDOW_MS = 20 * SECOND;

export interface WindowRange {
  readonly t0: number;
  readonly t1: number;
}

export function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

/** Keeps the window inside [0, duration] and at least `minMs` wide. */
export function clampWindow(
  range: WindowRange,
  durationMs: number,
  minMs = MIN_WINDOW_MS,
): WindowRange {
  const duration = Math.max(durationMs, minMs);
  let t0 = Math.min(range.t0, range.t1);
  let t1 = Math.max(range.t0, range.t1);
  if (!Number.isFinite(t1 - t0) || t1 - t0 <= 0) {
    t0 = 0;
    t1 = minMs;
  }
  if (t1 - t0 < minMs) {
    const center = (t0 + t1) / 2;
    t0 = center - minMs / 2;
    t1 = center + minMs / 2;
  }
  if (t0 < 0) {
    t1 -= t0;
    t0 = 0;
  }
  if (t1 > duration) {
    t0 -= t1 - duration;
    t1 = duration;
  }
  return { t0: Math.max(0, t0), t1: Math.min(duration, t1) };
}

export function shiftWindow(
  range: WindowRange,
  deltaMs: number,
  durationMs: number,
): WindowRange {
  const span = range.t1 - range.t0;
  const t0 = clamp(range.t0 + deltaMs, 0, Math.max(0, durationMs - span));
  return { t0, t1: t0 + span };
}

/** Zooms around a time anchor; `factor` < 1 narrows. */
export function zoomWindow(
  range: WindowRange,
  anchorMs: number,
  factor: number,
  durationMs: number,
): WindowRange {
  const span = range.t1 - range.t0;
  const nextSpan = clamp(span * factor, MIN_WINDOW_MS, durationMs);
  const ratio = span > 0 ? clamp((anchorMs - range.t0) / span, 0, 1) : 0.5;
  const t0 = anchorMs - nextSpan * ratio;
  return clampWindow({ t0, t1: t0 + nextSpan }, durationMs);
}

export function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

/** Batch-clock label. Precision follows the visible span. */
export function formatClock(ms: number, tickStep: number): string {
  const totalSec = Math.floor(Math.max(0, ms) / SECOND);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (tickStep < MINUTE) return h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${m}:${pad2(s)}`;
  if (tickStep < 12 * HOUR) return `${h}:${pad2(m)}`;
  return `${h + Math.round(m / 60)}h`;
}

export function formatTimestamp(ms: number): string {
  const totalSec = Math.floor(Math.max(0, ms) / SECOND);
  return `${Math.floor(totalSec / 3600)}:${pad2(Math.floor((totalSec % 3600) / 60))}:${pad2(totalSec % 60)}`;
}

export function spanLabel(ms: number): string {
  if (ms < MINUTE) return `${Math.round(ms / SECOND)} 秒`;
  if (ms < HOUR) {
    const m = Math.floor(ms / MINUTE);
    const s = Math.round((ms % MINUTE) / SECOND);
    return s ? `${m} 分 ${s} 秒` : `${m} 分`;
  }
  const h = Math.floor(ms / HOUR);
  const m = Math.round((ms % HOUR) / MINUTE);
  return m ? `${h} 小时 ${m} 分` : `${h} 小时`;
}

export function moisturePct(v: number, digits = 2): string {
  return Number.isFinite(v) ? `${(v * 100).toFixed(digits)}%` : '—';
}

export function durationLabel(ms: number): string {
  const totalMin = Math.round(ms / MINUTE);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m ? `${h} 小时 ${m} 分` : `${h} 小时`;
}

/** Clean ticks from a 1/2/5 family. */
export function niceTicks(min: number, max: number, target = 5): number[] {
  if (!(max > min)) return [min];
  const rough = (max - min) / target;
  const mag = Math.pow(10, Math.floor(Math.log10(rough)));
  const norm = rough / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag;
  const start = Math.ceil(min / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= max + step * 1e-6; v += step) {
    ticks.push(Number(v.toFixed(10)));
  }
  return ticks.length ? ticks : [min, max];
}

/** Y domain for a moisture-scale chart, padded and snapped so ticks are stable. */
export function niceDomain(min: number, max: number, pad = 0.08): [number, number] {
  if (!(max > min)) {
    const around = Math.max(min, 0.02);
    return [Math.max(0, around - 0.05), Math.min(1, around + 0.05)];
  }
  const margin = (max - min) * pad;
  const lo = Math.max(0, min - margin);
  const hi = Math.min(1, max + margin);
  const span = hi - lo;
  const step = Math.pow(10, Math.floor(Math.log10(span))) / 10;
  const snap = (v: number, dir: -1 | 1) => {
    const snapped = (dir < 0 ? Math.floor(v / step) : Math.ceil(v / step)) * step;
    return Number(snapped.toFixed(10));
  };
  return [Math.max(0, snap(lo, -1)), Math.min(1, snap(hi, 1))];
}
