<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import type { Orientation, RulerConfig, RulerState, Tick, Unit } from '../lib/types'
import { findUnit, toBase, toDisplay } from '../lib/units'
import { clamp, logGridCeil, logGridFloor, roundToPrecision, stepForPrecision } from '../lib/math'
import { createProjection, generateTicks, type ScaleProjection } from '../lib/scale'
import { estimateTextWidth, selectNonOverlapping } from '../lib/collision'
import { formatValue, formatWithUnit } from '../lib/format'

const props = withDefaults(
  defineProps<{
    config: RulerConfig
    units: Unit[]
    modelValue: RulerState
    /** 尺面粗细（横向时为高度，纵向时为宽度），px */
    thickness?: number
  }>(),
  { thickness: 64 },
)

const emit = defineEmits<{
  'update:modelValue': [value: RulerState]
  /** 拖动过程中持续抛出基准单位读数，便于外部做联动读数 */
  drag: [baseValue: number]
}>()

const rootRef = ref<HTMLElement | null>(null)
const trackRef = ref<HTMLElement | null>(null)
const trackSize = ref(0)

let resizeObserver: ResizeObserver | null = null
onMounted(() => {
  resizeObserver = new ResizeObserver((entries) => {
    const rect = entries[0].contentRect
    trackSize.value = orientation.value === 'horizontal' ? rect.width : rect.height
  })
  if (trackRef.value) resizeObserver.observe(trackRef.value)
})
onBeforeUnmount(() => resizeObserver?.disconnect())

const unit = computed<Unit>(() => findUnit(props.units, props.config.unitId))
const projection = computed<ScaleProjection>(() => createProjection(props.config))
const ticks = computed<Tick[]>(() => generateTicks(props.config))
const orientation = computed<Orientation>(() => props.config.orientation)
const isHorizontal = computed(() => orientation.value === 'horizontal')
const reversed = computed(() => props.config.reversed)

/* ---------------- 坐标映射：比例 <-> 像素 <-> 基准值 ---------------- */

function fracToPx(fraction: number): number {
  return reversed.value ? (1 - fraction) * trackSize.value : fraction * trackSize.value
}

function eventToFraction(event: PointerEvent): number {
  const rect = trackRef.value!.getBoundingClientRect()
  const local = isHorizontal.value
    ? (event.clientX - rect.left) / rect.width
    : (event.clientY - rect.top) / rect.height
  const fraction = reversed.value ? 1 - local : local
  return clamp(fraction, 0, 1)
}

/** 指针位置 -> 吸附后的显示单位值 */
function pointerToDisplay(event: PointerEvent): number {
  const raw = projection.value.valueAt(eventToFraction(event))
  return clamp(projection.value.snap(raw), props.config.min, props.config.max)
}

function displayToBase(displayValue: number): number {
  return toBase(displayValue, unit.value)
}

/* ---------------- 标签防重叠 ---------------- */

const visibleLabelIndexes = computed<Set<number>>(() => {
  const vertical = !isHorizontal.value
  const candidates = ticks.value
    .map((tick, index) => ({ tick, index }))
    .filter(({ tick }) => tick.major)
    .map(({ tick, index }) => {
      const px = fracToPx(projection.value.fraction(tick.value))
      return {
        index,
        // 横向标签按 x 排、纵向标签按 y 排
        position: px,
        // 纵向标签水平排版，高度约 14px；横向按文本宽度
        size: vertical ? 16 : estimateTextWidth(tick.label) + 10,
      }
    })
  // 纵向沿尺面高度排（间距取小，纵向空间紧凑），横向沿宽度排
  return selectNonOverlapping(candidates, trackSize.value, vertical ? 4 : 8)
})

/* ---------------- 选中状态派生 ---------------- */

const markerDisplay = computed<number | null>(() =>
  props.modelValue.marker === null ? null : toDisplay(props.modelValue.marker, unit.value),
)

/** 标记比例；非正数在对数尺上得到 NaN，表示无法投影 */
const markerFraction = computed<number | null>(() => {
  const d = markerDisplay.value
  if (d === null) return null
  return projection.value.fraction(d)
})

