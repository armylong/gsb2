<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import LeftPane from './components/LeftPane.vue'
import RightPane from './components/RightPane.vue'
import PaneScroll from './components/PaneScroll.vue'
import TocRail from './components/TocRail.vue'
import { manual } from './data/manual'
import { buildFolio, type FolioIndex } from './lib/folio.js'
import type { AnchorRect, BlockRect } from './lib/geometry.js'
import { ReaderController, type Measurements, type UiState } from './lib/controller.js'
import type { Side } from './lib/types.js'

const index = shallowRef<FolioIndex>(buildFolio(manual))
const chapters = manual

const workspace = ref<HTMLElement | null>(null)
const leftPane = ref<InstanceType<typeof PaneScroll> | null>(null)
const rightPane = ref<InstanceType<typeof PaneScroll> | null>(null)

const ui = ref<UiState>({
  linkEnabled: true,
  activeSource: 'left',
  leftKey: '',
  rightKey: '',
  leftSectionId: '',
  rightSectionId: '',
  leftLabel: '—',
  rightLabel: '—',
  rightKind: 'none',
  rightShared: false,
  rightRefCount: 0,
  refOrdinal: 0,
  refSectionOrdinal: 0,
  refSectionCount: 0,
  canBack: false,
  backLabel: '',
  expanded: [],
  historyDepth: 0,
})

let controller: ReaderController | null = null
let resizeObserver: ResizeObserver | null = null
let layoutTimer = 0
let lastWidth = 0
let lastHeight = 0

function measure(): Measurements {
  const leftInner = leftPane.value?.innerElement()
  const rightInner = rightPane.value?.innerElement()
  const leftScroller = leftPane.value?.element()
  const rightScroller = rightPane.value?.element()
  if (!leftInner || !rightInner || !leftScroller || !rightScroller) {
    return {
      leftAnchors: [],
      leftContentEnd: 0,
      leftMaxScroll: 0,
      rightBlocks: [],
      rightContentEnd: 0,
      rightMaxScroll: 0,
    }
  }

  const leftBox = leftInner.getBoundingClientRect()
  const rightBox = rightInner.getBoundingClientRect()

  const anchors: AnchorRect[] = []
  for (const node of leftInner.querySelectorAll<HTMLElement>('[data-anchor]')) {
    const key = node.dataset.anchor ?? ''
    const kind = node.dataset.anchorKind as AnchorRect['kind'] | undefined
    if (!key || !kind) continue
    // 章标题不参与逐段对位，避免“当前”停在章名上；小节和段落才是阅读落点
    if (kind === 'chapter') continue
    const rect = node.getBoundingClientRect()
    const blockId = node.dataset.block ?? ''
    const paragraphId = node.dataset.para || undefined
    const sectionId = node.dataset.section || undefined
    if (!blockId) continue
    anchors.push({
      key,
      kind,
      top: rect.top - leftBox.top,
      height: rect.height,
      chapterId: node.dataset.chapter ?? '',
      sectionId,
      paragraphId,
      blockId,
    })
  }

  const rightBlocks: BlockRect[] = []
  for (const node of rightInner.querySelectorAll<HTMLElement>('[data-block]')) {
    const id = node.dataset.block ?? ''
    if (!id) continue
    const rect = node.getBoundingClientRect()
    const cards: BlockRect['cards'] = []
    for (const card of node.querySelectorAll<HTMLElement>('[data-stretch-card]')) {
      const cardRect = card.getBoundingClientRect()
      cards.push({
        sectionId: card.dataset.stretchCard ?? '',
        top: cardRect.top - rightBox.top,
        height: cardRect.height,
      })
    }
    const refTops: Record<string, number> = {}
    for (const chip of node.querySelectorAll<HTMLElement>('[data-ref]')) {
      const chipRect = chip.getBoundingClientRect()
      refTops[chip.dataset.ref ?? ''] = chipRect.top - rightBox.top
    }
    rightBlocks.push({
      id,
      kind: (node.dataset.blockKind as BlockRect['kind']) ?? 'plate',
      top: rect.top - rightBox.top,
      height: rect.height,
      sectionIds: (node.dataset.sections ?? '').split(',').filter(Boolean),
      cards,
      refTops,
    })
  }

  // 排序保证互斥区间：同一块内段落并列
  anchors.sort((a, b) => a.top - b.top)

  return {
    leftAnchors: anchors,
    leftContentEnd: leftInner.scrollHeight,
    leftMaxScroll: Math.max(0, leftScroller.scrollHeight - leftScroller.clientHeight),
    rightBlocks: rightBlocks.sort((a, b) => a.top - b.top),
    rightContentEnd: rightInner.scrollHeight,
    rightMaxScroll: Math.max(0, rightScroller.scrollHeight - rightScroller.clientHeight),
  }
}

