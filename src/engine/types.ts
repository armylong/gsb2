/**
 * 针织图解领域模型
 *
 * 图解由若干「行」组成, 每行:
 *   edge 个边针(左右各一份, 永远只算一遍, 不参与花样重复)
 *   repeat 份 motif(花样主体), motif 里放记号
 *
 * 记号规则:
 *   consumes = 这一格要吃掉行前的几针
 *   produces = 这一格行后变成几针
 * 普通针 consumes/produces 都是 1;
 * 「两针并一针」只占一格却消耗两针(DEC);
 * 「边上加一针」吃一针吐两针(INC)。
 */

/** 记号种类 */
export type StitchKind =
  | 'K' // 下针(普通针, 1 -> 1)
  | 'P' // 上针(普通针, 1 -> 1)
  | 'INC' // 加一针(1 -> 2)
  | 'DEC' // 两针并一针(2 -> 1, 只占一格)

/** 编织方向 */
export type KnitMode = 'flat' | 'circular'

/** 行的读法方向 */
export type ReadDir = 'ltr' | 'rtl'

/** 单个记号 */
export interface Stitch {
  kind: StitchKind
  /** 消耗行前针数 */
  consumes: number
  /** 产生行后针数 */
  produces: number
}

/** 花样行(原稿) */
export interface PatternRow {
  id: string
  /** 花样主体记号, 从左到右书写 */
  motif: Stitch[]
  /** 本行整段花样重复份数(可在试改里覆盖); 不填用文档级 repeat */
  repeatOverride?: number
}

/** 图解文档 */
export interface PatternDoc {
  id: string
  name: string
  mode: KnitMode
  /** 起针针数(第一行行前可用针数) */
  castOn: number
  /** 默认整段花样重复份数 */
  repeat: number
  /** 每侧边针数(左右各一份, 只算一遍) */
  edge: number
  rows: PatternRow[]
}

/** 展开后的一个格子(带定位信息) */
export interface Cell {
  /** 文档内全局唯一标识 */
  key: string
  /** 所在行序号(0 起) */
  rowIndex: number
  /** 段类型: 边针 / 花样第几份 */
  segment: 'edge' | number
  /** 段内序号 */
  indexInSegment: number
  /** 该行从左到右的格子序号(视觉序号, 0 起) */
  visualIndex: number
  stitch: Stitch
  /** 这一格在行前针数上占的起点(第几针开始吃), 1 起 */
  consumeStart: number
  /** consumeStart + consumes - 1 */
  consumeEnd: number
}

/** 展开后的一行 */
export interface ExpandedRow {
  rowIndex: number
  source: PatternRow
  /** 本行实际使用的重复份数 */
  repeat: number
  /** 读法方向 */
  dir: ReadDir
  /** 行前段是否有多余的针没被吃掉(上一行变宽) */
  slack: boolean
  /** 行前针数 */
  before: number
  /** 行后针数 */
  after: number
  /** 本行需要吃掉的针数 */
  needed: number
  /** 格子(视觉顺序, 从左到右) */
  cells: Cell[]
  /** 每个花样重复段的诊断结果, 边针不在此列 */
  segmentIssues: SegmentIssue[]
  /** 行级诊断 */
  issues: RowIssue[]
}

export interface SegmentIssue {
  /** 第几份花样(0 起) */
  segment: number
  /** 这一份在行前需要从第几针开始吃(1 起), 塞不下时为 -1 */
  startNeedle: number
  /** 这一份需要的针数 */
  needed: number
  /** 塞不下: 缺几针 */
  missing: number
  overflow: boolean
}

export interface RowIssue {
  level: 'error' | 'warning'
  code: 'overflow' | 'slack' | 'caston-mismatch'
  message: string
}

/** 走行器位置 */
export interface WalkerPosition {
  /** 走到第几行(0 起) */
  rowIndex: number
  /** 该行已经吃掉的针数(按读法方向累计) */
  consumed: number
}

/** 织作进度(中途记到哪行哪针) */
export interface KnitProgress {
  /** 已织完的最后一行; -1 表示还没开始 */
  rowIndex: number
  /** 在该行已吃掉的针数; 行织完时等于该行 needed */
  consumed: number
}

/** 一份试改 */
export interface TrialEdit {
  /** 被改行 id */
  rowId: string
  repeat?: number
  motif?: Stitch[]
}
