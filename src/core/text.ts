/**
 * 文本对齐与标注重映射（纯函数，可单测）。
 *
 * 思路：
 * 1. 用 Myers 最短编辑脚本在 UTF-16 码元级别求 oldText -> newText 的对齐，
 *    得到「旧下标 -> 新下标」的相等字符映射（顺序保持）。
 * 2. 每条标注按其 [start,end) 内的旧字符逐个查映射：
 *    - 幸存字符映射到新位置，取最小/最大映射包出当前文本中的连续跨度，
 *      插入到标注内部的字会被自然包进来，标注不丢、不错位；
 *    - 被删/被替换的旧字符按连续片段分组，每组产出一条 LostMark，
 *      带附近幸存文本作为定位 hint；
 *    - 整条标注全部丢失时，调用方据此建立 orphan 残档。
 * 3. 偏移全部是 UTF-16 码元，与 textarea 的 selectionStart/End 同口径。
 */
import type { Annotation } from './types'

let counter = 0
export function uid(prefix = 'id'): string {
  counter += 1
  return `${prefix}_${Date.now().toString(36)}_${counter}_${Math.random().toString(36).slice(2, 8)}`
}

/** 按字素簇计数（组合字符、emoji 等算一个「字」），环境不支持时退回码点 */
export function graphemes(s: string): string[] {
  const Seg = (Intl as unknown as { Segmenter?: new (locales?: string, opts?: { granularity: string }) => { segment: (input: string) => Iterable<{ segment: string }> } }).Segmenter
  if (Seg) {
    const seg = new Seg('zh-Hans', { granularity: 'grapheme' })
    return Array.from(seg.segment(s), (x) => x.segment)
  }
  return Array.from(s)
}

export function graphemeCount(s: string): number {
  return graphemes(s).length
}

export interface DiffOp {
  type: 'equal' | 'delete' | 'insert'
  oldStart: number
  oldEnd: number
  newStart: number
  newEnd: number
}

/** Myers diff，返回合并后的编辑操作序列（正向、互不重叠） */
export function diffOps(oldText: string, newText: string): DiffOp[] {
  const a = oldText.split('')
  const b = newText.split('')
  const n = a.length
  const m = b.length
  const maxD = n + m
  const off = maxD + 1
  const size = 2 * maxD + 2
  const v = new Array<number>(size).fill(0)
  v[off + 1] = 0
  const trace: number[][] = []

  let finalD = -1

  for (let d = 0; d <= maxD; d++) {
    trace.push(v.slice())
    for (let k = -d; k <= d; k += 2) {
      const idx = k + off
      let x: number
      if (k === -d || (k !== d && v[idx - 1] < v[idx + 1])) {
        x = v[idx + 1]
      } else {
        x = v[idx - 1] + 1
      }
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) {
        x += 1
        y += 1
      }
      v[idx] = x
      if (x >= n && y >= m) {
        finalD = d
        break
      }
    }
    if (finalD >= 0) break
  }

  // 回溯，记录旧下标 -> 新下标的相等字符映射
  const oldToNew = new Map<number, number>()
  let x = n
  let y = m
  for (let d = finalD; d >= 1; d--) {
    const snap = trace[d]
    const k = x - y
    const idx = k + off
    let prevK: number
    if (k === -d || (k !== d && snap[idx - 1] < snap[idx + 1])) {
      prevK = k + 1
    } else {
      prevK = k - 1
    }
    const prevX = snap[prevK + off]
    const prevY = prevX - prevK
    while (x > prevX && y > prevY) {
      oldToNew.set(x - 1, y - 1)
      x -= 1
      y -= 1
    }
    x = prevX
    y = prevY
  }
  // 深度 0 的初始 snake（含 D=0 全相等的情况）
  while (x > 0 && y > 0) {
    oldToNew.set(x - 1, y - 1)
    x -= 1
    y -= 1
  }

  return opsFromAlignment(n, m, oldToNew)
}

