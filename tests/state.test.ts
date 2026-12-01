import { beforeEach, describe, expect, it } from 'vitest'
import {
  activePlan,
  applyPreset,
  conditionA,
  conditionsForTab,
  displayLegs,
  frozenPrefix,
  planA,
  resetAll,
  resumeFromFrozen,
  setAvoidSteps,
  setStart,
  startId,
  stops,
  toggleClosure,
  toggleStop,
  freezeAfterLeg,
} from '../src/state'

beforeEach(() => {
  resetAll()
})

describe('走查状态', () => {
  it('起点与必到站互斥', () => {
    setStart('gate')
    toggleStop('gate')
    expect(stops.value).not.toContain('gate')
  })

  it('切换起点时移除同名必到站', () => {
    toggleStop('hall')
    expect(stops.value).toContain('hall')
    setStart('hall')
    expect(startId.value).toBe('hall')
    expect(stops.value).not.toContain('hall')
  })

  it('冻结后临时改禁行, 已走过段保留原决策', () => {
    applyPreset('standard')
    expect(planA.value.found).toBe(true)
    const firstLeg = planA.value.legs[0]
    freezeAfterLeg(1)
    expect(frozenPrefix.value?.legs).toHaveLength(1)
    expect(frozenPrefix.value?.legs[0].edgeIds).toEqual(firstLeg.edgeIds)
    const beforeNote = frozenPrefix.value?.legs[0].frozenNote

    // 切一条与已走段无关的禁行, 冻结段不变
    toggleClosure('A', 'c-garden-pavilion')
    expect(frozenPrefix.value?.legs).toHaveLength(1)
    expect(frozenPrefix.value?.legs[0].edgeIds).toEqual(firstLeg.edgeIds)
    expect(frozenPrefix.value?.legs[0].frozenNote).toBe(beforeNote)
    expect(frozenPrefix.value?.startId).toBe(firstLeg.to)
    expect(frozenPrefix.value?.remainingStops).toEqual(stops.value.slice(1))
  })

  it('冻结后剩余段按新条件重算, 续算起点是实际位置', () => {
    applyPreset('standard')
    const firstLeg = planA.value.legs[0]
    freezeAfterLeg(1)
    setAvoidSteps('A', true)
    expect(activePlan.value.legs[0].from).toBe(firstLeg.to)
    // 冻结段仍排在前面
    expect(displayLegs.value[0].to).toBe(firstLeg.to)
  })

  it('取消定格后整段恢复重算', () => {
    applyPreset('standard')
    freezeAfterLeg(1)
    resumeFromFrozen()
    expect(frozenPrefix.value).toBeNull()
    expect(displayLegs.value[0].from).toBe(startId.value)
  })

  it('条件组 B 独立于 A', () => {
    applyPreset('compare')
    setAvoidSteps('B', true)
    expect(conditionsForTab('A').avoidSteps).toBe(false)
    expect(conditionsForTab('B').avoidSteps).toBe(true)
    expect(conditionA.value.avoidSteps).toBe(false)
  })

  it('预设会重置到可复现的条件', () => {
    applyPreset('blocked')
    expect(planA.value.found).toBe(false)
    expect(planA.value.firstUnreachableStop?.nodeId).toBe('pavilion')
    applyPreset('standard')
    expect(planA.value.found).toBe(true)
  })
})
