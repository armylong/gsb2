import type {
  CircumferenceChangeReport,
  CircumferenceReportRow,
  ItemOverlapStats,
  ItemSegments,
  PendingChange,
  RingBand,
  RingItem,
  RingRange,
} from '../types'

export const TAU = Math.PI * 2
export const EPS = 1e-6

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function round1(value: number): number {
  return Math.round(value * 10) / 10
}

/** 纸面总长 = 筒周长 + 搭接宽度 */
export function paperLength(circumference: number, overlap: number): number {
  return circumference + overlap
}

/** 纸面毫米位置对应的筒面角度（弧度）。offset 为整条纸圈安装时的偏开量 */
export function angleOf(s: number, circumference: number, offset = 0): number {
  return ((s - offset) / circumference) * TAU
}

/** 正交投影后的屏幕横坐标偏移（相对筒心） */
export function projectOffset(angle: number, phi: number, radius: number): number {
  return radius * Math.sin(angle - phi)
}

/** 正对镜头为 1，轮廓线为 0，背面为负 */
export function facing(angle: number, phi: number): number {
  return Math.cos(angle - phi)
}

/** 角度差归一化到 [-π, π) */
export function wrapPi(a: number): number {
  return (((a + Math.PI) % TAU) + TAU) % TAU - Math.PI
}

/** 归一化到 [0, 2π) */
export function wrapTau(a: number): number {
  return ((a % TAU) + TAU) % TAU
}

/**
 * 转动角（度）+ 是否从背面看 → 观察相位（弧度）。
 * 基准相位取 π：转动角为 0 时纸面中线（正面标记）正对镜头，
 * 切到背面则把纸头接缝（搭接区）转到正前方。
 */
export function phiFromRotation(rotationDeg: number, back: boolean): number {
  return Math.PI + (rotationDeg / 360) * TAU + (back ? Math.PI : 0)
}

/**
 * 弧 [a,b] 中处于正面的角度子区间（可能为 0、1 或多段）。
 * 正面窗口为 (phi - π/2, phi + π/2)，按 2π 周期重复。
 */
export function visibleArc(a: number, b: number, phi: number): [number, number][] {
  const out: [number, number][] = []
  if (b - a <= 1e-9) return out
  const lo = phi - Math.PI / 2
  const hi = phi + Math.PI / 2
  const kMin = Math.floor((lo - b) / TAU) - 1
  const kMax = Math.ceil((hi - a) / TAU) + 1
  for (let k = kMin; k <= kMax; k += 1) {
    const s0 = Math.max(a, lo + k * TAU)
    const s1 = Math.min(b, hi + k * TAU)
    if (s1 - s0 > 1e-7) out.push([s0, s1])
  }
  return out
}

/** 两个毫米区间的交集 */
export function intersect(a0: number, a1: number, b0: number, b1: number): RingRange | null {
  const s0 = Math.max(a0, b0)
  const s1 = Math.min(a1, b1)
  return s1 > s0 + EPS ? { s0, s1 } : null
}

/**
 * 统计一件图案在纸面上的分布。
 * 纸面 [0, C] 为底层，其中 [0, O] 被纸尾搭接层压住；
 * [C, C + O] 为搭接层本身。超出纸面的部分算作被裁掉。
 */
export function itemSegments(item: RingItem, circumference: number, overlap: number): ItemSegments {
  const total = paperLength(circumference, overlap)
  const raw0 = item.s
  const raw1 = item.s + item.w
  const clipped = Math.max(0, -raw0) + Math.max(0, raw1 - total)
  const s0 = Math.max(0, raw0)
  const s1 = Math.min(total, raw1)

  const base = intersect(s0, s1, 0, circumference)
  const flap = intersect(s0, s1, circumference, total)
  // 搭接层压在纸头 [0, overlap] 上，只遮盖其后的底层图案；
  // 落在搭接层自身区间 [C, C+overlap] 的那一段由 flap 表示。
  const under = base ? intersect(base.s0, base.s1, 0, overlap) : null

  const baseVisible: RingRange[] = []
  if (base) {
    if (under) {
      if (base.s0 < under.s0 - EPS) baseVisible.push({ s0: base.s0, s1: under.s0 })
      if (base.s1 > under.s1 + EPS) baseVisible.push({ s0: under.s1, s1: base.s1 })
    } else {
      baseVisible.push(base)
    }
  }
  const crossesSeam = raw1 > circumference + EPS && raw0 < circumference - EPS

  return {
    baseVisible,
    baseUnder: under ? [under] : [],
    flap: flap ? [flap] : [],
    clipped,
    crossesSeam,
  }
}

export function itemOverlapStats(item: RingItem, circumference: number, overlap: number): ItemOverlapStats {
  const seg = itemSegments(item, circumference, overlap)
  const under = seg.baseUnder.reduce((sum, r) => sum + (r.s1 - r.s0), 0)
  const flap = seg.flap.reduce((sum, r) => sum + (r.s1 - r.s0), 0)
  const width = Math.max(item.w, EPS)
  return {
    under,
    flap,
    clipped: seg.clipped,
    overlapRatio: clamp((under + flap) / width, 0, 1),
  }
}

/** 落在搭接区（被压底层 + 搭接层）的总长度 */
export function overlapZoneLength(item: RingItem, circumference: number, overlap: number): number {
  const stats = itemOverlapStats(item, circumference, overlap)
  return stats.under + stats.flap
}

