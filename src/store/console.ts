import { reactive } from 'vue'
import type {
  CorrectionSpec,
  EngineStatus,
  ProcessEvent,
  ProcessKey,
  Revision,
  Change,
} from '../types'

/** 筛选解除后要回到的阅读位置（锚点卡片 + 其相对视口顶部的距离） */
export interface ViewMemory {
  anchorId: string
  relTop: number
  selectedId: string | null
}

export interface ToastItem {
  id: number
  text: string
  kind: 'info' | 'success'
}

/** 数据流状态（事件列表始终按发生时刻排序） */
export const feed = reactive({
  scenarioId: 'steady',
  events: [] as ProcessEvent[],
  /** 数据结构版本：每次插入/更正自增，供滚动锚定 watcher 使用 */
  version: 0,
  arriveCounter: 0,
  arrivedCount: 0,
  deliverGroups: 0,
  revisionCount: 0,
  status: 'idle' as EngineStatus,
  speed: 1,
  firedCues: 0,
  totalCues: 0,
  gateArmed: false,
  gateFired: false,
  /** 刚送达、需要高亮闪烁的卡片 id */
  freshIds: [] as string[],
})

/** 阅读与筛选 UI 状态 */
export const reading = reactive({
  /** 是否跟随底部新消息 */
  following: true,
  selectedId: null as string | null,
  expanded: {} as Record<string, boolean>,
  processFilter: 'all' as ProcessKey | 'all',
  abnormalOnly: false,
  /** 进入筛选前保存的阅读位置；清除筛选时据此回位 */
  memory: null as ViewMemory | null,
  showHelp: false,
  toasts: [] as ToastItem[],
})

/** 走开期间到达的新条目队列（按送达顺序）与已读标记 */
export const away = reactive({
  newIds: [] as string[],
  read: {} as Record<string, boolean>,
})

let toastSeq = 0
export function toast(text: string, kind: ToastItem['kind'] = 'info', ms = 2800) {
  const id = ++toastSeq
  reading.toasts.push({ id, text, kind })
  setTimeout(() => {
    const i = reading.toasts.findIndex((t) => t.id === id)
    if (i >= 0) reading.toasts.splice(i, 1)
  }, ms)
}

function compareByTime(a: ProcessEvent, b: ProcessEvent): number {
  return a.occurredAt - b.occurredAt || a.arriveSeq - b.arriveSeq
}

/** 按 (发生时间, 到达顺序) 有序插入 —— 迟到条目由此回到正确位置 */
function insertSorted(arr: ProcessEvent[], ev: ProcessEvent) {
  let lo = 0
  let hi = arr.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (compareByTime(arr[mid], ev) <= 0) lo = mid + 1
    else hi = mid
  }
  arr.splice(lo, 0, ev)
}

/** 引擎送达一组事件 */
export function ingestEvents(events: ProcessEvent[]) {
  if (events.length === 0) return
  const arrivedWhileAway = !reading.following
  const ids: string[] = []
  for (const ev of events) {
    ev.arriveSeq = ++feed.arriveCounter
    insertSorted(feed.events, ev)
    feed.arrivedCount += 1
    ids.push(ev.id)
    if (arrivedWhileAway) {
      away.newIds.push(ev.id)
      away.read[ev.id] = false
    }
  }
  feed.freshIds.push(...ids)
  const snapshot = ids.slice()
  setTimeout(() => {
    feed.freshIds = feed.freshIds.filter((id) => !snapshot.includes(id))
  }, 2400)
  feed.version += 1
}

/** 应用一条更正：在原卡片上写入 revision，并就地更新字段 */
export function applyCorrection(spec: CorrectionSpec): ProcessEvent | null {
  const target = spec.targetId ? feed.events.find((e) => e.id === spec.targetId) : undefined
  if (!target) return null

  const changes: Change[] = []
  if (spec.field === 'fact' && spec.factKey) {
    const fact = target.facts.find((f) => f.key === spec.factKey)
    if (fact) {
      changes.push({ label: fact.label, field: fact.key, before: fact.value, after: spec.after })
      fact.value = spec.after
      fact.corrected = true
    }
  } else if (spec.field === 'summary') {
    changes.push({ label: '内容摘要', field: 'summary', before: target.summary, after: spec.after })
    target.summary = spec.after
  } else {
    changes.push({ label: '详细记录', field: 'detail', before: target.detail, after: spec.after })
    target.detail = spec.after
  }
  if (changes.length === 0) return null

  const revision: Revision = {
    id: `rev-${target.id}-${target.revisions.length + 1}`,
    at: spec.at,
    reason: spec.reason,
    changes,
  }
  target.revisions.push(revision)
  feed.revisionCount += 1
  feed.freshIds.push(target.id)
  setTimeout(() => {
    feed.freshIds = feed.freshIds.filter((id) => id !== target!.id)
  }, 2400)
  feed.version += 1
  return target
}

/** 切换/载入样例时重置全部状态 */
export function resetFeed(scenarioId: string, totalCues: number) {
  feed.scenarioId = scenarioId
  feed.events.splice(0, feed.events.length)
  feed.version += 1
  feed.arriveCounter = 0
  feed.arrivedCount = 0
  feed.deliverGroups = 0
  feed.revisionCount = 0
  feed.status = 'idle'
  feed.speed = 1
  feed.firedCues = 0
  feed.totalCues = totalCues
  feed.gateArmed = false
  feed.gateFired = false
  feed.freshIds = []

  reading.following = true
  reading.selectedId = null
  reading.expanded = {}
  reading.processFilter = 'all'
  reading.abnormalOnly = false
  reading.memory = null
  reading.showHelp = false
  reading.toasts.splice(0, reading.toasts.length)

  away.newIds = []
  away.read = {}
}
