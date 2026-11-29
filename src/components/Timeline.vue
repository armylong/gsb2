<script setup lang="ts">
import { computed } from 'vue'
import { store } from '../store'
import { recordColor } from '../groupColors'
import { fmtTime } from '../types'

const MIN_PER_HOUR = 60
const PX_PER_MIN = 2
const LEFT = 70
const ROW_H = 30

const maxMin = computed(() => Math.max(360, ...store.records.map((r) => r.endMin)) + 20)
const width = computed(() => LEFT + maxMin.value * PX_PER_MIN + 20)
const height = computed(() => 40 + store.records.length * ROW_H + 10)

const hours = computed(() => {
  const out: number[] = []
  for (let m = 0; m <= maxMin.value; m += MIN_PER_HOUR) out.push(m)
  return out
})

function x(min: number): number {
  return LEFT + min * PX_PER_MIN
}

function onBarClick(id: string) {
  const i = store.selectedIds.indexOf(id)
  if (i >= 0) store.selectedIds.splice(i, 1)
  else store.selectedIds.push(id)
}
</script>

<template>
  <div class="panel">
    <h3>时间线（时段以原记录为准，数量保留估算范围）</h3>
    <svg :viewBox="`0 0 ${width} ${height}`" class="tl">
      <g v-for="h in hours" :key="h">
        <line :x1="x(h)" :y1="30" :x2="x(h)" :y2="height - 10" stroke="#e5e7eb" />
        <text :x="x(h)" :y="20" text-anchor="middle" class="tick">{{ fmtTime(h) }}</text>
      </g>
      <g v-for="(r, i) in store.records" :key="r.id">
        <text :x="LEFT - 8" :y="40 + i * ROW_H + ROW_H / 2 + 4" text-anchor="end" class="rid">{{ r.id }}</text>
        <rect
          :x="x(r.startMin)" :y="40 + i * ROW_H + 6" :width="(r.endMin - r.startMin) * PX_PER_MIN" :height="ROW_H - 12"
          rx="6" :fill="recordColor(r.id)"
          :opacity="store.highlightId && store.highlightId !== r.id ? 0.35 : 0.9"
          :stroke="store.selectedIds.includes(r.id) ? '#f59e0b' : store.statFocusIds.includes(r.id) ? '#111827' : 'none'"
          :stroke-width="3"
          class="bar"
          @click="onBarClick(r.id)"
          @mouseenter="store.highlightId = r.id"
          @mouseleave="store.highlightId = null"
        />
        <text :x="x(r.endMin) + 6" :y="40 + i * ROW_H + ROW_H / 2 + 4" class="cnt">{{ r.countMin }}–{{ r.countMax }} 只</text>
      </g>
    </svg>
  </div>
</template>

<style scoped>
.panel { background: #fff; border: 1px solid #e5e7eb; border-radius: 10px; padding: 12px; overflow-x: auto; }
h3 { margin: 0 0 8px; font-size: 14px; }
.tl { min-width: 100%; height: auto; }
.tick { font-size: 11px; fill: #9ca3af; }
.rid { font-size: 12px; fill: #374151; font-weight: 600; }
.cnt { font-size: 11px; fill: #6b7280; }
.bar { cursor: pointer; }
</style>
