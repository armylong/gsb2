/**
 * Detail-layer model: readings, visible window, two compared batches, pins and the
 * request ordering that keeps stale work from overwriting a newer selection.
 * Nothing in the light layer imports this file.
 */

import type { BatchCode } from '../core/catalog';
import { getBatch, type BatchDataset, type Gap } from '../core/batches';
import {
  clamp,
  clampWindow,
  MIN_WINDOW_MS,
  shiftWindow,
  zoomWindow,
  type WindowRange,
} from '../core/domain';

export interface SeriesStats {
  readonly code: BatchCode;
  readonly title: string;
  readonly visibleCount: number;
  readonly minV: number;
  readonly maxV: number;
  readonly avgV: number;
  readonly gapCount: number;
}

export interface Selection {
  /** Reading indices on the original sampling grid. */
  readonly fromIndex: number;
  readonly toIndex: number;
  readonly fromTime: number;
  readonly toTime: number;
  readonly sampleCount: number;
}

/** A pin is stored as / resolved back to an original reading. */
export interface Pin {
  readonly id: number;
  readonly code: BatchCode;
  readonly index: number;
  readonly time: number;
  readonly value: number;
  /** Where the user actually clicked; differs from `time` when it landed in a hole. */
  readonly requestedTime: number;
  readonly inGap: boolean;
  readonly gap: Gap | null;
}

export interface DetailSnapshot {
  readonly version: number;
  readonly window: WindowRange;
  readonly primary: BatchCode;
  readonly compare: BatchCode | null;
  readonly selection: Selection | null;
  readonly pins: readonly Pin[];
}

type Listener = (snapshot: DetailSnapshot) => void;

export interface DetailModelOptions {
  readonly primary: BatchCode;
  readonly compare?: BatchCode | null;
  readonly durationMs: number;
  readonly intervalMs: number;
  readonly count: number;
}

export class DetailModel {
  #durationMs: number;
  #intervalMs: number;
  #count: number;
  #primary: BatchCode;
  #compare: BatchCode | null;
  #window: WindowRange;
  #selection: Selection | null = null;
  #pins: Pin[] = [];
  #pinSeq = 0;
  #version = 0;
  #listeners = new Set<Listener>();
  #statsKey = '';
  #stats: SeriesStats[] = [];

  constructor(options: DetailModelOptions) {
    this.#primary = options.primary;
    this.#compare = options.compare ?? null;
    this.#durationMs = options.durationMs;
    this.#intervalMs = options.intervalMs;
    this.#count = options.count;
    this.#window = { t0: 0, t1: options.durationMs };
  }

  get durationMs(): number {
    return this.#durationMs;
  }
  get intervalMs(): number {
    return this.#intervalMs;
  }
  get count(): number {
    return this.#count;
  }
  get primary(): BatchCode {
    return this.#primary;
  }
  get compare(): BatchCode | null {
    return this.#compare;
  }
  get window(): WindowRange {
    return this.#window;
  }

  dataset(code: BatchCode): BatchDataset {
    return getBatch(code);
  }

  /** Alias kept for renderers that want a nullable lookup. */
  dataOf(code: BatchCode): BatchDataset {
    return getBatch(code);
  }

  snapshot(): DetailSnapshot {
    return this.#makeSnapshot();
  }

  subscribe(fn: Listener): () => void {
    this.#listeners.add(fn);
    return () => {
      this.#listeners.delete(fn);
    };
  }

