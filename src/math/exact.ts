// 精确数域 K = Q(√2, √3)，元素写成 a + b√2 + c√3 + d√6（四个有理系数）。
// 15° 的整数倍角的 sin/cos 都落在这个域里（含 1/2、√2/2、√3/2、√6/4 等），
// 平移 / 旋转 / 反射矩阵只做加减乘，因此对这些角可以做到全程精确、无累积舍入。
// 只有用户输入非 15° 倍数的任意角时才退化为浮点，并在数据上明确标记。

import {
  Fraction, fAdd, fSub, fMul, fNeg, fZero, fOne, fToNumber, frac,
} from './fraction'

export type Exact = Readonly<{ kind: 'exact'; c: readonly [Fraction, Fraction, Fraction, Fraction] }>
export type FloatNum = Readonly<{ kind: 'float'; value: number }>
export type Num = Exact | FloatNum

const E = (c: [Fraction, Fraction, Fraction, Fraction]): Exact => ({ kind: 'exact', c })

const z4: [Fraction, Fraction, Fraction, Fraction] = [fZero, fZero, fZero, fZero]

export const exactFromInt = (n: bigint | number): Exact => E([frac(n), fZero, fZero, fZero])
export const exactFromFraction = (f: Fraction): Exact => E([f, fZero, fZero, fZero])
export const floatNum = (v: number): FloatNum => ({ kind: 'float', value: v })
export const numZero: Num = exactFromInt(0)
export const numOne: Num = exactFromInt(1)

export const isExact = (x: Num): x is Exact => x.kind === 'exact'

// 基底乘法表：(i,j) -> 结果在四个基分量上的整数系数
// 基序: 0=1, 1=√2, 2=√3, 3=√6
const mulTab: ReadonlyArray<ReadonlyArray<readonly [number, number, number, number]>> = [
  [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]],
  [[0, 1, 0, 0], [2, 0, 0, 0], [0, 0, 0, 1], [0, 0, 2, 0]],
  [[0, 0, 1, 0], [0, 0, 0, 1], [3, 0, 0, 0], [0, 3, 0, 0]],
  [[0, 0, 0, 1], [0, 0, 2, 0], [0, 3, 0, 0], [6, 0, 0, 0]],
]

export const exactAdd = (a: Exact, b: Exact): Exact =>
  E([fAdd(a.c[0], b.c[0]), fAdd(a.c[1], b.c[1]), fAdd(a.c[2], b.c[2]), fAdd(a.c[3], b.c[3])])

export const exactSub = (a: Exact, b: Exact): Exact =>
  E([fSub(a.c[0], b.c[0]), fSub(a.c[1], b.c[1]), fSub(a.c[2], b.c[2]), fSub(a.c[3], b.c[3])])

export const exactNeg = (a: Exact): Exact =>
  E([fNeg(a.c[0]), fNeg(a.c[1]), fNeg(a.c[2]), fNeg(a.c[3])])

export const exactMul = (a: Exact, b: Exact): Exact => {
  const r: Fraction[] = [fZero, fZero, fZero, fZero]
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      const p = fMul(a.c[i], b.c[j])
      const tab = mulTab[i][j]
      for (let k = 0; k < 4; k++) {
        if (tab[k] !== 0) {
          const term = tab[k] === 1 ? p : fMul(p, frac(BigInt(tab[k])))
          r[k] = fAdd(r[k], term)
        }
      }
    }
  }
  return E([r[0], r[1], r[2], r[3]])
}

/** 有理标量乘 */
export const exactScale = (a: Exact, s: Fraction): Exact =>
  E([fMul(a.c[0], s), fMul(a.c[1], s), fMul(a.c[2], s), fMul(a.c[3], s)])

export const exactIsZero = (a: Exact): boolean => a.c.every((f) => f.n === 0n)

const toNum = (f: Fraction): number => fToNumber(f)

export const exactToNumber = (a: Exact): number => {
  const s2 = Math.SQRT2
  const s3 = Math.sqrt(3)
  const s6 = s2 * s3
  return (
    toNum(a.c[0]) +
    toNum(a.c[1]) * s2 +
    toNum(a.c[2]) * s3 +
    toNum(a.c[3]) * s6
  )
}

export const numToNumber = (x: Num): number => (x.kind === 'exact' ? exactToNumber(x) : x.value)

export const numAdd = (a: Num, b: Num): Num =>
  a.kind === 'exact' && b.kind === 'exact'
    ? exactAdd(a, b)
    : floatNum(numToNumber(a) + numToNumber(b))

export const numSub = (a: Num, b: Num): Num =>
  a.kind === 'exact' && b.kind === 'exact'
    ? exactSub(a, b)
    : floatNum(numToNumber(a) - numToNumber(b))

export const numMul = (a: Num, b: Num): Num =>
  a.kind === 'exact' && b.kind === 'exact'
    ? exactMul(a, b)
    : floatNum(numToNumber(a) * numToNumber(b))

export const numNeg = (a: Num): Num => (a.kind === 'exact' ? exactNeg(a) : floatNum(-a.value))

/** 精确数除以普通整数/分数（反射公式里只需要这种除法） */
export const exactDivFraction = (a: Exact, d: Fraction): Exact =>
  exactScale(a, frac(d.d, d.n))

export const numIsZero = (a: Num, eps = 1e-9): boolean =>
  a.kind === 'exact' ? exactIsZero(a) : Math.abs(a.value) < eps

export const numEq = (a: Num, b: Num, eps = 1e-9): boolean =>
  Math.abs(numToNumber(a) - numToNumber(b)) < eps

/** 常用无理数 */
export const sqrt2: Exact = E([fZero, fOne, fZero, fZero])
export const sqrt3: Exact = E([fZero, fZero, fOne, fZero])
export const sqrt6: Exact = E([fZero, fZero, fZero, fOne])
export const half: Fraction = frac(1, 2)

export const numFromFraction = exactFromFraction
export { z4 }