const markerInside = computed(() => {
  const f = markerFraction.value
  return f !== null && Number.isFinite(f) && f >= 0 && f <= 1
})

interface EndpointView {
  base: number
  display: number
  fraction: number
  inside: boolean
  edge: 'below' | 'above' | null
  px: number
}

function endpointView(baseValue: number): EndpointView {
  const display = toDisplay(baseValue, unit.value)
  const fraction = projection.value.fraction(display)
  const valid = Number.isFinite(fraction)
  const inside = valid && fraction >= 0 && fraction <= 1
  const edge: EndpointView['edge'] = !inside
    ? !valid || fraction < 0
      ? 'below'
      : 'above'
    : null
  const clampedFraction = valid ? clamp(fraction, 0, 1) : 0
  return { base: baseValue, display, fraction, inside, edge, px: fracToPx(clampedFraction) }
}

const rangeViews = computed<{ from: EndpointView; to: EndpointView } | null>(() => {
  const range = props.modelValue.range
  if (!range) return null
  return { from: endpointView(range.from), to: endpointView(range.to) }
})

/* ---------------- 状态提交 ---------------- */

function emitMarker(baseValue: number) {
  emit('update:modelValue', { ...props.modelValue, marker: baseValue })
  emit('drag', baseValue)
}

function emitRange(fromBase: number, toBase: number) {
  emit('update:modelValue', {
    ...props.modelValue,
    range: { from: Math.min(fromBase, toBase), to: Math.max(fromBase, toBase) },
  })
}

/* ---------------- 指针交互 ---------------- */

type DragKind = 'marker' | 'range-from' | 'range-to' | 'range-create'
const dragging = shallowRef<DragKind | null>(null)

/** jsdom 等环境可能没有 PointerCapture，统一做安全调用 */
function capture(el: HTMLElement | undefined | null, pointerId: number) {
  el?.setPointerCapture?.(pointerId)
}
function release(el: HTMLElement | undefined | null, pointerId: number) {
  el?.releasePointerCapture?.(pointerId)
}

function onMarkerPointerDown(event: PointerEvent) {
  event.preventDefault()
  event.stopPropagation()
  capture(event.target as HTMLElement, event.pointerId)
  dragging.value = 'marker'
}

function onMarkerPointerMove(event: PointerEvent) {
  if (dragging.value !== 'marker') return
  emitMarker(displayToBase(pointerToDisplay(event)))
}

function onMarkerPointerUp(event: PointerEvent) {
  if (dragging.value !== 'marker') return
  release(event.target as HTMLElement, event.pointerId)
  dragging.value = null
}

function onTrackPointerDown(event: PointerEvent) {
  if ((event.target as HTMLElement).closest('[data-handle]')) return
  event.preventDefault()
  capture(trackRef.value, event.pointerId)
  const startBase = displayToBase(pointerToDisplay(event))
  emitRange(startBase, startBase)
  dragging.value = 'range-create'
}

function onTrackPointerMove(event: PointerEvent) {
  if (dragging.value !== 'range-create') return
  const range = props.modelValue.range
  if (!range) return
  emitRange(range.from, displayToBase(pointerToDisplay(event)))
}

function onTrackPointerUp(event: PointerEvent) {
  if (dragging.value !== 'range-create') return
  release(trackRef.value, event.pointerId)
  dragging.value = null
}

function onRangeHandlePointerDown(which: 'from' | 'to') {
  return (event: PointerEvent) => {
    event.preventDefault()
    event.stopPropagation()
    capture(event.target as HTMLElement, event.pointerId)
    dragging.value = which === 'from' ? 'range-from' : 'range-to'
  }
}

function onRangeHandlePointerMove(which: 'from' | 'to') {
  return (event: PointerEvent) => {
    if (dragging.value !== (which === 'from' ? 'range-from' : 'range-to')) return
    const range = props.modelValue.range
    if (!range) return
    const moved = displayToBase(pointerToDisplay(event))
    if (which === 'from') emitRange(moved, range.to)
    else emitRange(range.from, moved)
  }
}

