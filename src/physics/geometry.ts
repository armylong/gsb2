// 斜置刻度盒的侧面截面物理模型（纯函数，与 Vue / SVG 无关）
//
// 坐标约定：
//   盒内局部坐标 (x, y)：x 沿盒底从左到右 [0, W]，y 沿左壁从底到顶 [0, H]（数学 y 向上）。
//   角度 thetaDeg：盒子相对竖直姿态的转角，正 = 盒顶向右倾（屏幕上顺时针）。
//   渲染时屏幕坐标为 y 向下，BoxScene 用矩阵
//     screen = C + k * [[cos, sin], [sin, -cos]] * (x, y)
//   因此重力在盒内坐标中的方向为 g = (sinθ, -cosθ)，
//   沿“重力反方向（升高方向）”的坐标为 q(x,y) = -x sinθ + y cosθ；
//   自由液面是 q = L，水占据 q <= L 的一侧。

export type Mode = 'sealed' | 'open'
export type EdgeId = 'left' | 'right' | 'bottom' | 'top'
export type CornerId = 'BL' | 'BR' | 'TR' | 'TL'

export interface Pt {
  x: number
  y: number
}

export interface BoxPreset {
  id: string
  name: string
  dims: string
  /** 截面宽 cm（局部 x） */
  W: number
  /** 截面高 cm（局部 y） */
  H: number
  /** 盒子固定深度 cm（垂直截面，体积 = 截面积 × D，1 cm³ = 1 mL） */
  D: number
  /** 小刻度间距 cm */
  minor: number
  /** 主刻度间距 cm */
  major: number
  /** 推荐倒入量 mL */
  suggestedPour: number
  blurb: string
}

export const BOX_PRESETS: BoxPreset[] = [
  {
    id: 'square',
    name: '正方教学盒',
    dims: '宽 10 · 高 10 · 深 10 cm',
    W: 10,
    H: 10,
    D: 10,
    minor: 0.5,
    major: 1,
    suggestedPour: 500,
    blurb: '正方形截面：注入一半时，转 45° 液面正好是一条对角线。',
  },
  {
    id: 'tall',
    name: '瘦高刻度盒',
    dims: '宽 6 · 高 10 · 深 5 cm',
    W: 6,
    H: 10,
    D: 5,
    minor: 0.5,
    major: 1,
    suggestedPour: 180,
    blurb: '窄而高：180 mL 对应竖直 6 cm，向右溢临界角 arctan(4/3)。',
  },
  {
    id: 'wide',
    name: '宽扁演示盒',
    dims: '宽 12 · 高 8 · 深 10 cm',
    W: 12,
    H: 8,
    D: 10,
    minor: 0.5,
    major: 1,
    suggestedPour: 480,
    blurb: '宽而矮：很小的倾角就能让左右壁读数拉开差距。',
  },
]

export const CAPACITY_ML = (b: BoxPreset): number => b.W * b.H * b.D
/** 竖直标定下，每 1 cm 壁面高度对应的体积 mL */
export const ML_PER_CM = (b: BoxPreset): number => b.W * b.D

export const CORNER_NAMES: Record<CornerId, string> = {
  BL: '左下角',
  BR: '右下角',
  TR: '右上角',
  TL: '左上角',
}

export const EDGE_NAMES: Record<EdgeId, string> = {
  left: '左壁',
  right: '右壁',
  bottom: '底边',
  top: '顶边（开口沿）',
}

export const EDGE_SHORT: Record<EdgeId, string> = {
  left: '左',
  right: '右',
  bottom: '底',
  top: '顶',
}

export interface EdgeDef {
  id: EdgeId
  a: CornerId
  b: CornerId
}

/** 矩形四条边的有向定义（用于求交与刻度方向） */
export const EDGES: EdgeDef[] = [
  { id: 'bottom', a: 'BL', b: 'BR' },
  { id: 'right', a: 'BR', b: 'TR' },
  { id: 'top', a: 'TR', b: 'TL' },
  { id: 'left', a: 'TL', b: 'BL' },
]

