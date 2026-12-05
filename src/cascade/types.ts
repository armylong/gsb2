// 层叠练习台的核心数据模型。
// 同一份 RuleDef 既是右侧分析引擎的输入，也会被 buildStyleCss() 生成真实注入的 CSS。

/** 我们追踪的长手属性（前景 / 底色 / 边线的三个长手） */
export type LonghandProp =
  | 'color'
  | 'background-color'
  | 'border-color'
  | 'border-width'
  | 'border-style'

export const TRACKED_PROPS: LonghandProp[] = [
  'color',
  'background-color',
  'border-color',
  'border-width',
  'border-style',
]

export interface Decl {
  prop: LonghandProp
  /** 声明值，保留作者写法，如 #e11d48 / 3px / solid */
  value: string
  important: boolean
  /** 由 border 简写展开时标记来源，便于界面说明 */
  shorthand?: 'border'
}

export interface RuleDef {
  id: string
  groupId: string
  /** 给人看的规则说明标题 */
  title: string
  /** 原始选择器文本，可能是逗号列表，如 `.deck-page > article` */
  selector: string
  /** 原始声明块文本，直接进生成的样式表，如 `border: 3px solid #e11d48;` */
  css: string
  /** 结构化声明（border 简写已展开为三个长手），供分析引擎使用 */
  decls: Decl[]
  /** 单条规则开关 */
  enabled: boolean
  /** 讲解文案 */
  note?: string
}

export interface GroupDef {
  id: string
  title: string
  caption?: string
  /** 整组开关；关闭后组内规则全部不进样式表 */
  enabled: boolean
  rules: RuleDef[]
}

export interface Config {
  /** 数组顺序就是样式表中的组顺序（组内规则顺序固定为数组顺序） */
  groups: GroupDef[]
}

/** 每个节点的交互状态：active 对应 is-active，open 对应 is-open */
export type NodeStates = Record<string, { active?: boolean; open?: boolean } | undefined>

export interface MatchContext {
  states: NodeStates
  /** 当前鼠标悬停的节点 id（对应 :hover） */
  hoveredId?: string | null
}

/** 特异性三元组：(id 数, 类/属性/伪类数, 类型/伪元素数) */
export type Specificity = [number, number, number]

export interface MatchOutcome {
  matches: boolean
  /** 命中的那个选择器部分的特异性 */
  specificity: Specificity
  /** 未命中时给人看的原因 */
  reason?: string
}
