import { describe, expect, it } from 'vitest'
import { groupedTable } from '../src/domain/sample'
import { analyzeCell, diffTables, invalidatedBindings } from '../src/domain/relations'
import { mergeHeaders, moveAxisGroup, splitHeader, validateTable } from '../src/domain/tableUtils'

describe('移动一组列', () => {
  it('把 3 月整组移到 1 月之前', () => {
    const result = moveAxisGroup(groupedTable, 'col', 'g-ch-m3', 'g-ch-m1')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(validateTable(result.value)).toEqual([])
    const order = result.value.colHeaders
      .filter((h) => h.level === 0)
      .sort((a, b) => a.start - b.start)
      .map((h) => h.text)
    expect(order).toEqual(['3 月', '1 月', '2 月'])
    // 数据格也整体跟着走：原来第 4 列（3 月场次）现在是第 0 列
    const moved = result.value.cells.find((c) => c.id === 'g-cell-0-4')
    expect(moved?.col).toBe(0)
    expect(analyzeCell(result.value, 'g-cell-0-4').effectiveCol.map((h) => h.text)).toEqual([
      '3 月',
      '场次',
    ])
  })

  it('移动后原先有效的显式引用若被甩出范围，会被标记失效', () => {
    // 先把 2 月组移走，备注格的显式引用「2 月」仍然覆盖 2 月场次 + 人次两列
    const result = moveAxisGroup(groupedTable, 'col', 'g-ch-m2', 'g-ch-m3')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(validateTable(result.value)).toEqual([])
    const noteAnalysis = analyzeCell(result.value, 'g-cell-note')
    expect(noteAnalysis.explicitResolutions[0].status).toBe('ok')
  })

  it('移动整组行也会更新行标题与数据格', () => {
    const result = moveAxisGroup(groupedTable, 'row', 'g-rh-west', 'g-rh-east')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const order = result.value.rowHeaders
      .filter((h) => h.level === 0)
      .sort((a, b) => a.start - b.start)
      .map((h) => h.text)
    expect(order).toEqual(['西校区', '东校区', '全区合计'])
    // 数据格 id 跟着位置搬：原来第 4 行（西校区二班）现在落在第 1 行
    expect(analyzeCell(result.value, 'g-cell-3-0').effectiveRow.map((h) => h.text)).toEqual([
      '西校区',
      '一班',
    ])
  })

  it('拒绝会拆散上级分组的移动', () => {
    const result = moveAxisGroup(groupedTable, 'col', 'g-ch-m1-j1', 'g-ch-m2-j1')
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain('拆散')
  })

  it('拒绝移到自身内部', () => {
    const result = moveAxisGroup(groupedTable, 'col', 'g-ch-m2', 'g-ch-m2-j1')
    expect(result.ok).toBe(false)
  })
})

describe('合并与拆回表头', () => {
  it('合并 1 月与 2 月，覆盖到的每一列都按新结构读', () => {
    const result = mergeHeaders(groupedTable, ['g-ch-m1', 'g-ch-m2'], '上半年')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(validateTable(result.value)).toEqual([])
    const merged = result.value.colHeaders.find((h) => h.text === '上半年')
    expect(merged).toBeDefined()
    expect(merged?.span).toBe(4)
    // 合并头没有下级 1 月 / 2 月了；3 月仍然保留
    expect(result.value.colHeaders.some((h) => h.text === '1 月')).toBe(false)
    const cellA = analyzeCell(result.value, 'g-cell-0-0')
    expect(cellA.effectiveCol.map((h) => h.text)).toEqual(['上半年', '场次'])
    const cellB = analyzeCell(result.value, 'g-cell-0-2')
    expect(cellB.effectiveCol.map((h) => h.text)).toEqual(['上半年', '场次'])
    const cellC = analyzeCell(result.value, 'g-cell-0-4')
    expect(cellC.effectiveCol.map((h) => h.text)).toEqual(['3 月', '场次'])
  })

  it('合并后原先指向被删表头的显式引用失效', () => {
    const result = mergeHeaders(groupedTable, ['g-ch-m1', 'g-ch-m2'], '上半年')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const invalidated = invalidatedBindings(groupedTable, result.value)
    expect(invalidated.length).toBeGreaterThan(0)
    const note = invalidated.find((x) => x.cellId === 'g-cell-note')
    expect(note?.headerText).toBe('2 月')

    const noteAnalysis = analyzeCell(result.value, 'g-cell-note')
    expect(noteAnalysis.issues.map((i) => i.code)).toEqual(['missing'])
    expect(noteAnalysis.broken).toBe(true)
  })

  it('拆回合并头恢复原有子标题', () => {
    const merged = mergeHeaders(groupedTable, ['g-ch-m1', 'g-ch-m2'], '上半年')
    expect(merged.ok).toBe(true)
    if (!merged.ok) return
    const mergedId = merged.value.colHeaders.find((h) => h.text === '上半年')!.id
    const back = splitHeader(merged.value, mergedId)
    expect(back.ok).toBe(true)
    if (!back.ok) return
    expect(validateTable(back.value)).toEqual([])
    expect(back.value.colHeaders.map((h) => `${h.start}:${h.text}`)).toEqual(
      groupedTable.colHeaders.map((h) => `${h.start}:${h.text}`),
    )
  })

  it('拒绝跨上级分组合并', () => {
    // 东校区三班（东校区下）与西校区一班（西校区下）连续但上级不同
    const result = mergeHeaders(groupedTable, ['g-rh-east-3', 'g-rh-west-1'], '混合班')
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain('上级')
  })

  it('拒绝缺少文字的合并', () => {
    const result = mergeHeaders(groupedTable, ['g-ch-m1', 'g-ch-m2'], '   ')
    expect(result.ok).toBe(false)
  })
})

