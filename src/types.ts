// 花布拼接小样 —— 核心数据类型
// 所有坐标都在「单元图」自身坐标系中，单元固定为 unitSize × unitSize

export interface Pt {
  x: number
  y: number
}

export type ToolId = 'select' | 'line' | 'block' | 'rect'

/** 开放折线（笔画）或闭合多边形（色块）。点始终落在单元 [0, unitSize] 内 */
export interface Shape {
  id: string
  points: Pt[]
  closed: boolean
  stroke: string
  strokeWidth: number
  fill: string | null
}

/** 单元：固定尺寸的画布 + 一组形状 + 朝向标记颜色 */
export interface UnitDef {
  size: number
  shapes: Shape[]
  markerColor: string
}

/** 每隔一行的排布规则 */
export type RowRule =
  | 'none' // 全部正放
  | 'half' // 错半格（按横向重复距的一半）
  | 'flipH' // 奇数行水平翻面（左右镜像）
  | 'flipV' // 奇数行垂直翻面（上下镜像）

export interface RepeatParams {
  pitchX: number // 横向重复距（单元坐标单位）
  pitchY: number // 纵向重复距
  rule: RowRule
}

export interface ProofSettings {
  width: number // 打样纸固定宽（单元坐标单位，导出即像素）
  height: number
  originX: number // 裁切起点（花型坐标）
  originY: number
  showSeams: boolean // 预览层是否单开缝线
}

/** 预览中某一片的完整描述 */
export interface TileRef {
  col: number
  row: number
  x: number // 这片左上角在花型坐标系中的位置
  y: number
  sx: number // 相对单元的缩放（±1，负号即翻面）
  sy: number
}

export interface EdgeEndpoint {
  shapeId: string
  pt: Pt
  edge: 'left' | 'right' | 'top' | 'bottom'
  /** 与对边哪个端点对上了；对不上为 null */
  pairId: string | null
}
