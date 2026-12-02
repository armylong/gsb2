/**
 * 领域模型：钻孔取芯记录与岩芯箱。
 * 深度一律为钻孔深度（米），数值越大越深；区间统一用 [from(浅端), to(深端)]。
 */

/** 一段已知位置的空段（缺段）：该深度区间内没有取回实物，位置由记录确定 */
export interface CoreGap {
  id: string
  /** 浅端深度 */
  from: number
  /** 深端深度 */
  to: number
  /** 备注，如「烧钻磨损」 */
  note?: string
}

/** 一段实物岩芯（或补取芯） */
export interface CoreSegment {
  id: string
  /** 所属取芯回次 */
  runId: string
  /** 浅端深度 */
  from: number
  /** 深端深度 */
  to: number
  /** 原取芯 false；补取芯 true */
  isReplacement: boolean
  /** 所在箱号 */
  boxId: string
  /** 装入序号（从 1 开始，箱内按装入顺序记录） */
  cellIndex: number
  note?: string
}

/** 一次钻进（回次）。钻进区间 [from,to] 与实际取回的实物可以不一致 */
export interface CoreRun {
  id: string
  name: string
  /** 本次钻达的浅端 */
  from: number
  /** 本次钻达的深端 */
  to: number
  /** 位置已知的缺段 */
  gaps: CoreGap[]
  /** 有缺失但缺段位置未知：只标注「本回次内有缺失」，不猜测位置 */
  unknownLoss: boolean
  note?: string
}

/** 岩芯箱。cells 为装入顺序；direction 决定视觉上从哪边排 */
export interface CoreBox {
  id: string
  name: string
  capacity: number
  /** ltr = 装入顺序从左往右；rtl = 从右往左 */
  direction: 'ltr' | 'rtl'
}

/** 标记种类：定位点 / 跨箱区间 */
export type MarkerKind = 'locator' | 'span'

export interface CoreMarker {
  id: string
  kind: MarkerKind
  label: string
  /** locator 用单个深度；span 用区间 */
  from: number
  to: number
  /** 创建时解析到的箱号集合快照，用于更正后判定是否失效 */
  boxSnapshot: string[]
  /** 创建时该标记深度覆盖到的实物段集合快照 */
  segSnapshot: string[]
  /** 创建时覆盖到的实物总长度（米），用于发现同段缩短/拉长 */
  coverageSnapshot: number
  /** 更正后重算的状态 */
  status: 'ok' | 'uncertain' | 'invalid'
  /** 失效/不确定原因 */
  reason?: string
  createdAt: number
}

/** 更正记录（支持撤销查看，也用于持久化） */
export interface Correction {
  id: string
  at: number
  description: string
}

export interface Dataset {
  runs: CoreRun[]
  segments: CoreSegment[]
  boxes: CoreBox[]
}

export interface PersistState {
  version: number
  runs: CoreRun[]
  segments: CoreSegment[]
  boxes: CoreBox[]
  markers: CoreMarker[]
  corrections: Correction[]
  lastQuery: { from: number; to: number } | null
}
