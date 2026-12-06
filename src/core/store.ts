// 全局唯一的实验台状态与动作（Vue reactive + computed 单例）。
import { computed, reactive, watch } from 'vue'
import type { LabParams, RefSnapshot, SamplingConfig, ScaleRange, ScalesState } from './types'
import {
  analyzeLab,
  buildDenseTrace,
  buildSampleSet,
  signalAt,
  type LabAnalysis,
  type SampleSet,
  type DenseTrace,
} from './signal'
import { DEFAULT_PARAMS, DEFAULT_SAMPLING, PRESETS, type Preset } from './presets'
import { buildExportPayload, downloadTextFile, payloadToJson, samplesToCsv, timestampSlug } from './export'

const cloneParams = (p: LabParams): LabParams => ({
  ch1: { ...p.ch1 },
  ch2: { ...p.ch2 },
})

function initialPresetId(): string | null {
  try {
    const id = new URLSearchParams(window.location.search).get('preset')
    return id && PRESETS.some((p) => p.id === id) ? id : null
  } catch {
    return null
  }
}

const presetFromUrl = initialPresetId()
const initialPreset = PRESETS.find((p) => p.id === presetFromUrl) ?? null

export const state = reactive({
  params: cloneParams(initialPreset ? initialPreset.params : DEFAULT_PARAMS),
  sampling: { ...(initialPreset ? initialPreset.sampling : DEFAULT_SAMPLING) } as SamplingConfig,
  scales: {
    timeY: { mode: 'auto', min: -2, max: 2 },
    xyX: { mode: 'auto', min: -2, max: 2 },
    xyY: { mode: 'auto', min: -2, max: 2 },
    equalAspect: true,
    geometry: true,
    showIdeal: true,
    markers: true,
  } as ScalesState,
  probeT: 0.25,
  playing: false,
  /** 播放时信号时间相对真实时间的倍率 */
  playSpeed: 0.5,
  refs: [] as RefSnapshot[],
  selectedRefId: null as string | null,
  activePreset: (initialPreset?.id ?? null) as Preset['id'] | null,
  /** 最近一次导出/操作的轻提示 */
  notice: '' as string,
})

// ---- 派生数据 ----
export const sampleSet = computed<SampleSet>(() => buildSampleSet(state.params, state.sampling))
export const trace = computed<DenseTrace>(() => buildDenseTrace(state.params, sampleSet.value.duration))
export const analysis = computed<LabAnalysis>(() => analyzeLab(state.params, state.sampling, sampleSet.value, trace.value))

/** 探针最近的样点下标（探针本身可以在两个样点之间） */
export const probeIndex = computed(() => {
  const ss = sampleSet.value
  return Math.max(0, Math.min(ss.count - 1, Math.round(state.probeT / ss.dt)))
})

/** 探针处采样折线（样点线性连接）的读数，两路 */
export const probeSampleRead = computed(() => {
  const ss = sampleSet.value
  const x = state.probeT / ss.dt
  const i0 = Math.max(0, Math.min(ss.count - 1, Math.floor(x)))
  const i1 = Math.min(ss.count - 1, i0 + 1)
  const f = Math.max(0, Math.min(1, x - i0))
  const interp = (a: Float64Array) => a[i0] + (a[i1] - a[i0]) * f
  return {
    i0,
    i1,
    fraction: f,
    nearest: probeIndex.value,
    t0: i0 * ss.dt,
    t1: i1 * ss.dt,
    y1Sample: interp(ss.y1),
    y2Sample: interp(ss.y2),
    y1Ideal: signalAt(state.params.ch1, state.probeT),
    y2Ideal: signalAt(state.params.ch2, state.probeT),
  }
})

export interface RefView {
  ref: RefSnapshot
  trace: DenseTrace
}

/** 参照的理想曲线（与当前窗口同 duration） */
export const refViews = computed<RefView[]>(() =>
  state.refs
    .filter((r) => r.visible)
    .map((ref) => ({ ref, trace: buildDenseTrace(ref.params, sampleSet.value.duration, 1200) })),
)

