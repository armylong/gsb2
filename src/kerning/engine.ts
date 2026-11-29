// 字距引擎：规则解析、冲突检测、逐字定位、规则试用对比、窄框换行排版

import type { FontDef, GroupDef, GroupRule, PairOverride, RuleSet } from './types'

export const CELL = 10
export const EM = 70
export const FALLBACK_ADVANCE = 40

export type RuleSource =
  | { kind: 'override'; rule: PairOverride }
  | { kind: 'group'; rule: GroupRule; leftGroup: GroupDef; rightGroup: GroupDef }
  | { kind: 'default' }

export interface KernResult {
  value: number
  source: RuleSource
}

export interface Conflict {
  side: 'left' | 'right'
  char: string
  groupIds: string[]
}

export function advanceOf(font: FontDef, ch: string): number {
  return font.find((l) => l.ch === ch)?.advance ?? FALLBACK_ADVANCE
}

/** 同一字母被同侧多个组收下 → 未解决的组关系 */
export function findConflicts(rs: RuleSet): Conflict[] {
  const out: Conflict[] = []
  const check = (groups: GroupDef[], side: 'left' | 'right') => {
    const seen = new Map<string, string[]>()
    for (const g of groups) {
      for (const ch of new Set([...g.chars])) {
        if (ch === ' ') continue
        const arr = seen.get(ch) ?? []
        arr.push(g.id)
        seen.set(ch, arr)
      }
    }
    for (const [char, groupIds] of seen) {
      if (groupIds.length > 1) out.push({ side, char, groupIds })
    }
  }
  check(rs.leftGroups, 'left')
  check(rs.rightGroups, 'right')
  return out
}

/** 解析一对相邻字母的字距：单独规则（含 0）优先，其次组规则，否则默认 0 */
export function resolveKern(rs: RuleSet, a: string, b: string): KernResult {
  const ov = rs.pairOverrides.find((o) => o.left === a && o.right === b)
  if (ov) return { value: ov.value, source: { kind: 'override', rule: ov } }
  const lg = rs.leftGroups.find((g) => g.chars.includes(a))
  const rg = rs.rightGroups.find((g) => g.chars.includes(b))
  if (lg && rg) {
    const rule = rs.groupRules.find(
      (r) => r.leftGroupId === lg.id && r.rightGroupId === rg.id,
    )
    if (rule) return { value: rule.value, source: { kind: 'group', rule, leftGroup: lg, rightGroup: rg } }
  }
  return { value: 0, source: { kind: 'default' } }
}

export function describeSource(s: RuleSource): string {
  if (s.kind === 'override') return `单独规则 ${s.rule.left}·${s.rule.right} = ${s.rule.value}`
  if (s.kind === 'group')
    return `组规则「${s.leftGroup.name} → ${s.rightGroup.name}」= ${s.rule.value}`
  return '默认（无任何规则，字距 0）'
}

export interface PairInstance {
  index: number
  a: string
  b: string
  kern: number
  source: RuleSource
}

/** 文本中所有相邻字对（空格不参与字距）。rs 为 null 表示默认字距（全 0） */
export function analyzePairs(text: string, rs: RuleSet | null): PairInstance[] {
  const out: PairInstance[] = []
  for (let i = 0; i < text.length - 1; i++) {
    const a = text[i]
    const b = text[i + 1]
    if (a === ' ' || b === ' ') continue
    const r = rs ? resolveKern(rs, a, b) : { value: 0, source: { kind: 'default' } as RuleSource }
    out.push({ index: i, a, b, kern: r.value, source: r.source })
  }
  return out
}

export interface Positioned {
  ch: string
  x: number
  advance: number
  kernBefore: number
}

/** 逐字排版位置（单行）。字距落在后一个字的 kernBefore 上 */
export function positionChars(text: string, font: FontDef, rs: RuleSet | null): Positioned[] {
  const out: Positioned[] = []
  let x = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    const prev = i > 0 ? text[i - 1] : null
    const kern = rs && prev && prev !== ' ' && ch !== ' ' ? resolveKern(rs, prev, ch).value : 0
    x += kern
    const advance = advanceOf(font, ch)
    out.push({ ch, x, advance, kernBefore: kern })
    x += advance
  }
  return out
}

// ---------- 规则试用 ----------

export type TrialRule =
  | { kind: 'pair'; left: string; right: string; value: number }
  | { kind: 'group'; leftGroupId: string; rightGroupId: string; value: number }