function emitUi(state: UiState) {
  ui.value = state
}

controller = new ReaderController(
  index.value,
  {
    measure,
    getScroll: (side: Side) =>
      side === 'left' ? leftPane.value?.getScroll() ?? 0 : rightPane.value?.getScroll() ?? 0,
    setScroll: (side: Side, top: number) => {
      if (side === 'left') leftPane.value?.setScroll(top)
      else rightPane.value?.setScroll(top)
    },
    viewport: (side: Side) =>
      side === 'left'
        ? leftPane.value?.viewport() ?? { width: 0, height: 0 }
        : rightPane.value?.viewport() ?? { width: 0, height: 0 },
      afterRender: (fn: () => void) => {
      nextTick(() => requestAnimationFrame(() => fn()))
    },
    later: (fn: () => void, ms: number) => {
      window.setTimeout(fn, ms)
    },
  },
  emitUi,
)

function scheduleLayout(reason: 'resize' | 'expanded' | 'content') {
  if (layoutTimer) window.clearTimeout(layoutTimer)
  const delay = reason === 'expanded' ? 24 : 70
  layoutTimer = window.setTimeout(() => {
    layoutTimer = 0
    if (reason === 'content') controller!.reflowReadings()
    else controller!.layoutChanged(reason === 'expanded' ? 'expanded' : 'resize')
  }, delay)
}

function onResize() {
  const width = workspace.value?.clientWidth ?? window.innerWidth
  const height = workspace.value?.clientHeight ?? window.innerHeight
  if (Math.abs(width - lastWidth) < 1 && Math.abs(height - lastHeight) < 1) return
  lastWidth = width
  lastHeight = height
  scheduleLayout('resize')
}

function onLeftScroll(payload: { scrollTop: number; userInitiated: boolean }) {
  controller!.onScroll('left', payload.userInitiated)
}
function onRightScroll(payload: { scrollTop: number; userInitiated: boolean }) {
  controller!.onScroll('right', payload.userInitiated)
}

function toggleLink() {
  controller!.toggleLink()
}

function gotoSection(sectionId: string) {
  controller!.jump({ kind: 'section', id: sectionId })
}

function onJump(target: { kind: 'section' | 'paragraph' | 'plate'; id: string }) {
  controller!.jump(target)
}

function onToggleExpand(figureId: string) {
  controller!.toggleExpanded(figureId)
}

function goBack() {
  controller!.goBack()
}

onMounted(() => {
  lastWidth = workspace.value?.clientWidth ?? window.innerWidth
  lastHeight = workspace.value?.clientHeight ?? window.innerHeight
  nextTick(() => {
    controller!.init()
    if (import.meta.env.DEV) {
      // 仅供本地端到端校验脚本读取对位状态；生产包不暴露内部对象
      ;(window as unknown as { __reader: unknown }).__reader = controller
    }
    resizeObserver = new ResizeObserver(() => {
      onResize()
    })
    if (workspace.value) resizeObserver.observe(workspace.value)
    if (leftPane.value?.innerElement()) resizeObserver.observe(leftPane.value.innerElement()!)
    if (rightPane.value?.innerElement()) resizeObserver.observe(rightPane.value.innerElement()!)
  })
})

onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  resizeObserver = null
  if (layoutTimer) window.clearTimeout(layoutTimer)
})

defineExpose({ ui })
</script>

