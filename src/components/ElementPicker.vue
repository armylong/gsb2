<script setup lang="ts">
import type { LayerMeta } from '../lab/types'

defineProps<{
  metas: LayerMeta[]
  selectedId: string
}>()

const emit = defineEmits<{
  (e: 'select', id: string): void
}>()
</script>

<template>
  <div class="pick-chips" role="group" aria-label="选择样例元素">
    <button
      v-for="m in metas"
      :key="m.id"
      type="button"
      class="pick-chip"
      :class="{ on: selectedId === m.id }"
      :style="{ '--chip': `var(--accent-${m.accent})` }"
      @click="emit('select', m.id)"
    >
      <i class="pd" :style="{ background: `var(--accent-${m.accent})` }"></i>
      {{ m.name }}
    </button>
  </div>
</template>
