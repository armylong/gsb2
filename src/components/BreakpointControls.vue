<script setup lang="ts">
import { computed } from 'vue'
import type { Breakpoints } from '../types'

const props = defineProps<{ modelValue: Breakpoints }>()
const emit = defineEmits<{ 'update:modelValue': [v: Breakpoints] }>()

const MIN = 240
const MAX = 1100
const GAP = 40

const b1 = computed({
  get: () => props.modelValue.b1,
  set: (v: number) => {
    const next = Math.min(Math.max(MIN, Math.round(v)), props.modelValue.b2 - GAP)
    emit('update:modelValue', { ...props.modelValue, b1: next })
  },
})
const b2 = computed({
  get: () => props.modelValue.b2,
  set: (v: number) => {
    const next = Math.max(Math.min(MAX, Math.round(v)), props.modelValue.b1 + GAP)
    emit('update:modelValue', { ...props.modelValue, b2: next })
  },
})
</script>

<template>
  <div class="bp">
    <div class="bp__row">
      <label class="bp__field">
        <span class="bp__name">
          <i class="bp__dot bp__dot--comfy"></i>紧凑 → 舒适 边界 b₁
        </span>
        <span class="bp__input">
          <input v-model.number="b1" type="number" :min="MIN" :max="b2 - GAP" step="2" />
          <em>px</em>
        </span>
        <input v-model.number="b1" class="bp__range" type="range" :min="MIN" :max="b2 - GAP" step="2" />
      </label>
      <label class="bp__field">
        <span class="bp__name">
          <i class="bp__dot bp__dot--wide"></i>舒适 → 宽版 边界 b₂
        </span>
        <span class="bp__input">
          <input v-model.number="b2" type="number" :min="b1 + GAP" :max="MAX" step="2" />
          <em>px</em>
        </span>
        <input v-model.number="b2" class="bp__range" type="range" :min="b1 + GAP" :max="MAX" step="2" />
      </label>
    </div>
    <p class="bp__hint">
      边界按“≥”命中：宽度恰好等于 b₁ / b₂ 时进入更高一档（两档之间至少保留 {{ GAP }}px）。
    </p>
  </div>
</template>

<style scoped>
.bp {
  border: 1px solid #d8deea;
  border-radius: 12px;
  padding: 10px 14px;
  background: #fbfcfe;
}
.bp__row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 18px;
}
.bp__field {
  display: grid;
  grid-template-columns: minmax(150px, 1fr) auto;
  align-items: center;
  gap: 6px 12px;
  font-size: 13px;
}
.bp__name {
  display: flex;
  align-items: center;
  gap: 7px;
  font-weight: 700;
  color: #2b3445;
}
.bp__dot {
  width: 10px;
  height: 10px;
  border-radius: 3px;
  display: inline-block;
}
.bp__dot--comfy { background: #2f9e6e; }
.bp__dot--wide { background: #7048e8; }
.bp__input {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.bp__input input {
  width: 76px;
  padding: 4px 8px;
  font: inherit;
  border: 1px solid #c2cad8;
  border-radius: 8px;
  text-align: right;
}
.bp__input em {
  font-style: normal;
  color: #626b7d;
  font-size: 12px;
}
.bp__range {
  grid-column: 1 / -1;
  width: 100%;
  accent-color: #2f6fed;
}
.bp__hint {
  margin: 8px 0 0;
  font-size: 12px;
  color: #626b7d;
}
@media (max-width: 860px) {
  .bp__row { grid-template-columns: 1fr; }
}
</style>
