// Canvas 2D 绘图基础设施：HiDPI 画布、坐标映射（含 XY 等比例）、
// 友好刻度、网格/坐标轴、以及峰/探针等图元。
// 所有数据绘制都在 clip 到绘图区之后进行：超出刻度的点由裁剪处理，
// 绝不把坐标钳制到边界（那样会画出贴边直线）。

import { PALETTE } from '../core/signal'

export interface Rect {
  left: number
  top: number
  width: number
  height: number
}

export interface EqualSpec {
  scale: number
  cx: number
  cy: number
}

export interface Mapping {
  xmin: number
  xmax: number
  ymin: number
  ymax: number
  equal: EqualSpec | null
}

export function linearMapping(xmin: number, xmax: number, ymin: number, ymax: number): Mapping {
  return { xmin, xmax, ymin, ymax, equal: null }
}

export function equalMapping(rect: Rect, xmin: number, xmax: number, ymin: number, ymax: number): Mapping {
  const scale = Math.min(rect.width / (xmax - xmin), rect.height / (ymax - ymin))
  return {
    xmin,
    xmax,
    ymin,
    ymax,
    equal: { scale, cx: (xmin + xmax) / 2, cy: (ymin + ymax) / 2 },
  }
}

export class Plot {
  constructor(
    public ctx: CanvasRenderingContext2D,
    public rect: Rect,
    public m: Mapping,
  ) {}

  X(v: number): number {
    const r = this.rect
    if (this.m.equal) return r.left + r.width / 2 + (v - this.m.equal.cx) * this.m.equal.scale
    return r.left + ((v - this.m.xmin) / (this.m.xmax - this.m.xmin)) * r.width
  }

  Y(v: number): number {
    const r = this.rect
    if (this.m.equal) return r.top + r.height / 2 - (v - this.m.equal.cy) * this.m.equal.scale
    return r.top + r.height - ((v - this.m.ymin) / (this.m.ymax - this.m.ymin)) * r.height
  }

  invX(px: number): number {
    const r = this.rect
    if (this.m.equal) return this.m.equal.cx + (px - (r.left + r.width / 2)) / this.m.equal.scale
    return this.m.xmin + ((px - r.left) / r.width) * (this.m.xmax - this.m.xmin)
  }

  invY(py: number): number {
    const r = this.rect
    if (this.m.equal) return this.m.equal.cy - (py - (r.top + r.height / 2)) / this.m.equal.scale
    return this.m.ymin + ((r.top + r.height - py) / r.height) * (this.m.ymax - this.m.ymin)
  }

  clip(): void {
    this.ctx.save()
    this.ctx.beginPath()
    this.ctx.rect(this.rect.left, this.rect.top, this.rect.width, this.rect.height)
    this.ctx.clip()
  }

  unclip(): void {
    this.ctx.restore()
  }
}

export function prepareCanvas(canvas: HTMLCanvasElement): { ctx: CanvasRenderingContext2D; w: number; h: number } | null {
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const w = canvas.clientWidth
  const h = canvas.clientHeight
  if (w < 10 || h < 10) return null
  const pw = Math.round(w * dpr)
  const ph = Math.round(h * dpr)
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw
    canvas.height = ph
  }
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, w, h)
  return { ctx, w, h }
}

/** 友好刻度步长（1/2/5 × 10^n） */
export function niceStep(span: number, target = 6): number {
  if (!(span > 0)) return 1
  const raw = span / target
  const mag = 10 ** Math.floor(Math.log10(raw))
  const n = raw / mag
  let s: number
  if (n < 1.5) s = 1
  else if (n < 3) s = 2
  else if (n < 7) s = 5
  else s = 10
  return s * mag
}

export function niceTicks(min: number, max: number, target = 6): number[] {
  return ticksWithStep(min, max, niceStep(max - min, target))
}

/** 按给定步长生成覆盖 [min,max] 的刻度 */
export function ticksWithStep(min: number, max: number, step: number): number[] {
  const start = Math.ceil(min / step - 1e-9) * step
  const ticks: number[] = []
  for (let v = start; v <= max + step * 1e-6; v += step) {
    ticks.push(Number(v.toFixed(12)))
  }
  return ticks
}

export function tickLabel(v: number, step: number): string {
  const decimals = step >= 1 ? 0 : step >= 0.1 ? 1 : step >= 0.01 ? 2 : step >= 0.001 ? 3 : 4
  let s = v.toFixed(decimals)
  if (s === '-0') s = '0'
  return s
}

