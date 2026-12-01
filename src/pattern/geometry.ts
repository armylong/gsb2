// 纯几何计算：样条路径、弧长表、缺口定位。
// 全部以厘米为模型单位；不依赖 Vue，也不读取任何视图缩放状态。
import type { Pt } from './types'

export const pt = (x: number, y: number): Pt => ({ x, y })
export const clonePt = (p: Pt): Pt => ({ x: p.x, y: p.y })
export const addPt = (a: Pt, b: Pt): Pt => ({ x: a.x + b.x, y: a.y + b.y })
export const subPt = (a: Pt, b: Pt): Pt => ({ x: a.x - b.x, y: a.y - b.y })
export const scalePt = (a: Pt, k: number): Pt => ({ x: a.x * k, y: a.y * k })
export const lerpPt = (a: Pt, b: Pt, t: number): Pt => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
})
export const dist = (a: Pt, b: Pt): number => Math.hypot(a.x - b.x, a.y - b.y)
export const round2 = (v: number): number => Math.round(v * 100) / 100
export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))

export interface CubicSeg {
  p0: Pt
  c1: Pt
  c2: Pt
  p1: Pt
}

/** 有序锚点 -> Catmull-Rom 转三次贝塞尔段（端点用复制邻点处理） */
export function catmullRomSegments(anchors: Pt[]): CubicSeg[] {
  const segs: CubicSeg[] = []
  for (let i = 0; i < anchors.length - 1; i++) {
    const p0 = anchors[i]
    const p1 = anchors[i + 1]
    const prev = anchors[i - 1] ?? p0
    const next = anchors[i + 2] ?? p1
    segs.push({
      p0,
      c1: { x: p0.x + (p1.x - prev.x) / 6, y: p0.y + (p1.y - prev.y) / 6 },
      c2: { x: p1.x - (next.x - p0.x) / 6, y: p1.y - (next.y - p0.y) / 6 },
      p1,
    })
  }
  return segs
}

function cubicPoint(s: CubicSeg, t: number): Pt {
  const mt = 1 - t
  const a = mt * mt * mt
  const b = 3 * mt * mt * t
  const c = 3 * mt * t * t
  const d = t * t * t
  return {
    x: a * s.p0.x + b * s.c1.x + c * s.c2.x + d * s.p1.x,
    y: a * s.p0.y + b * s.c1.y + c * s.c2.y + d * s.p1.y,
  }
}

/** 生成边的 SVG path d（曲边用平滑贝塞尔，直边用折线） */
export function edgePathD(anchors: Pt[], smooth: boolean): string {
  if (anchors.length === 0) return ''
  if (!smooth) {
    return anchors.map((p, i) => `${i === 0 ? 'M' : 'L'} ${f(p.x)} ${f(p.y)}`).join(' ')
  }
  const segs = catmullRomSegments(anchors)
  let d = `M ${f(anchors[0].x)} ${f(anchors[0].y)}`
  for (const s of segs) {
    d += ` C ${f(s.c1.x)} ${f(s.c1.y)}, ${f(s.c2.x)} ${f(s.c2.y)}, ${f(s.p1.x)} ${f(s.p1.y)}`
  }
  return d
}

const f = (v: number): string => (Math.round(v * 1000) / 1000).toString()

/** 高密度采样点（沿参数均匀采样，用于弧长/站位换算） */
export function sampleEdge(anchors: Pt[], smooth: boolean, stepsPerSeg = 28): Pt[] {
  if (!smooth || anchors.length < 3) {
    // 直边或只有两个锚点：直接返回锚点（弦长即精确长度）
    return anchors.map(clonePt)
  }
  const out: Pt[] = []
  const segs = catmullRomSegments(anchors)
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i]
    for (let k = 0; k <= stepsPerSeg; k++) {
      if (i > 0 && k === 0) continue // 跳过段间接点重复
      out.push(cubicPoint(s, k / stepsPerSeg))
    }
  }
  return out
}

export interface ArcTable {
  samples: Pt[]
  cum: number[] // cum[i] = samples[0..i] 的累计弧长
  total: number
}

export function buildArcTable(samples: Pt[]): ArcTable {
  const cum: number[] = [0]
  for (let i = 1; i < samples.length; i++) {
    cum.push(cum[i - 1] + dist(samples[i - 1], samples[i]))
  }
  return { samples, cum, total: cum[cum.length - 1] ?? 0 }
}

export function arcTableFor(anchors: Pt[], smooth: boolean): ArcTable {
  return buildArcTable(sampleEdge(anchors, smooth))
}

/** 按弧长比例 f∈[0,1] 取点，并返回该位置的切向（单位向量）与法向 */
export function pointAtFraction(table: ArcTable, fraction: number): { p: Pt; tangent: Pt; normal: Pt; distance: number } {
  const f = clamp(fraction, 0, 1)
  const target = f * table.total
  const { samples, cum } = table
  if (samples.length < 2 || table.total <= 1e-9) {
    const p = samples[0] ?? pt(0, 0)
    return { p, tangent: pt(1, 0), normal: pt(0, 1), distance: 0 }
  }
  let i = 1
  while (i < cum.length - 1 && cum[i] < target) i++
  const segLen = cum[i] - cum[i - 1] || 1e-9
  const t = clamp((target - cum[i - 1]) / segLen, 0, 1)
  const p = lerpPt(samples[i - 1], samples[i], t)
  let tangent = subPt(samples[i], samples[i - 1])
  const tl = Math.hypot(tangent.x, tangent.y) || 1
  tangent = { x: tangent.x / tl, y: tangent.y / tl }
  const normal = { x: -tangent.y, y: tangent.x }
  return { p, tangent, normal, distance: target }
}

/** 按沿边弧长距离(cm)取比例 f */
export function fractionAtDistance(table: ArcTable, distance: number): number {
  return clamp(distance / table.total, 0, 1)
}

export function bboxOf(points: Pt[]): { minX: number; minY: number; maxX: number; maxY: number } {
  if (points.length === 0) return { minX: 0, minY: 0, maxX: 10, maxY: 10 }
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const p of points) {
    minX = Math.min(minX, p.x)
    minY = Math.min(minY, p.y)
    maxX = Math.max(maxX, p.x)
    maxY = Math.max(maxY, p.y)
  }
  return { minX, minY, maxX, maxY }
}

/** 两点集合之间的线性插值（试算号用） */
export function interpolatePoints(a: Record<string, Pt>, b: Record<string, Pt>, t: number): Record<string, Pt> {
  const out: Record<string, Pt> = {}
  for (const id of Object.keys(a)) {
    out[id] = lerpPt(a[id], b[id] ?? a[id], t)
  }
  return out
}

export function interpolateRecord(a: Record<string, number>, b: Record<string, number>, t: number): Record<string, number> {
  const out: Record<string, number> = {}
  for (const k of Object.keys(a)) out[k] = a[k] + ((b[k] ?? a[k]) - a[k]) * t
  return out
}
