// 数据模型：字体（自定义字宽+轮廓）、分组、组规则、单独规则、版本

export interface LetterDef {
  ch: string
  /** 字宽（单位：轮廓格子=10，字身高度=70） */
  advance: number
  /** 轮廓：7 行字符串，'#' 为实、'.' 或空为虚，每格 10 单位 */
  rows: string[]
}

export type FontDef = LetterDef[]

export interface GroupDef {
  id: string
  name: string
  /** 组内字母，如 "AVWY" */
  chars: string
}

/** 组与组之间的默认字距：前字组 → 后字组 */
export interface GroupRule {
  id: string
  leftGroupId: string
  rightGroupId: string
  value: number
}

/** 单独一对字的覆盖规则。存在即生效，value 为 0 也算明确覆盖 */
export interface PairOverride {
  id: string
  left: string
  right: string
  value: number
}

export interface RuleSet {
  leftGroups: GroupDef[]
  rightGroups: GroupDef[]
  groupRules: GroupRule[]
  pairOverrides: PairOverride[]
}

export type VersionKey = 'A' | 'B'

export interface VersionState {
  /** 正在编辑的规则（可能存在未解决的组冲突） */
  rules: RuleSet
  /** 最近一次无冲突的可用结果，冲突时校样沿用它 */
  lastGood: RuleSet
}

export interface Doc {
  font: FontDef
  text: string
  activeVersion: VersionKey
  versions: Record<VersionKey, VersionState>
}

let counter = 0
export function uid(): string {
  counter += 1
  return `id${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`
}
