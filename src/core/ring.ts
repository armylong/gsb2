import type { Gap, SourceFrame } from './types'

export interface RingStats {
  /** Frames currently held by the ring. */
  count: number
  oldestT: number | null
  newestT: number | null
  /** Effective recorded span the ring actually covers (newest - oldest). */
  span: number
  /** Duration of the largest inter-frame interval inside the window. */
  maxInterval: number
  /** Number of inter-frame intervals that exceed the jitter tolerance. */
  gapCount: number
  /** How much recorded time was evicted since the source started. */
  evicted: number
}

/**
 * Time-bounded buffer of recent frames.
 *
 * Capacity is configured in seconds and enforced against *recorded time*, never
 * frame count: if the source jitters or drops frames, the window shrinks in
 * frames but still represents the same wall-clock duration. Frames pushed out
 * the back are deleted; clips hold deep copies and are unaffected.
 */
export class FrameRing {
  private frames: SourceFrame[] = []
  private gaps: Gap[] = []
  private retention: number
  private evictedT = 0
  private fpsForGaps = 24

  constructor(retentionSeconds: number) {
    this.retention = Math.max(1, retentionSeconds)
  }

  get retentionSeconds(): number {
    return this.retention
  }

  /** Source rate used only to tell jitter from a real hole in stats. */
  setNominalFps(fps: number): void {
    this.fpsForGaps = Math.max(1, fps)
  }

  setRetention(seconds: number): void {
    this.retention = Math.max(1, seconds)
    this.trim(this.newestT)
  }

  clear(): void {
    this.frames = []
    this.gaps = []
    this.evictedT = 0
  }

  get newestT(): number {
    return this.frames.length ? this.frames[this.frames.length - 1]!.t : 0
  }

  get oldestT(): number | null {
    return this.frames.length ? this.frames[0]!.t : null
  }

  push(frame: SourceFrame): void {
    this.frames.push(frame)
    const prev = this.frames.length > 1 ? this.frames[this.frames.length - 2]! : null
    const dt = prev ? frame.t - prev.t : 0
    if (frame.gapBefore > 0 || dt > 1.5 / this.fpsForGaps) {
      this.gaps.push({
        start: prev ? prev.t + 1 / this.fpsForGaps : frame.t,
        end: frame.t,
        duration: prev ? Math.max(0, dt - 1 / this.fpsForGaps) : 0,
        nextFrameNo: frame.frameNo,
        prevFrameNo: prev ? prev.frameNo : null,
        skippedFrames: frame.gapBefore > 0 ? frame.gapBefore : Math.max(1, Math.round(dt * this.fpsForGaps) - 1),
      })
    }
    this.trim(frame.t)
  }

  /** Drop everything older than `newest - retention`. */
  trim(nowT: number | null): void {
    if (!this.frames.length) return
    const anchor = nowT ?? this.newestT
    const cutoff = anchor - this.retention
    let removed = 0
    while (removed < this.frames.length && this.frames[removed]!.t < cutoff) removed += 1
    if (!removed) return
    const lastRemoved = this.frames[removed - 1]!
    this.evictedT = Math.max(this.evictedT, lastRemoved.t)
    this.frames = this.frames.slice(removed)
    this.trimGaps()
  }

  private trimGaps(): void {
    const oldest = this.oldestT
    if (oldest === null) {
      this.gaps = []
      return
    }
    // A gap that ended before the oldest surviving frame is no longer in-window.
    this.gaps = this.gaps.filter((g) => g.end >= oldest)
  }

  /** Frames held now, shallow-ref (readers must not mutate). */
  snapshot(): readonly SourceFrame[] {
    return this.frames
  }

  /** Deep copy for a clip: eviction must never take a marked frame with it. */
  snapshotCopy(): SourceFrame[] {
    return this.frames.map((f) => ({ ...f }))
  }

  /** Copy of frames with `t >= from`, suitable for a pre-roll. */
  copyFrom(from: number): SourceFrame[] {
    const out: SourceFrame[] = []
    for (const f of this.frames) if (f.t >= from) out.push({ ...f })
    return out
  }

  framesBetween(from: number, to: number): SourceFrame[] {
    return this.frames.filter((f) => f.t >= from && f.t <= to)
  }

  gapsBetween(from: number, to: number): Gap[] {
    return this.gaps
      .filter((g) => g.end >= from && g.start <= to)
      .map((g) => ({
        ...g,
        start: Math.max(g.start, from),
        end: Math.min(g.end, to),
        duration: Math.min(g.end, to) - Math.max(g.start, from),
      }))
  }

  allGaps(): readonly Gap[] {
    return this.gaps
  }

  stats(): RingStats {
    if (!this.frames.length) {
      return { count: 0, oldestT: null, newestT: null, span: 0, maxInterval: 0, gapCount: 0, evicted: this.evictedT }
    }
    const oldest = this.frames[0]!.t
    const newest = this.frames[this.frames.length - 1]!.t
    const frameDur = 1 / Math.max(1, this.fpsForGaps)
    let maxInterval = 0
    let gapCount = 0
    for (let i = 1; i < this.frames.length; i += 1) {
      const dt = this.frames[i]!.t - this.frames[i - 1]!.t
      if (dt > maxInterval) maxInterval = dt
      if (this.frames[i]!.gapBefore > 0 || dt > frameDur * 2.5) gapCount += 1
    }
    return {
      count: this.frames.length,
      oldestT: oldest,
      newestT: newest,
      span: newest - oldest,
      maxInterval,
      gapCount,
      evicted: this.evictedT,
    }
  }
}
