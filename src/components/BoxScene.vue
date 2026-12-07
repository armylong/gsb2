<script setup lang="ts">
import { computed, ref, onMounted, onUnmounted, useId } from 'vue'
import {
  CORNER_NAMES,
  ML_PER_CM,
  computeScene,
  cornerPoint,
  openRim,
  type BoxPreset,
  type CornerId,
  type Hit,
  type Mode,
  type Pt,
  type EdgeId,
} from '../physics/geometry'

const props = withDefaults(
  defineProps<{
    preset: BoxPreset
    theta: number
    V: number
    mode: Mode
    zoom?: number
    selectedId?: string | null
    interactive?: boolean
    compact?: boolean
  }>(),
  { zoom: 1, selectedId: null, interactive: true, compact: false },
)

const emit = defineEmits<{
  (e: 'select-hit', id: string): void
  (e: 'rotate-delta', deltaDeg: number): void
  (e: 'drag-start'): void
  (e: 'zoom', z: number): void
}>()

const uid = useId().replace(/[^a-zA-Z0-9]/g, '')

const VB_W = 880
const VB_H = 660
const PIVOT = { x: 440, y: 330 }

const scene = computed(() => computeScene(props.preset, props.theta, props.V, props.mode))
const rim = computed(() => openRim(props.preset, props.theta))

const rad = computed(() => (props.theta * Math.PI) / 180)
const sc = computed(() => Math.sin(rad.value))
const cc = computed(() => Math.cos(rad.value))
/** cm → px 的基础比例（不含视图缩放） */
const k = computed(() => Math.min(36, 384 / Math.max(props.preset.W, props.preset.H)))

// SVG matrix(a b c d e f)：local (x,y, y向上) → 屏幕
const m = computed(() => {
  const a = k.value * cc.value
  const b = k.value * sc.value
  const c = k.value * sc.value
  const d = -k.value * cc.value
  const e = PIVOT.x - (k.value / 2) * (cc.value * props.preset.W + sc.value * props.preset.H)
  const f = PIVOT.y - (k.value / 2) * (sc.value * props.preset.W - cc.value * props.preset.H)
  return { a, b, c, d, e, f, str: `matrix(${a} ${b} ${c} ${d} ${e} ${f})` }
})

function toScreen(p: Pt): Pt {
  return {
    x: m.value.a * p.x + m.value.c * p.y + m.value.e,
    y: m.value.b * p.x + m.value.d * p.y + m.value.f,
  }
}

const viewBox = computed(() => {
  const z = props.interactive ? props.zoom : 1
  return `${PIVOT.x - VB_W / (2 * z)} ${PIVOT.y - VB_H / (2 * z)} ${VB_W / z} ${VB_H / z}`
})

function pointsStr(poly: Pt[]): string {
  return poly.map((p) => `${p.x.toFixed(3)},${p.y.toFixed(3)}`).join(' ')
}

// ---------- 刻度 ----------
interface Tick {
  pos: number
  major: boolean
}
function ticksAlong(len: number, minor: number, major: number): Tick[] {
  const out: Tick[] = []
  const n = Math.round(len / minor)
  for (let i = 0; i <= n; i++) {
    const pos = Math.round(i * minor * 1000) / 1000
    const isMajor = Math.abs(pos / major - Math.round(pos / major)) < 1e-6
    out.push({ pos, major: isMajor })
  }
  return out
}

const verticalTicks = computed(() => ticksAlong(props.preset.H, props.preset.minor, props.preset.major))
const horizontalTicks = computed(() => ticksAlong(props.preset.W, props.preset.minor, props.preset.major))

interface LabelPos {
  x: number
  y: number
  rotate: number
  anchor: 'start' | 'middle' | 'end'
  ml?: number
  cm: number
  major: boolean
}

