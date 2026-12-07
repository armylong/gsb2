// 轻量体素 3D 预览：Canvas2D + 轨道相机（拖动旋转 / 滚轮缩放 / 预设视角）。
// 全部使用世界坐标投影，因此无论转到正面还是背面，点格高亮始终落在同一批台位/方块上。
import { N, type Heights } from '../domain/types'

export interface ScreenPoint {
  x: number
  y: number
  depth: number
}

export interface HighlightSpec {
  tiles: { x: number; z: number }[]
  cubes: { x: number; y: number; z: number }[]
}

export type CameraPreset = 'iso' | 'front' | 'side' | 'top'

interface FaceItem {
  kind: 'face'
  depth: number
  pts: ScreenPoint[]
  fill: string
  stroke: string
  lineWidth: number
  glow: boolean
}
interface LineItem {
  kind: 'line'
  depth: number
  x1: number
  y1: number
  x2: number
  y2: number
  color: string
  width: number
  dash?: number[]
}
type DrawItem = FaceItem | LineItem

const PLATE_MIN_Y = -0.28
const CAM_TARGET = { x: 2, y: 1.7, z: 2 }
const CAM_DIST = 9.2

function hsl(h: number, s: number, l: number): string {
  return `hsl(${h} ${s}% ${l}%)`
}

export class VoxelRenderer {
  private canvas: HTMLCanvasElement
  private ctx: CanvasRenderingContext2D
  private raf = 0
  private resizeObserver: ResizeObserver | null = null
  private dpr = 1
  private width = 0
  private height = 0

  // 相机：yaw=0 从前方(+z)看；yaw=π/2 从右侧(+x)看；pitch 为仰角
  private yaw = 0.62
  private pitch = 0.6
  private yawTarget = 0.62
  private pitchTarget = 0.6
  private zoom = 1
  private zoomTarget = 1

  private heights: Heights = []
  private highlight: HighlightSpec | null = null
  private highlightCubeKeys = new Set<string>()
  private diffTiles: { x: number; z: number }[] = []
  private diffKeySet = new Set<string>()

  private dragging = false
  private lastPointer = { x: 0, y: 0 }
  private pointerId: number | null = null
  private startTime = performance.now()

