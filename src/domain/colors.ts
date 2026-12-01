/**
 * 灯组稳定配色：同一灯组在号码带、表格、对照视图中使用同一颜色，便于追踪。
 * 颜色由稳定 id 哈希得到，不依赖数组顺序。
 */

const PALETTE = [
  '#f5b942', // 琥珀金
  '#4cc2ff', // 青蓝
  '#34d399', // 翠绿
  '#c084fc', // 紫
  '#fb7185', // 玫瑰红
  '#60a5fa', // 蓝
  '#fb923c', // 橙
  '#2dd4bf', //  Teal
  '#a3e635', // 青柠
  '#e879f9', // 品红
  '#facc15', // 明黄
  '#38bdf8', // 天蓝
  '#4ade80', // 亮绿
  '#f472b6', // 粉
  '#94a3b8', // 石板灰
  '#fdba74', // 浅橙
]

export function hashString(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) {
    h = (h << 5) - h + s.charCodeAt(i)
    h |= 0
  }
  return Math.abs(h)
}

export function groupColor(groupId: string): string {
  return PALETTE[hashString(groupId) % PALETTE.length]
}

/** 根据底色亮度返回可读的文字色（深底用深字 / 浅底用白字） */
export function readableText(hex: string): string {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex.trim())
  if (!m) return '#0b0e14'
  const r = parseInt(m[1], 16)
  const g = parseInt(m[2], 16)
  const b = parseInt(m[3], 16)
  // 相对亮度（sRGB 近似）
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255
  return lum > 0.62 ? '#14181f' : '#ffffff'
}

/** hex + alpha(0..1) -> rgba 字符串 */
export function withAlpha(hex: string, alpha: number): string {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex.trim())
  if (!m) return hex
  const r = parseInt(m[1], 16)
  const g = parseInt(m[2], 16)
  const b = parseInt(m[3], 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}
