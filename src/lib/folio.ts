import type {
  Chapter,
  Figure,
  FolioBlock,
  AnchorRef as LeftAnchor,
  Paragraph,
  PlateBlock,
  Section,
} from './types.js'

export interface FolioIndex {
  blocks: FolioBlock[]
  blockById: Map<string, FolioBlock>
  /** figureId -> plate block */
  plateBlock: Map<string, PlateBlock>
  /** paragraph id -> block id */
  paraBlock: Map<string, string>
  /** section id -> representative block id */
  sectionBlock: Map<string, string>
  /** chapter id -> first block of that chapter */
  chapterBlock: Map<string, string>
  /** block id -> paragraph ids referencing it (document order) */
  blockRefs: Map<string, string[]>
  chapterById: Map<string, Chapter>
  sectionById: Map<string, Section>
  paragraphById: Map<string, Paragraph>
  leftAnchors: LeftAnchor[]
  leftAnchorByKey: Map<string, LeftAnchor>
  anchorIndex: Map<string, number>
  /** block id -> readable label */
  blockLabel: Map<string, string>
}

/**
 * 把章节内容展开成示意图册的顺序。
 *
 * - 一张图版在整本册子里只出现一次；后续小节引用它时不再重复出图，
 *   而是在原图版上登记引用处（实现“一张图被几处提到”）。
 * - 连续的无图小节合并成一个“无图区间”，保证右栏有连续的阅读落点。
 * - 包含多张图的小节按段落首次提到图的顺序依次出图（实现“一小节对应几张图”）。
 */
export function buildFolio(chapters: Chapter[]): FolioIndex {
  const blocks: FolioBlock[] = []
  const plateBlock = new Map<string, PlateBlock>()
  const paraBlock = new Map<string, string>()
  const sectionBlock = new Map<string, string>()
  const chapterBlock = new Map<string, string>()
  const blockRefs = new Map<string, string[]>()
  const chapterById = new Map<string, Chapter>()
  const sectionById = new Map<string, Section>()
  const paragraphById = new Map<string, Paragraph>()
  const blockLabel = new Map<string, string>()
  const emitted = new Set<string>()
  const figureOwner = new Map<string, { figure: Figure; chapterId: string }>()
  for (const chapter of chapters) {
    for (const figure of chapter.figures) {
      figureOwner.set(figure.id, { figure, chapterId: chapter.id })
      blockLabel.set(`plate:${figure.id}`, `${figure.code} · ${figure.title}`)
    }
  }

  const registerRef = (blockId: string, paragraphId: string) => {
    const list = blockRefs.get(blockId) ?? []
    if (!list.includes(paragraphId)) list.push(paragraphId)
    blockRefs.set(blockId, list)
  }

  const registerSection = (blockId: string, sectionId: string) => {
    const block = blocks.find((b) => b.id === blockId)
    if (!block) return
    if (!block.sectionIds.includes(sectionId)) block.sectionIds.push(sectionId)
    // section 只回填到已登记图版的引用区
  }

  for (const chapter of chapters) {
    chapterById.set(chapter.id, chapter)
    let pending: Section[] = []

    const flushStretch = () => {
      if (pending.length === 0) return
      const first = pending[0]
      const block: FolioBlock = {
        kind: 'stretch',
        id: `stretch:${first.id}`,
        chapterId: chapter.id,
        sectionIds: pending.map((s) => s.id),
      }
      blocks.push(block)
      const labelRange =
        pending.length > 1
          ? `§${first.number}–§${pending[pending.length - 1].number}`
          : `§${first.number}`
      blockLabel.set(block.id, `无图区间 · ${labelRange} ${first.title}${pending.length > 1 ? ' 等' : ''}`)
      for (const s of pending) {
        sectionBlock.set(s.id, block.id)
        for (const p of s.paragraphs) {
          if (!p.plateId && !paraBlock.has(p.id)) paraBlock.set(p.id, block.id)
        }
      }
      pending = []
    }

    for (const section of chapter.sections) {
      sectionById.set(section.id, section)
      for (const p of section.paragraphs) paragraphById.set(p.id, p)

      const mentioned: string[] = []
      for (const p of section.paragraphs) {
        if (p.plateId && !mentioned.includes(p.plateId)) mentioned.push(p.plateId)
      }

      if (mentioned.length === 0) {
        pending.push(section)
        continue
      }

      flushStretch()

      // 先按首次提到顺序补齐新图版
      for (const figureId of mentioned) {
        if (emitted.has(figureId)) continue
        const owner = figureOwner.get(figureId)
        if (!owner) {
          throw new Error(`图版 ${figureId} 未在任何章节的 figures 中登记（引用自 ${section.id}）`)
        }
        const block: PlateBlock = {
          kind: 'plate',
          id: `plate:${figureId}`,
          chapterId: owner.chapterId,
          figureId,
          sectionIds: [section.id],
        }
        emitted.add(figureId)
        blocks.push(block)
        plateBlock.set(figureId, block)
      }

      // 本小节代表块 = 它提到的第一张图所在的图版
      const firstBlockId = `plate:${mentioned[0]}`
      sectionBlock.set(section.id, firstBlockId)

      // 已存在的共享图版：登记本节引用
      for (const figureId of mentioned) {
        if (!emitted.has(figureId)) continue
        const block = plateBlock.get(figureId)
        if (block) registerSection(block.id, section.id)
      }

      for (const p of section.paragraphs) {
        if (p.plateId) {
          const blockId = `plate:${p.plateId}`
          paraBlock.set(p.id, blockId)
          registerRef(blockId, p.id)
        } else {
          paraBlock.set(p.id, firstBlockId)
        }
      }
    }
    flushStretch()

    // 章首块：优先取第一章的可见块（新建图版或引用已有图版）
    const firstSection = chapter.sections[0]
    if (firstSection) {
      const candidate =
        sectionBlock.get(firstSection.id) ?? paraBlock.get(firstSection.paragraphs[0]?.id ?? '')
      if (candidate) chapterBlock.set(chapter.id, candidate)
    }
    if (!chapterBlock.has(chapter.id)) {
      const own = blocks.find((b) => b.chapterId === chapter.id)
      if (own) chapterBlock.set(chapter.id, own.id)
    }
  }

  // 防止空章节没有落点：原则上数据不会出现，兜底指向第一块
  const fallbackBlock = blocks[0]?.id
  for (const chapter of chapters) {
    if (!chapterBlock.has(chapter.id) && fallbackBlock) chapterBlock.set(chapter.id, fallbackBlock)
  }

  const leftAnchors: LeftAnchor[] = []
  for (const chapter of chapters) {
    leftAnchors.push({
      key: `ch:${chapter.id}`,
      kind: 'chapter',
      chapterId: chapter.id,
      blockId: chapterBlock.get(chapter.id),
      index: leftAnchors.length,
    })
    for (const section of chapter.sections) {
      leftAnchors.push({
        key: `sec:${section.id}`,
        kind: 'section',
        chapterId: chapter.id,
        sectionId: section.id,
        blockId: sectionBlock.get(section.id),
        index: leftAnchors.length,
      })
      for (const para of section.paragraphs) {
        leftAnchors.push({
          key: `p:${para.id}`,
          kind: 'paragraph',
          chapterId: chapter.id,
          sectionId: section.id,
          paragraphId: para.id,
          blockId: paraBlock.get(para.id),
          index: leftAnchors.length,
        })
      }
    }
  }

  const blockById = new Map(blocks.map((b) => [b.id, b]))
  const leftAnchorByKey = new Map(leftAnchors.map((a) => [a.key, a]))
  const anchorIndex = new Map(leftAnchors.map((a) => [a.key, a.index]))

  return {
    blocks,
    blockById,
    plateBlock,
    paraBlock,
    sectionBlock,
    chapterBlock,
    blockRefs,
    chapterById,
    sectionById,
    paragraphById,
    leftAnchors,
    leftAnchorByKey,
    anchorIndex,
    blockLabel,
  }
}

