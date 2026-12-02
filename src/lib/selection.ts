import type { BlockSegment, SelectionAnchor } from '../types'

/**
 * 选区 <-> 块偏移锚点 的转换，以及工具条定位所需的几何计算。
 *
 * 关键设计：
 * - 锚点保存「块 id + 纯文本字符偏移」，不保存 DOM 节点引用；
 * - 块的纯文本模型来自 data/draft.ts，渲染高亮只是把同一字符串切成 span，
 *   因此重渲染 / 折叠展开 / 宽度变化后偏移依然有效。
 */

const BLOCK_SELECTOR = '[data-block-id]'

export interface BlockMeta {
  id: string
  el: HTMLElement
  foldId?: string
  loc: string
}

/** 块元素注册表：TextBlock 挂载时登记，卸载时移除 */
const blockRegistry = new Map<string, BlockMeta>()

export function registerBlock(meta: BlockMeta): void {
  blockRegistry.set(meta.id, meta)
}

export function unregisterBlock(id: string): void {
  blockRegistry.delete(id)
}

export function getBlockMeta(id: string): BlockMeta | undefined {
  return blockRegistry.get(id)
}

export function getBlockElement(id: string): HTMLElement | null {
  return blockRegistry.get(id)?.el ?? null
}

/** 所有已登记块（按 DOM 顺序） */
export function orderedBlockMetas(): BlockMeta[] {
  return Array.from(blockRegistry.values())
    .filter((m) => m.el.isConnected)
    .sort((a, b) => compareDocumentPositionSafe(a.el, b.el))
}

function compareDocumentPositionSafe(a: Node, b: Node): number {
  const pos = a.compareDocumentPosition(b)
  if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1
  if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1
  return 0
}

function closestBlock(node: Node | null): HTMLElement | null {
  if (!node) return null
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement
  return el?.closest<HTMLElement>(BLOCK_SELECTOR) ?? null
}

/** 计算某个 Range 边界点在 root 纯文本中的字符偏移（用子 Range 求 toString 长度，天然兼容元素边界） */
function boundaryOffset(root: HTMLElement, container: Node, offset: number): number {
  const probe = document.createRange()
  try {
    probe.setStart(root, 0)
    probe.setEnd(container, offset)
    return probe.toString().length
  } catch {
    return root.textContent?.length ?? 0
  }
}

function blockTextLength(el: HTMLElement): number {
  return el.textContent?.length ?? 0
}

/** 把当前 DOM Selection 的第一个 Range 转成可持久化的锚点；折叠选区返回 null */
export function anchorFromRange(range: Range): SelectionAnchor | null {
  if (range.collapsed) return null
  const startEl = closestBlock(range.startContainer)
  const endEl = closestBlock(range.endContainer)
  if (!startEl || !endEl) return null
  const startId = startEl.dataset.blockId as string
  const endId = endEl.dataset.blockId as string

  const ordered = orderedBlockMetas().map((m) => m.id)
  const si = ordered.indexOf(startId)
  const ei = ordered.indexOf(endId)
  if (si === -1 || ei === -1) return null

  const segments: BlockSegment[] = []

  if (si === ei) {
    const start = boundaryOffset(startEl, range.startContainer, range.startOffset)
    const end = boundaryOffset(endEl, range.endContainer, range.endOffset)
    if (end <= start) return null
    segments.push({ blockId: startId, start, end })
  } else {
    const [lo, hi] = si < ei ? [si, ei] : [ei, si]
    const firstEl = blockRegistry.get(ordered[lo])!.el
    const lastEl = blockRegistry.get(ordered[hi])!.el

    if (si < ei) {
      segments.push({
        blockId: startId,
        start: boundaryOffset(startEl, range.startContainer, range.startOffset),
        end: blockTextLength(startEl)
      })
      for (let i = lo + 1; i < hi; i++) {
        const id = ordered[i]
        segments.push({ blockId: id, start: 0, end: blockTextLength(blockRegistry.get(id)!.el) })
      }
      segments.push({
        blockId: endId,
        start: 0,
        end: boundaryOffset(endEl, range.endContainer, range.endOffset)
      })
    } else {
      // 反向选区（Range 端点理论上已规范化为文档顺序，这里仍做兜底）
      segments.push({
        blockId: endId,
        start: boundaryOffset(endEl, range.endContainer, range.endOffset),
        end: blockTextLength(endEl)
      })
      for (let i = hi + 1; i < lo; i++) {
        const id = ordered[i]
        segments.push({ blockId: id, start: 0, end: blockTextLength(blockRegistry.get(id)!.el) })
      }
      segments.push({
        blockId: startId,
        start: 0,
        end: boundaryOffset(startEl, range.startContainer, range.startOffset)
      })
    }
  }

  const text = range.toString()
  return { segments, text }
}

