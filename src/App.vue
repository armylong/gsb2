<script setup lang="ts">
import { computed, ref } from 'vue'
import ResultCard from './components/ResultCard.vue'
import {
  rowAMarkers,
  rowAMarkersAlt,
  rowBMarkers,
  rowBMarkersAlt,
  searchResults,
  SOURCE_CATALOG,
} from './data'
import type { SourceMarker } from './types'

/* ---------------- 两排独立状态：更新内容互不影响对方的展开与选择 ---------------- */
const markersA = ref<SourceMarker[]>(rowAMarkers)
const markersB = ref<SourceMarker[]>(rowBMarkers)
const selectedA = ref<string[]>([])
const selectedB = ref<string[]>([])
const altA = ref(false)
const altB = ref(false)

const swapRowA = (): void => {
  altA.value = !altA.value
  markersA.value = altA.value ? rowAMarkersAlt : rowAMarkers
}
const swapRowB = (): void => {
  altB.value = !altB.value
  markersB.value = altB.value ? rowBMarkersAlt : rowBMarkers
}

/* ---------------- 边界场景 ---------------- */
const emptyA = ref(false)
const effectiveMarkersA = computed(() => (emptyA.value ? [] : markersA.value))
const longTitle = ref(false)
const fontScale = ref<'normal' | 'large' | 'xlarge'>('normal')

const displayedResults = computed(() =>
  searchResults.map((result, index) =>
    longTitle.value && index === 1
      ? {
          ...result,
          title:
            result.title +
            '；这是继续追加的一长串补充说明文字，用来把标题撑到远超面板宽度，验证标记行不会把标题顶没。',
        }
      : result,
  ),
)

/* ---------------- 筛选：两排选择取交集，入口内的选择同样可见可取消 ---------------- */
const selectedAll = computed(() => [...new Set([...selectedA.value, ...selectedB.value])])
const labelOf = (id: string): string =>
  SOURCE_CATALOG.find((m) => m.id === id)?.label ?? id

const removeSelection = (id: string): void => {
  selectedA.value = selectedA.value.filter((item) => item !== id)
  selectedB.value = selectedB.value.filter((item) => item !== id)
}

const filteredResults = computed(() => {
  if (!selectedAll.value.length) return displayedResults.value
  return displayedResults.value.filter((result) =>
    selectedAll.value.every((id) => result.sourceIds.includes(id)),
  )
})

/* ---------------- 可拖侧栏：第二排的宽度由拖拽而非页面窗口决定 ---------------- */
const workspaceRef = ref<HTMLElement | null>(null)
const sideWidth = ref(420)
const dragging = ref(false)

const onSplitterPointerDown = (event: PointerEvent): void => {
  event.preventDefault()
  dragging.value = true
  const startX = event.clientX
  const startWidth = sideWidth.value
  const onMove = (moveEvent: PointerEvent): void => {
    const container = workspaceRef.value
    if (!container) return
    const containerWidth = container.getBoundingClientRect().width
    const next = startWidth + (moveEvent.clientX - startX)
    sideWidth.value = Math.min(
      containerWidth - 220,
      Math.max(220, next),
    )
  }
  const onUp = (): void => {
    dragging.value = false
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
  }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
}

const SIDE_MIN = 220
const SIDE_STEP = 32

const sideMaxWidth = computed(() =>
  Math.max(SIDE_MIN, (workspaceRef.value?.getBoundingClientRect().width ?? 1400) - SIDE_MIN),
)

/** 键盘也能控宽：左右方向键步进，Home/End 到极限，符合 separator 键盘约定 */
const onSplitterKeydown = (event: KeyboardEvent): void => {
  const containerWidth = workspaceRef.value?.getBoundingClientRect().width ?? 0
  const max = Math.max(SIDE_MIN, containerWidth - SIDE_MIN)
  let next: number | null = null
  switch (event.key) {
    case 'ArrowLeft':
      next = sideWidth.value - SIDE_STEP
      break
    case 'ArrowRight':
      next = sideWidth.value + SIDE_STEP
      break
    case 'Home':
      next = SIDE_MIN
      break
    case 'End':
      next = max
      break
    default:
      return
  }
  event.preventDefault()
  sideWidth.value = Math.min(max, Math.max(SIDE_MIN, next))
}
</script>

