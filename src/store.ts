import { computed, reactive, ref } from 'vue'
import { DEFAULT_DEVICE, type DeviceModel } from './core/device'
import { DEMO_PRESETS, loadPreset, type DemoPreset, type DemoPresetId } from './core/demo'
import { CONDITION_LIMIT, type FitResult, fitAffine, type Sample } from './core/fit'
import { applyMatrix, distance, type Point } from './core/geometry'
import { findLayout, type LayoutDefinition } from './core/layout'
import {
  type SavedCalibration,
  serializeCalibration,
  validateCalibration,
} from './core/persistence'
import type { ProbeRecord, TestRecord } from './core/records'
import { cloneDevice, measureTarget, recaptureSample, simulateReading } from './core/session'

export interface Row {
  id: string
  label: string
  kind: 'calibration' | 'test' | 'probe'
  target: Point
  raw: Point | null
  corrected: Point | null
  captured: boolean
  excluded: boolean
  bit: boolean
  /** Raw reading vs target, before calibration. */
  beforeError: number | null
  /** Corrected position vs target, after calibration. */
  residual: number | null
  redoCount: number
  historyLength: number
}

export interface Summary {
  count: number
  rms: number
  max: number
}

function summarize(values: number[]): Summary {
  if (values.length === 0) return { count: 0, rms: 0, max: 0 }
  const max = values.reduce((m, v) => (v > m ? v : m), 0)
  const rms = Math.sqrt(values.reduce((s, v) => s + v * v, 0) / values.length)
  return { count: values.length, rms, max }
}

const STORAGE_KEY = 'touch-cal-demo/v1'
let probeCounter = 0

