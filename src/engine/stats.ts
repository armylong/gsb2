import type { BirdRecord, FlockGroup } from '../types'

export interface GroupSize {
  groupId: string
  recordIds: string[]
  min: number
  max: number
  method: 'intersection' | 'envelope'
  note: string
}

/**
 * 同一群内多条记录视为对同一群的重复估算：
 *  - 范围相交 → 取交集（可共同解释的范围）；
 *  - 不相交 → 取包络（min 的下界到 max 的上界）并注明。
 * 绝不把各记录的数量相加。
 */
export function groupSize(group: FlockGroup, records: BirdRecord[]): GroupSize {
  const members = records.filter((r) => group.recordIds.includes(r.id))
  const lo = Math.max(...members.map((r) => r.countMin))
  const hi = Math.min(...members.map((r) => r.countMax))
  if (lo <= hi) {
    return {
      groupId: group.id,
      recordIds: group.recordIds,
      min: lo,
      max: hi,
      method: 'intersection',
      note: `各记录范围相交，取交集 ${lo}–${hi} 只`,
    }
  }
  const min = Math.min(...members.map((r) => r.countMin))
  const max = Math.max(...members.map((r) => r.countMax))
  return {
    groupId: group.id,
    recordIds: group.recordIds,
    min,
    max,
    method: 'envelope',
    note: `记录范围互不相交，取包络 ${min}–${max} 只（需人工解释计数差异）`,
  }
}

export interface Totals {
  confirmedCount: number // 已确认鸟群数
  totalMin: number
  totalMax: number
  sizes: GroupSize[]
  unresolvedIds: string[] // 尚未归群的记录
}

export function totals(groups: FlockGroup[], records: BirdRecord[]): Totals {
  const sizes = groups.map((g) => groupSize(g, records))
  const grouped = new Set(groups.flatMap((g) => g.recordIds))
  return {
    confirmedCount: groups.length,
    totalMin: sizes.reduce((s, x) => s + x.min, 0),
    totalMax: sizes.reduce((s, x) => s + x.max, 0),
    sizes,
    unresolvedIds: records.filter((r) => !grouped.has(r.id)).map((r) => r.id),
  }
}
