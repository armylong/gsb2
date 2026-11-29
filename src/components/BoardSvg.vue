<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  BoardState, Tile, Band,
  clipBandToFrame, bandWidth, computeMetrics, moveTile,
} from '../lib/board'
import {
  Frac, ZERO, add, sub, mul, div, eq, cmp, frac, snap,
  min as fmin, max as fmax, fmt,
} from '../lib/frac'
import { currentBoard, currentSlot, apply } from '../lib/store'
import FracText from './FracText.vue'

const PX = 380 // 物理单位 1 对应的像素：固定比例尺，框变窄时染色片视觉大小不变
const HEADER = 0.16
const SNAP_Q = 60

const board = currentBoard
const slot = currentSlot

// ---------- 坐标换算 ----------
function p(f: Frac): number {
  return (f.n / f.d) * PX
}
function ps(f: Frac): string {
  return p(f).toFixed(2)
}

const bbox = computed(() => {
  const b = board.value
  let minX = ZERO, maxX = b.W, minY = frac(-HEADER), maxY = b.H
  const consider = (x0: Frac, y0: Frac, x1: Frac, y1: Frac) => {
    if (cmp(x0, minX) < 0) minX = x0
    if (cmp(x1, maxX) > 0) maxX = x1
    if (cmp(y0, minY) < 0) minY = y0
    if (cmp(y1, maxY) > 0) maxY = y1
  }
  for (const t of b.tiles) consider(t.x0, t.y0, t.x1, t.y1)
  if (b.vBand) consider(b.vBand.lo, ZERO, b.vBand.hi, b.H)
  if (b.hBand) consider(ZERO, b.hBand.lo, b.W, b.hBand.hi)
  // 左侧/上侧要容纳表头与边界分数标签，留白更大
  const padX = frac(28, 100)
  const padY = frac(24, 100)
  return {
    x: sub(minX, padX), y: sub(minY, padY),
    w: add(sub(maxX, minX), mul(padX, frac(2))),
    h: add(sub(maxY, minY), mul(padY, frac(2))),
  }
})

const viewBox = computed(() =>
  `${ps(bbox.value.x)} ${ps(bbox.value.y)} ${ps(bbox.value.w)} ${ps(bbox.value.h)}`)

// ---------- 网格（相对当前单位框等分） ----------
const vLines = computed<Frac[]>(() => {
  const b = board.value
  return Array.from({ length: b.cols + 1 }, (_, k) => mul(frac(k, b.cols), b.W))
})
const hLines = computed<Frac[]>(() => {
  const b = board.value
  return Array.from({ length: b.rows + 1 }, (_, k) => mul(frac(k, b.rows), b.H))
})

/** 边界是否贴当前框的格线（框宽不是 1 时按比例判断） */
function edgeOnGrid(edge: Frac, count: number, frameSize: Frac): boolean {
  const rel = div(edge, frameSize)
  return (rel.n * count) % rel.d === 0
}

function mismatchEdges(b: BoardState): { x: Frac[]; y: Frac[] } {
  return {
    x: b.vBand
      ? [b.vBand.lo, b.vBand.hi].filter(e => !edgeOnGrid(e, b.cols, b.W))
      : [],
    y: b.hBand
      ? [b.hBand.lo, b.hBand.hi].filter(e => !edgeOnGrid(e, b.rows, b.H))
      : [],
  }
}
const redEdges = computed(() => mismatchEdges(board.value))
const metrics = computed(() => computeMetrics(board.value))

// ---------- 条带裁切 ----------
interface BandPieces { inside: Band | null; before: Band | null; after: Band | null }
function splitBand(band: Band | null, frameSize: Frac): BandPieces {
  if (!band) return { inside: null, before: null, after: null }
  return {
    before: cmp(band.lo, ZERO) < 0 ? { lo: band.lo, hi: fmin(band.hi, ZERO) } : null,
    inside: clipBandToFrame(band, frameSize),
    after: cmp(band.hi, frameSize) > 0 ? { lo: fmax(band.lo, frameSize), hi: band.hi } : null,
  }
}
const vPieces = computed(() => splitBand(board.value.vBand, board.value.W))
const hPieces = computed(() => splitBand(board.value.hBand, board.value.H))

