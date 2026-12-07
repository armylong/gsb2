// 三视图的朝向约定、显示格 <-> 世界坐标映射、由积木台派生投影、差异比对、点格定位射线
import {
  N,
  type DiffStatus,
  type Grid,
  type Heights,
  type Targets,
  type ViewCellRef,
  type ViewKey,
  emptyGrid,
} from './types'

export interface ProbeTile {
  x: number
  z: number
}
export interface ProbeCube {
  x: number
  y: number
  z: number
}

/** 点中某个视图格后，在积木台上对应的“投射线” */
export interface ProbeLine {
  ref: ViewCellRef
  /** 该图格对应的世界层 y（顶视图为 null，表示整根柱子） */
  layerY: number | null
  /** 落到台面的格子（1 个或一条线 4 个） */
  tiles: ProbeTile[]
  /** 在给定高度台里，真正会投到该格的方块 */
  cubes: ProbeCube[]
}

export interface ViewSpec {
  key: ViewKey
  name: string
  short: string
  /** 一句话说明观察位置与视线方向 */
  viewpoint: string
  /** 图四周的朝向徽标（固定四句，便于课堂核对） */
  edgeLabels: { top: string; bottom: string; left: string; right: string }
  /** 列标题（左 -> 右） */
  colLabels: string[]
  /** 行标题（上 -> 下） */
  rowLabels: string[]
  /** 列方向的坐标轴说明 */
  colAxis: string
  rowAxis: string
  /** 显示格 -> 世界坐标语义 */
  cellToWorld: (r: number, c: number) => { y: number | null; x?: number; z?: number }
  /** 世界投影格 -> 显示格（与 cellToWorld 互逆） */
  worldToCell: (w: { y?: number; x?: number; z?: number }) => { r: number; c: number }
}

// 显示行 r(0=顶) 与世界层 y(0=地面) 的互转
export const rToY = (r: number): number => N - 1 - r
export const yToR = (y: number): number => N - 1 - y

export const VIEW_SPECS: Record<ViewKey, ViewSpec> = {
  front: {
    key: 'front',
    name: '正视图',
    short: '正',
    viewpoint: '站在积木台前方（z=4 一侧）沿 −z 方向看；能看到每一列(x)的最高叠层。',
    edgeLabels: {
      top: '图上 = 第 4 层（最高）',
      bottom: '图下 = 地面第 1 层 (y=0)',
      left: '图左 = 台左 (x=0)',
      right: '图右 = 台右 (x=3)',
    },
    colLabels: ['x=0 左', 'x=1', 'x=2', 'x=3 右'],
    rowLabels: ['y=3 第4层', 'y=2 第3层', 'y=1 第2层', 'y=0 第1层'],
    colAxis: 'x：台左 → 台右',
    rowAxis: 'y：地面 → 最高层',
    cellToWorld: (r, c) => ({ y: rToY(r), x: c }),
    worldToCell: (w) => ({ r: yToR(w.y ?? 0), c: w.x ?? 0 }),
  },
  side: {
    key: 'side',
    name: '侧视图（右侧）',
    short: '侧',
    viewpoint: '站在积木台右侧（x=4 一侧）沿 −x 方向看；图左对应台前(z=3)，图右对应台后(z=0)。',
    edgeLabels: {
      top: '图上 = 第 4 层（最高）',
      bottom: '图下 = 地面第 1 层 (y=0)',
      left: '图左 = 台前 (z=3)',
      right: '图右 = 台后 (z=0)',
    },
    colLabels: ['前 z=3', 'z=2', 'z=1', '后 z=0'],
    rowLabels: ['y=3 第4层', 'y=2 第3层', 'y=1 第2层', 'y=0 第1层'],
    colAxis: 'z：台前 → 台后（注意与顶视方向相反）',
    rowAxis: 'y：地面 → 最高层',
    cellToWorld: (r, c) => ({ y: rToY(r), z: N - 1 - c }),
    worldToCell: (w) => ({ r: yToR(w.y ?? 0), c: N - 1 - (w.z ?? 0) }),
  },
  top: {
    key: 'top',
    name: '顶视图',
    short: '顶',
    viewpoint: '从积木台正上方沿 −y 方向俯视；图上对应台后(z=0)，图下对应台前(z=3)，每格只要有积木就亮。',
    edgeLabels: {
      top: '图上 = 台后 (z=0)',
      bottom: '图下 = 台前 (z=3)',
      left: '图左 = 台左 (x=0)',
      right: '图右 = 台右 (x=3)',
    },
    colLabels: ['x=0 左', 'x=1', 'x=2', 'x=3 右'],
    rowLabels: ['z=0 后', 'z=1', 'z=2', 'z=3 前'],
    colAxis: 'x：台左 → 台右',
    rowAxis: 'z：台后 → 台前',
    cellToWorld: (r, c) => ({ y: null, x: c, z: r }),
    worldToCell: (w) => ({ r: w.z ?? 0, c: w.x ?? 0 }),
  },
}

