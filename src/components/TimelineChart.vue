<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { ClockId } from '../lib/types'
import { formatDelta, formatTime } from '../lib/time'
import type { ChartCalib, ChartGhostSet, ChartLink, ChartMark, ChartTipLine } from '../lib/chart-model'

const props = withDefaults(
  defineProps<{
    domain: [number, number]
    marks: ChartMark[]
    links: ChartLink[]
    calibs: ChartCalib[]
    ghosts?: ChartGhostSet[]
    selectedId?: string | null
    pxPerSec?: number
    zoomFactor?: number
    interactive?: boolean
    height?: number
  }>(),
  {
    ghosts: () => [],
    selectedId: null,
    pxPerSec: undefined,
    zoomFactor: 1,
    interactive: true,
    height: 330,
  },
)

const emit = defineEmits<{
  'select-event': [id: string | null]
  'select-pair': [id: string]
}>()

// 几何常量
const GUTTER_W = 74
const M = { left: 16, right: 24, top: 8 }
const CALIB_A_Y = 36
const CALIB_B_Y = 54
const GUIDE_TOP = 66
const AXIS_Y = 286
const LANE_A_Y = 128
const LANE_B_Y = 224

const scrollRef = ref<HTMLDivElement | null>(null)
const shellRef = ref<HTMLDivElement | null>(null)
const viewportW = ref(900)
let ro: ResizeObserver | null = null

onMounted(() => {
  if (scrollRef.value) {
    viewportW.value = scrollRef.value.clientWidth
    ro = new ResizeObserver((entries) => {
      for (const en of entries) viewportW.value = en.contentRect.width
    })
    ro.observe(scrollRef.value)
  }
})

onBeforeUnmount(() => ro?.disconnect())

const span = computed(() => props.domain[1] - props.domain[0])

const scale = computed(() => {
  if (props.pxPerSec !== undefined) return props.pxPerSec
  const usable = Math.max(120, viewportW.value - M.left - M.right)
  return Math.max(0.004, (usable / span.value) * props.zoomFactor)
})

const plotW = computed(() => span.value * scale.value)
const svgW = computed(() => M.left + plotW.value + M.right)
const H = computed(() => props.height)

/** 缩放足够大、相邻偏差标签不会挤在一起时才直接显示秒数。 */
const showGapLabels = computed(() => scale.value >= 0.26)

function xOf(t: number): number {
  return M.left + (t - props.domain[0]) * scale.value
}

const TICK_STEPS = [30, 60, 120, 300, 600, 900, 1800, 3600, 7200]
const tickStep = computed(() => TICK_STEPS.find((s) => s * scale.value >= 92) ?? 7200)

const ticks = computed(() => {
  const step = tickStep.value
  const out: number[] = []
  const start = Math.ceil(props.domain[0] / step) * step
  for (let t = start; t <= props.domain[1] + 1e-6; t += step) out.push(t)
  return out
})

const markById = computed(() => new Map(props.marks.map((m) => [m.id, m])))

function markX(id: string): number | null {
  const m = markById.value.get(id)
  return m && m.time !== null ? xOf(m.time) : null
}

function linkPath(l: ChartLink): { d: string; xa: number; xb: number; ym: number; xm: number } | null {
  const xa = markX(l.aId)
  const xb = markX(l.bId)
  if (xa === null || xb === null) return null
  const d = `M ${xa.toFixed(2)} ${LANE_A_Y} L ${xb.toFixed(2)} ${LANE_B_Y}`
  return { d, xa, xb, xm: (xa + xb) / 2, ym: (LANE_A_Y + LANE_B_Y) / 2 }
}

// ---------- 悬浮提示 ----------
interface TipState {
  x: number
  y: number
  title: string
  lines: ChartTipLine[]
}
const tip = ref<TipState | null>(null)
const shellW = ref(1200)

function shellRect(): DOMRect | null {
  return shellRef.value?.getBoundingClientRect() ?? null
}

function showTip(e: MouseEvent, title: string, lines: ChartTipLine[]): void {
  const r = shellRect()
  if (!r) return
  shellW.value = r.width
  tip.value = {
    x: Math.min(e.clientX - r.left + 14, r.width - 320),
    y: Math.max(8, e.clientY - r.top + 14),
    title,
    lines,
  }
}

function moveTip(e: MouseEvent): void {
  if (!tip.value) return
  const r = shellRect()
  if (!r) return
  tip.value.x = Math.min(e.clientX - r.left + 14, r.width - 320)
  tip.value.y = Math.max(8, e.clientY - r.top + 14)
}

function hideTip(): void {
  tip.value = null
}

