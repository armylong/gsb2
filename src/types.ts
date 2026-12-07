// ===== 颜色 =====
export type ColorKey =
  | 'white'
  | 'yellow'
  | 'red'
  | 'blue'
  | 'orange'
  | 'green'
  | 'purple'
  | 'indigo'

export interface PaletteColor {
  key: ColorKey
  name: string
  hex: string
  /** 套色减法用的三原色成分；white 为空集 */
  pigments: Array<'R' | 'Y' | 'B'>
}

/** 课堂映射方案 */
export type RuleId = 'subtractive' | 'glaze' | 'cover'

export interface ColorRule {
  id: RuleId
  name: string
  short: string
  description: string
  /** 结果色 = mix(入缸前色, 当次染料) */
  mix: (base: ColorKey, dye: ColorKey) => ColorKey
}

// ===== 花样 / 区域 =====
export interface RegionDef {
  id: string
  /** 课堂编号，从 1 开始连续编号 */
  no: number
  /** SVG path d（viewBox 400×400 坐标） */
  d: string
  /** 编号文字锚点（viewBox 坐标） */
  labelX: number
  labelY: number
  group: string
  /** 很细的相邻区域，界面上额外提示 */
  thin?: boolean
}

export interface PatternDef {
  id: string
  name: string
  description: string
  baseColor: ColorKey
  groups: string[]
  regions: RegionDef[]
}

// ===== 工序 =====
export type StepType = 'wax' | 'unwax' | 'dye'

export interface Step {
  id: string
  index: number
  type: StepType
  /** wax / unwax 作用的区域 id；dye 步骤为空数组（全布浸染） */
  regionIds: string[]
  /** dye 步骤的染料色 */
  dye?: ColorKey
  note?: string
}

// ===== 模拟 =====
export interface RegionFrameState {
  regionId: string
  /** 当前布面颜色（蜡层不改变已留下的颜色） */
  color: ColorKey
  /** 当前是否被蜡保护 */
  waxed: boolean
}

export interface Frame {
  /** 该帧在第 stepIndex 步之后；-1 表示初始布底 */
  stepIndex: number
  regions: RegionFrameState[]
}

export type TraceEventKind = 'start' | 'colored' | 'protected' | 'exposed' | 'skipped'

export interface TraceEvent {
  kind: TraceEventKind
  stepIndex: number
  stepType: StepType | null
  detail: string
  colorBefore?: ColorKey
  colorAfter?: ColorKey
  dye?: ColorKey
}

export interface RegionTrace {
  regionId: string
  events: TraceEvent[]
  /** 最终（含蜡）状态 */
  finalColor: ColorKey
  finalWaxed: boolean
  /** 全部去蜡后的成品颜色 */
  finishedColor: ColorKey
}

export interface ReorderAnomaly {
  regionId: string
  regionNo: number
  stepIndex: number
  detail: string
}

export interface ReorderResult {
  steps: Step[]
  frames: Frame[]
  anomalies: ReorderAnomaly[]
  /** 重排前最终帧（去蜡成品）颜色 */
  before: Record<string, ColorKey>
  /** 重排后最终（去蜡成品）颜色 */
  after: Record<string, ColorKey>
  changed: Array<{ regionId: string; regionNo: number; from: ColorKey; to: ColorKey }>
  movedStepId: string
  fromIndex: number
  toIndex: number
}

// ===== 分支（存档槽） =====
export interface Branch {
  id: string
  name: string
  patternId: string
  ruleId: RuleId
  steps: Step[]
  createdAt: number
  updatedAt: number
}

export interface PersistedState {
  version: number
  branches: Record<string, Branch>
  activeBranchId: string
}
