import type { Unit } from './types'

/**
 * 内置单位组：虚构仪器测量的是电压（基准单位 V）。
 * 组件本身不绑定单位，任何满足 Unit 契约的乘法单位都可传入。
 */
export const VOLTAGE_UNITS: Unit[] = [
  { id: 'uV', name: '微伏', symbol: 'µV', factor: 1_000_000 },
  { id: 'mV', name: '毫伏', symbol: 'mV', factor: 1_000 },
  { id: 'V', name: '伏特', symbol: 'V', factor: 1 },
]

export function findUnit(units: Unit[], id: string): Unit {
  const u = units.find((item) => item.id === id)
  if (!u) throw new Error(`未知单位: ${id}`)
  return u
}

/** 基准值 -> 显示单位值 */
export function toDisplay(baseValue: number, unit: Unit): number {
  return baseValue * unit.factor
}

/** 显示单位值 -> 基准值 */
export function toBase(displayValue: number, unit: Unit): number {
  return displayValue / unit.factor
}

/**
 * 换单位后把同一条读数换算到新单位的显示值。
 * 保证「同一读数能从另一条尺上找到」：只是线性乘法，不丢值。
 */
export function convertBetweenUnits(
  value: number,
  from: Unit,
  to: Unit,
): number {
  return (value / from.factor) * to.factor
}
