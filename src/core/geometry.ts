// 纯几何计算：向量、直线、透视诊断、修正计划
import {
  ALIGN_ANGLE_DEG,
  MERGE_TOL,
  MIN_EDGE_LEN,
  VERTICAL_NEAR_DEG,
  type DocSnapshot,
  type Edge,
  type GroupId,
  type Pt,
  type ScenePreset,
  type Vec,
} from './types'

export const v = (x: number, y: number): Vec => ({ x, y })
export const add = (a: Vec, b: Vec): Vec => ({ x: a.x + b.x, y: a.y + b.y })
export const sub = (a: Vec, b: Vec): Vec => ({ x: a.x - b.x, y: a.y - b.y })
export const mul = (a: Vec, s: number): Vec => ({ x: a.x * s, y: a.y * s })
export const dot = (a: Vec, b: Vec): number => a.x * b.x + a.y * b.y
export const cross = (a: Vec, b: Vec): number => a.x * b.y - a.y * b.x
export const len = (a: Vec): number => Math.hypot(a.x, a.y)
export const dist = (a: Vec, b: Vec): number => Math.hypot(a.x - b.x, a.y - b.y)
export const deg = (rad: number): number => (rad * 180) / Math.PI
export const clamp = (x: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, x))
export const round1 = (x: number): number => Math.round(x * 10) / 10
export const round2 = (x: number): number => Math.round(x * 100) / 100

export function pointMap(doc: DocSnapshot | ScenePreset): Map<string, Pt> {
  return new Map(doc.points.map((p) => [p.id, p]))
}

export function edgePoints(
  doc: DocSnapshot | ScenePreset,
  e: Edge,
): [Pt, Pt] | null {
  const pa = doc.points.find((p) => p.id === e.a)
  const pb = doc.points.find((p) => p.id === e.b)
  if (!pa || !pb) return null
  return [pa, pb]
}

/** 直线一般式 A*x + B*y + C = 0（由两点确定） */
export interface LineEq {
  A: number
  B: number
  C: number
}

export function lineThrough(a: Vec, b: Vec): LineEq {
  // A = y1 - y2, B = x2 - x1, C = x1*y2 - x2*y1
  return {
    A: a.y - b.y,
    B: b.x - a.x,
    C: a.x * b.y - b.x * a.y,
  }
}

export function pointLineDistance(p: Vec, l: LineEq): number {
  const den = Math.hypot(l.A, l.B)
  if (den < 1e-9) return Infinity
  return Math.abs(l.A * p.x + l.B * p.y + l.C) / den
}

/** 无向直线夹角（度，0..90） */
export function lineAngleDeg(l1: LineEq, l2: LineEq): number {
  const n1 = Math.hypot(l1.A, l1.B)
  const n2 = Math.hypot(l2.A, l2.B)
  if (n1 < 1e-9 || n2 < 1e-9) return 90
  // 方向向量可取 (B, -A)
  const cos = Math.abs((l1.B * l2.B + l1.A * l2.A) / (n1 * n2))
  return deg(Math.acos(clamp(cos, 0, 1)))
}

/** 边方向与竖直方向的夹角（度，0=完全竖直） */
export function angleFromVertical(a: Vec, b: Vec): number {
  const d = sub(b, a)
  const L = len(d)
  if (L < 1e-9) return 90
  // 竖直方向 (0,1)
  const c = Math.abs(d.y) / L
  return deg(Math.acos(clamp(c, 0, 1)))
}

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

/** 无限直线（过 a、b）与矩形求交，返回裁剪后的线段两端（Liang–Barsky） */
export function clipLineToRect(a: Vec, b: Vec, r: Rect): [Vec, Vec] | null {
  const dx = b.x - a.x
  const dy = b.y - a.y
  // 参数 t：点 = a + t*(b-a)；不限定 t∈[0,1]， thus 裁剪的是无限直线
  let t0 = -Infinity
  let t1 = Infinity
  const p = [-dx, dx, -dy, dy]
  const q = [a.x - r.x, r.x + r.w - a.x, a.y - r.y, r.y + r.h - a.y]
  for (let i = 0; i < 4; i++) {
    if (Math.abs(p[i]) < 1e-12) {
      if (q[i] < 0) return null
    } else {
      const t = q[i] / p[i]
      if (p[i] < 0) {
        if (t > t1) return null
        if (t > t0) t0 = t
      } else {
        if (t < t0) return null
        if (t < t1) t1 = t
      }
    }
  }
  if (!isFinite(t0) || !isFinite(t1) || t0 > t1) return null
  return [
    { x: a.x + t0 * dx, y: a.y + t0 * dy },
    { x: a.x + t1 * dx, y: a.y + t1 * dy },
  ]
}

