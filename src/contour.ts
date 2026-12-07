// 核心算法:规则格网上的等高线提取(移动方格法 / marching squares)
// 约定:
//  - 格点值 z 存于 z[行][列],行向下、列向右,单元格 (i,j) 的四角为
//    TL=z[i][j]  TR=z[i][j+1]  BL=z[i+1][j]  BR=z[i+1][j+1]
//  - 高程“刚好等于”标高的格点按 >= 规则算作高侧,全图统一,
//    因此相邻格在共边上的落点天然一致。
//  - 任一角为空值的格子不参与追踪(数据缺口)。

export interface Pt {
  x: number // 列方向(格单位)
  y: number // 行方向(格单位)
}

export interface GridData {
  rows: number // 格子行数
  cols: number // 格子列数
  z: (number | null)[][] // (rows+1) × (cols+1) 个格点
}

export interface Segment {
  a: Pt
  b: Pt
  i: number // 所在格子行
  j: number // 所在格子列
  level: number
}

export interface Path {
  pts: Pt[]
  closed: boolean
  level: number
  cells: string[] // 依次经过的格子 "i,j"(不重复相邻)
  segIdx: number[] // 组成本路径的线段下标
}

export interface SaddleInfo {
  i: number
  j: number
  level: number
  tl: number
  tr: number
  bl: number
  br: number
  center: number // 四角均值
  centerHigh: boolean // 均值 >= 标高
  caseId: 5 | 10 // 5: TL+BR 高;10: TR+BL 高
  flipped: boolean // 用户是否手动切换了接法
}

export interface LevelContours {
  segments: Segment[]
  saddles: SaddleInfo[]
  paths: Path[]
}

export const cellKey = (i: number, j: number) => `${i},${j}`

// 边上线性内插出标高落点的参数 t(0→a 端,1→b 端)
function edgeT(za: number, zb: number, level: number): number {
  const d = zb - za
  if (d === 0) return 0.5 // 两端同值(必同等于标高),不会真正用到
  const t = (level - za) / d
  return Math.min(1, Math.max(0, t))
}

// 提取某一标高的全部线段,并记录鞍部格(两种接法的格子)
export function buildContours(
  grid: GridData,
  level: number,
  flips: Set<string>,
): LevelContours {
  const { rows, cols, z } = grid
  const segments: Segment[] = []
  const saddles: SaddleInfo[] = []

  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) {
      const tl = z[i][j]
      const tr = z[i][j + 1]
      const bl = z[i + 1][j]
      const br = z[i + 1][j + 1]
      if (tl == null || tr == null || bl == null || br == null) continue

      const h = (v: number) => (v >= level ? 1 : 0)
      const idx = h(tl) * 8 + h(tr) * 4 + h(br) * 2 + h(bl)
      if (idx === 0 || idx === 15) continue

      const T: Pt = { x: j + edgeT(tl, tr, level), y: i }
      const R: Pt = { x: j + 1, y: i + edgeT(tr, br, level) }
      const B: Pt = { x: j + edgeT(bl, br, level), y: i + 1 }
      const L: Pt = { x: j, y: i + edgeT(tl, bl, level) }
      // 两端重合的零长线段(格点恰等于标高时的退化情形)直接丢弃
      const seg = (a: Pt, b: Pt) => {
        if (Math.hypot(a.x - b.x, a.y - b.y) > 1e-9)
          segments.push({ a, b, i, j, level })
      }

      switch (idx) {
        case 1:
        case 14:
          seg(L, B)
          break
        case 2:
        case 13:
          seg(B, R)
          break
        case 3:
        case 12:
          seg(L, R)
          break
        case 4:
        case 11:
          seg(T, R)
          break
        case 6:
        case 9:
          seg(T, B)
          break
        case 7:
        case 8:
          seg(T, L)
          break
        case 5:
        case 10: {
          // 鞍部格:四个角高低交错,两种接法都合法。
          // 默认规则:四角均值 >= 标高 → 中心算高侧,等高线绕过两个高角;
          //           否则中心算低侧,等高线绕过两个低角。
          const center = (tl + tr + bl + br) / 4
          const centerHigh = center >= level
          const flipped = flips.has(cellKey(i, j))
          let centerAsHigh = flipped ? !centerHigh : centerHigh
          // case 5 (TL、BR 高):中心高 → 绕高角 (T-L, R-B);中心低 → 绕低角 (T-R, B-L)
          // case 10 正好相反
          if (idx === 10) centerAsHigh = !centerAsHigh
          if (centerAsHigh) {
            seg(T, L)
            seg(R, B)
          } else {
            seg(T, R)
            seg(B, L)
          }
          saddles.push({
            i,
            j,
            level,
            tl,
            tr,
            bl,
            br,
            center,
            centerHigh,
            caseId: idx as 5 | 10,
            flipped,
          })
          break
        }
      }
    }
  }

  return { segments, saddles, paths: joinPaths(segments, level) }
}

const keyOf = (p: Pt) => `${p.x.toFixed(6)},${p.y.toFixed(6)}`

