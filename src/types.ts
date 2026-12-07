// 共享类型定义

export interface RGB {
  r: number
  g: number
  b: number
}

/** 一组文字（标题或小字） */
export interface TextBlock {
  id: string
  /** 组别：标题 / 小字 */
  group: 'title' | 'small'
  name: string
  text: string
  /** 左上角位置（画布坐标） */
  x: number
  y: number
  fontSize: number
  color: string // #rrggbb
}

/** 带透明度的叠加底色块 */
export interface Overlay {
  enabled: boolean
  x: number
  y: number
  w: number
  h: number
  color: string // #rrggbb
  alpha: number // 0~1
}

/** 单个文字块的量测结果 */
export interface BlockResult {
  blockId: string
  name: string
  text: string
  /** 最难辨认处的评分（0~100，越低越难读） */
  worstScore: number
  /** 占据范围内的平均评分 */
  avgScore: number
  /** 最难辨认处的画布坐标 */
  worst: { x: number; y: number }
  /** 最难辨认处的三种颜色读数 */
  readings: {
    bg: RGB // 底图原始颜色
    effective: RGB // 叠加底色后实际透出的颜色
    text: RGB // 文字颜色
  }
  pass: boolean
}

/** 固定的改动前样张 */
export interface Snapshot {
  id: string
  time: string
  image: string // dataURL
  threshold: number
  results: BlockResult[]
}

export const CANVAS_W = 640
export const CANVAS_H = 400