function onRangeHandlePointerUp(which: 'from' | 'to') {
  return (event: PointerEvent) => {
    const kind = which === 'from' ? 'range-from' : 'range-to'
    if (dragging.value !== kind) return
    release(event.target as HTMLElement, event.pointerId)
    dragging.value = null
  }
}

/* ---------------- 键盘微调 ---------------- */

const POSITIVE_KEYS = new Set(['ArrowRight', 'ArrowUp', 'PageUp', 'End'])
const NEGATIVE_KEYS = new Set(['ArrowLeft', 'ArrowDown', 'PageDown', 'Home'])

/**
 * 键盘微调。方向键按观察精度移动（线性 10^-precision，对数走 1..9 网格），
 * PageUp/PageDown 走 10 倍步长或一个十进制位，Home/End 到尺端。
 * 反向显示只改变视觉方向，不改变方向键的数值语义。
 */
function nudgeDisplay(current: number, key: string): number {
  const { kind, min, max, precision } = props.config
  if (key === 'Home') return min
  if (key === 'End') return max
  const direction = POSITIVE_KEYS.has(key) ? 1 : NEGATIVE_KEYS.has(key) ? -1 : 0
  if (direction === 0) return current
  const bigStep = key.startsWith('Page')

  if (kind === 'linear') {
    const step = stepForPrecision(precision) * (bigStep ? 10 : 1)
    return clamp(roundToPrecision(current + direction * step, precision), min, max)
  }

  if (bigStep) return clamp(current * Math.pow(10, direction), min, max)
  // 对数尺：吸附到相邻的 1..9 × 10^n 网格点
  const epsilon = current * 1e-12
  const next = direction > 0 ? logGridCeil(current + epsilon) : logGridFloor(current - epsilon)
  return clamp(next, min, max)
}

function onMarkerKeydown(event: KeyboardEvent) {
  if (![...POSITIVE_KEYS, ...NEGATIVE_KEYS].includes(event.key)) return
  event.preventDefault()
  const current = markerDisplay.value ?? props.config.min
  emitMarker(displayToBase(nudgeDisplay(current, event.key)))
}

function onRangeHandleKeydown(which: 'from' | 'to') {
  return (event: KeyboardEvent) => {
    const range = props.modelValue.range
    if (!range || ![...POSITIVE_KEYS, ...NEGATIVE_KEYS].includes(event.key)) return
    event.preventDefault()
    const current = toDisplay(which === 'from' ? range.from : range.to, unit.value)
    const moved = displayToBase(nudgeDisplay(current, event.key))
    if (which === 'from') emitRange(moved, range.to)
    else emitRange(range.from, moved)
  }
}

/* ---------------- 渲染辅助 ---------------- */

const svgWidth = computed(() => {
  if (isHorizontal.value) return trackSize.value
  // 纵向尺：基线 + 刻度 + 标签区，保证水平标签有足够宽度
  return Math.max(props.thickness, baseline + 18 + 48)
})
const svgHeight = computed(() => (isHorizontal.value ? props.thickness : trackSize.value))
const baseline = 16
const labelOffset = 36

function tickLine(tick: Tick) {
  const px = fracToPx(projection.value.fraction(tick.value))
  const len = tick.major ? 12 : 7
  if (isHorizontal.value) {
    return { x1: px, y1: baseline, x2: px, y2: baseline + len }
  }
  return { x1: baseline, y1: px, x2: baseline + len, y2: px }
}

/** 纵向尺标签：水平排版放在刻度右侧，不旋转，保证可读 */
function verticalLabelX(): number {
  return baseline + 18
}

function handleStyle(px: number) {
  return isHorizontal.value ? { left: `${px}px` } : { top: `${px}px` }
}

function formatMarker(): string {
  if (markerDisplay.value === null) return ''
  return formatWithUnit(props.modelValue.marker ?? 0, unit.value, props.config.precision)
}

function formatEndpoint(baseValue: number): string {
  return formatWithUnit(baseValue, unit.value, props.config.precision)
}

