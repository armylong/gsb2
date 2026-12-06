<script setup lang="ts">
import { computed, ref } from 'vue'
import { useLayout } from '../composables/useLayout'
import { useStudio } from '../store/studio'
import { itemLabel, round1 } from '../core/geometry'
import type { PaperLayer, RingBand, RingItem } from '../types'

const layout = useLayout()
const studio = useStudio()
const { state, paper, paperBands, circumference } = layout

const svgEl = ref<SVGSVGElement | null>(null)

const viewW = computed(() => paper.value.width)
const viewH = computed(() => paper.value.height)

const paperLengthMm = computed(() => paper.value.length)

const rulerTicks = computed(() => {
  const out: { s: number; major: boolean }[] = []
  const step = circumference.value >= 400 ? 20 : 10
  for (let s = 0; s <= paperLengthMm.value + 0.1; s += step) {
    out.push({ s, major: s % (step * 5) === 0 })
  }
  return out
})

interface PieceView {
  key: string
  clipId: string
  layer: PaperLayer
  x: number
  w: number
  y: number
  h: number
  label: string
  emphasize: boolean
  deEmphasize: boolean
}

interface ItemView {
  ring: RingBand
  item: RingItem
  top: number
  h: number
  x: number
  w: number
  pieces: PieceView[]
  selected: boolean
  selectedLayer: PaperLayer | undefined
  entered: boolean
  crossesSeam: boolean
  overlap: number
  faded: boolean
  dimOpacity: number
}

const items = computed<ItemView[]>(() => {
  const out: ItemView[] = []
  const C = circumference.value
  let keySeq = 0
  for (const band of paperBands.value) {
    for (const item of band.ring.items) {
      const top = band.y + band.height - item.t - item.h
      const views: PieceView[] = []
      for (const piece of layout.draftPieces(band.ring, item)) {
        keySeq += 1
        const label =
          piece.layer === 'base-under' ? '被压层' : piece.layer === 'flap' ? '搭接层' : '露出层'
        views.push({
          key: `p${keySeq}`,
          clipId: `clip-${band.ring.id}-${item.id}-${keySeq}`,
          layer: piece.layer,
          x: paper.value.x + piece.s0,
          w: piece.s1 - piece.s0,
          y: top,
          h: item.h,
          label,
          emphasize: false,
          deEmphasize: false,
        })
      }
      const selectedLayer = state.selection?.itemId === item.id ? state.selection?.layer : undefined
      // 纸面始终画全所有层；只有选中某一段时才把其余段压暗
      const dimOpacity = 1
      const piecesOut = views.map((piece) => ({
        ...piece,
        emphasize: Boolean(selectedLayer && piece.layer === selectedLayer),
        deEmphasize: Boolean(selectedLayer && piece.layer !== selectedLayer),
      }))
      out.push({
        ring: band.ring,
        item,
        top,
        h: item.h,
        x: paper.value.x + item.s,
        w: item.w,
        pieces: piecesOut,
        selected: state.selection?.itemId === item.id,
        selectedLayer,
        entered: studio.enteredIds.value.has(item.id),
        crossesSeam: item.s + item.w > C && item.s < C,
        overlap: studio.overlapMap.value[item.id] ?? 0,
        faded: dimOpacity < 1,
        dimOpacity,
      })
    }
  }
  return out
})

const overlapZones = computed(() =>
  paperBands.value.map((band) => ({
    key: band.ring.id,
    x: paper.value.x,
    y: band.y,
    w: Math.min(band.ring.overlap, band.length),
    h: band.height,
    label: `被压 ${band.ring.overlap.toFixed(0)} mm`,
  })),
)

const flapZones = computed(() =>
  paperBands.value.map((band) => ({
    key: band.ring.id,
    x: paper.value.x + circumference.value,
    y: band.y,
    w: band.ring.overlap,
    h: band.height,
    label: `搭接层 ${band.ring.overlap.toFixed(0)} mm`,
  })),
)

function pieceFill(layer: PaperLayer): string {
  if (layer === 'base-under') return 'rgba(163, 33, 47, 0.055)'
  if (layer === 'flap') return 'rgba(42, 90, 165, 0.075)'
  return 'transparent'
}

