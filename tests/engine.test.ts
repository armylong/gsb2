import { describe, expect, it } from 'vitest'
import type { RuleId, Step } from '../src/types'
import { GRID_PATTERN } from '../src/domain/patternGrid'
import { FLOWER_PATTERN } from '../src/domain/patternFlower'
import { finishedFrame, frameAt, initialFrame, makeStepId, moveStep, simulate, traceRegion } from '../src/domain/engine'

function wax(regionIds: string[]): Step {
  return { id: makeStepId(), index: 0, type: 'wax', regionIds }
}
function dye(d: Step['dye']): Step {
  return { id: makeStepId(), index: 0, type: 'dye', regionIds: [], dye: d }
}
function unwax(regionIds: string[]): Step {
  return { id: makeStepId(), index: 0, type: 'unwax', regionIds }
}

function colorOf(frame: ReturnType<typeof initialFrame>, id: string) {
  return frame.regions.find((r) => r.regionId === id)!
}

describe('花样内置数据', () => {
  it('两张花样编号连续、区域 id 唯一', () => {
    for (const p of [GRID_PATTERN, FLOWER_PATTERN]) {
      const nos = p.regions.map((r) => r.no)
      expect(nos).toEqual(Array.from({ length: p.regions.length }, (_, i) => i + 1))
      expect(new Set(p.regions.map((r) => r.id)).size).toBe(p.regions.length)
      expect(p.regions.filter((r) => r.thin).length).toBeGreaterThan(0)
    }
  })
  it('九宫细条 25 区、六瓣花 19 区', () => {
    expect(GRID_PATTERN.regions).toHaveLength(25)
    expect(FLOWER_PATTERN.regions).toHaveLength(19)
  })
})

describe('浸染与蜡层模拟', () => {
  const rule: RuleId = 'subtractive'
  const r1 = GRID_PATTERN.regions[0].id
  const r2 = GRID_PATTERN.regions[1].id

  it('初始所有区域同一种布底且无蜡', () => {
    const f = initialFrame(GRID_PATTERN)
    expect(f.regions.every((r) => r.color === 'white' && !r.waxed)).toBe(true)
  })

  it('盖蜡后浸染不改变保护区，露着的区域按映射变色', () => {
    const steps = [wax([r1]), dye('yellow'), dye('blue')]
    const frames = simulate(GRID_PATTERN, rule, steps)
    expect(colorOf(frameAt(frames, 0), r1).waxed).toBe(true)
    // r1 被封护：始终白布色
    expect(colorOf(frames[frames.length - 1], r1).color).toBe('white')
    // r2 露着：黄再蓝 -> 绿
    expect(colorOf(frames[frames.length - 1], r2).color).toBe('green')
  })

  it('去蜡只影响后续染色，不改已留下的颜色', () => {
    const steps = [wax([r1]), dye('red'), unwax([r1]), dye('yellow')]
    const frames = simulate(GRID_PATTERN, rule, steps)
    // 红缸时 r1 被封护，留白色；去蜡后入黄缸 -> 黄
    expect(colorOf(frameAt(frames, 1), r1).color).toBe('white')
    expect(colorOf(frames[frames.length - 1], r1).color).toBe('yellow')
    // r2 全程露着：红 + 黄 -> 橙
    expect(colorOf(frames[frames.length - 1], r2).color).toBe('orange')
  })

  it('去蜡成品帧颜色与最后一帧一致，仅蜡标记被清除', () => {
    const steps = [wax([r1]), dye('blue')]
    const frames = simulate(GRID_PATTERN, rule, steps)
    const finished = finishedFrame(frames)
    expect(colorOf(finished, r1).waxed).toBe(false)
    expect(colorOf(finished, r1).color).toBe('white')
    expect(colorOf(finished, r2).color).toBe('blue')
  })
})

describe('区域溯源', () => {
  const rule: RuleId = 'subtractive'
  const r1 = GRID_PATTERN.regions[0].id

  it('按时间线给出上色、保护、露出事件', () => {
    const steps = [dye('yellow'), wax([r1]), dye('blue'), unwax([r1])]
    const frames = simulate(GRID_PATTERN, rule, steps)
    const trace = traceRegion(GRID_PATTERN, rule, steps, frames, r1)
    const kinds = trace.events.map((e) => e.kind)
    expect(kinds).toContain('colored')
    expect(kinds).toContain('protected')
    expect(kinds).toContain('exposed')
    expect(kinds).toContain('skipped')
    // 蓝缸事件应当是 skipped（有蜡）
    const blueEvent = trace.events.find((e) => e.dye === 'blue')
    expect(blueEvent?.kind).toBe('skipped')
  })
})

describe('工序重排', () => {
  const rule: RuleId = 'subtractive'
  const r1 = GRID_PATTERN.regions[0].id
  const r2 = GRID_PATTERN.regions[1].id

  it('把盖蜡挪到浸染之后：指出该保护却没盖蜡的区域，并给出前后色差', () => {
    const steps = [wax([r1]), dye('blue')]
    const result = moveStep(GRID_PATTERN, rule, steps, 0, 1)
    expect(result.steps.map((s) => s.type)).toEqual(['dye', 'wax'])
    expect(result.anomalies.some((a) => a.regionId === r1)).toBe(true)
    // r1 原来白色（被保护），重排后蓝缸裸着 -> 蓝
    expect(result.changed.find((c) => c.regionId === r1)?.from).toBe('white')
    expect(result.changed.find((c) => c.regionId === r1)?.to).toBe('blue')
    // r2 本来就裸着，不应在异常名单
    expect(result.anomalies.some((a) => a.regionId === r2)).toBe(false)
  })

  it('仅交换两个浸染步骤时，无保护意图则不产生异常', () => {
    const steps = [dye('yellow'), dye('blue')]
    const result = moveStep(GRID_PATTERN, rule, steps, 0, 1)
    expect(result.anomalies).toHaveLength(0)
    // 减法与顺序无关，颜色不变
    expect(result.changed).toHaveLength(0)
  })

  it('顺序套色方案下交换两个浸染步骤会产生色差', () => {
    const steps = [dye('yellow'), dye('red')]
    const result = moveStep(GRID_PATTERN, 'glaze', steps, 0, 1)
    // 黄->红 = 橙；红->黄 = 红
    expect(result.after[r2]).toBe('red')
    expect(result.before[r2]).toBe('orange')
    expect(result.changed.length).toBeGreaterThan(0)
  })
})
