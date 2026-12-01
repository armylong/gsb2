<script setup lang="ts">
// 单计划温程曲线（编辑器主图）：
// - 曲线段与时间表双向定位（点击/悬停 → 高亮行；外部高亮 → 曲线加粗）
// - 钟面锚点前的等待余量用斜线带表示
// - 冲突锚点画红色虚线标记，点击标记跳到对应问题段
// - 悬停十字线 + 读数 tooltip
import { computed, ref } from 'vue'
import type { CompiledPlan, CompiledSegment, Conflict, WaitItem } from '../types'
import { lookupAt } from '../engine/schedule'
import { clockAxisLabel, formatClock, formatDuration, formatNumber } from '../lib/clock'
import { eventToSvg, makeScales, segmentPath } from '../lib/chart'

const props = defineProps<{
  compiled: CompiledPlan
  planColor: string
  selectedId: string | null
  hoverId: string | null
}>()

const emit = defineEmits<{
  select: [segmentId: string]
  hover: [segmentId: string | null]
  problem: [segmentId: string]
}>()

const VB = { w: 980, h: 472, m: { l: 64, r: 28, t: 34, b: 64 } }
const hatchId = `hatch-${Math.random().toString(36).slice(2, 9)}`
const svgRef = ref<SVGSVGElement | null>(null)
const cursorT = ref<number | null>(null)
const mouse = ref<{ x: number; y: number } | null>(null)

const allTemps = computed(() => {
  const vals = [props.compiled.plan.startTemp]
  for (const cs of props.compiled.segments) vals.push(cs.tempIn, cs.tempOut)
  return vals
})

const yTicks = computed(() => {
  const min = Math.min(...allTemps.value, 0)
  const max = Math.max(...allTemps.value)
  const steps = [25, 50, 100, 200, 250, 500, 1000]
  const raw = (max - min + 40) / 7
  const step = steps.find((s) => s >= raw) ?? 1000
  // 窑炉温度轴从 0 起，符合课堂读图习惯，也避免负刻度压缩曲线。
  const hi = Math.ceil((max + 30) / step) * step
  const out: number[] = []
  for (let t = 0; t <= hi + 0.01; t += step) out.push(Math.round(t))
  return out
})

const xTicks = computed(() => {
  const total = Math.max(props.compiled.totalMin, 1)
  const raw = total / 9
  const steps = [5, 10, 15, 20, 30, 60, 120, 180, 240, 360, 480, 720, 1440]
  const step = steps.find((s) => s >= raw) ?? 1440
  const hi = Math.ceil(total / step) * step
  const out: number[] = []
  for (let t = 0; t <= hi + 0.01; t += step) out.push(Math.round(t))
  return out
})

const scales = computed(() =>
  makeScales(0, xTicks.value[xTicks.value.length - 1] || 1, yTicks.value[0], yTicks.value[yTicks.value.length - 1], VB),
)

const clock0 = computed(() => props.compiled.plan.startClockMin)

const markers = computed(() =>
  props.compiled.conflicts.filter((c) => c.kind === 'clock-overrun' && c.atElapsed != null),
)
const breaks = computed(() =>
  props.compiled.conflicts
    .filter((c) => c.kind === 'temp-break')
    .map((c) => ({ conflict: c, cs: props.compiled.segments.find((s) => s.seg.id === c.segmentId) }))
    .filter((b): b is { conflict: Conflict; cs: CompiledSegment } => Boolean(b.cs)),
)

const cursorReadout = computed(() =>
  cursorT.value == null ? null : lookupAt(props.compiled, cursorT.value),
)

const ttSegment = computed<CompiledSegment | null>(() => cursorReadout.value?.segment ?? null)
const ttWait = computed<WaitItem | null>(() =>
  cursorReadout.value?.item?.type === 'wait' ? cursorReadout.value.item : null,
)

const tooltipStyle = computed(() => {
  if (!mouse.value) return {}
  const flip = mouse.value.x > VB.w * 0.7
  return {
    left: `${(mouse.value.x / VB.w) * 100}%`,
    top: `${(mouse.value.y / VB.h) * 100}%`,
    transform: flip ? 'translate(calc(-100% - 14px), -50%)' : 'translate(14px, -50%)',
  }
})

