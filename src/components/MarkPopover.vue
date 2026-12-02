<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { closeMarkDraft, readingHintFor, state, submitMarkDraft } from '../store'
import { graphemeCount } from '../core/text'

const draft = computed(() => state.markDraft)
const reading = ref('')
const composing = ref(false)
const inputRef = ref<HTMLInputElement | null>(null)
const rootRef = ref<HTMLElement | null>(null)
const posStyle = ref<Record<string, string>>({})
const positioned = ref(false)

const charInfo = computed(() => {
  const d = draft.value
  if (!d) return { chars: 0, newlines: 0 }
  return { chars: graphemeCount(d.selected), newlines: d.selected.split('\n').length - 1 }
})

const hint = computed(() => {
  const d = draft.value
  if (!d) return undefined
  const h = readingHintFor(d.selected)
  if (h && h !== reading.value.trim()) return h
  return undefined
})

function computePosition() {
  const d = draft.value
  const el = rootRef.value
  if (!d || !el || d.floating) {
    posStyle.value = {}
    positioned.value = true
    return
  }
  const w = el.offsetWidth || 330
  const h = el.offsetHeight || 260
  const vw = window.innerWidth
  const vh = window.innerHeight
  const margin = 8
  const gap = 10
  const anchorX = d.left
  const anchorTop = d.top
  const anchorBottom = d.bottom ?? d.top + 24

  const minLeft = Math.min(w / 2 + margin, vw / 2)
  const maxLeft = Math.max(vw - w / 2 - margin, vw / 2)
  const left = Math.min(Math.max(anchorX, minLeft), maxLeft)

  // top 始终是浮层实际顶边：优先放选区下方，其次上方，最后钳进视口
  const belowTop = anchorBottom + gap
  const aboveTop = anchorTop - gap - h
  let top: number
  if (belowTop + h <= vh - margin) {
    top = belowTop
  } else if (aboveTop >= margin) {
    top = aboveTop
  } else {
    top = margin
  }
  const maxTop = Math.max(margin, vh - h - margin)
  top = Math.max(margin, Math.min(top, maxTop))

  posStyle.value = {
    left: `${left}px`,
    top: `${top}px`,
    transform: 'translateX(-50%)',
  }
  positioned.value = true
}

function syncFromDraft() {
  const d = state.markDraft
  reading.value = d?.prefillReading ?? readingHintFor(d?.selected ?? '') ?? ''
  composing.value = false
  positioned.value = false
  nextTick(() => {
    computePosition()
    inputRef.value?.focus()
    inputRef.value?.select()
  })
}

watch(() => state.markDraft, syncFromDraft, { immediate: true })

function onCompositionStart() {
  composing.value = true
}
function onCompositionEnd() {
  composing.value = false
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter' && !e.isComposing && !composing.value) {
    e.preventDefault()
    confirm()
  } else if (e.key === 'Escape') {
    e.stopPropagation()
    closeMarkDraft()
  }
}

function confirm() {
  if (composing.value || (inputRef.value && (inputRef.value as unknown as { isComposing?: boolean }).isComposing)) return
  submitMarkDraft(reading.value)
}

function applyHint() {
  if (hint.value) reading.value = hint.value
  inputRef.value?.focus()
}

function onPointerDownOutside(e: PointerEvent) {
  if (state.overlapDialog) return // 重叠确认框打开时保留浮层
  const el = e.target as Node | null
  if (!el) return
  if (el instanceof Element && el.closest('.mark-popover')) return
  if (el instanceof Element && el.closest('[data-editor-textarea]')) return // 交给选区捕获逻辑开新草稿
  closeMarkDraft()
}

function onViewportChange() {
  computePosition()
}

onMounted(() => {
  document.addEventListener('pointerdown', onPointerDownOutside, true)
  window.addEventListener('resize', onViewportChange)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onPointerDownOutside, true)
  window.removeEventListener('resize', onViewportChange)
})
</script>

<template>
  <div
    v-if="draft"
    ref="rootRef"
    class="mark-popover"
    :class="{ floating: draft.floating, 'pos-ready': positioned }"
    :style="draft.floating ? {} : posStyle"
    @mousedown.stop
  >
    <div class="mark-popover-title">
      <span>{{ draft.editAnnId ? '✎ 修改读音' : '注音' }}</span>
      <span style="margin-left:auto;font-weight:600;color:var(--muted);font-size:11.5px">
        {{ charInfo.chars }} 字<template v-if="charInfo.newlines"> · 跨 {{ charInfo.newlines + 1 }} 行</template>
      </span>
    </div>

    <div class="mark-sel" :title="draft.selected">
      {{ draft.selected }}
      <div class="mark-sel-meta">
        已选区间 {{ draft.start }}–{{ draft.end }}（UTF-16 偏移，与编辑器选区一致）
        <template v-if="charInfo.newlines">；含 {{ charInfo.newlines }} 个换行，覆盖跨行文字</template>
      </div>
    </div>

    <input
      ref="inputRef"
      v-model="reading"
      class="mark-reading-input"
      type="text"
      placeholder="填读音，如 Lín Dàiyù 或 ˈælɪs"
      autocomplete="off"
      spellcheck="false"
      @compositionstart="onCompositionStart"
      @compositionend="onCompositionEnd"
      @keydown="onKeydown"
    />

    <div v-if="hint" class="mark-hints">
      <button type="button" class="hint-chip" @click="applyHint">建议：{{ hint }}</button>
    </div>

    <div class="mark-actions">
      <button type="button" class="btn btn-sm" @click="closeMarkDraft">取消</button>
      <button type="button" class="btn btn-primary btn-sm" @click="confirm">
        {{ draft.editAnnId ? '保存修改' : '确认标注' }}
      </button>
    </div>
    <div class="ime-note">中文输入法选候选字期间不会提交；候选确认后按 Enter 或点按钮才算一次编辑。</div>
  </div>
</template>

<style scoped>
/* 定位计算完成前先隐藏，避免浮层在左上角闪一下 */
.mark-popover:not(.floating):not(.pos-ready) {
  opacity: 0;
}
</style>