function arrowPolygon(item: RingItem, baseX: number, baseY: number): string {
  const w = item.w
  const h = item.h
  const dir = item.dir === -1 ? -1 : 1
  const cy = h / 2
  const shaft = Math.max(0.04, h * 0.12)
  const headX = 0.7 * w
  const pts: [number, number][] = dir === 1
    ? [
        [0.05 * w, cy - shaft],
        [headX, cy - shaft],
        [headX, cy - 0.34 * h],
        [0.96 * w, cy],
        [headX, cy + 0.34 * h],
        [headX, cy + shaft],
        [0.05 * w, cy + shaft],
      ]
    : [
        [0.95 * w, cy - shaft],
        [w - headX, cy - shaft],
        [w - headX, cy - 0.34 * h],
        [0.04 * w, cy],
        [w - headX, cy + 0.34 * h],
        [w - headX, cy + shaft],
        [0.95 * w, cy + shaft],
      ]
  return pts.map(([x, y]) => `${(baseX + x).toFixed(2)},${(baseY + y).toFixed(2)}`).join(' ')
}

function glyphFont(item: RingItem): number {
  return Math.max(3.4, item.h * 0.78)
}

const selectedView = computed(() => items.value.find((it) => it.selected) ?? null)

function selectedLayerText(layer: PaperLayer): string {
  if (layer === 'base-under') return '被压段（纸头）'
  if (layer === 'flap') return '搭接层（纸尾）'
  return '露出段'
}

interface DragState {
  ringId: string
  itemId: string
  startX: number
  startY: number
  startS: number
  startT: number
  startW: number
  startH: number
  mode: 'move' | 'resize'
  moved: boolean
}

let drag: DragState | null = null

function localMm(ev: PointerEvent): { x: number; y: number } {
  const el = svgEl.value
  if (!el) return { x: 0, y: 0 }
  const rect = el.getBoundingClientRect()
  return {
    x: ((ev.clientX - rect.left) * viewW.value) / Math.max(1, rect.width) - paper.value.x,
    y: ((ev.clientY - rect.top) * viewH.value) / Math.max(1, rect.height) - paper.value.y,
  }
}

function beginDrag(ev: PointerEvent, view: ItemView, mode: 'move' | 'resize'): void {
  ev.preventDefault()
  ev.stopPropagation()
  studio.select(view.ring.id, view.item.id, 'flat')
  const p = localMm(ev)
  drag = {
    ringId: view.ring.id,
    itemId: view.item.id,
    startX: p.x,
    startY: p.y,
    startS: view.item.s,
    startT: view.item.t,
    startW: view.item.w,
    startH: view.item.h,
    mode,
    moved: false,
  }
  window.addEventListener('pointermove', onDragMove)
  window.addEventListener('pointerup', endDrag)
}

function onDragMove(ev: PointerEvent): void {
  if (!drag) return
  const info = drag
  const p = localMm(ev)
  const dx = p.x - info.startX
  const dy = p.y - info.startY
  if (Math.abs(dx) > 0.25 || Math.abs(dy) > 0.25) info.moved = true
  const ring = layout.displayRings.value.find((band) => band.id === info.ringId)
  const item = ring?.items.find((it) => it.id === info.itemId)
  if (!ring || !item) return
  const total = circumference.value + ring.overlap
  if (info.mode === 'move') {
    const nextS = Math.min(total - item.w, Math.max(0, info.startS + dx))
    const nextT = Math.min(ring.height - item.h, Math.max(0, info.startT - dy))
    studio.moveItem(info.ringId, info.itemId, round1(nextS), round1(nextT))
  } else {
    const nextW = Math.min(total - item.s, Math.max(6, info.startW + dx))
    const nextH = Math.min(ring.height - item.t, Math.max(3, info.startH - dy))
    studio.editItem(info.ringId, info.itemId, { w: round1(nextW), h: round1(nextH) })
  }
}

function endDrag(): void {
  if (drag?.moved) studio.say('纸面已更新，筒面同步刷新')
  drag = null
  window.removeEventListener('pointermove', onDragMove)
  window.removeEventListener('pointerup', endDrag)
}

function onSelect(view: ItemView, piece?: PieceView): void {
  studio.select(view.ring.id, view.item.id, 'flat', piece?.layer)
}

function bandSafe(h: number): number {
  return Math.min(h - 1.4, 9)
}
</script>

