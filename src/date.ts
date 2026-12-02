/**
 * 日期全部用「UTC 日序」整数运算，避免时区/夏令时和跨月误差。
 * 约定：花期区间为半开 [startOrd, endOrdExclusive)，
 * 即 start 当天为第 1 天，最后一个花期日是 endOrd-1。
 */

export const MS_PER_DAY = 24 * 60 * 60 * 1000

export function ordFromISO(iso: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim())
  if (!m) throw new Error(`非法日期: ${iso}`)
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  return Math.floor(Date.UTC(y, mo - 1, d) / MS_PER_DAY)
}

export function isoFromOrd(ord: number): string {
  const dt = new Date(ord * MS_PER_DAY)
  const y = dt.getUTCFullYear()
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const d = String(dt.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function addDaysISO(iso: string, days: number): string {
  return isoFromOrd(ordFromISO(iso) + days)
}

/** 区间内总天数（含首尾） */
export function seasonDayCount(startISO: string, endISO: string): number {
  return ordFromISO(endISO) - ordFromISO(startISO) + 1
}

/** 「3月12日」 */
export function fmtMD(ord: number): string {
  const dt = new Date(ord * MS_PER_DAY)
  return `${dt.getUTCMonth() + 1}月${dt.getUTCDate()}日`
}

/** 「2027年3月12日」 */
export function fmtFull(ord: number): string {
  const dt = new Date(ord * MS_PER_DAY)
  return `${dt.getUTCFullYear()}年${dt.getUTCMonth() + 1}月${dt.getUTCDate()}日`
}

/** 「03-12」短格式，用于输入框旁的紧凑标签 */
export function fmtMMDD(ord: number): string {
  const dt = new Date(ord * MS_PER_DAY)
  return `${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`
}

export interface MonthTick {
  ord: number
  label: string
  year: number
  month: number // 1-12
}

/** 季节覆盖到的每个月 1 号（含季节起点所在月） */
export function monthTicks(startISO: string, endISO: string): MonthTick[] {
  const s = new Date(ordFromISO(startISO) * MS_PER_DAY)
  const e = new Date(ordFromISO(endISO) * MS_PER_DAY)
  const ticks: MonthTick[] = []
  let y = s.getUTCFullYear()
  let m = s.getUTCMonth() // 0-based
  // 起点若是月中，仍从当月 1 号画线
  for (;;) {
    const ord = Math.floor(Date.UTC(y, m, 1) / MS_PER_DAY)
    ticks.push({ ord, label: `${m + 1}月`, year: y, month: m + 1 })
    if (y > e.getUTCFullYear() || (y === e.getUTCFullYear() && m >= e.getUTCMonth())) break
    m += 1
    if (m > 11) {
      m = 0
      y += 1
    }
  }
  return ticks
}

/**
 * 把日序映射到季节时间轴的百分比坐标。
 * 坐标域为 [S, E+1)，共 D 天；点 ord 表示某一天的起点。
 */
export function xPct(ord: number, seasonStartOrd: number, dayCount: number): number {
  return ((ord - seasonStartOrd) / dayCount) * 100
}

/** 某一天在轴上的中心百分比（用于游标竖线） */
export function dayCenterPct(ord: number, seasonStartOrd: number, dayCount: number): number {
  return ((ord - seasonStartOrd + 0.5) / dayCount) * 100
}

/** 根据鼠标在轨道上的相对 x(0..1) 反推日期日序 */
export function ordFromRatio(ratio: number, seasonStartOrd: number, dayCount: number): number {
  const clamped = Math.min(0.999999, Math.max(0, ratio))
  return seasonStartOrd + Math.floor(clamped * dayCount)
}

export function clampOrd(ord: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, ord))
}
