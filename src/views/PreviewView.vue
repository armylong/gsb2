<script setup lang="ts">
import { computed } from 'vue'
import { useStore } from '../store'

const store = useStore()

const questions = computed(() => store.visibleQuestionList.value)
const shownExplanations = computed(() => store.visibleExplanationList.value)

function isSelected(questionId: string, optionId: string): boolean {
  return (store.state.answers[questionId] ?? []).includes(optionId)
}

function chooseSingle(questionId: string, optionId: string) {
  const current = store.state.answers[questionId] ?? []
  if (current[0] === optionId) {
    store.setAnswers(questionId, []) // 再点一次取消
  } else {
    store.setAnswers(questionId, [optionId])
  }
}

function toggleMulti(questionId: string, optionId: string) {
  const current = new Set(store.state.answers[questionId] ?? [])
  if (current.has(optionId)) current.delete(optionId)
  else current.add(optionId)
  store.setAnswers(questionId, [...current])
}

function explanationsAt(questionId: string | null) {
  return shownExplanations.value.filter((e) => e.anchorQuestionId === questionId)
}

/** 锚点题目本身被分支隐藏时，讲解回退到练习末尾展示，避免内容丢失 */
const orphanExplanations = computed(() => {
  const visibleIds = new Set(questions.value.map((q) => q.id))
  return shownExplanations.value.filter(
    (e) => e.anchorQuestionId !== null && !visibleIds.has(e.anchorQuestionId),
  )
})

const endExplanations = computed(() => [...explanationsAt(null), ...orphanExplanations.value])

const answeredCount = computed(
  () => questions.value.filter((q) => (store.state.answers[q.id] ?? []).length > 0).length,
)
</script>

<template>
  <div class="preview-view">
    <div class="preview-toolbar">
      <p class="progress">
        共 {{ questions.length }} 题，已作答 {{ answeredCount }} 题
        <span class="hint">改动前面的答案会自动重算后续题目，失效作答已清除</span>
      </p>
      <button type="button" class="ghost" @click="store.resetAnswers()">清空试答</button>
    </div>

    <template v-for="question in questions" :key="question.id">
      <section class="card preview-card">
        <h3>
          {{ question.title }}
          <span class="type-tag">{{ question.type === 'single' ? '单选' : '多选' }}</span>
        </h3>
        <div class="preview-options">
          <button
            v-for="option in question.options"
            :key="option.id"
            type="button"
            class="preview-option"
            :class="{ selected: isSelected(question.id, option.id) }"
            @click="question.type === 'single' ? chooseSingle(question.id, option.id) : toggleMulti(question.id, option.id)"
          >
            <span class="option-mark">{{ question.type === 'single' ? '○' : '☐' }}</span>
            {{ option.text }}
          </button>
        </div>
        <p v-if="question.type === 'multi'" class="multi-hint">多选题可以不选，直接留空进入下一题</p>
      </section>

      <div
        v-for="explanation in explanationsAt(question.id)"
        :key="explanation.id"
        class="card explanation-preview"
      >
        <h4>📘 {{ explanation.title }}</h4>
        <p>{{ explanation.body }}</p>
      </div>
    </template>

    <h3 v-if="endExplanations.length" class="section-title">
      练习末尾讲解
      <span v-if="orphanExplanations.length" class="hint">（含锚点题目被分支隐藏的讲解）</span>
    </h3>
    <div
      v-for="explanation in endExplanations"
      :key="explanation.id"
      class="card explanation-preview"
    >
      <h4>📘 {{ explanation.title }}</h4>
      <p>{{ explanation.body }}</p>
    </div>

    <div v-if="!questions.length" class="empty">当前条件下没有可见题目</div>
  </div>
</template>
