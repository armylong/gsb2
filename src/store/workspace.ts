import { computed, reactive } from 'vue'
import type { BillItem, EditorDraft, RawRecord, Snapshot } from '../types'
import { SCENARIOS, getScenario } from '../data/scenarios'
import { LINES } from '../data/lines'
import { runEngine } from '../engine/engine'
import { reconcile } from '../engine/reconcile'
import { diffResults } from '../engine/diff'
import { uid } from '../engine/time'

interface WorkspaceState {
  scenarioId: string
  cardId: string
  records: RawRecord[]
  bills: BillItem[]
  history: Snapshot[]
  future: Snapshot[]
  selectedRideId: string | null
  highlightRecordIds: string[]
  editor: EditorDraft | null
  showRules: boolean
  tieTouched: boolean
  toast: string | null
  /** 每次定位请求递增，供组件监听滚动 */
  focusNonce: number
  focusTarget: { kind: 'ride' | 'record' | 'records' | 'reconcile'; id?: string } | null
}

function initialScenarioId(): string {
  if (typeof window !== 'undefined') {
    const q = new URLSearchParams(window.location.search).get('scenario')
    if (q && SCENARIOS.some((s) => s.id === q)) return q
  }
  return 'boundary'
}

const initial = getScenario(initialScenarioId())

export const state = reactive<WorkspaceState>({
  scenarioId: initial.id,
  cardId: initial.cardId,
  records: initial.records.map((r) => ({ ...r })),
  bills: initial.bills.map((b) => ({ ...b })),
  history: [],
  future: [],
  selectedRideId: null,
  highlightRecordIds: [],
  editor: null,
  showRules: false,
  tieTouched: false,
  toast: null,
  focusNonce: 0,
  focusTarget: null
})

let toastTimer: ReturnType<typeof setTimeout> | null = null
export function notify(message: string) {
  state.toast = message
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (state.toast = null), 3200)
}

/** 快照数据全部是字符串/数字/普通对象，用 JSON 深拷贝即可；
 *  不能直接 structuredClone 响应式代理（会抛 DataCloneError）。 */
function clonePlain<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T
}

export const currentScenario = computed(() => getScenario(state.scenarioId))
export const engineResult = computed(() => runEngine(state.records, state.cardId))
export const reconcileResult = computed(() => reconcile(engineResult.value, state.bills))

/** 编辑器草稿应用到记录集后的临时结果（用于旁边的连带改动预览） */
export const draftRecords = computed<RawRecord[] | null>(() => {
  const ed = state.editor
  if (!ed) return null
  if (ed.mode === 'edit-record' && ed.recordId) {
    return state.records.map((r) =>
      r.id === ed.recordId
        ? { ...r, time: ed.time, lineId: ed.lineId, stopId: ed.stopId, note: ed.note, kind: ed.kind, phase: ed.phase }
        : r
    )
  }
  // create-alight / create-record：追加一条临时记录
  const maxSeq = state.records.reduce((m, r) => Math.max(m, r.seq), 0)
  const temp: RawRecord = {
    id: ed.recordId && ed.mode === 'create-alight' ? `DRAFT-FOR-${ed.recordId}` : 'DRAFT-NEW',
    cardId: ed.cardId,
    time: ed.time,
    lineId: ed.lineId,
    stopId: ed.stopId,
    kind: ed.kind,
    phase: ed.phase,
    seq: maxSeq + 1000,
    source: 'manual',
    note: ed.note || '（预览中的新记录）'
  }
  return [...state.records, temp]
})

export const previewResult = computed(() => (draftRecords.value ? runEngine(draftRecords.value, state.cardId) : null))
export const previewDiff = computed(() =>
  previewResult.value ? diffResults(engineResult.value, previewResult.value) : null
)

// ---------- 场景与历史 ----------

function takeSnapshot(label: string): Snapshot {
  return {
    label,
    at: Date.now(),
    records: clonePlain(state.records),
    bills: clonePlain(state.bills)
  }
}

