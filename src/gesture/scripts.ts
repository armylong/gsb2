// 可重放的输入脚本：坐标用「区域 + 比例」表示，重放时按当时布局换算成 client 坐标，
// 以真实 PointerEvent 走和同一条 DOM 管线。每段脚本带期望终态，可核对图位与页位。
import type { GestureEngine, RegionId } from './engine'

export interface ScriptEvent {
  t: number
  type: 'down' | 'move' | 'up' | 'cancel'
  id: number
  region: RegionId
  fx: number // 相对区域宽的比例(可 <0 或 >1, 表示拖出区域)
  fy: number
}

export interface Metrics {
  zoomW: number
  zoomH: number
  stripStep: number
  pageVpH: number
}

export type ExpectVal = number | ((m: Metrics) => number)
export type ExpectField = 'scale' | 'tx' | 'ty' | 'stripIndex' | 'stripOffset' | 'pageScroll'

export interface Script {
  id: string
  name: string
  description: string
  events: ScriptEvent[]
  expect: Partial<Record<ExpectField, ExpectVal>>
}

class B {
  evs: ScriptEvent[] = []
  t = 0
  step(dt = 16) {
    this.t += dt
  }
  private push(type: ScriptEvent['type'], id: number, region: RegionId, fx: number, fy: number, dt: number) {
    this.t += dt
    this.evs.push({ t: this.t, type, id, region, fx, fy })
  }
  down(id: number, region: RegionId, fx: number, fy: number, dt = 0) {
    this.push('down', id, region, fx, fy, dt)
  }
  move(id: number, region: RegionId, fx: number, fy: number, dt = 16) {
    this.push('move', id, region, fx, fy, dt)
  }
  up(id: number, region: RegionId, fx: number, fy: number, dt = 16) {
    this.push('up', id, region, fx, fy, dt)
  }
  cancel(id: number, region: RegionId, fx: number, fy: number, dt = 16) {
    this.push('cancel', id, region, fx, fy, dt)
  }
}

/** 双指从 (0.4/0.6, 0.5) 张到 (p1x/p2x, 0.5)，中点保持在视口中心 */
function pinchOut(b: B, p1x: number, p2x: number) {
  const steps = 3
  const a0 = 0.4
  const b0 = 0.6
  for (let i = 1; i <= steps; i++) {
    b.move(1, 'zoom', a0 + ((p1x - a0) * i) / steps, 0.5)
    b.move(2, 'zoom', b0 + ((p2x - b0) * i) / steps, 0.5)
  }
}

function edgeHandoff(): Script {
  const b = new B()
  // 先双指放大到 4x (指距 0.2W → 0.8W)，中点不动 → tx=ty=-1.5W
  b.down(1, 'zoom', 0.4, 0.5)
  b.down(2, 'zoom', 0.6, 0.5, 16)
  pinchOut(b, 0.1, 0.9)
  b.up(1, 'zoom', 0.1, 0.5, 32)
  b.up(2, 'zoom', 0.9, 0.5, 16)
  // 单指从图内向左长拖，越过左缘继续外拖 → 交接给图片条
  b.down(3, 'zoom', 0.95, 0.5, 120)
  for (const fx of [0.5, 0, -0.5, -1, -1.5, -2]) b.move(3, 'zoom', fx, 0.5, 32)
  b.up(3, 'zoom', -2, 0.5, 32)
  return {
    id: 'edge-handoff',
    name: '图边交接',
    description: '双指放大到 4x 后单指向左拖，到图左缘继续外拖 → 横向交接给图片条，最终停在第 2 张。',
    events: b.evs,
    expect: {
      scale: 4,
      tx: (m) => -3 * m.zoomW, // 4x 时左缘贴齐: tx = -(scale-1)*W
      ty: (m) => -1.5 * m.zoomH,
      stripIndex: 1,
      stripOffset: (m) => -m.stripStep,
      pageScroll: 0,
    },
  }
}

