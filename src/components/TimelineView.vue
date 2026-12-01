<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { SAMPLE_EVENTS, SEGMENTS, SITES } from '../data/sample'
import { pairRows, resolutions, selectEvent, setHoverPair, state } from '../store'
import {
  formatIsoUtc,
  formatTimeShort,
  getDayClockMap,
  pad2,
  zonedParts,
} from '../lib/time'
import type { StationEvent } from '../types'

const H = 312
const PAD_L = 158
const PAD_R = 30
const AXIS_Y = 236
const LANE_A_CY = 92
const LANE_B_CY = 178

const wrapRef = ref<HTMLDivElement | null>(null)
const containerWidth = ref(1000)
let ro: ResizeObserver | undefined

onMounted(() => {
  if (wrapRef.value) {
    containerWidth.value = wrapRef.value.clientWidth
    ro = new ResizeObserver((entries) => {
      containerWidth.value = entries[0].contentRect.width
    })
    ro.observe(wrapRef.value)
  }
})

onBeforeUnmount(() => ro?.disconnect())

const svgWidth = computed(() => Math.max(containerWidth.value, 760))
const plotW = computed(() => svgWidth.value - PAD_L - PAD_R)

const segment = computed(() => SEGMENTS.find((s) => s.id === state.activeSegmentId) ?? SEGMENTS[0])
const displayZone = computed(() => state.settings.displayZone === 'UTC' ? 'UTC'
  : state.settings.displayZone === 'A' ? state.settings.zoneA
  : state.settings.displayZone === 'B' ? state.settings.zoneB
  : state.settings.displayZone)

function X(ms: number): number {
  const s = segment.value
  return PAD_L + ((ms - s.rangeStartMs) / (s.rangeEndMs - s.rangeStartMs)) * plotW.value
}

/* ---------------- 刻度 ---------------- */

const ticks = computed<number[]>(() => {
  const spanMin = (segment.value.rangeEndMs - segment.value.rangeStartMs) / 60000
  const steps = [10, 15, 20, 30, 60, 120, 180, 360, 720]
  const stepMin = steps.find((s) => spanMin / s <= 9) ?? 720
  const stepMs = stepMin * 60000
  const out: number[] = []
  for (let t = Math.floor(segment.value.rangeStartMs / stepMs) * stepMs; t <= segment.value.rangeEndMs; t += stepMs) {
    out.push(t)
  }
  return out
})

function dayKey(ms: number, zone: string): string {
  const p = zonedParts(ms, zone)
  return `${p.year}-${p.month}-${p.day}`
}

const dayBoundaries = computed<Array<{ ms: number; label: string; x: number }>>(() => {
  const zone = displayZone.value
  const start = segment.value.rangeStartMs
  const end = segment.value.rangeEndMs
  const HOUR = 3600_000
  const out: Array<{ ms: number; label: string; x: number }> = []
  let prev = dayKey(start, zone)
  for (let t = start + HOUR; t <= end; t += HOUR) {
    const key = dayKey(t, zone)
    if (key !== prev) {
      let lo = t - HOUR
      let hi = t
      while (hi - lo > 60_000) {
        const mid = Math.floor((lo + hi) / 2)
        if (dayKey(mid, zone) === key) hi = mid
        else lo = mid
      }
      const p = zonedParts(hi, zone)
      out.push({ ms: hi, label: `${p.month}月${p.day}日`, x: X(hi) })
      prev = key
    }
  }
  return out
})

/* ---------------- 换钟区间带 ---------------- */

interface Band {
  kind: 'gap' | 'overlap'
  cx: number
  x0: number
  x1: number
  label: string
  color: string
}

