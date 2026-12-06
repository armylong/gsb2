// 谱面条几何常量：SVG 覆盖层与卡片行共用同一套尺寸，
// 保证括号端点精确落在对应卡片上。

export const CARD_W = 76
export const CARD_H = 96
export const CARD_GAP = 14
/** SVG 记号层高度（括号车道 + 跳回弧线都画在卡片上方）。 */
export const OVERLAY_H = 176

export function cardStepX(index: number): number {
  return index * (CARD_W + CARD_GAP)
}

export function cardCenterX(index: number): number {
  return cardStepX(index) + CARD_W / 2
}

export function contentWidth(count: number): number {
  if (count <= 0) return 0
  return count * CARD_W + (count - 1) * CARD_GAP
}

/** 括号横线所在 y：lane 0 最靠近卡片，向内嵌套的记号车道依次抬高。 */
export function bracketLineY(lane: number): number {
  return OVERLAY_H - 28 - lane * 27
}

/** 跳回弧线的拱顶控制高度。 */
export function arcPeakY(lane: number): number {
  return 24 + lane * 20
}
