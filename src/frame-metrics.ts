/**
 * Height adoption maths, kept free of Vue and DOM so the tricky part — not
 * flapping between two heights while a window is resized — can be unit-tested
 * with an injected clock.
 *
 * Rules:
 *  - the very first report is adopted immediately (a blank frame is worse
 *    than a slightly early height);
 *  - later changes must stay stable for `settleMs` before being adopted;
 *  - changes smaller than `tolerance` are treated as jitter and ignored;
 *  - everything is clamped into `[minHeight, maxHeight]`.
 */

export interface HeightRange {
  minHeight: number
  maxHeight: number
}

export function normalizeRange(minHeight: number, maxHeight: number): HeightRange {
  const min = Number.isFinite(minHeight) ? Math.max(0, minHeight) : 0
  const max = Number.isFinite(maxHeight) ? Math.max(0, maxHeight) : 10_000
  // `maxHeight` is the hard cap: if the two contradict, the cap wins.
  if (max < min) return { minHeight: max, maxHeight: max }
  return { minHeight: min, maxHeight: max }
}

export function clampHeight(value: number, range: HeightRange): number {
  if (Number.isNaN(value)) return range.minHeight
  if (value === Number.POSITIVE_INFINITY) return range.maxHeight
  if (value === Number.NEGATIVE_INFINITY) return range.minHeight
  return Math.min(range.maxHeight, Math.max(range.minHeight, value))
}

export interface SettleOptions extends HeightRange {
  /** How long a new height has to stay unchanged before it is adopted. */
  settleMs: number
  /** Changes below this many CSS px are ignored as jitter. */
  tolerance: number
}

export interface ReportResult {
  /** The report after clamping, regardless of whether it was adopted. */
  clamped: number
  /** New adopted height, or null when nothing changed yet. */
  commit: number | null
  /** True when the raw report exceeded maxHeight. */
  exceededMax: boolean
  /** True when a change is waiting for its settle window. */
  pending: boolean
}

export class HeightSettler {
  private committedValue: number | null = null
  private pendingValue: number | null = null
  private pendingSince = 0
  private options: SettleOptions

  constructor(options: SettleOptions, initial: number | null = null) {
    this.options = normalizeOptions(options)
    this.committedValue = initial === null ? null : clampHeight(initial, this.options)
  }

  get value(): number | null {
    return this.committedValue
  }

  get pendingDeadline(): number | null {
    return this.pendingValue === null ? null : this.pendingSince + this.options.settleMs
  }

  get pendingHeight(): number | null {
    return this.pendingValue
  }

  reconfigure(options: SettleOptions, keepCommit = true): void {
    this.options = normalizeOptions(options)
    if (this.committedValue !== null) {
      if (keepCommit) {
        this.committedValue = clampHeight(this.committedValue, this.options)
      } else {
        this.committedValue = null
      }
    }
    this.pendingValue = null
    this.pendingSince = 0
  }

  reset(initial: number | null = null): void {
    this.committedValue = initial === null ? null : clampHeight(initial, this.options)
    this.pendingValue = null
    this.pendingSince = 0
  }

  /**
   * Feed one height report. `now` is monotonic time in ms (performance.now in
   * the component, a hand-written clock in the tests).
   */
  report(raw: number, now: number): ReportResult {
    const clamped = clampHeight(raw, this.options)
    const exceededMax = Number.isFinite(raw) && raw > this.options.maxHeight
    const base: ReportResult = {
      clamped,
      commit: null,
      exceededMax,
      pending: false,
    }

    if (this.committedValue === null) {
      this.committedValue = clamped
      this.pendingValue = null
      return { ...base, commit: clamped }
    }

    if (Math.abs(clamped - this.committedValue) < this.options.tolerance) {
      this.pendingValue = null
      this.pendingSince = 0
      return base
    }

    if (this.pendingValue !== clamped) {
      this.pendingValue = clamped
      this.pendingSince = now
      return { ...base, pending: true }
    }

    if (now - this.pendingSince >= this.options.settleMs) {
      this.committedValue = clamped
      this.pendingValue = null
      this.pendingSince = 0
      return { ...base, commit: clamped }
    }

    return { ...base, pending: true }
  }
}

function normalizeOptions(options: SettleOptions): SettleOptions {
  const range = normalizeRange(options.minHeight, options.maxHeight)
  const settleMs = Number.isFinite(options.settleMs) ? Math.max(0, options.settleMs) : 0
  const tolerance = Number.isFinite(options.tolerance) ? Math.max(0, options.tolerance) : 0
  return { minHeight: range.minHeight, maxHeight: range.maxHeight, settleMs, tolerance }
}
