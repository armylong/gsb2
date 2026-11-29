/**
 * 简化阅读环境的类型约定。
 *
 * 这里的 "规则" 不是真实客户端的抓包结果, 而是一组写在界面上、
 * 可以逐条说清楚的降级行为。所有展示结果都由同一套 planner 从同一份
 * 文档模型计算, 避免 "预览和结论各说各话"。
 */

/** 复杂程度受控的版块类型 —— 只覆盖本次三种版型需要的结构。 */
export type BlockKind =
  | 'header'
  | 'note'
  | 'invite-card'
  | 'hero'
  | 'button'
  | 'footer'

export type Align = 'left' | 'center' | 'right'

export type VariantKey = 'note' | 'invite' | 'cta'

/**
 * 文档模型。刻意不用 HTML 字符串: 规则引擎需要在块级别做取舍,
 * 如果先拼 HTML 再解析, "哪些块用了后备内容" 只能靠猜。
 */
export interface EmailDoc {
  id: string
  /** 版型名称, 显示在窗口标题栏。 */
  variant: VariantKey
  /** 外层 (邮件容器) 上写的字号。规则可以决定认或不认。 */
  outerFontSizePx: number
  /** 外层背景色, 供 "只读行内背景色" 规则做对照。 */
  outerBackground: string
  blocks: Block[]
}

export interface BaseBlock {
  id: string
  kind: BlockKind
  /** 会被外层字号规则影响? 见 planner.blockBaseFont。 */
  inheritsOuterStyle: boolean
}

export interface HeaderBlock extends BaseBlock {
  kind: 'header'
  sender: string
  meta: string
}

export interface NoteBlock extends BaseBlock {
  kind: 'note'
  eyebrow: string
  title: string
  body: string
  /** 块级行内背景色。空字符串表示没有行内底色。 */
  inlineBackground: string
  /** 可替换的样图。 */
  image: SampleImage | null
  /** 图片不展示时的替代文案 (alt 后备)。 */
  imageAlt: string
  align: Align
}

export interface InviteCardBlock extends BaseBlock {
  kind: 'invite-card'
  /** 双栏中的第几栏, 用于稳定分组与定位。 */
  column: 1 | 2
  title: string
  body: string
  inlineBackground: string
  image: SampleImage | null
  imageAlt: string
  /** 固定栏宽 (px)。两栏总宽超过容器就应报横向溢出。 */
  fixedWidthPx: number
  align: Align
}

export interface HeroBlock extends BaseBlock {
  kind: 'hero'
  image: SampleImage
  imageAlt: string
  caption: string
}

export interface ButtonBlock extends BaseBlock {
  kind: 'button'
  label: string
  href: string
  /** 按钮填充色 (行内背景色)。 */
  inlineBackground: string
  textColor: string
  /** 按钮期望的最小宽度; 窄栏下若放不下, 文案会在按钮里换行。 */
  minWidthPx: number
  align: Align
}

export interface FooterBlock extends BaseBlock {
  kind: 'footer'
  lines: string[]
}

export type Block =
  | HeaderBlock
  | NoteBlock
  | InviteCardBlock
  | HeroBlock
  | ButtonBlock
  | FooterBlock

/** 支持编辑的文案字段。 */
export type EditableField =
  | 'sender'
  | 'meta'
  | 'eyebrow'
  | 'title'
  | 'body'
  | 'imageAlt'
  | 'caption'
  | 'label'
  | 'lines'

/**
 * 样图只允许内联 data URI, 不发起任何外部请求: 校样页需要能在断网
 * 环境里复核, 也避免把邮件内容发给第三方。
 */
export interface SampleImage {
  /** 稳定的 key, 图片加载失败时用它记录后备。 */
  key: string
  /** 图片尺寸描述, 用于估算显示高度。 */
  width: number
  height: number
  /** SVG 里显示的文字, 方便截图辨认。 */
  label: string
  color: string
  /** 已编码的 data URI。 */
  dataUri: string
}

/** 图片策略。关闭图片是"主动选择", 不是版式故障, 需要区分开。 */
export type ImagePolicy = 'show' | 'hide-active'

export type BackgroundSource = 'inline-first' | 'inline-only' | 'outer-only'

export interface ReadingRules {
  /** 是否承认外层容器的 font-size。 */
  trustOuterFontSize: boolean
  /** 块背景色取哪一种: 行内优先 / 只读行内 / 只认外层。 */
  backgroundSource: BackgroundSource
  /** 是否展示图片。 */
  images: ImagePolicy
  /** 模拟手机窄栏时, 双栏是否压成一栏 (堆叠)。 */
  stackColumnsOnNarrow: boolean
  /** 窄栏下是否套用客户端 16px 最小字号。 */
  narrowMinFontScale: boolean
  /** 图片隐藏时是否用替代文案占位。 */
  showImageAltWhenHidden: boolean
}

export type ThemeKey = 'paper' | 'ink' | 'sepia' | 'contrast'

export interface ThemeDef {
  key: ThemeKey
  label: string
  description: string
  /** 阅读窗口外壳 (非邮件内容) 的视觉变量。 */
  shellBackground: string
  shellText: string
  shellBorder: string
  bodyBackground: string
  bodyText: string
  mutedText: string
}