function opsFromAlignment(n: number, m: number, map: Map<number, number>): DiffOp[] {
  const ops: DiffOp[] = []
  const push = (op: DiffOp) => {
    const last = ops[ops.length - 1]
    if (last && last.type === op.type && last.oldEnd === op.oldStart && last.newEnd === op.newStart) {
      last.oldEnd = op.oldEnd
      last.newEnd = op.newEnd
    } else if (op.oldStart < op.oldEnd || op.newStart < op.newEnd) {
      ops.push({ ...op })
    }
  }

  let oi = 0
  let ni = 0
  while (oi < n || ni < m) {
    if (oi >= n) {
      push({ type: 'insert', oldStart: n, oldEnd: n, newStart: ni, newEnd: m })
      ni = m
      continue
    }
    const mapped = map.get(oi)
    if (mapped !== undefined && mapped === ni) {
      const o0 = oi
      const n0 = ni
      while (oi < n && ni < m && map.get(oi) === ni) {
        oi += 1
        ni += 1
      }
      push({ type: 'equal', oldStart: o0, oldEnd: oi, newStart: n0, newEnd: ni })
    } else if (mapped === undefined) {
      const o0 = oi
      while (oi < n && map.get(oi) === undefined) oi += 1
      push({ type: 'delete', oldStart: o0, oldEnd: oi, newStart: ni, newEnd: ni })
    } else {
      // 该旧字符匹配到更靠后的新位置 -> 中间是插入
      const n0 = ni
      while (ni < m && ni < mapped) ni += 1
      push({ type: 'insert', oldStart: oi, oldEnd: oi, newStart: n0, newEnd: ni })
    }
  }
  return ops
}

/** 用锚点文本在 text 中定位第 occurrence 次出现（0 起），返回 UTF-16 区间 */
export function findAnchor(text: string, anchor: string, occurrence = 0): { start: number; end: number } {
  if (!anchor) throw new Error('锚点文本为空')
  let from = 0
  let found = -1
  for (let i = 0; i <= occurrence; i++) {
    found = text.indexOf(anchor, from)
    if (found < 0) break
    from = found + anchor.length
  }
  if (found < 0) {
    throw new Error(`在文本中找不到锚点「${anchor}」（第 ${occurrence + 1} 次）`)
  }
  return { start: found, end: found + anchor.length }
}

export interface LostMark {
  annotationId: string
  reading: string
  /** 标注最初覆盖的整段文字 */
  origin: string
  /** 这一片实际丢失的字 */
  fragment: string
  reason: 'deleted' | 'replaced'
  /** 旧文上下文展示串 */
  context: string
  hint: string
  hintStart: number
  hintEnd: number
  /** 整条标注是否全部丢失（调用方需建 orphan） */
  fullyLost: boolean
}

/** 重映射所需的最小标注结构（建议标法也可直接套用） */
export interface AnnotationLike {
  id: string
  start: number
  end: number
  cover: string
  /** 首次标注时的原文；缺省时用基准文本切片 */
  origin?: string
  reading: string
}

export interface RemapOutcome<T extends AnnotationLike = AnnotationLike> {
  marks: T[]
  lost: LostMark[]
  /** 整条丢失、需要进 orphans 的标注 id */
  orphanIds: string[]
}

/**
 * 把一批基于 oldText 偏移的标注映射到 newText。
 * 不修改入参；返回映射后的标注（保留 id）与丢失片段。
 */
