<script setup lang="ts">
import { computed } from 'vue'
import { formatStops } from '../lib/exposure'

const props = defineProps<{
  /** 相对基准/参照的曝光差，正 = 过曝 */
  delta: number
  title?: string
  baselineLabel?: string
}>()

// 表盘量程 ±5 档
const RANGE = 5
const needleLeft = computed(() => {
  const clamped = Math.max(-RANGE, Math.min(RANGE, props.delta))
  return `${50 + (clamped / RANGE) * 48}%`
})

const tone = computed(() => {
  const a = Math.abs(props.delta)
  if (a < 1 / 6) return 'good'
  if (a <= 1) return 'warn'
  return 'bad'
})

const verdict = computed(() => {
  const a = Math.abs(props.delta)
  if (a < 1 / 6) return '曝光一致'
  return props.delta > 0 ? `过曝 ${formatStops(props.delta)}` : `欠曝 ${formatStops(props.delta)}`
})
</script>

<template>
  <div class="meter-wrap">
    <div class="meter-title">
      <span>{{ title ?? '曝光差读数（相对基准）' }}</span>
      <span :class="['verdict', tone]">{{ verdict }}</span>
    </div>
    <div class="meter-track">
      <div class="meter-center" />
      <div class="meter-needle" :style="{ left: needleLeft }" />
    </div>
    <div class="meter-scale">
      <span>−5 欠</span>
      <span>−3</span>
      <span>−1</span>
      <span>0</span>
      <span>+1</span>
      <span>+3</span>
      <span>+5 过</span>
    </div>
  </div>
</template>

<style scoped>
.verdict {
  font-weight: 800;
}
.verdict.good {
  color: var(--good);
}
.verdict.warn {
  color: var(--warn);
}
.verdict.bad {
  color: var(--bad);
}
</style>
