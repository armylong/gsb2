import { Fraction, rref, toPrimitiveInteger } from './fraction'
import { parseTerms } from './tally'
import type { ReadonlyEquationState } from './types'

export interface FlatTerm {
  termId: string
  /** 该项在扁平化向量中的列下标 */
  index: number
  side: 'left' | 'right'
  formula: string
}

/** 把左右各项按 左→右 顺序摊平为列，并记录每列对应的项 */
export function flattenTerms(eq: ReadonlyEquationState): FlatTerm[] {
  const flat: FlatTerm[] = []
  let index = 0
  for (const side of ['left', 'right'] as const) {
    for (const term of eq[side]) {
      flat.push({ termId: term.id, index, side, formula: term.formula })
      index++
    }
  }
  return flat
}

/**
 * 构造配平矩阵 M：每行一种元素，每列一个分子，
 * 右侧分子取负号。配平即求满足 M·c = 0 的正整数向量 c。
 */
export function buildMatrix(eq: ReadonlyEquationState): {
  matrix: Fraction[][]
  elements: string[]
  flat: FlatTerm[]
} {
  const parsed = parseTerms(eq)
  const flat = flattenTerms(eq)
  const elements: string[] = []
  const seen = new Set<string>()
  for (const pt of parsed) {
    for (const el of Object.keys(pt.atoms)) {
      if (!seen.has(el)) {
        seen.add(el)
        elements.push(el)
      }
    }
  }
  const matrix = elements.map((el) =>
    flat.map((f) => {
      const pt = parsed.find((p) => p.term.id === f.termId && p.side === f.side)!
      const count = pt.atoms[el] ?? 0
      const signed = f.side === 'right' ? -count : count
      return new Fraction(BigInt(signed), 1n)
    }),
  )
  return { matrix, elements, flat }
}

/** 求 M·c = 0 的整数零空间基（每个基向量已化为互质整数，首项为正） */
export function integerNullspace(matrix: Fraction[][]): bigint[][] {
  if (matrix.length === 0) return []
  const cols = matrix[0].length
  const work = matrix.map((row) => [...row])
  const { pivotCols } = rref(work)
  const pivotSet = new Set(pivotCols)
  const pivotRowOf = new Map<number, number>()
  pivotCols.forEach((pc, r) => pivotRowOf.set(pc, r))
  const freeCols: number[] = []
  for (let c = 0; c < cols; c++) if (!pivotSet.has(c)) freeCols.push(c)

  return freeCols.map((free) => {
    const vec: Fraction[] = Array.from({ length: cols }, () => Fraction.ZERO)
    vec[free] = Fraction.ONE
    for (const [pc, r] of pivotRowOf) {
      // RREF 中主元行形如 x_p + Σ a_f·x_f = 0，故 x_p = -a_f
      vec[pc] = work[r][free].neg()
    }
    return toPrimitiveInteger(vec)
  })
}
