/**
 * 时区/钟面时间引擎
 * ----------------
 * 不依赖第三方时区库：用 Intl.DateTimeFormat 在 IANA 时区与 UTC 之间换算，
 * 并通过「偏移采样 + 不动点验证」枚举一个朴素钟面时间的全部真实时刻候选。
 *
 * 能正确处理：
 *  - 正常时间：唯一候选
 *  - 回拨（fall back）造成的重复钟点：两个候选（夏令时 / 标准时）
 *  - 前拨（spring forward）造成的不存在钟点：0 个候选（跳时缺口）
 */

export interface WallParts {
  year: number
  month: number // 1-12
  day: number // 1-31
  hour: number // 0-23
  minute: number // 0-59
  second: number // 0-59
}

export interface ZonedParts extends WallParts {
  abbr: string // 时区缩写，如 EDT / EST / CST
}

export interface WallCandidate {
  utcMs: number
  offsetMin: number // 该真实时刻在目标时区下的偏移（分钟，东正西负）
}

export interface ClockSpan {
  kind: 'gap' | 'overlap'
  zone: string
  /** 钟面上的起点（含） */
  wallStart: WallParts
  /** 钟面上的终点（不含；gap 时为被跳过的整点边界） */
  wallEnd: WallParts
  /** 该区间在绝对时间轴上的覆盖范围（gap 为跳变瞬间，起止相同） */
  absStartMs: number
  absEndMs: number
}

export const UTC_ZONE = 'UTC'

const formatterCache = new Map<string, Intl.DateTimeFormat>()

function getFormatter(zone: string): Intl.DateTimeFormat {
  let fmt = formatterCache.get(zone)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      timeZoneName: 'short',
    })
    formatterCache.set(zone, fmt)
  }
  return fmt
}

/** 把一个绝对时刻格式化为某时区的钟面分量 */
export function zonedParts(utcMs: number, zone: string): ZonedParts {
  const parts = getFormatter(zone).formatToParts(new Date(utcMs))
  const value = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? ''
  let hour = Number.parseInt(value('hour'), 10)
  // 少数 ICU 版本在午夜给出 "24"
  if (Number.isNaN(hour) || hour === 24) hour = 0
  return {
    year: Number.parseInt(value('year'), 10),
    month: Number.parseInt(value('month'), 10),
    day: Number.parseInt(value('day'), 10),
    hour,
    minute: Number.parseInt(value('minute'), 10),
    second: Number.parseInt(value('second'), 10),
    abbr: value('timeZoneName'),
  }
}

/** 某绝对时刻在某时区相对 UTC 的偏移分钟（东正西负，2024 年的 IANA 时区均为整分） */
export function getOffsetMinutes(utcMs: number, zone: string): number {
  const p = zonedParts(utcMs, zone)
  const wallAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
  const utcSecondFloor = Math.floor(utcMs / 1000) * 1000
  return Math.round((wallAsUtc - utcSecondFloor) / 60000)
}

export function wallToEpoch(w: WallParts): number {
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second)
}

export function sameWall(a: WallParts, b: WallParts): boolean {
  return (
    a.year === b.year &&
    a.month === b.month &&
    a.day === b.day &&
    a.hour === b.hour &&
    a.minute === b.minute &&
    a.second === b.second
  )
}

const candidateCache = new Map<string, WallCandidate[]>()

/**
 * 枚举朴素钟面时间在指定时区下对应的全部真实时刻。
 * 做法：在钟面时间前后 40 小时内每 5 分钟采样一次偏移，收集该日附近出现过的
 * 全部偏移；对每个偏移 o 求 t = W - o，再用 Intl 验证 t 处的真实钟面与偏移，
 * 构成不动点才采纳。重复钟点会得到两个候选，不存在的钟点得到空数组。
 */
export function wallToUtcCandidates(wall: WallParts, zone: string): WallCandidate[] {
  const key = `${zone}|${wallToEpoch(wall)}`
  const cached = candidateCache.get(key)
  if (cached) return cached

  const W = wallToEpoch(wall)
  const offsets = new Set<number>()
  const STEP = 5 * 60_000
  for (let t = W - 40 * 3600_000; t <= W + 40 * 3600_000; t += STEP) {
    offsets.add(getOffsetMinutes(t, zone))
  }

  const found = new Map<number, WallCandidate>()
  for (const off of offsets) {
    const t = W - off * 60_000
    const p = zonedParts(t, zone)
    if (!sameWall(p, wall)) continue
    if (getOffsetMinutes(t, zone) !== off) continue
    found.set(t, { utcMs: t, offsetMin: off })
  }

  const result = [...found.values()].sort((a, b) => a.utcMs - b.utcMs)
  candidateCache.set(key, result)
  return result
}

