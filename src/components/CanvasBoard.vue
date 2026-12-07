<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  board,
  beginGesture,
  endGesture,
  cancelGesture,
  movePoint,
  setHorizonY,
  setVPX,
  screenToWorld,
  zoomAtScreen,
  panBy,
  fitView,
  zoomCenter,
  setViewport,
  setTool,
  select,
  addLineEdge,
  showToast,
  type EndpointLoc,
} from '../core/store'
import { GROUPS, type Edge, type GroupId, type Pt, type Vec } from '../core/types'
import {
  diagnoseAll,
  extensionSegment,
  clamp,
  round1,
} from '../core/geometry'

const wrapRef = ref<HTMLDivElement | null>(null)
const svgRef = ref<SVGSVGElement | null>(null)
const size = ref({ w: 1100, h: 760 })

const hoverEdgeId = ref<string | null>(null)
const hoverPointId = ref<string | null>(null)
const snapMark = ref<Vec | null>(null)
const spaceDown = ref(false)

interface DragState {
  kind: 'point' | 'horizon' | 'vp' | 'pan'
  pointerId: number
  id?: string
  g?: GroupId
  lastClientX: number
  lastClientY: number
  startClientX: number
  startClientY: number
  deselectOnClick?: boolean
}
const drag = ref<DragState | null>(null)

const pointers = new Map<number, { x: number; y: number }>()
const pinch = ref<{ dist: number; midX: number; midY: number } | null>(null)

const groupIds: GroupId[] = ['A', 'B']
const k = computed(() => board.view.k)
const paper = computed(() => board.doc.paper)
const worldTransform = computed(
  () => `translate(${board.view.ox} ${board.view.oy}) scale(${board.view.k})`,
)

const pointById = computed(() => new Map(board.doc.points.map((p) => [p.id, p])))
function pointOf(id: string): Pt | undefined {
  return pointById.value.get(id)
}

const checks = computed(() => diagnoseAll(board.doc))
const checkMap = computed(() => new Map(checks.value.map((c) => [c.edge.id, c])))

const originalEdges = computed(() => {
  const map = new Map(board.original.points.map((p) => [p.id, p]))
  return board.original.edges
    .map((e) => ({ e, pa: map.get(e.a), pb: map.get(e.b) }))
    .filter((x): x is { e: Edge; pa: Pt; pb: Pt } => !!x.pa && !!x.pb)
})

interface ExtLine {
  key: string
  edgeId: string
  g: GroupId
  x1: number
  y1: number
  x2: number
  y2: number
}
const extensions = computed<Record<GroupId, ExtLine[]>>(() => {
  const out: Record<GroupId, ExtLine[]> = { A: [], B: [] }
  if (!board.showExtensions) return out
  for (const e of board.doc.edges) {
    if (!e.group || !board.groupOn[e.group]) continue
    const seg = extensionSegment(board.doc, e, 2600)
    if (!seg) continue
    out[e.group].push({
      key: `ext-${e.id}`,
      edgeId: e.id,
      g: e.group,
      x1: seg[0].x,
      y1: seg[0].y,
      x2: seg[1].x,
      y2: seg[1].y,
    })
  }
  return out
})

const errorMarks = computed(() => {
  const out: { key: string; g: GroupId; x: number; y: number }[] = []
  for (const c of checks.value) {
    if (!c.edge.group || !board.groupOn[c.edge.group]) continue
    if (c.angleError === null || c.angleError <= 1.2) continue
    if (c.horizonX === null) continue
    out.push({ key: `em-${c.edge.id}`, g: c.edge.group, x: c.horizonX, y: board.doc.horizonY })
  }
  return out
})

const vpWorld = computed(() =>
  groupIds.map((g) => ({
    g,
    meta: GROUPS[g],
    x: board.doc.vpX[g],
    y: board.doc.horizonY,
  })),
)

