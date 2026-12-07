import { describe, expect, it } from 'vitest'
import { buildLayout, blackRunsOf, labelWidthInPx } from '../lib/layout'
import { decodeLayout, resultSummary, collectFindings } from '../lib/decode'
import { encode, totalModulesFor, validateCode, DIGIT_PATTERN, SAMPLE_CODES } from '../lib/rule'
import { RESOLUTION_PAIR } from '../lib/state'

describe('rule', () => {
  it('总模数只由位数决定', () => {
    expect(encode('00127735').totalModules).toBe(totalModulesFor(8))
    expect(encode('001277350012').totalModules).toBe(totalModulesFor(12))
  })

  it('每个数字的宽窄组合互不相同且恰好两根宽条', () => {
    const widths = DIGIT_PATTERN.map((pattern) => pattern.join(''))
    expect(new Set(widths).size).toBe(10)
    for (const pattern of DIGIT_PATTERN) {
      expect(pattern.filter((w) => w === 2).length).toBe(2)
    }
  })

  it('编号校验', () => {
    expect(validateCode('00127735')).toBeNull()
    expect(validateCode('')).not.toBeNull()
    expect(validateCode('0012773a')).not.toBeNull()
    expect(validateCode('001277')).not.toBeNull()
    expect(validateCode('00127735001234')).not.toBeNull()
  })

  it('样例都满足规则', () => {
    for (const sample of SAMPLE_CODES) {
      expect(validateCode(sample.code)).toBeNull()
    }
  })
})

describe('layout', () => {
  it('标签宽度按 dpi 取整', () => {
    expect(labelWidthInPx({ widthMm: 30, dpi: 300, marginMm: 3 })).toBe(354)
    expect(labelWidthInPx({ widthMm: 32, dpi: 300, marginMm: 3 })).toBe(378)
    expect(labelWidthInPx({ widthMm: 32, dpi: 150, marginMm: 3 })).toBe(189)
  })

  it('栅格两端的留白像素与规格一致', () => {
    const layout = buildLayout('00127735', { widthMm: 30, dpi: 300, marginMm: 3 })
    // 左留白内不应有黑像素
    const mid = Math.floor((layout.barTopPx + layout.barBottomPx) / 2)
    for (let x = 0; x < layout.marginPx; x++) {
      expect(layout.raster[mid * layout.labelWidthPx + x]).toBe(1)
    }
    for (let x = layout.labelWidthPx - layout.marginPx; x < layout.labelWidthPx; x++) {
      expect(layout.raster[mid * layout.labelWidthPx + x]).toBe(1)
    }
  })
})

describe('读回', () => {
  it('默认样张在 300dpi 可读', () => {
    const layout = buildLayout('00127735', { widthMm: 30, dpi: 300, marginMm: 3 })
    const result = decodeLayout(layout)
    expect(result.ok).toBe(true)
    expect(result.decodedText).toBe('00127735')
    expect(result.blackRunCount).toBe(result.expectedBlackRunCount)
  })

  it('内置精度对照例：A 可读，B 不可读', () => {
    const a = decodeLayout(buildLayout(RESOLUTION_PAIR.code, RESOLUTION_PAIR.a))
    const b = decodeLayout(buildLayout(RESOLUTION_PAIR.code, RESOLUTION_PAIR.b))
    expect(a.ok).toBe(true)
    expect(b.ok).toBe(false)
    expect(resultSummary(a)).toBe('可读')
    expect(b.failure?.kind).toBe('run-count')
    expect(b.failure?.positionPx).toBeGreaterThan(0)
    expect(b.findings.some((f) => f.kind.endsWith('vanished'))).toBe(true)
  })

  it('失败时保留可定位的位置与消失段的信息', () => {
    const b = decodeLayout(buildLayout(RESOLUTION_PAIR.code, RESOLUTION_PAIR.b))
    const vanished = b.findings.filter((f) => f.kind.endsWith('vanished'))
    expect(vanished.length).toBeGreaterThan(0)
    for (const finding of vanished) {
      expect(finding.positionPx).toBeGreaterThanOrEqual(0)
      expect(finding.positionPx).toBeLessThanOrEqual(buildLayout(RESOLUTION_PAIR.code, RESOLUTION_PAIR.b).labelWidthPx)
      expect(finding.actualWidthPx).toBe(0)
    }
    expect(b.failure?.digitIndex).not.toBeNull()
  })

  it('窄条消失时黑色段数少于结构应有段数', () => {
    const layout = buildLayout('00127735', { widthMm: 24, dpi: 150, marginMm: 3 })
    const result = decodeLayout(layout)
    expect(result.blackRunCount).toBeLessThan(result.expectedBlackRunCount)
    expect(result.ok).toBe(false)
  })

  it('宽度变化会被列出来', () => {
    const layout = buildLayout('0012773500', { widthMm: 30, dpi: 300, marginMm: 4 })
    const result = decodeLayout(layout)
    expect(result.ok).toBe(true)
    expect(result.findings.some((f) => f.kind === 'bar-width-shift' || f.kind === 'gap-width-shift')).toBe(true)
    expect(collectFindings(layout).length).toBe(result.findings.length)
  })

  it('条码云一行的读回只由栅格决定', () => {
    const layout = buildLayout('001277350012', { widthMm: 32, dpi: 150, marginMm: 3 })
    const runs = blackRunsOf(layout)
    expect(runs.every((run) => run.widthPx > 0)).toBe(true)
  })
})
