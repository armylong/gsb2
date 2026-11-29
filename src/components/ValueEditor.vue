<script setup lang="ts">
import { computed } from 'vue'
import { parseColor, toHex6 } from '../theme/color'
import type { TokenValue } from '../theme/resolve'

const props = withDefaults(
  defineProps<{
    modelValue: TokenValue | null
    allowInherit?: boolean
    tokens: string[]
  }>(),
  { allowInherit: false },
)

const emit = defineEmits<{ 'update:modelValue': [TokenValue | null] }>()

type Kind = 'inherit' | 'color' | 'ref'

const kind = computed<Kind>({
  get: () => (props.modelValue === null ? 'inherit' : props.modelValue.kind),
  set: (k: Kind) => {
    if (k === 'inherit') emit('update:modelValue', null)
    else if (k === 'color') emit('update:modelValue', { kind: 'color', color: '#888888' })
    else emit('update:modelValue', { kind: 'ref', ref: props.tokens[0] ?? '' })
  },
})

const colorText = computed({
  get: () => (props.modelValue?.kind === 'color' ? props.modelValue.color : ''),
  set: (v: string) => emit('update:modelValue', { kind: 'color', color: v }),
})

const pickerValue = computed(() => {
  if (props.modelValue?.kind !== 'color') return '#888888'
  const c = parseColor(props.modelValue.color)
  return c ? toHex6(c) : '#888888'
})

const refName = computed({
  get: () => (props.modelValue?.kind === 'ref' ? props.modelValue.ref : ''),
  set: (v: string) => emit('update:modelValue', { kind: 'ref', ref: v }),
})

function onPicker(e: Event): void {
  emit('update:modelValue', { kind: 'color', color: (e.target as HTMLInputElement).value })
}
</script>

<template>
  <div class="value-editor">
    <select v-model="kind" class="kind-select">
      <option v-if="allowInherit" value="inherit">继承</option>
      <option value="color">颜色</option>
      <option value="ref">引用</option>
    </select>
    <template v-if="kind === 'color'">
      <input type="color" :value="pickerValue" @input="onPicker" />
      <input
        class="color-text"
        type="text"
        :value="colorText"
        placeholder="#rrggbb 或 rgba(...)"
        @change="colorText = ($event.target as HTMLInputElement).value"
      />
    </template>
    <select v-else-if="kind === 'ref'" v-model="refName" class="ref-select">
      <option v-for="t in tokens" :key="t" :value="t">@{{ t }}</option>
    </select>
    <span v-else class="inherit-hint">跟随上一层</span>
  </div>
</template>

<style scoped>
.value-editor {
  display: flex;
  align-items: center;
  gap: 6px;
}
.kind-select,
.ref-select {
  font-size: 12px;
  padding: 2px 4px;
}
input[type='color'] {
  width: 28px;
  height: 24px;
  padding: 0;
  border: 1px solid #ccc;
  border-radius: 4px;
  background: none;
}
.color-text {
  width: 150px;
  font-size: 12px;
  font-family: ui-monospace, monospace;
  padding: 3px 6px;
  border: 1px solid #ccc;
  border-radius: 4px;
}
.inherit-hint {
  font-size: 12px;
  color: #999;
}
</style>
