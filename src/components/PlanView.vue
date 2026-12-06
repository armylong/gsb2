<script setup lang="ts">
import { computed, ref } from 'vue'
import { eyeOf, selectSeat, state, STAGE, updateSceneryGeometry, visibility } from '../store'
import type { Scenery } from '../types'

const SCALE = 58
const PAD = 0.8

const audienceDepth = computed(() => {
  const maxY = Math.max(...state.seats.map((s) => s.y), STAGE.depth + 2)
  return maxY + 0.8
})

const viewW = computed(() => (STAGE.width + PAD * 2) * SCALE)
const viewH = computed(() => (audienceDepth.value + PAD) * SCALE)

function sx(x: number): number {
  return (x + PAD) * SCALE
}
function sy(y: number): number {
  return (y + PAD) * SCALE
}

const selectedSeat = computed(() => state.seats.find((s) => s.id === state.selectedSeatId) ?? null)

interface Ray {
  targetId: string
  color: string
  x1: number
  y1: number
  x2: number
  y2: number
  blocked: boolean
  blockerId: string | null
  px: number | null
  py: number | null
}

const rays = computed<Ray[]>(() => {
  void state.visVersion
  const seat = selectedSeat.value
  if (!seat) return []
  const eye = eyeOf(seat)
  return state.targets.map((t) => {
    const r = visibility(seat, t)
    return {
      targetId: t.id,
      color: t.kind === 'low' ? '#c46a1b' : '#6a4bc4',
      x1: sx(eye.x),
      y1: sy(eye.y),
      x2: sx(t.x),
      y2: sy(t.y),
      blocked: r.blocked,
      blockerId: r.blockerId,
      px: r.point ? sx(r.point.x) : null,
      py: r.point ? sy(r.point.y) : null,
    }
  })
})

const blockerIds = computed(() => new Set(rays.value.filter((r) => r.blocked).map((r) => r.blockerId)))

function seatFill(id: string): string {
  if (id === state.selectedSeatId) return '#2f6f4f'
  if (state.compareSeatIds.includes(id)) return '#7fb069'
  return '#9a948a'
}

function onSeatClick(id: string): void {
  selectSeat(id)
}

function onSceneryClick(s: Scenery): void {
  state.selectedSceneryId = s.id
}

// ---------- 布景拖拽 ----------
const svgRef = ref<SVGSVGElement | null>(null)
let drag: { id: string; dx: number; dy: number } | null = null

function toMeters(e: PointerEvent): { x: number; y: number } {
  const svg = svgRef.value!
  const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.getScreenCTM()!.inverse())
  return { x: pt.x / SCALE - PAD, y: pt.y / SCALE - PAD }
}

function onSceneryDown(s: Scenery, e: PointerEvent): void {
  state.selectedSceneryId = s.id
  const m = toMeters(e)
  drag = { id: s.id, dx: m.x - s.x, dy: m.y - s.y }
  ;(e.target as Element).setPointerCapture(e.pointerId)
}

function onPointerMove(e: PointerEvent): void {
  if (!drag) return
  const s = state.sceneries.find((v) => v.id === drag!.id)
  if (!s) return
  const m = toMeters(e)
  const old = { x: s.x, y: s.y, w: s.w, d: s.d }
  s.x = Math.round((m.x - drag.dx) * 20) / 20
  s.y = Math.round((m.y - drag.dy) * 20) / 20
  updateSceneryGeometry(s, old)
}

function onPointerUp(): void {
  drag = null
}
</script>

