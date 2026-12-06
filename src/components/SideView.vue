<script setup lang="ts">
import { computed } from 'vue'
import { planInterval, planLength } from '../geometry'
import { eyeOf, state, visibility } from '../store'

/**
 * 侧面示意: 沿「选中座位眼睛 → 选中目标」的视线方向剖开。
 * 横轴 = 平面距离 s(米), 纵轴 = 高度 z(米), 与平面共用同一套 t 参数,
 * 布景在视线剖面上显示为它 footprint 被穿过的那段 [s0, s1] × [0, h]。
 * 判断口径与平面完全一致: 碰到边/顶即挡。
 */
const SX = 52 // px / 米 (水平)
const SZ = 52 // px / 米 (竖直, 与水平同比例)
const PADL = 40
const PADB = 26
const ZMAX = 3.0

const seat = computed(() => state.seats.find((s) => s.id === state.selectedSeatId) ?? null)
const target = computed(() => state.targets.find((t) => t.id === state.selectedTargetId) ?? null)

const L = computed(() => {
  if (!seat.value || !target.value) return 8
  return Math.max(planLength(eyeOf(seat.value), target.value), 0.5)
})

const W = computed(() => L.value * SX + PADL + 20)
const H = ZMAX * SZ + PADB + 10

function X(s: number): number {
  return PADL + s * SX
}
function Y(z: number): number {
  return H - PADB - z * SZ
}

interface Slice {
  id: string
  name: string
  s0: number
  s1: number
  h: number
  color: string
  blocked: boolean
}

const result = computed(() => {
  void state.visVersion
  if (!seat.value || !target.value) return null
  return visibility(seat.value, target.value)
})

const slices = computed<Slice[]>(() => {
  void state.visVersion
  if (!seat.value || !target.value) return []
  const eye = eyeOf(seat.value)
  const t = target.value
  const tv = { x: t.x, y: t.y, z: t.z }
  return state.sceneries
    .map((s) => {
      const iv = planInterval(eye, tv, s)
      if (!iv) return null
      return {
        id: s.id,
        name: s.name,
        s0: iv.t0 * L.value,
        s1: iv.t1 * L.value,
        h: s.h,
        color: s.color,
        blocked: result.value?.blockerId === s.id,
      }
    })
    .filter((v): v is Slice => v !== null)
})

const eyeZ = computed(() => (seat.value ? eyeOf(seat.value).z : 0))

/** 舞台前缘(y=6)在剖面上的位置 */
const stageEdgeS = computed(() => {
  if (!seat.value || !target.value) return null
  const eye = eyeOf(seat.value)
  const dy = target.value.y - eye.y
  if (Math.abs(dy) < 1e-9) return null
  const t = (6 - eye.y) / dy
  if (t < 0 || t > 1) return null
  return t * L.value
})

const blockS = computed(() => (result.value?.t != null ? result.value.t * L.value : null))
const blockZ = computed(() => (result.value?.point ? result.value.point.z : null))
</script>

<template>
  <div v-if="!seat || !target" class="small">点一个座位后, 这里显示沿视线的侧面剖面。</div>
  <svg v-else :viewBox="`0 0 ${W} ${H}`" :width="W" :height="H" class="side">
    <!-- 地面 -->
    <line :x1="X(0)" :y1="Y(0)" :x2="X(L)" :y2="Y(0)" stroke="#8a8272" stroke-width="1.5" />
    <!-- 高度刻度 -->
    <g v-for="z in [0, 1, 2, 3]" :key="z">
      <line :x1="X(0) - 4" :y1="Y(z)" :x2="X(L)" :y2="Y(z)" stroke="#eee8dc" />
      <text :x="X(0) - 8" :y="Y(z) + 4" font-size="10" fill="#8a8272" text-anchor="end">{{ z }}m</text>
    </g>
    <!-- 台口线 -->
    <line
      v-if="stageEdgeS !== null"
      :x1="X(stageEdgeS)"
      :y1="Y(0)"
      :x2="X(stageEdgeS)"
      :y2="Y(ZMAX)"
      stroke="#b0a890"
      stroke-dasharray="3 3"
    />
    <text v-if="stageEdgeS !== null" :x="X(stageEdgeS)" :y="Y(ZMAX) + 12" font-size="9" fill="#8a8272" text-anchor="middle">台口</text>

    <!-- 布景剖面 -->
    <g v-for="sl in slices" :key="sl.id">
      <rect
        :x="X(sl.s0)"
        :y="Y(sl.h)"
        :width="Math.max(sl.s1 - sl.s0, 0.05) * SX"
        :height="sl.h * SZ"
        :fill="sl.color"
        :opacity="sl.blocked ? 0.95 : 0.55"
        :stroke="sl.blocked ? '#c22' : '#666'"
        :stroke-width="sl.blocked ? 2 : 0.8"
      />
      <text :x="X((sl.s0 + sl.s1) / 2)" :y="Y(sl.h) - 4" font-size="9" fill="#555" text-anchor="middle">
        {{ sl.name }}
      </text>
    </g>

    <!-- 视线 -->
    <line
      :x1="X(0)"
      :y1="Y(eyeZ)"
      :x2="X(L)"
      :y2="Y(target.z)"
      :stroke="result?.blocked ? '#c22' : '#2f6f4f'"
      stroke-width="2"
    />
    <!-- 遮挡点 -->
    <g v-if="result?.blocked && blockS !== null">
      <circle :cx="X(blockS)" :cy="Y(blockZ!)" r="5" fill="none" stroke="#c22" stroke-width="2" />
      <text :x="X(blockS)" :y="Y(blockZ!) - 9" font-size="10" fill="#c22" text-anchor="middle">
        遮挡点 (距眼 {{ blockS.toFixed(2) }}m, 高 {{ blockZ!.toFixed(2) }}m)
      </text>
    </g>
    <!-- 眼睛与目标 -->
    <circle :cx="X(0)" :cy="Y(eyeZ)" r="4.5" fill="#2f6f4f" />
    <text :x="X(0)" :y="Y(eyeZ) - 8" font-size="10" fill="#2f6f4f" text-anchor="middle">眼 {{ eyeZ.toFixed(2) }}m</text>
    <circle :cx="X(L)" :cy="Y(target.z)" r="4.5" :fill="target.kind === 'low' ? '#c46a1b' : '#6a4bc4'" />
    <text :x="X(L)" :y="Y(target.z) - 8" font-size="10" fill="#555" text-anchor="middle">{{ target.name }}</text>
  </svg>
  <div v-if="seat && target" class="small">
    {{ seat.label }} → {{ target.name }}:
    <template v-if="result?.blocked">被「{{ result.blockerName }}」挡住(最先挡住)</template>
    <template v-else>可见, 无遮挡</template>
    · 横纵同比例, 擦边/擦顶都算挡
  </div>
</template>

<style scoped>
.side {
  background: #faf8f4;
  border: 1px solid #ddd6c8;
  border-radius: 8px;
}
</style>
