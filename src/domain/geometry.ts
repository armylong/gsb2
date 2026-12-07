import type { Hole, Side, Stitch } from './types'

/** 孔编号:从 1 开始,按行编号(第一行从左到右 1..cols,再第二行……) */
export function makeHoles(cols: number, rows: number): Hole[] {
  const holes: Hole[] = []
  let id = 1
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      holes.push({ id: id++, col, row })
    }
  }
  return holes
}

export const BOARD_W = 640
export const BOARD_H = 460
export const MARGIN_X = 70
export const MARGIN_Y = 64

/** 正面视角下孔的像素坐标 */
export function holePoint(hole: Hole, cols: number, rows: number): { x: number; y: number } {
  const usableW = BOARD_W - MARGIN_X * 2
  const usableH = BOARD_H - MARGIN_Y * 2
  const x = cols <= 1 ? BOARD_W / 2 : MARGIN_X + (hole.col / (cols - 1)) * usableW
  const y = rows <= 1 ? BOARD_H / 2 : MARGIN_Y + (hole.row / (rows - 1)) * usableH
  return { x, y }
}

/**
 * 某一面视角下孔的坐标。
 * 翻面后左右镜像:同一列在反面视角下位于水平对侧,行(上下)不变。
 */
export function pointOnSide(
  hole: Hole,
  cols: number,
  rows: number,
  side: Side,
): { x: number; y: number } {
  const p = holePoint(hole, cols, rows)
  if (side === 'back') {
    return { x: BOARD_W - p.x, y: p.y }
  }
  return p
}

/** 第 index 针(0 起)下针之前,线头停留在哪一面 */
export function sideBeforeStitch(stitches: Stitch[], index: number): Side | null {
  if (index <= 0) return null
  return stitches[index - 1].dir === 'down' ? 'back' : 'front'
}

/** 该针结束后,线头停留在哪一面 */
export function sideAfterStitch(stitch: Stitch): Side {
  return stitch.dir === 'down' ? 'back' : 'front'
}

/** 一段线(相邻两针之间)铺在哪一面;线内只有一针时无线段 */
export function segmentSide(prev: Stitch, _next: Stitch): Side {
  void _next
  return prev.dir === 'down' ? 'back' : 'front'
}

/** 期望的下一针方向(保证正反面交替) */
export function expectedNextDir(stitches: Stitch[]): 'down' | 'up' | null {
  if (stitches.length === 0) return null
  const last = stitches[stitches.length - 1]
  return last.dir === 'down' ? 'up' : 'down'
}
