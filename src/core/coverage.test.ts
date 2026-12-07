import { describe, expect, it } from 'vitest'
import { coverageOf } from './coverage'
import { ClipStore } from './clipStore'

const FPS = 24
const FD = 1 / FPS

function frames(from: number, to: number, step = FD, gapAt?: number, gapFrames = 0) {
  const out: { frameNo: number; t: number; gapBefore: number; capturedAt: number }[] = []
  let t = from
  let no = 1
  let pending = 0
  while (t <= to + 1e-9) {
    out.push({ frameNo: no++, t, gapBefore: pending, capturedAt: 0 })
    pending = 0
    t += step
    if (gapAt !== undefined && Math.abs(t - gapAt) < 1e-6) {
      pending = gapFrames
      t += gapFrames * step
    }
  }
  return out
}

describe('coverage uses recorded time, not frame count', () => {
  it('reports full coverage when the requested span is filled', () => {
    const cov = coverageOf({ frames: frames(0, 5), requestedStart: 0, requestedEnd: 5, nominalFps: FPS })
    expect(cov.covered).toBeCloseTo(5, 2)
    expect(cov.headMissing).toBe(0)
    expect(cov.tailMissing).toBe(0)
    expect(cov.internalGapTotal).toBe(0)
  })

  it('does not inflate duration when frames are jittered', () => {
    const jittered = frames(0, 5).map((f, i) => ({ ...f, t: i === 0 ? 0 : f.t + (i % 3 === 0 ? 0.008 : -0.004) }))
    const cov = coverageOf({ frames: jittered, requestedStart: 0, requestedEnd: 5, nominalFps: FPS })
    expect(cov.covered).toBeLessThanOrEqual(5 + 1e-6)
    expect(cov.internalGapTotal).toBe(0)
  })

  it('separates startup shortfall from tail shortfall', () => {
    const cov = coverageOf({ frames: frames(2, 4), requestedStart: 0, requestedEnd: 5, nominalFps: FPS })
    expect(cov.headMissing).toBeCloseTo(2, 2)
    expect(cov.tailMissing).toBeCloseTo(1 - FD, 2)
    expect(cov.covered).toBeCloseTo(4 - 2 + FD, 2)
  })

  it('counts a deliberate hole inside the window', () => {
    const cov = coverageOf({
      frames: frames(0, 5, FD, 2.5, 3),
      requestedStart: 0,
      requestedEnd: 5,
      nominalFps: FPS,
    })
    expect(cov.internalGapTotal).toBeCloseTo(3 * FD, 6)
    expect(cov.gaps.length).toBe(1)
    expect(cov.gaps[0]!.skippedFrames).toBe(3)
    expect(cov.covered).toBeLessThan(5)
  })

  it('ignores a sub-frame sampling edge at the boundaries', () => {
    const cov = coverageOf({ frames: frames(FD, 5), requestedStart: 0, requestedEnd: 5, nominalFps: FPS })
    expect(cov.headMissing).toBe(0)
    // Frame times run FD..~5, so the span is genuinely covered even though the
    // very first requested instant has no frame exactly on it.
    expect(cov.covered).toBeCloseTo(5, 2)
  })
})

describe('clip store', () => {
  it('keeps overlapping clips independent when one is removed', () => {
    const store = new ClipStore()
    const shared = frames(0, 3)
    const a = store.create({ frames: shared, markAt: 2, before: 2, after: 1, nominalFps: FPS })
    const b = store.create({ frames: shared, markAt: 2.2, before: 2, after: 1, nominalFps: FPS })
    store.remove(a.id)
    const survivor = store.get(b.id)!
    expect(survivor).toBeDefined()
    expect(survivor.frames.map((f) => f.frameNo)).toEqual(shared.map((f) => f.frameNo))
    expect(survivor.requestedStart).toBeCloseTo(0.2, 6)
  })

  it('copies pre-roll frames so later ring changes cannot affect a clip', () => {
    const store = new ClipStore()
    const source = frames(0, 3)
    const clip = store.create({ frames: source, markAt: 2, before: 2, after: 1, nominalFps: FPS })
    source[0]!.t = -999
    expect(clip.frames[0]!.t).toBe(0)
  })

  it('finishes as truncated when the source stops before the post-roll', () => {
    const store = new ClipStore()
    const clip = store.create({ frames: frames(0, 3), markAt: 2, before: 2, after: 2, nominalFps: FPS })
    store.finish(clip.id, 'source-stopped')
    expect(clip.status).toBe('truncated')
    expect(clip.endReason).toBe('source-stopped')
  })

  it('finishes complete only when the post-mark span actually arrived', () => {
    const store = new ClipStore()
    const clip = store.create({ frames: frames(0, 2), markAt: 2, before: 2, after: 1, nominalFps: FPS })
    store.append(clip.id, frames(2 + FD, 3 + FD))
    store.finish(clip.id, 'reached-mark-end')
    expect(clip.status).toBe('complete')
  })

  it('rejects frames beyond requestedEnd and duplicate timestamps', () => {
    const store = new ClipStore()
    const clip = store.create({ frames: frames(0, 2), markAt: 2, before: 2, after: 1, nominalFps: FPS })
    store.append(clip.id, [
      { frameNo: 999, t: 3.5, gapBefore: 0, capturedAt: 0 },
      { frameNo: 1000, t: 2.02, gapBefore: 0, capturedAt: 0 },
    ])
    expect(clip.frames.some((f) => f.frameNo === 999)).toBe(false)
    expect(clip.frames.filter((f) => Math.abs(f.t - 2.02) < 1e-9).length).toBe(1)
  })
})
