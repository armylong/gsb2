import { reactive } from 'vue'
import type { Config, NodeStates } from '../cascade/types'
import { cloneConfig } from '../cascade/engine'
import {
  createPainConfig,
  createOrderConfig,
  createImportantConfig,
  createWhereConfig,
  createSpecificityConfig,
  createInheritConfig,
} from '../data/configs'
import { createInitialStates } from '../data/tree'

export type TabId = 'lab' | 'compare' | 'cases'

interface LabStore {
  tab: TabId
  /** 练习台与对照 B 共用的实时配置（规则组开关/顺序都改它） */
  config: Config
  presetId: string
  /** 练习台当前选中的节点 */
  selectedId: string
  /** 对照两侧同步选中的节点 */
  compareSelectedId: string
  /** 所有预览共用的点击状态（激活/展开），保证两边交互状态明确对应 */
  states: NodeStates
  /** 练习台主预览的悬停节点（供检查器把 :hover 纳入分析） */
  hoveredId: string | null
  /** 对照 A 的锁定快照；null 时使用默认痛点配置的快照 */
  reference: Config | null
  lockedAt: number
  /** 最近一次全局重置的时间戳（用于按钮反馈） */
  resetTick: number
}

export const lab = reactive<LabStore>({
  tab: 'lab',
  config: createPainConfig(),
  presetId: 'pain',
  selectedId: 'card',
  compareSelectedId: 'card',
  states: createInitialStates(),
  hoveredId: null,
  reference: null,
  lockedAt: 0,
  resetTick: 0,
})

const PRESET_FACTORIES: Record<string, () => Config> = {
  pain: createPainConfig,
  order: createOrderConfig,
  important: createImportantConfig,
  where: createWhereConfig,
  specificity: createSpecificityConfig,
  inherit: createInheritConfig,
}

/** 把任意配置替换进实时配置（保持 lab.config 这个响应式对象身份） */
export function replaceLiveConfig(config: Config, presetId = 'custom'): void {
  const fresh = cloneConfig(config)
  lab.config.groups.splice(0, lab.config.groups.length, ...fresh.groups)
  lab.presetId = presetId
}

/** 载入内置预设到练习台 */
export function loadPreset(id: string): void {
  replaceLiveConfig((PRESET_FACTORIES[id] ?? createPainConfig)(), id)
}

/** 锁定当前实时配置为对照 A 参照快照 */
export function lockReference(): void {
  lab.reference = cloneConfig(lab.config)
  lab.lockedAt = Date.now()
}

/** 对照 A 使用的配置：已锁定快照优先，否则给一份默认痛点快照 */
export function getReferenceConfig(): Config {
  return lab.reference ?? createPainConfig()
}

/** 恢复练习台初始痛点现场（规则开关/顺序 + 交互状态 + 选择） */
export function resetLab(): void {
  replaceLiveConfig(createPainConfig(), 'pain')
  const freshStates = createInitialStates()
  for (const key of Object.keys(lab.states)) delete lab.states[key]
  Object.assign(lab.states, freshStates)
  lab.selectedId = 'card'
  lab.compareSelectedId = 'card'
  lab.hoveredId = null
  lab.resetTick++
}

/** 重置全部：同时清掉对照锁定，回到初始 */
export function resetAll(): void {
  resetLab()
  lab.reference = null
  lab.lockedAt = 0
}