/** 左栏锚点 -> 右栏块 */
export function blockForAnchor(index: FolioIndex, anchor: LeftAnchor): string | undefined {
  if (anchor.kind === 'chapter') return index.chapterBlock.get(anchor.chapterId)
  if (anchor.kind === 'section' && anchor.sectionId) return index.sectionBlock.get(anchor.sectionId)
  if (anchor.kind === 'paragraph' && anchor.paragraphId) return index.paraBlock.get(anchor.paragraphId)
  return undefined
}

export function blockForLeftKey(index: FolioIndex, leftKey: string): string | undefined {
  const anchor = index.leftAnchorByKey.get(leftKey)
  return anchor ? blockForAnchor(index, anchor) : undefined
}

/** 小节/图版的可读标签，供目录与状态条使用 */
export function anchorLabel(index: FolioIndex, leftKey: string): string {
  const anchor = index.leftAnchorByKey.get(leftKey)
  if (!anchor) return '—'
  const chapter = index.chapterById.get(anchor.chapterId)
  if (anchor.kind === 'chapter') return `第 ${chapter?.number} 章 · ${chapter?.title}`
  const section = anchor.sectionId ? index.sectionById.get(anchor.sectionId) : undefined
  if (anchor.kind === 'section') return `§${section?.number} ${section?.title}`
  const paraIdx = section?.paragraphs.findIndex((p) => p.id === anchor.paragraphId) ?? -1
  return `§${section?.number} ${section?.title} · 第 ${paraIdx + 1} 段`
}

export function figureForBlock(index: FolioIndex, block: FolioBlock): Figure | undefined {
  if (block.kind !== 'plate') return undefined
  return index.chapterById.get(block.chapterId)?.figures.find((f) => f.id === block.figureId)
}

export function blockLabel(index: FolioIndex, blockId: string): string {
  return index.blockLabel.get(blockId) ?? '—'
}

/** 某图版被提到的段落，按文档顺序 */
export function refsForBlock(index: FolioIndex, blockId: string): LeftAnchor[] {
  const paraIds = index.blockRefs.get(blockId) ?? []
  const anchors = paraIds
    .map((id) => index.leftAnchorByKey.get(`p:${id}`))
    .filter((a): a is LeftAnchor => !!a)
  anchors.sort((a, b) => a.index - b.index)
  if (anchors.length > 0) return anchors
  const block = index.blockById.get(blockId)
  if (!block) return []
  return block.sectionIds
    .map((id) => index.leftAnchorByKey.get(`sec:${id}`))
    .filter((a): a is LeftAnchor => !!a)
}
