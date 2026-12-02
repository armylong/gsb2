import type {
  GapKind,
  GapSegment,
  GapFilters,
  FlowerGroup,
  GapSource,
  SelectedGapRef,
  FixPreview,
  Season,
} from './types'
import { ordFromISO } from './date'

export interface DraftPlan {
  groups: FlowerGroup[]
  reserved: number[]
  offsets: Record<string, number>
}

/** 参与计算的有效花组：在原始数据上叠加迟开偏移（固定组不偏移） */
export interface EffGroup {
  group: FlowerGroup
  /** 有效开始日序 */
  startOrd: number
  /** 有效结束（排他）日序 */
  endOrd: number
  /** 相对草案开始日的偏移天数 */
  offset: number
}

export const GAP_META: Record<
  GapKind,
  { label: string; short: string; color: string; text: string; hint: string }
> = {
  bridge: {
    label: '续接空档',
    short: '应续上',
    color: '#d9664f',
    text: '#a8442f',
    hint: '同一格两茬花之间的断档，两边都有花，通常调相邻花组的起止即可接上。',
  },
  reserved: {
    label: '固定留白',
    short: '计划留白',
    color: '#8d97a8',
    text: '#5b6472',
    hint: '人为保留的 1~2 格固定空白（校牌、井盖、树池等），本来就不种花。',
  },
  head: {
    label: '季初空档',
    short: '季初',
    color: '#d9a441',
    text: '#8a6414',
    hint: '季节开始到第一茬花之间的空白，可把首茬花提前或增补早春花。',
  },
  tail: {
    label: '季末空档',
    short: '季末',
    color: '#c98a3d',
    text: '#8a5a1d',
    hint: '最后一茬花结束到季节末尾的空白，可把末茬花推后或增补秋花。',
  },
  unplanted: {
    label: '整季未安排',
    short: '未种植',
    color: '#a99f8c',
    text: '#6f6757',
    hint: '这一格整个季节都没有花组覆盖，需要把相邻花组的覆盖格数扩大或新增花组。',
  },
}

export function effectiveGroups(draft: DraftPlan, source: GapSource): EffGroup[] {
  return draft.groups.map((g) => {
    const base = ordFromISO(g.start)
    const offset = source === 'sim' && !g.fixed ? draft.offsets[g.variety] ?? 0 : 0
    const startOrd = base + offset
    return { group: g, startOrd, endOrd: startOrd + g.duration, offset }
  })
}

export function coversCell(g: FlowerGroup, cell: number): boolean {
  return cell >= g.cellStart && cell < g.cellStart + g.cover
}

export function groupsOnCell(eff: EffGroup[], cell: number): EffGroup[] {
  return eff
    .filter((e) => coversCell(e.group, cell))
    .sort((a, b) => a.startOrd - b.startOrd || a.endOrd - b.endOrd)
}

/** 对每一格按天扫描占用情况，输出所有连续空档段并分类、挂接相邻花组 */
export function computeGaps(
  season: Season,
  cellCount: number,
  reserved: number[],
  eff: EffGroup[],
): GapSegment[] {
  const sOrd = ordFromISO(season.start)
  const eOrd = ordFromISO(season.end)
  const dayCount = eOrd - sOrd + 1
  const reservedSet = new Set(reserved)
  const gaps: GapSegment[] = []

  for (let cell = 0; cell < cellCount; cell += 1) {
    const ints = groupsOnCell(eff, cell)
    const occupied = new Uint8Array(dayCount)
    for (const e of ints) {
      const a = Math.max(e.startOrd, sOrd)
      const b = Math.min(e.endOrd, eOrd + 1)
      for (let o = a; o < b; o += 1) occupied[o - sOrd] = 1
    }

    let i = 0
    while (i < dayCount) {
      if (occupied[i] === 1) {
        i += 1
        continue
      }
      let j = i
      while (j < dayCount && occupied[j] === 0) j += 1
      const startOrd = sOrd + i
      const endOrd = sOrd + j - 1
      const days = j - i

      const before = ints
        .filter((e) => e.endOrd <= startOrd)
        .sort((a, b) => b.endOrd - a.endOrd || b.startOrd - a.startOrd)[0]
      const after = ints
        .filter((e) => e.startOrd >= endOrd + 1)
        .sort((a, b) => a.startOrd - b.startOrd || a.endOrd - b.endOrd)[0]

      let kind: GapKind
      if (reservedSet.has(cell)) kind = 'reserved'
      else if (before && after) kind = 'bridge'
      else if (before) kind = 'tail'
      else if (after) kind = 'head'
      else kind = 'unplanted'

      gaps.push({
        id: `${cell}-${startOrd}-${endOrd}`,
        cell,
        startOrd,
        endOrd,
        days,
        kind,
        leftId: before?.group.id,
        rightId: after?.group.id,
      })
      i = j
    }
  }
  return gaps.sort((a, b) => a.cell - b.cell || a.startOrd - b.startOrd)
}

