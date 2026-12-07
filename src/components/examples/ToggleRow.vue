<script setup lang="ts">
import SwitchButton from '../SwitchButton.vue'
import StateReadout from '../StateReadout.vue'
import { useInteraction } from '../../composables/useInteraction'

const props = withDefaults(
  defineProps<{
    checked: boolean
    disabled?: boolean
    label: string
    description: string
    focusKey: string
    trackProbe?: string
    statusProbe?: string
    onUpdate?: (value: boolean) => void
  }>(),
  { disabled: false, onUpdate: () => {} },
)

const { root, focused, hovered, handlers } = useInteraction()
</script>

<template>
  <div ref="root" class="switch-row" v-bind="handlers">
    <div class="switch-row-text">
      <div class="switch-row-heading">
        <span class="switch-row-label">{{ label }}</span>
        <span v-if="props.disabled" class="state-tag state-tag--disabled">不可用</span>
      </div>
      <p class="switch-row-desc">{{ description }}</p>
      <p class="status-text" :data-probe="statusProbe || undefined">
        <span class="status-dot" :class="{ 'is-on': checked }" aria-hidden="true"></span>
        <strong>{{ checked ? '已开启' : '已关闭' }}</strong>
        <span class="status-explain">（开关{{ checked ? '处于开位，对勾与旋钮右移' : '处于关位，旋钮在左且无对勾' }}）</span>
      </p>
    </div>
    <SwitchButton
      :checked="checked"
      :disabled="disabled"
      :label="label"
      :track-probe="trackProbe"
      :data-focus-key="focusKey"
      @update:checked="props.onUpdate"
    />
    <StateReadout
      class="switch-readout"
      :value-text="checked ? '开' : '关'"
      :value-active="checked"
      :disabled="disabled"
      :focused="focused"
      :hovered="hovered"
    />
  </div>
</template>
