<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import type { Annotation, Paragraph } from '../core/types'
import {
  commitParagraphText,
  deleteAnnotation,
  findParagraph,
  moveParagraph,
  openMarkDraft,
  problemsForParagraph,
  pushToast,
  reportSelection,
  requestFocus,
  setActiveParagraph,
  state,
} from '../store'
import { measureSelectionRect } from '../core/selectionRect'
import ProblemBanner from './ProblemBanner.vue'

const props = defineProps<{ para: Paragraph }>()

const taRef = ref<HTMLTextAreaElement | null>(null)
const cardRef = ref<HTMLElement | null>(null)
const composing = ref(false)
/** 我们自己通过「定位」设置选区时，抑制随后浏览器派发的 select 事件，避免误开标注浮层 */
let suppressSelectEvent = false

const KIND_LABEL: Record<string, string> = {
  cast: '名单',
  dialogue: '台词',
  narration: '旁白',
  scene: '场景',
}

const problems = computed(() => problemsForParagraph(props.para.id))
const location = computed(() => findParagraph(props.para.id))
const index = computed(() => location.value?.doc.paragraphs.findIndex((p) => p.id === props.para.id) ?? -1)
const canUp = computed(() => index.value > 0)
const canDown = computed(
  () => location.value && index.value >= 0 && index.value < location.value.doc.paragraphs.length - 1,
)
const isActive = computed(() => state.ui.activeParagraphId === props.para.id)

function autoGrow() {
  const ta = taRef.value
  if (!ta) return
  ta.style.height = 'auto'
  ta.style.height = `${ta.scrollHeight}px`
}

function applyFocusRequest() {
  const req = state.focusRequest
  if (!req || req.paragraphId !== props.para.id) return
  nextTick(() => {
    const ta = taRef.value
    if (!ta) return
    ta.focus()
    const start = Math.max(0, Math.min(req.start, ta.value.length))
    const end = Math.max(start, Math.min(req.end, ta.value.length))
    suppressSelectEvent = true
    ta.setSelectionRange(start, end)
    setTimeout(() => { suppressSelectEvent = false }, 350)
    reportSelection(props.para.id, start, end)
    cardRef.value?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    autoGrow()
  })
}

watch(() => state.focusRequest, applyFocusRequest, { immediate: true })
watch(() => props.para.text, () => nextTick(autoGrow))

onMounted(() => {
  autoGrow()
  applyFocusRequest()
})

/* ---------- 原文编辑（IME 安全） ---------- */

function onInput(e: Event) {
  const ta = e.target as HTMLTextAreaElement
  const ie = e as InputEvent
  if (composing.value || ie.isComposing) return // 拼音候选未确认：不刷新模型/预览/选区
  commitParagraphText(props.para.id, ta.value)
  autoGrow()
}

function onCompositionStart() {
  composing.value = true
}

function onCompositionEnd(e: CompositionEvent) {
  composing.value = false
  const ta = e.target as HTMLTextAreaElement
  // 候选确认后的最终文本，作为一次独立编辑提交（历史一步）
  commitParagraphText(props.para.id, ta.value, { forceBoundary: true })
  nextTick(autoGrow)
}

function onFocus() {
  setActiveParagraph(props.para.id)
}

/* ---------- 选区捕获 -> 打开标注浮层 ---------- */

function captureSelection(e?: Event) {
  const ta = taRef.value
  if (!ta || composing.value) return
  // 程序化定位选区触发的 select 事件不打开浮层
  if (e?.type === 'select' && suppressSelectEvent) {
    suppressSelectEvent = false
    return
  }
  const s = ta.selectionStart ?? 0
  const en = ta.selectionEnd ?? 0
  reportSelection(props.para.id, s, en)
  setActiveParagraph(props.para.id)
  if (en <= s) return
  const selected = ta.value.slice(s, en)
  const rect = measureSelectionRect(ta, s, en)
  openMarkDraft({
    docId: state.ui.activeDocId,
    paragraphId: props.para.id,
    start: s,
    end: en,
    selected,
    left: rect.left,
    top: rect.top,
    bottom: rect.bottom,
  })
}

