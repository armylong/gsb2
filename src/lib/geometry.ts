import type { AnchorKind } from './types.js'

/** 左栏可测量锚点：章标题、小节标题、正文段落。top 为相对文稿内容顶部的偏移。 */
export interface AnchorRect {
  key: string
  kind: AnchorKind
  top: number
  height: number
  chapterId: string
  sectionId?: string
  paragraphId?: string
  blockId: string
}

export interface CardRect {
  sectionId: string
  top: number
  height: number
}

export interface BlockRect {
  id: string
  kind: 'plate' | 'stretch'
  top: number
  height: number
  sectionIds: string[]
  cards: CardRect[]
  /** 共享图版的“另见”标记位置：sectionId -> top */
  refTops: Record<string, number>
}

export interface LeftReading {
  anchor: AnchorRect
  anchorIndex: number
  /** 阅读线在该锚点到下一个锚点之间的比例 */
  anchorFrac: number
  blockId: string
  sectionId?: string
  chapterId: string
}

export interface RightReading {
  block: BlockRect
  blockIndex: number
  /** 阅读线在块内的比例 */
  blockFrac: number
  /** 阅读线在右栏视口内的绝对位置（用于无图卡片内的细分） */
  line: number
  cardSectionId?: string
  cardIndex: number
}

/** 阅读线距栏顶的距离；栏很矮时仍保留可用空间。 */
export function readingOffset(viewportHeight: number, ratio = 0.18): number {
  if (viewportHeight <= 0) return 48
  return clamp(viewportHeight * ratio, 32, Math.min(120, Math.max(32, viewportHeight - 40)))
}

export function readingLine(scrollTop: number, viewportHeight: number, ratio = 0.18): number {
  return scrollTop + readingOffset(viewportHeight, ratio)
}

/** 阅读线所在的左栏锚点。没有锚点时返回 undefined。 */
export function readLeft(
  anchors: AnchorRect[],
  scrollTop: number,
  viewportHeight: number,
  contentEnd: number,
  ratio = 0.18,
): LeftReading | undefined {
  if (anchors.length === 0) return undefined
  const sorted = anchors
  const line = readingLine(scrollTop, viewportHeight, ratio)
  let index = 0
  for (let i = 0; i < sorted.length; i++) {
    if (sorted[i].top <= line + 1) index = i
    else break
  }
  const anchor = sorted[index]
  const next = sorted[index + 1]
  const span = Math.max(1, (next?.top ?? Math.max(contentEnd, anchor.top + anchor.height)) - anchor.top)
  return {
    anchor,
    anchorIndex: index,
    anchorFrac: clamp((line - anchor.top) / span, 0, 1),
    blockId: anchor.blockId,
    sectionId: anchor.sectionId,
    chapterId: anchor.chapterId,
  }
}

/** 阅读线所在的右栏块；无图区间内再细到卡片。 */
export function readRight(
  blocks: BlockRect[],
  scrollTop: number,
  viewportHeight: number,
  contentEnd: number,
  ratio = 0.18,
): RightReading | undefined {
  if (blocks.length === 0) return undefined
  const line = readingLine(scrollTop, viewportHeight, ratio)
  let index = 0
  for (let i = 0; i < blocks.length; i++) {
    if (blocks[i].top <= line + 1) index = i
    else break
  }
  const block = blocks[index]
  const span = Math.max(1, Math.min(block.height, Math.max(contentEnd, block.top + 1) - block.top))
  const card = cardAt(block, line)
  return {
    block,
    blockIndex: index,
    blockFrac: clamp((line - block.top) / span, 0, 1),
    line,
    cardSectionId: card?.sectionId,
    cardIndex: card ? block.cards.indexOf(card) : -1,
  }
}

export function cardAt(block: BlockRect, line: number): CardRect | undefined {
  if (block.cards.length === 0) return undefined
  let found = block.cards[0]
  // 1px 容差，避免“卡片顶正好落在阅读线”时被判给上一张
  for (const card of block.cards) {
    if (card.top <= line + 1) found = card
    else break
  }
  return found
}

/** 把某元素的顶部放到阅读线上，返回合法 scrollTop。 */
export function scrollTopForTop(
  elementTop: number,
  viewportHeight: number,
  maxScroll: number,
  ratio = 0.18,
): number {
  return clamp(elementTop - readingOffset(viewportHeight, ratio), 0, Math.max(0, maxScroll))
}

export function clamp(value: number, min: number, max: number): number {
  if (Number.isNaN(value)) return min
  return Math.min(max, Math.max(min, value))
}