export type SourceKind = 'original' | 'draft'

export interface ReadingEnv {
  /** 稳定性优先: 每个窗口一个固定 id。 */
  id: 'A' | 'B'
  /** 邮件正文可视宽度 (px), 不含窗口外壳。 */
  bodyWidthPx: number
  /** 基础阅读字号 (px), 可单独调整。 */
  baseFontSizePx: number
  theme: ThemeKey
  rules: ReadingRules
}

/** 版块落位结果。 */
export type Placement =
  | { status: 'rendered'; y: number; height: number }
  | { status: 'pushed'; y: number; height: number; reason: string }
  | { status: 'hidden'; reason: string }

export type FallbackKind = 'alt-text' | 'background' | 'font-size' | 'image-omitted'

export interface FallbackUse {
  kind: FallbackKind
  detail: string
}

export interface FindingCategory {
  kind: 'alt-overflow' | 'column-overflow' | 'button-wrap' | 'image-off'
  /** 自然折行与确实超宽要能分开说。 */
  wrap?: 'natural' | 'overflow'
}

export interface Finding {
  id: string
  /**
   * 三类需要人眼确认的版式问题, 加一条"主动选择"的说明。
   * 主动关闭图片本身不算故障。
   */
  severity: 'issue' | 'note'
  category: FindingCategory
  blockId: string | null
  title: string
  detail: string
}

export interface TextMetrics {
  lines: number
  /** 折行后最长一行的宽度。 */
  widthPx: number
  /** 超过可用宽度的部分 (不可断的长串会 > 0)。 */
  overflowPx: number
  /** 是否存在无法断行的超宽单元。 */
  unbreakableOverflow: boolean
}

export interface BlockMeasurement {
  blockId: string
  yPx: number
  heightPx: number
  altLines?: number
  altOverflowPx?: number
  buttonLabelLines?: number
}

export interface WindowMeasurement {
  /** 必须与 plan.signature 一致才会被采用, 防止串用旧环境的测量。 */
  signature: string
  source: 'dom' | 'estimate'
  blocks: Record<string, BlockMeasurement>
  /** 正文容器真实横向溢出量。 */
  columnOverflowPx: number
  /** 浏览器实测时间, 估算时为空。 */
  measuredAt?: number
}

export type ImageMode = 'shown' | 'alt' | 'omitted'

/** 单个版块经过规则解释后的计划。 */
export interface PlannedBlock {
  block: Block
  visible: boolean
  /** 不可见的原因; 可见时为 null。 */
  hiddenReason: string | null
  /** 版块最终落位: 正常 / 因规则落到下方 / 完全不展示。 */
  placement: Placement
  /** 双栏中的第二栏是否被堆叠到了下方。 */
  layoutHint: 'flow' | 'side-by-side' | 'stacked-second'
  xPx: number
  topPx: number
  widthPx: number
  heightPx: number
  /** 该块正文的基础字号 (标题/按钮等按比例派生)。 */
  baseFontPx: number
  background: string
  textColor: string
  imageMode: ImageMode
  imageAlt: string
  /** 按钮在估算下的最小宽度; 渲染时 CSS 会再按实测收敛。 */
  buttonWidthPx?: number
  fallbacks: FallbackUse[]
  estimated: BlockMeasurement
}

export interface LayoutPlan {
  signature: string
  docId: string
  /** 邮件自己声明的外层背景色 (供"只认外层"等规则使用)。 */
  outerBackground: string
  /** 阅读窗口正文底色 (来自主题); 透明块露出的是它。 */
  bodyBackground: string
  windowId: 'A' | 'B'
  revision: number
  env: ReadingEnv
  bodyWidthPx: number
  contentWidthPx: number
  baseFontPx: number
  blocks: PlannedBlock[]
  columnOverflowPx: number
  totalHeightPx: number
}

/** 核对单的一行: 某个窗口里某个版块的位置与状态。 */
export interface ReportBlockRow {
  blockId: string
  label: string
  kindLabel: string
  ordinal: number
  placement: Placement
  xPx: number
  yPx: number
  widthPx: number
  heightPx: number
  effectiveFontPx: number
  imageMode: ImageMode
  imageAlt: string
  fallbacks: FallbackUse[]
  findings: Finding[]
  hiddenInPreview: boolean
  /** DOM 实测或估算。 */
  positionSource: 'dom' | 'estimate'
}

export interface ReportWindow {
  windowId: 'A' | 'B'
  windowLabel: string
  sourceLabel: string
  env: ReadingEnv
  rulesSummary: string
  themeLabel: string
  plan: LayoutPlan
  measurement: WindowMeasurement
  rows: ReportBlockRow[]
  findings: Finding[]
  hiddenBlockIds: string[]
}

export interface ReportModel {
  title: string
  generatedAt: string
  modeLabel: string
  revision: number
  docId: string
  docVariant: VariantKey
  originalLabel: string
  draftLabel: string
  windows: ReportWindow[]
  /** 两窗对照: 同一块在 A/B 的落位差异。 */
  comparison: Array<{
    blockId: string
    label: string
    a: ReportBlockRow | null
    b: ReportBlockRow | null
  }>
}