interface Badge {
  g: GroupId
  color: string
  bx: number
  by: number
  bw: number
  angleDeg: number
  label: string
}
function textWidth(s: string): number {
  let w = 0
  for (const ch of s) w += /[一-鿿]/.test(ch) ? 13 : 7.4
  return w
}
const vpBadges = computed<Badge[]>(() => {
  const out: Badge[] = []
  const W = size.value.w
  const H = size.value.h
  for (const g of groupIds) {
    const vx = board.doc.vpX[g]
    const hy = board.doc.horizonY
    const sx = vx * board.view.k + board.view.ox
    const sy = hy * board.view.k + board.view.oy
    if (sx >= 0 && sx <= W && sy >= 0 && sy <= H) continue
    const label = `VP-${g} · x=${round1(vx)} · 画外参照`
    const bw = Math.max(170, textWidth(label) + 46)
    const bx = clamp(sx, bw / 2 + 26, W - bw / 2 - 26)
    const by = clamp(sy, 58, H - 36)
    out.push({
      g,
      color: GROUPS[g].color,
      bx,
      by,
      bw,
      angleDeg: (Math.atan2(sy - by, sx - bx) * 180) / Math.PI,
      label,
    })
  }
  return out
})

const horizonBadge = computed(() => {
  const hy = board.doc.horizonY * board.view.k + board.view.oy
  if (hy >= 8 && hy <= size.value.h - 8) return null
  return {
    y: hy < 0 ? 30 : size.value.h - 30,
    text: `水平线 H · y=${round1(board.doc.horizonY)} 在视口外`,
  }
})

/** 当前需要显示可拖拽手柄的端点 */
const handles = computed<{ id: string; x: number; y: number; color: string }[]>(() => {
  const list: { id: string; x: number; y: number; color: string }[] = []
  const seen = new Set<string>()
  const add = (pid: string, color: string) => {
    const p = pointById.value.get(pid)
    if (!p || seen.has(pid)) return
    seen.add(pid)
    list.push({ id: pid, x: p.x, y: p.y, color })
  }
  const sel = board.selection
  if (sel?.kind === 'edge') {
    const e = board.doc.edges.find((x) => x.id === sel.id)
    if (e) {
      const color = e.group ? GROUPS[e.group].color : '#0f172a'
      add(e.a, color)
      add(e.b, color)
    }
  }
  if (sel?.kind === 'point') add(sel.id, '#0f172a')
  if (hoverEdgeId.value && hoverEdgeId.value !== sel?.id) {
    const e = board.doc.edges.find((x) => x.id === hoverEdgeId.value)
    if (e) {
      const color = e.group ? GROUPS[e.group].color : '#334155'
      add(e.a, color)
      add(e.b, color)
    }
  }
  return list
})

const selectedDiagnostic = computed(() => {
  const sel = board.selection
  if (sel?.kind !== 'edge') return null
  const c = checkMap.value.get(sel.id)
  if (!c || !c.edge.group || c.foot === null || c.vpDistance === null) return null
  return {
    g: c.edge.group,
    color: GROUPS[c.edge.group].color,
    vp: { x: board.doc.vpX[c.edge.group], y: board.doc.horizonY },
    foot: c.foot,
    distance: c.vpDistance,
    mid: { x: (c.foot.x + board.doc.vpX[c.edge.group]) / 2, y: (c.foot.y + board.doc.horizonY) / 2 },
  }
})

const lineDraftEnd = computed<Vec | null>(() => {
  if (board.tool !== 'line' || !board.lineFirst || !board.cursorWorld) return null
  const first = board.lineFirst
  if (first.pointId) {
    const p = pointById.value.get(first.pointId)
    if (p) return board.cursorWorld
  }
  return board.cursorWorld
})
const lineFirstPos = computed<Vec | null>(() => {
  const f = board.lineFirst
  if (!f) return null
  if (f.pointId) {
    const p = pointById.value.get(f.pointId)
    if (p) return { x: p.x, y: p.y }
  }
  return { x: f.x, y: f.y }
})

const cursorStyle = computed(() => {
  if (drag.value?.kind === 'pan') return 'grabbing'
  if (board.tool === 'pan') return 'grab'
  if (board.tool === 'line') return 'crosshair'
  if (hoverPointId.value) return 'pointer'
  return 'default'
})

function edgeClass(e: Edge): string {
  const cls: string[] = ['sketch-edge']
  if (board.selection?.kind === 'edge' && board.selection.id === e.id) cls.push('is-selected')
  if (hoverEdgeId.value === e.id) cls.push('is-hover')
  const c = checkMap.value.get(e.id)
  if (c && e.group && c.eligible && (c.status === 'bad-angle' || c.status === 'off')) {
    cls.push('is-mismatch')
  }
  return cls.join(' ')
}

