<script setup lang="ts">
import { ref, watch } from 'vue'

const props = withDefaults(
  defineProps<{
    modelValue: number
    label?: string
    step?: number
    min?: number
    max?: number
    suffix?: string
    disabled?: boolean
    align?: 'left' | 'right'
  }>(),
  { step: 1, align: 'right' },
)

const emit = defineEmits<{ (e: 'commit', value: number): void }>()

const text = ref(String(Math.round(props.modelValue * 100) / 100))
const focused = ref(false)
const inputEl = ref<HTMLInputElement | null>(null)

watch(
  () => props.modelValue,
  (v) => {
    if (!focused.value) text.value = String(Math.round(v * 100) / 100)
  },
)

function commit(): void {
  const n = Number.parseFloat(text.value)
  if (Number.isFinite(n)) {
    let v = n
    if (props.min !== undefined) v = Math.max(props.min, v)
    if (props.max !== undefined) v = Math.min(props.max, v)
    text.value = String(Math.round(v * 100) / 100)
    if (Math.abs(v - props.modelValue) > 1e-9) emit('commit', v)
  } else {
    text.value = String(Math.round(props.modelValue * 100) / 100)
  }
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Enter') {
    commit()
    inputEl.value?.blur()
  } else if (e.key === 'Escape') {
    text.value = String(Math.round(props.modelValue * 100) / 100)
    inputEl.value?.blur()
  }
}
</script>

<template>
  <label class="num-field" :class="{ disabled }">
    <span v-if="label" class="num-label">{{ label }}</span>
    <span class="num-input-wrap">
      <input
        ref="inputEl"
        class="num-input"
        :class="align"
        type="number"
        :step="step"
        :min="min"
        :max="max"
        :disabled="disabled"
        v-model="text"
        @focus="focused = true"
        @blur="focused = false; commit()"
        @keydown="onKeydown"
      />
      <span v-if="suffix" class="num-suffix">{{ suffix }}</span>
    </span>
  </label>
</template>

<style scoped>
.num-field {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  color: #475569;
}
.num-label {
  white-space: nowrap;
}
.num-input-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex: 1;
}
.num-input {
  width: 100%;
  min-width: 0;
  border: 1px solid #cbd5e1;
  border-radius: 7px;
  padding: 5px 8px;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  color: #0f172a;
  background: #fff;
  outline: none;
  transition: border-color 0.15s, box-shadow 0.15s;
}
.num-input.right {
  text-align: right;
}
.num-input:focus {
  border-color: #2563eb;
  box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.14);
}
.num-input:disabled {
  background: #f1f5f9;
  color: #94a3b8;
}
.num-suffix {
  position: absolute;
  right: 8px;
  font-size: 11px;
  color: #94a3b8;
  pointer-events: none;
}
.num-input:has(+ .num-suffix) {
  padding-right: 22px;
}
</style>
