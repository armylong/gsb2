import { describe, expect, it } from 'vitest'
import { FrameRing } from './ring'
import { manifestToTrack } from './tracks'

const FPS = 24
const FD = 1 / FPS

describe('ring retention is time based', () => {
  it('holds far more frames when the source runs fast, within the same seconds', () => {
    const ring = new FrameRing(4)
    ring.setNominalFps(48)
    for (let i = 0; i <= 48 * 3; i += 1) {
      ring.push({ frameNo: i + 1, t: i / 48, gapBefore: 0, capturedAt: 0 })
    }
    // Three seconds at 48fps is 144 frames — more than 4s × the configured 24fps.
    expect(ring.snapshot().length).toBe(145)
    expect(ring.stats().span).toBeCloseTo(3, 5)
  })

  it('shrinks in frames but not in time when a hole eats part of the window', () => {
    const ring = new FrameRing(4)
    ring.setNominalFps(FPS)
    let t = -3
    let no = 0
    // 6 seconds of frames; a 2-second hole at t≈1.
    for (let i = 0; i < 6 * FPS; i += 1) {
      t += FD
      no += 1
      if (t > 1 && t < 3) {
        t = 3
        ring.push({ frameNo: no, t, gapBefore: 40, capturedAt: 0 })
        continue
      }
      ring.push({ frameNo: no, t, gapBefore: 0, capturedAt: 0 })
    }
    const stats = ring.stats()
    // Window still represents (nearly) four recorded seconds, but holds fewer frames.
    expect(stats.span).toBeGreaterThan(3.5)
    expect(stats.span).toBeLessThanOrEqual(4.1)
    expect(stats.count).toBeLessThan(4 * FPS)
  })

  it('keeps its span target when fps changes', () => {
    const ring = new FrameRing(3)
    ring.setNominalFps(12)
    for (let i = 0; i < 120; i += 1) {
      ring.push({ frameNo: i + 1, t: i / 12, gapBefore: 0, capturedAt: 0 })
    }
    const stats = ring.stats()
    expect(stats.span).toBeLessThanOrEqual(3 + 1 / 12)
    expect(ring.snapshot().length).toBeLessThanOrEqual(3 * 12 + 1)
  })
})

describe('review readout over a hole', () => {
  const track = manifestToTrack(
    {
      format: 'framewatch-manifest',
      version: 1,
      clipId: 't',
      markAt: 2,
      requestedStart: 0,
      requestedEnd: 4,
      frameDuration: FD,
      frames: [
        { frameNo: 1, t: 0, offset: 0, gapBefore: 0 },
        { frameNo: 2, t: FD, offset: FD, gapBefore: 0 },
        { frameNo: 5, t: 2.5, offset: 2.5, gapBefore: 2 },
        { frameNo: 6, t: 2.5 + FD, offset: 2.5 + FD, gapBefore: 0 },
      ],
      gaps: [],
    },
    'test',
  )

  function locate(abs: number) {
    let prev = null as null | (typeof track.frames)[number]
    let next = null as null | (typeof track.frames)[number]
    for (const f of track.frames) {
      if (f.t <= abs + 1e-9) prev = f
      else {
        next = f
        break
      }
    }
    // Mirrors useReview: only the interval around the cursor can be a hole.
    const inGap = prev && next ? next.t - prev.t > FD * 1.5 && abs >= prev.t : false
    return { prev, next, inGap }
  }

  it('flags the hole and still names the frame actually returned', () => {
    const at = locate(1.5)
    expect(at.inGap).toBe(true)
    expect(at.prev!.frameNo).toBe(2)
    expect(at.next!.frameNo).toBe(5)
    expect(at.prev!.t).toBeCloseTo(FD, 6)
  })

  it('does not flag ordinary inter-frame spacing as a hole', () => {
    // Between two normally spaced frames the cursor is between frames, not in a hole.
    expect(locate(2.5 + FD * 0.4).inGap).toBe(false)
    // Right after the first frame, before the hole starts, it still reads as a
    // hole only when the *next* frame is genuinely far away — which it is here.
    expect(locate(FD + 1e-6).inGap).toBe(true)
  })
})
