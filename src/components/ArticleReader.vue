<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { DocModel } from '../data/article'
import { anchorScrollTop, measureLayout, readerMetrics } from '../lib/geometry'
import type {
  ActiveAnchor,
  HeadMetrics,
  ReaderId,
  ReaderLayout,
  ReaderMetrics,
} from '../lib/types'

const props = withDefaults(
  defineProps<{
    doc: DocModel
    docId: ReaderId
    width: number | null
    headL1: number
    headL2: number
    guard: boolean
    selectedId: string | null
    viewportHeight: number
    compact?: boolean
    label: string
  }>(),
  { compact: false },
)

const emit = defineEmits<{
  'select-head': [head: HeadMetrics]
  metrics: [metrics: ReaderMetrics]
  anchor: [anchor: ActiveAnchor]
  'jump-request': [partId: string]
}>()

const scrollRef = ref<HTMLElement | null>(null)
const metrics = ref<ReaderMetrics | null>(null)
let layout: ReaderLayout | null = null
let lastAnchor: ActiveAnchor | null = null
let measureQueued = false
let pendingRestore = true
/** 文档切换期间挂起锚点记录，避免旧滚动位置被算成新文档的小节。 */
let anchorSuspended = false
let scrollRaf = 0

const shellStyle = computed(() => ({
  width: props.width === null ? undefined : `${props.width}px`,
  maxWidth: '100%',
}))

const portStyle = computed(() => ({
  height: `${props.viewportHeight}px`,
  '--h1-min': `${props.headL1}px`,
  '--h2-min': `${props.headL2}px`,
}))

const demotedLevels = computed(() => ({
  'is-demoted-2': Boolean(metrics.value?.stack.demotedH2),
  'is-demoted-1': Boolean(metrics.value?.stack.demotedH1),
}))

const heads = computed(() => (metrics.value ? metrics.value.heads : []))
const metricsById = computed(() => {
  const map = new Map<string, HeadMetrics>()
  for (const head of heads.value) map.set(head.id, head)
  return map
})

const selected = computed(() => {
  if (!props.selectedId) return null
  return metricsById.value.get(props.selectedId) ?? null
})

function ensureLayout(force = false): ReaderLayout {
  const port = scrollRef.value!
  if (!layout || force) {
    // 布局可能刚变化（宽度、字号、正文行数），先把本章一级标题的新高度写回，
    // 再量二级标题的约束盒，否则会拿到旧宽度下的换行结果。
    syncChapterHeights(port)
    layout = measureLayout(port, props.docId, props.guard, headOverride)
    port.style.scrollPaddingTop = `${layout.stack.stacked}px`
  }
  return layout
}

/** 滑块值只是最小高度；标题换行后的实际高度由测量决定。 */
function headOverride(_id: string, level: 1 | 2, automatic: number): number | null {
  const wanted = level === 1 ? props.headL1 : props.headL2
  return wanted > automatic ? wanted : null
}

/**
 * 每章一级标题的实测高度写进该章，供本章二级标题的 sticky top 使用。
 * 必须在 measureLayout 之前调用：宽度或高度一变，二级标题的让位要立刻跟着变。
 */
function syncChapterHeights(port: HTMLElement) {
  const perChapter = new Map<string, number>()
  for (const el of Array.from(port.querySelectorAll<HTMLElement>('[data-head-level="1"]'))) {
    const chapter = el.closest<HTMLElement>('[data-chapter-id]')
    if (chapter) perChapter.set(chapter.dataset.chapterId ?? '', el.getBoundingClientRect().height)
  }
  for (const chapter of Array.from(port.querySelectorAll<HTMLElement>('[data-chapter-id]'))) {
    const height = perChapter.get(chapter.dataset.chapterId ?? '')
    if (height === undefined) continue
    const value = `${height}px`
    if (chapter.style.getPropertyValue('--chapter-h1') !== value) {
      chapter.style.setProperty('--chapter-h1', value)
    }
  }
}

