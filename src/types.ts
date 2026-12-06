export interface Vec3 {
  x: number
  y: number
  z: number
}

/** 矩形布景: 平面 footprint 为 [x, x+w] × [y, y+d], 竖直方向 [0, h] */
export interface Scenery {
  id: string
  name: string
  x: number
  y: number
  w: number
  d: number
  h: number
  color: string
}

export interface Seat {
  id: string
  row: number
  num: number
  label: string
  x: number
  y: number
  /** 该座位处地面(台阶)高度 */
  floorZ: number
  /** 眼睛距该座位地面的高度 */
  eyeAboveFloor: number
}

export interface Target {
  id: string
  name: string
  kind: 'low' | 'high'
  x: number
  y: number
  z: number
}

export interface BlockResult {
  blocked: boolean
  blockerId: string | null
  blockerName: string | null
  /** 视线参数 t ∈ [0,1], 进入最先挡住它的布景 footprint 的位置 */
  t: number | null
  /** 遮挡点(视线进入布景 footprint 处)的三维坐标 */
  point: Vec3 | null
}

export interface SeatConfig {
  rows: number
  perRow: number
  seatSpacing: number
  rowSpacing: number
  /** 第一排距舞台前缘的距离 */
  firstRowGap: number
  /** 每排地面抬升(台阶) */
  riserStep: number
  /** 第一排地面高度 */
  baseFloorZ: number
  eyeAboveFloor: number
  /** 座位区中心 x */
  centerX: number
}