/** 边的延长线与水平线 y=hY 的交点 x；平行（近水平）返回 null */
export function horizonCrossingX(a: Vec, b: Vec, hY: number): number | null {
  const dy = b.y - a.y
  if (Math.abs(dy) < 1e-6) return null
  const t = (hY - a.y) / dy
  return a.x + t * (b.x - a.x)
}

/** 点到直线的垂足 */
export function footOnLine(p: Vec, l: LineEq): Vec {
  const den = l.A * l.A + l.B * l.B
  if (den < 1e-12) return { ...p }
  const k = (l.A * p.x + l.B * p.y + l.C) / den
  return { x: p.x - l.A * k, y: p.y - l.B * k }
}

export type CheckStatus = 'ok' | 'off' | 'bad-angle' | 'short' | 'vertical'

export interface EdgeCheck {
  edge: Edge
  pa: Pt
  pb: Pt
  length: number
  verticalAngle: number
  short: boolean
  nearVertical: boolean
  /** 几何上能否参与收敛检查（短/近竖直默认不能，除非 forceCheck） */
  eligible: boolean
  forced: boolean
  status: CheckStatus
  /** 边所在直线到本组消失点的垂直距离（世界单位） */
  vpDistance: number | null
  /** 边方向与「端点→VP」方向的夹角误差（度） */
  angleError: number | null
  /** 延长线与水平线交点 x */
  horizonX: number | null
  /** 该交点与 VP x 的差（正=交点在 VP 右侧） */
  horizonDelta: number | null
  /** VP 到边直线的垂足 */
  foot: Vec | null
  /** 给学生看的一句话结论 */
  verdict: string
}

export function vpOf(doc: DocSnapshot | ScenePreset, g: GroupId): Vec {
  return { x: doc.vpX[g], y: doc.horizonY }
}

export function diagnoseEdge(
  doc: DocSnapshot | ScenePreset,
  edge: Edge,
): EdgeCheck | null {
  const pts = edgePoints(doc, edge)
  if (!pts) return null
  const [pa, pb] = pts
  const length = dist(pa, pb)
  const vAng = angleFromVertical(pa, pb)
  const short = length < MIN_EDGE_LEN
  const nearVertical = vAng < VERTICAL_NEAR_DEG
  const forced = edge.forceCheck === true
  const eligible = edge.group !== null && (!short && !nearVertical || forced)

  const base: EdgeCheck = {
    edge,
    pa,
    pb,
    length,
    verticalAngle: vAng,
    short,
    nearVertical,
    eligible,
    forced,
    status: 'ok',
    vpDistance: null,
    angleError: null,
    horizonX: null,
    horizonDelta: null,
    foot: null,
    verdict: '',
  }

  if (!edge.group) {
    base.status = 'vertical'
    base.verdict = '自由线：未指定消失方向，不参与收敛检查'
    return base
  }

  if (nearVertical && !forced) {
    base.status = 'vertical'
    base.verdict = `近竖直（偏离竖直 ${round1(vAng)}°）：两点透视中竖直边应保持竖直，默认不参与 A/B 收敛检查`
    return base
  }
  if (short && !forced) {
    base.status = 'short'
    base.verdict = `边长仅 ${round1(length)}（< ${MIN_EDGE_LEN}）：方向不稳，默认不参与检查；可手动确认参与`
    return base
  }

  const vp = vpOf(doc, edge.group)
  const line = lineThrough(pa, pb)
  const vpDist = pointLineDistance(vp, line)
  const foot = footOnLine(vp, line)
  const hx = horizonCrossingX(pa, pb, doc.horizonY)
  const hvLine = lineThrough(pa, vp)
  const angleErr = lineAngleDeg(line, hvLine)
  const hDelta = hx === null ? null : hx - vp.x

  base.vpDistance = vpDist
  base.angleError = angleErr
  base.horizonX = hx
  base.horizonDelta = hDelta
  base.foot = foot

  if (angleErr <= ALIGN_ANGLE_DEG && vpDist <= 2.2) {
    base.status = 'ok'
    base.verdict = `已对齐 VP-${edge.group}（方向误差 ${round2(angleErr)}°）`
  } else if (angleErr <= 4) {
    base.status = 'off'
    base.verdict = `轻微偏差：方向误差 ${round2(angleErr)}°，延长线在水平线处偏离 VP-${edge.group} ${round1(Math.abs(hDelta ?? 0))} 单位`
  } else {
    base.status = 'bad-angle'
    const dir = (hDelta ?? 0) >= 0 ? '右' : '左'
    base.verdict = `对不上：方向误差 ${round1(angleErr)}°，延长线交水平线于 x=${round1(hx ?? NaN)}，在 VP-${edge.group}（x=${round1(vp.x)}）${dir}侧 ${round1(Math.abs(hDelta ?? 0))} 单位`
  }
  return base
}

