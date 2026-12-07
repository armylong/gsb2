// 全局工作台状态：Vue reactive 单例 + 派生换算/偏差 + 动作 + localStorage 持久化。

import { computed, reactive, watch } from 'vue'
import type {
  AppState,
  CalibGroup,
  CalibVersion,
  ClockId,
  PairLink,
  SampleConfig,
  TimelineSnapshot,
} from './lib/types'
import { buildConversion, calibrationIssues, type ConversionBundle } from './lib/calibration'
import { autoMatchPairs, manualPair, measureAll } from './lib/pairing'
import { generateSample, DEFAULT_CONFIG, REF_ANCHOR, SECOND_CALIB_REF } from './lib/sample'
import { uid } from './lib/util'
import { formatTime } from './lib/time'

const STORAGE_KEY = 'dual-clock-timeline-v1'

function initialTheme(): 'light' | 'dark' {
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) return 'dark'
  return 'light'
}

function freshState(): AppState {
  const gen = generateSample(DEFAULT_CONFIG)
  const state: AppState = {
    config: gen.config,
    domain: gen.domain,
    groups: gen.groups,
    versions: [],
    activeVersionId: '',
    events: gen.events,
    pairs: [],
    tolerance: 20,
    selectedEventId: null,
    selectedPairId: null,
    snapshots: [],
    overlaySnapshotIds: [],
    theme: initialTheme(),
    warpSpeed: 60,
    sampleNotes: gen.sampleNotes,
    displacement: null,
    generatedAt: Date.now(),
  }
  const v = makeVersion(state, '初始示例：09:00 / 12:00 两次对时 + 注入现象')
  state.versions.push(v)
  state.activeVersionId = v.id
  const bundle = buildConversion(state.groups, state.events)
  state.pairs = autoMatchPairs(
    state.events.filter((e) => e.clock === 'A'),
    state.events.filter((e) => e.clock === 'B'),
    bundle.byEvent,
    state.tolerance,
  )
  return state
}

function makeVersion(state: AppState, label: string): CalibVersion {
  const groups: CalibGroup[] = state.groups.map((g) => ({ ...g }))
  const issues = calibrationIssues(groups)
  return {
    id: uid('ver'),
    seq: state.versions.length + 1,
    label,
    createdAt: Date.now(),
    groups,
    consistent: issues.length === 0,
    issues,
  }
}

function loadState(): AppState | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as AppState
    if (!parsed || !Array.isArray(parsed.groups) || !Array.isArray(parsed.events) || !Array.isArray(parsed.versions)) {
      return null
    }
    parsed.theme = parsed.theme === 'dark' ? 'dark' : 'light'
    parsed.tolerance = typeof parsed.tolerance === 'number' ? parsed.tolerance : 20
    parsed.snapshots = Array.isArray(parsed.snapshots) ? parsed.snapshots : []
    parsed.overlaySnapshotIds = Array.isArray(parsed.overlaySnapshotIds) ? parsed.overlaySnapshotIds : []
    parsed.pairs = Array.isArray(parsed.pairs) ? parsed.pairs : []
    parsed.sampleNotes = Array.isArray(parsed.sampleNotes) ? parsed.sampleNotes : []
    parsed.displacement = null
    return parsed
  } catch {
    return null
  }
}

const loaded = loadState()
export const state: AppState = reactive<AppState>(loaded ?? freshState())

// ---------- 派生 ----------

export const bundle = computed<ConversionBundle>(() => buildConversion(state.groups, state.events))

export const eventsById = computed(() => new Map(state.events.map((e) => [e.id, e])))

export const gapMap = computed(() =>
  measureAll(state.pairs, eventsById.value, bundle.value.byEvent, state.tolerance),
)

export const issues = computed(() => calibrationIssues(state.groups))

export const activeVersion = computed<CalibVersion | undefined>(() =>
  state.versions.find((v) => v.id === state.activeVersionId),
)

/** 上一版（当前版本之前的最后一个版本），用于「上一版换算」对照。 */
export const previousVersion = computed<CalibVersion | undefined>(() => {
  if (state.versions.length < 2) return undefined
  const idx = state.versions.findIndex((v) => v.id === state.activeVersionId)
  if (idx > 0) return state.versions[idx - 1]
  return state.versions[state.versions.length - 2]
})

