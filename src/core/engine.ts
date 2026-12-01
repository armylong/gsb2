import type {
  DocSection,
  DocumentAnalysis,
  Hit,
  HitKind,
  HitTrace,
  Paragraph,
  RepeatInfo,
  SectionType,
  TermRule,
  TermVariant,
  VariantKind,
  VariantStatus,
} from './types'

export interface ParagraphMeta extends Paragraph {
  sectionTitle: string
  sectionType: SectionType
  sectionIndex: number
  paragraphIndex: number
}

interface Candidate {
  paragraph: ParagraphMeta
  rule: TermRule
  ruleIndex: number
  variant: TermVariant
  start: number
  end: number
  text: string
  kind: VariantKind
  status: VariantStatus
  /** 是否是规则首选词的直接出现 */
  preferredForm: boolean
  order: number
  note?: string
}

const SENTENCE_END = new Set(['。', '！', '？', '!', '?', '；', ';', '\n'])
const OPEN_PARENS = new Set(['（', '('])
const CLOSE_PARENS = new Set(['）', ')'])

export function ruleScopeLabel(rule: TermRule): string {
  return rule.sectionTypes === 'all' ? '全部章节' : rule.sectionTypes.join(' / ')
}

export function ruleLanguageLabel(rule: TermRule): string {
  if (rule.language === 'all') return '所有语言'
  return rule.language === 'zh' ? '中文' : '英文'
}

export function flattenParagraphs(sections: DocSection[]): ParagraphMeta[] {
  return sections.flatMap((section, sectionIndex) =>
    section.paragraphs.map((paragraph, paragraphIndex) => ({
      ...paragraph,
      sectionTitle: section.title,
      sectionType: section.type,
      sectionIndex,
      paragraphIndex,
    })),
  )
}

export function paragraphTexts(corpus: { sections: DocSection[] }): Record<string, string> {
  const texts: Record<string, string> = {}
  flattenParagraphs(corpus.sections).forEach((paragraph) => {
    texts[paragraph.id] = paragraph.text
  })
  return texts
}

function isRuleApplicable(rule: TermRule, paragraph: ParagraphMeta): boolean {
  if (rule.language !== 'all' && rule.language !== paragraph.lang) return false
  return rule.sectionTypes === 'all' || rule.sectionTypes.includes(paragraph.sectionType)
}

function isAsciiWordChar(char: string | undefined): boolean {
  return !!char && /[A-Za-z0-9_]/.test(char)
}

/**
 * 查找出现位置。中文按子串计数；英文要求左右不是字母/数字，避免 "app" 命中 "application" 内部。
 * 英文不区分大小写，但保留原文大小写。
 */
function findOccurrences(haystack: string, needle: string, lang: Paragraph['lang']): number[] {
  if (!needle) return []
  const positions: number[] = []
  if (lang === 'zh') {
    let from = 0
    while (from <= haystack.length - needle.length) {
      const index = haystack.indexOf(needle, from)
      if (index === -1) break
      positions.push(index)
      from = index + 1
    }
    return positions
  }
  const lowerNeedle = needle.toLowerCase()
  const lowerHaystack = haystack.toLowerCase()
  let from = 0
  while (from <= lowerHaystack.length - lowerNeedle.length) {
    const index = lowerHaystack.indexOf(lowerNeedle, from)
    if (index === -1) break
    if (
      !isAsciiWordChar(haystack[index - 1]) &&
      !isAsciiWordChar(haystack[index + needle.length])
    ) {
      positions.push(index)
    }
    from = index + 1
  }
  return positions
}

interface ParenInfo {
  inside: boolean
  privileged: boolean
}

/**
 * 判断某个命中是否处在括号内，以及这个括号是否紧跟在首选全称之后（如“知识库（KB）”）。
 * 跨行、未闭合的括号不享受特许。
 */
