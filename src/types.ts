// 课件图片说明检查台 —— 领域类型

/** 卡片用途：决定图片在页面里的呈现方式和朗读行为 */
export type CardPurpose = 'informative' | 'captioned' | 'linked' | 'decorative'

export const PURPOSE_LABEL: Record<CardPurpose, string> = {
  informative: '独立说明图',
  captioned: '带图注的图',
  linked: '链接/按钮里的图',
  decorative: '纯装饰图',
}

/** 一张可被多张卡片引用的知识图（虚构素材） */
export interface ImageAsset {
  id: string
  name: string
  /** 共用说明：引用该图且没有单独说明的卡片都会读它 */
  sharedAlt: string
  /** 以 data: 开头的内联 SVG，可正常渲染；外链地址可被刻意设成失效以演示图加载失败 */
  src: string
  /** 强制按“加载失败”处理（图没加载的练习） */
  forceBroken: boolean
  /** 素材主题，仅用于展示 */
  topic: string
}

/** 课件中的一张练习卡片 */
export interface CourseCard {
  id: string
  title: string
  purpose: CardPurpose
  /** 引用的素材 id；引用一个已删除素材即“引用不存在” */
  assetId: string
  /** 卡片自己的说明；为空则回落到素材的共用说明；纯装饰图忽略此值 */
  localAlt: string
  /** 图注（figcaption / 邻近说明文字）；hiddenCaption=true 时图注只存在于别处，阅读顺序里不出现 */
  caption: string
  captionVisible: boolean
  /** 链接/按钮里的图：链接本身的可访问名 */
  linkText: string
  /** linked 用途下是 button 还是 a */
  asButton: boolean
  /** 链接目标（仅展示用） */
  href: string
  note: string
}

/** 阅读顺序中的一条朗读结果 */
export interface TranscriptEntry {
  /** 稳定键：cardId:条目序号，供基线比对 */
  key: string
  cardId: string
  /** 同一卡片内的朗读次序 */
  ordinal: number
  /** 屏幕阅读器实际读到的文字；空字符串表示“空名” */
  spoken: string
  /** 这条文字来自哪里 */
  source: SpeechSource
  /** 朗读时的角色/节点，例如“图”“图注”“链接”“按钮” */
  role: string
  /** 图片是否处于加载失败状态 */
  brokenImage: boolean
  /** 装饰图被跳过 */
  skipped: boolean
}

export type SpeechSource =
  | 'alt' // 卡片自己的说明
  | 'sharedAlt' // 素材共用说明
  | 'caption' // 图注
  | 'linkName' // 链接/按钮名
  | 'empty' // 什么都没有，空名
  | 'none' // 装饰图跳过

export const SOURCE_LABEL: Record<SpeechSource, string> = {
  alt: '卡片单独说明',
  sharedAlt: '素材共用说明',
  caption: '图注',
  linkName: '链接/按钮名',
  empty: '空（没有任何名称）',
  none: '装饰图，跳过',
}

export type IssueKind = 'emptyName' | 'duplicate' | 'dangling' | 'doubleRead'

export interface Issue {
  id: string
  kind: IssueKind
  message: string
  cardIds: string[]
  /** 重复/双读时对应的相同文本 */
  text?: string
}

export const ISSUE_LABEL: Record<IssueKind, string> = {
  emptyName: '空名称',
  duplicate: '说明重复',
  dangling: '引用不存在',
  doubleRead: '同一句听两遍',
}

/** 保存的校对参照（基线） */
export interface Baseline {
  savedAt: number
  /** 保存时的朗读条目，按当时顺序 */
  entries: Array<{ key: string; spoken: string; cardId: string; role: string; source: SpeechSource }>
  cardTitles: Record<string, string>
}

/** 基线与当前阅读顺序的逐条比对结果 */
export interface DiffEntry extends TranscriptEntry {
  status: 'new' | 'removed' | 'moved' | 'unchanged'
}

export interface DiffSummary {
  added: number
  removed: number
  moved: number
  unchanged: number
}
