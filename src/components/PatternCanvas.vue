<script setup lang="ts">
import { computed, ref } from 'vue'
import type { Frame, PatternDef } from '../types'
import PatternSvg from './PatternSvg.vue'
import { selectRegions } from '../store'

const props = defineProps<{
  pattern: PatternDef
  frame: Frame
  selectedIds: string[]
  highlightIds?: string[]
  highlightClass?: string
}>()

const wrapEl = ref<HTMLDivElement | null>(null)
const svgEl = ref<InstanceType<typeof PatternSvg> | null>(null)
const zoom = ref(1)
const hoverId = ref<string | null>(null)

const dragging = ref(false)
const moved = ref(false)
const lassoPts = ref<Array<{ x: number; y: number }>>([])
const startPt = ref<{ x: number; y: number } | null>(null)

const DRAG_THRESHOLD = 5

const lassoPath = computed(() => {
  if (lassoPts.value.length < 2) return ''
  return lassoPts.value.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x} ${p.y}`).join(' ') + ' Z'
})

function toViewBox(event: PointerEvent): { x: number; y: number } {
  const svg = (svgEl.value?.$el as SVGSVGElement | undefined) ?? null
  const rect = svg?.getBoundingClientRect()
  if (!svg || !rect) return { x: 0, y: 0 }
  // viewBox 固定 400×400，等比映射即可
  return {
    x: ((event.clientX - rect.left) / rect.width) * 400,
    y: ((event.clientY - rect.top) / rect.height) * 400,
  }
}

function onPointerDown(event: PointerEvent) {
  if (event.button !== 0) return
  event.preventDefault()
  const pt = toViewBox(event)
  startPt.value = pt
  dragging.value = true
  moved.value = false
  lassoPts.value = [pt]
  const target = event.currentTarget as HTMLElement | null
  target?.setPointerCapture?.(event.pointerId)
}

function onPointerMove(event: PointerEvent) {
  if (!dragging.value || !startPt.value) {
    updateHover(event)
    return
  }
  const pt = toViewBox(event)
  const dist = Math.hypot(pt.x - startPt.value.x, pt.y - startPt.value.y)
  if (!moved.value && dist > DRAG_THRESHOLD) moved.value = true
  if (moved.value) {
    const last = lassoPts.value[lassoPts.value.length - 1]
    if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) > 2) {
      lassoPts.value.push(pt)
    }
  }
}

function onPointerUp(event: PointerEvent) {
  if (!dragging.value) return
  const additive = event.shiftKey
  if (moved.value && lassoPts.value.length >= 3) {
    const hit = lassoHitTest()
    if (hit.length) selectRegions(hit, additive)
  } else {
    const id = (event.target as SVGPathElement).dataset?.region
    if (id) selectRegions([id], additive)
  }
  dragging.value = false
  moved.value = false
  lassoPts.value = []
  startPt.value = null
}

function lassoHitTest(): string[] {
  const root = svgEl.value?.$el as SVGSVGElement | undefined
  if (!root) return []
  const paths = Array.from(root.querySelectorAll<SVGPathElement>('path[data-region]'))
  // 用圈选轨迹上的密集采样点做命中测试，保证很细的区域也能被圈到
  const samples = densify(lassoPts.value, 2)
  const hits = new Set<string>()
  for (const path of paths) {
    const id = path.dataset.region!
    for (const pt of samples) {
      try {
        if (path.isPointInFill(new DOMPoint(pt.x, pt.y))) {
          hits.add(id)
          break
        }
      } catch {
        /* 某些浏览器对 DOMPoint 支持差异，忽略该采样点 */
      }
    }
  }
  return props.pattern.regions.map((r) => r.id).filter((id) => hits.has(id))
}

function densify(pts: Array<{ x: number; y: number }>, step: number) {
  const out: Array<{ x: number; y: number }> = []
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]
    const b = pts[i + 1]
    const len = Math.hypot(b.x - a.x, b.y - a.y)
    const n = Math.max(1, Math.ceil(len / step))
    for (let k = 0; k < n; k++) {
      out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n })
    }
  }
  out.push(pts[pts.length - 1])
  return out
}

function updateHover(event: PointerEvent) {
  const id = (event.target as SVGPathElement).dataset?.region
  hoverId.value = id ?? null
}

function zoomIn() {
  zoom.value = Math.min(2.5, +(zoom.value + 0.25).toFixed(2))
}
function zoomOut() {
  zoom.value = Math.max(1, +(zoom.value - 0.25).toFixed(2))
}
function zoomReset() {
  zoom.value = 1
}

function onCanvasLeave() {
  hoverId.value = null
}
</script>

<template>
  <div class="canvas-wrap" ref="wrapEl">
    <div class="zoom-bar">
      <button type="button" class="mini" @click="zoomOut" title="缩小">−</button>
      <span class="zoom-val">{{ Math.round(zoom * 100) }}%</span>
      <button type="button" class="mini" @click="zoomIn" title="放大">＋</button>
      <button type="button" class="mini" @click="zoomReset" title="恢复 100%">1:1</button>
      <span class="hint">单击选区 · 按住画圈可圈选 · Shift 增减</span>
    </div>
    <div
      class="canvas-scroll"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointerleave="onCanvasLeave"
    >
      <div class="canvas-inner" :style="{ width: zoom * 100 + '%' }">
        <PatternSvg
          ref="svgEl"
          :pattern="pattern"
          :frame="frame"
          :selected-ids="selectedIds"
          :hover-id="hoverId"
          :highlight-ids="highlightIds ?? []"
          :highlight-class="highlightClass ?? 'hl-trace'"
          emphasize-thin
        />
        <svg v-if="lassoPath" viewBox="0 0 400 400" class="lasso-layer">
          <path :d="lassoPath" class="lasso-path" />
        </svg>
      </div>
    </div>
  </div>
</template>

<style scoped>
.canvas-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.zoom-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: #5c554b;
}
.zoom-bar .mini {
  min-width: 30px;
  padding: 2px 8px;
}
.zoom-val {
  min-width: 42px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}
.hint {
  margin-left: 8px;
  color: #8a8175;
}
.canvas-scroll {
  position: relative;
  overflow: auto;
  border: 1px solid #d8d2c6;
  border-radius: 8px;
  background: #fffdf7;
  touch-action: none;
  user-select: none;
  max-height: 62vh;
}
.canvas-inner {
  position: relative;
  margin: 0 auto;
  min-width: 100%;
}
.lasso-layer {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.lasso-path {
  fill: rgba(11, 107, 203, 0.14);
  stroke: #0b6bcb;
  stroke-width: 1.5;
  stroke-dasharray: 5 4;
}
</style>