function inspectParens(text: string, start: number, end: number, preferred: string): ParenInfo {
  let depth = 0
  let openIndex = -1
  for (let i = 0; i < start; i += 1) {
    const char = text[i]
    if (char === '\n') {
      depth = 0
      openIndex = -1
      continue
    }
    if (OPEN_PARENS.has(char)) {
      depth += 1
      openIndex = i
    } else if (CLOSE_PARENS.has(char)) {
      depth = Math.max(0, depth - 1)
      if (depth === 0) openIndex = -1
    }
  }
  if (depth <= 0 || openIndex < 0) return { inside: false, privileged: false }
  let closes = false
  for (let cursor = end; cursor < text.length; cursor += 1) {
    if (CLOSE_PARENS.has(text[cursor])) {
      closes = true
      break
    }
    if (OPEN_PARENS.has(text[cursor]) || text[cursor] === '\n') break
  }
  if (!closes) return { inside: false, privileged: false }
  const beforeOpen = text.slice(Math.max(0, openIndex - 30), openIndex).trimEnd()
  return { inside: true, privileged: beforeOpen.endsWith(preferred) }
}

function classifyVariant(
  text: string,
  rule: TermRule,
  variant: TermVariant,
  start: number,
  end: number,
): { status: VariantStatus; kind: VariantKind; note?: string } {
  if (variant.status === 'parenthetical') {
    const parens = inspectParens(text, start, end, rule.preferred)
    if (parens.inside && parens.privileged) {
      return {
        status: 'parenthetical',
        kind: 'parenthetical',
        note: `括号内特许简写：紧跟在“${rule.preferred}”之后`,
      }
    }
    return {
      status: 'replace',
      kind: 'replace',
      note: parens.inside
        ? `括号内简写只能紧跟在首选全称之后，如“${rule.preferred}（${variant.text}）”；当前括号前不是全称`
        : '括号外的缩写，应写全称',
    }
  }
  if (variant.status === 'allowed') {
    return { status: 'allowed', kind: 'allowed', note: variant.note }
  }
  return { status: 'replace', kind: 'replace', note: variant.note }
}

/**
 * 收集所有候选命中：同一条规则的每个变体 + 首选词，逐次出现。
 * 首选词单独作为候选，用来区分“已合规”与“应替换”。
 */
function buildCandidates(
  paragraphs: ParagraphMeta[],
  rules: TermRule[],
  texts: Record<string, string>,
): Candidate[] {
  const candidates: Candidate[] = []
  paragraphs.forEach((paragraph) => {
    const text = texts[paragraph.id] ?? paragraph.text
    const seen = new Set<string>()
    rules.forEach((rule, ruleIndex) => {
      if (!isRuleApplicable(rule, paragraph)) return
      const push = (variant: TermVariant, start: number, preferredForm: boolean) => {
        const end = start + variant.text.length
        const dedupeKey = `${rule.id}@${start}-${end}`
        if (seen.has(dedupeKey)) return
        seen.add(dedupeKey)
        const classification = classifyVariant(text, rule, variant, start, end)
        candidates.push({
          paragraph,
          rule,
          ruleIndex,
          variant,
          start,
          end,
          text: text.slice(start, end),
          kind: preferredForm ? 'preferred' : classification.kind,
          status: preferredForm ? 'preferred' : classification.status,
          preferredForm,
          note: preferredForm ? rule.note ?? '首选写法' : classification.note,
          order: 0,
        })
      }
      rule.variants.forEach((variant) => {
        findOccurrences(text, variant.text, paragraph.lang).forEach((start) =>
          push(variant, start, false),
        )
      })
      findOccurrences(text, rule.preferred, paragraph.lang).forEach((start) =>
        push({ text: rule.preferred, status: 'allowed' }, start, true),
      )
    })
  })

  return candidates.sort(compareCandidates).map((candidate, index) => ({ ...candidate, order: index + 1 }))
}