export const stats = computed(() => {
  const a = state.events.filter((e) => e.clock === 'A')
  const b = state.events.filter((e) => e.clock === 'B')
  const flagged = state.pairs.filter((p) => gapMap.value.get(p.id)?.withinTol === false).length
  const reviewed = state.pairs.filter((p) => p.reviewed).length
  const pairedEventIds = new Set<string>()
  for (const p of state.pairs) {
    pairedEventIds.add(p.aId)
    pairedEventIds.add(p.bId)
  }
  const extrap = state.events.filter((e) => bundle.value.byEvent.get(e.id)?.kind === 'extrap').length
  const unpaired = state.events.filter((e) => !pairedEventIds.has(e.id)).length
  return { countA: a.length, countB: b.length, pairs: state.pairs.length, reviewed, flagged, extrap, unpaired }
})

// ---------- 持久化 ----------

let saveTimer: ReturnType<typeof setTimeout> | null = null
watch(
  state,
  () => {
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
      } catch {
        // 存储满或隐私模式下静默失败，不影响使用
      }
    }, 250)
  },
  { deep: true },
)

export function applyTheme(): void {
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = state.theme
  }
}
applyTheme()

// ---------- 动作 ----------

function recordCalibChange(label: string): CalibVersion {
  const v = makeVersion(state, label)
  state.versions.push(v)
  state.activeVersionId = v.id
  return v
}

