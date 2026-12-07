import type { Clip, Coverage, Gap } from './types'

export interface CoverageInput {
  frames: readonly { frameNo: number; t: number; gapBefore?: number }[]
  requestedStart: number
  requestedEnd: number
  nominalFps: number
}

/**
 * Coverage of the *requested* span, derived from recorded timestamps only.
 *
 * Never `frameCount × frameDuration`: a jittered or lossy source would then
 * claim a duration it never recorded. The span is the requested end minus the
 * requested start; a frame covers one nominal interval past its timestamp,
 * with a tolerance of 2.5 intervals so ±jitter does not masquerade as holes.
 * Explicit source drops (gapBefore) always count as a hole regardless of size.
 */
const TOLERANCE = 2.5

export function coverageOf(input: CoverageInput): Coverage {
  const frameDur = 1 / Math.max(1, input.nominalFps)
  const reqStart = input.requestedStart
  const reqEnd = Math.max(reqStart, input.requestedEnd)
  const requestedSpan = reqEnd - reqStart
  const frames = input.frames.filter((f) => f.t >= reqStart - 1e-9 && f.t <= reqEnd + 1e-9)

  if (!frames.length) {
    const whole = requestedSpan > 0
      ? { start: reqStart, end: reqEnd, duration: requestedSpan, nextFrameNo: null, prevFrameNo: null, skippedFrames: 0 }
      : null
    return {
      requestedSpan,
      covered: 0,
      headMissing: requestedSpan,
      tailMissing: 0,
      internalGapTotal: 0,
      frameCount: 0,
      firstT: null,
      lastT: null,
      firstFrameNo: null,
      lastFrameNo: null,
      gaps: whole ? [whole] : [],
      largestGap: whole,
    }
  }

  const first = frames[0]!
  const last = frames[frames.length - 1]!
  // A request boundary almost always falls between two frames: a shortfall under
  // one frame interval is a sampling edge, not missing content.
  const edge = frameDur * 1.5
  const headRaw = Math.max(0, first.t - reqStart)
  const headMissing = headRaw < edge ? 0 : headRaw
  const lastCover = Math.min(reqEnd, last.t + frameDur)
  const tailRaw = Math.max(0, reqEnd - lastCover)
  const tailMissing = tailRaw < edge ? 0 : tailRaw

  const gaps: Gap[] = []
  let internalGapTotal = 0
  for (let i = 1; i < frames.length; i += 1) {
    const a = frames[i - 1]!
    const b = frames[i]!
    const dt = b.t - a.t
    const deliberate = (b.gapBefore ?? 0) > 0
    if (deliberate || dt > frameDur * TOLERANCE) {
      const start = Math.min(reqEnd, a.t + frameDur)
      const end = Math.min(reqEnd, b.t)
      if (end > start + 1e-9) {
        const duration = end - start
        gaps.push({
          start,
          end,
          duration,
          nextFrameNo: b.frameNo,
          prevFrameNo: a.frameNo,
          skippedFrames: deliberate ? b.gapBefore! : Math.max(1, Math.round(dt / frameDur) - 1),
        })
        internalGapTotal += duration
      }
    }
  }

  // Unified gap list in requested-span coordinates for the timeline strip.
  const headGap: Gap | null = headMissing > 1e-9
    ? { start: reqStart, end: first.t, duration: headMissing, nextFrameNo: first.frameNo, prevFrameNo: null, skippedFrames: 0 }
    : null
  const tailGap: Gap | null = tailMissing > 1e-9
    ? { start: lastCover, end: reqEnd, duration: tailMissing, nextFrameNo: null, prevFrameNo: last.frameNo, skippedFrames: 0 }
    : null
  const allGaps = [...(headGap ? [headGap] : []), ...gaps, ...(tailGap ? [tailGap] : [])]

  let largestGap: Gap | null = null
  for (const g of allGaps) if (!largestGap || g.duration > largestGap.duration) largestGap = g

  const covered = Math.max(0, requestedSpan - headMissing - tailMissing - internalGapTotal)

  return {
    requestedSpan,
    covered,
    headMissing,
    tailMissing,
    internalGapTotal,
    frameCount: frames.length,
    firstT: first.t,
    lastT: last.t,
    firstFrameNo: first.frameNo,
    lastFrameNo: last.frameNo,
    gaps: allGaps,
    largestGap,
  }
}

/** Convenience for a materialized clip (frozen pre-roll + collected post-roll). */
export function clipCoverage(clip: Clip): Coverage {
  return coverageOf({
    frames: clip.frames,
    requestedStart: clip.requestedStart,
    requestedEnd: clip.requestedEnd,
    nominalFps: clip.nominalFps,
  })
}
