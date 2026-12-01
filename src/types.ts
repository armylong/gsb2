// 公交车费演习 —— 领域模型类型定义

/** 记录类型：上车记录 / 下车记录 / 刷卡记录 */
export type RecordKind = 'board' | 'alight' | 'swipe'

/** 端点方向：in=上车端，out=下车端 */
export type Phase = 'in' | 'out'

export type FareMode = 'zone' | 'flat'

export interface StopDef {
  id: string
  name: string
  /** 分区编号（仅分区计价线路使用，从 1 开始连续编号） */
  zone: number
}

export interface LineDef {
  id: string
  /** 线路号，如 101 */
  code: string
  /** 线路名，如 青岚环线 */
  name: string
  /** 完整展示名 */
  fullName: string
  fareMode: FareMode
  /** 一票制票价（元） */
  flatFare?: number
  /** 分区计价表：跨越分区数 -> 票价（元） */
  zoneFareTable?: Record<number, number>
  /** 是否参与换乘优惠 */
  participatesTransfer: boolean
  /** 主题色（CSS 颜色） */
  accent: string
  /** 浅色底 */
  accentSoft: string
  stops: StopDef[]
  ruleNote: string
}

/** 一条原始观测记录（上车 / 下车 / 刷卡） */
export interface RawRecord {
  id: string
  cardId: string
  /** 本地时间，格式 YYYY-MM-DDTHH:mm:ss（按本地时区解释） */
  time: string
  lineId: string
  stopId: string
  kind: RecordKind
  /** board/alight 固定方向；swipe 由用户选择上车刷卡或下车刷卡 */
  phase: Phase
  /** 同一时刻记录的手动排序键，越小越靠前；缺省取 seq */
  tieOrder?: number
  /** 录入顺序号，用于同时刻记录的默认先后 */
  seq: number
  source: 'vehicle' | 'card' | 'manual'
  note?: string
}

/** 运营商模拟账单中的一笔扣款流水 */
export interface BillItem {
  id: string
  cardId: string
  /** 账单流水号 */
  txnNo: string
  time: string
  lineId: string
  /** 账单金额（元） */
  amount: number
  /** 账单声称依据的原始记录 id */
  refRecordId?: string
  memo?: string
}

export type GuideActionType =
  | { type: 'add-alight'; recordId: string; suggestedTime?: string; suggestedStopId?: string }
  | { type: 'edit-record'; recordId: string; patch: Partial<Pick<RawRecord, 'time' | 'stopId' | 'lineId'>>; hint: string }
  | { type: 'locate-ride'; rideStartRecordId: string }
  | { type: 'locate-record'; recordId: string }
  | { type: 'scroll-reconcile' }
  | { type: 'scroll-records' }

export interface GuideStep {
  id: string
  title: string
  detail: string
  action?: GuideActionType
  /** 完成判据（由 store 计算后填充 key） */
  doneCheck?: 'record-time' | 'record-resolved' | 'tie-touched' | 'always'
  checkTargetId?: string
  checkValue?: string
}

export interface Scenario {
  id: string
  name: string
  tagline: string
  description: string
  cardId: string
  records: RawRecord[]
  bills: BillItem[]
  guide: GuideStep[]
  /** 教学要点标签 */
  highlights: string[]
}

// ---------- 引擎输出 ----------

export type ClauseOutcome = 'applied' | 'denied' | 'info'

export interface ConditionCheck {
  key: string
  label: string
  passed: boolean | null // null = 不适用/信息项
  detail: string
}

export interface ClauseTrace {
  clauseId: string
  title: string
  outcome: ClauseOutcome
  /** 该条款对本程金额的影响（元，负数为减收） */
  amountEffect: number
  summary: string
  checks: ConditionCheck[]
}

