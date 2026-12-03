// 手势仲裁引擎：与框架无关的纯 TS 状态机。
// 三个可动区域：zoom(可缩放插图) / strip(横滑图片条) / page(纵向页面)。
// 每次手势从 pointerDown 开始，引擎决定这次操作归谁(owner)，
// 并在 图到边外拖 / 方向锁定 / 双指缩放 / 取消 之间切换。

export interface Vec {
  x: number
  y: number
}
export type RegionId = 'zoom' | 'strip' | 'page'
export type DirLock = 'h' | 'v'

export interface DebugEvent {
  seq: number
  kind: string
  detail: string
}

export const SLOP = 8 // 方向锁定 / 点击判定的位移阈值(px)
const HANDOFF_MIN = 4 // 图到边后累计溢出多少 px 才交接
const TAP_MAX_MS = 600

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const vec = (): Vec => ({ x: 0, y: 0 })

/** 可缩放插图：单指拖(放大后) + 双指缩放(锚点保持) + 松指重锚定 */
export class ZoomController {
  scale = 1
  tx = 0
  ty = 0
  readonly minScale = 1
  readonly maxScale = 4
  private pointers = new Map<number, Vec>()
  private lastSingle: Vec | null = null
  private pinch: { dist: number; scale: number; img: Vec } | null = null

  constructor(
    public vw: number,
    public vh: number,
  ) {}

  get pointerCount() {
    return this.pointers.size
  }
  get pinching() {
    return this.pointers.size >= 2
  }
  hasPointer(id: number) {
    return this.pointers.has(id)
  }

  setViewport(w: number, h: number) {
    this.vw = w
    this.vh = h
    this.clampTransform()
  }

  private clampTransform() {
    this.scale = clamp(this.scale, this.minScale, this.maxScale)
    this.tx = clamp(this.tx, Math.min(0, this.vw - this.vw * this.scale), 0)
    this.ty = clamp(this.ty, Math.min(0, this.vh - this.vh * this.scale), 0)
  }

  addPointer(id: number, p: Vec) {
    if (this.pointers.has(id)) return
    this.pointers.set(id, { ...p })
    if (this.pointers.size === 1) {
      this.lastSingle = { ...p }
      this.pinch = null
    } else if (this.pointers.size === 2) {
      // 第二指加入：记录此刻 中点/距离/缩放 以及中点下的图上坐标，
      // 之后缩放始终让这个图上点留在当前中点下。
      const [a, b] = [...this.pointers.values()]
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      this.pinch = {
        dist: Math.max(Math.hypot(a.x - b.x, a.y - b.y), 1),
        scale: this.scale,
        img: { x: (mid.x - this.tx) / this.scale, y: (mid.y - this.ty) / this.scale },
      }
    }
  }

  /** 返回被钳制掉的位移(overflow)，供引擎做边缘交接 */
  movePointer(id: number, p: Vec): { consumed: Vec; overflow: Vec } {
    if (!this.pointers.has(id)) return { consumed: vec(), overflow: vec() }
    if (this.pointers.size === 1) {
      const last = this.lastSingle!
      const d = { x: p.x - last.x, y: p.y - last.y }
      this.lastSingle = { ...p }
      return this.panBy(d)
    }
    this.pointers.set(id, { ...p })
    if (this.pinch) {
      const [a, b] = [...this.pointers.values()]
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      const dist = Math.max(Math.hypot(a.x - b.x, a.y - b.y), 1)
      const s = clamp(this.pinch.scale * (dist / this.pinch.dist), this.minScale, this.maxScale)
      this.scale = s
      this.tx = mid.x - this.pinch.img.x * s
      this.ty = mid.y - this.pinch.img.y * s
      this.clampTransform()
    }
    return { consumed: vec(), overflow: vec() }
  }

  panBy(d: Vec) {
    const ox = this.tx
    const oy = this.ty
    this.tx += d.x
    this.ty += d.y
    this.clampTransform()
    return {
      consumed: { x: this.tx - ox, y: this.ty - oy },
      overflow: { x: d.x - (this.tx - ox), y: d.y - (this.ty - oy) },
    }
  }

