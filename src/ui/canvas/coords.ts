// 画布坐标换算与步骤配色。
import type { ViewState } from '../../state/types'

export interface ScreenPoint {
  x: number
  y: number
}

/** 纸面坐标 -> 屏幕像素（SVG 局部坐标） */
export const toScreen = (wx: number, wy: number, view: ViewState, width: number, height: number): ScreenPoint => ({
  x: width / 2 + (wx - view.centerX) * view.scale,
  y: height / 2 - (wy - view.centerY) * view.scale,
})

/** 屏幕像素 -> 纸面坐标 */
export const toWorld = (sx: number, sy: number, view: ViewState, width: number, height: number): ScreenPoint => ({
  x: view.centerX + (sx - width / 2) / view.scale,
  y: view.centerY - (sy - height / 2) / view.scale,
})

/** 以屏幕上某个锚点为不动点缩放 */
export const zoomAt = (
  view: ViewState,
  anchorSx: number,
  anchorSy: number,
  factor: number,
  width: number,
  height: number,
): ViewState => {
  const before = toWorld(anchorSx, anchorSy, view, width, height)
  const scale = Math.min(240, Math.max(8, view.scale * factor))
  return {
    scale,
    centerX: before.x - (anchorSx - width / 2) / scale,
    centerY: before.y + (anchorSy - height / 2) / scale,
  }
}

export const STEP_COLORS = [
  '#1d4ed8', // 初始
  '#0e7490',
  '#7c3aed',
  '#b45309',
  '#be123c',
  '#047857',
  '#4338ca',
  '#0f766e',
  '#a16207',
  '#9d174d',
  '#15803d',
  '#1e40af',
]

export const stepColor = (i: number): string => STEP_COLORS[i % STEP_COLORS.length]

export const roundTo = (v: number, step: number): number => Math.round(v / step) * step