const overlapRect = computed(() => {
  const v = vPieces.value.inside, h = hPieces.value.inside
  if (!v || !h) return null
  return { x0: v.lo, x1: v.hi, y0: h.lo, y1: h.hi }
})

// ---------- 表头拖选 ----------
type DragKind =
  | { axis: 'x'; start: number; current: number }
  | { axis: 'y'; start: number; current: number }
  | { type: 'tile'; id: string; dx: Frac; dy: Frac }
const drag = ref<DragKind | null>(null)
const selectedTileId = ref<string | null>(null)

function eventPhysical(e: PointerEvent): { x: Frac; y: Frac } {
  const svg = e.currentTarget as SVGElement
  const rect = svg.getBoundingClientRect()
  const vb = bbox.value
  const fx = (e.clientX - rect.left) / rect.width * (vb.w.n / vb.w.d) + (vb.x.n / vb.x.d)
  const fy = (e.clientY - rect.top) / rect.height * (vb.h.n / vb.h.d) + (vb.y.n / vb.y.d)
  // 用足够大的分母存原始指针位置（吸附前）
  return { x: frac(Math.round(fx * 100000), 100000), y: frac(Math.round(fy * 100000), 100000) }
}

function cellAt(b: BoardState, axis: 'x' | 'y', pos: Frac): number {
  const size = axis === 'x' ? b.W : b.H
  const count = axis === 'x' ? b.cols : b.rows
  const rel = div(pos, size)
  return Math.max(0, Math.min(count - 1, Math.floor((rel.n / rel.d) * count)))
}

function headerDown(axis: 'x' | 'y', e: PointerEvent) {
  const pos = eventPhysical(e)
  const i = cellAt(board.value, axis, axis === 'x' ? pos.x : pos.y)
  drag.value = { axis, start: i, current: i }
  ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
}

function headerMove(e: PointerEvent) {
  const d = drag.value
  if (!d || 'type' in d) return
  const pos = eventPhysical(e)
  d.current = cellAt(board.value, d.axis, d.axis === 'x' ? pos.x : pos.y)
}

function headerUp() {
  const d = drag.value
  if (!d || 'type' in d) return
  const b = board.value
  const band = d.axis === 'x' ? b.vBand : b.hBand
  const count = d.axis === 'x' ? b.cols : b.rows
  const lo = frac(Math.min(d.start, d.current), count)
  const hi = frac(Math.max(d.start, d.current) + 1, count)
  // 再次点同一段：取消选择
  if (band && eq(band.lo, lo) && eq(band.hi, hi)) {
    apply(s => ({ ...s, [d.axis === 'x' ? 'vBand' : 'hBand']: null }),
      d.axis === 'x' ? '取消竖选' : '取消横选')
  } else {
    apply(s => selectGridRangeSafe(s, d.axis, d.start, d.current),
      d.axis === 'x' ? `竖选第 ${Math.min(d.start, d.current) + 1}~${Math.max(d.start, d.current) + 1} 格`
                      : `横选第 ${Math.min(d.start, d.current) + 1}~${Math.max(d.start, d.current) + 1} 格`)
  }
  drag.value = null
}

function selectGridRangeSafe(s: BoardState, axis: 'x' | 'y', i: number, j: number): BoardState {
  const count = axis === 'x' ? s.cols : s.rows
  const lo = Math.min(i, j), hi = Math.max(i, j)
  const band: Band = { lo: frac(lo, count), hi: frac(hi + 1, count) }
  return axis === 'x' ? { ...s, vBand: band } : { ...s, hBand: band }
}