  removePointer(id: number) {
    if (!this.pointers.has(id)) return
    this.pointers.delete(id)
    if (this.pointers.size === 1) {
      // 双指变单指：把单指锚点重定位到剩余手指的当前位置 —— 不跳位
      const [, p] = [...this.pointers.entries()][0]
      this.lastSingle = { ...p }
      this.pinch = null
    } else if (this.pointers.size === 0) {
      this.lastSingle = null
      this.pinch = null
    }
  }

  clearPointers() {
    this.pointers.clear()
    this.lastSingle = null
    this.pinch = null
  }

  resetTransform() {
    this.scale = 1
    this.tx = 0
    this.ty = 0
    this.clearPointers()
  }
}

/** 横滑图片条：一次连续横划最多走一张 */
export class StripController {
  offset = 0 // px，<= 0
  index = 0
  dragging = false
  private startIndex = 0

  constructor(
    public cardW: number,
    public gap: number,
    public count: number,
  ) {}

  get step() {
    return this.cardW + this.gap
  }
  get minOffset() {
    return -(this.count - 1) * this.step
  }

  beginGesture() {
    this.startIndex = this.index
    this.dragging = true
  }
  dragBy(dx: number) {
    this.offset = clamp(this.offset + dx, this.minOffset, 0)
  }
  canGoNext() {
    return this.offset > this.minOffset
  }
  canGoPrev() {
    return this.offset < 0
  }
  endGesture() {
    let target = Math.round(-this.offset / this.step)
    target = clamp(target, this.startIndex - 1, this.startIndex + 1) // 最多走一张
    target = clamp(target, 0, this.count - 1)
    this.index = target
    this.offset = -target * this.step
    this.dragging = false
  }
  reset() {
    this.index = 0
    this.offset = 0
    this.startIndex = 0
    this.dragging = false
  }
}

/** 纵向页面滚动 */
export class PageController {
  scroll = 0
  max = 0
  scrollBy(d: number) {
    this.scroll = clamp(this.scroll + d, 0, this.max)
  }
  canScroll(d: number) {
    return d < 0 ? this.scroll > 0 : this.scroll < this.max
  }
  reset() {
    this.scroll = 0
  }
}

interface TrackedPointer {
  id: number
  region: RegionId
  start: Vec
  last: Vec
  lastLocal: Vec | null // 相对插图视口的坐标(仅 zoom 区域)
  downAt: number
}

export interface Snapshot {
  scale: number
  tx: number
  ty: number
  stripIndex: number
  stripOffset: number
  stripDragging: boolean
  pageScroll: number
  pageMax: number
  owner: string
  dirLock: string | null
  regionPath: string[]
  activePointers: number
  pinching: boolean
}

export class GestureEngine {
  readonly zoom = new ZoomController(260, 260)
  readonly strip = new StripController(260, 12, 5)
  readonly page = new PageController()

  owner: RegionId | null = null
  dirLock: DirLock | null = null
  regionPath: RegionId[] = []
  readonly log: DebugEvent[] = []

  private seq = 0
  private pointers = new Map<number, TrackedPointer>()
  private primaryId: number | null = null
  private overflowAcc: Vec = vec()
  private maxDist = 0
  private clickSuppressed = false

  onChange: () => void = () => {}

  /** 供 UI 记录自定义事件(如按钮点击) */
  note(kind: string, detail: string) {
    this.pushLog(kind, detail)
    this.onChange()
  }

  private pushLog(kind: string, detail: string) {
    this.log.push({ seq: ++this.seq, kind, detail })
    if (this.log.length > 150) this.log.splice(0, this.log.length - 150)
  }

  regionOf(id: number): RegionId | null {
    return this.pointers.get(id)?.region ?? null
  }