/** 在块元素内找到字符偏移对应的文本节点与节点内偏移 */
function pointAtOffset(el: HTMLElement, offset: number): { node: Text; offset: number } | null {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  let acc = 0
  let last: Text | null = null
  let node = walker.nextNode() as Text | null
  while (node) {
    const len = node.data.length
    last = node
    if (offset <= acc + len) {
      return { node, offset: Math.max(0, offset - acc) }
    }
    acc += len
    node = walker.nextNode() as Text | null
  }
  if (last) return { node: last, offset: last.data.length }
  return null
}

/** 由锚点片段重建一个 DOM Range（用于跳转高亮、恢复选区、取矩形） */
export function rangeFromAnchor(segments: BlockSegment[]): Range | null {
  const first = segments[0]
  const last = segments[segments.length - 1]
  if (!first || !last) return null
  const startEl = getBlockElement(first.blockId)
  const endEl = getBlockElement(last.blockId)
  if (!startEl || !endEl) return null
  const sp = pointAtOffset(startEl, first.start)
  const ep = pointAtOffset(endEl, last.end)
  if (!sp || !ep) return null
  const range = document.createRange()
  try {
    range.setStart(sp.node, sp.offset)
    range.setEnd(ep.node, ep.offset)
  } catch {
    return null
  }
  return range
}

/** 取选区所有行矩形的并集（跨行选区也能得到贴合的包围盒） */
export function unionRectOfRange(range: Range): DOMRect {
  const rects = Array.from(range.getClientRects()).filter(
    (r) => r.width > 0 && r.height > 0
  )
  if (rects.length === 0) {
    const r = range.getBoundingClientRect()
    return r
  }
  let left = Infinity
  let top = Infinity
  let right = -Infinity
  let bottom = -Infinity
  for (const r of rects) {
    left = Math.min(left, r.left)
    top = Math.min(top, r.top)
    right = Math.max(right, r.right)
    bottom = Math.max(bottom, r.bottom)
  }
  return new DOMRect(left, top, right - left, bottom - top)
}

/**
 * 计算选区“当前栏 / 裁剪链”的可见矩形：
 * 从锚点所在块向上收集——
 *  - 真正的滚动容器（overflow auto/scroll，框内滚动场景）；
 *  - 显式标记的当前栏 / 边界（[data-boundary]，如窄栏、样例框）；
 * 与视口逐次求交。页面整体滚动时结果≈视口；框内滚动时结果是内层框的可见区域。
 * 注意：折叠动画用的 overflow:hidden 包裹层不是滚动容器，且工具条 teleport 到
 * body 不受其裁剪，因此不计入边界，避免误判“空间挤光”。
 */
export function getBoundaryRect(anchorBlockEl: HTMLElement): DOMRect {
  const vw = window.innerWidth
  const vh = window.innerHeight
  let left = 0
  let top = 0
  let right = vw
  let bottom = vh

  let node: HTMLElement | null = anchorBlockEl
  while (node && node !== document.documentElement) {
    const style = getComputedStyle(node)
    const overflowX = style.overflowX
    const overflowY = style.overflowY
    const isScrollContainer = /(auto|scroll)/.test(overflowX) || /(auto|scroll)/.test(overflowY)
    const isMarkedBoundary = node.hasAttribute('data-boundary')
    if (isScrollContainer || isMarkedBoundary) {
      const r = node.getBoundingClientRect()
      if (r.width > 0 && r.height > 0) {
        left = Math.max(left, r.left)
        top = Math.max(top, r.top)
        right = Math.min(right, r.right)
        bottom = Math.min(bottom, r.bottom)
      }
    }
    node = node.parentElement
  }

  // 与视口求交（容器滚动到视口外时，真实可见区更小）
  left = Math.max(left, 0)
  top = Math.max(top, 0)
  right = Math.min(right, vw)
  bottom = Math.min(bottom, vh)

  return new DOMRect(left, top, Math.max(0, right - left), Math.max(0, bottom - top))
}

