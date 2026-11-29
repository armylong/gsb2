/**
 * 练习页全局状态：样柜选择、真实拆装状态、试走队列、模式、草案、执行历史。
 */
import { computed, reactive, ref } from 'vue'
import { cabinets } from '../data/cabinets'
import {
  applyAction,
  evaluate,
  initialStates,
  loadDrafts,
  nextUid,
  saveDrafts,
  simulate,
} from '../engine/engine'
import type {
  ActionKind,
  Draft,
  HistoryEntry,
  PartState,
  PracticeMode,
  QueueStep,
} from '../engine/types'

const STORAGE_KEY = 'cabinet-workshop-state-v1'

interface PersistedState {
  cabinetId: string
  mode: PracticeMode
  partStates: Record<string, PartState>
  queue: QueueStep[]
  history: HistoryEntry[]
}

function loadPersisted(): Partial<PersistedState> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return raw ? (JSON.parse(raw) as PersistedState) : {}
  } catch {
    return {}
  }
}

const persisted = loadPersisted()
const firstCabinet = cabinets.find((c) => c.id === persisted.cabinetId) ?? cabinets[0]

const cabinetId = ref(firstCabinet.id)
const mode = ref<PracticeMode>(persisted.mode ?? 'disassemble')
const partStates = reactive<Record<string, PartState>>({
  ...initialStates(firstCabinet),
  ...(persisted.partStates ?? {}),
})
const queue = reactive<QueueStep[]>(persisted.queue ?? [])
const history = reactive<HistoryEntry[]>(persisted.history ?? [])
const drafts = ref<Draft[]>(loadDrafts())

/** 当前选中的部件（两个视图联动） */
const selectedPartId = ref<string | null>(null)
/** 当前选定的取出/装回路线 id */
const selectedRouteId = ref<string | null>(null)
/** 最近一次「试试看」的评估反馈（条件没满足时柜子保持原样） */
const lastEvaluation = ref<{
  kind: ActionKind
  partId: string
  ok: boolean
  text: string
  warnings: string[]
} | null>(null)

const cabinet = computed(() => cabinets.find((c) => c.id === cabinetId.value)!)

function persist() {
  const data: PersistedState = {
    cabinetId: cabinetId.value,
    mode: mode.value,
    partStates: { ...partStates },
    queue: [...queue],
    history: [...history],
  }
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data))
}

function selectCabinet(id: string) {
  if (id === cabinetId.value) return
  cabinetId.value = id
  const fresh = initialStates(cabinet.value)
  for (const key of Object.keys(partStates)) delete partStates[key]
  Object.assign(partStates, fresh)
  queue.splice(0)
  history.splice(0)
  selectedPartId.value = null
  selectedRouteId.value = null
  lastEvaluation.value = null
  mode.value = 'disassemble'
  persist()
}

function selectPart(partId: string) {
  selectedPartId.value = partId
  selectedRouteId.value = null
  lastEvaluation.value = null
}

function selectRoute(routeId: string) {
  selectedRouteId.value = routeId
}

/** 队列模拟结果（真实状态为基准，自动重算） */
const simulation = computed(() => simulate(cabinet.value, queue, partStates))

/** 选中部件的实时评估 */
const selectedEvaluation = computed(() => {
  if (!selectedPartId.value) return null
  const partId = selectedPartId.value
  const kind: ActionKind = mode.value === 'disassemble' ? 'remove' : 'install'
  return evaluate(cabinet.value, kind, partId, partStates, selectedRouteId.value ?? undefined)
})

/**
 * 「试试看」：只评估、不动柜子。条件没满足时展示这一步差什么。
 */
function tryEvaluate(kind: ActionKind, partId: string) {
  const ev = evaluate(cabinet.value, kind, partId, partStates, selectedRouteId.value ?? undefined)
  lastEvaluation.value = {
    kind,
    partId,
    ok: ev.feasible,
    text: ev.feasible ? `这一步可以做（${kind === 'install' ? '装回' : kind === 'remove' ? '取出' : kind === 'open' ? '打开' : '合上'}）` : ev.reason,
    warnings: ev.warnings,
  }
  return ev
}

/**
 * 真正执行一步：可行才改动柜子，写历史；不可行只给反馈，柜子保持原样。
 * routeId 缺失或对不上时，自动采用当前第一条可行路线。
 */
