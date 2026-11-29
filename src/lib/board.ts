/**
 * 分数面积板领域模型
 *
 * 坐标系：以"旧单位"为 1×1 的物理坐标系（物理尺寸，不随单位框变化）。
 *  - 单位框 [0,W]×[0,H]（初始 W=H=1）
 *  - 竖选（蓝）：x 方向的连续条带 x∈[x0,x1]，纵向贯穿整框
 *  - 横选（橙）：y 方向的连续条带 y∈[y0,y1]，横向贯穿整框
 *  - 交叠 = 两条带的矩形交集
 *
 * 选区存"物理边界"而不是格子序号，所以：
 *  - 换等分数时可以精确判断旧边界落不落在新格线上；
 *  - 改单位框宽度时，固定面积模式下片不动、只裁切，比例自然改变。
 */
import type { Frac } from './frac.ts'
import {
  ONE, ZERO, add, sub, mul, div, eq, cmp, frac, gcd, reduce,
  min as fmin, max as fmax, clamp, fmt as fmtFrac, fmtEq,
} from './frac.ts'

export interface Rect { x0: Frac; y0: Frac; x1: Frac; y1: Frac }
export interface Band { lo: Frac; hi: Frac } // 一维条带，物理坐标
export type Axis = 'x' | 'y'

export interface Tile extends Rect {
  id: string
  flipped: boolean
  /** 原始创建尺寸（翻转用） */
  w0: Frac
  h0: Frac
}

export interface BoardState {
  /** 单位框物理宽/高（物理坐标系，初始为 1） */
  W: Frac
  H: Frac
  cols: number
  rows: number
  vBand: Band | null // 竖选（蓝）
  hBand: Band | null // 横选（橙）
  tiles: Tile[]
}

export interface MismatchEdge {
  axis: Axis
  boundary: Frac   // 旧边界（物理坐标）
  lo: Frac         // 左侧新格线
  hi: Frac         // 右侧新格线
}

export interface DivisionMismatch {
  axis: Axis
  /** 能落在新格线上的边界（无需处理） */
  aligned: Frac[]
  /** 对不上的边界 */
  edges: MismatchEdge[]
}

// ---------- 基础构造 ----------

export function initialState(): BoardState {
  return {
    W: { ...ONE }, H: { ...ONE },
    cols: 5, rows: 4,
    vBand: { lo: frac(1, 5), hi: frac(3, 5) },
    hBand: { lo: frac(1, 4), hi: frac(3, 4) },
    tiles: [],
  }
}

export function gridLines(count: number): Frac[] {
  return Array.from({ length: count + 1 }, (_, i) => frac(i, count))
}

export function onGrid(x: Frac, count: number): boolean {
  // x = k/count  <=>  x.n*count 是 x.d 的整数倍
  return (x.n * count) % x.d === 0
}

export function gridIndex(x: Frac, count: number): number {
  return (x.n * count) / x.d
}

/** 找新网格中夹住 x 的相邻两条格线 */
export function neighboringGridLines(x: Frac, count: number): [Frac, Frac] {
  const v = (x.n * count) / x.d // x*count（可能非整数）
  const k = Math.floor(v)
  return [frac(Math.max(0, k), count), frac(Math.min(count, k + 1), count)]
}

// ---------- 等分数变更（要求 2、3 的核心） ----------

/**
 * 纯分析：把某一轴的等分数改成 newCount，哪些旧选区边界对不上。
 * 不修改状态，供弹窗决定"保留实际边界 / 改成整格"。
 */
export function analyzeDivisionChange(
  state: BoardState, axis: Axis, newCount: number,
): DivisionMismatch {
  const band = axis === 'x' ? state.vBand : state.hBand
  const aligned: Frac[] = []
  const edges: MismatchEdge[] = []
  if (!band) return { axis, aligned, edges }
  for (const b of [band.lo, band.hi]) {
    if (onGrid(b, newCount)) {
      aligned.push(b)
    } else {
      const [lo, hi] = neighboringGridLines(b, newCount)
      edges.push({ axis, boundary: b, lo, hi })
    }
  }
  return { axis, aligned, edges }
}

