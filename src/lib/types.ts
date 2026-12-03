/**
 * 竖排抄帖排版核心类型。
 * 所有坐标都以「原稿字符串的 raw offset」为锚点，
 * 这样改设置、重排后仍然能把格子和原稿逐字对应起来。
 */

/** 字的类别 —— 老师可勾选哪些类别允许合占一格 */
export type CharClass =
  | 'han' // 汉字
  | 'digit' // 阿拉伯 / 全角数字
  | 'punct-stop' // 句读标点：。！？；…
  | 'punct-comma' // 逗顿号：，、
  | 'quote-open' // 左引号 / 左括号：“ ‘ 「 『 （ 《 【
  | 'quote-close' // 右引号 / 右括号：” ’ 」 』 ） 》 】
  | 'other' // 空格、字母、符号等

/** 原稿中的一个字（不含换行） */
export interface CharRef {
  /** 字本身 */
  ch: string
  /** 在 textarea 原始字符串中的下标（含换行），用于选区映射 */
  offset: number
  /** 全文非换行字符的顺序号（从 0 开始），用于「第几个字」 */
  seq: number
  cls: CharClass
  /** 所属自然段序号 */
  paragraph: number
}

/** 一个格子里放的字：普通格 1 个；合占格最多 2 个 */
export interface Cell {
  id: string
  chars: CharRef[]
  /** 两个字在格内的排列方向：数字并排（h），标点/引号随文上下（v） */
  pairDir: 'h' | 'v'
}

/** 列中的一个槽位：要么是带字的格，要么是留白空格 */
export interface Slot {
  row: number
  kind: 'cell' | 'blank'
  cell?: Cell
  /** 留白来源：段间留白 gap；列尾补满的 pad */
  blankReason?: 'gap' | 'pad'
}

/** 一竖列（阅读顺序从右往左，columns[0] 是最右列） */
export interface Column {
  index: number
  slots: Slot[] // 长度恒等于 rowsPerCol，不足补 pad 空白
}

/** 一张帖（一页），含至多 colsPerSheet 列 */
export interface SheetPage {
  index: number
  columns: Column[]
}

export type KinsokuKind = 'head' | 'tail'

/** 一处避头尾违规（圈出来的地方） */
export interface Violation {
  /** 稳定标识：种类 + 字的 raw offset，重排后仍能找回同一条 */
  key: string
  kind: KinsokuKind
  char: CharRef
  cellId: string
  colIndex: number
  pageIndex: number
  colInPage: number
  /** 该格在列内的行号（0 起，从上到下） */
  row: number
  /** 违规字在合占格 chars 中的下标 */
  charSlot: number
  /** 命中的限制说明，例如「句号不得开新列（列首）」 */
  rule: string
  /** 相邻列的全局序号（head 违规看前一列 K-1；tail 违规看后一列 K+1） */
  neighborColIndex: number | null
  /** 是否跨帖（相邻列在上一页 / 下一页） */
  acrossPage: boolean
}

/** 某个原稿字落到的格子位置 */
export interface CellLocation {
  offset: number
  seq: number
  cellId: string
  colIndex: number
  pageIndex: number
  colInPage: number
  row: number
  charSlot: number
}

export interface ParagraphInfo {
  index: number
  text: string
  startOffset: number
  charCount: number
  cellCount: number
}

export interface LayoutStats {
  charCount: number
  cellCount: number
  mergedCellCount: number
  blankSlotCount: number
  columnCount: number
  pageCount: number
  violationCount: number
}

export interface LayoutResult {
  text: string
  settings: LayoutSettings
  paragraphs: ParagraphInfo[]
  columns: Column[]
  pages: SheetPage[]
  violations: Violation[]
  /** raw offset -> 字所在位置 */
  offsetMap: Map<number, CellLocation>
  /** cellId -> 格子位置 */
  cellMap: Map<string, { colIndex: number; row: number }>
  /** offset -> 所在 Cell（含合占的两个字） */
  offsetCell: Map<number, Cell>
  stats: LayoutStats
  /** 自动避头尾调整时产生的人话说明 */
  repairNotes: string[]
  autoFixApplied: boolean
}

/** 老师可调的帖式参数 */
export interface LayoutSettings {
  /** 每列格数（一列多少行） */
  rowsPerCol: number
  /** 每张帖的列数 */
  colsPerSheet: number
  /** 新段处理：new-column 新段另起一列；continue 接在后面 */
  paragraphMode: 'new-column' | 'continue'
  /** continue 模式下，段与段之间留几个空槽 */
  gapCells: number
  /** 合占一格的类别开关 */
  merges: {
    /** 连续两个数字合占一格（如 12） */
    digitPair: boolean
    /** 句读标点（。，、；：？！…）附在前一个字的格里 */
    punctAttach: boolean
    /** 左引号/左括号与后面的字合占，右引号/右括号附在前字格 */
    quoteAttach: boolean
  }
}

/** 原稿中框选的一段（raw offsets，半开区间） */
export interface SourceRange {
  start: number
  end: number
}

/** 原稿选区反查结果 */
export interface SelectionTrace {
  range: SourceRange
  text: string
  chars: CharRef[]
  /** 命中的格子（按阅读顺序） */
  cells: { cell: Cell; location: CellLocation }[]
  /** 跨到的列（去重，按阅读顺序） */
  columns: { colIndex: number; pageIndex: number; colInPage: number; rows: number[] }[]
  /** 跨到的帖 */
  pages: number[]
  mergedDigits: { cell: Cell; digits: CharRef[] }[]
}

export const DEFAULT_SETTINGS: LayoutSettings = {
  rowsPerCol: 12,
  colsPerSheet: 5,
  paragraphMode: 'new-column',
  gapCells: 1,
  merges: {
    digitPair: true,
    punctAttach: false,
    quoteAttach: false,
  },
}
