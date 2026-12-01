import { describe, expect, it } from 'vitest'
import { CLOSURES, GRAPH, emptyConditions } from '../src/lib/graph'
import { canTraverse, compareRoutes, planRoute, trialLeg } from '../src/lib/router'
import type { Conditions } from '../src/lib/types'

function withClosures(ids: string[], avoidSteps = false): Conditions {
  const c = emptyConditions()
  c.avoidSteps = avoidSteps
  for (const id of ids) c.closures[id] = true
  return c
}

function plan(conditions: Conditions, start: string, stops: string[]) {
  return planRoute({ graph: GRAPH, closures: CLOSURES, conditions, start, stops })
}

describe('基础寻路', () => {
  it('无限制时走最短路径', () => {
    const result = plan(emptyConditions(), 'gate', ['hall'])
    expect(result.found).toBe(true)
    expect(result.totalDistanceM).toBe(110 + 150 + 140)
    expect(result.legs[0].stepsList.map((s) => s.edgeId)).toEqual([
      'e-gate-elm',
      'e-elm-plaza',
      'e-plaza-hall',
    ])
  })

  it('必到站按给定顺序串起来', () => {
    const result = plan(emptyConditions(), 'gate', ['hall', 'school', 'pavilion'])
    expect(result.found).toBe(true)
    expect(result.legs).toHaveLength(3)
    expect(result.legs[0].to).toBe('hall')
    expect(result.legs[1].from).toBe('hall')
    expect(result.legs[2].to).toBe('pavilion')
  })
})

describe('台阶限制', () => {
  it('避开台阶后不再走石阶路', () => {
    const conditions = withClosures([], true)
    const result = plan(conditions, 'elm', ['stepBottom'])
    expect(result.found).toBe(true)
    const used = result.legs[0].edgeIds
    expect(used).not.toContain('e-elm-steptop')
    expect(used).not.toContain('e-steptop-stepbottom')
    expect(result.totalStepsM).toBe(0)
  })

  it('绕过台阶时说明为什么绕', () => {
    const conditions = withClosures([], true)
    const result = plan(conditions, 'elm', ['stepBottom'])
    expect(result.legs[0].detours.length).toBeGreaterThan(0)
    expect(result.legs[0].detours.some((d) => d.kind === 'steps')).toBe(true)
  })
})

describe('单行与单侧封路', () => {
  it('单行路段只能正向走', () => {
    const conditions = emptyConditions()
    expect(canTraverse(GRAPH, CLOSURES, conditions, 'e-market-school', 'forward')).toBe(true)
    expect(canTraverse(GRAPH, CLOSURES, conditions, 'e-market-school', 'backward')).toBe(false)
  })

  it('单侧封闭只堵一个方向', () => {
    const conditions = withClosures(['c-river-mill'])
    expect(canTraverse(GRAPH, CLOSURES, conditions, 'e-river-mill', 'forward')).toBe(false)
    expect(canTraverse(GRAPH, CLOSURES, conditions, 'e-river-mill', 'backward')).toBe(true)
  })

  it('从码头去磨坊需要绕行, 反向仍可走', () => {
    const conditions = withClosures(['c-river-mill'])
    const forward = plan(conditions, 'river', ['mill'])
    const backward = plan(conditions, 'mill', ['river'])
    expect(forward.found).toBe(true)
    expect(forward.legs[0].edgeIds).not.toContain('e-river-mill')
    expect(backward.found).toBe(true)
    expect(backward.legs[0].edgeIds).toEqual(['e-river-mill'])
  })
})

describe('不可达与试算', () => {
  it('完全堵住时指出最早的不可达站和挡路的限制', () => {
    const conditions = withClosures(['c-garden-pavilion', 'c-school-pavilion'])
    const result = plan(conditions, 'gate', ['hall', 'market', 'pavilion'])
    expect(result.found).toBe(false)
    expect(result.firstUnreachableStop?.nodeId).toBe('pavilion')
    expect(result.firstUnreachableStop?.index).toBe(2)
    expect(result.legs).toHaveLength(3)
    expect(result.legs[2].found).toBe(false)
    expect(result.firstUnreachableStop?.blockers.length).toBeGreaterThan(0)
    expect(result.firstUnreachableStop?.blockers.some((b) => b.street === '凉亭路')).toBe(true)
  })

  it('松开一项限制能打通时标记 helps', () => {
    const conditions = withClosures(['c-garden-pavilion', 'c-school-pavilion'], true)
    const result = plan(conditions, 'gate', ['market', 'pavilion'])
    const stop = result.firstUnreachableStop!
    // 凉亭只剩学校南街和凉亭路两个口, 松开学南街即可从学校进去
    const school = stop.relaxations.find((r) => r.id === 'c-school-pavilion')
    expect(school?.helps).toBe(true)
    // 松台阶对凉亭没有帮助, 因为通向凉亭的两条路都不是台阶
    const stepsOption = stop.relaxations.find((r) => r.id === 'avoidSteps')
    expect(stepsOption?.helps).toBe(false)
  })

  it('试算不改变原条件', () => {
    const conditions = withClosures(['c-garden-pavilion', 'c-school-pavilion'])
    const before = JSON.stringify(conditions)
    const trial = trialLeg(GRAPH, CLOSURES, conditions, 'market', 'pavilion', 'c-garden-pavilion')
    expect(trial.found).toBe(true)
    expect(JSON.stringify(conditions)).toBe(before)
  })
})

describe('对比两套条件', () => {
  it('按实际边区分共用与不同, 同名街巷不串味', () => {
    const a = plan(emptyConditions(), 'gate', ['hall', 'river'])
    const b = plan(withClosures([], true), 'gate', ['hall', 'river'])
    const report = compareRoutes(GRAPH, a.legs, b.legs)
    expect(report.common.some((s) => s.edgeId === 'e-gate-elm')).toBe(true)
    // A 走石阶路, B 避开, 石阶路段只属于 A
    expect(report.onlyA.some((s) => s.edgeId === 'e-steptop-stepbottom')).toBe(true)
    expect(report.onlyB.some((s) => s.edgeId === 'e-steptop-stepbottom')).toBe(false)
    expect(report.onlyB.some((s) => s.edgeId === 'e-hall-bridge')).toBe(true)
    // 同名街巷: 榆树巷两端都出现时按 edge id 分别比较
    const elmSegments = [...report.common, ...report.onlyA, ...report.onlyB].filter(
      (s) => s.street === '榆树巷',
    )
    // 比较键是 (edge id, 通行方向); 同一条边正反各走一次会分别出现
    const keys = elmSegments.map((s) => `${s.edgeId}|${s.fromName}->${s.toName}`)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('反向使用同一条路会被标成方向不同', () => {
    const a = plan(withClosures(['c-river-mill']), 'mill', ['river'])
    const b = plan(emptyConditions(), 'river', ['mill'])
    const report = compareRoutes(GRAPH, a.legs, b.legs)
    expect(report.onlyA.length + report.onlyB.length).toBeGreaterThan(0)
    const opposite = [...report.onlyA, ...report.onlyB].some((s) => s.opposite)
    expect(opposite).toBe(true)
  })
})