export function gapMatchesRef(g: GapSegment, ref: SelectedGapRef): boolean {
  return g.cell === ref.cell && g.startOrd === ref.startOrd && g.endOrd === ref.endOrd
}

export function findGap(gaps: GapSegment[], ref: SelectedGapRef): GapSegment | undefined {
  return gaps.find((g) => gapMatchesRef(g, ref))
}

export function gapOverlaps(a: Pick<GapSegment, 'cell' | 'startOrd' | 'endOrd'>, b: Pick<GapSegment, 'cell' | 'startOrd' | 'endOrd'>): boolean {
  return a.cell === b.cell && a.startOrd <= b.endOrd && b.startOrd <= a.endOrd
}

export interface GapDiff {
  /** 基准里有、预览后完全不再重叠的空档段（被接上或被别的花盖住） */
  closed: GapSegment[]
  /** 预览后全新出现、与任何基准空档都不重叠的空档段 */
  opened: GapSegment[]
  /**
   * 预览后相对基准「新露出」的逐日连续段。
   * 关键：旧空档被平移的花组撑大时，新增的日子与旧段重叠，段级 diff 会漏报，
   * 这里按「天」做集合差再聚合成段，精确回答“同时新露出哪段空白”。
   */
  openedRuns: GapSegment[]
  /** 预览后仍然存在的基准空档段 */
  remaining: GapSegment[]
}

function gapDayKey(cell: number, ord: number): string {
  return `${cell}:${ord}`
}

export function diffGaps(base: GapSegment[], next: GapSegment[]): GapDiff {
  const closed = base.filter((bg) => !next.some((ng) => gapOverlaps(bg, ng)))
  const opened = next.filter((ng) => !base.some((bg) => gapOverlaps(bg, ng)))
  const remaining = base.filter((bg) => next.some((ng) => gapOverlaps(bg, ng)))

  const baseDays = new Set<string>()
  for (const g of base) {
    for (let o = g.startOrd; o <= g.endOrd; o += 1) baseDays.add(gapDayKey(g.cell, o))
  }

  const openedRuns: GapSegment[] = []
  for (const ng of next) {
    let runStart: number | null = null
    const flush = (endOrd: number): void => {
      if (runStart === null) return
      openedRuns.push({
        id: `open-${ng.cell}-${runStart}-${endOrd}`,
        cell: ng.cell,
        startOrd: runStart,
        endOrd,
        days: endOrd - runStart + 1,
        kind: ng.kind,
        leftId: ng.leftId,
        rightId: ng.rightId,
      })
      runStart = null
    }
    for (let o = ng.startOrd; o <= ng.endOrd + 1; o += 1) {
      const isNewDay = o <= ng.endOrd && !baseDays.has(gapDayKey(ng.cell, o))
      if (isNewDay) {
        if (runStart === null) runStart = o
      } else {
        flush(o - 1)
      }
    }
  }
  openedRuns.sort((a, b) => a.cell - b.cell || a.startOrd - b.startOrd)

  return { closed, opened, openedRuns, remaining }
}

export function applyShift(eff: EffGroup[], preview: FixPreview | null, source: GapSource): EffGroup[] {
  if (!preview || preview.source !== source) return eff
  return eff.map((e) =>
    e.group.id === preview.groupId
      ? { ...e, startOrd: e.startOrd + preview.delta, endOrd: e.endOrd + preview.delta }
      : e,
  )
}

