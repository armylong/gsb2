/**
 * 解析 / 校验 / 步进 / 格式化的纯逻辑实现。
 * 所有数值在内部都用「规范化十进制字符串 + 符号位」表示,
 * 运算走 bigint 缩放整数, 全程不使用 IEEE-754 浮点, 保证来回步进对得齐。
 */
import type { LocaleProfile } from './locales'
import { COMMA_LOCALE, DOT_LOCALE, normalizeWhitespace } from './locales'

/** 录入中的草稿分类 */
export type DraftKind =
  | 'empty' // 空串
  | 'incomplete' // 还没构成完整数字: "-" / "-." / "," / "1," / "1.200"(末尾零不算不完整, 这里只放结构不完整的)
  | 'complete' // 可解析的完整数字
  | 'invalid' // 含非法字符或结构错误

export interface DecimalValue {
  /** 不含符号的规范化数字串, 如 "1.5" / "0" / "0.0200"(保留录入有效精度由 precision 校验负责) */
  digits: string
  /** 负号, 单独保留是为了能表达负零 "-0" */
  negative: boolean
}

export interface AmbiguousInterpretation {
  /** 解释名称, 用于歧义选择按钮 */
  label: string
  value: DecimalValue
  /** 选中后回填到输入框的规范原文 */
  canonicalText: string
}

export type ParseOutcome =
  | { kind: 'empty' }
  | { kind: 'incomplete'; reason: string }
  | { kind: 'invalid'; reason: string }
  | { kind: 'complete'; value: DecimalValue; /** 解析时去掉的分组符个数, 供提示用 */ groupCount: number }
  | {
      kind: 'ambiguous'
      /** 原始文本, 原样展示给录入人 */
      raw: string
      interpretations: AmbiguousInterpretation[]
    }

export type ValidationCode =
  | 'ok'
  | 'precision' // 小数位超出配置精度
  | 'range' // 超出 min/max
  | 'step' // 不符合有效步长

export interface ValidationResult {
  code: ValidationCode
  message: string
}

export interface NumberConfig {
  /** 允许的最大小数位数 */
  precision: number
  /** 下界(规范化字符串), null 表示不限 */
  min: string | null
  /** 上界, null 表示不限 */
  max: string | null
  /** 有效步长(规范化字符串), null 表示不校验步长 */
  step: string | null
}

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------

/** 全角数字/符号归一, 并把各类空格统一 */
function preprocess(raw: string): string {
  // NFKC: 全角 １２３ -> 123, 全角 ．， -> .,
  const nfkc = raw.normalize('NFKC')
  return normalizeWhitespace(nfkc)
}

/** 把 "-0" / "-0.000" 这类负零识别出来; 普通比较时数值等于 0 */
export function isNegativeZero(v: DecimalValue): boolean {
  return v.negative && /^0(\.0+)?$/.test(v.digits)
}

/** 规范化十进制字符串 -> 内部值 */
export function valueFromNormalized(text: string): DecimalValue | null {
  const t = text.trim()
  if (!/^[+-]?\d+(\.\d+)?$/.test(t)) return null
  const negative = t.startsWith('-')
  const body = t.replace(/^[+-]/, '')
  const [intPart, fracPart = ''] = body.split('.')
  let digits = `${intPart.replace(/^0+(?=\d)/, '') || '0'}`
  if (fracPart) digits += `.${fracPart}`
  return { digits, negative }
}

/** 内部值 -> 规范化字符串(点号小数, 无分组), 负零保留负号 */
export function valueToNormalized(v: DecimalValue): string {
  return `${v.negative ? '-' : ''}${v.digits}`
}

/** 去掉尾随零(仅小数部分), 整数零保留 */
function trimTrailingZeros(digits: string): string {
  if (!digits.includes('.')) return digits
  const [intPart, fracPart] = digits.split('.')
  const frac = fracPart.replace(/0+$/, '')
  return frac ? `${intPart}.${frac}` : intPart
}

/** 小数位数 */
export function decimalPlaces(v: DecimalValue): number {
  const i = v.digits.indexOf('.')
  return i < 0 ? 0 : v.digits.length - i - 1
}

// ---------------------------------------------------------------------------
// 解析
// ---------------------------------------------------------------------------

function countChars(s: string, pred: (ch: string) => boolean): number {
  let n = 0
  for (const ch of s) if (pred(ch)) n++
  return n
}