// ---------- 坐标与命中 ----------

function localPoint(e: PointerEvent | WheelEvent): { sx: number; sy: number } {
  const r = svgRef.value!.getBoundingClientRect()
  return { sx: e.clientX - r.left, sy: e.clientY - r.top }
}

function pointSegDistance(p: Vec, a: Pt, b: Pt): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const L2 = dx * dx + dy * dy
  let t = L2 < 1e-9 ? 0 : ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2
  t = clamp(t, 0, 1)
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

function hitPoint(w: Vec): Pt | null {
  const tol = 9 / board.view.k
  let best: Pt | null = null
  let bd = tol
  for (const p of board.doc.points) {
    const d = Math.hypot(p.x - w.x, p.y - w.y)
    if (d < bd) {
      bd = d
      best = p
    }
  }
  return best
}

function hitVP(w: Vec): GroupId | null {
  const tol = 14 / board.view.k
  for (const g of groupIds) {
    if (!board.groupOn[g]) continue
    if (Math.hypot(w.x - board.doc.vpX[g], w.y - board.doc.horizonY) <= tol) return g
  }
  return null
}

function hitHorizon(w: Vec): boolean {
  return Math.abs(w.y - board.doc.horizonY) <= 9 / board.view.k
}

function hitEdge(w: Vec): Edge | null {
  const tol = 7 / board.view.k
  let best: Edge | null = null
  let bd = tol
  for (const e of board.doc.edges) {
    const pa = pointById.value.get(e.a)
    const pb = pointById.value.get(e.b)
    if (!pa || !pb) continue
    const d = pointSegDistance(w, pa, pb)
    if (d < bd) {
      bd = d
      best = e
    }
  }
  return best
}

function snapFor(pid: string, x: number, y: number): Vec {
  if (!board.snap) return { x, y }
  const tol = 11 / board.view.k
  let best: Pt | null = null
  let bd = tol
  for (const p of board.doc.points) {
    if (p.id === pid) continue
    const d = Math.hypot(p.x - x, p.y - y)
    if (d < bd) {
      bd = d
      best = p
    }
  }
  return best ? { x: best.x, y: best.y } : { x, y }
}

// ---------- 指针交互 ----------

function startPan(e: PointerEvent, sx: number, sy: number, deselectOnClick = false): void {
  drag.value = {
    kind: 'pan',
    pointerId: e.pointerId,
    lastClientX: e.clientX,
    lastClientY: e.clientY,
    startClientX: e.clientX,
    startClientY: e.clientY,
    deselectOnClick,
  }
  void sx
  void sy
}

function handleLineClick(w: Vec): void {
  const pt = hitPoint(w)
  const loc: EndpointLoc = pt ? { pointId: pt.id, x: pt.x, y: pt.y } : { x: w.x, y: w.y }
  if (!board.lineFirst) {
    board.lineFirst = loc
    showToast(pt ? '已吸附到已有角点，再点第二个端点' : '已确定第一个端点，再点第二个端点')
    return
  }
  const first = board.lineFirst
  const ok = addLineEdge(first, loc)
  board.lineFirst = null
  if (ok) showToast('已添加自由直线（可在右侧为它指定方向组）')
}

