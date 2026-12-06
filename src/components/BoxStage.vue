<script setup lang="ts">
import { computed, ref } from 'vue'
import { useLayout, bandPaths } from '../composables/useLayout'
import { useStudio } from '../store/studio'
import {
  angleOf,
  frontMarkAngle,
  frontMarkShiftMm,
  itemLabel,
  leadMarkAngle,
  offsetForShift,
  round1,
} from '../core/geometry'
import type { PaperLayer, RingBand, RingItem } from '../types'

const layout = useLayout()
const studio = useStudio()
const { state, frames, boxHeight, radius, phi, circumference, displayRings } = layout

const boxEl = ref<SVGSVGElement | null>(null)

const sidePad = computed(() => Math.max(16, radius.value * 0.2))
const topPad = 26
const bottomPad = 26

const viewW = computed(() => radius.value * 2 + sidePad.value * 2)
const viewH = computed(() => boxHeight.value + topPad + bottomPad)
const cx = computed(() => viewW.value / 2)
const topY = computed(() => topPad)
const bottomY = computed(() => topY.value + boxHeight.value)

function itemTopY(frameBottom: number, item: RingItem): number {
  return topY.value + boxHeight.value - (frameBottom + item.t + item.h)
}

interface PieceView {
  key: string
  layer: PaperLayer
  paths: string[]
  s0: number
  s1: number
}

interface GlyphChar {
  ch: string
  x: number
  depth: number
  facing: number
}

interface ItemView {
  key: string
  ringId: string
  ringName: string
  itemId: string
  item: RingItem
  y: number
  centerAngle: number
  centerX: number
  scaleX: number
  pieces: PieceView[]
  selected: boolean
  ghost: boolean
  chars: GlyphChar[]
  arrowPts: string
}

function arcsInFront(a0: number, a1: number, phiValue: number): [number, number][] {
  const out: [number, number][] = []
  const lo = phiValue - Math.PI / 2
  const hi = phiValue + Math.PI / 2
  if (a1 - a0 <= 1e-9) return out
  const kMin = Math.floor((lo - a1) / (Math.PI * 2)) - 1
  const kMax = Math.ceil((hi - a0) / (Math.PI * 2)) + 1
  for (let k = kMin; k <= kMax; k += 1) {
    const s0 = Math.max(a0, lo + k * Math.PI * 2)
    const s1 = Math.min(a1, hi + k * Math.PI * 2)
    if (s1 - s0 > 1e-7) out.push([s0, s1])
  }
  return out
}

/** 每件图案只计算一次字形位置，跨接缝时两段共用同一字形，保证两边接得上 */
function screenX(ring: RingBand, s: number): number {
  return cx.value + radius.value * Math.sin(angleOf(s, circumference.value, ring.offset) - phi.value)
}

function depthAt(ring: RingBand, s: number): number {
  return Math.cos(angleOf(s, circumference.value, ring.offset) - phi.value)
}

function textChars(ring: RingBand, item: RingItem): GlyphChar[] {
  const text = (item.text ?? '').slice(0, 18)
  const chars = [...text]
  return chars.map((ch, i) => {
    const s = item.s + ((i + 0.5) / chars.length) * item.w
    const facing = depthAt(ring, s)
    return {
      ch,
      x: screenX(ring, s),
      depth: Math.max(0.34, Math.abs(facing)),
      facing,
    }
  })
}

function arrowPolyline(ring: RingBand, item: RingItem): string {
  const w = item.w
  const h = item.h
  const dir = item.dir === -1 ? -1 : 1
  const cy = h / 2
  const shaft = Math.max(0.06, h * 0.12)
  const base: [number, number][] =
    dir === 1
      ? [
          [0.06 * w, cy - shaft],
          [0.68 * w, cy - shaft],
          [0.68 * w, cy - 0.34 * h],
          [0.96 * w, cy],
          [0.68 * w, cy + 0.34 * h],
          [0.68 * w, cy + shaft],
          [0.06 * w, cy + shaft],
        ]
      : [
          [0.94 * w, cy - shaft],
          [0.32 * w, cy - shaft],
          [0.32 * w, cy - 0.34 * h],
          [0.04 * w, cy],
          [0.32 * w, cy + 0.34 * h],
          [0.32 * w, cy + shaft],
          [0.94 * w, cy + shaft],
        ]
  return base.map(([lx, ly]) => `${screenX(ring, item.s + lx).toFixed(2)},${(ly).toFixed(2)}`).join(' ')
}

