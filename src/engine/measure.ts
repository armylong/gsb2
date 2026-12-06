// 用 Canvas 2D 测量文本宽度，带缓存。
// 校样栏与测量必须使用同一套字体，保证断点判断与实际渲染一致。

import type { MeasureFn } from './types'

let canvas: HTMLCanvasElement | null = null
let context: CanvasRenderingContext2D | null = null
const cache = new Map<string, number>()

export function fontFamily(): string {
  return "Georgia, 'Times New Roman', 'Songti SC', serif"
}

export function makeMeasure(fontSize: number): MeasureFn {
  if (typeof document === 'undefined') {
    // 非 DOM 环境（单测兜底）：按等宽估算
    return (text: string) => text.length * fontSize * 0.5
  }
  if (!canvas) canvas = document.createElement('canvas')
  if (!context) context = canvas.getContext('2d')
  const ctx = context
  const font = `${fontSize}px ${fontFamily()}`
  return (text: string) => {
    const key = font + '|' + text
    const hit = cache.get(key)
    if (hit !== undefined) return hit
    // 每次测量都显式设置 font：同一 ctx 被不同字号的 measure 共享，
    // 不能依赖“上次设置过”，否则缓存未命中时会用错误字号量字。
    let w: number
    if (ctx) {
      ctx.font = font
      w = ctx.measureText(text).width
    } else {
      w = text.length * fontSize * 0.5
    }
    cache.set(key, w)
    return w
  }
}

/** 字号变化后旧缓存没有意义，直接清掉 */
export function clearMeasureCache(): void {
  cache.clear()
}