  pointerDown(region: RegionId, id: number, client: Vec, local: Vec | null) {
    if (this.pointers.size === 0) {
      this.owner = null
      this.dirLock = null
      this.regionPath = [region]
      this.overflowAcc = vec()
      this.maxDist = 0
      this.primaryId = id
      this.strip.beginGesture()
      this.pushLog('down', `#${id} 按下 @ ${region}`)
    } else {
      this.pushLog('down', `#${id} 加入 (第 ${this.pointers.size + 1} 指)`)
    }
    this.pointers.set(id, {
      id,
      region,
      start: { ...client },
      last: { ...client },
      lastLocal: local ? { ...local } : null,
      downAt: performance.now(),
    })

    if (region === 'zoom' && local) {
      if (this.owner === null || this.owner === 'zoom') {
        for (const p of this.pointers.values()) {
          if (p.region === 'zoom' && p.lastLocal && !this.zoom.hasPointer(p.id)) {
            this.zoom.addPointer(p.id, p.lastLocal)
          }
        }
        if (this.zoom.pinching) {
          if (this.owner !== 'zoom') {
            this.owner = 'zoom'
            this.dirLock = null
            this.pushLog('owner', '→ 插图 (双指缩放)')
          }
          this.pushLog('pinch', '第二指加入, 开始缩放')
        } else if (this.owner === null && this.zoom.scale > 1) {
          this.owner = 'zoom'
          this.pushLog('owner', '→ 插图 (已放大, 单指拖图)')
        }
        // 普通大小 + 单指: 暂不归属, 等方向锁定
      } else {
        this.pushLog('ignore', `手势已归 ${this.owner}, 新指不接管`)
      }
    }
    this.onChange()
  }

  pointerMove(id: number, client: Vec, local: Vec | null) {
    const p = this.pointers.get(id)
    if (!p) return
    if (local) p.lastLocal = { ...local }
    const dx = client.x - p.last.x
    const dy = client.y - p.last.y
    p.last = { ...client }
    this.maxDist = Math.max(this.maxDist, Math.hypot(client.x - p.start.x, client.y - p.start.y))

    // 双指缩放优先于一切归属
    if (this.zoom.pinching && this.zoom.hasPointer(id)) {
      this.zoom.movePointer(id, p.lastLocal!)
      this.onChange()
      return
    }

    if (this.owner === 'zoom') {
      if (this.zoom.hasPointer(id) && p.lastLocal) {
        const r = this.zoom.movePointer(id, p.lastLocal)
        this.overflowAcc.x += r.overflow.x
        this.overflowAcc.y += r.overflow.y
        this.maybeHandoff()
      }
    } else if (this.owner === 'strip') {
      this.strip.dragBy(dx)
    } else if (this.owner === 'page') {
      this.page.scrollBy(-dy)
    } else if (id === this.primaryId) {
      // 未归属: 等主手指位移超过阈值, 按占优方向一次性锁定
      const ax = client.x - p.start.x
      const ay = client.y - p.start.y
      if (Math.max(Math.abs(ax), Math.abs(ay)) > SLOP) {
        this.dirLock = Math.abs(ax) >= Math.abs(ay) ? 'h' : 'v'
        this.owner = this.dirLock === 'h' ? 'strip' : 'page'
        if (this.regionPath[this.regionPath.length - 1] !== this.owner) this.regionPath.push(this.owner)
        this.zoom.clearPointers()
        this.pushLog('lock', this.dirLock === 'h' ? '方向锁定 横向 → 图片条' : '方向锁定 纵向 → 页面')
        // 把已累计的位移交给新 owner, 避免跳变
        if (this.owner === 'strip') this.strip.dragBy(ax)
        else this.page.scrollBy(-ay)
      }
    }
    this.onChange()
  }

  /** 放大后拖到边继续外拖: 按溢出方向交给能动的那一层 */
  private maybeHandoff() {
    const { x: ox, y: oy } = this.overflowAcc
    if (Math.max(Math.abs(ox), Math.abs(oy)) < HANDOFF_MIN) return
    if (Math.abs(ox) >= Math.abs(oy)) {
      const can = ox < 0 ? this.strip.canGoNext() : this.strip.canGoPrev()
      if (can) {
        this.handoff('strip', `图到边, 横向继续外拖 ${ox.toFixed(0)}px → 图片条`)
        this.strip.dragBy(ox)
      }
    } else {
      const can = this.page.canScroll(-oy)
      if (can) {
        this.handoff('page', `图到边, 纵向继续外拖 ${oy.toFixed(0)}px → 页面`)
        this.page.scrollBy(-oy)
      }
    }
    if (this.owner === 'zoom') this.overflowAcc = vec() // 目标也动不了: 丢弃溢出
  }

