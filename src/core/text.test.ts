import { describe, expect, it } from 'vitest'
import { diffOps, findAnchor, graphemeCount, remapMarks } from './text'
import type { Annotation } from './types'

function ann(id: string, text: string, anchor: string, occurrence = 0, reading = 'r'): Annotation {
  const r = findAnchor(text, anchor, occurrence)
  return { id, start: r.start, end: r.end, cover: anchor, origin: anchor, reading, createdAt: 0, updatedAt: 0 }
}

describe('diffOps', () => {
  it('识别前缀插入', () => {
    const ops = diffOps('林黛玉', '新林黛玉')
    const ins = ops.filter((o) => o.type === 'insert')
    expect(ins.length).toBe(1)
    expect(ins[0].newStart).toBe(0)
    expect(ins[0].newEnd).toBe(1)
  })

  it('全相等时返回单个 equal', () => {
    const ops = diffOps('abc', 'abc')
    expect(ops).toHaveLength(1)
    expect(ops[0].type).toBe('equal')
    expect(ops[0].oldStart).toBe(0)
    expect(ops[0].oldEnd).toBe(3)
  })

  it('替换单字 = 删除 + 插入', () => {
    const ops = diffOps('解大娘', '谢大娘')
    expect(ops.some((o) => o.type === 'delete' && o.oldStart === 0 && o.oldEnd === 1)).toBe(true)
    expect(ops.some((o) => o.type === 'insert' && o.newStart === 0 && o.newEnd === 1)).toBe(true)
  })
})

describe('remapMarks 标注跟字', () => {
  it('在标注前面插字：偏移整体后移，标注 id 与读音保留', () => {
    const oldText = '林黛玉：好'
    const newText = '哎，林黛玉：好'
    const out = remapMarks(oldText, newText, [ann('a1', oldText, '林黛玉', 0, 'Lín')])
    expect(out.lost).toHaveLength(0)
    expect(out.orphanIds).toHaveLength(0)
    const m = out.marks[0]
    expect(m.id).toBe('a1')
    expect(m.start).toBe(2)
    expect(m.end).toBe(5)
    expect(newText.slice(m.start, m.end)).toBe('林黛玉')
    expect(m.reading).toBe('Lín')
  })

  it('在标注内部插字：标注范围包入新字，不产生丢失', () => {
    const oldText = '林黛玉'
    const newText = '林小黛玉'
    const out = remapMarks(oldText, newText, [ann('a1', oldText, '林黛玉')])
    expect(out.lost).toHaveLength(0)
    const m = out.marks[0]
    expect([m.start, m.end]).toEqual([0, 4])
    expect(m.cover).toBe('林小黛玉')
  })

  it('删除标注中的一个字：幸存字重新成段，丢失字单独列出', () => {
    const oldText = '林黛玉'
    const newText = '林玉'
    const out = remapMarks(oldText, newText, [ann('a1', oldText, '林黛玉', 0, 'Lín Dài Yù')])
    expect(out.orphanIds).toHaveLength(0)
    expect(out.marks[0].cover).toBe('林玉')
    expect(out.lost).toHaveLength(1)
    expect(out.lost[0].fragment).toBe('黛')
    expect(out.lost[0].reason).toBe('deleted')
    expect(out.lost[0].hint).toContain('林')
  })

  it('整段被删且无共同字：标注进 orphanIds 并产出丢失问题', () => {
    const oldText = '林黛玉'
    const newText = '薛宝钗'
    const out = remapMarks(oldText, newText, [ann('a1', oldText, '林黛玉')])
    expect(out.marks).toHaveLength(0)
    expect(out.orphanIds).toEqual(['a1'])
    expect(out.lost).toHaveLength(1)
    expect(out.lost[0].fragment).toBe('林黛玉')
    expect(out.lost[0].fullyLost).toBe(true)
    // hint 是当前文本里的附近文字
    expect(out.lost[0].hint.length).toBeGreaterThan(0)
  })

  it('替换姓氏字：丢失片段标记为 replaced，旧标注收紧到幸存字，替换字进入问题 hint', () => {
    const oldText = '解大娘'
    const newText = '谢大娘'
    const out = remapMarks(oldText, newText, [ann('a1', oldText, '解大娘', 0, 'Xiè')])
    expect(out.lost[0].fragment).toBe('解')
    expect(out.lost[0].reason).toBe('replaced')
    // 「解」被替换后，旧标注只跟随幸存的「大娘」
    expect(out.marks[0].cover).toBe('大娘')
    // 问题定位 hint 覆盖替换后的附近文字
    expect(out.lost[0].hint).toContain('谢大娘')
  })

  it('挪动整段（移动语序）：标注跟着整块走到新位置', () => {
    const oldText = 'XABCY'
    const newText = 'XYABC'
    const out = remapMarks(oldText, newText, [ann('a1', oldText, 'ABC', 0, 'r')])
    expect(out.lost).toHaveLength(0)
    const m = out.marks[0]
    expect(newText.slice(m.start, m.end)).toBe('ABC')
    expect([m.start, m.end]).toEqual([2, 5])
  })

  it('重复出现的同名标注各自映射到正确的那一次出现', () => {
    const oldText = '张磊：张磊'
    const newText = '张磊：大张磊'
    const a0 = ann('a0', oldText, '张磊', 0)
    const a1 = ann('a1', oldText, '张磊', 1)
    const out = remapMarks(oldText, newText, [a0, a1])
    const m0 = out.marks.find((m) => m.id === 'a0')!
    const m1 = out.marks.find((m) => m.id === 'a1')!
    expect(newText.slice(m0.start, m0.end)).toBe('张磊')
    expect(newText.slice(m1.start, m1.end)).toBe('张磊')
    expect(m1.start).toBe(4) // 「张磊：大」之后
  })

  it('跨行选区含换行符，在选区前面插字后区间整体平移且仍跨换行', () => {
    const oldText = '解大娘：灯坏了，\n仇管家，去看看'
    const anchor = '灯坏了，\n仇管家'
    const r = findAnchor(oldText, anchor)
    expect(oldText.slice(r.start, r.end)).toContain('\n')
    const newText = '解大娘：后院的灯坏了，\n仇管家，去看看线路'
    const out = remapMarks(oldText, newText, [{ id: 'x', start: r.start, end: r.end, cover: anchor, reading: 'r' }])
    const m = out.marks[0]
    // 前面插入的「后院的」只把选区向后平移 3 个码元，不被吞进标注
    expect(m.start).toBe(r.start + 3)
    expect(newText.slice(m.start, m.end)).toBe('灯坏了，\n仇管家')
  })

  it('组合字符（e + U+0301）按 UTF-16 偏移对齐，字素计数为 1 个 é', () => {
    const combo = 'Chloé'
    expect(combo.length).toBe(6) // C h l o e + 组合符
    expect(graphemeCount(combo)).toBe(5)
    const oldText = `${combo} 你好`
    const newText = `${combo} 你好呀`
    const out = remapMarks(oldText, newText, [ann('c1', oldText, combo, 0, 'Kloˈe')])
    expect(out.lost).toHaveLength(0)
    expect(out.marks[0].start).toBe(0)
    expect(out.marks[0].end).toBe(6)
    expect(newText.slice(0, 6)).toBe(combo)
  })
})
