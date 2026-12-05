/** 时间与文本格式化（虚构时间线均为本地时区毫秒） */

const pad = (n: number) => String(n).padStart(2, '0')

/** HH:MM:SS */
export function fmtClock(ts: number): string {
  const d = new Date(ts)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** MM-DD HH:MM:SS */
export function fmtDateTime(ts: number): string {
  const d = new Date(ts)
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${fmtClock(ts)}`
}

/** 2026年9月19日 星期X */
export function fmtDateCN(ts: number): string {
  const d = new Date(ts)
  const week = ['日', '一', '二', '三', '四', '五', '六'][d.getDay()]
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 · 星期${week}`
}

/** 两个时间戳之间的中文时长，如 1小时53分 / 42秒 */
export function fmtGap(from: number, to: number): string {
  let sec = Math.max(0, Math.round((to - from) / 1000))
  const h = Math.floor(sec / 3600)
  sec -= h * 3600
  const m = Math.floor(sec / 60)
  const s = sec - m * 60
  if (h > 0) return `${h}小时${m > 0 ? `${m}分` : ''}`
  if (m > 0) return `${m}分${s > 0 ? `${s}秒` : ''}`
  return `${s}秒`
}

/** 小时对应的传统时辰与区间标签 */
export function shichenLabel(ts: number): string {
  const h = new Date(ts).getHours()
  const map: [number, string, string][] = [
    [23, '子时', '23:00–01:00'],
    [1, '丑时', '01:00–03:00'],
    [3, '寅时', '03:00–05:00'],
    [5, '卯时', '05:00–07:00'],
    [7, '辰时', '07:00–09:00'],
    [9, '巳时', '09:00–11:00'],
    [11, '午时', '11:00–13:00'],
    [13, '未时', '13:00–15:00'],
    [15, '申时', '15:00–17:00'],
    [17, '酉时', '17:00–19:00'],
    [19, '戌时', '19:00–21:00'],
    [21, '亥时', '21:00–23:00'],
  ]
  let cur = map[0]
  for (const item of map) {
    if (h >= item[0]) cur = item
  }
  // 23 点特殊：h>=23 用子时；上面循环 h>=23 会命中 [23]
  return `${cur[1]} · ${cur[2]}`
}

export function cnNum(n: number): string {
  const digits = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九']
  if (n <= 10) return n === 10 ? '十' : digits[n]
  if (n < 20) return `十${digits[n - 10]}`
  if (n < 100) {
    const tens = Math.floor(n / 10)
    const ones = n % 10
    return `${digits[tens]}十${ones ? digits[ones] : ''}`
  }
  return String(n)
}
