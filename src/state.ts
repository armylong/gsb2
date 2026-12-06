import { reactive, watch } from 'vue'
import { SETUPS, setupById } from './domain/data'
import type { GearSelection, SpeedUnit, WheelUnit } from './domain/types'

export interface AppState {
  setupId: string
  /** 每辆车各自记住前盘/飞轮选择, 切换单位、改速度都不清空 */
  selectionBySetup: Record<string, GearSelection>
  wheelBySetup: Record<string, number>
  cadenceRpm: number
  speedUnit: SpeedUnit
  wheelUnit: WheelUnit
  /** 目标速度统一存 km/h, 显示时按单位换算 */
  targetSpeedKmh: number
  tolerancePct: number
  compareSetupId: string
  compareMode: 'speed' | 'cadence'
  /** 锁定的源车数值快照; null = 未锁定 */
  locked: null | { speedKmh: number; cadenceRpm: number; mode: 'speed' | 'cadence' }
  planFromBySetup: Record<string, GearSelection>
  planToBySetup: Record<string, GearSelection>
  exportBoth: boolean
  allowRestricted: boolean
}

const STORAGE_KEY = 'bike-gear-lab/v2'

function defaultSelection(setupId: string): GearSelection {
  const setup = setupById(setupId)
  // 默认中间前盘 + 中段飞轮, 打开就能看到齿比对照
  return {
    ringIndex: Math.min(1, setup.chainrings.length - 1),
    cogIndex: Math.min(4, setup.cogs.length - 1),
  }
}

function createState(): AppState {
  const selectionBySetup: Record<string, GearSelection> = {}
  const planFromBySetup: Record<string, GearSelection> = {}
  const planToBySetup: Record<string, GearSelection> = {}
  for (const setup of SETUPS) {
    selectionBySetup[setup.id] = defaultSelection(setup.id)
    planFromBySetup[setup.id] = defaultSelection(setup.id)
    planToBySetup[setup.id] = {
      ringIndex: Math.max(0, setup.chainrings.length - 2),
      cogIndex: setup.cogs.length - 1,
    }
  }
  return {
    setupId: 'classic',
    wheelBySetup: {},
    cadenceRpm: 80,
    speedUnit: 'kmh',
    wheelUnit: 'mm',
    targetSpeedKmh: 20,
    tolerancePct: 3,
    compareSetupId: 'commuter',
    compareMode: 'speed',
    locked: null,
    exportBoth: true,
    allowRestricted: false,
    planFromBySetup: planFromBySetup,
    planToBySetup: planToBySetup,
    selectionBySetup: selectionBySetup,
  }
}

function load(): AppState {
  const base = createState()
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return base
    const saved = JSON.parse(raw) as Partial<AppState>
    const merged: AppState = {
      ...base,
      ...saved,
      selectionBySetup: { ...base.selectionBySetup, ...(saved.selectionBySetup ?? {}) },
      wheelBySetup: { ...base.wheelBySetup, ...(saved.wheelBySetup ?? {}) },
      planFromBySetup: { ...base.planFromBySetup, ...(saved.planFromBySetup ?? {}) },
      planToBySetup: { ...base.planToBySetup, ...(saved.planToBySetup ?? {}) },
    }
    // 校验存下来的档位下标, 防止配置改动后越界
    for (const setup of SETUPS) {
      const sel = merged.selectionBySetup[setup.id]
      if (!sel || sel.ringIndex >= setup.chainrings.length || sel.cogIndex >= setup.cogs.length) {
        merged.selectionBySetup[setup.id] = defaultSelection(setup.id)
      }
      const target = merged.planToBySetup[setup.id]
      if (!target || target.ringIndex >= setup.chainrings.length || target.cogIndex >= setup.cogs.length) {
        merged.planToBySetup[setup.id] = base.planToBySetup[setup.id]
      }
    }
    return merged
  } catch {
    return base
  }
}

export const state = reactive<AppState>(load())

watch(
  state,
  (value) => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(value))
    } catch {
      /* 隐私模式下写不进去, 忽略 */
    }
  },
  { deep: true },
)

export function currentSetup() {
  return setupById(state.setupId)
}

export function currentSelection(): GearSelection {
  const setup = currentSetup()
  return state.selectionBySetup[setup.id]
}

export function currentWheelMm(): number {
  const setup = currentSetup()
  return state.wheelBySetup[setup.id] ?? setup.wheelCircumferenceMm
}

export function selectGear(selection: GearSelection) {
  const setup = currentSetup()
  state.selectionBySetup[setup.id] = { ...selection }
}

export function setWheelMm(value: number) {
  setWheelMmFor(currentSetup().id, value)
}

export function setWheelMmFor(setupId: string, value: number) {
  if (!Number.isFinite(value) || value <= 0) return
  state.wheelBySetup[setupId] = Math.min(4000, Math.max(800, value))
}

export function wheelFor(setupId: string): number {
  const setup = setupById(setupId)
  return state.wheelBySetup[setupId] ?? setup.wheelCircumferenceMm
}

export function selectionFor(setupId: string): GearSelection {
  return state.selectionBySetup[setupId] ?? defaultSelection(setupId)
}

export function selectGearFor(setupId: string, selection: GearSelection) {
  state.selectionBySetup[setupId] = { ...selection }
}

export function setPlanFrom(value: GearSelection) {
  const setup = currentSetup()
  state.planFromBySetup[setup.id] = { ...value }
}

export function setPlanTo(value: GearSelection) {
  const setup = currentSetup()
  state.planToBySetup[setup.id] = { ...value }
}

export const speedUnitLabel = (unit: SpeedUnit) => (unit === 'kmh' ? 'km/h' : 'mph')
