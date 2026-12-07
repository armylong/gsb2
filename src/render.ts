import type { BlockResult, Overlay, RGB, TextBlock } from './types'
import { CANVAS_W, CANVAS_H } from './types'
import { contrastRatio, hexToRgb, scoreFromRatio } from './contrast'
import { getBackground } from './backgrounds'

export const FONT_STACK = '"Noto Serif SC", "Songti SC", "STSong", serif'

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

/** 量出文字块实际占据的范围 */
export function measureBlock(
  ctx: CanvasRenderingContext2D,
  b: TextBlock,
): Rect {
  ctx.font = `${b.fontSize}px ${FONT_STACK}`
  const m = ctx.measureText(b.text)
  const ascent = m.actualBoundingBoxAscent ?? b.fontSize * 0.8
  const descent = m.actualBoundingBoxDescent ?? b.fontSize * 0.2
  return { x: b.x, y: b.y - ascent, w: m.width, h: ascent + descent }
}

/** 画底图 + 叠加底色（不画字），供采样用 */
export function renderBase(
  ctx: CanvasRenderingContext2D,
  bgId: string,
  overlay: Overlay,
) {
  ctx.clearRect(0, 0, CANVAS_W, CANVAS_H)
  ctx.drawImage(getBackground(bgId), 0, 0)
  if (overlay.enabled) {
    ctx.save()
    ctx.globalAlpha = overlay.alpha
    ctx.fillStyle = overlay.color
    ctx.fillRect(overlay.x, overlay.y, overlay.w, overlay.h)
    ctx.restore()
  }
}

/** 画文字 */
export function renderTexts(ctx: CanvasRenderingContext2D, blocks: TextBlock[]) {
  for (const b of blocks) {
    ctx.font = `${b.fontSize}px ${FONT_STACK}`
    ctx.fillStyle = b.color
    ctx.textBaseline = 'alphabetic'
    ctx.fillText(b.text, b.x, b.y)
  }
}

export interface SceneOpts {
  markers?: { x: number; y: number; pass: boolean }[]
  selectedRect?: Rect | null
}

/** 完整场景：底图 + 叠加 + 文字（+ 可选标注），用于画布展示与导出图 */
export function renderScene(
  ctx: CanvasRenderingContext2D,
  bgId: string,
  overlay: Overlay,
  blocks: TextBlock[],
  opts: SceneOpts = {},
) {
  renderBase(ctx, bgId, overlay)
  renderTexts(ctx, blocks)
  if (opts.selectedRect) {
    const r = opts.selectedRect
    ctx.save()
    ctx.strokeStyle = '#3b82f6'
    ctx.setLineDash([4, 3])
    ctx.lineWidth = 1.5
    ctx.strokeRect(r.x - 3, r.y - 3, r.w + 6, r.h + 6)
    ctx.restore()
  }
  if (opts.markers) {
    for (const mk of opts.markers) {
      ctx.save()
      ctx.strokeStyle = mk.pass ? '#16a34a' : '#dc2626'
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.arc(mk.x, mk.y, 7, 0, Math.PI * 2)
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(mk.x - 11, mk.y)
      ctx.lineTo(mk.x + 11, mk.y)
      ctx.moveTo(mk.x, mk.y - 11)
      ctx.lineTo(mk.x, mk.y + 11)
      ctx.stroke()
      ctx.restore()
    }
  }
}

/**
 * 对每组文字：在其占据范围内按网格采样，
 * 用「底图 + 叠加底色」实际透出的颜色与文字颜色算对比度，
 * 找出最难辨认的那一处。
 */
export function measureBlocks(
  bgId: string,
  overlay: Overlay,
  blocks: TextBlock[],
  threshold: number,
): BlockResult[] {
  const base = document.createElement('canvas')
  base.width = CANVAS_W
  base.height = CANVAS_H
  const bctx = base.getContext('2d', { willReadFrequently: true })!
  renderBase(bctx, bgId, overlay)
  const pixels = bctx.getImageData(0, 0, CANVAS_W, CANVAS_H).data

  const mctx = document.createElement('canvas').getContext('2d')!
  const overlayRgb = hexToRgb(overlay.color)

  return blocks.map((b) => {
    const rect = measureBlock(mctx, b)
    const textRgb = hexToRgb(b.color)
    const step = Math.max(2, Math.round(b.fontSize / 8))

    let worstScore = Infinity
    let worst = { x: rect.x, y: rect.y }
    let worstBg: RGB = { r: 0, g: 0, b: 0 }
    let worstEff: RGB = { r: 0, g: 0, b: 0 }
    let sum = 0
    let count = 0

    const x0 = Math.max(0, Math.floor(rect.x))
    const y0 = Math.max(0, Math.floor(rect.y))
    const x1 = Math.min(CANVAS_W - 1, Math.ceil(rect.x + rect.w))
    const y1 = Math.min(CANVAS_H - 1, Math.ceil(rect.y + rect.h))

    for (let y = y0; y <= y1; y += step) {
      for (let x = x0; x <= x1; x += step) {
        const i = (y * CANVAS_W + x) * 4
        const bg: RGB = { r: pixels[i], g: pixels[i + 1], b: pixels[i + 2] }
        // pixels 已是叠加后的实际颜色；这里再算一次分解值供读数展示
        const inOverlay =
          overlay.enabled &&
          x >= overlay.x &&
          x <= overlay.x + overlay.w &&
          y >= overlay.y &&
          y <= overlay.y + overlay.h
        const rawBg = inOverlay
          ? unComposite(overlayRgb, overlay.alpha, bg)
          : bg
        const score = scoreFromRatio(contrastRatio(textRgb, bg))
        sum += score
        count++
        if (score < worstScore) {
          worstScore = score
          worst = { x, y }
          worstBg = rawBg
          worstEff = bg
        }
      }
    }

    if (count === 0) {
      worstScore = 0
    }
    const ws = Math.round(worstScore)
    return {
      blockId: b.id,
      name: b.name,
      text: b.text,
      worstScore: ws,
      avgScore: count ? Math.round(sum / count) : 0,
      worst,
      readings: { bg: worstBg, effective: worstEff, text: textRgb },
      pass: ws >= threshold,
    }
  })
}

/** 由叠加结果反推底图原色（仅用于读数展示；alpha 过小时不可靠，做钳制） */
function unComposite(fg: RGB, alpha: number, out: RGB): RGB {
  const a = Math.max(alpha, 0.05)
  const clamp = (v: number) => Math.max(0, Math.min(255, v))
  return {
    r: clamp((out.r - fg.r * a) / (1 - a)),
    g: clamp((out.g - fg.g * a) / (1 - a)),
    b: clamp((out.b - fg.b * a) / (1 - a)),
  }
}
