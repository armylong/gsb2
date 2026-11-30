<script setup lang="ts">
import { computed, onActivated, onDeactivated, ref } from 'vue'
import { useStore } from '../store'
import QuestionCard from '../components/QuestionCard.vue'
import ExplanationCard from '../components/ExplanationCard.vue'

const store = useStore()
const fileInput = ref<HTMLInputElement | null>(null)
const importError = ref('')
const root = ref<HTMLElement | null>(null)
let savedScroll = 0

// KeepAlive 切换页签时保留编辑页的滚动位置
onDeactivated(() => {
  savedScroll = window.scrollY
})
onActivated(() => {
  window.scrollTo({ top: savedScroll })
})

const questionCount = computed(() => store.state.exercise.questions.length)
const explanationCount = computed(() => store.state.exercise.explanations.length)
const problemCount = computed(() => store.diagnostics.value.length)

function onExport() {
  const blob = new Blob([store.exportCurrentExercise()], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${store.state.exercise.title || '练习'}.json`
  a.click()
  URL.revokeObjectURL(url)
}

function triggerImport() {
  fileInput.value?.click()
}

async function onFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  try {
    const text = await file.text()
    store.importExercise(text)
    importError.value = ''
  } catch (err) {
    importError.value = err instanceof Error ? err.message : '导入失败'
  } finally {
    input.value = ''
  }
}

function onReset() {
  if (confirm('恢复为内置示例练习？当前内容会被覆盖（仍可通过撤销找回）。')) {
    store.resetToBuiltin()
  }
}

function locate(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
}

const problemSummary = computed(() => {
  const counts = new Map<string, number>()
  for (const d of store.diagnostics.value) {
    counts.set(d.kind, (counts.get(d.kind) ?? 0) + 1)
  }
  return [...counts.entries()].map(([kind, n]) => ({ kind, n }))
})

const kindLabel: Record<string, string> = {
  'future-reference': '后续引用',
  unreachable: '永远到不了',
  'dangling-question': '题目已删除',
  'empty-predicate': '空条件',
  'dangling-option': '选项已删除',
}
</script>

<template>
  <div ref="root" class="edit-view">
    <div class="toolbar">
      <input
        class="exercise-title"
        :value="store.state.exercise.title"
        @input="store.updateExerciseTitle(($event.target as HTMLInputElement).value)"
      />
      <div class="toolbar-actions">
        <button type="button" :disabled="!store.canUndo.value" @click="store.undo()">↶ 撤销</button>
        <button type="button" :disabled="!store.canRedo.value" @click="store.redo()">↷ 重做</button>
        <button type="button" @click="onExport">导出 JSON</button>
        <button type="button" @click="triggerImport">导入 JSON</button>
        <button type="button" class="ghost" @click="onReset">恢复示例</button>
        <input ref="fileInput" type="file" accept="application/json,.json" hidden @change="onFileChange" />
      </div>
    </div>

    <p v-if="importError" class="import-error">导入失败：{{ importError }}</p>

    <aside v-if="problemCount" class="problem-panel">
      <h3>诊断（{{ problemCount }}）</h3>
      <ul>
        <li v-for="item in problemSummary" :key="item.kind">
          <span class="badge" :class="item.kind">{{ kindLabel[item.kind] ?? item.kind }} × {{ item.n }}</span>
        </li>
      </ul>
      <div class="problem-links">
        <button
          v-for="d in store.diagnostics.value"
          :key="`${d.target.type}-${d.target.id}-${d.kind}`"
          type="button"
          class="problem-link"
          @click="locate(`${d.target.type === 'question' ? 'question' : 'explanation'}-${d.target.id}`)"
        >
          <span class="badge" :class="d.kind">{{ kindLabel[d.kind] ?? d.kind }}</span>
          {{ d.message }}
        </button>
      </div>
    </aside>

    <div v-if="store.state.lastFixes.length && store.fixToastVisible.value" class="fix-toast">
      <div class="fix-head">
        <strong>本次操作同步修正了 {{ store.state.lastFixes.length }} 处条件（撤销可整体还原）</strong>
        <button type="button" class="icon-btn small" @click="store.fixToastVisible.value = false">✕</button>
      </div>
      <ul>
        <li v-for="(fix, i) in store.state.lastFixes" :key="i">
          「{{ fix.target.title }}」：{{ fix.detail }}
        </li>
      </ul>
    </div>

    <div class="card-list">
      <QuestionCard
        v-for="(question, index) in store.state.exercise.questions"
        :key="question.id"
        :question="question"
        :index="index"
      />
      <button type="button" class="add-block" @click="store.insertQuestion(questionCount - 1)">
        + 添加题目
      </button>

      <h2 class="section-title">讲解片段（{{ explanationCount }}）</h2>
      <ExplanationCard
        v-for="explanation in store.state.exercise.explanations"
        :key="explanation.id"
        :explanation="explanation"
      />
      <button type="button" class="add-block" @click="store.insertExplanation()">+ 添加讲解</button>
    </div>
  </div>
</template>
