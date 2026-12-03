<script setup lang="ts">
/**
 * 右侧预览舞台：
 * - 帖导航（上一帖 / 页码标签 / 全部帖页签，红点=有违规，黄点=焦点所在帖）
 * - 格子尺寸随视口 ResizeObserver 自适应（正方形）
 * - 点格子 / 选区反查 / 改设置重排后，把焦点字所在格滚动到中央并闪烁
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import SheetPage from './SheetPage.vue'
import { layout, selectionTrace, setFocusOffset, state } from '../store'
import type { CharRef, Violation } from '../lib/types'

const viewportRef = ref<HTMLElement | null>(null)
const cellSize = ref(44)
const flashCellId = ref<string | null>(null)
let resizeObserver: ResizeObserver | null = null
let flashTimer: number | undefined

const currentPage = computed(() => layout.value.pages[state.activePage] ?? layout.value.pages[0])

const hitOffsets = computed(() => new Set(selectionTrace.value?.chars.map((c) => c.offset) ?? []))
const hitColIndexes = computed(() => new Set(selectionTrace.value?.columns.map((c) => c.colIndex) ?? []))

const violationPages = computed(() => new Set(layout.value.violations.map((v) => v.pageIndex)))
const focusPage = computed(() => {
  if (state.focusOffset == null) return null
  return layout.value.offsetMap.get(state.focusOffset)?.pageIndex ?? null
})

const focusLabel = computed(() => {
  if (state.focusOffset == null) return null
  const loc = layout.value.offsetMap.get(state.focusOffset)
  if (!loc) return null
  const ch = state.text[state.focusOffset] ?? ''
  return {
    ch,
    location: `在第 ${loc.pageIndex + 1} 帖 · 右起第 ${loc.colInPage + 1} 列 · 第 ${loc.row + 1} 格`,
  }
})

function updateCellSize() {
  const el = viewportRef.value
  if (!el) return
  const R = state.settings.rowsPerCol
  const C = state.settings.colsPerSheet
  const gap = 12
  const availW = el.clientWidth - 56
  const availH = el.clientHeight - 96 // 帖纸内边距 + 页脚
  const byW = (availW - (C - 1) * gap) / C
  const byH = (availH - 40) / R
  cellSize.value = Math.max(22, Math.floor(Math.min(56, byW, byH)))
}

function scrollToCell(cellId: string, behavior: ScrollBehavior, flash = true) {
  const viewport = viewportRef.value
  if (!viewport) return
  nextTick(() => {
    const el = viewport.querySelector<HTMLElement>(`[data-cell-id="${CSS.escape(cellId)}"]`)
    if (!el) return
    el.scrollIntoView({ behavior, block: 'center', inline: 'center' })
    if (flash) {
      flashCellId.value = cellId
      window.clearTimeout(flashTimer)
      flashTimer = window.setTimeout(() => {
        flashCellId.value = null
      }, 1500)
    }
  })
}

function anchorFocus(behavior: ScrollBehavior) {
  if (state.focusOffset == null) return
  const loc = layout.value.offsetMap.get(state.focusOffset)
  if (!loc) return
  if (state.activePage !== loc.pageIndex) state.activePage = loc.pageIndex
  scrollToCell(loc.cellId, behavior)
}

function onCharClick(ch: CharRef) {
  setFocusOffset(ch.offset)
}

function onViolationClick(v: Violation) {
  state.inspectKey = v.key
}

function reLocate() {
  anchorFocus('smooth')
}

function gotoPage(i: number) {
  state.activePage = i
  const vp = viewportRef.value
  if (vp) vp.scrollTop = 0
}

// 点格子 / 反查设置焦点 -> 平滑滚动 + 闪烁
watch(
  () => state.focusNonce,
  () => anchorFocus('smooth'),
)

// 选区变化 -> 跳到首个命中格
watch(
  () => state.selectionNonce,
  () => {
    const trace = selectionTrace.value
    if (!trace || trace.cells.length === 0) return
    const first = trace.cells[0].location
    if (state.activePage !== first.pageIndex) state.activePage = first.pageIndex
    scrollToCell(first.cellId, 'smooth')
  },
)

// 重排（改列数 / 段落设定 / 合占开关 / 自动调整 / 文本）后找回正在看的字
watch(layout, () => {
  const maxPage = layout.value.pages.length - 1
  if (state.activePage > maxPage) state.activePage = Math.max(0, maxPage)
  if (state.focusOffset != null) {
    // 等新帖纸渲染完再滚
    requestAnimationFrame(() => anchorFocus('auto'))
  }
  updateCellSize()
})

onMounted(() => {
  updateCellSize()
  if (viewportRef.value && 'ResizeObserver' in window) {
    resizeObserver = new ResizeObserver(() => updateCellSize())
    resizeObserver.observe(viewportRef.value)
  }
  window.addEventListener('resize', updateCellSize)
})

onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  window.removeEventListener('resize', updateCellSize)
  window.clearTimeout(flashTimer)
})
</script>

<template>
  <main class="stage">
    <div class="stage-toolbar">
      <div class="page-nav">
        <button
          type="button"
          class="page-nav__arrow"
          aria-label="上一帖"
          :disabled="state.activePage <= 0"
          @click="gotoPage(state.activePage - 1)"
        >
          ‹
        </button>
        <span class="page-nav__label">第 {{ state.activePage + 1 }} / {{ layout.pages.length }} 帖</span>
        <button
          type="button"
          class="page-nav__arrow"
          aria-label="下一帖"
          :disabled="state.activePage >= layout.pages.length - 1"
          @click="gotoPage(state.activePage + 1)"
        >
          ›
        </button>
        <div class="page-tabs">
          <button
            v-for="p in layout.pages"
            :key="p.index"
            type="button"
            class="page-tab"
            :class="{ 'is-active': p.index === state.activePage }"
            @click="gotoPage(p.index)"
          >
            {{ p.index + 1 }}
            <span v-if="violationPages.has(p.index)" class="page-tab__dot page-tab__dot--violation" title="本帖有避头尾圈注"></span>
            <span v-else-if="focusPage === p.index" class="page-tab__dot page-tab__dot--focus" title="当前定位字在本帖"></span>
          </button>
        </div>
      </div>

      <div v-if="focusLabel" class="focus-chip">
        <b>「{{ focusLabel.ch }}」</b>
        <span>{{ focusLabel.location }}</span>
        <button type="button" @click="reLocate">重新定位</button>
      </div>
      <div v-else class="focus-chip" style="color: var(--ink-faint)">
        点任意格子可把原稿定位到对应字；在原稿拖选可反查跨列
      </div>
    </div>

    <div ref="viewportRef" class="stage-viewport">
      <SheetPage
        v-if="currentPage"
        :page="currentPage"
        :cell-size="cellSize"
        :total-pages="layout.pages.length"
        :cols-per-sheet="state.settings.colsPerSheet"
        :violations="layout.violations"
        :hit-offsets="hitOffsets"
        :hit-col-indexes="hitColIndexes"
        :focus-offset="state.focusOffset"
        :flash-cell-id="flashCellId"
        :ink-light="state.inkLight"
        @char-click="onCharClick"
        @violation-click="(v: Violation) => onViolationClick(v)"
      />
      <div v-else class="stage-empty">原稿为空，输入一段文字后自动生成格子</div>
    </div>
  </main>
</template>
