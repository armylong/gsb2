// 几何与重复排布：把一个单元变成无限花型，再按打样纸裁切
import type { Pt, RepeatParams, RowRule, Shape, TileRef, UnitDef } from './types'

export const EPS = 0.5

export function dist(a: Pt, b: Pt): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

/** 把点夹回单元边界内 */
export function clampToUnit(p: Pt, size: number): Pt {
  return {
    x: Math.min(size, Math.max(0, p.x)),
    y: Math.min(size, Math.max(0, p.y)),
  }
}

/** 每一行相对上一行的变换：缩放系数（负=翻面）+ 横向位移 */
export function rowTransform(rule: RowRule, px: number): { sx: number; sy: number; dx: number } {
  switch (rule) {
    case 'half':
      return { sx: 1, sy: 1, dx: px / 2 }
    case 'flipH':
      // 水平翻面：以片中心为轴，翻面后左移一个横向重复距，保证接缝位置不变
      return { sx: -1, sy: 1, dx: -px }
    case 'flipV':
      // 垂直翻面不产生横向位移
      return { sx: 1, sy: -1, dx: 0 }
    case 'none':
    default:
      return { sx: 1, sy: 1, dx: 0 }
  }
}

/** 生成覆盖矩形 [minX,maxX]×[minY,maxY] 所需的全部片 */
export function tilesForRect(rep: RepeatParams, minX: number, minY: number, maxX: number, maxY: number): TileRef[] {
  const { pitchX: px, pitchY: py, rule } = rep
  if (px <= 0 || py <= 0) return []
  const t = rowTransform(rule, px)
  const r0 = Math.floor((minY - EPS) / py) - 1
  const r1 = Math.ceil((maxY + EPS) / py) + 1
  const tiles: TileRef[] = []
  for (let row = r0; row <= r1; row++) {
    const y = row * py
    // 第 row 行的横向累积：奇数行才应用规则，偶数行恒等
    const odd = ((row % 2) + 2) % 2 === 1
    const sx = odd ? t.sx : 1
    const sy = odd ? t.sy : 1
    const dx = odd ? t.dx : 0
    const c0 = Math.floor((minX - dx - EPS) / px) - 1
    const c1 = Math.ceil((maxX - dx + EPS) / px) + 1
    for (let col = c0; col <= c1; col++) {
      tiles.push({ col, row, x: col * px + dx, y, sx, sy })
    }
  }
  return tiles
}

/** 点在某片内的单元坐标（用于「这片来自单元哪里」的反查高亮） */
export function pointInTile(p: Pt, tile: TileRef): Pt {
  // 花型坐标 q = tile.x + sx * u （sx=-1 时 u 沿反向）
  return {
    x: (p.x - tile.x) / tile.sx,
    y: (p.y - tile.y) / tile.sy,
  }
}

/** 单元坐标 -> 某片内花型坐标 */
export function pointToTile(u: Pt, tile: TileRef): Pt {
  return { x: tile.x + tile.sx * u.x, y: tile.y + tile.sy * u.y }
}

/** 一个形状经过片变换后的点序列 */
export function shapeInTile(shape: Shape, tile: TileRef): Pt[] {
  return shape.points.map((u) => pointToTile(u, tile))
}

// ---------- 接缝分析 ----------

export type EdgeName = 'left' | 'right' | 'top' | 'bottom'

interface RawEdgeHit {
  edge: EdgeName
  at: number
  shapeId: string
  pt: Pt
  /** 形状的整条边压在单元边界上（而非只是一个端点碰边） */
  flush: boolean
}

/** 收集形状与单元四条边的全部接触：端点、压边直段（角点同时算两条边） */
export function edgeEndpoints(unit: UnitDef): RawEdgeHit[] {
  const s = unit.size
  const out: RawEdgeHit[] = []
  const push = (edge: EdgeName, at: number, shapeId: string, pt: Pt, flush: boolean) => {
    const o = out.find((x) => x.edge === edge && x.shapeId === shapeId && Math.abs(x.at - at) <= EPS)
    if (!o) {
      out.push({ edge, at, shapeId, pt, flush })
    } else if (flush) {
      // 同一接触点后被压边段覆盖时升级为压边（闭合多边形收尾段的情况）
      o.flush = true
    }
  }
  for (const sh of unit.shapes) {
    const n = sh.points.length
    // 闭合多边形的收尾段（末点 -> 首点）也要检查；开放折线没有这段
    const segCount = sh.closed ? n : n - 1
    const onLeft = (p: Pt) => Math.abs(p.x) <= EPS
    const onRight = (p: Pt) => Math.abs(p.x - s) <= EPS
    const onTop = (p: Pt) => Math.abs(p.y) <= EPS
    const onBottom = (p: Pt) => Math.abs(p.y - s) <= EPS

    // 第一遍：压边直段（先注册，保证同位置接触点带 flush 标记）
    for (let k = 0; k < segCount; k++) {
      const a = sh.points[k]
      const b = sh.points[(k + 1) % n]
      if (Math.abs(a.x - b.x) <= EPS && ((onLeft(a) && onLeft(b)) || (onRight(a) && onRight(b)))) {
        const edge: EdgeName = onLeft(a) ? 'left' : 'right'
        const y0 = Math.max(0, Math.min(a.y, b.y))
        const y1 = Math.min(s, Math.max(a.y, b.y))
        push(edge, y0, sh.id, { x: a.x, y: y0 }, true)
        push(edge, y1, sh.id, { x: a.x, y: y1 }, true)
      }
      if (Math.abs(a.y - b.y) <= EPS && ((onTop(a) && onTop(b)) || (onBottom(a) && onBottom(b)))) {
        const edge: EdgeName = onTop(a) ? 'top' : 'bottom'
        const x0 = Math.max(0, Math.min(a.x, b.x))
        const x1 = Math.min(s, Math.max(a.x, b.x))
        push(edge, x0, sh.id, { x: x0, y: a.y }, true)
        push(edge, x1, sh.id, { x: x1, y: a.y }, true)
      }
    }
    // 第二遍：普通端点接触（落在压边段区间内的点跳过，弧顶恰好压边时不算独立出边点）
    for (const p of sh.points) {
      const covered = (edge: EdgeName, at: number) =>
        out.some((o) => {
          if (o.edge !== edge || o.shapeId !== sh.id || !o.flush) return false
          // 压边段以两端点各存一条记录，同边同形状的 flush 点对构成区间
          const mates = out.filter((m) => m.edge === edge && m.shapeId === sh.id && m.flush)
          return mates.some((m1) => mates.some((m2) => at >= Math.min(m1.at, m2.at) - EPS && at <= Math.max(m1.at, m2.at) + EPS))
        })
      if (onLeft(p) && !covered('left', p.y)) push('left', p.y, sh.id, p, false)
      if (onRight(p) && !covered('right', p.y)) push('right', p.y, sh.id, p, false)
      if (onTop(p) && !covered('top', p.x)) push('top', p.x, sh.id, p, false)
      if (onBottom(p) && !covered('bottom', p.x)) push('bottom', p.x, sh.id, p, false)
    }
  }
  return out
}

