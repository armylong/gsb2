/**
 * Display-only mapping between the logical diagram and its rendered box.
 * Nothing here feeds the fit: resizing the page or changing the device region
 * display size only changes this mapping, never the measured position.
 */

/** SVG viewBox content. A margin keeps readings pushed off-screen visible. */
export const VIEW = { x: -40, y: -40, width: 1080, height: 680 } as const
export const VIEW_ASPECT = VIEW.width / VIEW.height
export const LOGICAL = { width: 1000, height: 600 } as const

export interface Rect {
  left: number
  top: number
  width: number
  height: number
}

/**
 * Convert a pointer position (client CSS px) to logical diagram coordinates.
 * The SVG has viewBox = VIEW and fills its box exactly (preserveAspectRatio meet
 * can letterbox, so we account for a fitted box inside the element).
 */
export function clientToLogical(rect: Rect, clientX: number, clientY: number): { x: number; y: number } {
  if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 }
  const rectAspect = rect.width / rect.height
  let box = { x: rect.left, y: rect.top, width: rect.width, height: rect.height }
  if (Math.abs(rectAspect - VIEW_ASPECT) > 1e-6) {
    if (rectAspect > VIEW_ASPECT) {
      const width = rect.height * VIEW_ASPECT
      box = {
        x: rect.left + (rect.width - width) / 2,
        y: rect.top,
        width,
        height: rect.height,
      }
    } else {
      const height = rect.width / VIEW_ASPECT
      box = { x: rect.left, y: rect.top + (rect.height - height) / 2, width: rect.width, height }
    }
  }
  const px = (clientX - box.x) / box.width
  const py = (clientY - box.y) / box.height
  return {
    x: VIEW.x + px * VIEW.width,
    y: VIEW.y + py * VIEW.height,
  }
}

/** Screen-pixel length of a logical quantity, given the rendered box width. */
export function pxPerLogical(rect: Rect): number {
  if (rect.width <= 0) return 1
  const rectAspect = rect.height > 0 ? rect.width / rect.height : VIEW_ASPECT
  const fittedWidth = rectAspect > VIEW_ASPECT && rect.height > 0 ? rect.height * VIEW_ASPECT : rect.width
  return fittedWidth / VIEW.width
}
