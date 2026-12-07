import type { Clip, ClipEndReason, Coverage, SourceFrame } from './types'
import { clipCoverage } from './coverage'

export interface CreateClipInput {
  frames: SourceFrame[]
  markAt: number
  before: number
  after: number
  nominalFps: number
}

let seq = 0
let colorSeq = 0

/**
 * Clips are independent records. Overlap is allowed and each clip owns a
 * private frame copy (never a slice of the ring), so evicting the ring or
 * deleting a neighbouring clip can never shorten another clip's coverage.
 *
 * `status` tracks the collection run only: did the post-mark duration elapse.
 * What the clip actually contains is always derived in `coverage()`.
 */
export class ClipStore {
  private clips: Clip[] = []

  list(): readonly Clip[] {
    return this.clips
  }

  get(id: string): Clip | undefined {
    return this.clips.find((c) => c.id === id)
  }

  create(input: CreateClipInput): Clip {
    const requestedStart = input.markAt - input.before
    const requestedEnd = input.markAt + input.after
    const clip: Clip = {
      id: `clip-${++seq}-${Date.now().toString(36)}`,
      colorIndex: colorSeq++ % 8,
      markAt: input.markAt,
      before: input.before,
      after: input.after,
      requestedStart,
      requestedEnd,
      frames: input.frames.map((f) => ({ ...f })),
      status: 'collecting',
      createdAt: Date.now(),
      nominalFps: input.nominalFps,
    }
    this.clips.unshift(clip)
    return clip
  }

  /** Append post-mark frames; duplicate times and frames past requestedEnd drop. */
  append(id: string, frames: readonly SourceFrame[]): void {
    const clip = this.get(id)
    if (!clip || clip.status !== 'collecting') return
    let lastT = clip.frames.length ? clip.frames[clip.frames.length - 1]!.t : clip.requestedStart
    for (const f of frames) {
      if (f.t <= clip.markAt || f.t > clip.requestedEnd + 1e-9 || f.t <= lastT) continue
      clip.frames.push({ ...f })
      lastT = f.t
    }
  }

  finish(id: string, reason: ClipEndReason): Clip | undefined {
    const clip = this.get(id)
    if (!clip || clip.status !== 'collecting') return clip
    clip.status = reason === 'reached-mark-end' ? 'complete' : 'truncated'
    clip.endedAt = Date.now()
    clip.endReason = reason
    return clip
  }

  remove(id: string): void {
    this.clips = this.clips.filter((c) => c.id !== id)
  }

  collecting(): Clip[] {
    return this.clips.filter((c) => c.status === 'collecting')
  }

  /** Completion progress of the post-mark window against recorded time. */
  progress(clip: Clip): number {
    if (clip.requestedEnd <= clip.requestedStart) return 1
    const last = clip.frames.length ? clip.frames[clip.frames.length - 1]!.t : clip.requestedStart
    const reached = Math.max(last + 1 / clip.nominalFps, clip.markAt)
    return Math.max(0, Math.min(1, (reached - clip.markAt) / (clip.requestedEnd - clip.markAt)))
  }
}

export function coverageOfClip(clip: Clip): Coverage {
  return clipCoverage(clip)
}

export const CLIP_COLORS = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#0ca30c', '#9085e9', '#e66767'] as const
