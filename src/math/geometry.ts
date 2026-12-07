// 平面几何：点、2×2 矩阵、仿射变换，以及平移 / 旋转 / 翻转的精确构造。
import {
  Num, Exact, exactFromInt, numAdd, numSub, numMul, numNeg, numToNumber,
  exactDivFraction, exactFromFraction, floatNum, isExact, numZero, numOne,
  sqrt2, sqrt3, sqrt6, half,
} from './exact'
export { numToNumber, isExact, exactFromInt, numFromFraction, numEq as numEqNum } from './exact'
export type { Exact, Num } from './exact'
import { Fraction, frac, fAdd, fMul, fEq, fOne, fZero, formatFraction } from './fraction'

export interface Point {
  readonly x: Num
  readonly y: Num
}

export type Mat2 = readonly [readonly [Num, Num], readonly [Num, Num]]
export interface Affine {
  readonly m: Mat2
  readonly t: readonly [Num, Num]
}

export const pt = (x: Num, y: Num): Point => ({ x, y })
export const ptInt = (x: number, y: number): Point => pt(exactFromInt(x), exactFromInt(y))

export const applyAffine = (A: Affine, p: Point): Point => ({
  x: numAdd(numAdd(numMul(A.m[0][0], p.x), numMul(A.m[0][1], p.y)), A.t[0]),
  y: numAdd(numAdd(numMul(A.m[1][0], p.x), numMul(A.m[1][1], p.y)), A.t[1]),
})

export const compose = (A: Affine, B: Affine): Affine => ({
  m: [
    [
      numAdd(numMul(A.m[0][0], B.m[0][0]), numMul(A.m[0][1], B.m[1][0])),
      numAdd(numMul(A.m[0][0], B.m[0][1]), numMul(A.m[0][1], B.m[1][1])),
    ],
    [
      numAdd(numMul(A.m[1][0], B.m[0][0]), numMul(A.m[1][1], B.m[1][0])),
      numAdd(numMul(A.m[1][0], B.m[0][1]), numMul(A.m[1][1], B.m[1][1])),
    ],
  ],
  t: [
    numAdd(numAdd(numMul(A.m[0][0], B.t[0]), numMul(A.m[0][1], B.t[1])), A.t[0]),
    numAdd(numAdd(numMul(A.m[1][0], B.t[0]), numMul(A.m[1][1], B.t[1])), A.t[1]),
  ],
})

export const identityAffine: Affine = {
  m: [[numOne, numZero], [numZero, numOne]],
  t: [numZero, numZero],
}

export const translationAffine = (vx: Num, vy: Num): Affine => ({
  m: [[numOne, numZero], [numZero, numOne]],
  t: [vx, vy],
})

// ---- 角度：15° 的整数倍走精确表，其它角退化为浮点 ----

const c0 = exactFromInt(1)
const e0 = exactFromInt(0)
const s45 = exactDivFraction(sqrt2, frac(2))
const c30 = exactDivFraction(sqrt3, frac(2))
const s30 = exactFromFraction(half)
const s15 = exactDivFraction(numSub(sqrt6, sqrt2) as Exact, frac(4))
const c15 = exactDivFraction(numAdd(sqrt6, sqrt2) as Exact, frac(4))

/** 0..90 度、步长 15° 的精确 sin/cos 表 */
const trigTable90: ReadonlyArray<readonly [Exact, Exact]> = [
  [e0, c0],           // 0°
  [s15, c15],         // 15°
  [s30, c30],         // 30°
  [s45, s45],         // 45°
  [c30, s30],         // 60°
  [c15, s15],         // 75°
  [c0, e0],           // 90°
]

export interface SinCos {
  readonly s: Num
  readonly c: Num
  readonly exact: boolean
}

/** 角度单位为度，逆时针为正。 */
export const sinCos = (angleDeg: number): SinCos => {
  const a = ((angleDeg % 360) + 360) % 360
  if (a % 15 !== 0) {
    const r = (angleDeg * Math.PI) / 180
    return { s: floatNum(Math.sin(r)), c: floatNum(Math.cos(r)), exact: false }
  }
  const quad = Math.floor(a / 90)
  const t = a % 90
  const [s0, c0v] = trigTable90[t / 15]
  switch (quad) {
    case 0: return { s: s0, c: c0v, exact: true }
    case 1: return { s: c0v, c: numNeg(s0) as Num, exact: true }
    case 2: return { s: numNeg(s0) as Num, c: numNeg(c0v) as Num, exact: true }
    default: return { s: numNeg(c0v) as Num, c: s0, exact: true }
  }
}

/** 绕 center 旋转 angleDeg（逆时针为正）。 */
export const rotationAffine = (center: Point, angleDeg: number): Affine => {
  const { s, c } = sinCos(angleDeg)
  const rot: Affine = {
    m: [[c, numNeg(s)], [s, c]],
    t: [numZero, numZero],
  }
  // R(p - C) + C
  const back: Affine = { m: identityAffine.m, t: [center.x, center.y] }
  const toOrigin: Affine = { m: identityAffine.m, t: [numNeg(center.x), numNeg(center.y)] }
  return compose(compose(back, rot), toOrigin)
}

