import { onBeforeUnmount, onMounted, ref, type Ref } from 'vue'
import { evaluateAnchor, probeAt } from './stacking'
import type { CheckVerdict, LayerMeta, ProbeResult } from './types'

interface Options {
  stageRef: Ref<HTMLElement | null>
  metaOf: (id: string) => LayerMeta | undefined
  anchor?: string
  expectTopId?: string
}

/**
 * 舞台探测：
 * - 指针移动 → elementsFromPoint 实时命中
 * - 任意滚动（页面或容器，捕获阶段）→ 用最后一个指针点重算，保证滚动后对得上
 * - 样式变化后调用 refreshCheck() → 用锚点中心自动判定检查任务
 */
export function useStageProbe(opts: Options) {
  const hover = ref<ProbeResult | null>(null)
  const check = ref<CheckVerdict | null>(null)
  let lastPoint: { x: number; y: number } | null = null
  let raf = 0
  let scrollRaf = 0

  function computeHover(x: number, y: number) {
    const stage = opts.stageRef.value
    if (!stage) return
    hover.value = probeAt(stage, x, y, opts.metaOf)
  }

  function refreshCheck() {
    const stage = opts.stageRef.value
    if (!stage || !opts.anchor) {
      check.value = null
      return
    }
    check.value = evaluateAnchor(stage, opts.anchor, opts.metaOf, opts.expectTopId)
  }

  function scheduleHover() {
    if (raf) cancelAnimationFrame(raf)
    raf = requestAnimationFrame(() => {
      raf = 0
      if (lastPoint) computeHover(lastPoint.x, lastPoint.y)
    })
  }

  function onPointerMove(e: PointerEvent) {
    lastPoint = { x: e.clientX, y: e.clientY }
    scheduleHover()
  }

  function onPointerLeave() {
    lastPoint = null
    hover.value = null
  }

  function onScroll() {
    // 滚动后坐标全部失效，用最后悬停点重算
    if (scrollRaf) cancelAnimationFrame(scrollRaf)
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0
      if (lastPoint) computeHover(lastPoint.x, lastPoint.y)
      refreshCheck()
    })
  }

  function onResize() {
    if (lastPoint) scheduleHover()
    refreshCheck()
  }

  let stageEl: HTMLElement | null = null
  onMounted(() => {
    stageEl = opts.stageRef.value
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
    stageEl?.addEventListener('scroll', onScroll, true)
    // 等一帧让内联样式与布局落定
    requestAnimationFrame(() => refreshCheck())
    setTimeout(refreshCheck, 120)
  })

  onBeforeUnmount(() => {
    window.removeEventListener('scroll', onScroll, true)
    window.removeEventListener('resize', onResize)
    stageEl?.removeEventListener('scroll', onScroll, true)
    if (raf) cancelAnimationFrame(raf)
    if (scrollRaf) cancelAnimationFrame(scrollRaf)
  })

  return {
    hover,
    check,
    onPointerMove,
    onPointerLeave,
    refreshCheck,
  }
}
