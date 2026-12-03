// 交棒复核演练 —— 领域类型定义
// 所有坐标均为沿跑道方向的“米”，数值越大越靠跑向（前方）。
// 时间单位为秒；帧为等间隔采样（样例中每 0.2 秒一帧）。

/** 观察侧：跑道内侧 / 外侧 */
export type Side = 'inner' | 'outer'

/** 持棒状态：交棒人单持 / 两人共持 / 接棒人单持 / 棒离手（掉棒或已脱手） */
export type GripState = 'incoming' | 'joint' | 'outgoing' | 'loose'

/** 棒相对区域边线的关系（以棒的包围盒判定，棒有长度） */
export type ZoneRelation =
  | 'before' // 整体在区域入口之前
  | 'entering' // 棒身跨入口线
  | 'inside' // 整体在区域内
  | 'straddling-exit' // 棒身跨出口线（压线）
  | 'after' // 整体在区域出口之后

/** 关键事件类型：接棒人首次接触 / 两人共同持棒 / 交棒人完全松开 / 掉棒 */
export type EventKind = 'firstTouch' | 'jointHold' | 'fullRelease' | 'drop'

/** 单帧画面（虚构事实） */
export interface Frame {
  id: string
  /** 帧序号（从 0 开始） */
  index: number
  /** 采样时刻（秒） */
  t: number
  /** 交棒人（持棒跑来的一棒）位置 x（米，取身体中心） */
  incomingX: number
  /** 接棒人（等待起跑的下一棒）位置 x（米，取身体中心） */
  outgoingX: number
  /** 棒的前端（朝跑向的一端）位置 */
  batonFront: number
  /** 棒的后端位置（前端 − 棒长） */
  batonBack: number
  /** 该帧的持棒状态（上帝视角事实） */
  grip: GripState
  /** 该帧棒是否落地（掉棒） */
  dropped: boolean
  /** 两侧在该帧是否看得到关键动作；被挡住记 false */
  visibility: Record<Side, boolean>
  /** 可选：该帧的画面备注（虚构事实，用于教学讲解） */
  note?: string
}

/** 交接区域（虚构事实，每条跑道可不同） */
export interface ExchangeZone {
  /** 区域入口线（米） */
  start: number
  /** 区域出口线（米） */
  end: number
  /** 区域名称，如“20 米交接区” */
  label: string
}

/** 一次交接尝试（掉棒后重交则同一条跑道上有两次尝试） */
export interface HandoffAttempt {
  id: string
  /** 该次尝试覆盖的帧下标区间（闭区间） */
  frameRange: [number, number]
  /** 是否为掉棒后的重交 */
  isRetry: boolean
}

/** 一条跑道 = 一条独立的交接样例 */
export interface Lane {
  id: string
  /** 跑道号，用于画面标注 */
  laneNo: number
  /** 样例标题 */
  title: string
  /** 教学引子：为什么会产生争议 */
  story: string
  zone: ExchangeZone
  attempts: HandoffAttempt[]
  frames: Frame[]
}

/** 一堂课 = 两组场景，每组含若干跑道 */
export interface Scenario {
  id: string
  name: string
  description: string
  lanes: Lane[]
}

/** 课堂自定判定规则 */
export interface ClassRules {
  /** 完成判定依据：完全松开才算交上；false = 首次接触即算交上 */
  requireFullRelease: boolean
  /** 压线口径：true = 棒身必须整体在线内（严格）；false = 棒的任一部分在线内即可（宽松） */
  strictLine: boolean
  /** 掉棒后允许原地拾起重交，不直接判犯规 */
  allowRetryAfterDrop: boolean
}

/** 人工观察记录（学生/教师补录的一条证据） */
export interface Observation {
  id: string
  /** 观察来自哪一侧 */
  side: Side
  /** 补录时所在帧 */
  frameIndex: number
  /** 约束的事件类型；null = 纯文字备注，不约束结论 */
  event: EventKind | null
  /** 约束方式：把事件钉在本帧 / 限定在两帧之间 / 仅文字 */
  mode: 'pin' | 'bracket' | 'note'
  /** bracket 模式的另一帧下标 */
  bracketEnd?: number
  /** 文字内容 */
  text: string
  createdAt: number
}

/** 事件的时间不确定区间（基于前后帧推出） */
export interface EventInterval {
  kind: EventKind
  /** 最早可能发生的帧下标（区间闭） */
  earliest: number
  /** 最晚可能发生的帧下标（区间闭） */
  latest: number
  /** 被人工观察钉住的帧下标（若有） */
  pinnedFrame?: number
  /** 事件发生时棒相对边线的关系（逐可能帧给出） */
  relations: { frameIndex: number; relation: ZoneRelation }[]
}

/** 一次尝试的判定结论 */
export interface Verdict {
  attemptId: string
  /** 判定状态 */
  status: 'valid' | 'foul' | 'dropped' | 'pending'
  label: string
  reason: string
}

/** 某一侧在某一帧的主张（由该侧可见画面推出） */
export interface SideClaim {
  side: Side
  frameIndex: number
  visible: boolean
  /** 该侧在该帧能看到的持棒状态；不可见为 null */
  grip: GripState | null
  /** 该侧基于画面给出的一句话主张 */
  claim: string
}
