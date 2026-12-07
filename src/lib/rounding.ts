import {
  Ratio,
  sub,
  abs,
  cmp,
  ratioToDecimal,
  formatRatio,
} from './rational'
import {
  FormatDef,
  StoredCode,
  allCodes,
  maxCode,
  zeroCode,
  sameCode,
  codeKey,
  codeLabel,
  minSubnormal,
} from './format'

export type RuleId = 'nearest' | 'truncate' | 'up'

export interface RuleDef {
  id: RuleId
  name: string
  short: string
  note: string
}

export const RULES: RuleDef[] = [
  {
    id: 'nearest',
    name: '就近取',
    short: '就近',
    note: '挑距离最近的那个可存储值；如果正好在正中，取末位为偶的那个（偶数优先）。',
  },
  {
    id: 'truncate',
    name: '直接舍掉尾部',
    short: '舍尾',
    note: '朝零方向收：正数往下取、负数往上取，多出来的有效位一律丢掉。',
  },
  {
    id: 'up',
    name: '向上取',
    short: '向上',
    note: '朝正无穷方向收：一律选不小于输入的那个可存储值；负数也是"变大"的方向。',
  },
]

export function ruleById(id: RuleId): RuleDef {
  return RULES.find((r) => r.id === id) ?? RULES[0]!
}

export type RoundingCause =
  | 'exact'
  | 'overflow'
  | 'toward-zero'
  | 'away-zero'
  | 'closer'
  | 'midpoint-even-down'
  | 'midpoint-even-up'
  | 'forced-by-rule'

export interface NeighborInfo {
  /** 按数值大小的可表示区间（带符号）：lo <= value <= hi */
  lo: StoredCode
  hi: StoredCode
  exact: StoredCode | null
  overflow: boolean
  /** value 与 lo / hi 的距离（带符号，非负） */
  distLo: Ratio
  distHi: Ratio
  /** 左侧这一步的格距（lo 与它前一个可存储值之间的距离） */
  gapLo: Ratio | null
  /** 右侧这一步的格距（hi 与它后一个可存储值之间的距离） */
  gapHi: Ratio | null
  /** 输入落在半个最小非正规数之内，最近的可存储值只有零 */
  nearZero: boolean
  /** 左侧区间跨过指数分界，两侧格距不同 */
  crossesBoundary: boolean
}

export function neighborsOf(fmt: FormatDef, value: Ratio): NeighborInfo {
  if (value.n === 0n) {
    const codes = allCodes(fmt)
    return {
      lo: zeroCode(fmt),
      hi: zeroCode(fmt),
      exact: zeroCode(fmt),
      overflow: false,
      distLo: { n: 0n, d: 1n },
      distHi: { n: 0n, d: 1n },
      gapLo: null,
      gapHi: null,
      nearZero: false,
      crossesBoundary: false,
    }
  }
  const codes = allCodes(fmt)
  // 二分找到夹住 value 的两个条目
  let lo = 0
  let hi = codes.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const c = cmp(value, codes[mid]!.value)
    if (c === 0) {
      const code = codes[mid]!
      return {
        lo: code,
        hi: code,
        exact: code,
        overflow: false,
        distLo: { n: 0n, d: 1n },
        distHi: { n: 0n, d: 1n },
        gapLo: gapBefore(codes, mid),
        gapHi: gapAfter(codes, mid),
        nearZero: false,
        crossesBoundary: false,
      }
    }
    if (c < 0) hi = mid - 1
    else lo = mid + 1
  }
  // lo 为第一个 >= value 的下标
  if (lo <= 0) {
    // 比最小可存储值还小（负方向越界）；本页用 -max 作为边界
    const negMax = codes[0]!
    return {
      lo: negMax,
      hi: codes[1]!,
      exact: null,
      overflow: true,
      distLo: abs(sub(value, negMax.value)),
      distHi: abs(sub(codes[1]!.value, value)),
      gapLo: null,
      gapHi: maybeGap(codes, 2),
      nearZero: false,
      crossesBoundary: true,
    }
  }
  if (lo >= codes.length) {
    const max = codes[codes.length - 1]!
    return {
      lo: codes[codes.length - 2]!,
      hi: max,
      exact: null,
      overflow: true,
      distLo: abs(sub(value, codes[codes.length - 2]!.value)),
      distHi: abs(sub(max.value, value)),
      gapLo: maybeGap(codes, codes.length - 2),
      gapHi: null,
      nearZero: false,
      crossesBoundary: true,
    }
  }
  const lower = codes[lo - 1]!
  const upper = codes[lo]!
  const gapLo = gapBefore(codes, lo - 1)
  const gapHi = gapAfter(codes, lo) ?? gapBefore(codes, lo)
  // 跨指数分界：上下格距不同
  const crosses = gapLo !== null && gapHi !== null && cmp(gapLo, gapHi) !== 0
  const halfStep = { n: minSubnormal(fmt).n, d: minSubnormal(fmt).d * 2n }
  // 正负都算"贴零"：只要最近的一侧是零、且距离不到半个最小非正规数
  const nearZero = (lower.kind === 'zero' || upper.kind === 'zero') && cmp(abs(value), halfStep) < 0
  return {
    lo: lower,
    hi: upper,
    exact: null,
    overflow: false,
    distLo: sub(value, lower.value),
    distHi: sub(upper.value, value),
    gapLo,
    gapHi,
    nearZero,
    crossesBoundary: crosses,
  }
}

