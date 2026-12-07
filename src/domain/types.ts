/** 布面:正面 / 反面 */
export type Side = 'front' | 'back'

/**
 * 穿针方向,描述这一针把线带向哪一面。
 * - down: 正面 → 反面(扎下去)
 * - up:   反面 → 正面(挑上来)
 */
export type StitchDir = 'down' | 'up'

export const OTHER_SIDE: Record<Side, Side> = {
  front: 'back',
  back: 'front',
}

/** 带编号的小孔 */
export interface Hole {
  id: number
  /** 网格列(从左到右,基于正面视角) */
  col: number
  /** 网格行(从上到下) */
  row: number
}

/** 一次穿针:线在某个孔从一面穿到另一面 */
export interface Stitch {
  id: string
  holeId: number
  dir: StitchDir
  /** 可选备注,例如"补针" */
  note?: string
}

/** 一根独立走线 */
export interface Thread {
  id: string
  name: string
  color: string
  stitches: Stitch[]
}

/** 扎结:只有在同一孔显式扎结,才记录两根(或多根)线的连接 */
export interface Knot {
  id: string
  holeId: number
  threadIds: string[]
  note?: string
}

/** 完整布样 */
export interface ClothProject {
  title: string
  cols: number
  rows: number
  threads: Thread[]
  knots: Knot[]
}

/** 正反面展示模式 */
export type ViewMode = 'both' | 'front' | 'back'

/** 布板上的点击模式 */
export type BoardMode = 'select' | 'append' | 'insert' | 'knot'

/** 一处正反面衔接冲突:相邻两针没有交替,中间少了(或多了)一次穿针 */
export interface StitchConflict {
  threadId: string
  /** 冲突左侧针下标(stitches 数组下标) */
  index: number
  kind: 'same-side-reach' | 'same-side-leave'
  message: string
}

/** 某个孔在整段走线里的一次穿过记录 */
export interface HoleVisit {
  threadId: string
  threadName: string
  threadColor: string
  /** 该针在线内的顺序号(从 1 开始) */
  order: number
  stitchId: string
  dir: StitchDir
  holeId: number
}
