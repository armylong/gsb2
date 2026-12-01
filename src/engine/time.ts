/** 本地时间解析与格式化。样例时间统一为 'YYYY-MM-DDTHH:mm:ss'（无时区，按本地时区解释）。 */

export function parseLocal(s: string): number {
  // 显式拆解，避免不同浏览器对无时区日期时间字符串的解析差异
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(s.trim())
  if (!m) {
    const t = new Date(s).getTime()
    return Number.isNaN(t) ? 0 : t
  }
  const [, y, mo, d, h, mi, se] = m
  return new Date(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(h),
    Number(mi),
    Number(se ?? 0)
  ).getTime()
}

/** 归账日：上车时间所在的本地日期 */
export function dayOf(s: string): string {
  return s.slice(0, 10)
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

/** '2026-11-18T09:55:00' -> '11-18 09:55:00' */
export function formatShort(s: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(s)
  if (!m) return s
  const [, , mo, d, h, mi, se] = m
  return `${mo}-${d} ${h}:${mi}${se !== undefined ? `:${se}` : ''}`
}

/** 仅时间部分 '09:55:00' */
export function formatClock(s: string): string {
  const m = /[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(s)
  if (!m) return s
  return `${m[1]}:${m[2]}${m[3] !== undefined ? `:${m[3]}` : ''}`
}

/** 秒数 -> '60分00秒' / '22分40秒' / '1小时05分32秒' / '0秒' */
export function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = s % 60
  if (h > 0) return `${h}小时${pad(m)}分${pad(r)}秒`
  return `${m}分${pad(r)}秒`
}

/** 秒数 -> 边界比较用的 '60分00秒' 风格（即使超过 60 分也按分钟累计） */
export function formatElapsed(sec: number): string {
  const s = Math.max(0, Math.round(sec))
  const m = Math.floor(s / 60)
  const r = s % 60
  return `${m}分${pad(r)}秒`
}

/** datetime-local input 的值（step=1） */
export function toDatetimeLocal(s: string): string {
  return s.length === 16 ? `${s}:00` : s
}

export function nowDatetimeLocal(): string {
  const d = new Date()
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

export function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

/** 金额格式化：1 -> '1.00' */
export function money(n: number): string {
  return (Math.round(n * 100) / 100).toFixed(2)
}
