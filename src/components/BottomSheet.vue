<script setup lang="ts">
/**
 * BottomSheet —— 小屏表单底部弹层（可复用组件）
 *
 * 结构：Teleport 目标内 .sheet-layer（遮罩 + 面板），
 * 面板为 flex 列：header（标题/关闭）→ body（唯一滚动区，默认插槽）→ footer（操作区）→ layers（确认层等）。
 *
 * 键盘适配：
 *  - keyboardInset='auto'（默认）时读取 visualViewport，真机键盘弹起自动抬升面板；
 *  - 演示舞台显式传入模拟键盘高度（px），面板 bottom 与 max-height 跟随 CSS 变量 --kb-inset；
 *  - 焦点落入表单控件、键盘高度变化、body 尺寸变化、舞台尺寸变化时，
 *    都会把当前焦点行手工滚动到 body 可视区内。
 *
 * 焦点与层级：
 *  - 打开时记录触发元素，聚焦 initialFocus / [autofocus] / 第一个输入框；
 *  - Escape 经 overlayStack 全局栈派发，只关最上层；
 *  - 关闭时还原背景滚动位置与触发元素焦点，避免焦点留在不可见内容里。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { pushEscapeLayer } from '../composables/overlayStack'
import { findFocusable, revealElementWithin } from '../utils/reveal'

const props = withDefaults(
  defineProps<{
    open: boolean
    title: string
    subtitle?: string
    /** 面板最大宽度（px），桌面端居中收窄。 */
    maxWidth?: number
    /** Teleport 目标：元素 / 选择器；默认 document.body。 */
    teleportTo?: HTMLElement | string | null
    /** 键盘占位高度（px）；'auto' 表示用 visualViewport 自动测量。 */
    keyboardInset?: number | 'auto'
    /** 打开后优先聚焦的元素：CSS 选择器或元素。 */
    initialFocus?: string | HTMLElement | null
    closeOnOverlay?: boolean
    closeOnEscape?: boolean
    showClose?: boolean
    /** 需要锁定滚动的背景滚动容器；不传则锁定 body（fixed 技术并还原 scrollY）。 */
    lockTarget?: HTMLElement | string | null
    /** 额外的 aria-label，默认用 title。 */
    ariaLabel?: string
  }>(),
  {
    subtitle: '',
    maxWidth: 560,
    teleportTo: null,
    keyboardInset: 'auto',
    initialFocus: null,
    closeOnOverlay: true,
    closeOnEscape: true,
    showClose: true,
    lockTarget: null,
    ariaLabel: undefined,
  },
)

const emit = defineEmits<{
  'update:open': [value: boolean]
  close: []
  opened: []
  closed: []
}>()

const layerRef = ref<HTMLElement | null>(null)
const panelRef = ref<HTMLElement | null>(null)
const bodyRef = ref<HTMLElement | null>(null)

const titleId = `sheet-title-${Math.random().toString(36).slice(2, 8)}`
const descriptionId = computed(() => (props.subtitle ? `${titleId}-desc` : undefined))

/* ---------------- 键盘 inset ---------------- */

const viewportInset = ref(0)

function measureVisualViewport(): void {
  const vv = window.visualViewport
  if (!vv) {
    viewportInset.value = 0
    return
  }
  // 视觉视口底边在布局视口中的位置 = offsetTop + height；
  // 其下方被软键盘等占用的高度即为 inset。
  const inset = Math.max(0, window.innerHeight - vv.offsetTop - vv.height)
  viewportInset.value = Math.round(inset)
}

const inset = computed(() =>
  props.keyboardInset === 'auto' ? viewportInset.value : Math.max(0, props.keyboardInset),
)

/** 面板可用最大高度（px），实测自图层高度，供 footer 错误摘要做确定性的高度约束。 */
const availHeight = ref(640)

function updateAvailHeight(): void {
  const layer = layerRef.value
  if (!layer) return
  availHeight.value = Math.max(180, Math.round(layer.clientHeight - inset.value - 12))
}

const panelStyle = computed<Record<string, string>>(() => ({
  '--kb-inset': `${inset.value}px`,
  '--sheet-max-width': `${props.maxWidth}px`,
  '--sheet-avail': `${availHeight.value}px`,
}))

const isBodyTarget = computed(() => props.teleportTo === null || props.teleportTo === 'body')

function resolveTeleportTarget(): HTMLElement | string {
  if (props.teleportTo === null || props.teleportTo === undefined) return document.body
  return props.teleportTo
}

/* ---------------- 滚动锁定与位置还原 ---------------- */

let unlockScroll: (() => void) | null = null

function resolveElement(target: HTMLElement | string | null): HTMLElement | null {
  if (!target) return null
  if (typeof target === 'string') return document.querySelector<HTMLElement>(target)
  return target
}