export function createDemoStore() {
  const presetId = ref<DemoPresetId>('skew')
  const preset = computed<DemoPreset>(
    () => DEMO_PRESETS.find((p) => p.id === presetId.value) ?? DEMO_PRESETS[0],
  )

  const device = reactive<DeviceModel>({ ...DEFAULT_DEVICE })
  const layoutId = ref('grid9')
  const samples = ref<Sample[]>([])
  const tests = ref<TestRecord[]>([])
  const probes = ref<ProbeRecord[]>([])
  const notes = ref('')
  const noiseSigma = ref(1.2)

  const selectedId = ref<string | null>(null)
  const theme = ref<'light' | 'dark'>('light')


  /** Display widths of the two panes (percent). Display only, never geometry. */
  const paneAWidth = ref(50)
  const paneBWidth = ref(50)

  const savedAt = ref<string | null>(null)
  const dirty = ref(false)

  const layout = computed<LayoutDefinition>(() => findLayout(layoutId.value))
  const fit = computed<FitResult | null>(() => fitAffine(samples.value))
  const diagnostics = computed(() => fit.value?.diagnostics ?? null)
  const problems = computed(() => diagnostics.value?.problems ?? [])
  const reliable = computed(() => {
    const f = fit.value
    return Boolean(f && f.ok && !f.diagnostics.illConditioned && f.diagnostics.usedCount >= 3)
  })

  function buildRows(): Row[] {
    const f = fit.value
    const useFit = reliable.value
    const rows: Row[] = []
    for (const s of samples.value) {
      const captured = s.captured !== false
      const corrected = useFit && f && captured ? applyMatrix(f.matrix, s.raw) : null
      rows.push({
        id: s.id,
        label: s.id.slice(4),
        kind: 'calibration',
        target: s.target,
        raw: captured ? s.raw : null,
        corrected,
        captured,
        excluded: s.excluded,
        bit: s.kind === 'bit',
        beforeError: captured ? distance(s.raw, s.target) : null,
        residual: corrected ? distance(corrected, s.target) : null,
        redoCount: s.redoCount,
        historyLength: s.history.length,
      })
    }
    for (const t of tests.value) {
      const corrected = useFit && f && t.raw ? applyMatrix(f.matrix, t.raw) : null
      rows.push({
        id: t.id,
        label: t.label,
        kind: 'test',
        target: t.target,
        raw: t.raw,
        corrected,
        captured: t.raw !== null,
        excluded: false,
        bit: false,
        beforeError: t.raw ? distance(t.raw, t.target) : null,
        residual: corrected ? distance(corrected, t.target) : null,
        redoCount: 0,
        historyLength: t.history.length,
      })
    }
    for (const p of probes.value) {
      const corrected = useFit && f ? applyMatrix(f.matrix, p.raw) : null
      rows.push({
        id: p.id,
        label: p.label,
        kind: 'probe',
        target: p.target,
        raw: p.raw,
        corrected,
        captured: true,
        excluded: false,
        bit: false,
        beforeError: distance(p.raw, p.target),
        residual: corrected ? distance(corrected, p.target) : null,
        redoCount: 0,
        historyLength: 1,
      })
    }
    return rows
  }

  const rows = computed<Row[]>(buildRows)
  const calibrationRows = computed(() => rows.value.filter((r) => r.kind === 'calibration'))
  const testRows = computed(() => rows.value.filter((r) => r.kind === 'test'))
  const probeRows = computed(() => rows.value.filter((r) => r.kind === 'probe'))

  const usedCount = computed(
    () => samples.value.filter((s) => !s.excluded && s.captured !== false).length,
  )
  const excludedCount = computed(() => samples.value.filter((s) => s.excluded).length)
  const protectedCount = computed(
    () => samples.value.filter((s) => s.excluded && s.kind === 'bit').length,
  )
  const bitCount = computed(() => samples.value.filter((s) => s.kind === 'bit').length)

  const residualValues = (list: Row[]) =>
    list.map((r) => r.residual).filter((v): v is number => v !== null)
  const beforeValues = (list: Row[]) =>
    list.map((r) => r.beforeError).filter((v): v is number => v !== null)

  const activeCalRows = computed(() => calibrationRows.value.filter((r) => !r.excluded))
  const calSummary = computed(() => summarize(residualValues(activeCalRows.value)))
  const testSummary = computed(() => summarize(residualValues(testRows.value)))
  const calBefore = computed(() => summarize(beforeValues(activeCalRows.value)))
  const testBefore = computed(() => summarize(beforeValues(testRows.value)))

  const conditionTone = computed<'good' | 'warning' | 'critical'>(() => {
    const d = diagnostics.value
    if (!d || !reliable.value) return 'critical'
    if (!Number.isFinite(d.condition) || d.condition > CONDITION_LIMIT * 0.6) return 'warning'
    return 'good'
  })

  const selectedRow = computed(() => rows.value.find((r) => r.id === selectedId.value) ?? null)

  function markDirty() {
    dirty.value = true
  }

  function blankSample(pt: { id: string; target: Point }): Sample {
    return {
      id: pt.id,
      target: { ...pt.target },
      raw: { ...pt.target },
      history: [],
      excluded: false,
      kind: 'normal',
      redoCount: 0,
      deviceAtCapture: cloneDevice(device),
      captured: false,
    }
  }

  function captureSample(pt: { id: string; target: Point }, seed: number): Sample {
    const raw = measureTarget(pt.target, device, noiseSigma.value, seed)
    return {
      id: pt.id,
      target: { ...pt.target },
      raw,
      history: [{ ...raw }],
      excluded: false,
      kind: 'normal',
      redoCount: 0,
      deviceAtCapture: cloneDevice(device),
      captured: true,
    }
  }

  function blankTest(t: { id: string; label: string; target: Point }): TestRecord {
    return {
      id: t.id,
      label: t.label,
      target: { ...t.target },
      raw: null,
      history: [],
      deviceAtCapture: null,
    }
  }

  function measureTestRecord(t: TestRecord, seed: number): TestRecord {
    const raw = measureTarget(t.target, device, 0, seed)
    return { ...t, raw, history: [...t.history, raw], deviceAtCapture: cloneDevice(device) }
  }

  function loadDemo(id: DemoPresetId) {
    presetId.value = id
    const state = loadPreset(id)
    Object.assign(device, state.device)
    layoutId.value = state.layoutId
    samples.value = state.samples
    tests.value = layout.value.testPoints.map((t, i) => measureTestRecord(blankTest(t), 9100 + i))
    probes.value = []
    notes.value = state.notes
    noiseSigma.value = 1.2
    selectedId.value = null
    savedAt.value = null
    dirty.value = false
  }

  /** Start from an empty sample set (all points awaiting capture). */
  function resetSamples() {
    samples.value = layout.value.calPoints.map(blankSample)
    tests.value = layout.value.testPoints.map(blankTest)
    probes.value = []
    selectedId.value = null
    dirty.value = true
  }

  function captureAll() {
    samples.value = layout.value.calPoints.map((pt, i) => captureSample(pt, 300 + i * 313))
    tests.value = tests.value.map((t, i) => measureTestRecord(t, 9100 + i))
    dirty.value = true
  }

  function captureOne(id: string) {
    const idx = samples.value.findIndex((s) => s.id === id)
    if (idx < 0) return
    const next = recaptureSample(samples.value[idx], device, noiseSigma.value, 8000, idx)
    samples.value = samples.value.map((s, i) => (i === idx ? next : s))
    selectedId.value = id
    dirty.value = true
  }

  function toggleExcluded(id: string, value?: boolean) {
    samples.value = samples.value.map((s) =>
      s.id === id ? { ...s, excluded: value ?? !s.excluded } : s,
    )
    dirty.value = true
  }

  /** Push a reading off target; remembered so re-captures keep the deliberate error. */
  function offsetSample(id: string, dx: number, dy: number) {
    samples.value = samples.value.map((s) => {
      if (s.id !== id) return s
      const injected = { x: (s.injected?.x ?? 0) + dx, y: (s.injected?.y ?? 0) + dy }
      const raw = { x: s.raw.x + dx, y: s.raw.y + dy }
      return { ...s, raw, history: [...s.history, raw], kind: 'bit', injected, captured: true }
    })
    dirty.value = true
  }

  function clearInjected(id: string) {
    const idx = samples.value.findIndex((s) => s.id === id)
    if (idx < 0) return
    const s = samples.value[idx]
    if (!s.injected || !s.captured) return
    const raw = { x: s.raw.x - s.injected.x, y: s.raw.y - s.injected.y }
    samples.value = samples.value.map((entry, i) =>
      i === idx
        ? { ...entry, raw, history: [...entry.history, raw], kind: 'normal', injected: undefined }
        : entry,
    )
    dirty.value = true
  }

  /** Add deliberate errors to the first two normal samples (the bad-pair teaching case). */
  function injectBadPair(): string[] {
    const candidates = samples.value.filter((s) => s.kind !== 'bit' && s.captured !== false)
    const chosen = candidates.slice(0, 2)
    const offsets = [
      { dx: -78, dy: 52 },
      { dx: 66, dy: -44 },
    ]
    for (let i = 0; i < chosen.length; i++) {
      offsetSample(chosen[i].id, offsets[i].dx, offsets[i].dy)
    }
    return chosen.map((s) => s.id)
  }

  /** Keep only the listed samples enabled (degenerate-layout teaching cases). */
  /** The two kinds of degenerate layouts the page must explain. */
  const degenerateCases = computed(() => {
    const grid = layout.value.calPoints
    const lineRow = grid.filter((p) => p.label.startsWith('A'))
    const lineDiag = grid.filter((p) => ['A1', 'B2', 'C3'].includes(p.label))
    return {
      lineRowIds: lineRow.map((p) => p.id),
      lineDiagIds: lineDiag.map((p) => p.id),
      tripleIds: grid.filter((p) => ['A1', 'A2', 'C1'].includes(p.label)).map((p) => p.id),
    }
  })

  function keepOnly(ids: string[]) {
    samples.value = samples.value.map((s) => ({ ...s, excluded: !ids.includes(s.id) }))
    dirty.value = true
  }

  function enableAll() {
    samples.value = samples.value.map((s) => ({ ...s, excluded: false }))
    dirty.value = true
  }

  /** Re-read tests/probes after the simulated device changes, so they stay current. */
  function rereadTestsAndProbes() {
    tests.value = tests.value.map((t, i) => {
      if (t.raw === null) return t
      const raw = measureTarget(t.target, device, 0, 9100 + i)
      return { ...t, raw, history: t.history, deviceAtCapture: cloneDevice(device) }
    })
    probes.value = probes.value.map((p) => ({
      ...p,
      raw: simulateReading(device, p.target),
      deviceAtCapture: cloneDevice(device),
    }))
  }

  function setDevice(next: Partial<DeviceModel>) {
    Object.assign(device, next)
    rereadTestsAndProbes()
    dirty.value = true
  }

  function resetDevice() {
    Object.assign(device, DEFAULT_DEVICE)
    rereadTestsAndProbes()
    dirty.value = true
  }

  /** Rotation drill: zero every other error, keep a rotation, re-capture. */
  function rotationOnlyDrill(degrees = 6) {
    Object.assign(device, { offsetX: 0, offsetY: 0, scale: 1, shear: 0, rotationDeg: degrees })
    samples.value = layout.value.calPoints.map((pt, i) => captureSample(pt, 400 + i * 313))
    tests.value = tests.value.map((t, i) => measureTestRecord(blankTest(t), 9200 + i))
    probes.value = probes.value.map((p) => ({
      ...p,
      raw: simulateReading(device, p.target),
      deviceAtCapture: cloneDevice(device),
    }))
    dirty.value = true
  }

  function setLayout(id: string) {
    const nextLayout = findLayout(id)
    layoutId.value = nextLayout.id
    const existing = new Map(samples.value.map((s) => [s.id, s]))
    samples.value = nextLayout.calPoints.map((pt) => {
      const old = existing.get(pt.id)
      return old ? { ...old, target: { ...pt.target } } : blankSample(pt)
    })
    const oldTests = new Map(tests.value.map((t) => [t.id, t]))
    tests.value = nextLayout.testPoints.map((pt) => {
      const old = oldTests.get(pt.id)
      return old ? { ...old, target: { ...pt.target } } : blankTest(pt)
    })
    dirty.value = true
  }

  function measureTest(id: string) {
    tests.value = tests.value.map((t, i) => (t.id === id ? measureTestRecord(t, 9100 + i) : t))
    dirty.value = true
  }

  function measureAllTests() {
    tests.value = tests.value.map((t, i) => measureTestRecord(t, 9100 + i))
    dirty.value = true
  }

  function probeAt(target: Point) {
    probeCounter += 1
    probes.value = [
      ...probes.value,
      {
        id: `probe-${probeCounter}`,
        label: `P${probes.value.length + 1}`,
        target,
        raw: simulateReading(device, target),
        deviceAtCapture: cloneDevice(device),
      },
    ]
    dirty.value = true
  }

  function clearProbes() {
    probes.value = []
    dirty.value = true
  }

  /** Click in the target pane: capture the nearest target, otherwise record a free probe. */
  function tapTargetPane(point: Point, snapRadius = 28): 'sample' | 'probe' {
    let best: Sample | null = null
    let bestDist = Infinity
    for (const s of samples.value) {
      const d = distance(s.target, point)
      if (d < bestDist) {
        bestDist = d
        best = s
      }
    }
    if (best && bestDist <= snapRadius) {
      captureOne(best.id)
      return 'sample'
    }
    probeAt(point)
    return 'probe'
  }

  function snapshot(): SavedCalibration {
    return {
      version: 1,
      savedAt: new Date().toISOString(),
      name: `标定记录 ${new Date().toLocaleString('zh-CN', { hour12: false })}`,
      device: { ...device },
      layoutId: layoutId.value,
      samples: samples.value.map((s) => ({
        ...s,
        target: { ...s.target },
        raw: { ...s.raw },
        history: s.history.map((h) => ({ ...h })),
        deviceAtCapture: { ...s.deviceAtCapture },
        injected: s.injected ? { ...s.injected } : undefined,
      })),
      tests: tests.value.map((t) => ({
        ...t,
        target: { ...t.target },
        raw: t.raw ? { ...t.raw } : null,
        history: t.history.map((h) => ({ ...h })),
        deviceAtCapture: t.deviceAtCapture ? { ...t.deviceAtCapture } : null,
      })),
      probes: probes.value.map((p) => ({ ...p, target: { ...p.target }, raw: { ...p.raw } })),
      demoPresetId: presetId.value,
      notes: notes.value,
      paneAWidth: paneAWidth.value,
      paneBWidth: paneBWidth.value,
    }
  }

  function save(): string {
    const state = snapshot()
    const json = serializeCalibration(state)
    savedAt.value = state.savedAt
    dirty.value = false
    try {
      localStorage.setItem(STORAGE_KEY, json)
    } catch {
      /* storage unavailable; download still works */
    }
    return json
  }

  function applySaved(state: SavedCalibration) {
    const savedPreset = state.demoPresetId as DemoPresetId
    presetId.value = DEMO_PRESETS.some((p) => p.id === savedPreset) ? savedPreset : 'skew'
    Object.assign(device, state.device)
    layoutId.value = findLayout(state.layoutId).id
    samples.value = state.samples
    tests.value = state.tests
    probes.value = state.probes
    probeCounter = Math.max(probeCounter, state.probes.length)
    notes.value = state.notes
    paneAWidth.value = state.paneAWidth
    paneBWidth.value = state.paneBWidth
    selectedId.value = null
    dirty.value = false
    savedAt.value = state.savedAt
  }

  function open(json: string): { ok: true } | { ok: false; error: string } {
    let parsed: unknown
    try {
      parsed = JSON.parse(json)
    } catch {
      return { ok: false, error: 'JSON 解析失败，请检查文件是否完整。' }
    }
    const checked = validateCalibration(parsed)
    if (!checked.ok) return checked
    applySaved(checked.value)
    return { ok: true }
  }

  function loadFromStorage(): boolean {
    try {
      const json = localStorage.getItem(STORAGE_KEY)
      if (!json) return false
      return open(json).ok
    } catch {
      return false
    }
  }

  function setPaneWidths(a: number, b: number) {
    paneAWidth.value = a
    paneBWidth.value = b
  }

  const hint = computed(() => preset.value.hint)

  loadDemo('skew')

  return reactive({
    presetId,
    preset,
    hint,
    device,
    layoutId,
    layout,
    samples,
    tests,
    probes,
    notes,
    noiseSigma,
    selectedId,
    selectedRow,
    theme,
    paneAWidth,
    paneBWidth,
    savedAt,
    dirty,
    fit,
    diagnostics,
    problems,
    reliable,
    rows,
    calibrationRows,
    activeCalRows,
    testRows,
    probeRows,
    usedCount,
    excludedCount,
    protectedCount,
    bitCount,
    calSummary,
    testSummary,
    calBefore,
    testBefore,
    conditionTone,
    loadDemo,
    resetSamples,
    captureAll,
    captureOne,
    toggleExcluded,
    offsetSample,
    clearInjected,
    injectBadPair,
    degenerateCases,
    keepOnly,
    enableAll,
    setDevice,
    resetDevice,
    rotationOnlyDrill,
    setLayout,
    measureTest,
    measureAllTests,
    probeAt,
    clearProbes,
    tapTargetPane,
    save,
    open,
    loadFromStorage,
    setPaneWidths,
    markDirty,
  })
}

export type DemoStore = ReturnType<typeof createDemoStore>
