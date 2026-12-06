import type { NavSnapshot, Side, SidePosition } from './types.js'
import { anchorLabel, blockForLeftKey, blockLabel, refsForBlock, type FolioIndex } from './folio.js'
import {
  clamp,
  readLeft,
  readRight,
  readingOffset,
  scrollTopForTop,
  readingLine,
  type AnchorRect,
  type BlockRect,
  type LeftReading,
  type RightReading,
} from './geometry.js'

export interface Measurements {
  leftAnchors: AnchorRect[]
  leftContentEnd: number
  leftMaxScroll: number
  rightBlocks: BlockRect[]
  rightContentEnd: number
  rightMaxScroll: number
}

export interface ViewportSize {
  width: number
  height: number
}

export interface Host {
  measure(): Measurements
  getScroll(side: Side): number
  setScroll(side: Side, top: number): void
  viewport(side: Side): ViewportSize
  afterRender(fn: () => void): void
  later(fn: () => void, ms: number): void
}

export interface UiState {
  linkEnabled: boolean
  activeSource: Side | null
  leftKey: string
  rightKey: string
  leftSectionId: string
  rightSectionId: string
  leftLabel: string
  rightLabel: string
  rightKind: 'plate' | 'stretch' | 'none'
  rightShared: boolean
  rightRefCount: number
  refOrdinal: number
  /** 当前小节内是第几处引用 / 该节共几处 */
  refSectionOrdinal: number
  refSectionCount: number
  canBack: boolean
  backLabel: string
  expanded: string[]
  historyDepth: number
}

interface PendingWrite {
  /** 写入后读回的 scrollTop（受 maxScroll 截断） */
  actual: number
  until: number
}

const TOLERANCE = 2
const WINDOW_MS = 180

/**
 * 阅读对位控制器。所有 DOM 读写经 Host 注入，逻辑与 Vue 解耦。
 *
 * 关键约定：
 * - 一栏被程序改动时登记“预期值”，scroll 事件落在预期值附近即视为联动写入，不改变引导方。
 * - 用户拖动/滚轮/键盘会命中 `manual` 标记，随即把该栏设为引导方。
 * - 布局变化（窗口、图注展开）以“锚点 + pin 偏移”恢复，避免比例漂移。
 */
export class ReaderController {
  private metrics: Measurements = {
    leftAnchors: [],
    leftContentEnd: 0,
    leftMaxScroll: 0,
    rightBlocks: [],
    rightContentEnd: 0,
    rightMaxScroll: 0,
  }
  private initialized = false

  private linkEnabled = true
  private activeSource: Side = 'left'
  private lastManual: Side | null = null

  private expanded = new Set<string>()
  private history: NavSnapshot[] = []
  private pendingWrites = new Map<Side, PendingWrite>()
  /** 观测用：本轮连续滚动中被联动写入覆盖的次数（只在调试面板/校验脚本使用） */
  private linkWrites = 0
  private pendingRestore: NavSnapshot | null = null

  private leftReading: LeftReading | undefined
  private rightReading: RightReading | undefined
  private leftPin: SidePosition | null = null
  private rightPin: SidePosition | null = null

  constructor(
    private index: FolioIndex,
    private host: Host,
    private emit: (state: UiState) => void,
  ) {}

  // ---- 生命周期 -----------------------------------------------------------

  /** 初始化：左栏第一段、右栏第一块，两侧对齐。 */
  init(): void {
    this.refresh()
    this.initialized = true
    this.activeSource = 'left'
    // 初始停在两份文稿的真实开头，而不是把第一节标题顶到阅读线，
    // 这样卷首说明不会被裁掉半行。
    this.write('left', 0)
    this.write('right', 0)
    this.readSides()
    this.follow('left')
    this.readSides()
    this.emitState()
  }