/* ---------- 芯片操作 ---------- */

function locateChip(a: Annotation) {
  setActiveParagraph(props.para.id)
  requestFocus({
    docId: state.ui.activeDocId,
    paragraphId: props.para.id,
    start: a.start,
    end: a.end,
    source: 'chip',
  })
}

function editReading(a: Annotation) {
  const ta = taRef.value
  const rect = ta
    ? measureSelectionRect(ta, a.start, a.end)
    : { left: 400, top: 200, bottom: 224 }
  reportSelection(props.para.id, a.start, a.end)
  openMarkDraft({
    docId: state.ui.activeDocId,
    paragraphId: props.para.id,
    start: a.start,
    end: a.end,
    selected: a.cover,
    left: rect.left,
    top: rect.top,
    bottom: rect.bottom,
    prefillReading: a.reading,
    editAnnId: a.id,
  })
  nextTick(() => {
    ta?.focus()
    ta?.setSelectionRange(a.start, a.end)
  })
}

function onDeleteAnn(a: Annotation) {
  deleteAnnotation(props.para.id, a.id)
}

/* ---------- 朗读原文（辅助“听”） ---------- */

function speak() {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    pushToast('warn', '当前浏览器不支持语音朗读')
    return
  }
  window.speechSynthesis.cancel()
  const u = new SpeechSynthesisUtterance(props.para.text)
  u.lang = 'zh-CN'
  u.rate = 0.95
  window.speechSynthesis.speak(u)
}

function visibleCover(cover: string): string {
  return cover.replace(/\n/g, '⏎')
}

function moveUp() {
  moveParagraph(props.para.id, -1)
}
function moveDown() {
  moveParagraph(props.para.id, 1)
}
</script>

<template>
  <article ref="cardRef" class="para-card" :class="{ focused: isActive, 'has-problems': problems.length > 0 }" :data-paragraph-id="para.id">
    <header class="para-head">
      <div class="para-title">
        <span class="kind-badge" :class="`kind-${para.kind}`">{{ KIND_LABEL[para.kind] }}</span>
        <span class="para-label">{{ para.label }}</span>
        <span v-if="para.adoptedProposalId" class="adopted-tag">✓ 已采用同事标法</span>
      </div>
      <div class="para-actions">
        <button class="icon-btn" title="上移整段（标注随段落一起移动）" :disabled="!canUp" @click="moveUp">↑</button>
        <button class="icon-btn" title="下移整段" :disabled="!canDown" @click="moveDown">↓</button>
        <button class="icon-btn" title="朗读这段原文" @click="speak">🔊</button>
        <button v-if="problems.length" class="para-problem-btn" title="查看待确认位置" @click="state.ui.problemDrawerOpen = true">
          ⚠ {{ problems.length }}
        </button>
      </div>
    </header>

    <div class="editor-wrap">
      <textarea
        ref="taRef"
        :value="para.text"
        class="script-textarea"
        data-editor-textarea
        rows="2"
        spellcheck="false"
        placeholder="在这儿改原文；选中一个字或一段连续文字（可跨换行）即可填读音…"
        @input="onInput"
        @compositionstart="onCompositionStart"
        @compositionend="onCompositionEnd"
        @mouseup="captureSelection"
        @keyup="captureSelection"
        @select="captureSelection"
        @focus="onFocus"
      ></textarea>
    </div>

    <ProblemBanner :problems="problems" />

    <div v-if="para.annotations.length" class="chip-row">
      <div v-for="a in para.annotations" :key="a.id" class="ann-chip">
        <button type="button" class="chip-main" :title="`点击在左侧定位「${a.cover}」`" @click="locateChip(a)">
          <span class="chip-cover">{{ visibleCover(a.cover) }}</span>
          <span class="chip-arrow">→</span>
          <span class="chip-reading">{{ a.reading }}</span>
        </button>
        <button type="button" class="chip-icon-btn" title="修改读音" @click="editReading(a)">✎</button>
        <button type="button" class="chip-icon-btn del" title="删除这条标注" @click="onDeleteAnn(a)">×</button>
      </div>
    </div>
  </article>
</template>
