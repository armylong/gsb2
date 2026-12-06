// 读谱核对页的核心数据模型。
// 所有小节与记号都用稳定 id 互相引用：移动 / 重排小节只改数组顺序，
// 记号与展开结果始终跟着原小节走。

export type MeasureId = string

/** 一排编号小卡片中的一个小节。label 是卡片上的稳定编号，不随位置变化。 */
export interface Measure {
  id: MeasureId
  label: string
}

/** 无换结尾的简单反复：从 startId 走到 endId，跳回 startId 再走一遍。 */
export interface RepeatMark {
  id: string
  kind: 'repeat'
  name: string
  startId: MeasureId
  endId: MeasureId
}

/**
 * 两遍换结尾（voltta）：
 * 第一遍走 [start, firstStart..firstEnd]，在 firstEnd（反复点）跳回 start；
 * 第二遍只走共同段 [start .. firstStart 前一节]，跳过第一房，
 * 直接走第二房 [secondStart..secondEnd]。
 * 按乐谱排版，firstEnd 与 secondStart 在当前小节顺序中必须紧邻。
 */
export interface VoltaMark {
  id: string
  kind: 'volta'
  name: string
  startId: MeasureId
  firstStartId: MeasureId
  firstEndId: MeasureId
  secondStartId: MeasureId
  secondEndId: MeasureId
}

export type Mark = RepeatMark | VoltaMark

/** 某个展开位置所处的反复上下文快照（用于“当前是第几遍 / 第几圈”）。 */
export type FramePhase = 'body' | 'first' | 'second'

export interface FrameSnap {
  markId: string
  kind: 'repeat' | 'volta'
  name: string
  /** simple repeat：圈次 1..total；volta：遍次 1..total */
  pass: number
  total: number
  phase?: FramePhase
}

export type TransitionKind =
  | 'start' // 全曲起点
  | 'linear' // 顺读到下一小节
  | 'repeat-jump' // 简单反复终点 → 起点
  | 'volta-jump' // 第一房结尾 → 反复起点（进入第二遍）
  | 'volta-skip' // 第二遍跳过第一房 → 第二房起点

export interface Transition {
  kind: TransitionKind
  /** 给人看的完整说明（中文） */
  text: string
  markId?: string
  fromMeasureId?: MeasureId
  toMeasureId?: MeasureId
  /** 跳转来源所在的展开位置（1-based） */
  fromPos?: number
  /** 跳转到达所在的展开位置（1-based，即携带该 entry 的 step.pos） */
  toPos?: number
}

/** 展开条中的一个独立位置：同一小节读多次时，每次都是一条独立 Step。 */
export interface Step {
  pos: number
  measureId: MeasureId
  /** 冗余保存当时的小节编号，便于打印与展示 */
  label: string
  frames: FrameSnap[]
  /** 进入本位置时发生了什么（起点 / 顺读 / 各类跳转） */
  entry: Transition
}

export interface Expansion {
  steps: Step[]
  /** 每个原谱小节在展开序列中出现的全部位置 */
  positionsByMeasure: Record<MeasureId, number[]>
  /** 所有“跳转类”进入边，按演奏顺序排列 */
  jumpEntries: Array<{ pos: number; entry: Transition }>
}

export type IssueCode =
  | 'missing-target'
  | 'order-cross'
  | 'ending-overlap'
  | 'interval-overlap'
  | 'duplicate-start'
  | 'nesting-conflict'
  | 'ending-gap'
  | 'empty-body'

export interface Issue {
  key: string
  severity: 'error' | 'warning'
  markId?: string
  markName?: string
  code: IssueCode
  message: string
}

/** 新建记号时，在谱面上逐角色点选的会话状态。 */
export interface PickerSession {
  mode: 'repeat' | 'volta'
  /** 下一个要填的角色在 roles 中的下标 */
  step: number
  draft: Partial<Record<string, MeasureId>>
  error?: string
}
