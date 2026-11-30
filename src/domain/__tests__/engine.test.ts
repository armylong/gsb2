import { describe, expect, it } from 'vitest'
import { RehearsalEngine, fmt } from '../engine'
import { cloneSample } from '../samples'
import type { Script } from '../types'
import { makeWall, play } from './helpers'

function engineWith(script: Script = cloneSample()): RehearsalEngine {
  return new RehearsalEngine({ script })
}

describe('pause and resume accounting', () => {
  it('keeps the accumulated clock and current-segment remaining time consistent across pause/resume', () => {
    const wall = makeWall()
    const engine = engineWith()
    engine.start(wall.now)

    // 10s in the first paragraph (estimate 120s), fed at 250ms frames
    play(engine, wall, 10_000)
    expect(engine.totalElapsedMs).toBe(10_000)
    expect(engine.currentRemainingMs).toBe(110_000)

    engine.pause(wall.now)
    expect(engine.totalElapsedMs).toBe(10_000)

    // While paused, wall time passes. It must be ignored entirely.
    wall.now += 60_000
    engine.tick(wall.now)
    expect(engine.totalElapsedMs).toBe(10_000)
    expect(engine.currentRemainingMs).toBe(110_000)

    engine.resume(wall.now)
    play(engine, wall, 5_000)

    expect(engine.totalElapsedMs).toBe(15_000)
    expect(engine.currentRemainingMs).toBe(105_000)
    // Invariant: total == sum(per-segment spend), and current spend + remaining == estimate.
    const total = Object.values(engine.segmentSpentMs).reduce((a, b) => a + b, 0)
    expect(total).toBe(engine.totalElapsedMs)
    expect(engine.currentSpentMs + engine.currentRemainingMs).toBe(120_000)
  })

  it('does not accrue time after the rehearsal ends', () => {
    const wall = makeWall()
    const engine = engineWith()
    engine.start(wall.now)
    play(engine, wall, 3_000)
    engine.end(wall.now)
    wall.now += 30_000
    engine.tick(wall.now)
    expect(engine.totalElapsedMs).toBe(3_000)
  })

  it('treats a background jump under steady clock as one clamped frame', () => {
    const wall = makeWall()
    const engine = engineWith()
    engine.start(wall.now)
    wall.now += 500
    engine.tick(wall.now)
    // Browser tab hidden for two minutes.
    wall.now += 120_000
    const result = engine.tick(wall.now)
    expect(result.jump).toBe(true)
    expect(result.acceptedMs).toBeLessThanOrEqual(1000)
    expect(result.ignoredMs).toBeGreaterThan(100_000)
    expect(engine.ignoredClockMs).toBeGreaterThan(100_000)
    expect(engine.totalElapsedMs).toBeLessThan(2_000)
    const jumpEvents = engine.events.filter((e) => e.type === 'clock-jump')
    expect(jumpEvents).toHaveLength(1)
  })

  it('counts the full gap under wall clock mode', () => {
    const wall = makeWall()
    const engine = engineWith()
    engine.clock = { ...engine.clock, mode: 'wall' }
    engine.start(wall.now)
    wall.now += 120_000
    engine.tick(wall.now)
    expect(engine.totalElapsedMs).toBe(120_000)
    expect(engine.countedJumpMs).toBe(120_000)
    expect(engine.ignoredClockMs).toBe(0)
  })
})

describe('restore after refresh', () => {
  it('restores position and accumulated time, reopening a running session as paused', () => {
    const wall = makeWall()
    const engine = engineWith()
    engine.start(wall.now)
    play(engine, wall, 20_000)
    engine.skipSegment(wall.now)
    play(engine, wall, 4_000)

    const snapshot = engine.snapshot()
    expect(snapshot.status).toBe('running')
    const restored = RehearsalEngine.fromSnapshot(snapshot)

    expect(restored.status).toBe('paused')
    expect(restored.currentIndex).toBe(engine.currentIndex)
    expect(restored.totalElapsedMs).toBe(engine.totalElapsedMs)
    expect(restored.currentRemainingMs).toBe(engine.currentRemainingMs)
    expect(restored.skipAudit).toHaveLength(1)

    // The gap between unload and restore must never be credited.
    wall.now += 10 * 60_000
    restored.resume(wall.now)
    play(restored, wall, 1_000)
    expect(restored.totalElapsedMs).toBe(engine.totalElapsedMs + 1_000)
    expect(restored.currentRemainingMs).toBe(engine.currentRemainingMs - 1_000)
  })
})

