import { describe, expect, it } from 'vitest'
import { sampleTables, groupedTable, plainTable } from '../src/domain/sample'
import { validateTable } from '../src/domain/tableUtils'

describe('样例数据', () => {
  it('两份样例都是结构有效的表', () => {
    expect(sampleTables.length).toBeGreaterThanOrEqual(2)
    for (const table of sampleTables) {
      expect(validateTable(table)).toEqual([])
    }
  })

  it('普通表没有任何合并表头', () => {
    expect(plainTable.rowHeaders.every((h) => h.span === 1)).toBe(true)
    expect(plainTable.colHeaders.every((h) => h.span === 1)).toBe(true)
    expect(plainTable.cells.every((c) => c.rowSpan === 1 && c.colSpan === 1)).toBe(true)
  })

  it('分组表有合并表头', () => {
    expect(groupedTable.rowHeaders.some((h) => h.span > 1)).toBe(true)
    expect(groupedTable.colHeaders.some((h) => h.span > 1)).toBe(true)
  })

  it('样例中存在同名但归在不同组的标题', () => {
    const oneClasses = groupedTable.rowHeaders.filter((h) => h.text === '一班')
    expect(oneClasses.length).toBe(2)
    const parentTexts = oneClasses.map((h) => {
      const parent = groupedTable.rowHeaders.find(
        (p) => p.level === 0 && p.start <= h.start && p.start + p.span > h.start,
      )
      return parent?.text
    })
    expect(parentTexts).toEqual(['东校区', '西校区'])

    const measures = groupedTable.colHeaders.filter((h) => h.text === '场次')
    expect(measures.length).toBe(3)
  })
})
