// 领域模型：所有数量都保留为范围，绝不压成单值

export interface Zone {
  id: string
  name: string
  x: number // 平面图坐标 (0-100)
  y: number
}

export interface BirdRecord {
  id: string // 原记录编号，如 R-01
  observer: string // 观测组
  zoneId: string
  startMin: number // 时段起点（自 06:00 起的分钟数）
  endMin: number
  countMin: number // 估算鸟数下限
  countMax: number // 估算鸟数上限
  marks: string[] // 可辨识标记
  note?: string
  isLateReport?: boolean // 是否补报
}

export interface Reason {
  kind: 'for' | 'against'
  text: string
}

export interface PairAssessment {
  aId: string
  bId: string
  key: string
  compatible: boolean // 物理上是否可能为同一群
  score: number
  reasons: Reason[]
}

export interface SuggestedGroup {
  id: string
  recordIds: string[]
  pairs: PairAssessment[] // 组内每一对的评估，可逐条展开理由
  sharedWith: string[] // 与本组共享记录的其他候选组 id（互斥提示）
}

export interface FlockGroup {
  id: string
  recordIds: string[]
  source: 'manual' | 'suggested'
  createdAt: number
}

export interface Conflict {
  id: string
  kind: 'merge-vs-independent' | 'independent-vs-group'
  recordIds: string[] // 需要先处理的记录
  message: string
  // 冲突解除方式：移除这些"已确认独立"关系后才能继续
  blockingPairs: string[]
}

export interface Exercise {
  id: string
  title: string
  brief: string
  zones: Zone[]
  // 片区间最短飞行用时（分钟），key 为排序后的 "zoneA|zoneB"
  travelMin: Record<string, number>
  records: BirdRecord[]
  lateRecords?: BirdRecord[] // 可通过"补报到达"按钮加入
}

export interface Snapshot {
  groups: FlockGroup[]
  independentPairs: string[]
}

export function pairKey(a: string, b: string): string {
  return [a, b].sort().join('|')
}

export function fmtTime(min: number): string {
  const h = Math.floor(min / 60) + 6
  const m = min % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}