const previewRange = computed<{ axis: 'x' | 'y'; lo: Frac; hi: Frac } | null>(() => {
  const d = drag.value
  if (!d || 'type' in d) return null
  const b = board.value
  const count = d.axis === 'x' ? b.cols : b.rows
  const size = d.axis === 'x' ? b.W : b.H
  const lo = mul(frac(Math.min(d.start, d.current), count), size)
  const hi = mul(frac(Math.max(d.start, d.current) + 1, count), size)
  return { axis: d.axis, lo, hi }
})

// ---------- 小片拖动 ----------
const tileDraft = ref<Record<string, { x0: Frac; y0: Frac }>>({})

function tileDown(t: Tile, e: PointerEvent) {
  e.stopPropagation()
  selectedTileId.value = t.id
  const pos = eventPhysical(e)
  drag.value = { type: 'tile', id: t.id, dx: sub(pos.x, t.x0), dy: sub(pos.y, t.y0) }
  ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
}

function boardPointerMove(e: PointerEvent) {
  headerMove(e)
  const d = drag.value
  if (!d || !('type' in d)) return
  const t = board.value.tiles.find(x => x.id === d.id)
  if (!t) return
  const pos = eventPhysical(e)
  let x0 = sub(pos.x, d.dx)
  let y0 = sub(pos.y, d.dy)
  if (!e.shiftKey) {
    x0 = snap(x0, SNAP_Q)
    y0 = snap(y0, SNAP_Q)
  }
  tileDraft.value[d.id] = { x0, y0 }
}

function boardPointerUp() {
  const d = drag.value
  if (d && 'type' in d) {
    const draft = tileDraft.value[d.id]
    if (draft) {
      apply(s => {
        const t = s.tiles.find(x => x.id === d.id)
        return t ? { ...s, tiles: s.tiles.map(x => x.id === d.id ? moveTile(x, draft.x0, draft.y0) : x) } : s
      }, '拖动透明小片')
    }
    delete tileDraft.value[d.id]
  } else {
    headerUp()
  }
  drag.value = null
}

function renderedTile(t: Tile): Tile {
  const draft = tileDraft.value[t.id]
  return draft ? moveTile(t, draft.x0, draft.y0) : t
}

const renderedTiles = computed(() => board.value.tiles.map(renderedTile))

function tileOutsidePieces(t: Tile, b: BoardState): Rect[] {
  const out: Rect[] = []
  const push = (r: Rect) => { if (cmp(r.x1, r.x0) > 0 && cmp(r.y1, r.y0) > 0) out.push(r) }
  // 左、右、下、上四个框外矩形（相交处在图案叠加下视觉可接受）
  if (cmp(t.x0, ZERO) < 0) push({ x0: t.x0, y0: t.y0, x1: fmin(t.x1, ZERO), y1: t.y1 })
  if (cmp(t.x1, b.W) > 0) push({ x0: fmax(t.x0, b.W), y0: t.y0, x1: t.x1, y1: t.y1 })
  if (cmp(t.y0, ZERO) < 0) push({ x0: fmax(t.x0, ZERO), y0: t.y0, x1: fmin(t.x1, b.W), y1: fmin(t.y1, ZERO) })
  if (cmp(t.y1, b.H) > 0) push({ x0: fmax(t.x0, ZERO), y0: fmax(t.y0, b.H), x1: fmin(t.x1, b.W), y1: t.y1 })
  return out
}

interface Rect { x0: Frac; y0: Frac; x1: Frac; y1: Frac }

function rectOf(r: Rect) {
  return { x: ps(r.x0), y: ps(r.y0), width: ps(sub(r.x1, r.x0)), height: ps(sub(r.y1, r.y0)) }
}
function bandRectX(band: Band) {
  return { x: ps(band.lo), y: ps(ZERO), width: ps(bandWidth(band)), height: ps(board.value.H) }
}
function bandRectY(band: Band) {
  return { x: ps(ZERO), y: ps(band.lo), width: ps(board.value.W), height: ps(bandWidth(band)) }
}

