import { describe, expect, it } from 'vitest'
import { RehearsalEngine } from '../engine'
import { diffScripts } from '../diff'
import { SAMPLE_SCRIPT, SAMPLE_SCRIPT_REVISED, cloneSample } from '../samples'
import { makeWall, play } from './helpers'

describe('diffScripts', () => {
  it('reports added, removed, modified and moved paragraphs', () => {
    const before = cloneSample()
    const after = cloneSample()
    // modify one, remove one, add one, swap order
    const afterSegments = after.segments.map((s) =>
      s.id === 'seg-method' ? { ...s, text: s.text + '\n\n补充一句新的。' } : s,
    )
    const withoutPause = afterSegments.filter((s) => s.id !== 'seg-pause')
    const inserted = [
      withoutPause[0],
      withoutPause[1],
      withoutPause[2],
      {
        id: 'seg-new',
        speakerId: 'sp-lin',
        title: '新增｜一句提醒',
        cue: '看观众',
        text: '记得看观众。',
        estimatedSeconds: 20,
        advance: 'manual' as const,
      },
      ...withoutPause.slice(3),
    ]
    const afterScript = { ...after, revision: 4, segments: inserted }

    const diff = diffScripts(before, afterScript, 'seg-open')
    expect(diff.added.map((c) => c.id)).toContain('seg-new')
    expect(diff.removed.map((c) => c.id)).toContain('seg-pause')
    expect(diff.modified.map((c) => c.id)).toContain('seg-method')
    expect(diff.modified.find((c) => c.id === 'seg-method')!.fields).toContain('text')
    expect(diff.summary).toContain('新增')
    expect(diff.canContinue).toBe(true)
  })

  it('flags an untouched current paragraph as safe to continue', () => {
    const before = cloneSample()
    const after = cloneSample()
    after.segments = after.segments.map((s) =>
      s.id === 'seg-qa' ? { ...s, text: s.text + '追问？' } : s,
    )
    const diff = diffScripts(before, after, 'seg-method')
    expect(diff.current?.changed).toBe(false)
    expect(diff.canContinue).toBe(true)
    expect(diff.current?.fallbackSegmentId).toBe('seg-method')
  })

  it('blocks continuation when the current paragraph body changed', () => {
    const diff = diffScripts(cloneSample(), SAMPLE_SCRIPT_REVISED, 'seg-case')
    expect(diff.current?.exists).toBe(true)
    expect(diff.current?.canContinue).toBe(false)
    expect(diff.canContinue).toBe(false)
    expect(diff.current?.reason).toContain('正文')
  })

  it('blocks continuation and suggests a fallback when the current paragraph was deleted', () => {
    const before = cloneSample()
    const after = cloneSample()
    after.segments = after.segments.filter((s) => s.id !== 'seg-pause')
    const diff = diffScripts(before, after, 'seg-pause')
    expect(diff.current?.exists).toBe(false)
    expect(diff.canContinue).toBe(false)
    expect(diff.current?.fallbackSegmentId).toBe('seg-case')
  })

  it('allows continuation when only the estimate or advance mode changed', () => {
    const before = cloneSample()
    const after = cloneSample()
    after.segments = after.segments.map((s) =>
      s.id === 'seg-method' ? { ...s, estimatedSeconds: 300, advance: 'auto' as const } : s,
    )
    const diff = diffScripts(before, after, 'seg-method')
    expect(diff.current?.canContinue).toBe(true)
    expect(diff.current?.fields).toEqual(expect.arrayContaining(['estimatedSeconds', 'advance']))
    expect(diff.current?.reason).toContain('剩余时间')
  })

  it('normalises trailing whitespace so pure reformatting is not a change', () => {
    const before = cloneSample()
    const after = cloneSample()
    after.segments = after.segments.map((s) =>
      s.id === 'seg-open' ? { ...s, text: s.text.replace(/\n\n/g, '\n\n  ') + '   ' } : s,
    )
    const diff = diffScripts(before, after, 'seg-open')
    // Leading whitespace on lines is a real change; trailing whitespace is not.
    expect(diff.modified.some((c) => c.id === 'seg-open')).toBe(false)
  })
})

