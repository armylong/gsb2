<script setup lang="ts">
// 双计划对照曲线：按「同一起点」或「进入冷却那一刻」对齐到同一 u 坐标。
// 共享游标；每份计划在自己的 u 范围内才有曲线与读数，超出范围一律留空。
import { computed, ref } from 'vue'
import type { AlignmentMode, CompiledPlan } from '../types'
import { alignmentOffset, lookupAt } from '../engine/schedule'
import { eventToSvg, makeScales } from '../lib/chart'

const props = defineProps<{
  planA: CompiledPlan
  planB: CompiledPlan
  alignment: AlignmentMode
  cursorU: number | null
}>()

const emit = defineEmits<{
  'update:cursorU': [u: number | null]
  problem: [planId: 'A' | 'B', segmentId: string]
}>()

const VB = { w: 1000, h: 506, m: { l: 66, r: 30, t: 40, b: 118 } }
const svgRef = ref<SVGSVGElement | null>(null)
const hoverU = ref<number | null>(null)

const offA = computed(() => alignmentOffset(props.planA, props.alignment) ?? 0)
const offB = computed(() => alignmentOffset(props.planB, props.alignment) ?? 0)

const ranges = computed(() => ({
  A: { u0: -offA.value, u1: props.planA.totalMin - offA.value },
  B: { u0: -offB.value, u1: props.planB.totalMin - offB.value },
}))

const allTemps = computed(() => {
  const v: number[] = [props.planA.plan.startTemp, props.planB.plan.startTemp]
  for (const cp of [props.planA, props.planB]) {
    for (const cs of cp.segments) v.push(cs.tempIn, cs.tempOut)
  }
  return v
})

const yTicks = computed(() => {
  const min = Math.min(...allTemps.value, 0)
  const max = Math.max(...allTemps.value)
  const steps = [25, 50, 100, 200, 250, 500, 1000]
  const raw = (max - min + 40) / 7
  const step = steps.find((s) => s >= raw) ?? 1000
  const hi = Math.ceil((max + 30) / step) * step
  const out: number[] = []
  for (let t = 0; t <= hi + 0.01; t += step) out.push(Math.round(t))
  return out
})

function signedTicks(min: number, max: number, target = 9): number[] {
  const raw = (max - min) / target
  const steps = [5, 10, 15, 20, 30, 60, 120, 180, 240, 360, 480, 720, 1440]
  const step = steps.find((s) => s >= raw) ?? 1440
  const lo = Math.floor(min / step) * step
  const hi = Math.ceil(max / step) * step
  const out: number[] = []
  for (let t = lo; t <= hi + 0.01; t += step) out.push(Math.round(t))
  return out
}

const uTicks = computed(() => signedTicks(Math.min(ranges.value.A.u0, ranges.value.B.u0), Math.max(ranges.value.A.u1, ranges.value.B.u1), 9))
const uMin = computed(() => uTicks.value[0])
const uMax = computed(() => uTicks.value[uTicks.value.length - 1])

const scales = computed(() =>
  makeScales(uMin.value, uMax.value, yTicks.value[0], yTicks.value[yTicks.value.length - 1], VB),
)

function pathFor(cp: CompiledPlan, offset: number, csIndex: number): string {
  const cs = cp.segments[csIndex]
  const sx = scales.value.x
  const sy = scales.value.y
  const u0 = cs.t0 - offset
  const u1 = cs.t1 - offset
  if (cs.seg.kind === 'hold') {
    const y = sy(cs.seg.targetTemp)
    return `M ${sx(u0).toFixed(2)} ${y.toFixed(2)} L ${sx(u1).toFixed(2)} ${y.toFixed(2)}`
  }
  return `M ${sx(u0).toFixed(2)} ${sy(cs.tempIn).toFixed(2)} L ${sx(u1).toFixed(2)} ${sy(cs.tempOut).toFixed(2)}`
}

const activeU = computed(() => hoverU.value ?? props.cursorU)

