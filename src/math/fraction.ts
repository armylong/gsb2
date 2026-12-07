// 精确有理数：bigint 分子 / 正 bigint 分母，每次运算后约分。
// 整个应用的坐标都建立在这一层之上，避免反复浮点取整造成漂移。

export type Fraction = Readonly<{ n: bigint; d: bigint }>

export const frac = (n: bigint | number | string, d: bigint | number | string = 1n): Fraction => {
  const nn = typeof n === 'bigint' ? n : BigInt(n)
  const dd = typeof d === 'bigint' ? d : BigInt(d)
  if (dd === 0n) throw new Error('分数分母为 0')
  const g = gcd(nn < 0n ? -nn : nn, dd < 0n ? -dd : dd)
  return { n: (dd < 0n ? -nn : nn) / g, d: (dd < 0n ? -dd : dd) / g }
}

export const gcd = (a: bigint, b: bigint): bigint => {
  let x = a < 0n ? -a : a
  let y = b < 0n ? -b : b
  while (y !== 0n) {
    const t = x % y
    x = y
    y = t
  }
  return x === 0n ? 1n : x
}

export const fAdd = (a: Fraction, b: Fraction): Fraction => frac(a.n * b.d + b.n * a.d, a.d * b.d)
export const fSub = (a: Fraction, b: Fraction): Fraction => frac(a.n * b.d - b.n * a.d, a.d * b.d)
export const fMul = (a: Fraction, b: Fraction): Fraction => frac(a.n * b.n, a.d * b.d)
export const fDiv = (a: Fraction, b: Fraction): Fraction => frac(a.n * b.d, a.d * b.n)
export const fNeg = (a: Fraction): Fraction => ({ n: -a.n, d: a.d })
export const fZero: Fraction = { n: 0n, d: 1n }
export const fOne: Fraction = { n: 1n, d: 1n }

export const fEq = (a: Fraction, b: Fraction): boolean => a.n === b.n && a.d === b.d
export const fLt = (a: Fraction, b: Fraction): boolean => a.n * b.d < b.n * a.d

export const fToNumber = (a: Fraction): number => Number(a.n) / Number(a.d)

/** 解析用户输入：整数、小数、分数 "3/4"、带分数 "1 2/3"、负号。失败返回 null。 */
export const parseFractionInput = (s: string): Fraction | null => {
  const t = s.trim().replace(/\s+/g, ' ')
  if (t === '' || t === '-') return null

  // 小数
  const dec = t.match(/^(-?\d+)\.(\d+)$/)
  if (dec) {
    return frac(BigInt(dec[1] + dec[2]), BigInt('1' + '0'.repeat(dec[2].length)))
  }
  // 带分数：1 2/3 或 -1 2/3
  const mixed = t.match(/^(-?\d+)[ ](-?\d+)\/(-?\d+)$/)
  if (mixed) {
    const whole = BigInt(mixed[1])
    const sign = whole < 0n ? -1n : 1n
    const part = safeFrac(mixed[2], mixed[3])
    if (!part) return null
    return fAdd({ n: whole, d: 1n }, fMul({ n: sign, d: 1n }, part))
  }
  // 普通分数
  const plain = t.match(/^(-?\d+)\/(-?\d+)$/)
  if (plain) return safeFrac(plain[1], plain[2])
  // 整数
  if (/^-?\d+$/.test(t)) return frac(BigInt(t))
  return null
}

const safeFrac = (n: string, d: string): Fraction | null => {
  if (BigInt(d) === 0n) return null
  return frac(BigInt(n), BigInt(d))
}

/** 最简分数显示：真分数直接显示，分母为 1 显示整数。 */
export const formatFraction = (a: Fraction): string => {
  if (a.d === 1n) return a.n.toString()
  return `${a.n}/${a.d}`
}