function lockBackgroundScroll(): void {
  const el = resolveElement(props.lockTarget)
  if (el) {
    const previousOverflow = el.style.overflow
    const previousScrollTop = el.scrollTop
    el.style.overflow = 'hidden'
    unlockScroll = () => {
      el.style.overflow = previousOverflow
      // 某些浏览器在 overflow 切换后会保留位置，这里显式还原兜底
      if (el.scrollTop !== previousScrollTop) el.scrollTop = previousScrollTop
    }
    return
  }
  // 兜底：锁定 window/body 滚动并保存位置
  const y = window.scrollY
  const body = document.body
  const previous = {
    position: body.style.position,
    top: body.style.top,
    left: body.style.left,
    right: body.style.right,
    width: body.style.width,
  }
  body.style.position = 'fixed'
  body.style.top = `-${y}px`
  body.style.left = '0'
  body.style.right = '0'
  body.style.width = '100%'
  unlockScroll = () => {
    body.style.position = previous.position
    body.style.top = previous.top
    body.style.left = previous.left
    body.style.right = previous.right
    body.style.width = previous.width
    window.scrollTo(0, y)
  }
}

/* ---------------- 焦点与露出 ---------------- */

let lastFocused: HTMLElement | null = null
let lastFieldEl: HTMLElement | null = null
let removeEscapeLayer: (() => void) | null = null
let revealRaf = 0
let revealTimers: Array<ReturnType<typeof setTimeout>> = []
let bodyResizeObserver: ResizeObserver | null = null

function resolveInitialFocus(): HTMLElement | null {
  const panel = panelRef.value
  if (!panel) return null
  const focus = props.initialFocus
  if (focus) {
    if (typeof focus === 'string') return panel.querySelector<HTMLElement>(focus)
    return focus
  }
  return (
    panel.querySelector<HTMLElement>('[autofocus]') ??
    panel.querySelector<HTMLElement>('input, textarea, select') ??
    panel.querySelector<HTMLElement>('button') ??
    panel
  )
}

function focusInitial(): void {
  const target = resolveInitialFocus()
  if (target) {
    // preventScroll：先自己算露出，避免浏览器把整个页面/舞台带着滚
    target.focus({ preventScroll: true })
    scheduleReveal()
  }
}

/** 把当前焦点所在行（或弹层内最近聚焦的字段）滚进 body 可视区。 */
function revealActive(): void {
  const scroller = bodyRef.value
  if (!scroller) return
  const active = document.activeElement
  let target: HTMLElement | null = null
  if (active instanceof HTMLElement && scroller.contains(active) && active !== scroller) {
    target = active
  } else if (lastFieldEl && lastFieldEl.isConnected && scroller.contains(lastFieldEl)) {
    // 模拟实验台的键盘/转屏按钮在舞台外，点击它们会把焦点带走；
    // 布局变化时仍把弹层里最后编辑的字段露出来（真机上焦点不会离开输入框）。
    target = lastFieldEl
  }
  if (target) revealElementWithin(scroller, target, 18)
}

function scheduleReveal(): void {
  if (revealRaf) cancelAnimationFrame(revealRaf)
  revealRaf = requestAnimationFrame(() => {
    revealRaf = 0
    revealActive()
  })
  // 键盘高度 / 面板过渡约 200~260ms，结束后再补一次
  for (const timer of revealTimers) clearTimeout(timer)
  revealTimers = [
    setTimeout(revealActive, 120),
    setTimeout(revealActive, 280),
    setTimeout(revealActive, 420),
  ]
}

function onFocusIn(event: FocusEvent): void {
  const target = event.target
  if (target instanceof HTMLElement && target.matches('input, textarea, select, [contenteditable="true"]')) {
    lastFieldEl = target
    scheduleReveal()
  }
}

/** 供父组件在“跳到第一处错误”后调用：聚焦并露出指定字段。 */
function revealTarget(target: string | HTMLElement): void {
  const panel = panelRef.value
  if (!panel) return
  const el = typeof target === 'string' ? panel.querySelector<HTMLElement>(target) : target
  if (!el) return
  const focusable = findFocusable(el) ?? el
  focusable.focus({ preventScroll: true })
  void nextTick(() => {
    if (bodyRef.value) revealElementWithin(bodyRef.value, focusable, 20)
  })
  scheduleReveal()
}

defineExpose({ revealTarget })

/* ---------------- 开关生命周期 ---------------- */

function requestClose(): void {
  emit('update:open', false)
  emit('close')
}

function onOverlayClick(event: MouseEvent): void {
  if (props.closeOnOverlay && event.target === event.currentTarget) requestClose()
}

