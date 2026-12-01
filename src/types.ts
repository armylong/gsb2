/** 核对页领域模型 */

export type SiteId = 'A' | 'B'

/** 原始记录写法：朴素钟面 / 带偏移时间戳 / UTC 时间戳 */
export type RawNotation = 'naive-clock' | 'offset-timestamp' | 'utc-timestamp'

export interface StationEvent {
  id: string
  siteId: SiteId
  segmentId: string
  /** 原始日志中的行号（保留原记录顺序） */
  lineNo: number
  /** 原始记录文本，导出与展示都原样保留 */
  raw: string
  notation: RawNotation
  /** 朴素钟面记录解析出的日期时间（无时区） */
  wall?: import('./lib/time').WallParts
  /** 带时区时间戳解析出的绝对时刻（epoch ms） */
  explicitUtcMs?: number
  /** 带时区时间戳自带的偏移（分钟） */
  explicitOffsetMin?: number
  /** 观测事项（日志内容） */
  observation: string
}

export interface SiteConfig {
  id: SiteId
  shortName: string
  stationName: string
  logName: string
  /** 朴素钟面记录默认按哪个 IANA 时区解释（可在设置中修改） */
  defaultZone: string
  accent: string
}

export interface Segment {
  id: string
  title: string
  subtitle: string
  /** 时间轴定义域（epoch ms） */
  rangeStartMs: number
  rangeEndMs: number
  /** 本段涉及的换钟日期（用于计算缺口/重复区间） */
  transitionDates: Array<{ zone: string; year: number; month: number; day: number; label: string }>
}

export type CandidateKind =
  | 'explicit' // 记录本身带时区/UTC，唯一确定
  | 'single' // 朴素钟面，正常唯一映射
  | 'ambiguous-earlier' // 重复钟点的第一个候选（回拨前，通常夏令时）
  | 'ambiguous-later' // 重复钟点的第二个候选（回拨后，通常标准时）
  | 'correction' // 人工补正给出的绝对时刻

export interface TimeCandidate {
  key: string
  eventId: string
  utcMs: number
  /** 候选时刻在「站点解释时区」下的偏移 */
  offsetMin: number
  /** 候选时刻在站点解释时区下的钟面分量 */
  wall: import('./lib/time').WallParts
  zoneAbbr: string
  kind: CandidateKind
  /** 带偏移记录自带的偏移 */
  recordOffsetMin?: number
  /** 候选说明 */
  label: string
}

export type ResolutionStatus = 'ok' | 'ambiguous' | 'invalid'

export interface ResolvedEvent {
  event: StationEvent
  zone: string
  status: ResolutionStatus
  candidates: TimeCandidate[]
  /** invalid 时命中的跳时缺口 */
  gapSpan?: import('./lib/time').ClockSpan
  /** ambiguous 时命中的重复区间 */
  overlapSpan?: import('./lib/time').ClockSpan
  summary: string
}

/** 人工对事件的决定：选定重复候选 / 补正无效时间 */
export interface EventDecision {
  eventId: string
  type: 'choose' | 'correct'
  chosenCandidateKey?: string
  correctionUtcMs?: number
  correctionNote?: string
  decidedAt: string
  /** 做出决定时的时区设置指纹 */
  fingerprint: string
}

export type PairStatus = 'suggested' | 'confirmed' | 'rejected'

export interface PairState {
  pairId: string
  status: PairStatus
  decidedAt?: string
  fingerprint: string
  /** 确认时两侧的实际时刻，用于时区改动后比对 */
  aUtcMs: number
  bUtcMs: number
  /** 确认时的相隔分钟 */
  distanceMin: number
}

export interface Settings {
  zoneA: string
  zoneB: string
  /** 配对容差（分钟） */
  toleranceMin: number
  /** 显示时区：'UTC' | 'A' | 'B' 或具体 IANA */
  displayZone: string
}

export interface PairSuggestion {
  id: string
  segmentId: string
  aEventId: string
  bEventId: string
  aKey: string
  bKey: string
  aUtcMs: number
  bUtcMs: number
  distanceMin: number
  /** 该候选在容差内的配对数（用于「一个事件配到两条」提示） */
  aMatchCount: number
  bMatchCount: number
}
