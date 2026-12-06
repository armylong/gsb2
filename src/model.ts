export type Dir = 'ltr' | 'rtl'
export type ParaDirection = 'auto' | Dir

export type MarkIssue = 'split'

/** A numbered token that must always read left-to-right, even inside an RTL paragraph. */
export interface Mark {
  id: string
  start: number
  end: number
  /** text the user pinned when the mark was created / last confirmed */
  asserted: string
  note?: string
  /** set when a split cut a mark into two halves; validity is derived from text mismatch */
  issue?: MarkIssue
  /** original mark id when a split cut a mark into two halves */
  origin?: string
}

export interface Para {
  id: string
  text: string
  direction: ParaDirection
  marks: Mark[]
  tag?: string
}

export interface Doc {
  paras: Para[]
}

export const uid = (prefix = 'x') =>
  prefix + '_' + Math.random().toString(36).slice(2, 8)

export function makePara(
  text = '',
  direction: ParaDirection = 'auto',
  marks: Mark[] = [],
  tag?: string,
): Para {
  return { id: uid('para'), text, direction, marks, tag }
}

export function makeMark(
  text: string,
  start: number,
  end: number,
  note?: string,
): Mark {
  const asserted = text.slice(start, end)
  return { id: uid('mark'), start, end, asserted, note }
}

/* ------------------------------------------------------------------ */
/* Direction detection                                                 */
/* ------------------------------------------------------------------ */

const RTL_STRONG = /[\p{Script=Arabic}\p{Script=Hebrew}]/u

function maskMarks(text: string, marks: Mark[]): string {
  let out = text
  for (const m of marks) {
    const a = Math.max(0, m.start)
    const b = Math.min(text.length, m.end)
    if (b > a) out = out.slice(0, a) + ' '.repeat(b - a) + out.slice(b)
  }
  return out
}

export interface DirResolution {
  dir: Dir
  mode: 'manual' | 'auto'
  /** first strong letter found outside the fixed LTR blocks */
  strong?: { char: string; index: number }
  fallback: boolean
  /** code point of the deciding character, for display */
  code?: string
}

export function resolveDirection(p: Para): DirResolution {
  if (p.direction !== 'auto') {
    return { dir: p.direction, mode: 'manual', fallback: false }
  }
  const text = maskMarks(p.text, p.marks)
  for (let i = 0; i < text.length; i++) {
    const ch = String.fromCodePoint(text.codePointAt(i)!)
    if (!/\p{L}/u.test(ch)) continue
    const dir: Dir = RTL_STRONG.test(ch) ? 'rtl' : 'ltr'
    return {
      dir,
      mode: 'auto',
      strong: { char: ch, index: i },
      fallback: false,
      code: 'U+' + ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0'),
    }
  }
  return { dir: 'ltr', mode: 'auto', fallback: true }
}

/* ------------------------------------------------------------------ */
/* Mark status                                                         */
/* ------------------------------------------------------------------ */

export interface MarkState {
  mark: Mark
  /** valid = text matches the asserted token; edited/truncated = range clipped but present */
  state: 'valid' | 'edited' | 'truncated' | 'gone'
  current: string
  detail: string
}

export function markState(p: Para, m: Mark): MarkState {
  const start = Math.max(0, Math.min(p.text.length, m.start))
  const end = Math.max(start, Math.min(p.text.length, m.end))
  const current = p.text.slice(start, end)
  if (start === end || current.length === 0) {
    return {
      mark: m,
      state: 'gone',
      current: '',
      detail: `已删除：原内容 ${JSON.stringify(m.asserted)}`,
    }
  }
  if (current === m.asserted) {
    if (m.issue === 'split') {
      return {
        mark: m,
        state: 'valid',
        current,
        detail: `拆段时切开过半块，这一半仍有效（原块 ${JSON.stringify(m.asserted)}）`,
      }
    }
    return { mark: m, state: 'valid', current, detail: '有效' }
  }
  if (m.asserted.startsWith(current) || m.asserted.endsWith(current)) {
    return {
      mark: m,
      state: 'truncated',
      current,
      detail: `${m.issue === 'split' ? '拆段时切开，' : ''}边界被删减：${JSON.stringify(m.asserted)} → ${JSON.stringify(current)}`,
    }
  }
  if (current.startsWith(m.asserted) || current.endsWith(m.asserted)) {
    return {
      mark: m,
      state: 'truncated',
      current,
      detail: `${m.issue === 'split' ? '拆段时切开，' : ''}混入了新字：${JSON.stringify(m.asserted)} → ${JSON.stringify(current)}`,
    }
  }
  return {
    mark: m,
    state: 'edited',
    current,
    detail: `内容被改动：${JSON.stringify(m.asserted)} → ${JSON.stringify(current)}`,
  }
}