function commit(nextRecords: RawRecord[], label: string, nextBills?: BillItem[]) {
  state.history.push(takeSnapshot(label))
  if (state.history.length > 60) state.history.shift()
  state.future = []
  state.records = nextRecords
  if (nextBills) state.bills = nextBills
  notify(`已应用：${label}（可在右侧「操作历史」撤销）`)
}

export function loadScenario(id: string) {
  const s = getScenario(id)
  state.scenarioId = s.id
  state.cardId = s.cardId
  state.records = clonePlain(s.records)
  state.bills = clonePlain(s.bills)
  state.history = []
  state.future = []
  state.selectedRideId = null
  state.highlightRecordIds = []
  state.editor = null
  state.tieTouched = false
  notify(`已载入样例：${s.name}`)
}

export function resetCurrentScenario() {
  loadScenario(state.scenarioId)
  notify('已恢复该样例的初始记录与账单')
}

export function undo() {
  const snap = state.history.pop()
  if (!snap) return
  state.future.push({ label: snap.label, at: Date.now(), records: clonePlain(state.records), bills: clonePlain(state.bills) })
  state.records = snap.records
  state.bills = snap.bills
  state.editor = null
  notify(`已撤销：${snap.label}，原先的收费明细已恢复`)
}

export function redo() {
  const snap = state.future.pop()
  if (!snap) return
  state.history.push({ label: snap.label, at: Date.now(), records: clonePlain(state.records), bills: clonePlain(state.bills) })
  state.records = snap.records
  state.bills = snap.bills
  notify(`已重做：${snap.label}`)
}

// ---------- 选择 / 定位 ----------

export function selectRide(rideId: string | null) {
  state.selectedRideId = rideId
  if (rideId) {
    const ride = engineResult.value.charges.find((c) => c.rideId === rideId)
    state.highlightRecordIds = ride ? [ride.startRecordId, ride.endRecordId] : []
  } else {
    state.highlightRecordIds = []
  }
}

export function focusTargetNow(target: WorkspaceState['focusTarget']) {
  state.focusTarget = target
  state.focusNonce += 1
}

// ---------- 编辑器 ----------

export function openCreateRecord() {
  state.editor = {
    mode: 'create-record',
    cardId: state.cardId,
    kind: 'board',
    phase: 'in',
    time: new Date().toISOString().slice(0, 19),
    lineId: 'L101',
    stopId: 'L101-S3',
    note: ''
  }
}

export function openCreateAlight(recordId: string, suggestedTime?: string, suggestedStopId?: string) {
  const rec = state.records.find((r) => r.id === recordId)
  if (!rec) return
  // 建议时间：上车后约 16 分钟；建议站点：沿线路方向后两站（找不到则用线路末站）
  let time = suggestedTime ?? rec.time
  let stopId = suggestedStopId
  if (!stopId) {
    const def = LINES.find((l) => l.id === rec.lineId)!
    const idx = def.stops.findIndex((s) => s.id === rec.stopId)
    stopId = def.stops[Math.min(idx + 2, def.stops.length - 1)].id
    if (!suggestedTime) {
      const t = new Date(rec.time.replace(' ', 'T'))
      t.setMinutes(t.getMinutes() + 16)
      const p = (n: number) => String(n).padStart(2, '0')
      time = `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}T${p(t.getHours())}:${p(t.getMinutes())}:${p(t.getSeconds())}`
    }
  }
  state.editor = {
    mode: 'create-alight',
    recordId: rec.id,
    cardId: rec.cardId,
    kind: 'alight',
    phase: 'out',
    time,
    lineId: rec.lineId,
    stopId,
    note: '补录的下车记录'
  }
}

