/**
 * 精确有理数运算。页面里所有"这个数到底是多少"的判断都走这里，
 * 不经过 Number，避免十进制文本在进入模型前就被悄悄舍入一次。
 */

export interface Ratio {
  /** 分子，可负 */
  n: bigint
  /** 分母，恒为正，且与分子互质 */
  d: bigint
}

export function gcd(a: bigint, b: bigint): bigint {
  a = a < 0n ? -a : a
  b = b < 0n ? -b : b
  while (b) {
    const t = a % b
    a = b
    b = t
  }
  return a
}

export function ratio(n: bigint | number, d: bigint | number = 1n): Ratio {
  let nn = typeof n === 'number' ? BigInt(n) : n
  let dd = typeof d === 'number' ? BigInt(d) : d
  if (dd === 0n) throw new Error('分母不能为 0')
  if (dd < 0n) {
    nn = -nn
    dd = -dd
  }
  const g = gcd(nn, dd)
  if (g !== 0n) {
    nn /= g
    dd /= g
  }
  return { n: nn, d: dd }
}

export const ZERO: Ratio = { n: 0n, d: 1n }

export function add(a: Ratio, b: Ratio): Ratio {
  return ratio(a.n * b.d + b.n * a.d, a.d * b.d)
}

export function sub(a: Ratio, b: Ratio): Ratio {
  return ratio(a.n * b.d - b.n * a.d, a.d * b.d)
}

export function mul(a: Ratio, b: Ratio): Ratio {
  return ratio(a.n * b.n, a.d * b.d)
}

export function div(a: Ratio, b: Ratio): Ratio {
  if (b.n === 0n) throw new Error('不能除以 0')
  return ratio(a.n * b.d, a.d * b.n)
}

export function neg(a: Ratio): Ratio {
  return { n: -a.n, d: a.d }
}

export function abs(a: Ratio): Ratio {
  return { n: a.n < 0n ? -a.n : a.n, d: a.d }
}

/** -1 / 0 / 1 */
export function cmp(a: Ratio, b: Ratio): number {
  const l = a.n * b.d
  const r = b.n * a.d
  return l === r ? 0 : l < r ? -1 : 1
}

export function eq(a: Ratio, b: Ratio): boolean {
  return cmp(a, b) === 0
}

export function isZero(a: Ratio): boolean {
  return a.n === 0n
}

export function ratioToNumber(a: Ratio): number {
  return Number(a.n) / Number(a.d)
}

export function pow2(k: number): bigint {
  if (k >= 0) return 1n << BigInt(k)
  return 0n // 调用方只在需要正幂时使用
}

/** 2^k 作为有理数 */
export function pow2Ratio(k: number): Ratio {
  return k >= 0 ? { n: 1n << BigInt(k), d: 1n } : { n: 1n, d: 1n << BigInt(-k) }
}

/** m * 2^k 作为有理数（m 为带符号 BigInt） */
export function dyadicRatio(m: bigint, k: number): Ratio {
  return k >= 0 ? ratio(m << BigInt(k), 1n) : ratio(m, 1n << BigInt(-k))
}

/**
 * 把 m*2^k 精确写成十进制字符串。m >= 0。
 * 所有可存储的值都是二进分数，十进制展开有限，所以这里永远不会截断。
 */
export function dyadicToDecimal(m: bigint, k: number): string {
  if (m === 0n) return '0'
  if (k >= 0) return String(m << BigInt(k))
  const t = -k
  const scaled = m * 5n ** BigInt(t)
  let s = String(scaled)
  if (s.length <= t) s = '0'.repeat(t - s.length + 1) + s
  const intPart = s.slice(0, s.length - t)
  let frac = s.slice(s.length - t)
  frac = frac.replace(/0+$/, '')
  return frac ? `${intPart}.${frac}` : intPart
}

/**
 * 任意有理数的精确十进制表示；若分母含 2、5 以外的因子则返回 null。
 * 本页涉及的目标值、存储值、误差、中点都满足有限十进制。
 */
export function ratioToDecimal(r: Ratio): string | null {
  if (r.n === 0n) return '0'
  let d = r.d
  let a = 0
  let b = 0
  while (d % 2n === 0n) {
    d /= 2n
    a++
  }
  while (d % 5n === 0n) {
    d /= 5n
    b++
  }
  if (d !== 1n) return null
  const m = Math.max(a, b)
  const scaled = r.n * 2n ** BigInt(m - a) * 5n ** BigInt(m - b)
  const negative = scaled < 0n
  const digits = negative ? -scaled : scaled
  const raw = String(digits)
  let s = raw
  if (m > 0) {
    if (s.length <= m) s = '0'.repeat(m - s.length + 1) + s
    const intPart = s.slice(0, s.length - m)
    let frac = s.slice(s.length - m).replace(/0+$/, '')
    s = frac ? `${intPart}.${frac}` : intPart
  }
  return negative ? `-${s}` : s
}

/** 十进制文本 → 精确有理数；不合法时抛出带中文说明的错误 */
export interface ParsedDecimal {
  text: string
  value: Ratio
  /** 去掉指数写法后最简的十进制写法，用于展示"你输入的数本身" */
  canonical: string
  digits: number
}

const DECIMAL_RE = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/

export function parseDecimal(text: string): ParsedDecimal {
  const raw = text.trim()
  if (!raw) throw new Error('请输入一个有限的十进制数')
  if (raw.length > 80) throw new Error('太长了：课堂页只处理 80 个字符以内的有限小数')
  const match = DECIMAL_RE.exec(raw)
  if (!match) throw new Error('只支持有限十进制文本，例如 0.1、-2.5、1.25e-3')
  const [, signText, intText = '', fracText = '', expText] = match
  if (!intText && !fracText) throw new Error('请输入至少一位数字')
  const digitsText = (intText + fracText).replace(/^0+(?=\d)/, '')
  const exp = expText ? Number(expText) : 0
  if (!Number.isFinite(exp) || Math.abs(exp) > 60) throw new Error('指数部分请控制在 ±60 以内')
  let n = BigInt(digitsText || '0')
  if (signText === '-') n = -n
  const scale = exp - fracText.length
  const value = scale >= 0 ? ratio(n * 10n ** BigInt(scale), 1n) : ratio(n, 10n ** BigInt(-scale))
  return {
    text: raw,
    value,
    canonical: ratioToDecimal(value) ?? raw,
    digits: digitsText.replace(/^0+/, '').length,
  }
}

/** 用于展示距离：优先精确十进制，否则 p/q */
export function formatRatio(r: Ratio, empty = '—'): string {
  const dec = ratioToDecimal(r)
  if (dec !== null) {
    if (dec.length <= 46) return dec
    return `${dec.slice(0, 40)}…（共 ${dec.length} 位）`
  }
  return `${r.n}/${r.d}`
}
