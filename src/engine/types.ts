/** 通配替换引擎的公共类型 */

export interface RuleError {
  /** 面向用户的错误说明 */
  message: string
  /** 出错字符在输入串中的下标；无法定位时为 -1 */
  index: number
}

export interface CapturedGroup {
  /** 分组序号，从 1 开始 */
  index: number
  text: string
  start: number
  end: number
}

export interface RawMatch {
  start: number
  end: number
  text: string
  groups: CapturedGroup[]
  zeroLength: boolean
}

export interface CompiledPattern {
  source: string
  groupCount: number
  /** 带 sticky(y) + hasIndices(d) 标志，扫描时通过 lastIndex 指定起点 */
  regex: RegExp
}

export interface ReplacementToken {
  kind: 'literal' | 'group'
  /** literal 时为字面文本；group 时为分组序号，0 表示整段命中 */
  value: string
  group?: number
  /** 该 token 在替换文案中的起始下标（用于定位错误/提示） */
  index: number
  length: number
}

export interface CompiledReplacement {
  tokens: ReplacementToken[]
}

export interface Match extends RawMatch {
  /** 渲染用唯一标识（规则 + 展签 + 扫描序号），每次扫描都可能变化 */
  id: string
  /** 勾选身份：仅由命中内容与代入结果决定，前缀增删文字时保持稳定 */
  stableId: string
  ruleId: string
  labelId: string
  /** 按替换文案实际代入后的结果 */
  replacement: string
  /** 被更早规则的命中压住（重叠）时为 true，不可勾选、不会被替换 */
  blocked: boolean
  blockedByRuleId?: string
}

export function isRuleError<T>(v: RuleError | T): v is RuleError {
  return typeof v === 'object' && v !== null && 'message' in v && 'index' in v
}
