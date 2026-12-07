/**
 * 双尺刻度组件的公共类型。
 * 所有数值在组件边界统一使用「基准单位值」(base value)，
 * 展示单位仅影响显示文本与刻度位置，不参与状态存储。
 */

export type ScaleKind = 'linear' | 'log'

export type Orientation = 'horizontal' | 'vertical'

/** 单位定义：display = base * factor（线性乘法换算） */
export interface Unit {
  /** 唯一标识，例如 'mV' */
  id: string
  /** 展示名，例如 '毫伏' */
  name: string
  /** 单位符号，例如 'mV' */
  symbol: string
  /** 1 个基准单位等于多少个该单位 */
  factor: number
}

/** 单条尺的静态配置 */
export interface RulerConfig {
  kind: ScaleKind
  /** 显示范围，均以「当前显示单位」表达；log 尺两端必须为正数 */
  min: number
  max: number
  unitId: string
  /** 观察精度：显示小数位数，同时决定线性尺默认步长 10^-precision */
  precision: number
  orientation: Orientation
  /** 反向显示：横向时数值从右向左增大，纵向时数值从上向下增大 */
  reversed: boolean
  /** 强调色（CSS 颜色） */
  accent: string
  /** 可选标签，用于无障碍名称与标题 */
  label?: string
}

/**
 * 尺上的选中状态。值始终是基准单位值。
 * marker 为当前读数标记；range 为可选区间（基准单位值），端点可以落在尺范围之外。
 */
export interface RulerState {
  marker: number | null
  range: { from: number; to: number } | null
}

/** 生成好的单根刻度 */
export interface Tick {
  /** 刻度对应的值（显示单位） */
  value: number
  /** 主刻度（带标签）或次刻度 */
  major: boolean
  /** 主刻度上实际会显示的标签文本；次要刻度为空串 */
  label: string
}

/** 区间端点相对某条尺范围的位置 */
export type EndpointLocation = 'inside' | 'below' | 'above'

export interface EndpointInfo {
  /** 端点基准值 */
  value: number
  location: EndpointLocation
  /** 相对该尺范围的裁剪位置 0..1，用于绘制越界指示 */
  clampedFraction: number
}
