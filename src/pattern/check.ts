// 缝边检查：两端/缺口/长度差、反向对照、收褶预留判定、改动对照、试算插值。
// 全部基于模型坐标(cm)与弧长，与画布缩放完全无关。
import { EDGE_MAP, NOTCHES_BY_EDGE, NOTCH_MAP, PAIRING_MAP, PIECE_MAP, POINT_DEF_MAP } from './catalog'
import {
  arcTableFor,
  buildArcTable,
  interpolatePoints,
  interpolateRecord,
  pointAtFraction,
  type ArcTable,
} from './geometry'
import type {
  DimKey,
  PairingDef,
  Pt,
  SizeData,
  Thresholds,
  TrialState,
} from './types'

export interface EdgeGeom {
  edgeId: string
  anchors: Pt[]
  table: ArcTable
  length: number
}

export function edgeGeom(edgeId: string, points: Record<string, Pt>): EdgeGeom {
  const edge = EDGE_MAP[edgeId]
  const anchors = edge.anchors.map((id) => points[id])
  const table = arcTableFor(anchors, edge.smooth)
  return { edgeId, anchors, table, length: table.total }
}

/** 缺口在某号型几何上的实际位置（沿边定义方向的弧长距离 cm 与坐标点） */
export function notchGeometry(
  notchId: string,
  points: Record<string, Pt>,
  notchF: Record<string, number>,
): { distanceOwn: number; p: Pt; tangent: Pt; normal: Pt; f: number } {
  const notch = NOTCH_MAP[notchId]
  const g = edgeGeom(notch.edge, points)
  const f = notchF[notchId] ?? 0
  const at = pointAtFraction(g.table, f)
  return { distanceOwn: at.distance, p: at.p, tangent: at.tangent, normal: at.normal, f }
}

export type StationStatus = 'ok' | 'mismatch' | 'missing'

export interface StationReport {
  key: string
  label: string
  aNotchId: string | null
  bNotchId: string | null
  /** 映射到「配对共同端」坐标系后，A/B 缺口距共同端的距离(cm) */
  dA: number | null
  dB: number | null
  /** dA - dB */
  delta: number | null
  status: StationStatus
}

export type LengthVerdict = 'sew-ok' | 'length-over' | 'reserve-ok' | 'reserve-low' | 'reserve-high'

export interface PairReport {
  pairing: PairingDef
  lenA: number
  lenB: number
  diffAB: number // lenA - lenB
  /** 收褶边相对配边多出的长度（仅 reserve 配对） */
  reserveExtra: number | null
  lengthVerdict: LengthVerdict
  lengthMessage: string
  stations: StationReport[]
  firstMismatchKey: string | null
  notchMismatchCount: number
  overall: 'ok' | 'reserve' | 'warn' | 'error'
  messages: { level: 'ok' | 'info' | 'warn' | 'error'; text: string }[]
}

