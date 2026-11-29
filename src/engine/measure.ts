/**
 * 从真实 DOM 读取版位与折行。
 *
 * 预览窗口里的样式完全由 LayoutPlan 驱动, 所以 DOM 就是"规则排出来的结果";
 * 这里只负责把结果读回来, 供故障判定与核对单使用。
 * 读回的测量带签名, 签名不一致的测量不会被采用。
 */

import type {
  BlockMeasurement,
  LayoutPlan,
  WindowMeasurement,
} from './types'

function lineCountFromRange(element: Element): { lines: number; widestPx: number } {
  const node = element.firstChild
  if (!node || typeof document === 'undefined') return { lines: 0, widestPx: 0 }
  const range = document.createRange()
  range.selectNodeContents(element)
  const rects = Array.from(range.getClientRects()).filter(
    (rect) => rect.width > 0 || rect.height > 0,
  )
  range.detach?.()
  if (rects.length === 0) {
    if (node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim().length > 0) {
      return { lines: 1, widestPx: element.getBoundingClientRect().width }
    }
    return { lines: 0, widestPx: 0 }
  }
  // 同一行可能被拆成多个 rect (中英混排), 按 top 聚合成行。
  const tops: number[] = []
  let widest = 0
  for (const rect of rects) {
    if (!tops.some((top) => Math.abs(top - rect.top) < 3)) tops.push(rect.top)
  }
  for (const top of tops) {
    const rowRects = rects.filter((rect) => Math.abs(rect.top - top) < 3)
    const left = Math.min(...rowRects.map((r) => r.left))
    const right = Math.max(...rowRects.map((r) => r.right))
    widest = Math.max(widest, right - left)
  }
  return { lines: tops.length, widestPx: widest }
}

export function measureWindow(root: HTMLElement, plan: LayoutPlan): WindowMeasurement {
  const body = root.querySelector<HTMLElement>('[data-mail-body]')
  const blocks: Record<string, BlockMeasurement> = {}
  if (!body) {
    return { signature: plan.signature, source: 'dom', blocks, columnOverflowPx: 0 }
  }
  const bodyRect = body.getBoundingClientRect()

  for (const element of Array.from(body.querySelectorAll<HTMLElement>('[data-block-id]'))) {
    const blockId = element.dataset.blockId
    if (!blockId) continue
    const rect = element.getBoundingClientRect()
    const entry: BlockMeasurement = {
      blockId,
      yPx: Math.round(rect.top - bodyRect.top),
      heightPx: Math.round(rect.height),
    }
    const alt = element.querySelector<HTMLElement>('[data-measure="alt"]')
    if (alt) {
      const { lines, widestPx } = lineCountFromRange(alt)
      entry.altLines = lines
      const available = alt.clientWidth - horizontalPadding(alt)
      entry.altOverflowPx = Math.max(0, Math.round((widestPx - available) * 10) / 10)
    }
    const buttonLabel = element.querySelector<HTMLElement>('[data-measure="button-label"]')
    if (buttonLabel) {
      entry.buttonLabelLines = Math.max(1, lineCountFromRange(buttonLabel).lines)
    }
    blocks[blockId] = entry
  }

  // 横向溢出按"版块盒子"的右边缘相对正文内容区计算。
  // 不能用 body/row 的 scrollWidth: 它会把替代文案里不可断的长串也算进来,
  // 那属于 alt-overflow, 不能记到双栏头上。
  const bodyStyle = getComputedStyle(body)
  const contentRight =
    bodyRect.right - (Number.parseFloat(bodyStyle.paddingRight) || 0)
  let columnOverflowPx = 0
  for (const element of Array.from(body.querySelectorAll<HTMLElement>('[data-block-id]'))) {
    const rect = element.getBoundingClientRect()
    columnOverflowPx = Math.max(columnOverflowPx, rect.right - contentRight)
  }
  columnOverflowPx = Math.max(0, Math.round(columnOverflowPx * 10) / 10)

  return {
    signature: plan.signature,
    source: 'dom',
    blocks,
    columnOverflowPx,
    measuredAt: Date.now(),
  }
}

function horizontalPadding(element: Element): number {
  const style = getComputedStyle(element)
  const left = Number.parseFloat(style.paddingLeft) || 0
  const right = Number.parseFloat(style.paddingRight) || 0
  return left + right
}
