<script setup lang="ts">
import { computed } from 'vue'
import { useStore } from '../store'
import { describePredicate, evalConditionGroup } from '../engine/conditions'
import { toPathSteps } from '../engine/diagnostics'
import { enumerateAnswerPaths } from '../engine/paths'
import type { ConditionGroup, Predicate } from '../engine/types'

const props = defineProps<{
  modelValue: ConditionGroup | null
  /** 条件所属对象的位置下标，排在它之后（含自身位置之后）的题目引用会被标为“后续问题” */
  ownerIndex: number
  diagnostics: Array<{
    kind: string
    predicate: Predicate | null
    message: string
    nearPath?: Record<string, string[]> | null
    blockedPredicates?: Predicate[]
  }>
}>()

const emit = defineEmits<{
  'update:modelValue': [value: ConditionGroup | null]
}>()

const store = useStore()
const questions = computed(() => store.state.exercise.questions)
const group = computed(() => props.modelValue)

function emitGroup(next: ConditionGroup | null) {
  emit('update:modelValue', next)
}

function toggleEnabled() {
  if (group.value) {
    emitGroup(null)
  } else {
    emitGroup({ conjunction: 'all', predicates: [] })
  }
}

function setConjunction(conjunction: 'all' | 'any') {
  if (!group.value) return
  emitGroup({ ...group.value, conjunction })
}

function addPredicate() {
  const firstQuestion = questions.value[0]
  if (!firstQuestion) return
  const base = group.value ?? { conjunction: 'all' as const, predicates: [] }
  const predicate: Predicate = {
    questionId: firstQuestion.id,
    optionIds: firstQuestion.options[0] ? [firstQuestion.options[0].id] : [],
  }
  emitGroup({ ...base, predicates: [...base.predicates, predicate] })
}

function updatePredicate(index: number, patch: Partial<Predicate>) {
  if (!group.value) return
  const predicates = group.value.predicates.map((p, i) => (i === index ? { ...p, ...patch } : p))
  emitGroup({ ...group.value, predicates })
}

function removePredicate(index: number) {
  if (!group.value) return
  const predicates = group.value.predicates.filter((_, i) => i !== index)
  emitGroup(predicates.length === 0 ? null : { ...group.value, predicates })
}

function predicateDiagnostic(index: number): string | null {
  const predicate = group.value?.predicates[index]
  if (!predicate) return null
  const hit = props.diagnostics.find(
    (d) =>
      d.predicate &&
      d.predicate.questionId === predicate.questionId &&
      (d.kind !== 'future-reference' || true),
  )
  return hit ? hit.message : null
}

function isFutureQuestion(questionId: string): boolean {
  return questions.value.findIndex((q) => q.id === questionId) >= props.ownerIndex
}

const unreachable = computed(() => props.diagnostics.find((d) => d.kind === 'unreachable') ?? null)

const nearSteps = computed(() => {
  if (!unreachable.value?.nearPath) return []
  return toPathSteps(store.state.exercise, unreachable.value.nearPath)
})

const witnessSteps = computed(() => {
  // 可达但含后续引用时，给出一条能让条件成立的完整答题路径
  if (!group.value || unreachable.value) return []
  const { paths } = enumerateAnswerPaths(store.state.exercise)
  const hit = paths.find((answers) => evalConditionGroup(group.value, answers))
  return hit ? toPathSteps(store.state.exercise, hit) : []
})

const blockedSteps = computed(() =>
  (unreachable.value?.blockedPredicates ?? []).map((p) => describePredicate(store.state.exercise, p)),
)

const hasFutureReference = computed(() => props.diagnostics.some((d) => d.kind === 'future-reference'))

/** 整体级别的诊断（不可达 / 无具体谓词的悬空引用），谓词级提示已内联到每行 */
const boxDiagnostics = computed(() =>
  props.diagnostics.filter((d) => d.predicate === null || d.kind === 'unreachable'),
)
</script>

<template>
  <div class="condition-editor">
    <div class="condition-header">
      <label class="switch">
        <input type="checkbox" :checked="!!group" @change="toggleEnabled" />
        <span>启用显示条件</span>
      </label>
      <div v-if="group" class="conjunction">
        <button
          type="button"
          :class="{ active: group.conjunction === 'all' }"
          @click="setConjunction('all')"
        >
          全满足（且）
        </button>
        <button
          type="button"
          :class="{ active: group.conjunction === 'any' }"
          @click="setConjunction('any')"
        >
          满足其一（或）
        </button>
      </div>
    </div>

    <div v-if="group" class="predicate-list">
      <div v-for="(predicate, index) in group.predicates" :key="index" class="predicate">
        <select
          :value="predicate.questionId"
          :class="{ 'future-ref': isFutureQuestion(predicate.questionId) }"
          @change="updatePredicate(index, { questionId: ($event.target as HTMLSelectElement).value, optionIds: [] })"
        >
          <option v-for="(q, qi) in questions" :key="q.id" :value="q.id">
            第{{ qi + 1 }}题：{{ q.title }}
          </option>
        </select>
        <span class="predicate-op">选了</span>
        <select
          multiple
          :value="predicate.optionIds"
          @change="
            updatePredicate(index, {
              optionIds: Array.from(($event.target as HTMLSelectElement).selectedOptions).map((o) => o.value),
            })
          "
        >
          <option
            v-for="o in questions.find((q) => q.id === predicate.questionId)?.options ?? []"
            :key="o.id"
            :value="o.id"
          >
            {{ o.text }}
          </option>
        </select>
        <button type="button" class="icon-btn danger" title="删除谓词" @click="removePredicate(index)">✕</button>
        <span v-if="isFutureQuestion(predicate.questionId)" class="badge warn" title="作答时该题尚未出现">
          引用后续问题
        </span>
        <p v-if="predicateDiagnostic(index)" class="diag-inline">{{ predicateDiagnostic(index) }}</p>
      </div>
      <button type="button" class="ghost" @click="addPredicate">+ 添加条件</button>
    </div>

    <div v-for="d in boxDiagnostics" :key="d.kind" class="diag-box" :class="d.kind">
      <strong>
        {{ d.kind === 'unreachable' ? '永远到不了' : d.kind === 'future-reference' ? '后续引用' : '引用问题' }}
      </strong>
      <p>{{ d.message }}</p>
    </div>

    <div v-if="unreachable" class="witness">
      <p class="witness-title">最接近的一条答题路径（仍有条件被挡住）：</p>
      <ol>
        <li v-for="step in nearSteps" :key="step.questionId">
          第{{ step.questionIndex + 1 }}题「{{ step.questionTitle }}」：
          <template v-if="step.empty"><em>留空（多选未选）</em></template>
          <template v-else>{{ step.selectedOptionTexts.join('、') }}</template>
        </li>
      </ol>
      <p v-if="blockedSteps.length" class="blocked">被挡住的条件：{{ blockedSteps.join('；') }}</p>
    </div>

    <div v-else-if="hasFutureReference && witnessSteps.length" class="witness ok">
      <p class="witness-title">一条能让该条件成立的答题路径（注意它依赖了后面的题目）：</p>
      <ol>
        <li v-for="step in witnessSteps" :key="step.questionId">
          第{{ step.questionIndex + 1 }}题「{{ step.questionTitle }}」：
          <template v-if="step.empty"><em>留空</em></template>
          <template v-else>{{ step.selectedOptionTexts.join('、') }}</template>
        </li>
      </ol>
    </div>
  </div>
</template>
