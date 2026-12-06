import type { DeviceModel } from './device'
import type { Point } from './geometry'

/** A test point that never participates in the fit, used to check the calibration. */
export interface TestRecord {
  id: string
  label: string
  target: Point
  /** Reading from the current device; null until measured. */
  raw: Point | null
  history: Point[]
  deviceAtCapture: DeviceModel | null
}

/** A free-hand probe: "let students click around and see for themselves". */
export interface ProbeRecord {
  id: string
  label: string
  target: Point
  raw: Point
  deviceAtCapture: DeviceModel
}

/** Residual bands shared by the arrows, legend and table. */
export const RESIDUAL_BANDS = [
  { id: 'good', max: 2, label: '≤ 2 px 良好', color: 'var(--status-good)' },
  { id: 'warning', max: 10, label: '2–10 px 可察觉', color: 'var(--status-warning)' },
  { id: 'critical', max: Infinity, label: '> 10 px 需要处理', color: 'var(--status-critical)' },
] as const

export function residualBand(value: number): (typeof RESIDUAL_BANDS)[number] {
  return RESIDUAL_BANDS.find((b) => value <= b.max) ?? RESIDUAL_BANDS[RESIDUAL_BANDS.length - 1]
}
