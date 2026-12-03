<script setup lang="ts">
/**
 * 横排原稿输入：
 * - 上面是透明文字的 textarea（负责输入与原生选区）
 * - 下面叠一层同排版的 <pre> 镜像，负责把「焦点字 / 框选区间」画成高亮
 * - textarea 滚动同步给镜像；点格子定位时把焦点字滚到可视区
 */
import { computed, nextTick, ref, watch } from 'vue'
import { layout, setSourceRange, state } from '../store'

const taRef = ref<HTMLTextAreaElement | null>(null)
const mirrorRef = ref<HTMLPreElement | null>(null)

const LINE_HEIGHT = 26
const PADDING_Y = 10

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

interface Mark {
  start: number
  end: number
  cls: string
  focus?: boolean
}

/** 把焦点字、选区区间合并成互不重叠的标记段 */
const mirrorHtml = computed(() => {
  const text = state.text
  const marks: Mark[] = []
  if (state.sourceRange && state.sourceRange.end > state.sourceRange.start) {
    marks.push({ start: state.sourceRange.start, end: state.sourceRange.end, cls: 'hl-sel' })
  }
  if (state.focusOffset != null && state.focusOffset >= 0 && state.focusOffset < text.length) {
    marks.push({ start: state.focusOffset, end: state.focusOffset + 1, cls: 'hl-focus', focus: true })
  }
  if (marks.length === 0) return escapeHtml(text)

  // 切点去重，按起点排序；焦点标记优先于选区标记
  const cuts = new Set<number>([0, text.length])
  for (const m of marks) {
    cuts.add(Math.max(0, m.start))
    cuts.add(Math.min(text.length, m.end))
  }
  const points = [...cuts].sort((a, b) => a - b)
  let html = ''
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]
    const b = points[i + 1]
    if (b <= a) continue
    const active = marks.filter((m) => m.start <= a && m.end >= b)
    if (active.length === 0) {
      html += escapeHtml(text.slice(a, b))
    } else {
      // 焦点标记最优先
      const focus = active.find((m) => m.focus)
      const cls = (focus ?? active[0]).cls
      const dataOff = focus ? ` data-focus-off="${focus.start}"` : ''
      html += `<span class="${cls}"${dataOff}>${escapeHtml(text.slice(a, b))}</span>`
    }
  }
  return html
})

function syncMirrorScroll() {
  const ta = taRef.value
  const mirror = mirrorRef.value
  if (!ta || !mirror) return
  mirror.scrollTop = ta.scrollTop
  mirror.scrollLeft = ta.scrollLeft
}

function syncSelection() {
  const ta = taRef.value
  if (!ta) return
  const start = ta.selectionStart ?? 0
  const end = ta.selectionEnd ?? 0
  if (end > start) {
    setSourceRange({ start, end })
  } else {
    setSourceRange(null)
  }
}

function onInput(e: Event) {
  const ta = e.target as HTMLTextAreaElement
  state.text = ta.value
  state.exampleId = null
}

/** 点格子 -> 原稿：把焦点字滚动到输入框中部 */
async function scrollToFocus() {
  await nextTick()
  const ta = taRef.value
  const mirror = mirrorRef.value
  if (!ta || !mirror || state.focusOffset == null) return

  const mark = mirror.querySelector<HTMLElement>(`[data-focus-off="${state.focusOffset}"]`)
  if (mark) {
    // 用视口矩形换算（inline 元素的 offsetTop 不稳定）
    const mirrorRect = mirror.getBoundingClientRect()
    const markRect = mark.getBoundingClientRect()
    const delta = markRect.top - mirrorRect.top
    const target = mirror.scrollTop + delta - mirror.clientHeight / 2 + LINE_HEIGHT / 2
    mirror.scrollTop = Math.max(0, target)
    ta.scrollTop = mirror.scrollTop
  } else {
    // 兜底：按换行行数估算
    const line = state.text.slice(0, state.focusOffset).split('\n').length - 1
    ta.scrollTop = Math.max(0, line * LINE_HEIGHT - ta.clientHeight / 2)
    mirror.scrollTop = ta.scrollTop
  }
}

watch(
  () => state.focusNonce,
  () => void scrollToFocus(),
)

// 切换例文（exampleId 变化）时回到顶部；普通输入不打断滚动
watch(
  () => state.exampleId,
  async (id) => {
    if (!id) return
    await nextTick()
    const ta = taRef.value
    const mirror = mirrorRef.value
    if (ta && mirror) {
      ta.scrollTop = 0
      mirror.scrollTop = 0
    }
  },
)

const charCount = computed(() => layout.value.stats.charCount)
const paraCount = computed(() => layout.value.paragraphs.length)
</script>

<template>
  <div>
    <div class="source-wrap">
      <pre ref="mirrorRef" class="source-mirror" aria-hidden="true" v-html="mirrorHtml"></pre>
      <textarea
        ref="taRef"
        class="source-ta"
        :value="state.text"
        spellcheck="false"
        autocomplete="off"
        placeholder="横着输入一小段话，回车分段；含引号、句号、数字都可以……"
        @input="onInput"
        @select="syncSelection"
        @mouseup="syncSelection"
        @keyup="syncSelection"
        @scroll="syncMirrorScroll"
      ></textarea>
    </div>
    <div class="source-meta">
      <span>共 {{ charCount }} 字 · {{ paraCount }} 个自然段（回车分段）</span>
      <span>可在原稿里拖选一串字反查列</span>
    </div>
  </div>
</template>
