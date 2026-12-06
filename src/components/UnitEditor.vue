<script setup lang="ts">
// 单元编辑器：编形状、拖顶点、临时查看与相邻件的接缝
import { computed, ref } from 'vue'
import type { Pt, Shape, TileRef } from '../types'
import { useEditor } from '../store'
import { pathD, withAlpha } from '../render'
import { tilesForRect } from '../geometry'
import { UNIT_SIZE } from '../presets'

const ed = useEditor()
const S = UNIT_SIZE
const svgEl = ref<SVGSVGElement | null>(null)

// ---- 指针坐标换算 ----
function toUnit(evt: PointerEvent | MouseEvent): Pt {
  const svg = svgEl.value!
  const ctm = svg.getScreenCTM()
  const p = new DOMPoint(evt.clientX, evt.clientY).matrixTransform(ctm!.inverse())
  return { x: p.x, y: p.y }
}

// ---- 绘制中的临时状态 ----
const working = ref<Shape | null>(null)
const tempPt = ref<Pt | null>(null)
const rectDrag = ref<{ start: Pt; cur: Pt } | null>(null)
const dragVertex = ref<{ shapeId: string; index: number } | null>(null)

const ghostTiles = computed<TileRef[]>(() => {
  if (!ed.showAdjacency.value) return []
  const r = ed.repeat
  return tilesForRect(r, -r.pitchX, -r.pitchY, S + r.pitchX, S + r.pitchY).filter(
    (t) => !(t.col === 0 && t.row === 0),
  )
})

function onBackgroundDown(evt: PointerEvent) {
  const tool = ed.tool.value
  if (tool === 'select') {
    ed.selectShape(null)
    return
  }
  const p = toUnit(evt)
  if (tool === 'rect') {
    rectDrag.value = { start: p, cur: p }
    ;(evt.target as Element).setPointerCapture?.(evt.pointerId)
    return
  }
  if (!working.value) {
    working.value = ed.beginShape(tool === 'block', p)
  } else {
    ed.appendPoint(working.value, p)
  }
  tempPt.value = p
}

function onMove(evt: PointerEvent) {
  const p = toUnit(evt)
  if (rectDrag.value) {
    rectDrag.value.cur = p
    return
  }
  if (dragVertex.value) {
    ed.movePoint(dragVertex.value.shapeId, dragVertex.value.index, p)
    return
  }
  if (working.value) tempPt.value = p
}

function onUp() {
  if (rectDrag.value) {
    const { start, cur } = rectDrag.value
    if (Math.hypot(cur.x - start.x, cur.y - start.y) > 4) {
      const sh = ed.beginShape(true, start)
      ed.appendPoint(sh, { x: cur.x, y: start.y })
      ed.appendPoint(sh, cur)
      ed.appendPoint(sh, { x: start.x, y: cur.y })
    }
    rectDrag.value = null
  }
  dragVertex.value = null
}

function onDblClick() {
  if (working.value) {
    // dblclick 的第二次点击会多落一个点，撤掉
    const min = working.value.closed ? 3 : 2
    if (working.value.points.length > min) working.value.points.pop()
    working.value = null
    tempPt.value = null
  }
}

function startVertexDrag(evt: PointerEvent, shapeId: string, index: number) {
  evt.stopPropagation()
  ed.selectShape(shapeId)
  ed.selectedPoint.value = { shapeId, index }
  dragVertex.value = { shapeId, index }
  ;(evt.target as Element).setPointerCapture?.(evt.pointerId)
}

function selectShapeOnly(evt: MouseEvent, id: string) {
  evt.stopPropagation()
  ed.selectShape(id)
}

function cancelWorking() {
  if (working.value) ed.removeShape(working.value.id)
  working.value = null
  tempPt.value = null
  rectDrag.value = null
}

