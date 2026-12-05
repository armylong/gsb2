/**
 * iframe 舞台里固定的边框 / 内边距常量。
 * 必须与 src/iframe/stage-frame.html 中的 CSS 字面量保持一致；
 * 浏览器实测核对会间接验证这套模型是否漂移。
 */
export const FRAME = {
  /** .page 左右边框宽度 */
  pageBorderX: 2,
  /** .page 左右内边距 */
  pagePadX: 24,
  /** .card 左右边框宽度 */
  cardBorderX: 2,
  /** .card 左右内边距 */
  cardPadX: 20,
  /** .inner 左右边框宽度（dashed 1.5px） */
  innerBorderX: 1.5,
  /** 画布上方留给「父框宽度」尺寸线的沟槽 */
  gutterTop: 34,
  /** 画布下方预留沟槽 */
  gutterBottom: 40,
} as const

/**
 * 由「父框 .page 边框盒宽度」推导卡片内容盒宽度：
 * pageWidth
 *  - page 左右边框 2×2
 *  - page 左右内边距 24×2
 *  - card 作为 auto 宽度块级盒填满 page 内容宽（card 自身 border-box）
 *  - card 左右边框 2×2
 *  - card 左右内边距 20×2
 * = pageWidth - 96
 */
export function cardContentWidthFromPageWidth(pageWidth: number): number {
  return (
    pageWidth -
    2 * FRAME.pageBorderX -
    2 * FRAME.pagePadX -
    2 * FRAME.cardBorderX -
    2 * FRAME.cardPadX
  )
}

export const CONTROL_META: Record<
  import('../types').ControlKey,
  { label: string; short: string; unit: string }
> = {
  root: { label: '根字号（<html>）', short: '根字号', unit: 'px' },
  pageWidth: { label: '父框宽度（.page）', short: '父框宽', unit: 'px' },
  cardFont: { label: '卡片字号（.card）', short: '卡片字号', unit: '' },
  innerFont: { label: '内层字号（.inner）', short: '内层字号', unit: '' },
  padLeft: { label: '内层左留白', short: '左留白', unit: '' },
  padRight: { label: '内层右留白', short: '右留白', unit: '' },
}
