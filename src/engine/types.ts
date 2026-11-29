/**
 * 拆装规则引擎 —— 类型定义
 *
 * 样柜与规则都是虚构的：只描述「谁挡住谁、什么状态算让出通道」，
 * 不做真实力学计算。零件用简单几何形状在 SVG 里绘制。
 */

/** 部件实际状态：已装回（含关闭）、打开（活动盖类）、已取出 */
export type PartState = 'installed' | 'open' | 'removed'

/** 动作类型：取出整件 / 打开活动盖 / 合上活动盖 / 装回 */
export type ActionKind = 'remove' | 'open' | 'close' | 'install'

/** 视图方向 */
export type ViewKind = 'front' | 'side'

/** 部件分类，仅用于配色与图例 */
export type PartKind =
  | 'panel' // 板材（侧板、顶底板、背板）
  | 'rail' // 横档
  | 'stile' // 立柱
  | 'shelf' // 层板
  | 'door' // 平开门
  | 'flap' // 上翻门/活动盖

/** 单个前置条件：要求某个部件处于指定状态之一（组内 = 二选一） */
export interface Condition {
  /** 被要求的部件 id */
  partId: string
  /** 满足条件的状态集合，任一即可（二选一/多选一） */
  anyOf: PartState[]
  /** 人话描述，例如「柜门打开或整件取走」 */
  label: string
}

/** 一条取出/装回路线 */
export interface Route {
  id: string
  /** 取出/装回方向的人话描述 */
  label: string
  /** 在哪个视图能直观看到这条路线的卡点 */
  view: ViewKind
  /** 条件组：组与组之间全部要满足（必须先拆），组内任一满足即可（二选一） */
  conditionGroups: Condition[][]
}

/** 简单几何形状（viewBox 坐标，单位虚构） */
export interface Shape {
  x: number
  y: number
  w: number
  h: number
  rx?: number
}

/** 部件在某个视图里的画法 */
export interface PartView {
  /** 不画的部件可省略（如背面构件在侧视被遮挡） */
  shape?: Shape
  /** 打开状态下的形状（平移表示翻开）；不填则打开时只变颜色/虚线 */
  openShape?: Shape
  /** 标注文字锚点 */
  labelX?: number
  labelY?: number
}

/** 部件定义 */
export interface PartDef {
  id: string
  name: string
  kind: PartKind
  /** 是否是活动盖：支持打开/合上，打开即可让出通道而不必整件取走 */
  openable?: boolean
  views: Partial<Record<ViewKind, PartView>>
  /** 取出路线（至少一条；有多条即代表换个拆法） */
  removalRoutes: Route[]
  /** 装回路线（通常与取出方向一致，条件可能更少） */
  installRoutes: Route[]
  /**
   * 装回本部件后会挡住谁（提前预警用）。
   * 引擎会同时自动检查队列里尚未执行的装回步是否被挡住，
   * 这里声明的是「不在队列里、但确实还没装回」的部件，保证预警不漏。
   */
  installBlocks?: string[]
}

/** 视图整体画法 */
export interface ViewDef {
  viewBox: string
  width: number
  height: number
}

/** 一只样柜 */
export interface CabinetDef {
  id: string
  name: string
  description: string
  views: Record<ViewKind, ViewDef>
  parts: PartDef[]
}

/** 条件评估结果 */
export interface ConditionResult {
  partId: string
  partName: string
  anyOf: PartState[]
  label: string
  satisfied: boolean
  currentState: PartState
}

/** 路线评估结果 */
export interface RouteResult {
  routeId: string
  label: string
  view: ViewKind
  /** 每个条件组的评估结果（组间 AND、组内 OR） */
  groups: ConditionResult[][]
  feasible: boolean
  /** 当前还不满足的条件组（即这一步还差的东西） */
  unsatisfiedGroups: ConditionResult[][]
  /** 挡住本部件的部件 id（去重，去自身） */
  blockerIds: string[]
}

/** 动作评估结果 */
export interface Evaluation {
  kind: ActionKind
  partId: string
  feasible: boolean
  /** 不可行时的说明（当前这一步差哪些东西） */
  reason: string
  routes?: RouteResult[]
  /** 装回时的提前预警 */
  warnings: string[]
}

/** 动作队列里的一步（草案中的一条） */
export interface QueueStep {
  /** 实例 id，备注挂在它上面，重排队列也不会丢 */
  uid: string
  kind: ActionKind
  partId: string
  /** remove/install 时选定的路线；open/close 不需要 */
  routeId?: string
  /** 手动加的检查备注，跟着这一步走 */
  note?: string
}

/** 单步模拟结果 */
export interface SimStepResult extends QueueStep {
  index: number
  status: 'ok' | 'blocked' | 'implicated' | 'skipped-state'
  /** blocked 时：缺哪些条件（人话） */
  missing: string[]
  /** implicated 时：被队列里哪一步（index）牵连 */
  causedByStep?: number
  /** 卡点部件 id（视图高亮用） */
  blockerIds: string[]
  /** 装回提前预警 */
  warnings: string[]
  detail: string
}

/** 整条队列的模拟结果 */
export interface SimulationResult {
  steps: SimStepResult[]
  /** 第一个卡住的位置，没有则为 -1 */
  firstBlocked: number
  /** 按顺序可以真正走通的步数（失败步之前、且状态正确的步） */
  feasiblePrefix: number
}

/** 实际执行历史里的一条（导出步骤单用） */
export interface HistoryEntry {
  seq: number
  kind: ActionKind
  partId: string
  partName: string
  routeId?: string
  routeLabel?: string
  note?: string
  at: number
}

/** 保存的草案 */
export interface Draft {
  id: string
  name: string
  cabinetId: string
  savedAt: number
  /** 保存时柜子的真实状态，回来时还原到「实际拆到的位置」 */
  partStates: Record<string, PartState>
  queue: QueueStep[]
  history: HistoryEntry[]
  mode: PracticeMode
}

export type PracticeMode = 'disassemble' | 'reassemble'
