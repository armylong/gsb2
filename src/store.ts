import { reactive, computed } from 'vue'
import type { BirdRecord, Conflict, Exercise, FlockGroup, Snapshot } from './types'
import { pairKey } from './types'
import { exercises } from './data/exercises'
import { suggestGroups, candidatePairs } from './engine/suggest'
import { totals } from './engine/stats'

interface State {
  exercise: Exercise
  records: BirdRecord[]
  groups: FlockGroup[]
  independentPairs: string[] // 已确认"相互独立"的记录对
  conflicts: Conflict[]
  notices: string[] // 补报/重跑后的变化提示
  undoStack: Snapshot[]
  selectedIds: string[] // 记录列表里勾选的记录
  highlightId: string | null // 图/时间线/列表联动高亮
  statFocusIds: string[] // 从统计反查时高亮的记录
  lateAdded: boolean
}

function freshRecords(ex: Exercise): BirdRecord[] {
  return ex.records.map((r) => ({ ...r, marks: [...r.marks] }))
}

export const store = reactive<State>({
  exercise: exercises[0],
  records: freshRecords(exercises[0]),
  groups: [],
  independentPairs: [],
  conflicts: [],
  notices: [],
  undoStack: [],
  selectedIds: [],
  highlightId: null,
  statFocusIds: [],
  lateAdded: false,
})

let groupSeq = 1
let conflictSeq = 1

// ---------------------------------------------------------------------------
// 派生数据
// ---------------------------------------------------------------------------
export const derived = {
  suggestions: computed(() => suggestGroups(store.exercise, store.records)),
  pairs: computed(() => candidatePairs(store.exercise, store.records)),
  stats: computed(() => totals(store.groups, store.records)),
  groupOf: computed(() => {
    const m = new Map<string, FlockGroup>()
    for (const g of store.groups) for (const id of g.recordIds) m.set(id, g)
    return m
  }),
}

function snapshot(): Snapshot {
  return {
    groups: store.groups.map((g) => ({ ...g, recordIds: [...g.recordIds] })),
    independentPairs: [...store.independentPairs],
  }
}

function pushUndo() {
  store.undoStack.push(snapshot())
}

// ---------------------------------------------------------------------------
// 动作
// ---------------------------------------------------------------------------
export function loadExercise(id: string) {
  const ex = exercises.find((e) => e.id === id)
  if (!ex) return
  store.exercise = ex
  store.records = freshRecords(ex)
  store.groups = []
  store.independentPairs = []
  store.conflicts = []
  store.notices = []
  store.undoStack = []
  store.selectedIds = []
  store.highlightId = null
  store.statFocusIds = []
  store.lateAdded = false
  groupSeq = 1
}

/** 把选中的记录归到同一群；与已确认独立关系冲突时先挂起，返回 false */
export function mergeSelected(): boolean {
  const ids = [...store.selectedIds].sort()
  if (ids.length < 2) return true

  // 找出会冲突的"已确认独立"对（在选中集合内部，或横跨将被合并的群）
  const blocking = store.independentPairs.filter((k) => {
    const [a, b] = k.split('|')
    return ids.includes(a) && ids.includes(b)
  })
  if (blocking.length > 0) {
    const involved = [...new Set(blocking.flatMap((k) => k.split('|')))].sort()
    store.conflicts.push({
      id: `C${conflictSeq++}`,
      kind: 'merge-vs-independent',
      recordIds: involved,
      blockingPairs: blocking,
      message: `本次归群与先前确认的 ${blocking.length} 条"相互独立"关系冲突，请先处理涉及记录：${involved.join('、')}`,
    })
    return false
  }

  pushUndo()
  // 选中记录可能已分属多个群 → 合并这些群
  const hitGroups = store.groups.filter((g) => g.recordIds.some((id) => ids.includes(id)))
  const rest = store.groups.filter((g) => !hitGroups.includes(g))
  const merged = [...new Set([...ids, ...hitGroups.flatMap((g) => g.recordIds)])].sort()
  store.groups = [...rest, { id: `G${groupSeq++}`, recordIds: merged, source: 'manual', createdAt: Date.now() }]
  store.selectedIds = []
  return true
}

