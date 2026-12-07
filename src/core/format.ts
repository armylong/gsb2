export function fmt3(s: number): string {
  return Number.isFinite(s) ? s.toFixed(3) : '—'
}

export function fmtClock(s: number): string {
  if (!Number.isFinite(s)) return '—'
  const total = Math.max(0, s)
  const m = Math.floor(total / 60)
  const sec = total - m * 60
  return `${String(m).padStart(2, '0')}:${sec.toFixed(3).padStart(6, '0')}`
}

export function fmtMs(s: number): string {
  return Number.isFinite(s) ? `${Math.round(s * 1000)} ms` : '—'
}

export function fmtPct(part: number, whole: number): string {
  if (whole <= 0) return '—'
  return `${(Math.max(0, (part / whole) * 100)).toFixed(1)}%`
}
