/**
 * 占用与试算引擎（纯函数）。
 *
 * 号码键按分区隔离：`${zoneId}#${number}`，
 * 因此「面光区 5 号」与「耳光区 5 号」是两个互不冲突的格子。
 */
import type {
  CollisionInfo,
  FixtureSpec,
  LightGroup,
  PlacementReport,
  RangeViolation,
  Zone,
} from '../types'

export const zoneCellKey = (zoneId: string, number: number): string => `${zoneId}#${number}`

/** 取规格宽度（找不到规格时按 1 个号码兜底，避免崩溃） */
export function specWidth(specs: readonly FixtureSpec[], specId: string): number {
  const spec = specs.find((s) => s.id === specId)
  return spec && Number.isInteger(spec.width) && spec.width > 0 ? spec.width : 1
}

/** 展开一个灯组占用的连续号码 */
export function cellsFor(start: number, width: number): number[] {
  if (!Number.isFinite(start) || !Number.isInteger(start) || width <= 0 || !Number.isInteger(width)) {
    return []
  }
  return Array.from({ length: width }, (_, i) => start + i)
}

/** 区间文案，如 start=11 width=2 -> "11–12"；width=1 -> "11" */
export function rangeText(start: number, width: number): string {
  if (!Number.isFinite(start) || width <= 0) return '—'
  if (width === 1) return `${start}`
  return `${start}–${start + width - 1}`
}

/**
 * 构建分区号码占用表：key = zoneId#number -> 占用灯组。
 * 正常提交数据不应有重复键；若存在（例如旧存档），后写入者覆盖，
 * 用 detectCommittedConflicts 可体检出重复。
 */
export function buildOccupancy(groups: readonly LightGroup[], specs: readonly FixtureSpec[]): Map<string, LightGroup> {
  const map = new Map<string, LightGroup>()
  for (const g of groups) {
    const w = specWidth(specs, g.specId)
    for (const n of cellsFor(g.start, w)) {
      map.set(zoneCellKey(g.zoneId, n), g)
    }
  }
  return map
}

/** 反查某分区某号码被哪个灯组占用（需求 1 的点击反查 / 查询框共用） */
export function findOccupant(
  groups: readonly LightGroup[],
  specs: readonly FixtureSpec[],
  zoneId: string,
  number: number,
): LightGroup | undefined {
  return buildOccupancy(groups, specs).get(zoneCellKey(zoneId, number))
}

/** 体检已提交清单内部的撞号（顶部健康状态 / 单元测试使用） */
export function detectCommittedConflicts(
  groups: readonly LightGroup[],
  specs: readonly FixtureSpec[],
): CollisionInfo[] {
  const byCell = new Map<string, LightGroup[]>()
  for (const g of groups) {
    for (const n of cellsFor(g.start, specWidth(specs, g.specId))) {
      const key = zoneCellKey(g.zoneId, n)
      const arr = byCell.get(key) ?? []
      arr.push(g)
      byCell.set(key, arr)
    }
  }
  const result: CollisionInfo[] = []
  for (const [key, arr] of byCell) {
    if (arr.length < 2) continue
    const [zoneId, numStr] = key.split('#')
    const n = Number(numStr)
    for (const g of arr) {
      const w = specWidth(specs, g.specId)
      result.push({
        number: n,
        groupId: g.id,
        groupName: g.name,
        occupantRange: [g.start, g.start + w - 1],
        zoneId,
        zoneName: zoneId,
      })
    }
  }
  return result
}

export interface EvaluateArgs {
  zone: Zone
  start: number
  width: number
  /** 规格表（用于补齐占用方区间文案） */
  specs: readonly FixtureSpec[]
  /** 正式表（已提交）灯组 */
  groups: readonly LightGroup[]
  /** 候选灯组自身 id：它原来的位置在试算中视为腾空 */
  excludeGroupId?: string
}

/**
 * 试算一个候选摆放。越界（超出分区允许范围）与撞号（被其他灯组占用）
 * 分别收集到 rangeViolations / collisions，UI 分区提示、分别着色。
 */
export function evaluatePlacement(args: EvaluateArgs): PlacementReport {
  const { zone, start, width, specs, groups, excludeGroupId } = args

  const inputValid = Number.isInteger(start) && start > 0 && Number.isInteger(width) && width > 0
  const cells = inputValid ? cellsFor(start, width) : []

  // ---- 维度一：跨到本区允许范围外 ----
  const below = cells.filter((n) => n < zone.min)
  const above = cells.filter((n) => n > zone.max)
  const rangeViolations: RangeViolation[] = []
  if (below.length > 0) {
    rangeViolations.push({
      direction: 'below',
      numbers: dedupeSorted(below),
      zoneMin: zone.min,
      zoneMax: zone.max,
      zoneName: zone.name,
    })
  }
  if (above.length > 0) {
    rangeViolations.push({
      direction: 'above',
      numbers: dedupeSorted(above),
      zoneMin: zone.min,
      zoneMax: zone.max,
      zoneName: zone.name,
    })
  }

  // ---- 维度二：与其他已提交灯组撞号 ----
  const occupancy = buildOccupancy(groups, specs)
  const collisions: CollisionInfo[] = []
  const seenCollision = new Set<string>()
  for (const n of cells) {
    const occupant = occupancy.get(zoneCellKey(zone.id, n))
    if (!occupant || occupant.id === excludeGroupId) continue
    const ckey = `${n}:${occupant.id}`
    if (seenCollision.has(ckey)) continue
    seenCollision.add(ckey)
    const ow = specWidth(specs, occupant.specId)
    collisions.push({
      number: n,
      groupId: occupant.id,
      groupName: occupant.name,
      occupantRange: [occupant.start, occupant.start + ow - 1],
      zoneId: zone.id,
      zoneName: zone.name,
    })
  }

  const problemKinds: PlacementReport['problemKinds'] = []
  if (rangeViolations.length > 0) problemKinds.push('range')
  if (collisions.length > 0) problemKinds.push('collision')

  return {
    cells,
    width,
    zoneId: zone.id,
    zoneName: zone.name,
    zoneMin: zone.min,
    zoneMax: zone.max,
    inputValid,
    rangeViolations,
    collisions,
    valid: inputValid && rangeViolations.length === 0 && collisions.length === 0,
    problemKinds,
  }
}

/** 带草稿的试算便捷封装 */
export function evaluateDraft(
  zone: Zone,
  draft: { start: number; specId: string },
  specs: readonly FixtureSpec[],
  groups: readonly LightGroup[],
  excludeGroupId?: string,
): PlacementReport {
  return evaluatePlacement({
    zone,
    start: draft.start,
    width: specWidth(specs, draft.specId),
    specs,
    groups,
    excludeGroupId,
  })
}

/** 计算一个分区内 [min,max] 中未被阻挡集合覆盖的连续空位段（批量排不下时给原因） */
export function freeRuns(zone: Zone, blocked: Set<string>): Array<{ start: number; end: number; length: number }> {
  const runs: Array<{ start: number; end: number; length: number }> = []
  let runStart: number | null = null
  for (let n = zone.min; n <= zone.max + 1; n++) {
    const isFree = n <= zone.max && !blocked.has(zoneCellKey(zone.id, n))
    if (isFree && runStart === null) runStart = n
    if (!isFree && runStart !== null) {
      runs.push({ start: runStart, end: n - 1, length: n - runStart })
      runStart = null
    }
  }
  return runs.sort((a, b) => b.length - a.length || a.start - b.start)
}

function dedupeSorted(nums: number[]): number[] {
  return [...new Set(nums)].sort((a, b) => a - b)
}
