import { describe, expect, it } from 'vitest'
import { build, cellAtConsumed, effectiveRows, firstDivergence, readingOrder, rowNarration } from './engine'
import { SAMPLE_DOCS, getDoc } from './samples'
import { stitch } from './stitch'
import type { PatternDoc, TrialEdit } from './types'

const flat = getDoc('flat-demo')
const circular = getDoc('circular-demo')
const practice = getDoc('practice-broken')

describe('样图针数链', () => {
  it('往返织样图每行都不溢出, 行前/行后首尾相接', () => {
    const { rows, castOnMismatch } = build(flat)
    expect(castOnMismatch).toBe(0)
    expect(rows).toHaveLength(6)
    rows.forEach((row, i) => {
      expect(row.issues.filter((x) => x.level === 'error')).toEqual([])
      expect(row.before).toBe(i === 0 ? 14 : rows[i - 1].after)
      expect(row.after).toBe(row.before + row.cells.reduce(
        (d, c) => d + (c.stitch.produces - c.stitch.consumes), 0,
      ))
    })
    // 第 3 行净加 2 针(两份各加 1), 第 4 行净减 2 针
    expect(rows[2].before).toBe(14)
    expect(rows[2].after).toBe(16)
    expect(rows[3].before).toBe(16)
    expect(rows[3].after).toBe(14)
  })

  it('顺向织样图全程针数不变且全部从左向右读', () => {
    const { rows } = build(circular)
    rows.forEach((row) => {
      expect(row.before).toBe(20)
      expect(row.after).toBe(20)
      expect(row.dir).toBe('ltr')
    })
  })

  it('往返织方向逐行翻转', () => {
    const { rows } = build(flat)
    expect(rows.map((r) => r.dir)).toEqual(['ltr', 'rtl', 'ltr', 'rtl', 'ltr', 'rtl'])
  })

  it('边针左右各一份只算一遍: 行需求 = 2*边针 + 份数*每份消耗', () => {
    const { rows } = build(flat)
    const motifNeed = flat.rows[0].motif.reduce((s, x) => s + x.consumes, 0)
    expect(rows[0].needed).toBe(2 * flat.edge + flat.repeat * motifNeed)
    const edgeCells = rows[0].cells.filter((c) => c.segment === 'edge')
    expect(edgeCells).toHaveLength(2)
  })

  it('并针只占一格却消耗两针, consumeStart/End 覆盖两针', () => {
    const { rows } = build(flat)
    const dec = rows[0].cells.find((c) => c.stitch.kind === 'DEC')!
    expect(dec.stitch.consumes).toBe(2)
    expect(dec.stitch.produces).toBe(1)
    expect(dec.consumeEnd - dec.consumeStart + 1).toBe(2)
  })

  it('练习稿第二行只有第 2 份花样溢出, 第 1 份照常', () => {
    const { rows } = build(practice)
    const b1 = rows[0]
    expect(b1.after).toBe(12)
    const b2 = rows[1]
    expect(b2.before).toBe(12)
    const seg = b2.segmentIssues
    expect(seg[0].overflow).toBe(false)
    expect(seg[1].overflow).toBe(true)
    expect(seg[1].missing).toBe(5) // 第二份从第 12 针起吃 8 针, 行前只有 12 针
    expect(b2.issues[0].code).toBe('overflow')
    // 溢出只标在对应段, 第一份与边针格子仍然全部展开
    expect(b2.cells.filter((c) => c.segment === 0)).toHaveLength(7)
    expect(b2.cells.filter((c) => c.segment === 1)).toHaveLength(7)
  })
})

describe('读法顺序与定位', () => {
  it('rtl 行的阅读顺序是视觉顺序的反转', () => {
    const { rows } = build(flat)
    const rtl = rows[1]
    expect(readingOrder(rtl).map((c) => c.visualIndex)).toEqual(
      [...rtl.cells.map((c) => c.visualIndex)].reverse(),
    )
  })

  it('已吃针数能定位到当前格子(含两针并一针的连吃)', () => {
    const { rows } = build(flat)
    const row = rows[0]
    const dec = row.cells.find((c) => c.stitch.kind === 'DEC')!
    // DEC 起点之前的针数
    const beforeDec = row.cells
      .filter((c) => c.visualIndex < dec.visualIndex)
      .reduce((s, c) => s + c.stitch.consumes, 0)
    expect(cellAtConsumed(row, beforeDec)?.key).toBe(dec.key)
    expect(cellAtConsumed(row, beforeDec + 1)?.key).toBe(dec.key) // 连吃第二针还在这格
    expect(cellAtConsumed(row, row.needed)).toBeNull()
  })

  it('逐行读法文字里并针标注两针', () => {
    const { rows } = build(flat)
    const text = rowNarration(rows[0]).join('\n')
    expect(text).toContain('两针并一针')
  })
})

describe('整段重复', () => {
  it('改成重复 3 份后针数按三份计算, 起针对不上时第一行报错', () => {
    const edits: TrialEdit[] = [{ rowId: 'f1', repeat: 3 }]
    const { rows, castOnMismatch } = build(flat, edits)
    expect(rows[0].repeat).toBe(3)
    expect(rows[0].needed).toBe(2 + 3 * 6)
    expect(castOnMismatch).toBe(6)
    expect(rows[0].issues.some((i) => i.code === 'caston-mismatch')).toBe(true)
    // 其它行仍是默认两份
    expect(rows[1].repeat).toBe(2)
  })

  it('试改与原稿的第一处分歧行', () => {
    const original = build(flat).rows
    const trial = build(flat, [{ rowId: 'f3', motif: flat.rows[2].motif.map((s) => ({ ...s })) }]).rows
    expect(firstDivergence(original, trial)).toBe(-1)

    const wider: TrialEdit[] = [
      { rowId: 'f3', motif: [...flat.rows[2].motif, stitch('INC')] },
    ]
    const trial2 = build(flat, wider).rows
    // f3 是第 3 行(index 2), 本行需求先变, 行后针数也变
    expect(firstDivergence(original, trial2)).toBe(2)
  })

  it('effectiveRows 对未改行保留原稿', () => {
    const er = effectiveRows(flat, [{ rowId: 'f1', repeat: 1 }])
    expect(er[0].repeat).toBe(1)
    expect(er[1].repeat).toBe(2)
    expect(er[0].motif).not.toBe(flat.rows[0].motif) // 是拷贝, 改试改不污染原稿
  })
})

describe('自定义文档', () => {
  it('slack: 上一行比下一行宽时给出多余针提醒', () => {
    const doc: PatternDoc = {
      id: 'x',
      name: 'x',
      mode: 'flat',
      castOn: 10,
      repeat: 1,
      edge: 0,
      rows: [
        { id: 'x1', motif: [stitch('INC'), stitch('K'), stitch('K')] }, // 吃3吐4
        { id: 'x2', motif: [stitch('K'), stitch('K')] }, // 吃2, 行前 4 针, 余 2
      ],
    }
    const { rows } = build(doc)
    expect(rows[1].slack).toBe(true)
    expect(rows[1].issues.some((i) => i.code === 'slack')).toBe(true)
  })

  it('全部三张样图都能从头走到尾且行数正确', () => {
    for (const d of SAMPLE_DOCS) {
      const { rows } = build(d)
      expect(rows).toHaveLength(d.rows.length)
      expect(rows[rows.length - 1].cells.length).toBeGreaterThan(0)
    }
  })
})