export function candidateKey(candidate: {
  paragraph: { id: string }
  rule: { id: string }
  start: number
  end: number
}): string {
  return `${candidate.paragraph.id}#${candidate.rule.id}@${candidate.start}-${candidate.end}`
}

function compareCandidates(a: Candidate, b: Candidate): number {
  return (
    b.text.length - a.text.length ||
    b.rule.priority - a.rule.priority ||
    scopeSpecificity(b.rule) - scopeSpecificity(a.rule) ||
    a.ruleIndex - b.ruleIndex ||
    a.start - b.start
  )
}

function scopeSpecificity(rule: TermRule): number {
  return rule.sectionTypes === 'all' ? 0 : 1
}

function sameSpan(a: Candidate, b: Candidate): boolean {
  return a.start === b.start && a.end === b.end
}

function containsOuter(outer: Candidate, inner: Candidate): boolean {
  return outer.start <= inner.start && outer.end >= inner.end && !sameSpan(outer, inner)
}

function overlap(a: Candidate, b: Candidate): boolean {
  return a.start < b.end && a.end > b.start
}

/**
 * 判定次序回溯：把同一段段落中“跨度相交”的所有候选按全局排序列出，
 * 每条给出 selected / nested / rejected 以及原因。
 */
function buildTrace(
  candidates: Candidate[],
  acceptedKeys: Set<string>,
  nestedKeys: Set<string>,
): HitTrace[] {
  return candidates.map((candidate) => {
    const key = candidateKey(candidate)
    let verdict: HitTrace['verdict'] = 'rejected'
    let reason = '与优先命中重叠，判定次序在后'
    if (acceptedKeys.has(key)) {
      verdict = 'selected'
      reason = '按“长度 → 优先级 → 适用范围 → 术语表顺序”胜出'
    } else if (nestedKeys.has(key)) {
      verdict = 'nested'
      reason = '被更长的命中完整覆盖，不单独处理'
    }
    return {
      order: candidate.order,
      candidateKey: key,
      start: candidate.start,
      end: candidate.end,
      ruleId: candidate.rule.id,
      ruleLabel: candidate.rule.label,
      sectionScope: ruleScopeLabel(candidate.rule),
      language: candidate.rule.language,
      priority: candidate.rule.priority,
      matchedText: candidate.text,
      verdict,
      reason,
    }
  })
}

function buildSentenceSpans(text: string): { start: number; end: number }[] {
  const spans: { start: number; end: number }[] = []
  let start = 0
  for (let i = 0; i < text.length; i += 1) {
    if (SENTENCE_END.has(text[i])) {
      spans.push({ start, end: i + 1 })
      start = i + 1
    }
  }
  if (start < text.length) spans.push({ start, end: text.length })
  return spans.filter((span) => text.slice(span.start, span.end).trim().length > 0)
}

function normalizeSentence(sentence: string): string {
  return sentence.replace(/\s+/g, ' ').trim()
}

interface SentenceRecord {
  paragraph: ParagraphMeta
  start: number
  end: number
  sentence: string
  normalized: string
}

function collectSentences(
  paragraphs: ParagraphMeta[],
  texts: Record<string, string>,
): SentenceRecord[] {
  return paragraphs.flatMap((paragraph) => {
    const text = texts[paragraph.id] ?? paragraph.text
    return buildSentenceSpans(text).map((span) => ({
      paragraph,
      start: span.start,
      end: span.end,
      sentence: text.slice(span.start, span.end),
      normalized: normalizeSentence(text.slice(span.start, span.end)),
    }))
  })
}

/**
 * 同一整句在文档中重复出现时，标出第一次出现（origin）与后续副本（duplicate）。
 * 只对“整句完全相同（忽略空白差异）”的命中生效。
 */
