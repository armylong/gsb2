<script setup lang="ts">
import { computed } from 'vue'
import type { Breakpoints, TierName } from '../types'

interface Marker {
  label: string
  width: number
  tone: 'outer' | 'inner' | 'viewport'
}

const props = defineProps<{
  bp: Breakpoints
  markers: Marker[]
  scaleMin?: number
  scaleMax?: number
}>()

const lo = computed(() => props.scaleMin ?? 200)
const hi = computed(() => props.scaleMax ?? 1200)

function pct(w: number) {
  const x = Math.min(Math.max(w, lo.value), hi.value)
  return ((x - lo.value) / (hi.value - lo.value)) * 100
}

const zones = computed(() => [
  { key: 'compact' as TierName, from: lo.value, to: props.bp.b1, label: '紧凑 compact', cls: 'zone--compact' },
  { key: 'comfy' as TierName, from: props.bp.b1, to: props.bp.b2, label: '舒适 comfy', cls: 'zone--comfy' },
  { key: 'wide' as TierName, from: props.bp.b2, to: hi.value, label: '宽版 wide', cls: 'zone--wide' },
])
</script>

<template>
  <div class="ruler">
    <div class="ruler__zones">
      <div
        v-for="z in zones"
        :key="z.key"
        class="ruler__zone"
        :class="z.cls"
        :style="{ left: pct(z.from) + '%', width: pct(z.to) - pct(z.from) + '%' }"
      >
        <span class="ruler__zone-label">{{ z.label }}</span>
        <span class="ruler__zone-range">
          {{ Math.round(z.from) }}–{{ z.key === 'wide' ? '∞' : Math.round(z.to) }}px
        </span>
      </div>
    </div>

    <div class="ruler__line">
      <div class="ruler__tick" :style="{ left: pct(bp.b1) + '%' }">
        <i></i><b>b₁={{ bp.b1 }}</b>
      </div>
      <div class="ruler__tick" :style="{ left: pct(bp.b2) + '%' }">
        <i></i><b>b₂={{ bp.b2 }}</b>
      </div>

      <div
        v-for="m in markers"
        :key="m.label"
        class="ruler__marker"
        :data-tone="m.tone"
        :style="{ left: pct(m.width) + '%' }"
        :title="`${m.label}：${Math.round(m.width)}px`"
      >
        <i></i>
        <span>{{ m.label }} {{ Math.round(m.width) }}px</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ruler {
  position: relative;
  padding-top: 4px;
}
.ruler__zones {
  position: relative;
  display: flex;
  height: 46px;
  border-radius: 10px;
  overflow: hidden;
  border: 1px solid #d8deea;
}
.ruler__zone {
  position: absolute;
  top: 0;
  bottom: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  padding: 0 10px;
  font-size: 12px;
  border-right: 2px dashed rgba(43, 52, 69, 0.35);
  box-sizing: border-box;
  overflow: hidden;
}
.ruler__zone:last-child { border-right: 0; }
.zone--compact { background: #f1f3f7; color: #4c566a; }
.zone--comfy { background: #e3f7ec; color: #177245; }
.zone--wide { background: #f0ebff; color: #5f3dc4; }
.ruler__zone-label { font-weight: 700; white-space: nowrap; }
.ruler__zone-range { font-size: 11px; opacity: 0.85; white-space: nowrap; }
.ruler__line {
  position: relative;
  height: 42px;
  margin-top: 6px;
}
.ruler__tick {
  position: absolute;
  top: 0;
  transform: translateX(-50%);
  display: flex;
  flex-direction: column;
  align-items: center;
  font-size: 11px;
  color: #2b3445;
}
.ruler__tick i {
  width: 2px;
  height: 12px;
  background: #2b3445;
}
.ruler__tick b { font-weight: 700; }
.ruler__marker {
  position: absolute;
  top: 14px;
  transform: translateX(-50%);
  display: flex;
  flex-direction: column;
  align-items: center;
  z-index: 2;
}
.ruler__marker i {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  border: 2px solid #fff;
  box-shadow: 0 0 0 1px rgba(20, 28, 46, 0.25);
}
.ruler__marker span {
  margin-top: 2px;
  font-size: 11px;
  font-weight: 700;
  white-space: nowrap;
  background: rgba(255, 255, 255, 0.9);
  padding: 0 4px;
  border-radius: 6px;
}
.ruler__marker[data-tone='outer'] i { background: #2f6fed; }
.ruler__marker[data-tone='inner'] i { background: #e8590c; }
.ruler__marker[data-tone='viewport'] i { background: #7048e8; }
</style>
