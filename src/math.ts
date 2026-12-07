import { Gap, Point, Segment, Series } from './types'

export function sortPoints(points: Point[]): Point[] {
  return [...points].sort((a, b) => a.t - b.t)
}

/** 折线假设: t 时刻的线性插值; 超出读数范围返回 null */
export function valueLinear(points: Point[], t: number): number | null {
  if (points.length === 0) return null
  if (t < points[0].t || t > points[points.length - 1].t) return null
  if (points.length === 1) return points[0].v
  let lo = 0
  let hi = points.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (points[mid].t <= t) lo = mid
    else hi = mid
  }
  const a = points[lo]
  const b = points[hi]
  if (b.t === a.t) return a.v
  const k = (t - a.t) / (b.t - a.t)
  return a.v + (b.v - a.v) * k
}

/** 阶梯假设: 保持上一次读数直到下一次读数; 首次读数之前返回 null */
export function valueStep(points: Point[], t: number): number | null {
  if (points.length === 0) return null
  if (t < points[0].t) return null
  let v = points[0].v
  for (const p of points) {
    if (p.t <= t) v = p.v
    else break
  }
  return v
}

export function gapAt(gaps: Gap[], t: number): Gap | undefined {
  return gaps.find((g) => t > g.start && t < g.end)
}

function gapHasPoints(series: Series, gap: Gap): boolean {
  return series.points.some((p) => p.t > gap.start && p.t < gap.end)
}

/**
 * 把选区 [a,b] 切成基本小段:
 * 以所有读数时刻和缺测区间边界为断点, 使每小段内部
 * 不含任何读数点、不跨越缺测边界, 因此每段的积分可以精确写出。
 * 首/尾被选区端点截断的部分天然成为独立小段。
 */
export function decompose(series: Series, a: number, b: number): Segment[] {
  if (b <= a) return []
  const cuts = new Set<number>([a, b])
  for (const p of series.points) if (p.t > a && p.t < b) cuts.add(p.t)
  for (const g of series.gaps) {
    if (g.start > a && g.start < b) cuts.add(g.start)
    if (g.end > a && g.end < b) cuts.add(g.end)
  }
  const xs = [...cuts].sort((x, y) => x - y)
  const segs: Segment[] = []
  for (let i = 0; i < xs.length - 1; i++) {
    const s = xs[i]
    const e = xs[i + 1]
    if (e - s <= 0) continue
    const mid = (s + e) / 2
    const gap = gapAt(series.gaps, mid)
    const filled = gap ? gapHasPoints(series, gap) : false
    if (gap && !filled) {
      // 仪器休息/漏记且未补录: 两种假设都无法从样例判断
      segs.push({ start: s, end: e, status: 'unknown', linear: null, step: null, gapId: gap.id })
      continue
    }
    const vLs = valueLinear(series.points, s)
    const vLe = valueLinear(series.points, e)
    const vSs = valueStep(series.points, s)
    const linear = vLs !== null && vLe !== null ? ((vLs + vLe) / 2) * (e - s) : null
    const step = vSs !== null ? vSs * (e - s) : null
    const status = linear === null && step === null ? 'unknown' : gap ? 'backfilled' : 'ok'
    segs.push({
      start: s,
      end: e,
      status,
      linear,
      step,
      gapId: gap?.id,
    })
  }
  return segs
}

export interface HypTotal {
  /** 已确定部分的合计 mL */
  known: number
  /** 是否存在无法判断的小段 */
  hasUnknown: boolean
  /** 无法判断段的时长合计 s */
  unknownDuration: number
}

export function totalFor(segs: Segment[], key: 'linear' | 'step'): HypTotal {
  let known = 0
  let hasUnknown = false
  let unknownDuration = 0
  for (const s of segs) {
    const v = s[key]
    if (v === null) {
      hasUnknown = true
      unknownDuration += s.end - s.start
    } else {
      known += v
    }
  }
  return { known, hasUnknown, unknownDuration }
}

/** 已核对小段的稳定键: 用秒为单位的起止, 与显示单位无关 */
export function segKey(seriesId: string, start: number, end: number): string {
  return `${seriesId}|${start.toFixed(6)}|${end.toFixed(6)}`
}
