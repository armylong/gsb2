import { describe, expect, it } from 'vitest'
import { coefficientGcd, computeTally } from './tally'
import type { EquationState, EquationTerm } from './types'

let seq = 0
function term(formula: string, coefficient: number | null = null, locked = false): EquationTerm {
  seq += 1
  return { id: `t${seq}`, formula, coefficient, locked }
}

describe('computeTally 分元素计数', () => {
  it('逐元素给出左右总数并标记平衡', () => {
    const eq: EquationState = {
      id: 'x',
      title: 'x',
      maxCoefficient: 10,
      left: [term('H2', 2), term('O2', 1)],
      right: [term('H2O', 2)],
    }
    const tally = computeTally(eq)
    expect(tally.fullyBalanced).toBe(true)
    expect(tally.rows.H.leftTotal).toBe(4)
    expect(tally.rows.H.rightTotal).toBe(4)
    expect(tally.rows.O.leftTotal).toBe(2)
    expect(tally.rows.O.rightTotal).toBe(2)
  })

  it('未填系数时总数为 null 且标记不完整', () => {
    const eq: EquationState = {
      id: 'x',
      title: 'x',
      maxCoefficient: 10,
      left: [term('H2', 2), term('O2')],
      right: [term('H2O', 2)],
    }
    const tally = computeTally(eq)
    expect(tally.hasIncomplete).toBe(true)
    expect(tally.fullyBalanced).toBe(false)
    expect(tally.rows.O.leftTotal).toBeNull()
  })

  it('保留每个参与项的明细可追溯', () => {
    const eq: EquationState = {
      id: 'x',
      title: 'x',
      maxCoefficient: 10,
      left: [term('Fe', 2), term('CuSO4', 3)],
      right: [term('Fe2(SO4)3', 1), term('Cu', 3)],
    }
    const tally = computeTally(eq)
    const sRow = tally.rows.S
    expect(sRow.leftContribs).toHaveLength(1)
    expect(sRow.leftContribs[0].perMolecule).toBe(1)
    expect(sRow.leftContribs[0].total).toBe(3)
    expect(sRow.rightContribs[0].perMolecule).toBe(3)
    expect(sRow.rightContribs[0].total).toBe(3)
  })

  it('分子式有误时标记不完整但仍统计已解析部分', () => {
    const eq: EquationState = {
      id: 'x',
      title: 'x',
      maxCoefficient: 10,
      left: [term('Ca(OH', 1)],
      right: [term('H2O', 1)],
    }
    const tally = computeTally(eq)
    expect(tally.hasIncomplete).toBe(true)
    expect(tally.rows.Ca?.leftTotal).toBe(1)
  })
})

describe('coefficientGcd 约分提示', () => {
  it('成比例放大时 gcd > 1', () => {
    const eq: EquationState = {
      id: 'x',
      title: 'x',
      maxCoefficient: 20,
      left: [term('H2', 4), term('O2', 2)],
      right: [term('H2O', 4)],
    }
    expect(coefficientGcd(eq)).toBe(2)
  })

  it('互质时 gcd = 1', () => {
    const eq: EquationState = {
      id: 'x',
      title: 'x',
      maxCoefficient: 20,
      left: [term('H2', 2), term('O2', 1)],
      right: [term('H2O', 2)],
    }
    expect(coefficientGcd(eq)).toBe(1)
  })
})