const bands = computed<Band[]>(() => {
  const out: Band[] = []
  for (const td of segment.value.transitionDates) {
    const map = getDayClockMap(td.zone, td.year, td.month, td.day)
    for (const s of map.overlaps) {
      const x0 = X(s.absStartMs)
      const x1 = X(s.absEndMs)
      out.push({
        kind: 'overlap',
        cx: (x0 + x1) / 2,
        x0,
        x1: Math.max(x1, x0 + 18),
        label: `重复钟点 ${pad2(s.wallStart.hour)}:${pad2(s.wallStart.minute)}–${pad2(s.wallEnd.hour)}:${pad2(s.wallEnd.minute)} 走两遍`,
        color: '#e9a800',
      })
    }
    for (const s of map.gaps) {
      const cx = X(s.absStartMs)
      out.push({
        kind: 'gap',
        cx,
        x0: cx - 8,
        x1: cx + 8,
        label: `跳过的一小时 ${pad2(s.wallStart.hour)}:${pad2(s.wallStart.minute)}–${pad2(s.wallEnd.hour)}:${pad2(s.wallEnd.minute)}（钟面没走过）`,
        color: '#d03b3b',
      })
    }
  }
  return out
})

/* ---------------- 事件标记与防撞布局 ---------------- */

interface TMarker {
  key: string
  eventId: string
  site: 'A' | 'B'
  utcMs: number
  x: number
  y: number
  shape: 'circle' | 'diamond' | 'triangle'
  color: string
  chosen: boolean
  selected: boolean
  forceLabel: boolean
  /** 短序号标签置于标记上方（歧义双候选），其余置于右侧 */
  labelAbove: boolean
  label: string
  title: string
}

function markerTitle(e: StationEvent, extra: string, utcMs: number): string {
  return `${e.id}（${SITES[e.siteId].shortName} 第 ${e.lineNo} 行）\n原始记录：${e.raw}\n${extra}\n绝对时刻：${formatIsoUtc(utcMs)}`
}

const markers = computed<TMarker[]>(() => {
  const raw: Array<Omit<TMarker, 'x' | 'y'>> = []
  for (const e of SAMPLE_EVENTS.filter((ev) => ev.segmentId === segment.value.id)) {
    const r = resolutions.value.get(e.id)
    if (!r) continue
    const d = state.decisions[e.id]
    const color = SITES[e.siteId].accent
    const selected = state.selectedEventId === e.id

    if (r.status === 'invalid') {
      if (d?.type === 'correct' && d.correctionUtcMs != null) {
        raw.push({
          key: `${e.id}#correction`,
          eventId: e.id,
          site: e.siteId,
          utcMs: d.correctionUtcMs,
          shape: 'diamond',
          color: '#6250d6',
          chosen: true,
          selected,
          forceLabel: true,
          labelAbove: false,
          label: `${e.id} 补正`,
          title: markerTitle(e, `人工补正：${d.correctionNote ?? ''}`, d.correctionUtcMs),
        })
      } else {
        const at = r.gapSpan?.absStartMs ?? segment.value.rangeStartMs
        raw.push({
          key: `${e.id}#invalid`,
          eventId: e.id,
          site: e.siteId,
          utcMs: at,
          shape: 'triangle',
          color: '#d03b3b',
          chosen: false,
          selected,
          forceLabel: true,
          labelAbove: false,
          label: `${e.id} 无效 ${e.wall ? `${pad2(e.wall.hour)}:${pad2(e.wall.minute)}` : ''}`,
          title: markerTitle(e, '无效时间：该钟点在换钟跳时中不存在，等待人工补正', at),
        })
      }
      continue
    }

    for (const c of r.candidates) {
      const chosen = d?.type === 'choose' && d.chosenCandidateKey === c.key
      const ambiguous = r.status === 'ambiguous'
      raw.push({
        key: c.key,
        eventId: e.id,
        site: e.siteId,
        utcMs: c.utcMs,
        shape: 'circle',
        color,
        chosen,
        selected,
        forceLabel: false,
        labelAbove: ambiguous,
        label: ambiguous ? (c.kind === 'ambiguous-earlier' ? '①' : '②') : e.id,
        title: markerTitle(e, c.label, c.utcMs),
      })
    }
  }

  const withXY = raw.map((m) => ({ ...m, x: X(m.utcMs), y: 0 }))
  layoutLane(withXY.filter((m) => m.site === 'A'), LANE_A_CY)
  layoutLane(withXY.filter((m) => m.site === 'B'), LANE_B_CY)
  return withXY
})

