<script setup lang="ts">
import { computed } from 'vue'
import { useStore } from '../store'
import { diagnosticsFor } from '../engine/diagnostics'
import ConditionEditor from './ConditionEditor.vue'
import type { Question } from '../engine/types'

const props = defineProps<{
  question: Question
  index: number
}>()

const store = useStore()

const issueList = computed(() =>
  diagnosticsFor(store.diagnostics.value, 'question', props.question.id),
)

const hasUnreachable = computed(() => issueList.value.some((d) => d.kind === 'unreachable'))
const hasFutureRef = computed(() => issueList.value.some((d) => d.kind === 'future-reference'))

function onDeleteOption(optionId: string) {
  if (window.confirm('删除该选项？引用它的条件会在同一操作里一并修正，可撤销。')) {
    store.removeOption(props.question.id, optionId)
  }
}

function onDeleteQuestion() {
  if (window.confirm('删除该题目？相关条件会一并修正，可撤销。')) {
    store.removeQuestion(props.question.id)
  }
}
</script>

<template>
  <section
    :id="`question-${question.id}`"
    class="card question-card"
    :class="{ unreachable: hasUnreachable, 'future-ref': hasFutureRef }"
  >
    <header class="card-head">
      <span class="order">第{{ index + 1 }}题</span>
      <input
        class="title-input"
        :value="question.title"
        @input="store.updateQuestion(question.id, { title: ($event.target as HTMLInputElement).value })"
      />
      <select
        :value="question.type"
        @change="store.updateQuestion(question.id, { type: ($event.target as HTMLSelectElement).value as Question['type'] })"
      >
        <option value="single">单选</option>
        <option value="multi">多选</option>
      </select>
      <button type="button" class="icon-btn" title="复制题目（可撤销）" @click="store.duplicateQuestion(question.id)">
        ⧉ 复制
      </button>
      <button type="button" class="icon-btn danger" title="删除题目" @click="onDeleteQuestion">
        🗑 删除
      </button>
    </header>

    <div class="options">
      <div v-for="option in question.options" :key="option.id" class="option-row">
        <span class="option-mark">{{ question.type === 'single' ? '○' : '☐' }}</span>
        <input
          :value="option.text"
          @input="store.updateOption(question.id, option.id, ($event.target as HTMLInputElement).value)"
        />
        <button type="button" class="icon-btn danger small" @click="onDeleteOption(option.id)">✕</button>
      </div>
      <button type="button" class="ghost" @click="store.appendOption(question.id)">+ 添加选项</button>
    </div>

    <div class="condition-block">
      <h4>题目显示条件</h4>
      <ConditionEditor
        :model-value="question.visibleWhen"
        :owner-index="index"
        :diagnostics="issueList"
        @update:model-value="store.setQuestionCondition(question.id, $event)"
      />
    </div>
  </section>
</template>