const hidden = computed(() => slot.value.answersHidden)
</script>

<template>
  <div class="board-wrap">
    <svg :viewBox="viewBox" class="board-svg"
         @pointermove="boardPointerMove" @pointerup="boardPointerUp"
         @pointerdown="() => (selectedTileId = null)">
      <defs>
        <pattern id="hatch-red" width="8" height="8" patternUnits="userSpaceOnUse"
                 patternTransform="rotate(45)">
          <rect width="8" height="8" fill="rgba(214,69,69,0.18)" />
          <line x1="0" y1="0" x2="0" y2="8" stroke="rgba(214,69,69,0.75)" stroke-width="2.5" />
        </pattern>
        <pattern id="hatch-purple" width="7" height="7" patternUnits="userSpaceOnUse"
                 patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="7" stroke="rgba(93,54,140,0.55)" stroke-width="2" />
        </pattern>
        <clipPath id="frame-clip">
          <rect :x="ps(ZERO)" :y="ps(ZERO)" :width="ps(board.W)" :height="ps(board.H)" />
        </clipPath>
      </defs>

      <!-- 框外底纹 -->
      <rect :x="ps(bbox.x)" :y="ps(bbox.y)" :width="ps(bbox.w)" :height="ps(bbox.h)"
            fill="#f1f3f5" />
      <rect :x="ps(ZERO)" :y="ps(ZERO)" :width="ps(board.W)" :height="ps(board.H)"
            fill="#ffffff" stroke="#343a40" stroke-width="2.5" />

      <!-- 网格线（相对单位框等分） -->
      <g class="grid">
        <line v-for="(x, k) in vLines" :key="'v'+k"
              :x1="ps(x)" :x2="ps(x)" :y1="ps(ZERO)" :y2="ps(board.H)"
              :stroke="k === 0 || k === board.cols ? '#343a40' : '#adb5bd'"
              :stroke-width="k === 0 || k === board.cols ? 2.5 : 1" />
        <line v-for="(y, k) in hLines" :key="'h'+k"
              :x1="ps(ZERO)" :x2="ps(board.W)" :y1="ps(y)" :y2="ps(y)"
              :stroke="k === 0 || k === board.rows ? '#343a40' : '#adb5bd'"
              :stroke-width="k === 0 || k === board.rows ? 2.5 : 1" />
      </g>

      <!-- 表头：竖向等分（列） -->
      <g class="headers">
        <rect v-for="k in board.cols" :key="'ch'+k"
              :x="ps(mul(frac(k - 1, board.cols), board.W))"
              :y="ps(frac(-HEADER))"
              :width="ps(div(board.W, frac(board.cols)))" :height="ps(frac(HEADER))"
              fill="rgba(56,118,217,0.10)" stroke="#86a7dd"
              @pointerdown="(e) => headerDown('x', e)" />
        <text v-for="k in board.cols" :key="'chl'+k"
              :x="ps(mul(frac(k, board.cols), board.W))"
              :y="ps(frac(-HEADER / 2))" class="grid-label" text-anchor="middle"
              dominant-baseline="middle">{{ fmt(frac(k, board.cols)) }}</text>
        <!-- 表头：横向等分（行） -->
        <rect v-for="k in board.rows" :key="'rh'+k"
              :x="ps(frac(-HEADER))" :y="ps(mul(frac(k - 1, board.rows), board.H))"
              :width="ps(frac(HEADER))" :height="ps(div(board.H, frac(board.rows)))"
              fill="rgba(232,140,52,0.12)" stroke="#e0a767"
              @pointerdown="(e) => headerDown('y', e)" />
        <text v-for="k in board.rows" :key="'rhl'+k"
              :x="ps(frac(-HEADER / 2))"
              :y="ps(mul(frac(k, board.rows), board.H))" class="grid-label" text-anchor="middle"
              dominant-baseline="middle">{{ fmt(frac(k, board.rows)) }}</text>
      </g>

      <!-- 拖选预览 -->
      <rect v-if="previewRange && previewRange.axis === 'x'"
            v-bind="bandRectX(previewRange)" fill="rgba(56,118,217,0.25)"
            stroke="#1f57b5" stroke-dasharray="5 4" />
      <rect v-if="previewRange && previewRange.axis === 'y'"
            v-bind="bandRectY(previewRange)" fill="rgba(232,140,52,0.25)"
            stroke="#c26a12" stroke-dasharray="5 4" />

      <!-- 竖选蓝带：框内 + 框外裁切线 -->
      <g v-if="board.vBand">
        <rect v-if="vPieces.before" v-bind="bandRectX(vPieces.before)"
              fill="url(#hatch-red)" stroke="#d64545" stroke-dasharray="4 3" />
        <rect v-if="vPieces.after" v-bind="bandRectX(vPieces.after)"
              fill="url(#hatch-red)" stroke="#d64545" stroke-dasharray="4 3" />
        <rect v-if="vPieces.inside" v-bind="bandRectX(vPieces.inside)"
              fill="rgba(56,118,217,0.32)" stroke="#1f57b5" stroke-width="1.5" />
      </g>
      <!-- 横选橙带 -->
      <g v-if="board.hBand">
        <rect v-if="hPieces.before" v-bind="bandRectY(hPieces.before)"
              fill="url(#hatch-red)" stroke="#d64545" stroke-dasharray="4 3" />
        <rect v-if="hPieces.after" v-bind="bandRectY(hPieces.after)"
              fill="url(#hatch-red)" stroke="#d64545" stroke-dasharray="4 3" />
        <rect v-if="hPieces.inside" v-bind="bandRectY(hPieces.inside)"
              fill="rgba(232,140,52,0.32)" stroke="#c26a12" stroke-width="1.5" />
      </g>
      <!-- 交叠 -->
      <g v-if="overlapRect">
        <rect v-bind="rectOf(overlapRect)" fill="rgba(124,77,170,0.45)"
              stroke="#5d368c" stroke-width="1.5" />
        <rect v-bind="rectOf(overlapRect)" fill="url(#hatch-purple)" />
      </g>

      <!-- 选区边界标签 + 对不齐红边 -->
      <g v-if="board.vBand">
        <template v-for="(e, i) in [board.vBand.lo, board.vBand.hi]" :key="'ve'+i">
          <line :x1="ps(e)" :x2="ps(e)" :y1="ps(ZERO)" :y2="ps(board.H)"
                :stroke="redEdges.x.some(r => eq(r, e)) ? '#e03131' : '#1f57b5'"
                :stroke-width="redEdges.x.some(r => eq(r, e)) ? 2.5 : 1.5"
                :stroke-dasharray="redEdges.x.some(r => eq(r, e)) ? '7 5' : 'none'" />
          <text :x="ps(e)" :y="ps(board.H)" class="edge-label"
                :class="{ 'edge-label--bad': redEdges.x.some(r => eq(r, e)) }"
                dy="16" text-anchor="middle">{{ fmt(e) }}</text>
        </template>
      </g>
      <g v-if="board.hBand">
        <template v-for="(e, i) in [board.hBand.lo, board.hBand.hi]" :key="'he'+i">
          <line :x1="ps(ZERO)" :x2="ps(board.W)" :y1="ps(e)" :y2="ps(e)"
                :stroke="redEdges.y.some(r => eq(r, e)) ? '#e03131' : '#c26a12'"
                :stroke-width="redEdges.y.some(r => eq(r, e)) ? 2.5 : 1.5"
                :stroke-dasharray="redEdges.y.some(r => eq(r, e)) ? '7 5' : 'none'" />
          <text :x="ps(frac(-HEADER))" :y="ps(e)" class="edge-label edge-label--y"
                :class="{ 'edge-label--bad': redEdges.y.some(r => eq(r, e)) }"
                dx="-6" dy="4" text-anchor="end">{{ fmt(e) }}</text>
        </template>
      </g>

      <!-- 透明小片 -->
      <g v-for="t in renderedTiles" :key="t.id">
        <rect :x="ps(t.x0)" :y="ps(t.y0)" :width="ps(sub(t.x1, t.x0))"
              :height="ps(sub(t.y1, t.y0))"
              :fill="selectedTileId === t.id ? 'rgba(46,160,98,0.42)' : 'rgba(46,160,98,0.26)'"
              stroke="#1d7a47" :stroke-width="selectedTileId === t.id ? 2.5 : 1.5"
              style="cursor: grab" @pointerdown="(e) => tileDown(t, e)" />
        <rect v-for="(r, i) in tileOutsidePieces(t, board)" :key="'out'+i"
              v-bind="rectOf(r)" fill="url(#hatch-red)" pointer-events="none" />
        <text :x="ps(div(add(t.x0, t.x1), frac(2)))"
              :y="ps(div(add(t.y0, t.y1), frac(2)))"
              class="tile-label" text-anchor="middle" dominant-baseline="middle"
              pointer-events="none">{{ fmt(mul(sub(t.x1, t.x0), sub(t.y1, t.y0))) }}</text>
      </g>

      <!-- 面积徽章（收起答案时隐藏） -->
      <g v-if="!hidden && metrics.vArea && vPieces.inside" class="badges">
        <g>
          <rect :x="ps(div(add(vPieces.inside.lo, vPieces.inside.hi), frac(2)))"
                :y="ps(mul(board.H, frac(1, 2)))" width="1" height="1" fill="none" />
          <text :x="ps(div(add(vPieces.inside.lo, vPieces.inside.hi), frac(2)))"
                :y="ps(mul(board.H, frac(1, 8)))" class="badge badge--blue"
                text-anchor="middle">蓝 {{ fmt(metrics.vArea) }}</text>
        </g>
      </g>
      <text v-if="!hidden && metrics.hArea && hPieces.inside"
            :x="ps(mul(board.W, frac(1, 8)))"
            :y="ps(div(add(hPieces.inside.lo, hPieces.inside.hi), frac(2)))"
            class="badge badge--orange" text-anchor="middle">橙 {{ fmt(metrics.hArea) }}</text>
      <text v-if="!hidden && overlapRect"
            :x="ps(div(add(overlapRect.x0, overlapRect.x1), frac(2)))"
            :y="ps(div(add(overlapRect.y0, overlapRect.y1), frac(2)))"
            class="badge badge--purple" text-anchor="middle"
            dominant-baseline="middle">交叠 {{ fmt(metrics.overlapArea!) }}</text>
    </svg>
  </div>