const itemViews = computed<ItemView[]>(() => {
  const out: ItemView[] = []
  const p = phi.value
  const r = radius.value
  const C = circumference.value
  const frameByRing = new Map(frames.value.map((f) => [f.ring.id, f]))
  for (const ring of displayRings.value as RingBand[]) {
    const frame = frameByRing.get(ring.id)
    if (!frame) continue
    for (const item of ring.items as RingItem[]) {
      const pieces: PieceView[] = []
      const total = C + ring.overlap
      const raw0 = Math.max(0, item.s)
      const raw1 = Math.min(total, item.s + item.w)
      const y = itemTopY(frame.bottom, item)
      const add = (layer: PaperLayer, s0: number, s1: number) => {
        if (s1 <= s0 + 1e-6) return
        const sa = angleOf(s0, C, ring.offset)
        const sb = angleOf(s1, C, ring.offset)
        const vis = arcsInFront(sa, sb, p)
        if (vis.length === 0) return
        pieces.push({
          key: `${layer}-${s0.toFixed(2)}`,
          layer,
          paths: bandPaths(vis, p, r, y, item.h, cx.value),
          s0,
          s1,
        })
      }
      const under1 = Math.min(raw1, ring.overlap)
      if (under1 > raw0) add('base-under', raw0, under1)
      const visible0 = Math.max(raw0, ring.overlap)
      const visible1 = Math.min(raw1, C)
      if (visible1 > visible0) add('base', visible0, visible1)
      if (raw1 > C) add('flap', Math.max(raw0, C), raw1)
      if (pieces.length === 0) continue
      const centerS = item.s + item.w / 2
      const centerAngle = angleOf(centerS, C, ring.offset)
      const depth = Math.abs(Math.cos(centerAngle - p))
      out.push({
        key: `${ring.id}:${item.id}`,
        ringId: ring.id,
        ringName: ring.name,
        itemId: item.id,
        item,
        y,
        centerAngle,
        centerX: cx.value + r * Math.sin(centerAngle - p),
        scaleX: Math.max(0.26, depth),
        pieces,
        selected: state.selection?.itemId === item.id,
        ghost: false,
        chars: textChars(ring, item),
        arrowPts: arrowPolyline(ring, item),
      })
    }
  }
  return out
})

/** 预览改周长前的虚影：用同一套字形规则，淡淡画一层 */
const ghostItems = computed<ItemView[]>(() => {
  const ghost = layout.ghostRings.value
  if (!ghost) return []
  const out: ItemView[] = []
  const p = phi.value
  const r = radius.value
  // 虚影按改前的周长映射角度，才能看出相对周向位置怎么变
  const C = layout.ghostCircumference.value
  const frameByRing = new Map(frames.value.map((f) => [f.ring.id, f]))
  for (const ring of ghost as RingBand[]) {
    const frame = frameByRing.get(ring.id)
    if (!frame) continue
    for (const item of ring.items as RingItem[]) {
      const s0 = Math.max(0, item.s)
      const s1 = Math.min(C, item.s + item.w)
      if (s1 <= s0) continue
      const sa = angleOf(s0, C, ring.offset)
      const sb = angleOf(s1, C, ring.offset)
      const vis = arcsInFront(sa, sb, p)
      if (vis.length === 0) continue
      const y = itemTopY(frame.bottom, item)
      const centerAngle = angleOf(item.s + item.w / 2, C, ring.offset)
      out.push({
        key: `g-${ring.id}:${item.id}`,
        ringId: ring.id,
        ringName: ring.name,
        itemId: item.id,
        item,
        y,
        centerAngle,
        centerX: cx.value + r * Math.sin(centerAngle - p),
        scaleX: Math.max(0.26, Math.abs(Math.cos(centerAngle - p))),
        pieces: [
          {
            key: 'ghost',
            layer: 'base',
            paths: bandPaths(vis, p, r, y, item.h, cx.value),
            s0,
            s1,
          },
        ],
        selected: false,
        ghost: true,
        chars: textChars(ring, item),
        arrowPts: arrowPolyline(ring, item),
      })
    }
  }
  return out
})

