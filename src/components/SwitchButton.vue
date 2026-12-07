<script setup lang="ts">
/**
 * 纯展示的二态开关（role="switch"）。
 * 状态完全由 props 驱动；点击通过 update:checked 抛出，键盘由原生 button 支持。
 * data-focus-key 等属性通过 fallthrough 落到根 button；
 * trackProbe 显式放到轨道 span，供指标面板采集 computed style。
 */
import Glyph from './Glyph.vue'

withDefaults(
  defineProps<{
    checked: boolean
    disabled?: boolean
    label: string
    size?: 'md' | 'sm'
    trackProbe?: string
  }>(),
  { disabled: false, size: 'md', trackProbe: undefined },
)

const emit = defineEmits<{
  'update:checked': [value: boolean]
}>()
</script>

<template>
  <button
    type="button"
    role="switch"
    class="switch"
    :class="[`switch--${size}`, { 'is-checked': checked, 'is-disabled': disabled }]"
    :aria-checked="checked"
    :aria-label="label"
    :disabled="disabled"
    @click="emit('update:checked', !checked)"
  >
    <span class="switch-track" :data-probe="trackProbe || undefined" aria-hidden="true">
      <span class="switch-knob">
        <Glyph v-if="checked" name="check" :stroke-width="3.4" class="switch-knob-icon" />
      </span>
    </span>
  </button>
</template>
