<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import {
  EDGE_MAP,
  NOTCHES,
  NOTCHES_BY_EDGE,
  PAIRING_MAP,
  PIECES,
  PIECE_MAP,
  POINT_DEF_MAP,
  SIZE_META,
  SIZE_ORDER,
  TRIAL_COLOR,
} from '../pattern/catalog'
import { catmullRomSegments, edgePathD, clamp } from '../pattern/geometry'
import { buildTrial, computeSizeDiff, evaluatePair, notchGeometry } from '../pattern/check'
import { store, commitPointDrag, focusCanvasNotch } from '../store'
import type { PieceDef, Pt as PtType, SizeId } from '../pattern/types'

const r1 = (v: number): string => (Math.round(v * 10) / 10).toString()

/** 点 id -> 所属裁片 id（改动 ghost 按裁片显隐用） */
const POINT_PIECE: Record<string, string> = Object.fromEntries(
  Object.entries(POINT_DEF_MAP).map(([id, meta]) => [id, meta.piece.id]),
)

const stageEl = ref<HTMLDivElement | null>(null)
const svgEl = ref<SVGSVGElement | null>(null)
const stageSize = reactive({ w: 900, h: 640 })
const legendOpen = ref(true)

// view.k = 屏幕像素 / 模型厘米；view.x/y 为 SVG 像素平移
const view = reactive({ x: 80, y: 60, k: 7 })
/** 1 屏幕像素对应多少模型厘米，用来把标记/字号做成恒定屏幕大小 */
const u = computed(() => 1 / view.k)

const editMode = computed(() => store.editEnabled)

// ---------------------------------------------------------------------------
// 视图适配 / 缩放 / 平移
// ---------------------------------------------------------------------------
function modelBBoxForVisible(): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  const consider = (p: PtType, ox: number, oy: number) => {
    minX = Math.min(minX, p.x + ox)
    minY = Math.min(minY, p.y + oy)
    maxX = Math.max(maxX, p.x + ox)
    maxY = Math.max(maxY, p.y + oy)
  }
  for (const piece of PIECES) {
    if (!store.visiblePieces[piece.id]) continue
    for (const sid of SIZE_ORDER) {
      if (!store.visibleSizes[sid]) continue
      const pts = store.dataset[sid].points
      for (const pid of piece.points) consider(pts[pid.id], piece.offset.x, piece.offset.y)
    }
  }
  if (!isFinite(minX)) return { minX: 0, minY: 0, maxX: 100, maxY: 60 }
  return { minX, minY, maxX, maxY }
}

function fitView(): void {
  const bb = modelBBoxForVisible()
  const bw = Math.max(10, bb.maxX - bb.minX)
  const bh = Math.max(10, bb.maxY - bb.minY)
  const k = clamp(Math.min((stageSize.w - 110) / bw, (stageSize.h - 90) / bh), 1.4, 26)
  view.k = k
  view.x = stageSize.w / 2 - ((bb.minX + bb.maxX) / 2) * k
  view.y = stageSize.h / 2 - ((bb.minY + bb.maxY) / 2) * k
}

function zoomAt(cx: number, cy: number, factor: number): void {
  cancelFly()
  const k2 = clamp(view.k * factor, 1.4, 42)
  const ratio = k2 / view.k
  view.x = cx - (cx - view.x) * ratio
  view.y = cy - (cy - view.y) * ratio
  view.k = k2
}

function zoomButton(factor: number): void {
  zoomAt(stageSize.w / 2, stageSize.h / 2, factor)
}

function onWheel(e: WheelEvent): void {
  e.preventDefault()
  const rect = svgEl.value?.getBoundingClientRect()
  if (!rect) return
  zoomAt(e.clientX - rect.left, e.clientY - rect.top, Math.exp(-e.deltaY * 0.0014))
}

// 镜头飞行动画（缺口定位）
let flyRaf = 0
function cancelFly(): void {
  if (flyRaf) cancelAnimationFrame(flyRaf)
  flyRaf = 0
}
function flyTo(target: { x: number; y: number; k: number }): void {
  cancelFly()
  const start = { x: view.x, y: view.y, k: view.k }
  const t0 = performance.now()
  const dur = 460
  const step = (now: number) => {
    const t = Math.min(1, (now - t0) / dur)
    const e = 1 - Math.pow(1 - t, 3)
    view.x = start.x + (target.x - start.x) * e
    view.y = start.y + (target.y - start.y) * e
    view.k = start.k + (target.k - start.k) * e
    if (t < 1) flyRaf = requestAnimationFrame(step)
  }
  flyRaf = requestAnimationFrame(step)
}

