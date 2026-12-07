import { describe, expect, it } from 'vitest'
import { useWorkbook } from './workbook'

describe('workbook anchors', () => {
  it('toggles a column lock from the ref chip', () => {
    const wb = useWorkbook()
    wb.clearAll()
    wb.setCursor({ r: 1, c: 3 })
    wb.commitCell({ r: 1, c: 3 }, '=B2+C2')
    wb.setCursor({ r: 1, c: 3 })
    expect(wb.selectedCell.value.raw).toBe('=B2+C2')
    wb.toggleAnchor(0, 'col')
    expect(wb.selectedCell.value.raw).toBe('=$B2+C2')
  })
  it('exposes preview after keyboard fill', () => {
    const wb = useWorkbook()
    wb.loadSample()
    wb.setCursor({ r: 2, c: 4 })
    wb.beginKeyboardFill('right')
    expect(wb.preview.value?.plan.targets.length).toBe(1)
  })
})
