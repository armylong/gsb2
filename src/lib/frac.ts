/**
 * 精确分数运算 —— 整块面积板的一切长度、面积都用整数比表示，
 * 界面上绝不出现近似小数，避免两个不同的量显示成一样。
 */

export interface Frac {
  n: number
  d: number // 恒为正
}

export const ZERO: Frac = { n: 0, d: 1 }
export const ONE: Frac = { n: 1, d: 1 }

export function frac(n: number, d: number = 1): Frac {
  if (d === 0) throw new Error('分母不能为 0')
  if (d < 0) {
    n = -n
    d = -d
  }
  return { n, d }
}

export function gcd(a: number, b: number): number {
  a = Math.abs(a)
  b = Math.abs(b)
  while (b) {
    ;[a, b] = [b, a % b]
  }
  return a
}

export function lcm(a: number, b: number): number {
  if (a === 0 || b === 0) return 0
  return Math.abs(a * b) / gcd(a, b)
}

/** 约分 */
export function reduce(a: Frac): Frac {
  if (a.n === 0) return { n: 0, d: 1 }
  const g = gcd(Math.abs(a.n), a.d)
  return { n: a.n / g, d: a.d / g }
}

export function eq(a: Frac, b: Frac): boolean {
  return a.n * b.d === b.n * a.d
}

export function cmp(a: Frac, b: Frac): -1 | 0 | 1 {
  const v = a.n * b.d - b.n * a.d
  return v < 0 ? -1 : v > 0 ? 1 : 0
}

export function add(a: Frac, b: Frac): Frac {
  return reduce({ n: a.n * b.d + b.n * a.d, d: a.d * b.d })
}

export function sub(a: Frac, b: Frac): Frac {
  return reduce({ n: a.n * b.d - b.n * a.d, d: a.d * b.d })
}

export function mul(a: Frac, b: Frac): Frac {
  return reduce({ n: a.n * b.n, d: a.d * b.d })
}

export function div(a: Frac, b: Frac): Frac {
  if (b.n === 0) throw new Error('不能除以 0')
  return reduce({ n: a.n * b.d, d: a.d * b.n })
}

export function max(a: Frac, b: Frac): Frac {
  return cmp(a, b) >= 0 ? a : b
}

export function min(a: Frac, b: Frac): Frac {
  return cmp(a, b) <= 0 ? a : b
}

export function isZero(a: Frac): boolean {
  return a.n === 0
}

/** 夹到 [lo, hi] */
export function clamp(x: Frac, lo: Frac, hi: Frac): Frac {
  return min(max(x, lo), hi)
}

/** 向最近的 1/q 对齐（用于拖动小片时的网格吸附，q 取 60 可覆盖常见等分） */
export function snap(x: Frac, q: number): Frac {
  // round(x * q) / q
  const num = x.n * q
  const rounded = Math.round(num / x.d)
  return reduce({ n: rounded, d: q })
}

/** 渲染成分数串：1/3、5/2、0、整数等 */
export function fmt(a: Frac): string {
  const r = reduce(a)
  if (r.n === 0) return '0'
  if (r.d === 1) return String(r.n)
  return `${r.n}/${r.d}`
}

/** 带分数：7/5 -> "1又2/5"，小于 1 时同 fmt */
export function fmtMixed(a: Frac): string {
  const r = reduce(a)
  if (r.n === 0) return '0'
  if (r.d === 1) return String(r.n)
  if (Math.abs(r.n) < r.d) return `${r.n}/${r.d}`
  const whole = Math.trunc(r.n / r.d)
  const rest = r.n - whole * r.d
  return rest === 0 ? String(whole) : `${whole}又${rest}/${r.d}`
}

/** a/b 的等值串，用于面积式同时显示"未约分 = 约分"，如 6/15 = 2/5 */
export function fmtEq(a: Frac): string {
  const r = reduce(a)
  const raw = a.n === 0 ? '0' : a.d === 1 ? String(a.n) : `${a.n}/${a.d}`
  const sr = fmt(r)
  return raw === sr ? raw : `${raw} = ${sr}`
}