  /** 布局变化（窗口尺寸、图注展开、字体加载）。 */
  layoutChanged(reason: 'resize' | 'expanded'): void {
    this.refresh()
    if (!this.initialized) {
      this.init()
      return
    }
    if (reason === 'expanded') {
      // 图注展开只改变右栏高度：两栏各自守住锚点，不重新对位，
      // 避免用户刚展开图注就被联动推走。
      this.restorePin('left')
      this.restorePin('right')
      this.readSides()
      this.leftPin = this.leftPin && this.leftReading
        ? { anchorKey: this.leftReading.anchor.key, lineFrac: this.leftReading.anchorFrac }
        : this.leftPin
      this.rightPin = this.rightPin && this.rightReading
        ? { anchorKey: this.rightReading.block.id, lineFrac: this.rightReading.blockFrac }
        : this.rightPin
      this.emitState()
      return
    }

    // 窗口尺寸变化：两栏先各自回到原锚点。
    this.restorePin('left')
    this.restorePin('right')
    this.readSides()
    this.leftPin = this.leftPin && this.leftReading
      ? { anchorKey: this.leftReading.anchor.key, lineFrac: this.leftReading.anchorFrac }
      : this.leftPin
    this.rightPin = this.rightPin && this.rightReading
      ? { anchorKey: this.rightReading.block.id, lineFrac: this.rightReading.blockFrac }
      : this.rightPin

    if (this.linkEnabled) {
      const leftBlock = this.leftReading?.blockId
      const rightBlock = this.rightReading?.block.id
      if (leftBlock === rightBlock) {
        // 仍对在同一图版/无图区间：两栏都保住原阅读位置，不重排
      } else {
        // 布局变化把两侧挤出了同一块：由最近手动操作的一侧重新对位
        this.follow(this.activeSource)
      }
    }
    this.readSides()
    this.emitState()
  }

  private refresh(): void {
    this.metrics = this.host.measure()
    // 保持块列表为互斥顺序，避免测量顺序与阅读顺序不一致
    this.metrics.rightBlocks.sort((a, b) => a.top - b.top)
  }

  /**
   * 根据锚点 + 阅读线比例恢复 scrollTop。
   * 左栏比例是“本锚点到下一个锚点”的进度，右栏是块内进度；
   * 都用当前布局重新算跨度，字体/窗口变化时位置按比例保持。
   */
  private scrollForSidePin(side: Side, element: AnchorRect | BlockRect, lineFrac: number): number {
    const vh = this.host.viewport(side).height
    const max = side === 'left' ? this.metrics.leftMaxScroll : this.metrics.rightMaxScroll
    let span = Math.max(1, element.height)
    if (side === 'left') {
      const anchor = element as AnchorRect
      const anchors = this.metrics.leftAnchors
      const index = anchors.findIndex((a) => a.key === anchor.key)
      const next = index >= 0 ? anchors[index + 1] : undefined
      span = Math.max(1, (next?.top ?? this.metrics.leftContentEnd) - anchor.top)
    }
    const line = element.top + clamp(lineFrac, 0, 1) * span
    return clamp(line - readingOffset(vh), 0, Math.max(0, max))
  }

  private restorePin(side: Side): void {
    if (side === 'left') {
      if (this.leftPin) {
        const anchor = this.metrics.leftAnchors.find((a) => a.key === this.leftPin!.anchorKey)
        if (anchor) {
          const top = this.scrollForSidePin('left', anchor, this.leftPin.lineFrac)
          this.write('left', top)
          return
        }
      }
      const fallback = this.metrics.leftAnchors[0]
      if (fallback) {
        this.write('left', scrollTopForTop(fallback.top, this.host.viewport('left').height, this.metrics.leftMaxScroll))
      }
    } else {
      if (this.rightPin) {
        const block = this.metrics.rightBlocks.find((b) => b.id === this.rightPin!.anchorKey)
        if (block) {
          const top = this.scrollForSidePin('right', block, this.rightPin.lineFrac)
          this.write('right', top)
          return
        }
      }
      const fallback = this.metrics.rightBlocks[0]
      if (fallback) {
        this.write('right', scrollTopForTop(fallback.top, this.host.viewport('right').height, this.metrics.rightMaxScroll))
      }
    }
  }

  // ---- 滚动 ---------------------------------------------------------------

  onScroll(side: Side, userInitiated: boolean): void {
    const scrollTop = this.host.getScroll(side)
    const pending = this.pendingWrites.get(side)
    if (pending && performance.now() <= pending.until && Math.abs(scrollTop - pending.actual) <= TOLERANCE) {
      pending.actual = scrollTop
      this.readSide(side)
      this.emitState()
      return
    }
    if (pending) this.pendingWrites.delete(side)

    // 回退后的布局重排可能产生被动 scroll。这段窗口内不重新推断阅读点，
    // 以免把刚恢复的 pin 冲掉；但仍要吃掉匹配的联动写入。
    if (this.pendingRestore) {
      // 不动读数，也不接管引导权；只确认当前 scrollTop 与恢复值一致
      this.emitState()
      return
    }

    // 没有匹配的联动写入：只有真实手势才接管引导权，
    // 尺寸变化/浏览器锚点修正等被动滚动只更新读数，不改变对位关系。
    if (!userInitiated) {
      this.readSides()
      this.emitState()
      return
    }

    this.lastManual = side
    if (this.linkEnabled) this.activeSource = side
    this.readSides()
    if (this.linkEnabled) this.follow(side)
    this.readSides()
    this.emitState()
  }