<template>
  <section class="flat-paper">
    <header class="paper-head">
      <div>
        <h2>平摊纸面</h2>
        <p class="muted small">
          纸长 {{ paperLengthMm.toFixed(0) }} mm ＝ 周长 {{ circumference.toFixed(0) }} ＋ 搭接
          {{ (paperBands[0]?.ring.overlap ?? 0).toFixed(0) }}
        </p>
      </div>
      <div class="head-tools">
        <button class="icon-btn" title="添加短字" @click="studio.addItem('text')">＋短字</button>
        <button class="icon-btn" title="添加方向箭头" @click="studio.addItem('arrow')">＋箭头</button>
        <button class="icon-btn" title="添加色块" @click="studio.addItem('block')">＋色块</button>
      </div>
    </header>

    <div class="paper-wrap">
      <svg
        ref="svgEl"
        class="paper-svg"
        :viewBox="`0 0 ${viewW} ${viewH}`"
        :style="{ aspectRatio: `${viewW} / ${viewH}` }"
        @pointerdown="studio.clearSelection()"
      >
        <defs>
          <pattern id="hatch-under" width="3.2" height="3.2" patternUnits="userSpaceOnUse" patternTransform="rotate(35)">
            <rect width="3.2" height="3.2" fill="rgba(163, 33, 47, 0.05)" />
            <line x1="0" y1="0" x2="0" y2="3.2" stroke="rgba(163, 33, 47, 0.55)" stroke-width="0.55" />
          </pattern>
          <pattern id="hatch-flap" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(-35)">
            <rect width="4" height="4" fill="rgba(42, 90, 165, 0.05)" />
            <line x1="0" y1="0" x2="0" y2="4" stroke="rgba(42, 90, 165, 0.5)" stroke-width="0.55" />
          </pattern>
          <pattern id="hatch-entered" width="2.6" height="2.6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="2.6" height="2.6" fill="rgba(232, 145, 30, 0.16)" />
            <line x1="0" y1="0" x2="0" y2="2.6" stroke="rgba(196, 92, 12, 0.75)" stroke-width="0.7" />
          </pattern>
        </defs>

        <!-- 每圈纸的底面 -->
        <g>
          <rect
            v-for="band in paperBands"
            :key="`sheet-${band.ring.id}`"
            :x="paper.x"
            :y="band.y"
            :width="band.length"
            :height="band.height"
            fill="#fdfbf4"
            stroke="#d6ccb7"
            stroke-width="0.7"
            rx="1"
          />
          <rect
            v-for="band in paperBands"
            :key="`base-${band.ring.id}`"
            :x="paper.x"
            :y="band.y"
            :width="circumference"
            :height="band.height"
            fill="#fffdf7"
          />
          <rect
            v-for="zone in overlapZones"
            :key="`under-${zone.key}`"
            :x="zone.x"
            :y="zone.y"
            :width="zone.w"
            :height="zone.h"
            fill="url(#hatch-under)"
          />
          <rect
            v-for="zone in flapZones"
            :key="`flap-${zone.key}`"
            :x="zone.x"
            :y="zone.y"
            :width="zone.w"
            :height="zone.h"
            fill="url(#hatch-flap)"
          />
        </g>

        <!-- 纸面文字标签 -->
        <g class="zone-labels">
          <text
            v-for="zone in overlapZones"
            :key="`zl-${zone.key}`"
            :x="zone.x + 2.4"
            :y="zone.y + bandSafe(zone.h)"
            font-size="3.4"
            fill="#8b2f3b"
          >
            {{ zone.label }}
          </text>
          <text
            v-for="zone in flapZones"
            :key="`zf-${zone.key}`"
            :x="zone.x + 2.4"
            :y="zone.y + bandSafe(zone.h)"
            font-size="3.4"
            fill="#2a5aa5"
          >
            {{ zone.label }}
          </text>
        </g>

        <!-- 顶部标尺 -->
        <g class="ruler">
          <line
            :x1="paper.x"
            :y1="paper.y - 6"
            :x2="paper.x + paperLengthMm"
            :y2="paper.y - 6"
            stroke="#b6aa90"
            stroke-width="0.45"
          />
          <g v-for="tick in rulerTicks" :key="`t-${tick.s}`">
            <line
              :x1="paper.x + tick.s"
              :y1="paper.y - 6"
              :x2="paper.x + tick.s"
              :y2="paper.y - (tick.major ? 1.4 : 3.6)"
              stroke="#b6aa90"
              stroke-width="0.45"
            />
            <text
              v-if="tick.major && tick.s > 0"
              :x="paper.x + tick.s"
              :y="paper.y - 7.4"
              font-size="3.4"
              text-anchor="middle"
              fill="#94896f"
            >
              {{ tick.s }}
            </text>
          </g>
        </g>

        <!-- 裁边、转动接缝、正面与打头记号 -->
        <g class="marks">
          <line
            v-for="band in paperBands"
            :key="`cutL-${band.ring.id}`"
            :x1="paper.x"
            :y1="band.y - 1"
            :x2="paper.x"
            :y2="band.y + band.height + 1"
            stroke="#a3212f"
            stroke-width="1.1"
            stroke-dasharray="3.5 1.5"
          />
          <line
            v-for="band in paperBands"
            :key="`cutR-${band.ring.id}`"
            :x1="paper.x + band.length"
            :y1="band.y - 1"
            :x2="paper.x + band.length"
            :y2="band.y + band.height + 1"
            stroke="#a3212f"
            stroke-width="1.1"
            stroke-dasharray="3.5 1.5"
          />
          <line
            v-for="band in paperBands"
            :key="`seam-${band.ring.id}`"
            :x1="paper.x + circumference"
            :y1="band.y"
            :x2="paper.x + circumference"
            :y2="band.y + band.height"
            stroke="#2a5aa5"
            stroke-width="0.8"
            stroke-dasharray="2 2"
          />
          <g v-for="band in paperBands" :key="`fm-${band.ring.id}`">
            <polygon
              :points="`${paper.x + circumference / 2 - 2.6},${band.y - 3.4} ${paper.x + circumference / 2 + 2.6},${band.y - 3.4} ${paper.x + circumference / 2},${band.y - 0.4}`"
              fill="#0e6e63"
            />
            <text
              :x="paper.x + circumference / 2"
              :y="band.y + 8.6"
              font-size="3.6"
              text-anchor="middle"
              fill="#0e6e63"
              font-weight="700"
            >
              正
            </text>
            <polygon
              :points="`${paper.x - 2.6},${band.y + band.height - 7} ${paper.x - 2.6},${band.y + band.height - 2.6} ${paper.x + 0.2},${band.y + band.height - 4.8}`"
              fill="#17202b"
            />
            <text
              :x="paper.x + 1.6"
              :y="band.y + band.height - 1.6"
              font-size="3.4"
              fill="#17202b"
              font-weight="700"
            >
              头
            </text>
          </g>
        </g>

        <!-- 图案：每片按纸面层裁剪 -->
        <g v-for="view in items" :key="`item-${view.ring.id}-${view.item.id}`">
          <defs>
            <clipPath v-for="piece in view.pieces" :key="`cp-${piece.key}`" :id="piece.clipId">
              <rect :x="piece.x" :y="piece.y" :width="piece.w" :height="piece.h" />
            </clipPath>
          </defs>

          <g v-for="piece in view.pieces" :key="piece.key">
            <rect
              :x="piece.x"
              :y="piece.y"
              :width="piece.w"
              :height="piece.h"
              :fill="pieceFill(piece.layer)"
            />
            <g
              :clip-path="`url(#${piece.clipId})`"
              class="glyph"
              @pointerdown="beginDrag($event, view, 'move')"
              @click.stop="onSelect(view, piece)"
            >
              <g :opacity="view.dimOpacity">
              <text
                v-if="view.item.kind === 'text'"
                :x="paper.x + view.item.s + view.item.w / 2"
                :y="view.top + view.h / 2"
                :font-size="glyphFont(view.item)"
                :fill="view.item.color"
                text-anchor="middle"
                dominant-baseline="central"
                font-weight="700"
                :textLength="Math.max(4, view.item.w - 3)"
                lengthAdjust="spacingAndGlyphs"
              >
                {{ view.item.text }}
              </text>
              <polygon
                v-else-if="view.item.kind === 'arrow'"
                :points="arrowPolygon(view.item, paper.x + view.item.s, view.top)"
                :fill="view.item.color"
              />
              <rect
                v-else
                :x="paper.x + view.item.s"
                :y="view.top"
                :width="view.item.w"
                :height="view.item.h"
                :fill="view.item.color"
                rx="1.2"
              />
              </g>
            </g>
            <rect
              v-if="piece.layer !== 'base' || piece.emphasize"
              :x="piece.x"
              :y="piece.y"
              :width="piece.w"
              :height="piece.h"
              :fill="piece.emphasize ? 'rgba(217,119,6,0.14)' : 'none'"
              :stroke="piece.emphasize ? '#d97706' : piece.layer === 'base-under' ? 'rgba(163,33,47,0.55)' : 'rgba(42,90,165,0.45)'"
              :stroke-width="piece.emphasize ? 1 : 0.45"
              :stroke-dasharray="piece.emphasize ? 'none' : '1.6 1.2'"
              style="pointer-events: none"
            />
          </g>

          <g v-if="view.selected">
            <rect
              :x="paper.x + view.item.s - 1.2"
              :y="view.top - 1.2"
              :width="view.item.w + 2.4"
              :height="view.item.h + 2.4"
              fill="none"
              stroke="#b3491f"
              stroke-width="0.8"
              stroke-dasharray="2.2 1.6"
            />
            <circle
              :cx="paper.x + view.item.s + view.item.w + 1.4"
              :cy="view.top + view.item.h / 2"
              r="1.8"
              fill="#b3491f"
              stroke="#fffdf7"
              stroke-width="0.6"
              style="cursor: nwse-resize"
              @pointerdown="beginDrag($event, view, 'resize')"
            />
          </g>

          <g v-if="view.crossesSeam">
            <rect
              :x="paper.x + view.item.s + view.item.w - 13"
              :y="view.top - 5.4"
              width="13"
              height="4.2"
              rx="1.2"
              fill="#2a5aa5"
            />
            <text
              :x="paper.x + view.item.s + view.item.w - 6.5"
              :y="view.top - 2.1"
              font-size="3"
              text-anchor="middle"
              fill="#ffffff"
            >
              跨缝
            </text>
          </g>
          <g v-if="view.entered">
            <rect
              :x="paper.x + view.item.s"
              :y="view.top - 5.2"
              :width="view.item.w"
              height="1.8"
              fill="url(#hatch-entered)"
              stroke="#c45c0c"
              stroke-width="0.45"
            />
            <text
              :x="paper.x + view.item.s + view.item.w / 2"
              :y="view.top - 5.8"
              font-size="2.8"
              text-anchor="middle"
              fill="#a34f07"
            >
              进搭接区
            </text>
          </g>
        </g>

        <!-- 圈名竖排 -->
        <g class="band-names">
          <text
            v-for="band in paperBands"
            :key="`bn-${band.ring.id}`"
            :x="0"
            :y="0"
            :transform="`translate(${paper.x - 5}, ${band.y + band.height / 2}) rotate(-90)`"
            font-size="3.4"
            fill="#6a6150"
            text-anchor="middle"
          >
            {{ band.ring.name }} · 高 {{ band.ring.height }} mm
          </text>
        </g>
      </svg>
    </div>

    <footer v-if="selectedView" class="selection-strip">
      <span class="chip">
        <span class="swatch-dot" :style="{ background: selectedView.item.color }" />
        {{ itemLabel(selectedView.item) }}
      </span>
      <span class="muted small">
        {{ selectedView.ring.name }} · 起点 {{ selectedView.item.s.toFixed(1) }} mm · 离底
        {{ selectedView.item.t.toFixed(1) }} mm · 宽 {{ selectedView.item.w.toFixed(1) }}
      </span>
      <span v-if="selectedView.selectedLayer" class="chip layer">
        选中：{{ selectedLayerText(selectedView.selectedLayer) }}
      </span>
      <span v-if="selectedView.overlap > 0.05" class="chip warn">
        搭接区 {{ selectedView.overlap.toFixed(1) }} mm
      </span>
      <span v-if="selectedView.crossesSeam" class="chip blue">跨转动接缝</span>
    </footer>
  </section>
