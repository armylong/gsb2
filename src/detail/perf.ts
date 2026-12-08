/**
 * Shape of the measurement API the detail page exposes on `window.__perf`.
 * It exists for `bench/run.mjs` only; the home entry never touches it.
 */
export interface PerfApi {
  readonly ready: true;
  readonly mode: 'optimized' | 'full';
  /** Time from this realm's start to this API being available. */
  readonly bootMs: number;
  /** Bounded log of window/selection/batch requests, newest last. */
  readonly requests: readonly string[];
  readonly frames: ReadonlyArray<{ readonly t: number; readonly gap: number }>;
  clearFrames(): void;
  lastDraw(): { mode: string; points: number; drawMs: number };
  lastSelectionUpdate(): {
    index: number;
    selectionCount: number;
    atMs: number;
    inputAtMs: number;
  } | null;
  requestCount(): number;
  setWindow(t0: number, t1: number): Promise<{ window: { t0: number; t1: number }; drawMs: number; points: number }>;
  window(): { t0: number; t1: number };
  checksum(): { batches: Record<string, string>; total: number };
}