export function diagnoseAll(doc: DocSnapshot | ScenePreset): EdgeCheck[] {
  return doc.edges
    .map((e) => diagnoseEdge(doc, e))
    .filter((c): c is EdgeCheck => c !== null)
}

/** 边在画纸外扩区域中的延长线段（用于画板上的虚线参照） */
export function extensionSegment(
  doc: DocSnapshot & { paper: { w: number; h: number } },
  e: Edge,
  expand = 2600,
): [Vec, Vec] | null {
  const pts = edgePoints(doc, e)
  if (!pts) return null
  const [pa, pb] = pts
  const r: Rect = {
    x: -expand,
    y: -expand,
    w: doc.paper.w + expand * 2,
    h: doc.paper.h + expand * 2,
  }
  return clipLineToRect(pa, pb, r)
}

// ---------- 整组修正计划 ----------

export interface CorrectOptions {
  group: GroupId
  edgeIds: string[]
  /** 全局固定策略：none = 两端都可做最小位移拟合；start/end = 固定每条边的该端 */
  pin: 'none' | 'start' | 'end'
  /** 保留被 ≥2 条边共用的角点（视为固定） */
  preserveShared: boolean
  /** 每条边单独的固定端覆盖：'a'/'b' 固定该端；null 表示该边两端自由；缺省跟随 pin */
  pinEnds?: Record<string, 'a' | 'b' | null>
}

export interface PointMove {
  id: string
  from: Vec
  to: Vec
  /** 该移动影响到的全部边 id */
  incidentEdgeIds: string[]
}

export interface Conflict {
  kind: 'overconstrained' | 'shared-target'
  message: string
  edgeIds: string[]
  pointId?: string
}

export interface CorrectPlan {
  moves: PointMove[]
  conflictEdgeIds: Set<string>
  conflicts: Conflict[]
  collateral: { pointId: string; edgeIds: string[] }[]
}

function cloneDoc(doc: DocSnapshot): DocSnapshot {
  return {
    horizonY: doc.horizonY,
    vpX: { ...doc.vpX },
    points: doc.points.map((p) => ({ ...p })),
    edges: doc.edges.map((e) => ({ ...e })),
  }
}

export function snapshotOf(preset: ScenePreset): DocSnapshot {
  return cloneDoc(preset)
}

interface EdgeSolution {
  edgeId: string
  aId: string
  bId: string
  targetA: Vec
  targetB: Vec
  blocked: boolean
}

/** 点 r 投影到过 q、方向为 vp-q 的直线上（固定 q 端时的最小位移目标） */
function projectOntoRay(r: Vec, q: Vec, vp: Vec): Vec {
  const d = sub(vp, q)
  const dd = dot(d, d)
  if (dd < 1e-9) return { ...r }
  const t = dot(sub(r, q), d) / dd
  return add(q, mul(d, t))
}

/** 两端自由时，过固定点 vp 的最小二乘最佳拟合直线方向（主特征向量） */
function bestFitDirection(pa: Vec, pb: Vec, vp: Vec): Vec {
  const wA = sub(pa, vp)
  const wB = sub(pb, vp)
  const sxx = wA.x * wA.x + wB.x * wB.x
  const syy = wA.y * wA.y + wB.y * wB.y
  const sxy = wA.x * wA.y + wB.x * wB.y
  const tr = sxx + syy
  const disc = Math.sqrt(Math.max(0, (sxx - syy) ** 2 + 4 * sxy * sxy))
  const lambda1 = (tr + disc) / 2
  let ux: number
  let uy: number
  if (Math.abs(sxy) > 1e-9) {
    ux = sxy
    uy = lambda1 - sxx
  } else if (sxx >= syy) {
    ux = 1
    uy = 0
  } else {
    ux = 0
    uy = 1
  }
  const ul = Math.hypot(ux, uy) || 1
  return { x: ux / ul, y: uy / ul }
}