/** 直接换等分数，保留物理边界（可能不贴新格线） */
export function setDivisionKeep(state: BoardState, axis: Axis, newCount: number): BoardState {
  return axis === 'x' ? { ...state, cols: newCount } : { ...state, rows: newCount }
}

/** 把一条对不上的边界吸附到指定格线（整格化） */
export function snapEdge(state: BoardState, axis: Axis, boundary: Frac, target: Frac): BoardState {
  const key = axis === 'x' ? 'vBand' : 'hBand'
  const band = state[key]
  if (!band) return state
  const next: Band = {
    lo: eq(band.lo, boundary) ? target : band.lo,
    hi: eq(band.hi, boundary) ? target : band.hi,
  }
  if (cmp(next.hi, next.lo) <= 0) return state // 不允许退化
  return { ...state, [key]: next }
}

/** 表头点选：选第 i..j 格（连续几份），选区永远贴当前格线 */
export function selectGridRange(state: BoardState, axis: Axis, i: number, j: number): BoardState {
  const count = axis === 'x' ? state.cols : state.rows
  const lo = Math.min(i, j), hi = Math.max(i, j)
  const band: Band = { lo: frac(lo, count), hi: frac(hi + 1, count) }
  return axis === 'x' ? { ...state, vBand: band } : { ...state, hBand: band }
}

// ---------- 单位框缩放（要求 3） ----------

export type ResizeMode = 'fixed' | 'scale'

/**
 * 改单位框宽度。
 * fixed（固定实际染色面积）：片保持物理位置不动，超出新框的部分被裁掉（状态里仍保留原边界用于绘制）。
 * scale（按比例一起缩放）：片的物理坐标乘 W'/W，占比不变。
 * 高度只支持比例缩放（教学聚焦在宽窄）。
 */
export function resizeFrame(state: BoardState, newW: Frac, newH: Frac, mode: ResizeMode): BoardState {
  newW = clamp(newW, frac(1, 12), frac(3, 2))
  newH = clamp(newH, frac(1, 2), frac(3, 2))
  if (mode === 'scale') {
    const sx = div(newW, state.W)
    const sy = div(newH, state.H)
    const mapBand = (b: Band | null): Band | null =>
      b ? { lo: mul(b.lo, sx), hi: mul(b.hi, sx) } : null
    const tiles = state.tiles.map(t => ({
      ...t,
      x0: mul(t.x0, sx), x1: mul(t.x1, sx),
      y0: mul(t.y0, sy), y1: mul(t.y1, sy),
      w0: mul(t.w0, sx), h0: mul(t.h0, sy),
    }))
    return { ...state, W: newW, H: newH, vBand: mapBand(state.vBand), hBand: mapBandY(state.hBand, sy), tiles }
  }
  // fixed：片不动
  return { ...state, W: newW, H: newH }
}

function mapBandY(b: Band | null, sy: Frac): Band | null {
  return b ? { lo: mul(b.lo, sy), hi: mul(b.hi, sy) } : null
}

/** 把条带与单位框求交，得到框内可见部分（fixed 模式裁边用） */
export function clipBandToFrame(band: Band | null, frameSize: Frac): Band | null {
  if (!band) return null
  const lo = fmax(band.lo, ZERO)
  const hi = fmin(band.hi, frameSize)
  if (cmp(hi, lo) <= 0) return null
  return { lo, hi }
}

export function bandWidth(b: Band | null): Frac {
  return b ? sub(b.hi, b.lo) : ZERO
}

// ---------- 面积读数（精确分数，要求 1、3、6） ----------

export interface Metrics {
  vFrac: Frac | null      // 竖选占单位框比例（框内面积，因框面积=W·H 而条带贯穿）
  hFrac: Frac | null
  overlapFrac: Frac | null // 交叠占单位框比例
  vArea: Frac | null       // 物理面积（框内）
  hArea: Frac | null
  overlapArea: Frac | null
  vCut: Frac               // 竖选被裁掉的物理面积
  hCut: Frac               // 横选被裁掉的物理面积（横向贯穿，宽度方向不裁；保留对称字段）
}