  onUserOrbit: (() => void) | null = null

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas 2D context unavailable')
    this.ctx = ctx
    this.heights = Array.from({ length: N }, () => Array<number>(N).fill(0))
    this.attach()
    this.observeResize()
    this.loop()
  }

  // ---- 对外数据更新 ----
  setHeights(h: Heights): void {
    this.heights = h
  }

  setHighlight(spec: HighlightSpec | null): void {
    this.highlight = spec
    this.highlightCubeKeys = new Set((spec?.cubes ?? []).map((c) => `${c.x},${c.y},${c.z}`))
  }

  setDiffTiles(tiles: { x: number; z: number }[]): void {
    this.diffTiles = tiles
    this.diffKeySet = new Set(tiles.map((t) => `${t.x},${t.z}`))
  }

  setView(preset: CameraPreset): void {
    switch (preset) {
      case 'iso':
        this.yawTarget = 0.62
        this.pitchTarget = 0.6
        this.zoomTarget = 1
        break
      case 'front':
        this.yawTarget = 0
        this.pitchTarget = 0.16
        this.zoomTarget = 1.02
        break
      case 'side':
        this.yawTarget = Math.PI / 2
        this.pitchTarget = 0.16
        this.zoomTarget = 1.02
        break
      case 'top':
        this.yawTarget = 0
        this.pitchTarget = 1.42
        this.zoomTarget = 1.05
        break
    }
  }

  resetView(): void {
    this.setView('iso')
  }

  dispose(): void {
    cancelAnimationFrame(this.raf)
    this.resizeObserver?.disconnect()
    this.detach()
  }

  // ---- 尺寸 ----
  private observeResize(): void {
    const parent = this.canvas.parentElement ?? this.canvas
    const ro = new ResizeObserver(() => this.resize())
    ro.observe(parent)
    this.resizeObserver = ro
    this.resize()
  }

  private resize(): void {
    const rect = this.canvas.getBoundingClientRect()
    const w = Math.max(1, rect.width)
    const h = Math.max(1, rect.height)
    this.dpr = Math.min(2, window.devicePixelRatio || 1)
    this.width = w
    this.height = h
    this.canvas.width = Math.round(w * this.dpr)
    this.canvas.height = Math.round(h * this.dpr)
  }

  // ---- 指针交互 ----
  private onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0 && e.pointerType === 'mouse') return
    this.dragging = true
    this.pointerId = e.pointerId
    this.lastPointer = { x: e.clientX, y: e.clientY }
    this.canvas.setPointerCapture?.(e.pointerId)
    this.canvas.style.cursor = 'grabbing'
    this.onUserOrbit?.()
  }

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.dragging || e.pointerId !== this.pointerId) return
    const dx = e.clientX - this.lastPointer.x
    const dy = e.clientY - this.lastPointer.y
    this.lastPointer = { x: e.clientX, y: e.clientY }
    this.yawTarget += dx * 0.0085
    this.pitchTarget = Math.max(0.06, Math.min(1.45, this.pitchTarget - dy * 0.0062))
  }

  private onPointerUp = (e: PointerEvent): void => {
    if (e.pointerId !== this.pointerId) return
    this.dragging = false
    this.pointerId = null
    this.canvas.style.cursor = 'grab'
  }

  private onWheel = (e: WheelEvent): void => {
    e.preventDefault()
    this.zoomTarget = Math.max(0.62, Math.min(1.9, this.zoomTarget * Math.exp(-e.deltaY * 0.0011)))
  }

  private onDblClick = (): void => this.resetView()

  private attach(): void {
    this.canvas.style.cursor = 'grab'
    this.canvas.addEventListener('pointerdown', this.onPointerDown)
    this.canvas.addEventListener('pointermove', this.onPointerMove)
    this.canvas.addEventListener('pointerup', this.onPointerUp)
    this.canvas.addEventListener('pointercancel', this.onPointerUp)
    this.canvas.addEventListener('wheel', this.onWheel, { passive: false })
    this.canvas.addEventListener('dblclick', this.onDblClick)
  }

  private detach(): void {
    this.canvas.removeEventListener('pointerdown', this.onPointerDown)
    this.canvas.removeEventListener('pointermove', this.onPointerMove)
    this.canvas.removeEventListener('pointerup', this.onPointerUp)
    this.canvas.removeEventListener('pointercancel', this.onPointerUp)
    this.canvas.removeEventListener('wheel', this.onWheel)
    this.canvas.removeEventListener('dblclick', this.onDblClick)
  }

  // ---- 相机与投影 ----
  private cameraBasis() {
    const pitch = this.pitch
    const yaw = this.yaw
    const cp = Math.cos(pitch)
    const sp = Math.sin(pitch)
    const eye = {
      x: CAM_TARGET.x + CAM_DIST * cp * Math.sin(yaw),
      y: CAM_TARGET.y + CAM_DIST * sp,
      z: CAM_TARGET.z + CAM_DIST * cp * Math.cos(yaw),
    }
    const f = norm({ x: CAM_TARGET.x - eye.x, y: CAM_TARGET.y - eye.y, z: CAM_TARGET.z - eye.z })
    const worldUp = { x: 0, y: 1, z: 0 }
    const r = norm(cross(f, worldUp))
    const u = cross(r, f)
    return { eye, f, r, u }
  }

  private project(p: { x: number; y: number; z: number }, basis: ReturnType<VoxelRenderer['cameraBasis']>): ScreenPoint {
    const rel = { x: p.x - basis.eye.x, y: p.y - basis.eye.y, z: p.z - basis.eye.z }
    const depth = dot(rel, basis.f)
    const vx = dot(rel, basis.r)
    const vy = dot(rel, basis.u)
    const focal = this.height * 1.3 * this.zoom
    const d = Math.max(0.1, depth)
    return {
      x: this.width / 2 + (vx / d) * focal,
      y: this.height / 2 - (vy / d) * focal,
      depth,
    }
  }

  // ---- 主渲染 ----
  private loop = (): void => {
    this.raf = requestAnimationFrame(this.loop)
    // 阻尼趋近目标角度
    this.yaw += (this.yawTarget - this.yaw) * 0.18
    this.pitch += (this.pitchTarget - this.pitch) * 0.18
    this.zoom += (this.zoomTarget - this.zoom) * 0.18
    this.render()
  }

  private render(): void {
    const ctx = this.ctx
    const { width: W, height: H } = this
    if (W < 2 || H < 2) return
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
    ctx.clearRect(0, 0, W, H)

    // 背景：柔和的教室纸面渐变
    const bg = ctx.createLinearGradient(0, 0, 0, H)
    bg.addColorStop(0, '#f8fafc')
    bg.addColorStop(1, '#eef2f9')
    ctx.fillStyle = bg
    ctx.fillRect(0, 0, W, H)

    const basis = this.cameraBasis()
    const items: DrawItem[] = []
    const time = (performance.now() - this.startTime) / 1000
    const pulse = 0.5 + 0.5 * Math.sin(time * 3.2)

    const pushFace = (
      corners: { x: number; y: number; z: number }[],
      fill: string,
      stroke: string,
      lineWidth = 1,
      glow = false,
    ) => {
      const pts = corners.map((p) => this.project(p, basis))
      const depth = pts.reduce((s, p) => s + p.depth, 0) / pts.length
      items.push({ kind: 'face', depth, pts, fill, stroke, lineWidth, glow })
    }

    // 台面底座（带厚度的板）
    const plateColor = '#dbe3f0'
    const plateSide = '#b9c6dd'
    const P = (x: number, y: number, z: number) => ({ x, y, z })
    pushFace([P(0, 0, 0), P(4, 0, 0), P(4, 0, 4), P(0, 0, 4)], plateColor, '#94a3b8', 1.2)
    pushFace([P(0, PLATE_MIN_Y, 0), P(4, PLATE_MIN_Y, 0), P(4, 0, 0), P(0, 0, 0)], plateSide, '#94a3b8', 1)
    pushFace([P(0, PLATE_MIN_Y, 4), P(4, PLATE_MIN_Y, 4), P(4, 0, 4), P(0, 0, 4)], plateSide, '#94a3b8', 1)
    pushFace([P(0, PLATE_MIN_Y, 0), P(0, PLATE_MIN_Y, 4), P(0, 0, 4), P(0, 0, 0)], plateSide, '#94a3b8', 1)
    pushFace([P(4, PLATE_MIN_Y, 0), P(4, PLATE_MIN_Y, 4), P(4, 0, 4), P(4, 0, 0)], plateSide, '#94a3b8', 1)

    // 台面 4x4 网格线
    for (let k = 1; k < N; k++) {
      const a = this.project(P(k, 0.004, 0), basis)
      const b = this.project(P(k, 0.004, 4), basis)
      items.push({ kind: 'line', depth: (a.depth + b.depth) / 2, x1: a.x, y1: a.y, x2: b.x, y2: b.y, color: 'rgba(100,116,139,0.55)', width: 1 })
      const c = this.project(P(0, 0.004, k), basis)
      const d = this.project(P(4, 0.004, k), basis)
      items.push({ kind: 'line', depth: (c.depth + d.depth) / 2, x1: c.x, y1: c.y, x2: d.x, y2: d.y, color: 'rgba(100,116,139,0.55)', width: 1 })
    }

    // 点格定位：台面投射线（先铺半透明色块）
    if (this.highlight) {
      for (const t of this.highlight.tiles) {
        const inset = 0.07
        const alpha = 0.2 + 0.12 * pulse
        pushFace(
          [
            P(t.x + inset, 0.012, t.z + inset),
            P(t.x + 1 - inset, 0.012, t.z + inset),
            P(t.x + 1 - inset, 0.012, t.z + 1 - inset),
            P(t.x + inset, 0.012, t.z + 1 - inset),
          ],
          `rgba(245, 158, 11, ${alpha.toFixed(3)})`,
          '#d97706',
          2.2,
        )
      }
    }

    // 方案差异台位：品红圈
    for (const t of this.diffTiles) {
      const inset = 0.1
      pushFace(
        [
          P(t.x + inset, 0.02, t.z + inset),
          P(t.x + 1 - inset, 0.02, t.z + inset),
          P(t.x + 1 - inset, 0.02, t.z + 1 - inset),
          P(t.x + inset, 0.02, t.z + 1 - inset),
        ],
        'rgba(217, 70, 239, 0.16)',
        '#c026d3',
        2.6,
      )
    }

    // 积木方块（只生成暴露面）
    const isHiCube = (x: number, y: number, z: number) => this.highlightCubeKeys.has(`${x},${y},${z}`)
    const faceDefs: { n: Vec3; corners: [Vec3, Vec3, Vec3, Vec3]; shade: number }[] = [
      { n: { x: 0, y: 1, z: 0 }, corners: [P(0, 1, 0), P(1, 1, 0), P(1, 1, 1), P(0, 1, 1)], shade: 1.0 },
      { n: { x: 0, y: -1, z: 0 }, corners: [P(0, 0, 1), P(1, 0, 1), P(1, 0, 0), P(0, 0, 0)], shade: 0.6 },
      { n: { x: 1, y: 0, z: 0 }, corners: [P(1, 0, 0), P(1, 0, 1), P(1, 1, 1), P(1, 1, 0)], shade: 0.82 },
      { n: { x: -1, y: 0, z: 0 }, corners: [P(0, 0, 1), P(0, 0, 0), P(0, 1, 0), P(0, 1, 1)], shade: 0.74 },
      { n: { x: 0, y: 0, z: 1 }, corners: [P(0, 0, 1), P(1, 0, 1), P(1, 1, 1), P(0, 1, 1)], shade: 0.7 },
      { n: { x: 0, y: 0, z: -1 }, corners: [P(1, 0, 0), P(0, 0, 0), P(0, 1, 0), P(1, 1, 0)], shade: 0.62 },
    ]

    for (let x = 0; x < N; x++) {
      for (let z = 0; z < N; z++) {
        const h = this.heights[x][z]
        for (let y = 0; y < h; y++) {
          const hi = isHiCube(x, y, z)
          for (const fd of faceDefs) {
            const n = fd.n
            // 邻居是否存在（被挡住的面不画）
            let neighbor = false
            if (n.y === 1) neighbor = y + 1 < h
            else if (n.y === -1) neighbor = y > 0
            else if (n.x === 1) neighbor = x + 1 < N && this.heights[x + 1][z] > y
            else if (n.x === -1) neighbor = x - 1 >= 0 && this.heights[x - 1][z] > y
            else if (n.z === 1) neighbor = z + 1 < N && this.heights[x][z + 1] > y
            else if (n.z === -1) neighbor = z - 1 >= 0 && this.heights[x][z - 1] > y
            if (neighbor) continue

            const corners = fd.corners.map((c) => P(x + c.x, y + c.y, z + c.z))
            if (hi) {
              pushFace(corners, hsl(38, 95, 58 + fd.shade * 6), '#92400e', 2.4, true)
            } else {
              // 积木主体靛蓝，按法线方向做明暗
              const light = 46 + fd.shade * 20
              pushFace(corners, hsl(226, 76, light), 'rgba(30,41,59,0.28)', 1)
            }
          }
        }
      }
    }

    // 画家算法：远的先画
    items.sort((a, b) => b.depth - a.depth)
    for (const item of items) {
      if (item.kind === 'line') {
        ctx.save()
        if (item.dash) ctx.setLineDash(item.dash)
        ctx.strokeStyle = item.color
        ctx.lineWidth = item.width
        ctx.beginPath()
        ctx.moveTo(item.x1, item.y1)
        ctx.lineTo(item.x2, item.y2)
        ctx.stroke()
        ctx.restore()
      } else {
        ctx.save()
        ctx.beginPath()
        item.pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)))
        ctx.closePath()
        if (item.glow) {
          ctx.shadowColor = 'rgba(245, 158, 11, 0.9)'
          ctx.shadowBlur = 14
        }
        ctx.fillStyle = item.fill
        ctx.fill()
        ctx.shadowBlur = 0
        ctx.strokeStyle = item.stroke
        ctx.lineWidth = item.lineWidth
        ctx.lineJoin = 'round'
        ctx.stroke()
        ctx.restore()
      }
    }

    // 差异位置上方的品红菱形标记（始终在上层，带呼吸）
    for (const t of this.diffTiles) {
      const h = this.heights[t.x]?.[t.z] ?? 0
      const anchor = this.project(P(t.x + 0.5, h + 0.72 + pulse * 0.1, t.z + 0.5), basis)
      const r = 8 + pulse * 1.6
      ctx.save()
      ctx.translate(anchor.x, anchor.y)
      ctx.rotate(Math.PI / 4)
      ctx.fillStyle = '#d946ef'
      ctx.strokeStyle = '#ffffff'
      ctx.lineWidth = 2
      ctx.shadowColor = 'rgba(217,70,239,0.8)'
      ctx.shadowBlur = 10
      ctx.fillRect(-r / 2, -r / 2, r, r)
      ctx.strokeRect(-r / 2, -r / 2, r, r)
      ctx.restore()
    }

    // 世界方位标签（随相机转动，始终锚定在台边，保证朝向可查）
    const labels: { text: string; p: Vec3 }[] = [
      { text: '前 z=3', p: P(2, 0.05, 4.55) },
      { text: '后 z=0', p: P(2, 0.05, -0.55) },
      { text: '左 x=0', p: P(-0.6, 0.05, 2) },
      { text: '右 x=3', p: P(4.6, 0.05, 2) },
    ]
    ctx.font = '600 12px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    for (const l of labels) {
      const sp = this.project(l.p, basis)
      const tw = ctx.measureText(l.text).width + 16
      const th = 22
      ctx.save()
      ctx.globalAlpha = Math.max(0.55, Math.min(1, (sp.depth - 2) / 6))
      roundRect(ctx, sp.x - tw / 2, sp.y - th / 2, tw, th, 11)
      ctx.fillStyle = 'rgba(15,23,42,0.82)'
      ctx.fill()
      ctx.fillStyle = '#f8fafc'
      ctx.fillText(l.text, sp.x, sp.y + 0.5)
      ctx.restore()
    }
  }
}

interface Vec3 {
  x: number
  y: number
  z: number
}
function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z
}
function cross(a: Vec3, b: Vec3): Vec3 {
  return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x }
}
function norm(a: Vec3): Vec3 {
  const l = Math.hypot(a.x, a.y, a.z) || 1
  return { x: a.x / l, y: a.y / l, z: a.z / l }
}
function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}