function publish() {
  const port = scrollRef.value
  if (!port) return
  const measured = ensureLayout()
  const next = readerMetrics(props.docId, measured, port, port.scrollTop, props.selectedId)
  metrics.value = next
  emit('metrics', next)
  trackAnchor(next)
}

function trackAnchor(next: ReaderMetrics) {
  if (anchorSuspended) return
  const measured = layout
  if (!measured) return
  const parts = measured.heads.filter(h => h.level === 2)
  if (!parts.length) return
  // 停在最顶端时还没有进入任何小节，不发布锚点（避免把第一篇标成“当前”）。
  if (next.scrollTop <= 0.5) return
  // 当前小节 = 最后一个“节标题已越过叠层阅读线”的小节，与跳节落点完全同构：
  // 跳节把 ownerDocTop - stacked 放在 scrollTop 上，所以该判据一定命中目标小节。
  // 末尾小节被可滚动上限卡住、标题停在叠层下方时，退化为“最后一个仍可见的小节”。
  const nearEnd = next.scrollTop >= measured.maxScroll - 2
  let current = parts[0]!
  if (nearEnd) {
    for (const part of parts) {
      const screenTop = part.ownerDocTop - next.scrollTop
      if (screenTop >= -1 && screenTop <= next.viewportHeight) current = part
    }
  } else {
    for (const part of parts) {
      if (part.ownerDocTop - measured.stack.stacked <= next.scrollTop + 1) current = part
    }
  }
  const targetScroll = anchorScrollTop(measured, current.ownerId, measured.stack.stacked, 0)
  const intra = Math.max(0, next.scrollTop - targetScroll)
  const anchor: ActiveAnchor = {
    docId: props.docId,
    partId: current.ownerId,
    intra: Math.round(intra * 10) / 10,
    scrollTop: next.scrollTop,
  }
  if (
    !lastAnchor ||
    lastAnchor.partId !== anchor.partId ||
    Math.abs(lastAnchor.intra - anchor.intra) > 3 ||
    Math.abs(lastAnchor.scrollTop - anchor.scrollTop) > 3
  ) {
    lastAnchor = anchor
    emit('anchor', anchor)
  } else {
    lastAnchor = anchor
  }
}

function onScroll() {
  if (scrollRaf) return
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0
    publish()
  })
}

/** 布局变化后重新测量，并把阅读锚点对回去。 */
function remeasure(restore = true) {
  if (measureQueued) {
    pendingRestore = pendingRestore || restore
    return
  }
  measureQueued = true
  pendingRestore = restore
  requestAnimationFrame(() => {
    measureQueued = false
    const restore = pendingRestore
    pendingRestore = false
    const port = scrollRef.value
    if (!port) return
    ensureLayout(true)
    // 重新测量后，用新的吸顶高度与文字宽度把原小节对回去：先按“节标题完整可见”
    // 重算落点，再加上原来的节内偏移，这样换行变高时正文不会被标题层压住。
    if (restore && lastAnchor && layout && lastAnchor.scrollTop > 0) {
      const base = anchorScrollTop(layout, lastAnchor.partId, layout.stack.stacked, 0)
      // intra 记录的是最初跳节时相对节标题的偏移；重新测量后落点会变，但偏移保持不变，
      // 这样读者在节内读到的位置不会因为宽度或标题高度调整而漂移。
      const target = Math.min(layout.maxScroll, base + lastAnchor.intra)
      if (Math.abs(port.scrollTop - target) > 2) port.scrollTop = target
    }
    publish()
  })
}

function scrollToPart(partId: string, intra = 0): ActiveAnchor | null {
  const port = scrollRef.value
  if (!port) return null
  ensureLayout()
  if (!layout) return null
  const target = anchorScrollTop(layout, partId, layout.stack.stacked, intra)
  const stacked = layout.stack.stacked
  port.scrollTop = target
  // 滚动落点确定后再量一次，确保状态面板与实际界面一致（滚动事件是异步的）。
  publish()
  const anchor: ActiveAnchor = {
    docId: props.docId,
    partId,
    intra: Math.round(Math.max(0, target - anchorScrollTop(layout, partId, stacked, 0)) * 10) / 10,
    scrollTop: Math.round(target),
  }
  lastAnchor = anchor
  // 立刻发布，不等原生 scroll 节流。
  publish()
  return anchor
}

