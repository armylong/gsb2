import type { StageConfig, StageMetrics } from '../types'
import { evaluateText } from './expr'
import { cardContentWidthFromPageWidth } from './layout'

export interface VerifyRow {
  key: string
  label: string
  /** 我们的表达式模型用「实测基准」展开得到的值 */
  model: number | null
  /** getComputedStyle 给的浏览器值 */
  browser: number | null
  /** 用矩形几何量出的值（仅留白） */
  geometry?: number | null
  ok: boolean
}

function close(a: number | null | undefined, b: number | null | undefined, tol = 0.6): boolean {
  if (a == null || b == null) return false
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false
  return Math.abs(a - b) <= tol
}

/** 生成「说明值 vs 浏览器 computed vs 几何实测」对照行 */
export function buildVerifyRows(config: StageConfig, m: StageMetrics): VerifyRow[] {
  const ctx = {
    root: m.rootFontPx,
    cardFont: m.cardFontPx,
    innerFont: m.innerFontPx,
    cardContentWidth: m.cardContentWidth,
  }
  const cardModel = evaluateText(config.cardFont, 'cardFont', ctx)
  const innerModel = evaluateText(config.innerFont, 'innerFont', ctx)
  const padLeftModel = evaluateText(config.padLeft, 'pad', ctx)
  const padRightModel = evaluateText(config.padRight, 'pad', ctx)
  const widthModel = cardContentWidthFromPageWidth(config.pageWidth)

  return [
    { key: 'rootFont', label: '根字号 html', model: m.rootFontPx, browser: m.rootFontPx, ok: true },
    {
      key: 'cardFont',
      label: '卡片字号 .card',
      model: cardModel,
      browser: m.cardFontPx,
      ok: close(cardModel, m.cardFontPx),
    },
    {
      key: 'innerFont',
      label: '内层字号 .inner',
      model: innerModel,
      browser: m.innerFontPx,
      ok: close(innerModel, m.innerFontPx),
    },
    {
      key: 'padLeft',
      label: '左留白 padding-left',
      model: padLeftModel,
      browser: m.padLeftPx,
      geometry: m.geoPadLeft,
      ok: close(padLeftModel, m.padLeftPx) && close(m.geoPadLeft, m.padLeftPx, 1.5),
    },
    {
      key: 'padRight',
      label: '右留白 padding-right',
      model: padRightModel,
      browser: m.padRightPx,
      geometry: m.geoPadRight,
      ok: close(padRightModel, m.padRightPx) && close(m.geoPadRight, m.padRightPx, 1.5),
    },
    {
      key: 'cardWidth',
      label: '卡片内容宽（% 留白基准）',
      model: widthModel,
      browser: m.cardContentWidth,
      ok: close(widthModel, m.cardContentWidth, 1.2),
    },
  ]
}

export function allRowsVerified(rows: VerifyRow[]): boolean {
  return rows.length > 0 && rows.every((r) => r.ok)
}
