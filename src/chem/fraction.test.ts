import { describe, expect, it } from 'vitest'
import { Fraction, rref, toPrimitiveInteger, bigGcd } from './fraction'

describe('Fraction 有理数运算', () => {
  it('约分与符号规范化', () => {
    const f = new Fraction(2n, -4n)
    expect(f.num).toBe(-1n)
    expect(f.den).toBe(2n)
  })

  it('加减乘除', () => {
    const a = new Fraction(1n, 3n)
    const b = new Fraction(1n, 6n)
    expect(a.add(b).toString()).toBe('1/2')
    expect(a.sub(b).toString()).toBe('1/6')
    expect(a.mul(b).toString()).toBe('1/18')
    expect(a.div(b).toString()).toBe('2')
  })

  it('gcd', () => {
    expect(bigGcd(12n, 18n)).toBe(6n)
  })
})

describe('rref 行最简形', () => {
  it('消元为单位阵形式', () => {
    const m = [
      [new Fraction(1n), new Fraction(2n)],
      [new Fraction(3n), new Fraction(4n)],
    ]
    const { pivotCols } = rref(m)
    expect(pivotCols).toEqual([0, 1])
    expect(m[0][0]).toEqual(Fraction.ONE)
    expect(m[1][1]).toEqual(Fraction.ONE)
    expect(m[0][1].isZero()).toBe(true)
  })

  it('检测矛盾行', () => {
    // x = 1 与 x = 2
    const aug = [
      [new Fraction(1n), new Fraction(1n)],
      [new Fraction(1n), new Fraction(2n)],
    ]
    rref(aug)
    const contradiction = aug.some(
      (row) => row[0].isZero() && !row[1].isZero(),
    )
    expect(contradiction).toBe(true)
  })
})

describe('toPrimitiveInteger', () => {
  it('分数向量转互质整数并保证首项为正', () => {
    const v = [new Fraction(-2n, 3n), new Fraction(4n, 3n)]
    expect(toPrimitiveInteger(v)).toEqual([1n, -2n])
  })
})