/** 正面标记（纸面中线）对应的筒面角度 */
export function frontMarkAngle(ring: RingBand, circumference: number): number {
  return wrapTau(angleOf(circumference / 2, circumference, ring.offset))
}

/** 纸头打头标记（s=0）对应的筒面角度 */
export function leadMarkAngle(ring: RingBand, circumference: number): number {
  return wrapTau(angleOf(0, circumference, ring.offset))
}

/** 两条纸圈正面标记的角差（度，-180..180） */
export function frontMarkDeltaDeg(a: RingBand, b: RingBand, circumference: number): number {
  const aa = frontMarkAngle(a, circumference)
  const ba = frontMarkAngle(b, circumference)
  return (wrapPi(aa - ba) * 180) / Math.PI
}

/** 让 b 的正面标记与 a 对齐所需的安装偏开量 */
export function alignmentOffset(a: RingBand, _b: RingBand, _circumference: number): number {
  return a.offset
}

/** b 的正面标记相对 a 沿 +s 方向偏开的毫米数（-C/2..C/2） */
export function frontMarkShiftMm(a: RingBand, b: RingBand, circumference: number): number {
  let mm = ((((a.offset - b.offset) + circumference / 2) % circumference) + circumference) % circumference - circumference / 2
  if (Math.abs(mm) < 0.05) mm = 0
  return round1(mm)
}

/** 设置偏开量，使 b 的正面标记相对 a 沿 +s 方向偏开 shiftMm 毫米 */
export function offsetForShift(a: RingBand, shiftMm: number): number {
  return round1(a.offset - shiftMm)
}

/** 深拷贝纸圈与图案 */
export function cloneRings(rings: RingBand[]): RingBand[] {
  return rings.map((ring) => ({ ...ring, items: ring.items.map((item) => ({ ...item })) }))
}

export function itemLabel(item: RingItem): string {
  if (item.kind === 'text') return item.text?.trim() || '文字'
  if (item.kind === 'arrow') return item.dir === 1 ? '箭头 →' : '箭头 ←'
  return '色块'
}

/** 为新增图案找一处不压住现有图案的位置 */
export function findFreeSpot(ring: RingBand, circumference: number, overlap: number, width: number): number {
  const total = paperLength(circumference, overlap)
  let s = 8
  const sorted = [...ring.items].sort((a, b) => a.s - b.s)
  for (const item of sorted) {
    if (s + width + 6 < item.s) break
    s = Math.max(s, item.s + item.w + 6)
  }
  if (s + width > total - 4) s = Math.max(4, (total - width) / 2)
  return round1(s)
}

export interface ChangePlanItem {
  itemId: string
  ringId: string
  ringName: string
  label: string
  oldS: number
  newS: number
  before: ItemOverlapStats
  after: ItemOverlapStats
}

export interface ChangePlan {
  pending: PendingChange
  planItems: ChangePlanItem[]
}

/**
 * 预览改周长后的结果（不修改原数据）。
 * keep：图案保持原毫米尺寸和纸面位置；
 * spread：图案保持原尺寸，只把起点按新/旧周长比例沿周向移开。
 */
export function planCircumferenceChange(
  rings: RingBand[],
  oldC: number,
  newC: number,
  mode: 'keep' | 'spread',
): ChangePlan {
  const k = newC / oldC
  const nextRings: RingBand[] = rings.map((ring) => ({
    ...ring,
    items: ring.items.map((item) => ({
      ...item,
      s: mode === 'spread' ? round1(item.s * k) : item.s,
    })),
  }))

  const planItems: ChangePlanItem[] = []
  const entered: CircumferenceReportRow[] = []
  const exited: CircumferenceReportRow[] = []
  const clipped: CircumferenceReportRow[] = []

  for (let ri = 0; ri < rings.length; ri += 1) {
    const ring = rings[ri]
    const nextRing = nextRings[ri]
    for (const item of ring.items) {
      const nextItem = nextRing.items.find((it) => it.id === item.id) ?? item
      const before = itemOverlapStats(item, oldC, ring.overlap)
      const after = itemOverlapStats(nextItem, newC, nextRing.overlap)
      const label = itemLabel(item)
      const oldZone = round1(before.under + before.flap)
      const newZone = round1(after.under + after.flap)
      planItems.push({
        itemId: item.id,
        ringId: ring.id,
        ringName: ring.name,
        label,
        oldS: item.s,
        newS: nextItem.s,
        before,
        after,
      })
      const row: CircumferenceReportRow = {
        itemId: item.id,
        ringId: ring.id,
        ringName: ring.name,
        label,
        before: oldZone,
        after: newZone,
      }
      if (newZone > oldZone + 0.05) entered.push(row)
      else if (oldZone > newZone + 0.05) exited.push(row)
      if (after.clipped > before.clipped + 0.05) {
        clipped.push({
          itemId: item.id,
          ringId: ring.id,
          ringName: ring.name,
          label,
          before: round1(before.clipped),
          after: round1(after.clipped),
        })
      }
    }
  }

  const report: CircumferenceChangeReport = {
    oldC,
    newC,
    mode,
    entered,
    exited,
    clipped,
  }

  return { pending: { oldC, newC, mode, rings: nextRings, report }, planItems }
}
