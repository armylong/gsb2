import type { Item, PinnedVersion, PriorityRule, Relation, CompareMode, TiePolicy } from './types'

export interface PinnedRow {
  id: string
  position: number
  currentCode: string | null
  snapshotCode: string
  currentLabel: string | null
  snapshotLabel: string
  status: 'unchanged' | 'renamed' | 'removed'
}

export interface PinnedView {
  version: PinnedVersion
  rows: PinnedRow[]
  /** 当前资料里有、但该版本快照里没有的条目(新增项不影响旧版本次序) */
  newItems: Item[]
}

let seq = 0
export function uid(prefix = 'id'): string {
  seq += 1
  return `${prefix}-${Date.now().toString(36)}-${seq}`
}

/** 试算后固定一个版本: 存快照, 后续更名/新增只在对照视图里标记, 不改写快照 */
export function pinVersion(input: {
  name: string
  mode: CompareMode
  tiePolicy: TiePolicy
  rules: PriorityRule[]
  relations: Relation[]
  order: string[]
  items: Item[]
  note: string
}): PinnedVersion {
  const snapshot: PinnedVersion['snapshot'] = {}
  for (const it of input.items) {
    snapshot[it.id] = { code: it.code, label: it.label, entryIndex: it.entryIndex }
  }
  return {
    id: uid('ver'),
    name: input.name,
    createdAt: new Date().toLocaleString('zh-CN', { hour12: false }),
    mode: input.mode,
    tiePolicy: input.tiePolicy,
    rules: structuredClone(input.rules),
    relations: structuredClone(input.relations),
    order: [...input.order],
    snapshot,
    note: input.note
  }
}

/** 用当前资料对照旧快照: 相同身份对应显示名, 更名/删除/新增分别标出 */
export function viewPinned(version: PinnedVersion, currentItems: Item[]): PinnedView {
  const currentById = new Map(currentItems.map((it) => [it.id, it]))
  const rows: PinnedRow[] = version.order.map((id, position) => {
    const snap = version.snapshot[id]
    const cur = currentById.get(id) ?? null
    const status: PinnedRow['status'] = !cur ? 'removed' : cur.code !== snap.code || cur.label !== snap.label ? 'renamed' : 'unchanged'
    return {
      id,
      position,
      currentCode: cur?.code ?? null,
      currentLabel: cur?.label ?? null,
      snapshotCode: snap.code,
      snapshotLabel: snap.label,
      status
    }
  })
  const versionIds = new Set(version.order)
  const newItems = currentItems.filter((it) => !versionIds.has(it.id))
  return { version, rows, newItems }
}
