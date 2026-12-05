import type { LonghandProp } from './types'

// 只覆盖练习台规则里实际用到的命名色；其余命名色可按需扩充。
const NAMED_COLORS: Record<string, [number, number, number]> = {
  white: [255, 255, 255],
  black: [0, 0, 0],
  red: [255, 0, 0],
  blue: [0, 0, 255],
  transparent: [0, 0, 0],
  currentcolor: [0, 0, 0],
}

function clamp255(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)))
}

/** 把 #hex / rgb() / rgba() / 少量命名色归一化成 Chrome getComputedStyle 的输出形式 */
export function normalizeColor(input: string): string {
  const raw = input.trim().toLowerCase()
  if (!raw) return raw

  if (raw === 'transparent') return 'rgba(0, 0, 0, 0)'

  const named = NAMED_COLORS[raw]
  if (named && !raw.startsWith('#')) {
    const [r, g, b] = named
    return `rgb(${r}, ${g}, ${b})`
  }

  if (raw.startsWith('#')) {
    let hex = raw.slice(1)
    if (hex.length === 3 || hex.length === 4) {
      hex = hex
        .split('')
        .map((c) => c + c)
        .join('')
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16)
      const g = parseInt(hex.slice(2, 4), 16)
      const b = parseInt(hex.slice(4, 6), 16)
      if (hex.length === 8) {
        const a = parseInt(hex.slice(6, 8), 16) / 255
        return `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(3))})`
      }
      return `rgb(${r}, ${g}, ${b})`
    }
  }

  const rgbMatch = raw.match(/rgba?\(\s*([^)]+)\)/)
  if (rgbMatch) {
    const parts = rgbMatch[1].split(/[,\s/]+/).filter(Boolean)
    if (parts.length >= 3) {
      const r = clamp255(parseFloat(parts[0]))
      const g = clamp255(parseFloat(parts[1]))
      const b = clamp255(parseFloat(parts[2]))
      let a = 1
      if (parts.length >= 4) a = parseFloat(parts[3])
      if (raw.startsWith('rgba') || a < 1) {
        return `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(3))})`
      }
      return `rgb(${r}, ${g}, ${b})`
    }
  }

  // 无法解析时原样返回，比较阶段会判定为不一致，便于发现数据问题。
  return raw
}

function normalizeWidth(input: string): string {
  const raw = input.trim().toLowerCase()
  const keyword: Record<string, string> = { thin: '1px', medium: '3px', thick: '5px' }
  if (keyword[raw]) return keyword[raw]
  const m = raw.match(/(-?[\d.]+)px/)
  if (m) return `${Number(m[1])}px`
  const num = parseFloat(raw)
  if (Number.isFinite(num)) return `${num}px`
  return raw
}

/** 把作者声明值与 getComputedStyle 实测值归一到可比较的形式 */
export function normalizeValue(prop: LonghandProp, value: string): string {
  if (prop === 'color' || prop === 'background-color' || prop === 'border-color') {
    return normalizeColor(value)
  }
  if (prop === 'border-width') return normalizeWidth(value)
  return value.trim().toLowerCase()
}