export function remapMarks<T extends AnnotationLike>(oldText: string, newText: string, marks: T[]): RemapOutcome<T> {
  if (oldText === newText) {
    return {
      marks: marks.map((m) => ({ ...m, cover: newText.slice(m.start, m.end) })),
      lost: [],
      orphanIds: [],
    }
  }
  const ops = diffOps(oldText, newText)
  const map = alignmentMap(ops)
  const result: T[] = []
  const lost: LostMark[] = []
  const orphanIds: string[] = []

  for (const mark of marks) {
    const s = Math.max(0, Math.min(mark.start, oldText.length))
    const e = Math.max(s, Math.min(mark.end, oldText.length))

    const survivorNew: number[] = []
    const missingGroups: { g0: number; g1: number }[] = []
    let groupStart = -1
    for (let i = s; i < e; i++) {
      const j = map.get(i)
      if (j === undefined) {
        if (groupStart < 0) groupStart = i
      } else {
        survivorNew.push(j)
        if (groupStart >= 0) {
          missingGroups.push({ g0: groupStart, g1: i })
          groupStart = -1
        }
      }
    }
    if (groupStart >= 0) missingGroups.push({ g0: groupStart, g1: e })

    if (survivorNew.length === 0) {
      orphanIds.push(mark.id)
      const groups = missingGroups.length ? missingGroups : [{ g0: s, g1: e }]
      for (const g of groups) {
        lost.push(buildLost(mark, oldText, newText, g.g0, g.g1, map, ops, true))
      }
      continue
    }

    const newStart = Math.min(...survivorNew)
    const newEnd = Math.max(...survivorNew) + 1
    result.push({
      ...mark,
      start: newStart,
      end: newEnd,
      cover: newText.slice(newStart, newEnd),
    })

    for (const g of missingGroups) {
      lost.push(buildLost(mark, oldText, newText, g.g0, g.g1, map, ops, false))
    }
  }

  return { marks: result, lost, orphanIds }
}

function alignmentMap(ops: DiffOp[]): Map<number, number> {
  const map = new Map<number, number>()
  for (const op of ops) {
    if (op.type === 'equal') {
      const len = op.oldEnd - op.oldStart
      for (let k = 0; k < len; k++) map.set(op.oldStart + k, op.newStart + k)
    }
  }
  return map
}

function buildLost(
  mark: AnnotationLike,
  oldText: string,
  newText: string,
  g0: number,
  g1: number,
  map: Map<number, number>,
  ops: DiffOp[],
  fullyLost: boolean,
): LostMark {
  const fragment = oldText.slice(g0, g1)
  let leftNew: number | undefined
  for (let i = g0 - 1; i >= 0; i--) {
    const j = map.get(i)
    if (j !== undefined) {
      leftNew = j
      break
    }
  }
  let rightNew: number | undefined
  for (let i = g1; i < oldText.length; i++) {
    const j = map.get(i)
    if (j !== undefined) {
      rightNew = j
      break
    }
  }

  // 左右幸存字之间若夹着插入内容，说明是「替换」而非纯删除
  const gapStart = leftNew ?? 0
  const gapEnd = rightNew !== undefined ? rightNew + 1 : newText.length
  const hasInsert = ops.some((op) => op.type === 'insert' && op.newStart < gapEnd && op.newEnd > gapStart)
  const reason: LostMark['reason'] = hasInsert ? 'replaced' : 'deleted'

  let hintStart: number
  let hintEnd: number
  if (leftNew !== undefined && rightNew !== undefined) {
    hintStart = Math.max(0, leftNew - 5)
    hintEnd = Math.min(newText.length, rightNew + 6)
  } else if (leftNew !== undefined) {
    hintStart = Math.max(0, leftNew - 6)
    hintEnd = Math.min(newText.length, leftNew + 7)
  } else if (rightNew !== undefined) {
    hintStart = Math.max(0, rightNew - 6)
    hintEnd = Math.min(newText.length, rightNew + 7)
  } else {
    hintStart = 0
    hintEnd = Math.min(newText.length, 12)
  }
  if (hintEnd <= hintStart) hintEnd = Math.min(newText.length, hintStart + 12)

  const ctxBefore = oldText.slice(Math.max(0, g0 - 6), g0)
  const ctxAfter = oldText.slice(g1, Math.min(oldText.length, g1 + 6))

  return {
    annotationId: mark.id,
    reading: mark.reading,
    origin: mark.origin || mark.cover,
    fragment,
    reason,
    context: `${ctxBefore}【${fragment}】${ctxAfter}`,
    hint: newText.slice(hintStart, hintEnd),
    hintStart,
    hintEnd,
    fullyLost,
  }
}

/** 供 UI / 测试复用：把 Annotation 列表交给 remap */
export function remapAnnotations(oldText: string, newText: string, anns: Annotation[]): RemapOutcome<Annotation> {
  return remapMarks(oldText, newText, anns)
}