const dotA = computed(() => {
  if (activeU.value == null) return null
  const t = activeU.value + offA.value
  if (t < -1e-6 || t > props.planA.totalMin + 1e-6) return null
  const r = lookupAt(props.planA, t)
  return { x: scales.value.x(activeU.value), y: scales.value.y(r.temp), temp: r.temp }
})
const dotB = computed(() => {
  if (activeU.value == null) return null
  const t = activeU.value + offB.value
  if (t < -1e-6 || t > props.planB.totalMin + 1e-6) return null
  const r = lookupAt(props.planB, t)
  return { x: scales.value.x(activeU.value), y: scales.value.y(r.temp), temp: r.temp }
})

const conflictMarkers = computed(() => {
  const out: { id: string; planId: 'A' | 'B'; segId: string; u: number; clock: number }[] = []
  for (const [pid, cp, off] of [
    ['A', props.planA, offA.value],
    ['B', props.planB, offB.value],
  ] as const) {
    for (const c of cp.conflicts) {
      if (c.kind === 'clock-overrun' && c.atElapsed != null) {
        out.push({ id: c.id, planId: pid, segId: c.segmentId, u: c.atElapsed - off, clock: c.expectedClockMin ?? 0 })
      }
    }
  }
  return out
})

function uFromPx(px: number): number {
  const s = scales.value
  return s.xMin + ((px - VB.m.l) / s.plotW) * (s.xMax - s.xMin)
}

function onMove(e: MouseEvent) {
  const svg = svgRef.value
  if (!svg) return
  const p = eventToSvg(e, svg, VB.w, VB.h)
  const u = Math.min(uMax.value, Math.max(uMin.value, uFromPx(p.x)))
  hoverU.value = u
  emit('update:cursorU', u)
}

function onLeave() {
  hoverU.value = null
}

function onClick(e: MouseEvent) {
  const svg = svgRef.value
  if (!svg) return
  const p = eventToSvg(e, svg, VB.w, VB.h)
  const mk = conflictMarkers.value.find((m) => Math.abs(scales.value.x(m.u) - p.x) < 18)
  if (mk) {
    emit('problem', mk.planId, mk.segId)
    return
  }
  emit('update:cursorU', Math.min(uMax.value, Math.max(uMin.value, uFromPx(p.x))))
}

function endLabel(cp: CompiledPlan, offset: number, dy = -8): { x: number; y: number; anchor: string } {
  const last = cp.segments[cp.segments.length - 1]
  const u = last.t1 - offset
  const px = scales.value.x(u)
  const py = scales.value.y(last.tempOut)
  const anchor = px > VB.w - 110 ? 'end' : 'start'
  return { x: anchor === 'end' ? px - 8 : px + 8, y: py + dy, anchor }
}

const alignLabel = computed(() =>
  props.alignment === 'cooling' ? '对齐点：两份计划各自进入冷却的时刻' : '对齐点：两份计划的起点（T=0）',
)
</script>

