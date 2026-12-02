import { describe, expect, it } from 'vitest'
import { buildSegments, diffAnnotationSets, planOverlap } from './marks'
import type { Annotation } from './types'

function mkAnn(id: string, start: number, end: number, reading: string, cover?: string): Annotation {
  return { id, start, end, cover: cover ?? '', origin: cover ?? '', reading, createdAt: 0, updatedAt: 0 }
}

describe('planOverlap 重叠影响', () => {
  it('新范围被旧标注包含：旧标注拆成左右两个残段', () => {
    const old = [mkAnn('old1', 0, 6, 'Full', '林黛玉呀')]
    const plan = planOverlap(old, 1, 3)
    expect(plan).toHaveLength(1)
    expect(plan[0].fullyReplaced).toBe(false)
    expect(plan[0].residuals.map((r) => [r.start, r.end])).toEqual([
      [0, 1],
      [3, 6],
    ])
    expect(plan[0].residuals[0].reading).toBe('Full')
  })

  it('新范围完整覆盖旧标注：旧标注整条被替换、无残段', () => {
    const old = [mkAnn('old1', 2, 4, 'Old')]
    const plan = planOverlap(old, 0, 10)
    expect(plan[0].fullyReplaced).toBe(true)
    expect(plan[0].residuals).toHaveLength(0)
  })

  it('边缘相接不算重叠', () => {
    const old = [mkAnn('old1', 0, 3, 'a')]
    expect(planOverlap(old, 3, 5)).toHaveLength(0)
  })

  it('部分边缘重叠只保留一侧残段', () => {
    const old = [mkAnn('old1', 0, 4, 'a')]
    const plan = planOverlap(old, 2, 6)
    expect(plan[0].residuals.map((r) => [r.start, r.end])).toEqual([[0, 2]])
  })
})

describe('diffAnnotationSets 标法对比', () => {
  it('识别新增、删除、读音修改、相同', () => {
    const current = [
      mkAnn('c1', 0, 3, 'Lín Dàiyù', '林黛玉'),
      mkAnn('c2', 4, 7, 'Jiǎ Bǎoyù', '贾宝玉'),
      mkAnn('c3', 8, 11, 'Wáng Xīfèng', '王熙凤'),
    ]
    const next = [
      { id: 'n1', start: 0, end: 3, cover: '林黛玉', reading: 'Lín Dài Yù' }, // 改分写
      { id: 'n3', start: 8, end: 11, cover: '王熙凤', reading: 'Wáng Xīfèng' }, // 相同
      { id: 'n4', start: 12, end: 14, cover: '薛宝钗', reading: 'Xuē' }, // 新增
      // 贾宝玉被删除
    ]
    const changes = diffAnnotationSets(current, next)
    const kinds = Object.fromEntries(changes.map((c) => [c.kind + (c.cover ?? ''), c]))
    expect(changes.some((c) => c.kind === 'changed' && c.oldReading === 'Lín Dàiyù' && c.newReading === 'Lín Dài Yù')).toBe(true)
    expect(changes.some((c) => c.kind === 'removed' && c.cover === '贾宝玉')).toBe(true)
    expect(changes.some((c) => c.kind === 'added' && c.cover === '薛宝钗')).toBe(true)
    expect(changes.some((c) => c.kind === 'same' && c.cover === '王熙凤')).toBe(true)
    expect(kinds).toBeTruthy()
  })

  it('空白差异视为相同读音', () => {
    const changes = diffAnnotationSets([mkAnn('c1', 0, 2, '  Lín  Dài ') ], [{ start: 0, end: 2, cover: '林黛', reading: 'Lín Dài' }])
    expect(changes.find((c) => c.kind === 'same')).toBeTruthy()
  })
})

describe('buildSegments 预览分段', () => {
  it('按标注边界切分并附带读音', () => {
    const text = '林黛玉来了'
    const segs = buildSegments(text, [mkAnn('a', 0, 3, 'Lín')])
    const ruby = segs.find((s) => s.reading)
    expect(ruby?.text).toBe('林黛玉')
    expect(ruby?.reading).toBe('Lín')
    expect(segs.filter((s) => !s.reading).map((s) => s.text).join('')).toBe('来了')
  })

  it('标注越界被过滤', () => {
    const segs = buildSegments('abc', [mkAnn('a', 0, 99, 'x')])
    expect(segs.map((s) => s.text).join('')).toBe('abc')
  })
})
