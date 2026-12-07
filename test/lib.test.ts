import { describe, expect, it } from 'vitest'
import { buildShareUrl, encodeStateToQuery, parseStateFromQuery } from '../src/lib/link'
import { estimateTextWidth, selectNonOverlapping } from '../src/lib/collision'
import { convertBetweenUnits, findUnit, toBase, toDisplay, VOLTAGE_UNITS } from '../src/lib/units'
import { isLogEligible, logRejectionNote, INSTRUMENT_READINGS } from '../src/lib/readings'

describe('share link codec', () => {
  const state = {
    unitId: 'mV',
    precision: 2,
    marker: 0.012,
    range: { from: 0.004, to: 0.42 },
  }

  it('编码后能完整还原，且端点允许越界值', () => {
    const query = encodeStateToQuery(state)
    const parsed = parseStateFromQuery(`?${query}`)
    expect(parsed.unitId).toBe('mV')
    expect(parsed.precision).toBe(2)
    expect(parsed.marker).toBe(0.012)
    expect(parsed.range).toEqual({ from: 0.004, to: 0.42 })
  })

  it('容忍乱序区间与非法字段', () => {
    const parsed = parseStateFromQuery('?unit=V&precision=99&from=9&to=1&marker=abc')
    expect(parsed.unitId).toBe('V')
    expect(parsed.precision).toBeUndefined()
    expect(parsed.marker).toBeUndefined()
    expect(parsed.range).toEqual({ from: 1, to: 9 })
  })

  it('buildShareUrl 覆盖旧 query', () => {
    const url = buildShareUrl('https://demo.example/app?old=1', state)
    expect(url).toContain('unit=mV')
    expect(url).not.toContain('old=1')
  })

  it('空 query 不得解析出零值（Number(null) 陷阱）', () => {
    expect(parseStateFromQuery('')).toEqual({})
    expect(parseStateFromQuery('?')).toEqual({})
    const onlyUnit = parseStateFromQuery('?unit=V')
    expect(onlyUnit.unitId).toBe('V')
    expect(onlyUnit.marker).toBeUndefined()
    expect(onlyUnit.range).toBeUndefined()
  })

  it('合法的零值链接参数仍能正确还原', () => {
    const parsed = parseStateFromQuery('?unit=V&precision=0&marker=0&from=0&to=0')
    expect(parsed.precision).toBe(0)
    expect(parsed.marker).toBe(0)
    expect(parsed.range).toEqual({ from: 0, to: 0 })
  })
})

describe('label collision', () => {
  it('窄尺面上剔除互相覆盖的标签，保留两端不冲突者', () => {
    const candidates = [
      { index: 0, position: 30, size: 40 },
      { index: 1, position: 45, size: 40 },
      { index: 2, position: 130, size: 40 },
      { index: 3, position: 145, size: 40 },
    ]
    const kept = selectNonOverlapping(candidates, 200, 8)
    expect(kept.has(0)).toBe(true)
    expect(kept.has(1)).toBe(false)
    expect(kept.has(2)).toBe(true)
    expect(kept.has(3)).toBe(false)
  })

  it('边缘标签保留（容器内边距兜底），只剔除相互覆盖者', () => {
    // position=2、size=40 时左缘略微越界，但作为唯一标签仍保留
    const kept = selectNonOverlapping([{ index: 0, position: 2, size: 40 }], 200)
    expect(kept.has(0)).toBe(true)
  })

  it('文本宽度估算随长度增长', () => {
    expect(estimateTextWidth('12.30')).toBeGreaterThan(estimateTextWidth('1.2'))
  })
})

describe('unit conversion', () => {
  it('同一读数在单位间换算不丢值', () => {
    const v = findUnit(VOLTAGE_UNITS, 'V')
    const mv = findUnit(VOLTAGE_UNITS, 'mV')
    const uv = findUnit(VOLTAGE_UNITS, 'uV')
    expect(convertBetweenUnits(1, v, mv)).toBe(1000)
    expect(convertBetweenUnits(1, v, uv)).toBe(1_000_000)
    expect(convertBetweenUnits(2500, mv, v)).toBe(2.5)
  })

  it('base/display 互逆', () => {
    const mv = findUnit(VOLTAGE_UNITS, 'mV')
    expect(toDisplay(toBase(12.4, mv), mv)).toBeCloseTo(12.4)
  })
})

describe('instrument readings fixture', () => {
  it('负数、零、缺失都被判为对数不可用并给出原因', () => {
    const rejected = INSTRUMENT_READINGS.filter((r) => !isLogEligible(r))
    const ids = rejected.map((r) => r.id)
    expect(ids).toContain('R-007') // 负数
    expect(ids).toContain('R-009') // 零
    expect(ids).toContain('R-010') // 缺失
    for (const r of rejected) expect(logRejectionNote(r).length).toBeGreaterThan(0)
  })

  it('极小正数仍可进入对数尺', () => {
    const tiny = INSTRUMENT_READINGS.find((r) => r.id === 'R-004')!
    expect(isLogEligible(tiny)).toBe(true)
    expect(tiny.value).toBe(0.000025)
  })

  it('清单同时包含正、负、零三类读数', () => {
    const values = INSTRUMENT_READINGS.map((r) => r.value).filter((v): v is number => v !== null)
    expect(values.some((v) => v < 0)).toBe(true)
    expect(values.some((v) => v === 0)).toBe(true)
    expect(values.some((v) => v > 0 && v < 1e-6)).toBe(true)
  })
})
