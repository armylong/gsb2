<script setup lang="ts">
// 重复预览：无限花型 + 缩放平移 + 点片反查单元来源 + 两版参数叠看
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type { TileRef } from '../types'
import { useEditor } from '../store'
import { tilePathD } from '../render'
import { tilesForRect } from '../geometry'
import { UNIT_SIZE } from '../presets'

const ed = useEditor()
const S = UNIT_SIZE

const zoom = ref(1)
const panX = ref(0) // 视图中心对应的花型坐标
const panY = ref(0)
const viewW = ref(820)
const viewH = ref(520)
const wrapEl = ref<HTMLElement | null>(null)
let ro: ResizeObserver | null = null

onMounted(() => {
  ro = new ResizeObserver(() => measure())
  if (wrapEl.value) ro.observe(wrapEl.value)
})
onBeforeUnmount(() => ro?.disconnect())

function measure() {
  if (wrapEl.value) {
    const r = wrapEl.value.getBoundingClientRect()
    viewW.value = r.width
    viewH.value = r.height
  }
}

const worldTransform = computed(
  () => `translate(${viewW.value / 2 - panX.value * zoom.value},${viewH.value / 2 - panY.value * zoom.value}) scale(${zoom.value})`,
)

function toWorld(clientX: number, clientY: number) {
  const r = wrapEl.value!.getBoundingClientRect()
  return {
    x: panX.value + (clientX - r.left - viewW.value / 2) / zoom.value,
    y: panY.value + (clientY - r.top - viewH.value / 2) / zoom.value,
  }
}

const bounds = computed(() => {
  const hw = viewW.value / 2 / zoom.value
  const hh = viewH.value / 2 / zoom.value
  return { x0: panX.value - hw, y0: panY.value - hh, x1: panX.value + hw, y1: panY.value + hh }
})

const curTiles = computed(() => tilesForRect(ed.repeat, bounds.value.x0, bounds.value.y0, bounds.value.x1, bounds.value.y1))
const snapATiles = computed(() =>
  ed.snapA.value ? tilesForRect(ed.snapA.value.repeat, bounds.value.x0, bounds.value.y0, bounds.value.x1, bounds.value.y1) : [],
)

// 缝线：所有片边界去重
const seamXs = computed(() => [...new Set(curTiles.value.map((t) => Math.min(t.x, t.x + t.sx * S)))])
const seamYs = computed(() => [...new Set(curTiles.value.map((t) => Math.min(t.y, t.y + t.sy * S)))])

// ---- 平移 / 点选 ----
let down: { x: number; y: number; wx: number; wy: number; moved: boolean } | null = null
function onPointerDown(evt: PointerEvent) {
  ;(evt.target as Element).setPointerCapture?.(evt.pointerId)
  const w = toWorld(evt.clientX, evt.clientY)
  down = { x: evt.clientX, y: evt.clientY, wx: w.x, wy: w.y, moved: false }
}
function onPointerMove(evt: PointerEvent) {
  if (!down) return
  const dx = evt.clientX - down.x
  const dy = evt.clientY - down.y
  if (Math.abs(dx) + Math.abs(dy) > 4) down.moved = true
  if (down.moved) {
    panX.value = down.wx - dx / zoom.value
    panY.value = down.wy - dy / zoom.value
  }
}
function onTileClick(t: TileRef) {
  if (down?.moved) return
  ed.selectedTile.value = t
}
function onBackgroundUp() {
  if (down && !down.moved) ed.selectedTile.value = null
  down = null
}

function onWheel(evt: WheelEvent) {
  evt.preventDefault()
  const before = toWorld(evt.clientX, evt.clientY)
  const factor = Math.exp(-evt.deltaY * 0.0012)
  zoom.value = Math.min(6, Math.max(0.2, zoom.value * factor))
  const after = toWorld(evt.clientX, evt.clientY)
  panX.value += before.x - after.x
  panY.value += before.y - after.y
}

function resetView() {
  zoom.value = 1
  panX.value = 0
  panY.value = 0
}

const tileSource = computed(() => {
  const t = ed.selectedTile.value
  if (!t) return null
  const flipped = t.sx < 0 || t.sy < 0
  return {
    col: t.col,
    row: t.row,
    flipped,
    flipText: !flipped
      ? '正放'
      : [t.sx < 0 ? '水平翻面' : '', t.sy < 0 ? '垂直翻面' : ''].filter(Boolean).join(' + '),
  }
})

const halfShift = computed(() => ed.repeat.pitchX / 2)
const proofRect = computed(() => ({
  x: ed.proof.originX,
  y: ed.proof.originY,
  w: ed.proof.width,
  h: ed.proof.height,
}))
</script>