/** 同一泳道内按 x 贪心分到 3 个亚行，避免同一钟点的多条记录完全重叠 */
function layoutLane(lane: TMarker[], cy: number): void {
  const rows: TMarker[][] = [[], [], []]
  const sorted = [...lane].sort((a, b) => a.utcMs - b.utcMs)
  for (const m of sorted) {
    let placed = false
    for (let row = 0; row < 3; row += 1) {
      if (rows[row].every((o) => Math.abs(o.x - m.x) > 22)) {
        m.y = cy + (row - 1) * 17
        rows[row].push(m)
        placed = true
        break
      }
    }
    if (!placed) m.y = cy + 17
  }
}

const markerByKey = computed(() => new Map(markers.value.map((m) => [m.key, m])))

/* ---------------- 配对连线 ---------------- */

interface Connector {
  id: string
  pairId: string
  x1: number
  y1: number
  x2: number
  y2: number
  status: string
  stale: boolean
  multi: boolean
  hovered: boolean
  dimmed: boolean
  aEventId: string
}

const connectors = computed<Connector[]>(() => {
  const hoverId = state.hoverPairId
  const selId = state.selectedEventId
  const out: Connector[] = []
  for (const row of pairRows.value) {
    const s = row.suggestion
    if (!s || s.segmentId !== segment.value.id) continue
    const ma = markerByKey.value.get(s.aKey)
    const mb = markerByKey.value.get(s.bKey)
    if (!ma || !mb) continue
    out.push({
      id: row.pairId,
      pairId: row.pairId,
      x1: ma.x,
      y1: ma.y,
      x2: mb.x,
      y2: mb.y,
      status: row.status,
      stale: row.stale,
      multi: row.multi,
      hovered: hoverId === row.pairId,
      dimmed: selId !== s.aEventId && selId !== s.bEventId,
      aEventId: s.aEventId,
    })
  }
  return out
})

/** 选中的歧义事件两个候选之间的虚线弧（重复钟点的两个位置） */
const duplicateBrackets = computed(() => {
  const out: Array<{ id: string; d: string }> = []
  const byEvent = new Map<string, TMarker[]>()
  for (const m of markers.value) {
    if (m.shape !== 'circle') continue
    const list = byEvent.get(m.eventId) ?? []
    list.push(m)
    byEvent.set(m.eventId, list)
  }
  for (const [eventId, ms] of byEvent) {
    if (ms.length !== 2) continue
    const [a, b] = [...ms].sort((p, q) => p.x - q.x)
    const my = Math.min(a.y, b.y) - 14
    out.push({
      id: `${eventId}-bracket`,
      d: `M ${a.x} ${a.y} Q ${(a.x + b.x) / 2} ${my - 6} ${b.x} ${b.y}`,
    })
  }
  return out
})

const hoverEndpointKeys = computed<Set<string>>(() => {
  const set = new Set<string>()
  if (!state.hoverPairId) return set
  const row = pairRows.value.find((r) => r.pairId === state.hoverPairId)
  if (row?.suggestion) {
    set.add(row.suggestion.aKey)
    set.add(row.suggestion.bKey)
  }
  return set
})

function labelVisible(m: TMarker): boolean {
  if (m.forceLabel || m.selected) return true
  if (hoverEndpointKeys.value.has(m.key)) return true
  return false
}

function connectorStroke(c: Connector): string {
  if (c.hovered) return '#2a78d6'
  if (c.status === 'confirmed') return c.stale ? '#d03b3b' : '#0ca30c'
  return c.multi ? '#d99400' : '#a3a198'
}

