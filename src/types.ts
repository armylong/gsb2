// 温程模拟的核心数据模型。
// 所有时间单位：分钟；所有温度单位：摄氏度（教学假数字）。

/** 段类型：升温 / 保温（停在原温度）/ 降温 */
export type SegmentKind = 'heat' | 'hold' | 'cool'

/**
 * 计时填写口径：
 * - duration：按目标时间（本段时长，分钟）填写，速率由温差/时长算出；
 * - rate：按每分钟变化量（℃/min，取绝对值）填写，时长由温差/速率算出。
 * 保温段只有 duration 一种口径。
 */
export type TimingMode = 'duration' | 'rate'

/**
 * 开始锚点：
 * - relative：跟在上一段完成之后算（链式衔接）；
 * - clock：必须在指定钟面时刻开始。clockMin 是相对于「计划起点当天 00:00」的分钟数，
 *   允许 >= 1440 表示跨到次日/第 N 天（如 1590 = 次日 01:30）。
 */
export type AnchorMode = 'relative' | 'clock'

export interface Segment {
  id: string
  /** 可选的段名，如「排湿」「高温保温」 */
  label: string
  kind: SegmentKind
  /** 本段终点温度（保温段即保温设定温度） */
  targetTemp: number
  timingMode: TimingMode
  /** timingMode=duration 时的填写值：目标时长（分钟） */
  minutes: number
  /** timingMode=rate 时的填写值：每分钟变化量（℃/min，正数） */
  rate: number
  anchorMode: AnchorMode
  /** anchorMode=clock 时的固定钟面（距起点当天 00:00 的分钟数，可跨日） */
  clockMin: number
}

export interface Plan {
  id: string
  name: string
  /** 计划起点的钟面（距当天 00:00 的分钟数，如 19:00 = 1140） */
  startClockMin: number
  /** 窑炉初始温度（如室温 20℃） */
  startTemp: number
  segments: Segment[]
}

export type ConflictKind =
  | 'clock-overrun' // 前段变长，越过固定钟面时刻
  | 'temp-break' // 温度接不上（保温温度与前段终点不一致等）
  | 'direction' // 类型与温度走向不一致
  | 'zero-duration' // 算出时长为 0
  | 'bad-clock' // 固定钟面早于计划起点

export interface Conflict {
  id: string
  segmentId: string
  kind: ConflictKind
  severity: 'error' | 'warning'
  /** 面向课堂的一句话说明 */
  message: string
  /** 固定锚点在「相对计划起点的经过分钟」坐标上的位置（用于画标记线） */
  atElapsed?: number
  expectedClockMin?: number
  actualStartClockMin?: number
  lateMin?: number
}

/** 钟面锚点前的等待/余量区间（固定时刻未到，链式前段先完成） */
export interface WaitItem {
  type: 'wait'
  id: string
  t0: number
  t1: number
  /** 等待期间保持的温度 */
  temp: number
  clockMin: number
}

export interface CompiledSegment {
  /** 判别字段：轨迹中的段项 */
  type: 'segment'
  seg: Segment
  index: number
  /** 相对计划起点的实际起止（经过分钟） */
  t0: number
  t1: number
  /** 实际钟面起止（startClockMin + t），可 > 1440 */
  clock0: number
  clock1: number
  /** 曲线实际绘制的起止温度 */
  tempIn: number
  tempOut: number
  /** 实际时长（分钟） */
  duration: number
  /** 实际带符号速率（℃/min；保温为 0） */
  effectiveRate: number
  /** 该段若为钟面锚点，其锚点经过坐标 */
  anchorElapsed?: number
  issues: Conflict[]
}

export type TrackItem = CompiledSegment | WaitItem

export interface CompiledPlan {
  plan: Plan
  items: TrackItem[]
  segments: CompiledSegment[]
  /** 整条计划实际总历时（分钟，不含…含全部段与等待） */
  totalMin: number
  /** 实际结束钟面（绝对分钟） */
  endClockMin: number
  /** 第一个降温段的实际开始经过时间（对照对齐锚点） */
  coolingStartElapsed: number | null
  conflicts: Conflict[]
  /** 没有 error 级冲突才算「一份算完的时间表」 */
  valid: boolean
}

export type AlignmentMode = 'start' | 'cooling'

export interface CursorReadout {
  t: number
  temp: number
  clockMin: number
  item: TrackItem | null
  segment: CompiledSegment | null
  progress: number
}

/** 删除中段时的一种衔接候选（对计划做一次具体变换后的结果） */
export interface ReconnectCandidate {
  key: string
  title: string
  description: string
  /** 应用该方案后的新计划（已删除目标段、调整过邻段） */
  plan: Plan
  /** 该候选编译结果 */
  compiled: CompiledPlan
  /** 与原计划相比，后续段实际开始钟面的最大偏移（分钟） */
  maxDownstreamShift: number
  hasConflict: boolean
  /** 该方案对衔接处做了什么 */
  mutationNote: string
}