function labelForRing(ringId: string): string {
  const frame = frames.value.find((f) => f.ring.id === ringId)
  return frame ? frame.ring.name : ringId
}

const surfaces = computed(() => {
  const p = phi.value
  const r = radius.value
  const all = arcsInFront(-Math.PI, Math.PI, p)
  return frames.value.map((frame, index) => {
    const y = topY.value + (boxHeight.value - frame.top)
    return {
      id: frame.ring.id,
      y,
      h: frame.height,
      paths: bandPaths(all, p, r, y, frame.height, cx.value),
      tint: index % 2 === 0 ? 'url(#ringPaperA)' : 'url(#ringPaperB)',
      topEdge: y,
      isTop: index === 0,
    }
  })
})

/** 每圈顶沿的椭圆弧看刻度，再补两条侧边轮廓，避免筒顶像悬空 */
const ringEdges = computed(() => {
  const p = phi.value
  const r = radius.value
  const ry = Math.max(3.4, r * 0.1)
  return frames.value.map((frame) => {
    const y = topY.value + (boxHeight.value - frame.top)
    const a0 = p - Math.PI / 2
    const a1 = p + Math.PI / 2
    const steps = 72
    const pts: string[] = []
    for (let i = 0; i <= steps; i += 1) {
      const ang = a0 + ((a1 - a0) * i) / steps
      pts.push(
        `${(cx.value + r * Math.sin(ang - p)).toFixed(2)},${(y + ry * Math.cos(ang - p)).toFixed(2)}`,
      )
    }
    return { id: frame.ring.id, d: `M ${pts.join(' L ')}`, y }
  })
})

const seamMarks = computed(() => {
  const p = phi.value
  const r = radius.value
  return frames.value.map((frame) => {
    const ring = frame.ring
    const y = topY.value + (boxHeight.value - frame.top)
    const a = angleOf(circumference.value, circumference.value, ring.offset)
    const depth = Math.cos(a - p)
    return {
      id: ring.id,
      ringName: ring.name,
      x: cx.value + r * Math.sin(a - p),
      y,
      h: ring.height,
      depth,
      visible: depth > 0.02,
    }
  })
})

const rimMarks = computed(() => {
  const p = phi.value
  const r = radius.value
  return frames.value.map((frame) => {
    const ring = frame.ring
    // 标记要落在这一圈自己的上沿和下沿
    const ringTop = topY.value + (boxHeight.value - frame.top)
    const ringBottom = topY.value + (boxHeight.value - frame.bottom)
    const fa = frontMarkAngle(ring, circumference.value)
    const la = leadMarkAngle(ring, circumference.value)
    const fd = Math.cos(fa - p)
    const ld = Math.cos(la - p)
    return {
      id: ring.id,
      ringName: ring.name,
      frontX: cx.value + r * Math.sin(fa - p),
      frontDepth: fd,
      leadX: cx.value + r * Math.sin(la - p),
      leadDepth: ld,
      frontOpacity: fd > 0 ? 1 : 0.4,
      leadOpacity: ld > 0 ? 1 : 0.4,
      ringTop,
      ringBottom,
    }
  })
})

function glyphFont(item: RingItem): number {
  return Math.max(3.2, item.h * 0.72)
}

function arrowPoints(item: RingItem, originX: number): string {
  const w = item.w
  const h = item.h
  const dir = item.dir === -1 ? -1 : 1
  const cy = h / 2
  const shaft = Math.max(0.06, h * 0.12)
  const pts: [number, number][] = dir === 1
    ? [
        [0.06 * w, cy - shaft],
        [0.68 * w, cy - shaft],
        [0.68 * w, cy - 0.34 * h],
        [0.96 * w, cy],
        [0.68 * w, cy + 0.34 * h],
        [0.68 * w, cy + shaft],
        [0.06 * w, cy + shaft],
      ]
    : [
        [0.94 * w, cy - shaft],
        [0.32 * w, cy - shaft],
        [0.32 * w, cy - 0.34 * h],
        [0.04 * w, cy],
        [0.32 * w, cy + 0.34 * h],
        [0.32 * w, cy + shaft],
        [0.94 * w, cy + shaft],
      ]
  return pts.map(([x, y]) => `${(originX - w / 2 + x).toFixed(2)},${y.toFixed(2)}`).join(' ')
}

