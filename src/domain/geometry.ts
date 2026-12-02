/**
 * 纯几何/区间逻辑：不依赖 Vue，全部可单测。
 * 深度单位米；用 EPSILON 消除浮点误差，保证「相接」与「重叠」可区分。
 */
import type { CoreBox, CoreGap, CoreMarker, CoreRun, CoreSegment } from './types'

export const EPS = 1e-9

export interface Interval {
  from: number
  to: number
}

export const positiveRange = (a: Interval): boolean => a.to - a.from > EPS

/** 两区间是否有严格意义上的重叠（共享非零长度）。仅在端点相接不算重叠 */
export function strictOverlap(a: Interval, b: Interval): boolean {
  return a.to - b.from > EPS && b.to - a.from > EPS
}

/** 两区间是否相接（端点贴在一起但互不侵入），如 [0,2] 与 [2,4] */
export function touching(a: Interval, b: Interval): boolean {
  return (
    (Math.abs(a.to - b.from) <= EPS && Math.abs(a.from - b.to) > EPS) ||
    (Math.abs(b.to - a.from) <= EPS && Math.abs(b.from - a.to) > EPS)
  )
}

/** 点是否落在区间内，含端点 */
export function pointIn(p: number, a: Interval): boolean {
  return p >= a.from - EPS && p <= a.to + EPS
}

/** 区间与查询区间是否相交（含端点相接） */
export function intersects(a: Interval, q: Interval): boolean {
  return a.to >= q.from - EPS && a.from <= q.to + EPS
}

/** 交集长度；不相接时为 0 */
export function overlapLength(a: Interval, b: Interval): number {
  const lo = Math.max(a.from, b.from)
  const hi = Math.min(a.to, b.to)
  return Math.max(0, hi - lo)
}

/** 两区间的公共部分 */
export function intersection(a: Interval, b: Interval): Interval | null {
  const lo = Math.max(a.from, b.from)
  const hi = Math.min(a.to, b.to)
  if (hi - lo <= EPS) return null
  return { from: lo, to: hi }
}

/** 已知实物/缺段覆盖：把所有 segment 与已知 gap 合并成若干并集区间 */
export function knownCovered(segments: CoreSegment[], gaps: CoreGap[]): Interval[] {
  const all = [
    ...segments.map((s) => ({ from: s.from, to: s.to })),
    ...gaps.map((g) => ({ from: g.from, to: g.to })),
  ].filter(positiveRange)
  return mergeIntervals(all)
}

export function mergeIntervals(input: Interval[]): Interval[] {
  const sorted = [...input].sort((a, b) => a.from - b.from)
  const out: Interval[] = []
  for (const iv of sorted) {
    const last = out[out.length - 1]
    if (last && iv.from <= last.to + EPS) {
      last.to = Math.max(last.to, iv.to)
    } else {
      out.push({ from: iv.from, to: iv.to })
    }
  }
  return out
}

export type CoverageState = 'physical' | 'known-gap' | 'unknown-loss' | 'outside'

/**
 * 某个点/微区间的可解释状态：
 * - physical    落在实物段
 * - known-gap   落在位置已知的缺段
 * - unknown-loss 落在存在未知缺失的回次内、但没有实物/已知缺段可对应
 * - outside     超出全部记录
 */
export function stateAt(
  p: number,
  segments: CoreSegment[],
  runs: CoreRun[],
): CoverageState {
  if (segments.some((s) => pointIn(p, s))) return 'physical'
  for (const run of runs) {
    if (run.gaps.some((g) => pointIn(p, g))) return 'known-gap'
  }
  for (const run of runs) {
    if (run.unknownLoss && pointIn(p, run)) return 'unknown-loss'
  }
  return 'outside'
}

/** 区间是否整体处于「无任何已知实物/缺段」状态（用于标记失效判定） */
export function hasKnownSupport(
  q: Interval,
  segments: CoreSegment[],
  gaps: CoreGap[],
): boolean {
  return knownCovered(segments, gaps).some((iv) => intersects(iv, q))
}

/** 箱格视觉顺序：rtl 时把装入序号左右翻转 */
export function visualCellOrder(box: CoreBox): number[] {
  const order = Array.from({ length: box.capacity }, (_, i) => i + 1)
  return box.direction === 'rtl' ? order.reverse() : order
}

export interface PlacedCell {
  cellIndex: number
  segment: CoreSegment | null
}

