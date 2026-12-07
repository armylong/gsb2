// 领域模型类型：校准对时组、原始信号、配对、版本、固定快照。

export type ClockId = 'A' | 'B'

export const CLOCK_IDS: ClockId[] = ['A', 'B']

export const CLOCK_META: Record<ClockId, { name: string; short: string; colorVar: string; laneLabel: string }> = {
  A: { name: '练习钟 A', short: '钟 A', colorVar: '--series-a', laneLabel: '钟 A · 快' },
  B: { name: '练习钟 B', short: '钟 B', colorVar: '--series-b', laneLabel: '钟 B · 慢' },
}

/** 一组「同一时刻」的对照读数：参考钟时刻 + 两块练习钟各自的盘面读数（可缺测）。 */
export interface CalibGroup {
  id: string
  /** 共同参考时间（当天秒数）。 */
  refTime: number
  /** 钟 A 当时的盘面读数（当天秒数）；null 表示该钟这次没记下。 */
  aReading: number | null
  bReading: number | null
  note?: string
}

export type CalibIssueKind = 'inversion' | 'equal-reading'

export interface CalibIssue {
  clock: ClockId
  kind: CalibIssueKind
  /** 涉及的两个对时组 id（倒挂的两项 / 同读数的两项）。 */
  groupIds: [string, string]
  message: string
}

/** 一次校准编辑后的不可变版本，用于「上一版换算」对照。 */
export interface CalibVersion {
  id: string
  seq: number
  label: string
  createdAt: number
  groups: CalibGroup[]
  consistent: boolean
  issues: CalibIssue[]
}

/** 样例信号上的注入标记，仅用于样例说明与表格提示。 */
export type SampleTag = 'duplicate' | 'early-out' | 'late-out'

export interface RawEvent {
  id: string
  clock: ClockId
  /** 该钟盘面原始读数（当天秒数，可带小数）。 */
  reading: number
  /** 录入顺序（同钟内的上报序号）。 */
  seq: number
  sampleTag?: SampleTag
  note?: string
}

export type ConvKind = 'interp' | 'extrap' | 'none'

export interface Converted {
  eventId: string
  clock: ClockId
  /** 换算到共同参考时间后的位置（当天秒数）；无法换算时为 null。 */
  ref: number | null
  kind: ConvKind
  /** 使用的分段（读数区间 -> 参考区间），便于解释。 */
  segment?: {
    readingFrom: number
    readingTo: number
    refFrom: number
    refTo: number
  }
  /** 该段 dRef / dReading（钟面每秒对应多少参考秒）。 */
  slope?: number
}

export interface PairLink {
  id: string
  aId: string
  bId: string
  /** auto = 容差辅助生成的建议配对；manual = 人工选择。 */
  source: 'auto' | 'manual'
  /** 人工核对过（导出「经核对」清单的依据）。 */
  reviewed: boolean
  createdAt: number
}

/** 固定下来的旧时间线：位置在钉住时算好并存死，校准再改也不动。 */
export interface TimelineSnapshot {
  id: string
  label: string
  createdAt: number
  tolerance: number
  versionSeq: number
  /** 钉住时的校准组（只读存档）。 */
  groups: CalibGroup[]
  /** 每个事件钉住时的参考位置。 */
  positions: Record<string, number | null>
  kinds: Record<string, ConvKind>
  pairs: PairLink[]
  domain: [number, number]
}

export interface SampleConfig {
  seed: number
  rateA: number
  offsetA: number
  rateB: number
  offsetB: number
  injectMissA: boolean
  injectMissB: boolean
  injectDupA: boolean
  injectDupB: boolean
  jitter: number
}

export interface DisplacementNotice {
  id: string
  message: string
  freedEventIds: string[]
  removedPairIds: string[]
  at: number
}

export interface AppState {
  config: SampleConfig
  domain: [number, number]
  groups: CalibGroup[]
  versions: CalibVersion[]
  activeVersionId: string
  events: RawEvent[]
  pairs: PairLink[]
  tolerance: number
  selectedEventId: string | null
  selectedPairId: string | null
  snapshots: TimelineSnapshot[]
  overlaySnapshotIds: string[]
  theme: 'light' | 'dark'
  warpSpeed: number
  sampleNotes: string[]
  displacement: DisplacementNotice | null
  generatedAt: number
}
