/** 一个花组：同一品种/同一种植批次，覆盖花坛里相邻的若干格 */
export interface FlowerGroup {
  id: string
  /** 花组名称，如「郁金香·早花」 */
  name: string
  /** 品种键，迟开模拟按品种给统一偏移 */
  variety: string
  /** 展示色（同时也是时间条/格子的身份色） */
  color: string
  /** 预计开始日 ISO yyyy-mm-dd（当天算第 1 个花期日） */
  start: string
  /** 持续天数（半开区间 [start, start+duration)） */
  duration: number
  /** 覆盖的起始格下标（0 基） */
  cellStart: number
  /** 覆盖相邻格数 */
  cover: number
  /** 固定不变的花组：整体迟开模拟时不跟着偏移 */
  fixed: boolean
}

export interface Season {
  start: string
  end: string
}

export interface SamplePlan {
  id: string
  name: string
  tagline: string
  season: Season
  cellCount: number
  /** 固定留白格下标（1~2 格） */
  reserved: number[]
  groups: FlowerGroup[]
  /** 每个品种在「整体迟开模拟」里的默认偏移天数 */
  offsets: Record<string, number>
}

/** 视图模式：当前试法 / 迟开模拟 / 并排对比 */
export type ViewMode = 'plan' | 'sim' | 'compare'

/** 空档分析基准来源 */
export type GapSource = 'plan' | 'sim'

/**
 * 空档类型：
 * - reserved  预留固定留白格，本来就打算空着
 * - bridge    两茬花之间、两边都有花，本来应该续上
 * - head      季节开头、第一茬之前
 * - tail      季节末尾、最后一茬之后
 * - unplanted 整季没有任何花覆盖的格
 */
export type GapKind = 'reserved' | 'bridge' | 'head' | 'tail' | 'unplanted'

export interface GapSegment {
  id: string
  cell: number
  /** 空档首日（日序，含） */
  startOrd: number
  /** 空档末日（日序，含） */
  endOrd: number
  days: number
  kind: GapKind
  /** 空档紧左侧（结束于空档起点）的有效花组 */
  leftId?: string
  /** 空档紧右侧（开始于空档终点次日）的有效花组 */
  rightId?: string
}

export interface SelectedGapRef {
  source: GapSource
  cell: number
  startOrd: number
  endOrd: number
}

export interface FixPreview {
  source: GapSource
  groupId: string
  /** 相对有效开始日的平移天数（正=推后，负=提前） */
  delta: number
}

export interface GapFilters {
  cell: number | 'all'
  from: string
  to: string
  kinds: GapKind[]
  minDays: number
}

export interface SavedTrial {
  version: number
  sampleId: string
  savedAt: string
  draft: {
    groups: FlowerGroup[]
    reserved: number[]
    offsets: Record<string, number>
  }
}