function cleanupOpenState(): void {
  removeEscapeLayer?.()
  removeEscapeLayer = null
  unlockScroll?.()
  unlockScroll = null
  bodyResizeObserver?.disconnect()
  bodyResizeObserver = null
  for (const timer of revealTimers) clearTimeout(timer)
  revealTimers = []
  if (revealRaf) {
    cancelAnimationFrame(revealRaf)
    revealRaf = 0
  }
}

watch(
  () => props.open,
  async (open) => {
    if (open) {
      lastFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null
      lockBackgroundScroll()
      if (props.closeOnEscape) {
        removeEscapeLayer = pushEscapeLayer(() => requestClose())
      }
      await nextTick()
      updateAvailHeight()
      focusInitial()
      if (bodyRef.value && typeof ResizeObserver !== 'undefined') {
        bodyResizeObserver = new ResizeObserver(() => {
          updateAvailHeight()
          if (bodyRef.value?.contains(document.activeElement)) revealActive()
        })
        bodyResizeObserver.observe(bodyRef.value)
        if (layerRef.value) bodyResizeObserver.observe(layerRef.value)
      }
      emit('opened')
    } else {
      cleanupOpenState()
      // 把焦点还给打开弹层的控件（若它仍在文档中）
      await nextTick()
      const returnTarget = lastFocused
      if (returnTarget && returnTarget.isConnected) {
        returnTarget.focus({ preventScroll: true })
      }
      lastFocused = null
    }
  },
)

watch(inset, () => {
  if (props.open) {
    updateAvailHeight()
    scheduleReveal()
  }
})

onMounted(() => {
  window.visualViewport?.addEventListener('resize', measureVisualViewport)
  window.visualViewport?.addEventListener('scroll', measureVisualViewport)
  window.addEventListener('resize', handleWindowResize)
  measureVisualViewport()
  updateAvailHeight()
  // 若组件挂载时 open 已是 true（例如路由内直接打开），补齐初始化
  if (props.open) {
    void nextTick(() => focusInitial())
  }
})

function handleWindowResize(): void {
  updateAvailHeight()
  scheduleReveal()
}

onBeforeUnmount(() => {
  cleanupOpenState()
  window.visualViewport?.removeEventListener('resize', measureVisualViewport)
  window.visualViewport?.removeEventListener('scroll', measureVisualViewport)
  window.removeEventListener('resize', handleWindowResize)
})
</script>

<template>
  <Teleport :to="resolveTeleportTarget()">
    <Transition name="sheet-pop" @after-leave="emit('closed')">
      <div
        v-if="open"
        ref="layerRef"
        class="sheet-layer"
        :class="{ 'sheet-layer--body-target': isBodyTarget }"
        :style="panelStyle"
      >
        <div class="sheet-overlay" @click="onOverlayClick" />
        <section
          ref="panelRef"
          class="sheet-panel"
          :class="{ 'sheet-panel--compact': availHeight < 300 }"
          role="dialog"
          aria-modal="true"
          :aria-label="ariaLabel ?? title"
          :aria-labelledby="ariaLabel ? undefined : titleId"
          :aria-describedby="descriptionId"
          tabindex="-1"
        >
          <div class="sheet-grabber" aria-hidden="true"><span /></div>
          <header class="sheet-header">
            <div class="sheet-titles">
              <h2 :id="titleId" class="sheet-title">{{ title }}</h2>
              <p v-if="subtitle" :id="descriptionId" class="sheet-subtitle">{{ subtitle }}</p>
            </div>
            <button
              v-if="showClose"
              type="button"
              class="sheet-close"
              data-sheet-close
              aria-label="关闭底部弹层（等同按退出键）"
              @click="requestClose"
            >
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                <path
                  d="M6 6l12 12M18 6L6 18"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2.2"
                  stroke-linecap="round"
                />
              </svg>
            </button>
          </header>

          <div ref="bodyRef" class="sheet-body" @focusin="onFocusIn">
            <slot />
          </div>

          <footer v-if="$slots.footer" class="sheet-footer">
            <slot name="footer" />
          </footer>

          <div v-if="$slots.layers" class="sheet-layers">
            <slot name="layers" />
          </div>
        </section>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.sheet-layer {
  position: absolute;
  inset: 0;
  z-index: 40;
}

.sheet-layer--body-target {
  position: fixed;
}

.sheet-overlay {
  position: absolute;
  inset: 0;
  background: rgba(16, 24, 40, 0.48);
  backdrop-filter: blur(1.5px);
  -webkit-backdrop-filter: blur(1.5px);
}

