// 三个本地练习场景的数据构建。
// 每个号型都生成独立的坐标/缺口数据副本：修正某号不会波及另外两号，也不依赖任何纸样文件。
import { BASE_POINTS, DIM_MAP, EDGE_MAP, GRADE_STEP, NOTCH_MAP, NOTCHES, SIZE_META } from './catalog'
import { arcTableFor, clonePt, fractionAtDistance } from './geometry'
import type { Pt, ScenarioId, SizeData, SizeId } from './types'

export const NOTCH_MISALIGN_CM = 1.8 // 练习三：前片腰位对刀人为放偏量

/**
 * 练习二：袖山半弧绕袖山顶点(本地原点)等比放大，精确多出 GATHER_EXTRA_CM 厘米
 * 的弧长作为装袖吃势/收褶预留（三档号型附加量相同，放码残差很小）。
 * 前半 1.25cm、后半 1.55cm，均落在默认 0.6–2.2cm 允许区间内。
 */
const GATHER_EXTRA: { edgeId: string; extraCm: number }[] = [
  { edgeId: 'S.capFront', extraCm: 1.45 },
  { edgeId: 'S.capBack', extraCm: 1.7 },
]

/** 对袖山半弧锚点做绕原点等比缩放，使该边弧长恰好增加 extraCm */
function applyGather(points: Record<string, Pt>): void {
  for (const rule of GATHER_EXTRA) {
    const edge = EDGE_MAP[rule.edgeId]
    const anchors = edge.anchors.map((id) => points[id])
    const table = arcTableFor(anchors, edge.smooth)
    if (table.total <= 1e-6) continue
    const k = (table.total + rule.extraCm) / table.total
    for (const id of edge.anchors) {
      points[id] = { x: points[id].x * k, y: points[id].y * k }
    }
  }
}

const STEP_INDEX: Record<SizeId, number> = { base: 0, L: 1, XL: 2 }

/** 由基础坐标 + 放码档差得到某号型坐标，再叠加场景专属修改 */
export function buildSizeData(scenario: ScenarioId, sizeId: SizeId): SizeData {
  const step = STEP_INDEX[sizeId]
  const points: Record<string, Pt> = {}
  for (const [id, base] of Object.entries(BASE_POINTS)) {
    const g = GRADE_STEP[id] ?? { x: 0, y: 0 }
    points[id] = { x: base.x + g.x * step, y: base.y + g.y * step }
  }

  if (scenario === 'gather') {
    applyGather(points)
  }

  const dims = {
    bust: DIM_MAP.bust.values[sizeId],
    shoulder: DIM_MAP.shoulder.values[sizeId],
    sleeveLen: DIM_MAP.sleeveLen.values[sizeId],
    length: DIM_MAP.length.values[sizeId],
  }

  // 缺口站位：先按「基础号该场景几何」上的名义距离换算比例 f，
  // 各号沿用同一比例 —— 锚点被修正时缺口随曲边弧长自然移动。
  const baseScenarioPoints = buildScenarioBasePoints(scenario)
  const notchF: Record<string, number> = {}
  for (const n of NOTCHES) {
    const anchors = EDGE_MAP[n.edge].anchors.map((id) => baseScenarioPoints[id])
    const table = arcTableFor(anchors, EDGE_MAP[n.edge].smooth)
    notchF[n.id] = fractionAtDistance(table, n.fromStartCm)
  }

  // 练习三：让前侧缝腰位缺口在「反向映射后的共同端坐标系」里，
  // 相对后片对应缺口精确放偏 NOTCH_MISALIGN_CM（三档号型都成立）。
  if (scenario === 'notch') {
    const fId = 'N_F_S_W' // A 边 F.side：定义方向起点就是配对共同端
    const bId = 'N_B_S_W' // B 边 B.side：反向配对，共同端是其定义方向终点(腋点)
    const fEdge = EDGE_MAP[NOTCH_MAP[fId].edge]
    const bEdge = EDGE_MAP[NOTCH_MAP[bId].edge]
    const fTable = arcTableFor(fEdge.anchors.map((id) => points[id]), fEdge.smooth)
    const bTable = arcTableFor(bEdge.anchors.map((id) => points[id]), bEdge.smooth)
    const bOwnDist = (notchF[bId] ?? 0) * bTable.total
    const bMappedFromCommonEnd = bTable.total - bOwnDist // reverse 映射
    const targetFOwnDist = bMappedFromCommonEnd + NOTCH_MISALIGN_CM
    notchF[fId] = Math.min(0.98, targetFOwnDist / fTable.total)
  }

  return {
    id: sizeId,
    label: SIZE_META[sizeId].label,
    code: SIZE_META[sizeId].code,
    dims,
    points,
    basePoints: Object.fromEntries(Object.entries(points).map(([k, p]) => [k, clonePt(p)])),
    notchF: { ...notchF },
    baseNotchF: { ...notchF },
  }
}

function buildScenarioBasePoints(scenario: ScenarioId): Record<string, Pt> {
  const points = Object.fromEntries(Object.entries(BASE_POINTS).map(([k, p]) => [k, clonePt(p)]))
  if (scenario === 'gather') {
    applyGather(points)
  }
  return points
}

// ---------------------------------------------------------------------------

/** 生成一个练习场景下三个号型的完整数据（彼此独立） */
export function buildScenarioDataset(scenario: ScenarioId): Record<SizeId, SizeData> {
  return {
    base: buildSizeData(scenario, 'base'),
    L: buildSizeData(scenario, 'L'),
    XL: buildSizeData(scenario, 'XL'),
  }
}