export function evaluatePair(
  pairingId: string,
  points: Record<string, Pt>,
  notchF: Record<string, number>,
  th: Thresholds,
): PairReport {
  const pairing = PAIRING_MAP[pairingId]
  const gA = edgeGeom(pairing.a, points)
  const gB = edgeGeom(pairing.b, points)
  const lenA = gA.length
  const lenB = gB.length
  const diffAB = lenA - lenB

  const messages: PairReport['messages'] = []

  // ---- 长度判定 ----
  let lengthVerdict: LengthVerdict
  let reserveExtra: number | null = null
  let lengthMessage: string
  if (pairing.reserve) {
    const r = pairing.reserve
    const longLen = r.longer === 'a' ? lenA : lenB
    const shortLen = r.longer === 'a' ? lenB : lenA
    reserveExtra = longLen - shortLen
    if (reserveExtra > th.gatherMax) {
      lengthVerdict = 'reserve-high'
      lengthMessage = `预留量 ${reserveExtra.toFixed(2)}cm 超过允许上限 ${th.gatherMax.toFixed(1)}cm，收褶量过大`
      messages.push({ level: 'error', text: lengthMessage })
    } else if (reserveExtra >= th.gatherMin) {
      lengthVerdict = 'reserve-ok'
      lengthMessage = `袖山一侧多出 ${reserveExtra.toFixed(2)}cm，在 ${th.gatherMin.toFixed(1)}–${th.gatherMax.toFixed(1)}cm 预留区间内，属于正常收褶/吃势`
      messages.push({ level: 'ok', text: lengthMessage })
    } else if (Math.abs(diffAB) <= th.lengthTol) {
      // 该配对带有收褶语义，但当前数据两边基本等长（如「直接缝」练习）：按直接缝合判通过
      lengthVerdict = 'sew-ok'
      lengthMessage = `两边长度差 ${Math.abs(diffAB).toFixed(2)}cm ≤ 公差 ${th.lengthTol.toFixed(1)}cm，按直接缝合检查（本样未安排收褶预留）`
      messages.push({ level: 'ok', text: lengthMessage })
    } else {
      lengthVerdict = 'reserve-low'
      lengthMessage = `预期袖山应长出 ${th.gatherMin.toFixed(1)}cm 以上做收褶预留，实际多出 ${reserveExtra.toFixed(2)}cm 且长度差超公差，预留不足`
      messages.push({ level: 'error', text: lengthMessage })
    }
  } else {
    if (Math.abs(diffAB) <= th.lengthTol) {
      lengthVerdict = 'sew-ok'
      lengthMessage = `两边长度差 ${Math.abs(diffAB).toFixed(2)}cm ≤ 公差 ${th.lengthTol.toFixed(1)}cm，可直接缝合`
      messages.push({ level: 'ok', text: lengthMessage })
    } else {
      lengthVerdict = 'length-over'
      lengthMessage = `长度差 ${Math.abs(diffAB).toFixed(2)}cm 超过公差 ${th.lengthTol.toFixed(1)}cm，缝到末端会起吊或拉抻`
      messages.push({ level: 'error', text: lengthMessage })
    }
  }

  // ---- 缺口站位（按配对方向映射到共同端） ----
  const notchA = NOTCHES_BY_EDGE[pairing.a] ?? []
  const notchB = NOTCHES_BY_EDGE[pairing.b] ?? []
  const mapByKey = new Map<string, StationReport>()

  const ensureStation = (key: string, label: string): StationReport => {
    let s = mapByKey.get(key)
    if (!s) {
      s = { key, label, aNotchId: null, bNotchId: null, dA: null, dB: null, delta: null, status: 'missing' }
      mapByKey.set(key, s)
    }
    return s
  }

  for (const n of notchA) {
    const geo = notchGeometry(n.id, points, notchF)
    const s = ensureStation(n.matchKey, n.label)
    s.aNotchId = n.id
    s.dA = geo.distanceOwn // A 定义方向起点即配对共同端
  }
  for (const n of notchB) {
    const geo = notchGeometry(n.id, points, notchF)
    const s = ensureStation(n.matchKey, n.label)
    s.bNotchId = n.id
    // 反向配对：B 的共同端是其定义方向的终点，故映射距离 = 边长 - 自身端距
    s.dB = pairing.reverse ? lenB - geo.distanceOwn : geo.distanceOwn
  }

  const stations: StationReport[] = []
  for (const s of mapByKey.values()) {
    s.label = s.label || s.key
    if (s.dA != null && s.dB != null) {
      s.delta = s.dA - s.dB
      s.status = Math.abs(s.delta) <= th.notchTol ? 'ok' : 'mismatch'
    } else {
      s.status = 'missing'
      messages.push({ level: 'warn', text: `缺口「${s.label}」在配对的另一条边上找不到对应缺口` })
    }
    stations.push(s)
  }
  // 按距共同端的位置排序，第一个错位即「第一处对不齐」
  stations.sort((x, y) => (x.dA ?? x.dB ?? 0) - (y.dA ?? y.dB ?? 0))
  const firstMismatch = stations.find((s) => s.status === 'mismatch') ?? null
  const notchMismatchCount = stations.filter((s) => s.status === 'mismatch').length
  if (firstMismatch) {
    messages.push({
      level: 'error',
      text: `第一处错位：${firstMismatch.label}，两端映射距离 ${firstMismatch.dA?.toFixed(1)}cm / ${firstMismatch.dB?.toFixed(1)}cm，差 ${Math.abs(firstMismatch.delta ?? 0).toFixed(2)}cm（公差 ${th.notchTol.toFixed(1)}cm）`,
    })
  } else if (notchMismatchCount === 0 && stations.every((s) => s.status === 'ok')) {
    messages.push({ level: 'ok', text: `全部 ${stations.length} 组对应缺口的端距差都在 ${th.notchTol.toFixed(1)}cm 公差内` })
  }

  const hasError = messages.some((m) => m.level === 'error')
  const hasWarn = messages.some((m) => m.level === 'warn')
  const overall: PairReport['overall'] = hasError ? 'error' : pairing.reserve && lengthVerdict === 'reserve-ok' ? 'reserve' : hasWarn ? 'warn' : 'ok'

  return {
    pairing,
    lenA,
    lenB,
    diffAB,
    reserveExtra,
    lengthVerdict,
    lengthMessage,
    stations,
    firstMismatchKey: firstMismatch?.key ?? null,
    notchMismatchCount,
    overall,
    messages,
  }
}

// ---------------------------------------------------------------------------
// 同一号型：当前修正 vs 练习原始数据 的前后对照
// ---------------------------------------------------------------------------
export interface PointChange {
  pointId: string
  label: string
  pieceLabel: string
  from: Pt
  to: Pt
  dx: number
  dy: number
  moved: number
}