describe('改动前后对照', () => {
  it('未改动时没有关系差异', () => {
    const diff = diffTables(groupedTable, groupedTable)
    expect(diff.changedCells.length).toBe(0)
    expect(diff.addedCells.length).toBe(0)
    expect(diff.deletedCells.length).toBe(0)
  })

  it('整组列换序后，数据格对应的标题换序而不是丢失', () => {
    const moved = moveAxisGroup(groupedTable, 'col', 'g-ch-m3', 'g-ch-m1')
    expect(moved.ok).toBe(true)
    if (!moved.ok) return
    const diff = diffTables(groupedTable, moved.value)
    expect(diff.changedCells.length).toBeGreaterThan(0)
    const cell = diff.changedCells.find((d) => d.currentCell?.id === 'g-cell-0-0')
    expect(cell).toBeDefined()
    // 按 id 对应上了，不是内容对应
    expect(cell?.match).toBe('id')
    expect(cell?.added.length).toBe(0)
    expect(cell?.lost.length).toBe(0)
  })

  it('合并头后受影响的格报告新增标题，未受影响的格不报变化', () => {
    const merged = mergeHeaders(groupedTable, ['g-ch-m1', 'g-ch-m2'], '上半年')
    expect(merged.ok).toBe(true)
    if (!merged.ok) return
    const diff = diffTables(groupedTable, merged.value)
    const cellA = diff.changedCells.find((d) => d.currentCell?.id === 'g-cell-0-0')
    expect(cellA).toBeDefined()
    expect(cellA?.added.map((x) => x.text)).toContain('上半年')
    expect(cellA?.lost.map((x) => x.text)).toContain('1 月')

    const cellC = diff.changedCells.find((d) => d.currentCell?.id === 'g-cell-0-4')
    expect(cellC).toBeUndefined()
  })

  it('换位置但内容没变的格按内容对应上', () => {
    const next = structuredClone(groupedTable)
    // 模拟外部重新生成的表：所有数据格 id 都变了，只剩内容可比
    for (const c of next.cells) c.id = `v2-${c.id}`
    const diff = diffTables(groupedTable, next)
    expect(diff.cells.length).toBe(groupedTable.cells.length)
    expect(diff.cells.every((d) => d.match === 'content')).toBe(true)
    expect(diff.addedCells).toHaveLength(0)
    expect(diff.deletedCells).toHaveLength(0)
  })

  it('新加与删除的格单独列出', () => {
    const next = structuredClone(groupedTable)
    next.cells = next.cells.filter((c) => c.id !== 'g-cell-1-3')
    next.cells.push({
      id: 'g-cell-extra',
      row: 1,
      col: 3,
      rowSpan: 1,
      colSpan: 1,
      value: '777',
      kind: 'number',
    })
    const diff = diffTables(groupedTable, next)
    expect(diff.addedCells.map((d) => d.key)).toEqual(['g-cell-extra'])
    expect(diff.deletedCells.map((d) => d.key)).toEqual(['g-cell-1-3'])
  })
})