  private write(side: Side, top: number): void {
    const max = side === 'left' ? this.metrics.leftMaxScroll : this.metrics.rightMaxScroll
    const target = clamp(Math.round(top), 0, Math.max(0, max))
    // 亚像素级的差异不必写入，避免窗口/字体变化时两栏“微微挪动”
    if (Math.abs(this.host.getScroll(side) - target) <= 1) return
    this.host.setScroll(side, target)
    const actual = this.host.getScroll(side)
    this.pendingWrites.set(side, { actual, until: performance.now() + WINDOW_MS })
    this.linkWrites += 1
  }

  getLinkWriteCount(): number {
    return this.linkWrites
  }

  historyForDebug(): Array<{ leftKey: string; leftFrac: number; rightKey: string; rightFrac: number }> {
    return this.history.map((h) => ({
      leftKey: h.left.anchorKey,
      leftFrac: h.left.lineFrac,
      rightKey: h.right.anchorKey,
      rightFrac: h.right.lineFrac,
    }))
  }

  private readSide(side: Side): void {
    if (side === 'left') this.readLeftSide()
    else this.readRightSide()
  }


  private readSides(): void {
    this.readLeftSide()
    this.readRightSide()
  }

  /** 布局变化只影响尺寸时调用：按阅读线与锚点重新计算两侧读数，不动滚动位置。 */
  reflowReadings(): void {
    this.refresh()
    this.readSides()
    this.emitState()
  }

  private readLeftSide(): void {
    this.leftReading = readLeft(
      this.metrics.leftAnchors,
      this.host.getScroll('left'),
      this.host.viewport('left').height,
      this.metrics.leftContentEnd,
    )
    if (this.leftReading) {
      // 注意：lineFrac 是“阅读线到锚点顶部”的比例；scrollTop 往上恢复到
      // 锚点顶部时，比例必须与当前 scrollTop 一致，否则会被下一次联动改写。
      this.leftPin = {
        anchorKey: this.leftReading.anchor.key,
        lineFrac: this.leftReading.anchorFrac,
      }
    }
  }

  private readRightSide(): void {
    this.rightReading = readRight(
      this.metrics.rightBlocks,
      this.host.getScroll('right'),
      this.host.viewport('right').height,
      this.metrics.rightContentEnd,
    )
    if (this.rightReading) {
      this.rightPin = {
        anchorKey: this.rightReading.block.id,
        lineFrac: this.rightReading.blockFrac,
      }
    }
  }

  /** 引导方 -> 另一栏。 */
  private follow(source: Side): void {
    if (source === 'left') {
      const top = this.rightTargetForLeft()
      if (top !== undefined) {
        this.write('right', top)
        this.readRightSide()
      }
    } else {
      const top = this.leftTargetForRight()
      if (top !== undefined) {
        this.write('left', top)
        this.readLeftSide()
      }
    }
  }

