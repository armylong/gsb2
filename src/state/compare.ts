// 并排对照分析（要求4）。
// 两份文档的顶点 id 体系可能完全不同（内置样例就是如此），
// 因此对照一律按"初始顶点在各自顶点序列中的下标"配对，绝不按编号相邻或坐标就近猜。
import { numToNumber } from '../math/exact'
import type { Point } from '../math/geometry'
import type { EvalResult, TransformDoc } from './types'

export interface CompareResult {
  /** 最终图顶点数是否相同 */
  sameCount: boolean
  /** 按下标配对时每一对的纸面上距离（屏幕单位），以及是否重合 */
  pairs: Array<{ index: number; labelA: string; labelB: string; distance: number; coincide: boolean }>
  /** 按下标对应是否整体重合 */
  sameIndexCoincide: boolean
  /** 最优置换（轮廓相同但顶点换位时非恒等），顶点过多时为 null */
  bestPermutation: number[] | null
  /** 最优置换下的最小总距离平方 */
  bestCost: number
  /** 最优置换是否恒等 */
  permutationIsIdentity: boolean
  /** 在最优置换下整体是否重合 */
  geometricallyCoincide: boolean
}

const COINCIDE_EPS = 1e-6

const dist = (a: Point, b: Point): number => {
  const dx = numToNumber(a.x) - numToNumber(b.x)
  const dy = numToNumber(a.y) - numToNumber(b.y)
  return Math.hypot(dx, dy)
}

const permutations = (n: number): number[][] => {
  if (n > 8) return []
  const result: number[][] = []
  const cur: number[] = []
  const used = new Array<boolean>(n).fill(false)
  const dfs = (): void => {
    if (cur.length === n) {
      result.push([...cur])
      return
    }
    for (let i = 0; i < n; i++) {
      if (!used[i]) {
        used[i] = true
        cur.push(i)
        dfs()
        cur.pop()
        used[i] = false
      }
    }
  }
  dfs()
  return result
}

export const compareDocs = (
  docA: TransformDoc,
  evalA: EvalResult,
  docB: TransformDoc,
  evalB: EvalResult,
): CompareResult => {
  const lastA = evalA.steps[evalA.steps.length - 1]
  const lastB = evalB.steps[evalB.steps.length - 1]
  const ptsA = docA.vertices.map((v) => lastA.paper[v.id])
  const ptsB = docB.vertices.map((v) => lastB.paper[v.id])
  const n = Math.min(ptsA.length, ptsB.length)
  const sameCount = ptsA.length === ptsB.length

  const pairs = docA.vertices.slice(0, n).map((va, i) => {
    const d = dist(ptsA[i], ptsB[i])
    return {
      index: i,
      labelA: va.label,
      labelB: docB.vertices[i]?.label ?? '—',
      distance: d,
      coincide: d < COINCIDE_EPS,
    }
  })
  const sameIndexCoincide = sameCount && pairs.every((p) => p.coincide)

  let bestPermutation: number[] | null = null
  let bestCost = Number.POSITIVE_INFINITY
  if (sameCount && n <= 8) {
    for (const perm of permutations(n)) {
      let cost = 0
      for (let i = 0; i < n; i++) {
        const dx = numToNumber(ptsA[i].x) - numToNumber(ptsB[perm[i]].x)
        const dy = numToNumber(ptsA[i].y) - numToNumber(ptsB[perm[i]].y)
        cost += dx * dx + dy * dy
      }
      if (cost < bestCost - 1e-12) {
        bestCost = cost
        bestPermutation = perm
      }
    }
  }
  const geometricallyCoincide = bestPermutation !== null && bestCost < COINCIDE_EPS * COINCIDE_EPS
  const permutationIsIdentity = bestPermutation !== null && bestPermutation.every((p, i) => p === i)

  return {
    sameCount,
    pairs,
    sameIndexCoincide,
    bestPermutation,
    bestCost,
    permutationIsIdentity,
    geometricallyCoincide,
  }
}

export interface PermutationEntry {
  vertexLabel: string
  /** 该顶点最终落在初始图哪个顶点的位置上（按下标），null 表示没有就近重合点 */
  landsOnIndex: number | null
  landsOnLabel: string | null
  swapped: boolean
}

export interface PermutationAnalysis {
  /** 最终图与初始图的点集是否几何重合 */
  coincideAsSet: boolean
  identity: boolean
  entries: PermutationEntry[]
}

/**
 * 分析同一条过程中「初始图 → 最终图」的顶点换位。
 * 用于要求4的后半句：图形轮廓相同（点集重合），但对应顶点已经换了位置。
 */
export const analyzeVertexPermutation = (doc: TransformDoc, evalResult: EvalResult): PermutationAnalysis => {
  const first = evalResult.steps[0]
  const last = evalResult.steps[evalResult.steps.length - 1]
  const initPts = doc.vertices.map((v) => first.paper[v.id])
  const finalPts = doc.vertices.map((v) => last.paper[v.id])
  const n = doc.vertices.length

  const entries: PermutationEntry[] = doc.vertices.map((v, i) => {
    let landsOnIndex: number | null = null
    let best = COINCIDE_EPS
    for (let j = 0; j < n; j++) {
      const d = dist(finalPts[i], initPts[j])
      if (d < best) {
        best = d
        landsOnIndex = j
      }
    }
    return {
      vertexLabel: v.label,
      landsOnIndex,
      landsOnLabel: landsOnIndex === null ? null : doc.vertices[landsOnIndex].label,
      swapped: landsOnIndex !== null && landsOnIndex !== i,
    }
  })

  const coincideAsSet = entries.every((e) => e.landsOnIndex !== null)
  const identity = entries.every((e) => !e.swapped)
  return { coincideAsSet, identity, entries }
}
