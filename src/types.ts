/**
 * 目录重排工具的核心数据模型。
 *
 * 目录是一棵「章 / 页」混合树：
 * - chapter（章）可以嵌套 2~3 层，也可以包含直接挂在章下的单页；
 * - page（短页）是叶子，代表指引网页里的一张页面；
 * - 带 fixed 标记的页是规则固定页（开篇、紧急联络、固定分隔页），
 *   它们本身不可移动，并且构成不可跨越的屏障。
 */

export const ROOT_ID = '__manual_root__'

export type NodeKind = 'chapter' | 'page'

/** 固定规则的种类：开篇固定页 / 紧急联络固定页 / 章内固定分隔页 */
export type FixedRuleKind = 'opening' | 'emergency' | 'divider'

export interface FixedRule {
  /** 规则唯一编号，例如 rule-opening-m1，拦截提示与练习判定都用它 */
  ruleId: string
  /** 规则的短名称，例如「开篇固定页规则」 */
  name: string
  /** 面向使用者的完整规则说明 */
  description: string
  kind: FixedRuleKind
}

export interface TocNode {
  id: string
  kind: NodeKind
  title: string
  /** 单页的一句话内容摘要，显示在右侧发布顺序里 */
  summary?: string
  /** 存在即表示这是一张规则固定页（不可拖动、不可选择移动） */
  fixed?: FixedRule
  /** 章的子节点（子章 + 页面混合，按发布顺序排列） */
  children?: TocNode[]
}

export interface Manual {
  id: string
  name: string
  tagline: string
  /** 内置初始目录（ROOT 之下的顶层节点数组） */
  tree: TocNode[]
  /** 初始展开的章 id 列表 */
  defaultExpanded: string[]
}

/** 一份手册在工作区里的完整状态：树 + 展开状态 + 当前选区 + 右侧预览的当前章 */
export interface DocState {
  tree: TocNode[]
  /** 处于展开状态的章 id（数组顺序无关，用 Set 语义维护） */
  expanded: string[]
  /** 当前选中（可一起拖动）的页面 id，按全书发布顺序排列；要求相邻 */
  selection: string[]
  /** 右侧「当前章」预览指向的章；null 表示整本手册 */
  activeChapterId: string | null
  /** 键盘焦点所在的行 id（页或章），用于移动后把焦点送回被移动的部分 */
  focusedId: string | null
}

/**
 * 落点描述。所有拖动 / 键盘移动最终都归一化成它，
 * 这样拖拽与键盘走同一套校验和提交逻辑。
 */
export type DropTarget =
  | { type: 'gap'; parentId: string; anchorId: string; where: 'before' | 'after' }
  | { type: 'into'; chapterId: string; where: 'start' | 'end' }

/** 移动被规则挡住时的原因 */
export interface BlockedReason {
  code: 'fixed-self' | 'cross-barrier' | 'not-contiguous' | 'no-neighbor'
  /** 触发拦截的规则（not-contiguous / no-neighbor 时可能为空） */
  rule: FixedRule | null
  /** 挡住移动的固定页节点 id */
  barrierNodeId: string | null
  barrierTitle: string | null
  message: string
}

/** 一次「调整组」历史记录：一次拖放或一次键盘移动算一组 */
export interface HistoryEntry {
  id: number
  label: string
  /** 本组实际被移动的页面 id（精确，用于前后对比标红） */
  movedIds: string[]
  /** 调整前的完整状态（层级 / 顺序 / 展开 / 选区 / 焦点） */
  before: DocState
  /** 调整后的完整状态 */
  after: DocState
  at: number
}

export type ToastKind = 'success' | 'error' | 'info'

export interface Toast {
  id: number
  kind: ToastKind
  title: string
  message?: string
  /** 可选操作按钮，例如「查看前后对比」 */
  actionLabel?: string
  action?: () => void
  /** 相同 group 的通知只保留最新一条，避免连续移动时堆叠 */
  group?: string
}

/** 练习运行时状态（由 practice/drills.ts 驱动） */
export interface PracticeRuntime {
  drillId: 'd1-multi-into-collapsed' | 'd2-cross-divider'
  phase: 'running' | 'success'
  /** 当前步骤下标 */
  stepIndex: number
  /** D2：是否已经成功触发过分隔页拦截 */
  blockedRuleId: string | null
  /** 最近一次拦截的规则文案，用于练习条里展示 */
  blockedMessage: string | null
}

/** 结构化的前后对比行 */
export interface DiffRow {
  id: string
  title: string
  oldNo: number | null
  newNo: number | null
  oldPath: string[]
  newPath: string[]
  status: 'moved' | 'renumbered' | 'same' | 'added' | 'removed'
  /** 移动/改号的说明文字 */
  note: string
}
