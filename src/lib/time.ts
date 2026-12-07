// 时间表示：一律用「当天 0 点起的秒数」(number，可为小数) 作为内部坐标。
// 展示与录入支持 HH:MM:SS[.d]、MM:SS[.d] 以及纯秒数。

export function pad2(n: number): string {
  return Math.floor(Math.abs(n)).toString().padStart(2, '0')
}

/** 把秒数格式化为 HH:MM:SS；fraction>0 时附加小数位（四舍五入）。 */
export function formatTime(sec: number | null | undefined, fraction = 0): string {
  if (sec === null || sec === undefined || Number.isNaN(sec)) return '—'
  const sign = sec < 0 ? '-' : ''
  let s = Math.abs(sec)
  if (fraction > 0) {
    const factor = 10 ** fraction
    s = Math.round(s * factor) / factor
  } else {
    s = Math.round(s)
  }
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = s - h * 3600 - m * 60
  let body: string
  if (fraction > 0) {
    body = `${pad2(h)}:${pad2(m)}:${r.toFixed(fraction).padStart(3 + fraction, '0')}`
  } else {
    body = `${pad2(h)}:${pad2(m)}:${pad2(r)}`
  }
  return `${sign}${body}`
}

/** 解析用户输入；失败返回 null。 */
export function parseTime(text: string): number | null {
  const t = text.trim()
  if (t === '') return null
  // 纯数字 = 秒
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t)
  const m = t.match(/^(-?)(?:(\d{1,2}):)?(\d{1,2}):(\d{2}(?:\.\d+)?)$/)
  if (m) {
    const sign = m[1] === '-' ? -1 : 1
    const h = m[2] ? Number(m[2]) : 0
    const min = Number(m[3])
    const sec = Number(m[4])
    if (h > 23 || min >= 60 || sec >= 60) return null
    return sign * (h * 3600 + min * 60 + sec)
  }
  // 只有 MM:SS 的情形已被上面的正则覆盖（小时组可选）
  return null
}

/** 带符号的秒差，如「+12.4 s」。 */
export function formatDelta(sec: number | null | undefined, fraction = 1): string {
  if (sec === null || sec === undefined || Number.isNaN(sec)) return '—'
  const v = Math.abs(sec) < 0.05 * 10 ** -fraction ? 0 : sec
  const fixed = v.toFixed(fraction)
  return `${v > 0 ? '+' : v < 0 ? '-' : ''}${Math.abs(Number(fixed)).toFixed(fraction)}s`
}

/** 选择让刻度数量接近 targetTicks 的「漂亮」步长（秒）。 */
export function niceTickStep(span: number, targetTicks = 9): number {
  const raw = span / targetTicks
  const mag = 10 ** Math.floor(Math.log10(raw))
  const norm = raw / mag
  const candidates = [1, 2, 5, 10]
  const pick = candidates.find((c) => norm <= c) ?? 10
  return pick * mag
}

/** 生成 CSV 文件名用时间戳。 */
export function fileStamp(d = new Date()): string {
  const p = (n: number) => n.toString().padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`
}

export function nowClockText(d = new Date()): string {
  const p = (n: number) => n.toString().padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}
