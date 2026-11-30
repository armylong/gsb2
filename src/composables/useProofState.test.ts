import { beforeEach, describe, expect, it } from 'vitest'
import { useProofState } from './useProofState'

describe('设置消毒与撤回历史', () => {
  let s: ReturnType<typeof useProofState>
  beforeEach(() => {
    s = useProofState()
    s._resetForTests()
  })

  it('页数小数被取整,且不会产生分数页号', () => {
    s.update({ pageCount: 8.5 })
    expect(s.settings.pageCount).toBe(9)
    expect(s.volumes.value.every((v) => v.realPages.every((p) => Number.isInteger(p)))).toBe(true)
  })

  it('页数被夹在 1..200', () => {
    s.update({ pageCount: -3 })
    expect(s.settings.pageCount).toBe(1)
    s.update({ pageCount: 999 })
    expect(s.settings.pageCount).toBe(200)
  })

  it('拆分方案中的小数/0/负数被剔除', () => {
    s.update({ pageCount: 8, volumeSizes: [3.5, 4, 0.5, 0] })
    // 过滤后 [3,4] 和为 7 ≠ 8 → 内核回退自动方案(单册)
    expect(s.volumes.value).toHaveLength(1)
  })

  it('无实际变化的更新不入历史,撤回按钮保持禁用', () => {
    expect(s.canUndo.value).toBe(false)
    s.update({ direction: 'ltr' }) // 默认就是 ltr
    expect(s.canUndo.value).toBe(false)
    s.resetAll() // 已在默认态
    expect(s.canUndo.value).toBe(false)
  })

  it('真实修改入历史且可逐步撤回', () => {
    s.update({ direction: 'rtl' })
    s.update({ pageCount: 10 })
    expect(s.history.value).toHaveLength(2)
    expect(s.settings.pageCount).toBe(10)
    s.undo()
    expect(s.settings.pageCount).toBe(8)
    expect(s.settings.direction).toBe('rtl')
    s.undo()
    expect(s.settings.direction).toBe('ltr')
    expect(s.canUndo.value).toBe(false)
  })

  it('重置在非默认态时入历史并可撤回', () => {
    s.update({ pageCount: 12 })
    s.resetAll()
    expect(s.settings.pageCount).toBe(8)
    expect(s.canUndo.value).toBe(true)
    s.undo()
    expect(s.settings.pageCount).toBe(12)
  })
})
