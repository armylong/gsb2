/**
 * WCAG 对比度计算与颜色解析。
 * 指标面板读取的是 getComputedStyle 的真实返回值，这里只做解析与比值计算。
 */

export interface RGB {
  r: number
  g: number
  b: number
  a: number
}

const NAMED: Record<string, [number, number, number]> = {
  canvas: [255, 255, 255],
  canvastext: [0, 0, 0],
  buttonface: [240, 240, 240],
  buttontext: [0, 0, 0],
  highlight: [0, 120, 215],
  highlighttext: [255, 255, 255],
  graytext: [128, 128, 128],
  linktext: [0, 0, 238],
}

/** 解析浏览器 computed style 常见的 rgb()/rgba()/hex；系统关键字在 computed 中通常已是 rgb。 */
export function parseColor(input: string | null | undefined): RGB | null {
  if (!input) return null
  const raw = input.trim().toLowerCase()

  const hex = raw.match(/^#([0-9a-f]{3,8})$/)
  if (hex) {
    let h = hex[1]
    if (h.length === 3 || h.length === 4) {
      h = h
        .split('')
        .map((c) => c + c)
        .join('')
    }
    const r = parseInt(h.slice(0, 2), 16)
    const g = parseInt(h.slice(2, 4), 16)
    const b = parseInt(h.slice(4, 6), 16)
    const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1
    if ([r, g, b].some((n) => Number.isNaN(n))) return null
    return { r, g, b, a }
  }

  const rgbMatch = raw.match(/^rgba?\(([^)]+)\)$/)
  if (rgbMatch) {
    const parts = rgbMatch[1].split(/[,\s/]+/).filter(Boolean)
    if (parts.length < 3) return null
    const channel = (p: string) => {
      if (p.endsWith('%')) return Math.round((Number(p.slice(0, -1)) / 100) * 255)
      return Number(p)
    }
    const r = channel(parts[0])
    const g = channel(parts[1])
    const b = channel(parts[2])
    const a = parts[3] === undefined ? 1 : Number(parts[3])
    if ([r, g, b, a].some((n) => Number.isNaN(n))) return null
    return { r, g, b, a }
  }

  const named = NAMED[raw.replace(/\s+/g, '')]
  if (named) return { r: named[0], g: named[1], b: named[2], a: 1 }

  return null
}

function srgbChannel(c: number): number {
  const v = c / 255
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)
}

export function relativeLuminance(color: RGB): number {
  return (
    0.2126 * srgbChannel(color.r) +
    0.7152 * srgbChannel(color.g) +
    0.0722 * srgbChannel(color.b)
  )
}

/** 把半透明前景合成到不透明背景上（验收页探针的背景基本都是不透明令牌）。 */
export function compositeOver(fg: RGB, bg: RGB): RGB {
  const a = fg.a
  return {
    r: Math.round(fg.r * a + bg.r * (1 - a)),
    g: Math.round(fg.g * a + bg.g * (1 - a)),
    b: Math.round(fg.b * a + bg.b * (1 - a)),
    a: 1,
  }
}

export function contrastRatio(foreground: RGB, background: RGB): number {
  const fg = foreground.a < 1 ? compositeOver(foreground, background) : foreground
  const bg = background.a < 1 ? compositeOver(background, { r: 255, g: 255, b: 255, a: 1 }) : background
  const l1 = relativeLuminance(fg)
  const l2 = relativeLuminance(bg)
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}

export type Grade = 'AAA' | 'AA' | 'AA 大字/UI' | '不达标'

export function gradeRatio(ratio: number): Grade {
  if (ratio >= 7) return 'AAA'
  if (ratio >= 4.5) return 'AA'
  if (ratio >= 3) return 'AA 大字/UI'
  return '不达标'
}

export function rgbKey(c: RGB): string {
  return `${c.r}, ${c.g}, ${c.b}`
}

export function toSwatch(c: RGB | null): string {
  if (!c) return 'transparent'
  return c.a < 1 ? `rgba(${c.r}, ${c.g}, ${c.b}, ${c.a})` : `rgb(${c.r}, ${c.g}, ${c.b})`
}

/** 沿 DOM 向上找第一个不透明背景，作为文字对比度的底色。 */
export function effectiveBackground(el: Element): RGB | null {
  let node: Element | null = el
  while (node) {
    const parsed = parseColor(getComputedStyle(node).backgroundColor)
    if (parsed && parsed.a > 0) return parsed
    node = node.parentElement
  }
  return { r: 255, g: 255, b: 255, a: 1 }
}