function autoRange(arrays: Array<Float64Array | number[]>): { min: number; max: number } {
  let min = Infinity
  let max = -Infinity
  for (const a of arrays) {
    for (let i = 0; i < a.length; i++) {
      const v = a[i]
      if (!Number.isFinite(v)) continue
      if (v < min) min = v
      if (v > max) max = v
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: -1, max: 1 }
  if (min === max) {
    min -= 1
    max += 1
  }
  const pad = (max - min) * 0.12
  return { min: min - pad, max: max + pad }
}

export interface ResolvedScale {
  min: number
  max: number
  auto: boolean
}

function resolve(range: ScaleRange, auto: { min: number; max: number }): ResolvedScale {
  if (range.mode === 'locked' && Number.isFinite(range.min) && Number.isFinite(range.max) && range.max > range.min) {
    return { min: range.min, max: range.max, auto: false }
  }
  return { ...auto, auto: true }
}

export const autoRanges = computed(() => {
  const ss = sampleSet.value
  const tr = trace.value
  const rv = refViews.value
  const timeArrays: Float64Array[] = [ss.y1, ss.y2, tr.y1, tr.y2]
  const xyXArrays: Float64Array[] = [ss.y1, tr.y1]
  const xyYArrays: Float64Array[] = [ss.y2, tr.y2]
  for (const v of rv) {
    timeArrays.push(v.trace.y1, v.trace.y2)
    xyXArrays.push(v.trace.y1)
    xyYArrays.push(v.trace.y2)
  }
  return {
    timeY: autoRange(timeArrays),
    xyX: autoRange(xyXArrays),
    xyY: autoRange(xyYArrays),
  }
})

export const scalesResolved = computed(() => ({
  timeY: resolve(state.scales.timeY, autoRanges.value.timeY),
  xyX: resolve(state.scales.xyX, autoRanges.value.xyX),
  xyY: resolve(state.scales.xyY, autoRanges.value.xyY),
}))

/** 超出锁定刻度的样点计数（用于图表角标与刻度面板） */
export const overflow = computed(() => {
  const ss = sampleSet.value
  const r = scalesResolved.value
  let timeC1 = 0
  let timeC2 = 0
  let xyX = 0
  let xyY = 0
  for (let i = 0; i < ss.count; i++) {
    if (ss.y1[i] < r.timeY.min || ss.y1[i] > r.timeY.max) timeC1++
    if (ss.y2[i] < r.timeY.min || ss.y2[i] > r.timeY.max) timeC2++
    if (ss.y1[i] < r.xyX.min || ss.y1[i] > r.xyX.max) xyX++
    if (ss.y2[i] < r.xyY.min || ss.y2[i] > r.xyY.max) xyY++
  }
  return { timeC1, timeC2, xyX, xyY }
})

export const selectedRef = computed<RefSnapshot | null>(
  () => state.refs.find((r) => r.id === state.selectedRefId) ?? state.refs[0] ?? null,
)

// 采样窗口变化后把探针时间夹回合法范围
watch(
  () => sampleSet.value.duration,
  (d) => {
    if (state.probeT > d) state.probeT = d
  },
)

// ---- 动作 ----
export function setChannel(channel: 1 | 2, patch: Partial<LabParams['ch1']>): void {
  const key = channel === 1 ? 'ch1' : 'ch2'
  Object.assign(state.params[key], patch)
  state.activePreset = null
}

export function setSampling(patch: Partial<SamplingConfig>): void {
  Object.assign(state.sampling, patch)
  state.activePreset = null
  acc = 0
}

export function seekIndex(i: number): void {
  const ss = sampleSet.value
  const idx = Math.max(0, Math.min(ss.count - 1, Math.round(i)))
  state.probeT = idx * ss.dt
}

/** 由时间（秒）定位探针（可落在样点之间） */
export function seekTime(t: number): void {
  const ss = sampleSet.value
  state.probeT = Math.max(0, Math.min(ss.duration, t))
}

export function stepBy(delta: number): void {
  state.playing = false
  const ss = sampleSet.value
  const i = Math.max(0, Math.min(ss.count - 1, probeIndex.value + delta))
  state.probeT = i * ss.dt
}

export function togglePlay(): void {
  state.playing = !state.playing
  acc = 0
}

export function applyPreset(p: Preset): void {
  state.params = cloneParams(p.params)
  state.sampling = { ...p.sampling }
  state.activePreset = p.id
  state.playing = false
  state.probeT = Math.max(0, Math.min(p.sampling.windowSec, p.probeTime))
  acc = 0
}

export function resetAll(): void {
  state.params = cloneParams(DEFAULT_PARAMS)
  state.sampling = { ...DEFAULT_SAMPLING }
  state.scales.timeY = { mode: 'auto', min: -2, max: 2 }
  state.scales.xyX = { mode: 'auto', min: -2, max: 2 }
  state.scales.xyY = { mode: 'auto', min: -2, max: 2 }
  state.scales.equalAspect = true
  state.scales.geometry = true
  state.scales.showIdeal = true
  state.scales.markers = true
  state.activePreset = null
  state.playing = false
  state.probeT = 0.25
  acc = 0
  notify('已恢复默认练习参数')
}

let noticeTimer: ReturnType<typeof setTimeout> | null = null
export function notify(msg: string): void {
  state.notice = msg
  if (noticeTimer) clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => {
    state.notice = ''
  }, 2600)
}