function selectPiece(ev: PointerEvent, view: ItemView): void {
  ev.stopPropagation()
  // 整件图案一起选中，跨缝的两段会同时高亮
  studio.select(view.ringId, view.itemId, 'box')
  beginRotate(ev)
}

let dragOrigin: { x: number; rotation: number } | null = null

function beginRotate(ev: PointerEvent): void {
  dragOrigin = { x: ev.clientX, rotation: state.rotation }
  window.addEventListener('pointermove', onRotateMove)
  window.addEventListener('pointerup', onRotateEnd)
}

function onRotateMove(ev: PointerEvent): void {
  if (!dragOrigin) return
  const el = boxEl.value
  const rect = el?.getBoundingClientRect()
  if (!rect) return
  const pxPerMm = rect.width / viewW.value
  const dxMm = (ev.clientX - dragOrigin.x) / pxPerMm
  const degPerMm = 180 / (Math.PI * radius.value)
  studio.setRotation(dragOrigin.rotation - dxMm * degPerMm)
}

function onRotateEnd(): void {
  dragOrigin = null
  window.removeEventListener('pointermove', onRotateMove)
  window.removeEventListener('pointerup', onRotateEnd)
}

function onBg(ev: PointerEvent): void {
  studio.clearSelection()
  beginRotate(ev)
}

const shiftInfo = computed(() => {
  const rings = displayRings.value
  if (rings.length < 2) return null
  const mm = frontMarkShiftMm(rings[0], rings[1], circumference.value)
  return { mm, deg: round1((mm / circumference.value) * 360), offset: rings[1].offset }
})

function applyShift(value: number): void {
  const rings = displayRings.value
  if (rings.length < 2 || !Number.isFinite(value)) return
  studio.editRing(rings[1].id, { offset: offsetForShift(rings[0], value) })
}

function applyOffset(value: string): void {
  const rings = displayRings.value
  if (rings.length < 2) return
  const n = Number(value)
  if (!Number.isFinite(n)) return
  studio.editRing(rings[1].id, { offset: round1(n) })
}

const selectedAny = computed(() => {
  if (!state.selection) return null
  const ring = displayRings.value.find((r) => r.id === state.selection!.ringId)
  const item = ring?.items.find((it) => it.id === state.selection!.itemId)
  return ring && item ? { ring, item } : null
})

const selectedPieces = computed(() =>
  selectedAny.value ? itemViews.value.find((v) => v.itemId === selectedAny.value!.item.id) : null,
)

function layerWord(layer: string): string {
  if (layer === 'base-under') return '被压段'
  if (layer === 'flap') return '搭接层段'
  return '露出段'
}

function isShown(piece: PieceView): boolean {
  const wanted = selectionLayer()
  if (wanted) return true
  // 正常露出＝物理上真正看得到的层：底层露出段 + 纸尾搭接层
  if (state.layerMode === 'normal') return piece.layer !== 'base-under'
  // 看被压段＝把纸尾掀开，只看被盖住的那一层
  if (state.layerMode === 'covered') return piece.layer === 'base-under'
  // 看搭接段＝只看纸尾搭接层本身
  if (state.layerMode === 'flap') return piece.layer === 'flap'
  return true
}

function modeDim(piece: PieceView): number {
  if (state.layerMode === 'covered') {
    return piece.layer === 'base-under' ? 1 : 0.18
  }
  if (state.layerMode === 'flap') {
    return piece.layer === 'flap' ? 1 : 0.2
  }
  return 1
}

function selectionLayer(): PaperLayer | undefined {
  return state.selection?.layer
}

function pieceDim(piece: PieceView): number {
  const wanted = selectionLayer()
  if (wanted) {
    return piece.layer === wanted ? 1 : 0.3
  }
  if (state.layerMode === 'xray') return 0.86
  return modeDim(piece)
}

function pieceEmphasized(piece: PieceView): boolean {
  return Boolean(selectionLayer()) && piece.layer === selectionLayer()
}
</script>