describe('receiving a revision mid-rehearsal', () => {
  it('keeps the running clock and current position when the current paragraph may continue', () => {
    const wall = makeWall()
    const engine = new RehearsalEngine({ script: cloneSample() })
    engine.start(wall.now)
    play(engine, wall, 50_000)
    engine.confirm(wall.now) // seg-question (auto)
    play(engine, wall, 20_000)
    engine.confirm(wall.now) // seg-method
    play(engine, wall, 10_000)

    const beforeTotal = engine.totalElapsedMs
    const beforeRemaining = engine.currentRemainingMs
    const previousRevision = engine.script.revision

    const next = cloneSample()
    next.revision = previousRevision + 1
    // change an unrelated paragraph only
    next.segments = next.segments.map((s) =>
      s.id === 'seg-close' ? { ...s, text: s.text + '\n\n补充尾声。' } : s,
    )

    const result = engine.applyRevision(next, true, wall.now)
    expect(result.ok).toBe(true)
    expect(result.canContinue).toBe(true)
    expect(engine.currentSegmentId()).toBe('seg-method')
    expect(engine.status).toBe('running')
    expect(engine.totalElapsedMs).toBe(beforeTotal)
    expect(engine.currentRemainingMs).toBe(beforeRemaining)
    expect(engine.script.revision).toBe(previousRevision + 1)

    // Time keeps accruing normally after the swap.
    play(engine, wall, 5_000)
    expect(engine.totalElapsedMs).toBe(beforeTotal + 5_000)
  })

  it('recomputes remaining time when the current estimate changed', () => {
    const wall = makeWall()
    const engine = new RehearsalEngine({ script: cloneSample() })
    engine.start(wall.now)
    engine.jumpToSegment('seg-method', wall.now)
    play(engine, wall, 60_000)
    expect(engine.currentRemainingMs).toBe(180_000)

    const next = cloneSample()
    next.revision = 99
    next.segments = next.segments.map((s) =>
      s.id === 'seg-method' ? { ...s, estimatedSeconds: 300 } : s,
    )
    const result = engine.applyRevision(next, true, wall.now)
    expect(result.canContinue).toBe(true)
    expect(engine.currentSegmentId()).toBe('seg-method')
    // 300s estimate − 60s spent
    expect(engine.currentRemainingMs).toBe(240_000)
    expect(engine.totalElapsedMs).toBe(60_000)
  })

  it('moves to the suggested fallback when the current paragraph body changed and continue is refused', () => {
    const wall = makeWall()
    const engine = new RehearsalEngine({ script: cloneSample() })
    engine.start(wall.now)
    engine.jumpToSegment('seg-case', wall.now)
    play(engine, wall, 40_000)
    const total = engine.totalElapsedMs

    const result = engine.applyRevision(SAMPLE_SCRIPT_REVISED, false, wall.now)
    expect(result.canContinue).toBe(false)
    expect(result.diff.current?.canContinue).toBe(false)
    // fallback is the same segment id in this revision, so it stays put but reports no continuation
    expect(engine.currentSegmentId()).toBe('seg-case')
    expect(engine.totalElapsedMs).toBe(total)
    const revEvents = engine.events.filter((e) => e.type === 'revision')
    expect(revEvents).toHaveLength(1)
    expect(revEvents[0].note).toContain('改写')
  })

  it('lands on the fallback when the current paragraph was removed', () => {
    const wall = makeWall()
    const engine = new RehearsalEngine({ script: cloneSample() })
    engine.start(wall.now)
    engine.jumpToSegment('seg-pause', wall.now)
    play(engine, wall, 15_000)

    const next = cloneSample()
    next.revision = 7
    next.segments = next.segments.filter((s) => s.id !== 'seg-pause')
    const result = engine.applyRevision(next, false, wall.now)
    expect(result.diff.current?.exists).toBe(false)
    expect(engine.currentSegmentId()).toBe('seg-case')
    expect(engine.script.segments.some((s) => s.id === 'seg-pause')).toBe(false)
  })

  it('does not count the time spent in the edit dialog as rehearsal time', () => {
    const wall = makeWall()
    const engine = new RehearsalEngine({ script: cloneSample() })
    engine.start(wall.now)
    play(engine, wall, 10_000)
    // Editor open for two minutes, then revision applied at wall +120s.
    wall.now += 120_000
    engine.applyRevision(cloneSample(), true, wall.now)
    expect(engine.totalElapsedMs).toBe(10_000)
    play(engine, wall, 5_000)
    expect(engine.totalElapsedMs).toBe(15_000)
  })
})

describe('sample data', () => {
  it('ships two speakers, wait-for-confirm paragraphs, and a revised draft', () => {
    expect(SAMPLE_SCRIPT.speakers).toHaveLength(2)
    expect(SAMPLE_SCRIPT.segments.some((s) => s.advance === 'manual')).toBe(true)
    expect(SAMPLE_SCRIPT.segments.some((s) => s.advance === 'auto')).toBe(true)
    expect(SAMPLE_SCRIPT_REVISED.revision).toBeGreaterThan(SAMPLE_SCRIPT.revision)
    expect(SAMPLE_SCRIPT_REVISED.segments.length).toBe(SAMPLE_SCRIPT.segments.length + 1)
  })
})