</template>

<style scoped>
.board-wrap {
  width: 100%;
  overflow: auto;
  padding: 8px 4px;
}
.board-svg {
  width: 100%;
  min-width: 480px;
  height: auto;
  display: block;
  user-select: none;
  touch-action: none;
}
.grid-label {
  font-size: 12px;
  fill: #495057;
  font-family: ui-serif, 'Songti SC', serif;
}
.edge-label {
  font-size: 13px;
  fill: #1f57b5;
  font-family: ui-serif, 'Songti SC', serif;
  font-weight: 600;
  paint-order: stroke;
  stroke: #ffffff;
  stroke-width: 4px;
  stroke-linejoin: round;
}
.edge-label--y {
  fill: #c26a12;
}
.edge-label--bad {
  fill: #e03131;
}
.tile-label {
  font-size: 12px;
  fill: #1d7a47;
  font-family: ui-serif, 'Songti SC', serif;
  font-weight: 600;
}
.badge {
  font-size: 14px;
  font-weight: 700;
  font-family: ui-serif, 'Songti SC', serif;
  paint-order: stroke;
  stroke: #fff;
  stroke-width: 4px;
}
.badge--blue { fill: #1f57b5; }
.badge--orange { fill: #c26a12; }
.badge--purple { fill: #5d368c; }
</style>