const leftLabels = computed<LabelPos[]>(() =>
  verticalTicks.value
    .filter((t) => t.major)
    .map((t) => {
      const sp = toScreen({ x: -1.05, y: t.pos })
      return { x: sp.x, y: sp.y, rotate: props.theta, anchor: 'end' as const, ml: t.pos * ML_PER_CM(props.preset), cm: t.pos, major: true }
    }),
)
const rightLabels = computed<LabelPos[]>(() =>
  verticalTicks.value
    .filter((t) => t.major)
    .map((t) => {
      const sp = toScreen({ x: props.preset.W + 1.05, y: t.pos })
      return { x: sp.x, y: sp.y, rotate: props.theta, anchor: 'start' as const, ml: t.pos * ML_PER_CM(props.preset), cm: t.pos, major: true }
    }),
)
const bottomLabels = computed<LabelPos[]>(() =>
  horizontalTicks.value
    .filter((t) => t.major)
    .map((t) => {
      const sp = toScreen({ x: t.pos, y: -1.05 })
      return { x: sp.x, y: sp.y, rotate: props.theta, anchor: 'middle' as const, cm: t.pos, major: true }
    }),
)
const topLabels = computed<LabelPos[]>(() =>
  horizontalTicks.value
    .filter((t) => t.major)
    .map((t) => {
      const sp = toScreen({ x: t.pos, y: props.preset.H + 1.05 })
      return { x: sp.x, y: sp.y, rotate: props.theta, anchor: 'middle' as const, cm: t.pos, major: true }
    }),
)

const cornerTag = computed(() => {
  const ids = scene.value.topology.cornerIds
  return ids.map((id: CornerId) => {
    const off: Pt =
      id === 'BL' ? { x: -1.7, y: -1.7 }
      : id === 'BR' ? { x: props.preset.W + 1.7, y: -1.7 }
      : id === 'TR' ? { x: props.preset.W + 1.7, y: props.preset.H + 1.7 }
      : { x: -1.7, y: props.preset.H + 1.7 }
    const sp = toScreen(off)
    const anchor = sp.x < PIVOT.x ? 'end' : 'start'
    return { id, name: CORNER_NAMES[id], x: sp.x, y: sp.y, anchor }
  })
})

// ---------- 交点标记（屏幕空间，尺寸不随缩放变化） ----------
interface Marker {
  id: string
  sx: number
  sy: number
  chipX: number
  chipY: number
  chipW: number
  chip: string
  selected: boolean
}

function textWidth(s: string): number {
  let w = 0
  for (const ch of s) w += /[一-鿿]/.test(ch) ? 13 : 7.4
  return w
}

/** 按交点所在边/角把读数 chip 放到刻度数字之外，并用引线相连 */
function placeChip(h: Hit, sp: Pt, chipW: number): { x: number; y: number } {
  const halfW = chipW / 2
  let x = sp.x
  let y = sp.y - 30
  const has = (e: EdgeId): boolean => h.edges.includes(e)
  const corner = h.corners[0]
  if (corner === 'BL') {
    x = sp.x - 80
    y = sp.y + 48
  } else if (corner === 'BR') {
    x = sp.x + 80
    y = sp.y + 48
  } else if (corner === 'TR') {
    x = sp.x + 86
    y = sp.y - 44
  } else if (corner === 'TL') {
    x = sp.x - 86
    y = sp.y - 44
  } else if (has('left')) {
    x = sp.x - 120
    y = sp.y - 28
  } else if (has('right')) {
    x = sp.x + 120
    y = sp.y - 28
  } else if (has('bottom')) {
    x = sp.x
    y = sp.y + 56
  } else if (has('top')) {
    x = sp.x
    y = sp.y - 58
  } else {
    x = sp.x + (sp.x < PIVOT.x ? -92 : 92)
    y = sp.y - 24
  }
  x = Math.min(Math.max(x, halfW + 8), VB_W - halfW - 8)
  y = Math.min(Math.max(y, 28), VB_H - 42)
  return { x, y }
}

