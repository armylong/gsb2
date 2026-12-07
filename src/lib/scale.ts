import type { RulerConfig, Tick } from './types'
import {
  clamp,
  decimalsForStep,
  isPositive,
  log10,
  niceLinearStep,
  roundToPrecision,
  stepForPrecision,
} from './math'

/**
 * 一条尺的投影：把显示单位值映射到 0..1 的尺面比例（与方向、正反无关），
 * 组件渲染层再依据 orientation / reversed 换算成像素坐标。
 */
export interface ScaleProjection {
  kind: RulerConfig['kind']
  /** 显示单位范围 */
  min: number
  max: number
  /** value -> 0..1，越界时返回超出 [0,1] 的比例，不裁剪 */
  fraction(value: number): number
  /** 0..1 -> value，反向运算 */
  valueAt(fraction: number): number
  /** 吸附到该尺的观察网格 */
  snap(value: number): number
  contains(value: number): boolean
}

export function createProjection(config: Pick<RulerConfig, 'kind' | 'min' | 'max' | 'precision'>): ScaleProjection {
  const { kind, min, max, precision } = config
  if (!(max > min)) throw new Error('尺的上限必须大于下限')
  if (kind === 'log' && !(isPositive(min) && isPositive(max))) {
    throw new Error('对数尺只接受正数范围')
  }

  if (kind === 'linear') {
    const span = max - min
    const step = stepForPrecision(precision)
    return {
      kind,
      min,
      max,
      fraction: (v) => (v - min) / span,
      valueAt: (f) => min + f * span,
      snap: (v) => roundToPrecision(v, precision),
      contains: (v) => v >= min - step / 2 && v <= max + step / 2,
    }
  }

  const logMin = log10(min)
  const logMax = log10(max)
  const logSpan = logMax - logMin
  return {
    kind,
    min,
    max,
    fraction: (v) => (v > 0 ? (log10(v) - logMin) / logSpan : Number.NaN),
    valueAt: (f) => Math.pow(10, logMin + f * logSpan),
    // 对数尺吸附到当前十进制位的 1..9 网格；精度仍决定标签小数位
    snap: (v) => {
      if (!(v > 0)) return v
      const exp = Math.floor(log10(v))
      const base = Math.pow(10, exp)
      const mantissa = v / base
      const mant = Math.round(mantissa)
      const snapped = clamp(mant, 1, 10) * base
      return roundToPrecision(snapped, precision)
    },
    contains: (v) => v > 0 && v >= min && v <= max,
  }
}

/**
 * 生成刻度。返回主/次刻度，主刻度带标签。
 * 调用方（组件）负责根据尺面像素宽度做标签防重叠筛选，
 * 这里保证「窄屏被隐藏标签的刻度值仍然存在」——次刻度与值都完整保留。
 */
export function generateTicks(config: Pick<RulerConfig, 'kind' | 'min' | 'max' | 'precision'>): Tick[] {
  const { kind, min, max, precision } = config
  if (kind === 'linear') return linearTicks(min, max, precision)
  return logTicks(min, max, precision)
}

function linearTicks(min: number, max: number, precision: number): Tick[] {
  const span = max - min
  const minStep = stepForPrecision(precision)
  // 主刻度步长在观察精度网格上取 1/2/5 的好看值，但不细于观察精度
  const majorStep = Math.max(minStep, niceLinearStep(span, 8))
  const majorDecimals = decimalsForStep(majorStep)
  const ticks: Tick[] = []

  const start = Math.ceil(min / majorStep) * majorStep
  for (let v = start; v <= max + majorStep * 1e-9; v += majorStep) {
    const value = roundToPrecision(v, majorDecimals)
    ticks.push({ value, major: true, label: formatTickLabel(value, majorDecimals) })
  }

  // 次刻度：在每两个主刻度之间补到观察精度网格（最多 5 段，避免过密）
  const subCount = Math.min(5, Math.round(majorStep / minStep))
  if (subCount > 1) {
    const subStep = majorStep / subCount
    const subDecimals = decimalsForStep(subStep)
    const majorSet = new Set(ticks.map((t) => t.value))
    const subs: Tick[] = []
    for (let v = start; v <= max + subStep * 1e-9; v += subStep) {
      const value = roundToPrecision(v, subDecimals)
      if (!majorSet.has(value) && value >= min && value <= max) {
        subs.push({ value, major: false, label: '' })
      }
    }
    // 交错插入前先按值排序
    return [...ticks, ...subs].sort((a, b) => a.value - b.value)
  }
  return ticks
}

function logTicks(min: number, max: number, precision: number): Tick[] {
  const ticks: Tick[] = []
  const expStart = Math.floor(log10(min))
  const expEnd = Math.ceil(log10(max))
  // 跨度十进制位数：窄范围（<3 个数量级）把 1..9 尾数也列为主刻度，
  // 宽范围仍只标注每个十进制位的 1×10^n，避免标签过密
  const spanDecades = log10(max) - log10(min)
  const labelMantissas = spanDecades < 3 ? new Set([1, 2, 5]) : new Set([1])
  for (let exp = expStart; exp <= expEnd; exp++) {
    const base = Math.pow(10, exp)
    for (let m = 1; m <= 9; m++) {
      const value = roundToPrecision(m * base, precision)
      if (value < min || value > max) continue
      const major = labelMantissas.has(m)
      ticks.push({
        value,
        major,
        label: major ? formatTickLabel(value, Math.max(precision, exp < 0 ? -exp : 0)) : '',
      })
    }
  }
  // 去重（跨十年边界 10^n 会重复）并排序
  const seen = new Set<number>()
  return ticks
    .filter((t) => {
      if (seen.has(t.value)) return false
      seen.add(t.value)
      return true
    })
    .sort((a, b) => a.value - b.value)
}

function formatTickLabel(value: number, decimals: number): string {
  return value.toFixed(decimals)
}