<template>
  <div class="app-shell">
    <header class="topbar">
      <div class="brand">
        <span class="brand-mark">GY-17</span>
        <span class="brand-sub">双栏图解 · 边读边对</span>
      </div>
      <div class="topbar-actions">
        <div class="sample-shortcuts" aria-label="样例入口">
          <span class="sample-shortcuts-label">样例</span>
          <button type="button" class="sample-shortcut" data-sample-shared @click="gotoSection('s21')">
            共用图版
          </button>
          <button type="button" class="sample-shortcut" data-sample-noplate @click="gotoSection('s31')">
            连续无图
          </button>
        </div>
        <div class="link-control">
          <button
            class="link-toggle"
            type="button"
            :class="{ on: ui.linkEnabled }"
            role="switch"
            :aria-checked="ui.linkEnabled"
            data-link-toggle
            @click="toggleLink"
          >
            <span class="switch-track"><span class="switch-knob"></span></span>
            <span class="link-label">滚动联动</span>
            <span class="link-state">{{ ui.linkEnabled ? '开' : '关' }}</span>
          </button>
          <span class="link-source" v-if="ui.linkEnabled">
            {{ ui.activeSource === 'right' ? '由右栏引导' : '由左栏引导' }}
          </span>
          <span class="link-source" v-else>两栏独立</span>
        </div>
        <button
          class="back-button"
          type="button"
          :disabled="!ui.canBack"
          data-back
          :title="ui.canBack ? `回到：${ui.backLabel}` : '还没有可回退的跳转'"
          @click="goBack"
        >
          ← 回退
          <span class="back-hint" v-if="ui.canBack">{{ ui.backLabel }}</span>
        </button>
      </div>
    </header>

    <main class="workspace" ref="workspace">
      <div class="column left-column">
        <div class="column-head">
          <span class="column-index">A</span>
          <span class="column-title">零件说明</span>
          <span class="column-status">
            <span class="status-key">当前</span>
            <span class="status-text">{{ ui.leftLabel }}</span>
          </span>
        </div>
        <PaneScroll
          ref="leftPane"
          label="left"
          @scroll="onLeftScroll"
          @content-resize="scheduleLayout('content')"
        >
          <LeftPane :chapters="chapters" :index="index" :ui="ui" @jump="onJump" />
        </PaneScroll>
      </div>

      <div class="column right-column">
        <div class="column-head">
          <span class="column-index">B</span>
          <span class="column-title">示意图册</span>
          <span class="column-status" :class="{ muted: ui.rightKind === 'stretch' }">
            <span class="status-key">{{ ui.rightKind === 'stretch' ? '无图' : '当前' }}</span>
            <span class="status-text">{{ ui.rightLabel }}</span>
          </span>

        </div>
        <PaneScroll
          ref="rightPane"
          label="right"
          @scroll="onRightScroll"
          @content-resize="scheduleLayout('content')"
        >
          <RightPane
            :chapters="chapters"
            :index="index"
            :ui="ui"
            @toggle-expand="onToggleExpand"
            @goto-section="gotoSection"
            @jump="onJump"
          />
        </PaneScroll>
      </div>

      <TocRail :chapters="chapters" :index="index" :ui="ui" @goto-section="gotoSection" />
    </main>

    <div class="statusbar">
      <span class="statusbar-item">
        <span class="statusbar-key">左</span>{{ ui.leftLabel }}
      </span>
      <span class="statusbar-sep">·</span>
      <span class="statusbar-item">
        <span class="statusbar-key">右</span>{{ ui.rightLabel }}
      </span>
      <span class="statusbar-sep">·</span>
      <span class="statusbar-item" v-if="ui.rightShared">
        共用图版 · 全图第 {{ ui.refOrdinal }} / {{ ui.rightRefCount }} 处<template
          v-if="ui.refSectionCount > 1"
        >，本节第 {{ ui.refSectionOrdinal }} / {{ ui.refSectionCount }} 处</template>
      </span>
      <span class="statusbar-item" v-else-if="ui.rightKind === 'stretch'">右栏为无配图区间</span>
      <span class="statusbar-item" v-else-if="ui.refSectionCount > 1">
        本节第 {{ ui.refSectionOrdinal }} / {{ ui.refSectionCount }} 处引用
      </span>
      <span class="statusbar-item" v-else>单处引用</span>
    </div>
  </div>
</template>