  /**
   * 左栏读到哪一段 -> 右栏落点。
   * - 无图区间：落到对应小节卡片顶部。
   * - 图版短于视口：始终停在图版顶部（读数落点稳定，不来回抖）。
   * - 图版高于视口（展开图注、长图）：按这段正文的阅读进度在图版内平移，
   *   图与文字高度差很大时也能找到落点。
   */
  private rightTargetForLeft(): number | undefined {
    const reading = this.leftReading
    if (!reading) return undefined
    const block = this.blockById(reading.blockId)
    if (!block) return undefined
    const vh = this.host.viewport('right').height
    if (block.kind === 'stretch') {
      const idx = Math.max(0, block.sectionIds.indexOf(reading.sectionId ?? ''))
      const card = block.cards[Math.min(idx, block.cards.length - 1)]
      if (card) return scrollTopForTop(card.top, vh, this.metrics.rightMaxScroll)
      return scrollTopForTop(block.top, vh, this.metrics.rightMaxScroll)
    }

    const top = scrollTopForTop(block.top, vh, this.metrics.rightMaxScroll)
    const travel = block.top + block.height - vh - (block.top - readingOffset(vh))
    if (travel <= 24) return top

    // 图版高于视口：只在“当前这一簇引用”的范围内折算进度，
    // 共享图版的其他引用簇不参与，避免读到第 1 章却把图翻到中段。
    const clusters = this.leftClustersFor(block)
    const cluster = clusters.find((c) => c.anchors.some((a) => a.key === reading.anchor.key))
    if (!cluster) return top
    // 这一簇在本节内的正文跨度：从本节第一个提图段落，到本节最后一个提图段落
    // 结束（含段间距），使“读完这一节”≈“看完这张图”。
    const sectionAnchors = this.metrics.leftAnchors.filter(
      (a) => a.sectionId === cluster.sectionId && a.kind === 'paragraph',
    )
    const runStart = sectionAnchors[0]?.top ?? cluster.anchors[0].top
    const last = sectionAnchors[sectionAnchors.length - 1] ?? cluster.anchors[cluster.anchors.length - 1]
    const after = this.metrics.leftAnchors.find((a) => a.top > last.top)
    const runEnd = Math.max(
      last.top + Math.max(last.height, 24),
      after ? after.top : this.metrics.leftContentEnd,
    )
    const line = this.host.getScroll('left') + readingOffset(this.host.viewport('left').height)
    const frac = clamp((line - runStart) / Math.max(1, runEnd - runStart), 0, 1)
    return clamp(top + frac * travel, 0, Math.max(0, this.metrics.rightMaxScroll))
  }

  /**
   * 右栏读到哪块 -> 左栏落点。
   * 共享图版有多个引用簇，先选离当前阅读处最近的一簇（当前小节优先），
   * 再按图版内进度在这一簇的段落里推进；图文高度差很大时也能连续对应。
   */
  private leftTargetForRight(): number | undefined {
    const reading = this.rightReading
    if (!reading) return undefined
    const block = reading.block
    const vh = this.host.viewport('left').height

    if (block.kind === 'stretch') {
      const sectionId = reading.cardSectionId ?? block.sectionIds[0]
      const anchors = this.leftAnchorsForSection(sectionId)
      if (anchors.length === 0) return undefined
      const card = block.cards.find((c) => c.sectionId === sectionId)
      const cardFrac = card ? clamp((reading.line - card.top) / Math.max(1, card.height), 0, 1) : 0
      const idx = Math.min(anchors.length - 1, Math.floor(cardFrac * anchors.length))
      return scrollTopForTop(anchors[idx].top, vh, this.metrics.leftMaxScroll)
    }

    const clusters = this.leftClustersFor(block)
    if (clusters.length === 0) return undefined

    const vhRight = this.host.viewport('right').height
    const travel = block.top + block.height - vhRight - (block.top - readingOffset(vhRight))
    if (travel > 24 && clusters.length > 1) {
      // 高图版：以“所有引用簇覆盖的整段正文”为公共进度尺，
      // 把右栏块内进度反推成某一簇的某一处，滚动右栏即可依次读完各节的引用。
      const spans = this.clusterSpans(clusters)
      const p = clamp(reading.blockFrac, 0, 1)
      for (const span of spans) {
        if (p >= span.from && p <= span.to) {
          const local = span.to > span.from ? clamp((p - span.from) / (span.to - span.from), 0, 1) : 0.5
          const idx = Math.min(span.anchors.length - 1, Math.floor(local * span.anchors.length))
          return scrollTopForTop(span.anchors[idx].top, vh, this.metrics.leftMaxScroll)
        }
      }
    }

    // 短图版：优先当前小节内的引用，避免右栏路过时把左栏推走
    const currentSection = this.leftReading?.sectionId
    let chosen = clusters[0]
    const same = clusters.find((c) => c.sectionId === currentSection)
    if (same) {
      chosen = same
    } else {
      const line = readingLine(this.host.getScroll('left'), vh)
      let best = Number.POSITIVE_INFINITY
      for (const cluster of clusters) {
        const d = Math.abs(cluster.anchors[0].top - line)
        if (d < best) {
          best = d
          chosen = cluster
        }
      }
    }
    const frac = clamp(reading.blockFrac, 0, 1)
    const idx = Math.min(chosen.anchors.length - 1, Math.floor(frac * chosen.anchors.length))
    return scrollTopForTop(chosen.anchors[idx].top, vh, this.metrics.leftMaxScroll)
  }

