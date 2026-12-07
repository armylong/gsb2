import { describe, expect, it } from 'vitest'
import { parseFormula } from './parser'

describe('parseFormula 基本解析', () => {
  it('解析简单分子', () => {
    const r = parseFormula('H2O')
    expect(r.ok).toBe(true)
    expect(r.atoms).toEqual({ H: 2, O: 1 })
  })

  it('单原子分子与无下标的元素', () => {
    expect(parseFormula('C').atoms).toEqual({ C: 1 })
    expect(parseFormula('CO2').atoms).toEqual({ C: 1, O: 2 })
  })

  it('解析括号并乘以下标', () => {
    const r = parseFormula('Ca(OH)2')
    expect(r.ok).toBe(true)
    expect(r.atoms).toEqual({ Ca: 1, O: 2, H: 2 })
  })

  it('嵌套括号 Fe2(SO4)3', () => {
    const r = parseFormula('Fe2(SO4)3')
    expect(r.ok).toBe(true)
    expect(r.atoms).toEqual({ Fe: 2, S: 3, O: 12 })
  })

  it('多层括号 Al2(Mg(OH)4)3', () => {
    const r = parseFormula('Al2(Mg(OH)4)3')
    expect(r.ok).toBe(true)
    expect(r.atoms).toEqual({ Al: 2, Mg: 3, O: 12, H: 12 })
  })

  it('双字母元素符号', () => {
    expect(parseFormula('NaCl').atoms).toEqual({ Na: 1, Cl: 1 })
  })
})

describe('parseFormula 不完整输入与错误定位', () => {
  it('未闭合的括号指出位置', () => {
    const r = parseFormula('Ca(OH')
    expect(r.ok).toBe(false)
    expect(r.error?.message).toContain('右括号')
    expect(r.error?.index).toBe(2)
    // 已解析部分仍可用于右侧统计
    expect(r.atoms).toEqual({ Ca: 1, O: 1, H: 1 })
  })

  it('多余的右括号', () => {
    const r = parseFormula('H2O)')
    expect(r.ok).toBe(false)
    expect(r.error?.index).toBe(3)
  })

  it('小写开头不是合法元素', () => {
    const r = parseFormula('h2O')
    expect(r.ok).toBe(false)
    expect(r.error?.index).toBe(0)
  })

  it('下标为 0 报错', () => {
    const r = parseFormula('H0')
    expect(r.ok).toBe(false)
    expect(r.error?.message).toContain('0')
  })

  it('前导 0 报错', () => {
    const r = parseFormula('H01')
    expect(r.ok).toBe(false)
  })

  it('空分子式报错', () => {
    expect(parseFormula('').ok).toBe(false)
  })

  it('非法字符定位', () => {
    const r = parseFormula('H2!')
    expect(r.ok).toBe(false)
    expect(r.error?.index).toBe(2)
  })

  it('tokens 区分元素与下标', () => {
    const tokens = parseFormula('CO2').tokens
    expect(tokens.map((t) => t.kind)).toEqual(['element', 'element', 'subscript'])
  })
})