/** 确认一对记录相互独立 */
export function confirmIndependent(aId: string, bId: string): boolean {
  const key = pairKey(aId, bId)
  if (store.independentPairs.includes(key)) return true

  const g = derived.groupOf.value
  const ga = g.get(aId)
  const gb = g.get(bId)
  if (ga && gb && ga.id === gb.id) {
    store.conflicts.push({
      id: `C${conflictSeq++}`,
      kind: 'independent-vs-group',
      recordIds: [aId, bId].sort(),
      blockingPairs: [],
      message: `${aId} 与 ${bId} 目前在同一群「${ga.id}」中，确认独立前需要先拆开该群`,
    })
    return false
  }

  pushUndo()
  store.independentPairs.push(key)
  return true
}

/** 处理冲突：移除指定的独立确认并解除该冲突（其他组不受影响） */
export function resolveConflict(conflictId: string, removePairs: string[]) {
  store.independentPairs = store.independentPairs.filter((k) => !removePairs.includes(k))
  store.conflicts = store.conflicts.filter((c) => c.id !== conflictId)
}

export function dismissConflict(conflictId: string) {
  store.conflicts = store.conflicts.filter((c) => c.id !== conflictId)
}

/** 拆开一个群：记录回到未归群状态；可通过 undo 恢复（含与邻组的约束） */
export function splitGroup(groupId: string) {
  pushUndo()
  store.groups = store.groups.filter((g) => g.id !== groupId)
}

export function undo(): boolean {
  const s = store.undoStack.pop()
  if (!s) return false
  store.groups = s.groups
  store.independentPairs = s.independentPairs
  return true
}

/**
 * 补报到达：加入迟到记录并重跑建议。
 * 人工确认的群与独立关系全部保留，只把建议层面的变化写进 notices。
 */
export function addLateReports() {
  const late = store.exercise.lateRecords ?? []
  const fresh = late.filter((r) => !store.records.some((x) => x.id === r.id))
  if (fresh.length === 0) return

  const beforeGroups = derived.suggestions.value.map((g) => g.recordIds.join('+'))
  const beforePairs = new Set(derived.pairs.value.map((p) => p.key))

  store.records.push(...fresh.map((r) => ({ ...r, marks: [...r.marks] })))
  store.lateAdded = true

  const after = suggestGroups(store.exercise, store.records)
  const afterPairs = candidatePairs(store.exercise, store.records)

  const notes: string[] = []
  notes.push(`补报 ${fresh.map((r) => r.id).join('、')} 已加入，共 ${fresh.length} 条。`)
  const newGroups = after.filter((g) => !beforeGroups.includes(g.recordIds.join('+')))
  if (newGroups.length > 0)
    notes.push(`新增候选组：${newGroups.map((g) => `{${g.recordIds.join(', ')}}`).join('、')}`)
  const newPairs = afterPairs.filter((p) => !beforePairs.has(p.key))
  if (newPairs.length > 0)
    notes.push(`新增候选对：${newPairs.map((p) => `${p.aId}↔${p.bId}`).join('、')}`)
  if (store.groups.length > 0)
    notes.push(`已人工确认的 ${store.groups.length} 个群与 ${store.independentPairs.length} 条独立关系保持不变，请核对补报是否影响它们的数量范围。`)
  store.notices = notes
}

export function dismissNotices() {
  store.notices = []
}

// ---------------------------------------------------------------------------
// 导出
// ---------------------------------------------------------------------------
export function exportReview(): string {
  const t = derived.stats.value
  const payload = {
    练习: store.exercise.title,
    导出时间: new Date().toISOString(),
    已确认鸟群: store.groups.map((g) => {
      const size = t.sizes.find((s) => s.groupId === g.id)
      return {
        群编号: g.id,
        原记录编号: g.recordIds,
        数量范围: size ? `${size.min}–${size.max}` : null,
        范围取法: size?.note,
      }
    }),
    已确认独立关系: store.independentPairs.map((k) => k.split('|')),
    未确定报告: t.unresolvedIds,
    合计: {
      鸟群数: t.confirmedCount,
      数量范围: `${t.totalMin}–${t.totalMax}`,
      说明: '同一群内重复报告只取可解释范围，未重复相加',
    },
  }
  return JSON.stringify(payload, null, 2)
}
