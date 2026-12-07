// 校准模型：把「练习钟盘面读数」换算成「共同参考时间」。
// 每个钟独立建模；校准点来自若干同一时刻的对时组。
// 换算方向是 读数 -> 参考时间，因此分段按钟面读数排序后做分段线性。

import type { CalibGroup, CalibIssue, ClockId, Converted, ConvKind } from './types'

export interface ClockPoint {
  groupId: string
  ref: number
  reading: number
}

export interface ClockModel {
  clock: ClockId
  points: ClockPoint[]
  /** 按读数升序排列的点（换算用）。 */
  byReading: ClockPoint[]
  /** 按参考时间升序排列的点（走速/倒挂检查用）。 */
  byRef: ClockPoint[]
  issues: CalibIssue[]
  /** 首尾两个对时点给出的平均走速：钟面秒 / 参考秒。 */
  rate: number | null
  /** 相对 1.0 的日偏差（秒/天）。 */
  dailyDrift: number | null
  usable: boolean
}

const EPS = 1e-6

export function pointsForClock(groups: CalibGroup[], clock: ClockId): ClockPoint[] {
  const out: ClockPoint[] = []
  for (const g of groups) {
    const reading = clock === 'A' ? g.aReading : g.bReading
    if (reading !== null && Number.isFinite(reading) && Number.isFinite(g.refTime)) {
      out.push({ groupId: g.id, ref: g.refTime, reading })
    }
  }
  return out
}

/** 检测同一钟校准数据中的时序倒挂 / 同读数冲突，返回问题与涉及组 id。 */
export function detectIssues(clock: ClockId, points: ClockPoint[]): CalibIssue[] {
  const issues: CalibIssue[] = []
  const byRef = [...points].sort((p, q) => p.ref - q.ref)
  for (let i = 0; i < byRef.length; i++) {
    for (let j = i + 1; j < byRef.length; j++) {
      const p = byRef[i] // 参考时刻更早
      const q = byRef[j] // 参考时刻更晚
      if (q.reading + EPS < p.reading) {
        issues.push({
          clock,
          kind: 'inversion',
          groupIds: [p.groupId, q.groupId],
          message: `钟 ${clock}：参考 ${fmt(p.ref)} 的盘面读数 ${fmt(p.reading)} 反而晚于参考 ${fmt(q.ref)} 的读数 ${fmt(q.reading)}（本钟读数随参考时间倒退）`,
        })
      } else if (Math.abs(q.reading - p.reading) <= EPS && q.ref !== p.ref) {
        issues.push({
          clock,
          kind: 'equal-reading',
          groupIds: [p.groupId, q.groupId],
          message: `钟 ${clock}：两个不同参考时刻（${fmt(p.ref)}、${fmt(q.ref)}）记下了相同盘面读数 ${fmt(p.reading)}`,
        })
      }
    }
  }
  return issues
}

function fmt(sec: number): string {
  const s = Math.round(sec)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = s % 60
  const p = (n: number) => n.toString().padStart(2, '0')
  return `${p(h)}:${p(m)}:${p(r)}`
}

export function buildClockModel(clock: ClockId, groups: CalibGroup[]): ClockModel {
  const points = pointsForClock(groups, clock)
  const issues = detectIssues(clock, points)
  const byReading = [...points].sort((p, q) => p.reading - q.reading || p.ref - q.ref)
  const byRef = [...points].sort((p, q) => p.ref - q.ref || p.reading - q.reading)

  let rate: number | null = null
  let dailyDrift: number | null = null
  if (byRef.length >= 2) {
    const first = byRef[0]
    const last = byRef[byRef.length - 1]
    const dRef = last.ref - first.ref
    if (Math.abs(dRef) > EPS) {
      rate = (last.reading - first.reading) / dRef
      dailyDrift = (rate - 1) * 86400
    }
  }

  return {
    clock,
    points,
    byReading,
    byRef,
    issues,
    rate,
    dailyDrift,
    usable: points.length >= 2,
  }
}

export interface ConvertResult extends Converted {}

