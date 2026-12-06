import type { DeviceModel } from './device'
import type { Sample } from './fit'
import type { ProbeRecord, TestRecord } from './records'

/** Everything needed to reopen a calibration session exactly as it was left. */
export interface SavedCalibration {
  version: 1
  savedAt: string
  name: string
  device: DeviceModel
  layoutId: string
  samples: Sample[]
  tests: TestRecord[]
  probes: ProbeRecord[]
  demoPresetId: string
  notes: string
  /** Display widths of the two comparison panes (percent). Display only. */
  paneAWidth: number
  paneBWidth: number
}

export function serializeCalibration(state: SavedCalibration): string {
  return JSON.stringify(state, null, 2)
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const isPoint = (v: unknown): v is { x: number; y: number } =>
  isRecord(v) &&
  typeof v.x === 'number' &&
  Number.isFinite(v.x) &&
  typeof v.y === 'number' &&
  Number.isFinite(v.y)

const isDevice = (v: unknown): v is DeviceModel =>
  isRecord(v) &&
  typeof v.offsetX === 'number' &&
  typeof v.offsetY === 'number' &&
  typeof v.scale === 'number' &&
  typeof v.shear === 'number' &&
  typeof v.rotationDeg === 'number'

export type ValidationResult =
  | { ok: true; value: SavedCalibration }
  | { ok: false; error: string }

/** Validate a parsed save file. Returns an error string instead of throwing. */
export function validateCalibration(raw: unknown): ValidationResult {
  if (!isRecord(raw)) return { ok: false, error: '文件内容不是一个 JSON 对象。' }
  if (raw.version !== 1) return { ok: false, error: '版本不受支持，需要 version: 1。' }
  if (typeof raw.name !== 'string') return { ok: false, error: '缺少记录名称。' }
  if (typeof raw.layoutId !== 'string') return { ok: false, error: '缺少采样布局标识。' }
  if (!isDevice(raw.device)) return { ok: false, error: '设备参数缺失或格式错误。' }
  if (!Array.isArray(raw.samples)) return { ok: false, error: '缺少标定样本数组。' }
  if (!Array.isArray(raw.tests)) return { ok: false, error: '缺少测试点数组。' }

  const samples: Sample[] = []
  for (const entry of raw.samples) {
    if (!isRecord(entry)) return { ok: false, error: '样本格式错误。' }
    if (typeof entry.id !== 'string' || !isPoint(entry.target) || !isPoint(entry.raw)) {
      return { ok: false, error: '样本缺少 id / target / raw。' }
    }
    const history = Array.isArray(entry.history)
      ? entry.history.filter(isPoint).map((p) => ({ x: p.x, y: p.y }))
      : []
    samples.push({
      id: entry.id,
      target: { x: entry.target.x, y: entry.target.y },
      raw: { x: entry.raw.x, y: entry.raw.y },
      history: history.length > 0 ? history : [{ x: entry.raw.x, y: entry.raw.y }],
      excluded: Boolean(entry.excluded),
      kind: entry.kind === 'bit' ? 'bit' : 'normal',
      redoCount: typeof entry.redoCount === 'number' ? entry.redoCount : 0,
      deviceAtCapture: isDevice(entry.deviceAtCapture) ? entry.deviceAtCapture : raw.device,
      injected: isPoint(entry.injected) ? { x: entry.injected.x, y: entry.injected.y } : undefined,
      captured: entry.captured === false ? false : true,
    })
  }

  const tests: TestRecord[] = []
  for (const entry of raw.tests) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || !isPoint(entry.target)) {
      return { ok: false, error: '测试点缺少 id / target。' }
    }
    const history = Array.isArray(entry.history)
      ? entry.history.filter(isPoint).map((p) => ({ x: p.x, y: p.y }))
      : []
    tests.push({
      id: entry.id,
      label: typeof entry.label === 'string' ? entry.label : entry.id,
      target: { x: entry.target.x, y: entry.target.y },
      raw: isPoint(entry.raw) ? { x: entry.raw.x, y: entry.raw.y } : null,
      history,
      deviceAtCapture: isDevice(entry.deviceAtCapture) ? entry.deviceAtCapture : null,
    })
  }

  const probes: ProbeRecord[] = []
  if (Array.isArray(raw.probes)) {
    for (const entry of raw.probes) {
      if (!isRecord(entry) || typeof entry.id !== 'string' || !isPoint(entry.target) || !isPoint(entry.raw)) {
        continue
      }
      probes.push({
        id: entry.id,
        label: typeof entry.label === 'string' ? entry.label : entry.id,
        target: { x: entry.target.x, y: entry.target.y },
        raw: { x: entry.raw.x, y: entry.raw.y },
        deviceAtCapture: isDevice(entry.deviceAtCapture) ? entry.deviceAtCapture : raw.device,
      })
    }
  }

  return {
    ok: true,
    value: {
      version: 1,
      savedAt: typeof raw.savedAt === 'string' ? raw.savedAt : new Date().toISOString(),
      name: raw.name,
      device: raw.device,
      layoutId: raw.layoutId,
      samples,
      tests,
      probes,
      demoPresetId: typeof raw.demoPresetId === 'string' ? raw.demoPresetId : 'skew',
      notes: typeof raw.notes === 'string' ? raw.notes : '',
      paneAWidth: typeof raw.paneAWidth === 'number' ? raw.paneAWidth : 50,
      paneBWidth: typeof raw.paneBWidth === 'number' ? raw.paneBWidth : 50,
    },
  }
}