  private handoff(target: RegionId, msg: string) {
    this.owner = target
    this.regionPath.push(target)
    this.zoom.clearPointers()
    this.overflowAcc = vec()
    this.pushLog('handoff', msg)
  }

  pointerUp(id: number) {
    const p = this.pointers.get(id)
    if (!p) return
    const wasPinching = this.zoom.pinching
    this.zoom.removePointer(id)
    this.pointers.delete(id)
    const dt = performance.now() - p.downAt
    if (this.pointers.size === 0) {
      if (this.maxDist <= SLOP && dt <= TAP_MAX_MS) {
        this.pushLog('tap', `@ ${p.region} (${dt.toFixed(0)}ms)`)
      }
      this.endSession('up')
    } else {
      this.pushLog('up', `#${id} 抬起, 剩 ${this.pointers.size} 指`)
      if (wasPinching && !this.zoom.pinching && this.zoom.pointerCount === 1) {
        this.pushLog('pan', '恢复单指拖图 (锚点重定位, 不跳位)')
      }
    }
    this.onChange()
  }

  pointerCancel(id: number) {
    const p = this.pointers.get(id)
    if (!p) return
    this.zoom.removePointer(id)
    this.pointers.delete(id)
    this.pushLog('cancel', `#${id} 被系统取消`)
    if (this.pointers.size === 0) {
      this.zoom.clearPointers()
      this.strip.endGesture()
      this.owner = null
      this.dirLock = null
      this.primaryId = null
      this.overflowAcc = vec()
      this.pushLog('reset', '会话已清理, 下次从干净状态开始')
    }
    this.onChange()
  }

  private endSession(reason: string) {
    if (this.strip.dragging) {
      const before = this.strip.offset
      this.strip.endGesture()
      if (this.owner === 'strip' || before !== this.strip.offset) {
        this.pushLog('snap', `图片条 → 第 ${this.strip.index + 1} 张`)
      }
    }
    this.clickSuppressed = this.maxDist > SLOP
    this.pushLog('end', `手势结束 (${reason}) 路径: ${this.regionPath.join(' → ')}`)
    this.owner = null
    this.dirLock = null
    this.primaryId = null
    this.overflowAcc = vec()
  }

  /** 按钮点击前调用: 本次手势若发生过位移则吞掉这次 click */
  takeSuppressClick(): boolean {
    const s = this.clickSuppressed
    this.clickSuppressed = false
    return s
  }

  wheel(dy: number) {
    this.page.scrollBy(dy)
    this.pushLog('wheel', `页面滚动 ${dy > 0 ? '+' : ''}${dy.toFixed(0)}px`)
    this.onChange()
  }

  resetAll() {
    this.zoom.resetTransform()
    this.strip.reset()
    this.page.reset()
    this.pointers.clear()
    this.owner = null
    this.dirLock = null
    this.regionPath = []
    this.primaryId = null
    this.overflowAcc = vec()
    this.maxDist = 0
    this.clickSuppressed = false
    this.pushLog('reset-all', '状态归零: 图 1x 居中, 图片条第 1 张, 页面回顶')
    this.onChange()
  }

  snapshot(): Snapshot {
    const r = (n: number) => Math.round(n * 100) / 100
    return {
      scale: r(this.zoom.scale),
      tx: r(this.zoom.tx),
      ty: r(this.zoom.ty),
      stripIndex: this.strip.index,
      stripOffset: r(this.strip.offset),
      stripDragging: this.strip.dragging,
      pageScroll: r(this.page.scroll),
      pageMax: r(this.page.max),
      owner: this.owner ?? '-',
      dirLock: this.dirLock,
      regionPath: [...this.regionPath],
      activePointers: this.pointers.size,
      pinching: this.zoom.pinching,
    }
  }
}