/** 某箱的格位 → 实物（空格为 null），按视觉从左到右排列 */
export function placedCells(box: CoreBox, segments: CoreSegment[]): PlacedCell[] {
  const byCell = new Map<number, CoreSegment>()
  for (const s of segments) {
    if (s.boxId === box.id) byCell.set(s.cellIndex, s)
  }
  return visualCellOrder(box).map((cellIndex) => ({
    cellIndex,
    segment: byCell.get(cellIndex) ?? null,
  }))
}

/** 一段区间解析到的去重箱号（按箱名排序） */
export function boxesForInterval(
  q: Interval,
  segments: CoreSegment[],
  boxes: CoreBox[],
): string[] {
  const ids = new Set(
    segments.filter((s) => intersects(s, q)).map((s) => s.boxId),
  )
  const nameOf = new Map(boxes.map((b) => [b.id, b.name]))
  return [...ids].sort((a, b) =>
    (nameOf.get(a) ?? a).localeCompare(nameOf.get(b) ?? b, 'zh-Hans-CN'),
  )
}

/** 一段区间实际触及的实物段 id（相接即计入），按 id 排序作为快照基准 */
export function segmentIdsForInterval(q: Interval, segments: CoreSegment[]): string[] {
  return segments
    .filter((s) => intersects(s, q))
    .map((s) => s.id)
    .sort()
}

/** 一段区间内实物覆盖的总长度（重叠段不去重之外的并集长度） */
export function coveredLength(q: Interval, segments: CoreSegment[]): number {
  return mergeIntervals(
    segments
      .map((s) => intersection(s, q))
      .filter((iv): iv is Interval => iv !== null),
  ).reduce((sum, iv) => sum + (iv.to - iv.from), 0)
}

function sameStringSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  const sa = [...a].sort()
  const sb = [...b].sort()
  return sa.every((v, i) => v === sb[i])
}

/** 深度区间格式 */
export function fmtRange(a: Interval): string {
  return `${a.from.toFixed(2)}–${a.to.toFixed(2)} m`
}

/**
 * 依据更正后的最新数据重算标记状态。
 * - ok        仍能定位到实物或已知缺段，且（span）箱集合未变化
 * - uncertain 只落在未知缺失回次内：不能给猜测位置
 * - invalid   完全失去支撑，或跨箱标记的箱集合发生变化
 */
export function revalidateMarker(
  marker: CoreMarker,
  segments: CoreSegment[],
  runs: CoreRun[],
  boxes: CoreBox[],
): CoreMarker {
  const q: Interval =
    marker.kind === 'locator'
      ? { from: marker.from, to: marker.from }
      : { from: marker.from, to: marker.to }

  const gaps = runs.flatMap((r) => r.gaps)
  if (!hasKnownSupport(q, segments, gaps)) {
    const touchedUnknown = runs.some(
      (r) => r.unknownLoss && intersects(r, q),
    )
    if (touchedUnknown) {
      return {
        ...marker,
        status: 'uncertain',
        reason: '该位置只知道本回次内有缺失，缺段位置未知，无法定位实物',
      }
    }
    return { ...marker, status: 'invalid', reason: '更正后该深度已无任何实物或已知缺段记录' }
  }

  if (marker.kind === 'span') {
    const currentSegs = segmentIdsForInterval(q, segments)
    const currentLen = coveredLength(q, segments)
    if (
      !sameStringSet(currentSegs, marker.segSnapshot) ||
      Math.abs(currentLen - marker.coverageSnapshot) > 1e-6
    ) {
      return {
        ...marker,
        status: 'invalid',
        reason: `更正后该区间的实物覆盖发生变化（原覆盖 ${marker.coverageSnapshot.toFixed(2)} m，现 ${currentLen.toFixed(2)} m），原跨箱标记失效`,
      }
    }
    const current = boxesForInterval(q, segments, boxes)
    if (!sameStringSet(current, marker.boxSnapshot)) {
      return {
        ...marker,
        status: 'invalid',
        reason: `更正后涉及箱格由 [${marker.boxSnapshot.join(', ')}] 变为 [${current.join(', ')}]，原跨箱标记失效`,
      }
    }
  }
  return { ...marker, status: 'ok', reason: undefined }
}

/** 一组严格重叠（非相接）的实物段：用于补取芯/替代样本提示 */
export function overlapGroups(segments: CoreSegment[]): CoreSegment[][] {
  const groups: CoreSegment[][] = []
  const used = new Set<string>()
  for (const s of segments) {
    if (used.has(s.id)) continue
    const group = segments.filter(
      (o) => o.id !== s.id && strictOverlap(s, o),
    )
    if (group.length > 0) {
      const full = [s, ...group]
      full.forEach((g) => used.add(g.id))
      groups.push(full)
    }
  }
  return groups
}
