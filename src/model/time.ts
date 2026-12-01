// 时间工具：分钟数 <-> HH:MM（支持跨整点，超过 1440 也正常显示）

export function fmtTime(min: number): string {
  const m = Math.round(min)
  const h = Math.floor(m / 60)
  const mm = m % 60
  return `${String(h).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
}

/** 带跨天标记的显示，如 61:05 -> "次日 13:05"（本练习一般在同一天内） */
export function fmtTimeLabel(min: number): string {
  if (min >= 1440) {
    return `${fmtTime(min)}（次日${fmtTime(min - 1440)}）`
  }
  return fmtTime(min)
}

export function parseHM(text: string): number | null {
  const m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(text)
  if (!m) return null
  const h = Number(m[1])
  const mm = Number(m[2])
  if (mm > 59) return null
  return h * 60 + mm
}

/** 半开区间重叠判定：[aStart,aEnd) 与 [bStart,bEnd) 是否有交集 */
export function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd
}

export function overlapRange(
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number,
): [number, number] {
  return [Math.max(aStart, bStart), Math.min(aEnd, bEnd)]
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}