function repeatInfoFor(
  paragraph: ParagraphMeta,
  start: number,
  end: number,
  records: SentenceRecord[],
): RepeatInfo | undefined {
  const record = records.find(
    (item) => item.paragraph.id === paragraph.id && start >= item.start && end <= item.end,
  )
  if (!record) return undefined
  const same = records.filter((item) => item.normalized === record.normalized)
  if (same.length < 2) return undefined
  const origin = same[0]
  const offset = start - record.start
  const length = end - start
  const isOrigin = origin.paragraph.id === paragraph.id && origin.start === record.start
  return {
    role: isOrigin ? 'origin' : 'duplicate',
    count: same.length,
    originParagraphId: origin.paragraph.id,
    originParagraphTitle: origin.paragraph.title,
    originStart: origin.start + offset,
    originEnd: origin.start + offset + length,
    sentence: record.sentence,
  }
}

function contextOf(text: string, start: number, end: number) {
  return {
    before: text.slice(Math.max(0, start - 36), start),
    after: text.slice(end, Math.min(text.length, end + 36)),
  }
}

function replacementFor(candidate: Candidate): string | undefined {
  if (candidate.kind === 'preferred' || candidate.kind === 'parenthetical') return undefined
  return candidate.variant.replacement ?? candidate.rule.preferred
}

function replacementChoices(candidate: Candidate): string[] {
  if (candidate.kind === 'preferred' || candidate.kind === 'parenthetical') return []
  const choices = new Set<string>()
  if (candidate.variant.replacement) choices.add(candidate.variant.replacement)
  choices.add(candidate.rule.preferred)
  candidate.rule.variants
    .filter((variant) => variant.status === 'allowed')
    .forEach((variant) => choices.add(variant.text))
  choices.delete(candidate.text)
  return [...choices]
}

function toHit(candidate: Candidate, trace: HitTrace[], enclosing?: Candidate): Hit {
  const paragraph = candidate.paragraph
  return {
    key: candidateKey(candidate),
    paragraphId: paragraph.id,
    sectionId: paragraph.sectionId,
    sectionType: paragraph.sectionType,
    lang: paragraph.lang,
    start: candidate.start,
    end: candidate.end,
    text: candidate.text,
    ruleId: candidate.rule.id,
    ruleLabel: candidate.rule.label,
    rulePreferred: candidate.rule.preferred,
    variantText: candidate.variant.text,
    variantStatus: candidate.status,
    kind: candidate.kind,
    recommended: replacementFor(candidate),
    replacementChoices: replacementChoices(candidate),
    ordinal: 0,
    contextBefore: '',
    contextAfter: '',
    enclosing: enclosing
      ? {
          key: candidateKey(enclosing),
          text: enclosing.text,
          start: enclosing.start,
          end: enclosing.end,
        }
      : undefined,
    trace,
    actionable: candidate.kind === 'replace' || candidate.kind === 'allowed',
    note: candidate.note,
  }
}