export const actions = {
  /** 用给定配置重新生成整套样例（校准版本、配对、快照全部重置）。 */
  generateSampleData(config?: Partial<SampleConfig>): void {
    const gen = generateSample(config ?? state.config)
    state.config = gen.config
    state.domain = gen.domain
    state.groups = gen.groups
    state.events = gen.events
    state.sampleNotes = gen.sampleNotes
    state.versions = []
    state.pairs = []
    state.snapshots = []
    state.overlaySnapshotIds = []
    state.selectedEventId = null
    state.selectedPairId = null
    state.displacement = null
    state.generatedAt = Date.now()
    const v = makeVersion(state, '初始示例：09:00 / 12:00 两次对时')
    state.versions.push(v)
    state.activeVersionId = v.id
    const b = buildConversion(state.groups, state.events)
    state.pairs = autoMatchPairs(
      state.events.filter((e) => e.clock === 'A'),
      state.events.filter((e) => e.clock === 'B'),
      b.byEvent,
      state.tolerance,
    )
  },

  resetAll(): void {
    const fresh = freshState()
    Object.assign(state, fresh)
    applyTheme()
  },

  setTheme(theme: 'light' | 'dark'): void {
    state.theme = theme
    applyTheme()
  },

  setWarpSpeed(s: number): void {
    state.warpSpeed = s
  },

  setTolerance(sec: number): void {
    state.tolerance = Math.max(0, Math.min(600, Math.round(sec * 10) / 10))
  },

  // ---- 校准录入 / 修改 ----

  commitGroupRef(groupId: string, value: number): void {
    const g = state.groups.find((x) => x.id === groupId)
    if (!g || g.refTime === value) return
    g.refTime = value
    recordCalibChange(`修改对时组参考时刻为 ${formatTime(value)}`)
  },

  commitGroupReading(groupId: string, clock: ClockId, value: number | null): void {
    const g = state.groups.find((x) => x.id === groupId)
    if (!g) return
    const field = clock === 'A' ? 'aReading' : 'bReading'
    if (g[field] === value) return
    g[field] = value
    recordCalibChange(
      value === null
        ? `清空对时组（${formatTime(g.refTime)}）钟 ${clock} 读数`
        : `修改对时组（${formatTime(g.refTime)}）钟 ${clock} 读数为 ${formatTime(value)}`,
    )
  },

  addGroup(): void {
    const refs = state.groups.map((g) => g.refTime)
    const ref = refs.length ? Math.max(...refs) + 1800 : REF_ANCHOR
    // 用当前模型的首尾走速外推一个「合理读数」预填，方便直接编辑
    const models = buildConversion(state.groups, []).models
    const prefill = (clock: ClockId): number | null => {
      const m = models[clock]
      if (m.rate === null || m.byRef.length === 0) return null
      const first = m.byRef[0]
      return Math.round(first.reading + (ref - first.ref) / m.rate)
    }
    const g: CalibGroup = {
      id: uid('cg'),
      refTime: ref,
      aReading: prefill('A'),
      bReading: prefill('B'),
      note: '新增对时组',
    }
    state.groups.push(g)
    recordCalibChange(`新增对时组（参考 ${formatTime(ref)}）`)
    state.selectedEventId = null
  },

  removeGroup(groupId: string): void {
    const g = state.groups.find((x) => x.id === groupId)
    state.groups = state.groups.filter((x) => x.id !== groupId)
    recordCalibChange(`删除对时组（${g ? formatTime(g.refTime) : ''}）`)
  },

  /** 一键演练需求 4：把 12:00 那次钟 A 对时读数 +30s，制造明显重绘与超容差。 */
  demoShiftCalibration(): void {
    const g = state.groups.find((x) => Math.abs(x.refTime - SECOND_CALIB_REF) < 1) ?? state.groups.at(-1)
    if (!g || g.aReading === null) return
    g.aReading = Math.round((g.aReading + 30) * 10) / 10
    recordCalibChange('演练调整：钟 A 12:00 对时读数 +30s（观察事件重绘与超容差提示）')
  },

  /** 一键演练需求 5：新增一组参考更晚、钟 A 读数却更早的倒挂校准。 */
  demoInversion(): void {
    const g1 = state.groups.find((x) => Math.abs(x.refTime - REF_ANCHOR) < 1) ?? state.groups[0]
    if (!g1) return
    const ref = REF_ANCHOR + 30 * 60 // 10:30
    const invertedReading = (g1.aReading ?? REF_ANCHOR) - 14 * 60 // 比 09:00 的读数还早 14 分钟
    const models = buildConversion(state.groups, []).models
    const bRate = models.B.rate ?? 1
    const bReading = g1.bReading !== null ? Math.round(g1.bReading + bRate * (ref - g1.refTime)) : null
    const g: CalibGroup = {
      id: uid('cg'),
      refTime: ref,
      aReading: Math.round(invertedReading),
      bReading: bReading,
      note: '倒挂演练数据',
    }
    state.groups.push(g)
    recordCalibChange('演练录入：10:30 对时组的钟 A 读数早于 09:00 对时读数（时序倒挂）')
  },

  /** 用某个历史版本的校准组恢复当前校准（产生新版本，老配对仍保留）。 */
  restoreVersion(versionId: string): void {
    const v = state.versions.find((x) => x.id === versionId)
    if (!v) return
    state.groups = v.groups.map((g) => ({ ...g }))
    recordCalibChange(`恢复历史版本 v${v.seq} 的校准数据`)
  },

  // ---- 选择与配对 ----

  selectEvent(id: string | null): void {
    state.selectedEventId = id
    if (id) {
      const p = state.pairs.find((x) => x.aId === id || x.bId === id)
      state.selectedPairId = p?.id ?? null
    } else {
      state.selectedPairId = null
    }
  },

  selectPair(id: string | null): void {
    state.selectedPairId = id
    if (id) {
      const p = state.pairs.find((x) => x.id === id)
      if (p) state.selectedEventId = p.aId
    }
  },

  runAutoMatch(): void {
    const b = buildConversion(state.groups, state.events)
    const manual = state.pairs.filter((p) => p.source === 'manual')
    state.pairs = autoMatchPairs(
      state.events.filter((e) => e.clock === 'A'),
      state.events.filter((e) => e.clock === 'B'),
      b.byEvent,
      state.tolerance,
      { keepManual: manual },
    )
  },

  confirmPair(id: string): void {
    const p = state.pairs.find((x) => x.id === id)
    if (p) p.reviewed = true
  },

  unconfirmPair(id: string): void {
    const p = state.pairs.find((x) => x.id === id)
    if (p) p.reviewed = false
  },

  confirmAll(): void {
    for (const p of state.pairs) p.reviewed = true
  },

  removePair(id: string): void {
    state.pairs = state.pairs.filter((p) => p.id !== id)
    if (state.selectedPairId === id) state.selectedPairId = null
  },

  /** 人工把 selectedEvent 与 candidate 配成一对，处理被挤掉的旧配对。 */
  chooseCandidate(selectedEventId: string, candidateEventId: string): void {
    const sel = state.events.find((e) => e.id === selectedEventId)
    const cand = state.events.find((e) => e.id === candidateEventId)
    if (!sel || !cand || sel.clock === cand.clock) return
    const aId = sel.clock === 'A' ? sel.id : cand.id
    const bId = sel.clock === 'B' ? sel.id : cand.id
    const { next, pair, displaced } = manualPair(aId, bId, state.pairs)
    state.pairs = next
    state.selectedPairId = pair.id
    state.selectedEventId = aId
    if (displaced.length > 0) {
      const freedIds = displaced.flatMap((p) => [p.aId, p.bId]).filter((id) => id !== aId && id !== bId)
      const freedEvents = freedIds
        .map((id) => state.events.find((e) => e.id === id))
        .filter((e): e is NonNullable<typeof e> => !!e)
      state.displacement = {
        id: uid('disp'),
        message:
          displaced.length === 1
            ? `人工改配后，原配对 ${pairLabel(displaced[0])} 被解除；被挤掉的信号 ${freedEvents
                .map((e) => `钟${e.clock} ${formatTime(e.reading, 1)}`)
                .join('、')} 现为未配对，可在候选中为它重新选择。`
            : `人工配对占用了已被配对的信号，解除了 ${displaced.length} 条旧配对。`,
        freedEventIds: [...new Set(freedIds)],
        removedPairIds: displaced.map((p) => p.id),
        at: Date.now(),
      }
    } else {
      state.displacement = null
    }
  },

  dismissDisplacement(): void {
    state.displacement = null
  },

  /** 定位被挤掉的事件：选中它并滚动由组件完成。 */
  focusEvent(id: string): void {
    state.selectedEventId = id
    const p = state.pairs.find((x) => x.aId === id || x.bId === id)
    state.selectedPairId = p?.id ?? null
  },

  // ---- 固定时间线快照 ----

  pinSnapshot(label?: string): TimelineSnapshot {
    const b = bundle.value
    const snap: TimelineSnapshot = {
      id: uid('snap'),
      label: label?.trim() || `固定线 ${new Date().toLocaleString('zh-CN', { hour12: false })}`,
      createdAt: Date.now(),
      tolerance: state.tolerance,
      versionSeq: activeVersion.value?.seq ?? state.versions.length,
      groups: state.groups.map((g) => ({ ...g })),
      positions: Object.fromEntries(state.events.map((e) => [e.id, b.byEvent.get(e.id)?.ref ?? null])),
      kinds: Object.fromEntries(state.events.map((e) => [e.id, b.byEvent.get(e.id)?.kind ?? 'none'])),
      pairs: state.pairs.map((p) => ({ ...p })),
      domain: [...state.domain] as [number, number],
    }
    state.snapshots.unshift(snap)
    if (!state.overlaySnapshotIds.includes(snap.id)) state.overlaySnapshotIds.push(snap.id)
    return snap
  },

  removeSnapshot(id: string): void {
    state.snapshots = state.snapshots.filter((s) => s.id !== id)
    state.overlaySnapshotIds = state.overlaySnapshotIds.filter((x) => x !== id)
  },

  toggleOverlay(id: string): void {
    if (state.overlaySnapshotIds.includes(id)) {
      state.overlaySnapshotIds = state.overlaySnapshotIds.filter((x) => x !== id)
    } else {
      state.overlaySnapshotIds.push(id)
    }
  },

  clearSnapshots(): void {
    state.snapshots = []
    state.overlaySnapshotIds = []
  },
}

function pairLabel(p: PairLink): string {
  const a = state.events.find((e) => e.id === p.aId)
  const b = state.events.find((e) => e.id === p.bId)
  return `钟A ${a ? formatTime(a.reading, 1) : p.aId} ↔ 钟B ${b ? formatTime(b.reading, 1) : p.bId}`
}