// ---------- 选择与滚动 ----------
function onSelectEvent(id: string): void {
  if (!props.interactive) return
  emit('select-event', id)
}

function onSelectPair(id: string): void {
  if (!props.interactive) return
  emit('select-pair', id)
}

function scrollToTime(t: number, align: 'center' | 'start' = 'center'): void {
  const el = scrollRef.value
  if (!el) return
  const x = xOf(t)
  const target = align === 'center' ? x - el.clientWidth / 2 : x - 28
  el.scrollTo({ left: Math.max(0, target), behavior: 'smooth' })
}

defineExpose({ scrollToTime })

watch(
  () => props.selectedId,
  (id) => {
    if (!id || !scrollRef.value) return
    const m = markById.value.get(id)
    if (m && m.time !== null) {
      // 等下一帧让缩放/布局生效
      requestAnimationFrame(() => scrollToTime(m.time as number))
    }
  },
)

function chipWidth(text: string): number {
  return text.length * 6.4 + 12
}

function ghostX(gset: ChartGhostSet, id: string): number | null {
  const gm = gset.marks.find((m) => m.id === id)
  return gm && gm.time !== null ? xOf(gm.time) : null
}

function ghostLinkD(gset: ChartGhostSet, gl: { aId: string; bId: string }): string {
  const xa = ghostX(gset, gl.aId)
  const xb = ghostX(gset, gl.bId)
  if (xa === null || xb === null) return ''
  return `M ${xa.toFixed(2)} ${LANE_A_Y} L ${xb.toFixed(2)} ${LANE_B_Y}`
}

function selectedMark(): ChartMark | undefined {
  return props.marks.find((m) => m.id === props.selectedId)
}

function calibDiamond(c: ChartCalib, clock: ClockId): { y: number; conflict: boolean } {
  return clock === 'A' ? { y: CALIB_A_Y, conflict: c.aConflict } : { y: CALIB_B_Y, conflict: c.bConflict }
}
</script>