/** 校验分组: 分组符之间以及两侧必须是数字, 且完整分组为 3 位 */
function groupsAreValid(body: string, groupChars: Set<string>): boolean {
  const parts: string[] = []
  let cur = ''
  for (const ch of body) {
    if (groupChars.has(ch)) {
      parts.push(cur)
      cur = ''
    } else {
      cur += ch
    }
  }
  parts.push(cur)
  if (parts.some((p) => p.length === 0)) return false
  if (parts.length === 1) return true
  // 首段 1~3 位, 其余必须 3 位, 且每段只能是数字
  if (!/^\d{1,3}$/.test(parts[0])) return false
  return parts.slice(1).every((p) => /^\d{3}$/.test(p))
}

function buildValue(numericBody: string, negative: boolean): DecimalValue {
  const hasSep = numericBody.includes('.')
  const [intRaw, fracRaw = ''] = numericBody.split('.')
  const intPart = intRaw.replace(/^0+(?=\d)/, '') || '0'
  let digits = intPart
  if (hasSep) digits += `.${fracRaw}`
  return { digits, negative }
}

/** 用指定 locale 解释文本(文本已预处理) */
function parseWithLocale(text: string, locale: LocaleProfile): ParseOutcome {
  let s = text
  let negative = false
  if (s.startsWith('-') || s.startsWith('+')) {
    negative = s.startsWith('-')
    s = s.slice(1)
  }
  if (s === '') return { kind: 'incomplete', reason: '只有符号, 还没有数字' }

  const groupSet = new Set(locale.groupSeparators)
  const dec = locale.decimalSeparator

  // 字符合法性: 数字 + 本 locale 的小数符/分组符
  for (const ch of s) {
    if (/\d/.test(ch)) continue
    if (ch === dec || groupSet.has(ch)) continue
    return { kind: 'invalid', reason: `含无法识别的字符 “${ch}”` }
  }

  const decCount = countChars(s, (ch) => ch === dec)
  if (decCount > 1) return { kind: 'invalid', reason: '小数分隔符出现了多次' }

  // 不完整形态: 只剩分隔符 / 分隔符结尾
  if (decCount === 1) {
    const [intPart, fracPart] = s.split(dec)
    const rest = `${intPart}${fracPart}`
    if (rest === '' || [...rest].every((ch) => groupSet.has(ch))) {
      return { kind: 'incomplete', reason: '小数分隔符两侧还没有数字' }
    }
    if (fracPart === '') return { kind: 'incomplete', reason: '小数点后还没有数字' }
    // 小数部分里不允许有分组符
    for (const ch of fracPart) {
      if (groupSet.has(ch)) return { kind: 'invalid', reason: '小数部分不能出现分组符' }
    }
  }

  // 分组符校验(整数段)
  const intSegment = decCount === 1 ? s.split(dec)[0] : s
  const usedGroupChars = new Set([...intSegment].filter((ch) => groupSet.has(ch)))
  if (usedGroupChars.size > 1) {
    return { kind: 'invalid', reason: '混用了多种分组符' }
  }
  if (usedGroupChars.size === 1 && !groupsAreValid(intSegment, usedGroupChars)) {
    return { kind: 'invalid', reason: '分组位数不是规范的三位一组' }
  }

  // 转成点号数字体
  let numericBody = ''
  let groupCount = 0
  for (const ch of s) {
    if (groupSet.has(ch)) {
      groupCount++
      continue
    }
    numericBody += ch === dec ? '.' : ch
  }
  // 允许省略整数位: ".5" / "-.5" -> 补前导零
  if (numericBody.startsWith('.')) numericBody = `0${numericBody}`

  if (!/^\d+(\.\d+)?$/.test(numericBody)) {
    return { kind: 'invalid', reason: '数字结构不完整' }
  }
  return { kind: 'complete', value: buildValue(numericBody, negative), groupCount }
}

/**
 * 按给定 locale 解析录入文本。
 * 关键行为:
 *  - 只有负号 / 只有分隔符 / 分隔符结尾 => incomplete, 不打断录入
 *  - source='paste' 且两种 locale 都能解释、数值又不同 => ambiguous,
 *    把选择留给录入人并保留原文
 *    (例: dot locale 下粘贴 "1.234": 可解释为小数 1.234 或千分位 1234)
 *  - source='type'(键盘录入)始终信任当前 locale, 不弹歧义, 避免录入中途被打断
 */