<template>
  <main class="page" :data-font-scale="fontScale">
    <header class="page__header">
      <h1>来源标记行 · 响应式收纳示例</h1>
      <p class="page__sub">
        宽度不足时按固定优先级收纳，保留原阅读顺序；标题始终有最小可用空间。
      </p>
    </header>

    <section class="controls" aria-label="演示控制">
      <fieldset class="controls__group">
        <legend>边界场景</legend>
        <label>
          <input v-model="longTitle" type="checkbox" />
          超长标题
        </label>
        <label>
          <input v-model="emptyA" type="checkbox" />
          第一排空标记
        </label>
        <div class="controls__segmented" role="group" aria-label="字体尺寸">
          <button
            type="button"
            :class="{ 'is-active': fontScale === 'normal' }"
            @click="fontScale = 'normal'"
          >
            默认字号
          </button>
          <button
            type="button"
            :class="{ 'is-active': fontScale === 'large' }"
            @click="fontScale = 'large'"
          >
            字号 +20%
          </button>
          <button
            type="button"
            :class="{ 'is-active': fontScale === 'xlarge' }"
            @click="fontScale = 'xlarge'"
          >
            字号 +40%
          </button>
        </div>
      </fieldset>
    </section>

    <section class="filter-bar" aria-label="当前来源筛选">
      <span class="filter-bar__label">当前筛选：</span>
      <template v-if="selectedAll.length">
        <button
          v-for="id in selectedAll"
          :key="id"
          type="button"
          class="filter-chip"
          @click="removeSelection(id)"
        >
          {{ labelOf(id) }}
          <span class="filter-chip__x" aria-hidden="true">×</span>
          <span class="visually-hidden">，按回车取消该筛选</span>
        </button>
        <button type="button" class="filter-bar__clear" @click="selectedA = []; selectedB = []">
          全部清除
        </button>
      </template>
      <span v-else class="filter-bar__empty">未选择来源，显示全部结果</span>
    </section>

    <!-- 工作区：左列随页面宽度，右列宽度由中间分隔条拖动决定 -->
    <section ref="workspaceRef" class="workspace" :class="{ 'is-dragging': dragging }">
      <div class="pane pane--flow">
        <div class="pane__head">
          <h2>第一排 · 跟随页面宽度</h2>
          <button type="button" class="pane__swap" @click="swapRowA">
            {{ altA ? '恢复初始内容' : '更新本排内容' }}
          </button>
        </div>
        <p class="pane__hint">
          缩放浏览器窗口观察收纳；展开“+N”后再收窄窗口，用 Tab/方向键操作的标记会带着焦点迁移。
        </p>
        <ResultCard
          :result="filteredResults[0] ?? displayedResults[0]"
          :markers="effectiveMarkersA"
          :selected="selectedA"
          row-name="第一排"
          debug
          @update:selected="selectedA = $event"
        />
      </div>

      <div
        class="splitter"
        role="separator"
        aria-orientation="vertical"
        aria-label="拖动调整第二排宽度"
        :aria-valuenow="Math.round(sideWidth)"
        aria-valuemin="220"
        :aria-valuemax="Math.round(sideMaxWidth)"
        :tabindex="0"
        @pointerdown="onSplitterPointerDown"
        @keydown="onSplitterKeydown"
      >
        <span class="splitter__grip" aria-hidden="true"></span>
      </div>

      <div class="pane pane--side" :style="{ width: `${sideWidth}px` }">
        <div class="pane__head">
          <h2>第二排 · 拖动侧栏控宽</h2>
          <button type="button" class="pane__swap" @click="swapRowB">
            {{ altB ? '恢复初始内容' : '更新本排内容' }}
          </button>
        </div>
        <p class="pane__hint">
          拖动左侧分隔条改变本排宽度，页面窗口不动也会重排；本排的展开状态与第一排完全独立。
        </p>
        <ResultCard
          :result="filteredResults[1] ?? displayedResults[1]"
          :markers="markersB"
          :selected="selectedB"
          row-name="第二排"
          debug
          @update:selected="selectedB = $event"
        />
      </div>
    </section>

    <section class="results" aria-label="筛选后的结果区">
      <div class="results__head">
        <h2>结果区（{{ filteredResults.length }}/{{ displayedResults.length }}）</h2>
      </div>
      <template v-if="filteredResults.length">
        <ResultCard
          v-for="result in filteredResults"
          :key="result.id"
          :result="result"
          :markers="[]"
          :selected="[]"
          row-name="结果区"
        />
      </template>
      <p v-else class="results__empty">
        没有同时命中所选来源的结果，请在上方筛选条取消部分来源。
      </p>
    </section>
  </main>
