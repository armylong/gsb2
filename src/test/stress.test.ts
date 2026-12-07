import { describe, expect, it } from 'vitest'
import { buildLayout } from '../lib/layout'
import { decodeLayout } from '../lib/decode'

describe('极值版式不崩溃', () => {
  it('所有宽度 × 留白 × 精度组合都有确定结果', () => {
    for (const code of ['00127735', '001277350012']) {
      for (const widthMm of [20, 20.5, 30, 59.5, 60]) {
        for (const marginMm of [2, 3.5, 6, 8]) {
          for (const dpi of [150, 203, 300, 600]) {
            const layout = buildLayout(code, { widthMm, dpi, marginMm })
            const result = decodeLayout(layout)
            expect(result.expectedText).toBe(code)
            expect(result.blackRunCount).toBeGreaterThanOrEqual(0)
            expect(result.failure === null || result.failure.message.length > 0).toBe(true)
            expect(layout.raster.length).toBe(layout.labelWidthPx * layout.labelHeightPx)
            expect(layout.elements.length).toBeGreaterThan(0)
          }
        }
      }
    }
  })

  it('极窄可用宽度下给出可定位的失败而不是异常', () => {
    const layout = buildLayout('001277350012', { widthMm: 20, dpi: 150, marginMm: 8 })
    const result = decodeLayout(layout)
    expect(result.ok).toBe(false)
    expect(result.failure?.positionPx === null || result.failure!.positionPx! >= 0).toBe(true)
  })
})
