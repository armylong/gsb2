import type {
  CompiledPattern,
  CompiledReplacement,
  CapturedGroup,
  Match,
  RawMatch,
} from './types'

export interface CompiledRule {
  id: string
  name: string
  pattern: CompiledPattern
  replacement: CompiledReplacement
  /** 规则在列表中的次序，即页面说明的固定处理顺序 */
  order: number
}

/** 在一段文本上扫描单条规则，返回按位置从左到右的全部原始命中（含空命中） */
export function scanOne(text: string, rule: CompiledRule): RawMatch[] {
  const re = new RegExp(rule.pattern.regex.source, 'yd')
  const results: RawMatch[] = []
  let i = 0

  while (i <= text.length) {
    re.lastIndex = i
    const m = re.exec(text)
    if (m === null) {
      i++
      continue
    }
    const indices = (m as RegExpMatchArray & { indices?: Array<[number, number] | undefined> }).indices
    const start = m.index
    const end = start + m[0].length
    const groups: CapturedGroup[] = []
    if (indices) {
      for (let g = 1; g < indices.length; g++) {
        const range = indices[g]
        if (range) {
          groups.push({
            index: g,
            text: text.slice(range[0], range[1]),
            start: range[0],
            end: range[1],
          })
        }
      }
    }
    results.push({ start, end, text: m[0], groups, zeroLength: start === end })
    // 空命中也要向前走一步，保证一定终止、同一处不会扫两遍
    i = end === start ? end + 1 : end
  }
  return results
}

/** 按替换文案把分组实际代入 */
export function buildReplacement(raw: RawMatch, replacement: CompiledReplacement): string {
  let out = ''
  for (const token of replacement.tokens) {
    if (token.kind === 'literal') {
      out += token.value
    } else if (token.group === 0) {
      out += raw.text
    } else {
      const g = raw.groups.find((x) => x.index === token.group)
      out += g ? g.text : ''
    }
  }
  return out
}

interface Candidate extends RawMatch {
  ruleId: string
  ruleOrder: number
  ordinal: number
  replacement: string
}

/** FNV-1a 风格字符串指纹，用于生成与扫描序号无关的稳定命中 id */
function fingerprint(s: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(36)
}

/**
 * 稳定命中 id：规则 + 展签 + 命中内容 + 替换结果。
 * 不含扫描序号与绝对位置，因此在命中之前增删文字时，未变命中的 id 保持不变；
 * 命中文字本身或代入结果改变，id 才会失效（旧勾选随之自动清除）。
 * 同展签内内容与代入完全相同的多处命中共享 id，勾选时一并选中。
 */
function matchId(ruleId: string, labelId: string, c: Candidate): string {
  const sig = `${c.text}=>${c.replacement}${c.zeroLength ? '#zero' : ''}`
  return `${ruleId}::${labelId}::${fingerprint(sig)}`
}

/**
 * 跨规则扫描整篇展签并消解重叠。
 * 固定顺序（页面“处理顺序”说明与此一致）：
 *   1. 规则按列表先后；2. 同位置起点靠左优先；3. 同起点长片段优先；4. 再按规则次序与扫描序号。
 * 被压住的命中标记 blocked，永不参与替换，保证任何一处最多换一次。
 */
export function scanLabel(
  labelId: string,
  text: string,
  rules: CompiledRule[],
): Match[] {
  const candidates: Candidate[] = []
  for (const rule of rules) {
    const raws = scanOne(text, rule)
    raws.forEach((raw, ordinal) => {
      candidates.push({
        ...raw,
        ruleId: rule.id,
        ruleOrder: rule.order,
        ordinal,
        replacement: buildReplacement(raw, rule.replacement),
      })
    })
  }

  candidates.sort((a, b) => {
    if (a.start !== b.start) return a.start - b.start
    if (a.end !== b.end) return b.end - a.end // 长片段优先
    if (a.ruleOrder !== b.ruleOrder) return a.ruleOrder - b.ruleOrder
    return a.ordinal - b.ordinal
  })

  const accepted: Candidate[] = []

  const overlapsAccepted = (c: Candidate): string | undefined => {
    for (const a of accepted) {
      const overlap =
        (c.start < a.end && a.start < c.end) ||
        (c.zeroLength && a.zeroLength && c.start === a.start)
      if (overlap) return a.ruleId
    }
    return undefined
  }

  const matches: Match[] = []
  for (const c of candidates) {
    const blocker = overlapsAccepted(c)
    const blocked = blocker !== undefined
    if (!blocked) {
      accepted.push(c)
    }
    matches.push({
      id: `${c.ruleId}::${labelId}::${c.ordinal}`,
      stableId: matchId(c.ruleId, labelId, c),
      ruleId: c.ruleId,
      labelId,
      start: c.start,
      end: c.end,
      text: c.text,
      groups: c.groups,
      zeroLength: c.zeroLength,
      replacement: c.replacement,
      blocked,
      blockedByRuleId: blocker,
    })
  }

  matches.sort((a, b) => a.start - b.start || b.end - a.end || a.id.localeCompare(b.id))
  return matches
}

/** 应用勾选：入参为 stableId 集合；只接受当前仍存在、未被压住的命中，逐处拼接，每处最多换一次 */
export function applySelected(
  text: string,
  matches: Match[],
  selectedStableIds: ReadonlySet<string>,
): string {
  const chosen = matches
    .filter((m) => !m.blocked && selectedStableIds.has(m.stableId))
    .sort((a, b) => a.start - b.start)

  let out = ''
  let prev = 0
  for (const m of chosen) {
    out += text.slice(prev, m.start) + m.replacement
    prev = m.end
  }
  out += text.slice(prev)
  return out
}
