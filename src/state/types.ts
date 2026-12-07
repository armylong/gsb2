// 应用的数据模型。所有编辑都生成不可变的新文档，配合 localStorage 持久化。
import type { Point } from '../math/geometry'

export type Id = string

/** 参照系：纸面原来的坐标轴，或跟着图形一起动的局部轴。 */
export type FrameRef = 'paper' | 'moving'

export type OpKind = 'translate' | 'rotate' | 'reflect'

export interface TranslateOp {
  readonly kind: 'translate'
  readonly id: Id
  label: string
  enabled: boolean
  frame: FrameRef
  /** 位移分量，字符串保留用户原始输入；空串视为待输入 */
  dx: string
  dy: string
}

export interface RotateOp {
  readonly kind: 'rotate'
  readonly id: Id
  label: string
  enabled: boolean
  frame: FrameRef
  /** 旋转中心（纸面坐标，分数/整数输入） */
  cx: string
  cy: string
  angle: string // 度
}

export interface ReflectOp {
  readonly kind: 'reflect'
  readonly id: Id
  label: string
  enabled: boolean
  frame: FrameRef
  /** 直线过点 A */
  ax: string
  ay: string
  /** 两种定线方式：方向角（度），或第二个格点 B */
  lineMode: 'angle' | 'twoPoints'
  angle: string
  bx: string
  by: string
}

export type Operation = TranslateOp | RotateOp | ReflectOp

export interface Vertex {
  readonly id: Id
  label: string
  /** 纸面初始坐标（精确数，构造时即确定，之后永不被取整污染） */
  pos: Point
}

export interface TransformDoc {
  version: 1
  title: string
  vertices: Vertex[]
  operations: Operation[]
  /** 正在追踪的顶点 id（要求3：跨步骤追踪只认 id） */
  traceVertexId: Id | null
}

export interface Snapshot {
  readonly id: Id
  readonly name: string
  readonly createdAt: number
  readonly doc: TransformDoc
}

/** 每一步求值后的完整状态。 */
export interface StepState {
  /** 截至本步（含）启用的操作 id 顺序 */
  activeOpIds: Id[]
  /** 每个顶点在纸面上的位置，按 vertex.id 索引 */
  paper: Readonly<Record<Id, Point>>
  /** 每个顶点在当前随图坐标系中的局部坐标，按 vertex.id 索引 */
  local: Readonly<Record<Id, Point>>
  /** 当前随图坐标系 -> 纸面 的仿射变换 */
  frame: import('../math/geometry').Affine
  /** 本步施加在纸面上的有效变换（用于教学展示"这一步实际做了什么"） */
  effective: import('../math/geometry').Affine
  /** 本步是否使用了浮点近似（任意角等） */
  approximate: boolean
}

export interface EvalResult {
  /** 长度 = operations.length + 1，第 0 项是初始图 */
  steps: StepState[]
  /** 按操作 id 记录输入解析错误信息 */
  errors: Readonly<Record<Id, string>>
}

export type DisplayMode = 'exact' | 'decimal' | 'integer'

export interface ViewState {
  /** 每个屏幕像素对应的纸面单位数，越小越放大 */
  scale: number
  /** 视图中心对应的纸面坐标 */
  centerX: number
  centerY: number
}
