import { computed, ref, watch } from 'vue'
import { CLOSURES, GRAPH, PRESETS, cloneConditions, emptyConditions } from './lib/graph'
import { compareRoutes, planRoute } from './lib/router'
import type {
  Conditions,
  EdgeDef,
  FrozenPrefix,
  LegResult,
  RouteResult,
  RouteStep,
  TrialState,
} from './lib/types'

const STORAGE_KEY = 'walkthrough-route-check:v1'
const NODE_IDS = new Set(GRAPH.nodes.map((n) => n.id))

interface Persisted {
  version: 1
  start: string
  stops: string[]
  conditionA: Conditions
  conditionB: Conditions
  compareMode: boolean
  selectedPreset?: string
}

function sanitizeStops(raw: unknown, start: string): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const id of raw) {
    if (typeof id !== 'string' || !NODE_IDS.has(id) || id === start) continue
    if (out.includes(id)) continue
    out.push(id)
  }
  return out
}

function sanitizeConditions(raw: unknown): Conditions {
  const base = emptyConditions()
  if (!raw || typeof raw !== 'object') return base
  const value = raw as Partial<Conditions>
  if (typeof value.avoidSteps === 'boolean') base.avoidSteps = value.avoidSteps
  if (value.closures && typeof value.closures === 'object') {
    for (const c of CLOSURES) {
      const flag = (value.closures as Record<string, unknown>)[c.id]
      if (typeof flag === 'boolean') base.closures[c.id] = flag
    }
  }
  return base
}

function storage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null
    return localStorage
  } catch {
    return null
  }
}

function loadPersisted(): Persisted | null {
  const store = storage()
  if (!store) return null
  try {
    const raw = store.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<Persisted>
    if (parsed.version !== 1) return null
    const start =
      typeof parsed.start === 'string' && NODE_IDS.has(parsed.start) ? parsed.start : 'gate'
    return {
      version: 1,
      start,
      stops: sanitizeStops(parsed.stops, start),
      conditionA: sanitizeConditions(parsed.conditionA),
      conditionB: sanitizeConditions(parsed.conditionB),
      compareMode: Boolean(parsed.compareMode),
      selectedPreset:
        typeof parsed.selectedPreset === 'string' ? parsed.selectedPreset : undefined,
    }
  } catch {
    return null
  }
}

const saved = loadPersisted()

export const graph = GRAPH
export const closures = CLOSURES
export const presets = PRESETS

export const startId = ref(saved?.start ?? 'gate')
export const stops = ref<string[]>(saved?.stops ?? [])
export const conditionA = ref<Conditions>(saved?.conditionA ?? emptyConditions())
export const conditionB = ref<Conditions>(saved?.conditionB ?? emptyConditions())
export const compareMode = ref(saved?.compareMode ?? false)
export const selectedPreset = ref<string>(saved?.selectedPreset ?? 'custom')
export const activeConditionTab = ref<'A' | 'B'>('A')
/** B 组是否被用户改过; 未改过时开启对比会自动沿用 A 组条件 */
const bCustomized = ref(false)
export const frozenPrefix = ref<FrozenPrefix | null>(null)
export const trial = ref<TrialState | null>(null)
export const notice = ref<string>('')
export const restoredFromStorage = ref<boolean>(
  Boolean(saved && (saved.stops.length > 0 || saved.compareMode)),
)

export const nodeName = computed(() => new Map(graph.nodes.map((n) => [n.id, n.name])))

export const conditionsForTab = (tab: 'A' | 'B') => (tab === 'A' ? conditionA.value : conditionB.value)

export const activeConditions = computed<Conditions>(() => conditionsForTab(activeConditionTab.value))

/** 地图/标签在试算时按试算条件显示, 否则按当前条件 */
export const effectiveConditions = computed<Conditions>(() =>
  trial.value ? trial.value.conditions : activeConditions.value,
)

function effectiveStart(): string {
  return frozenPrefix.value ? frozenPrefix.value.startId : startId.value
}

function effectiveStops(): string[] {
  return frozenPrefix.value ? frozenPrefix.value.remainingStops : stops.value
}

function effectiveOffset(): number {
  return frozenPrefix.value ? frozenPrefix.value.indexOffset : 0
}

export const effectiveStartId = computed(effectiveStart)
export const effectiveStopIds = computed(effectiveStops)

function makePlan(conditions: Conditions): RouteResult {
  return planRoute({
    graph,
    closures,
    conditions,
    start: effectiveStart(),
    stops: effectiveStops(),
    indexOffset: effectiveOffset(),
  })
}

export const planA = computed(() => makePlan(conditionA.value))
export const planB = computed(() => makePlan(conditionB.value))
export const activePlan = computed(() => (activeConditionTab.value === 'A' ? planA.value : planB.value))

