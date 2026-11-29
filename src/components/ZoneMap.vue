<script setup lang="ts">
import { computed } from 'vue'
import { store } from '../store'
import { recordColor } from '../groupColors'
import { pairKey } from '../types'

const ex = computed(() => store.exercise)

const edges = computed(() => {
  const out: { a: (typeof ex.value.zones)[0]; b: (typeof ex.value.zones)[0]; min: number }[] = []
  for (const [key, min] of Object.entries(ex.value.travelMin)) {
    const [za, zb] = key.split('|')
    const a = ex.value.zones.find((z) => z.id === za)
    const b = ex.value.zones.find((z) => z.id === zb)
    if (a && b) out.push({ a, b, min })
  }
  return out
})

// 每个片区内的记录点：围绕片区中心错位排布
const dots = computed(() => {
  const byZone = new Map<string, number>()
  return store.records.map((r) => {
    const z = ex.value.zones.find((z) => z.id === r.zoneId)!
    const i = byZone.get(r.zoneId) ?? 0
    byZone.set(r.zoneId, i + 1)
    const angle = (i / 6) * Math.PI * 2
    const radius = 9 + Math.floor(i / 6) * 6
    return {
      rec: r,
      cx: z.x * 8 + Math.cos(angle) * radius * 2.2,
      cy: z.y * 5.4 + Math.sin(angle) * radius * 1.6,
    }
  })
})

function zoneUsed(zoneId: string): boolean {
  return store.records.some((r) => r.zoneId === zoneId)
}

// 高亮记录所在的"已确认独立"对，用来在图上画叉线
const independentLines = computed(() => {
  const lines: { x1: number; y1: number; x2: number; y2: number }[] = []
  for (const k of store.independentPairs) {
    const [a, b] = k.split('|')
    const da = dots.value.find((d) => d.rec.id === a)
    const db = dots.value.find((d) => d.rec.id === b)
    if (da && db) lines.push({ x1: da.cx, y1: da.cy, x2: db.cx, y2: db.cy })
  }
  return lines
})

function onDotClick(id: string) {
  const i = store.selectedIds.indexOf(id)
  if (i >= 0) store.selectedIds.splice(i, 1)
  else store.selectedIds.push(id)
}
</script>

<template>
  <div class="panel">
    <h3>片区平面图（边上数字 = 最短飞行分钟）</h3>
    <svg viewBox="0 0 800 560" class="map">
      <g v-for="e in edges" :key="pairKey(e.a.id, e.b.id)">
        <line :x1="e.a.x * 8" :y1="e.a.y * 5.4" :x2="e.b.x * 8" :y2="e.b.y * 5.4" stroke="#d1d5db" stroke-width="1.5" />
        <text :x="(e.a.x + e.b.x) * 4" :y="(e.a.y + e.b.y) * 2.7 - 4" class="edge-label">{{ e.min }}′</text>
      </g>
      <g v-for="z in ex.zones" :key="z.id">
        <rect
          :x="z.x * 8 - 52" :y="z.y * 5.4 - 22" width="104" height="44" rx="10"
          :fill="zoneUsed(z.id) ? '#eff6ff' : '#f9fafb'"
          :stroke="zoneUsed(z.id) ? '#93c5fd' : '#e5e7eb'" stroke-width="1.5"
        />
        <text :x="z.x * 8" :y="z.y * 5.4 + 4" text-anchor="middle" class="zone-name">{{ z.name }}</text>
      </g>
      <g v-for="l in independentLines" :key="`${l.x1}-${l.x2}`">
        <line :x1="l.x1" :y1="l.y1" :x2="l.x2" :y2="l.y2" stroke="#b91c1c" stroke-width="1.5" stroke-dasharray="5 4" />
      </g>
      <g v-for="d in dots" :key="d.rec.id">
        <circle
          :cx="d.cx" :cy="d.cy" r="11"
          :fill="recordColor(d.rec.id)"
          :stroke="store.highlightId === d.rec.id || store.statFocusIds.includes(d.rec.id) ? '#111827' : store.selectedIds.includes(d.rec.id) ? '#f59e0b' : '#fff'"
          :stroke-width="store.highlightId === d.rec.id || store.selectedIds.includes(d.rec.id) || store.statFocusIds.includes(d.rec.id) ? 3 : 1.5"
          class="dot"
          @click="onDotClick(d.rec.id)"
          @mouseenter="store.highlightId = d.rec.id"
          @mouseleave="store.highlightId = null"
        />
        <text :x="d.cx" :y="d.cy + 3.5" text-anchor="middle" class="dot-label" pointer-events="none">{{ d.rec.id.replace('R-', '') }}</text>
      </g>
    </svg>
    <p class="hint">点击圆点勾选/取消记录；红色虚线 = 已确认相互独立的一对。</p>
  </div>
</template>

<style scoped>
.panel { background: #fff; border: 1px solid #e5e7eb; border-radius: 10px; padding: 12px; }
h3 { margin: 0 0 8px; font-size: 14px; }
.map { width: 100%; height: auto; background: #fcfcfd; border-radius: 8px; }
.zone-name { font-size: 13px; fill: #374151; }
.edge-label { font-size: 11px; fill: #9ca3af; text-anchor: middle; }
.dot { cursor: pointer; }
.dot-label { font-size: 9px; fill: #fff; font-weight: 700; }
.hint { margin: 6px 0 0; font-size: 12px; color: #6b7280; }
</style>
