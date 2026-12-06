<script lang="ts">
export interface LegendItem {
  color: string
  label: string
  dash?: boolean
  marker?: 'dot' | 'diamond' | 'cross' | 'triangle'
}
</script>

<script setup lang="ts">
defineProps<{ items: LegendItem[] }>()
</script>

<template>
  <ul class="legend">
    <li v-for="(it, i) in items" :key="i" class="legend-item">
      <svg width="24" height="12" viewBox="0 0 24 12" class="swatch" aria-hidden="true">
        <line
          v-if="!it.marker"
          x1="1"
          y1="6"
          x2="23"
          y2="6"
          :stroke="it.color"
          :stroke-width="2.6"
          stroke-linecap="round"
          :stroke-dasharray="it.dash ? '5 3.5' : undefined"
        />
        <circle v-if="it.marker === 'dot'" cx="12" cy="6" r="3.4" :fill="it.color" />
        <rect
          v-else-if="it.marker === 'diamond'"
          x="8.5"
          y="2.5"
          width="7"
          height="7"
          :stroke="it.color"
          stroke-width="1.6"
          fill="rgba(11,18,32,0.6)"
          transform="rotate(45 12 6)"
        />
        <path v-else-if="it.marker === 'cross'" d="M8.5 2.5 L15.5 9.5 M15.5 2.5 L8.5 9.5" :stroke="it.color" stroke-width="2.2" stroke-linecap="round" />
        <path v-else-if="it.marker === 'triangle'" d="M12 2 L16 9.5 L8 9.5 Z" :fill="it.color" :stroke="it.color" stroke-width="1.2" />
      </svg>
      <span>{{ it.label }}</span>
    </li>
  </ul>
</template>

<style scoped>
.legend {
  list-style: none;
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  margin: 0;
  padding: 0;
}
.legend-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--ink-2);
  white-space: nowrap;
}
.swatch {
  flex: none;
}
</style>