export function computeMetrics(s: BoardState): Metrics {
  const vIn = clipBandToFrame(s.vBand, s.W)
  const hIn = clipBandToFrame(s.hBand, s.H)
  const frameArea = mul(s.W, s.H)

  const vArea = vIn ? mul(bandWidth(vIn), s.H) : null
  const hArea = hIn ? mul(s.W, bandWidth(hIn)) : null

  let overlapArea: Frac | null = null
  if (vIn && hIn) overlapArea = mul(bandWidth(vIn), bandWidth(hIn))

  const vFull = s.vBand ? mul(bandWidth(s.vBand), s.H) : ZERO
  const vCut = vArea ? sub(vFull, vArea) : ZERO

  return {
    vFrac: vArea ? div(vArea, frameArea) : null,
    hFrac: hArea ? div(hArea, frameArea) : null,
    overlapFrac: overlapArea ? div(overlapArea, frameArea) : null,
    vArea, hArea, overlapArea,
    vCut, hCut: ZERO,
  }
}

// ---------- 透明小片（要求 4） ----------

let tileSeq = 0
export function makeTile(w: Frac, h: Frac, x = ZERO, y = ZERO): Tile {
  tileSeq += 1
  return {
    id: `tile-${Date.now().toString(36)}-${tileSeq}`,
    x0: x, y0: y, x1: add(x, w), y1: add(y, h),
    flipped: false, w0: w, h0: h,
  }
}

export function moveTile(t: Tile, x0: Frac, y0: Frac): Tile {
  const w = sub(t.x1, t.x0), h = sub(t.y1, t.y0)
  return { ...t, x0, y0, x1: add(x0, w), y1: add(y0, h) }
}

/** 翻转：绕中心转 90°，宽高互换，中心不动 */
export function flipTile(t: Tile): Tile {
  const w = sub(t.x1, t.x0), h = sub(t.y1, t.y0)
  const cx = div(add(t.x0, t.x1), frac(2))
  const cy = div(add(t.y0, t.y1), frac(2))
  return {
    ...t,
    flipped: !t.flipped,
    x0: sub(cx, div(h, frac(2))), x1: add(cx, div(h, frac(2))),
    y0: sub(cy, div(w, frac(2))), y1: add(cy, div(w, frac(2))),
  }
}

function intersectRect(a: Rect, b: Rect): Rect | null {
  const x0 = fmax(a.x0, b.x0), y0 = fmax(a.y0, b.y0)
  const x1 = fmin(a.x1, b.x1), y1 = fmin(a.y1, b.y1)
  if (cmp(x1, x0) <= 0 || cmp(y1, y0) <= 0) return null
  return { x0, y0, x1, y1 }
}

function rectArea(r: Rect): Frac {
  return mul(sub(r.x1, r.x0), sub(r.y1, r.y0))
}

/**
 * 多个矩形的并集面积（重叠不重复计数）。
 * 用坐标压缩得到精确分数结果：收集所有 x、y 边界，切成小格，
 * 每个小格要么完全被覆盖要么完全不被覆盖，不存在近似。
 * clipToFrame 时同时返回框内/框外两部分。
 */
export function unionArea(rects: Rect[], frame?: { W: Frac; H: Frac }): {
  inside: Frac
  outside: Frac
  total: Frac
} {
  if (rects.length === 0) return { inside: ZERO, outside: ZERO, total: ZERO }
  const xs = uniqueSorted(rects.flatMap(r => [r.x0, r.x1]))
  const ys = uniqueSorted(rects.flatMap(r => [r.y0, r.y1]))
  let total = ZERO, inside = ZERO
  const fr: Rect | null = frame
    ? { x0: ZERO, y0: ZERO, x1: frame.W, y1: frame.H }
    : null
  for (let i = 0; i < xs.length - 1; i++) {
    for (let j = 0; j < ys.length - 1; j++) {
      const cell: Rect = { x0: xs[i], x1: xs[i + 1], y0: ys[j], y1: ys[j + 1] }
      if (rects.some(r => intersectRect(r, cell))) {
        const a = rectArea(cell)
        total = add(total, a)
        if (fr) {
          // 小格可能横跨框边界，按实际相交面积计入框内
          const overlap = intersectRect(cell, fr)
          if (overlap) inside = add(inside, rectArea(overlap))
        } else {
          inside = add(inside, a)
        }
      }
    }
  }
  return { inside, outside: sub(total, inside), total }
}

