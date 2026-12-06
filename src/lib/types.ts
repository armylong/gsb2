export type AnchorKind = 'chapter' | 'section' | 'paragraph'

export interface XRefSegment {
  xref: true
  kind: 'section' | 'paragraph' | 'plate'
  targetId: string
  /** 目标所在的另一章时，写明章号，方便读者知道要跨章 */
  crossChapter?: boolean
  text: string
}

export type RawText = string | XRefSegment

export interface Paragraph {
  id: string
  text: RawText[]
  /** 该段直接对应的图版；没有则为无图段落 */
  plateId?: string
  /** 段落在小节内的序号，1 起；构建时自动补齐 */
  order?: number
}

export interface Section {
  id: string
  number: string
  title: string
  paragraphs: Paragraph[]
  /** 小节内序号，1 起；构建时自动补齐 */
  order?: number
}

export interface Figure {
  id: string
  code: string
  title: string
  artId: string
  /** 被多个小节引用（“另见”图版） */
  shared?: boolean
  /** 图注展开后的附加高度提示 */
  captionLong?: boolean
  summary: string
  caption: RawText[]
  legend: Array<{ n: number; text: string }>
}

export interface Chapter {
  id: string
  number: string
  title: string
  subtitle?: string
  figures: Figure[]
  sections: Section[]
  sample?: 'shared-plate' | 'no-plate-run'
  sampleNote?: string
}

export interface PlateBlock {
  kind: 'plate'
  id: string
  chapterId: string
  figureId: string
  /** 所有提到这张图的 section */
  sectionIds: string[]
}

export interface StretchBlock {
  kind: 'stretch'
  id: string
  chapterId: string
  sectionIds: string[]
}

export type FolioBlock = PlateBlock | StretchBlock

export interface AnchorRef {
  key: string
  kind: AnchorKind
  chapterId: string
  sectionId?: string
  paragraphId?: string
  blockId?: string
  index: number
}

export interface SidePosition {
  anchorKey: string
  /** 阅读线在该锚点（左栏段落/右栏块）内的相对位置，0..1 */
  lineFrac: number
}

export interface NavSnapshot {
  left: SidePosition
  right: SidePosition
  leftKey: string
  rightKey: string
  label: string
  linkEnabled: boolean
  activeSource: Side | null
  expanded: string[]
}

export type Side = 'left' | 'right'
