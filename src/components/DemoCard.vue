<script setup lang="ts">
import { computed, ref } from 'vue'
import { useLayer } from '../useLayer'
import type { PanelStore } from '../panelStore'

const props = defineProps<{ store: PanelStore; name: string }>()

const cardEl = ref<HTMLElement | null>(null)
useLayer(cardEl, 'card', props.name, props.store)

const mark = computed(() => props.store.state.clickMarks[props.name])
const opens = computed(() => props.store.state.openCounts[props.name] ?? 0)
</script>

<template>
  <div class="card" ref="cardEl" :data-card="name" data-layer="card">
    <span class="card-title">{{ name }}</span>
    <slot />
    <span
      v-if="mark"
      class="click-marker"
      :style="{ left: mark.x + 'px', top: mark.y + 'px' }"
      title="上次指针点击位置"
    ></span>
    <span v-if="opens" class="open-badge">被连带打开 ×{{ opens }}</span>
  </div>
</template>
