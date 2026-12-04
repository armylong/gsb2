<script setup lang="ts">
import { computed } from 'vue'
import { COLORS, type ColorCode } from '../resistor'

export interface StripBand {
  id: number
  color: ColorCode
  candidates: ColorCode[] | null
}

const props = defineProps<{
  bands: StripBand[]
  selected: number
  invalidPositions: number[] // 当前从左读法下无效环的位置（按显示顺序）
}>()

const emit = defineEmits<{ (e: 'select', i: number): void }>()

const LABELS = ['①', '②', '③', '④', '⑤', '⑥']
const label = (id: number) => LABELS[id - 1] ?? String(id)

const W = 660
const H = 160
const Y = 80
const BODY_X = 90
const BODY_W = 480

const geom = computed(() => {
  const n = props.bands.length
  const innerX = BODY_X + 70
  const innerW = BODY_W - 140
  const gap = innerW / n
  return props.bands.map((_, i) => ({ x: innerX + gap * i + gap / 2 - 15, w: 30 }))
})
</script>

<template>
  <svg :viewBox="`0 0 ${W} ${H}`" class="strip" role="img" aria-label="电阻示意图">
    <!-- 引脚 -->
    <line x1="6" :y1="Y" :x2="BODY_X" :y2="Y" class="lead" />
    <line :x1="BODY_X + BODY_W" :y1="Y" :x2="W - 6" :y2="Y" class="lead" />
    <!-- 电阻体 -->
    <rect :x="BODY_X" :y="Y - 44" :width="BODY_W" height="88" rx="20" class="body" />
    <!-- 色环 -->
    <g
      v-for="(b, i) in bands"
      :key="b.id"
      class="band"
      @click="emit('select', i)"
    >
      <rect
        :x="geom[i].x"
        :y="Y - 44"
        :width="geom[i].w"
        height="88"
        :fill="COLORS[b.color].hex"
        :stroke="invalidPositions.includes(i) ? '#e02424' : i === selected ? '#2563eb' : 'rgba(0,0,0,0.25)'"
        :stroke-width="invalidPositions.includes(i) || i === selected ? 3.5 : 1"
        :stroke-dasharray="b.candidates ? '6 4' : 'none'"
      />
      <text v-if="b.candidates" :x="geom[i].x + geom[i].w / 2" :y="Y - 56" class="q">?</text>
      <text v-if="invalidPositions.includes(i)" :x="geom[i].x + geom[i].w / 2" :y="Y + 6" class="bad">✕</text>
      <text :x="geom[i].x + geom[i].w / 2" :y="Y + 66" class="lbl">环{{ label(b.id) }}</text>
    </g>
  </svg>
</template>

<style scoped>
.strip {
  width: 100%;
  max-width: 680px;
  display: block;
  background: #fafaf7;
  border: 1px solid #e2e0d8;
  border-radius: 10px;
}
.lead {
  stroke: #9a9a9a;
  stroke-width: 5;
  stroke-linecap: round;
}
.body {
  fill: #ead9ae;
  stroke: #c9b483;
  stroke-width: 1.5;
}
.band {
  cursor: pointer;
}
.band:hover rect {
  filter: brightness(1.12);
}
.lbl {
  font-size: 15px;
  text-anchor: middle;
  fill: #444;
}
.q {
  font-size: 20px;
  font-weight: 700;
  text-anchor: middle;
  fill: #b45309;
}
.bad {
  font-size: 18px;
  font-weight: 700;
  text-anchor: middle;
  fill: #e02424;
}
</style>