export function openEditRecord(recordId: string, patch?: Partial<EditorDraft>) {
  const rec = state.records.find((r) => r.id === recordId)
  if (!rec) return
  state.editor = {
    mode: 'edit-record',
    recordId: rec.id,
    cardId: rec.cardId,
    kind: rec.kind,
    phase: rec.phase,
    time: rec.time,
    lineId: rec.lineId,
    stopId: rec.stopId,
    note: rec.note ?? '',
    ...(patch ?? {})
  }
}

export function closeEditor() {
  state.editor = null
}

export function applyEditor() {
  const ed = state.editor
  if (!ed) return
  if (!ed.time || !ed.lineId || !ed.stopId) {
    notify('请把时间、线路、站点填写完整')
    return
  }
  if (ed.mode === 'edit-record' && ed.recordId) {
    const targetId = ed.recordId
    const next = state.records.map((r) =>
      r.id === targetId
        ? { ...r, time: ed.time, lineId: ed.lineId, stopId: ed.stopId, note: ed.note, kind: ed.kind, phase: ed.phase }
        : r
    )
    commit(next, `更正记录 ${targetId} 的时间/站点`)
    state.editor = null
    const ride = engineResult.value.charges.find((c) => c.startRecordId === targetId || c.endRecordId === targetId)
    if (ride) selectRide(ride.rideId)
    return
  }
  const isAlight = ed.mode === 'create-alight'
  const newRec: RawRecord = {
    id: uid('R-U'),
    cardId: ed.cardId,
    time: ed.time,
    lineId: ed.lineId,
    stopId: ed.stopId,
    kind: ed.kind,
    phase: ed.phase,
    seq: state.records.reduce((m, r) => Math.max(m, r.seq), 0) + 1,
    source: 'manual',
    note: ed.note || (isAlight ? '补录漏掉的下车' : '手动新增记录')
  }
  commit([...state.records, newRec], isAlight ? `补录下车记录 ${newRec.id}` : `新增记录 ${newRec.id}`)
  state.editor = null
  const ride = engineResult.value.charges.find((c) => c.startRecordId === newRec.id || c.endRecordId === newRec.id)
  if (ride) selectRide(ride.rideId)
}

// ---------- 同时刻记录手动排序 ----------

export function moveTieRecord(recordId: string, dir: -1 | 1) {
  const rec = state.records.find((r) => r.id === recordId)
  if (!rec) return
  const group = state.records
    .filter((r) => r.time === rec.time)
    .slice()
    .sort((a, b) => (a.tieOrder ?? a.seq) - (b.tieOrder ?? b.seq) || a.seq - b.seq)
  const idx = group.findIndex((r) => r.id === recordId)
  const swapWith = idx + dir
  if (idx < 0 || swapWith < 0 || swapWith >= group.length) return
  const tmp = group[idx]
  group[idx] = group[swapWith]
  group[swapWith] = tmp
  // 给整个同时刻组写入密集顺序
  const orderMap = new Map(group.map((r, i) => [r.id, i]))
  const next = state.records.map((r) => (orderMap.has(r.id) ? { ...r, tieOrder: orderMap.get(r.id)! } : r))
  const moved = group[idx]
  commit(next, `调整 ${rec.time.slice(11)} 同时刻记录先后：${rec.id} 移到${dir < 0 ? '前' : '后'}`)
  state.tieTouched = true
  notify(`已手动调整同时刻顺序（${moved.id}）；可撤销恢复默认顺序`)
}

/** 引导步骤完成状态 */
export function guideStepDone(check?: string, targetId?: string, checkValue?: string): boolean {
  if (!check) return false
  if (check === 'tie-touched') return state.tieTouched
  if (!targetId) return false
  const rec = state.records.find((r) => r.id === targetId)
  if (!rec) return false
  if (check === 'record-time') return checkValue ? rec.time === checkValue : false
  if (check === 'record-resolved') {
    // 该记录已出现在某个已确认行程中（不再是待处理）
    return !!engineResult.value.recordUsage[targetId]?.rideId
  }
  return false
}

export { SCENARIOS }
