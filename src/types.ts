/** 高亮配色 */
export type HighlightColor = 'amber' | 'green' | 'blue' | 'pink'

export const HIGHLIGHT_COLORS: readonly {
  key: HighlightColor
  label: string
  /** 工具条色板用的实色 */
  swatch: string
}[] = [
  { key: 'amber', label: '暖黄', swatch: '#f5c542' },
  { key: 'green', label: '苔绿', swatch: '#51cf66' },
  { key: 'blue', label: '晴蓝', swatch: '#4dabf7' },
  { key: 'pink', label: '胭粉', swatch: '#f783ac' }
]

/**
 * 一个文本块（段落 / 标题 / 引语 / 样例里的一段）。
 * 所有可选中的文字都必须是某个 BlockData 的 text，
 * 这样标注偏移量始终相对稳定的纯文本模型计算，不受高亮重渲染影响。
 */
export interface BlockData {
  id: string
  text: string
  /** 所属折叠说明 id（折叠段落内的块才有） */
  foldId?: string
  /** 所属样例 id（sample-nested / sample-bottom 等） */
  sampleId?: string
  /** 标注列表里展示的位置说明 */
  loc: string
  /** 不换行（用于窄滚动框里的长 token / 代码行） */
  nowrap?: boolean
  /** 渲染成的标签，默认 p */
  tag?: 'p' | 'h2' | 'h3' | 'blockquote' | 'li'
}

/** 折叠说明 */
export interface FoldData {
  id: string
  title: string
  defaultOpen?: boolean
}

/** 选区锚点中的一个连续块片段（偏移均为该块纯文本内的字符偏移） */
export interface BlockSegment {
  blockId: string
  start: number
  end: number
}

/** 一次选区的完整锚点：可跨多个文本块（跨行、跨段） */
export interface SelectionAnchor {
  segments: BlockSegment[]
  /** Range.toString() 的原文快照 */
  text: string
}

/** 一条标注 */
export interface Annotation {
  id: string
  segments: BlockSegment[]
  text: string
  color: HighlightColor
  createdAt: number
  /** 首个片段所在位置的人类可读描述 */
  loc: string
  /** 首个片段所在折叠（跳转时需要先展开） */
  foldId?: string
}

export type ToolbarMode = 'selection' | 'annotation'
export type Placement = 'above' | 'below' | 'dock'