/** 用某个调期预览完整重算空档，并与基准对比 */
export function evaluatePreview(
  draft: DraftPlan,
  season: Season,
  cellCount: number,
  source: GapSource,
  preview: FixPreview,
): { base: GapSegment[]; next: GapSegment[]; diff: GapDiff } {
  const base = computeGaps(season, cellCount, draft.reserved, effectiveGroups(draft, source))
  const shifted = applyShift(effectiveGroups(draft, source), preview, source)
  const next = computeGaps(season, cellCount, draft.reserved, shifted)
  return { base, next, diff: diffGaps(base, next) }
}

export interface FixCandidate {
  key: string
  side: 'left' | 'right'
  groupId: string
  groupName: string
  variety: string
  fixed: boolean
  /** 恰好接上所选空档所需的平移天数（正=推后，负=提前） */
  delta: number
  moveLabel: string
  rationale: string
}

/** 针对一段空档，找出左右边上可调整的花组及精确平移量 */
export function candidatesForGap(gap: GapSegment, eff: EffGroup[]): FixCandidate[] {
  const byId = new Map(eff.map((e) => [e.group.id, e]))
  const out: FixCandidate[] = []

  if (gap.leftId) {
    const e = byId.get(gap.leftId)
    if (e) {
      out.push({
        key: `left-${e.group.id}`,
        side: 'left',
        groupId: e.group.id,
        groupName: e.group.name,
        variety: e.group.variety,
        fixed: e.group.fixed,
        delta: gap.days,
        moveLabel: `整体推后 ${gap.days} 天`,
        rationale: `把空档左侧的「${e.group.name}」开始日与花期整体后移 ${gap.days} 天，它的谢花日正好落到空档右端，与右侧花组首尾相接。`,
      })
    }
  }
  if (gap.rightId) {
    const e = byId.get(gap.rightId)
    if (e) {
      out.push({
        key: `right-${e.group.id}`,
        side: 'right',
        groupId: e.group.id,
        groupName: e.group.name,
        variety: e.group.variety,
        fixed: e.group.fixed,
        delta: -gap.days,
        moveLabel: `整体提前 ${gap.days} 天`,
        rationale: `把空档右侧的「${e.group.name}」开始日提前 ${gap.days} 天，它的初花日正好落到空档首日，直接补上这段断档。`,
      })
    }
  }
  return out
}

/** 给选定空档挑一个默认预览方案：优先右侧提前（让花去填空），否则左侧推后 */
export function defaultPreviewForGap(gap: GapSegment, source: GapSource): FixPreview | null {
  if (gap.rightId) return { source, groupId: gap.rightId, delta: -gap.days }
  if (gap.leftId) return { source, groupId: gap.leftId, delta: gap.days }
  return null
}

export function filterGaps(gaps: GapSegment[], filters: GapFilters, season: Season): GapSegment[] {
  const fromOrd = ordFromISO(filters.from || season.start)
  const toOrd = ordFromISO(filters.to || season.end)
  return gaps.filter((g) => {
    if (filters.cell !== 'all' && g.cell !== filters.cell) return false
    if (filters.kinds.length > 0 && !filters.kinds.includes(g.kind)) return false
    if (g.days < filters.minDays) return false
    // 与查询日期区间有交集
    if (g.endOrd < fromOrd || g.startOrd > toOrd) return false
    return true
  })
}

/** 汇总每个格的空档统计，供格子图角标/查询摘要使用 */
export function gapStatsByCell(gaps: GapSegment[], cellCount: number): { totalDays: number; segments: number; bridgeDays: number }[] {
  const stats = Array.from({ length: cellCount }, () => ({ totalDays: 0, segments: 0, bridgeDays: 0 }))
  for (const g of gaps) {
    stats[g.cell].totalDays += g.days
    stats[g.cell].segments += 1
    if (g.kind === 'bridge') stats[g.cell].bridgeDays += g.days
  }
  return stats
}
