<script setup lang="ts">
// 数字填写框：本地编辑、失焦/回车时提交一次（保证一次编辑 = 一条撤销历史），
// 输入过程中通过 live 事件把实时数值抛给父组件做「哪项会跟着动」的预览。
import { ref, watch } from 'vue'

const props = withDefaults(
  defineProps<{
    modelValue: number
    step?: number
    min?: number
    max?: number
    disabled?: boolean
    autoDerived?: boolean
    ariaLabel?: string
  }>(),
  { step: 1, min: 0, max: 99999, disabled: false, autoDerived: false, ariaLabel: '' },
)

const emit = defineEmits<{
  commit: [value: number]
  live: [value: number | null]
}>()

const text = ref(String(props.modelValue))
const inputEl = ref<HTMLInputElement | null>(null)

watch(
  () => props.modelValue,
  (v) => {
    if (document.activeElement !== inputEl.value) text.value = String(v)
  },
)

function onInput(e: Event) {
  const v = (e.target as HTMLInputElement).value
  text.value = v
  const n = Number(v)
  emit('live', v.trim() === '' || !Number.isFinite(n) ? null : n)
}

function commit() {
  const n = Number(text.value)
  if (text.value.trim() === '' || !Number.isFinite(n)) {
    text.value = String(props.modelValue)
    emit('live', null)
    return
  }
  const clamped = Math.min(props.max, Math.max(props.min, n))
  text.value = String(clamped)
  emit('live', null)
  if (clamped !== props.modelValue) emit('commit', clamped)
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter') {
    ;(e.target as HTMLInputElement).blur()
  }
  if (e.key === 'Escape') {
    text.value = String(props.modelValue)
    ;(e.target as HTMLInputElement).blur()
  }
}
</script>

<template>
  <input
    ref="inputEl"
    class="num-input"
    :class="{ 'auto-derived': autoDerived }"
    type="number"
    :value="text"
    :step="step"
    :min="min"
    :max="max"
    :disabled="disabled"
    :aria-label="ariaLabel"
    :readonly="autoDerived"
    @input="onInput"
    @blur="commit"
    @keydown="onKeydown"
  />
</template>