watch(
  () => store.focus?.nonce,
  () => {
    const f = store.focus
    if (!f || f.source !== 'locate') return
    const pairing = PAIRING_MAP[f.pairId]
    if (!pairing) return
    // 确保两块裁片都在画面里
    store.visiblePieces[PIECE_MAP[EDGE_MAP[pairing.a].piece].id] = true
    store.visiblePieces[PIECE_MAP[EDGE_MAP[pairing.b].piece].id] = true
    const size = store.dataset[store.activeSize]
    const na = NOTCHES_BY_EDGE[pairing.a].find((n) => n.matchKey === f.notchKey)
    const nb = NOTCHES_BY_EDGE[pairing.b].find((n) => n.matchKey === f.notchKey)
    if (!na || !nb) return
    const ga = notchGeometry(na.id, size.points, size.notchF)
    const gb = notchGeometry(nb.id, size.points, size.notchF)
    const pa = { x: ga.p.x + PIECE_MAP[EDGE_MAP[pairing.a].piece].offset.x, y: ga.p.y + PIECE_MAP[EDGE_MAP[pairing.a].piece].offset.y }
    const pb = { x: gb.p.x + PIECE_MAP[EDGE_MAP[pairing.b].piece].offset.x, y: gb.p.y + PIECE_MAP[EDGE_MAP[pairing.b].piece].offset.y }
    const cx = (pa.x + pb.x) / 2
    const cy = (pa.y + pb.y) / 2
    const spanX = Math.abs(pa.x - pb.x)
    const spanY = Math.abs(pa.y - pb.y)
    const kTarget = clamp(
      Math.min((stageSize.w - 150) / Math.max(spanX + 12, 16), (stageSize.h - 170) / Math.max(spanY + 12, 16), 11),
      2.2,
      12,
    )
    flyTo({ x: stageSize.w / 2 - cx * kTarget, y: stageSize.h / 2 - cy * kTarget, k: kTarget })
  },
)

// ---------------------------------------------------------------------------
// 指针交互：背景平移 / 定位点拖拽 / 缺口点击
// ---------------------------------------------------------------------------
type DragState =
  | { kind: 'pan'; sx: number; sy: number; vx: number; vy: number }
  | { kind: 'point'; size: SizeId; id: string; before: PtType }
  | null
const drag = ref<DragState>(null)

function svgPoint(e: PointerEvent | WheelEvent): PtType {
  const rect = svgEl.value!.getBoundingClientRect()
  return { x: e.clientX - rect.left, y: e.clientY - rect.top }
}

function toModel(p: PtType): PtType {
  return { x: (p.x - view.x) / view.k, y: (p.y - view.y) / view.k }
}

function startPan(e: PointerEvent): void {
  if (e.button !== 0) return
  cancelFly()
  const p = svgPoint(e)
  drag.value = { kind: 'pan', sx: p.x, sy: p.y, vx: view.x, vy: view.y }
}

function startPointDrag(e: PointerEvent, sizeId: SizeId, pointId: string): void {
  if (!store.editEnabled || e.button !== 0) return
  e.stopPropagation()
  e.preventDefault()
  cancelFly()
  store.selectedPoint = { size: sizeId, pointId }
  drag.value = { kind: 'point', size: sizeId, id: pointId, before: { ...store.dataset[sizeId].points[pointId] } }
}

function onNotchClick(e: PointerEvent, notchId: string): void {
  e.stopPropagation()
  const n = NOTCHES.find((x) => x.id === notchId)!
  const pairing = Object.values(PAIRING_MAP).find((p) => p.a === n.edge || p.b === n.edge)
  if (!pairing) return
  focusCanvasNotch(pairing.id, n.matchKey)
}

