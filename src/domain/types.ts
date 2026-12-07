/** 领域类型定义 —— 与 Vue 解耦, 可独立单测 */

/** 片段类型: 数字(保留前导零原文) / 空格(中间空格原样保留) / 文本(中文、字母等逐字成片) */
export type TokenKind = 'num' | 'space' | 'text'

export interface Token {
  kind: TokenKind
  /** 原始字面, 例如 '02'、' '、'R'、'修' */
  raw: string
  /** num 片段的数值; 其余类型为 null */
  num: number | null
}

export interface Item {
  /** 稳定身份, 更名后仍可对应 */
  id: string
  /** 编号原文, 例如 'R02'、'R 10'、'R2修订' */
  code: string
  /** 短标签 */
  label: string
  /** 录入顺序(从 0 开始) */
  entryIndex: number
}

/** 规则匹配方式 */
export type RuleKind = 'prefix' | 'suffix' | 'exact' | 'missing-number'

export interface PriorityRule {
  id: string
  kind: RuleKind
  /** prefix/exact 时匹配的字面(可含中文, 如 '修订'、'附'); missing-number 时忽略 */
  pattern: string
  /** 优先级, 数字越小越靠前; 未命中规则的条目默认 1000 */
  rank: number
}

/** 等值(比较结果为 0)时的策略 */
export type TiePolicy = 'stable' | 'continue'

export type CompareMode = 'literal' | 'numeric' | 'custom'

export interface SortConfig {
  /** 两列各自使用的比较方式 */
  left: CompareMode
  right: CompareMode
  /** 自定义优先词规则 */
  rules: PriorityRule[]
  /** 等值策略: stable = 保持录入顺序; continue = 继续比后面的片段 */
  tiePolicy: TiePolicy
}

export interface RankedItem extends Item {
  tokens: Token[]
  /** 在某一列中的位次(从 0 开始) */
  position: number
  /** 相对录入顺序移动的距离: 位次 - 录入位次, 负为前移 */
  move: number
}

/** 人工录入的先后关系: before 应排在 after 之前 */
export interface Relation {
  id: string
  beforeCode: string
  afterCode: string
}

export interface RelationCheck {
  relations: Relation[]
  /** 是否存在矛盾(有向图有环) */
  hasCycle: boolean
  /** 最短矛盾环上的编号(按环顺序, 首尾不重复) */
  shortestCycle: string[]
  /** 无矛盾时为满足关系约束的条目 id 顺序; 有矛盾时为 null */
  constrainedOrder: string[] | null
  /** 每条关系是否被当前约束序满足; 有环时全为 false */
  satisfied: Record<string, boolean>
}

/** 固定下来的版本快照 */
export interface PinnedVersion {
  id: string
  name: string
  createdAt: string
  mode: CompareMode
  tiePolicy: TiePolicy
  rules: PriorityRule[]
  relations: Relation[]
  /** 快照时的最终次序(条目 id) */
  order: string[]
  /** 快照时的编号/标签, 用于更名后对照 */
  snapshot: Record<string, { code: string; label: string; entryIndex: number }>
  note: string
}

/** 两项首次分歧的解释 */
export interface DiffExplanation {
  aId: string
  bId: string
  aTokens: Token[]
  bTokens: Token[]
  /** 第一个有区别的片段下标; 完全等值时为 -1 */
  firstDiffIndex: number
  mode: CompareMode
  /** 人话解释, 逐段给出 */
  lines: string[]
  /** 比较结论: a 在前 / b 在前 / 等值 */
  result: 'a-first' | 'b-first' | 'equal'
}
