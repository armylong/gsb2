// SVG 形状渲染辅助
import type { Pt, Shape, TileRef } from './types'
import { shapeInTile } from './geometry'

export function pathD(pts: Pt[], closed: boolean): string {
  if (pts.length === 0) return ''
  const head = `M ${pts[0].x.toFixed(2)} ${pts[0].y.toFixed(2)}`
  const rest = pts.slice(1).map((p) => `L ${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join(' ')
  return head + (rest ? ' ' + rest : '') + (closed ? ' Z' : '')
}

export function tilePathD(shape: Shape, tile: TileRef): string {
  return pathD(shapeInTile(shape, tile), shape.closed)
}

/** 把字符串颜色转成带透明度的 rgba 字符串 */
export function withAlpha(color: string, alpha: number): string {
  if (color.startsWith('#')) {
    const hex = color.slice(1)
    const full = hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex
    const r = parseInt(full.slice(0, 2), 16)
    const g = parseInt(full.slice(2, 4), 16)
    const b = parseInt(full.slice(4, 6), 16)
    return `rgba(${r},${g},${b},${alpha})`
  }
  return color
}
