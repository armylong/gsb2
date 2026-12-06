<script setup lang="ts">
import type { SpeedUnit } from '../domain/types'

defineProps<{
  ratio: number
  developmentM: number
  speed: number
  unit: SpeedUnit
  cadenceRpm: number
  chainlineMm: number
  chainlineLimitMm: number
}>()
</script>

<template>
<div class="stat-row" aria-label="当前档位数值">
  <div class="stat">
    <div class="stat-label">传动比</div>
    <div class="stat-value">{{ ratio.toFixed(2) }}<span class="stat-unit"> : 1</span></div>
  </div>
  <div class="stat">
    <div class="stat-label">每踩一圈前进</div>
    <div class="stat-value">{{ developmentM.toFixed(2) }}<span class="stat-unit"> m</span></div>
  </div>
  <div class="stat">
    <div class="stat-label">{{ cadenceRpm }} rpm 时速度</div>
    <div class="stat-value">
      {{ unit === 'kmh' ? speed.toFixed(1) : (speed / 1.609344).toFixed(1) }}
      <span class="stat-unit">{{ unit === 'kmh' ? 'km/h' : 'mph' }}</span>
    </div>
  </div>
  <div class="stat">
    <div class="stat-label">链条偏移 / 上限</div>
    <div class="stat-value" :style="{ color: chainlineMm > chainlineLimitMm ? 'var(--critical)' : 'inherit' }">
      {{ chainlineMm.toFixed(1) }}<span class="stat-unit"> / {{ chainlineLimitMm }} mm</span>
    </div>
  </div>
</div>
</template>