export function cornersOf(b: BoxPreset): Record<CornerId, Pt> {
  return {
    BL: { x: 0, y: 0 },
    BR: { x: b.W, y: 0 },
    TR: { x: b.W, y: b.H },
    TL: { x: 0, y: b.H },
  }
}

export function cornerPoint(b: BoxPreset, c: CornerId): Pt {
  return cornersOf(b)[c]
}

export function angleBasis(thetaDeg: number): { s: number; c: number } {
  const t = (thetaDeg * Math.PI) / 180
  return { s: Math.sin(t), c: Math.cos(t) }
}

/** 点在“重力升高方向”上的坐标 */
export function qOf(p: Pt, s: number, c: number): number {
  return -p.x * s + p.y * c
}

export function normalizeTheta(thetaDeg: number): number {
  let t = thetaDeg % 360
  if (t > 180) t -= 360
  if (t < -180) t += 360
  return t
}

const EPS = 1e-9
const MERGE_EPS = 1e-6

function lerp(a: Pt, b: Pt, t: number): Pt {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
}

function dedupePolygon(poly: Pt[]): Pt[] {
  const out: Pt[] = []
  for (const p of poly) {
    const last = out[out.length - 1]
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) > MERGE_EPS) out.push(p)
  }
  if (out.length > 1) {
    const first = out[0]
    const last = out[out.length - 1]
    if (Math.hypot(first.x - last.x, first.y - last.y) <= MERGE_EPS) out.pop()
  }
  return out
}

/** Sutherland–Hodgman：用 q <= L 半平面裁剪矩形 */
export function clipHalfPlane(poly: Pt[], s: number, c: number, L: number): Pt[] {
  if (poly.length === 0) return []
  const f = (p: Pt): number => qOf(p, s, c) - L
  const out: Pt[] = []
  for (let i = 0; i < poly.length; i++) {
    const A = poly[i]
    const B = poly[(i + 1) % poly.length]
    const fA = f(A)
    const fB = f(B)
    const inA = fA <= EPS
    const inB = fB <= EPS
    if (inB) {
      if (!inA && Math.abs(fA - fB) > EPS) out.push(lerp(A, B, fA / (fA - fB)))
      out.push(B)
    } else if (inA && Math.abs(fA - fB) > EPS) {
      out.push(lerp(A, B, fA / (fA - fB)))
    }
  }
  return dedupePolygon(out)
}

export function rectanglePolygon(b: BoxPreset): Pt[] {
  const cs = cornersOf(b)
  return [cs.BL, cs.BR, cs.TR, cs.TL]
}

export function clipRect(b: BoxPreset, thetaDeg: number, L: number): Pt[] {
  const { s, c } = angleBasis(thetaDeg)
  return clipHalfPlane(rectanglePolygon(b), s, c, L)
}

export function polygonArea(poly: Pt[]): number {
  if (poly.length < 3) return 0
  let a = 0
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]
    const q = poly[(i + 1) % poly.length]
    a += p.x * q.y - q.x * p.y
  }
  return Math.abs(a / 2)
}

/** 指定液面高度参数 L 时，盒内水的截面积 cm² */
export function areaAtLevel(b: BoxPreset, thetaDeg: number, L: number): number {
  return polygonArea(clipRect(b, thetaDeg, L))
}

/**
 * 密封盒：给定目标截面积，二分求液面参数 L（体积守恒）。
 * 面积关于 L 单调，角点 q 值给出上下界。
 */