function onPointerDown(e: PointerEvent): void {
  const svg = svgRef.value
  if (!svg) return
  try {
    svg.setPointerCapture(e.pointerId)
  } catch {
    /* noop */
  }
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })

  if (e.pointerType === 'touch' && pointers.size === 2) {
    if (drag.value && drag.value.kind !== 'pan') endGesture()
    drag.value = null
    const pts = [...pointers.values()]
    pinch.value = {
      dist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y),
      midX: (pts[0].x + pts[1].x) / 2,
      midY: (pts[0].y + pts[1].y) / 2,
    }
    return
  }
  if (pointers.size > 1) return

  const { sx, sy } = localPoint(e)
  const w = screenToWorld(sx, sy)
  board.cursorWorld = w

  const wantPan = board.tool === 'pan' || e.button === 1 || spaceDown.value
  if (board.tool === 'line' && !wantPan) {
    handleLineClick(w)
    return
  }
  if (wantPan) {
    startPan(e, sx, sy)
    return
  }

  const pt = hitPoint(w)
  if (pt) {
    select({ kind: 'point', id: pt.id })
    hoverPointId.value = pt.id
    beginGesture()
    drag.value = {
      kind: 'point', pointerId: e.pointerId, id: pt.id,
      lastClientX: e.clientX, lastClientY: e.clientY,
      startClientX: e.clientX, startClientY: e.clientY,
    }
    return
  }
  const g = hitVP(w)
  if (g) {
    beginGesture()
    drag.value = {
      kind: 'vp', pointerId: e.pointerId, g,
      lastClientX: e.clientX, lastClientY: e.clientY,
      startClientX: e.clientX, startClientY: e.clientY,
    }
    return
  }
  if (hitHorizon(w)) {
    beginGesture()
    drag.value = {
      kind: 'horizon', pointerId: e.pointerId,
      lastClientX: e.clientX, lastClientY: e.clientY,
      startClientX: e.clientX, startClientY: e.clientY,
    }
    return
  }
  const edge = hitEdge(w)
  if (edge) {
    select({ kind: 'edge', id: edge.id })
    return
  }
  startPan(e, sx, sy, true)
}

function handlePinchMove(e: PointerEvent): void {
  if (!pinch.value) return
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
  const pts = [...pointers.values()]
  if (pts.length < 2) return
  const distNow = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y)
  const midX = (pts[0].x + pts[1].x) / 2
  const midY = (pts[0].y + pts[1].y) / 2
  const rect = svgRef.value!.getBoundingClientRect()
  const factor = distNow / Math.max(1, pinch.value.dist)
  if (isFinite(factor) && factor > 0.2 && factor < 5) {
    zoomAtScreen(midX - rect.left, midY - rect.top, factor)
  }
  panBy(midX - pinch.value.midX, midY - pinch.value.midY)
  pinch.value = { dist: distNow, midX, midY }
}

function onPointerMove(e: PointerEvent): void {
  const { sx, sy } = localPoint(e)
  const w = screenToWorld(sx, sy)
  board.cursorWorld = w
  if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })

  if (pinch.value && pointers.size >= 2 && e.pointerType === 'touch') {
    handlePinchMove(e)
    return
  }

  const d = drag.value
  if (!d) {
    const pt = hitPoint(w)
    hoverPointId.value = pt?.id ?? null
    const edge = pt ? null : hitEdge(w)
    hoverEdgeId.value = edge?.id ?? null
    return
  }

  if (d.kind === 'pan') {
    panBy(e.clientX - d.lastClientX, e.clientY - d.lastClientY)
    d.lastClientX = e.clientX
    d.lastClientY = e.clientY
    return
  }

  if (d.kind === 'point' && d.id) {
    const target = snapFor(d.id, w.x, w.y)
    // 吸附目标点标记：若指针落在某个已有角点的吸附半径内，高亮该点
    if (board.snap) {
      const tol = 11 / board.view.k
      let best: Pt | null = null
      let bd = tol
      for (const p of board.doc.points) {
        if (p.id === d.id) continue
        const dd = Math.hypot(p.x - w.x, p.y - w.y)
        if (dd < bd) {
          bd = dd
          best = p
        }
      }
      snapMark.value = best ? { x: best.x, y: best.y } : null
    } else {
      snapMark.value = null
    }
    movePoint(d.id, target.x, target.y)
    return
  }
  if (d.kind === 'horizon') {
    setHorizonY(clamp(w.y, -1600, 2800))
    return
  }
  if (d.kind === 'vp' && d.g) {
    setVPX(d.g, clamp(w.x, -6000, 6000))
  }
}

function onPointerUp(e: PointerEvent): void {
  pointers.delete(e.pointerId)
  if (pinch.value) {
    if (pointers.size < 2) pinch.value = null
    return
  }
  const d = drag.value
  if (d) {
    const clickDist = Math.hypot(e.clientX - d.startClientX, e.clientY - d.startClientY)
    if (d.kind === 'pan') {
      if (d.deselectOnClick && clickDist < 5) select(null)
    } else {
      endGesture()
    }
  }
  drag.value = null
  snapMark.value = null
  try {
    svgRef.value?.releasePointerCapture(e.pointerId)
  } catch {
    /* noop */
  }
}

