import type { BlockResult, Scenery, Vec3 } from './types'

/**
 * 统一判断口径(平面与侧面同一条规则):
 *   把每块布景看作三维盒子: 平面 footprint [x, x+w] × [y, y+d], 竖直 [0, h]。
 *   视线是眼睛到目标的线段。线段与盒子「相交即挡」——
 *   平面恰好擦过边、侧面恰好擦过顶, 都算被挡(闭区间, 保守口径)。
 *   最先挡住的是沿线段方向参数 t 最小的那块布景, 遮挡点就是进入它 footprint 的位置。
 *
 * 实现: 对线段 P(t) = E + t·(T−E), t∈[0,1], 用 slab 法求它落在 footprint 内的
 * t 区间 [t0, t1], 再看这段上视线高度 z 的取值区间是否与 [0, h] 相交。
 */

/** 浮点容差, 仅用于数值稳定, 不改变「擦到就算挡」的闭区间口径 */
const EPS = 1e-9

export interface PlanInterval {
  sceneryId: string
  t0: number
  t1: number
}

/** 线段在平面(x,y)上穿过某布景 footprint 的 t 区间; 不相交返回 null */
export function planInterval(eye: Vec3, target: Vec3, s: Scenery): PlanInterval | null {
  const dx = target.x - eye.x
  const dy = target.y - eye.y

  let t0 = 0
  let t1 = 1

  // x 方向 slab
  if (Math.abs(dx) < EPS) {
    if (eye.x < s.x - EPS || eye.x > s.x + s.w + EPS) return null
  } else {
    let a = (s.x - eye.x) / dx
    let b = (s.x + s.w - eye.x) / dx
    if (a > b) [a, b] = [b, a]
    t0 = Math.max(t0, a)
    t1 = Math.min(t1, b)
  }

  // y 方向 slab
  if (Math.abs(dy) < EPS) {
    if (eye.y < s.y - EPS || eye.y > s.y + s.d + EPS) return null
  } else {
    let a = (s.y - eye.y) / dy
    let b = (s.y + s.d - eye.y) / dy
    if (a > b) [a, b] = [b, a]
    t0 = Math.max(t0, a)
    t1 = Math.min(t1, b)
  }

  if (t0 > t1 + EPS) return null
  return { sceneryId: s.id, t0: Math.max(0, t0), t1: Math.min(1, t1) }
}

/** 平面线段是否与某 footprint 相交(用于「移动一块板只重算受影响判断」的快速筛选) */
export function planHits(eye: Vec3, target: Vec3, s: Scenery): boolean {
  return planInterval(eye, target, s) !== null
}

/** 单块布景是否挡住视线; 挡住时返回进入 footprint 的 t */
export function blocksSegment(eye: Vec3, target: Vec3, s: Scenery): number | null {
  const iv = planInterval(eye, target, s)
  if (!iv) return null
  const dz = target.z - eye.z
  const zA = eye.z + dz * iv.t0
  const zB = eye.z + dz * iv.t1
  const zLo = Math.min(zA, zB)
  const zHi = Math.max(zA, zB)
  // 视线在该段上的高度区间 [zLo, zHi] 与布景竖直区间 [0, h] 闭区间相交即挡
  if (zLo <= s.h + EPS && zHi >= -EPS) return iv.t0
  return null
}

/** 沿线段方向找最先挡住视线的布景 */
export function firstBlocker(eye: Vec3, target: Vec3, sceneries: Scenery[]): BlockResult {
  let bestT = Infinity
  let best: Scenery | null = null
  for (const s of sceneries) {
    const t = blocksSegment(eye, target, s)
    if (t !== null && t < bestT - EPS) {
      bestT = t
      best = s
    }
  }
  if (!best) {
    return { blocked: false, blockerId: null, blockerName: null, t: null, point: null }
  }
  return {
    blocked: true,
    blockerId: best.id,
    blockerName: best.name,
    t: bestT,
    point: {
      x: eye.x + (target.x - eye.x) * bestT,
      y: eye.y + (target.y - eye.y) * bestT,
      z: eye.z + (target.z - eye.z) * bestT,
    },
  }
}

/** 视线在平面上的全长(侧面示意横轴总长) */
export function planLength(eye: Vec3, target: Vec3): number {
  return Math.hypot(target.x - eye.x, target.y - eye.y)
}

export function fmt(n: number, digits = 2): string {
  return n.toFixed(digits)
}
