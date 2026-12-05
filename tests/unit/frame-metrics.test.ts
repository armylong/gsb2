import { describe, expect, it } from 'vitest'
import { HeightSettler, clampHeight, normalizeRange } from '../../src/frame-metrics'

const range = { minHeight: 200, maxHeight: 600 }

describe('clampHeight / normalizeRange', () => {
  it('clamps into the visible range', () => {
    expect(clampHeight(120, range)).toBe(200)
    expect(clampHeight(480, range)).toBe(480)
    expect(clampHeight(900, range)).toBe(600)
  })

  it('turns a contradictory range into the hard cap', () => {
    expect(normalizeRange(600, 300)).toEqual({ minHeight: 300, maxHeight: 300 })
  })

  it('rejects non-finite values instead of producing NaN heights', () => {
    expect(clampHeight(Number.NaN, range)).toBe(200)
    expect(clampHeight(Number.POSITIVE_INFINITY, range)).toBe(600)
  })
})

describe('HeightSettler', () => {
  const options = { ...range, settleMs: 100, tolerance: 2 }

  it('adopts the first report immediately', () => {
    const settler = new HeightSettler(options)
    expect(settler.value).toBeNull()
    const result = settler.report(320, 0)
    expect(result.commit).toBe(320)
    expect(settler.value).toBe(320)
  })

  it('does not adopt a changed height until it has stayed stable', () => {
    const settler = new HeightSettler(options)
    settler.report(320, 0)
    const early = settler.report(480, 10)
    expect(early.commit).toBeNull()
    expect(early.pending).toBe(true)

    const later = settler.report(480, 120)
    expect(later.commit).toBe(480)
    expect(settler.value).toBe(480)
  })

  it('keeps the adopted height when reports flap between two values', () => {
    const settler = new HeightSettler(options)
    settler.report(320, 0)
    let adopted = 320
    for (let t = 10; t <= 400; t += 10) {
      const value = t % 20 === 0 ? 560 : 520
      const result = settler.report(value, t)
      if (result.commit !== null) adopted = result.commit
    }
    expect(adopted).toBe(320)
    expect(settler.value).toBe(320)
  })

  it('flags a report that exceeds the max height but clamps it', () => {
    const settler = new HeightSettler(options)
    settler.report(320, 0)
    const result = settler.report(900, 10)
    expect(result.exceededMax).toBe(true)
    expect(result.clamped).toBe(600)
    expect(result.commit).toBeNull()
    expect(settler.report(900, 200).commit).toBe(600)
  })

  it('a new report cancels the pending one', () => {
    const settler = new HeightSettler(options)
    settler.report(320, 0)
    settler.report(480, 10)
    // Different value arrives before the first settles; the 480 pending dies.
    settler.report(420, 60)
    expect(settler.pendingHeight).toBe(420)
    expect(settler.pendingDeadline).toBe(160)
    expect(settler.report(420, 160).commit).toBe(420)
  })

  it('reports a pending deadline for scheduling the flush', () => {
    const settler = new HeightSettler(options)
    settler.report(320, 0)
    settler.report(480, 10)
    expect(settler.pendingDeadline).toBe(110)
    expect(settler.pendingHeight).toBe(480)
  })

  it('reconfiguring with a smaller max clamps the committed height', () => {
    const settler = new HeightSettler({ ...range, maxHeight: 700, settleMs: 100, tolerance: 2 })
    settler.report(680, 0)
    settler.reconfigure({ ...range, maxHeight: 600, settleMs: 100, tolerance: 2 })
    expect(settler.value).toBe(600)
  })

  it('reset clears the pending value', () => {
    const settler = new HeightSettler(options)
    settler.report(320, 0)
    settler.report(480, 10)
    settler.reset(null)
    expect(settler.value).toBeNull()
    expect(settler.pendingHeight).toBeNull()
    expect(settler.report(410, 30).commit).toBe(410)
  })
})
