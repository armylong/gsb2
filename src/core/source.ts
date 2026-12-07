import type { SourceFrame } from './types'
import { makeRng } from './prng'

export interface SourceOptions {
  fps: number
  /** Recorded-time offset; lets a restarted source continue the session clock. */
  startAt?: number
  /** ± fraction applied to each frame interval. */
  jitter: number
  /** Deterministic seed so two runs at the same fps behave the same. */
  seed: number
  /** Called once per emitted frame, in recorded-time order. */
  onFrame: (frame: SourceFrame) => void
  /** Called when recorded time advances even if no frame is emitted (UI clock). */
  onClock?: (recordedTime: number) => void
}

/**
 * Local picture source. Recorded time is derived from the clock, never from a
 * frame counter, so dropped frames and jitter cannot inflate a duration.
 */
export class FrameSource {
  private opts: SourceOptions
  private rng: () => number
  private frameNo = 0
  private startAt = 0
  private pendingSkip = 0
  private skippedSinceEmit = 0
  private nextDue = 0
  private activeMs = 0
  private runningSince: number | null = null
  private stopped = false
  private raf = 0

  constructor(opts: SourceOptions) {
    this.opts = opts
    this.startAt = Math.max(0, opts.startAt ?? 0)
    this.rng = makeRng(opts.seed)
  }

  get isRunning(): boolean {
    return this.runningSince !== null && !this.stopped
  }

  get isStopped(): boolean {
    return this.stopped
  }

  /** Recorded time in seconds at the last evaluated instant. */
  now(): number {
    let elapsed = this.activeMs
    if (this.runningSince !== null) elapsed += performance.now() - this.runningSince
    return this.startAt + elapsed / 1000
  }

  start(): void {
    if (this.stopped || this.runningSince !== null) return
    this.runningSince = performance.now()
    // Rebase after a pause instead of replaying the whole paused gap in a burst.
    const due = this.now()
    if (this.nextDue < due - 2 / this.opts.fps) this.nextDue = due
    this.tick()
  }

  pause(): void {
    if (this.runningSince === null) return
    this.activeMs += performance.now() - this.runningSince
    this.runningSince = null
    cancelAnimationFrame(this.raf)
    this.raf = 0
    this.opts.onClock?.(this.now())
  }

  stop(): void {
    if (this.stopped) return
    this.pause()
    this.stopped = true
    this.opts.onClock?.(this.now())
  }

  setFps(fps: number): void {
    this.opts.fps = fps
    this.rng = makeRng(this.opts.seed)
  }

  setJitter(jitter: number): void {
    this.opts.jitter = jitter
  }

  /** Frames still owed as a manufactured hole (for the UI). */
  get pendingDrops(): number {
    return this.pendingSkip
  }

  /** Manufacture a hole: the next `n` scheduled slots emit nothing. */
  dropFrames(n: number): void {
    this.pendingSkip += Math.max(0, Math.floor(n))
  }

  private interval(): number {
    const base = 1 / this.opts.fps
    if (this.opts.jitter <= 0) return base
    const delta = (this.rng() * 2 - 1) * this.opts.jitter
    return Math.max(base * 0.25, base * (1 + delta))
  }

  private tick = (): void => {
    if (this.runningSince === null) return
    const now = this.now()
    this.opts.onClock?.(now)

    // Emit at most a small burst so a stalled tab doesn't replay minutes at once.
    let guard = 0
    while (this.nextDue <= now && guard++ < 64) {
      // Each frame is stamped with the slot it belongs to, never with the shared
      // loop clock: a burst of catch-up frames must keep strictly increasing
      // recorded times or holes and durations would collapse to zero.
      const slot = this.nextDue
      this.nextDue += this.interval()
      if (this.pendingSkip > 0) {
        this.pendingSkip -= 1
        this.frameNo += 1
        this.skippedSinceEmit += 1
        continue
      }
      this.frameNo += 1
      const frame: SourceFrame = {
        frameNo: this.frameNo,
        t: slot,
        gapBefore: this.skippedSinceEmit,
        capturedAt: performance.now(),
      }
      this.skippedSinceEmit = 0
      this.opts.onFrame(frame)
    }
    this.raf = requestAnimationFrame(this.tick)
  }
}