</template>

<style scoped>
.page {
  /* 不设 max-width：第一排要能真正跟随浏览器窗口宽度伸展 */
  margin: 0;
  padding: 24px 24px 64px;
  color: #1e293b;
}

.page[data-font-scale='large'] {
  font-size: 20px;
}

.page[data-font-scale='xlarge'] {
  font-size: 23px;
}

.page__header h1 {
  margin: 0 0 6px;
  font-size: 1.45rem;
}

.page__sub {
  margin: 0;
  color: #64748b;
  font-size: 0.9rem;
}

.controls {
  margin-top: 20px;
}

.controls__group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 14px;
  padding: 12px 16px;
  border: 1px solid var(--border, #cbd5e1);
  border-radius: 12px;
  background: #f8fafc;
}

.controls__group legend {
  padding: 0 6px;
  font-size: 0.8rem;
  color: #64748b;
}

.controls__group label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 0.88rem;
}

.controls__segmented {
  display: inline-flex;
  border: 1px solid var(--border, #cbd5e1);
  border-radius: 8px;
  overflow: hidden;
}

.controls__segmented button {
  padding: 4px 10px;
  border: 0;
  background: #fff;
  cursor: pointer;
  font-size: 0.82rem;
}

.controls__segmented button + button {
  border-left: 1px solid var(--border, #cbd5e1);
}

.controls__segmented button.is-active {
  background: var(--accent, #2563eb);
  color: #fff;
}

.filter-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 16px;
  padding: 10px 14px;
  border-radius: 10px;
  background: #eff6ff;
}

.filter-bar__label {
  font-size: 0.85rem;
  color: #1e40af;
  font-weight: 600;
}

.filter-bar__empty {
  font-size: 0.85rem;
  color: #64748b;
}

.filter-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 10px;
  border: 1px solid var(--accent, #2563eb);
  border-radius: 999px;
  background: #fff;
  color: var(--accent-strong, #1d4ed8);
  font-size: 0.82rem;
  cursor: pointer;
}

.filter-chip__x {
  font-size: 1rem;
  line-height: 1;
}

.filter-bar__clear {
  border: 0;
  background: transparent;
  color: #7c3aed;
  font-size: 0.82rem;
  cursor: pointer;
  text-decoration: underline;
}

.workspace {
  display: flex;
  align-items: stretch;
  gap: 0;
  margin-top: 20px;
  min-width: 0;
}

.workspace.is-dragging {
  user-select: none;
  cursor: col-resize;
}

.pane {
  min-width: 0;
}

.pane--flow {
  flex: 1 1 auto;
  min-width: 220px;
}

.pane--side {
  flex: 0 0 auto;
}

.pane__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.pane__head h2 {
  margin: 0;
  font-size: 1.02rem;
}

.pane__swap {
  flex: 0 0 auto;
  padding: 3px 10px;
  border: 1px solid var(--border, #cbd5e1);
  border-radius: 8px;
  background: #fff;
  font-size: 0.78rem;
  cursor: pointer;
}

.pane__hint {
  margin: 6px 0 10px;
  font-size: 0.78rem;
  color: #94a3b8;
  line-height: 1.5;
}

.splitter {
  flex: 0 0 14px;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: col-resize;
  align-self: stretch;
}

.splitter:focus-visible {
  outline: 2px solid var(--accent, #2563eb);
  outline-offset: -2px;
  border-radius: 4px;
}

.splitter__grip {
  width: 4px;
  height: 42px;
  border-radius: 999px;
  background: #cbd5e1;
}

.splitter:hover .splitter__grip {
  background: var(--accent, #2563eb);
}

.results {
  margin-top: 28px;
}

.results__head h2 {
  margin: 0 0 10px;
  font-size: 1.02rem;
}

.results > * + * {
  margin-top: 10px;
}

.results__empty {
  padding: 24px;
  text-align: center;
  border: 1px dashed var(--border, #cbd5e1);
  border-radius: 12px;
  color: #64748b;
}

.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}
</style>