export function markStates(p: Para): MarkState[] {
  return p.marks.map((m) => markState(p, m))
}

/* ------------------------------------------------------------------ */
/* Edits that keep marks attached                                      */
/* ------------------------------------------------------------------ */

function shiftMarks(p: Para, from: number, to: number, insertLen: number): Mark[] {
  const delta = insertLen - (to - from)
  return p.marks.map((m): Mark => {
    if (m.end <= from) return m
    if (m.start >= to) {
      return { ...m, start: m.start + delta, end: m.end + delta }
    }
    // overlaps the edited range: grow over inserted text, clamp over deletions
    const newStart = m.start <= from ? m.start : m.start >= to ? m.start + delta : from
    let newEnd = m.end <= from ? m.end : m.end >= to ? m.end + delta : from + insertLen
    newEnd = Math.max(newStart, newEnd)
    return { ...m, start: newStart, end: newEnd }
  })
}

/**
 * Replace [from, to) with `insert`, moving marks so they stay on the same text.
 * Marks that end up with no text are flagged `gone` instead of silently dropped.
 */
export function editPara(p: Para, from: number, to: number, insert: string): Para {
  const text = p.text.slice(0, from) + insert + p.text.slice(to)
  const marks = shiftMarks(p, from, to, insert.length)
  return { ...p, text, marks }
}

/** Apply a whole-text replacement by diffing against the previous value. */
export function replaceText(p: Para, next: string): Para {
  const prev = p.text
  if (prev === next) return p
  let a = 0
  while (a < prev.length && a < next.length && prev[a] === next[a]) a++
  let b = 0
  while (
    b < prev.length - a &&
    b < next.length - a &&
    prev[prev.length - 1 - b] === next[next.length - 1 - b]
  ) b++
  // keep surrogate pairs whole
  if (a > 0 && /[\uDC00-\uDFFF]/.test(prev[a - 1])) a--
  const from = a
  const to = prev.length - b
  return editPara(p, from, to, next.slice(a, next.length - b))
}

/** Split at a grapheme boundary. Marks crossing the cut become two flagged halves. */
export function splitPara(p: Para, atRaw: number): [Para, Para] {
  const at = snapOffset(p.text, atRaw)
  // Marks that straddle the cut are NOT duplicated: each half keeps the piece of
  // text on its side, so selecting around them never re-colours the other half.
  const leftMarks: Mark[] = []
  const rightMarks: Mark[] = []
  for (const m of p.marks) {
    if (m.end <= at) {
      if (m.end > 0) leftMarks.push(m)
      continue
    }
    const anchorId = 'mark_' + uid('m').slice(2)
    if (m.start >= at) {
      rightMarks.push({ ...m, start: m.start - at, end: m.end - at })
      continue
    }
    if (at - m.start > 0) {
      leftMarks.push({
        ...m,
        id: anchorId + '_l',
        end: at,
        asserted: m.asserted.slice(0, at - m.start),
        issue: 'split',
        origin: m.id,
      })
    }
    rightMarks.push({
      ...m,
      id: anchorId + '_r',
      start: 0,
      end: m.end - at,
      asserted: m.asserted.slice(at - m.start),
      issue: 'split',
      origin: m.id,
    })
  }
  const left: Para = {
    ...p,
    id: uid('para'),
    text: p.text.slice(0, at),
    marks: leftMarks.sort((a, b) => a.start - b.start),
    tag: p.tag ? p.tag + ' · 前半' : undefined,
  }
  const right: Para = {
    ...p,
    id: uid('para'),
    text: p.text.slice(at),
    marks: rightMarks.sort((a, b) => a.start - b.start),
    tag: p.tag ? p.tag + ' · 后半' : undefined,
  }
  return [left, right]
}

/** Merge second paragraph into first, preserving marks on both sides. */
export function mergeParas(first: Para, second: Para, joiner = '\n'): Para {
  const shift = first.text.length + joiner.length
  const marks: Mark[] = [
    ...first.marks,
    ...second.marks.map((m) => ({ ...m, start: m.start + shift, end: m.end + shift })),
  ]
  return {
    ...first,
    text: first.text + joiner + second.text,
    marks,
    tag: [first.tag, second.tag].filter(Boolean).join(' + ') || undefined,
  }
}

/** Re-assert a mark to its current clipped content (the "fix in place" action). */
export function reaffirmMark(p: Para, markId: string): Para {
  const m = p.marks.find((x) => x.id === markId)
  if (!m) return p
  const start = Math.max(0, Math.min(p.text.length, m.start))
  const end = Math.max(start, Math.min(p.text.length, m.end))
  const current = p.text.slice(start, end)
  return {
    ...p,
    marks: p.marks.map((x): Mark =>
      x.id === markId
        ? { ...x, start, end, asserted: current, issue: undefined, origin: undefined }
        : x,
    ),
  }
}

