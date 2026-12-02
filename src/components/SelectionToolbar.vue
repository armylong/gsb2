<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { HIGHLIGHT_COLORS, type HighlightColor } from '../types'
import { getAnnotation } from '../stores/annotations'
import {
  toolbar,
  closeToolbar,
  getActiveRange
} from '../stores/toolbar'
import {
  computePlacement,
  getBoundaryRect,
  unionRectOfRange,
  getBlockElement,
  type Placement
} from '../lib/selection'
import { annotateActive, copyActiveText, removeCurrentAnnotation } from '../actions/session'

const rootRef = ref<HTMLElement | null>(null)
const primaryRef = ref<HTMLButtonElement | null>(null)

const pos = ref<{
  x: number
  y: number
  placement: Placement
  arrowX: number
  dockNoteY: number | null
  ready: boolean
}>({ x: -9999, y: -9999, placement: 'above', arrowX: 24, dockNoteY: null, ready: false })

let rafId = 0
let ro: ResizeObserver | null = null

function annotationColor(annId: string | null): HighlightColor {
  if (!annId) return 'amber'
  return getAnnotation(annId)?.color ?? 'amber'
}

function anchorBlockEl(): HTMLElement | null {
  const id = toolbar.anchor?.segments[0]?.blockId
  return id ? getBlockElement(id) : null
}

/** 吸顶 chrome（顶栏、控制条）当前实际占据的下沿 + 间隙，作为顶部避让 */
function computeTopInset(): number {
  let bottom = 0
  document.querySelectorAll<HTMLElement>('[data-toolbar-chrome]').forEach((el) => {
    const r = el.getBoundingClientRect()
    if (r.width > 0 && r.height > 0 && r.top < window.innerHeight * 0.6) {
      bottom = Math.max(bottom, r.bottom)
    }
  })
  return bottom > 0 ? bottom + 6 : 0
}

/** 依据当前活 Range 的行矩形并集 + 当前裁剪边界计算坐标 */
async function place(): Promise<void> {
  const root = rootRef.value
  const range = getActiveRange()
  if (!root || !range || !toolbar.visible) return

  const anchorRect = unionRectOfRange(range)
  if (anchorRect.width === 0 || anchorRect.height === 0) {
    // 折叠动画 / 版面切换中矩形暂时为 0：下一帧重试
    schedulePlace()
    return
  }

  const blockEl = anchorBlockEl()
  const boundary = blockEl
    ? getBoundaryRect(blockEl)
    : new DOMRect(0, 0, window.innerWidth, window.innerHeight)

  const result = computePlacement({
    anchorRect,
    toolbarWidth: root.offsetWidth,
    toolbarHeight: root.offsetHeight,
    boundary,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    topInset: computeTopInset()
  })

  pos.value = {
    x: result.x,
    y: result.y,
    placement: result.placement,
    arrowX: result.arrowX,
    dockNoteY: result.dockNoteY,
    ready: true
  }
}

function schedulePlace(): void {
  cancelAnimationFrame(rafId)
  rafId = requestAnimationFrame(() => {
    void place()
  })
}

function dismiss(): void {
  closeToolbar(true)
}

/** 工具条上按下指针：阻止默认（不抢焦点、不清选区），并阻止冒泡到全局收起逻辑 */
function onBarPointerDown(e: PointerEvent): void {
  e.preventDefault()
  e.stopPropagation()
}

function onBarKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    e.stopPropagation()
    closeToolbar(true)
  }
}

watch(
  () => toolbar.version,
  () => {
    pos.value.ready = false
    nextTick(schedulePlace)
  }
)

watch(
  () => toolbar.focusNonce,
  (nonce) => {
    // 快捷键唤起：等 v-if 按钮挂载后把焦点送进工具条；rAF 再补一次兜底
    const focusPrimary = (): boolean => {
      const btn =
        primaryRef.value ??
        rootRef.value?.querySelector<HTMLButtonElement>('.tb-primary, .tb-btn') ??
        null
      if (btn) {
        btn.focus({ preventScroll: true })
        return document.activeElement === btn
      }
      return false
    }
    void nonce
    nextTick(() => {
      if (!focusPrimary()) requestAnimationFrame(focusPrimary)
    })
  }
)

onMounted(() => {
  nextTick(schedulePlace)

  // 捕获阶段监听 scroll：内层滚动框的 scroll 不冒泡，只能在 document 捕获
  document.addEventListener('scroll', schedulePlace, true)
  window.addEventListener('resize', schedulePlace)
  window.visualViewport?.addEventListener('resize', schedulePlace)
  window.visualViewport?.addEventListener('scroll', schedulePlace)

  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => schedulePlace())
    ro.observe(document.documentElement)
    ro.observe(document.body)
    const blockEl = anchorBlockEl()
    if (blockEl) ro.observe(blockEl)
    // 所有栏 / 裁剪容器尺寸变化（含折叠展开动画、宽度滑块）都触发重定位
    document.querySelectorAll<HTMLElement>('[data-boundary]').forEach((el) => ro?.observe(el))
  }

  document.fonts?.ready.then(() => schedulePlace()).catch(() => undefined)
})

