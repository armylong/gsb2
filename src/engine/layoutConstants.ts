/**
 * 版式常量。planner 的估算与阅读窗口的 DOM 样式必须共用这些值,
 * 否则"估算说放得下、实测却折行"的偏差会难以解释。
 */
export const CONTENT_PADDING_X = 18
export const CONTENT_PADDING_Y = 16
/** 不分栏的整行版块 (抬头/页脚) 的左右内边距。 */
export const DISPLAY_PADDING_X = 16
export const BLOCK_GAP = 14
export const BLOCK_PADDING = 14
export const COLUMN_GAP = 12
export const IMAGE_GAP = 10
export const BODY_LINE_HEIGHT = 1.6
export const TITLE_LINE_HEIGHT = 1.3
export const META_FONT_RATIO = 0.85
export const EYEBROW_FONT_RATIO = 0.8
export const TITLE_FONT_RATIO = 1.18
export const ALT_FONT_RATIO = 0.95
export const ALT_PADDING = 8
export const BUTTON_FONT_RATIO = 1
export const BUTTON_PAD_X = 18
export const BUTTON_PAD_Y = 10
export const BUTTON_LINE_HEIGHT = 1.35
export const IMAGE_MAX_HEIGHT = 260
export const MIN_BODY_FONT_PX = 16
/** 窄栏模拟: 低于这个宽度才套用客户端最低字号。 */
export const NARROW_WIDTH_PX = 480

export function displayImageHeight(
  image: { width: number; height: number },
  boxWidth: number,
): number {
  if (image.width <= 0) return 0
  const scaled = (boxWidth * image.height) / image.width
  return Math.min(Math.round(scaled), IMAGE_MAX_HEIGHT)
}