function connectorDash(c: Connector): string | undefined {
  if (c.hovered) return undefined
  if (c.status === 'confirmed') return c.stale ? '7 4' : undefined
  return c.multi ? '5 4' : '3 4'
}

function onMarkerClick(m: TMarker): void {
  selectEvent(m.eventId)
}
</script>

<template>
  <section class="card" aria-label="绝对时间线">
    <div class="card-head">
      <h2 class="card-title">
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <path d="M3 12h18" />
          <circle cx="7" cy="12" r="2.2" />
          <circle cx="17" cy="12" r="2.2" />
        </svg>
        绝对时间线
      </h2>
      <span class="card-desc">横轴是真实流逝的 UTC 时刻；轴标签随显示时区换算，两个相同本地钟点各占一个位置</span>
      <span class="spacer" />
      <div class="seg-tabs" role="tablist" aria-label="时间窗口">
        <button
          v-for="s in SEGMENTS"
          :key="s.id"
          class="seg-tab"
          :class="{ active: state.activeSegmentId === s.id }"
          role="tab"
          :aria-selected="state.activeSegmentId === s.id"
          @click="state.activeSegmentId = s.id"
        >
          {{ s.title }}
          <span class="seg-tab-sub">{{ s.subtitle }}</span>
        </button>
      </div>
    </div>

    <div ref="wrapRef" class="timeline-wrap">
      <svg :width="svgWidth" :height="H" :viewBox="`0 0 ${svgWidth} ${H}`" role="img"
        :aria-label="`${segment.title}时间线，显示时区 ${displayZone}`">
        <defs>
          <pattern id="gap-hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="7" height="7" fill="rgba(208,59,59,0.10)" />
            <line x1="0" y1="0" x2="0" y2="7" stroke="#d03b3b" stroke-width="2" opacity="0.55" />
          </pattern>
        </defs>

        <!-- 日期分界（按显示时区的午夜） -->
        <g>
          <g v-for="b in dayBoundaries" :key="`db-${b.ms}`">
            <line
              :x1="b.x" :x2="b.x" :y1="44" :y2="AXIS_Y"
              stroke="#e3e2da" stroke-width="1"
            />
            <text :x="b.x" :y="270" text-anchor="middle" class="tl-date-label">{{ b.label }}</text>
          </g>
        </g>

        <!-- 换钟区间带 -->
        <g>
          <template v-for="b in bands" :key="`band-${b.kind}-${b.cx}`">
            <rect
              v-if="b.kind === 'overlap'"
              :x="b.x0" :y="12" :width="b.x1 - b.x0" :height="28"
              rx="5" fill="rgba(233,168,0,0.16)" :stroke="b.color" stroke-width="1.2" stroke-dasharray="4 3"
            />
            <rect
              v-else
              :x="b.x0" :y="10" :width="b.x1 - b.x0" :height="32"
              rx="3" fill="url(#gap-hatch)" :stroke="b.color" stroke-width="1.2"
            />
            <text :x="b.cx" :y="30" text-anchor="middle" class="tl-band-label" :fill="b.color">{{ b.label }}</text>
          </template>
        </g>

        <!-- 泳道底轨与名称 -->
        <line :x1="PAD_L" :x2="svgWidth - PAD_R" :y1="LANE_A_CY" :y2="LANE_A_CY" stroke="#eceae2" stroke-width="10" stroke-linecap="round" />
        <line :x1="PAD_L" :x2="svgWidth - PAD_R" :y1="LANE_B_CY" :y2="LANE_B_CY" stroke="#eceae2" stroke-width="10" stroke-linecap="round" />
        <g>
          <circle cx="18" :cy="LANE_A_CY" r="5" :fill="SITES.A.accent" />
          <text x="30" :y="LANE_A_CY + 4" class="tl-lane-name">甲站 · 松岭</text>
          <text x="30" :y="LANE_A_CY + 18" class="tl-lane-zone">{{ state.settings.zoneA }}</text>
          <circle cx="18" :cy="LANE_B_CY" r="5" :fill="SITES.B.accent" />
          <text x="30" :y="LANE_B_CY + 4" class="tl-lane-name">乙站 · 海门</text>
          <text x="30" :y="LANE_B_CY + 18" class="tl-lane-zone">{{ state.settings.zoneB }}（日志用 UTC）</text>
        </g>

        <!-- 选中事件的聚焦竖线 -->
        <g>
          <line
            v-for="m in markers.filter((m) => m.selected)"
            :key="`focus-${m.key}`"
            :x1="m.x" :x2="m.x" :y1="46" :y2="AXIS_Y"
            :stroke="m.color" stroke-width="12" opacity="0.08"
          />
        </g>

        <!-- 歧义双候选弧 -->
        <g>
          <path
            v-for="b in duplicateBrackets"
            :key="b.id"
            :d="b.d"
            fill="none"
            stroke="#e9a800"
            stroke-width="1.3"
            stroke-dasharray="3 3"
            opacity="0.7"
          />
        </g>

        <!-- 配对连线（先画透明命中层） -->
        <g>
          <line
            v-for="c in connectors"
            :key="`hit-${c.id}`"
            :x1="c.x1" :y1="c.y1" :x2="c.x2" :y2="c.y2"
            stroke="transparent" stroke-width="14"
            style="cursor: pointer"
            @mouseenter="setHoverPair(c.pairId)"
            @mouseleave="setHoverPair(null)"
            @click="selectEvent(c.aEventId)"
          >
            <title>配对 {{ c.id }}</title>
          </line>
          <line
            v-for="c in connectors"
            :key="c.id"
            :x1="c.x1" :y1="c.y1" :x2="c.x2" :y2="c.y2"
            :stroke="connectorStroke(c)"
            :stroke-width="c.hovered ? 3 : c.status === 'confirmed' ? 2.2 : 1.4"
            :stroke-dasharray="connectorDash(c)"
            :opacity="c.dimmed && !c.hovered ? 0.12 : c.hovered ? 1 : c.status === 'confirmed' ? 0.9 : 0.75"
            pointer-events="none"
          />
        </g>

        <!-- 事件标记 -->
        <g>
          <g
            v-for="m in markers"
            :key="m.key"
            style="cursor: pointer"
            @click="onMarkerClick(m)"
          >
            <title>{{ m.title }}</title>
            <!-- 选中/已选外环 -->
            <circle v-if="m.shape === 'circle' && (m.chosen || m.selected)"
              :cx="m.x" :cy="m.y" r="10" fill="none"
              :stroke="m.chosen ? '#0ca30c' : m.color" stroke-width="2.2" opacity="0.95" />
            <circle v-if="m.shape === 'circle'"
              :cx="m.x" :cy="m.y" r="6.5"
              :fill="m.chosen ? m.color : 'var(--surface)'"
              :stroke="m.color" :stroke-width="m.chosen ? 2 : 2.4" />
            <path v-else-if="m.shape === 'diamond'"
              :d="`M ${m.x} ${m.y - 8} L ${m.x + 8} ${m.y} L ${m.x} ${m.y + 8} L ${m.x - 8} ${m.y} Z`"
              :fill="m.color" stroke="#fff" stroke-width="1.6" />
            <path v-else
              :d="`M ${m.x} ${m.y - 8} L ${m.x + 8.5} ${m.y + 6} L ${m.x - 8.5} ${m.y + 6} Z`"
              :fill="m.color" stroke="#fff" stroke-width="1.6" />
            <text
              v-if="labelVisible(m)"
              :x="m.shape === 'triangle' ? m.x - 12 : m.labelAbove ? m.x : m.x + 11"
              :y="m.shape === 'triangle' ? m.y - 9 : m.labelAbove ? m.y - 13 : m.y + 3.5"
              :text-anchor="m.shape === 'triangle' ? 'end' : m.labelAbove ? 'middle' : 'start'"
              class="tl-marker-label"
              :class="{ 'tl-marker-selected': m.selected, 'tl-marker-num': m.labelAbove }"
              :fill="m.selected ? '#141412' : '#52514e'"
            >{{ m.label }}</text>
          </g>
        </g>

        <!-- 时间轴与刻度 -->
        <line :x1="PAD_L" :x2="svgWidth - PAD_R" :y1="AXIS_Y" :y2="AXIS_Y" stroke="#c6c4ba" stroke-width="1.2" />
        <g>
          <template v-for="t in ticks" :key="`tick-${t}`">
            <line :x1="X(t)" :x2="X(t)" :y1="AXIS_Y" :y2="AXIS_Y + 5" stroke="#c6c4ba" />
            <text :x="X(t)" :y="AXIS_Y + 19" text-anchor="middle" class="tl-tick-label">
              {{ formatTimeShort(t, displayZone) }}
            </text>
            <text v-if="displayZone !== 'UTC'" :x="X(t)" :y="AXIS_Y + 37" text-anchor="middle" class="tl-utc-tick">
              {{ formatTimeShort(t, 'UTC') }}Z
            </text>
          </template>
        </g>
        <text :x="PAD_L" :y="AXIS_Y - 8" class="tl-axis-caption">
          轴标签：{{ displayZone === 'UTC' ? 'UTC 统一时间' : displayZone }}
          <tspan v-if="displayZone !== 'UTC'" fill="#898781">　·　下排小字为 UTC</tspan>
        </text>
      </svg>
    </div>

    <div class="timeline-legend">
      <span class="legend-item"><span class="legend-dot" :style="{ background: SITES.A.accent }" />甲站事件</span>
      <span class="legend-item"><span class="legend-dot" :style="{ background: SITES.B.accent }" />乙站事件</span>
      <span class="legend-item"><span class="legend-rect" style="background: rgba(233,168,0,.25); border:1px dashed #e9a800" />重复钟点区间</span>
      <span class="legend-item"><span class="legend-rect" style="background: repeating-linear-gradient(45deg, rgba(208,59,59,.25) 0 3px, #fcfcfb 3px 6px); border:1px solid #d03b3b" />跳过的一小时</span>
      <span class="legend-item"><span class="legend-swatch dashed" />建议配对</span>
      <span class="legend-item"><span class="legend-swatch confirmed" />已确认配对</span>
      <span class="legend-item"><span class="legend-swatch stale" />失效旧确认</span>
      <span class="legend-item"><span class="legend-dot" style="background: #6250d6; border-radius: 2px; transform: rotate(45deg)" />人工补正</span>
      <span class="legend-item"><span style="color:#d03b3b; font-weight:700">▲</span>无效时刻（无真实位置，标在跳变点）</span>
    </div>
  </section>
</template>

<style scoped>
.tl-tick-label {
  font-size: 11px;
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
  fill: #52514e;
}
.tl-utc-tick {
  font-size: 10px;
  font-family: var(--mono);
  fill: #898781;
}
.tl-date-label {
  font-size: 10.5px;
  fill: #898781;
  font-weight: 600;
}
.tl-axis-caption {
  font-size: 11px;
  fill: #52514e;
  font-weight: 650;
}
.tl-lane-name {
  font-size: 12.5px;
  font-weight: 700;
  fill: #141412;
}
.tl-lane-zone {
  font-size: 10px;
  font-family: var(--mono);
  fill: #898781;
}
.tl-band-label {
  font-size: 10.5px;
  font-weight: 700;
  paint-order: stroke;
  stroke: var(--surface);
  stroke-width: 3.5px;
  stroke-linejoin: round;
}
.tl-marker-num {
  font-size: 13px;
  font-weight: 800;
  fill: #7a5600;
}
.tl-marker-label {
  font-size: 10.5px;
  font-weight: 600;
  paint-order: stroke;
  stroke: var(--surface);
  stroke-width: 3.5px;
  stroke-linejoin: round;
}
.tl-marker-selected {
  font-weight: 800;
}
</style>