<template>
  <section class="box-view">
    <header class="box-head">
      <div>
        <h2>筒面预览</h2>
        <p class="muted small">
          周长 {{ circumference.toFixed(0) }} mm · 直径 {{ (radius * 2).toFixed(1) }} mm ·
          {{ state.back ? '背面观察（左右镜像）' : '正面观察' }}
        </p>
      </div>
      <div class="view-tools">
        <button class="icon-btn" :class="{ on: !state.back }" @click="studio.setBack(false)">正面</button>
        <button class="icon-btn" :class="{ on: state.back }" @click="studio.setBack(true)">背面</button>
        <button class="icon-btn ghost" @click="studio.rotateBy(-15)">↺ 15°</button>
        <button class="icon-btn ghost" @click="studio.rotateBy(15)">15° ↻</button>
      </div>
    </header>

    <div class="box-stage">
      <svg
        ref="boxEl"
        class="box-svg"
        :viewBox="`0 0 ${viewW} ${viewH}`"
        preserveAspectRatio="xMidYMid meet"
        @pointerdown="onBg"
      >
        <defs>
          <linearGradient id="ringPaperA" x1="0" x2="1" y1="0" y2="0">
            <stop offset="0%" stop-color="#e4ddca" />
            <stop offset="28%" stop-color="#fdfbf2" />
            <stop offset="72%" stop-color="#fbf7ec" />
            <stop offset="100%" stop-color="#e4ddca" />
          </linearGradient>
          <linearGradient id="ringPaperB" x1="0" x2="1" y1="0" y2="0">
            <stop offset="0%" stop-color="#ded6c0" />
            <stop offset="28%" stop-color="#f7f3e7" />
            <stop offset="72%" stop-color="#f5f0e2" />
            <stop offset="100%" stop-color="#ded6c0" />
          </linearGradient>
          <linearGradient id="cylShade" x1="0" x2="1" y1="0" y2="0">
            <stop offset="0%" stop-color="#241a0c" stop-opacity="0.34" />
            <stop offset="22%" stop-color="#241a0c" stop-opacity="0.02" />
            <stop offset="46%" stop-color="#ffffff" stop-opacity="0.18" />
            <stop offset="60%" stop-color="#ffffff" stop-opacity="0.10" />
            <stop offset="84%" stop-color="#241a0c" stop-opacity="0.04" />
            <stop offset="100%" stop-color="#241a0c" stop-opacity="0.36" />
          </linearGradient>
        </defs>

        <!-- 上下沿方向提示 -->
        <g class="orientation">
          <text :x="cx - radius" :y="topY - 9" font-size="4.4" fill="#6a6150">↑ 上沿</text>
          <text :x="cx + radius" :y="topY - 9" font-size="4.4" fill="#6a6150" text-anchor="end">上沿</text>
          <text :x="cx - radius" :y="bottomY + 15" font-size="4.4" fill="#6a6150">↓ 下沿</text>
          <text :x="cx + radius" :y="bottomY + 15" font-size="4.4" fill="#6a6150" text-anchor="end">下沿</text>
        </g>

        <!-- 筒体 -->
        <ellipse :cx="cx" :cy="bottomY" :rx="radius" :ry="Math.max(4, radius * 0.11)" fill="#ebe4d3" stroke="#b8ad95" stroke-width="0.4" />
        <rect :x="cx - radius" :y="topY" :width="radius * 2" :height="boxHeight" fill="#f6f2e8" stroke="none" />
        <ellipse :cx="cx" :cy="topY" :rx="radius" :ry="Math.max(4, radius * 0.11)" fill="#fbf8ee" stroke="#b8ad95" stroke-width="0.5" />

        <!-- 纸圈露出面 -->
        <g>
          <path v-for="s in surfaces" :key="`s-${s.id}`" :d="s.paths.join(' ')" :fill="s.tint" />
        </g>

        <!-- 圈与圈的分界及顶沿弧线 -->
        <g>
          <path
            v-for="edge in ringEdges"
            :key="`edge-${edge.id}`"
            :d="edge.d"
            fill="none"
            stroke="#b3a78d"
            stroke-width="0.4"
          />
        </g>

        <!-- 图案：每件一个字形层，多片裁剪共用 -->
        <g v-for="view in itemViews" :key="view.key">
          <g v-for="piece in view.pieces" :key="piece.key">
            <defs>
              <clipPath :id="`bc-${view.key.replace(/[:]/g, '-')}-${piece.key}`">
                <path v-for="(d, i) in piece.paths" :key="i" :d="d" />
              </clipPath>
            </defs>
            <path
              v-for="(d, i) in piece.paths"
              :key="`tone-${i}`"
              :d="d"
              :fill="piece.layer === 'base-under' ? 'rgba(163,33,47,0.13)' : piece.layer === 'flap' ? 'rgba(42,90,165,0.14)' : 'transparent'"
              style="pointer-events: none"
            />
            <g
              v-if="isShown(piece)"
              :clip-path="`url(#bc-${view.key.replace(/[:]/g, '-')}-${piece.key})`"
              :style="{ opacity: pieceDim(piece), cursor: 'grab' }"
              @pointerdown="selectPiece($event, view)"
            >
              <g>
                <g v-if="view.item.kind === 'text'">
                  <text
                    v-for="(glyph, gi) in view.chars"
                    :key="gi"
                    :x="glyph.x"
                    :y="view.y + view.item.h / 2"
                    :font-size="glyphFont(view.item)"
                    :fill="view.item.color"
                    text-anchor="middle"
                    dominant-baseline="central"
                    font-weight="700"
                    :transform="`translate(${glyph.x} ${view.y + view.item.h / 2}) scale(${glyph.depth} 1) translate(${-glyph.x} ${-(view.y + view.item.h / 2)})`"
                    :opacity="glyph.facing > 0 ? 1 : 0"
                  >
                    {{ glyph.ch }}
                  </text>
                </g>
                <polygon
                  v-else-if="view.item.kind === 'arrow'"
                  :points="view.arrowPts.replace(/,/g, ' ')"
                  :fill="view.item.color"
                  :transform="`translate(0 ${view.y})`"
                  :opacity="Math.abs(view.scaleX) > 0 ? 1 : 0"
                />
                <rect
                  v-else
                  :x="view.centerX - (view.item.w * view.scaleX) / 2"
                  :y="view.y"
                  :width="view.item.w * view.scaleX"
                  :height="view.item.h"
                  :fill="view.item.color"
                  rx="1"
                />
              </g>
            </g>
            <g v-else>
              <path
                v-for="(d, i) in piece.paths"
                :key="`dim-${i}`"
                :d="d"
                fill="rgba(163,33,47,0.03)"
                stroke="rgba(163,33,47,0.16)"
                stroke-width="0.3"
                stroke-dasharray="1.2 1.8"
                style="pointer-events: none"
              />
            </g>
          </g>

          <g v-if="view.selected">
            <path
              v-for="(piece, pi) in view.pieces"
              :key="`outline-${pi}`"
              :d="piece.paths.join(' ')"
              :fill="pieceEmphasized(piece) ? 'rgba(217,119,6,0.2)' : 'rgba(255,157,28,0.07)'"
              :stroke="pieceEmphasized(piece) ? '#b45309' : '#d97706'"
              :stroke-width="pieceEmphasized(piece) ? 1 : 0.7"
              stroke-dasharray="2.1 1.5"
              style="pointer-events: none"
            />
          </g>
        </g>

        <!-- 预览虚影 -->
        <g v-for="view in ghostItems" :key="view.key" class="ghost">
          <g v-for="piece in view.pieces" :key="piece.key">
            <defs>
              <clipPath :id="`gc-${view.key.replace(/[:]/g, '-')}-${piece.key}`">
                <path v-for="(d, i) in piece.paths" :key="i" :d="d" />
              </clipPath>
            </defs>
            <g
              :clip-path="`url(#gc-${view.key.replace(/[:]/g, '-')}-${piece.key})`"
            >
              <g>
                <g v-if="view.item.kind === 'text'">
                  <text
                    v-for="(glyph, gi) in view.chars"
                    :key="gi"
                    :x="glyph.x"
                    :y="view.y + view.item.h / 2"
                    :font-size="glyphFont(view.item)"
                    fill="none"
                    stroke="rgba(23,32,43,0.34)"
                    stroke-width="0.24"
                    text-anchor="middle"
                    dominant-baseline="central"
                    :transform="`translate(${glyph.x} ${view.y + view.item.h / 2}) scale(${glyph.depth} 1) translate(${-glyph.x} ${-(view.y + view.item.h / 2)})`"
                    :opacity="glyph.facing > 0 ? 1 : 0"
                  >
                    {{ glyph.ch }}
                  </text>
                </g>
                <polygon
                  v-else-if="view.item.kind === 'arrow'"
                  :points="view.arrowPts.replace(/,/g, ' ')"
                  fill="none"
                  stroke="rgba(23,32,43,0.34)"
                  stroke-width="0.24"
                  :transform="`translate(0 ${view.y})`"
                />
                <rect
                  v-else
                  :x="view.centerX - (view.item.w * view.scaleX) / 2"
                  :y="view.y"
                  :width="view.item.w * view.scaleX"
                  :height="view.item.h"
                  fill="none"
                  stroke="rgba(23,32,43,0.45)"
                  stroke-width="0.26"
                  stroke-dasharray="1.4 1.2"
                />
              </g>
            </g>
          </g>
        </g>

        <!-- 接缝 -->
        <g v-for="line in seamMarks" :key="`sm-${line.id}`">
          <line
            v-if="line.visible"
            :x1="line.x"
            :y1="line.y"
            :x2="line.x"
            :y2="line.y + line.h"
            stroke="#2a5aa5"
            stroke-width="0.7"
            stroke-dasharray="1.8 1.2"
          />
          <text
            v-if="line.visible && line.depth > 0.62"
            :x="line.x + 1.8"
            :y="line.y + 4.6"
            font-size="3.2"
            fill="#2a5aa5"
          >
            接缝
          </text>
        </g>

        <!-- 正面与打头 -->
        <g v-for="mark in rimMarks" :key="`fm-${mark.id}`">
          <template v-if="mark.frontOpacity > 0.5">
            <polygon
              :points="`${mark.frontX - 2.2},${mark.ringTop - 1.6} ${mark.frontX + 2.2},${mark.ringTop - 1.6} ${mark.frontX},${mark.ringTop + 1.8}`"
              fill="#0e6e63"
            />
            <text
              :x="mark.frontX"
              :y="mark.ringTop - 2.8"
              font-size="3.1"
              text-anchor="middle"
              fill="#0e6e63"
            >
              正·{{ mark.ringName }}
            </text>
          </template>
          <template v-if="mark.leadOpacity > 0.5">
            <polygon
              :points="`${mark.leadX - 2.2},${mark.ringBottom + 1.8} ${mark.leadX + 2.2},${mark.ringBottom + 1.8} ${mark.leadX},${mark.ringBottom - 1.6}`"
              fill="#17202b"
            />
            <text
              :x="mark.leadX"
              :y="mark.ringBottom + 6.2"
              font-size="3.1"
              text-anchor="middle"
              fill="#17202b"
            >
              头·{{ mark.ringName }}
            </text>
          </template>
        </g>

        <rect
          :x="cx - radius"
          :y="topY"
          :width="radius * 2"
          :height="boxHeight"
          fill="url(#cylShade)"
          style="pointer-events: none"
        />

        <g v-if="state.back">
          <rect :x="cx - 40" :y="topY - 22" width="80" height="6" rx="2" fill="#17202b" />
          <text :x="cx" :y="topY - 17.4" font-size="3.4" text-anchor="middle" fill="#fbf8f1">
            背面观察 · 左右镜像 · 上下不变
          </text>
        </g>

        <g v-if="selectedPieces">
          <polygon
            v-for="piece in selectedPieces.pieces"
            :key="`pin-${piece.key}`"
            :points="`${selectedPieces.centerX - 2},${topY - 12} ${selectedPieces.centerX + 2},${topY - 12} ${selectedPieces.centerX},${topY - 8}`"
            fill="#d97706"
            style="pointer-events: none"
          />
        </g>
      </svg>
    </div>

    <div class="box-controls">
      <div class="rotate-row">
        <input
          type="range"
          min="-180"
          max="180"
          step="1"
          :value="state.rotation"
          @input="studio.setRotation(Number(($event.target as HTMLInputElement).value))"
        />
        <span class="num rot-readout">{{ state.rotation.toFixed(1) }}°</span>
      </div>

      <div class="row">
        <span class="field-label tight">显示</span>
        <button class="icon-btn" :class="{ on: state.layerMode === 'normal' }" @click="studio.setLayerMode('normal')">
          正常露出
        </button>
        <button class="icon-btn" :class="{ on: state.layerMode === 'covered' }" @click="studio.setLayerMode('covered')">
          看被压段
        </button>
        <button class="icon-btn" :class="{ on: state.layerMode === 'flap' }" @click="studio.setLayerMode('flap')">
          看搭接段
        </button>
        <button class="icon-btn" :class="{ on: state.layerMode === 'xray' }" @click="studio.setLayerMode('xray')">
          透视全部
        </button>
        <button class="icon-btn ghost" @click="studio.focusSeam()">转到接缝</button>
        <button class="icon-btn ghost" @click="studio.gotoLeadMark()">转到打头</button>
      </div>

      <div v-if="shiftInfo" class="panel">
        <span class="field-label">两圈正面标记的对齐</span>
        <div class="row wrap">
          <span class="chip" :class="{ warn: Math.abs(shiftInfo.mm) > 0.4 }">
            当前偏开 {{ shiftInfo.mm.toFixed(1) }} mm · {{ shiftInfo.deg }}°
          </span>
          <button class="icon-btn" @click="studio.alignFrontMarks(displayRings[1].id)">对齐</button>
          <label class="inline-num">
            偏开
            <input
              type="number"
              step="1"
              :value="shiftInfo.mm"
              @change="applyShift(Number(($event.target as HTMLInputElement).value))"
            />
            mm
          </label>
          <label class="inline-num">
            下圈偏开量
            <input
              type="number"
              step="1"
              :value="Math.round(shiftInfo.offset)"
              @change="applyOffset(($event.target as HTMLInputElement).value)"
            />
            mm
          </label>
        </div>
      </div>

      <div v-if="selectedAny" class="panel">
        <span class="field-label">筒面选中的一段</span>
        <div class="row wrap">
          <span class="chip">
            <span class="swatch-dot" :style="{ background: selectedAny.item.color }" />
            {{ itemLabel(selectedAny.item) }}
          </span>
          <span class="muted tiny">
            {{ selectedAny.ring.name }} ·
            {{ selectedPieces ? selectedPieces.pieces.map((p) => layerWord(p.layer)).join(' / ') : '当前视角看不到' }}
          </span>
          <span v-if="state.selection?.layer" class="chip warn">
            {{ state.selection.layer === 'base-under' ? '被压段（纸头）' : state.selection.layer === 'flap' ? '搭接层（纸尾）' : '露出段' }}
          </span>
          <button class="icon-btn ghost" @click="studio.focusItem(selectedAny.ring.id, selectedAny.item.id)">
            转到正对
          </button>
        </div>
      </div>

      <p class="muted tiny hint">
        拖动筒面可转动；点图案会在纸面和筒面同时选中；背面时左右镜像，但上下方向和打头记号始终朝下。
      </p>
    </div>
  </section>
