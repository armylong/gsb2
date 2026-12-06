export type ReaderId = 'main' | 'preview'
export type HeadLevel = 1 | 2
export type Phase = 'natural' | 'pinned' | 'exiting'

export interface HeadMetrics {
  id: string
  docId: ReaderId
  level: HeadLevel
  title: string
  eyebrow: string
  /** 实测高度（含换行后的多行） */
  height: number
  /** 未吸顶时标题在文档中的自然位置 */
  staticDocTop: number
  /** 当前在滚动视口内的位置 */
  screenTop: number
  screenBottom: number
  /** 该标题归属的约束盒 */
  ownerId: string
  ownerKind: 'chapter' | 'part'
  ownerLabel: string
  ownerScreenTop: number
  ownerScreenBottom: number
  ownerDocTop: number
  ownerDocBottom: number
  /** 吸顶线相对滚动视口上沿的位置 */
  stickyTop: number
  phase: Phase
  /** 吸住后可用滚动区间的起止（scrollTop 坐标） */
  stickStart: number
  stickEnd: number
  /** 已被推出吸顶线以上的像素，非退出状态为 0 */
  exitedPx: number
  /** 下方正文开始处（相对滚动视口） */
  bodyScreenTop: number | null
}

export interface StackMetrics {
  h1: number
  h2: number
  stacked: number
  viewportHeight: number
  /** 防遮挡阈值，占视口的像素数 */
  threshold: number
  guardEnabled: boolean
  /** 叠层过高时把二级标题回落到普通流 */
  demoted: boolean
  demotedH2: boolean
  demotedH1: boolean
  ratio: number
}

export interface ReaderMetrics {
  docId: ReaderId
  scrollTop: number
  viewportHeight: number
  contentHeight: number
  maxScroll: number
  stack: StackMetrics
  heads: HeadMetrics[]
  /** 测量时刻滚动区在窗口中的位置，用于区分窗口滚动与容器滚动 */
  windowTop: number
}

export interface ActiveAnchor {
  docId: ReaderId
  partId: string
  intra: number
  scrollTop: number
}

export interface LabSettings {
  docId: 'main' | 'short'
  /** null 表示跟随栏宽 */
  readerWidth: number | null
  headL1: number
  headL2: number
  previewOffset: number
  guard: boolean
  introOpen: boolean
}

export interface Scenario {
  id: string
  name: string
  hint: string
  key: string
  settings: Partial<LabSettings>
  /** 装载后自动滚到某个小节，便于复现 */
  scrollMainTo?: string
  scrollPreviewTo?: string
  selectHead?: string
}

/** 单个标题的布局缓存。 */
export interface HeadLayout {
  id: string
  level: HeadLevel
  chapterId: string
  title: string
  eyebrow: string
  /** 换行后的实测高度 */
  height: number
  /** CSS top：一级标题贴滚动区上沿，二级标题让出本章一级标题的高度 */
  stickyTop: number
  /** 叠层过高时回落到普通流 */
  sticky: boolean
  ownerId: string
  ownerKind: 'chapter' | 'part'
  ownerLabel: string
  /** 约束盒在滚动内容坐标系中的上下沿 */
  ownerDocTop: number
  ownerDocBottom: number
}

/** 一次布局测量结果，滚动时复用。 */
export interface ReaderLayout {
  docId: ReaderId
  heads: HeadLayout[]
  viewportHeight: number
  contentHeight: number
  maxScroll: number
  stack: StackMetrics
}
