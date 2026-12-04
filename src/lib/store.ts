import { reactive, computed } from 'vue'
import {
  TABLES,
  SAMPLES,
  assertSamplesValid,
  comboExposure,
  evContribution,
  suggestCombos,
  buildSwitchMapping,
  type Combo,
  type DialType,
  type TableId,
  type TableSwitchMapping,
  type Suggestion,
} from './exposure'

assertSamplesValid()

export const DIAL_TYPES: DialType[] = ['shutter', 'aperture', 'iso']

export interface PanelState {
  id: 'A' | 'B'
  tableId: TableId
  combo: Combo
  /** 每个拨盘是否锁定 */
  locks: Record<DialType, boolean>
  /** 开始调整前的曝光（建议引擎的目标）；未发生调整时等于当前曝光 */
  targetExposure: number
  /** 作为另一边参照时锁定 */
  referenceLocked: boolean
  /** 撤销栈：保存历史组合，用于“回到原先的组合” */
  history: Combo[]
  /** 待确认的换表映射 */
  pendingSwitch: TableSwitchMapping | null
  /** 最近一次拨盘变动的提示（档差） */
  lastMove: { type: DialType; delta: number; label: string } | null
}

function cloneCombo(c: Combo): Combo {
  return { ...c }
}

export function createPanel(id: 'A' | 'B', sampleIndex = 0): PanelState {
  const combo = cloneCombo(SAMPLES[sampleIndex].combo)
  return {
    id,
    tableId: 'fullThirds',
    combo,
    locks: { shutter: false, aperture: false, iso: false },
    targetExposure: comboExposure(combo),
    referenceLocked: false,
    history: [],
    pendingSwitch: null,
    lastMove: null,
  }
}

const baseline = comboExposure(SAMPLES[0].combo)