</template>

<style scoped>
.box-view {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  background: #f3efe4;
  border-left: 1px solid #d8cfba;
}

.box-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 16px 2px;
}

.box-head h2 {
  margin: 0;
  font-size: 15px;
}

.small {
  font-size: 11.5px;
  margin: 3px 0 0;
}

.tiny {
  font-size: 10.5px;
  line-height: 1.5;
  margin: 0;
}

.view-tools {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
  justify-content: flex-end;
}

.box-stage {
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 2px 12px 4px;
}

.box-svg {
  width: 100%;
  height: 100%;
  display: block;
  touch-action: none;
  user-select: none;
}

.box-controls {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 16px 12px;
  border-top: 1px dashed #ddd3bd;
  background: rgba(255, 253, 247, 0.45);
}

.rotate-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.rotate-row input[type='range'] {
  flex: 1;
  accent-color: var(--accent);
}

.rot-readout {
  font-size: 12px;
  min-width: 50px;
  text-align: right;
}

.row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.row.wrap {
  flex-wrap: wrap;
}

.field-label.tight {
  margin-bottom: 0;
  margin-right: 2px;
}

.panel {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  border: 1px solid #d8cfba;
  border-radius: 9px;
  background: #fbf8ef;
}

.inline-num {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  color: var(--ink-soft);
}

.inline-num input {
  width: 60px;
  height: 26px;
  border: 1px solid #cec3ad;
  border-radius: 5px;
  padding: 0 6px;
  background: #fffdf7;
  font-variant-numeric: tabular-nums;
}

.chip.warn {
  background: #f8e5c9;
  border-color: #e6b97a;
  color: #8a4d06;
}

.hint {
  padding-top: 2px;
}
</style>