/** 试算生效时, 地图与路线面板展示试算结果; 否则展示正式结果 */
export const displayPlan = computed<RouteResult>(() => (trial.value ? trial.value.plan : activePlan.value))

export const frozenLegs = computed<LegResult[]>(() => frozenPrefix.value?.legs ?? [])

export const displayLegs = computed<LegResult[]>(() => {
  const tail = trial.value ? trial.value.plan.legs : activePlan.value.legs
  return [...frozenLegs.value, ...tail]
})

export const trialActive = computed(() => trial.value !== null)

/** 全程实际经过的边 (含冻结段), 供地图高亮 */
export const displaySteps = computed<RouteStep[]>(() => displayLegs.value.flatMap((l) => l.stepsList))

export const compare = computed(() => {
  if (!compareMode.value) return null
  const legsA = [...frozenLegs.value, ...planA.value.legs]
  const legsB = [...frozenLegs.value, ...planB.value.legs]
  return compareRoutes(graph, legsA, legsB, planA.value.found, planB.value.found)
})

export function stepKeySet(legs: LegResult[]): Set<string> {
  const set = new Set<string>()
  for (const leg of legs) {
    for (const s of leg.stepsList) set.add(`${s.edgeId}|${s.forward ? 'f' : 'b'}`)
  }
  return set
}

export function describeConditions(conditions: Conditions): string {
  const parts: string[] = []
  if (conditions.avoidSteps) parts.push('避开台阶')
  for (const c of CLOSURES) {
    if (conditions.closures[c.id]) parts.push(c.label)
  }
  return parts.length ? parts.join(' · ') : '无额外限制'
}

function resetProgress() {
  frozenPrefix.value = null
  trial.value = null
}

export function setStart(id: string) {
  startId.value = id
  stops.value = stops.value.filter((s) => s !== id)
  resetProgress()
  selectedPreset.value = 'custom'
  notice.value = ''
}

export function toggleStop(id: string) {
  if (id === startId.value) {
    notice.value = '起点不能同时作为必到站, 请另选一个站。'
    return
  }
  const idx = stops.value.indexOf(id)
  stops.value = idx >= 0 ? stops.value.filter((s) => s !== id) : [...stops.value, id]
  resetProgress()
  selectedPreset.value = 'custom'
  notice.value = ''
}

export function moveStop(id: string, dir: -1 | 1) {
  const idx = stops.value.indexOf(id)
  if (idx < 0) return
  const next = idx + dir
  if (next < 0 || next >= stops.value.length) return
  const copy = [...stops.value]
  copy[idx] = copy[next]
  copy[next] = id
  stops.value = copy
  resetProgress()
  selectedPreset.value = 'custom'
}

export function clearStops() {
  stops.value = []
  resetProgress()
  selectedPreset.value = 'custom'
}

export function setCompareMode(value: boolean) {
  compareMode.value = value
  if (value) {
    // 第一次开启对比时, B 沿用 A 的条件, 便于只改一处; 改过之后不再覆盖
    if (!bCustomized.value) conditionB.value = cloneConditions(conditionA.value)
    activeConditionTab.value = 'A'
  }
  trial.value = null
}

export function setActiveTab(tab: 'A' | 'B') {
  activeConditionTab.value = tab
  trial.value = null
}

export function setAvoidSteps(tab: 'A' | 'B', value: boolean) {
  const target = tab === 'A' ? conditionA : conditionB
  target.value = { ...target.value, avoidSteps: value }
  if (tab === 'B') bCustomized.value = true
  trial.value = null
}

export function toggleClosure(tab: 'A' | 'B', id: string) {
  const target = tab === 'A' ? conditionA : conditionB
  target.value = {
    ...target.value,
    closures: { ...target.value.closures, [id]: !target.value.closures[id] },
  }
  if (tab === 'B') bCustomized.value = true
  // 不清除 frozenPrefix: 已走过的段保留原决策, 只从实际位置重算剩余段
  trial.value = null
}

/**
 * 冻结到指定腿的终点. legIndex 是"当前剩余行程"中的腿下标.
 * 已冻结的段会保留, 并累计为一行"已走过".
 */
export function freezeAfterLeg(legIndex: number) {
  const plan = activePlan.value
  const wall = Math.max(0, Math.min(legIndex, plan.legs.length))
  const tail = plan.legs.slice(0, wall)
  const successful = tail.filter((l) => l.found)
  const conditions = activeConditions.value
  const existing = frozenPrefix.value
  const priorLegs = existing?.legs ?? []
  const priorCompleted = existing?.completedStops ?? 0
  const position = successful.length
    ? successful[successful.length - 1].to
    : (existing?.startId ?? startId.value)
  const completed = priorCompleted + successful.length
  frozenPrefix.value = {
    legs: [
      ...priorLegs,
      ...successful.map((l) => ({
        ...l,
        frozen: true,
        frozenNote: describeConditions(conditions),
        conditionsAtFreeze: conditions,
      })),
    ],
    startId: position,
    remainingStops: stops.value.slice(completed),
    completedStops: completed,
    indexOffset: completed,
    note: describeConditions(conditions),
    at: Date.now(),
    originalStart: startId.value,
    originalStops: [...stops.value],
  }
  trial.value = null
  notice.value = ''
}

