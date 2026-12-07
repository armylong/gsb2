import { tokenize, describeToken } from './tokenizer'
import { compareItems, compareLiteral } from './comparators'
import type { CompareMode, DiffExplanation, Item, PriorityRule, RankedItem, TiePolicy, Token } from './types'

export interface SortResult {
  ranked: RankedItem[]
  /** id -> 位次 */
  positionById: Record<string, number>
}

/** 按指定模式排序并计算每项相对录入顺序的位移 */
export function sortItems(
  items: Item[],
  mode: CompareMode,
  rules: PriorityRule[],
  tiePolicy: TiePolicy
): SortResult {
  const tokensById = new Map<string, Token[]>(items.map((it) => [it.id, tokenize(it.code)]))
  const sorted = [...items].sort((a, b) =>
    compareItems(
      a,
      b,
      tokensById.get(a.id) as Token[],
      tokensById.get(b.id) as Token[],
      mode,
      rules,
      tiePolicy
    ).cmp
  )
  const ranked: RankedItem[] = sorted.map((item, position) => ({
    ...item,
    tokens: tokensById.get(item.id) as Token[],
    position,
    move: position - item.entryIndex
  }))
  const positionById: Record<string, number> = {}
  ranked.forEach((r) => {
    positionById[r.id] = r.position
  })
  return { ranked, positionById }
}

/** 解释两项在指定模式下第一次出现区别的片段 */
export function explainDiff(
  a: Item,
  b: Item,
  mode: CompareMode,
  rules: PriorityRule[],
  tiePolicy: TiePolicy
): DiffExplanation {
  const ta = tokenize(a.code)
  const tb = tokenize(b.code)
  const outcome = compareItems(a, b, ta, tb, mode, rules, tiePolicy)
  const lines: string[] = []

  lines.push(`比较模式: ${modeName(mode)}; 等值策略: ${tiePolicy === 'stable' ? '保持录入顺序' : '继续比后续片段'}`)
  lines.push(`「${a.code}」片段: ${ta.map(describeToken).join(' | ') || '(空)'}`)
  lines.push(`「${b.code}」片段: ${tb.map(describeToken).join(' | ') || '(空)'}`)

  const firstDiffIndex =
    mode === 'literal' ? literalFirstDiff(a.code, b.code) : tokenFirstDiff(ta, tb, outcome.firstDiffIndex)

  if (firstDiffIndex >= 0 && mode !== 'literal') {
    const x = ta[firstDiffIndex]
    const y = tb[firstDiffIndex]
    if (x && y) {
      lines.push(`第 ${firstDiffIndex + 1} 个片段首次出现区别: ${describeToken(x)}  ↔  ${describeToken(y)}`)
    } else if (x) {
      lines.push(`第 ${firstDiffIndex + 1} 个片段首次出现区别: 前者还有 ${describeToken(x)}, 后者已结束`)
    } else if (y) {
      lines.push(`第 ${firstDiffIndex + 1} 个片段首次出现区别: 后者还有 ${describeToken(y)}, 前者已结束`)
    }
  } else if (mode === 'literal' && firstDiffIndex >= 0) {
    lines.push(`第 ${firstDiffIndex + 1} 个字符首次出现区别: 「${a.code[firstDiffIndex] ?? '∅'}」 ↔ 「${b.code[firstDiffIndex] ?? '∅'}」`)
  } else {
    lines.push('两者片段完全等值, 没有出现分歧的片段(次序由等值策略决定)')
  }

  lines.push(outcome.reason || '两项完全等值')
  const result: DiffExplanation['result'] = outcome.cmp < 0 ? 'a-first' : outcome.cmp > 0 ? 'b-first' : 'equal'
  lines.push(
    result === 'equal'
      ? '结论: 等值'
      : `结论: ${result === 'a-first' ? `「${a.code}」` : `「${b.code}」`}排在前面`
  )

  return { aId: a.id, bId: b.id, aTokens: ta, bTokens: tb, firstDiffIndex, mode, lines, result }
}

function tokenFirstDiff(ta: Token[], tb: Token[], fallback: number): number {
  const n = Math.min(ta.length, tb.length)
  for (let i = 0; i < n; i++) {
    if (ta[i].kind !== tb[i].kind || ta[i].raw !== tb[i].raw) return i
  }
  if (ta.length !== tb.length) return n
  return fallback >= 0 ? fallback : -1
}

function literalFirstDiff(a: string, b: string): number {
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return i
  return a.length === b.length ? -1 : n
}

export function modeName(mode: CompareMode): string {
  return mode === 'literal' ? '字面比较' : mode === 'numeric' ? '数字片段(自然序)' : '自定优先词'
}

/** 供列表里每项展示"为什么在这"的单行依据 */
export function reasonAgainst(
  item: Item,
  predecessor: Item | null,
  mode: CompareMode,
  rules: PriorityRule[],
  tiePolicy: TiePolicy
): string {
  if (!predecessor) return '该列首位'
  const outcome = compareItems(
    predecessor,
    item,
    tokenize(predecessor.code),
    tokenize(item.code),
    mode,
    rules,
    tiePolicy
  )
  return `紧随「${predecessor.code}」: ${outcome.reason || '等值, 录入顺序兜底'}`
}

export { compareLiteral }