<template>
  <div ref="shellRef" class="chart-shell" :style="{ height: H + 'px' }" @mousemove="moveTip" @mouseleave="hideTip">
    <!-- 左侧固定泳道标签 -->
    <svg class="chart-gutter" :width="GUTTER_W" :height="H" aria-hidden="true">
      <text x="14" :y="CALIB_A_Y + 4" font-size="11" font-weight="700" :fill="'var(--series-a)'">A 对时</text>
      <text x="14" :y="CALIB_B_Y + 4" font-size="11" font-weight="700" :fill="'var(--series-b)'">B 对时</text>
      <circle cx="19" :cy="LANE_A_Y" r="5.5" :fill="'var(--series-a)'" />
      <text x="30" :y="LANE_A_Y + 4" font-size="12.5" font-weight="700" :fill="'var(--ink)'">钟 A</text>
      <text x="14" :y="LANE_A_Y + 19" font-size="10" :fill="'var(--muted)'">快钟泳道</text>
      <circle cx="19" :cy="LANE_B_Y" r="5.5" :fill="'var(--series-b)'" />
      <text x="30" :y="LANE_B_Y + 4" font-size="12.5" font-weight="700" :fill="'var(--ink)'">钟 B</text>
      <text x="14" :y="LANE_B_Y + 19" font-size="10" :fill="'var(--muted)'">慢钟泳道</text>
    </svg>

    <div ref="scrollRef" class="chart-scroll">
      <svg
        :width="svgW"
        :height="H"
        role="img"
        :aria-label="`双钟信号共同参考时间线，域 ${formatTime(domain[0])} 至 ${formatTime(domain[1])}`"
        @click="interactive && emit('select-event', null)"
      >
        <!-- 网格与时间轴 -->
        <g>
          <line
            v-for="t in ticks"
            :key="'grid' + t"
            :x1="xOf(t)"
            :x2="xOf(t)"
            :y1="GUIDE_TOP - 14"
            :y2="AXIS_Y"
            stroke="var(--grid)"
            stroke-width="1"
          />
          <line :x1="M.left" :x2="svgW - M.right" :y1="AXIS_Y" :y2="AXIS_Y" stroke="var(--axis)" stroke-width="1.5" />
          <g v-for="t in ticks" :key="'tick' + t">
            <line :x1="xOf(t)" :x2="xOf(t)" :y1="AXIS_Y" :y2="AXIS_Y + 5" stroke="var(--axis)" stroke-width="1" />
            <text
              :x="xOf(t)"
              :y="AXIS_Y + 18"
              text-anchor="middle"
              font-size="11"
              :fill="'var(--muted)'"
              class="tnum"
            >
              {{ formatTime(t, tickStep < 60 ? 1 : 0) }}
            </text>
          </g>
        </g>

        <!-- 对时组垂直引导线 -->
        <g v-for="c in calibs" :key="'cg' + c.id">
          <line
            :x1="xOf(c.time)"
            :x2="xOf(c.time)"
            :y1="GUIDE_TOP - 20"
            :y2="AXIS_Y"
            :stroke="c.aConflict || c.bConflict ? 'var(--critical)' : 'var(--axis)'"
            :stroke-width="c.aConflict || c.bConflict ? 1.6 : 1"
            :stroke-dasharray="c.aConflict || c.bConflict ? '5 4' : '2 5'"
            opacity="0.7"
          />
          <text :x="xOf(c.time)" :y="16" text-anchor="middle" font-size="11" font-weight="700" :fill="c.aConflict || c.bConflict ? 'var(--critical)' : 'var(--ink-2)'">
            {{ c.label }}
          </text>
        </g>

        <!-- 固定快照虚影 -->
        <g v-for="gset in ghosts" :key="'ghost' + gset.id">
          <path
            v-for="gl in gset.links"
            :key="'gl' + gl.id"
            :d="ghostLinkD(gset, gl)"
            fill="none"
            :stroke="gset.color"
            stroke-width="1.6"
            stroke-dasharray="5 4"
            opacity="0.65"
          />
          <circle
            v-for="gm in gset.marks"
            :key="'gm' + gset.id + gm.id"
            :cx="ghostX(gset, gm.id) ?? -999"
            :cy="gm.clock === 'A' ? LANE_A_Y : LANE_B_Y"
            r="6.5"
            fill="none"
            :stroke="gset.color"
            stroke-width="1.8"
            stroke-dasharray="2 3"
            opacity="0.9"
          />
        </g>

        <!-- 配对连线 -->
        <g v-for="l in links" :key="'lk' + l.id">
          <template v-if="linkPath(l)">
            <path
              :d="linkPath(l)!.d"
              fill="none"
              :stroke="l.selected ? 'var(--ink)' : l.withinTol ? (l.reviewed || l.source === 'manual' ? 'var(--ink-2)' : 'var(--axis)') : 'var(--critical)'"
              :stroke-width="l.selected ? 3.4 : l.withinTol ? (l.reviewed || l.source === 'manual' ? 2 : 1.4) : 2.2"
              :stroke-dasharray="!l.withinTol ? '7 4' : l.reviewed || l.source === 'manual' ? undefined : '2 4'"
              :opacity="l.selected ? 0.95 : l.withinTol && !(l.reviewed || l.source === 'manual') ? 0.8 : 0.9"
              stroke-linecap="round"
            />
            <path
              v-if="interactive"
              class="link-hit"
              :d="linkPath(l)!.d"
              @click.stop="onSelectPair(l.id)"
              @mousemove="moveTip"
              @mouseenter="showTip($event, l.title, l.lines)"
              @mouseleave="hideTip"
            />
            <!-- 偏差标签：选中时始终显示；超容差在足够缩放时显示完整数值，低缩放用紧凑警告点避免重叠 -->
            <g
              v-if="l.gap !== null && Math.abs(l.gap) >= 0.4 && (l.selected || (!l.withinTol && showGapLabels))"
            >
              <rect
                :x="linkPath(l)!.xm - chipWidth(formatDelta(l.gap)) / 2 - 6"
                :y="linkPath(l)!.ym - 11"
                :width="chipWidth(formatDelta(l.gap)) + 12"
                height="20"
                rx="10"
                :fill="l.withinTol ? 'var(--surface)' : 'var(--critical-soft)'"
                :stroke="l.withinTol ? 'var(--border)' : 'color-mix(in srgb, var(--critical) 45%, transparent)'"
              />
              <text
                :x="linkPath(l)!.xm"
                :y="linkPath(l)!.ym + 4"
                text-anchor="middle"
                font-size="11"
                font-weight="700"
                class="tnum"
                :fill="l.withinTol ? 'var(--ink-2)' : 'var(--critical)'"
              >
                {{ formatDelta(l.gap) }}
              </text>
            </g>
            <g
              v-else-if="l.gap !== null && !l.withinTol && !l.selected && !showGapLabels && Math.abs(l.gap) >= 0.4"
              :transform="`translate(${linkPath(l)!.xm}, ${linkPath(l)!.ym})`"
            >
              <circle r="9" fill="var(--critical)" stroke="var(--surface)" stroke-width="2" />
              <text y="3.6" text-anchor="middle" font-size="11" font-weight="800" fill="#ffffff">!</text>
            </g>
          </template>
        </g>

        <!-- 选中事件的垂直引导 -->
        <line
          v-if="selectedMark() && selectedMark()!.time !== null"
          :x1="xOf(selectedMark()!.time!)"
          :x2="xOf(selectedMark()!.time!)"
          :y1="GUIDE_TOP - 20"
          :y2="AXIS_Y"
          stroke="var(--series-a)"
          stroke-width="1.4"
          stroke-dasharray="4 4"
          opacity="0.55"
        />

        <!-- 对时菱形标记 -->
        <g
          v-for="c in calibs"
          :key="'cm' + c.id"
          class="mark-group"
          tabindex="0"
          role="button"
          :aria-label="c.label"
          @mouseenter="showTip($event, c.label, c.lines)"
          @mousemove="moveTip"
          @mouseleave="hideTip"
        >
          <path
            :transform="`translate(${xOf(c.time)}, ${calibDiamond(c, 'A').y})`"
            d="M0,-7 L7,0 L0,7 L-7,0 Z"
            :fill="calibDiamond(c, 'A').conflict ? 'var(--surface)' : 'var(--series-a)'"
            :stroke="calibDiamond(c, 'A').conflict ? 'var(--critical)' : 'var(--surface)'"
            :stroke-width="calibDiamond(c, 'A').conflict ? 2.4 : 2"
            :stroke-dasharray="calibDiamond(c, 'A').conflict ? '3 2' : undefined"
          />
          <path
            :transform="`translate(${xOf(c.time)}, ${calibDiamond(c, 'B').y})`"
            d="M0,-7 L7,0 L0,7 L-7,0 Z"
            :fill="calibDiamond(c, 'B').conflict ? 'var(--surface)' : 'var(--series-b)'"
            :stroke="calibDiamond(c, 'B').conflict ? 'var(--critical)' : 'var(--surface)'"
            :stroke-width="calibDiamond(c, 'B').conflict ? 2.4 : 2"
            :stroke-dasharray="calibDiamond(c, 'B').conflict ? '3 2' : undefined"
          />
          <circle :cx="xOf(c.time)" :cy="(CALIB_A_Y + CALIB_B_Y) / 2" r="16" fill="transparent" />
        </g>

        <!-- 事件标记 -->
        <g
          v-for="m in marks"
          :key="'mk' + m.id"
          class="mark-group"
          :class="{ selected: m.id === selectedId }"
          tabindex="interactive ? 0 : -1"
          role="button"
          :aria-label="`${m.title}，${m.lines.find((l) => l.k === '换算参考')?.v ?? ''}`"
          @click.stop="onSelectEvent(m.id)"
          @keydown.enter.prevent="onSelectEvent(m.id)"
          @mouseenter="showTip($event, m.title, m.lines)"
          @mousemove="moveTip"
          @mouseleave="hideTip"
        >
          <circle class="mark-hit" :cx="m.time !== null ? xOf(m.time) : -999" :cy="m.clock === 'A' ? LANE_A_Y : LANE_B_Y" r="16" />
          <circle
            class="mark-dot"
            :cx="m.time !== null ? xOf(m.time) : -999"
            :cy="m.clock === 'A' ? LANE_A_Y : LANE_B_Y"
            :r="m.id === selectedId ? 9 : 7"
            :fill="m.kind === 'extrap' || m.kind === 'none' ? 'var(--surface)' : m.clock === 'A' ? 'var(--series-a)' : 'var(--series-b)'"
            :stroke="m.kind === 'extrap' || m.kind === 'none' ? (m.clock === 'A' ? 'var(--series-a)' : 'var(--series-b)') : 'var(--surface)'"
            :stroke-width="m.kind === 'extrap' || m.kind === 'none' ? 2.4 : 2.5"
            :stroke-dasharray="m.kind === 'extrap' || m.kind === 'none' ? '4 3' : undefined"
          />
          <circle
            v-if="m.id === selectedId"
            :cx="m.time !== null ? xOf(m.time) : -999"
            :cy="m.clock === 'A' ? LANE_A_Y : LANE_B_Y"
            r="13"
            fill="none"
            :stroke="m.clock === 'A' ? 'var(--series-a)' : 'var(--series-b)'"
            stroke-width="1.6"
            opacity="0.6"
          />
        </g>
      </svg>
    </div>

    <!-- 悬浮提示 -->
    <div v-if="tip" class="chart-tip" :style="{ left: tip.x + 'px', top: tip.y + 'px' }" role="status">
      <h4>{{ tip.title }}</h4>
      <div v-for="(line, i) in tip.lines" :key="i" class="tip-row">
        <span>{{ line.k }}</span>
        <b>{{ line.v }}</b>
      </div>
    </div>
  </div>
</template>
