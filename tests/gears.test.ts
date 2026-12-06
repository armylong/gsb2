import { describe, expect, it } from 'vitest'
import { SETUPS, setupById } from '../src/domain/data'
import {
  allGears,
  bigJumps,
  cadenceForSpeed,
  chainlineOffset,
  comparisonCsv,
  comparisonRows,
  compareSetups,
  computeGear,
  convertSpeed,
  matchGearsAtSpeed,
  overlappingRatios,
  planShift,
  speedInUnit,
  speedKmh,
} from '../src/domain/gears'

const setup = setupById('classic')

describe('基础传动数值', () => {
  it('传动比与每圈前进', () => {
    const g = computeGear(setup, 2, 0, setup.wheelCircumferenceMm) // 48/11
    expect(g.ratio).toBeCloseTo(48 / 11, 6)
    expect(g.developmentM).toBeCloseTo((48 / 11) * 2070 / 1000, 6)
  })

  it('速度与踏频互为反解', () => {
    const g = computeGear(setup, 1, 4, setup.wheelCircumferenceMm)
    const v = speedKmh(g, 80)
    const back = cadenceForSpeed(g, v, 'kmh')
    expect(back).toBeCloseTo(80, 8)
    expect(speedInUnit(g, 80, 'mph')).toBeCloseTo(v / 1.609344, 8)
  })

  it('单位换算可逆', () => {
    expect(convertSpeed(convertSpeed(25, 'kmh', 'mph'), 'mph', 'kmh')).toBeCloseTo(25, 8)
  })

  it('链条偏移与受限判断', () => {
    // 48T 前盘(48mm) 对 28T 飞轮(37.5mm) 偏移 10.5mm > 7mm
    const g = computeGear(setup, 2, 7, setup.wheelCircumferenceMm)
    expect(chainlineOffset(setup, 2, 7)).toBeCloseTo(10.5, 6)
    expect(g.restricted).toBe(true)
    const safe = computeGear(setup, 2, 3, setup.wheelCircumferenceMm)
    expect(safe.restricted).toBe(false)
  })
})

describe('同速度的档位匹配', () => {
  it('经典车 48/24 与 38/19 几乎同传动比, 会同时命中', () => {
    const reference = computeGear(setup, 2, 6, setup.wheelCircumferenceMm) // 48/24 = 2.00
    const speed = speedKmh(reference, 80)
    const result = matchGearsAtSpeed(setup, speed, 'kmh', 80, setup.wheelCircumferenceMm, 2)
    const ids = result.exact.map((m) => `${m.gear.ringTeeth}/${m.gear.cogTeeth}`)
    expect(ids).toContain('48/24')
    expect(ids).toContain('38/19')
    expect(result.all[0].gear.ratio).toBeCloseTo(2, 5)
  })

  it('接近档与同速档分开', () => {
    const speed = 22
    const result = matchGearsAtSpeed(setup, speed, 'kmh', 80, setup.wheelCircumferenceMm, 3)
    for (const m of result.exact) expect(m.close).toBe(false)
    for (const m of result.close) expect(m.sameSpeed).toBe(false)
  })
})

describe('连续换档路线', () => {
  it('跨过受限档时被记录并给出原因字段', () => {
    // 从 38T 大盘 + 13T 走到 48T + 28T: 后飞轮要走过 38T 上的大飞片区
    const plan = planShift(setup, { ringIndex: 1, cogIndex: 1 }, { ringIndex: 2, cogIndex: 7 }, setup.wheelCircumferenceMm)
    expect(plan.steps.length).toBeGreaterThan(0)
    expect(plan.steps.every((s) => Math.abs(s.to.cogIndex - s.from.cogIndex) <= (s.changed === 'rear' ? 1 : 0))).toBe(true)
    expect(plan.restrictedVisited.length).toBeGreaterThan(0)
    expect(plan.end.ringIndex).toBe(2)
    expect(plan.end.cogIndex).toBe(7)
  })

  it('相邻安全档不会触达受限档', () => {
    const plan = planShift(setup, { ringIndex: 1, cogIndex: 3 }, { ringIndex: 1, cogIndex: 4 }, setup.wheelCircumferenceMm)
    expect(plan.restrictedVisited).toHaveLength(0)
    expect(plan.steps).toHaveLength(1)
  })
})

describe('两车比较', () => {
  it('找得到满足档时给出 matches', () => {
    const a = setupById('commuter')
    const b = setupById('gravel')
    const ref = computeGear(a, 1, 3, a.wheelCircumferenceMm)
    const res = compareSetups(ref,  b, b.wheelCircumferenceMm, 'speed', 24, 80, 'kmh', 3)
    expect(res.matches.length).toBeGreaterThan(0)
    expect(res.gapText).toContain('满足')
  })

  it('找不到满足档时保留最近档的差值', () => {
    const a = setupById('commuter')
    const b = setupById('gravel')
    const ref = computeGear(a, 1, 0, a.wheelCircumferenceMm)
    const res = compareSetups(ref,  b, b.wheelCircumferenceMm, 'cadence', 60, 80, 'kmh', 0.5)
    expect(res.matches).toHaveLength(0)
    expect(res.nearest).toBeDefined()
    expect(res.gapText).toMatch(/差/)
  })
})

describe('内置配置覆盖教学点', () => {
  it('三套配置都存在', () => {
    expect(SETUPS).toHaveLength(3)
    expect(allGears(setup).length).toBe(setup.chainrings.length * setup.cogs.length)
  })

  it('越野车存在大跨度跳档', () => {
    const g = setupById('gravel')
    const ratios = g.cogs.map((c) => 32 / c.teeth)
    const jumps = ratios.slice(1).map((r, i) => Math.abs(r / ratios[i] - 1))
    expect(Math.max(...jumps)).toBeGreaterThan(0.18)
  })
})

describe('对照表与教学配置', () => {
  it('对照表按每圈前进升序, 跨度计算正确', () => {
    const rows = comparisonRows(setup, setup.wheelCircumferenceMm, 80)
    for (let i = 1; i < rows.length; i++) {
      expect(rows[i].gear.developmentM).toBeGreaterThanOrEqual(rows[i - 1].gear.developmentM)
      expect(rows[i].stepPct).toBeCloseTo((rows[i].gear.developmentM / rows[i - 1].gear.developmentM - 1) * 100, 6)
    }
  })

  it('经典车 48/24 与 38/19 被判为重叠', () => {
    const rows = comparisonRows(setup, setup.wheelCircumferenceMm, 80)
    const overlaps = overlappingRatios(rows, 2.5)
    const hasPair =
      overlaps.some(
        (o) =>
          (o.a.ringTeeth === 48 && o.a.cogTeeth === 24 && o.b.ringTeeth === 38 && o.b.cogTeeth === 19) ||
          (o.b.ringTeeth === 48 && o.b.cogTeeth === 24 && o.a.ringTeeth === 38 && o.a.cogTeeth === 19),
      )
    expect(hasPair).toBe(true)
  })

  it('越野车存在大跨度跳档', () => {
    const g = setupById('gravel')
    const jumps = bigJumps(comparisonRows(g, g.wheelCircumferenceMm, 80), 15)
    expect(jumps.length).toBeGreaterThan(0)
  })

  it('CSV 表头与行数一致', () => {
    const rows = comparisonRows(setup, setup.wheelCircumferenceMm, 80)
    const csv = comparisonCsv(rows, 'kmh').split('\n')
    expect(csv).toHaveLength(rows.length + 1)
    expect(csv[0]).toContain('传动比')
  })
})
