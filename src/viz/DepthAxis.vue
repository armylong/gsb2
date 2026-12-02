<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useStore } from '../store/useStore'
import { fmtRange } from '../domain/geometry'
import { colorForRun, inkForRun } from './colors'

const store = useStore()
const { state, depthExtent, runById, selectSegment } = store

const AXIS_H = 620
const RULER_W = 64
const HEADER_H = 34
const MIN_LANE_W = 96
const MAX_LANE_W = 180
const GAP_W = 14
const PAD = 8

const scrollEl = ref<HTMLElement | null>(null)
const containerWidth = ref(1200)
let ro: ResizeObserver | null = null
onMounted(() => {
  if (scrollEl.value) {
    containerWidth.value = scrollEl.value.clientWidth
    ro = new ResizeObserver((entries) => {
      containerWidth.value = entries[0].contentRect.width
    })
    ro.observe(scrollEl.value)
  }
})
onBeforeUnmount(() => ro?.disconnect())

const span = computed(() => depthExtent.value.to - depthExtent.value.from)
const PLOT_TOP = HEADER_H + PAD
const PLOT_BOTTOM = AXIS_H - PAD
/** 深度 → SVG y：表头带不参与深度映射，保证深度比例准确 */
const yOf = (d: number) =>
  PLOT_TOP + ((d - depthExtent.value.from) / span.value) * (PLOT_BOTTOM - PLOT_TOP)
const hOf = (len: number) => (len / span.value) * (PLOT_BOTTOM - PLOT_TOP)

const laneW = computed(() => {
  const n = state.runs.length
  const fit = (containerWidth.value - RULER_W - (n - 1) * GAP_W - PAD * 2) / n
  return Math.round(Math.min(MAX_LANE_W, Math.max(MIN_LANE_W, fit)))
})

const ticks = computed(() => {
  const step = span.value <= 12 ? 1 : Math.ceil(span.value / 10)
  const out: number[] = []
  for (let d = Math.ceil(depthExtent.value.from / step) * step; d <= depthExtent.value.to + 1e-9; d += step) {
    out.push(Number(d.toFixed(6)))
  }
  return out
})

const runIndex = (runId: string) => state.runs.findIndex((r) => r.id === runId)

const laneX = (i: number) => RULER_W + i * (laneW.value + GAP_W)
const totalWidth = computed(
  () => RULER_W + state.runs.length * laneW.value + (state.runs.length - 1) * GAP_W + PAD,
)

function inQuery(from: number, to: number) {
  const q = state.lastQuery
  if (!q) return false
  return to >= q.from - 1e-9 && from <= q.to + 1e-9
}

const selectedId = computed(() => state.selectedSegmentId)

function onKeyEnter(id: string, e: KeyboardEvent) {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    selectSegment(id)
  }
}
</script>