export interface TrialOccurrence {
  index: number
  a: string
  b: string
  before: number
  after: number
  changed: boolean
  /** 被单独规则盖住，组规则试不上去 */
  masked: boolean
  note: string
}

/** 试一条规则，找出文本里实际受影响 / 被盖住的每一处 */
export function diffTrial(text: string, rs: RuleSet, trial: TrialRule): TrialOccurrence[] {
  const out: TrialOccurrence[] = []
  const lg = trial.kind === 'group' ? rs.leftGroups.find((g) => g.id === trial.leftGroupId) : null
  const rg = trial.kind === 'group' ? rs.rightGroups.find((g) => g.id === trial.rightGroupId) : null
  if (trial.kind === 'group' && (!lg || !rg)) return []
  for (let i = 0; i < text.length - 1; i++) {
    const a = text[i]
    const b = text[i + 1]
    if (a === ' ' || b === ' ') continue
    let applies: boolean
    if (trial.kind === 'pair') applies = a === trial.left && b === trial.right
    else applies = !!lg!.chars.includes(a) && !!rg!.chars.includes(b)
    if (!applies) continue
    const before = resolveKern(rs, a, b)
    const ov = rs.pairOverrides.find((o) => o.left === a && o.right === b)
    let after = before.value
    let masked = false
    let note = ''
    if (trial.kind === 'pair') {
      after = trial.value
      if (ov) note = `已有单独规则 ${a}·${b}=${ov.value}，应用后会被替换`
    } else if (ov) {
      masked = true
      note = `被单独规则 ${a}·${b}=${ov.value} 盖住，组规则对此对不生效`
    } else {
      after = trial.value
    }
    out.push({ index: i, a, b, before: before.value, after, changed: before.value !== after, masked, note })
  }
  return out
}

// ---------- 窄框换行 ----------

export interface LaidChar {
  ch: string
  x: number
  advance: number
  kernBefore: number
  /** 长词被拆开换行时，本字是新行首字：与上一行末字不算一对，字距强制为 0 */
  breakBefore: boolean
}

export interface LaidLine {
  chars: LaidChar[]
  width: number
}

/**
 * 贪心换行。字距只在一行之内计算：
 * 上一行末字与下一行首字永远不构成字对（breakBefore 标记处字距为 0）。
 */
export function layoutLines(
  text: string,
  font: FontDef,
  rs: RuleSet | null,
  maxWidth: number,
): LaidLine[] {
  const adv = (ch: string) => advanceOf(font, ch)
  const kernOf = (a: string, b: string) =>
    rs && a !== ' ' && b !== ' ' ? resolveKern(rs, a, b).value : 0
  const spaceAdv = adv(' ')
  const lines: LaidLine[] = []
  let cur: LaidChar[] = []
  let curX = 0

  const push = (ch: string, kern: number, brk: boolean) => {
    const k = cur.length === 0 ? 0 : kern // 行首不背字距
    curX += k
    cur.push({ ch, x: curX, advance: adv(ch), kernBefore: cur.length === 0 ? 0 : kern, breakBefore: brk })
    curX += adv(ch)
  }
  const flush = () => {
    if (cur.length) lines.push({ chars: cur, width: curX })
    cur = []
    curX = 0
  }
  /** 单词比整行还宽时按字拆开，跨行处字距为 0 */
  const addWordSplitting = (word: string) => {
    let prev: string | null = null
    for (const c of word) {
      const k = prev ? kernOf(prev, c) : 0
      if (cur.length && curX + k + adv(c) > maxWidth) {
        flush()
        push(c, 0, true)
      } else {
        push(c, k, false)
      }
      prev = c
    }
  }

  const words = text.split(' ').filter((w) => w.length > 0)
  for (const word of words) {
    const chars = [...word]
    const wordW = chars.reduce((s, c, i) => s + adv(c) + (i ? kernOf(chars[i - 1], c) : 0), 0)
    const need = (cur.length ? spaceAdv : 0) + wordW
    if (cur.length && curX + need > maxWidth) flush()
    if (wordW > maxWidth) {
      addWordSplitting(word)
    } else {
      if (cur.length) push(' ', 0, false)
      chars.forEach((c, i) => push(c, i ? kernOf(chars[i - 1], c) : 0, false))
    }
  }
  flush()
  return lines
}