let refSeq = 0
export function saveReference(): void {
  refSeq += 1
  const id = `ref-${Date.now()}-${refSeq}`
  const snap: RefSnapshot = {
    id,
    name: `参照 ${state.refs.length + 1}`,
    createdAt: Date.now(),
    params: cloneParams(state.params),
    visible: true,
  }
  state.refs.push(snap)
  state.selectedRefId = id
  notify(`已保存「${snap.name}」参数，虚线叠加在两张图上`)
}

export function removeReference(id: string): void {
  const i = state.refs.findIndex((r) => r.id === id)
  if (i >= 0) state.refs.splice(i, 1)
  if (state.selectedRefId === id) state.selectedRefId = state.refs[0]?.id ?? null
}

export function selectReference(id: string): void {
  state.selectedRefId = id
}

export function toggleRefVisible(id: string): void {
  const r = state.refs.find((x) => x.id === id)
  if (r) r.visible = !r.visible
}

export function setScaleMode(key: 'timeY' | 'xyX' | 'xyY', mode: ScaleRange['mode']): void {
  const cur = state.scales[key]
  if (mode === 'locked' && cur.mode === 'auto') {
    const a = autoRanges.value[key]
    cur.min = round2(a.min)
    cur.max = round2(a.max)
  }
  cur.mode = mode
}

export function setScaleRange(key: 'timeY' | 'xyX' | 'xyY', field: 'min' | 'max', value: number): void {
  const cur = state.scales[key]
  if (Number.isFinite(value)) cur[field] = value
  cur.mode = 'locked'
}

export function lockCurrentScale(key: 'timeY' | 'xyX' | 'xyY'): void {
  const a = autoRanges.value[key]
  state.scales[key].min = round2(a.min)
  state.scales[key].max = round2(a.max)
  state.scales[key].mode = 'locked'
}

export function unlockAllScales(): void {
  ;(['timeY', 'xyX', 'xyY'] as const).forEach((k) => {
    state.scales[k].mode = 'auto'
  })
}

function round2(v: number): number {
  return Math.round(v * 100) / 100
}

// ---- 下载 ----
export function downloadJson(): void {
  const payload = buildExportPayload(state.params, state.sampling, analysis.value)
  downloadTextFile(`lissajous-window-${timestampSlug()}.json`, payloadToJson(payload), 'application/json')
  notify(`已下载 JSON：${payload.samples.length} 个样点 + 两路参数`)
}

export function downloadCsv(): void {
  const payload = buildExportPayload(state.params, state.sampling, analysis.value)
  downloadTextFile(`lissajous-window-${timestampSlug()}.csv`, samplesToCsv(payload), 'text/csv')
  notify(`已下载 CSV：${payload.samples.length} 行采样`)
}

// ---- 播放循环（按样点步进，暂停时可逐点查看） ----
let rafId = 0
let lastTs = 0
let acc = 0

function frame(ts: number): void {
  rafId = requestAnimationFrame(frame)
  if (!lastTs) lastTs = ts
  let realDt = (ts - lastTs) / 1000
  lastTs = ts
  realDt = Math.min(realDt, 0.1)
  if (state.playing) {
    const duration = sampleSet.value.duration
    // 探针按播放倍率沿时间轴连续移动；到窗口末尾回到起点（示波器扫描）
    state.probeT += realDt * state.playSpeed
    if (state.probeT >= duration) state.probeT = state.probeT % duration
  }
}

export function startPlaybackLoop(): void {
  if (!rafId) rafId = requestAnimationFrame(frame)
}
