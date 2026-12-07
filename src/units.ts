// 显示单位换算。内部存储永远是 秒 + mL/s, 切换单位只影响显示。
export interface FlowUnit {
  id: string
  label: string
  /** 1 个显示单位 = factor mL/s */
  factor: number
  /** 累计量(流量×秒)的显示单位与换算: 1 显示单位 = volFactor mL */
  volLabel: string
  volFactor: number
}

export const FLOW_UNITS: FlowUnit[] = [
  { id: 'mls', label: 'mL/s', factor: 1, volLabel: 'mL', volFactor: 1 },
  { id: 'mlmin', label: 'mL/min', factor: 1 / 60, volLabel: 'mL', volFactor: 1 },
  { id: 'ls', label: 'L/s', factor: 1000, volLabel: 'L', volFactor: 1000 },
  { id: 'lmin', label: 'L/min', factor: 1000 / 60, volLabel: 'L', volFactor: 1000 },
]

export type TimeUnit = 's' | 'min'

export const TIME_UNITS: { id: TimeUnit; label: string; factor: number }[] = [
  { id: 's', label: '秒', factor: 1 },
  { id: 'min', label: '分钟', factor: 60 },
]

export function fmt(x: number, digits = 2): string {
  if (!isFinite(x)) return '—'
  const abs = Math.abs(x)
  const d = abs >= 1000 ? 0 : abs >= 100 ? 1 : digits
  return x.toFixed(d)
}
