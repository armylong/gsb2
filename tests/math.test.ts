import { describe, expect, it } from 'vitest'
import { parseFractionInput, formatFraction } from '../src/math/fraction'
import { exactToNumber, numToNumber, exactFromInt, numFromFraction, sqrt2, sqrt3, type Exact } from '../src/math/exact'
import {
  applyAffine, compose, identityAffine, isometryInverse, numEq, ptInt,
  reflectionLineAngle, rotationAffine, sinCos, translationAffine, formatExact,
} from '../src/math/geometry'

const approx = (a: number, b: number, eps = 1e-12): boolean => Math.abs(a - b) < eps

describe('分数解析与显示', () => {
  it('支持整数、小数、分数、带分数与负号', () => {
    expect(formatFraction(parseFractionInput('3')!)).toBe('3')
    expect(formatFraction(parseFractionInput('0.25')!)).toBe('1/4')
    expect(formatFraction(parseFractionInput('3/4')!)).toBe('3/4')
    expect(formatFraction(parseFractionInput('1 2/3')!)).toBe('5/3')
    expect(formatFraction(parseFractionInput('-1 1/2')!)).toBe('-3/2')
    expect(parseFractionInput('1/0')).toBeNull()
    expect(parseFractionInput('abc')).toBeNull()
  })
})

describe('精确三角函数', () => {
  it('15° 倍数角全部走精确分支且数值正确', () => {
    for (let a = 0; a < 360; a += 15) {
      const t = sinCos(a)
      expect(t.exact).toBe(true)
      const r = (a * Math.PI) / 180
      expect(approx(numToNumber(t.s), Math.sin(r))).toBe(true)
      expect(approx(numToNumber(t.c), Math.cos(r))).toBe(true)
    }
  })

  it('非 15° 倍数角标记为浮点近似', () => {
    expect(sinCos(7).exact).toBe(false)
    expect(sinCos(22.5).exact).toBe(false)
  })

  it('根式写法正确', () => {
    const t = sinCos(45)
    expect(formatExact(t.s as Exact)).toContain('√2')
  })
})

describe('旋转的精确闭合（防止反复操作后坐标漂移）', () => {
  it('连续 24 次旋转 15° 严格回到原点，误差恒为 0', () => {
    const R = rotationAffine(ptInt(0, 0), 15)
    let A = identityAffine
    for (let i = 0; i < 24; i++) A = compose(A, R)
    const p = ptInt(2, -1)
    const q = applyAffine(A, p)
    expect(numEq(q.x, p.x)).toBe(true)
    expect(numEq(q.y, p.y)).toBe(true)
    // 而且是精确相等，不是浮点近似相等
    expect(q.x.kind).toBe('exact')
    expect(q.y.kind).toBe('exact')
  })

  it('绕非原点中心旋转四次 90° 严格复位', () => {
    const R = rotationAffine(ptInt(2, 3), 90)
    let A = identityAffine
    for (let i = 0; i < 4; i++) A = compose(A, R)
    const p = ptInt(-1, 5)
    const q = applyAffine(A, p)
    expect(numEq(q.x, p.x)).toBe(true)
    expect(numEq(q.y, p.y)).toBe(true)
  })

  it('等距变换求逆严格成立', () => {
    const R = rotationAffine(ptInt(1, -2), 105)
    const inv = isometryInverse(R)
    const back = compose(inv, R)
    const p = ptInt(3, 4)
    const q = applyAffine(back, p)
    expect(numEq(q.x, p.x)).toBe(true)
    expect(numEq(q.y, p.y)).toBe(true)
  })
})

describe('翻转的精确性', () => {
  it('沿 x 轴翻转把 (x, y) 变为 (x, -y)', () => {
    const F = reflectionLineAngle(ptInt(0, 0), 0)
    const q = applyAffine(F, ptInt(2, 3))
    expect(numEq(q.x, exactFromInt(2))).toBe(true)
    expect(numEq(q.y, exactFromInt(-3))).toBe(true)
  })

  it('沿 y=x 翻转交换坐标，且两次翻转严格复位', () => {
    const F = reflectionLineAngle(ptInt(0, 0), 45)
    const q = applyAffine(F, ptInt(1, 4))
    expect(approx(numToNumber(q.x), 4)).toBe(true)
    expect(approx(numToNumber(q.y), 1)).toBe(true)
    const back = compose(F, F)
    const p = ptInt(-3, 7)
    const r = applyAffine(back, p)
    expect(numEq(r.x, p.x)).toBe(true)
    expect(numEq(r.y, p.y)).toBe(true)
  })
})

describe('操作次序不可换（课堂核心结论）', () => {
  it('先翻转再旋转 ≠ 先旋转再翻转', () => {
    const F = reflectionLineAngle(ptInt(0, 0), 0)
    const R = rotationAffine(ptInt(0, 0), 90)
    const p = ptInt(1, 1)
    const a = applyAffine(compose(R, F), p)
    const b = applyAffine(compose(F, R), p)
    expect(numEq(a.x, b.x)).toBe(false)
    expect(numEq(a.y, b.y)).toBe(false)
    // 具体值：先翻 (1,-1) 再转 90° -> (1,1)；先转 90° (-1,1) 再翻 -> (-1,-1)
    expect(approx(numToNumber(a.x), 1)).toBe(true)
    expect(approx(numToNumber(a.y), 1)).toBe(true)
    expect(approx(numToNumber(b.x), -1)).toBe(true)
    expect(approx(numToNumber(b.y), -1)).toBe(true)
  })

  it('平移与绕原点旋转一般也不可换', () => {
    const T = translationAffine(exactFromInt(2), exactFromInt(0))
    const R = rotationAffine(ptInt(0, 0), 90)
    const p = ptInt(0, 0)
    const a = applyAffine(compose(R, T), p)
    const b = applyAffine(compose(T, R), p)
    expect(numEq(a.x, b.x) && numEq(a.y, b.y)).toBe(false)
  })
})

describe('数值规模 sanity', () => {
  it('√2、√3 的精确表示数值误差在机器精度内', () => {
    expect(approx(exactToNumber(sqrt2), Math.SQRT2)).toBe(true)
    expect(approx(exactToNumber(sqrt3), Math.sqrt(3))).toBe(true)
  })

  it('分数坐标可直接进入精确域', () => {
    const p = { x: numFromFraction(parseFractionInput('1/3')!), y: numFromFraction(parseFractionInput('-2/3')!) }
    const R = rotationAffine(ptInt(0, 0), 90)
    const q = applyAffine(R, p)
    expect(approx(numToNumber(q.x), 2 / 3)).toBe(true)
    expect(approx(numToNumber(q.y), 1 / 3)).toBe(true)
  })
})
