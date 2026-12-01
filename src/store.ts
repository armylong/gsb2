import { computed, reactive, watch } from 'vue'
import { CORRECTION_PRESETS, SAMPLE_EVENTS, SITES, STORAGE_KEY } from './data/sample'
import {
  buildPairRows,
  buildSuggestions,
  decisionIssues,
  resolveEvent,
  settingsFingerprint,
} from './lib/reconcile'
import type {
  EventDecision,
  PairState,
  Settings,
  StationEvent,
} from './types'

const DEFAULT_SETTINGS: Settings = {
  zoneA: SITES.A.defaultZone,
  zoneB: SITES.B.defaultZone,
  toleranceMin: 10,
  displayZone: 'UTC',
}

interface PersistedState {
  settings: Settings
  decisions: Record<string, EventDecision>
  pairStates: Record<string, PairState>
  selectedEventId: string
  activeSegmentId: string
}

function loadPersisted(): PersistedState | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const data = JSON.parse(raw) as Partial<PersistedState>
    if (!data || typeof data !== 'object') return null
    return {
      settings: { ...DEFAULT_SETTINGS, ...(data.settings ?? {}) },
      decisions: data.decisions ?? {},
      pairStates: data.pairStates ?? {},
      selectedEventId: data.selectedEventId ?? 'A-N3',
      activeSegmentId: data.activeSegmentId ?? 'nov-fall',
    }
  } catch {
    return null
  }
}

const persisted = loadPersisted()

export const state = reactive({
  settings: persisted?.settings ?? { ...DEFAULT_SETTINGS },
  decisions: persisted?.decisions ?? ({} as Record<string, EventDecision>),
  pairStates: persisted?.pairStates ?? ({} as Record<string, PairState>),
  selectedEventId: persisted?.selectedEventId ?? 'A-N3',
  activeSegmentId: persisted?.activeSegmentId ?? 'nov-fall',
  siteTab: 'A' as 'A' | 'B',
  settingsOpen: false,
  toast: '',
  hoverPairId: null as string | null,
  pairFilter: 'all' as 'all' | 'pending' | 'confirmed' | 'stale',
  logFilterSegment: 'all' as 'all' | 'mar-spring' | 'nov-fall',
})

export function setHoverPair(pairId: string | null): void {
  state.hoverPairId = pairId
}

let toastTimer: ReturnType<typeof setTimeout> | undefined
export function showToast(message: string): void {
  state.toast = message
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    state.toast = ''
  }, 2600)
}

let saveTimer: ReturnType<typeof setTimeout> | undefined
watch(
  () => [state.settings, state.decisions, state.pairStates, state.selectedEventId, state.activeSegmentId],
  () => {
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      try {
        const payload: PersistedState = {
          settings: state.settings,
          decisions: state.decisions,
          pairStates: state.pairStates,
          selectedEventId: state.selectedEventId,
          activeSegmentId: state.activeSegmentId,
        }
        localStorage.setItem(STORAGE_KEY, JSON.stringify(payload))
      } catch {
        /* 隐私模式等场景下静默失败 */
      }
    }, 150)
  },
  { deep: true },
)

/* ---------------- 静态索引 ---------------- */

export const eventsById = new Map<string, StationEvent>(SAMPLE_EVENTS.map((e) => [e.id, e]))

export function eventsOfSite(siteId: 'A' | 'B'): StationEvent[] {
  return SAMPLE_EVENTS.filter((e) => e.siteId === siteId).sort((a, b) => a.lineNo - b.lineNo)
}

/* ---------------- 派生：解析与配对 ---------------- */

export const fingerprint = computed(() => settingsFingerprint(state.settings))

export const resolutions = computed(() => {
  const map = new Map<string, ReturnType<typeof resolveEvent>>()
  for (const e of SAMPLE_EVENTS) {
    const zone = e.siteId === 'A' ? state.settings.zoneA : state.settings.zoneB
    map.set(e.id, resolveEvent(e, zone))
  }
  return map
})

export const suggestions = computed(() =>
  buildSuggestions(SAMPLE_EVENTS, resolutions.value, state.decisions, state.settings.toleranceMin),
)

export const pairRows = computed(() =>
  buildPairRows(suggestions.value, state.pairStates, fingerprint.value, state.settings.toleranceMin),
)

/** 当前显示时区对应的 IANA（'UTC' / 'A' / 'B' 是快捷项） */
export const displayZoneId = computed(() => {
  const d = state.settings.displayZone
  if (d === 'UTC') return 'UTC'
  if (d === 'A') return state.settings.zoneA
  if (d === 'B') return state.settings.zoneB
  return d
})

export const selectedEvent = computed<StationEvent>(() => eventsById.get(state.selectedEventId) ?? SAMPLE_EVENTS[0])
export const selectedResolution = computed(() => resolutions.value.get(selectedEvent.value.id))
export const selectedDecision = computed(() => state.decisions[selectedEvent.value.id])

/* ---------------- 人工决定的有效性 ---------------- */

export interface StaleDecision {
  eventId: string
  reasons: string[]
}

export const staleDecisions = computed<StaleDecision[]>(() => {
  const out: StaleDecision[] = []
  for (const [eventId, decision] of Object.entries(state.decisions)) {
    const resolved = resolutions.value.get(eventId)
    if (!resolved) continue
    const reasons = decisionIssues(decision, resolved)
    if (decision.fingerprint !== fingerprint.value) {
      reasons.unshift('做出选择之后解释时区设置被修改')
    }
    if (reasons.length > 0) out.push({ eventId, reasons })
  }
  return out
})

export const staleConfirmRows = computed(() => pairRows.value.filter((r) => r.stale && r.status === 'confirmed'))

