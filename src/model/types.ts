// 领域模型：单线模型铁路运行图
// 所有时间统一用「从当天 00:00 起的分钟数」表示，允许超过 1440（跨整点运行）。

export type Direction = 'up' | 'down'

/** 站内线路选择：主线 / 副线（侧线） */
export type TrackChoice = 'main' | 'siding'

export interface Station {
  id: string
  name: string
  /** 站内可同时容纳的列车位置数：会让站=2，单线小站=1 */
  capacity: number
  /** 是否带副线（侧线），带副线才可把车停进 siding */
  hasSiding: boolean
}

export interface TrainStop {
  stationId: string
  /** 到达时刻（分钟） */
  arrive: number
  /** 出发时刻（分钟）；终点站可与 arrive 相同 */
  depart: number
  /** 停在哪条线；null 表示按规则自动安排 */
  track: TrackChoice | null
}

export interface Train {
  id: string
  /** 车次号，如 6101 */
  code: string
  direction: Direction
  /** 模型车编号；同一 equipment 的相邻车次构成折返关系 */
  equipment: string
  /** 终点站折返所需最小分钟数（只在该车次的最后一站生效） */
  turnMin: number
  /** 显示颜色槽位（1..8），由数据分配 */
  colorSlot: number
  stops: TrainStop[]
}

export interface TimetableData {
  stations: Station[]
  trains: Train[]
  /** 区间最小追踪间隔（分钟）：同向两车在同一区间的占用间隔不得小于它 */
  headwayMin: number
  /** 练习说明 */
  brief: string
  /** 建议的练习步骤 */
  hints: string[]
}

export type ConflictKind = 'headway' | 'headon' | 'station'

export interface Conflict {
  id: string
  kind: ConflictKind
  trainA: string
  trainB: string
  /** 相撞/重叠区间的起点、终点（分钟） */
  startMin: number
  endMin: number
  /** 发生位置：区间 id（"stationId1|stationId2"）或车站 id */
  locationId: string
  locationLabel: string
  message: string
}

export interface TurnaroundWarning {
  id: string
  equipment: string
  /** 前一程（先到的车） */
  firstTrain: string
  /** 受影响的后一程 */
  secondTrain: string
  stationId: string
  /** 前一程到达时刻 */
  firstArrive: number
  /** 后一程出发时刻 */
  secondDepart: number
  /** 实际可用分钟 */
  available: number
  required: number
  shortBy: number
}

export interface AnalysisResult {
  conflicts: Conflict[]
  turnWarnings: TurnaroundWarning[]
}

/** 保存的试排快照 */
export interface TimetableSnapshot {
  id: string
  name: string
  createdAt: number
  data: TimetableData
  analysis: AnalysisResult
}