export function parseInput(
  raw: string,
  locale: LocaleProfile,
  source: 'type' | 'paste' = 'type',
): ParseOutcome {
  const text = preprocess(raw)
  if (text === '') return { kind: 'empty' }

  const otherLocale = locale.id === 'dot' ? COMMA_LOCALE : DOT_LOCALE
  const primary = parseWithLocale(text, locale)

  // 键盘录入: 完全信任当前 locale 的解释, 录入过程不被打扰
  if (source === 'type') return primary

  const secondary = parseWithLocale(text, otherLocale)

  // 不完整 / 空: 直接返回主 locale 结论
  if (primary.kind === 'incomplete' || primary.kind === 'empty') return primary

  const interpretations: AmbiguousInterpretation[] = []
  if (primary.kind === 'complete') {
    interpretations.push({
      label: `按${localeLabel(locale)}理解为 ${formatEditable(primary.value, locale)}`,
      value: primary.value,
      canonicalText: formatEditable(primary.value, locale),
    })
  }
  if (secondary.kind === 'complete') {
    interpretations.push({
      label: `按${localeLabel(otherLocale)}理解为 ${formatEditable(secondary.value, otherLocale)}`,
      value: secondary.value,
      canonicalText: formatEditable(secondary.value, otherLocale),
    })
  }

  const unique = dedupeInterpretations(interpretations)
  if (unique.length >= 2) {
    return { kind: 'ambiguous', raw: text, interpretations: unique }
  }
  if (unique.length === 1) {
    return {
      kind: 'complete',
      value: unique[0].value,
      groupCount: primary.kind === 'complete' ? primary.groupCount : 0,
    }
  }
  // 两种习惯都解释不了, 返回主 locale 的错误信息
  return primary
}

function localeLabel(l: LocaleProfile): string {
  return l.id === 'dot' ? '点小数习惯' : '逗号小数习惯'
}

function dedupeInterpretations(list: AmbiguousInterpretation[]): AmbiguousInterpretation[] {
  const out: AmbiguousInterpretation[] = []
  for (const item of list) {
    // 按数学数值去重: "-0" 与 "-0.000"、"1.20" 与 "1.2" 视为同一解释
    if (out.some((other) => compareDecimal(other.value, item.value) === 0)) continue
    out.push(item)
  }
  return out
}

// ---------------------------------------------------------------------------
// 校验
// ---------------------------------------------------------------------------

/** 解析规范化字符串为可选值 */
function requireValue(text: string): DecimalValue {
  const v = valueFromNormalized(text)
  if (!v) throw new Error(`非法的配置数值: ${text}`)
  return v
}

/** 比较两个内部值(带符号的数学大小), 返回 -1 / 0 / 1 */
export function compareDecimal(a: DecimalValue, b: DecimalValue): number {
  const az = isNegativeZero(a) ? { ...a, negative: false } : a
  const bz = isNegativeZero(b) ? { ...b, negative: false } : b
  if (az.negative !== bz.negative) return az.negative ? -1 : 1
  const cmp = compareAbs(az.digits, bz.digits)
  return az.negative ? -cmp : cmp
}

function splitDigits(d: string): [string, string] {
  const i = d.indexOf('.')
  return i < 0 ? [d, ''] : [d.slice(0, i), d.slice(i + 1)]
}

function compareAbs(aDigits: string, bDigits: string): number {
  const [ai, af] = splitDigits(aDigits)
  const [bi, bf] = splitDigits(bDigits)
  if (ai.length !== bi.length) return ai.length < bi.length ? -1 : 1
  const scale = Math.max(af.length, bf.length)
  const aFull = ai + af.padEnd(scale, '0')
  const bFull = bi + bf.padEnd(scale, '0')
  if (aFull === bFull) return 0
  return aFull < bFull ? -1 : 1
}

function isMultipleOf(value: DecimalValue, step: DecimalValue): boolean {
  // 统一放大到同一 scale 后做 bigint 取模
  const [, vf] = splitDigits(value.digits)
  const [, sf] = splitDigits(step.digits)
  const scale = Math.max(vf.length, sf.length)
  const vInt = BigInt((value.negative ? '-' : '') + toScaled(value.digits, scale))
  const sInt = BigInt(toScaled(step.digits, scale))
  if (sInt === 0n) return false
  return vInt % sInt === 0n
}

function toScaled(digits: string, scale: number): string {
  const [intPart, frac = ''] = splitDigits(digits)
  return intPart + frac.padEnd(scale, '0')
}

export function validate(value: DecimalValue, cfg: NumberConfig): ValidationResult {
  const places = decimalPlaces(value)
  if (places > cfg.precision) {
    return {
      code: 'precision',
      message: `小数位 ${places} 位, 超出允许精度 ${cfg.precision} 位`,
    }
  }
  if (cfg.min !== null) {
    const min = requireValue(cfg.min)
    if (compareDecimal(value, min) < 0) {
      return { code: 'range', message: `小于下界 ${cfg.min}` }
    }
  }
  if (cfg.max !== null) {
    const max = requireValue(cfg.max)
    if (compareDecimal(value, max) > 0) {
      return { code: 'range', message: `大于上界 ${cfg.max}` }
    }
  }
  if (cfg.step !== null) {
    const step = requireValue(cfg.step)
    if (!isMultipleOf(value, step)) {
      return { code: 'step', message: `不是有效步长 ${cfg.step} 的整数倍` }
    }
  }
  return { code: 'ok', message: '' }
}