  /** 每个引用簇覆盖的正文跨度，折算成 0..1 的公共进度。 */
  private clusterSpans(
    clusters: Array<{ sectionId: string; anchors: AnchorRect[] }>,
  ): Array<{ from: number; to: number; anchors: AnchorRect[] }> {
    const sectionRange = (sectionId: string) => {
      const anchors = this.metrics.leftAnchors.filter(
        (a) => a.sectionId === sectionId && a.kind === 'paragraph',
      )
      const first = anchors[0] ?? clusters.find((c) => c.sectionId === sectionId)?.anchors[0]
      const last = anchors[anchors.length - 1]
      const after = last ? this.metrics.leftAnchors.find((a) => a.top > last.top) : undefined
      return {
        anchors,
        start: first?.top ?? 0,
        end: last ? Math.max(last.top + Math.max(last.height, 24), after ? after.top : this.metrics.leftContentEnd) : 0,
      }
    }
    const ranges = clusters.map((c) => sectionRange(c.sectionId))
    const gStart = Math.min(...ranges.map((r) => r.start))
    const gEnd = Math.max(...ranges.map((r) => r.end), gStart + 1)
    const total = gEnd - gStart
    return clusters.map((cluster, i) => ({
      from: (ranges[i].start - gStart) / total,
      to: (ranges[i].end - gStart) / total,
      anchors: ranges[i].anchors.length > 0 ? ranges[i].anchors : cluster.anchors,
    }))
  }

  private leftAnchorsForSection(sectionId: string): AnchorRect[] {
    return this.metrics.leftAnchors.filter(
      (a) => a.sectionId === sectionId && a.kind === 'paragraph',
    )
  }

  /** 同一图版在左栏中的所有引用簇（按小节切分，保持视觉顺序）。 */
  private leftClustersFor(block: BlockRect): Array<{ sectionId: string; anchors: AnchorRect[] }> {
    const anchors = this.metrics.leftAnchors.filter((a) => a.blockId === block.id)
    const clusters: Array<{ sectionId: string; anchors: AnchorRect[] }> = []
    for (const anchor of anchors) {
      const sectionId = anchor.sectionId ?? ''
      const last = clusters[clusters.length - 1]
      if (last && last.sectionId === sectionId) last.anchors.push(anchor)
      else clusters.push({ sectionId, anchors: [anchor] })
    }
    return clusters
  }

  private blockById(id: string): BlockRect | undefined {
    return this.metrics.rightBlocks.find((b) => b.id === id)
  }

  // ---- 联动开关 -----------------------------------------------------------

  toggleLink(): void {
    this.linkEnabled = !this.linkEnabled
    if (this.linkEnabled) {
      this.activeSource = this.lastManual ?? this.activeSource
      this.readSides()
      this.follow(this.activeSource)
      this.readSides()
    }
    this.emitState()
  }

  // ---- 图注 ---------------------------------------------------------------

  toggleExpanded(figureId: string): void {
    if (this.expanded.has(figureId)) this.expanded.delete(figureId)
    else this.expanded.add(figureId)
    // 用户此刻在右栏操作，随后的窗口缩放以右栏阅读位置为准
    this.lastManual = 'right'
    if (this.linkEnabled) this.activeSource = 'right'
    this.emitState()
    this.host.afterRender(() => this.layoutChanged('expanded'))
  }

  isExpanded(figureId: string): boolean {
    return this.expanded.has(figureId)
  }

  // ---- 跳转与回退 ---------------------------------------------------------