export function useExposureStore() {
  const panels = reactive<Record<'A' | 'B', PanelState>>({
    A: createPanel('A', 0),
    B: createPanel('B', 1),
  })

  const tableOf = (p: PanelState) => TABLES[p.tableId]

  function pushHistory(p: PanelState) {
    p.history.push(cloneCombo(p.combo))
    if (p.history.length > 30) p.history.shift()
  }

  /** 转动某个拨盘到新档位；记录档差、历史，并在首次偏离时固定目标曝光。 */
  function rotateDial(p: PanelState, type: DialType, newId: string) {
    if (p.referenceLocked) return
    if (p.combo[type] === newId) return
    const table = tableOf(p)
    const entry = table.dials[type].find((d) => d.id === newId)
    if (!entry) return
    // 首次调整（无历史且曝光未偏离）时，把目标曝光锚定在调整前
    const before = comboExposure(p.combo)
    if (p.history.length === 0 && Math.abs(before - p.targetExposure) < 1e-9) {
      p.targetExposure = before
    }
    pushHistory(p)
    const oldEv = contributionOf(p, type)
    p.combo[type] = newId
    const newEv = contributionOf(p, type)
    p.lastMove = {
      type,
      delta: Math.round((newEv - oldEv) * 3) / 3,
      label: entry.label,
    }
  }

  function contributionOf(p: PanelState, type: DialType): number {
    return evContribution(type, p.combo[type])
  }

  function stepDial(p: PanelState, type: DialType, dir: 1 | -1) {
    if (p.referenceLocked) return
    const dial = tableOf(p).dials[type]
    const idx = dial.findIndex((d) => d.id === p.combo[type])
    const next = dial[Math.min(dial.length - 1, Math.max(0, idx + dir))]
    if (next) rotateDial(p, type, next.id)
  }

  function toggleLock(p: PanelState, type: DialType) {
    if (p.referenceLocked) return
    p.locks[type] = !p.locks[type]
    // 改变锁定后，以当前组合重新锚定目标
    p.targetExposure = comboExposure(p.combo)
  }

  function toggleReferenceLock(p: PanelState) {
    p.referenceLocked = !p.referenceLocked
    if (p.referenceLocked) {
      p.targetExposure = comboExposure(p.combo)
    }
  }

  function undo(p: PanelState) {
    if (p.referenceLocked) return
    const prev = p.history.pop()
    if (!prev) return
    p.combo = cloneCombo(prev)
    p.lastMove = null
    if (p.history.length === 0) p.targetExposure = comboExposure(p.combo)
  }

  function loadSample(p: PanelState, sampleIndex: number) {
    if (p.referenceLocked) return
    pushHistory(p)
    const combo = cloneCombo(SAMPLES[sampleIndex].combo)
    // 样例物理档位在两张表都存在，直接赋值
    p.combo = combo
    p.targetExposure = comboExposure(combo)
    p.locks = { shutter: false, aperture: false, iso: false }
    p.lastMove = null
  }

  function requestTableSwitch(p: PanelState, toId: TableId) {
    if (p.referenceLocked || toId === p.tableId) return
    p.pendingSwitch = buildSwitchMapping(tableOf(p), TABLES[toId], p.combo)
  }

  /** 确认换表：对每个缺失项采用选定的就近候选（默认第一个候选）。 */
  function confirmTableSwitch(p: PanelState, choices?: Partial<Record<DialType, string>>) {
    const mapping = p.pendingSwitch
    if (!mapping) return
    pushHistory(p)
    for (const t of DIAL_TYPES) {
      const m = mapping.mappings[t]
      if (m.exact) continue
      const chosen = choices?.[t] ?? m.candidates[0].id
      p.combo[t] = chosen
    }
    p.tableId = mapping.to
    p.targetExposure = comboExposure(p.combo)
    p.pendingSwitch = null
    p.lastMove = null
  }

  function cancelTableSwitch(p: PanelState) {
    p.pendingSwitch = null
  }

  function applySuggestion(p: PanelState, s: Suggestion) {
    if (p.referenceLocked) return
    pushHistory(p)
    p.combo = cloneCombo(s.combo)
    p.lastMove = null
  }

  const suggestions = computed(() => {
    const out: Record<'A' | 'B', Suggestion[]> = { A: [], B: [] }
    for (const key of ['A', 'B'] as const) {
      const p = panels[key]
      const anyLocked = DIAL_TYPES.some((t) => p.locks[t])
      if (!anyLocked) {
        out[key] = []
        continue
      }
      out[key] = suggestCombos({
        table: tableOf(p),
        current: p.combo,
        targetExposure: p.targetExposure,
        locked: p.locks,
        limit: 4,
      })
    }
    return out
  })

  // “还差多少”取最接近目标的真实有档组合的残差：
  // 只有当真实档位（含缺中间档、顶到端点）确实够不到目标时才非空，避免与精确解矛盾。
  const boundary = computed(() => {
    const out: Record<'A' | 'B', { residual: number; boundaries: DialType[] } | null> = {
      A: null,
      B: null,
    }
    for (const key of ['A', 'B'] as const) {
      const p = panels[key]
      if (!DIAL_TYPES.some((t) => p.locks[t])) continue
      const best = suggestions.value[key][0]
      if (best && Math.abs(best.residual) > 1e-9) {
        out[key] = { residual: best.residual, boundaries: best.atBoundary }
      }
    }
    return out
  })

  /** 两面板并排对比：以参照侧为基准，解释另一侧每一项补了多少。 */
  function compareSide(activeKey: 'A' | 'B') {
    const refKey = activeKey === 'A' ? 'B' : 'A'
    const ref = panels[refKey]
    const active = panels[activeKey]
    if (!ref.referenceLocked) return null
    const parts = DIAL_TYPES.map((t) => ({
      type: t,
      delta: Math.round(
        (evContribution(t, active.combo[t]) - evContribution(t, ref.combo[t])) * 3,
      ) / 3,
      activeLabel: active.combo[t],
      refLabel: ref.combo[t],
    }))
    const total = Math.round(parts.reduce((s, x) => s + x.delta, 0) * 3) / 3
    return { refKey, parts, total }
  }

  return {
    panels,
    baseline,
    tableOf,
    rotateDial,
    stepDial,
    toggleLock,
    toggleReferenceLock,
    undo,
    loadSample,
    requestTableSwitch,
    confirmTableSwitch,
    cancelTableSwitch,
    applySuggestion,
    suggestions,
    boundary,
    compareSide,
  }
}

export type ExposureStore = ReturnType<typeof useExposureStore>