export type Placement = 'above' | 'below' | 'dock'

export interface PlacementInput {
  anchorRect: DOMRect
  toolbarWidth: number
  toolbarHeight: number
  boundary: DOMRect
  viewportWidth: number
  viewportHeight: number
  /** 顶部固定 / 吸顶 chrome（顶栏、控制条）实际占据的下沿，工具条不应侵入 */
  topInset?: number
}

export interface PlacementResult {
  x: number
  y: number
  placement: Placement
  /** 小箭头相对工具条左边缘的 x（已夹在安全范围） */
  arrowX: number
  /** 停靠说明条的 y（仅 dock） */
  dockNoteY: number | null
}

const EDGE_MARGIN = 8
/** 工具条与选区矩形之间的垂直空隙（含箭头占位） */
const V_GAP = 14
/** 箭头允许贴近工具条边缘的最小距离 */
const ARROW_INSET = 22

/**
 * 定位策略：
 * 1. 水平：以选区中心为目标，先夹进“当前栏”矩形；工具条比栏宽时退到视口；
 * 2. 垂直：默认在选区上方；上方放不下且下方放得下 -> 翻到下方；
 *    两边都放不下 -> dock 退路：贴当前边界底部停靠，并给出说明条；
 * 3. 箭头始终指向选区中心，并夹在工具条内部。
 */
export function computePlacement(input: PlacementInput): PlacementResult {
  const { anchorRect: a, toolbarWidth: tw, toolbarHeight: th, boundary: b } = input
  const vw = input.viewportWidth
  const vh = input.viewportHeight
  const cx = (a.left + a.right) / 2

  // ---- 水平 ----
  let x = cx - tw / 2
  const colMin = b.left + EDGE_MARGIN
  const colMax = b.right - EDGE_MARGIN - tw
  if (colMax >= colMin) {
    x = Math.min(Math.max(x, colMin), colMax)
  } else {
    // 工具条比当前栏还宽：退回视口边界
    const vpMin = EDGE_MARGIN
    const vpMax = vw - EDGE_MARGIN - tw
    x = vpMax >= vpMin ? Math.min(Math.max(x, vpMin), vpMax) : EDGE_MARGIN
  }
  x = Math.round(x)

  const arrowX = Math.round(
    Math.min(Math.max(cx - x, ARROW_INSET), tw - ARROW_INSET)
  )

  // ---- 垂直 ----
  // 当前栏边界与吸顶 chrome 取更靠下的上沿
  const clipTop = Math.max(b.top, input.topInset ?? 0)
  const spaceAbove = a.top - clipTop
  const spaceBelow = b.bottom - a.bottom
  const need = th + V_GAP + EDGE_MARGIN

  const aboveY = a.top - V_GAP - th
  const belowY = a.bottom + V_GAP

  let placement: Placement
  let y: number
  let dockNoteY: number | null = null

  const aboveFits = spaceAbove >= need && aboveY >= clipTop - 1
  const belowFits = spaceBelow >= need && belowY + th <= b.bottom + 1

  if (aboveFits) {
    placement = 'above'
    y = Math.round(aboveY)
  } else if (belowFits) {
    placement = 'below'
    y = Math.round(belowY)
  } else {
    placement = 'dock'
    // 优先贴当前栏（裁剪链交集）底部；栏太矮就贴视口底部
    let dockY = b.bottom - th - EDGE_MARGIN
    if (dockY < b.top + EDGE_MARGIN) {
      dockY = vh - th - EDGE_MARGIN
    }
    y = Math.round(Math.min(Math.max(dockY, EDGE_MARGIN), vh - th - EDGE_MARGIN))
    dockNoteY = Math.round(y - 26)
    if (dockNoteY < EDGE_MARGIN) dockNoteY = y + th + 8
  }

  return { x, y, placement, arrowX, dockNoteY }
}

/** 把元素滚动到可视区域（按最近滚动容器链处理，smooth 由调用方决定） */
export function scrollBlockIntoView(el: HTMLElement, behavior: ScrollBehavior = 'smooth'): void {
  el.scrollIntoView({ behavior, block: 'center', inline: 'nearest' })
}
