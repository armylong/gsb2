<script setup lang="ts">
import { computed } from 'vue'
import Glyph from '../Glyph.vue'
import StateReadout from '../StateReadout.vue'
import { useInteraction } from '../../composables/useInteraction'
import type { MarkerDef } from '../../data/course'

const props = defineProps<{
  def: MarkerDef
  checked: boolean
}>()

const emit = defineEmits<{
  toggle: [id: string]
}>()

const { root, focused, hovered, handlers } = useInteraction()

const probeBox = computed(() => {
  if (props.def.id === 'vue') return 'marker-vue-box'
  if (props.def.id === 'core') return 'marker-core-box'
  return undefined
})
</script>

<template>
  <div ref="root" class="marker-chip-wrap" v-bind="handlers">
    <label
      class="marker"
      :class="{ 'is-checked': checked, 'is-disabled': def.disabled }"
    >
      <input
        type="checkbox"
        class="marker-input"
        :checked="checked"
        :disabled="def.disabled"
        :data-focus-key="`marker-${def.id}`"
        @change="emit('toggle', def.id)"
      />
      <span class="marker-box" :data-probe="probeBox || undefined" aria-hidden="true">
        <Glyph v-if="checked" name="check" :stroke-width="3.6" class="marker-check" />
        <Glyph v-else-if="def.disabled" name="minus" :stroke-width="3.2" class="marker-minus" />
      </span>
      <span class="marker-text">
        <span class="marker-label">{{ def.label }}</span>
        <span class="marker-hint">{{ def.hint }}</span>
      </span>
      <span v-if="def.disabled" class="state-tag state-tag--disabled marker-tag">不可用</span>
    </label>
    <StateReadout
      v-if="def.id === 'vue'"
      class="marker-readout"
      :value-text="checked ? '已选' : '未选'"
      :value-active="checked"
      :disabled="def.disabled"
      :focused="focused"
      :hovered="hovered"
    />
  </div>
</template>
