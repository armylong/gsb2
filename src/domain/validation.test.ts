import { describe, expect, it } from 'vitest'
import { findAllConflicts, findThreadConflicts } from './validation'
import { presetRunningStitch, presetTwoThreads } from './presets'
import type { Stitch } from './types'

function s(holeId: number, dir: 'down' | 'up'): Stitch {
  return { id: `s-${holeId}-${dir}-${Math.random()}`, holeId, dir }
}

describe('冲突检测', () => {
  it('严格交替的走线没有冲突', () => {
    const ok = [s(1, 'down'), s(2, 'up'), s(3, 'down'), s(4, 'up')]
    expect(findThreadConflicts('t', ok)).toHaveLength(0)
  })

  it('相邻同向针被标为衔接冲突,且定位在两针边界', () => {
    const bad = [s(1, 'down'), s(2, 'up'), s(3, 'up'), s(4, 'down')]
    const conflicts = findThreadConflicts('t', bad)
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0].index).toBe(1)
    expect(conflicts[0].message).toContain('正面')
  })

  it('down→down 报告反面冲突', () => {
    const bad = [s(1, 'down'), s(2, 'down')]
    expect(findThreadConflicts('t', bad)[0].message).toContain('反面')
  })

  it('练习一无冲突,练习二恰好一处待修冲突', () => {
    expect(findAllConflicts(presetRunningStitch())).toHaveLength(0)
    const two = presetTwoThreads()
    const all = findAllConflicts(two)
    expect(all).toHaveLength(1)
    expect(all[0].threadId).toBe('t-blue')
  })
})
