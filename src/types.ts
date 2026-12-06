export type ItemKind = 'text' | 'arrow' | 'block'

export interface RingItem {
  id: string
  kind: ItemKind
  /** 沿纸面的起点，毫米，从纸头（0）算起 */
  s: number
  /** 距纸圈下沿的高度，毫米 */
  t: number
  /** 沿周向的宽度，毫米 */
  w: number
  /** 沿高度的尺寸，毫米 */
  h: number
  /** 文字内容（仅 text） */
  text?: string
  /** 主色（文字字色 / 箭头颜色 / 色块填色） */
  color: string
  /** 箭头方向：1 指向纸面右侧（+s），-1 指向左 */
  dir?: 1 | -1
}

export interface RingBand {
  id: string
  name: string
  /** 纸圈高度，毫米 */
  height: number
  /** 搭接宽度，毫米 */
  overlap: number
  /** 安装相位偏开量，毫米 */
  offset: number
  items: RingItem[]
}

export interface BoxSample {
  id: string
  name: string
  subtitle: string
  note: string
  /** 筒周长，毫米；同一盒上的纸圈共享 */
  circumference: number
  /** 上下叠放的纸圈，数组顺序即从上到下 */
  rings: RingBand[]
  featured?: boolean
}

export type LayerMode = 'normal' | 'covered' | 'flap' | 'xray'

export interface RingRange {
  s0: number
  s1: number
}

/** 一件图案在纸面上的几类占位 */
export interface ItemSegments {
  /** 正常露出的基础纸面段 */
  baseVisible: RingRange[]
  /** 被搭接层压住的基础纸面段（[0, O]） */
  baseUnder: RingRange[]
  /** 落在纸尾搭接层上的段（[C, C+O]） */
  flap: RingRange[]
  /** 被裁边切掉的部分（毫米长度） */
  clipped: number
  /** 整件图案是否跨过 s=C 的转动接缝 */
  crossesSeam: boolean
}

export interface ItemOverlapStats {
  under: number
  flap: number
  clipped: number
  /** 压在搭接区里的长度 / 图案总长 */
  overlapRatio: number
}

export interface CircumferenceChangeReport {
  oldC: number
  newC: number
  mode: 'keep' | 'spread'
  entered: CircumferenceReportRow[]
  exited: CircumferenceReportRow[]
  clipped: CircumferenceReportRow[]
}

export interface CircumferenceReportRow {
  itemId: string
  ringId: string
  ringName: string
  label: string
  before: number
  after: number
}

export interface PendingChange {
  oldC: number
  newC: number
  mode: 'keep' | 'spread'
  /** 应用后的纸圈（含新 s） */
  rings: RingBand[]
  report: CircumferenceChangeReport
}

export interface Selection {
  ringId: string
  itemId: string
  origin: 'flat' | 'box' | 'list'
  /** 点击时落在哪一层；空表示整件图案 */
  layer?: PaperLayer
}

export type PaperLayer = 'base' | 'base-under' | 'flap'

export interface PaperPiece {
  layer: PaperLayer
  s0: number
  s1: number
}

export interface ViewState {
  /** 转动角（度），0 表示纸面中线正对镜头 */
  rotation: number
  /** 是否从背面看 */
  back: boolean
  layerMode: LayerMode
}