const markers = computed<Marker[]>(() =>
  scene.value.hits.map((h) => {
    const sp = toScreen(h.point)
    const chipW = textWidth(h.chip) + 16
    const pos = placeChip(h, sp, chipW)
    return {
      id: h.id,
      sx: sp.x,
      sy: sp.y,
      chipX: pos.x,
      chipY: pos.y,
      chipW,
      chip: h.chip,
      selected: props.selectedId === h.id,
    }
  }),
)

const spillScreen = computed<Pt | null>(() =>
  scene.value.spillPoint ? toScreen(scene.value.spillPoint) : null,
)
const rimScreen = computed<Pt>(() => toScreen(cornerPoint(props.preset, rim.value.spillCorner)))

// ---------- 指针拖拽旋转 ----------
const svgRef = ref<SVGSVGElement | null>(null)
const dragging = ref(false)
let lastPolar = 0

function pivotClient(): { x: number; y: number } {
  const r = svgRef.value!.getBoundingClientRect()
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
}
function polarOf(e: PointerEvent): number {
  const c = pivotClient()
  return Math.atan2(e.clientY - c.y, e.clientX - c.x)
}
function onPointerDown(e: PointerEvent): void {
  if (!props.interactive) return
  if (e.pointerType === 'mouse' && e.button !== 0) return
  dragging.value = true
  emit('drag-start')
  try {
    svgRef.value?.setPointerCapture(e.pointerId)
  } catch {
    /* noop */
  }
  lastPolar = polarOf(e)
}
function onPointerMove(e: PointerEvent): void {
  if (!dragging.value) return
  const a = polarOf(e)
  let d = ((a - lastPolar) * 180) / Math.PI
  while (d > 180) d -= 360
  while (d <= -180) d += 360
  lastPolar = a
  if (Math.abs(d) > 0.01) emit('rotate-delta', d)
}
function onPointerUp(e: PointerEvent): void {
  dragging.value = false
  try {
    svgRef.value?.releasePointerCapture(e.pointerId)
  } catch {
    /* noop */
  }
}

function onWheel(e: WheelEvent): void {
  if (!props.interactive) return
  e.preventDefault()
  const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12
  emit('zoom', Math.min(2.4, Math.max(0.6, props.zoom * factor)))
}
onMounted(() => svgRef.value?.addEventListener('wheel', onWheel, { passive: false }))
onUnmounted(() => svgRef.value?.removeEventListener('wheel', onWheel))

function onHitClick(id: string): void {
  if (props.interactive) emit('select-hit', id)
}
</script>