  /** 跨章节引用、目录、图版跳转的统一切口。 */
  jump(target: { kind: 'section' | 'paragraph' | 'plate'; id: string }): void {
    const before = this.snapshot()
    if (target.kind === 'plate') {
      const block = this.blockById(`plate:${target.id}`)
      if (!block) return
      this.history.push(before)
      this.trimHistory()
      const clusters = this.leftClustersFor(block)
      const vhLeft = this.host.viewport('left').height
      if (clusters.length > 0) {
        // 目标图靠近当前阅读处的引用，避免跳远
        const line = readingLine(this.host.getScroll('left'), vhLeft)
        let chosen = clusters[0].anchors[0]
        let best = Number.POSITIVE_INFINITY
        for (const cluster of clusters) {
          const d = Math.abs(cluster.anchors[0].top - line)
          if (d < best) {
            best = d
            chosen = cluster.anchors[0]
          }
        }
        this.write('left', scrollTopForTop(chosen.top, vhLeft, this.metrics.leftMaxScroll))
        this.activeSource = 'left'
      } else {
        this.activeSource = 'right'
      }
      this.write('right', scrollTopForTop(block.top, this.host.viewport('right').height, this.metrics.rightMaxScroll))
      this.readSides()
      this.emitState()
      return
    }

    const leftKey = target.kind === 'section' ? `sec:${target.id}` : `p:${target.id}`
    const anchor = this.metrics.leftAnchors.find((a) => a.key === leftKey)
    if (!anchor) return
    const blockId = blockForLeftKey(this.index, leftKey)
    const block = blockId ? this.blockById(blockId) : undefined
    if (!block) return
    // 小节标题可能因折叠/展开落在段落之前；统一用该节第一条可见段落作为落点
    const landing = this.landingAnchor(anchor)
    if (!landing) return
    this.history.push(before)
    this.trimHistory()
    const vhLeft = this.host.viewport('left').height
    const vhRight = this.host.viewport('right').height
    this.write('left', scrollTopForTop(landing.top, vhLeft, this.metrics.leftMaxScroll))
    this.activeSource = 'left'
    if (block.kind === 'stretch') {
      const sectionId = anchor.sectionId ?? landing.sectionId ?? block.sectionIds[0]
      const idx = Math.max(0, block.sectionIds.indexOf(sectionId))
      const card = block.cards[Math.min(idx, block.cards.length - 1)]
      this.write(
        'right',
        card
          ? scrollTopForTop(card.top, vhRight, this.metrics.rightMaxScroll)
          : scrollTopForTop(block.top, vhRight, this.metrics.rightMaxScroll),
      )
    } else {
      this.write('right', scrollTopForTop(block.top, vhRight, this.metrics.rightMaxScroll))
    }
    this.readSides()
    this.emitState()
  }

  /** 小节锚点 -> 该节第一条段落锚点；段落锚点原样返回。 */
  private landingAnchor(anchor: AnchorRect): AnchorRect | undefined {
    if (anchor.kind !== 'section' || !anchor.sectionId) return anchor
    return (
      this.metrics.leftAnchors.find(
        (a) => a.sectionId === anchor.sectionId && a.kind === 'paragraph',
      ) ?? anchor
    )
  }

  /** 从右栏“另见”回到左栏某小节，并在左栏内滚到该节。 */
  jumpToSection(sectionId: string): void {
    this.jump({ kind: 'section', id: sectionId })
  }

  private trimHistory(): void {
    while (this.history.length > 40) this.history.shift()
  }

  canGoBack(): boolean {
    return this.history.length > 0
  }

  goBack(): boolean {
    const snapshot = this.history.pop()
    if (!snapshot) return false
    this.linkEnabled = snapshot.linkEnabled
    this.activeSource = snapshot.activeSource ?? 'left'
    this.expanded = new Set(snapshot.expanded)
    // 先把“要恢复的位置”设为当前读数，避免 afterRender 之间的
    // 内容重排触发被动 scroll 后，用错误读数覆盖快照。
    this.pendingRestore = snapshot
    this.emitState()
    this.host.afterRender(() => {
      this.refresh()
      this.restoreSnapshotPosition(snapshot)
      this.readSides()
      this.emitState()
      // 布局重排的 scroll 事件可能晚一两帧才到；稳定后再解除冻结。
      this.host.later(() => {
        this.pendingRestore = null
        this.readSides()
        this.emitState()
      }, 380)
    })
    return true
  }

  private restoreSnapshotPosition(snapshot: NavSnapshot): void {
    const leftAnchor = this.metrics.leftAnchors.find((a) => a.key === snapshot.left.anchorKey)
    if (leftAnchor) {
      this.write('left', this.scrollForSidePin('left', leftAnchor, snapshot.left.lineFrac))
    }
    const rightBlock = this.metrics.rightBlocks.find((b) => b.id === snapshot.right.anchorKey)
    if (rightBlock) {
      this.write('right', this.scrollForSidePin('right', rightBlock, snapshot.right.lineFrac))
    }
    this.leftPin = snapshot.left
    this.rightPin = snapshot.right
  }

