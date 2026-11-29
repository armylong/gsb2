import { describe, expect, it } from 'vitest'
import { measureText } from '@/engine/text'

describe('measureText', () => {
  it('长英文单词比一行宽时记为不可断超宽', () => {
    const result = measureText('RSVP20251188EXHIBITIONHALLENTRANCE', {
      maxWidthPx: 120,
      fontPx: 16,
    })
    expect(result.unbreakableOverflow).toBe(true)
    expect(result.overflowPx).toBeGreaterThan(0)
  })

  it('普通中文句子只折行, 不算超宽', () => {
    const result = measureText('这是一段会自然折成好几行的说明文字', {
      maxWidthPx: 120,
      fontPx: 16,
    })
    expect(result.lines).toBeGreaterThan(1)
    expect(result.overflowPx).toBe(0)
    expect(result.unbreakableOverflow).toBe(false)
  })

  it('宽度足够时保持一行', () => {
    const result = measureText('短标题', { maxWidthPx: 400, fontPx: 16 })
    expect(result.lines).toBe(1)
    expect(result.overflowPx).toBe(0)
  })

  it('空字符串仍然算作一行占位', () => {
    const result = measureText('', { maxWidthPx: 200, fontPx: 16 })
    expect(result.lines).toBe(1)
  })

  it('中英混排的断行不会把拉丁词拆开', () => {
    const result = measureText('凭证 ABCDEF 从东侧门入场', { maxWidthPx: 50, fontPx: 16 })
    expect(result.unbreakableOverflow).toBe(true)
    expect(result.overflowPx).toBeGreaterThan(0)
  })
})