<template>
  <svg
    ref="svgRef"
    :viewBox="viewBox"
    class="box-scene"
    :class="{ 'is-dragging': dragging, 'is-static': !interactive, compact }"
    role="img"
    :aria-label="`斜置刻度盒截面，倾角 ${theta.toFixed(1)} 度，水量 ${V.toFixed(0)} 毫升`"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
  >
    <defs>
      <linearGradient :id="`wg${uid}`" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#7dd3fc" stop-opacity="0.85" />
        <stop offset="100%" stop-color="#0284c7" stop-opacity="0.9" />
      </linearGradient>
      <radialGradient :id="`hg${uid}`" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="#fef3c7" stop-opacity="0.95" />
        <stop offset="100%" stop-color="#f59e0b" stop-opacity="0" />
      </radialGradient>
    </defs>

    <!-- 背景网格点（屏幕空间，不随盒子转） -->
    <g class="backdrop" aria-hidden="true">
      <rect x="0" y="0" :width="VB_W" :height="VB_H" fill="#f8fafc" />
    </g>

    <!-- ===== 盒内局部坐标系：盒子、水、刻度都随盒转动 ===== -->
    <g :transform="m.str">
      <!-- 玻璃盒底 -->
      <rect
        :x="0"
        :y="0"
        :width="preset.W"
        :height="preset.H"
        rx="0.12"
        fill="rgba(224, 242, 254, 0.28)"
        stroke="none"
      />
      <!-- 水体截面 -->
      <polygon
        :points="pointsStr(scene.poly)"
        :fill="`url(#wg${uid})`"
        stroke="#0369a1"
        stroke-width="0.05"
        stroke-linejoin="round"
      />
      <!-- 液面线（盒坐标内，保证与重力垂直） -->
      <line
        v-if="scene.chord"
        :x1="scene.chord[0].x"
        :y1="scene.chord[0].y"
        :x2="scene.chord[1].x"
        :y2="scene.chord[1].y"
        stroke="#e0f2fe"
        stroke-width="0.14"
        stroke-linecap="round"
      />

      <!-- 刻度线（随盒转动） -->
      <g class="ticks" stroke="#334155" stroke-linecap="square">
        <!-- 左壁 -->
        <line
          v-for="t in verticalTicks"
          :key="`ll${t.pos}`"
          :x1="t.major ? -0.5 : -0.26"
          :y1="t.pos"
          x2="0"
          :y2="t.pos"
          :stroke-width="t.major ? 0.07 : 0.04"
          :opacity="t.major ? 0.95 : 0.6"
        />
        <!-- 右壁 -->
        <line
          v-for="t in verticalTicks"
          :key="`rl${t.pos}`"
          :x1="preset.W"
          :y1="t.pos"
          :x2="preset.W + (t.major ? 0.5 : 0.26)"
          :y2="t.pos"
          :stroke-width="t.major ? 0.07 : 0.04"
          :opacity="t.major ? 0.95 : 0.6"
        />
        <!-- 底边 -->
        <line
          v-for="t in horizontalTicks"
          :key="`bl${t.pos}`"
          :x1="t.pos"
          :y1="t.major ? -0.5 : -0.26"
          :x2="t.pos"
          y2="0"
          :stroke-width="t.major ? 0.07 : 0.04"
          :opacity="t.major ? 0.95 : 0.6"
        />
        <!-- 顶边 -->
        <line
          v-for="t in horizontalTicks"
          :key="`tl${t.pos}`"
          :x1="t.pos"
          :y1="preset.H"
          :x2="t.pos"
          :y2="preset.H + (t.major ? 0.5 : 0.26)"
          :stroke-width="t.major ? 0.07 : 0.04"
          :opacity="t.major ? 0.95 : 0.6"
        />
      </g>

      <!-- 盒轮廓（最上层） -->
      <rect
        :x="0"
        :y="0"
        :width="preset.W"
        :height="preset.H"
        rx="0.12"
        fill="none"
        stroke="#1e293b"
        stroke-width="0.11"
      />
    </g>

    <!-- ===== 屏幕空间标注层（字号恒定） ===== -->
    <!-- 刻度数字：位置随盒，文字只旋转不镜像 -->
    <g class="tick-labels" font-family="inherit">
      <text
        v-for="l in leftLabels"
        :key="`lLab${l.cm}`"
        :transform="`translate(${l.x} ${l.y}) rotate(${l.rotate})`"
        text-anchor="end"
        class="tick-text"
      >
        <tspan class="tick-ml" x="0" dy="-0.32em">{{ Math.round(l.ml ?? 0) }}</tspan>
        <tspan class="tick-cm" x="0" dy="1.15em">{{ l.cm }} cm</tspan>
      </text>
      <text
        v-for="l in rightLabels"
        :key="`rLab${l.cm}`"
        :transform="`translate(${l.x} ${l.y}) rotate(${l.rotate})`"
        text-anchor="start"
        class="tick-text"
      >
        <tspan class="tick-ml" x="0" dy="-0.32em">{{ Math.round(l.ml ?? 0) }}</tspan>
        <tspan class="tick-cm" x="0" dy="1.15em">{{ l.cm }} cm</tspan>
      </text>
      <text
        v-for="l in bottomLabels"
        :key="`bLab${l.cm}`"
        :transform="`translate(${l.x} ${l.y}) rotate(${l.rotate})`"
        text-anchor="middle"
        class="tick-ruler-text"
      >
        {{ l.cm }}
      </text>
      <text
        v-for="l in topLabels"
        :key="`tLab${l.cm}`"
        :transform="`translate(${l.x} ${l.y}) rotate(${l.rotate})`"
        text-anchor="middle"
        class="tick-ruler-text tick-ruler-top"
      >
        {{ l.cm }}
      </text>
    </g>

    <!-- 角点名称（仅当液面经过该角） -->
    <g class="corner-tags">
      <text
        v-for="c in cornerTag"
        :key="c.id"
        :x="c.x"
        :y="c.y"
        :text-anchor="c.anchor"
        class="corner-tag-text"
      >
        {{ c.name }}
      </text>
    </g>

    <!-- 开口低沿候选点（开口模式且尚未溢流时） -->
    <g v-if="mode === 'open' && interactive && !scene.spillActive" class="rim-marker" :transform="`translate(${rimScreen.x} ${rimScreen.y})`">
      <circle r="11" fill="none" stroke="#d97706" stroke-width="1.6" stroke-dasharray="3 3" class="rim-ring" />
      <text y="-16" text-anchor="middle" class="rim-label">开口低沿</text>
    </g>

    <!-- 溢流点 + 下落水滴 -->
    <g v-if="spillScreen" class="spill-group" :transform="`translate(${spillScreen.x} ${spillScreen.y})`">
      <circle r="16" :fill="`url(#hg${uid})`" />
      <path d="M 0 -9 L 9 0 L 0 9 L -9 0 Z" fill="#f59e0b" stroke="#92400e" stroke-width="1.2" />
      <text y="-20" text-anchor="middle" class="spill-label">溢流出水点</text>
      <circle
        v-for="i in 3"
        :key="`drop${i}`"
        :cx="(i - 2) * 5"
        cy="8"
        r="3.2"
        fill="#38bdf8"
        class="spill-drop"
        :style="{ animationDelay: `${i * 0.32}s` }"
      />
    </g>

    <!-- 液面与盒边的交点：可选 -->
    <g
      v-for="mk in markers"
      :key="mk.id"
      class="hit-marker"
      :class="{ selected: mk.selected, clickable: interactive }"
      @pointerdown.stop
      @click.stop="onHitClick(mk.id)"
    >
      <circle :cx="mk.sx" :cy="mk.sy" r="16" fill="transparent" />
      <line
        class="hit-leader"
        :class="{ 'leader-selected': mk.selected }"
        :x1="mk.sx"
        :y1="mk.sy"
        :x2="mk.chipX"
        :y2="mk.chipY"
      />
      <circle :cx="mk.sx" :cy="mk.sy" r="11" class="hit-halo" />
      <circle :cx="mk.sx" :cy="mk.sy" :r="mk.selected ? 7 : 5.5" class="hit-dot" />
      <g :transform="`translate(${mk.chipX} ${mk.chipY})`" class="hit-chip">
        <rect
          :x="-mk.chipW / 2"
          y="-13"
          :width="mk.chipW"
          height="22"
          rx="6"
          :class="['hit-chip-rect', { 'chip-selected': mk.selected }]"
        />
        <text x="0" y="3" text-anchor="middle" class="hit-chip-text">
          {{ mk.chip }}
        </text>
      </g>
    </g>

    <!-- 重力方向指示（屏幕竖直向下 = 真实重力） -->
    <g v-if="!compact" class="gravity-indicator" transform="translate(824 78)" aria-hidden="true">
      <text x="0" y="-18" text-anchor="middle" class="gravity-text">重力 g</text>
      <line x1="0" y1="-8" x2="0" y2="34" stroke="#475569" stroke-width="2.4" stroke-linecap="round" />
      <path d="M -6 26 L 0 38 L 6 26 Z" fill="#475569" />
    </g>

    <g v-if="!compact" class="edge-legend" transform="translate(24 636)" aria-hidden="true">
      <text class="legend-text">拖动盒子任意处旋转 · 点击蓝点读取该边刻度 · 滚轮缩放视图（不改变数值）</text>
    </g>
  </svg>