  #shownPins(): Pin[] {
    return this.#pins.filter((p) => p.code === this.#primary || p.code === this.#compare);
  }

  setPrimary(code: BatchCode): DetailSnapshot {
    if (code === this.#primary) return this.snapshot();
    if (code === this.#compare) this.#compare = this.#primary;
    this.#primary = code;
    this.#pins = this.#shownPins();
    this.#touch();
    return this.snapshot();
  }

  setCompare(code: BatchCode | null): DetailSnapshot {
    if (code !== null && code === this.#primary) {
      if (this.#compare === null) return this.snapshot();
      code = this.#compare;
      this.#compare = this.#primary;
      this.#primary = code;
      this.#touch();
      return this.snapshot();
    }
    this.#compare = code;
    this.#pins = this.#shownPins();
    this.#touch();
    return this.snapshot();
  }

  setWindow(range: WindowRange): DetailSnapshot {
    this.#window = clampWindow(range, this.#durationMs, MIN_WINDOW_MS);
    this.#touch();
    return this.snapshot();
  }

  panBy(deltaMs: number): DetailSnapshot {
    return this.setWindow(shiftWindow(this.#window, deltaMs, this.#durationMs));
  }

  zoomAround(anchorMs: number, factor: number): DetailSnapshot {
    return this.setWindow(zoomWindow(this.#window, anchorMs, factor, this.#durationMs));
  }

  resetWindow(): DetailSnapshot {
    return this.setWindow({ t0: 0, t1: this.#durationMs });
  }

  setSelection(sel: Selection | null): DetailSnapshot {
    this.#selection = sel;
    this.#touch();
    return this.snapshot();
  }

  /** Pixel drag → selection whose ends are original reading indices. */
  selectionFromTimes(t0: number, t1: number): Selection {
    const lo = clamp(Math.min(t0, t1), 0, this.#durationMs);
    const hi = clamp(Math.max(t0, t1), 0, this.#durationMs);
    const fromIndex = clamp(Math.round(lo / this.#intervalMs), 0, this.#count - 1);
    const toIndex = clamp(Math.round(hi / this.#intervalMs), 0, this.#count - 1);
    return {
      fromIndex,
      toIndex,
      fromTime: fromIndex * this.#intervalMs,
      toTime: toIndex * this.#intervalMs,
      sampleCount: Math.abs(toIndex - fromIndex) + 1,
    };
  }

  /**
   * Places a pin and resolves it to a real reading. A click inside a dropped-reading
   * hole snaps to the nearest kept reading at the hole's edge and records the hole.
   */
  addPin(code: BatchCode, requestedTime: number): Pin | null {
    const data = this.dataset(code);
    const count = data.summary.count;
    const wanted = clamp(Math.round(requestedTime / this.#intervalMs), 0, count - 1);
    let index = wanted;
    let gap: Gap | null = null;

    for (const g of data.gaps) {
      if (wanted >= g.startIndex && wanted < g.startIndex + g.length) {
        gap = g;
        const distToStart = wanted - g.startIndex;
        const distToEnd = g.startIndex + g.length - 1 - wanted;
        index = distToStart <= distToEnd ? g.startIndex - 1 : g.startIndex + g.length;
        break;
      }
    }
    index = clamp(index, 0, count - 1);
    if (data.present[index] !== 1) {
      let found = -1;
      for (let d = 1; d < count && found < 0; d += 1) {
        if (index - d >= 0 && data.present[index - d] === 1) found = index - d;
        else if (index + d < count && data.present[index + d] === 1) found = index + d;
      }
      if (found < 0) return null;
      index = found;
    }

    const pin: Pin = {
      id: ++this.#pinSeq,
      code,
      index,
      time: index * this.#intervalMs,
      value: data.values[index] as number,
      requestedTime,
      inGap: gap !== null,
      gap,
    };
    this.#pins = [...this.#pins, pin];
    this.#touch();
    return pin;
  }

  removePin(id: number): void {
    this.#pins = this.#pins.filter((p) => p.id !== id);
    this.#touch();
  }

  clearPins(): void {
    if (this.#pins.length === 0) return;
    this.#pins = [];
    this.#touch();
  }

  /**
   * Readings reachable without hovering: the full set when the window is narrow, otherwise
   * a spread of at most `max` original readings that includes the window's min and max.
   */
  visibleReadings(code: BatchCode, max = 12): Array<{ index: number; time: number; value: number }> {
    const data = this.dataset(code);
    const i0 = Math.max(0, Math.ceil(this.#window.t0 / this.#intervalMs));
    const i1 = Math.min(this.#count - 1, Math.floor(this.#window.t1 / this.#intervalMs));
    const kept: number[] = [];
    let minI = -1;
    let maxI = -1;
    let minV = Infinity;
    let maxV = -Infinity;
    for (let i = i0; i <= i1; i += 1) {
      if (data.present[i] !== 1) continue;
      kept.push(i);
      const v = data.values[i] as number;
      if (v < minV) {
        minV = v;
        minI = i;
      }
      if (v >= maxV) {
        maxV = v;
        maxI = i;
      }
    }
    const picked: number[] = [];
    if (kept.length <= max) {
      picked.push(...kept);
    } else {
      for (let k = 0; k < max; k += 1) {
        picked.push(kept[Math.round((k * (kept.length - 1)) / (max - 1))] as number);
      }
    }
    if (minI >= 0) picked.push(minI);
    if (maxI >= 0) picked.push(maxI);
    const unique = [...new Set(picked)].sort((a, b) => a - b);
    return unique.map((index) => ({
      index,
      time: index * this.#intervalMs,
      value: data.values[index] as number,
    }));
  }

  /** Per-series statistics within the visible window (memoised per window). */
  seriesStats(): readonly SeriesStats[] {
    const key = `${this.#window.t0}:${this.#window.t1}:${this.#primary}:${this.#compare}`;
    if (key === this.#statsKey) return this.#stats;
    const codes: BatchCode[] = this.#compare
      ? [this.#primary, this.#compare]
      : [this.#primary];
    const i0 = Math.max(0, Math.floor(this.#window.t0 / this.#intervalMs));
    const i1 = Math.min(this.#count - 1, Math.ceil(this.#window.t1 / this.#intervalMs));
    const stats: SeriesStats[] = [];
    for (const code of codes) {
      const data = this.dataset(code);
      let minV = Infinity;
      let maxV = -Infinity;
      let sum = 0;
      let n = 0;
      let gapCount = 0;
      for (const gap of data.gaps) {
        const s = gap.startIndex;
        const e = gap.startIndex + gap.length - 1;
        if (Math.max(s, i0) <= Math.min(e, i1)) gapCount += 1;
      }
      for (let i = i0; i <= i1; i += 1) {
        if (data.present[i] !== 1) continue;
        const v = data.values[i] as number;
        n += 1;
        sum += v;
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
      }
      stats.push({
        code,
        title: data.summary.title,
        visibleCount: n,
        minV: n ? minV : NaN,
        maxV: n ? maxV : NaN,
        avgV: n ? sum / n : NaN,
        gapCount,
      });
    }
    this.#statsKey = key;
    this.#stats = stats;
    return stats;
  }

  #touch(): void {
    this.#version += 1;
    const snapshot = this.#makeSnapshot();
    for (const fn of this.#listeners) fn(snapshot);
  }

  #makeSnapshot(): DetailSnapshot {
    return {
      version: this.#version,
      window: this.#window,
      primary: this.#primary,
      compare: this.#compare,
      selection: this.#selection,
      pins: this.#shownPins(),
    };
  }
}