const markerAriaValue = computed(() => {
  const d = markerDisplay.value
  if (d === null) return null
  return {
    min: props.config.min,
    max: props.config.max,
    now: roundToPrecision(d, props.config.precision),
    text: formatValue(d, unit.value, props.config.precision),
  }
})

const rangeBand = computed(() => {
  const rv = rangeViews.value
  if (!rv) return null
  const fromPx = fracToPx(clamp(rv.from.fraction, 0, 1))
  const toPx = fracToPx(clamp(rv.to.fraction, 0, 1))
  return isHorizontal.value
    ? { x: Math.min(fromPx, toPx), y: 4, width: Math.abs(toPx - fromPx), height: 8 }
    : { x: 4, y: Math.min(fromPx, toPx), width: svgWidth.value - 8, height: Math.abs(toPx - fromPx) }
})

/* ---------------- 越界提示（尺面下方静态行，避免与标题/气泡重叠） ---------------- */

interface OverflowNotice {
  key: string
  icon: string
  text: string
}

const overflowNotices = computed<OverflowNotice[]>(() => {
  const notices: OverflowNotice[] = []
  const rv = rangeViews.value
  if (rv) {
    for (const [name, ep] of [
      ['区间起点', rv.from],
      ['区间终点', rv.to],
    ] as const) {
      if (!ep.inside) {
        notices.push({
          key: name,
          icon: '↤',
          text: `${name} ${formatEndpoint(ep.base)} 超出本尺范围，已在最近尺端标注`,
        })
      }
    }
  }
  if (markerDisplay.value !== null && !markerInside.value) {
    notices.push({
      key: 'marker',
      icon: '!',
      text: `读数 ${formatMarker()} ${
        Number.isNaN(markerFraction.value) ? '在对数尺上无定义（零或负数）' : '超出本尺范围'
      }`,
    })
  }
  return notices
})

/* ---------------- 气泡边缘钳制，保证不被尺面两端裁切 ---------------- */

const bubbleStyle = computed(() => {
  const f = markerFraction.value
  if (f === null || !Number.isFinite(f)) return {}
  const px = fracToPx(clamp(f, 0, 1))
  // 气泡宽度约 84px，半宽 42，再留 4px 安全边距
  const half = 46
  const clamped = clamp(px, half, Math.max(half, trackSize.value - half))
  return isHorizontal.value ? { left: `${clamped}px` } : { top: `${clamped}px` }
})
</script>