</template>

<style scoped>
.box-scene {
  display: block;
  width: 100%;
  height: 100%;
  min-height: 420px;
  touch-action: none;
  user-select: none;
  cursor: grab;
  border-radius: 14px;
}
.box-scene.is-dragging {
  cursor: grabbing;
}
.box-scene.is-static {
  cursor: default;
}
.box-scene.compact {
  min-height: 0;
}
.tick-text {
  font-size: 11px;
  fill: #334155;
  font-weight: 600;
}
.tick-ml {
  font-size: 10.5px;
  font-weight: 700;
  fill: #0f172a;
}
.tick-cm {
  font-size: 8.5px;
  fill: #64748b;
  font-weight: 500;
}
.tick-ruler-text {
  font-size: 10px;
  fill: #475569;
  font-weight: 600;
}
.tick-ruler-top {
  fill: #64748b;
}
.corner-tag-text {
  font-size: 13px;
  font-weight: 800;
  fill: #b45309;
  paint-order: stroke;
  stroke: #fffbeb;
  stroke-width: 3.5px;
  stroke-linejoin: round;
}
.rim-label,
.spill-label {
  font-size: 12px;
  font-weight: 700;
  fill: #b45309;
  paint-order: stroke;
  stroke: #fff7ed;
  stroke-width: 3px;
}
.rim-ring {
  animation: rim-pulse 1.6s ease-in-out infinite;
}
@keyframes rim-pulse {
  0%,
  100% {
    opacity: 0.55;
  }
  50% {
    opacity: 1;
  }
}
.spill-drop {
  animation: drop-fall 1.15s linear infinite;
  opacity: 0;
}
@keyframes drop-fall {
  0% {
    transform: translateY(0);
    opacity: 0;
  }
  15% {
    opacity: 1;
  }
  100% {
    transform: translateY(52px);
    opacity: 0;
  }
}
.hit-marker.clickable {
  cursor: pointer;
}
.hit-leader {
  stroke: #0284c7;
  stroke-width: 1.3;
  stroke-dasharray: 3 3;
  opacity: 0.55;
  pointer-events: none;
}
.hit-leader.leader-selected {
  stroke: #d97706;
  opacity: 0.9;
}
.hit-halo {
  fill: rgba(14, 165, 233, 0.18);
  animation: halo-pulse 2s ease-in-out infinite;
  pointer-events: none;
}
.hit-marker.selected .hit-halo {
  fill: rgba(245, 158, 11, 0.28);
  animation-duration: 1s;
}
@keyframes halo-pulse {
  0%,
  100% {
    r: 9;
    opacity: 0.7;
  }
  50% {
    r: 14;
    opacity: 0.25;
  }
}
.hit-dot {
  fill: #0284c7;
  stroke: #ffffff;
  stroke-width: 2.2;
  pointer-events: none;
  transition: r 0.12s ease;
}
.hit-marker.selected .hit-dot {
  fill: #d97706;
}
.hit-chip-rect {
  fill: rgba(255, 255, 255, 0.94);
  stroke: #0284c7;
  stroke-width: 1.4;
  filter: drop-shadow(0 1px 2px rgba(15, 23, 42, 0.18));
}
.hit-chip-rect.chip-selected {
  stroke: #d97706;
  stroke-width: 2;
  fill: #fffbeb;
}
.hit-chip-text {
  font-size: 12px;
  font-weight: 700;
  fill: #0c4a6e;
  pointer-events: none;
}
.hit-marker.selected .hit-chip-text {
  fill: #92400e;
}
.gravity-text {
  font-size: 13px;
  font-weight: 800;
  fill: #334155;
}
.legend-text {
  font-size: 12px;
  fill: #64748b;
}
</style>