  private snapshot(): NavSnapshot {
    // 先按当前滚动位置重读一遍，保证快照采集的是“此刻”的阅读点，
    // 而不是上一轮联动写入时的读数。
    this.readSides()
    const leftFrac = this.leftPin?.lineFrac ?? 0
    const rightFrac = this.rightPin?.lineFrac ?? 0
    return {
      left: { anchorKey: this.leftReading?.anchor.key ?? '', lineFrac: leftFrac },
      right: { anchorKey: this.rightReading?.block.id ?? '', lineFrac: rightFrac },
      leftKey: this.leftReading?.anchor.key ?? '',
      rightKey: this.rightReading?.block.id ?? '',
      label: this.leftReading ? snapshotLabel(this.index, this.leftReading.anchor.key, this.leftReading.sectionId) : '',
      linkEnabled: this.linkEnabled,
      activeSource: this.activeSource,
      expanded: [...this.expanded],
    }
  }

  backLabel(): string {
    const snapshot = this.history[this.history.length - 1]
    if (!snapshot) return ''
    if (snapshot.label) return snapshot.label
    const anchor = this.metrics.leftAnchors.find((a) => a.key === snapshot.left.anchorKey)
    return anchor ? anchorLabel(this.index, anchor.key) : '上一处'
  }

  // ---- UI -----------------------------------------------------------------

  emitState(): void {
    this.emit(this.uiState())
  }

  uiState(): UiState {
    const leftReading = this.leftReading
    const rightReading = this.rightReading
    const rightBlock = rightReading?.block
    const leftAnchor = leftReading?.anchor

    let leftSectionId = leftAnchor?.sectionId ?? ''
    if (!leftSectionId && leftAnchor?.kind === 'chapter') {
      leftSectionId = this.index.chapterById.get(leftAnchor.chapterId)?.sections[0]?.id ?? ''
    }

    const refs = rightBlock ? refsForBlock(this.index, rightBlock.id) : []
    let refOrdinal = leftReading
      ? refs.findIndex((a) => a.key === leftReading.anchor.key) + 1
      : 0
    if (refOrdinal === 0 && leftSectionId) {
      // 小节标题或该段不直接提图时，取本节第一个提图的段落
      refOrdinal =
        refs.findIndex((a) => a.sectionId === leftSectionId && a.kind === 'paragraph') + 1
    }
    const sectionRefs = leftSectionId
      ? refs.filter((a) => a.sectionId === leftSectionId && a.kind === 'paragraph')
      : []
    let refSectionOrdinal = leftReading
      ? sectionRefs.findIndex((a) => a.key === leftReading.anchor.key) + 1
      : 0
    if (refSectionOrdinal === 0) {
      // 小节标题/章标题不在引用段落里：取本节第一处引用作为“当前”
      refSectionOrdinal = sectionRefs.length > 0 ? 1 : 0
    }
    const refSectionCount = sectionRefs.length

    return {
      linkEnabled: this.linkEnabled,
      activeSource: this.linkEnabled ? this.activeSource : null,
      leftKey: leftReading?.anchor.key ?? '',
      rightKey: rightBlock?.id ?? '',
      leftSectionId,
      rightSectionId: rightReading?.cardSectionId ?? '',
      leftLabel: leftReading ? anchorLabel(this.index, leftReading.anchor.key) : '—',
      rightLabel: rightBlock ? blockLabel(this.index, rightBlock.id) : '—',
      rightKind: rightBlock?.kind ?? 'none',
      rightShared: !!rightBlock && rightBlock.kind === 'plate' && rightBlock.sectionIds.length > 1,
      rightRefCount: rightBlock && rightBlock.kind === 'plate' ? refs.length : 0,
      refOrdinal: Math.max(0, refOrdinal),
      refSectionOrdinal: Math.max(0, refSectionOrdinal),
      refSectionCount,
      canBack: this.history.length > 0,
      backLabel: this.backLabel(),
      expanded: [...this.expanded],
      historyDepth: this.history.length,
    }
  }

  /** 测试与调试用 */
  debugState() {
    return {
      leftReading: this.leftReading,
      rightReading: this.rightReading,
      metrics: this.metrics,
      activeSource: this.activeSource,
      linkEnabled: this.linkEnabled,
      historyDepth: this.history.length,
    }
  }
}


/** 快照标签：小节名优先，避免“第 N 段”在回退提示里显得啰嗦。 */
function snapshotLabel(index: FolioIndex, key: string, sectionId?: string): string {
  if (sectionId) {
    const section = index.sectionById.get(sectionId)
    if (section) return `§${section.number} ${section.title}`
  }
  return anchorLabel(index, key)
}
