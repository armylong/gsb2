import { describe, expect, it } from 'vitest'
import { groupedTable, plainTable } from '../src/domain/sample'
import { buildExportData, buildStandaloneHtml, exportedReadings } from '../src/export/standalone'
import { analyzeCell } from '../src/domain/relations'
import { mergeHeaders } from '../src/domain/tableUtils'

describe('导出独立网页', () => {
  it('导出数据中的读法与检查器一致', () => {
    const readings = exportedReadings(groupedTable)
    for (const cell of groupedTable.cells) {
      expect(readings[cell.id]).toBe(analyzeCell(groupedTable, cell.id).reading)
    }
  })

  it('导出的 HTML 是完整可单独打开的文档', () => {
    const html = buildStandaloneHtml(groupedTable)
    expect(html.startsWith('<!doctype html>')).toBe(true)
    expect(html).toContain('</html>')
    expect(html).toContain('<table class="grid" id="grid-table">')
    expect(html).not.toContain('src="/src/main.ts"')
    // 所有交叉引用都是相对内容，不依赖原应用
    expect(html).not.toMatch(/import\s+.*from\s+'\.\.\//)
  })

  it('导出 HTML 中每行的数据格数量与结构一致', () => {
    const html = buildStandaloneHtml(groupedTable)
    const rowSpans = [...html.matchAll(/<tr class="body-row">([\s\S]*?)<\/tr>/g)].map(
      (m) => [...m[1].matchAll(/<td class="cell/g)].length,
    )
    expect(rowSpans.length).toBe(groupedTable.rows.length)
    expect(rowSpans[0]).toBe(6)
    expect(rowSpans[4]).toBe(5) // 备注格横跨两列
  })

  it('无法解析的关联在导出页面被点名，其余格仍可用', () => {
    const html = buildStandaloneHtml(groupedTable)
    // 三处演示问题 + 小计 / 备注等
    expect(html).toContain('无法解析的关联')
    expect(html).toContain('data-goto="g-cell-2-1"')
    expect(html).toContain('data-goto="g-cell-3-0"')
    expect(html).toContain('data-goto="g-cell-0-5"')
    expect(html).toContain('含补录 7 人')
    expect(html).toContain('合计 1,284')
    // 有效的格仍然有读法数据
    expect(html).toContain('东校区 / 一班 × 1 月 / 场次')
  })

  it('导出 JSON 不会提前闭合 script', () => {
    const dangerous = JSON.parse(JSON.stringify(groupedTable)) as typeof groupedTable
    dangerous.title = '</script><script>alert(1)</script>'
    const html = buildStandaloneHtml(dangerous)
    expect(html).not.toContain('</script><script>alert(1)</script>')
    expect(html).toContain('\\u003c/script\\u003e')
  })

  it('合并后导出的表仍是合法结构，关系数据更新', () => {
    const merged = mergeHeaders(groupedTable, ['g-ch-m1', 'g-ch-m2'], '上半年')
    expect(merged.ok).toBe(true)
    if (!merged.ok) return
    const payload = buildExportData(merged.value)
    const cell = payload.cells.find((c) => c.id === 'g-cell-0-0')!
    expect(cell.colHeaders.map((h) => h.text)).toEqual(['上半年', '场次'])
    expect(cell.reading).toBe('东校区 / 一班 × 上半年 / 场次')
  })

  it('普通表导出也保留可导航的表格', () => {
    const html = buildStandaloneHtml(plainTable)
    expect(html).toContain('<td class="cell focusable"')
    expect(html).toContain('data-cell-id="p-cell-0-0"')
  })
})