/** Pin the mark again to a fresh range (used by the inline fix button). */
export function repinMark(p: Para, markId: string, start: number, end: number): Para {
  if (start >= end) return reaffirmMark(p, markId)
  const current = p.text.slice(start, end)
  return {
    ...p,
    marks: p.marks.map((x): Mark =>
      x.id === markId
        ? { ...x, start, end, asserted: current, issue: undefined, origin: undefined }
        : x,
    ),
  }
}

export function removeMark(p: Para, markId: string): Para {
  return { ...p, marks: p.marks.filter((x) => x.id !== markId) }
}

export interface Grapheme {
  start: number
  end: number
  text: string
}

const segmenter =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null

const graphemeCache = new Map<string, Grapheme[]>()

export function graphemes(text: string): Grapheme[] {
  const hit = graphemeCache.get(text)
  if (hit) return hit
  const out: Grapheme[] = []
  if (segmenter) {
    for (const g of segmenter.segment(text)) {
      out.push({ start: g.index, end: g.index + g.segment.length, text: g.segment })
    }
  } else {
    for (const ch of Array.from(text)) {
      const start = out.length ? out[out.length - 1].end : 0
      out.push({ start, end: start + ch.length, text: ch })
    }
  }
  if (out.length === 0 && text.length === 0) out.push({ start: 0, end: 0, text: '' })
  if (graphemeCache.size > 400) graphemeCache.clear()
  graphemeCache.set(text, out)
  return out
}

/** Nearest grapheme boundary to a UTF-16 offset. */
export function snapOffset(text: string, offset: number): number {
  const gs = graphemes(text)
  let best = 0
  let dist = Infinity
  for (const g of gs) {
    for (const b of [g.start, g.end]) {
      const d = Math.abs(b - offset)
      if (d < dist) {
        dist = d
        best = b
      }
    }
  }
  return best
}

/** Graphemes overlapping [from, to). */
export function graphemesIn(text: string, from: number, to: number): Grapheme[] {
  const gs = graphemes(text)
  const out: Grapheme[] = []
  for (const g of gs) {
    if (g.end <= from) continue
    if (g.start >= to) break
    if (g.start >= from && g.end <= to) out.push(g)
  }
  return out
}

/* ------------------------------------------------------------------ */
/* Rendering segments: plain text runs + isolated LTR blocks            */
/* ------------------------------------------------------------------ */

export interface Segment {
  kind: 'text' | 'island'
  start: number
  end: number
  mark?: Mark
}

