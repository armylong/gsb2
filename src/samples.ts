import { GridData } from './contour'

export const ROWS = 9
export const COLS = 12
export const CELL_METERS = 100 // 1 格 = 100 m,用于比例尺与剖面距离

function makeGrid(
  f: (x: number, y: number) => number | null,
  rows = ROWS,
  cols = COLS,
): GridData {
  const z: (number | null)[][] = []
  for (let r = 0; r <= rows; r++) {
    const row: (number | null)[] = []
    for (let c = 0; c <= cols; c++) {
      const v = f(c, r)
      row.push(v == null ? null : Math.round(v / 10) * 10)
    }
    z.push(row)
  }
  return { rows, cols, z }
}

// 单峰:一座孤立山,等高线是一圈圈闭环
export function samplePeak(): GridData {
  return makeGrid((x, y) => {
    const d2 = (x - 6) ** 2 * 0.9 + (y - 4.5) ** 2
    return 60 + 900 * Math.exp(-d2 / 7)
  })
}

// 山口:两座山峰斜向夹一个鞍部。
// 400 m 标高上,鞍部所在格(5行6列)四角高低交错 → 两种接法:
// 默认接法是一条环绕双峰的大闭环,切换后断成各自成环的两条。
export function sampleSaddle(): GridData {
  return makeGrid((x, y) => {
    const d1 = (x - 3.3) ** 2 + (y - 2.9) ** 2
    const d2 = (x - 8.4) ** 2 + (y - 6.1) ** 2
    return 120 + 820 * Math.exp(-d1 / 5.2) + 780 * Math.exp(-d2 / 5.2)
  })
}

// 缺一块数据:单峰地形挖掉一块空值,等高线到缺口边缘为止
export function sampleHole(): GridData {
  return makeGrid((x, y) => {
    if (x >= 7 && x <= 9 && y >= 2 && y <= 4) return null
    const d2 = (x - 5) ** 2 * 0.8 + (y - 4.5) ** 2
    return 60 + 900 * Math.exp(-d2 / 8)
  })
}

export const SAMPLES = [
  { key: 'saddle', label: '山口(鞍部)', make: sampleSaddle },
  { key: 'peak', label: '单峰', make: samplePeak },
  { key: 'hole', label: '缺一块数据', make: sampleHole },
] as const
