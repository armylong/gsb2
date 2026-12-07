import { roundToPrecision } from './math'
import type { Unit } from './types'

/**
 * 读数文本格式化。
 * 统一入口，保证刻度标签、标记气泡、读数清单三处的舍入规则完全一致，
 * 这样「精度变化造成的显示舍入」可以逐项核对。
 */
export function formatValue(
  baseValue: number,
  unit: Unit,
  precision: number,
): string {
  const display = baseValue * unit.factor
  if (!Number.isFinite(display)) return '—'
  // 先做十进制舍入再补零，避免 toFixed 的二进制边界问题（如 1.005）
  return roundToPrecision(display, precision).toFixed(precision)
}

/** 带单位的完整文本，例如 "12.40 mV" */
export function formatWithUnit(
  baseValue: number,
  unit: Unit,
  precision: number,
): string {
  return `${formatValue(baseValue, unit, precision)} ${unit.symbol}`
}

/**
 * 全精度核对文本：展示未经观察精度舍入的原始基准值，
 * 供「显示舍入可核对」场景使用。
 */
export function formatExact(baseValue: number, unit: Unit): string {
  const display = baseValue * unit.factor
  if (!Number.isFinite(display)) return '—'
  return `${trimZeros(display.toFixed(6))} ${unit.symbol}`
}

function trimZeros(s: string): string {
  return s.includes('.') ? s.replace(/\.?0+$/, '') : s
}

/** 对数尺越界原因的人类可读说明 */
export function logRejectionReason(baseValue: number): string {
  if (Number.isNaN(baseValue)) return '读数缺失（NaN），对数无定义'
  if (baseValue < 0) return `负数读数 ${baseValue}：对数在负数上无定义`
  if (baseValue === 0) return '零读数：log(0) 趋向负无穷，无法放在有限对数尺上'
  return ''
}