function selectHead(head: HeadMetrics) {
  emit('select-head', head)
}

/** 双击标题：把正文/预览区滚到该标题所属的小节（与大纲点击同一落点）。 */
function jumpToOwner(head: HeadMetrics) {
  emit('jump-request', head.ownerKind === 'part' ? head.ownerId : head.ownerId)
}

function headClass(head: { id: string }) {
  const m = metricsById.value.get(head.id)
  if (!m) return {}
  return {
    'is-selected': props.selectedId === head.id,
    'is-pinned': m.phase === 'pinned',
    'is-exiting': m.phase === 'exiting',
  }
}

function onHeadKey(event: KeyboardEvent, head: HeadMetrics) {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    selectHead(head)
  }
}

// ---- 覆盖层几何 ----

const overlay = computed(() => {
  const m = selected.value
  const info = metrics.value
  if (!m || !info || info.docId !== props.docId) return null
  const height = info.viewportHeight
  const clamp = (value: number) => Math.min(Math.max(value, 0), height)
  const ownerTop = clamp(m.ownerScreenTop)
  const ownerBottom = clamp(m.ownerScreenBottom)
  const maxScroll = Math.max(1, info.maxScroll)
  // 轨道自身高度就是视口高度，所以把 scrollTop 范围线性映射成像素，而不是百分比。
  const toPx = (value: number) => Math.min(height, Math.max(0, (value / maxScroll) * height))
  const stickEnd = Math.max(m.stickStart, m.stickEnd)
  return {
    head: m,
    height,
    ownerTop,
    ownerBottom,
    ownerVisible: m.ownerScreenBottom > 0 && m.ownerScreenTop < height,
    ownerAbove: m.ownerScreenBottom <= 0,
    ownerBelow: m.ownerScreenTop >= height,
    bandTop: toPx(m.stickStart),
    bandHeight: Math.max(2, toPx(stickEnd) - toPx(m.stickStart)),
    ownerBandTop: toPx(Math.max(0, m.ownerDocTop)),
    ownerBandHeight: Math.max(
      2,
      toPx(Math.min(maxScroll, m.ownerDocBottom)) - toPx(Math.max(0, m.ownerDocTop)),
    ),
    markerTop: toPx(info.scrollTop),
    maxScroll,
  }
})

// ---- 生命周期 / 监听 ----

watch(
  () => props.doc,
  async () => {
    anchorSuspended = true
    lastAnchor = null
    layout = null
    await nextTick()
    const port = scrollRef.value
    if (port) port.scrollTop = 0
    remeasure(false)
    publish()
    // 等重新测量（下一帧）落定后再恢复锚点记录。
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    if (scrollRef.value) scrollRef.value.scrollTop = 0
    anchorSuspended = false
    publish()
  },
)

watch(
  () => [props.headL1, props.headL2, props.guard] as const,
  () => remeasure(true),
)

// 选中的标题变化时，重新发布一次，确保“实际位置”用的是读 DOM 的那条。
watch(
  () => props.selectedId,
  () => publish(),
)

let observer: ResizeObserver | null = null

onMounted(async () => {
  await nextTick()
  const port = scrollRef.value
  if (!port) return
  ensureLayout(true)
  publish()
  observer = new ResizeObserver(() => remeasure(true))
  observer.observe(port)
  const docEl = port.querySelector('.doc')
  if (docEl) observer.observe(docEl)
})

onBeforeUnmount(() => {
  observer?.disconnect()
  if (scrollRaf) cancelAnimationFrame(scrollRaf)
})

defineExpose({ scrollToPart, remeasure, publish, getMetrics: () => metrics.value })

const ariaLabel = computed(() => `${props.label}正文滚动区`)
</script>

