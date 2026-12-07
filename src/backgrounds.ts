import { CANVAS_W, CANVAS_H } from './types'

export interface BgDef {
  id: string
  name: string
  paint: (ctx: CanvasRenderingContext2D, w: number, h: number) => void
}

/** 轻微纸纹噪点 */
function noise(ctx: CanvasRenderingContext2D, w: number, h: number, amount = 8) {
  const img = ctx.getImageData(0, 0, w, h)
  const d = img.data
  for (let i = 0; i < d.length; i += 4) {
    const n = (Math.random() - 0.5) * amount
    d[i] += n
    d[i + 1] += n
    d[i + 2] += n
  }
  ctx.putImageData(img, 0, 0)
}

export const BACKGROUNDS: BgDef[] = [
  {
    id: 'paper-gradient',
    name: '宣纸横向渐变',
    paint(ctx, w, h) {
      const g = ctx.createLinearGradient(0, 0, w, 0)
      g.addColorStop(0, '#f4ecd8')
      g.addColorStop(0.55, '#cbb98e')
      g.addColorStop(1, '#5c4a2e')
      ctx.fillStyle = g
      ctx.fillRect(0, 0, w, h)
      noise(ctx, w, h)
    },
  },
  {
    id: 'ink-split',
    name: '明暗交界（墨块/留白）',
    paint(ctx, w, h) {
      ctx.fillStyle = '#f6f1e4'
      ctx.fillRect(0, 0, w, h)
      // 硬边墨块
      ctx.fillStyle = '#1d1a16'
      ctx.fillRect(w * 0.42, 0, w * 0.58, h)
      // 交界处的过渡窄带
      const g = ctx.createLinearGradient(w * 0.36, 0, w * 0.46, 0)
      g.addColorStop(0, 'rgba(29,26,22,0)')
      g.addColorStop(1, 'rgba(29,26,22,0.9)')
      ctx.fillStyle = g
      ctx.fillRect(w * 0.36, 0, w * 0.1, h)
      noise(ctx, w, h, 10)
    },
  },
  {
    id: 'ink-blobs',
    name: '墨团晕染',
    paint(ctx, w, h) {
      ctx.fillStyle = '#f2ead6'
      ctx.fillRect(0, 0, w, h)
      const blobs = [
        { x: 0.25, y: 0.35, r: 0.32, a: 0.85 },
        { x: 0.7, y: 0.7, r: 0.38, a: 0.7 },
        { x: 0.85, y: 0.2, r: 0.2, a: 0.55 },
      ]
      for (const b of blobs) {
        const g = ctx.createRadialGradient(
          b.x * w, b.y * h, 10,
          b.x * w, b.y * h, b.r * w,
        )
        g.addColorStop(0, `rgba(24,20,16,${b.a})`)
        g.addColorStop(0.7, `rgba(24,20,16,${b.a * 0.45})`)
        g.addColorStop(1, 'rgba(24,20,16,0)')
        ctx.fillStyle = g
        ctx.fillRect(0, 0, w, h)
      }
      noise(ctx, w, h)
    },
  },
  {
    id: 'diagonal-beam',
    name: '斜向光束与色块',
    paint(ctx, w, h) {
      ctx.fillStyle = '#2e2a26'
      ctx.fillRect(0, 0, w, h)
      const g = ctx.createLinearGradient(0, h, w, 0)
      g.addColorStop(0, 'rgba(244,236,216,0)')
      g.addColorStop(0.5, 'rgba(244,236,216,0.92)')
      g.addColorStop(1, 'rgba(244,236,216,0)')
      ctx.fillStyle = g
      ctx.fillRect(0, 0, w, h)
      ctx.fillStyle = 'rgba(120,30,30,0.55)'
      ctx.fillRect(w * 0.62, h * 0.55, w * 0.3, h * 0.35)
      noise(ctx, w, h, 12)
    },
  },
]

const cache = new Map<string, HTMLCanvasElement>()

/** 取一张程序生成的底图（带缓存） */
export function getBackground(id: string): HTMLCanvasElement {
  const hit = cache.get(id)
  if (hit) return hit
  const def = BACKGROUNDS.find((b) => b.id === id) ?? BACKGROUNDS[0]
  const c = document.createElement('canvas')
  c.width = CANVAS_W
  c.height = CANVAS_H
  const ctx = c.getContext('2d')!
  def.paint(ctx, CANVAS_W, CANVAS_H)
  cache.set(id, c)
  return c
}