function onPointerMove(e: PointerEvent): void {
  const d = drag.value
  if (!d) return
  const p = svgPoint(e)
  if (d.kind === 'pan') {
    view.x = d.vx + (p.x - d.sx)
    view.y = d.vy + (p.y - d.sy)
  } else {
    const m = toModel(p)
    const rounded = { x: Math.round(m.x * 100) / 100, y: Math.round(m.y * 100) / 100 }
    store.dataset[d.size].points[d.id] = rounded
  }
}

function onPointerUp(): void {
  const d = drag.value
  if (d && d.kind === 'point') commitPointDrag(d.size, d.id, d.before)
  drag.value = null
}

// ---------------------------------------------------------------------------
// 裁片筛选
// ---------------------------------------------------------------------------
const filterValue = computed<'all' | PieceDef['id']>(() => {
  const on = (Object.keys(store.visiblePieces) as PieceDef['id'][]).filter((k) => store.visiblePieces[k])
  if (on.length === 3) return 'all'
  return on.length === 1 ? on[0] : 'all'
})

function applyPieceFilter(id: 'all' | PieceDef['id']): void {
  for (const k of Object.keys(store.visiblePieces) as PieceDef['id'][]) store.visiblePieces[k] = id === 'all' || k === id
  requestAnimationFrame(() => fitView())
}

// ---------------------------------------------------------------------------
// 渲染数据派生
// ---------------------------------------------------------------------------
const activeReport = computed(() =>
  evaluatePair(store.selectedPairId, store.dataset[store.activeSize].points, store.dataset[store.activeSize].notchF, store.thresholds),
)

const pairColor = computed(() => {
  const r = activeReport.value
  if (r.overall === 'error') return '#dc2626'
  if (r.overall === 'reserve') return '#d97706'
  return '#15803d'
})

const focusStatus = computed(() => {
  const f = store.focus
  if (!f) return null
  const st = activeReport.value.stations.find((s) => s.key === f.notchKey)
  return st?.status ?? null
})

const diff = computed(() => computeSizeDiff(store.dataset[store.activeSize]))

const trialResult = computed(() =>
  store.trial.enabled
    ? buildTrial(store.dataset[store.trial.from], store.dataset[store.trial.to], store.trial)
    : null,
)

function outlineD(piece: PieceDef, points: Record<string, PtType>): string {
  let d = ''
  piece.outline.forEach((ref, idx) => {
    const edge = EDGE_MAP[ref.edge]
    let anchors = edge.anchors.map((id) => points[id])
    if (ref.reverse) anchors = [...anchors].reverse()
    if (idx === 0) d += `M ${r1(anchors[0].x)} ${r1(anchors[0].y)} `
    if (!edge.smooth) {
      for (const p of anchors.slice(1)) d += `L ${r1(p.x)} ${r1(p.y)} `
    } else {
      for (const s of catmullRomSegments(anchors)) {
        d += `C ${r1(s.c1.x)} ${r1(s.c1.y)} ${r1(s.c2.x)} ${r1(s.c2.y)} ${r1(s.p1.x)} ${r1(s.p1.y)} `
      }
    }
  })
  return d + 'Z'
}

function edgeD(edgeId: string, points: Record<string, PtType>): string {
  const edge = EDGE_MAP[edgeId]
  return edgePathD(edge.anchors.map((id) => points[id]), edge.smooth)
}

function notchPos(notchId: string, sizeId: SizeId): ReturnType<typeof notchGeometry> {
  const sd = store.dataset[sizeId]
  return notchGeometry(notchId, sd.points, sd.notchF)
}

function labelOffsetDir(notchId: string, pieceId: PieceDef['id'], p: PtType): PtType {
  const piece = PIECE_MAP[pieceId]
  const geo = notchPos(notchId, store.activeSize)
  // 裁片几何重心，用于把缺口文字放到远离片内的一侧
  let cx = 0
  let cy = 0
  for (const pd of piece.points) {
    const q = store.dataset[store.activeSize].points[pd.id]
    cx += q.x
    cy += q.y
  }
  cx /= piece.points.length
  cy /= piece.points.length
  const toward = { x: cx - p.x, y: cy - p.y }
  const dot = geo.normal.x * toward.x + geo.normal.y * toward.y
  const dir = dot > 0 ? { x: -geo.normal.x, y: -geo.normal.y } : geo.normal
  return dir
}

