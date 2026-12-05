// 拓印工序回报 —— 核心数据模型

/** 工序键 */
export type ProcessKey =
  | 'prep' // 选石洗碑
  | 'paper' // 润碑上纸
  | 'brush' // 刷纸排气
  | 'beat' // 捶打入字
  | 'ink' // 扑墨上墨
  | 'rub' // 匀墨拓印
  | 'lift' // 揭纸
  | 'check' // 验款收尾

export type EventStatus = 'ok' | 'warn' | 'error'

/** 可更正的事实项（数值/结论） */
export interface Fact {
  key: string
  label: string
  value: string
  corrected?: boolean
}

/** 一次字段级变更 */
export interface Change {
  field: string
  label: string
  before: string
  after: string
}

/** 一次更正记录（保留变更前后） */
export interface Revision {
  id: string
  /** 更正到达时间（虚构时间线毫秒） */
  at: number
  reason: string
  changes: Change[]
}

/** 一条工序事件 */
export interface ProcessEvent {
  id: string
  /** 批次名，如「批次 07『松烟初墨』」 */
  batchName: string
  batchIndex: number
  process: ProcessKey
  /** 发生时间（虚构时间线） */
  occurredAt: number
  /** 到达时间（虚构时间线） */
  arrivedAt: number
  /** 到达顺序号（引擎送达顺序，用于同刻排序） */
  arriveSeq: number
  title: string
  summary: string
  detail: string
  operator: string
  station: string
  status: EventStatus
  facts: Fact[]
  /** 迟到补到：按发生时刻插回 */
  late: boolean
  lateGapMin?: number
  revisions: Revision[]
}

export type CorrectionField = 'fact' | 'summary' | 'detail'

/** 更正脚本描述 */
export interface CorrectionSpec {
  /** 指定事件 id；缺省/为占位时由 UI 解析“当前已展开条目” */
  targetId?: string
  field: CorrectionField
  /** field==='fact' 时匹配的 fact.key */
  factKey?: string
  after: string
  reason: string
  at: number
  /** 脚本锚点不在展开状态时，是否由界面锚定展开后再更正（样例二） */
  autoExpand?: boolean
}

/** 回放脚本的一个提示节拍 */
export type Cue =
  | {
      kind: 'deliver'
      /** 距上一节拍的虚拟毫秒 */
      delay: number
      events: ProcessEvent[]
    }
  | {
      kind: 'gate'
      delay: number
      gate: 'mid-scroll'
      hint: string
    }
  | {
      kind: 'correct'
      delay: number
      spec: CorrectionSpec
    }

export interface Scenario {
  id: string
  name: string
  shortName: string
  tagline: string
  description: string
  /** 脚本总虚拟时长（不含 gate 等待） */
  cues: Cue[]
  /** 脚本中事件总数 */
  eventCount: number
  /** 脚本中补到条目数 */
  lateCount: number
  /** 更正次数 */
  correctionCount: number
}

export type EngineStatus = 'idle' | 'running' | 'paused' | 'finished'