export function levelForArea(b: BoxPreset, thetaDeg: number, targetArea: number): number {
  const { s, c } = angleBasis(thetaDeg)
  const qs = Object.values(cornersOf(b)).map((p) => qOf(p, s, c))
  let lo = Math.min(...qs)
  let hi = Math.max(...qs)
  const target = Math.min(Math.max(targetArea, 0), b.W * b.H)
  for (let i = 0; i < 64; i++) {
    const mid = (lo + hi) / 2
    if (areaAtLevel(b, thetaDeg, mid) < target) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}

/**
 * 开口盒的自由液面平衡位置：开口是整条顶边 y=H（截面中）。
 * 开口容器倾斜时，液面必经过开口沿上重力最低的点（低沿角），
 * 超过该姿态能容纳的水量就会从这里流失。
 */
export function openRim(b: BoxPreset, thetaDeg: number): {
  L: number
  spillCorner: CornerId
  qTL: number
  qTR: number
} {
  const { s, c } = angleBasis(thetaDeg)
  const qTL = qOf({ x: 0, y: b.H }, s, c)
  const qTR = qOf({ x: b.W, y: b.H }, s, c)
  // θ>0（顶向右倾）时 TR 更低；θ<0 时 TL 更低；θ=0 两者等高
  const spillCorner: CornerId = qTR <= qTL ? 'TR' : 'TL'
  return { L: Math.min(qTL, qTR), spillCorner, qTL, qTR }
}

export interface OpenEquilibrium {
  L: number
  spillCorner: CornerId
  poly: Pt[]
  area: number
  /** 该姿态下开口盒最多能留住的体积 mL */
  Vmax: number
}

export function openEquilibrium(b: BoxPreset, thetaDeg: number): OpenEquilibrium {
  const rim = openRim(b, thetaDeg)
  const poly = clipRect(b, thetaDeg, rim.L)
  const area = polygonArea(poly)
  return { L: rim.L, spillCorner: rim.spillCorner, poly, area, Vmax: area * b.D }
}

/** 沿某条边的刻度方向坐标（cm，从该边的规范起点量起） */
export function edgeAlong(edge: EdgeId, p: Pt): number {
  switch (edge) {
    case 'left':
    case 'right':
      return p.y
    case 'bottom':
    case 'top':
      return p.x
  }
}

export interface TickNearest {
  cm: number
  ml: number
  gap: number
}

export function nearestTick(b: BoxPreset, alongCm: number, step: number): TickNearest {
  const cm = Math.round(alongCm / step) * step
  return { cm: Math.round(cm * 1000) / 1000, ml: cm * ML_PER_CM(b), gap: Math.abs(alongCm - cm) }
}

export interface EdgeReading {
  edge: EdgeId
  /** 交点沿该边刻度的读数 cm（连续插值） */
  alongCm: number
  /** 竖直刻度标定体积 mL：竖边即壁面刻度本身，横边取同高度标定 */
  volumeMl: number
  nearestMajor: TickNearest
  nearestMinor: TickNearest
}

export interface Hit {
  id: string
  point: Pt
  /** 该点落在哪些边上（角点会同时属于两条边） */
  edges: EdgeId[]
  /** 若恰为角点 */
  corners: CornerId[]
  readings: EdgeReading[]
  /** 图上标记短标签 */
  chip: string
}

interface RawHit {
  p: Pt
  edge: EdgeId
  corner?: CornerId
}

function collectRawHits(b: BoxPreset, s: number, c: number, L: number): RawHit[] {
  const corners = cornersOf(b)
  const raws: RawHit[] = []
  const onLine = (p: Pt): boolean => Math.abs(qOf(p, s, c) - L) < 1e-7

  for (const e of EDGES) {
    const A = corners[e.a]
    const B = corners[e.b]
    const fA = qOf(A, s, c) - L
    const fB = qOf(B, s, c) - L
    const onA = Math.abs(fA) < 1e-7
    const onB = Math.abs(fB) < 1e-7

    if (onA && onB) {
      raws.push({ p: { ...A }, edge: e.id, corner: e.a })
      raws.push({ p: { ...B }, edge: e.id, corner: e.b })
      continue
    }
    if (onA) {
      raws.push({ p: { ...A }, edge: e.id, corner: e.a })
      continue
    }
    if (onB) {
      raws.push({ p: { ...B }, edge: e.id, corner: e.b })
      continue
    }
    if ((fA < 0) !== (fB < 0)) {
      const t = fA / (fA - fB)
      raws.push({ p: lerp(A, B, t), edge: e.id })
    }
  }
  // 去掉未使用的 onLine 辅助（保留语义清晰）
  void onLine
  return raws
}

function buildHits(b: BoxPreset, s: number, c: number, L: number): Hit[] {
  const raws = collectRawHits(b, s, c, L)
  const groups: RawHit[][] = []
  for (const r of raws) {
    const g = groups.find((grp) => grp.some((q) => Math.hypot(q.p.x - r.p.x, q.p.y - r.p.y) < MERGE_EPS))
    if (g) g.push(r)
    else groups.push([r])
  }

  const hits: Hit[] = []
  groups.forEach((grp, i) => {
    const p = grp[0].p
    const edgeSet = new Set<EdgeId>()
    const cornerSet = new Set<CornerId>()
    for (const r of grp) {
      edgeSet.add(r.edge)
      if (r.corner) cornerSet.add(r.corner)
    }
    const edges = EDGES.map((e) => e.id).filter((id) => edgeSet.has(id))
    const corners = (Object.keys(CORNER_NAMES) as CornerId[]).filter((id) => cornerSet.has(id))
    const readings: EdgeReading[] = edges.map((edge) => {
      const alongCm = edgeAlong(edge, p)
      // 竖边读数就是沿壁高度；横边用交点 y 给出竖直标定体积
      const volumeMl = (edge === 'left' || edge === 'right' ? alongCm : p.y) * ML_PER_CM(b)
      return {
        edge,
        alongCm: Math.round(alongCm * 1000) / 1000,
        volumeMl: Math.round(volumeMl * 100) / 100,
        nearestMajor: nearestTick(b, alongCm, b.major),
        nearestMinor: nearestTick(b, alongCm, b.minor),
      }
    })
    const vertical = readings.find((r) => r.edge === 'left' || r.edge === 'right')
    const primary = vertical ?? readings[0]
    let chip: string
    if (corners.length > 0) {
      const cn = corners.map((k) => CORNER_NAMES[k].replace('角', '')).join('/')
      chip = `${cn} ${primary.alongCm.toFixed(2)}`
    } else {
      chip = `${EDGE_SHORT[primary.edge]} ${primary.alongCm.toFixed(2)}`
    }
    hits.push({
      id: `hit-${i}`,
      point: { x: Math.round(p.x * 1e6) / 1e6, y: Math.round(p.y * 1e6) / 1e6 },
      edges,
      corners,
      readings,
      chip,
    })
  })
  return hits
}

export interface EdgeRow {
  edge: EdgeId
  hits: Hit[]
  status: 'hit' | 'missing'
}

export interface Topology {
  cornerIds: CornerId[]
  distinctEdges: EdgeId[]
  missingEdges: EdgeId[]
  /** 液面是否与某条边重合（满盒/空盒等退化情形） */
  coincidentEdges: EdgeId[]
  notes: string[]
}

export interface Scene {
  theta: number
  s: number
  c: number
  L: number
  poly: Pt[]
  area: number
  V: number
  chord: [Pt, Pt] | null
  hits: Hit[]
  edgeRows: EdgeRow[]
  topology: Topology
  /** 开口状态下液面是否正贴着开口低沿（正在/即将溢流） */
  spillActive: boolean
  spillCorner: CornerId | null
  spillPoint: Pt | null
  /** 当前姿态开口盒的最大持水体积 */
  VmaxOpen: number
}

export function computeScene(b: BoxPreset, thetaDeg: number, V: number, mode: Mode): Scene {
  const theta = normalizeTheta(thetaDeg)
  const { s, c } = angleBasis(theta)
  const targetArea = Math.min(Math.max(V / b.D, 0), b.W * b.H)
  const eq = openEquilibrium(b, theta)

  let L: number
  let spillActive = false
  let spillCorner: CornerId | null = null
  let spillPoint: Pt | null = null

  if (mode === 'open' && V >= eq.Vmax - 1e-6) {
    // 水量等于该姿态开口极限：液面经过最低开口角
    L = eq.L
    spillActive = true
    spillCorner = eq.spillCorner
    spillPoint = cornerPoint(b, eq.spillCorner)
  } else {
    L = levelForArea(b, theta, targetArea)
  }

  const poly = clipRect(b, theta, L)
  const area = polygonArea(poly)
  const hits = buildHits(b, s, c, L)

  const edgeRows: EdgeRow[] = EDGES.map((e) => ({
    edge: e.id,
    hits: hits.filter((h) => h.edges.includes(e.id)),
    status: hits.some((h) => h.edges.includes(e.id)) ? 'hit' : 'missing',
  }))

  const cornerIds = Array.from(new Set(hits.flatMap((h) => h.corners)))
  const distinctEdges = EDGES.map((e) => e.id).filter((id) => hits.some((h) => h.edges.includes(id)))
  const missingEdges = EDGES.map((e) => e.id).filter((id) => !distinctEdges.includes(id))
  const coincidentEdges = EDGES.filter((e) => {
    const A = cornersOf(b)[e.a]
    const B = cornersOf(b)[e.b]
    return Math.abs(qOf(A, s, c) - L) < 1e-7 && Math.abs(qOf(B, s, c) - L) < 1e-7
  }).map((e) => e.id)

  const notes: string[] = []
  if (cornerIds.length > 0) {
    notes.push(`液面经过角点：${cornerIds.map((k) => CORNER_NAMES[k]).join('、')}（一个交点同时落在两条边上）`)
  }
  if (coincidentEdges.length > 0) {
    notes.push(`液面与${coincidentEdges.map((e) => EDGE_NAMES[e]).join('、')}重合（满盒或空盒的退化姿态）`)
  }
  if (distinctEdges.length >= 3 && cornerIds.length === 0) {
    notes.push(`液面同时接触 ${distinctEdges.length} 条边`)
  }
  if (missingEdges.length > 0) {
    notes.push(`液面已离开${missingEdges.map((e) => EDGE_NAMES[e]).join('、')}，该边没有交点读数`)
  }
  if (notes.length === 0) {
    notes.push('常规状态：液面与两条边各有一个交点，左右壁读数可直接对比')
  }

  // 液面弦端点：所有交点沿液面方向 d=(c,s) 投影的极值
  let chord: [Pt, Pt] | null = null
  if (hits.length >= 2) {
    const d = { x: c, y: s }
    const projected = hits.map((h) => ({ p: h.point, t: h.point.x * d.x + h.point.y * d.y }))
    projected.sort((a, b2) => a.t - b2.t)
    chord = [projected[0].p, projected[projected.length - 1].p]
  }

  return {
    theta,
    s,
    c,
    L,
    poly,
    area,
    V: area * b.D,
    chord,
    hits,
    edgeRows,
    topology: { cornerIds, distinctEdges, missingEdges, coincidentEdges, notes },
    spillActive,
    spillCorner,
    spillPoint,
    VmaxOpen: eq.Vmax,
  }
}

/**
 * 求开口盒在给定水量、给定转动方向下，开始溢流的临界角（度，非负幅值）。
 * Veq(θ) 在 [0,180] 单调下降；二分找 Veq(theta)=V。
 * dir=+1 向右（TR 低沿），dir=-1 向左（TL 低沿），由 theta 符号体现。
 */
export function findSpillOnset(b: BoxPreset, V: number, dir: 1 | -1): number | null {
  if (V <= 1e-9) return 0
  if (V >= CAPACITY_ML(b) - 1e-9) return 0
  const f = (mag: number): number => openEquilibrium(b, dir * mag).Vmax - V
  // f(0)=cap-V>0；f(180)≈0-V<0
  let lo = 0
  let hi = 180
  if (f(hi) > 0) return null
  for (let i = 0; i < 64; i++) {
    const mid = (lo + hi) / 2
    if (f(mid) > 0) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}

/** 鼠标/指针相对画布中心的极角（屏幕坐标，y 向下），换算为本模型 theta */
export function polarToTheta(dx: number, dy: number): number {
  const alpha = (Math.atan2(dy, dx) * 180) / Math.PI // 屏幕极角，右=0，下=90
  return normalizeTheta(alpha + 90) // theta=0 时盒顶朝屏幕上方（alpha=-90）
}