export function segmentsFor(p: Para): Segment[] {
  const len = p.text.length
  const valid = p.marks
    .filter((m) => m.start >= 0 && m.end <= len && m.end > m.start)
    .slice()
    .sort((a, b) => a.start - b.start || b.end - a.end)
  // Overlapping marks: keep the outer/longer one, skip the rest so the rendered
  // text stays a single pass with no duplicated characters.
  const usable: Mark[] = []
  for (const m of valid) {
    if (usable.some((u) => m.start < u.end && m.end > u.start)) continue
    usable.push(m)
  }
  usable.sort((a, b) => a.start - b.start)
  const segs: Segment[] = []
  let cursor = 0
  for (const m of usable) {
    if (m.start > cursor) {
      segs.push({ kind: 'text', start: cursor, end: m.start })
    }
    segs.push({ kind: 'island', start: m.start, end: m.end, mark: m })
    cursor = m.end
  }
  if (cursor < len) segs.push({ kind: 'text', start: cursor, end: len })
  if (segs.length === 0) segs.push({ kind: 'text', start: 0, end: 0 })
  return segs
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/* ------------------------------------------------------------------ */
/* Plain text + HTML export                                            */
/* ------------------------------------------------------------------ */

/** Paragraph join rule: one line break per paragraph, empty paragraphs kept. */
export function plainText(paras: Para[]): string {
  return paras.map((p) => p.text).join('\n')
}

export function htmlForDoc(paras: Para[]): string {
  const body = paras
    .map((p) => {
      const r = resolveDirection(p)
      const dir = r.dir
      const align = dir === 'rtl' ? 'right' : 'left'
      if (p.text.length === 0) {
        return `<div class="para empty" dir="${dir}" style="text-align:${align}">&nbsp;</div>`
      }
      const inner = segmentsFor(p)
        .map((s) => {
          const t = escapeHtml(p.text.slice(s.start, s.end))
          if (s.kind === 'island') {
            return `<span class="island" dir="ltr" title="fixed LTR block: ${escapeHtml(
              s.mark?.asserted ?? '',
            )}">${t}</span>`
          }
          return t
        })
        .join('')
      return `<div class="para" dir="${dir}" style="text-align:${align}">${inner}</div>`
    })
    .join('\n')
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Message with reading direction</title>
<style>
  body { margin: 16px; font: 16px/1.7 "Segoe UI", "Geeza Pro", system-ui, sans-serif; color: #1f2937; background: #ffffff; }
  .para { white-space: pre-wrap; margin: 0 0 10px; }
  .para.empty { min-height: 1.7em; border-left: 2px dotted #d7dbe2; }
  .island { display: inline-block; unicode-bidi: isolate; direction: ltr; text-align: left;
            border: 1px solid #8fb5d9; background: #eef6ff; border-radius: 3px;
            padding: 0 3px; font-variant-numeric: tabular-nums; }
</style>
</head>
<body>
${body}
</body>
</html>`
}

/* ------------------------------------------------------------------ */
/* Built-in test documents                                             */
/* ------------------------------------------------------------------ */

function withMark(p: Para, fragment: string, note?: string): Para {
  const i = p.text.indexOf(fragment)
  if (i < 0) return p
  p.marks.push(makeMark(p.text, i, i + fragment.length, note))
  return p
}

/** Main mixed document: digit lead, mixed numbers, brackets, empty paragraph, phone wrap. */
export function mixedDoc(): Doc {
  const p1 = makePara(
    '2024-07-18 09:45 — shipment 4471 arrived at مستودع الراشد. Note (AB-12) attached.',
    'auto',
    [],
    '数字开头 · 混合编号',
  )
  const p2 = makePara(
    'رقم الفاتورة INV-2024-0777 2024 مرفق (نسخة 2) للتسليم.',
    'rtl',
    [],
    '固定编号紧挨普通数字',
  )
  withMark(p2, 'INV-2024-0777')
  const p3 = makePara('', 'auto', [], '空段占一个换行')
  const p4 = makePara(
    'طلب 5 قطع من صنف A-12 (ملاحظة: 9 boxes) إلى فرع رقم 3.',
    'auto',
    [],
    '自动方向 · 括号内混合',
  )
  withMark(p4, 'A-12')
  const p5 = makePara(
    'INVOICE 2024-1187 / مرجع 77 (second copy) — check before 18:00.',
    'ltr',
    [],
    '段内内嵌阿拉伯语',
  )
  const p6 = makePara(
    'يرجى مطابقة 4471-B (INV 2024/07/18) مع مستودع الراشد قبل التسليم.',
    'rtl',
    [],
    '手机宽度 · 断两行',
  )
  withMark(p6, '4471-B')
  return { paras: [p1, p2, p3, p4, p5, p6] }
}

/** Message that starts with a number, later edited to start with RTL letters. */
export function flipDoc(): Doc {
  const p1 = makePara(
    '2024-077 order 4471 from Al-Rashid (note 9) — please confirm delivery.',
    'auto',
    [],
    '数字开头→右向字母',
  )
  const p2 = makePara(
    '2024-077 2024 (second copy) — مستودع 77 ready.',
    'auto',
    [],
    '短旁证 · 同款开头',
  )
  return { paras: [p1, p2] }
}

export const PRESETS: { key: string; label: string; hint: string; build: () => Doc }[] = [
  {
    key: 'mixed',
    label: '混合测试文档',
    hint: '6 段：纯数字开头、混合编号、括号、空段、手机宽度断行',
    build: mixedDoc,
  },
  {
    key: 'flip',
    label: '数字开头 → 右向字母',
    hint: '2 段，可一键把开头数字改成阿拉伯字母，看自动方向翻转',
    build: flipDoc,
  },
]

/* ------------------------------------------------------------------ */
/* Cross-direction selection: split the selection into visual pieces    */
/* ------------------------------------------------------------------ */

export interface Piece {
  start: number
  end: number
  text: string
  dir: Dir
  island: boolean
}

/** Pieces of [from, to) split at every island boundary (and inside mixed islands). */
export function selectionPieces(p: Para, from: number, to: number): Piece[] {
  const a = Math.max(0, Math.min(from, to))
  const b = Math.min(p.text.length, Math.max(from, to))
  if (a >= b) return []
  const paraDir = resolveDirection(p).dir
  const cuts = [a, b]
  for (const m of p.marks) {
    for (const x of [m.start, m.end]) {
      if (x > a && x < b) cuts.push(x)
    }
  }
  cuts.sort((x, y) => x - y)
  const out: Piece[] = []
  for (let i = 0; i < cuts.length - 1; i++) {
    const s = cuts[i]
    const e = cuts[i + 1]
    if (e <= s) continue
    const inIsland = p.marks.some((m) => m.start <= s && m.end >= e)
    out.push({
      start: s,
      end: e,
      text: p.text.slice(s, e),
      dir: inIsland ? 'ltr' : paraDir,
      island: inIsland,
    })
  }
  return out
}
