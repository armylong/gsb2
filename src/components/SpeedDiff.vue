<script setup lang="ts">
import { computed } from 'vue'
import type { SpeedUnit } from '../domain/types'

const props = defineProps<{
  fromSpeedKmh: number
  toSpeedKmh: number
  wheelMm: number
  unit: SpeedUnit
  /** 源车在目标速度下所需的踏频 */
  cadenceForTarget: number
}>()

/** 速度变化的条形图: 以 0 为起点, 两条速度条并排 */
const maxSpeed = computed(() => Math.max(props.fromSpeedKmh, props.toSpeedKmh, 1))
const pct = (v: number) => (v / maxSpeed.value) * 100
const show = (kmh: number) => (props.unit === 'kmh' ? kmh : kmh / 1.609344)

const fromLabel = computed(() => `${show(props.fromSpeedKmh).toFixed(1)} ${props.unit === 'kmh' ? 'km/h' : 'mph'}`)
const toLabel = computed(() => `${show(props.toSpeedKmh).toFixed(1)} ${props.unit === 'kmh' ? 'km/h' : 'mph'}`)
</script>

<template>
<div class="speedbars" role="figure" :aria-label="`换档前后速度对比: ${fromLabel} 到 ${toLabel}`">
  <div class="head">
    <span class="stat-label">换档前后速度 (同一踏频)</span>
    <span class="small muted">需要踏频 {{ cadenceForTarget.toFixed(1) }} rpm</span>
  </div>
  <div class="barrow">
    <span class="barlabel">换档前</span>
    <div class="barwrap">
      <div class="bar before" :style="{ width: pct(fromSpeedKmh) + '%' }" />
      <span class="barvalue mono">{{ fromLabel }}</span>
    </div>
  </div>
  <div class="barrow">
    <span class="barlabel">换档后</span>
    <div class="barwrap">
      <div class="bar after" :style="{ width: pct(toSpeedKmh) + '%' }" />
      <span class="barvalue mono">{{ toLabel }}</span>
    </div>
  </div>
</div>
</template>

<style scoped>
.speedbars {
  border: 1px solid var(--hairline);
  border-radius: 8px;
  padding: 10px 14px 12px;
  background: var(--surface);
}
.head {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 8px;
}
.barrow {
  display: grid;
  grid-template-columns: 62px minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  padding: 3px 0;
}
.barlabel {
  font-size: 12px;
  color: var(--ink-2);
  font-weight: 600;
}
.barwrap {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 18px;
}
.bar {
  height: 14px;
  border-radius: 0 4px 4px 0;
}
.before {
  background: var(--series-1);
}
.after {
  background: var(--series-2);
}
.barvalue {
  font-size: 12px;
  color: var(--ink-2);
  white-space: nowrap;
}
</style>