function onPointerLeave(): void {
  if (!drag.value) {
    hoverEdgeId.value = null
    hoverPointId.value = null
    board.cursorWorld = null
  }
}

function onWheel(e: WheelEvent): void {
  e.preventDefault()
  const { sx, sy } = localPoint(e)
  const step = e.deltaMode === 1 ? 0.04 : 0.0016
  zoomAtScreen(sx, sy, Math.exp(-e.deltaY * step))
}

function onKeyUp(e: KeyboardEvent): void {
  if (e.code === 'Space') spaceDown.value = false
}

let ro: ResizeObserver | null = null
onMounted(() => {
  const wrap = wrapRef.value!
  const svg = svgRef.value!
  const updateSize = () => {
    const r = wrap.getBoundingClientRect()
    size.value = { w: r.width, h: r.height }
    setViewport(r.width, r.height)
  }
  updateSize()
  ro = new ResizeObserver(updateSize)
  ro.observe(wrap)
  svg.addEventListener('wheel', onWheel, { passive: false })
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('keyup', onKeyUp)
  requestAnimationFrame(() => fitView())
})

onBeforeUnmount(() => {
  ro?.disconnect()
  svgRef.value?.removeEventListener('wheel', onWheel)
  window.removeEventListener('keydown', onKeyDown)
  window.removeEventListener('keyup', onKeyUp)
})

// 供模板使用的常量
const handleRadius = computed(() => 6.5 / board.view.k)
const vpRadius = computed(() => 11 / board.view.k)
const fontWorld = computed(() => 12.5 / board.view.k)
const dashWorld = computed(() => `${11 / board.view.k} ${7 / board.view.k}`)
const extDash = computed(() => `${7 / board.view.k} ${6 / board.view.k}`)
const origDash = computed(() => `${9 / board.view.k} ${7 / board.view.k}`)

function onKeyDown(e: KeyboardEvent): void {
  const target = e.target as HTMLElement | null
  const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
  if (e.code === 'Space' && !typing) {
    spaceDown.value = true
    e.preventDefault()
    return
  }
  if (typing) return
  if (e.key === 'Escape') {
    board.lineFirst = null
    select(null)
  } else if (e.key === 'v' || e.key === 'V') {
    setTool('select')
  } else if (e.key === 'p' || e.key === 'P' || e.key === 'h' || e.key === 'H') {
    setTool('pan')
  } else if (e.key === 'l' || e.key === 'L') {
    setTool('line')
  }
}
</script>