export interface RideCharge {
  /** 行程 id（以起始记录 id 稳定生成，便于编辑前后 diff） */
  rideId: string
  chargeId: string
  cardId: string
  /** 归账日（上车时间的本地日期 YYYY-MM-DD） */
  day: string
  lineId: string
  lineCode: string
  lineName: string
  lineAccent: string
  lineAccentSoft: string
  boardStopId: string
  alightStopId: string
  boardStopName: string
  alightStopName: string
  boardZone: number
  alightZone: number
  zoneDiff: number
  segmentLabel: string
  boardTime: string
  alightTime: string
  durationSec: number
  startRecordId: string
  endRecordId: string
  /** 基础票价 */
  baseFare: number
  /** 换乘优惠减免（正数表示减免额） */
  transferReduction: number
  /** 封顶调整（负数） */
  capAdjustment: number
  /** 最终应收 */
  finalAmount: number
  /** 本程命中/评估过的条款 */
  clauses: ClauseTrace[]
  /** 换乘锚点行程 id（若有） */
  transferAnchorRideId?: string
  /** 中间插入的普通线路行程 id */
  interveningOrdinaryRideIds: string[]
}

export type PendingReason =
  | 'missing-alight'
  | 'missing-board'
  | 'unpaired-out'
  | 'line-mismatch'

export interface PendingItem {
  key: string
  recordId: string
  cardId: string
  time: string
  lineId: string
  lineCode: string
  stopId: string
  stopName: string
  kind: RecordKind
  phase: Phase
  reason: PendingReason
  message: string
  /** 关联的起始记录（如未闭合的上车记录） */
  relatedRecordId?: string
}

export interface DayBucket {
  day: string
  cardId: string
  cap: number
  rideIds: string[]
  /** 当日各程最终应收合计 */
  totalCharged: number
  /** 是否有行程触发封顶 */
  capTriggered: boolean
}

export interface IntegrityIssue {
  level: 'error' | 'warn' | 'ok'
  message: string
}

export interface EngineResult {
  cardId: string
  charges: RideCharge[]
  pending: PendingItem[]
  days: DayBucket[]
  totalConfirmed: number
  /** 每条原始记录的使用情况：一条记录最多属于一个行程 */
  recordUsage: Record<string, { rideId?: string; role: string }>
  integrity: IntegrityIssue[]
  /** 同一时间戳的记录分组 */
  tieGroups: { time: string; recordIds: string[] }[]
  recordCount: number
}

// ---------- 编辑预览 diff ----------

export interface FieldChange {
  label: string
  before: string
  after: string
  tone: 'up' | 'down' | 'info'
}

export interface ChargeDiff {
  rideId: string
  chargeId: string
  kind: 'new' | 'removed' | 'changed' | 'same'
  segmentLabel: string
  lineCode: string
  beforeAmount?: number
  afterAmount?: number
  changes: FieldChange[]
}

export interface ResultDiff {
  chargeDiffs: ChargeDiff[]
  newPending: PendingItem[]
  resolvedPending: PendingItem[]
  totalBefore: number
  totalAfter: number
  pendingCountBefore: number
  pendingCountAfter: number
  hasAnyChange: boolean
}

// ---------- 对账 ----------

export type ReconcileStatus =
  | 'match'
  | 'overcharge'
  | 'undercharge'
  | 'duplicate'
  | 'missing-bill'
  | 'pending-ref'

export interface BillMatch {
  bill: BillItem
  matchedRideId?: string
}

export interface ReconcileRow {
  ride: RideCharge
  bills: BillItem[]
  billedTotal: number
  /** 同一 refRecordId 被多笔账单引用时的重复标记 */
  duplicateRefs: string[]
  status: ReconcileStatus
  diff: number // 账单合计 - 应收
}

export interface ReconcileResult {
  rows: ReconcileRow[]
  /** 未能匹配到已确认行程的账单 */
  unmatchedBills: { bill: BillItem; reason: string }[]
  /** 被多笔账单引用的原始记录 */
  duplicateRefGroups: { refRecordId: string; billIds: string[]; amounts: number[] }[]
  confirmedTotal: number
  billedTotal: number
  billCount: number
  pendingCount: number
  discrepancy: number
}

// ---------- 工作区历史 ----------

export interface Snapshot {
  label: string
  at: number
  records: RawRecord[]
  bills: BillItem[]
}

export interface EditorDraft {
  mode: 'create-alight' | 'edit-record' | 'create-record'
  /** 编辑目标记录 id（edit-record 时存在） */
  recordId?: string
  cardId: string
  kind: RecordKind
  phase: Phase
  time: string
  lineId: string
  stopId: string
  note: string
}