export interface AxisOptions {
  xTicks: number[]
  yTicks: number[]
  xStep?: number
  yStep?: number
  xFormat?: (v: number) => string
  yFormat?: (v: number) => string
  xTitle?: string
  yTitle?: string
  xTitleColor?: string
  yTitleColor?: string
  /** 纵轴标题的 x 坐标（等比例居中帧时需要随帧移动） */
  yTitleX?: number
}

/** 画网格、坐标轴线与刻度文字（文字在裁剪区外，不参与数据裁剪） */
export function drawAxes(plot: Plot, opt: AxisOptions): void {
  const { ctx, rect: r } = plot
  const xf = opt.xFormat ?? ((v) => tickLabel(v, opt.xStep ?? niceStep(plot.m.xmax - plot.m.xmin)))
  const yf = opt.yFormat ?? ((v) => tickLabel(v, opt.yStep ?? niceStep(plot.m.ymax - plot.m.ymin)))

  ctx.save()
  ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
  ctx.textBaseline = 'middle'

  // 纵向网格 + x 刻度
  for (const v of opt.xTicks) {
    const px = plot.X(v)
    if (px < r.left - 0.5 || px > r.left + r.width + 0.5) continue
    const isZero = Math.abs(v) < (opt.xStep ?? 1) * 1e-6
    ctx.strokeStyle = isZero ? PALETTE.gridStrong : PALETTE.grid
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(px, r.top)
    ctx.lineTo(px, r.top + r.height)
    ctx.stroke()
    ctx.fillStyle = PALETTE.text
    ctx.textAlign = 'center'
    ctx.fillText(xf(v), px, r.top + r.height + 14)
  }

  // 横向网格 + y 刻度
  for (const v of opt.yTicks) {
    const py = plot.Y(v)
    if (py < r.top - 0.5 || py > r.top + r.height + 0.5) continue
    const isZero = Math.abs(v) < (opt.yStep ?? 1) * 1e-6
    ctx.strokeStyle = isZero ? PALETTE.gridStrong : PALETTE.grid
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(r.left, py)
    ctx.lineTo(r.left + r.width, py)
    ctx.stroke()
    ctx.fillStyle = PALETTE.text
    ctx.textAlign = 'right'
    ctx.fillText(yf(v), r.left - 8, py)
  }

  // 绘图区边框
  ctx.strokeStyle = PALETTE.axis
  ctx.lineWidth = 1
  ctx.strokeRect(r.left + 0.5, r.top + 0.5, r.width - 1, r.height - 1)

  // 轴标题
  ctx.font = '11px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif'
  ctx.fillStyle = PALETTE.textStrong
  if (opt.xTitle) {
    ctx.textAlign = 'right'
    ctx.textBaseline = 'alphabetic'
    ctx.fillText(opt.xTitle, r.left + r.width, r.top + r.height + 28)
  }
  if (opt.yTitle) {
    ctx.save()
    ctx.translate(opt.yTitleX ?? 13, r.top + r.height / 2)
    ctx.rotate(-Math.PI / 2)
    ctx.textAlign = 'center'
    ctx.textBaseline = 'alphabetic'
    ctx.fillStyle = opt.yTitleColor ?? PALETTE.textStrong
    ctx.fillText(opt.yTitle, 0, 0)
    ctx.restore()
  }
  ctx.restore()
}

export interface LineStyle {
  color: string
  width?: number
  dash?: number[]
  alpha?: number
}

/** 画一条 XY 折线（支持 Float64Array 或普通数组） */
export function strokeXY(plot: Plot, xs: ArrayLike<number>, ys: ArrayLike<number>, st: LineStyle): void {
  const { ctx } = plot
  const n = Math.min(xs.length, ys.length)
  if (n < 2) return
  ctx.save()
  ctx.globalAlpha = st.alpha ?? 1
  ctx.strokeStyle = st.color
  ctx.lineWidth = st.width ?? 1.6
  ctx.setLineDash(st.dash ?? [])
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  ctx.beginPath()
  for (let i = 0; i < n; i++) {
    const px = plot.X(xs[i])
    const py = plot.Y(ys[i])
    if (i === 0) ctx.moveTo(px, py)
    else ctx.lineTo(px, py)
  }
  ctx.stroke()
  ctx.restore()
}

