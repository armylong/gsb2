<script setup lang="ts">
import type { BikeSetup } from '../domain/types'

defineProps<{
  setup: BikeSetup
  ringIndex: number
  cogIndex: number
  /** 链条偏移占上限的比例 0..1.5 */
  offsetRatio: number
  restricted: boolean
}>()

const W = 320
const H = 220
const RING_CX = 96
const RING_CY = 116
const COG_CX = 236
const COG_CY = 116
const ringRadius = (teeth: number) => 34 + teeth * 0.42
const cogRadius = (teeth: number) => 12 + teeth * 0.38
</script>

<template>
  <div class="wheel">
    <svg :viewBox="`0 0 ${W} ${H}`" role="img" :aria-label="`${setup.name} 传动示意: ${setup.chainrings[ringIndex].teeth}T 前盘 与 ${setup.cogs[cogIndex].teeth}T 飞轮`">
      <defs>
        <pattern id="hatch" width="6" height="6" patternTransform="rotate(45)" patternUnits="userSpaceOnUse">
          <line x1="0" y1="0" x2="0" y2="6" stroke="var(--critical)" stroke-width="1.4" opacity="0.5" />
        </pattern>
      </defs>

      <!-- 后轮示意 -->
      <circle :cx="COG_CX" :cy="COG_CY" r="74" fill="none" stroke="var(--line)" stroke-width="2" />
      <circle :cx="COG_CX" :cy="COG_CY" r="4" fill="var(--muted)" />

      <!-- 前盘 -->
      <circle
        :cx="RING_CX"
        :cy="RING_CY"
        :r="ringRadius(setup.chainrings[ringIndex].teeth)"
        fill="none"
        :stroke="restricted ? 'var(--critical)' : 'var(--series-1)'"
        stroke-width="7"
      />
      <circle
        :cx="RING_CX"
        :cy="RING_CY"
        :r="ringRadius(setup.chainrings[ringIndex].teeth) - 8"
        fill="none"
        stroke="var(--hairline)"
        stroke-width="1.5"
      />
      <text :x="RING_CX" :y="RING_CY + 4" text-anchor="middle" font-size="13" font-weight="700" fill="var(--ink)">
        {{ setup.chainrings[ringIndex].teeth }}T
      </text>

      <!-- 后飞轮: 当前片高亮, 其余薄片 -->
      <circle
        v-for="(cog, i) in setup.cogs"
        :key="cog.teeth"
        :cx="COG_CX"
        :cy="COG_CY"
        :r="cogRadius(cog.teeth)"
        fill="none"
        :stroke="i === cogIndex ? 'var(--series-2)' : 'var(--line)'"
        :stroke-width="i === cogIndex ? 5 : 1.6"
        :opacity="i === cogIndex ? 1 : 0.55"
      />
      <text :x="COG_CX" :y="COG_CY + 3" text-anchor="middle" font-size="11" font-weight="700" fill="var(--ink)">
        {{ setup.cogs[cogIndex].teeth }}T
      </text>

      <!-- 链条: 上切线, 偏移越大越斜 -->
      <path
        :d="`M ${RING_CX} ${RING_CY - ringRadius(setup.chainrings[ringIndex].teeth)} L ${COG_CX} ${COG_CY - cogRadius(setup.cogs[cogIndex].teeth)}`"
        :stroke="restricted ? 'var(--critical)' : 'var(--ink-2)'"
        stroke-width="3"
      />
      <path
        :d="`M ${RING_CX} ${RING_CY + ringRadius(setup.chainrings[ringIndex].teeth)} L ${COG_CX} ${COG_CY + cogRadius(setup.cogs[cogIndex].teeth)}`"
        :stroke="restricted ? 'var(--critical)' : 'var(--ink-2)'"
        stroke-width="3"
      />

      <!-- 偏移标尺 -->
      <g :transform="`translate(${COG_CX + 22} ${COG_CY + 46})`">
        <rect x="0" y="0" width="58" height="8" rx="4" fill="var(--hairline)" />
        <rect
          x="0"
          y="0"
          :width="Math.min(58, 58 * Math.max(0.02, offsetRatio))"
          height="8"
          rx="4"
          :fill="restricted ? 'var(--critical)' : 'var(--series-3)'"
        />
        <line x1="58" y1="-3" x2="58" y2="11" stroke="var(--muted)" stroke-width="1.5" />
        <text x="0" y="24" font-size="10" fill="var(--muted)">链条偏移</text>
      </g>

      <rect
        v-if="restricted"
        x="0"
        y="0"
        :width="W"
        :height="H"
        fill="url(#hatch)"
        pointer-events="none"
        opacity="0.35"
      />
      <text x="10" y="20" font-size="12" font-weight="700" fill="var(--ink-2)">{{ setup.name }}</text>
      <text v-if="restricted" x="10" :y="H - 10" font-size="12" font-weight="700" fill="var(--critical)">受限档: 链条偏斜过大</text>
    </svg>
  </div>
</template>

<style scoped>
.wheel {
  background: var(--surface);
  border: 1px solid var(--hairline);
  border-radius: 8px;
  padding: 4px;
}
.wheel svg {
  display: block;
  width: 100%;
  height: auto;
}
</style>