function pinchJoinLeave(): Script {
  const b = new B()
  b.down(1, 'zoom', 0.4, 0.5)
  b.down(2, 'zoom', 0.6, 0.5, 100) // 中途加入第二指
  pinchOut(b, 0.3, 0.7) // 放大到 2x, 中点不动 → tx=ty=-0.5W
  b.up(2, 'zoom', 0.7, 0.5, 100) // 松掉第二指
  b.move(1, 'zoom', 0.2, 0.4, 32) // 剩余手指继续拖: (-0.1W, -0.1H), 不应跳位
  b.up(1, 'zoom', 0.2, 0.4, 32)
  return {
    id: 'pinch-join-leave',
    name: '第二指出入',
    description: '单指按住 → 第二指加入变缩放(锚点不动) → 松掉第二指继续拖。终态若与手算一致即证明无跳位。',
    events: b.evs,
    expect: {
      scale: 2,
      tx: (m) => -0.6 * m.zoomW,
      ty: (m) => -0.6 * m.zoomH,
      stripIndex: 0,
      stripOffset: 0,
      pageScroll: 0,
    },
  }
}

function cancelResume(): Script {
  const b = new B()
  b.down(1, 'page', 0.5, 0.6)
  b.move(1, 'page', 0.5, 0.5, 32)
  b.move(1, 'page', 0.5, 0.4, 32)
  b.cancel(1, 'page', 0.5, 0.4, 32) // 系统取消(如来电/手势被抢)
  b.down(2, 'page', 0.5, 0.6, 120) // 下一次手势应从干净状态开始
  b.move(2, 'page', 0.5, 0.5, 32)
  b.up(2, 'page', 0.5, 0.5, 32)
  return {
    id: 'cancel-resume',
    name: '取消后恢复',
    description: '纵向滚动中被 pointercancel 打断，会话清理后再次拖动仍正常累计滚动。',
    events: b.evs,
    expect: {
      pageScroll: (m) => 0.3 * m.pageVpH, // 3 次 -0.1 视口高的拖动
      scale: 1,
      tx: 0,
      ty: 0,
      stripIndex: 0,
    },
  }
}

function diagonalLock(): Script {
  const b = new B()
  b.down(1, 'zoom', 0.5, 0.5)
  b.move(1, 'zoom', 0.46, 0.42, 32) // 斜向, 纵向占优 → 锁定页面
  b.move(1, 'zoom', 0.43, 0.32, 32)
  b.move(1, 'zoom', 0.4, 0.2, 32)
  b.up(1, 'zoom', 0.4, 0.2, 32)
  return {
    id: 'diagonal-lock',
    name: '斜向锁定',
    description: '普通大小下斜着拖，纵向先占优 → 只滚页面，图片条一动不动。',
    events: b.evs,
    expect: {
      pageScroll: (m) => 0.3 * m.zoomH, // 纵向累计 -0.3 * 图高
      stripIndex: 0,
      stripOffset: 0,
      scale: 1,
      tx: 0,
      ty: 0,
    },
  }
}

function oneCardSwipe(): Script {
  const b = new B()
  // 第一次长划: 位移远超一张, 但只走一张
  b.down(1, 'zoom', 0.6, 0.5)
  b.move(1, 'zoom', 0.3, 0.5, 32)
  b.move(1, 'zoom', -0.2, 0.5, 32)
  b.move(1, 'zoom', -0.8, 0.5, 32)
  b.up(1, 'zoom', -0.8, 0.5, 32)
  // 第二次长划: 再走一张
  b.down(2, 'zoom', 0.6, 0.5, 120)
  b.move(2, 'zoom', 0.1, 0.5, 32)
  b.move(2, 'zoom', -0.6, 0.5, 32)
  b.up(2, 'zoom', -0.6, 0.5, 32)
  return {
    id: 'one-card-swipe',
    name: '一划一张',
    description: '普通大小下两次快速长划，每次连续横划最多走一张 → 最终停在第 3 张。',
    events: b.evs,
    expect: {
      stripIndex: 2,
      stripOffset: (m) => -2 * m.stripStep,
      pageScroll: 0,
      scale: 1,
    },
  }
}

export const SCRIPTS: Script[] = [edgeHandoff(), pinchJoinLeave(), cancelResume(), diagonalLock(), oneCardSwipe()]

export interface CheckRow {
  field: string
  want: number
  got: number
  pass: boolean
}

export function checkExpect(engine: GestureEngine, script: Script, m: Metrics): CheckRow[] {
  const snap = engine.snapshot() as unknown as Record<string, number>
  const rows: CheckRow[] = []
  for (const [field, ev] of Object.entries(script.expect)) {
    const want = typeof ev === 'function' ? ev(m) : (ev as number)
    const got = snap[field]
    const tol = field === 'scale' ? 0.01 : field === 'stripIndex' ? 0 : 1.5
    rows.push({ field, want: Math.round(want * 100) / 100, got, pass: Math.abs(got - want) <= tol })
  }
  return rows
}
