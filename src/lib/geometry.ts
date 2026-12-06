import type {
  HeadLayout,
  HeadMetrics,
  Phase,
  ReaderId,
  ReaderLayout,
  ReaderMetrics,
  StackMetrics,
} from './types'

/** 两级标题合计超过视口高度的这个比例时，把二级标题回落到普通流。 */
export const H2_GUARD_RATIO = 0.4
/** 一级标题单独超过视口高度的这个比例时，连一级标题一起回落。 */
export const H1_GUARD_RATIO = 0.6

const round = (value: number, digits = 1) => {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

/** 元素在滚动内容坐标系中的上沿。只对非吸顶元素可靠。 */
export function docTopOf(el: Element, port: HTMLElement): number {
  const portRect = port.getBoundingClientRect()
  return el.getBoundingClientRect().top - portRect.top - port.clientTop + port.scrollTop
}

export function docBottomOf(el: Element, port: HTMLElement): number {
  const portRect = port.getBoundingClientRect()
  return el.getBoundingClientRect().bottom - portRect.top - port.clientTop + port.scrollTop
}

/**
 * 一次布局测量。结构、宽度、高度或降级状态变化后调用；
 * 滚动时复用结果，只做算术，不反复读 DOM。
 */
export function measureLayout(
  port: HTMLElement,
  docId: ReaderId,
  guard: boolean,
  headMinHeight: (id: string, level: 1 | 2, automatic: number) => number | null,
): ReaderLayout {
  const viewportHeight = port.clientHeight
  const contentHeight = Math.max(port.scrollHeight, viewportHeight)
  const maxScroll = Math.max(0, contentHeight - viewportHeight)

  const chapters = Array.from(port.querySelectorAll<HTMLElement>('[data-chapter-id]'))
  const collected: Array<HeadLayout> = []

  for (const chapter of chapters) {
    const chapterId = chapter.dataset.chapterId ?? ''
    const chapterTitle = chapter.dataset.chapterTitle ?? chapterId
    const chapterEyebrow = chapter.dataset.chapterEyebrow ?? ''
    const chapterTop = docTopOf(chapter, port)
    const chapterBottom = docBottomOf(chapter, port)

    const h1 = chapter.querySelector<HTMLElement>('[data-head-level="1"]')
    if (h1) {
      const auto = h1.getBoundingClientRect().height
      const min = headMinHeight(h1.dataset.headId ?? '', 1, auto)
      collected.push({
        id: h1.dataset.headId ?? '',
        level: 1,
        chapterId,
        title: h1.dataset.headTitle ?? '',
        eyebrow: chapterEyebrow,
        height: Math.max(auto, min ?? 0),
        stickyTop: 0,
        sticky: true,
        ownerId: chapterId,
        ownerKind: 'chapter',
        ownerLabel: chapterTitle,
        ownerDocTop: round(chapterTop),
        ownerDocBottom: round(chapterBottom),
      })
    }

    for (const part of Array.from(chapter.querySelectorAll<HTMLElement>('[data-part-id]'))) {
      const partId = part.dataset.partId ?? ''
      const partTitle = part.dataset.partTitle ?? partId
      const h2 = part.querySelector<HTMLElement>('[data-head-level="2"]')
      if (!h2) continue
      const auto = h2.getBoundingClientRect().height
      const min = headMinHeight(h2.dataset.headId ?? '', 2, auto)
      collected.push({
        id: h2.dataset.headId ?? '',
        level: 2,
        chapterId,
        title: h2.dataset.headTitle ?? '',
        eyebrow: chapterEyebrow,
        height: Math.max(auto, min ?? 0),
        stickyTop: 0,
        sticky: true,
        ownerId: partId,
        ownerKind: 'part',
        ownerLabel: partTitle,
        ownerDocTop: round(docTopOf(part, port)),
        ownerDocBottom: round(docBottomOf(part, port)),
      })
    }
  }

  // 每章的一级标题高度决定本章二级标题的吸顶偏移。
  const chapterH1 = new Map<string, number>()
  for (const head of collected) {
    if (head.level === 1) chapterH1.set(head.chapterId, head.height)
  }

  const maxH1 = Math.max(0, ...collected.filter(h => h.level === 1).map(h => h.height))
  const maxH2 = Math.max(0, ...collected.filter(h => h.level === 2).map(h => h.height))
  const demoteH2 = guard && maxH1 + maxH2 > H2_GUARD_RATIO * viewportHeight
  const demoteH1 = guard && maxH1 > H1_GUARD_RATIO * viewportHeight
  const stacked = demoteH1 ? 0 : maxH1 + (demoteH2 ? 0 : maxH2)
  const stack: StackMetrics = {
    h1: round(maxH1),
    h2: round(maxH2),
    stacked: round(stacked),
    viewportHeight,
    threshold: round(H2_GUARD_RATIO * viewportHeight, 0),
    guardEnabled: guard,
    demoted: demoteH2 || demoteH1,
    demotedH2: demoteH2,
    demotedH1: demoteH1,
    ratio: viewportHeight > 0 ? round(((maxH1 + maxH2) / viewportHeight) * 100, 0) : 0,
  }

  const heads = collected.map(head => {
    const gated = head.level === 2 ? demoteH2 : demoteH1
    return {
      ...head,
      sticky: !gated,
      stickyTop: head.level === 1 ? 0 : chapterH1.get(head.chapterId) ?? maxH1,
    }
  })

  return { docId, heads, viewportHeight, contentHeight, maxScroll, stack }
}

/**
 * 滚动时把缓存布局换算成状态。
 * 落点优先读实际 DOM 位置（这样说明与真实滚动结果一致）；只有读不到元素时才用
 * 与 CSS sticky 相同的预测公式：top = max(natural, min(stickyTop, ownerBottom - height - scrollTop))。
 */
export function computeHeadMetrics(
  layout: ReaderLayout,
  scrollTop: number,
  actualTop?: (id: string) => number | null,
): HeadMetrics[] {
  return layout.heads.map(head => {
    const naturalTop = head.ownerDocTop - scrollTop
    const constraintTop = head.ownerDocBottom - head.height - scrollTop
    const predictedTop = head.sticky
      ? Math.max(naturalTop, Math.min(head.stickyTop, constraintTop))
      : naturalTop
    const measuredTop = actualTop?.(head.id) ?? null
    const renderedTop = measuredTop === null ? predictedTop : measuredTop
    const stickStart = head.ownerDocTop - head.stickyTop
    const stickEnd = head.ownerDocBottom - head.height - head.stickyTop

    let phase: Phase = 'natural'
    if (head.sticky) {
      if (scrollTop > stickEnd + 0.5) phase = 'exiting'
      else if (scrollTop > stickStart + 0.5) phase = 'pinned'
    }

    const exitedPx = Math.max(0, round(head.stickyTop - renderedTop))
    const bodyDocTop = head.ownerDocTop + head.height

    return {
      id: head.id,
      docId: layout.docId,
      level: head.level,
      title: head.title,
      eyebrow: head.eyebrow,
      height: round(head.height),
      staticDocTop: head.ownerDocTop,
      screenTop: round(renderedTop),
      screenBottom: round(renderedTop + head.height),
      ownerId: head.ownerId,
      ownerKind: head.ownerKind,
      ownerLabel: head.ownerLabel,
      ownerScreenTop: round(head.ownerDocTop - scrollTop),
      ownerScreenBottom: round(head.ownerDocBottom - scrollTop),
      ownerDocTop: head.ownerDocTop,
      ownerDocBottom: head.ownerDocBottom,
      stickyTop: round(head.stickyTop),
      phase,
      stickStart: round(stickStart),
      stickEnd: round(stickEnd),
      exitedPx,
      bodyScreenTop: round(bodyDocTop - scrollTop),
    }
  })
}

export function readerMetrics(
  docId: ReaderId,
  layout: ReaderLayout,
  port: HTMLElement,
  scrollTop: number,
  selectedId: string | null = null,
): ReaderMetrics {
  // 只读被选中的那条标题：滚动时每帧读所有标题的坐标会放大重排成本，
  // 未选中的标题用与 CSS sticky 同构的公式预测即可，选中那条必须以实际 DOM 为准。
  const portTop = port.getBoundingClientRect().top + port.clientTop
  const actualTops = new Map<string, number>()
  if (selectedId) {
    const el = port.querySelector<HTMLElement>(`[data-head-id="${selectedId}"]`)
    if (el) actualTops.set(selectedId, el.getBoundingClientRect().top - portTop)
  }
  return {
    docId,
    scrollTop: round(scrollTop, 0),
    viewportHeight: layout.viewportHeight,
    contentHeight: round(layout.contentHeight, 0),
    maxScroll: round(layout.maxScroll, 0),
    stack: layout.stack,
    heads: computeHeadMetrics(layout, scrollTop, id => actualTops.get(id) ?? null),
    windowTop: round(port.getBoundingClientRect().top, 0),
  }
}

/**
 * 小节在给定叠层高度下的落点：让节标题完整露在叠层之下。
 * 夹在 [0, maxScroll] 内，末尾小节也能停在标题可见的位置。
 */
export function anchorScrollTop(
  layout: ReaderLayout,
  partId: string,
  stacked: number,
  intra = 0,
): number {
  const head = layout.heads.find(h => h.level === 2 && h.ownerId === partId)
  if (!head) return 0
  const target = head.ownerDocTop - stacked - intra
  return Math.min(Math.max(0, target), layout.maxScroll)
}
