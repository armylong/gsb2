// 两点透视画板 —— 核心数据模型

export type GroupId = 'A' | 'B'

export interface Vec {
  x: number
  y: number
}

/** 画板上的可共享角点（两条边可以引用同一个点） */
export interface Pt {
  id: string
  x: number
  y: number
}

export interface Edge {
  id: string
  /** 端点角点 id（引用 points） */
  a: string
  b: string
  /** 方向组；null = 自由线（不参与消失方向检查/修正） */
  group: GroupId | null
  /** 可选的教学标签，如「左檐口」 */
  label?: string
  /** 对过短/近竖直等边，教师手动确认仍参与检查 */
  forceCheck?: boolean
}

/** 可进入撤销栈的文档快照（只含草图与参照坐标，不含视图/开关） */
export interface DocSnapshot {
  horizonY: number
  vpX: Record<GroupId, number>
  points: Pt[]
  edges: Edge[]
}

export interface ScenePreset {
  id: string
  name: string
  subtitle: string
  paper: { w: number; h: number }
  horizonY: number
  vpX: Record<GroupId, number>
  points: Pt[]
  edges: Edge[]
  /** 该样稿的教学说明 */
  brief: string
}

export type Selection =
  | { kind: 'edge'; id: string }
  | { kind: 'point'; id: string }
  | null

export type ToolId = 'select' | 'pan' | 'line'

export interface ViewTransform {
  /** 世界坐标 -> 屏幕坐标：sx = wx * k + ox */
  k: number
  ox: number
  oy: number
}

export interface GroupMeta {
  id: GroupId
  name: string
  color: string
  soft: string
  hint: string
}

export const GROUPS: Record<GroupId, GroupMeta> = {
  A: {
    id: 'A',
    name: '方向组 A（左向消失点）',
    color: '#2563eb',
    soft: 'rgba(37,99,235,0.14)',
    hint: '所有归入 A 的边，延长后应收敛到 VP-A',
  },
  B: {
    id: 'B',
    name: '方向组 B（右向消失点）',
    color: '#dc2626',
    soft: 'rgba(220,38,38,0.12)',
    hint: '所有归入 B 的边，延长后应收敛到 VP-B',
  },
}

/** 世界单位阈值（画纸 1200×800） */
export const MIN_EDGE_LEN = 34
/** 与竖直方向夹角小于该值视为近竖直（第三方向，不参与两点收敛） */
export const VERTICAL_NEAR_DEG = 11
/** 判定「已经对齐」的角度容差 */
export const ALIGN_ANGLE_DEG = 0.6
/** 判定点重合的世界距离容差（修正计划） */
export const MERGE_TOL = 2.5