function uniqueSorted(xs: Frac[]): Frac[] {
  const out: Frac[] = []
  for (const x of xs) {
    if (!out.some(y => eq(y, x))) out.push(x)
  }
  return out.sort((a, b) => cmp(a, b))
}

/** 小片与某个选区条带（框内部分）的重叠面积，用于"验证面积是否相同" */
export function tileOverlapWithBand(
  tiles: Tile[], band: Band | null, axis: Axis, frame: { W: Frac; H: Frac },
): Frac {
  if (!band) return ZERO
  const target: Rect = axis === 'x'
    ? { x0: fmax(band.lo, ZERO), x1: fmin(band.hi, frame.W), y0: ZERO, y1: frame.H }
    : { x0: ZERO, x1: frame.W, y0: fmax(band.lo, ZERO), y1: fmin(band.hi, frame.H) }
  const clipped = intersectRect(target, { x0: ZERO, y0: ZERO, x1: frame.W, y1: frame.H })
  if (!clipped) return ZERO
  const pieces = tiles
    .map(t => intersectRect(t, clipped))
    .filter((r): r is Rect => r !== null)
  return unionArea(pieces).total
}

// ---------- 面积式（要求 5：每步上方留当时的面积式） ----------

export interface AreaExpression {
  lines: string[]
}

export function buildExpression(s: BoardState): AreaExpression {
  const m = computeMetrics(s)
  const lines: string[] = []
  const frameArea = mul(s.W, s.H)
  const frameStr = eq(frameArea, ONE) ? '1' : `${fmtFrac(s.W)}×${fmtFrac(s.H)}`

  if (s.vBand) {
    const w = bandWidth(clipBandToFrame(s.vBand, s.W) ?? s.vBand)
    lines.push(`蓝选（竖）：宽 ${fmtFrac(w)} × 高 ${fmtFrac(s.H)} = ${fmtEq(mul(w, s.H))}，占整块 ${m.vFrac ? fmtEq(m.vFrac!) : '0'}`)
    if (!eq(m.vCut, ZERO)) {
      lines.push(`　└ 超出新框被裁掉 ${fmtEq(m.vCut)}（原染色面积不变，框内只剩这些，比例随之改变）`)
    }
  }
  if (s.hBand) {
    const h = bandWidth(clipBandToFrame(s.hBand, s.H) ?? s.hBand)
    lines.push(`橙选（横）：宽 ${fmtFrac(s.W)} × 高 ${fmtFrac(h)} = ${fmtEq(mul(s.W, h))}，占整块 ${m.hFrac ? fmtEq(m.hFrac!) : '0'}`)
  }
  if (s.vBand && s.hBand && m.overlapFrac) {
    const vIn = clipBandToFrame(s.vBand, s.W)!
    const hIn = clipBandToFrame(s.hBand, s.H)!
    lines.push(
      `交叠：${fmtFrac(bandWidth(vIn))} × ${fmtFrac(bandWidth(hIn))} = ${fmtEq(m.overlapArea!)}，` +
      `占整块（面积 ${frameStr}）的 ${fmtEq(m.overlapFrac)}`,
    )
  }
  if (s.tiles.length > 0) {
    const u = unionArea(s.tiles, { W: s.W, H: s.H })
    lines.push(`透明小片并集：共 ${fmtEq(u.total)}（重叠只算一次），框内 ${fmtEq(u.inside)}，框外 ${fmtEq(u.outside)}`)
  }
  if (lines.length === 0) lines.push('（还没有选区）')
  return { lines }
}

// ---------- 常用预设分数 ----------

export const FRAC_PRESETS: Frac[] = [
  frac(1, 2), frac(1, 3), frac(2, 3), frac(3, 4),
  frac(1, 5), frac(2, 5), frac(3, 5), frac(4, 5),
  frac(1, 6), frac(5, 6), frac(1, 8), frac(7, 8),
]

export { gcd, reduce, frac }
