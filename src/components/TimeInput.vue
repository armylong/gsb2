<script setup lang="ts">
import { ref, watch } from 'vue'
import { formatTime, parseTime } from '../lib/time'

const props = withDefaults(
  defineProps<{
    modelValue: number | null
    placeholder?: string
    disabled?: boolean
    ariaLabel?: string
  }>(),
  { placeholder: 'HH:MM:SS', disabled: false, ariaLabel: '时间输入' },
)

const emit = defineEmits<{ commit: [value: number | null] }>()

const text = ref(props.modelValue === null ? '' : formatTime(props.modelValue, 0))
const invalid = ref(false)

watch(
  () => props.modelValue,
  (v) => {
    text.value = v === null ? '' : formatTime(v, 0)
    invalid.value = false
  },
)

function commit(): void {
  const raw = text.value.trim()
  if (raw === '') {
    invalid.value = false
    if (props.modelValue !== null) emit('commit', null)
    return
  }
  const v = parseTime(raw)
  if (v === null) {
    invalid.value = true
    return
  }
  invalid.value = false
  text.value = formatTime(v, 0)
  if (v !== props.modelValue) emit('commit', v)
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Enter') {
    commit()
    ;(e.target as HTMLInputElement).blur()
  } else if (e.key === 'Escape') {
    text.value = props.modelValue === null ? '' : formatTime(props.modelValue, 0)
    invalid.value = false
    ;(e.target as HTMLInputElement).blur()
  }
}
</script>

<template>
  <input
    v-model="text"
    class="time-input tnum"
    :class="{ invalid }"
    type="text"
    inputmode="numeric"
    :placeholder="placeholder"
    :disabled="disabled"
    :aria-label="ariaLabel"
    :aria-invalid="invalid"
    :title="invalid ? '时间格式应为 HH:MM:SS（如 09:05:30）或秒数' : '格式 HH:MM:SS'"
    @blur="commit"
    @keydown="onKeydown"
    @input="invalid = false"
  />
</template>
