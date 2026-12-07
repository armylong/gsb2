import { describe, expect, it } from 'vitest'
import { ClipStore } from './clipStore'
import { clipToFrameList, clipToManifest, parseManifest, manifestToTrack } from './tracks'

const FPS = 24

function makeClip() {
  const store = new ClipStore()
  // A real hole: after frame 61 the source skips two slots, so time jumps too.
  const frames = Array.from({ length: 121 }, (_, i) => ({
    frameNo: i === 60 ? 61 : i < 60 ? i + 1 : i + 3,
    t: i < 61 ? i / FPS : (i + 2) / FPS,
    gapBefore: i === 61 ? 2 : 0,
    capturedAt: 0,
  }))
  const clip = store.create({ frames, markAt: 3, before: 3, after: 2, nominalFps: FPS })
  store.append(clip.id, frames.filter((f) => f.t > 3))
  store.finish(clip.id, 'reached-mark-end')
  return clip
}

describe('frame list and manifest round-trip', () => {
  it('exports a readable TSV with one row per frame', () => {
    const clip = makeClip()
    const text = clipToFrameList(clip, 'C1')
    // The '# 列:' comment names the columns; every non-comment line is a frame.
    const dataRows = text.split('\n').filter((l) => l && !l.startsWith('#'))
    expect(dataRows.length).toBe(121)
    expect(dataRows[0]).toMatch(/^1\t1\t/)
    expect(text).toContain('frameNo\t原时间(s)')
    expect(text.split('\n')[1]).toContain('clipId')
  })

  it('parses its own TSV export back into the same sequence, gaps included', () => {
    const clip = makeClip()
    const res = parseManifest(clipToFrameList(clip, 'C1'))
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const track = manifestToTrack(res.manifest, 'TSV')
    expect(track.frames.length).toBe(121)
    expect(track.frames[0]!.t).toBeCloseTo(0, 6)
    expect(track.frames[0]!.frameNo).toBe(1)
    const gap = track.gaps.find((g) => g.duration > 0.001)
    expect(gap).toBeDefined()
    expect(gap!.skippedFrames).toBe(2)
  })

  it('parses JSON exports back into the same sequence', () => {
    const clip = makeClip()
    const res = parseManifest(JSON.stringify(clipToManifest(clip, 'C1')))
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const track = manifestToTrack(res.manifest, 'JSON')
    expect(track.frames.length).toBe(121)
    expect(track.markAt).toBeCloseTo(3, 6)
    expect(track.origin).toBeCloseTo(0, 6)
    expect(track.end).toBeCloseTo(5, 6)
  })

  it('rejects malformed input with a readable message', () => {
    const res = parseManifest('not json at all')
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.error.length).toBeGreaterThan(0)
  })

  it('keeps the requested span even when a clip is truncated', () => {
    const store = new ClipStore()
    const clip = store.create({ frames: [], markAt: 3, before: 3, after: 2, nominalFps: FPS })
    store.append(clip.id, [{ frameNo: 1, t: 4, gapBefore: 0, capturedAt: 0 }])
    store.finish(clip.id, 'source-stopped')
    const track = manifestToTrack(clipToManifest(clip, 'C1'), 'trunc')
    expect(track.end).toBeCloseTo(5, 6)
    expect(track.frames.length).toBe(1)
    expect(track.headMissing).toBeGreaterThan(0)
    expect(track.tailMissing).toBeGreaterThan(0)
  })
})
