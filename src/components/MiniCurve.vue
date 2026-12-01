<script setup lang="ts">
// 删除中段时的衔接结果迷你预览：灰色虚线=原计划，彩色实线=候选方案。
import { computed } from 'vue'
import type { CompiledPlan } from '../types'
import { makeScales, segmentPath } from '../lib/chart'

const props = defineProps<{
  candidate: CompiledPlan
  original: CompiledPlan
  color: string
}>()

const VB = { w: 340, h: 132, m: { l: 10, r: 10, t: 12, b: 12 } }

const domain = computed(() => {
  const temps: number[] = [props.original.plan.startTemp, props.candidate.plan.startTemp]
  for (const cp of [props.original, props.candidate]) {
    for (const cs of cp.segments) temps.push(cs.tempIn, cs.tempOut)
  }
  const yMin = Math.min(...temps) - 30
  const yMax = Math.max(...temps) + 30
  const xMax = Math.max(props.original.totalMin, props.candidate.totalMin, 1)
  return { xMin: 0, xMax, yMin, yMax }
})

const scales = computed(() => makeScales(domain.value.xMin, domain.value.xMax, domain.value.yMin, domain.value.yMax, VB))

const origPaths = computed(() => props.original.segments.map((cs) => segmentPath(cs, scales.value.x, scales.value.y)))
const candPaths = computed(() => props.candidate.segments.map((cs) => segmentPath(cs, scales.value.x, scales.value.y)))

const candMarkers = computed(() =>
  props.candidate.conflicts.filter((c) => c.kind === 'clock-overrun' && c.atElapsed != null),
)
</script>

<template>
  <svg class="mini-chart" :viewBox="`0 0 ${VB.w} ${VB.h}`" role="img" aria-label="衔接方案预览曲线">
    <rect :x="VB.m.l" :y="VB.m.t" :width="scales.plotW" :height="scales.plotH" rx="6" fill="var(--chart-surface)" />
    <!-- 原计划 ghost -->
    <path
      v-for="(d, i) in origPaths"
      :key="`o${i}`"
      :d="d"
      fill="none"
      stroke="var(--muted)"
      stroke-width="1.6"
      stroke-dasharray="4 3"
      stroke-linecap="round"
      opacity="0.8"
    />
    <!-- 候选方案 -->
    <path
      v-for="(d, i) in candPaths"
      :key="`c${i}`"
      :d="d"
      fill="none"
      :style="{ stroke: color }"
      stroke-width="2.6"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <!-- 候选仍存在的冲突 -->
    <g v-for="m in candMarkers" :key="`m${m.id}`">
      <line
        :x1="scales.x(m.atElapsed as number)"
        :x2="scales.x(m.atElapsed as number)"
        :y1="VB.m.t"
        :y2="VB.m.t + scales.plotH"
        stroke="var(--critical)"
        stroke-width="1.4"
        stroke-dasharray="3 3"
      />
    </g>
  </svg>
</template>