export const VIEW_ORDER: ViewKey[] = ['front', 'side', 'top']

/** 由高度台派生三张“显示方向”的投影图（只从积木台读取，绝不写回目标） */
export function projectViews(h: Heights): Targets {
  const front = emptyGrid()
  const side = emptyGrid()
  const top = emptyGrid()
  for (let x = 0; x < N; x++) {
    for (let z = 0; z < N; z++) {
      const height = h[x][z]
      if (height <= 0) continue
      // 顶视：该柱 footprint
      top[z][x] = true
      for (let y = 0; y < height; y++) {
        front[yToR(y)][x] = true
        const c = N - 1 - z
        side[yToR(y)][c] = true
      }
    }
  }
  return { front, side, top }
}

/** 逐格对比目标与实际，返回状态矩阵 */
export function diffGrids(target: Grid, actual: Grid): DiffStatus[][] {
  const out: DiffStatus[][] = []
  for (let r = 0; r < N; r++) {
    const row: DiffStatus[] = []
    for (let c = 0; c < N; c++) {
      const t = target[r][c]
      const a = actual[r][c]
      row.push(t && a ? 'match' : a && !t ? 'extra' : t && !a ? 'missing' : 'empty')
    }
    out.push(row)
  }
  return out
}

export interface DiffSummary {
  match: number
  extra: number
  missing: number
  totalTarget: number
  totalActual: number
}

export function summarizeDiff(status: DiffStatus[][]): DiffSummary {
  const s: DiffSummary = { match: 0, extra: 0, missing: 0, totalTarget: 0, totalActual: 0 }
  for (const row of status) {
    for (const k of row) {
      if (k === 'match') s.match++
      else if (k === 'extra') s.extra++
      else if (k === 'missing') s.missing++
    }
  }
  return s
}

/** 点格 -> 台面投射线（含当前高度台下真正落在该格的方块） */
export function probeLine(ref: ViewCellRef, h: Heights): ProbeLine {
  const spec = VIEW_SPECS[ref.view]
  const w = spec.cellToWorld(ref.r, ref.c)
  const tiles: ProbeTile[] = []
  const cubes: ProbeCube[] = []

  if (ref.view === 'top') {
    const x = w.x as number
    const z = w.z as number
    tiles.push({ x, z })
    for (let y = 0; y < h[x][z]; y++) cubes.push({ x, y, z })
  } else if (ref.view === 'front') {
    const x = w.x as number
    const y = w.y as number
    for (let z = 0; z < N; z++) {
      tiles.push({ x, z })
      if (h[x][z] > y) cubes.push({ x, y, z })
    }
  } else {
    const z = w.z as number
    const y = w.y as number
    for (let x = 0; x < N; x++) {
      tiles.push({ x, z })
      if (h[x][z] > y) cubes.push({ x, y, z })
    }
  }
  return { ref, layerY: w.y ?? null, tiles, cubes }
}

/** 把一个世界坐标方块转成它在某视图中的显示格（用于跨视图联动等） */
export function worldCellInView(view: ViewKey, w: { y?: number; x?: number; z?: number }): { r: number; c: number } {
  return VIEW_SPECS[view].worldToCell(w)
}

export const STATUS_META: Record<DiffStatus, { label: string; color: string; bg: string; border: string }> = {
  match: { label: '吻合', color: '#15803d', bg: '#22c55e', border: '#16a34a' },
  extra: { label: '多出', color: '#b45309', bg: '#f59e0b', border: '#d97706' },
  missing: { label: '少了', color: '#1d4ed8', bg: '#3b82f6', border: '#2563eb' },
  empty: { label: '空', color: '#94a3b8', bg: '#f1f5f9', border: '#e2e8f0' },
}
