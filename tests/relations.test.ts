import { describe, expect, it } from 'vitest'
import { groupedTable, plainTable } from '../src/domain/sample'
import { analyzeCell } from '../src/domain/relations'
import { cloneTable } from '../src/domain/tableUtils'

describe('按位置推断标题', () => {
  it('普通表读到校区 / 班级 / 月份 / 计量方式', () => {
    const actual = analyzeCell(plainTable, 'p-cell-2-1')
    expect(actual.effectiveRow.map((h) => h.text)).toEqual(['西校区', '一班'])
    expect(actual.effectiveCol.map((h) => h.text)).toEqual(['1 月', '人次'])
    expect(actual.reading).toBe('西校区 / 一班 × 1 月 / 人次')
    expect(actual.hasExplicit).toBe(false)
    expect(actual.issues).toHaveLength(0)
  })

  it('分组表的合并表头覆盖到每一列', () => {
    const actual = analyzeCell(groupedTable, 'g-cell-2-4')
    expect(actual.effectiveRow.map((h) => h.text)).toEqual(['东校区', '三班'])
    expect(actual.effectiveCol.map((h) => h.text)).toEqual(['3 月', '场次'])
    expect(actual.reading).toBe('东校区 / 三班 × 3 月 / 场次')
  })

  it('同名的一班按上级校区区分', () => {
    const east = analyzeCell(groupedTable, 'g-cell-0-0')
    const west = analyzeCell(groupedTable, 'g-cell-3-0')
    expect(east.effectiveRow.map((h) => h.text)).toEqual(['东校区', '一班'])
    // 指向数字格的引用无法解析，不算有效的行标题来源，行标题仍按位置推断
    expect(west.effectiveRow.map((h) => h.text)).toEqual(['西校区', '一班'])
    expect(west.hasExplicitRow).toBe(false)
    expect(west.issues[0]?.code).toBe('data-cell')
  })

  it('没有上级的标题也能定位', () => {
    const next = cloneTable(plainTable)
    const actual = analyzeCell(next, 'p-cell-0-0')
    expect(actual.effectiveRow[0].level).toBe(0)
  })
})

describe('显式关联与诊断', () => {
  it('跨两列备注显式关联到「2 月」', () => {
    const actual = analyzeCell(groupedTable, 'g-cell-note')
    expect(actual.explicitResolutions).toHaveLength(1)
    expect(actual.explicitResolutions[0].status).toBe('ok')
    expect(actual.effectiveCol.map((h) => h.text)).toEqual(['2 月'])
    expect(actual.reading).toBe('西校区 / 二班 × 2 月')
  })

  it('小计显式关联三个月份', () => {
    const actual = analyzeCell(groupedTable, 'g-cell-total')
    expect(actual.explicitResolutions.map((r) => r.status)).toEqual(['ok', 'ok', 'ok'])
    expect(actual.effectiveCol.map((h) => h.text)).toEqual(['1 月', '2 月', '3 月'])
    expect(actual.reading).toBe('全区合计 / 小计 × 1 月 / 2 月 / 3 月')
  })

  it('重复引用给出独立提示', () => {
    const actual = analyzeCell(groupedTable, 'g-cell-0-5')
    expect(actual.issues.map((i) => i.code)).toEqual(['duplicate', 'duplicate'])
    expect(actual.broken).toBe(true)
  })

  it('缺失引用给出独立提示', () => {
    const actual = analyzeCell(groupedTable, 'g-cell-2-1')
    expect(actual.issues.map((i) => i.code)).toEqual(['missing'])
    expect(actual.broken).toBe(true)
  })

  it('引用到普通数字格给出独立提示', () => {
    const actual = analyzeCell(groupedTable, 'g-cell-3-0')
    expect(actual.issues.map((i) => i.code)).toEqual(['data-cell'])
    expect(actual.issues[0].message).toContain('数据格')
    expect(actual.broken).toBe(true)
  })

  it('没有无效引用时 broken 为 false', () => {
    expect(analyzeCell(groupedTable, 'g-cell-0-0').broken).toBe(false)
  })
})