.sheet-panel {
  position: absolute;
  left: 0;
  right: 0;
  bottom: var(--kb-inset, 0px);
  margin-inline: auto;
  width: 100%;
  max-width: var(--sheet-max-width, 560px);
  max-height: var(--sheet-avail, calc(100% - var(--kb-inset, 0px) - 10px));
  display: flex;
  flex-direction: column;
  background: #ffffff;
  border-radius: 22px 22px 0 0;
  box-shadow:
    0 -14px 44px rgba(16, 24, 40, 0.22),
    0 10px 28px rgba(16, 24, 40, 0.14);
  overflow: hidden;
  outline: none;
  transition:
    bottom 0.22s cubic-bezier(0.22, 0.61, 0.36, 1),
    max-height 0.22s cubic-bezier(0.22, 0.61, 0.36, 1);
}

.sheet-grabber {
  flex: none;
  display: flex;
  justify-content: center;
  padding: 8px 0 2px;
}

.sheet-grabber span {
  width: 40px;
  height: 4px;
  border-radius: 999px;
  background: #d7dbe3;
}

.sheet-header {
  flex: none;
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 6px 20px 12px;
}

.sheet-titles {
  min-width: 0;
  flex: 1;
}

.sheet-title {
  margin: 0;
  font-size: 17px;
  line-height: 1.35;
  font-weight: 700;
  color: #101828;
  letter-spacing: 0.01em;
}

.sheet-subtitle {
  margin: 3px 0 0;
  font-size: 12.5px;
  line-height: 1.55;
  color: #667085;
}

.sheet-close {
  flex: none;
  width: 36px;
  height: 36px;
  border: none;
  border-radius: 999px;
  background: #f2f4f7;
  color: #475467;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background 0.15s ease, transform 0.15s ease;
}

.sheet-close:hover {
  background: #e4e7ec;
  color: #101828;
}

.sheet-close:active {
  transform: scale(0.94);
}

.sheet-close:focus-visible {
  outline: 3px solid rgba(37, 99, 235, 0.35);
  outline-offset: 2px;
}

.sheet-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
  padding: 2px 20px 20px;
  scrollbar-width: thin;
  scrollbar-color: #d0d5dd transparent;
}

.sheet-body::-webkit-scrollbar {
  width: 6px;
}

.sheet-body::-webkit-scrollbar-thumb {
  background: #d0d5dd;
  border-radius: 999px;
}

.sheet-footer {
  flex: none;
  border-top: 1px solid #eaecf0;
  background: rgba(255, 255, 255, 0.98);
  padding: 12px 20px calc(14px + env(safe-area-inset-bottom, 0px));
  max-height: min(540px, calc(var(--sheet-avail, 640px) * 0.66));
  overflow: hidden;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.sheet-layers {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.sheet-layers > * {
  pointer-events: auto;
}

/* 进出场：遮罩淡入 + 面板上滑 */
.sheet-pop-enter-active .sheet-overlay,
.sheet-pop-leave-active .sheet-overlay {
  transition: opacity 0.24s ease;
}

.sheet-pop-enter-from .sheet-overlay,
.sheet-pop-leave-to .sheet-overlay {
  opacity: 0;
}

.sheet-pop-enter-active .sheet-panel,
.sheet-pop-leave-active .sheet-panel {
  transition:
    transform 0.3s cubic-bezier(0.32, 0.72, 0, 1),
    bottom 0.22s cubic-bezier(0.22, 0.61, 0.36, 1),
    max-height 0.22s cubic-bezier(0.22, 0.61, 0.36, 1);
}

.sheet-pop-enter-from .sheet-panel,
.sheet-pop-leave-to .sheet-panel {
  transform: translateY(102%);
}

@media (prefers-reduced-motion: reduce) {
  .sheet-panel,
  .sheet-pop-enter-active .sheet-panel,
  .sheet-pop-leave-active .sheet-panel,
  .sheet-overlay,
  .sheet-pop-enter-active .sheet-overlay,
  .sheet-pop-leave-active .sheet-overlay {
    transition-duration: 0.01ms !important;
  }
}

/* 矮舞台 / 横屏 + 键盘：压缩非内容区，把空间让给焦点行与操作按钮 */
.sheet-panel--compact .sheet-grabber {
  display: none;
}

.sheet-panel--compact .sheet-header {
  padding: 6px 16px 8px;
  gap: 10px;
}

.sheet-panel--compact .sheet-title {
  font-size: 16px;
}

.sheet-panel--compact .sheet-subtitle {
  display: none;
}

.sheet-panel--compact .sheet-close {
  width: 32px;
  height: 32px;
}

.sheet-panel--compact .sheet-body {
  padding: 2px 16px 12px;
}

.sheet-panel--compact .sheet-footer {
  padding: 8px 16px calc(10px + env(safe-area-inset-bottom, 0px));
  gap: 8px;
}

.sheet-panel--compact .btn {
  min-height: 44px;
  border-radius: 12px;
  font-size: 15px;
}
</style>