export interface DayClockMap {
  zone: string
  year: number
  month: number
  day: number
  /** 0..1439 钟面分钟 -> 该分钟在绝对轴上的所有落点（重复钟点有两个） */
  minuteMap: number[][]
  gaps: ClockSpan[]
  overlaps: ClockSpan[]
}

const dayMapCache = new Map<string, DayClockMap>()

function wallFromMinuteOfDay(y: number, m: number, d: number, minuteOfDay: number): WallParts {
  return {
    year: y,
    month: m,
    day: d,
    hour: Math.floor(minuteOfDay / 60),
    minute: minuteOfDay % 60,
    second: 0,
  }
}

/**
 * 建立某个本地日期的「钟面分钟 -> UTC 时刻」映射，并识别：
 *  - gaps：根本没有走过的钟点区间（春令前拨）
 *  - overlaps：走过两次的钟点区间（秋令回拨）
 */
export function getDayClockMap(zone: string, year: number, month: number, day: number): DayClockMap {
  const key = `${zone}|${year}-${month}-${day}`
  const cached = dayMapCache.get(key)
  if (cached) return cached

  const minuteMap: number[][] = Array.from({ length: 24 * 60 }, () => [])
  // 扫描覆盖该本地日可能对应的 UTC 范围（前一天 12:00 ~ 后一天 12:00），逐分钟
  const start = Date.UTC(year, month - 1, day - 1, 12, 0, 0)
  const end = Date.UTC(year, month - 1, day + 1, 12, 0, 0)
  for (let t = start; t <= end; t += 60_000) {
    const p = zonedParts(t, zone)
    if (p.year !== year || p.month !== month || p.day !== day) continue
    const idx = p.hour * 60 + p.minute
    minuteMap[idx]?.push(t)
  }

  const runs: Array<{ start: number; end: number; type: 'gap' | 'overlap' }> = []
  let i = 0
  while (i < 1440) {
    const count = minuteMap[i].length
    const type = count === 0 ? 'gap' : count >= 2 ? 'overlap' : null
    if (!type) {
      i += 1
      continue
    }
    let j = i
    while (j + 1 < 1440) {
      const c = minuteMap[j + 1].length
      const t = c === 0 ? 'gap' : c >= 2 ? 'overlap' : null
      if (t !== type) break
      j += 1
    }
    runs.push({ start: i, end: j, type })
    i = j + 1
  }

  const spans: ClockSpan[] = runs.map((r) => {
    const wallStart = wallFromMinuteOfDay(year, month, day, r.start)
    const wallEndMinute = r.end + 1
    const wallEnd =
      wallEndMinute >= 1440
        ? {
            year: month === 12 ? year + 1 : year,
            month: (month % 12) + 1,
            day: 1,
            hour: 0,
            minute: 0,
            second: 0,
          }
        : wallFromMinuteOfDay(year, month, day, wallEndMinute)
    if (r.type === 'overlap') {
      const firstUtc = minuteMap[r.start][0]
      const lastUtc = minuteMap[r.end][minuteMap[r.end].length - 1] + 60_000
      return { kind: 'overlap', zone, wallStart, wallEnd, absStartMs: firstUtc, absEndMs: lastUtc }
    }
    // gap：跳变发生在缺口之后第一个真实钟点（如 03:00）对应的瞬间
    const after = minuteMap[Math.min(r.end + 1, 1439)]
    const jumpAt = after && after.length > 0 ? after[0] : Date.UTC(year, month - 1, day, 2, 0)
    return { kind: 'gap', zone, wallStart, wallEnd, absStartMs: jumpAt, absEndMs: jumpAt }
  })

  const map: DayClockMap = {
    zone,
    year,
    month,
    day,
    minuteMap,
    gaps: spans.filter((s) => s.kind === 'gap'),
    overlaps: spans.filter((s) => s.kind === 'overlap'),
  }
  dayMapCache.set(key, map)
  return map
}