const gridLines = computed(() => {
  const lines: { x1: number; y1: number; x2: number; y2: number; major: boolean }[] = []
  for (let x = -10; x <= 130; x += 5) lines.push({ x1: x, y1: -8, x2: x, y2: 72, major: x % 10 === 0 })
  for (let y = -5; y <= 70; y += 5) lines.push({ x1: -10, y1: y, x2: 130, y2: y, major: y % 10 === 0 })
  return lines
})

const scaleBarWidth = computed(() => 10 * view.k)

// 生命周期
let ro: ResizeObserver | null = null
onMounted(() => {
  const el = stageEl.value!
  stageSize.w = el.clientWidth
  stageSize.h = el.clientHeight
  ro = new ResizeObserver((entries) => {
    const r = entries[0].contentRect
    stageSize.w = r.width
    stageSize.h = r.height
  })
  ro.observe(el)
  svgEl.value?.addEventListener('wheel', onWheel, { passive: false })
  // 初次适应（等一帧确保布局完成）
  requestAnimationFrame(() => fitView())
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', onPointerUp)
})

onBeforeUnmount(() => {
  ro?.disconnect()
  svgEl.value?.removeEventListener('wheel', onWheel)
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('pointerup', onPointerUp)
  cancelFly()
})
</script>

<template>
  <section class="canvas-card">
    <div class="canvas-toolbar">
      <div class="toolbar-group" role="group" aria-label="裁片筛选">
        <button :class="{ active: filterValue === 'all' }" @click="applyPieceFilter('all')">全部裁片</button>
        <button
          v-for="p in PIECES"
          :key="p.id"
          :class="{ active: filterValue === p.id }"
          @click="applyPieceFilter(p.id)"
        >
          {{ p.label }}
        </button>
      </div>

      <div class="toolbar-divider" />

      <label class="tool-toggle" title="开启后可直接拖动当前号型的轮廓定位点">
        <input type="checkbox" v-model="store.editEnabled" />
        拖拽修正
      </label>
      <label class="tool-toggle">
        <input type="checkbox" v-model="store.showPointLabels" />
        点标签
      </label>
      <label class="tool-toggle" :title="store.showPointLabels ? '开启后显示全部定位点名称；关闭则只显示缝边端点/选中点' : '请先开启点标签'">
        <input type="checkbox" v-model="store.showAllPointLabels" :disabled="!store.showPointLabels" />
        全部点名
      </label>
      <label class="tool-toggle">
        <input type="checkbox" v-model="store.showNotchLabels" />
        缺口标签
      </label>

      <div class="zoom-group">
        <button title="缩小" @click="zoomButton(1 / 1.25)">−</button>
        <button class="fit-btn" title="适应窗口" @click="fitView()">适应</button>
        <button title="放大" @click="zoomButton(1.25)">+</button>
      </div>
    </div>

    <div ref="stageEl" class="canvas-stage">
      <svg ref="svgEl" class="pattern-svg" @pointerdown="startPan">
        <!-- 屏幕坐标背景（接收平移） -->
        <rect x="0" y="0" :width="stageSize.w" :height="stageSize.h" fill="transparent" />

        <g :transform="`translate(${view.x} ${view.y}) scale(${view.k})`">
          <!-- 厘米网格 -->
          <g pointer-events="none">
            <line
              v-for="(ln, i) in gridLines"
              :key="'g' + i"
              :x1="ln.x1"
              :y1="ln.y1"
              :x2="ln.x2"
              :y2="ln.y2"
              :stroke="ln.major ? '#ddd4bd' : '#e9e2d0'"
              :stroke-width="ln.major ? 0.08 : 0.05"
            />
          </g>

          <!-- 各裁片 -->
          <g v-for="piece in PIECES" :key="piece.id" v-show="store.visiblePieces[piece.id]" :transform="`translate(${piece.offset.x} ${piece.offset.y})`">
            <!-- 三个号型的填充与轮廓 -->
            <template v-for="sid in SIZE_ORDER" :key="sid">
              <g v-show="store.visibleSizes[sid]">
                <path
                  class="piece-fill"
                  :d="outlineD(piece, store.dataset[sid].points)"
                  :fill="SIZE_META[sid].color"
                  :fill-opacity="sid === store.activeSize ? 0.075 : 0.04"
                />
                <path
                  v-for="e in piece.edges"
                  :key="e.id"
                  class="edge-path"
                  :d="edgeD(e.id, store.dataset[sid].points)"
                  :stroke="SIZE_META[sid].color"
                  :stroke-width="(sid === store.activeSize ? 2.5 : 1.7) / view.k"
                  :stroke-opacity="sid === store.activeSize ? 0.95 : 0.7"
                />
              </g>
            </template>

            <!-- 试算号插值叠图（不写回基础数据） -->
            <g v-if="trialResult" pointer-events="none">
              <path
                v-for="e in piece.edges"
                :key="'trial-' + e.id"
                class="edge-path"
                :d="edgeD(e.id, trialResult.points)"
                :stroke="TRIAL_COLOR"
                :stroke-width="2 / view.k"
                :stroke-dasharray="(7 / view.k) + ' ' + (5 / view.k)"
                fill="none"
                opacity="0.95"
              />
              <circle
                v-for="pd in piece.points"
                :key="'trialpt-' + pd.id"
                :cx="trialResult.points[pd.id].x"
                :cy="trialResult.points[pd.id].y"
                :r="2.6 / view.k"
                :fill="TRIAL_COLOR"
                opacity="0.8"
              />
            </g>

            <!-- 改动对照：原始位置 ghost + 受影响边高亮 -->
            <g v-if="store.showDiffHighlight && diff.hasChanges && store.activeSize === store.activeSize">
              <path
                v-for="ec in diff.edgeChanges"
                :key="'diffedge-' + ec.edgeId"
                v-show="PIECE_MAP[EDGE_MAP[ec.edgeId].piece].id === piece.id"
                class="edge-path diff-edge"
                :d="edgeD(ec.edgeId, store.dataset[store.activeSize].points)"
                stroke="#d97706"
                :stroke-width="3.4 / view.k"
                :stroke-dasharray="(7 / view.k) + ' ' + (4 / view.k)"
                opacity="0.9"
                pointer-events="none"
              />
              <rect
                v-for="pc in diff.pointChanges"
                :key="'ghost-' + pc.pointId"
                v-show="POINT_PIECE[pc.pointId] === piece.id"
                :x="pc.from.x - 3.2 / view.k"
                :y="pc.from.y - 3.2 / view.k"
                :width="6.4 / view.k"
                :height="6.4 / view.k"
                fill="none"
                stroke="#d97706"
                :stroke-width="1.6 / view.k"
                :stroke-dasharray="(3 / view.k) + ' ' + (2 / view.k)"
                pointer-events="none"
              />
            </g>

            <!-- 当前选中配对缝边的状态高亮（针对当前操作号型） -->
            <g pointer-events="none">
              <template v-for="eid in [store.selectedPairId ? PAIRING_MAP[store.selectedPairId]?.a : null, PAIRING_MAP[store.selectedPairId]?.b]" :key="'sel-' + eid">
                <template v-if="eid && EDGE_MAP[eid] && EDGE_MAP[eid].piece === piece.id && store.visibleSizes[store.activeSize]">
                  <path :d="edgeD(eid, store.dataset[store.activeSize].points)" class="edge-path" :stroke="pairColor" :stroke-width="8 / view.k" opacity="0.16" />
                  <path :d="edgeD(eid, store.dataset[store.activeSize].points)" class="edge-path" :stroke="pairColor" :stroke-width="3.6 / view.k" opacity="0.95" />
                </template>
              </template>
            </g>

            <!-- 缺口：三个号型各画一套 -->
            <template v-for="sid in SIZE_ORDER" :key="'notch-layer-' + sid">
              <g v-show="store.visibleSizes[sid]">
                <template v-for="n in NOTCHES" :key="n.id + '-' + sid">
                  <template v-if="EDGE_MAP[n.edge].piece === piece.id">
                    <template v-for="geo in [notchPos(n.id, sid)]" :key="n.id + '-g'">
                      <line
                        :x1="geo.p.x - geo.normal.x * (5.5 / view.k)"
                        :y1="geo.p.y - geo.normal.y * (5.5 / view.k)"
                        :x2="geo.p.x + geo.normal.x * (5.5 / view.k)"
                        :y2="geo.p.y + geo.normal.y * (5.5 / view.k)"
                        :stroke="SIZE_META[sid].color"
                        :stroke-width="2.4 / view.k"
                        stroke-linecap="round"
                        pointer-events="none"
                      />
                      <path
                        :d="`M ${r1(geo.p.x)} ${r1(geo.p.y - 4.2 / view.k)} L ${r1(geo.p.x + 3.4 / view.k)} ${r1(geo.p.y)} L ${r1(geo.p.x)} ${r1(geo.p.y + 4.2 / view.k)} L ${r1(geo.p.x - 3.4 / view.k)} ${r1(geo.p.y)} Z`"
                        fill="#fdfcf8"
                        :stroke="SIZE_META[sid].color"
                        :stroke-width="1.5 / view.k"
                        pointer-events="none"
                      />
                      <!-- 点击热区 -->
                      <circle
                        :cx="geo.p.x"
                        :cy="geo.p.y"
                        :r="11 / view.k"
                        class="notch-hit"
                        @pointerdown="onNotchClick($event, n.id)"
                      />
                      <!-- 定位脉冲（当前焦点缺口，仅当前号型） -->
                      <template v-if="store.focus && store.focus.notchKey === n.matchKey && sid === store.activeSize">
                        <circle
                          :cx="geo.p.x"
                          :cy="geo.p.y"
                          :r="9 / view.k"
                          fill="none"
                          :stroke="focusStatus === 'mismatch' ? '#dc2626' : pairColor"
                          :stroke-width="2.2 / view.k"
                          class="focus-ring"
                        />
                        <circle
                          :cx="geo.p.x"
                          :cy="geo.p.y"
                          :r="10 / view.k"
                          fill="none"
                          :stroke="focusStatus === 'mismatch' ? '#dc2626' : pairColor"
                          :stroke-width="1.8 / view.k"
                          pointer-events="none"
                        />
                      </template>
                      <!-- 缺口文字标签（当前号型） -->
                      <text
                        v-if="store.showNotchLabels && sid === store.activeSize"
                        :x="geo.p.x + labelOffsetDir(n.id, piece.id, geo.p).x * (13 / view.k)"
                        :y="geo.p.y + labelOffsetDir(n.id, piece.id, geo.p).y * (13 / view.k) + 4 / view.k"
                        :font-size="11 / view.k"
                        font-weight="700"
                        fill="#334155"
                        stroke="#fdfcf8"
                        :stroke-width="3.2 / view.k"
                        paint-order="stroke"
                        text-anchor="middle"
                        pointer-events="none"
                      >{{ n.label }}</text>
                    </template>
                  </template>
                </template>
              </g>
            </template>

            <!-- 轮廓定位点：三个号型的标记 + 当前号型的拖拽热区/标签 -->
            <template v-for="sid in SIZE_ORDER" :key="'pt-layer-' + sid">
              <g v-show="store.visibleSizes[sid]">
                <template v-for="pd in piece.points" :key="pd.id">
                  <circle
                    :cx="store.dataset[sid].points[pd.id].x"
                    :cy="store.dataset[sid].points[pd.id].y"
                    :r="(sid === store.activeSize ? 4.6 : 3.2) / view.k"
                    fill="#fdfcf8"
                    :stroke="SIZE_META[sid].color"
                    :stroke-width="(sid === store.activeSize ? 2 : 1.5) / view.k"
                    pointer-events="none"
                  />
                  <circle
                    v-if="sid === store.activeSize"
                    :cx="store.dataset[sid].points[pd.id].x"
                    :cy="store.dataset[sid].points[pd.id].y"
                    :r="11 / view.k"
                    class="point-hit"
                    @pointerdown="startPointDrag($event, sid, pd.id)"
                  />
                  <circle
                    v-if="store.selectedPoint && store.selectedPoint.size === sid && store.selectedPoint.pointId === pd.id"
                    :cx="store.dataset[sid].points[pd.id].x"
                    :cy="store.dataset[sid].points[pd.id].y"
                    :r="8 / view.k"
                    fill="none"
                    stroke="#22303c"
                    :stroke-width="1.8 / view.k"
                    pointer-events="none"
                  />
                  <text
                    v-if="store.showPointLabels && sid === store.activeSize && (store.showAllPointLabels || pd.role === 'endpoint' || store.selectedPoint?.pointId === pd.id)"
                    :x="store.dataset[sid].points[pd.id].x"
                    :y="store.dataset[sid].points[pd.id].y - 10 / view.k"
                    :font-size="10.5 / view.k"
                    :font-weight="store.selectedPoint?.pointId === pd.id ? 800 : 600"
                    :fill="store.selectedPoint?.pointId === pd.id ? '#22303c' : '#64748b'"
                    stroke="#fdfcf8"
                    :stroke-width="3 / view.k"
                    paint-order="stroke"
                    text-anchor="middle"
                    pointer-events="none"
                  >{{ pd.label }}</text>
                </template>
              </g>
            </template>

            <!-- 裁片名称牌 -->
            <text
              :x="0"
              :y="-3.2 / view.k - 2"
              :font-size="15 / view.k"
              font-weight="800"
              :fill="piece.id === 'sleeve' ? '#475569' : '#334155'"
              :stroke="'#f8f5ec'"
              :stroke-width="4 / view.k"
              paint-order="stroke"
              pointer-events="none"
            >{{ piece.label }}（{{ piece.short }}）</text>
          </g>
        </g>
      </svg>

      <!-- 图例 / 号型叠看开关（可折叠，避免遮挡裁片） -->
      <div class="legend-pop" :class="{ 'legend-collapsed': !legendOpen }">
        <button class="legend-head" @click="legendOpen = !legendOpen" :aria-expanded="legendOpen">
          <span>🎨 图层与图例</span>
          <span class="legend-chev" :class="{ open: legendOpen }">▾</span>
        </button>
        <div v-show="legendOpen">
          <div class="legend-title">号型叠看（点击显隐）</div>
          <label v-for="sid in SIZE_ORDER" :key="'lg-' + sid" class="legend-row">
            <input type="checkbox" :checked="store.visibleSizes[sid]" @change="store.visibleSizes[sid] = ($event.target as HTMLInputElement).checked" />
            <span class="legend-swatch" :style="{ borderTopColor: SIZE_META[sid].color }" />
            {{ SIZE_META[sid].name }} · {{ SIZE_META[sid].code }}
          </label>
          <label class="legend-row">
            <input type="checkbox" :checked="store.trial.enabled" @change="store.trial.enabled = ($event.target as HTMLInputElement).checked" />
            <span class="legend-swatch dashed" :style="{ borderTopColor: TRIAL_COLOR }" />
            试算号（插值，不改基础数据）
          </label>
          <div class="legend-sep" />
          <div class="legend-row" style="cursor: default">
            <svg class="legend-mark" viewBox="0 0 12 12"><circle cx="6" cy="6" r="4" fill="#fdfcf8" stroke="#2563eb" stroke-width="2" /></svg>
            轮廓定位点（当前号可拖拽）
          </div>
          <div class="legend-row" style="cursor: default">
            <svg class="legend-mark" viewBox="0 0 12 12">
              <line x1="1" y1="6" x2="11" y2="6" stroke="#22303c" stroke-width="2.2" stroke-linecap="round" />
            </svg>
            对齐缺口（短划+菱形）
          </div>
          <div class="legend-row" style="cursor: default">
            <svg class="legend-mark" viewBox="0 0 12 12">
              <circle cx="6" cy="6" r="4.5" fill="none" stroke="#dc2626" stroke-width="2" />
            </svg>
            红色脉冲＝第一处错位定位
          </div>
        </div>
      </div>

      <div class="canvas-hint">
        滚轮缩放 · 拖空白平移 · 拖当前号型圆点修正定位 · 点缺口可选中缝边
      </div>

      <div class="scale-bar" :title="`模型长度按 cm 计算，缩放只改变显示（当前 1cm ≈ ${view.k.toFixed(1)} px）`">
        <div class="bar" :style="{ width: scaleBarWidth + 'px' }" />
        <span>10 cm（模型尺寸）</span>
      </div>
    </div>
  </section>
</template>

<style scoped>
.pattern-svg {
  background:
    radial-gradient(circle at 30% 20%, rgba(255, 255, 255, 0.6), transparent 60%),
    #f8f5ec;
}
</style>