function gapBefore(codes: StoredCode[], i: number): Ratio | null {
  if (i <= 0) return null
  return sub(codes[i]!.value, codes[i - 1]!.value)
}

function gapAfter(codes: StoredCode[], i: number): Ratio | null {
  if (i >= codes.length - 1) return null
  return sub(codes[i + 1]!.value, codes[i]!.value)
}

function maybeGap(codes: StoredCode[], i: number): Ratio | null {
  return gapBefore(codes, i) ?? gapAfter(codes, i)
}

/** 该存储值的"末位"（最末有效位） */
export function lastBit(code: StoredCode): 0 | 1 {
  if (code.kind === 'zero') return 0
  return code.mant & 1 ? 1 : 0
}

export interface Choice {
  rule: RuleId
  chosen: StoredCode
  cause: RoundingCause
  error: Ratio
  errorText: string
  reason: string
}

function choose(fmt: FormatDef, value: Ratio, rule: RuleId, n: NeighborInfo): Choice {
  const { lo, hi } = n
  const negative = value.n < 0n
  const err = (c: StoredCode) => abs(sub(value, c.value))
  const clampOverflow = (): StoredCode => maxCode(fmt, negative ? -1 : 1)

  if (n.overflow) {
    const chosen = clampOverflow()
    return {
      rule,
      chosen,
      cause: 'overflow',
      error: err(chosen),
      errorText: formatRatio(err(chosen), '0'),
      reason: `超出本格式可表示的幅值，三条规则都落到同号最大可存储值 ${codeLabel(chosen)} 上；真实值再大就会被当作无穷远。`,
    }
  }

  if (n.exact) {
    return {
      rule,
      chosen: n.exact,
      cause: 'exact',
      error: { n: 0n, d: 1n },
      errorText: '0',
      reason: '输入本身就在格子上，能精确存储，三条规则都不用挪。',
    }
  }

  // 就近取
  if (rule === 'nearest') {
    const c = cmp(n.distLo, n.distHi)
    if (c < 0) {
      return { rule, chosen: lo, cause: 'closer', error: err(lo), errorText: formatRatio(err(lo), '0'), reason: `左侧更近（左侧差 ${formatRatio(n.distLo)}，右侧差 ${formatRatio(n.distHi)}），就近取落到左边 ${codeLabel(lo)}。` }
    }
    if (c > 0) {
      return { rule, chosen: hi, cause: 'closer', error: err(hi), errorText: formatRatio(err(hi), '0'), reason: `右侧更近（左侧差 ${formatRatio(n.distLo)}，右侧差 ${formatRatio(n.distHi)}），就近取落到右边 ${codeLabel(hi)}。` }
    }
    // 正中：末位偶优先
    const loEven = lastBit(lo) === 0
    const chosen = loEven ? lo : hi
    return {
      rule,
      chosen,
      cause: loEven ? 'midpoint-even-down' : 'midpoint-even-up',
      error: err(chosen),
      errorText: formatRatio(err(chosen), '0'),
      reason: `正好落在正中，两侧一样近（各差 ${formatRatio(n.distLo)}）。按"末位为偶"：左边 ${codeLabel(lo)} 的末位是 ${lastBit(lo)}，右边 ${codeLabel(hi)} 的末位是 ${lastBit(hi)}，取末位为 0 的那个，所以选中 ${codeLabel(chosen)}。`,
    }
  }

  if (rule === 'truncate') {
    // 朝零方向：正数取 lo，负数取 hi
    const chosen = negative ? hi : lo
    return {
      rule,
      chosen,
      cause: 'toward-zero',
      error: err(chosen),
      errorText: formatRatio(err(chosen), '0'),
      reason: `直接舍掉尾部就是朝零方向收：${negative ? '负数向上' : '正数向下'}取，落到 ${codeLabel(chosen)}，舍掉的尾部是 ${formatRatio(err(chosen))}。`,
    }
  }

  // 向上取：朝正无穷，一律取 hi
  return {
    rule,
    chosen: hi,
    cause: 'away-zero',
    error: err(hi),
    errorText: formatRatio(err(hi), '0'),
    reason: `向上取一律选不小于输入的那个：${codeLabel(hi)}。哪怕超出的部分很小，也不会往回收。`,
  }
}