function onKey(evt: KeyboardEvent) {
  const tag = (evt.target as HTMLElement)?.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA') return
  if (evt.key === 'Escape') return cancelWorking()
  if (evt.key === 'Enter' && working.value) {
    working.value = null
    tempPt.value = null
    return
  }
  if (evt.key === 'Backspace' || evt.key === 'Delete') {
    const sp = ed.selectedPoint.value
    if (sp) {
      evt.preventDefault()
      ed.deletePoint(sp.shapeId, sp.index)
    } else if (ed.selectedShapeId.value) {
      evt.preventDefault()
      ed.removeShape(ed.selectedShapeId.value)
    }
  }
}
window.addEventListener('keydown', onKey)

const previewPts = computed<Pt[] | null>(() => {
  if (!working.value || !tempPt.value) return null
  return [...working.value.points, tempPt.value]
})

const rectPts = computed<Pt[] | null>(() => {
  if (!rectDrag.value) return null
  const { start, cur } = rectDrag.value
  return [
    start,
    { x: cur.x, y: start.y },
    cur,
    { x: start.x, y: cur.y },
  ]
})

function edgeMarkerColor(info: { matched: boolean; corner: boolean }) {
  if (info.corner) return '#c07e2a'
  return info.matched ? '#2e8b57' : '#d23f31'
}
function isHi(edge: string, at: number) {
  const h = ed.highlightedEdge.value
  return !!h && h.edge === edge && Math.abs(h.at - at) < 1
}
</script>

