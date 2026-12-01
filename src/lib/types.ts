export type OneWay = 'forward' | 'backward'

export interface NodeDef {
  id: string
  name: string
  /** 画布坐标, 0-100 归一化 */
  x: number
  y: number
  /** 台阶路口, 用于地图标记 */
  steps?: boolean
  landmark?: boolean
}

export interface EdgeDef {
  id: string
  from: string
  to: string
  /** 街巷名. 同名街巷可能被拆成多段, 一律用 id + 端点区分 */
  street: string
  lengthM: number
  steps?: boolean
  /** forward = 仅 from→to 可走; backward = 仅 to→from 可走 */
  oneway?: OneWay
  note?: string
}

export interface StreetGraph {
  nodes: NodeDef[]
  edges: EdgeDef[]
}

/** 一段临时封路. side 表示被封闭的通行方向 */
export interface ClosureDef {
  id: string
  label: string
  edgeId: string
  side: 'forward' | 'backward' | 'both'
  note: string
}

export interface Conditions {
  avoidSteps: boolean
  closures: Record<string, boolean>
}

export type ConstraintId = 'avoidSteps' | string

export interface DetourReason {
  edgeId: string
  street: string
  fromName: string
  toName: string
  kind: 'steps' | 'closure' | 'oneway'
  reason: string
}

export interface Blocker {
  kind: 'steps' | 'closure' | 'oneway' | 'disconnected'
  edgeId?: string
  street?: string
  constraintId?: string
  message: string
}

export interface RouteStep {
  edgeId: string
  from: string
  to: string
  /** 是否沿 edge.from → edge.to 方向走 */
  forward: boolean
  street: string
  lengthM: number
  steps: boolean
}

export interface RelaxOption {
  id: ConstraintId
  label: string
  /** 只松开这一项是否能打通到该站 */
  helps: boolean
  /** 松开后该段的试算距离 */
  trialDistanceM?: number
}

export interface LegResult {
  from: string
  to: string
  edgeIds: string[]
  nodeIds: string[]
  stepsList: RouteStep[]
  distanceM: number
  stepsM: number
  /** 不施加任何走查限制时的理论最短距离 */
  idealDistanceM: number
  detours: DetourReason[]
  checks: string[]
  found: boolean
  blockers: Blocker[]
  /** 已走过并冻结的段, 保留当时决策 */
  frozen?: boolean
  /** 冻结时生效的走查条件快照 */
  frozenNote?: string
  conditionsAtFreeze?: Conditions
}

export interface UnreachableStop {
  nodeId: string
  name: string
  /** 在本次续算行程中的下标 (0 为续算起点) */
  index: number
  blockers: Blocker[]
  relaxations: RelaxOption[]
}

export interface RouteResult {
  legs: LegResult[]
  found: boolean
  firstUnreachableStop?: UnreachableStop
  totalDistanceM: number
  totalStepsM: number
}

/** 已走过并被冻结的段. 条件变化不会重算这些段. */
export interface FrozenPrefix {
  legs: LegResult[]
  /** 续算起点 (定格位置的实际节点) */
  startId: string
  /** 剩余必到站 (相对完整行程) */
  remainingStops: string[]
  /** 已完整走过的必到站数量 */
  completedStops: number
  /** 剩余行程下标偏移, 用于把"最早到不了的站"映射回完整行程 */
  indexOffset: number
  /** 定格时的条件描述 */
  note: string
  at: number
  originalStart: string
  originalStops: string[]
}

export interface TrialState {
  relaxId: string
  label: string
  targetName: string
  plan: RouteResult
  /** 试算生效的条件 (其余条件与正式条件相同) */
  conditions: Conditions
  /** 同一批必到站在正式条件下的计划, 用于找出"只有试算才走"的段 */
  baseline: RouteResult
}

export interface CompareSegment {
  edgeId: string
  street: string
  fromName: string
  toName: string
  forward: boolean
  lengthM: number
  directionNote?: string
  opposite?: boolean
}

export interface CompareReport {
  common: CompareSegment[]
  onlyA: CompareSegment[]
  onlyB: CompareSegment[]
  distanceA: number
  distanceB: number
  aFound: boolean
  bFound: boolean
}

export interface Preset {
  id: string
  title: string
  description: string
  start: string
  stops: string[]
  conditionsA: Conditions
  conditionsB?: Conditions
  compare?: boolean
}