<template>
  <div class="preview-wrap" ref="wrapEl">
    <svg
      class="preview"
      :viewBox="`0 0 ${viewW} ${viewH}`"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onBackgroundUp"
      @wheel="onWheel"
    >
      <rect width="100%" height="100%" fill="#f6f4ee" />

      <g :transform="worldTransform">
        <!-- 上一版 A：红调叠影 -->
        <g v-if="ed.compareOn.value && ed.snapA.value" opacity="0.5">
          <g v-for="t in snapATiles" :key="'A' + t.col + ',' + t.row">
            <path
              v-for="sh in ed.unit.shapes"
              :key="'A' + sh.id + t.col + ',' + t.row"
              :d="tilePathD(sh, t)"
              fill="none"
              stroke="#d23f31"
              :stroke-width="sh.strokeWidth"
            />
            <rect
              :x="Math.min(t.x, t.x + t.sx * S)"
              :y="Math.min(t.y, t.y + t.sy * S)"
              :width="S"
              :height="S"
              fill="none"
              stroke="#d23f31"
              stroke-width="0.6"
              stroke-dasharray="3 3"
              opacity="0.6"
            />
          </g>
        </g>

        <!-- 当前版 B：正常上色 -->
        <g :opacity="ed.compareOn.value && ed.snapA.value ? 0.85 : 1">
          <g v-for="t in curTiles" :key="t.col + ',' + t.row">
            <path
              v-for="sh in ed.unit.shapes"
              :key="sh.id + t.col + ',' + t.row"
              :d="tilePathD(sh, t)"
              :fill="sh.fill ?? 'none'"
              :stroke="sh.stroke"
              :stroke-width="sh.strokeWidth"
              class="tile-shape"
              :class="{ dim: ed.selectedTile.value && ed.selectedTile.value !== t }"
              @pointerenter="ed.hoverShapeId.value = sh.id"
              @pointerleave="ed.hoverShapeId.value = null"
            />
            <rect
              :x="Math.min(t.x, t.x + t.sx * S)"
              :y="Math.min(t.y, t.y + t.sy * S)"
              :width="S"
              :height="S"
              fill="transparent"
              :stroke="ed.selectedTile.value === t ? '#1f5fa8' : 'rgba(120,110,90,0.35)'"
              :stroke-width="ed.selectedTile.value === t ? 2 / zoom : 0.7 / zoom"
              stroke-dasharray="3 3"
              class="hit"
              @pointerup.stop="onTileClick(t)"
            />
          </g>
        </g>

        <!-- 缝线参照层（只预览，不进导出图） -->
        <g v-if="ed.proof.showSeams" stroke="#8a6d3b" stroke-width="0.8" stroke-dasharray="6 5" opacity="0.85" pointer-events="none">
          <line v-for="(x, i) in seamXs" :key="'sx' + i" :x1="x" :y1="bounds.y0" :x2="x" :y2="bounds.y1" />
          <line v-for="(y, i) in seamYs" :key="'sy' + i" :x1="bounds.x0" :y1="y" :x2="bounds.x1" :y2="y" />
        </g>

        <!-- 打样纸裁切框 -->
        <g pointer-events="none">
          <rect
            :x="proofRect.x"
            :y="proofRect.y"
            :width="proofRect.w"
            :height="proofRect.h"
            fill="rgba(31,95,168,0.05)"
            stroke="#1f5fa8"
            :stroke-width="1.6 / zoom"
          />
          <text :x="proofRect.x + 4 / zoom" :y="proofRect.y + 12 / zoom" :font-size="11 / zoom" fill="#1f5fa8">
            打样纸 {{ proofRect.w }}×{{ proofRect.h }}，裁切起点 ({{ proofRect.x }}, {{ proofRect.y }})
          </text>
        </g>
      </g>
    </svg>

    <div class="hud">
      <button @click="resetView">复位视图</button>
      <span>缩放 {{ (zoom * 100).toFixed(0) }}%</span>
      <span v-if="ed.repeat.rule === 'half'">奇数行错半格实际长度 {{ halfShift }}（不随缩放变）</span>
    </div>

    <div v-if="tileSource" class="source-card">
      <div><b>第 ({{ tileSource.col }}, {{ tileSource.row }}) 片</b> · {{ tileSource.flipText }}</div>
      <div class="src-note">
        整片来自单元 0..{{ S }} 区域；{{ tileSource.flipped ? '翻面后轴反向' : '与单元同向' }}，
        回单元改任一点，本片与其他片同步更新。
      </div>
      <button @click="ed.selectedTile.value = null">取消选择</button>
    </div>
  </div>
</template>

<style scoped>
.preview-wrap {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 420px;
  overflow: hidden;
  border-radius: 8px;
  background: #f6f4ee;
}
.preview {
  width: 100%;
  height: 100%;
  display: block;
  touch-action: none;
}
.tile-shape {
  stroke-linejoin: round;
  stroke-linecap: round;
  pointer-events: auto;
}
.tile-shape.dim {
  opacity: 0.35;
}
.hit {
  cursor: pointer;
}
.hud {
  position: absolute;
  left: 10px;
  bottom: 10px;
  display: flex;
  gap: 10px;
  align-items: center;
  background: rgba(255, 255, 255, 0.88);
  border: 1px solid #d8d2c4;
  border-radius: 6px;
  padding: 5px 10px;
  font-size: 12px;
}
.hud button {
  padding: 2px 8px;
}
.source-card {
  position: absolute;
  right: 10px;
  top: 10px;
  width: 260px;
  background: rgba(255, 255, 255, 0.94);
  border: 1px solid #1f5fa8;
  border-radius: 6px;
  padding: 8px 10px;
  font-size: 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.src-note {
  color: #5c564a;
  line-height: 1.5;
}
</style>