<template>
  <div class="unit-editor">
    <div class="editor-head">
      <span class="title">单元编辑</span>
      <label class="adj">
        <input type="checkbox" v-model="ed.showAdjacency.value" />
        临时看相邻件接缝
      </label>
    </div>

    <svg
      ref="svgEl"
      class="board"
      :viewBox="`-6 -6 ${S + 12} ${S + 12}`"
      @pointerdown="onBackgroundDown"
      @pointermove="onMove"
      @pointerup="onUp"
      @dblclick="onDblClick"
    >
      <!-- 单元底 -->
      <rect x="0" y="0" :width="S" :height="S" fill="#fbfaf6" stroke="#9aa3ad" stroke-width="1" />
      <!-- 网格 -->
      <g stroke="#e3e0d8" stroke-width="0.5">
        <line v-for="i in 3" :key="'v' + i" :x1="(S / 4) * i" y1="0" :x2="(S / 4) * i" :y2="S" />
        <line v-for="i in 3" :key="'h' + i" :x1="0" :y1="(S / 4) * i" :x2="S" :y2="(S / 4) * i" />
      </g>

      <!-- 相邻件虚影 -->
      <g v-if="ed.showAdjacency.value" opacity="0.28">
        <rect
          v-for="t in ghostTiles"
          :key="`g${t.col},${t.row}`"
          :x="Math.min(t.x, t.x + t.sx * S)"
          :y="Math.min(t.y, t.y + t.sy * S)"
          :width="S"
          :height="S"
          fill="none"
          stroke="#8a6d3b"
          stroke-width="0.8"
          stroke-dasharray="4 3"
        />
        <template v-for="t in ghostTiles" :key="`gs${t.col},${t.row}`">
          <path
            v-for="sh in ed.unit.shapes"
            :key="sh.id + t.col + ',' + t.row"
            :d="(function () {
              const pts = sh.points.map((u) => ({ x: t.x + t.sx * u.x, y: t.y + t.sy * u.y }))
              return pathD(pts, sh.closed)
            })()"
            :fill="sh.fill ? withAlpha(sh.fill, 0.35) : 'none'"
            :stroke="sh.stroke"
            :stroke-width="sh.strokeWidth"
          />
        </template>
      </g>

      <!-- 本单元形状 -->
      <path
        v-for="sh in ed.unit.shapes"
        :key="sh.id"
        :d="pathD(sh.points, sh.closed)"
        :fill="sh.fill ?? 'none'"
        :stroke="sh.stroke"
        :stroke-width="sh.strokeWidth"
        :class="['shape', { selected: ed.selectedShapeId.value === sh.id, hover: ed.hoverShapeId.value === sh.id }]"
        @pointerdown="selectShapeOnly($event, sh.id)"
      />

      <!-- 绘制中的预览 -->
      <path
        v-if="previewPts"
        :d="pathD(previewPts, !!working?.closed)"
        fill="none"
        stroke="#7a8794"
        stroke-width="1.5"
        stroke-dasharray="5 4"
      />
      <path
        v-if="rectPts"
        :d="pathD(rectPts, true)"
        fill="rgba(61,126,174,0.18)"
        stroke="#7a8794"
        stroke-width="1.5"
        stroke-dasharray="5 4"
      />

      <!-- 顶点 -->
      <template v-if="ed.tool.value === 'select'">
        <template v-for="sh in ed.unit.shapes" :key="'h' + sh.id">
          <circle
            v-for="(p, i) in sh.points"
            :key="i"
            :cx="p.x"
            :cy="p.y"
            r="4.5"
            :class="['handle', { active: ed.selectedPoint.value?.shapeId === sh.id && ed.selectedPoint.value?.index === i }]"
            @pointerdown="startVertexDrag($event, sh.id, i)"
          />
        </template>
      </template>

      <!-- 接缝端点标记：绿=对上，红=漏接，橙=角落重复 -->
      <g v-if="ed.showAdjacency.value">
        <template v-for="(info, i) in ed.seamPairs.value" :key="'seam' + i">
          <circle
            :cx="info.edge === 'left' || info.edge === 'right' ? (info.edge === 'left' ? 0 : S) : info.at"
            :cy="info.edge === 'top' || info.edge === 'bottom' ? (info.edge === 'top' ? 0 : S) : info.at"
            :r="isHi(info.edge, info.at) ? 7 : 4.5"
            :fill="edgeMarkerColor(info)"
            stroke="#fff"
            stroke-width="1.2"
            class="seam-dot"
            @pointerdown.stop="ed.highlightedEdge.value = { edge: info.edge, at: info.at }"
          />
        </template>
      </g>

      <!-- 边名 -->
      <g class="edge-label" fill="#8a6d3b">
        <text :x="S / 2" :y="11" text-anchor="middle">上边</text>
        <text :x="S / 2" :y="S - 5" text-anchor="middle">下边</text>
        <text :transform="`rotate(-90 11 ${S / 2})`" :x="11" :y="S / 2" text-anchor="middle" dominant-baseline="middle">左边</text>
        <text :transform="`rotate(90 ${S - 11} ${S / 2})`" :x="S - 11" :y="S / 2" text-anchor="middle" dominant-baseline="middle">右边</text>
      </g>
    </svg>

    <p class="hint">
      <template v-if="ed.tool.value === 'line'">单击落折点，双击/回车收笔，Esc 弃画</template>
      <template v-else-if="ed.tool.value === 'block'">单击落角点（至少 3 个），双击闭合，Esc 弃画</template>
      <template v-else-if="ed.tool.value === 'rect'">按住拖出矩形色块</template>
      <template v-else>点形状选中，拖圆点改点；Delete 删点/删形状</template>
    </p>
  </div>
</template>

<style scoped>
.unit-editor {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.editor-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.title {
  font-weight: 600;
}
.adj {
  font-size: 12px;
  color: #6b5d44;
  display: flex;
  gap: 4px;
  align-items: center;
}
.board {
  width: 100%;
  aspect-ratio: 1;
  background: #f3f0e8;
  border-radius: 6px;
  touch-action: none;
  user-select: none;
}
.shape {
  stroke-linejoin: round;
  stroke-linecap: round;
  cursor: pointer;
}
.shape.selected {
  filter: drop-shadow(0 0 3px rgba(46, 109, 164, 0.9));
}
.shape.hover {
  filter: drop-shadow(0 0 4px rgba(210, 63, 49, 0.9));
}
.handle {
  fill: #fff;
  stroke: #2e6da4;
  stroke-width: 1.6;
  cursor: grab;
}
.handle.active {
  fill: #2e6da4;
}
.seam-dot {
  cursor: pointer;
}
.edge-label {
  font-size: 9px;
}
.hint {
  margin: 0;
  font-size: 12px;
  color: #7a7264;
}
</style>
