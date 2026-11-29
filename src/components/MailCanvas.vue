<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import type { LayoutPlan, WindowMeasurement, ThemeDef } from '@/engine/types'
import { measureWindow } from '@/engine/measure'
import MailBlock from './MailBlock.vue'

const props = defineProps<{
  plan: LayoutPlan
  theme: ThemeDef
  selectedBlockId: string | null
  focusTick: number
  windowId: 'A' | 'B'
  /** 本窗口的横向溢出 (实测优先)。 */
  columnOverflowPx: number
}>()

const emit = defineEmits<{
  select: [blockId: string]
  measure: [measurement: WindowMeasurement]
}>()

const scroller = ref<HTMLElement | null>(null)
const canvas = ref<HTMLElement | null>(null)
const measuring = ref(false)

const rows = computed(() => {
  const result: { key: string; blocks: LayoutPlan['blocks']; sideBySide: boolean }[] = []
  for (const item of props.plan.blocks) {
    if (item.placement.status === 'hidden') continue
    const row = result[result.length - 1]
    if (
      row &&
      item.layoutHint === 'side-by-side' &&
      row.blocks[0]?.topPx === item.topPx
    ) {
      row.blocks.push(item)
      continue
    }
    result.push({
      key: `${item.block.id}-row`,
      blocks: [item],
      sideBySide: item.layoutHint === 'side-by-side',
    })
  }
  return result
})

const hiddenBlocks = computed(() =>
  props.plan.blocks.filter((item) => item.placement.status === 'hidden'),
)

const themeVars = computed(() => ({
  '--mail-body-bg': props.theme.bodyBackground,
  '--mail-body-text': props.theme.bodyText,
  '--mail-body-muted': props.theme.mutedText,
  '--mail-shell-bg': props.theme.shellBackground,
  '--mail-shell-border': props.theme.shellBorder,
}))

function cssEscape(value: string): string {
  return value.replace(/["\\]/g, '\\$&')
}

let frame = 0
let timer: ReturnType<typeof setTimeout> | null = null

function runMeasure() {
  if (!canvas.value) return
  measuring.value = true
  const measurement = measureWindow(canvas.value, props.plan)
  emit('measure', measurement)
  measuring.value = false
}

function scheduleMeasure() {
  cancelAnimationFrame(frame)
  if (timer) clearTimeout(timer)
  // 等两帧: 一帧让 DOM 更新落地, 一帧等内联 SVG 图片完成布局。
  frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(runMeasure)
  })
  // 图片解码有异步尾巴, 再补一次, 保证拿到稳定行数。
  timer = setTimeout(runMeasure, 160)
}

let observer: ResizeObserver | null = null

onMounted(() => {
  scheduleMeasure()
  if (typeof ResizeObserver !== 'undefined' && canvas.value) {
    observer = new ResizeObserver(() => scheduleMeasure())
    observer.observe(canvas.value)
  }
  document.fonts?.ready.then(() => scheduleMeasure()).catch(() => undefined)
  if (props.focusTick > 0) focusSelected()
})

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
  cancelAnimationFrame(frame)
  if (timer) clearTimeout(timer)
})

function focusSelected() {
  const id = props.selectedBlockId
  if (!id) return
  const container = scroller.value
  const target = canvas.value?.querySelector<HTMLElement>(
    `[data-block-id="${cssEscape(id)}"]`,
  )
  if (!container || !target) return
  const containerRect = container.getBoundingClientRect()
  const targetRect = target.getBoundingClientRect()
  if (targetRect.top >= containerRect.top && targetRect.bottom <= containerRect.bottom) return
  container.scrollTo({
    top: container.scrollTop + targetRect.top - containerRect.top - 12,
    behavior: 'smooth',
  })
}

function onSelect(blockId: string) {
  emit('select', blockId)
}

// plan 一变 (规则/宽度/字号/修订号/遮罩), 重新测量。
import { watch } from 'vue'
watch(
  () => props.plan.signature,
  () => {
    void nextTick(() => scheduleMeasure())
  },
)
// 选中变化 (focusTick 递增) 时自己滚到对应块; 两个窗口互不依赖。
watch(
  () => props.focusTick,
  () => {
    void nextTick(() => focusSelected())
  },
)
</script>

<template>
  <div class="canvas-wrap">
    <div
      ref="scroller"
      class="canvas-scroller"
      :style="themeVars"
      :data-window-canvas="windowId"
    >
      <div
        ref="canvas"
        class="canvas-page"
        :style="{
          width: `${plan.bodyWidthPx}px`,
          background: theme.bodyBackground,
          color: theme.bodyText,
        }"
      >
        <div class="mail-body" data-mail-body :data-body-width="plan.bodyWidthPx">
          <div
            v-for="row in rows"
            :key="row.key"
            :class="row.sideBySide ? 'mail-row' : 'mail-stack'"
          >
            <MailBlock
              v-for="item in row.blocks"
              :key="item.block.id"
              :item="item"
              :selected="selectedBlockId === item.block.id"
              :window-id="windowId"
              @select="onSelect"
            />
          </div>
          <p v-if="rows.length === 0" class="canvas-empty">
            当前规则下没有可展示的版块。
          </p>
        </div>
      </div>
    </div>

    <div class="canvas-foot">
      <span class="canvas-size">{{ plan.bodyWidthPx }} × 正文宽</span>
      <span v-if="columnOverflowPx > 0" class="canvas-overflow">
        横向溢出 {{ columnOverflowPx }}px
      </span>
      <span v-if="hiddenBlocks.length > 0" class="canvas-hidden">
        未展示: {{ hiddenBlocks.map((item) => item.block.id).join(', ') }}
      </span>
      <span v-if="measuring" class="canvas-measuring">测量中…</span>
    </div>
  </div>
</template>

<style scoped>
.canvas-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-height: 0;
}

.canvas-scroller {
  max-height: 66vh;
  overflow: auto;
  border-radius: 10px;
  border: 1px solid var(--mail-shell-border, var(--proof-border));
  background: var(--mail-shell-bg, var(--proof-surface-2));
  padding: 10px;
  scrollbar-gutter: stable;
}

.canvas-page {
  margin: 0 auto;
  min-height: 160px;
  border-radius: 8px;
  box-shadow: 0 0 0 1px rgba(20, 24, 31, 0.08);
}

/* 双栏以真实 flex 行排布; 固定宽度由版块自身 flex-basis 决定,
   这样横向溢出是真的溢出, 而不是被容器裁掉。 */
.mail-row {
  display: flex;
  flex-direction: row;
  align-items: flex-start;
  gap: 12px;
  flex-wrap: nowrap;
  min-width: 0;
}

.mail-stack {
  display: block;
}

.canvas-empty {
  margin: 0;
  padding: 24px 16px;
  text-align: center;
  font-size: 13px;
  color: var(--mail-body-muted, var(--proof-text-muted));
}

.canvas-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  font-size: 11px;
  color: var(--proof-text-muted);
  font-variant-numeric: tabular-nums;
}

.canvas-size {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}

.canvas-overflow {
  color: var(--proof-issue);
  font-weight: 600;
}

.canvas-hidden {
  color: var(--proof-issue);
}

.canvas-measuring {
  color: var(--proof-accent);
}
</style>
