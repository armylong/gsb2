import { describe, expect, it } from 'vitest'
import { createProjection, generateTicks } from '../src/lib/scale'

describe('linear scale', () => {
  const cfg = { kind: 'linear' as const, min: 0, max: 100, precision: 0 }

  it('比例与值互逆', () => {
    const p = createProjection(cfg)
    expect(p.fraction(25)).toBe(0.25)
    expect(p.valueAt(0.25)).toBe(25)
  })

  it('比例越界不裁剪，供越界指示使用', () => {
    const p = createProjection(cfg)
    expect(p.fraction(120)).toBe(1.2)
    expect(p.fraction(-20)).toBe(-0.2)
  })

  it('吸附到观察精度', () => {
    const p = createProjection({ kind: 'linear', min: 0, max: 1, precision: 2 })
    expect(p.snap(0.123)).toBe(0.12)
  })

  it('主刻度不细于观察精度且覆盖范围', () => {
    const ticks = generateTicks(cfg)
    const majors = ticks.filter((t) => t.major)
    expect(majors[0].value).toBe(0)
    expect(majors[majors.length - 1].value).toBe(100)
    expect(majors.length).toBeGreaterThanOrEqual(5)
    // 所有刻度按值升序
    const values = ticks.map((t) => t.value)
    expect([...values].sort((a, b) => a - b)).toEqual(values)
  })

  it('非法范围抛错', () => {
    expect(() => createProjection({ kind: 'linear', min: 10, max: 10, precision: 0 })).toThrow()
  })
})

describe('log scale', () => {
  const cfg = { kind: 'log' as const, min: 1, max: 1000, precision: 0 }

  it('对数比例：1->0, 10->1/3, 1000->1（跨度 3 个十进制位）', () => {
    const p = createProjection(cfg)
    expect(p.fraction(1)).toBeCloseTo(0)
    expect(p.fraction(10)).toBeCloseTo(1 / 3)
    expect(p.fraction(100)).toBeCloseTo(2 / 3)
    expect(p.fraction(1000)).toBeCloseTo(1)
  })

  it('valueAt 与 fraction 互逆', () => {
    const p = createProjection(cfg)
    expect(p.valueAt(p.fraction(37))).toBeCloseTo(37)
  })

  it('非正数返回 NaN 比例而不是抛错，由组件给出越界提示', () => {
    const p = createProjection(cfg)
    expect(Number.isNaN(p.fraction(0))).toBe(true)
    expect(Number.isNaN(p.fraction(-5))).toBe(true)
  })

  it('拒绝非正数范围', () => {
    expect(() => createProjection({ kind: 'log', min: 0, max: 10, precision: 0 })).toThrow()
    expect(() => createProjection({ kind: 'log', min: -1, max: 10, precision: 0 })).toThrow()
  })

  it('刻度包含每个十进制位的 1x10^n 主刻度且去重', () => {
    const ticks = generateTicks({ kind: 'log', min: 0.1, max: 100, precision: 1 })
    const majors = ticks.filter((t) => t.major).map((t) => t.value)
    expect(majors).toContain(0.1)
    expect(majors).toContain(1)
    expect(majors).toContain(10)
    expect(majors).toContain(100)
    expect(new Set(ticks.map((t) => t.value)).size).toBe(ticks.length)
  })

  it('跨小数位的对数尺也能生成完整网格', () => {
    const ticks = generateTicks({ kind: 'log', min: 0.001, max: 0.1, precision: 3 })
    expect(ticks.length).toBeGreaterThan(10)
    expect(ticks[0].value).toBe(0.001)
  })

  it('窄范围对数尺把 1/2/5 尾数列为主刻度，保证纵向短尺也有多个标签', () => {
    const ticks = generateTicks({ kind: 'log', min: 0.1, max: 5, precision: 1 })
    const majorValues = ticks.filter((t) => t.major).map((t) => t.value)
    expect(majorValues).toContain(0.1)
    expect(majorValues).toContain(0.2)
    expect(majorValues).toContain(0.5)
    expect(majorValues).toContain(1)
    expect(majorValues).toContain(2)
    expect(majorValues.every((v) => ticks.find((t) => t.value === v)?.label)).toBe(true)
  })

  it('宽范围对数尺仍只标注每个十进制位起点', () => {
    const ticks = generateTicks({ kind: 'log', min: 1, max: 100000, precision: 0 })
    const majors = ticks.filter((t) => t.major).map((t) => t.value)
    expect(majors).toEqual([1, 10, 100, 1000, 10000, 100000])
  })
})