// 把逐格线段按端点坐标接成路径;共边落点来自同一对格点值,坐标必然相同。
function joinPaths(segments: Segment[], level: number): Path[] {
  const adj = new Map<string, number[]>()
  segments.forEach((s, idx) => {
    for (const p of [s.a, s.b]) {
      const k = keyOf(p)
      const list = adj.get(k)
      if (list) list.push(idx)
      else adj.set(k, [idx])
    }
  })
  const used = new Array(segments.length).fill(false)
  const paths: Path[] = []
  const takeFrom = (k: string): number => {
    for (const idx of adj.get(k) ?? []) if (!used[idx]) return idx
    return -1
  }

  for (let s0 = 0; s0 < segments.length; s0++) {
    if (used[s0]) continue
    used[s0] = true
    const first = segments[s0]
    const pts = [first.a, first.b]
    const cells = [cellKey(first.i, first.j)]
    const segIdx = [s0]

    // 向末端延伸
    for (;;) {
      const nxt = takeFrom(keyOf(pts[pts.length - 1]))
      if (nxt < 0) break
      used[nxt] = true
      const s = segments[nxt]
      pts.push(keyOf(s.a) === keyOf(pts[pts.length - 1]) ? s.b : s.a)
      const ck = cellKey(s.i, s.j)
      if (cells[cells.length - 1] !== ck) cells.push(ck)
      segIdx.push(nxt)
    }
    // 向首端延伸
    for (;;) {
      const nxt = takeFrom(keyOf(pts[0]))
      if (nxt < 0) break
      used[nxt] = true
      const s = segments[nxt]
      pts.unshift(keyOf(s.a) === keyOf(pts[0]) ? s.b : s.a)
      const ck = cellKey(s.i, s.j)
      if (cells[0] !== ck) cells.unshift(ck)
      segIdx.unshift(nxt)
    }

    const closed =
      pts.length > 2 && keyOf(pts[0]) === keyOf(pts[pts.length - 1])
    paths.push({ pts, closed, level, cells, segIdx })
  }
  return paths
}

// 由格网高程范围推出某一等高间距下的全部标高
export function contourLevels(grid: GridData, interval: number): number[] {
  let min = Infinity
  let max = -Infinity
  for (const row of grid.z)
    for (const v of row) {
      if (v == null) continue
      if (v < min) min = v
      if (v > max) max = v
    }
  if (!isFinite(min) || interval <= 0) return []
  const levels: number[] = []
  const start = Math.ceil(min / interval)
  const end = Math.floor(max / interval)
  for (let k = start; k <= end; k++) levels.push(k * interval)
  return levels
}

// 双线性内插;出界或所在格含空值时返回 null(测线剖面在此断开)
export function sampleBilinear(grid: GridData, x: number, y: number): number | null {
  const { rows, cols, z } = grid
  if (x < 0 || y < 0 || x > cols || y > rows) return null
  let j = Math.floor(x)
  let i = Math.floor(y)
  if (j >= cols) j = cols - 1
  if (i >= rows) i = rows - 1
  const fx = x - j
  const fy = y - i
  const tl = z[i][j]
  const tr = z[i][j + 1]
  const bl = z[i + 1][j]
  const br = z[i + 1][j + 1]
  if (tl == null || tr == null || bl == null || br == null) return null
  return (
    tl * (1 - fx) * (1 - fy) + tr * fx * (1 - fy) + bl * (1 - fx) * fy + br * fx * fy
  )
}

export interface Transect {
  p0: Pt
  p1: Pt
}

export interface Crossing {
  id: number
  t: number // 沿测线 0..1
  x: number
  y: number
  level: number
}

// 测线与全部等高线段的交点(同一位置多条线段相交只记一次)
export function transectCrossings(
  segments: Segment[],
  tr: Transect,
): Crossing[] {
  const dx = tr.p1.x - tr.p0.x
  const dy = tr.p1.y - tr.p0.y
  const raw: Crossing[] = []
  for (const s of segments) {
    const ex = s.b.x - s.a.x
    const ey = s.b.y - s.a.y
    const den = dx * ey - dy * ex
    if (Math.abs(den) < 1e-12) continue
    const fx = s.a.x - tr.p0.x
    const fy = s.a.y - tr.p0.y
    const t = (fx * ey - fy * ex) / den
    const u = (fx * dy - fy * dx) / den
    if (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) continue
    const tc = Math.min(1, Math.max(0, t))
    raw.push({ id: 0, t: tc, x: tr.p0.x + tc * dx, y: tr.p0.y + tc * dy, level: s.level })
  }
  raw.sort((a, b) => a.t - b.t)
  const out: Crossing[] = []
  for (const c of raw) {
    const last = out[out.length - 1]
    if (last && Math.abs(last.t - c.t) < 1e-6 && last.level === c.level) continue
    out.push(c)
  }
  out.forEach((c, i) => (c.id = i))
  return out
}

// 点到线段的最短距离(格单位)
export function distToSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len2 = dx * dx + dy * dy
  let t = len2 === 0 ? 0 : ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2
  t = Math.min(1, Math.max(0, t))
  const px = a.x + t * dx
  const py = a.y + t * dy
  return Math.hypot(p.x - px, p.y - py)
}
