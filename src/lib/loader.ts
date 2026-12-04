// 字体加载编排：用 FontFace API 真实加载，支持模拟延迟与失败。
// 竞态防护：每次 reload 由调用方分配 runId，isCurrent() 返回 false 时
// 所有迟到的结果都会被丢弃，不会覆盖更新的配置。

import type { FontSpec } from './relay'

export type FontStatus = 'pending' | 'loaded' | 'failed'

export interface SimOptions {
  delayMs: number
  fail: boolean
}

const addedFaces = new Map<string, FontFace>() // fontId -> 当前已加入 document.fonts 的 face

export function pickFile(font: FontSpec, weight: number): { url: string; actualWeight: number } {
  if (font.weights[String(weight)]) return { url: font.weights[String(weight)], actualWeight: weight }
  const fallback = Number(Object.keys(font.weights)[0])
  return { url: font.weights[String(fallback)], actualWeight: fallback }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function loadFonts(
  fonts: FontSpec[],
  weight: number,
  sim: Record<string, SimOptions>,
  isCurrent: () => boolean,
  onStatus: (fontId: string, status: FontStatus) => void,
): Promise<void> {
  await Promise.all(
    fonts.map(async (font) => {
      const { delayMs = 0, fail = false } = sim[font.id] ?? {}
      try {
        if (delayMs > 0) await sleep(delayMs)
        if (!isCurrent()) return
        if (fail) throw new Error('模拟的加载失败')
        const { url, actualWeight } = pickFile(font, weight)
        const face = new FontFace(font.family, `url(${url})`, { weight: String(actualWeight) })
        await face.load()
        if (!isCurrent()) return
        const prev = addedFaces.get(font.id)
        if (prev && prev !== face) document.fonts.delete(prev)
        document.fonts.add(face)
        addedFaces.set(font.id, face)
        onStatus(font.id, 'loaded')
      } catch {
        if (!isCurrent()) return
        onStatus(font.id, 'failed')
      }
    }),
  )
}