<template>
  <section class="panel">
    <h2>钻孔深度轴（米，越深越靠下）</h2>
    <div class="legend" style="margin-bottom: 10px">
      <span class="item"><span class="swatch" style="background: var(--gap-fill)"></span>已知缺段（有丈量位置）</span>
      <span class="item"><span class="swatch" style="background: var(--warning)"></span>缺段位置未知（只标回次，不猜位置）</span>
      <span class="item"><span class="tag">补</span>补取芯</span>
    </div>
    <div ref="scrollEl" class="axis-scroll">
      <svg :width="totalWidth" :height="AXIS_H" role="img" aria-label="钻孔深度轴">
        <defs>
          <!-- 已知缺段斜纹：tone-on-tone，颜色取表面层与网格线 -->
          <pattern id="gap-hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="8" height="8" fill="var(--surface-2)" />
            <rect width="2.5" height="8" fill="var(--gridline)" />
          </pattern>
        </defs>
        <!-- 网格与刻度 -->
        <g>
          <line
            v-for="t in ticks"
            :key="t"
            :x1="RULER_W - 8"
            :x2="totalWidth - PAD"
            :y1="yOf(t)"
            :y2="yOf(t)"
            stroke="var(--gridline)"
            stroke-width="1"
          />
          <line
            :x1="RULER_W - 8"
            :x2="RULER_W - 8"
            :y1="PLOT_TOP"
            :y2="PLOT_BOTTOM"
            stroke="var(--axis)"
            stroke-width="1"
          />
          <text
            v-for="t in ticks"
            :key="`lbl-${t}`"
            :x="RULER_W - 14"
            :y="yOf(t) + 4"
            text-anchor="end"
            font-size="11"
            fill="var(--text-muted)"
            font-variant-numeric="tabular-nums"
          >{{ t.toFixed(1) }}</text>
        </g>

        <!-- 表头带：回次名称与「缺失位置未知」警示，均不参与深度定位 -->
        <g v-for="(run, i) in state.runs" :key="`head-${run.id}`">
          <text
            :x="laneX(i) + 6"
            :y="HEADER_H - 18"
            font-size="11"
            font-weight="600"
            fill="var(--text-secondary)"
          >{{ run.name }}</text>
          <g v-if="run.unknownLoss">
            <rect
              :x="laneX(i) + 6"
              :y="HEADER_H - 13"
              :width="laneW - 12"
              height="12"
              rx="3"
              fill="var(--warning)"
            />
            <text
              :x="laneX(i) + laneW / 2"
              :y="HEADER_H - 4"
              text-anchor="middle"
              font-size="9.5"
              fill="var(--on-warning)"
            >有缺失 · 位置未知</text>
          </g>
        </g>

        <!-- 回次泳道 -->
        <g v-for="(run, i) in state.runs" :key="run.id">
          <rect
            :x="laneX(i)"
            :y="yOf(run.from)"
            :width="laneW"
            :height="hOf(run.to - run.from)"
            rx="6"
            fill="var(--surface-2)"
            stroke="var(--border)"
          />
          <!-- 未知缺失的警示只挂在泳道整段左缘，不指向任何具体深度 -->
          <rect
            v-if="run.unknownLoss"
            :x="laneX(i)"
            :y="yOf(run.from) + 2"
            width="4"
            :height="hOf(run.to - run.from) - 4"
            rx="2"
            fill="var(--warning)"
          >
            <title>{{ run.name }}：本回次有取芯缺失，缺段位置未知，图上不猜测缺口位置</title>
          </rect>

          <!-- 已知缺段：按丈量位置画斜纹空块 -->
          <rect
            v-for="g in run.gaps"
            :key="g.id"
            :x="laneX(i) + 10"
            :y="yOf(g.from)"
            :width="laneW - 20"
            :height="Math.max(4, hOf(g.to - g.from))"
            rx="3"
            fill="url(#gap-hatch)"
            stroke="var(--border)"
          >
            <title>{{ run.name }} 已知缺段 {{ fmtRange(g) }}（{{ g.note ?? '无备注' }}）</title>
          </rect>
        </g>

        <!-- 实物段：画在所属回次泳道内 -->
        <g
          v-for="seg in state.segments"
          :key="seg.id"
          class="seg-mark"
          :class="{ active: selectedId === seg.id }"
          tabindex="0"
          role="button"
          :aria-label="`${runById(seg.runId)?.name} 段 ${seg.id}，深度 ${fmtRange(seg)}`"
          @click="selectSegment(seg.id)"
          @keydown="onKeyEnter(seg.id, $event)"
        >
          <rect
            :x="laneX(runIndex(seg.runId)) + 10"
            :y="yOf(seg.from)"
            :width="laneW - 20"
            :height="Math.max(6, hOf(seg.to - seg.from))"
            rx="4"
            :fill="colorForRun(runIndex(seg.runId))"
            :stroke="inQuery(seg.from, seg.to) ? 'var(--text-primary)' : 'none'"
            stroke-width="2"
          >
            <title>{{ runById(seg.runId)?.name }} · {{ seg.id }}{{ seg.isReplacement ? '（补取芯）' : '' }}&#10;深度 {{ fmtRange(seg) }}&#10;点击查看箱格位置</title>
          </rect>
          <text
            v-if="hOf(seg.to - seg.from) >= 22"
            :x="laneX(runIndex(seg.runId)) + laneW / 2"
            :y="yOf(seg.from) + hOf(seg.to - seg.from) / 2 + 4"
            text-anchor="middle"
            font-size="11"
            :fill="inkForRun(runIndex(seg.runId))"
            pointer-events="none"
          >{{ seg.id }}{{ seg.isReplacement ? ' 补' : '' }}</text>
        </g>

        <!-- 查询区间高亮 -->
        <rect
          v-if="state.lastQuery"
          :x="RULER_W - 8"
          :y="yOf(state.lastQuery.from)"
          :width="totalWidth - RULER_W"
          :height="Math.max(2, hOf(state.lastQuery.to - state.lastQuery.from))"
          fill="var(--series-1)"
          opacity="0.08"
          pointer-events="none"
        />

        <!-- 定位标记 -->
        <g v-for="m in state.markers.filter(x => x.kind === 'locator')" :key="m.id">
          <line
            :x1="RULER_W - 8"
            :x2="totalWidth - PAD"
            :y1="yOf(m.from)"
            :y2="yOf(m.from)"
            :stroke="m.status === 'ok' ? 'var(--critical)' : 'var(--text-muted)'"
            stroke-width="1.5"
            :stroke-dasharray="m.status === 'ok' ? '5 4' : '2 4'"
          />
          <title>{{ m.label }}（{{ m.status === 'ok' ? '有效' : m.status === 'uncertain' ? '不确定' : '失效' }}）</title>
        </g>
      </svg>
    </div>
    <p class="muted" style="font-size: 12px; margin: 8px 0 0">
      点击任一色块可与右侧箱格联动；表格式清单在下方「查找清单」面板，信息不依赖悬浮。
    </p>
  </section>
</template>

<style scoped>
.axis-scroll {
  overflow-x: auto;
}
.seg-mark {
  cursor: pointer;
  outline: none;
}
.seg-mark rect {
  transition: filter 0.12s ease;
}
.seg-mark:hover rect,
.seg-mark:focus-visible rect {
  filter: brightness(1.1);
}
.seg-mark.active rect {
  stroke: var(--text-primary);
  stroke-width: 2;
}
</style>