export function analyze(
  corpus: { sections: DocSection[] },
  rules: TermRule[],
  texts: Record<string, string>,
): DocumentAnalysis {
  const paragraphs = flattenParagraphs(corpus.sections)
  const candidateList = buildCandidates(paragraphs, rules, texts)

  // 贪心去重叠：按“最长 → 优先级 → 范围 → 术语表顺序”排序后依次接受不重叠的候选
  const accepted: Candidate[] = []
  candidateList.forEach((candidate) => {
    const conflict = accepted.find(
      (winner) => winner.paragraph.id === candidate.paragraph.id && overlap(winner, candidate),
    )
    if (!conflict) accepted.push(candidate)
  })

  const acceptedKeys = new Set(accepted.map(candidateKey))
  const nestedCandidates = candidateList.filter((candidate) => {
    const key = candidateKey(candidate)
    if (acceptedKeys.has(key)) return false
    return accepted.some(
      (winner) =>
        winner.paragraph.id === candidate.paragraph.id &&
        containsOuter(winner, candidate),
    )
  })
  const nestedKeys = new Set(nestedCandidates.map(candidateKey))

  // 多个嵌套候选互相覆盖时，只展示最外层（最长）的一个，避免同一跨度重复标记
  const shownNested = nestedCandidates.filter(
    (candidate) =>
      !nestedCandidates.some(
        (other) =>
          other.paragraph.id === candidate.paragraph.id && containsOuter(other, candidate),
      ),
  )

  // 按段落把“跨度相连”的候选聚成判定组，每组的顺序即 order
  const tracesForParagraph = (paragraphId: string): HitTrace[] => {
    const own = candidateList.filter((candidate) => candidate.paragraph.id === paragraphId)
    return buildTrace(own, acceptedKeys, nestedKeys).sort((a, b) => a.order - b.order)
  }
  const paragraphTrace: Record<string, HitTrace[]> = {}
  paragraphs.forEach((paragraph) => {
    const trace = tracesForParagraph(paragraph.id)
    if (trace.length) paragraphTrace[paragraph.id] = trace
  })

  const sentences = collectSentences(paragraphs, texts)
  const hits: Hit[] = []
  const byParagraph: Record<string, Hit[]> = {}

  const finishHit = (hit: Hit) => {
    const source = paragraphs.find((paragraph) => paragraph.id === hit.paragraphId)!
    const text = texts[hit.paragraphId] ?? source.text
    const context = contextOf(text, hit.start, hit.end)
    hit.contextBefore = context.before
    hit.contextAfter = context.after
    hit.repeat = repeatInfoFor(source, hit.start, hit.end, sentences)
    hits.push(hit)
    ;(byParagraph[hit.paragraphId] ??= []).push(hit)
  }

  accepted.forEach((candidate) => {
    const trace = tracesForParagraph(candidate.paragraph.id)
    const enclosing = accepted.find(
      (winner) =>
        winner.paragraph.id === candidate.paragraph.id && containsOuter(winner, candidate),
    )
    finishHit(toHit(candidate, trace, enclosing))
  })

  shownNested.forEach((candidate) => {
    const enclosing = accepted.find(
      (winner) =>
        winner.paragraph.id === candidate.paragraph.id && containsOuter(winner, candidate),
    )!
    const hit = toHit(candidate, tracesForParagraph(candidate.paragraph.id), enclosing)
    hit.kind = 'nested'
    hit.nestedKind = candidate.kind
    hit.actionable = false
    hit.recommended = undefined
    hit.replacementChoices = []
    hit.note = candidate.note
    finishHit(hit)
  })

  Object.values(byParagraph).forEach((list) => {
    list.sort((a, b) => a.start - b.start || b.end - a.end)
    list.forEach((hit, index) => {
      hit.ordinal = index + 1
    })
  })

  const byKey: Record<string, Hit> = {}
  hits.forEach((hit) => {
    byKey[hit.key] = hit
  })

  return { hits, byKey, byParagraph, paragraphTrace }
}

export function summarizeHits(hits: Hit[]): Record<HitKind, number> {
  const summary: Record<HitKind, number> = {
    preferred: 0,
    allowed: 0,
    replace: 0,
    parenthetical: 0,
    nested: 0,
  }
  hits.forEach((hit) => {
    summary[hit.kind] += 1
  })
  return summary
}

/** 给某个段落生成带标记的分段，便于在界面里高亮所有命中。 */
export function segmentParagraph(text: string, hits: Hit[]): { text: string; hit?: Hit }[] {
  const segments: { text: string; hit?: Hit }[] = []
  let cursor = 0
  hits.forEach((hit) => {
    if (hit.start < cursor) return
    if (hit.start > cursor) segments.push({ text: text.slice(cursor, hit.start) })
    segments.push({ text: text.slice(hit.start, hit.end), hit })
    cursor = hit.end
  })
  if (cursor < text.length) segments.push({ text: text.slice(cursor) })
  return segments
}