export function roundChoice(
  fmt: FormatDef,
  value: Ratio,
  rule: RuleId,
  n: NeighborInfo = neighborsOf(fmt, value),
): Choice {
  return choose(fmt, value, rule, n)
}

export function traceAll(fmt: FormatDef, value: Ratio, n: NeighborInfo = neighborsOf(fmt, value)) {
  return RULES.map((r) => roundChoice(fmt, value, r.id, n))
}

export interface ChoiceMemory {
  ruleId: RuleId
  chosenLabel: string
  chosenKey: string
  cause: RoundingCause
  reason: string
  errorText: string
}

export function rememberChoice(choice: Choice): ChoiceMemory {
  return {
    ruleId: choice.rule,
    chosenLabel: codeLabel(choice.chosen),
    chosenKey: codeKey(choice.chosen),
    cause: choice.cause,
    reason: choice.reason,
    errorText: choice.errorText,
  }
}

/** 两个十进制输入落进同一格时，对比它们各自的舍入误差（基于原始输入精确计算） */
export interface CellComparison {
  chosen: StoredCode
  entries: { text: string; valueText: string; errorText: string; errorMagnitude: Ratio; isExact: boolean }[]
  /** 误差更大的一方 */
  worse: string | null
}

export function compareInCell(
  fmt: FormatDef,
  items: { text: string; value: Ratio; choice: Choice }[],
): CellComparison | null {
  if (items.length < 2) return null
  const first = items[0]!.choice.chosen
  const allSame = items.every((i) => sameCode(first, i.choice.chosen))
  if (!allSame) return null
  const maxErr = items.reduce((m, i) => (cmp(i.choice.error, m) > 0 ? i.choice.error : m), items[0]!.choice.error)
  const worseItems = items.filter((i) => cmp(i.choice.error, maxErr) === 0)
  return {
    chosen: first,
    entries: items.map((i) => ({
      text: i.text,
      valueText: ratioToDecimal(i.value) ?? formatRatio(i.value),
      errorText: formatRatio(i.choice.error, '0'),
      errorMagnitude: i.choice.error,
      isExact: i.choice.cause === 'exact',
    })),
    worse: worseItems.length === 1 ? worseItems[0]!.text : null,
  }
}