/**
 * 接缝对读：
 * - 角点（at=0 或 size）在四片交汇处自动闭合，记「角落重复」；
 * - 压边直段按「同形状、同区间」在对边配对（半圆直边这类跨边形状）；
 * - 其余出边端点必须在对边同高度有对应端点，否则为漏接。
 */
export interface PairInfo {
  edge: EdgeName
  at: number
  to: number
  shapeId: string
  matched: boolean
  corner: boolean
  flush: boolean
}

export function pairAcrossEdges(unit: UnitDef, tol = 1.01): PairInfo[] {
  const s = unit.size
  const hits = edgeEndpoints(unit)
  const isCorner = (at: number) => at <= tol || Math.abs(at - s) <= tol

  const analyze = (a: EdgeName, b: EdgeName): PairInfo[] => {
    const A = hits.filter((h) => h.edge === a)
    const B = hits.filter((h) => h.edge === b)
    const res: PairInfo[] = []
    const usedB = new Set<number>()

    // 压边段：对边找区间一致的段即可（接缝两侧可以是不同形状，如左/右半圆）
    const emittedCorner = new Set<string>()
    for (const ha of A.filter((h) => h.flush)) {
      const j = B.findIndex((hb, i) => !usedB.has(i) && hb.flush && Math.abs(hb.at - ha.at) <= tol)
      if (j >= 0) {
        usedB.add(j)
        res.push({ edge: a, at: ha.at, to: B[j].at, shapeId: ha.shapeId, matched: true, corner: isCorner(ha.at), flush: true })
      } else {
        res.push({ edge: a, at: ha.at, to: ha.at, shapeId: ha.shapeId, matched: false, corner: isCorner(ha.at), flush: true })
      }
      if (isCorner(ha.at)) emittedCorner.add(`${a}@${Math.round(ha.at)}`)
    }
    // 对边独有的压边段（漏接的另一半）
    B.filter((h) => h.flush).forEach((hb, i) => {
      if (!usedB.has(i)) {
        res.push({ edge: b, at: hb.at, to: hb.at, shapeId: hb.shapeId, matched: false, corner: isCorner(hb.at), flush: true })
        if (isCorner(hb.at)) emittedCorner.add(`${b}@${Math.round(hb.at)}`)
      }
    })
    // 普通端点（排除压边段端点与角点，角点最后统一处理）
    const plainA = A.filter((h) => !h.flush && !isCorner(h.at))
    const plainB = B.filter((h) => !h.flush && !isCorner(h.at))
    for (const ha of plainA) {
      const j = plainB.findIndex((hb, i) => !usedB.has(i) && Math.abs(hb.at - ha.at) <= tol)
      if (j >= 0) {
        usedB.add(j)
        res.push({ edge: a, at: ha.at, to: plainB[j].at, shapeId: ha.shapeId, matched: true, corner: false, flush: false })
      } else {
        res.push({ edge: a, at: ha.at, to: ha.at, shapeId: ha.shapeId, matched: false, corner: false, flush: false })
      }
    }
    for (let i = 0; i < plainB.length; i++) {
      if (!usedB.has(i)) {
        const hb = plainB[i]
        res.push({ edge: b, at: hb.at, to: hb.at, shapeId: hb.shapeId, matched: false, corner: false, flush: false })
      }
    }
    // 角点：按 边+位置 去重后统一标角落重复（同位置多个形状/多次命中只显示一行）
    const seen = new Set<string>(emittedCorner)
    for (const h of [...A, ...B].filter((x) => isCorner(x.at))) {
      const key = `${h.edge}@${Math.round(h.at)}`
      if (seen.has(key)) continue
      seen.add(key)
      res.push({ edge: h.edge, at: h.at, to: h.at, shapeId: h.shapeId, matched: true, corner: true, flush: h.flush })
    }
    return res
  }

  return [...analyze('left', 'right'), ...analyze('top', 'bottom')]
}

/** 深拷贝参数，供「叠看两版」快照使用 */
export function snapshot<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T
}
