import type { CompareMode, Item, PriorityRule, TiePolicy, Token } from './types'
import { describeToken } from './tokenizer'

export interface CmpOutcome {
  /** -1 = a 在前, 1 = b 在前, 0 = 等值 */
  cmp: number
  /** 第一个有区别的片段下标, 等值为 -1 */
  firstDiffIndex: number
  /** 决定次序的依据(人话) */
  reason: string
}

const DEFAULT_RANK = 1000

/** 字面比较: 直接按编号原文逐字符比代码点, 空格、前导零、中文全部参与 */
export function compareLiteral(a: Item, b: Item): CmpOutcome {
  const len = Math.min(a.code.length, b.code.length)
  for (let i = 0; i < len; i++) {
    if (a.code[i] !== b.code[i]) {
      const cmp = a.code[i] < b.code[i] ? -1 : 1
      return {
        cmp,
        firstDiffIndex: i,
        reason: `第 ${i + 1} 个字符「${a.code[i]}」与「${b.code[i]}」字面代码点不同, ${cmp < 0 ? '前者' : '后者'}靠前`
      }
    }
  }
  if (a.code.length !== b.code.length) {
    const cmp = a.code.length < b.code.length ? -1 : 1
    return {
      cmp,
      firstDiffIndex: len,
      reason: `前 ${len} 个字符完全相同, ${cmp < 0 ? '前者更短' : '后者更短'}, 短者靠前`
    }
  }
  return { cmp: 0, firstDiffIndex: -1, reason: '' }
}

/**
 * 数字片段(自然序)比较:
 * - 中间空格跳过, 不参与次序(但仍保留在片段里, 解释可见)
 * - 数字片段按数值比; 文本片段按字面代码点比
 * - 数字片段排在文本片段之前
 * - 数值相同(如 02 与 2)视为本片段等值, 继续比后面的片段;
 *   全部片段耗尽仍等值时, continue 模式再按原文字面兜底, stable 模式回录入序
 */
export function compareNumeric(
  ta: Token[],
  tb: Token[],
  tiePolicy: TiePolicy,
  entryA: number,
  entryB: number
): CmpOutcome {
  let ia = 0
  let ib = 0
  let firstDiff = -1
  const note = (i: number) => (firstDiff === -1 ? i : firstDiff)

  while (ia < ta.length || ib < tb.length) {
    while (ia < ta.length && ta[ia].kind === 'space') ia++
    while (ib < tb.length && tb[ib].kind === 'space') ib++
    if (ia >= ta.length && ib >= tb.length) break
    if (ia >= ta.length) {
      return { cmp: -1, firstDiffIndex: note(ib), reason: `前者片段先耗尽, 前者靠前` }
    }
    if (ib >= tb.length) {
      return { cmp: 1, firstDiffIndex: note(ia), reason: `后者片段先耗尽, 后者靠前` }
    }
    const x = ta[ia]
    const y = tb[ib]
    if (x.kind === 'num' && y.kind === 'num') {
      if (x.num !== y.num) {
        const cmp = (x.num as number) < (y.num as number) ? -1 : 1
        return {
          cmp,
          firstDiffIndex: note(ia),
          reason: `${describeToken(x)}与${describeToken(y)}数值不同, ${cmp < 0 ? '前者' : '后者'}靠前`
        }
      }
      if (x.raw !== y.raw) firstDiff = note(ia) // 数值相同但字面不同(前导零), 记录但继续
    } else if (x.kind === 'text' && y.kind === 'text') {
      if (x.raw !== y.raw) {
        const cmp = x.raw < y.raw ? -1 : 1
        return {
          cmp,
          firstDiffIndex: note(ia),
          reason: `${describeToken(x)}与${describeToken(y)}字面不同, ${cmp < 0 ? '前者' : '后者'}靠前`
        }
      }
    } else {
      // 类型不同: 数字片段排在文本片段之前
      const cmp = x.kind === 'num' ? -1 : 1
      return {
        cmp,
        firstDiffIndex: note(ia),
        reason: `${describeToken(x)}与${describeToken(y)}片段类型不同, 数字片段排在文字片段之前, ${cmp < 0 ? '前者' : '后者'}靠前`
      }
    }
    ia++
    ib++
  }

  // 全部有效片段等值
  if (tiePolicy === 'continue') {
    const lit = compareRawLiteral(ta, tb)
    if (lit !== 0) {
      return {
        cmp: lit,
        firstDiffIndex: firstDiff === -1 ? rawDiffIndex(ta, tb) : firstDiff,
        reason: `各片段数值/文字均等值, 继续按原文字面兜底(前导零、空格在此生效), ${lit < 0 ? '前者' : '后者'}靠前`
      }
    }
  }
  if (entryA !== entryB) {
    return {
      cmp: entryA < entryB ? -1 : 1,
      firstDiffIndex: firstDiff,
      reason:
        tiePolicy === 'stable'
          ? `比较结果等值, 按录入顺序保持原次序, ${entryA < entryB ? '前者' : '后者'}录入更早`
          : `字面也完全相同, 按录入顺序兜底`
    }
  }
  return { cmp: 0, firstDiffIndex: firstDiff, reason: '' }
}