<template>
  <div class="reader-shell" :class="{ 'reader-shell--compact': compact }" :style="shellStyle" :data-reader-id="docId">
    <div
      ref="scrollRef"
      class="reader-scroll"
      :class="demotedLevels"
      :style="portStyle"
      role="region"
      :aria-label="ariaLabel"
      tabindex="0"
      @scroll.passive="onScroll"
    >
      <article class="doc">
        <section v-if="doc.lead.length" class="doc-lead">
          <h1 class="doc-title">{{ doc.title }}</h1>
          <p v-for="(text, index) in doc.lead" :key="index">{{ text }}</p>
        </section>

        <section
          v-for="chapter in doc.chapters"
          :key="chapter.id"
          class="chapter"
          :data-chapter-id="chapter.id"
          :data-chapter-title="chapter.title"
          :data-chapter-eyebrow="chapter.eyebrow"
        >
          <div
            class="head head--1"
            :class="headClass({ id: chapter.id + '-h1' })"
            role="button"
            tabindex="0"
            :aria-pressed="selectedId === chapter.id + '-h1'"
            :data-head-id="chapter.id + '-h1'"
            :data-head-level="1"
            :data-head-title="chapter.title"
            @click="selectHead(metricsById.get(chapter.id + '-h1')!)"
            @dblclick="jumpToOwner(metricsById.get(chapter.id + '-h1')!)"
            @keydown="onHeadKey($event, metricsById.get(chapter.id + '-h1')!)"
          >
            <span class="head-eyebrow">{{ chapter.eyebrow }}</span>
            <h2 class="head-title">{{ chapter.title }}</h2>
          </div>

          <div
            v-for="part in chapter.parts"
            :key="part.id"
            class="part"
            :data-part-id="part.id"
            :data-part-title="part.title"
          >
            <div
              class="head head--2"
              :class="headClass({ id: part.id + '-h2' })"
              role="button"
              tabindex="0"
              :aria-pressed="selectedId === part.id + '-h2'"
              :data-head-id="part.id + '-h2'"
              :data-head-level="2"
              :data-head-title="part.title"
              @click="selectHead(metricsById.get(part.id + '-h2')!)"
              @dblclick="jumpToOwner(metricsById.get(part.id + '-h2')!)"
              @keydown="onHeadKey($event, metricsById.get(part.id + '-h2')!)"
            >
              <span class="head-eyebrow">{{ chapter.eyebrow }} · {{ part.id.split('-')[0] }}</span>
              <h3 class="head-title">{{ part.title }}</h3>
            </div>
            <div class="part-body">
              <p v-for="(text, index) in part.paragraphs" :key="index">{{ text }}</p>
            </div>
          </div>
        </section>
      </article>
    </div>

    <div v-if="overlay" class="overlay" aria-hidden="true">
      <div class="overlay-sticky-slot" :style="{ top: `${overlay.head.stickyTop}px`, height: `${overlay.head.height}px` }">
        <span class="overlay-tag">吸住占位 · {{ Math.round(overlay.head.stickyTop) }}px</span>
      </div>

      <div
        v-if="overlay.ownerVisible"
        class="overlay-owner"
        :style="{ top: `${overlay.ownerTop}px`, height: `${Math.max(2, overlay.ownerBottom - overlay.ownerTop)}px` }"
      >
        <span class="overlay-owner-label">{{ overlay.head.ownerLabel }}</span>
      </div>
      <div v-else class="overlay-owner-hint" :class="{ 'is-below': overlay.ownerBelow }">
        {{ overlay.ownerBelow ? '约束区在下方' : '约束区已滚出上方' }} · {{ overlay.head.ownerLabel }}
      </div>

      <div class="overlay-rail">
        <div class="rail-axis" />
        <div
          class="rail-range"
          :class="{ 'is-part': overlay.head.ownerKind === 'part' }"
          :style="{ top: `${overlay.ownerBandTop}px`, height: `${overlay.ownerBandHeight}px` }"
          :title="`约束盒 ${overlay.head.ownerLabel}`"
        />
        <div
          class="rail-stick"
          :style="{ top: `${overlay.bandTop}px`, height: `${overlay.bandHeight}px` }"
          title="可用吸顶区间"
        />
        <div class="rail-marker" :style="{ top: `${overlay.markerTop}px` }" />
      </div>
    </div>
  </div>
</template>
