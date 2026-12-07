import {
  Ratio,
  ratio,
  dyadicRatio,
  abs,
  cmp,
  ratioToDecimal,
  pow2Ratio,
  formatRatio,
} from './rational'

export type FormatId = 'A' | 'B'

export interface FormatDef {
  id: FormatId
  name: string
  tagline: string
  signBits: 1
  expBits: number
  fracBits: number
  bias: number
  emin: number
  emax: number
}

export interface StoredCode {
  /** 带符号后：1 正、-1 负、0 零 */
  sign: 1 | -1 | 0
  expRaw: number
  /** 有效位字段（隐藏开头 1） */
  mant: number
  kind: 'zero' | 'subnormal' | 'normal'
  value: Ratio
  /** 在该格式全序表中的下标，方便做"相邻"判断 */
  index: number
}

export const FORMATS: FormatDef[] = [
  {
    id: 'A',
    name: 'A 档 · 短格式',
    tagline: '位数少，格子明显，适合先看清"夹"的动作',
    signBits: 1,
    expBits: 3,
    fracBits: 3,
    bias: 3,
    emin: -2,
    emax: 4,
  },
  {
    id: 'B',
    name: 'B 档 · 宽格式',
    tagline: '指数和有效位各多一位，格子更细，靠近零更从容',
    signBits: 1,
    expBits: 4,
    fracBits: 4,
    bias: 7,
    emin: -6,
    emax: 8,
  },
]

export function getFormat(id: FormatId): FormatDef {
  return FORMATS.find((f) => f.id === id) ?? FORMATS[0]!
}

export function totalBits(fmt: FormatDef): number {
  return fmt.signBits + fmt.expBits + fmt.fracBits
}

export function rawExpMax(fmt: FormatDef): number {
  return 2 ** fmt.expBits - 1
}

export function exponentOfRaw(fmt: FormatDef, raw: number): number {
  return raw - fmt.bias
}

export function maxMagnitude(fmt: FormatDef): Ratio {
  return dyadicRatio(BigInt(2 ** (fmt.fracBits + 1) - 1), fmt.emax - fmt.fracBits)
}

export function minNormal(fmt: FormatDef): Ratio {
  return pow2Ratio(fmt.emin)
}

export function minSubnormal(fmt: FormatDef): Ratio {
  return pow2Ratio(fmt.emin - fmt.fracBits)
}

export function ulpAtMax(fmt: FormatDef): Ratio {
  return pow2Ratio(fmt.emax - fmt.fracBits)
}

export function zeroCode(fmt: FormatDef): StoredCode {
  return { sign: 0, expRaw: 0, mant: 0, kind: 'zero', value: ratio(0), index: 0 }
}

function positiveCodes(fmt: FormatDef): StoredCode[] {
  const out: StoredCode[] = []
  for (let m = 1; m <= 2 ** fmt.fracBits - 1; m++) {
    out.push({
      sign: 1,
      expRaw: 0,
      mant: m,
      kind: 'subnormal',
      value: dyadicRatio(BigInt(m), fmt.emin - fmt.fracBits),
      index: 0,
    })
  }
  for (let raw = 1; raw <= rawExpMax(fmt); raw++) {
    const e = exponentOfRaw(fmt, raw)
    for (let mant = 0; mant <= 2 ** fmt.fracBits - 1; mant++) {
      out.push({
        sign: 1,
        expRaw: raw,
        mant,
        kind: 'normal',
        value: dyadicRatio(BigInt(2 ** fmt.fracBits + mant), e - fmt.fracBits),
        index: 0,
      })
    }
  }
  return out
}

const codeCache = new Map<FormatId, StoredCode[]>()

/** 该格式能存下的全部值，按数值从小到大排列，零在正中 */
export function allCodes(fmt: FormatDef): StoredCode[] {
  let list = codeCache.get(fmt.id)
  if (!list) {
    const mags = positiveCodes(fmt)
    list = []
    for (let i = mags.length - 1; i >= 0; i--) {
      const c = mags[i]!
      list.push({ ...c, sign: -1, value: { n: -c.value.n, d: c.value.d }, index: list.length })
    }
    list.push(zeroCode(fmt))
    list[list.length - 1]!.index = list.length - 1
    for (const c of mags) {
      list.push({ ...c, index: list.length })
    }
    codeCache.set(fmt.id, list)
  }
  return list
}

/** 只有正幅值（不含零），用于画"刻度密度" */
export function positiveMagnitudes(fmt: FormatDef): Ratio[] {
  return positiveCodes(fmt).map((c) => c.value)
}

