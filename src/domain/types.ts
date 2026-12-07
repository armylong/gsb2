// 领域基础类型与坐标约定
//
// 世界坐标（与 3D 预览、三视图映射严格一致）：
//   x: 0..3  从积木台前方看，左 -> 右
//   z: 0..3  z=0 是台后，z=3 是台前（靠近正视图观察者）
//   y: 0..3  积木层编号；叠高 h 表示 y = 0..h-1 各有一块，地面层 y=0
//
// 所有 2D 图格统一用“显示行列” (r, c)：r=0 是图的最上行，c=0 是最左列。

export const N = 4
export const MAX_STACK = 4

export type ViewKey = 'front' | 'side' | 'top'

/** 高度台：heights[x][z] = 该格堆叠块数（0..4），天然满足“下面不空” */
export type Heights = number[][]

/** 4×4 布尔图格，行优先、按显示方向（上->下，左->右） */
export type Grid = boolean[][]

export type Targets = Record<ViewKey, Grid>

/** 对比状态：吻合 / 多出（实际有目标无）/ 少了（目标有实际无）/ 双空 */
export type DiffStatus = 'match' | 'extra' | 'missing' | 'empty'

/** 对某一张视图里某个显示格的引用（冲突证据、点格定位都用它） */
export interface ViewCellRef {
  view: ViewKey
  r: number
  c: number
}

export type ToolMode = 'probe' | 'edit'

export const VIEW_KEYS: ViewKey[] = ['front', 'side', 'top']

export function emptyGrid(): Grid {
  return Array.from({ length: N }, () => Array<boolean>(N).fill(false))
}

export function emptyTargets(): Targets {
  return { front: emptyGrid(), side: emptyGrid(), top: emptyGrid() }
}

export function emptyHeights(): Heights {
  return Array.from({ length: N }, () => Array<number>(N).fill(0))
}

export function cloneGrid(g: Grid): Grid {
  return g.map((row) => row.slice())
}

export function cloneTargets(t: Targets): Targets {
  return { front: cloneGrid(t.front), side: cloneGrid(t.side), top: cloneGrid(t.top) }
}

export function cloneHeights(h: Heights): Heights {
  return h.map((row) => row.slice())
}

/** 用 "##.#" 之类的字符串行建图，'#'/1/true 为占用；方便编写内置案例与测试 */
export function gridFromRows(rows: string[]): Grid {
  if (rows.length !== N) throw new Error(`gridFromRows 需要 ${N} 行，收到 ${rows.length}`)
  return rows.map((line) => {
    if (line.length !== N) throw new Error(`gridFromRows 每行需要 ${N} 列：${line}`)
    return Array.from(line, (ch) => ch === '#' || ch === '1' || ch === 'X')
  })
}

export function gridToRows(g: Grid): string[] {
  return g.map((row) => row.map((v) => (v ? '#' : '.')).join(''))
}

export function sameGrid(a: Grid, b: Grid): boolean {
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) if (a[r][c] !== b[r][c]) return false
  return true
}

export function sameTargets(a: Targets, b: Targets): boolean {
  return sameGrid(a.front, b.front) && sameGrid(a.side, b.side) && sameGrid(a.top, b.top)
}

export function sameHeights(a: Heights, b: Heights): boolean {
  for (let x = 0; x < N; x++) for (let z = 0; z < N; z++) if (a[x][z] !== b[x][z]) return false
  return true
}

export function cellKey(ref: ViewCellRef): string {
  return `${ref.view}:${ref.r}:${ref.c}`
}

export function parseCellKey(key: string): ViewCellRef {
  const [view, r, c] = key.split(':')
  return { view: view as ViewKey, r: Number(r), c: Number(c) }
}

export function clampStack(v: number): number {
  return Math.max(0, Math.min(MAX_STACK, Math.round(v)))
}