/** 在某日的间隙/重复区间中，找到包含某个钟面时间的区间 */
export function findSpanForWall(
  zone: string,
  wall: WallParts,
  kind: 'gap' | 'overlap',
): ClockSpan | undefined {
  const map = getDayClockMap(zone, wall.year, wall.month, wall.day)
  const list = kind === 'gap' ? map.gaps : map.overlaps
  const mins = wall.hour * 60 + wall.minute
  return list.find((s) => {
    const startMin = s.wallStart.hour * 60 + s.wallStart.minute
    let endMin = s.wallEnd.hour * 60 + s.wallEnd.minute
    if (s.wallEnd.day !== wall.day || s.wallEnd.month !== wall.month) endMin = 1440
    return mins >= startMin && mins < endMin
  })
}

/* ---------------- 格式化辅助 ---------------- */

export const pad2 = (n: number): string => String(n).padStart(2, '0')

export function formatWall(w: WallParts, withSeconds = true): string {
  const base = `${w.year}-${pad2(w.month)}-${pad2(w.day)} ${pad2(w.hour)}:${pad2(w.minute)}`
  return withSeconds ? `${base}:${pad2(w.second)}` : base
}

export function formatOffset(offsetMin: number): string {
  const sign = offsetMin >= 0 ? '+' : '-'
  const abs = Math.abs(offsetMin)
  return `UTC${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`
}

export function formatIsoUtc(utcMs: number): string {
  return new Date(utcMs).toISOString().replace(/\.\d{3}Z$/, 'Z')
}

/** 绝对时刻在某时区的完整可读文本：2024-11-03 01:30:00 EDT (UTC-04:00) */
export function formatZoned(utcMs: number, zone: string, withSeconds = true): string {
  const p = zonedParts(utcMs, zone)
  const off = getOffsetMinutes(utcMs, zone)
  return `${formatWall(p, withSeconds)} ${p.abbr} (${formatOffset(off)})`
}

export function formatTimeShort(utcMs: number, zone: string): string {
  const p = zonedParts(utcMs, zone)
  return `${pad2(p.hour)}:${pad2(p.minute)}`
}

export function formatDateShort(utcMs: number, zone: string): string {
  const p = zonedParts(utcMs, zone)
  return `${p.month}月${p.day}日`
}

const WEEKDAYS_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const weekdayFormatterCache = new Map<string, Intl.DateTimeFormat>()

/** 某绝对时刻在某时区下的中文星期 */
export function weekdayZh(utcMs: number, zone: string): string {
  let fmt = weekdayFormatterCache.get(zone)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('zh-CN', { timeZone: zone, weekday: 'short' })
    weekdayFormatterCache.set(zone, fmt)
  }
  return fmt.format(new Date(utcMs))
}

/** 以 UTC 日期取星期（统一时间卡片用） */
export function weekdayUtc(utcMs: number): string {
  return WEEKDAYS_ZH[new Date(utcMs).getUTCDay()]
}

/** 把 <input type="datetime-local"> 的值（视为指定时区的钟面）解析为 epoch */
export function datetimeLocalToUtc(value: string, zone: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim())
  if (!m) return null
  const wall: WallParts = {
    year: Number(m[1]),
    month: Number(m[2]),
    day: Number(m[3]),
    hour: Number(m[4]),
    minute: Number(m[5]),
    second: m[6] ? Number(m[6]) : 0,
  }
  const cands = wallToUtcCandidates(wall, zone)
  // 人工补正允许选择任意真实时刻；若输入恰好是重复钟点，默认取第一个候选并交由用户确认
  return cands.length > 0 ? cands[0].utcMs : wallToEpoch(wall)
}

export const COMMON_ZONES: Array<{ value: string; label: string }> = [
  { value: 'UTC', label: '统一时间（UTC）' },
  { value: 'America/New_York', label: '纽约 / 美东（America/New_York，含夏令时）' },
  { value: 'America/Chicago', label: '芝加哥 / 美中（America/Chicago）' },
  { value: 'Europe/London', label: '伦敦（Europe/London，含夏令时）' },
  { value: 'Asia/Shanghai', label: '北京 / 上海（Asia/Shanghai，无夏令时）' },
  { value: 'Asia/Tokyo', label: '东京（Asia/Tokyo）' },
  { value: 'Australia/Sydney', label: '悉尼（Australia/Sydney）' },
]