/** 卡住时: 把卡点之前的成功段冻结, 从实际位置继续走查 */
export function freezeAtBlocked() {
  const plan = activePlan.value
  if (plan.found) return
  const okCount = plan.legs.filter((l) => l.found).length
  freezeAfterLeg(okCount)
  notice.value = `已按实际走到位置定格, 后续从「${nodeName.value.get(effectiveStart()) ?? effectiveStart()}」按新条件重算。`
}

export function resumeFromFrozen() {
  frozenPrefix.value = null
  trial.value = null
  notice.value = ''
}

function conditionsWithRelax(relaxId: string): Conditions {
  const base = activeConditions.value
  const next: Conditions = {
    avoidSteps: relaxId === 'avoidSteps' ? false : base.avoidSteps,
    closures: { ...base.closures },
  }
  for (const c of CLOSURES) {
    if (c.id === relaxId) next.closures[c.id] = false
  }
  return next
}

function relaxLabel(relaxId: string): string {
  return relaxId === 'avoidSteps'
    ? '避开台阶'
    : (CLOSURES.find((c) => c.id === relaxId)?.label ?? relaxId)
}

/**
 * 试算: 只松开一项限制, 其余条件不变.
 * 结果只存进 trial 状态, 不会改写 conditionA/B, 也不会持久化.
 */
export function runTrial(relaxId: string) {
  const plan = activePlan.value
  const stop = plan.firstUnreachableStop
  if (!stop) {
    trial.value = null
    return
  }
  const trialPlan = makePlan(conditionsWithRelax(relaxId))
  // 只展示到目标站为止; 后续站不替用户承诺
  const targetLegCount = plan.legs.length
  const legs = trialPlan.legs.slice(0, targetLegCount)
  const trimmed: RouteResult = {
    ...trialPlan,
    legs,
    found: legs.length === targetLegCount && legs.every((l) => l.found),
    totalDistanceM: legs.reduce((sum, l) => sum + l.distanceM, 0),
    totalStepsM: legs.reduce((sum, l) => sum + l.stepsM, 0),
    firstUnreachableStop: legs.every((l) => l.found) ? undefined : trialPlan.firstUnreachableStop,
  }
  trial.value = {
    relaxId,
    label: relaxLabel(relaxId),
    targetName: stop.name,
    plan: trimmed,
    conditions: conditionsWithRelax(relaxId),
    baseline: plan,
  }
}

export function clearTrial() {
  trial.value = null
}

export function dismissNotice() {
  notice.value = ''
}

export function applyPreset(id: string) {
  const preset = PRESETS.find((p) => p.id === id)
  if (!preset) return
  startId.value = preset.start
  stops.value = [...preset.stops]
  conditionA.value = cloneConditions(preset.conditionsA)
  conditionB.value = preset.conditionsB ? cloneConditions(preset.conditionsB) : emptyConditions()
  compareMode.value = Boolean(preset.compare)
  bCustomized.value = Boolean(preset.conditionsB)
  selectedPreset.value = preset.id
  activeConditionTab.value = 'A'
  resetProgress()
  notice.value = ''
  restoredFromStorage.value = false
}

export function resetAll() {
  startId.value = 'gate'
  stops.value = []
  conditionA.value = emptyConditions()
  conditionB.value = emptyConditions()
  compareMode.value = false
  bCustomized.value = false
  selectedPreset.value = 'custom'
  activeConditionTab.value = 'A'
  resetProgress()
  notice.value = ''
  restoredFromStorage.value = false
}

function persist() {
  const store = storage()
  if (!store) return
  const payload: Persisted = {
    version: 1,
    start: startId.value,
    stops: stops.value,
    conditionA: conditionA.value,
    conditionB: conditionB.value,
    compareMode: compareMode.value,
    selectedPreset: selectedPreset.value,
  }
  try {
    store.setItem(STORAGE_KEY, JSON.stringify(payload))
    // 提示只在刚恢复时出现, 首次编辑后收起
    restoredFromStorage.value = false
  } catch {
    /* 隐私模式下写入失败不阻断使用 */
  }
}

watch([startId, stops, conditionA, conditionB, compareMode, selectedPreset], persist, {
  deep: true,
})

export function edgeById(id: string): EdgeDef | undefined {
  return graph.edges.find((e) => e.id === id)
}

export function stepNodeNames(step: RouteStep): string {
  return `${nodeName.value.get(step.from) ?? step.from} → ${nodeName.value.get(step.to) ?? step.to}`
}