export const unresolvedAmbiguous = computed(() =>
  SAMPLE_EVENTS.filter((e) => resolutions.value.get(e.id)?.status === 'ambiguous' && !state.decisions[e.id]),
)

export const invalidEvents = computed(() =>
  SAMPLE_EVENTS.filter((e) => resolutions.value.get(e.id)?.status === 'invalid'),
)

export const stats = computed(() => {
  const total = SAMPLE_EVENTS.length
  const ambiguous = SAMPLE_EVENTS.filter((e) => resolutions.value.get(e.id)?.status === 'ambiguous').length
  const invalid = invalidEvents.value.length
  const decided = Object.keys(state.decisions).length
  const confirmed = pairRows.value.filter((r) => r.status === 'confirmed' && !r.stale).length
  const staleConfirmed = staleConfirmRows.value.length
  const multiRows = pairRows.value.filter((r) => r.multi && r.suggestion).length
  return { total, ambiguous, invalid, decided, confirmed, staleConfirmed, multiRows }
})

/* ---------------- 操作 ---------------- */

export function selectEvent(eventId: string): void {
  const e = eventsById.get(eventId)
  if (!e) return
  state.selectedEventId = eventId
  state.activeSegmentId = e.segmentId
  // 从时间线/配对表/横幅跨窗口选中时，若日志筛选把该事件挡住，回到全部窗口
  if (state.logFilterSegment !== 'all' && state.logFilterSegment !== e.segmentId) {
    state.logFilterSegment = 'all'
  }
}

export function chooseCandidate(eventId: string, candidateKey: string): void {
  state.decisions[eventId] = {
    eventId,
    type: 'choose',
    chosenCandidateKey: candidateKey,
    decidedAt: new Date().toISOString(),
    fingerprint: fingerprint.value,
  }
  showToast(`已选定 ${eventId} 的候选时刻`)
}

export function correctEvent(eventId: string, utcMs: number, note: string): void {
  state.decisions[eventId] = {
    eventId,
    type: 'correct',
    correctionUtcMs: utcMs,
    correctionNote: note || '人工补正',
    decidedAt: new Date().toISOString(),
    fingerprint: fingerprint.value,
  }
  showToast(`已补正 ${eventId}，补正时刻将参与配对`)
}

export function clearDecision(eventId: string): void {
  delete state.decisions[eventId]
  showToast(`已清除 ${eventId} 的人工选择`)
}

export function confirmPair(pairId: string): void {
  const row = pairRows.value.find((r) => r.pairId === pairId)
  if (!row || !row.suggestion) return
  const s = row.suggestion
  state.pairStates[pairId] = {
    pairId,
    status: 'confirmed',
    decidedAt: new Date().toISOString(),
    fingerprint: fingerprint.value,
    aUtcMs: s.aUtcMs,
    bUtcMs: s.bUtcMs,
    distanceMin: s.distanceMin,
  }
  // 确认配对同时落定两侧重复钟点的候选选择（若该事件是歧义事件）
  autoChooseFromPair(s.aEventId, s.aKey)
  autoChooseFromPair(s.bEventId, s.bKey)
  showToast('已确认该配对')
}

function autoChooseFromPair(eventId: string, candidateKey: string): void {
  const resolved = resolutions.value.get(eventId)
  if (!resolved || resolved.status !== 'ambiguous') return
  const existing = state.decisions[eventId]
  if (existing?.type === 'choose' && existing.chosenCandidateKey === candidateKey) return
  state.decisions[eventId] = {
    eventId,
    type: 'choose',
    chosenCandidateKey: candidateKey,
    decidedAt: new Date().toISOString(),
    fingerprint: fingerprint.value,
  }
}

export function rejectPair(pairId: string): void {
  const row = pairRows.value.find((r) => r.pairId === pairId)
  const s = row?.suggestion
  state.pairStates[pairId] = {
    pairId,
    status: 'rejected',
    decidedAt: new Date().toISOString(),
    fingerprint: fingerprint.value,
    aUtcMs: s?.aUtcMs ?? row?.aUtcMs ?? 0,
    bUtcMs: s?.bUtcMs ?? row?.bUtcMs ?? 0,
    distanceMin: s?.distanceMin ?? row?.distanceMin ?? 0,
  }
  showToast('已标记为不配对')
}

export function resetPair(pairId: string): void {
  delete state.pairStates[pairId]
}

/** 一键确认所有相距 ≤ maxDist 分钟的当前建议（精确/近距配对） */
export function confirmClosePairs(maxDist = 2): number {
  let n = 0
  for (const row of pairRows.value) {
    if (!row.suggestion || row.status === 'confirmed') continue
    if (row.distanceMin <= maxDist) {
      confirmPair(row.pairId)
      n += 1
    }
  }
  if (n > 0) showToast(`已一键确认 ${n} 对相距 ≤ ${maxDist} 分钟的配对`)
  return n
}

export function setZone(site: 'A' | 'B', zone: string): void {
  if (site === 'A') state.settings.zoneA = zone
  else state.settings.zoneB = zone
  showToast(`${SITES[site].shortName} 解释时区已改为 ${zone}，旧确认将重新校验`)
}

export function setTolerance(min: number): void {
  state.settings.toleranceMin = min
}

export function setDisplayZone(zone: string): void {
  state.settings.displayZone = zone
}

export function resetAll(): void {
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    /* ignore */
  }
  state.settings = { ...DEFAULT_SETTINGS }
  state.decisions = {}
  state.pairStates = {}
  state.selectedEventId = 'A-N3'
  state.activeSegmentId = 'nov-fall'
  state.siteTab = 'A'
  state.pairFilter = 'all'
  state.logFilterSegment = 'all'
  showToast('已恢复内置样例的初始状态')
}

export { CORRECTION_PRESETS }