<template>
  <div
    ref="rootRef"
    class="ruler"
    :class="[`ruler--${config.orientation}`, { 'ruler--reversed': config.reversed }]"
    :style="{ '--ruler-accent': config.accent }"
  >
    <div
      ref="trackRef"
      class="ruler__track"
      role="group"
      :aria-label="`${config.label ?? config.kind}尺，单位 ${unit.symbol}`"
      @pointerdown="onTrackPointerDown"
      @pointermove="onTrackPointerMove"
      @pointerup="onTrackPointerUp"
    >
      <svg class="ruler__svg" :width="svgWidth" :height="svgHeight" aria-hidden="true">
        <!-- 基线 -->
        <line
          v-if="isHorizontal"
          :x1="0" :y1="baseline" :x2="trackSize" :y2="baseline"
          class="ruler__baseline"
        />
        <line
          v-else
          :x1="baseline" :y1="0" :x2="baseline" :y2="trackSize"
          class="ruler__baseline"
        />

        <!-- 区间高亮带 -->
        <rect v-if="rangeBand" v-bind="rangeBand" class="ruler__range-band" rx="2" />

        <!-- 刻度 -->
        <g v-for="(tick, index) in ticks" :key="index">
          <line v-bind="tickLine(tick)" :class="['ruler__tick', { 'ruler__tick--major': tick.major }]" />
          <text
            v-if="tick.major && visibleLabelIndexes.has(index)"
            :x="isHorizontal ? fracToPx(projection.fraction(tick.value)) : verticalLabelX()"
            :y="isHorizontal ? labelOffset : fracToPx(projection.fraction(tick.value))"
            :class="{ 'ruler__tick-label--v': !isHorizontal }"
            :text-anchor="isHorizontal ? 'middle' : 'start'"
            :dominant-baseline="isHorizontal ? 'auto' : 'central'"
            class="ruler__tick-label"
          >{{ tick.label }}</text>
        </g>

        <!-- 区间端点（尺内） -->
        <g v-if="rangeViews">
          <line
            v-if="rangeViews.from.inside"
            :x1="isHorizontal ? rangeViews.from.px : 2"
            :y1="isHorizontal ? 2 : rangeViews.from.px"
            :x2="isHorizontal ? rangeViews.from.px : svgWidth - 2"
            :y2="isHorizontal ? thickness - 18 : rangeViews.from.px"
            class="ruler__range-edge"
          />
          <line
            v-if="rangeViews.to.inside"
            :x1="isHorizontal ? rangeViews.to.px : 2"
            :y1="isHorizontal ? 2 : rangeViews.to.px"
            :x2="isHorizontal ? rangeViews.to.px : svgWidth - 2"
            :y2="isHorizontal ? thickness - 18 : rangeViews.to.px"
            class="ruler__range-edge"
          />
        </g>
      </svg>

      <!-- 区间端点拖动手柄（仅尺内可拖） -->
      <template v-if="rangeViews">
        <button
          v-if="rangeViews.from.inside"
          type="button"
          data-handle
          class="ruler__handle ruler__handle--range"
          :class="isHorizontal ? 'ruler__handle--h' : 'ruler__handle--v'"
          :style="handleStyle(rangeViews.from.px)"
          aria-label="区间起点，方向键微调"
          @pointerdown="onRangeHandlePointerDown('from')"
          @pointermove="onRangeHandlePointerMove('from')"
          @pointerup="onRangeHandlePointerUp('from')"
          @keydown="onRangeHandleKeydown('from')"
        />
        <button
          v-if="rangeViews.to.inside"
          type="button"
          data-handle
          class="ruler__handle ruler__handle--range"
          :class="isHorizontal ? 'ruler__handle--h' : 'ruler__handle--v'"
          :style="handleStyle(rangeViews.to.px)"
          aria-label="区间终点，方向键微调"
          @pointerdown="onRangeHandlePointerDown('to')"
          @pointermove="onRangeHandlePointerMove('to')"
          @pointerup="onRangeHandlePointerUp('to')"
          @keydown="onRangeHandleKeydown('to')"
        />
      </template>

      <!-- 读数标记：尺内手柄 + 气泡 -->
      <template v-if="markerDisplay !== null">
        <button
          v-if="markerInside"
          type="button"
          data-handle
          class="ruler__handle ruler__handle--marker"
          :class="[
            isHorizontal ? 'ruler__handle--h' : 'ruler__handle--v',
            { 'ruler__handle--active': dragging === 'marker' },
          ]"
          :style="handleStyle(fracToPx(markerFraction!))"
          role="slider"
          :aria-label="`${config.label ?? '读数'}标记`"
          :aria-valuemin="markerAriaValue?.min"
          :aria-valuemax="markerAriaValue?.max"
          :aria-valuenow="markerAriaValue?.now"
          :aria-valuetext="`${markerAriaValue?.text} ${unit.symbol}`"
          @pointerdown="onMarkerPointerDown"
          @pointermove="onMarkerPointerMove"
          @pointerup="onMarkerPointerUp"
          @keydown="onMarkerKeydown"
        >
          <span class="ruler__marker-glyph" aria-hidden="true" />
        </button>

        <div
          v-if="markerInside"
          class="ruler__bubble"
          :class="isHorizontal ? 'ruler__bubble--h' : 'ruler__bubble--v'"
          :style="bubbleStyle"
        >{{ formatMarker() }}</div>
      </template>
    </div>

    <!-- 越界/无定义提示：尺面下方静态行，真实读数始终可读 -->
    <ul v-if="overflowNotices.length" class="ruler__notices">
      <li v-for="notice in overflowNotices" :key="notice.key" class="ruler__notice">
        <span class="ruler__overflow-icon" aria-hidden="true">{{ notice.icon }}</span>
        <span>{{ notice.text }}</span>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.ruler {
  --ruler-accent: var(--series-1);
  position: relative;
  width: 100%;
}

