/** 原子计数表：元素符号 -> 该分子中该元素的原子个数 */
export type AtomMap = Record<string, number>

/** 渲染用的词法片段 */
export interface FormulaToken {
  /** element=元素符号, subscript=下标数字, paren=括号, text=无法解析的剩余文本 */
  kind: 'element' | 'subscript' | 'paren' | 'text'
  text: string
  /** 在原始输入字符串中的位置 */
  index: number
}

export interface FormulaError {
  /** 错误起点（基于原始字符串下标） */
  index: number
  /** 错误占用的长度，便于高亮整段 */
  length: number
  message: string
}

export interface ParsedFormula {
  /** 原始输入 */
  raw: string
  /** 是否完整且语法正确 */
  ok: boolean
  /** 已解析部分累计的原子数（式子写到一半时也能用于右侧统计） */
  atoms: AtomMap
  tokens: FormulaToken[]
  error: FormulaError | null
}

/** 反应式中的一项（一个分子式 + 一个系数） */
export interface EquationTerm {
  id: string
  /** 分子式原文，例如 "H2O"、"Ca(OH)2" */
  formula: string
  /** 系数；null 表示学生还没填 */
  coefficient: number | null
  /** 教师锁定的提示系数；未锁定为 false */
  locked: boolean
}

export type Side = 'left' | 'right'

export interface EquationState {
  id: string
  title: string
  left: EquationTerm[]
  right: EquationTerm[]
  /** 学生试数允许的系数上限 */
  maxCoefficient: number
}

/** 只读视图（store 用 readonly 暴露），化学计算只需要读 */
export type ReadonlyEquationState = Readonly<
  Omit<EquationState, 'left' | 'right'> & {
    left: readonly Readonly<EquationTerm>[]
    right: readonly Readonly<EquationTerm>[]
  }
>

/** 每个元素在某一项中的贡献 */
export interface ElementContribution {
  termId: string
  side: Side
  formula: string
  /** 该分子内该元素的原子数 */
  perMolecule: number
  /** 系数；未填为 null */
  coefficient: number | null
  /** perMolecule * coefficient；系数未填为 null */
  total: number | null
}

export interface ElementTally {
  element: string
  leftTotal: number | null
  rightTotal: number | null
  balanced: boolean
  leftContribs: ElementContribution[]
  rightContribs: ElementContribution[]
}

export interface TallyResult {
  /** 按元素首次出现顺序排列 */
  elements: string[]
  rows: Record<string, ElementTally>
  /** 任一元素两边相等，且不存在未填系数 / 解析失败项 */
  fullyBalanced: boolean
  /** 参与统计的项里是否存在未完成（未填系数或分子式有误）的项 */
  hasIncomplete: boolean
}

export interface SolutionResult {
  /** 在当前系数上限内找到的互质整数解（去重、去掉成比例重复） */
  solutions: number[][]
  /** 搜索是否因预算/上限被截断 */
  truncated: boolean
}
