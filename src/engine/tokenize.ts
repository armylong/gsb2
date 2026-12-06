// 源文分词：把原文切成 word / space 两类 token，记录每个 token 的源文偏移，
// 并为每个词计算可用断点（字典软断点、硬连字符断点、单次出现覆盖）。

import { BREAK_DICTIONARY, SHY } from './dictionary'
import type { BreakPoint, OverrideMap, Token, WordToken } from './types'

// 词：字母/数字（含中间的连字符、撇号），允许前导成对标点与句末标点
const TOKEN_RE =
  /[([{“"']?[A-Za-z0-9§№](?:[A-Za-z0-9'’\-]*[A-Za-z0-9])?[)\].,;:!?”’"]*|\s+/g

// 整段必须留在一起的编号：(3)、[12]、§12、№7、§2026-00171-48171 之类
const UNBREAKABLE_RE =
  /^[(\[#]?\d+[)\]]?$|^[§№]\s?\d[\d\-]*[a-z]?$|^(?:No|Nr|Fig|Eq)\.?\s?\d+[a-z]?$/i

// 编号引导词：自身不可断，且与后面的编号粘连（No. 7 不允许在中间换行）
const GLUE_LABEL_RE = /^(?:No|Nr|Fig|Eq)\.?$/i

function coreRange(text: string): [number, number] {
  let s = 0
  let e = text.length
  while (s < e && /[([{“"']/.test(text[s])) s++
  while (e > s && /[)\]}.,;:!?”"']/.test(text[e - 1])) e--
  // 全是标点的极端情况
  if (s === e) return [0, text.length]
  return [s, e]
}

function dictionaryBreaks(text: string, coreStart: number, coreEnd: number): BreakPoint[] {
  const core = text.slice(coreStart, coreEnd)
  if (core.includes('-') || core.includes("'") || core.includes('’')) return []
  const entry = BREAK_DICTIONARY[core.toLowerCase()]
  if (!entry) return []
  const out: BreakPoint[] = []
  let delta = 0
  for (const ch of entry) {
    if (ch === SHY) {
      out.push({ index: coreStart + delta, origin: 'dictionary', hard: false })
    } else {
      delta++
    }
  }
  return out
}

function hardHyphenBreaks(text: string, coreStart: number, coreEnd: number): BreakPoint[] {
  const out: BreakPoint[] = []
  for (let i = coreStart + 1; i < coreEnd; i++) {
    // 断点在连字符之后：左半段保留原文连字符
    if (text[i - 1] === '-') {
      out.push({ index: i, origin: 'hard', hard: true })
    }
  }
  return out
}

function applyOverrides(
  breaks: BreakPoint[],
  override: number[] | undefined,
): BreakPoint[] {
  if (!override) return breaks
  // 自定义覆盖：以用户给的 index 集合为准，来源全部标 custom，软断点
  return [...override]
    .sort((a, b) => a - b)
    .map((index) => ({ index, origin: 'custom' as const, hard: false }))
}

function legalize(breaks: BreakPoint[], coreStart: number, coreEnd: number): BreakPoint[] {
  // 软断点两侧至少各留 2 个字母/数字；硬连字符断点两侧各留 1 个
  const seen = new Set<number>()
  const out: BreakPoint[] = []
  for (const b of breaks) {
    if (seen.has(b.index)) continue
    if (b.index <= coreStart || b.index >= coreEnd) continue
    const leftLen = b.index - coreStart
    const rightLen = coreEnd - b.index
    if (b.hard) {
      if (leftLen < 1 || rightLen < 1) continue
    } else if (leftLen < 2 || rightLen < 2) {
      continue
    }
    seen.add(b.index)
    out.push(b)
  }
  return out.sort((a, b) => a.index - b.index)
}

export function tokenize(source: string, overrides: OverrideMap = {}): Token[] {
  const tokens: Token[] = []
  const occurrenceCount = new Map<string, number>()
  const re = new RegExp(TOKEN_RE)
  let m: RegExpExecArray | null
  let seq = 0

  while ((m = re.exec(source)) !== null) {
    const raw = m[0]
    const start = m.index
    const end = start + raw.length

    if (/^\s+$/.test(raw)) {
      tokens.push({
        kind: 'space',
        id: `s${seq++}`,
        start,
        end,
        text: raw,
        paragraphBreak: /\n\s*\n/.test(raw),
      })
      continue
    }

    const [coreStart, coreEnd] = coreRange(raw)
    const core = raw.slice(coreStart, coreEnd)
    const unbreakable = UNBREAKABLE_RE.test(core) || GLUE_LABEL_RE.test(core)
    const glueAfter = GLUE_LABEL_RE.test(core)
    const occ = occurrenceCount.get(raw) ?? 0
    occurrenceCount.set(raw, occ + 1)
    const id = `w${seq++}`

    let breaks: BreakPoint[] = []
    if (!unbreakable) {
      const dict = dictionaryBreaks(raw, coreStart, coreEnd)
      const hard = hardHyphenBreaks(raw, coreStart, coreEnd)
      // 硬连字符断点优先；字典断点补位
      const merged = [...hard, ...dict.filter((b) => !hard.some((h) => h.index === b.index))]
      breaks = legalize(applyOverrides(merged, overrides[`${raw}#${occ}`]), coreStart, coreEnd)
    }

    const word: WordToken = {
      kind: 'word',
      id,
      start,
      end,
      text: raw,
      coreStart,
      coreEnd,
      breaks,
      unbreakable,
      glueAfter,
      occurrence: occ,
    }
    tokens.push(word)
  }

  return tokens
}

/** 按 token id 建索引 */
export function indexTokens(tokens: Token[]): Map<string, WordToken> {
  const map = new Map<string, WordToken>()
  for (const t of tokens) {
    if (t.kind === 'word') map.set(t.id, t)
  }
  return map
}