/* 横向：顶部为标记气泡预留空间，两端为边缘刻度文字与手柄留余量 */
.ruler--horizontal {
  padding: 26px 26px 4px;
}

/* 纵向：气泡在右侧，只需上下留余量 */
.ruler--vertical {
  padding: 8px 4px;
}

.ruler__track {
  position: relative;
  width: 100%;
  touch-action: none;
  user-select: none;
}

.ruler--horizontal .ruler__track {
  height: v-bind('thickness + "px"');
}
.ruler--vertical .ruler__track {
  width: v-bind('Math.max(thickness, 82) + "px"');
  height: 100%;
  min-height: 240px;
  margin-inline: auto;
}

.ruler__svg {
  display: block;
  overflow: visible;
}

.ruler__baseline {
  stroke: var(--axis-color);
  stroke-width: 1.5;
}

.ruler__tick {
  stroke: var(--gridline-color);
  stroke-width: 1;
}
.ruler__tick--major {
  stroke: var(--axis-color);
  stroke-width: 1.5;
}

.ruler__tick-label {
  fill: var(--text-muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.ruler__tick-label--v {
  font-size: 10.5px;
}

.ruler__range-band {
  fill: var(--ruler-accent);
  opacity: 0.18;
}

.ruler__range-edge {
  stroke: var(--ruler-accent);
  stroke-width: 2;
}

/* 手柄：24px 命中区，比可见标记大 */
.ruler__handle {
  position: absolute;
  padding: 0;
  border: none;
  background: transparent;
  cursor: grab;
  display: grid;
  place-items: center;
  z-index: 2;
}
.ruler__handle:active {
  cursor: grabbing;
}
.ruler__handle--h {
  width: 24px;
  height: 100%;
  transform: translateX(-50%);
}
.ruler__handle--v {
  width: 100%;
  height: 24px;
  transform: translateY(-50%);
}
.ruler__handle:focus-visible {
  outline: 2px solid var(--focus-color);
  outline-offset: 2px;
  border-radius: 4px;
}

.ruler__handle--marker .ruler__marker-glyph {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--ruler-accent);
  border: 2px solid var(--surface-1);
  box-shadow: 0 0 0 1.5px var(--ruler-accent);
}
.ruler__handle--marker.ruler__handle--active .ruler__marker-glyph {
  transform: scale(1.25);
}

.ruler__handle--range::before {
  content: '';
  width: 10px;
  height: 10px;
  border-radius: 2px;
  background: var(--surface-1);
  border: 2px solid var(--ruler-accent);
}

.ruler__bubble {
  position: absolute;
  z-index: 3;
  pointer-events: none;
  white-space: nowrap;
  padding: 3px 8px;
  border-radius: 6px;
  background: var(--ruler-accent);
  color: #fff;
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.ruler__bubble--h {
  bottom: 100%;
  transform: translateX(-50%);
  margin-bottom: 6px;
}
.ruler__bubble--v {
  left: 100%;
  transform: translateY(-50%);
  margin-left: 8px;
}

/* 越界/无定义提示：静态行，放在尺面下方，不与标题、气泡争抢定位 */
.ruler__notices {
  list-style: none;
  margin: 8px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.ruler__notice {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  width: fit-content;
  max-width: 100%;
  padding: 3px 8px;
  border-radius: 6px;
  font-size: 11.5px;
  line-height: 1.35;
  background: var(--warning-soft);
  color: var(--text-secondary);
  border: 1px solid var(--warning-border);
}
.ruler__overflow-icon {
  font-weight: 700;
  color: var(--status-critical);
}

/* 纵向模式：提示行放到尺列下方 */
.ruler--vertical .ruler__notices {
  margin-top: 10px;
}
</style>