/** 批量画圆点（单一路径一次填充） */
export function drawDots(
  plot: Plot,
  xs: ArrayLike<number>,
  ys: ArrayLike<number>,
  radius: number,
  fill: string,
  stroke?: string,
  strokeWidth = 1,
): void {
  const { ctx } = plot
  const n = Math.min(xs.length, ys.length)
  ctx.save()
  ctx.fillStyle = fill
  ctx.beginPath()
  for (let i = 0; i < n; i++) {
    const px = plot.X(xs[i])
    const py = plot.Y(ys[i])
    ctx.moveTo(px + radius, py)
    ctx.arc(px, py, radius, 0, Math.PI * 2)
  }
  ctx.fill()
  if (stroke) {
    ctx.strokeStyle = stroke
    ctx.lineWidth = strokeWidth
    ctx.stroke()
  }
  ctx.restore()
}

export function diamond(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, stroke: string, fill?: string, lw = 1.6): void {
  ctx.save()
  ctx.beginPath()
  ctx.moveTo(x, y - r)
  ctx.lineTo(x + r, y)
  ctx.lineTo(x, y + r)
  ctx.lineTo(x - r, y)
  ctx.closePath()
  if (fill) {
    ctx.fillStyle = fill
    ctx.fill()
  }
  ctx.strokeStyle = stroke
  ctx.lineWidth = lw
  ctx.stroke()
  ctx.restore()
}

export function crossMark(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string, lw = 2.2): void {
  ctx.save()
  ctx.strokeStyle = color
  ctx.lineWidth = lw
  ctx.lineCap = 'round'
  ctx.beginPath()
  ctx.moveTo(x - r, y - r)
  ctx.lineTo(x + r, y + r)
  ctx.moveTo(x + r, y - r)
  ctx.lineTo(x - r, y + r)
  ctx.stroke()
  ctx.restore()
}

export function triangleUp(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string, fill?: string): void {
  ctx.save()
  ctx.beginPath()
  ctx.moveTo(x, y - r)
  ctx.lineTo(x + r * 0.92, y + r * 0.7)
  ctx.lineTo(x - r * 0.92, y + r * 0.7)
  ctx.closePath()
  if (fill) {
    ctx.fillStyle = fill
    ctx.fill()
  }
  ctx.strokeStyle = color
  ctx.lineWidth = 1.4
  ctx.stroke()
  ctx.restore()
}

export function arrowHead(ctx: CanvasRenderingContext2D, x: number, y: number, angle: number, size: number, color: string, alpha = 1): void {
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.translate(x, y)
  ctx.rotate(angle)
  ctx.beginPath()
  ctx.moveTo(size, 0)
  ctx.lineTo(-size * 0.8, size * 0.62)
  ctx.lineTo(-size * 0.45, 0)
  ctx.lineTo(-size * 0.8, -size * 0.62)
  ctx.closePath()
  ctx.fillStyle = color
  ctx.fill()
  ctx.restore()
}

export interface PillOptions {
  align?: 'left' | 'center' | 'right'
  color?: string
  bg?: string
  border?: string
  font?: string
  padX?: number
  padY?: number
  radius?: number
}

/** 带底色的文字标签，返回绘制宽度 */
export function pill(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, opt: PillOptions = {}): number {
  const font = opt.font ?? '11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
  const padX = opt.padX ?? 7
  const padY = opt.padY ?? 4
  const r = opt.radius ?? 5
  ctx.save()
  ctx.font = font
  const tw = ctx.measureText(text).width
  const w = tw + padX * 2
  const h = 16 + padY * 2 - 8 // 与 11px 字体匹配
  let bx = x
  if (opt.align === 'center') bx = x - w / 2
  else if (opt.align === 'right') bx = x - w
  const by = y - h / 2
  ctx.beginPath()
  const rr = Math.min(r, h / 2)
  ctx.moveTo(bx + rr, by)
  ctx.arcTo(bx + w, by, bx + w, by + h, rr)
  ctx.arcTo(bx + w, by + h, bx, by + h, rr)
  ctx.arcTo(bx, by + h, bx, by, rr)
  ctx.arcTo(bx, by, bx + w, by, rr)
  ctx.closePath()
  ctx.fillStyle = opt.bg ?? 'rgba(7, 12, 22, 0.82)'
  ctx.fill()
  if (opt.border) {
    ctx.strokeStyle = opt.border
    ctx.lineWidth = 1
    ctx.stroke()
  }
  ctx.fillStyle = opt.color ?? PALETTE.textStrong
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, bx + padX, y + 0.5)
  ctx.restore()
  return w
}

/** 在绘图区左上角画一条警示胶囊 */
export function warningPill(plot: Plot, text: string): void {
  pill(plot.ctx, `⚠ ${text}`, plot.rect.left + 8, plot.rect.top + 14, {
    color: PALETTE.warn,
    bg: 'rgba(30, 22, 6, 0.85)',
    border: 'rgba(251, 191, 36, 0.4)',
    font: '11px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif',
  })
}
