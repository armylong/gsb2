// 时间/数字格式化小工具。

export function uid(prefix = 'id'): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}${Date.now().toString(36).slice(-4)}`
}

/** 把「距起点当天 00:00 的分钟数」格式化为钟面文本，支持跨日。 */
export function formatClock(min: number | undefined | null): string {
  if (min === undefined || min === null || Number.isNaN(min)) return '—'
  const m = Math.round(min)
  const dayOffset = Math.floor(m / 1440)
  const within = ((m % 1440) + 1440) % 1440
  const hh = Math.floor(within / 60)
  const mm = within % 60
  const hhmm = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
  if (dayOffset <= 0) return hhmm
  if (dayOffset === 1) return `次日 ${hhmm}`
  return `第${dayOffset + 1}天 ${hhmm}`
}

/** 紧凑钟面（不带跨日前缀），用于坐标轴。 */
export function formatClockShort(min: number): string {
  const within = ((Math.round(min) % 1440) + 1440) % 1440
  const hh = Math.floor(within / 60)
  const mm = within % 60
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
}

/** 跨日标记，用于轴标签：如「次日01:30」。 */
export function clockAxisLabel(min: number): string {
  const m = Math.round(min)
  const dayOffset = Math.floor(m / 1440)
  const short = formatClockShort(m)
  if (dayOffset === 1) return `次日\n${short}`
  if (dayOffset > 1) return `+${dayOffset}天\n${short}`
  return short
}

/** 分钟时长 → 「5 小时 20 分」/「45 分」/「0 分」。 */
export function formatDuration(min: number | undefined | null): string {
  if (min === undefined || min === null || Number.isNaN(min)) return '—'
  const sign = min < -0.001 ? '-' : ''
  const a = Math.abs(Math.round(min * 10) / 10)
  const totalMin = Math.round(a)
  const h = Math.floor(totalMin / 60)
  const m = totalMin % 60
  if (h === 0) return `${sign}${m} 分`
  if (m === 0) return `${sign}${h} 小时`
  return `${sign}${h} 小时 ${m} 分`
}

/** 对齐坐标（相对锚点的经过分钟）→ T+3:20 / T-0:45 这类文本。 */
export function formatAligned(u: number, mode: 'start' | 'cooling'): string {
  const sign = u < -0.001 ? '-' : '+'
  const a = Math.abs(Math.round(u))
  const h = Math.floor(a / 60)
  const m = a % 60
  const hm = h > 0 ? `${h}:${String(m).padStart(2, '0')}` : `${m}分`
  if (mode === 'start') return `起点${sign}${hm}`
  if (Math.abs(u) < 0.5) return '冷却开始 T0'
  return `冷却${u < 0 ? '前' : '后'} ${hm}`
}

export function formatNumber(n: number, digits = 1): string {
  if (!Number.isFinite(n)) return '—'
  const v = Math.round(n * 10 ** digits) / 10 ** digits
  return String(v)
}

/** 数值输入兜底：空串/非法 → fallback。 */
export function numOr(v: string | number, fallback: number): number {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : fallback
}

/** 生成适合温度轴的「漂亮」刻度。 */
export function niceTempTicks(min: number, max: number, targetCount = 7): number[] {
  const lo = Math.floor(min / 50) * 50
  const hi = Math.ceil(max / 50) * 50
  const rawStep = (hi - lo) / targetCount
  const steps = [25, 50, 100, 200, 250, 500, 1000, 2000]
  let step = steps.find((s) => s >= rawStep) ?? 2000
  const ticks: number[] = []
  for (let t = lo; t <= hi + 0.01; t += step) ticks.push(Math.round(t))
  return ticks
}

/** 生成适合时间轴（分钟）的漂亮刻度。 */
export function niceTimeTicks(min: number, max: number, targetCount = 8): number[] {
  if (max <= min) return [min]
  const raw = (max - min) / targetCount
  const steps = [5, 10, 15, 20, 30, 60, 120, 180, 240, 360, 480, 720, 1440]
  const step = steps.find((s) => s >= raw) ?? 1440
  const lo = Math.floor(min / step) * step
  const hi = Math.ceil(max / step) * step
  const ticks: number[] = []
  for (let t = lo; t <= hi + 0.01; t += step) ticks.push(Math.round(t))
  return ticks
}