onBeforeUnmount(() => {
  cancelAnimationFrame(rafId)
  document.removeEventListener('scroll', schedulePlace, true)
  window.removeEventListener('resize', schedulePlace)
  window.visualViewport?.removeEventListener('resize', schedulePlace)
  window.visualViewport?.removeEventListener('scroll', schedulePlace)
  ro?.disconnect()
  ro = null
})

const barStyle = computed(() => ({
  left: `${pos.value.x}px`,
  top: `${pos.value.y}px`,
  visibility: pos.value.ready ? ('visible' as const) : ('hidden' as const)
}))

const dockNoteStyle = computed(() => ({
  left: `${pos.value.x}px`,
  top: `${pos.value.dockNoteY ?? 0}px`,
  visibility: pos.value.ready ? ('visible' as const) : ('hidden' as const)
}))
</script>

<template>
  <Teleport to="body">
    <template v-if="toolbar.visible">
      <div
        v-if="pos.placement === 'dock' && pos.ready && pos.dockNoteY !== null"
        class="tb-dock-note"
        :style="dockNoteStyle"
        role="status"
      >
        <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
          <path d="M8 1.5 14 6h-3v6H5V6H2z" fill="currentColor" />
        </svg>
        栏内空间不足，工具条已停靠在当前边界底部
      </div>

      <div
        id="selection-toolbar"
        ref="rootRef"
        class="sel-toolbar"
        :class="[`is-${pos.placement}`, { 'is-annotation': toolbar.mode === 'annotation' }]"
        :style="barStyle"
        role="toolbar"
        :aria-label="toolbar.mode === 'annotation' ? '已有标注的操作条' : '选区工具条'"
        @pointerdown="onBarPointerDown"
        @keydown="onBarKeydown"
      >
        <span
          class="tb-arrow"
          :class="`arrow-${pos.placement}`"
          :style="{ left: `${pos.arrowX}px` }"
          aria-hidden="true"
        />

        <!-- 新选区模式：颜色板 + 标注 + 复制 + 关闭 -->
        <template v-if="toolbar.mode === 'selection'">
          <div class="tb-colors" role="group" aria-label="选择颜色并标注">
            <button
              v-for="c in HIGHLIGHT_COLORS"
              :key="c.key"
              type="button"
              class="tb-swatch"
              :style="{ '--swatch': c.swatch }"
              :aria-label="`用${c.label}标注选中文字`"
              :title="`${c.label}标注`"
              @click="annotateActive(c.key)"
            >
              <span class="swatch-dot" />
            </button>
          </div>

          <span class="tb-sep" aria-hidden="true" />

          <button
            ref="primaryRef"
            type="button"
            class="tb-btn tb-primary"
            :title="`用当前颜色（${HIGHLIGHT_COLORS.find((c) => c.key === toolbar.color)?.label}）标注（Alt+A）`"
            @click="annotateActive(toolbar.color)"
          >
            <svg viewBox="0 0 20 20" width="15" height="15" aria-hidden="true">
              <path
                d="M13.5 2.5a1.414 1.414 0 0 1 2 2L8 12l-4.5 1L4.5 8.5 13.5 2.5z"
                fill="none"
                stroke="currentColor"
                stroke-width="1.6"
                stroke-linejoin="round"
              />
              <path d="M3 17h14" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
            </svg>
            标注
          </button>

          <button type="button" class="tb-btn" title="复制选区文字" @click="copyActiveText">
            <svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true">
              <rect x="7" y="7" width="10" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="1.6" />
              <path
                d="M13 5V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h1"
                fill="none"
                stroke="currentColor"
                stroke-width="1.6"
                stroke-linecap="round"
              />
            </svg>
            复制
          </button>

          <span class="tb-sep" aria-hidden="true" />

          <button
            type="button"
            class="tb-icon"
            aria-label="关闭工具条（Esc）"
            title="关闭（Esc）"
            @click="dismiss"
          >
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path d="M3 3l10 10M13 3L3 13" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
            </svg>
          </button>
        </template>

        <!-- 回看已有标注模式：复制 / 删除 / 关闭 -->
        <template v-else>
          <span class="tb-badge">
            <span class="tb-badge-dot" :class="`hl-${annotationColor(toolbar.annId)}`" />
            已标注
          </span>
          <button ref="primaryRef" type="button" class="tb-btn" @click="copyActiveText">
            <svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true">
              <rect x="7" y="7" width="10" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="1.6" />
              <path
                d="M13 5V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h1"
                fill="none"
                stroke="currentColor"
                stroke-width="1.6"
                stroke-linecap="round"
              />
            </svg>
            复制原文
          </button>
          <button type="button" class="tb-btn tb-danger" @click="removeCurrentAnnotation">
            <svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true">
              <path
                d="M3 5h14M8 5V3.5A1.5 1.5 0 0 1 9.5 2h1A1.5 1.5 0 0 1 12 3.5V5m2 0v10a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V5"
                fill="none"
                stroke="currentColor"
                stroke-width="1.6"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
            删除标注
          </button>
          <span class="tb-sep" aria-hidden="true" />
          <button
            type="button"
            class="tb-icon"
            aria-label="关闭工具条（Esc）"
            title="关闭（Esc）"
            @click="dismiss"
          >
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path d="M3 3l10 10M13 3L3 13" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
            </svg>
          </button>
        </template>
      </div>
    </template>
  </Teleport>
</template>