/**
 * 沿过点 A、方向向量 u 的直线翻转。
 * p' = A + (1/L) M (p - A)，L = ux²+uy²，
 * M = [[ux²-uy², 2uxuy],[2uxuy, uy²-ux²]]。
 * 当 L 是有理数（格点直线、15° 倍角方向）时全程精确。
 */
export const reflectionAffine = (A: Point, ux: Num, uy: Num): Affine => {
  const ux2 = numMul(ux, ux)
  const uy2 = numMul(uy, uy)
  const two = exactFromInt(2)
  const twoUxUy = numMul(two, numMul(ux, uy))
  const L = numAdd(ux2, uy2)

  const divL = (v: Num): Num => {
    if (isExact(v) && isExact(L) && L.c[1].n === 0n && L.c[2].n === 0n && L.c[3].n === 0n) {
      return exactDivFraction(v, L.c[0])
    }
    return floatNum(numToNumber(v) / numToNumber(L))
  }

  const m: Mat2 = [
    [divL(numSub(ux2, uy2)), divL(twoUxUy)],
    [divL(twoUxUy), divL(numSub(uy2, ux2))],
  ]
  // t = A - m A
  const t: readonly [Num, Num] = [
    numSub(A.x, numAdd(numMul(m[0][0], A.x), numMul(m[0][1], A.y))),
    numSub(A.y, numAdd(numMul(m[1][0], A.x), numMul(m[1][1], A.y))),
  ]
  return { m, t }
}

/** 两点确定的翻转直线（格点取点时方向分量为整数）。 */
export const reflectionThroughPoints = (A: Point, B: Point): Affine =>
  reflectionAffine(A, numSub(B.x, A.x), numSub(B.y, A.y))

/** 过 A、与 x 轴成 angleDeg 度的直线翻转。 */
export const reflectionLineAngle = (A: Point, angleDeg: number): Affine => {
  const { s, c } = sinCos(angleDeg)
  return reflectionAffine(A, c, s)
}

/**
 * 等距变换求逆：等距矩阵 det = ±1，逆阵 = 1/det · [[d,-b],[-c,a]]。
 * 精确分支下 det 严格为 ±1，不会引入任何舍入。
 */
export const isometryInverse = (A: Affine): Affine => {
  const [[a, b], [c, d]] = A.m
  const det = numSub(numMul(a, d), numMul(b, c))
  const rationalOne = (v: Num, target: 1 | -1): boolean => {
    if (!isExact(v)) return Math.abs(numToNumber(v) - target) < 1e-12
    return v.c[1].n === 0n && v.c[2].n === 0n && v.c[3].n === 0n && fEq(v.c[0], frac(target))
  }
  const inv = (v: Num): Num => (rationalOne(det, 1) ? v : numNeg(v))
  const mInv: Mat2 = [[inv(d), inv(numNeg(b))], [inv(numNeg(c)), inv(a)]]
  return {
    m: mInv,
    t: [
      numNeg(numAdd(numMul(mInv[0][0], A.t[0]), numMul(mInv[0][1], A.t[1]))),
      numNeg(numAdd(numMul(mInv[1][0], A.t[0]), numMul(mInv[1][1], A.t[1]))),
    ],
  }
}

// ---- 数值显示 ----

export type NumberMode = 'exact' | 'decimal' | 'integer'

const radicalBasis = ['', '√2', '√3', '√6']

const formatCoeff = (f: Fraction, basis: string): string | null => {
  if (f.n === 0n) return null
  const absN = f.n < 0n ? -f.n : f.n
  const absF: Fraction = { n: absN, d: f.d }
  const body = basis === ''
    ? formatFraction(absF)
    : (fEq(absF, fOne) ? basis : `${formatFraction(absF)}${basis}`)
  return f.n < 0n ? `-${body}` : body
}

/** 精确数的根式写法，例如 1/2 + √2/3 - √6/4。 */
export const formatExact = (x: Exact): string => {
  const parts: string[] = []
  for (let i = 0; i < 4; i++) {
    const s = formatCoeff(x.c[i], radicalBasis[i])
    if (s !== null) parts.push(s)
  }
  if (parts.length === 0) return '0'
  return parts.reduce((acc, p) => (p.startsWith('-') ? `${acc} - ${p.slice(1)}` : acc === '' ? p : `${acc} + ${p}`), '')
}

const trimFloat = (v: number, digits = 4): string => {
  if (!Number.isFinite(v)) return String(v)
  const r = Number(v.toFixed(digits))
  return String(r)
}

export const formatNum = (x: Num, mode: NumberMode): string => {
  if (mode === 'integer') {
    const v = numToNumber(x)
    return String(Math.round(v))
  }
  if (x.kind === 'float' || mode === 'decimal') return trimFloat(numToNumber(x))
  return formatExact(x)
}

export const formatPoint = (p: Point, mode: NumberMode): string =>
  `(${formatNum(p.x, mode)}, ${formatNum(p.y, mode)})`

/** 是否为精确数据（用于界面标注"含近似角"）。 */
export const pointIsExact = (p: Point): boolean => isExact(p.x) && isExact(p.y)

/** 数值相等比较（精确分支按数值差判定，界面判定重合时使用）。 */
export const numEq = (a: Num, b: Num, eps = 1e-9): boolean =>
  Math.abs(numToNumber(a) - numToNumber(b)) < eps

export { fAdd, fMul, fZero, fOne }
