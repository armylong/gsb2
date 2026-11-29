/** 颜色小工具: 只支持 #rgb / #rrggbb, 足够覆盖本页的样张与行内底色。 */

export interface Rgb {
  r: number
  g: number
  b: number
}

export function parseHexColor(value: string): Rgb | null {
  const text = value.trim()
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(text)
  if (short) {
    const [, r, g, b] = short
    return {
      r: parseInt(`${r}${r}`, 16),
      g: parseInt(`${g}${g}`, 16),
      b: parseInt(`${b}${b}`, 16),
    }
  }
  const long = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(text)
  if (long) {
    const [, r, g, b] = long
    return {
      r: parseInt(`${r}`, 16),
      g: parseInt(`${g}`, 16),
      b: parseInt(`${b}`, 16),
    }
  }
  return null
}

export function isHexColor(value: string): boolean {
  return parseHexColor(value) !== null
}

/** 相对亮度 (WCAG 近似), 0 黑 1 白。 */
export function relativeLuminance(rgb: Rgb): number {
  const channel = (value: number) => {
    const c = value / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b)
}

export function isTransparentColor(value: string): boolean {
  const text = value.trim().toLowerCase()
  return text === '' || text === 'transparent' || text === 'none'
}

/**
 * 块内文字色: 有行内底色时按底色明暗选取深/浅文字,
 * 没有底色时交给主题的文字色 (深色主题下就是浅色字)。
 */
export function textColorOn(background: string, themeText: string): string {
  if (isTransparentColor(background)) return themeText
  const rgb = parseHexColor(background)
  if (!rgb) return themeText
  return relativeLuminance(rgb) > 0.45 ? '#1f2328' : '#f7f7f4'
}