<template>
  <svg
    ref="svgRef"
    :viewBox="`0 0 ${viewW} ${viewH}`"
    :width="viewW"
    :height="viewH"
    class="plan"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
  >
    <!-- 舞台 -->
    <rect :x="sx(0)" :y="sy(0)" :width="STAGE.width * SCALE" :height="STAGE.depth * SCALE" fill="#e8e2d4" stroke="#b0a890" />
    <text :x="sx(0.1)" :y="sy(0.35)" font-size="12" fill="#8a8272">舞台 {{ STAGE.width }}m × {{ STAGE.depth }}m(y=0 天幕侧 / y=6 台口)</text>
    <line :x1="sx(0)" :y1="sy(STAGE.depth)" :x2="sx(STAGE.width)" :y2="sy(STAGE.depth)" stroke="#8a8272" stroke-width="2" />
    <text :x="sx(0.1)" :y="sy(STAGE.depth + 0.45)" font-size="11" fill="#8a8272">台口线 · 观众席</text>

    <!-- 冻结的布景原位置(虚线幽灵) -->
    <template v-if="state.baseline">
      <rect
        v-for="b in state.baseline"
        :key="'ghost-' + b.id"
        :x="sx(b.x)"
        :y="sy(b.y)"
        :width="b.w * SCALE"
        :height="b.d * SCALE"
        fill="none"
        stroke="#999"
        stroke-dasharray="4 3"
      />
    </template>

    <!-- 视线 -->
    <template v-if="selectedSeat">
      <line
        v-for="r in rays"
        :key="r.targetId"
        :x1="r.x1"
        :y1="r.y1"
        :x2="r.x2"
        :y2="r.y2"
        :stroke="r.color"
        :stroke-width="r.blocked ? 2 : 1.4"
        :stroke-dasharray="r.blocked ? 'none' : '5 4'"
        opacity="0.85"
      />
      <g v-for="r in rays.filter((v) => v.blocked)" :key="'bp-' + r.targetId">
        <circle :cx="r.px!" :cy="r.py!" r="5" fill="none" stroke="#c22" stroke-width="2" />
        <line :x1="r.px! - 7" :y1="r.py! - 7" :x2="r.px! + 7" :y2="r.py! + 7" stroke="#c22" stroke-width="2" />
        <line :x1="r.px! - 7" :y1="r.py! + 7" :x2="r.px! + 7" :y2="r.py! - 7" stroke="#c22" stroke-width="2" />
      </g>
    </template>

    <!-- 布景 -->
    <g
      v-for="s in state.sceneries"
      :key="s.id"
      @pointerdown="onSceneryDown(s, $event)"
      @click="onSceneryClick(s)"
      style="cursor: move"
    >
      <rect
        :x="sx(s.x)"
        :y="sy(s.y)"
        :width="s.w * SCALE"
        :height="Math.max(s.d * SCALE, 4)"
        :fill="s.color"
        :opacity="blockerIds.has(s.id) ? 0.95 : 0.7"
        :stroke="blockerIds.has(s.id) ? '#c22' : state.selectedSceneryId === s.id ? '#222' : 'none'"
        :stroke-width="blockerIds.has(s.id) ? 2.5 : 1.5"
      />
      <text :x="sx(s.x) + 3" :y="sy(s.y) + 12" font-size="10" fill="#fff" pointer-events="none">
        {{ s.name }} h={{ s.h }}
      </text>
    </g>

    <!-- 目标 -->
    <g v-for="t in state.targets" :key="t.id">
      <path
        :d="`M ${sx(t.x)} ${sy(t.y) - 7} L ${sx(t.x) + 6} ${sy(t.y)} L ${sx(t.x)} ${sy(t.y) + 7} L ${sx(t.x) - 6} ${sy(t.y)} Z`"
        :fill="t.kind === 'low' ? '#c46a1b' : '#6a4bc4'"
        :stroke="state.selectedTargetId === t.id ? '#000' : 'none'"
      />
      <text :x="sx(t.x) + 8" :y="sy(t.y) + 4" font-size="11" :fill="t.kind === 'low' ? '#c46a1b' : '#6a4bc4'">
        {{ t.name }} (z={{ t.z }}m)
      </text>
    </g>

    <!-- 座位 -->
    <g v-for="seat in state.seats" :key="seat.id" @click="onSeatClick(seat.id)" style="cursor: pointer">
      <circle :cx="sx(seat.x)" :cy="sy(seat.y)" r="9" :fill="seatFill(seat.id)" stroke="#fff" stroke-width="1.5" />
      <text :x="sx(seat.x)" :y="sy(seat.y) + 3.5" font-size="9" fill="#fff" text-anchor="middle" pointer-events="none">
        {{ seat.num }}
      </text>
      <text :x="sx(seat.x)" :y="sy(seat.y) + 20" font-size="8" fill="#8a8272" text-anchor="middle" pointer-events="none">
        {{ seat.row }}排
      </text>
    </g>
  </svg>
</template>

<style scoped>
.plan {
  background: #faf8f4;
  border: 1px solid #ddd6c8;
  border-radius: 8px;
  touch-action: none;
  user-select: none;
}
</style>