describe('navigation accounting', () => {
  it('rewinds one paragraph without losing already-spent time', () => {
    const wall = makeWall()
    const engine = engineWith()
    engine.start(wall.now)
    play(engine, wall, 30_000)
    engine.confirm(wall.now) // now in seg-question, spent 30s in seg-open
    play(engine, wall, 10_000)

    expect(engine.currentSegmentId()).toBe('seg-question')
    const before = engine.totalElapsedMs
    engine.rewindSegment(wall.now)
    expect(engine.currentSegmentId()).toBe('seg-open')
    expect(engine.totalElapsedMs).toBe(before)
    // Revisiting: seg-open still holds its 30s.
    expect(engine.currentSpentMs).toBe(30_000)
    expect(engine.currentRemainingMs).toBe(90_000)
    expect(engine.rewindAudit).toHaveLength(1)
    expect(engine.rewindAudit[0].toTitle).toBe('开场｜先让大家坐稳')

    play(engine, wall, 5_000)
    expect(engine.totalElapsedMs).toBe(before + 5_000)
    expect(engine.currentRemainingMs).toBe(85_000)
  })

  it('jumps to another speaker and records the skipped stretch in the audit', () => {
    const wall = makeWall()
    const engine = engineWith()
    engine.start(wall.now)
    play(engine, wall, 5_000)
    engine.jumpToSpeaker('sp-zhou', wall.now)
    expect(engine.currentSegmentId()).toBe('seg-case')
    expect(engine.totalElapsedMs).toBe(5_000)
    expect(engine.skipAudit.at(-1)?.reason).toBe('jump-speaker')

    const report = engine.buildReport(wall.now)
    expect(report.skipAudit.length).toBeGreaterThan(0)
    const skippedRows = report.rows.filter((r) => r.outcome === 'not-visited')
    expect(skippedRows.map((r) => r.id)).toContain('seg-question')
  })

  it('jumps to the next speaker rather than their first paragraph only', () => {
    const wall = makeWall()
    const engine = engineWith()
    engine.start(wall.now)
    play(engine, wall, 2_000)
    engine.jumpToNextSpeaker(wall.now)
    // 周昱辰's first paragraph
    expect(engine.currentSegmentId()).toBe('seg-case')
    // Jump again wraps back to 林知遥's first paragraph
    engine.jumpToNextSpeaker(wall.now)
    expect(engine.currentSegmentId()).toBe('seg-open')
    // Total stays consistent and audits the skipped stretch
    expect(engine.totalElapsedMs).toBe(2_000)
    expect(engine.skipAudit.filter((a) => a.reason === 'jump-speaker')).toHaveLength(2)
  })

  it('auto-skips paragraphs marked 计划跳过 when running', () => {
    const wall = makeWall()
    const script = cloneSample()
    script.segments = script.segments.map((s) =>
      s.id === 'seg-pause' ? { ...s, advance: 'skip' as const } : s,
    )
    const engine = new RehearsalEngine({ script })
    engine.start(wall.now)
    engine.jumpToSegment('seg-pause', wall.now)
    const result = engine.advanceOverPlannedSkips(wall.now)
    expect(result.ok).toBe(true)
    expect(engine.currentSegmentId()).toBe('seg-case')
    const row = engine.buildReport(wall.now).rows.find((r) => r.id === 'seg-pause')!
    expect(row.outcome).toBe('omitted')
  })

  it('records skips and rewinds so the end report can be reconciled', () => {
    const wall = makeWall()
    const engine = engineWith()
    engine.start(wall.now)
    play(engine, wall, 3_000)
    engine.skipSegment(wall.now) // skip seg-open
    play(engine, wall, 8_000)
    engine.rewindSegment(wall.now) // back to seg-open
    play(engine, wall, 2_000)
    engine.end(wall.now)

    const report = engine.buildReport(wall.now)
    expect(report.skippedCount).toBe(1)
    expect(report.rewindCount).toBe(1)
    expect(report.skipAudit[0].segmentId).toBe('seg-open')
    expect(report.rewindAudit[0].fromSegmentId).toBe('seg-question')
    expect(report.rows.find((r) => r.id === 'seg-open')!.visits).toBe(2)
    // Report totals reconcile with the accumulated clock.
    expect(report.actualMs).toBe(engine.totalElapsedMs)
    expect(report.rows.reduce((a, r) => a + r.actualMs, 0)).toBe(report.actualMs)
  })

  it('auto-advances only paragraphs marked 接着播', () => {
    const wall = makeWall()
    const engine = engineWith()
    engine.start(wall.now)
    // seg-open is 等确认
    expect(engine.currentSegmentId()).toBe('seg-open')
    const blocked = engine.autoAdvance(wall.now)
    expect(blocked.ok).toBe(false)
    engine.confirm(wall.now)
    expect(engine.currentSegmentId()).toBe('seg-question')
    expect(engine.mode).toBe('auto')
    const advanced = engine.autoAdvance(wall.now)
    expect(advanced.ok).toBe(true)
    expect(engine.currentSegmentId()).toBe('seg-method')
    expect(engine.autoAdvances['seg-question']).toBe(1)
  })

  it('ends the rehearsal when advancing past the last paragraph', () => {
    const wall = makeWall()
    const engine = engineWith()
    engine.start(wall.now)
    engine.jumpToSegment('seg-close', wall.now)
    expect(engine.currentSegmentId()).toBe('seg-close')
    engine.confirm(wall.now)
    expect(engine.status).toBe('ended')
    expect(engine.currentSegmentId()).toBe('seg-close')
  })
})

describe('fmt', () => {
  it('formats durations', () => {
    expect(fmt(0)).toBe('0:00')
    expect(fmt(65_000)).toBe('1:05')
    expect(fmt(-5)).toBe('0:00')
  })
})