function isActive(id: string) {
  return props.selectedId === id || props.hoverId === id
}

function bandFill(kind: string): string {
  if (kind === 'heat') return 'var(--type-heat-soft)'
  if (kind === 'cool') return 'var(--type-cool-soft)'
  return 'var(--type-hold-soft)'
}

function tFromX(px: number): number {
  const s = scales.value
  return s.xMin + ((px - VB.m.l) / s.plotW) * (s.xMax - s.xMin)
}

function onMove(e: MouseEvent) {
  const svg = svgRef.value
  if (!svg) return
  const p = eventToSvg(e, svg, VB.w, VB.h)
  mouse.value = p
  const t = Math.min(scales.value.xMax, Math.max(0, tFromX(p.x)))
  cursorT.value = t
  const r = lookupAt(props.compiled, t)
  emit('hover', r.segment?.seg.id ?? null)
}

function onLeave() {
  cursorT.value = null
  mouse.value = null
  emit('hover', null)
}

function onClick(e: MouseEvent) {
  const svg = svgRef.value
  if (!svg) return
  const p = eventToSvg(e, svg, VB.w, VB.h)
  const mk = markers.value.find((m) => Math.abs(scales.value.x(m.atElapsed as number) - p.x) < 18)
  if (mk) {
    emit('problem', mk.segmentId)
    return
  }
  const t = Math.min(props.compiled.totalMin, Math.max(0, tFromX(p.x)))
  const r = lookupAt(props.compiled, t)
  if (r.segment) emit('select', r.segment.seg.id)
}

const kindName = (k: string) => (k === 'heat' ? '升温' : k === 'hold' ? '保温' : '降温')
</script>