<template>
  <div ref="wrapRef" class="canvas-wrap">
    <svg
      ref="svgRef"
      class="canvas-svg"
      :style="{ cursor: cursorStyle }"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
      @pointerleave="onPointerLeave"
    >
      <g :transform="worldTransform">
        <!-- 画纸 -->
        <rect
          :x="0" :y="0" :width="paper.w" :height="paper.h"
          class="paper-sheet"
          vector-effect="non-scaling-stroke"
        />

        <!-- 原草图重叠对照 -->
        <g v-if="board.showOriginal" class="original-layer">
          <line
            v-for="o in originalEdges"
            :key="'orig-' + o.e.id"
            :x1="o.pa.x" :y1="o.pa.y" :x2="o.pb.x" :y2="o.pb.y"
            class="original-edge"
            :stroke-dasharray="origDash"
            vector-effect="non-scaling-stroke"
          />
        </g>

        <!-- 参照层：水平线 + 两组消失方向 -->
        <g class="reference-layer">
          <line
            x1="-4200" :y1="board.doc.horizonY" :x2="paper.w + 4200" :y2="board.doc.horizonY"
            class="horizon-line"
            :stroke-dasharray="dashWorld"
            vector-effect="non-scaling-stroke"
          />
          <text
            :x="paper.w / 2" :y="board.doc.horizonY - 10 / k"
            text-anchor="middle"
            class="world-label horizon-label"
            :font-size="fontWorld"
          >水平线 H · y={{ round1(board.doc.horizonY) }}</text>

          <template v-for="gid in groupIds" :key="'ref-' + gid">
            <g v-show="board.groupOn[gid]">
              <line
                v-for="l in extensions[gid]"
                :key="l.key"
                :x1="l.x1" :y1="l.y1" :x2="l.x2" :y2="l.y2"
                :stroke="GROUPS[gid].color"
                class="extension-line"
                :stroke-dasharray="extDash"
                vector-effect="non-scaling-stroke"
              />
              <circle
                v-for="m in errorMarks.filter((x) => x.g === gid)"
                :key="m.key"
                :cx="m.x" :cy="m.y" :r="5.5 / k"
                class="horizon-error-mark"
                vector-effect="non-scaling-stroke"
              />
              <g v-for="vp in vpWorld.filter((x) => x.g === gid)" :key="'vp-' + gid">
                <rect
                  :x="vp.x - vpRadius" :y="vp.y - vpRadius"
                  :width="vpRadius * 2" :height="vpRadius * 2"
                  :transform="`rotate(45 ${vp.x} ${vp.y})`"
                  class="vp-diamond"
                  :stroke="vp.meta.color"
                  vector-effect="non-scaling-stroke"
                />
                <circle :cx="vp.x" :cy="vp.y" :r="2.6 / k" :fill="vp.meta.color" />
                <text
                  :x="vp.x + 15 / k" :y="vp.y - 13 / k"
                  class="world-label vp-label"
                  :fill="vp.meta.color"
                  :font-size="fontWorld"
                >VP-{{ gid }} ({{ round1(vp.x) }}, {{ round1(vp.y) }})</text>
              </g>
            </g>
          </template>
        </g>

        <!-- 当前草图边 -->
        <g class="edge-layer">
          <line
            v-for="e in board.doc.edges"
            :key="e.id"
            :x1="pointOf(e.a)?.x ?? 0"
            :y1="pointOf(e.a)?.y ?? 0"
            :x2="pointOf(e.b)?.x ?? 0"
            :y2="pointOf(e.b)?.y ?? 0"
            :class="edgeClass(e)"
            vector-effect="non-scaling-stroke"
          />
        </g>

        <!-- 选中边的垂直偏差诊断 -->
        <g v-if="selectedDiagnostic" class="diagnostic-layer">
          <line
            :x1="selectedDiagnostic.vp.x" :y1="selectedDiagnostic.vp.y"
            :x2="selectedDiagnostic.foot.x" :y2="selectedDiagnostic.foot.y"
            :stroke="selectedDiagnostic.color"
            class="perp-line"
            vector-effect="non-scaling-stroke"
          />
          <text
            :x="selectedDiagnostic.mid.x" :y="selectedDiagnostic.mid.y - 8 / k"
            class="world-label diag-label"
            :fill="selectedDiagnostic.color"
            :font-size="fontWorld"
          >垂直偏差 {{ round1(selectedDiagnostic.distance) }}</text>
        </g>

        <!-- 端点手柄 -->
        <g class="handle-layer">
          <circle
            v-for="h in handles"
            :key="'h-' + h.id"
            :cx="h.x" :cy="h.y" :r="handleRadius"
            :stroke="h.color"
            class="endpoint-handle"
            vector-effect="non-scaling-stroke"
          />
        </g>

        <!-- 吸附标记 -->
        <g v-if="snapMark" class="snap-layer">
          <circle :cx="snapMark.x" :cy="snapMark.y" :r="9 / k" class="snap-ring" vector-effect="non-scaling-stroke" />
        </g>

        <!-- 加线工具草稿 -->
        <g v-if="board.tool === 'line'" class="line-draft-layer">
          <circle v-if="lineFirstPos" :cx="lineFirstPos.x" :cy="lineFirstPos.y" :r="6 / k" class="draft-first" vector-effect="non-scaling-stroke" />
          <line
            v-if="lineFirstPos && lineDraftEnd"
            :x1="lineFirstPos.x" :y1="lineFirstPos.y"
            :x2="lineDraftEnd.x" :y2="lineDraftEnd.y"
            class="draft-line"
            :stroke-dasharray="extDash"
            vector-effect="non-scaling-stroke"
          />
          <circle v-if="board.cursorWorld" :cx="board.cursorWorld.x" :cy="board.cursorWorld.y" :r="4 / k" class="draft-cursor" />
        </g>
      </g>

      <!-- 屏幕空间：视口外 VP 参照徽章 -->
      <g class="screen-layer">
        <g v-for="b in vpBadges" :key="'badge-' + b.g" :transform="`translate(${b.bx} ${b.by})`">
          <g :transform="`rotate(${b.angleDeg})`">
            <polygon
              :points="`${b.bw / 2 + 18},0 ${b.bw / 2 + 2},-8 ${b.bw / 2 + 2},8`"
              :fill="b.color"
            />
          </g>
          <rect
            :x="-b.bw / 2" y="-17" :width="b.bw" height="34" rx="17"
            class="badge-pill" :stroke="b.color"
          />
          <circle :cx="-b.bw / 2 + 15" cy="0" r="5" :fill="b.color" />
          <text :x="-b.bw / 2 + 28" y="1" class="badge-text" :fill="b.color">{{ b.label }}</text>
        </g>
        <g v-if="horizonBadge">
          <rect
            :x="size.w / 2 - 150" :y="horizonBadge.y - 16" width="300" height="32" rx="16"
            class="badge-pill horizon-badge-pill"
            stroke="#64748b"
          />
          <text :x="size.w / 2" :y="horizonBadge.y + 5" text-anchor="middle" class="badge-text" fill="#475569">
            {{ horizonBadge.text }}
          </text>
        </g>
      </g>
    </svg>

    <!-- 工具条 -->
    <div class="canvas-toolbar">
      <button
        class="tool-btn" :class="{ active: board.tool === 'select' }"
        title="选择 / 拖动端点（V）" @click="setTool('select')"
      >
        <svg viewBox="0 0 24 24" width="17" height="17"><path d="M5 3l14 8-6 1.5L10 19z" fill="currentColor"/></svg>
        <span>选择</span>
      </button>
      <button
        class="tool-btn" :class="{ active: board.tool === 'pan' }"
        title="平移画板（也可按住空格或拖空白处）" @click="setTool('pan')"
      >
        <svg viewBox="0 0 24 24" width="17" height="17"><path d="M9 11V6.5a1.5 1.5 0 013 0V11m0-1.5a1.5 1.5 0 013 0V12m0-1a1.5 1.5 0 013 0v4c0 3.5-2.5 6-6 6h-1.2c-2 0-3.2-.8-4.4-2.4L4 15.2a1.6 1.6 0 012.4-2L8 15V5.5a1.5 1.5 0 013 0V11" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>
        <span>平移</span>
      </button>
      <button
        class="tool-btn" :class="{ active: board.tool === 'line' }"
        title="画直线：依次点两个端点（L）" @click="setTool('line')"
      >
        <svg viewBox="0 0 24 24" width="17" height="17"><line x1="5" y1="19" x2="19" y2="5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="5" cy="19" r="2.4" fill="currentColor"/><circle cx="19" cy="5" r="2.4" fill="currentColor"/></svg>
        <span>加线</span>
      </button>
    </div>

    <!-- 缩放控制 -->
    <div class="zoom-toolbar">
      <button class="zoom-btn" title="缩小" @click="zoomCenter(1 / 1.25)">−</button>
      <button class="zoom-pct" title="恢复 100% 并适应" @click="fitView()">{{ Math.round(board.view.k * 100) }}%</button>
      <button class="zoom-btn" title="放大" @click="zoomCenter(1.25)">+</button>
      <button class="zoom-btn fit-btn" title="适应画纸" @click="fitView()">适应</button>
    </div>

    <!-- HUD -->
    <div class="canvas-hud">
      <span v-if="board.cursorWorld">世界坐标 ({{ round1(board.cursorWorld.x) }}, {{ round1(board.cursorWorld.y) }})</span>
      <span class="hud-hint">滚轮缩放 · 拖空白/空格平移 · 拖端点改线 · Delete 删除选中边</span>
    </div>

    <div v-if="board.tool === 'line'" class="line-hint">
      加线模式：点击两个端点成线，靠近已有角点会自动吸附；Esc 取消
    </div>
  </div>
</template>
