import { reactive } from 'vue'
import type { Annotation, HighlightColor, SelectionAnchor } from '../types'
import { BLOCK_TEXT } from '../data/draft'

let seq = 0
export function uid(prefix = 'ann'): string {
  seq += 1
  return `${prefix}-${Date.now().toString(36)}-${seq}`
}

/** 在某块纯文本里按短语定位偏移，构造单块锚点片段 */
function segmentOf(blockId: string, phrase: string): { blockId: string; start: number; end: number } {
  const text = BLOCK_TEXT[blockId]
  const start = text.indexOf(phrase)
  if (start === -1) throw new Error(`seed phrase not found in ${blockId}: ${phrase}`)
  return { blockId, start, end: start + phrase.length }
}

function seedAnnotations(): Annotation[] {
  const now = Date.now()
  const visiblePhrase = '工具条也一样：它不该悬浮在屏幕中央，而要贴在你此刻选中的那几行旁边，选区一动，它就跟着动。'
  const hiddenPhrase = '伞尖滴下的水在门槛上排成一行，像谁临时写下的省略号。'

  return [
    {
      id: 'seed-visible-1',
      segments: [segmentOf('p-1', visiblePhrase)],
      text: visiblePhrase,
      color: 'amber' as HighlightColor,
      createdAt: now - 1000 * 60 * 12,
      loc: '练习稿 · 第一节',
      foldId: undefined
    },
    {
      id: 'seed-hidden-1',
      segments: [segmentOf('fold-hidden-target', hiddenPhrase)],
      text: hiddenPhrase,
      color: 'pink' as HighlightColor,
      createdAt: now - 1000 * 60 * 6,
      loc: '折叠说明 · 隐藏原文',
      foldId: 'fold-hidden'
    }
  ]
}

/** 标注列表（演示页内持久于内存；刷新回到预置数据） */
export const annotations = reactive<Annotation[]>(seedAnnotations())

export function addAnnotation(anchor: SelectionAnchor, color: HighlightColor, loc: string, foldId?: string): Annotation {
  const ann: Annotation = {
    id: uid(),
    segments: anchor.segments.map((s) => ({ ...s })),
    text: anchor.text,
    color,
    createdAt: Date.now(),
    loc,
    foldId
  }
  annotations.unshift(ann)
  return ann
}

export function removeAnnotation(id: string): void {
  const i = annotations.findIndex((a) => a.id === id)
  if (i !== -1) annotations.splice(i, 1)
}

export function getAnnotation(id: string): Annotation | undefined {
  return annotations.find((a) => a.id === id)
}

/** 某块上的全部标注（按起点排序），供 HighlightedText 切分 */
export function annotationsForBlock(blockId: string): Annotation[] {
  return annotations
    .filter((a) => a.segments.some((s) => s.blockId === blockId))
    .sort((x, y) => {
      const sx = x.segments.find((s) => s.blockId === blockId)!.start
      const sy = y.segments.find((s) => s.blockId === blockId)!.start
      return sx - sy
    })
}
