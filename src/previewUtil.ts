import { segmentsFor, type Para } from './model'

export type ChunkKind = 'token' | 'space' | 'island'

export interface Chunk {
  kind: ChunkKind
  start: number
  end: number
  text: string
  /** direction of the script inside this token, for labelling; islands are always ltr */
  script: 'ltr' | 'rtl' | 'neutral'
}

const RTL_LETTER = /[\p{Script=Arabic}\p{Script=Hebrew}]/u
const LTR_LETTER = /[A-Za-z]/

function scriptOf(ch: string): 'ltr' | 'rtl' | 'neutral' {
  if (RTL_LETTER.test(ch)) return 'rtl'
  if (LTR_LETTER.test(ch)) return 'ltr'
  return 'neutral'
}

function tokenizeRun(text: string, base: number): Chunk[] {
  const out: Chunk[] = []
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (/\s/.test(ch)) {
      const start = i
      while (i < text.length && /\s/.test(text[i])) i++
      out.push({ kind: 'space', start: base + start, end: base + i, text: text.slice(start, i), script: 'neutral' })
      continue
    }
    const start = i
    let prev: 'ltr' | 'rtl' | 'neutral' = 'neutral'
    while (i < text.length) {
      const c = text[i]
      if (/\s/.test(c)) break
      const s = scriptOf(c)
      if (s !== 'neutral' && prev !== 'neutral' && s !== prev) break
      if (s !== 'neutral') prev = s
      i++
    }
    const raw = text.slice(start, i)
    const strong = raw.match(/\p{Script=Arabic}|\p{Script=Hebrew}|[A-Za-z]/u)
    const sc = strong ? scriptOf(strong[0]) : 'neutral'
    out.push({ kind: 'token', start: base + start, end: base + i, text: raw, script: sc })
  }
  return out
}

/** Logical-order chunks used for clicking and highlighting in the preview. */
export function chunkPara(p: Para): Chunk[] {
  const segs = segmentsFor(p)
  const out: Chunk[] = []
  for (const s of segs) {
    if (s.kind === 'island') {
      out.push({ kind: 'island', start: s.start, end: s.end, text: p.text.slice(s.start, s.end), script: 'ltr' })
    } else if (s.end > s.start) {
      out.push(...tokenizeRun(p.text.slice(s.start, s.end), s.start))
    }
  }
  if (out.length === 0) {
    out.push({ kind: 'space', start: 0, end: 0, text: '', script: 'neutral' })
  }
  return out
}

/* ------------------------------------------------------------------ */
/* DOM helpers for caret measurement inside the preview                */
/* ------------------------------------------------------------------ */

function textNodes(root: HTMLElement): Text[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  let n: Node | null
  while ((n = walker.nextNode())) nodes.push(n as Text)
  return nodes
}

/** Map a logical UTF-16 offset to a DOM text node + local offset. */
export function locateOffset(root: HTMLElement, offset: number): { node: Text; offset: number } | null {
  const nodes = textNodes(root)
  if (nodes.length === 0) return null
  let acc = 0
  for (const node of nodes) {
    const len = node.data.length
    if (offset >= acc && offset <= acc + len) return { node, offset: offset - acc }
    acc += len
  }
  const last = nodes[nodes.length - 1]
  return { node: last, offset: last.data.length }
}

export interface CaretGeom {
  left: number
  top: number
  height: number
  line: number
  totalLines: number
}

export function lineTops(block: HTMLElement): number[] {
  const r = document.createRange()
  r.selectNodeContents(block)
  // Tall rects (Arabic glyphs, fixed blocks) share the top of their line,
  // but a line's rect height may exceed the gap to the next line, so cluster
  // by centre instead of by raw top.
  const raw: { top: number; h: number }[] = []
  for (const rect of Array.from(r.getClientRects())) {
    if (rect.width <= 0 || rect.height <= 0) continue
    raw.push({ top: rect.top, h: rect.height })
  }
  raw.sort((x, y) => x.top - y.top)
  const out: number[] = []
  for (const { top, h } of raw) {
    if (out.length === 0) {
      out.push(top)
      continue
    }
    const ref = out[out.length - 1]
    const baselineRef = ref + h / 2
    const sameLine = Math.abs(top + h / 2 - baselineRef) < 8 || top - ref < h * 0.75
    if (!sameLine) out.push(top)
  }
  return out
}

export function countLines(block: HTMLElement): number {
  return Math.max(1, lineTops(block).length)
}

export function measureCaret(block: HTMLElement, offset: number, textLength: number): CaretGeom | null {
  const loc = locateOffset(block, offset)
  if (!loc) return null
  const range = document.createRange()
  range.setStart(loc.node, Math.min(loc.offset, loc.node.data.length))
  range.collapse(true)
  const rect = range.getClientRects()[0] ?? range.getBoundingClientRect()
  const box = block.getBoundingClientRect()
  const tops = lineTops(block)
  let line = 1
  if (rect.height > 0 && tops.length) {
    let best = Infinity
    tops.forEach((t, i) => {
      const d = Math.abs(t - rect.top)
      if (d < best) {
        best = d
        line = i + 1
      }
    })
  }
  void textLength
  return {
    left: rect.left - box.left,
    top: rect.top - box.top,
    height: rect.height || 20,
    line,
    totalLines: Math.max(1, tops.length),
  }
}

/** Resolve a DOM point to a logical UTF-16 offset inside a rendered paragraph block. */
export function offsetAtPoint(block: HTMLElement, x: number, y: number, length: number): number | null {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
    caretRangeFromPoint?: (x: number, y: number) => Range | null
  }
  let node: Node | null = null
  let off = 0
  const pos = doc.caretPositionFromPoint?.(x, y)
  if (pos && block.contains(pos.offsetNode)) {
    node = pos.offsetNode
    off = pos.offset
  } else {
    const range = doc.caretRangeFromPoint?.(x, y)
    if (range && block.contains(range.startContainer)) {
      node = range.startContainer
      off = range.startOffset
    }
  }
  if (!node) {
    const r = block.getBoundingClientRect()
    if (y < r.top) return 0
    if (y > r.bottom) return length
    if (x < r.left) return 0
    if (x > r.right) return length
    return null
  }
  const elem = node.nodeType === Node.TEXT_NODE ? (node.parentElement as HTMLElement) : (node as HTMLElement)
  const chunkEl = elem.closest('.chunk') as HTMLElement | null
  if (!chunkEl) return null
  const base = Number(chunkEl.dataset.o ?? 0)
  if (node.nodeType === Node.TEXT_NODE) {
    let add = 0
    const walker = document.createTreeWalker(chunkEl, NodeFilter.SHOW_TEXT)
    let n: Node | null
    while ((n = walker.nextNode())) {
      if (n === node) return base + add + off
      add += (n as Text).data.length
    }
    return base + add
  }
  let add = 0
  let idx = off
  for (const child of Array.from(chunkEl.childNodes)) {
    if (idx === 0) break
    if (child.nodeType === Node.TEXT_NODE) add += (child as Text).data.length
    else add += (child as HTMLElement).textContent?.length ?? 0
    idx--
  }
  return base + add
}
