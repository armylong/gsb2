import type { CSSProperties } from 'vue'
import type { GapSegment } from './types'
import { xPct } from './date'

/** 把 #rrggbb 与透明度合成 rgba 字符串 */
export function hexAlpha(hex: string, alpha: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return hex
  const n = parseInt(m[1], 16)
  const r = (n >> 16) & 255
  const g = (n >> 8) & 255
  const b = n & 255
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

/** 根据底色亮度选择条内文字颜色 */
export function contrastText(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return '#ffffff'
  const n = parseInt(m[1], 16)
  const r = ((n >> 16) & 255) / 255
  const g = ((n >> 8) & 255) / 255
  const b = (n & 255) / 255
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4))
  const lum = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
  return lum > 0.55 ? '#2b2922' : '#ffffff'
}

export type Geom = CSSProperties

/** 花期条在季节轴上的几何（自动裁到季节域内，保证极短条仍可见） */
export function barGeom(startOrd: number, endOrdExclusive: number, sOrd: number, days: number): CSSProperties {
  const l = Math.max(0, xPct(startOrd, sOrd, days))
  const r = Math.min(100, xPct(endOrdExclusive, sOrd, days))
  return { left: `${l}%`, width: `${Math.max(0.35, r - l)}%` }
}

export function gapGeom(g: Pick<GapSegment, 'startOrd' | 'endOrd'>, sOrd: number, days: number): CSSProperties {
  const l = xPct(g.startOrd, sOrd, days)
  const w = ((g.endOrd - g.startOrd + 1) / days) * 100
  return { left: `${l}%`, width: `${Math.max(0.25, w)}%` }
}

/** 空档斜纹填充：底色淡染 + 45° 斜纹，颜色由空档类型决定 */
export function hatchStyle(color: string): CSSProperties {
  return {
    backgroundColor: hexAlpha(color, 0.16),
    backgroundImage: `repeating-linear-gradient(45deg, ${hexAlpha(color, 0.5)} 0 3px, ${hexAlpha(
      color,
      0,
    )} 3px 7px)`,
  }
}

/** 区间着色条的内联样式（底色 + 文字色） */
export function barStyle(color: string, extra?: CSSProperties): CSSProperties {
  return { backgroundColor: color, color: contrastText(color), ...(extra ?? {}) }
}

/** 简单贪心分层：把同一格内重叠的花期条分到不同竖向层 */
export function stackIntervals<T extends { startOrd: number; endOrd: number }>(items: T[]): (T & { stack: number })[] {
  const sorted = [...items].sort((a, b) => a.startOrd - b.startOrd || a.endOrd - b.endOrd)
  const stackEnds: number[] = []
  return sorted.map((it) => {
    let stack = stackEnds.findIndex((end) => end <= it.startOrd)
    if (stack === -1) {
      stack = stackEnds.length
      stackEnds.push(it.endOrd)
    } else {
      stackEnds[stack] = it.endOrd
    }
    return { ...it, stack }
  })
}