export interface NotchChange {
  notchId: string
  label: string
  edgeLabel: string
  fromDist: number
  toDist: number
  delta: number
}

export interface EdgeChange {
  edgeId: string
  label: string
  pieceLabel: string
  fromLen: number
  toLen: number
  delta: number
  notches: NotchChange[]
}

export interface SizeDiff {
  pointChanges: PointChange[]
  edgeChanges: EdgeChange[]
  changedEdgeIds: Set<string>
  changedNotchIds: Set<string>
  hasChanges: boolean
}

export function computeSizeDiff(size: SizeData): SizeDiff {
  const pointChanges: PointChange[] = []
  for (const [id, to] of Object.entries(size.points)) {
    const from = size.basePoints[id]
    if (!from) continue
    const dx = to.x - from.x
    const dy = to.y - from.y
    const moved = Math.hypot(dx, dy)
    if (moved > 0.005) {
      const meta = EDGE_MAP ? pointLabelOf(id) : { label: id, pieceLabel: '' }
      pointChanges.push({ pointId: id, label: meta.label, pieceLabel: meta.pieceLabel, from: { ...from }, to: { ...to }, dx, dy, moved })
    }
  }

  const changedPointIds = new Set(pointChanges.map((c) => c.pointId))
  const edgeChanges: EdgeChange[] = []
  const changedEdgeIds = new Set<string>()
  const changedNotchIds = new Set<string>()

  for (const edge of Object.values(EDGE_MAP)) {
    const affects = edge.anchors.some((a) => changedPointIds.has(a))
    if (!affects) continue
    const gFrom = edgeGeom(edge.id, size.basePoints)
    const gTo = edgeGeom(edge.id, size.points)
    const notches: NotchChange[] = []
    for (const n of NOTCHES_BY_EDGE[edge.id] ?? []) {
      const fromGeo = notchGeometry(n.id, size.basePoints, size.baseNotchF)
      const toGeo = notchGeometry(n.id, size.points, size.notchF)
      const delta = toGeo.distanceOwn - fromGeo.distanceOwn
      if (Math.abs(delta) > 0.005) {
        notches.push({ notchId: n.id, label: n.label, edgeLabel: edge.label, fromDist: fromGeo.distanceOwn, toDist: toGeo.distanceOwn, delta })
        changedNotchIds.add(n.id)
      }
    }
    edgeChanges.push({
      edgeId: edge.id,
      label: edge.label,
      pieceLabel: pieceLabelOfEdge(edge.id),
      fromLen: gFrom.length,
      toLen: gTo.length,
      delta: gTo.length - gFrom.length,
      notches,
    })
    changedEdgeIds.add(edge.id)
  }

  return {
    pointChanges,
    edgeChanges,
    changedEdgeIds,
    changedNotchIds,
    hasChanges: pointChanges.length > 0,
  }
}

function pointLabelOf(pointId: string): { label: string; pieceLabel: string } {
  const meta = POINT_DEF_MAP[pointId]
  return meta ? { label: meta.def.label, pieceLabel: PIECE_MAP[meta.piece.id].label } : { label: pointId, pieceLabel: '' }
}

function pieceLabelOfEdge(edgeId: string): string {
  return PIECE_MAP[EDGE_MAP[edgeId].piece].label
}

// ---------------------------------------------------------------------------
// 两个号型之间试填一个尺寸 -> 线性插值出「试算号」几何（不写回基础数据）
// ---------------------------------------------------------------------------
export interface TrialResult {
  w: number
  dimKey: DimKey
  dimValue: number
  points: Record<string, Pt>
  notchF: Record<string, number>
  dims: Record<DimKey, number>
}

export function buildTrial(sizeFrom: SizeData, sizeTo: SizeData, trial: TrialState): TrialResult {
  const d0 = sizeFrom.dims[trial.dim]
  const d1 = sizeTo.dims[trial.dim]
  const w = d1 === d0 ? 0 : Math.min(1, Math.max(0, (trial.value - d0) / (d1 - d0)))
  return {
    w,
    dimKey: trial.dim,
    dimValue: trial.value,
    points: interpolatePoints(sizeFrom.points, sizeTo.points, w),
    notchF: interpolateRecord(sizeFrom.notchF, sizeTo.notchF, w),
    dims: interpolateRecord(sizeFrom.dims as unknown as Record<string, number>, sizeTo.dims as unknown as Record<string, number>, w) as Record<DimKey, number>,
  }
}

/** 供画布/对照图使用：某条边在给定几何下的弧长表（含缓存由调用方管理） */
export function tableOfEdge(edgeId: string, points: Record<string, Pt>): ArcTable {
  return edgeGeom(edgeId, points).table
}

// 重新导出便于组件使用
export { buildArcTable }
