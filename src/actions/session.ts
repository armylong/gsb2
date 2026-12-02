import { nextTick } from 'vue'
import type { HighlightColor } from '../types'
import { addAnnotation, getAnnotation, removeAnnotation } from '../stores/annotations'
import { ui, showToast, ensureFoldOpen, flashAnnotation } from '../stores/ui'
import { toolbar, closeToolbar, openToolbar, bumpToolbarPosition } from '../stores/toolbar'
import {
  getBlockMeta,
  getBlockElement,
  rangeFromAnchor,
  scrollBlockIntoView
} from '../lib/selection'

const COLOR_LABEL: Record<HighlightColor, string> = {
  amber: '暖黄',
  green: '苔绿',
  blue: '晴蓝',
  pink: '胭粉'
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** 工具条里点“标注”/色板：把当前锚点落成标注，重渲染后恢复选区与焦点 */
export async function annotateActive(color: HighlightColor): Promise<void> {
  const anchor = toolbar.anchor
  if (!anchor) return
  const firstBlockId = anchor.segments[0].blockId
  const meta = getBlockMeta(firstBlockId)

  const ann = addAnnotation(anchor, color, meta?.loc ?? '练习稿', meta?.foldId)

  // 先关工具条（不做焦点归还，下面手动把焦点送回原文块）
  closeToolbar(false)
  flashAnnotation(ann.id, 1800)

  // 等 HighlightedText 把文本切成高亮 span，再用偏移锚点重建选区
  await nextTick()
  const range = rangeFromAnchor(ann.segments)
  const sel = window.getSelection()
  if (range && sel) {
    sel.removeAllRanges()
    sel.addRange(range)
  }
  getBlockElement(firstBlockId)?.focus({ preventScroll: true })

  const charCount = anchor.text.replace(/\s+/g, '').length
  showToast(`已用${COLOR_LABEL[color]}标注 ${charCount} 字，右侧列表可回到原文`)
}

/** 复制当前工具条锚点对应的原文 */
export async function copyActiveText(): Promise<void> {
  const text = toolbar.anchor?.text ?? ''
  if (!text) return
  let ok = false
  try {
    await navigator.clipboard.writeText(text)
    ok = true
  } catch {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.position = 'fixed'
    ta.style.top = '-9999px'
    document.body.appendChild(ta)
    ta.select()
    try {
      ok = document.execCommand('copy')
    } catch {
      ok = false
    }
    ta.remove()
  }
  showToast(ok ? '已复制选中的文字' : '复制失败，请手动选择复制')
}

/** annotation 模式下删除当前标注 */
export function removeCurrentAnnotation(): void {
  const id = toolbar.annId
  if (!id) {
    closeToolbar(true)
    return
  }
  removeAnnotation(id)
  closeToolbar(false)
  showToast('标注已删除')
}

/**
 * 从右侧列表跳回原文：
 * 1. 展开所属折叠（若关闭）并等折叠动画完成；
 * 2. 在正确的滚动容器链里把块滚到视口中部；
 * 3. 用偏移锚点重建 Range、高亮脉冲；
 * 4. 打开 annotation 模式工具条——定位组件会在展开后的版面与滚动过程中持续重算。
 */
export async function locateAnnotation(id: string): Promise<void> {
  const ann = getAnnotation(id)
  if (!ann) return

  // 窄屏下面板是覆盖式抽屉：跳转后收起，让原文与工具条可见（宽屏侧栏不受影响）
  if (typeof window !== 'undefined' && window.innerWidth <= 1080) {
    ui.panelOpen = false
  }

  flashAnnotation(id, 2200)

  const wasCollapsed = ensureFoldOpen(ann.foldId)
  await nextTick()
  if (wasCollapsed) {
    // 等待 CollapseNote 的 grid-rows 展开过渡（280ms），让版面先定下来
    await wait(300)
  }

  const firstBlockId = ann.segments[0].blockId
  const el = getBlockElement(firstBlockId)
  if (el) scrollBlockIntoView(el, 'smooth')

  const range = rangeFromAnchor(ann.segments)
  if (!range) {
    showToast('原文还在渲染，请稍后再点一次')
    return
  }

  const sel = window.getSelection()
  if (sel) {
    sel.removeAllRanges()
    sel.addRange(range)
  }

  openToolbar({
    anchor: { segments: ann.segments.map((s) => ({ ...s })), text: ann.text },
    range,
    mode: 'annotation',
    annId: ann.id
  })

  // smooth 滚动与可能的布局收尾期间，分几次触发重新定位
  bumpToolbarPosition()
  window.setTimeout(() => bumpToolbarPosition(), 350)
  window.setTimeout(() => bumpToolbarPosition(), 900)
}