/** 命中的第一条规则(规则表自上而下); 无命中返回默认 rank */
export function matchedRule(item: Item, rules: PriorityRule[]): { rule: PriorityRule | null; rank: number } {
  const hasNumber = item.code.split('').some((c) => c >= '0' && c <= '9')
  for (const rule of rules) {
    if (rule.kind === 'prefix' && item.code.startsWith(rule.pattern)) return { rule, rank: rule.rank }
    if (rule.kind === 'suffix' && item.code.endsWith(rule.pattern)) return { rule, rank: rule.rank }
    if (rule.kind === 'exact' && item.code === rule.pattern) return { rule, rank: rule.rank }
    if (rule.kind === 'missing-number' && !hasNumber) return { rule, rank: rule.rank }
  }
  return { rule: null, rank: DEFAULT_RANK }
}

/** 自定优先词比较: 先比命中规则的优先级, 等值再按 tiePolicy 决定 */
export function compareCustom(
  a: Item,
  b: Item,
  ta: Token[],
  tb: Token[],
  rules: PriorityRule[],
  tiePolicy: TiePolicy
): CmpOutcome {
  const ma = matchedRule(a, rules)
  const mb = matchedRule(b, rules)
  if (ma.rank !== mb.rank) {
    const cmp = ma.rank < mb.rank ? -1 : 1
    const ra = ma.rule ? ruleName(ma.rule) : '未命中任何规则(默认优先级)'
    const rb = mb.rule ? ruleName(mb.rule) : '未命中任何规则(默认优先级)'
    return {
      cmp,
      firstDiffIndex: 0,
      reason: `优先词级别不同: 前者命中「${ra}」级别 ${ma.rank}, 后者命中「${rb}」级别 ${mb.rank}, ${cmp < 0 ? '前者' : '后者'}靠前`
    }
  }
  const sameRule = ma.rule?.id === mb.rule?.id
  const head: CmpOutcome = {
    cmp: 0,
    firstDiffIndex: -1,
    reason: sameRule && ma.rule ? `两者同属规则「${ruleName(ma.rule)}」(级别 ${ma.rank})` : `两者优先词级别同为 ${ma.rank}`
  }
  if (tiePolicy === 'stable') {
    if (a.entryIndex !== b.entryIndex) {
      return {
        ...head,
        cmp: a.entryIndex < b.entryIndex ? -1 : 1,
        reason: `${head.reason}, 等值保持录入顺序, ${a.entryIndex < b.entryIndex ? '前者' : '后者'}录入更早`
      }
    }
    return head
  }
  const rest = compareNumeric(ta, tb, 'continue', a.entryIndex, b.entryIndex)
  if (rest.cmp === 0) return { ...head, firstDiffIndex: rest.firstDiffIndex }
  return {
    ...rest,
    reason: `${head.reason}, 等值后继续比后面的片段 —— ${rest.reason}`
  }
}

export function compareItems(
  a: Item,
  b: Item,
  ta: Token[],
  tb: Token[],
  mode: CompareMode,
  rules: PriorityRule[],
  tiePolicy: TiePolicy
): CmpOutcome {
  if (mode === 'literal') {
    const lit = compareLiteral(a, b)
    if (lit.cmp !== 0) return lit
    return a.entryIndex < b.entryIndex
      ? { cmp: -1, firstDiffIndex: lit.firstDiffIndex, reason: '字面完全相同, 按录入顺序兜底' }
      : a.entryIndex > b.entryIndex
        ? { cmp: 1, firstDiffIndex: lit.firstDiffIndex, reason: '字面完全相同, 按录入顺序兜底' }
        : lit
  }
  if (mode === 'numeric') return compareNumeric(ta, tb, tiePolicy, a.entryIndex, b.entryIndex)
  return compareCustom(a, b, ta, tb, rules, tiePolicy)
}

function ruleName(rule: PriorityRule): string {
  switch (rule.kind) {
    case 'prefix':
      return `前缀「${rule.pattern}」`
    case 'suffix':
      return `后缀「${rule.pattern}」`
    case 'exact':
      return `精确「${rule.pattern}」`
    case 'missing-number':
      return '缺号条目'
  }
}

function compareRawLiteral(ta: Token[], tb: Token[]): number {
  const a = ta.map((t) => t.raw).join('')
  const b = tb.map((t) => t.raw).join('')
  return a < b ? -1 : a > b ? 1 : 0
}

function rawDiffIndex(ta: Token[], tb: Token[]): number {
  const n = Math.min(ta.length, tb.length)
  for (let i = 0; i < n; i++) if (ta[i].raw !== tb[i].raw) return i
  return n
}
