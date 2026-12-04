import type { ContentBlob, SlotKind } from '../models'
import { uid } from '../utils/id'
import { contentHash } from '../utils/hash'

const PALETTES: Array<[string, string]> = [
  ['#4f8cff', '#1d3f8f'],
  ['#ff7a59', '#8f2f1d'],
  ['#35c08b', '#0f5c3f'],
  ['#b06bff', '#4d1d8f'],
  ['#ffc24b', '#8f641d'],
  ['#ff5da2', '#8f1d4d'],
]

function hashString(input: string): number {
  let h = 2166136261
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/** 用 Canvas 现造一张配图,每次内容都不同(色块+编号+随机装饰),不依赖外部文件 */
export function makeImage(slot: SlotKind, fileName: string, seedText: string): ContentBlob {
  const seed = hashString(seedText + Math.random())
  const [c1, c2] = PALETTES[seed % PALETTES.length]
  const serial = seed.toString(36).toUpperCase().slice(0, 6)
  const w = 320
  const h = 200

  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('当前环境不支持 Canvas,无法生成演练配图')

  const grad = ctx.createLinearGradient(0, 0, w, h)
  grad.addColorStop(0, c1)
  grad.addColorStop(1, c2)
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, w, h)

  // 随机装饰圆点,保证同文件名每次生成的像素也不同
  for (let i = 0; i < 12; i++) {
    const x = (seed * (i + 3)) % w
    const y = (seed * (i + 7)) % h
    const r = 8 + ((seed >> (i % 8)) & 15)
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.fillStyle = `rgba(255,255,255,${0.08 + (i % 4) * 0.06})`
    ctx.fill()
  }

  ctx.fillStyle = 'rgba(255,255,255,0.95)'
  ctx.font = 'bold 26px sans-serif'
  ctx.fillText(slot === 'cover' ? '封面配图' : '正文配图', 20, 46)
  ctx.font = '16px monospace'
  ctx.fillText(`NO.${serial}`, 20, h - 24)
  ctx.font = '13px sans-serif'
  ctx.fillText(fileName, 20, h - 48)

  const payload = canvas.toDataURL('image/png')
  return {
    id: uid('blob'),
    kind: 'image',
    payload,
    fileName,
    caption: seedText,
    contentHash: contentHash(payload),
    size: Math.round(payload.length * 0.75),
    createdAt: Date.now(),
  }
}

/** 造一段出处说明文字 */
export function makeText(fileName: string, body: string): ContentBlob {
  const stamped = `${body}\n[演练生成 ${new Date().toLocaleTimeString('zh-CN')} #${uid('r').slice(-4)}]`
  return {
    id: uid('blob'),
    kind: 'text',
    payload: stamped,
    fileName,
    caption: body,
    contentHash: contentHash(stamped),
    size: new Blob([stamped]).size,
    createdAt: Date.now(),
  }
}