<template>
  <div class="chart-host">
    <svg
      ref="svgRef"
      class="chart-svg viz"
      :viewBox="`0 0 ${VB.w} ${VB.h}`"
      role="img"
      aria-label="两份计划按选定锚点对齐的温度曲线对照，可移动游标读取各自当前段与温度"
    >
      <rect
        :x="VB.m.l"
        :y="VB.m.t"
        :width="scales.plotW"
        :height="scales.plotH"
        rx="10"
        fill="var(--chart-surface)"
        stroke="var(--chart-grid)"
      />

      <!-- 网格 -->
      <g>
        <template v-for="t in yTicks" :key="`y${t}`">
          <line class="grid-line" :x1="VB.m.l" :x2="VB.m.l + scales.plotW" :y1="scales.y(t)" :y2="scales.y(t)" />
          <text class="axis-label" :x="VB.m.l - 10" :y="scales.y(t) + 4" text-anchor="end">{{ t }}</text>
        </template>
        <text
          class="axis-title"
          :transform="`rotate(-90 20 ${VB.m.t + scales.plotH / 2})`"
          :x="20"
          :y="VB.m.t + scales.plotH / 2"
          text-anchor="middle"
        >
          温度 ℃
        </text>
      </g>
      <g>
        <template v-for="t in uTicks" :key="`u${t}`">
          <line class="grid-line" :x1="scales.x(t)" :x2="scales.x(t)" :y1="VB.m.t" :y2="VB.m.t + scales.plotH" />
          <text class="axis-label" :x="scales.x(t)" :y="VB.m.t + scales.plotH + 20" text-anchor="middle">
            {{ t > 0 ? `+${t}` : t }}
          </text>
        </template>
        <line class="axis-line" :x1="VB.m.l" :x2="VB.m.l + scales.plotW" :y1="VB.m.t + scales.plotH" :y2="VB.m.t + scales.plotH" />
        <text class="axis-title" :x="VB.m.l + scales.plotW / 2" :y="VB.h - 14" text-anchor="middle">
          {{ alignment === 'cooling' ? '对齐坐标 u（分钟，0 = 进入冷却；负为冷却前）' : '对齐坐标 u（分钟，0 = 计划起点）' }}
        </text>
      </g>

      <!-- 对齐零线 -->
      <line
        :x1="scales.x(0)"
        :x2="scales.x(0)"
        :y1="VB.m.t - 4"
        :y2="VB.m.t + scales.plotH"
        stroke="var(--chart-ink-2)"
        stroke-width="1.6"
      />
      <text
        :x="scales.x(0)"
        :y="VB.m.t - 10"
        text-anchor="middle"
        style="fill: var(--chart-ink-2); font-size: 11px; font-weight: 700; paint-order: stroke; stroke: var(--chart-surface); stroke-width: 4px"
      >
        {{ alignment === 'cooling' ? '进入冷却 T0' : '共同起点 T0' }}
      </text>

      <!-- 计划 A 曲线（橙，实线） -->
      <g>
        <path
          v-for="(_, i) in planA.segments"
          :key="`a-${planA.segments[i].seg.id}`"
          :d="pathFor(planA, offA, i)"
          class="curve-line"
          style="stroke: var(--c-a)"
          :stroke-width="3"
        />
        <circle
          v-for="cs in planA.segments"
          :key="`ad-${cs.seg.id}`"
          :cx="scales.x(cs.t1 - offA)"
          :cy="scales.y(cs.tempOut)"
          r="2.8"
          style="fill: var(--chart-surface); stroke: var(--c-a)"
          stroke-width="1.8"
        />
        <text
          :x="endLabel(planA, offA, -12).x"
          :y="endLabel(planA, offA, -12).y"
          :text-anchor="endLabel(planA, offA, -12).anchor"
          style="fill: var(--c-a); font-size: 13px; font-weight: 800"
        >
          计划 A
        </text>
      </g>

      <!-- 计划 B 曲线（蓝，虚线，次级编码） -->
      <g>
        <path
          v-for="(_, i) in planB.segments"
          :key="`b-${planB.segments[i].seg.id}`"
          :d="pathFor(planB, offB, i)"
          fill="none"
          stroke-linejoin="round"
          stroke-linecap="round"
          style="stroke: var(--c-b)"
          :stroke-width="2.8"
          stroke-dasharray="8 5"
        />
        <circle
          v-for="cs in planB.segments"
          :key="`bd-${cs.seg.id}`"
          :cx="scales.x(cs.t1 - offB)"
          :cy="scales.y(cs.tempOut)"
          r="2.8"
          style="fill: var(--chart-surface); stroke: var(--c-b)"
          stroke-width="1.8"
        />
        <text
          :x="endLabel(planB, offB, 18).x"
          :y="endLabel(planB, offB, 18).y"
          :text-anchor="endLabel(planB, offB, 18).anchor"
          style="fill: var(--c-b); font-size: 13px; font-weight: 800"
        >
          计划 B
        </text>
      </g>

      <!-- 冲突标记 -->
      <g v-for="m in conflictMarkers" :key="`cm-${m.id}`">
        <line
          :x1="scales.x(m.u)"
          :x2="scales.x(m.u)"
          :y1="VB.m.t"
          :y2="VB.m.t + scales.plotH"
          stroke="var(--critical)"
          stroke-width="1.5"
          stroke-dasharray="5 4"
          opacity="0.9"
        />
        <path
          :d="`M ${scales.x(m.u)} ${VB.m.t - 2} l 9 15 h -18 z`"
          fill="var(--critical)"
        />
        <text :x="scales.x(m.u)" :y="VB.m.t + 11" text-anchor="middle" style="fill:#fff;font-size:11px;font-weight:900">!</text>
      </g>

      <!-- 游标 -->
      <g v-if="activeU != null">
        <line
          :x1="scales.x(activeU)"
          :x2="scales.x(activeU)"
          :y1="VB.m.t"
          :y2="VB.m.t + scales.plotH"
          stroke="var(--chart-ink)"
          stroke-width="1.2"
          opacity="0.55"
        />
        <circle v-if="dotA" :cx="dotA.x" :cy="dotA.y" r="5" style="fill: var(--c-a); stroke: var(--chart-surface)" stroke-width="2" />
        <circle v-if="dotB" :cx="dotB.x" :cy="dotB.y" r="5" style="fill: var(--c-b); stroke: var(--chart-surface)" stroke-width="2" />
      </g>

      <!-- 范围轨道：明确每份计划在对齐坐标里占哪一段，超出即空白 -->
      <g>
        <text :x="VB.m.l - 12" :y="VB.m.t + scales.plotH + 52" text-anchor="end" style="fill: var(--c-a); font-size: 11.5px; font-weight: 800">
          A 范围
        </text>
        <line :x1="VB.m.l" :x2="VB.m.l + scales.plotW" :y1="VB.m.t + scales.plotH + 48" :y2="VB.m.t + scales.plotH + 48" stroke="var(--grid)" stroke-width="6" stroke-linecap="round" />
        <line
          :x1="scales.x(ranges.A.u0)"
          :x2="scales.x(ranges.A.u1)"
          :y1="VB.m.t + scales.plotH + 48"
          :y2="VB.m.t + scales.plotH + 48"
          style="stroke: var(--c-a)"
          stroke-width="6"
          stroke-linecap="round"
          opacity="0.85"
        />
        <text :x="VB.m.l - 12" :y="VB.m.t + scales.plotH + 78" text-anchor="end" style="fill: var(--c-b); font-size: 11.5px; font-weight: 800">
          B 范围
        </text>
        <line :x1="VB.m.l" :x2="VB.m.l + scales.plotW" :y1="VB.m.t + scales.plotH + 74" :y2="VB.m.t + scales.plotH + 74" stroke="var(--grid)" stroke-width="6" stroke-linecap="round" />
        <line
          :x1="scales.x(ranges.B.u0)"
          :x2="scales.x(ranges.B.u1)"
          :y1="VB.m.t + scales.plotH + 74"
          :y2="VB.m.t + scales.plotH + 74"
          style="stroke: var(--c-b)"
          stroke-width="6"
          stroke-linecap="round"
          opacity="0.85"
        />
      </g>

      <!-- 交互层 -->
      <rect
        :x="VB.m.l"
        :y="VB.m.t"
        :width="scales.plotW"
        :height="scales.plotH"
        fill="transparent"
        @mousemove="onMove"
        @mouseleave="onLeave"
        @click="onClick"
      />
    </svg>
    <p class="chart-note" style="margin: 2px 4px 0">
      <span class="note-item">⚠️ 红色虚线三角为冲突锚点，点击可跳到对应计划的问题行</span>
      <span class="note-item">{{ alignLabel }}</span>
    </p>
  </div>
</template>