// ---------------------------------------------------------------------------
// 步进(bigint 整数运算, 可往返)
// ---------------------------------------------------------------------------

function scaledBigInt(v: DecimalValue, scale: number): bigint {
  return BigInt((v.negative ? '-' : '') + toScaled(v.digits, scale))
}

function fromScaledInt(scaled: bigint, scale: number): DecimalValue {
  const negative = scaled < 0n
  const abs = scaled < 0n ? -scaled : scaled
  const str = abs.toString().padStart(scale + 1, '0')
  const intPart = scale === 0 ? str : str.slice(0, -scale)
  const fracPart = scale === 0 ? '' : str.slice(-scale)
  let digits = intPart.replace(/^0+(?=\d)/, '') || '0'
  if (scale > 0) {
    const frac = fracPart.replace(/0+$/, '')
    if (frac) digits += `.${frac}`
  }
  return { digits, negative }
}

/**
 * 按步长微调。direction: +1 增大 / -1 减小。
 * 以 step 自身的小数位作为运算 scale; 不做任何浮点运算,
 * 因此在小数边界反复 +/- 可以精确回到原值。
 * 结果受 min/max 钳制; 不在步长网格上的值先吸附到最近的网格点。
 */
export function applyStep(
  value: DecimalValue,
  cfg: NumberConfig,
  direction: 1 | -1,
): DecimalValue {
  const stepText = cfg.step ?? '1'
  const step = requireValue(stepText)
  const [, sf] = splitDigits(step.digits)
  const [, vf] = splitDigits(value.digits)
  const scale = Math.max(sf.length, vf.length, cfg.precision)

  const stepInt = BigInt(toScaled(step.digits, scale))
  let current = scaledBigInt(value, scale)

  // 吸附到网格: q = round(current / step)
  const q = roundedDiv(current, stepInt)
  const snapped = q * stepInt
  const base = snapped === current ? current : snapped
  let next = base + (direction === 1 ? stepInt : -stepInt)

  // 边界钳制
  if (cfg.min !== null) {
    const minInt = scaledBigInt(requireValue(cfg.min), scale)
    if (next < minInt) next = minInt
  }
  if (cfg.max !== null) {
    const maxInt = scaledBigInt(requireValue(cfg.max), scale)
    if (next > maxInt) next = maxInt
  }
  return fromScaledInt(next, scale)
}

function roundedDiv(a: bigint, b: bigint): bigint {
  // 对负数也成立的四舍五入(半数取远离零方向)
  const negative = (a < 0n) !== (b < 0n)
  const absA = a < 0n ? -a : a
  const absB = b < 0n ? -b : b
  const q = absA / absB
  const r = absA % absB
  const rounded = r * 2n >= absB ? q + 1n : q
  return negative ? -rounded : rounded
}

// ---------------------------------------------------------------------------
// 格式化
// ---------------------------------------------------------------------------

/**
 * 编辑态展示: 不带分组, 使用 locale 小数符; 保留录入的尾随零与负零。
 */
export function formatEditable(v: DecimalValue, locale: LocaleProfile): string {
  const body = v.digits.replace('.', locale.decimalSeparator)
  return `${v.negative ? '-' : ''}${body}`
}

/**
 * 失焦规范化展示: 带本地分组位, 使用 locale 小数符。
 * 不抹掉录入精度(尾随零保留, 让超精度提示有依据); 负零保留负号。
 */
export function formatCanonical(v: DecimalValue, locale: LocaleProfile): string {
  const [intPart, fracPart] = splitDigits(v.digits)
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, locale.primaryGroupSeparator)
  const body = fracPart ? `${grouped}${locale.decimalSeparator}${fracPart}` : grouped
  return `${v.negative ? '-' : ''}${body}`
}

/** 提交态: 永远是点号、无分组的规范化字符串(负零也保留) */
export function formatForSubmit(v: DecimalValue): string {
  return valueToNormalized(v)
}

/** 规范化但去掉无意义尾随零, 用于步进后的展示收敛 */
export function trimValue(v: DecimalValue): DecimalValue {
  return { ...v, digits: trimTrailingZeros(v.digits) }
}
