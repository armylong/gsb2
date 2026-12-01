// 纸样放码检查台 —— 领域模型类型
// 所有几何坐标单位均为厘米(cm)，SVG 视图缩放只改变显示，不参与任何长度计算。

export type SizeId = 'base' | 'L' | 'XL'
export type PieceId = 'front' | 'back' | 'sleeve'
export type ScenarioId = 'sew' | 'gather' | 'notch'
export type DimKey = 'bust' | 'shoulder' | 'sleeveLen' | 'length'

export interface Pt {
  x: number
  y: number
}

export interface PointDef {
  id: string
  label: string
  piece: PieceId
  /** endpoint=缝边端点(同时是轮廓角点)；anchor=曲边中间定位点；interior=轮廓上的辅助定位点 */
  role: 'endpoint' | 'anchor' | 'interior'
}

export interface EdgeDef {
  id: string
  piece: PieceId
  label: string
  /** 有序锚点 id；顺序即该边的「定义方向」，缺口 fromStartCm 沿此方向量取 */
  anchors: string[]
  /** true=Catmull-Rom 平滑曲边；false=直线段 */
  smooth: boolean
}

export interface NotchDef {
  id: string
  edge: string
  label: string
  /** 同一 matchKey 的缺口在配对缝边上互相对应 */
  matchKey: string
  /** 基础样上沿该边定义方向、从 anchors[0] 端量起的名义距离(cm) */
  fromStartCm: number
}

export interface OutlineRef {
  edge: string
  /** 拼接闭合轮廓时是否把该边反向行走 */
  reverse?: boolean
}

export interface PieceDef {
  id: PieceId
  label: string
  short: string
  /** 纸样铺在画布上的摆放偏移(cm)，仅用于总览排布 */
  offset: Pt
  points: PointDef[]
  edges: EdgeDef[]
  /** 闭合外轮廓的边行走顺序 */
  outline: OutlineRef[]
}

export interface ReserveRule {
  /** 哪一条边(A/B)是应当多出一截的长边上 */
  longer: 'a' | 'b'
  min: number
  max: number
  note: string
}

export interface PairingDef {
  id: string
  title: string
  a: string
  b: string
  /** true=A 的起点对应 B 的终点（反向缝合/反向对照） */
  reverse: boolean
  reserve?: ReserveRule
  hint: string
}

export interface DimDef {
  key: DimKey
  label: string
  unit: string
  /** 三个号型的成品尺寸 */
  values: Record<SizeId, number>
}

/** 某个号型在某个练习场景下的完整数据（坐标互不共享，改一号不影响其他号） */
export interface SizeData {
  id: SizeId
  label: string
  code: string
  dims: Record<DimKey, number>
  /** 当前（可能被用户修正过的）定位点坐标 */
  points: Record<string, Pt>
  /** 练习载入时的原始坐标，用于「前后对照」与还原 */
  basePoints: Record<string, Pt>
  /** 缺口站位：notchId -> 沿边弧长的比例 f∈[0,1]（由名义距离/场景修正推导） */
  notchF: Record<string, number>
  baseNotchF: Record<string, number>
}

export interface Thresholds {
  lengthTol: number // cm，普通缝边长度差公差
  notchTol: number // cm，对应缺口映射端距差公差
  gatherMin: number // cm，收褶预留允许下限
  gatherMax: number // cm，收褶预留允许上限
}

export interface PointPatch {
  size: SizeId
  pointId: string
  before: Pt
  after: Pt
}

export interface HistoryEntry {
  label: string
  patches: PointPatch[]
}

export interface TrialState {
  from: SizeId
  to: SizeId
  dim: DimKey
  value: number
  enabled: boolean
}

export interface FocusRequest {
  pairId: string
  notchKey: string
  nonce: number
  /** locate=面板/练习触发，需要镜头移动；click=画布点缺口，只高亮 */
  source: 'locate' | 'click'
}
