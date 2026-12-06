<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'

const emit = defineEmits<{
  (e: 'scroll', payload: { scrollTop: number; userInitiated: boolean }): void
  (e: 'content-resize'): void
  (e: 'viewport', payload: { width: number; height: number }): void
}>()

const root = ref<HTMLElement | null>(null)
const inner = ref<HTMLElement | null>(null)
let observer: ResizeObserver | null = null
let manualUntil = 0
let pointerActive = false
let rafHandle = 0
let settleTimer = 0

function onScroll() {
  const el = root.value
  if (!el) return
  if (rafHandle) return
  rafHandle = requestAnimationFrame(() => {
    rafHandle = 0
    if (!root.value) return
    emit('scroll', {
      scrollTop: root.value.scrollTop,
      userInitiated: pointerActive || performance.now() < manualUntil,
    })
  })
}

/** 用户手势结束后（滚轮停下、滚动条松开）再补发一次，让上层做一次收尾对位。 */
function scheduleSettle() {
  if (rafHandle) {
    cancelAnimationFrame(rafHandle)
    rafHandle = 0
  }
  if (settleTimer) window.clearTimeout(settleTimer)
  settleTimer = window.setTimeout(() => {
    settleTimer = 0
    // 收尾事件只用于让上层补齐读数，不重新夺取引导权
    emit('scroll', { scrollTop: root.value?.scrollTop ?? 0, userInitiated: false })
  }, 260)
}

function markManual(ms: number) {
  manualUntil = Math.max(manualUntil, performance.now() + ms)
}

function onWheel() {
  markManual(140)
  scheduleSettle()
}
function onTouchStart() {
  markManual(320)
  scheduleSettle()
}
function onPointerDown() {
  // 拖动滚动条可能持续数秒：按下期间都算用户手势
  pointerActive = true
  markManual(420)
}
function onPointerUp() {
  pointerActive = false
  markManual(140)
  scheduleSettle()
}
function onKeydown(event: KeyboardEvent) {
  const keys = ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']
  if (keys.includes(event.key)) {
    markManual(140)
    scheduleSettle()
  }
}

onMounted(() => {
  const el = root.value
  if (!el) return
  el.addEventListener('scroll', onScroll, { passive: true })
  // 手势
  el.addEventListener('wheel', onWheel, { passive: true })
  el.addEventListener('touchstart', onTouchStart, { passive: true })
  el.addEventListener('pointerdown', onPointerDown)
  window.addEventListener('pointerup', onPointerUp)
  window.addEventListener('pointercancel', onPointerUp)
  el.addEventListener('keydown', onKeydown)
  observer = new ResizeObserver(() => {
    if (root.value) emit('content-resize')
    emitViewport()
  })
  if (inner.value) observer.observe(inner.value)
  if (root.value) observer.observe(root.value)
  emitViewport()
})

function emitViewport() {
  const el = root.value
  if (!el) return
  emit('viewport', { width: el.clientWidth, height: el.clientHeight })
}

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
  if (rafHandle) cancelAnimationFrame(rafHandle)
  if (settleTimer) window.clearTimeout(settleTimer)
  const el = root.value
  if (!el) return
  el.removeEventListener('scroll', onScroll)
  el.removeEventListener('wheel', onWheel)
  el.removeEventListener('touchstart', onTouchStart)
  el.removeEventListener('pointerdown', onPointerDown)
  window.removeEventListener('pointerup', onPointerUp)
  window.removeEventListener('pointercancel', onPointerUp)
  el.removeEventListener('keydown', onKeydown)
})

defineExpose({
  element: (): HTMLElement | null => root.value,
  innerElement: (): HTMLElement | null => inner.value,
  getScroll: (): number => root.value?.scrollTop ?? 0,
  setScroll: (top: number): void => {
    const el = root.value
    if (!el) return
    el.scrollTop = top
  },
  viewport: (): { width: number; height: number } => ({
    width: root.value?.clientWidth ?? 0,
    height: root.value?.clientHeight ?? 0,
  }),
  maxScroll: (): number => {
    const el = root.value
    if (!el) return 0
    return Math.max(0, el.scrollHeight - el.clientHeight)
  },
})
</script>

<template>
  <div class="pane-scroll" ref="root">
    <div class="pane-inner" ref="inner">
      <slot />
    </div>
  </div>
</template>