<template>
  <div class="chart-host">
    <svg
      ref="svgRef"
      class="chart-svg viz"
      :viewBox="`0 0 ${VB.w} ${VB.h}`"
      role="img"
      :aria-label="`${compiled.plan.name} 温程曲线，共 ${compiled.segments.length} 段`"
    >
      <defs>
        <pattern :id="hatchId" patternUnits="userSpaceOnUse" width="9" height="9" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="9" :stroke="'var(--chart-muted)'" stroke-width="1.3" opacity="0.55" />
        </pattern>
      </defs>

      <!-- 绘图区底板 -->
      <rect
        :x="VB.m.l"
        :y="VB.m.t"
        :width="scales.plotW"
        :height="scales.plotH"
        rx="10"
        fill="var(--chart-surface)"
        stroke="var(--chart-grid)"
      />

      <!-- 横向网格 + 温度刻度 -->
      <g>
        <template v-for="t in yTicks" :key="`y${t}`">
          <line
            class="grid-line"
            :x1="VB.m.l"
            :x2="VB.m.l + scales.plotW"
            :y1="scales.y(t)"
            :y2="scales.y(t)"
          />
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

      <!-- 纵向网格 + 钟面刻度 -->
      <g>
        <template v-for="t in xTicks" :key="`x${t}`">
          <line
            class="grid-line"
            :x1="scales.x(t)"
            :x2="scales.x(t)"
            :y1="VB.m.t"
            :y2="VB.m.t + scales.plotH"
          />
          <text class="axis-label" :x="scales.x(t)" :y="VB.h - 40" text-anchor="middle">
            <tspan :x="scales.x(t)" dy="0">{{ clockAxisLabel(clock0 + t).split('\n')[0] }}</tspan>
            <tspan v-if="clockAxisLabel(clock0 + t).includes('\n')" :x="scales.x(t)" dy="13">
              {{ clockAxisLabel(clock0 + t).split('\n')[1] }}
            </tspan>
          </text>
        </template>
        <line
          class="axis-line"
          :x1="VB.m.l"
          :x2="VB.m.l + scales.plotW"
          :y1="VB.m.t + scales.plotH"
          :y2="VB.m.t + scales.plotH"
        />
        <text class="axis-title" :x="VB.m.l + scales.plotW / 2" :y="VB.h - 12" text-anchor="middle">
          钟面时间（按计划起点换算，跨日标注「次日」）· 横轴为经过分钟
        </text>
      </g>

      <!-- 钟面锚点前的等待余量带 -->
      <g v-for="w in compiled.items.filter((i) => i.type === 'wait')" :key="w.id">
        <rect
          :x="scales.x(w.t0)"
          :y="VB.m.t"
          :width="Math.max(2, scales.x(w.t1) - scales.x(w.t0))"
          :height="scales.plotH"
          fill="var(--surface-3)"
          opacity="0.55"
        />
        <rect
          :x="scales.x(w.t0)"
          :y="VB.m.t"
          :width="Math.max(2, scales.x(w.t1) - scales.x(w.t0))"
          :height="scales.plotH"
          :fill="`url(#${hatchId})`"
        />
        <text
          v-if="scales.x(w.t1) - scales.x(w.t0) > 70"
          class="axis-label"
          :x="(scales.x(w.t0) + scales.x(w.t1)) / 2"
          :y="VB.m.t + 18"
          text-anchor="middle"
          style="font-weight: 700; fill: var(--chart-ink-2)"
        >
          等待 {{ formatDuration(w.t1 - w.t0) }}
        </text>
      </g>

      <!-- 段底色带 -->
      <g>
        <rect
          v-for="cs in compiled.segments"
          :key="`band-${cs.seg.id}`"
          class="seg-band"
          :x="scales.x(cs.t0)"
          :y="VB.m.t"
          :width="Math.max(1, scales.x(cs.t1) - scales.x(cs.t0))"
          :height="scales.plotH"
          :style="{ fill: bandFill(cs.seg.kind) }"
          stroke="var(--chart-grid)"
          stroke-width="0.6"
        />
      </g>

      <!-- 温度跳变连接器（temp-break） -->
      <g v-for="b in breaks" :key="`break-${b.conflict.id}`">
        <line
          :x1="scales.x(b.cs.t0)"
          :x2="scales.x(b.cs.t0)"
          :y1="scales.y(b.cs.tempIn)"
          :y2="scales.y(b.cs.tempOut)"
          stroke="var(--critical)"
          stroke-width="2"
          stroke-dasharray="4 4"
        />
        <circle
          :cx="scales.x(b.cs.t0)"
          :cy="scales.y((b.cs.tempIn + b.cs.tempOut) / 2)"
          r="6"
          fill="var(--critical)"
        />
        <text
          :x="scales.x(b.cs.t0)"
          :y="scales.y((b.cs.tempIn + b.cs.tempOut) / 2) + 3.5"
          text-anchor="middle"
          style="fill: #fff; font-size: 10px; font-weight: 800"
        >
          !
        </text>
      </g>

      <!-- 曲线：选中段光晕 + 各段主线 -->
      <g>
        <path
          v-for="cs in compiled.segments"
          :key="`halo-${cs.seg.id}`"
          :d="segmentPath(cs, scales.x, scales.y)"
          fill="none"
          :style="{ stroke: props.planColor }"
          :stroke-width="isActive(cs.seg.id) ? 9 : 0"
          stroke-linecap="round"
          :opacity="isActive(cs.seg.id) ? 0.16 : 0"
        />
        <path
          v-for="cs in compiled.segments"
          :key="`line-${cs.seg.id}`"
          :d="segmentPath(cs, scales.x, scales.y)"
          class="curve-line"
          :style="{ stroke: props.planColor }"
          :stroke-width="isActive(cs.seg.id) ? 4.2 : 2.7"
          :opacity="props.hoverId && !isActive(cs.seg.id) ? 0.45 : 1"
        />
        <!-- 段终点节点 -->
        <circle
          v-for="cs in compiled.segments"
          :key="`dot-${cs.seg.id}`"
          :cx="scales.x(cs.t1)"
          :cy="scales.y(cs.tempOut)"
          r="3.2"
          :style="{ fill: 'var(--chart-surface)', stroke: props.planColor }"
          stroke-width="2"
        />
      </g>

      <!-- 段序号徽章（同时是可点目标的视觉锚） -->
      <g>
        <g v-for="cs in compiled.segments" :key="`badge-${cs.seg.id}`">
          <circle
            :cx="scales.x((cs.t0 + cs.t1) / 2)"
            :cy="Math.max(VB.m.t + 14, scales.y(cs.seg.kind === 'hold' ? cs.seg.targetTemp : (cs.tempIn + cs.tempOut) / 2) - 15)"
            r="10.5"
            :style="{
              fill: isActive(cs.seg.id) ? props.planColor : 'var(--chart-surface)',
              stroke: props.planColor,
            }"
            stroke-width="1.8"
          />
          <text
            :x="scales.x((cs.t0 + cs.t1) / 2)"
            :y="Math.max(VB.m.t + 14, scales.y(cs.seg.kind === 'hold' ? cs.seg.targetTemp : (cs.tempIn + cs.tempOut) / 2) - 15) + 3.6"
            text-anchor="middle"
            :style="{
              fontSize: '11px',
              fontWeight: 800,
              fill: isActive(cs.seg.id) ? '#ffffff' : 'var(--chart-ink)',
            }"
          >
            {{ cs.index + 1 }}
          </text>
        </g>
      </g>

      <!-- 钟面冲突标记线 -->
      <g v-for="m in markers" :key="`mk-${m.id}`">
        <line
          :x1="scales.x(m.atElapsed as number)"
          :x2="scales.x(m.atElapsed as number)"
          :y1="VB.m.t - 6"
          :y2="VB.m.t + scales.plotH"
          stroke="var(--critical)"
          stroke-width="1.7"
          stroke-dasharray="6 4"
        />
        <g :transform="`translate(${scales.x(m.atElapsed as number)}, ${VB.m.t - 12})`">
          <path d="M 0 -11 L 12 9 L -12 9 Z" fill="var(--critical)" />
          <text x="0" y="5" text-anchor="middle" style="fill: #fff; font-size: 12px; font-weight: 900">!</text>
        </g>
        <text
          :x="scales.x(m.atElapsed as number)"
          :y="VB.m.t - 18"
          text-anchor="middle"
          style="fill: var(--critical); font-size: 11px; font-weight: 700"
        >
          固定 {{ formatClock(m.expectedClockMin) }}
        </text>
      </g>

      <!-- 悬停十字线 -->
      <g v-if="cursorT != null && cursorReadout">
        <line
          :x1="scales.x(cursorT)"
          :x2="scales.x(cursorT)"
          :y1="VB.m.t"
          :y2="VB.m.t + scales.plotH"
          stroke="var(--chart-ink-2)"
          stroke-width="1"
          stroke-dasharray="3 3"
          opacity="0.7"
        />
        <circle
          :cx="scales.x(cursorT)"
          :cy="scales.y(cursorReadout.temp)"
          r="4.5"
          :style="{ fill: props.planColor, stroke: 'var(--chart-surface)' }"
          stroke-width="2"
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

    <!-- 悬停读数浮层 -->
    <div v-if="cursorReadout && mouse" class="chart-tooltip" :style="tooltipStyle">
      <template v-if="ttSegment">
        <div class="tt-title">
          <span class="badge" :class="`badge-${ttSegment.seg.kind}`">
            {{ kindName(ttSegment.seg.kind) }}
          </span>
          第 {{ ttSegment.index + 1 }} 段 · {{ ttSegment.seg.label || '未命名' }}
        </div>
        <div class="tt-row"><span>钟面时刻</span><b>{{ formatClock(cursorReadout.clockMin) }}</b></div>
        <div class="tt-row"><span>炉温</span><b>{{ formatNumber(cursorReadout.temp, 0) }} ℃</b></div>
        <div class="tt-row">
          <span>本段实际速率</span>
          <b>{{ ttSegment.effectiveRate.toFixed(2) }} ℃/分</b>
        </div>
        <div class="tt-row">
          <span>本段钟面区间</span>
          <b>{{ formatClock(ttSegment.clock0) }}–{{ formatClock(ttSegment.clock1) }}</b>
        </div>
      </template>
      <template v-else-if="ttWait">
        <div class="tt-title">钟面锚点等待</div>
        <div class="tt-row"><span>钟面时刻</span><b>{{ formatClock(cursorReadout.clockMin) }}</b></div>
        <div class="tt-row"><span>保持温度</span><b>{{ cursorReadout.temp }} ℃</b></div>
        <div class="tt-row"><span>等待至</span><b>{{ formatClock(ttWait.clockMin) }}</b></div>
      </template>
      <template v-else>
        <div class="tt-title">区间外</div>
        <div class="tt-row"><span>该时刻不在计划轨迹内</span></div>
      </template>
    </div>
  </div>
</template>