</template>

<style scoped>
.flat-paper {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
}

.paper-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px 6px;
}

.paper-head h2 {
  margin: 0;
  font-size: 15px;
  letter-spacing: 0.02em;
}

.small {
  font-size: 11.5px;
  margin: 3px 0 0;
}

.head-tools {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  justify-content: flex-end;
}

.paper-wrap {
  flex: 1;
  min-height: 0;
  padding: 0 14px 8px;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: auto;
}

.paper-svg {
  display: block;
  width: 100%;
  max-height: 100%;
  border-radius: 8px;
  background: linear-gradient(180deg, #fdfbf4 0%, #f8f4e9 100%);
  box-shadow:
    0 1px 0 #ffffff inset,
    0 0 0 1px rgba(176, 162, 132, 0.35);
  touch-action: none;
  user-select: none;
}

.glyph {
  cursor: grab;
}

.selection-strip {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 8px 14px 10px;
  border-top: 1px dashed #ded4bd;
}

.chip.warn {
  background: #f8e5c9;
  border-color: #e6b97a;
  color: #8a4d06;
}

.chip.blue {
  background: #dde8f7;
  border-color: #a9c1e5;
  color: #22457c;
}

.chip.layer {
  background: #f6e3cd;
  border-color: #dcb27a;
  color: #8a4d06;
  font-weight: 600;
}

.zone-labels text,
.band-names text {
  pointer-events: none;
}
</style>
