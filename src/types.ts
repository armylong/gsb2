/**
 * 练习页的领域模型：配置、浏览器实测指标、派生值。
 *
 * 结构固定为三层：
 *   .page   页面 / 父框（宽度 = config.pageWidth，里面是根字号语境）
 *   .card   卡片（font-size = config.cardFont 表达式）
 *   .inner  内层内容（font-size = config.innerFont；左右留白 = padLeft/padRight）
 */

export type LayerId = 'page' | 'card' | 'inner'

/** 可在解释里跳转、在控件区定位的控制项 */
export type ControlKey =
  | 'root'
  | 'pageWidth'
  | 'cardFont'
  | 'innerFont'
  | 'padLeft'
  | 'padRight'

export type ExprFieldKey = 'cardFont' | 'innerFont' | 'padLeft' | 'padRight'

/** 每个实验台（实验台 / 参照框）独立持有的设定。所有长度表达式都是用户输入的原始字符串。 */
export interface StageConfig {
  /** 根字号：写入 iframe 内 <html> 的 font-size（rem 的基准），单位 px */
  rootFontSize: number
  /** 父框（.page）边框盒宽度，单位 px */
  pageWidth: number
  /** 卡片字号写法；em / % 的基准是页面继承到的根字号 */
  cardFont: string
  /** 内层字号写法；em / % 的基准是卡片的计算字号 */
  innerFont: string
  /** 内层左水平留白写法；em 的基准是内层「自己」的计算字号，% 的基准是卡片内容盒宽度 */
  padLeft: string
  /** 内层右水平留白写法，规则同左 */
  padRight: string
}

export interface RectBox {
  /** 相对 iframe 视口左上角的 CSS 像素坐标 */
  x: number
  y: number
  w: number
  h: number
}

/** iframe 内脚本实测并回传的指标（全部是浏览器布局引擎给的真实值） */
export interface StageMetrics {
  stageId: string
  rootFontPx: number
  cardFontPx: number
  innerFontPx: number
  padLeftPx: number
  padRightPx: number
  /** 卡片内容盒宽度 = clientWidth - 左右 padding（百分数留白的包含块宽度） */
  cardContentWidth: number
  innerBorderLeft: number
  innerBorderRight: number
  docWidth: number
  docHeight: number
  rects: {
    page: RectBox
    card: RectBox
    inner: RectBox
    text: RectBox
  }
  /** 用内容文本框与边框几何量出的左右留白（与 computed padding 互相印证） */
  geoPadLeft: number
  geoPadRight: number
  measuredAt: number
}

/** 我们自己的计算模型得到的派生值（与 StageMetrics 同构的数值部分） */
export interface DerivedValues {
  rootFontPx: number
  cardFontPx: number
  innerFontPx: number
  padLeftPx: number
  padRightPx: number
  cardContentWidth: number
}

export type DerivedKey = keyof DerivedValues

/** 一次外层改动后，某个派生值的受影响标记 */
export interface ImpactMark {
  from: number
  to: number
  delta: number
}

export interface HistoryEntry {
  label: string
  keys: ControlKey[]
  at: number
}
