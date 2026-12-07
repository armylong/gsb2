import { makeRng } from './prng'

export interface SceneInput {
  frameNo: number
  t: number
}

/**
 * Deterministic staging: a given frame number always draws the same squares, so
 * a frame seen live can be recognised later in a clip or an imported manifest
 * from its number and picture alone. Absolute recorded time is stamped large.
 */
export function drawFrame(ctx: CanvasRenderingContext2D, w: number, h: number, input: SceneInput): void {
  const rng = makeRng(input.frameNo * 7919 + 1)
  const bg = ctx.createLinearGradient(0, 0, w, h)
  bg.addColorStop(0, '#17181d')
  bg.addColorStop(1, '#0b0c0f')
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, w, h)

  const cols = 4
  const rows = 3
  const pad = Math.round(Math.max(8, w * 0.018))
  const cw = (w - pad * (cols + 1)) / cols
  const ch = (h - pad * (rows + 1)) / rows
  const hueBase = (input.frameNo * 37) % 360

  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const x = pad + c * (cw + pad)
      const y = pad + r * (ch + pad)
      const k = rng()
      const s = Math.min(cw, ch) * (0.28 + k * 0.5)
      const cx = x + cw / 2 + (rng() - 0.5) * Math.max(0, cw - s) * 0.7
      const cy = y + ch / 2 + (rng() - 0.5) * Math.max(0, ch - s) * 0.7
      const hue = (hueBase + (r * cols + c) * 23) % 360
      const rot = Math.floor(rng() * 4) * Math.PI / 2
      ctx.save()
      ctx.translate(cx, cy)
      ctx.rotate(rot)
      ctx.fillStyle = `hsl(${hue} 62% ${50 + Math.floor(rng() * 14)}%)`
      ctx.fillRect(-s / 2, -s / 2, s, s)
      ctx.strokeStyle = 'rgba(240,239,236,0.18)'
      ctx.lineWidth = 1
      ctx.strokeRect(-s / 2, -s / 2, s, s)
      ctx.restore()

      // A ticking bar so neighbouring frames read as motion.
      const span = Math.max(1, Math.round(cw))
      const bx = x + ((input.frameNo * 13 + r * 7) % span)
      ctx.fillStyle = `hsl(${hue} 70% 68%)`
      ctx.fillRect(Math.min(bx, x + cw - 24), y + ch - 8, 24, 4)
    }
  }

  // Recorded time + frame number travel with the picture, so a clip or an
  // imported manifest is identifiable from the image alone.
  const hudText = `T ${input.t.toFixed(3)}s · F ${input.frameNo}`
  ctx.font = '600 12px ui-monospace, SFMono-Regular, Menlo, monospace'
  const hudW = ctx.measureText(hudText).width + 14
  ctx.fillStyle = 'rgba(8, 9, 12, 0.72)'
  ctx.fillRect(pad, pad, hudW, 21)
  ctx.fillStyle = 'rgba(240,239,236,0.94)'
  ctx.fillText(hudText, pad + 7, pad + 15)

  // Identity digits down the bottom-left: frame number as a compact bar code.
  const digits = String(input.frameNo)
  for (let i = 0; i < Math.min(digits.length, 9); i += 1) {
    const d = Number(digits[i])
    ctx.fillStyle = 'rgba(240,239,236,0.72)'
    ctx.fillRect(pad + i * 9, h - pad - 10 - d * 1.2, 6, 4 + d * 1.2)
  }

  ctx.strokeStyle = 'rgba(240,239,236,0.22)'
  ctx.lineWidth = 1
  ctx.strokeRect(0.5, 0.5, w - 1, h - 1)
}

export function renderToCanvas(canvas: HTMLCanvasElement, frameNo: number, t: number, width?: number, height?: number): void {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const dpr = Math.min(2, window.devicePixelRatio || 1)
  const cssW = width ?? canvas.clientWidth ?? 480
  const cssH = height ?? canvas.clientHeight ?? 270
  if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
    canvas.width = Math.round(cssW * dpr)
    canvas.height = Math.round(cssH * dpr)
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  if (cssW > 1 && cssH > 1) drawFrame(ctx, cssW, cssH, { frameNo, t })
}
