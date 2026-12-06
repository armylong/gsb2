<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{
    label: string
    unit?: string
    modelValue: number
    min: number
    max: number
    step?: number
    accent?: string
    digits?: number
    /** 数字输入框允许的范围（可宽于滑块） */
    numMin?: number
    numMax?: number
    hint?: string
  }>(),
  { unit: '', step: 0.01, accent: '#38bdf8', digits: 2 },
)

const emit = defineEmits<{ (e: 'update:modelValue', v: number): void }>()

const sliderValue = computed(() => Math.min(props.max, Math.max(props.min, props.modelValue)))
const fillPct = computed(() => {
  const span = props.max - props.min
  if (span <= 0) return 0
  return ((sliderValue.value - props.min) / span) * 100
})
const display = computed(() => {
  if (!Number.isFinite(props.modelValue)) return ''
  return String(Number(props.modelValue.toFixed(props.digits)))
})

function onRange(e: Event): void {
  emit('update:modelValue', Number((e.target as HTMLInputElement).value))
}

function onNumber(e: Event): void {
  const input = e.target as HTMLInputElement
  const v = Number(input.value)
  if (Number.isFinite(v)) emit('update:modelValue', v)
}
</script>

<template>
  <div class="slider-row" :style="{ '--accent': accent }">
    <div class="slider-head">
      <label class="slider-label" :title="hint">{{ label }}</label>
      <div class="num-field">
        <input
          class="num-input"
          type="number"
          :value="display"
          :min="numMin ?? min"
          :max="numMax ?? max"
          step="any"
          @change="onNumber"
        />
        <span v-if="unit" class="num-unit">{{ unit }}</span>
      </div>
    </div>
    <input
      class="range"
      type="range"
      :min="min"
      :max="max"
      :step="step"
      :value="sliderValue"
      :style="{ '--fill': fillPct + '%' }"
      :aria-label="label"
      @input="onRange"
    />
  </div>
</template>

<style scoped>
.slider-row {
  padding: 7px 0 9px;
}
.slider-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 5px;
}
.slider-label {
  font-size: 12.5px;
  color: var(--ink-2);
  letter-spacing: 0.02em;
}
.num-field {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  background: var(--field);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 1px 6px 1px 4px;
  transition: border-color 0.15s;
}
.num-field:focus-within {
  border-color: var(--accent);
}
.num-input {
  width: 64px;
  background: transparent;
  border: none;
  outline: none;
  color: var(--ink-1);
  font-family: var(--mono);
  font-size: 12.5px;
  text-align: right;
  padding: 2px 0;
  -moz-appearance: textfield;
  appearance: textfield;
}
.num-input::-webkit-outer-spin-button,
.num-input::-webkit-inner-spin-button {
  -webkit-appearance: none;
  margin: 0;
}
.num-unit {
  font-size: 11px;
  color: var(--ink-3);
  font-family: var(--mono);
}
.range {
  -webkit-appearance: none;
  appearance: none;
  width: 100%;
  height: 18px;
  background: transparent;
  cursor: pointer;
  margin: 0;
}
.range::-webkit-slider-runnable-track {
  height: 4px;
  border-radius: 2px;
  background: linear-gradient(to right, var(--accent) 0%, var(--accent) var(--fill, 50%), rgba(148, 163, 184, 0.22) var(--fill, 50%), rgba(148, 163, 184, 0.22) 100%);
}
.range::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 14px;
  height: 14px;
  margin-top: -5px;
  border-radius: 50%;
  background: #e8f0fb;
  border: 2.5px solid var(--accent);
  box-shadow: 0 1px 5px rgba(0, 0, 0, 0.5);
  transition: transform 0.1s;
}
.range::-webkit-slider-thumb:hover {
  transform: scale(1.15);
}
.range::-moz-range-track {
  height: 4px;
  border-radius: 2px;
  background: rgba(148, 163, 184, 0.22);
}
.range::-moz-range-progress {
  height: 4px;
  border-radius: 2px;
  background: var(--accent);
}
.range::-moz-range-thumb {
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: #e8f0fb;
  border: 2.5px solid var(--accent);
}
</style>
