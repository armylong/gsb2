<script setup lang="ts">
import { computed } from 'vue'
import { useStore } from '../store'
import { diagnosticsFor } from '../engine/diagnostics'
import ConditionEditor from './ConditionEditor.vue'
import type { Explanation } from '../engine/types'

const props = defineProps<{
  explanation: Explanation
}>()

const store = useStore()
const questions = computed(() => store.state.exercise.questions)

const ownerIndex = computed(() => {
  const anchor = props.explanation.anchorQuestionId
  const idx = questions.value.findIndex((q) => q.id === anchor)
  return idx === -1 ? questions.value.length : idx
})

const issueList = computed(() =>
  diagnosticsFor(store.diagnostics.value, 'explanation', props.explanation.id),
)
const hasUnreachable = computed(() => issueList.value.some((d) => d.kind === 'unreachable'))
const hasFutureRef = computed(() => issueList.value.some((d) => d.kind === 'future-reference'))
</script>

<template>
  <section
    :id="`explanation-${explanation.id}`"
    class="card explanation-card"
    :class="{ unreachable: hasUnreachable, 'future-ref': hasFutureRef }"
  >
    <header class="card-head">
      <span class="order">讲解</span>
      <input
        class="title-input"
        :value="explanation.title"
        @input="store.updateExplanation(explanation.id, { title: ($event.target as HTMLInputElement).value })"
      />
      <label class="anchor">
        显示在
        <select
          :value="explanation.anchorQuestionId ?? ''"
          @change="store.updateExplanation(explanation.id, { anchorQuestionId: ($event.target as HTMLSelectElement).value || null })"
        >
          <option value="">练习末尾</option>
          <option v-for="(q, i) in questions" :key="q.id" :value="q.id">第{{ i + 1 }}题之后</option>
        </select>
        之后
      </label>
    </header>

    <textarea
      class="body-input"
      rows="3"
      placeholder="讲解正文"
      :value="explanation.body"
      @input="store.updateExplanation(explanation.id, { body: ($event.target as HTMLTextAreaElement).value })"
    ></textarea>

    <div class="condition-block">
      <h4>讲解出现条件</h4>
      <ConditionEditor
        :model-value="explanation.visibleWhen"
        :owner-index="ownerIndex"
        :diagnostics="issueList"
        @update:model-value="store.updateExplanation(explanation.id, { visibleWhen: $event })"
      />
    </div>
  </section>
</template>
