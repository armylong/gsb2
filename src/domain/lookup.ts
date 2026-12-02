/**
 * 跨箱深度查找清单：把一段查询深度按「实物 / 已知缺段 / 未知缺失 / 无记录」
 * 切成连续行，逐行给出箱格位置、重叠的替代样本、找不到实物的原因。
 */
import {
  EPS,
  type Interval,
  intersection,
  overlapLength,
  strictOverlap,
} from './geometry'
import type { CoreBox, CoreRun, CoreSegment } from './types'

export type LookupRowKind = 'physical' | 'known-gap' | 'unknown-loss' | 'no-record'

export interface LookupRow {
  kind: LookupRowKind
  from: number
  to: number
  /** 该深度行对应的实物段（可能多段重叠：原取芯 + 补取芯） */
  segments: CoreSegment[]
  /** 与本行有严格重叠的替代样本（补取芯或其他重叠段） */
  alternatives: CoreSegment[]
  /** 已知缺段说明 */
  gapNote?: string
  /** 未知缺失/无记录说明 */
  reason?: string
  boxes: string[]
  boxCells: string[]
}

export interface LookupResult {
  query: Interval
  rows: LookupRow[]
  /** 按箱汇总的格位清单 */
  boxSummary: { boxId: string; boxName: string; cells: number[] }[]
  /** 查询深度内全部跨箱（涉及 ≥2 个箱） */
  crossesBoxes: boolean
  /** 找不到实物的行（已知缺段 + 未知缺失 + 无记录） */
  missingRows: LookupRow[]
  /** 含替代样本（重叠）的行 */
  overlapRows: LookupRow[]
}

const boxName = (boxes: CoreBox[], id: string) =>
  boxes.find((b) => b.id === id)?.name ?? id

function cellLabel(seg: CoreSegment, boxes: CoreBox[]): string {
  return `${boxName(boxes, seg.boxId)} · 第 ${seg.cellIndex} 格`
}

export function buildLookup(
  query: Interval,
  segments: CoreSegment[],
  runs: CoreRun[],
  boxes: CoreBox[],
): LookupResult {
  // 1. 收集查询范围内的全部分界点，保证每一行内部状态一致
  const cuts = new Set<number>([query.from, query.to])
  const inRangeSegs = segments.filter((s) => overlapLength(s, query) > EPS)
  for (const s of inRangeSegs) {
    cuts.add(Math.max(s.from, query.from))
    cuts.add(Math.min(s.to, query.to))
  }
  for (const run of runs) {
    for (const g of run.gaps) {
      if (overlapLength(g, query) > EPS) {
        cuts.add(Math.max(g.from, query.from))
        cuts.add(Math.min(g.to, query.to))
      }
    }
    if (run.unknownLoss && overlapLength(run, query) > EPS) {
      cuts.add(Math.max(run.from, query.from))
      cuts.add(Math.min(run.to, query.to))
    }
  }
  const points = [...cuts].sort((a, b) => a - b)

  // 2. 每个微区间分类成行。同一深度可能同时存在实物与已知缺段
  //    （补取芯 S8 与原取芯缺段 G2 同深），两类记录都要保留。
  const rows: LookupRow[] = []
  for (let i = 0; i < points.length - 1; i++) {
    const from = points[i]
    const to = points[i + 1]
    if (to - from <= EPS) continue
    const mid = (from + to) / 2
    const iv: Interval = { from, to }

    const covering = inRangeSegs.filter((s) => intersection(s, iv))
    if (covering.length > 0) {
      const alternatives = covering.filter((s) =>
        covering.some(
          (o) => o.id !== s.id && strictOverlap(o, s) && overlapLength(o, s) > EPS,
        ),
      )
      const ids = [...new Set(covering.map((s) => s.boxId))]
      rows.push({
        kind: 'physical',
        from,
        to,
        segments: covering,
        alternatives,
        boxes: ids,
        boxCells: covering.map((s) => cellLabel(s, boxes)),
      })
    }

    const gap = runs
      .flatMap((r) => r.gaps.map((g) => ({ run: r, gap: g })))
      .find(({ gap }) => intersection(gap, iv))
    if (gap) {
      rows.push({
        kind: 'known-gap',
        from,
        to,
        segments: [],
        alternatives: [],
        gapNote: gap.gap.note ?? `已知缺段（${gap.run.name}）`,
        boxes: [],
        boxCells: [],
      })
    } else if (covering.length === 0) {
      const unknownRun = runs.find((r) => r.unknownLoss && intersection(r, iv))
      if (unknownRun) {
        rows.push({
          kind: 'unknown-loss',
          from,
          to,
          segments: [],
          alternatives: [],
          reason: `${unknownRun.name} 有取芯缺失，但缺段位置未知，不猜测位置`,
          boxes: [],
          boxCells: [],
        })
      } else if (!runs.some((r) => r.from <= mid + EPS && r.to >= mid - EPS)) {
        rows.push({
          kind: 'no-record',
          from,
          to,
          segments: [],
          alternatives: [],
          reason: '该深度不在任何回次记录内，无实物可找',
          boxes: [],
          boxCells: [],
        })
      }
    }
  }

  // 3. 合并相邻且同类、同箱集合的行（相接边界不产生多余断行）
  const merged: LookupRow[] = []
  for (const row of rows) {
    const last = merged[merged.length - 1]
    const sameBoxes =
      last &&
      last.kind === row.kind &&
      last.boxes.join('|') === row.boxes.join('|') &&
      last.reason === row.reason &&
      last.gapNote === row.gapNote
    if (last && sameBoxes) {
      last.to = row.to
      last.segments = [...new Set([...last.segments, ...row.segments])]
      last.alternatives = [...new Set([...last.alternatives, ...row.alternatives])]
      last.boxCells = [...new Set([...last.boxCells, ...row.boxCells])]
    } else {
      merged.push({ ...row })
    }
  }

  // 4. 按箱汇总
  const boxMap = new Map<string, Set<number>>()
  for (const s of inRangeSegs) {
    if (!boxMap.has(s.boxId)) boxMap.set(s.boxId, new Set())
    boxMap.get(s.boxId)!.add(s.cellIndex)
  }
  const boxSummary = [...boxMap.entries()]
    .map(([boxId, cells]) => ({
      boxId,
      boxName: boxName(boxes, boxId),
      cells: [...cells].sort((a, b) => a - b),
    }))
    .sort((a, b) => a.boxName.localeCompare(b.boxName, 'zh-Hans-CN'))

  return {
    query,
    rows: merged,
    boxSummary,
    crossesBoxes: boxSummary.length >= 2,
    missingRows: merged.filter((r) => r.kind !== 'physical'),
    overlapRows: merged.filter((r) => r.alternatives.length > 0),
  }
}
