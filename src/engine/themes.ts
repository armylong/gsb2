import type { ThemeDef, ThemeKey } from './types'

export const THEMES: Record<ThemeKey, ThemeDef> = {
  paper: {
    key: 'paper',
    label: '纸白',
    description: '默认浅色, 接近多数客户端的阅读窗口。',
    shellBackground: '#ffffff',
    shellText: '#1f2328',
    shellBorder: '#d6d9dd',
    bodyBackground: '#ffffff',
    bodyText: '#23272e',
    mutedText: '#6b7280',
  },
  ink: {
    key: 'ink',
    label: '墨黑',
    description: '深色主题, 检查浅底文字是否还能读。',
    shellBackground: '#17191c',
    shellText: '#e9ecef',
    shellBorder: '#3a3f45',
    bodyBackground: '#1d2024',
    bodyText: '#e9ecef',
    mutedText: '#9aa4b0',
  },
  sepia: {
    key: 'sepia',
    label: '护眼米色',
    description: '偏黄的阅读底色, 检查彩色样图与背景的对比。',
    shellBackground: '#f3ead9',
    shellText: '#3a2f21',
    shellBorder: '#d3c3a6',
    bodyBackground: '#f7f0e2',
    bodyText: '#3a2f21',
    mutedText: '#7d6f5a',
  },
  contrast: {
    key: 'contrast',
    label: '高对比',
    description: '高对比外壳, 用来突出边框和分栏边界。',
    shellBackground: '#000000',
    shellText: '#ffffff',
    shellBorder: '#ffffff',
    bodyBackground: '#ffffff',
    bodyText: '#000000',
    mutedText: '#333333',
  },
}

export const THEME_LIST = Object.values(THEMES)

export interface WidthPreset {
  key: string
  label: string
  widthPx: number
  hint: string
}

/** 常见阅读窗口宽度。窄栏预设专门用来暴露折行与溢出。 */
export const WIDTH_PRESETS: WidthPreset[] = [
  { key: 'phone-narrow', label: '手机窄栏', widthPx: 320, hint: '小屏手机的常见正文宽度' },
  { key: 'phone', label: '手机常规', widthPx: 375, hint: '主流手机正文宽度' },
  { key: 'phone-wide', label: '大屏手机', widthPx: 430, hint: '大屏手机 / 横屏临界' },
  { key: 'tablet', label: '平板', widthPx: 640, hint: '双栏开始放得下' },
  { key: 'desktop', label: '桌面阅读窗', widthPx: 760, hint: '完整双栏的宽度' },
]

export const FONT_PRESETS = [13, 14, 15, 16, 17, 18, 20]
export const MIN_FONT_PX = 11
export const MAX_FONT_PX = 26
export const MIN_WIDTH_PX = 240
export const MAX_WIDTH_PX = 900

export function clampWidth(value: number): number {
  if (!Number.isFinite(value)) return MIN_WIDTH_PX
  return Math.min(MAX_WIDTH_PX, Math.max(MIN_WIDTH_PX, Math.round(value)))
}

export function clampFont(value: number): number {
  if (!Number.isFinite(value)) return 16
  return Math.min(MAX_FONT_PX, Math.max(MIN_FONT_PX, Math.round(value)))
}

export function themeFor(key: ThemeKey): ThemeDef {
  return THEMES[key] ?? THEMES.paper
}

export function nearestWidthPreset(widthPx: number): WidthPreset | null {
  return WIDTH_PRESETS.find((preset) => preset.widthPx === widthPx) ?? null
}

export function widthPresetLabel(widthPx: number): string {
  const preset = nearestWidthPreset(widthPx)
  return preset ? `${preset.label} ${preset.widthPx}px` : `${widthPx}px`
}
