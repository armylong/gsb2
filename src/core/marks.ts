/**
 * 标注区间规则：重叠影响规划、两套标法差异、预览 ruby 分段。
 * 全部为纯函数。
 */
import type { Annotation, ProposalItem } from './types'

export interface Range {
  start: number
  end: number
}

export function overlapLength(a: Range, b: Range): number {
  return Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start))
}

export function rangesOverlap(a: Range, b: Range): boolean {
  return overlapLength(a, b) > 0
}

export interface ResidualRange extends Range {
  reading: string
  /** 来自哪条旧标注 */
  sourceId: string
  cover: string
  origin: string
}

export interface OverlapImpact {
  /** 被影响的已有标注 */
  existing: Annotation
  overlapStart: number
  overlapEnd: number
  /** 新标法扣掉重叠后，旧标注保留下来的区间（0~2 段） */
  residuals: ResidualRange[]
  /** 整条被新范围吞掉（无残段） */
  fullyReplaced: boolean
}

/**
 * 规划新范围 [start,end) 与同段落已有标注的重叠。
 * 采用新标法时：重叠的旧标注移除，其未被覆盖的左右残段按原读音保留。
 */
export function planOverlap(existing: Annotation[], start: number, end: number): OverlapImpact[] {
  const plan: OverlapImpact[] = []
  for (const ann of existing) {
    const ol = overlapLength(ann, { start, end })
    if (ol === 0) continue
    const overlapStart = Math.max(ann.start, start)
    const overlapEnd = Math.min(ann.end, end)
    const residuals: ResidualRange[] = []
    if (ann.start < overlapStart) {
      residuals.push({
        start: ann.start,
        end: overlapStart,
        reading: ann.reading,
        sourceId: ann.id,
        cover: ann.cover.slice(0, overlapStart - ann.start),
        origin: ann.origin,
      })
    }
    if (overlapEnd < ann.end) {
      residuals.push({
        start: overlapEnd,
        end: ann.end,
        reading: ann.reading,
        sourceId: ann.id,
        cover: ann.cover.slice(overlapEnd - ann.start),
        origin: ann.origin,
      })
    }
    plan.push({
      existing: ann,
      overlapStart,
      overlapEnd,
      residuals,
      fullyReplaced: residuals.length === 0,
    })
  }
  return plan
}

/** 读音归一化：去首尾空白、合并内部空白，便于比较 */
export function normalizeReading(r: string): string {
  return r.trim().replace(/\s+/g, ' ')
}

export type MarkChangeKind = 'added' | 'removed' | 'changed' | 'same'

export interface MarkChange {
  kind: MarkChangeKind
  cover: string
  start: number
  end: number
  oldReading?: string
  newReading?: string
  /** 匹配到的当前标注 id（changed/same 时） */
  annotationId?: string
}

interface MarkLike2 extends Range {
  id?: string
  cover: string
  reading: string
}

/**
 * 比较两套标法（当前标注 vs 同事建议解析后的标注）。
 * 用区间重叠做贪心匹配：重叠最大的成对；配不上的算新增/删除；
 * 配上但读音不同算修改。
 */
export function diffAnnotationSets(current: MarkLike2[], next: MarkLike2[]): MarkChange[] {
  const pairs: { ci: number; ni: number; score: number }[] = []
  current.forEach((c, ci) => {
    next.forEach((n, ni) => {
      const score = overlapLength(c, n)
      if (score > 0) pairs.push({ ci, ni, score })
    })
  })
  pairs.sort((a, b) => b.score - a.score)
  const usedC = new Set<number>()
  const usedN = new Set<number>()
  const matched = new Map<number, number>()
  for (const p of pairs) {
    if (usedC.has(p.ci) || usedN.has(p.ni)) continue
    usedC.add(p.ci)
    usedN.add(p.ni)
    matched.set(p.ci, p.ni)
  }

  const changes: MarkChange[] = []
  current.forEach((c, ci) => {
    const ni = matched.get(ci)
    if (ni === undefined) {
      changes.push({ kind: 'removed', cover: c.cover, start: c.start, end: c.end, oldReading: c.reading, annotationId: c.id })
      return
    }
    const n = next[ni]
    if (normalizeReading(c.reading) !== normalizeReading(n.reading)) {
      changes.push({
        kind: 'changed',
        cover: n.cover || c.cover,
        start: n.start,
        end: n.end,
        oldReading: c.reading,
        newReading: n.reading,
        annotationId: c.id,
      })
    } else {
      changes.push({ kind: 'same', cover: c.cover, start: c.start, end: c.end, oldReading: c.reading, newReading: n.reading, annotationId: c.id })
    }
  })
  next.forEach((n, ni) => {
    if (usedN.has(ni)) return
    changes.push({ kind: 'added', cover: n.cover, start: n.start, end: n.end, newReading: n.reading })
  })

  // 按位置排序，方便阅读
  return changes.sort((a, b) => a.start - b.start)
}

export interface RubySegment {
  key: number
  text: string
  reading?: string
  annId?: string
  /** 该段在原文中的起点（用于点击定位） */
  start: number
}

/** 把文本按标注边界切成渲染段；标注必须互不重叠（store 保证） */
export function buildSegments(text: string, anns: Array<Pick<Annotation, 'id' | 'start' | 'end' | 'cover' | 'reading'>>): RubySegment[] {
  const sorted = [...anns]
    .filter((a) => Number.isFinite(a.start) && Number.isFinite(a.end) && a.end > a.start && a.start >= 0 && a.end <= text.length)
    .sort((a, b) => a.start - b.start || a.end - b.end)

  const segs: RubySegment[] = []
  let cursor = 0
  let key = 0
  for (const a of sorted) {
    const s = Math.max(a.start, cursor)
    const e = Math.min(a.end, text.length)
    if (s > cursor) segs.push({ key: key++, text: text.slice(cursor, s), start: cursor })
    if (e > s) {
      segs.push({ key: key++, text: text.slice(s, e), reading: a.reading, annId: a.id, start: s })
      cursor = e
    }
  }
  if (cursor < text.length) segs.push({ key: key++, text: text.slice(cursor), start: cursor })
  return segs
}

/** 把建议项转成可参与比较/预览的 MarkLike */
export function proposalItemsToMarks(items: ProposalItem[]): MarkLike2[] {
  return items.map((it) => ({ id: it.id, start: it.start, end: it.end, cover: it.cover, reading: it.reading }))
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}