function execute(kind: ActionKind, partId: string, routeId?: string) {
  let ev = evaluate(cabinet.value, kind, partId, partStates, routeId)
  let effectiveRouteId = routeId
  if (!ev.feasible && (kind === 'remove' || kind === 'install')) {
    const fallback = ev.routes?.find((r) => r.feasible)
    if (fallback) {
      effectiveRouteId = fallback.routeId
      ev = evaluate(cabinet.value, kind, partId, partStates, effectiveRouteId)
    }
  }
  if (!ev.feasible) {
    lastEvaluation.value = { kind, partId, ok: false, text: ev.reason, warnings: ev.warnings }
    return false
  }
  const next = applyAction(partStates, kind, partId)
  for (const key of Object.keys(partStates)) delete partStates[key]
  Object.assign(partStates, next)

  const part = cabinet.value.parts.find((p) => p.id === partId)!
  let routeLabel: string | undefined
  if (effectiveRouteId) {
    routeLabel = (kind === 'install' ? part.installRoutes : part.removalRoutes).find(
      (r) => r.id === effectiveRouteId,
    )?.label
  }
  history.push({
    seq: history.length + 1,
    kind,
    partId,
    partName: part.name,
    routeId: effectiveRouteId,
    routeLabel,
    at: Date.now(),
  })
  lastEvaluation.value = {
    kind,
    partId,
    ok: true,
    text: `已执行：${part.name} ${kind === 'install' ? '装回' : kind === 'remove' ? '取出' : kind === 'open' ? '打开' : '合上'}`,
    warnings: ev.warnings,
  }
  persist()
  return true
}

/** 把动作排到试走队列末尾 */
function enqueue(kind: ActionKind, partId: string, routeId?: string) {
  queue.push({ uid: nextUid(), kind, partId, routeId })
  persist()
}

function removeStep(index: number) {
  queue.splice(index, 1)
  persist()
}

function moveStep(index: number, delta: number) {
  const target = index + delta
  if (target < 0 || target >= queue.length) return
  const [item] = queue.splice(index, 1)
  queue.splice(target, 0, item)
  persist()
}

function updateNote(index: number, note: string) {
  queue[index].note = note
  persist()
}

/** 重装试走：退回任意一步——把该步之后的实际执行全部反向撤销 */
function rollbackTo(historyIndex: number) {
  // historyIndex 为保留的最后一条历史下标；-1 表示退到进入重装时的位置
  const undone = history.slice(historyIndex + 1)
  for (let i = undone.length - 1; i >= 0; i--) {
    const h = undone[i]
    if (h.kind === 'install') partStates[h.partId] = 'removed'
    else if (h.kind === 'remove') partStates[h.partId] = 'installed'
    else if (h.kind === 'open') partStates[h.partId] = 'installed'
    else if (h.kind === 'close') partStates[h.partId] = 'open'
  }
  history.splice(historyIndex + 1)
  persist()
}

function enterReassemble() {
  mode.value = 'reassemble'
  selectedRouteId.value = null
  persist()
}

function enterDisassemble() {
  mode.value = 'disassemble'
  selectedRouteId.value = null
  persist()
}

function resetCabinet() {
  const fresh = initialStates(cabinet.value)
  for (const key of Object.keys(partStates)) delete partStates[key]
  Object.assign(partStates, fresh)
  queue.splice(0)
  history.splice(0)
  mode.value = 'disassemble'
  selectedPartId.value = null
  selectedRouteId.value = null
  lastEvaluation.value = null
  persist()
}

/** 保存走错的草案：连同当前真实位置、队列、备注、模式一起存 */
function saveDraft(name: string): string {
  const id = nextUid()
  const draft: Draft = {
    id,
    name: name || `草案 ${drafts.value.length + 1}`,
    cabinetId: cabinetId.value,
    savedAt: Date.now(),
    partStates: { ...partStates },
    queue: JSON.parse(JSON.stringify(queue)) as QueueStep[],
    history: JSON.parse(JSON.stringify(history)) as HistoryEntry[],
    mode: mode.value,
  }
  drafts.value = [...drafts.value, draft]
  saveDrafts(drafts.value)
  return id
}

/** 回来改：还原草案，备注挂在动作 uid 上，重排也跟着走 */
function loadDraft(id: string) {
  const draft = drafts.value.find((d) => d.id === id)
  if (!draft) return
  if (draft.cabinetId !== cabinetId.value) selectCabinet(draft.cabinetId)
  for (const key of Object.keys(partStates)) delete partStates[key]
  Object.assign(partStates, draft.partStates)
  queue.splice(0, queue.length, ...draft.queue.map((q) => ({ ...q })))
  history.splice(0, history.length, ...draft.history.map((h) => ({ ...h })))
  mode.value = draft.mode
  selectedPartId.value = null
  selectedRouteId.value = null
  lastEvaluation.value = null
  persist()
}

function deleteDraft(id: string) {
  drafts.value = drafts.value.filter((d) => d.id !== id)
  saveDrafts(drafts.value)
}

export function useWorkshop() {
  return {
    cabinets,
    cabinet,
    cabinetId,
    mode,
    partStates,
    queue,
    history,
    drafts,
    selectedPartId,
    selectedRouteId,
    lastEvaluation,
    simulation,
    selectedEvaluation,
    selectCabinet,
    selectPart,
    selectRoute,
    tryEvaluate,
    execute,
    enqueue,
    removeStep,
    moveStep,
    updateNote,
    rollbackTo,
    enterReassemble,
    enterDisassemble,
    resetCabinet,
    saveDraft,
    loadDraft,
    deleteDraft,
    persist,
  }
}
