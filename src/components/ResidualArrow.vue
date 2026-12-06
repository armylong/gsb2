<script setup lang="ts">
import { computed } from 'vue'
import { distance, type Point } from '../core/geometry'
import { residualBand } from '../core/records'

const props = withDefaults(
  defineProps<{
    from: Point
    to: Point
    /** Arrow head size in logical units. */
    head?: number
    showValue?: boolean
    /** Hide the shaft when shorter than this (logical px). */
    minDistance?: number
    label?: string
    /** Explicit tone instead of the automatic residual bands. */
    tone?: 'good' | 'warning' | 'critical' | 'neutral'
    dash?: boolean
  }>(),
  { head: 8, showValue: true, minDistance: 0.4, label: '', dash: false },
)

const dist = computed(() => distance(props.from, props.to))

const resolvedColor = computed(() => {
  switch (props.tone) {
    case 'good':
      return 'var(--status-good)'
    case 'warning':
      return 'var(--status-warning)'
    case 'critical':
      return 'var(--status-critical)'
    case 'neutral':
      return 'var(--series-1)'
    default:
      return residualBand(dist.value).color
  }
})

const visible = computed(() => dist.value >= props.minDistance)

const end = computed(() => {
  const d = dist.value
  if (d < 1e-6) return props.to
  const ux = (props.to.x - props.from.x) / d
  const uy = (props.to.y - props.from.y) / d
  const tail = Math.min(props.head * 1.6, d)
  return { x: props.to.x - ux * tail, y: props.to.y - uy * tail }
})

const rotation = computed(
  () => (Math.atan2(props.to.y - props.from.y, props.to.x - props.from.x) * 180) / Math.PI,
)

const mid = computed(() => ({
  x: props.from.x + (props.to.x - props.from.x) * 0.5,
  y: props.from.y + (props.to.y - props.from.y) * 0.5,
}))

const valueText = computed(() =>
  dist.value < 10 ? dist.value.toFixed(1) : Math.round(dist.value).toString(),
)
</script>

<template>
  <g v-if="visible" class="residual-arrow" :aria-label="label || undefined">
    <line
      :x1="from.x"
      :y1="from.y"
      :x2="end.x"
      :y2="end.y"
      :stroke="resolvedColor"
      stroke-width="2"
      stroke-linecap="round"
      :stroke-dasharray="dash ? '5 4' : undefined"
    />
    <path
      d="M 0 0 L -8 4 L -5 0 L -8 -4 Z"
      :transform="`translate(${to.x} ${to.y}) rotate(${rotation}) scale(${head / 8})`"
      :fill="resolvedColor"
    />
    <g v-if="showValue" :transform="`translate(${mid.x} ${mid.y})`">
      <rect
        x="-17"
        y="-18"
        width="34"
        height="15"
        rx="3"
        fill="var(--surface-1)"
        stroke="var(--border)"
        stroke-width="1"
      />
      <text
        x="0"
        y="-7"
        text-anchor="middle"
        font-size="10.5"
        font-weight="600"
        fill="var(--text-primary)"
      >
        {{ valueText }}
      </text>
    </g>
  </g>
</template>