/** 用模型把一条原始读数换算为参考时间；返回内插/外推/不可换算分类。 */
export function convertReading(model: ClockModel, reading: number, eventId = ''): ConvertResult {
  const base: Converted = { eventId, clock: model.clock, ref: null, kind: 'none' }
  const pts = model.byReading
  if (pts.length === 0) return base

  // 只有一个校准点：无法确定走速，退化为「读数即参考」的平移不可行——
  // 这里用单点 + 假定速率 1（仅给位置，标记 none 之外的 extrap? ）。
  if (pts.length === 1) {
    const p = pts[0]
    return {
      ...base,
      ref: p.ref + (reading - p.reading),
      kind: 'extrap',
      slope: 1,
      segment: { readingFrom: p.reading, readingTo: p.reading, refFrom: p.ref, refTo: p.ref },
    }
  }

  // 落在某两个相邻校准读数之间 -> 分段内插
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i]
    const p1 = pts[i + 1]
    const lo = Math.min(p0.reading, p1.reading)
    const hi = Math.max(p0.reading, p1.reading)
    if (reading >= lo - EPS && reading <= hi + EPS) {
      const dR = p1.reading - p0.reading
      const dT = p1.ref - p0.ref
      if (Math.abs(dR) <= EPS) {
        // 同读数冲突段：无法线性，取两端参考中点并标注
        return {
          ...base,
          ref: (p0.ref + p1.ref) / 2,
          kind: 'interp',
          segment: { readingFrom: p0.reading, readingTo: p1.reading, refFrom: p0.ref, refTo: p1.ref },
          slope: undefined,
        }
      }
      const k = (reading - p0.reading) / dR
      return {
        ...base,
        ref: p0.ref + k * dT,
        kind: 'interp',
        slope: dT / dR,
        segment: { readingFrom: p0.reading, readingTo: p1.reading, refFrom: p0.ref, refTo: p1.ref },
      }
    }
  }

  // 在校准读数范围之外 -> 用最近一段的斜率外推
  const first = pts[0]
  if (reading < first.reading) {
    const p0 = pts[0]
    const p1 = pts[1]
    const dR = p1.reading - p0.reading
    const dT = p1.ref - p0.ref
    const slope = Math.abs(dR) > EPS ? dT / dR : 1
    return {
      ...base,
      ref: p0.ref + (reading - p0.reading) * slope,
      kind: 'extrap',
      slope,
      segment: { readingFrom: p0.reading, readingTo: p1.reading, refFrom: p0.ref, refTo: p1.ref },
    }
  }
  const p0 = pts[pts.length - 2]
  const p1 = pts[pts.length - 1]
  const dR = p1.reading - p0.reading
  const dT = p1.ref - p0.ref
  const slope = Math.abs(dR) > EPS ? dT / dR : 1
  return {
    ...base,
    ref: p1.ref + (reading - p1.reading) * slope,
    kind: 'extrap',
    slope,
    segment: { readingFrom: p0.reading, readingTo: p1.reading, refFrom: p0.ref, refTo: p1.ref },
  }
}

export interface ConversionBundle {
  models: Record<ClockId, ClockModel>
  converted: Record<string, Converted>
  byEvent: Map<string, Converted>
}

export function buildConversion(groups: CalibGroup[], events: { id: string; clock: ClockId; reading: number }[]): ConversionBundle {
  const models = { A: buildClockModel('A', groups), B: buildClockModel('B', groups) }
  const converted: Record<string, Converted> = {}
  const byEvent = new Map<string, Converted>()
  for (const e of events) {
    const c = convertReading(models[e.clock], e.reading, e.id)
    converted[e.id] = c
    byEvent.set(e.id, c)
  }
  return { models, converted, byEvent }
}

/** 汇总当前校准是否一致（无倒挂/同读数问题）。 */
export function calibrationIssues(groups: CalibGroup[]): CalibIssue[] {
  return [...buildClockModel('A', groups).issues, ...buildClockModel('B', groups).issues]
}

export function kindLabel(k: ConvKind): string {
  if (k === 'interp') return '区间内插'
  if (k === 'extrap') return '范围外推'
  return '无法换算'
}
