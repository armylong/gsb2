<script setup lang="ts">
import { computed } from 'vue'
import type { Panel } from '../lib/imposition'

const props = defineProps<{
  panel: Panel
  picked?: boolean
}>()

const isBlank = computed(() => props.panel.ref.blank)
</script>

<template>
  <div
    class="panel"
    :class="{ blank: isBlank, picked }"
    :data-page="panel.ref.page ?? 'blank'"
  >
    <span class="gutter-bar" :class="panel.gutterEdge" title="靠中缝的一边" />
    <span class="slot-tag">槽位 {{ panel.ref.slot }}</span>
    <div
      class="orient"
      :style="{ transform: `rotate(${panel.orientationDeg}deg)` }"
      :title="`朝向箭头(${panel.orientationDeg}°)`"
    >
      <svg width="26" height="26" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M12 3 L18 11 H14.5 V21 H9.5 V11 H6 Z"
          :fill="isBlank ? '#9aa1af' : '#4338ca'"
        />
      </svg>
    </div>
    <div class="pageno">{{ isBlank ? '空白' : panel.ref.page }}</div>
    <span v-if="isBlank" class="blank-label">{{ panel.ref.label }}</span>
    <span class="gutter-tag" :class="panel.gutterEdge">
      中缝在{{ panel.gutterEdge === 'left' ? '左' : '右' }}
    </span>
  </div>
</template>