/** 按 (sign, expRaw, mant) 定位全序表中的条目 */
export function findCode(
  fmt: FormatDef,
  sign: 1 | -1,
  expRaw: number,
  mant: number,
): StoredCode | null {
  if (mant === 0 && expRaw === 0) return zeroCode(fmt)
  return allCodes(fmt).find(
    (c) => c.sign === sign && c.expRaw === expRaw && c.mant === mant,
  ) ?? null
}

export function maxCode(fmt: FormatDef, sign: 1 | -1): StoredCode {
  const list = allCodes(fmt)
  return sign === 1 ? list[list.length - 1]! : list[0]!
}

export function nearestIndex(fmt: FormatDef, value: Ratio): number {
  const list = allCodes(fmt)
  let lo = 0
  let hi = list.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const c = cmp(value, list[mid]!.value)
    if (c === 0) return mid
    if (c < 0) hi = mid - 1
    else lo = mid + 1
  }
  return Math.min(lo, list.length - 1)
}

export function codeAt(fmt: FormatDef, index: number): StoredCode {
  return allCodes(fmt)[index]!
}

export function indexOfCode(fmt: FormatDef, code: StoredCode): number {
  if (code.kind === 'zero') return nearestIndex(fmt, ratio(0))
  return nearestIndex(fmt, code.value)
}

export function sameCode(a: StoredCode | null, b: StoredCode | null): boolean {
  if (!a || !b) return a === b
  if (a.kind === 'zero' && b.kind === 'zero') return true
  return a.sign === b.sign && a.expRaw === b.expRaw && a.mant === b.mant
}

export function codeKey(code: StoredCode | null): string {
  if (!code) return ''
  if (code.kind === 'zero') return 'z'
  return `${code.sign}|${code.expRaw}|${code.mant}`
}

export function codeLabel(code: StoredCode): string {
  return ratioToDecimal(code.value) ?? formatRatio(code.value)
}

export interface BitParts {
  sign: string
  exponent: string
  fraction: string
}

export function bitsOf(fmt: FormatDef, code: StoredCode): BitParts {
  return {
    sign: code.sign === -1 ? '1' : '0',
    exponent: code.expRaw.toString(2).padStart(fmt.expBits, '0'),
    fraction: code.mant.toString(2).padStart(fmt.fracBits, '0'),
  }
}

export function kindLabel(code: StoredCode): string {
  return code.kind === 'zero' ? '零' : code.kind === 'subnormal' ? '非正规数' : '正规数'
}

export function describeCode(fmt: FormatDef, code: StoredCode): string {
  if (code.kind === 'zero') {
    return '指数字段全 0、有效位全 0：这是零。本页只用一种零，符号位对零不起作用。'
  }
  if (code.kind === 'subnormal') {
    return `指数字段全 0、有效位非 0：非正规数，按 0.${bitsOf(fmt, code).fraction} × 2^(${fmt.emin}) 读，格距是 2^(${fmt.emin - fmt.fracBits})，这样能一路数到零。`
  }
  return `指数字段 ${bitsOf(fmt, code).exponent} 表示 2^(${exponentOfRaw(fmt, code.expRaw)})，有效位是隐藏了开头 1 的 ${fmt.fracBits} 位小数。`
}

export interface FormatFacts {
  bits: number
  rawExpMax: number
  max: string
  minNormal: string
  minSubnormal: string
  ulpAtMax: string
  normalCount: number
  subnormalCount: number
}

export function formatFacts(fmt: FormatDef): FormatFacts {
  return {
    bits: totalBits(fmt),
    rawExpMax: rawExpMax(fmt),
    max: ratioToDecimal(maxMagnitude(fmt))!,
    minNormal: ratioToDecimal(minNormal(fmt))!,
    minSubnormal: ratioToDecimal(minSubnormal(fmt))!,
    ulpAtMax: ratioToDecimal(ulpAtMax(fmt))!,
    normalCount: rawExpMax(fmt) * 2 ** fmt.fracBits,
    subnormalCount: 2 ** fmt.fracBits - 1,
  }
}

/** 最小间隔（最低非正规格距） */
export function zerosInfo(fmt: FormatDef): string {
  return `指数字段与有效位全 0 就是零；因为指数按偏置 ${fmt.bias} 读，零没有"自己的指数段"，本页只用这一种零，符号位单独一个也不能把零变成"负零"。任何小于 ${ratioToDecimal(minSubnormal(fmt))} 的一半的输入，最近的可存储值都会落到零。`
}

export function minGap(fmt: FormatDef): Ratio {
  return minSubnormal(fmt)
}

/** 最大间隔（最大正规数处的格距） */
export function maxGap(fmt: FormatDef): Ratio {
  return ulpAtMax(fmt)
}

export { abs }
