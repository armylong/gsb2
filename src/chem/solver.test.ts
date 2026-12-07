import { describe, expect, it } from 'vitest'
import { buildMatrix, integerNullspace } from './matrix'
import {
  checkFeasibility,
  findConflictingLocks,
  findDistinctSolutions,
  findReferenceSolution,
} from './solver'
import type { EquationState, EquationTerm } from './types'

let seq = 0
function term(formula: string, coefficient: number | null = null, locked = false): EquationTerm {
  seq += 1
  return { id: `t${seq}`, formula, coefficient, locked }
}

function equation(
  left: EquationTerm[],
  right: EquationTerm[],
  maxCoefficient = 12,
): EquationState {
  return { id: 'test', title: 'test', left, right, maxCoefficient }
}

function expectBalances(eq: EquationState, solution: number[]) {
  const { matrix } = buildMatrix(eq)
  for (const row of matrix) {
    const sum = row.reduce(
      (acc, cell, col) => acc + cell.toNumber() * solution[col],
      0,
    )
    expect(sum).toBe(0)
  }
}

describe('零空间与参考解', () => {
  it('H2 + O2 -> H2O 的零空间基为 (2,1,2)', () => {
    const eq = equation([term('H2'), term('O2')], [term('H2O')])
    const basis = integerNullspace(buildMatrix(eq).matrix)
    expect(basis).toHaveLength(1)
    expect(basis[0]).toEqual([2n, 1n, 2n])
  })

  it('P4 + O2 -> P2O5 参考解 (1,5,2)', () => {
    const eq = equation([term('P4'), term('O2')], [term('P2O5')])
    const sol = findReferenceSolution(eq)
    expect(sol).toEqual([1, 5, 2])
    expectBalances(eq, sol!)
  })

  it('KMnO4 分解参考解 (2,1,1,1)', () => {
    const eq = equation(
      [term('KMnO4')],
      [term('K2MnO4'), term('MnO2'), term('O2')],
    )
    const sol = findReferenceSolution(eq)
    expect(sol).toEqual([2, 1, 1, 1])
    expectBalances(eq, sol!)
  })

  it('Ca(OH)2 + CO2 -> CaCO3 + H2O 全 1', () => {
    const eq = equation(
      [term('Ca(OH)2'), term('CO2')],
      [term('CaCO3'), term('H2O')],
    )
    expect(findReferenceSolution(eq)).toEqual([1, 1, 1, 1])
  })

  it('Fe + CuSO4 -> Fe2(SO4)3 + Cu 解 (2,3,1,3)', () => {
    const eq = equation(
      [term('Fe'), term('CuSO4')],
      [term('Fe2(SO4)3'), term('Cu')],
    )
    const sol = findReferenceSolution(eq)
    expect(sol).toEqual([2, 3, 1, 3])
    expectBalances(eq, sol!)
  })
})

describe('多解搜索', () => {
  it('C + O2 -> CO + CO2 找到两组互不成倍数的解', () => {
    const eq = equation(
      [term('C'), term('O2')],
      [term('CO'), term('CO2')],
      8,
    )
    const { solutions } = findDistinctSolutions(eq)
    expect(solutions.length).toBe(2)
    for (const sol of solutions) expectBalances(eq, sol)
    // 两个向量不成比例：逐分量比值不恒定
    const [a, b] = solutions
    const ratios = a.map((v, i) => v / b[i])
    expect(new Set(ratios).size).toBeGreaterThan(1)
  })

  it('Fe + O2 -> FeO + Fe2O3（O2 锁定 5）有两组独立解', () => {
    const eq = equation(
      [term('Fe'), term('O2', 5, true)],
      [term('FeO'), term('Fe2O3')],
      12,
    )
    const { solutions } = findDistinctSolutions(eq)
    expect(solutions.length).toBe(2)
    for (const sol of solutions) {
      expectBalances(eq, sol)
      expect(sol[1]).toBe(5)
    }
  })
})

describe('锁定可行性与冲突定位', () => {
  it('合理锁定保持可行', () => {
    const eq = equation(
      [term('H2'), term('O2', 1, true)],
      [term('H2O')],
    )
    expect(checkFeasibility(eq).feasible).toBe(true)
  })

  it('相互矛盾的锁定判定不一致', () => {
    // H2 + O2 -> H2O，锁 H2=1 且 H2O=2 时 O 无法配平
    const eq = equation(
      [term('H2', 1, true), term('O2', 1, true)],
      [term('H2O', 2, true)],
    )
    const result = checkFeasibility(eq)
    expect(result.feasible).toBe(false)
    expect(result.reason?.kind).toBe('inconsistent')
  })

  it('能找出造成冲突的具体锁定项', () => {
    const h2 = term('H2', 1, true)
    const o2 = term('O2', 1, true)
    const h2o = term('H2O', 2, true)
    const eq = equation([h2, o2], [h2o])
    const result = checkFeasibility(eq)
    const conflict = findConflictingLocks(eq, result.reason!)
    // 移除冲突集合后应恢复可行；冲突必须涉及 H2 或 H2O（O2=1 本身没问题）
    expect(conflict.conflicting.length).toBeGreaterThan(0)
    const ids = new Set(conflict.conflicting.map((l) => l.termId))
    expect(ids.has(h2.id) || ids.has(h2o.id)).toBe(true)
    expect(ids.has(o2.id)).toBe(false)
  })

  it('锁定值超出系数上限报 out-of-range', () => {
    const eq = equation(
      [term('H2', 99, true), term('O2')],
      [term('H2O')],
      10,
    )
    const result = checkFeasibility(eq)
    expect(result.feasible).toBe(false)
    expect(result.reason?.kind).toBe('out-of-range')
  })

  it('上限过小时整数解不存在', () => {
    // H2+O2->H2O 需要 2，上限 1 无解（有理数层面一致）
    const eq = equation([term('H2'), term('O2')], [term('H2O')], 1)
    const result = checkFeasibility(eq)
    expect(result.feasible).toBe(false)
    expect(result.reason?.kind).toBe('no-integer-in-range')
  })
})