/**
 * 计算一组同方向边的参照修正计划（不直接改文档）。
 * 流程：先逐边求解决策（固定端投影 / 两端最佳拟合 / 双端固定校验），
 * 再在共享角点处合并各边提案；同一角点被要求移到互不一致的位置时，
 * 把相关边标记为冲突并从移动计划中剔除，其余边照常给出最小位移。
 */
export function planCorrection(doc: DocSnapshot, opt: CorrectOptions): CorrectPlan {
  const conflicts: Conflict[] = []
  const conflictEdgeIds = new Set<string>()

  const byId = new Map(doc.points.map((p) => [p.id, p]))
  const incident = new Map<string, string[]>()
  for (const e of doc.edges) {
    for (const pid of [e.a, e.b]) {
      const arr = incident.get(pid) ?? []
      arr.push(e.id)
      incident.set(pid, arr)
    }
  }
  const degree = (pid: string): number => new Set(incident.get(pid) ?? []).size

  const chosen = doc.edges.filter(
    (e) => e.group === opt.group && opt.edgeIds.includes(e.id),
  )
  const chosenIds = new Set(chosen.map((e) => e.id))
  const vp = vpOf(doc, opt.group)

  // 点级固定集合：被任一固定规则命中的角点不参与移动
  const pinned = new Map<string, string>()
  const pinPoint = (pid: string, reason: string) => {
    if (!pinned.has(pid)) pinned.set(pid, reason)
  }
  for (const e of chosen) {
    const override = opt.pinEnds?.[e.id]
    const mode: 'none' | 'start' | 'end' =
      override === undefined ? opt.pin : override === null ? 'none' : override === 'a' ? 'start' : 'end'
    if (mode === 'start') pinPoint(e.a, '固定指定端')
    if (mode === 'end') pinPoint(e.b, '固定指定端')
  }
  if (opt.preserveShared) {
    for (const pid of doc.points.map((p) => p.id)) {
      if (degree(pid) >= 2) pinPoint(pid, '保留两条边共用的角点')
    }
  }

  // 1) 逐边求解
  const solutions = new Map<string, EdgeSolution>()
  for (const e of chosen) {
    const pa = byId.get(e.a)
    const pb = byId.get(e.b)
    if (!pa || !pb) continue
    const aPinned = pinned.has(e.a)
    const bPinned = pinned.has(e.b)
    const label = e.label ?? e.id

    if (aPinned && bPinned) {
      const chk = diagnoseEdge(doc, e)
      const aligned =
        chk?.angleError !== null &&
        chk?.angleError !== undefined &&
        chk.angleError <= ALIGN_ANGLE_DEG
      solutions.set(e.id, {
        edgeId: e.id, aId: e.a, bId: e.b,
        targetA: { x: pa.x, y: pa.y }, targetB: { x: pb.x, y: pb.y },
        blocked: !aligned,
      })
      if (!aligned) {
        conflictEdgeIds.add(e.id)
        const reasons = [pinned.get(e.a), pinned.get(e.b)].filter(Boolean)
        conflicts.push({
          kind: 'overconstrained',
          edgeIds: [e.id],
          message: `边 ${e.id}「${label}」两端都被固定（${[...new Set(reasons)].join('；')}），但延长线不经过 VP-${opt.group}，无法在不动端点的情况下修正`,
        })
      }
      continue
    }

    if (aPinned || bPinned) {
      const q = aPinned ? pa : pb
      const r = aPinned ? pb : pa
      const target = projectOntoRay(r, q, vp)
      solutions.set(e.id, {
        edgeId: e.id, aId: e.a, bId: e.b,
        targetA: aPinned ? { x: pa.x, y: pa.y } : target,
        targetB: bPinned ? { x: pb.x, y: pb.y } : target,
        blocked: false,
      })
      continue
    }

    const u = bestFitDirection(pa, pb, vp)
    const tA = dot(sub(pa, vp), u)
    const tB = dot(sub(pb, vp), u)
    solutions.set(e.id, {
      edgeId: e.id, aId: e.a, bId: e.b,
      targetA: add(vp, mul(u, tA)),
      targetB: add(vp, mul(u, tB)),
      blocked: false,
    })
  }

  // 2) 收集每个角点来自各边解的提案，检测共享点冲突
  const proposals = new Map<string, { target: Vec; edgeId: string }[]>()
  const collect = (pid: string, target: Vec, edgeId: string) => {
    const arr = proposals.get(pid) ?? []
    arr.push({ target, edgeId })
    proposals.set(pid, arr)
  }
  for (const sol of solutions.values()) {
    if (sol.blocked) continue
    collect(sol.aId, sol.targetA, sol.edgeId)
    collect(sol.bId, sol.targetB, sol.edgeId)
  }

  for (const [pid, list] of proposals) {
    if (pinned.has(pid)) continue
    if (list.length <= 1) continue
    const t0 = list[0].target
    if (list.every((d2) => dist(d2.target, t0) <= MERGE_TOL)) continue
    const edgeIdsHere = [...new Set(list.map((d2) => d2.edgeId))]
    for (const eid of edgeIdsHere) {
      conflictEdgeIds.add(eid)
      const sol = solutions.get(eid)
      if (sol) sol.blocked = true
    }
    const p = byId.get(pid)
    conflicts.push({
      kind: 'shared-target',
      pointId: pid,
      edgeIds: edgeIdsHere,
      message: `共用角点 ${pid}${p ? `（当前坐标 ${round1(p.x)}, ${round1(p.y)}）` : ''} 被边 ${edgeIdsHere.join('、')} 要求移到互不一致的位置（最大相差 ${round1(
        Math.max(...list.map((d2) => dist(d2.target, t0))),
      )} 单位）；无法同时满足。可改为「固定某端」、勾选「保留共用角点」，或在各行单独钉住端点`,
    })
  }

  // 3) 用未阻塞解的提案生成最终移动（冲突边已剔除，剩余提案自然一致）
  const finalProps = new Map<string, Vec[]>()
  for (const sol of solutions.values()) {
    if (sol.blocked) continue
    const push = (pid: string, t: Vec) => {
      const arr = finalProps.get(pid) ?? []
      arr.push(t)
      finalProps.set(pid, arr)
    }
    push(sol.aId, sol.targetA)
    push(sol.bId, sol.targetB)
  }

  const moves: PointMove[] = []
  for (const [pid, targets] of finalProps) {
    if (pinned.has(pid)) continue
    const p = byId.get(pid)
    if (!p) continue
    const target =
      targets.length === 1
        ? targets[0]
        : mul(
            targets.reduce((acc, t) => add(acc, t), v(0, 0)),
            1 / targets.length,
          )
    if (dist(p, target) < 0.35) continue
    moves.push({
      id: pid,
      from: { x: p.x, y: p.y },
      to: target,
      incidentEdgeIds: incident.get(pid) ?? [],
    })
  }

  // 附带影响：移动的角点还被修正组之外的边引用（如另一方向组/自由竖边）
  const collateral: CorrectPlan['collateral'] = []
  for (const m of moves) {
    const outside = (incident.get(m.id) ?? []).filter((eid) => !chosenIds.has(eid))
    if (outside.length) collateral.push({ pointId: m.id, edgeIds: outside })
  }

  return { moves, conflictEdgeIds, conflicts, collateral }
}

/** 把计划应用到文档副本，返回新文档（供 store 提交） */
export function applyPlan(doc: DocSnapshot, plan: CorrectPlan): DocSnapshot {
  const next = cloneDoc(doc)
  const targetById = new Map(plan.moves.map((m) => [m.id, m.to]))
  next.points = next.points.map((p) =>
    targetById.has(p.id) ? { ...p, ...targetById.get(p.id)! } : p,
  )
  return next
}

/** 统计一组边的整体对齐情况，用于面板摘要 */
export function groupSummary(doc: DocSnapshot, g: GroupId) {
  const checks = diagnoseAll(doc).filter((c) => c.edge.group === g)
  const active = checks.filter((c) => c.eligible)
  const bad = active.filter((c) => c.status !== 'ok')
  return {
    total: checks.length,
    eligible: active.length,
    bad: bad.length,
    maxAngle: active.reduce((m, c) => Math.max(m, c.angleError ?? 0), 0),
  }
}

export type { ScenePreset }
