import { describe, expect, it } from 'vitest'
import {
  autoSplitPoints,
  impose,
  imposeBooklet,
  locatePage,
  locateSlot,
  padPages,
  readerSpreads,
  roundUpTo4,
  type ImpositionOptions,
} from './engine'

const base = (over: Partial<ImpositionOptions> = {}): ImpositionOptions => ({
  pageCount: 8,
  direction: 'ltr',
  blankMode: 'tail',
  flip: 'longEdge',
  ...over,
})

describe('roundUpTo4', () => {
  it('补齐到 4 的倍数', () => {
    expect(roundUpTo4(8)).toBe(8)
    expect(roundUpTo4(10)).toBe(12)
    expect(roundUpTo4(1)).toBe(4)
  })
})

describe('8 页 LTR 骑马钉公式', () => {
  const r = impose(base())
  const b = r.booklets[0]

  it('两张贴纸，外张在前（套帖顺序）', () => {
    expect(b.sheetCount).toBe(2)
    expect(b.sheets.map((s) => s.sheetNo)).toEqual([1, 2])
  })

  it('外张正面 [8,1]，背面 [2,7]', () => {
    const s1 = b.sheets[0]
    expect(s1.front.left.slotInfo.logicalPage).toBe(8)
    expect(s1.front.right.slotInfo.logicalPage).toBe(1)
    expect(s1.back.left.slotInfo.logicalPage).toBe(2)
    expect(s1.back.right.slotInfo.logicalPage).toBe(7)
  })

  it('内张正面 [6,3]，背面 [4,5]', () => {
    const s2 = b.sheets[1]
    expect([s2.front.left.slotInfo.logicalPage, s2.front.right.slotInfo.logicalPage]).toEqual([6, 3])
    expect([s2.back.left.slotInfo.logicalPage, s2.back.right.slotInfo.logicalPage]).toEqual([4, 5])
  })

  it('阅读顺序仍是 1..8，且每格箭头指向中缝', () => {
    expect(b.padded.map((p) => p.logicalPage)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    for (const s of b.sheets) {
      expect(s.front.left.spineArrow).toBe('→')
      expect(s.front.right.spineArrow).toBe('←')
      expect(s.back.left.spineArrow).toBe('→')
      expect(s.back.right.spineArrow).toBe('←')
    }
  })

  it('读者跨页：封面外侧只有封面，随后 [2,3] [4,5] [6,7]，封底外侧', () => {
    const sp = readerSpreads(b, 'ltr')
    expect(sp).toHaveLength(5)
    expect(sp[0].near).toBeNull()
    expect(sp[0].far?.logicalPage).toBe(1)
    expect(sp[1].near?.logicalPage).toBe(2)
    expect(sp[1].far?.logicalPage).toBe(3)
    expect(sp[3].near?.logicalPage).toBe(6)
    expect(sp[3].far?.logicalPage).toBe(7)
    expect(sp[4].near?.logicalPage).toBe(8)
    expect(sp[4].far).toBeNull()
  })

  it('locatePage 能从任意页反查册/张/面/格', () => {
    const loc = locatePage(r, 1)!
    expect(loc.sheetNo).toBe(1)
    expect(loc.sideName).toBe('front')
    expect(loc.cell.slot).toBe('right')
    const loc8 = locatePage(r, 8)!
    expect(loc8.sheetNo).toBe(1)
    expect(loc8.cell.slot).toBe('left')
    const loc5 = locatePage(r, 5)!
    expect(loc5.sheetNo).toBe(2)
    expect(loc5.sideName).toBe('back')
    expect(loc5.cell.slot).toBe('right')
  })
})

describe('翻面朝向', () => {
  it('长边翻转：正面正立，背面倒置', () => {
    const b = imposeBooklet([1, 2, 3, 4], base({ pageCount: 4 }), 1, 1)
    expect(b.sheets[0].front.left.up).toBe(true)
    expect(b.sheets[0].front.topArrow).toBe('↑')
    expect(b.sheets[0].back.left.up).toBe(false)
    expect(b.sheets[0].back.right.up).toBe(false)
    expect(b.sheets[0].back.topArrow).toBe('↓')
  })

  it('短边翻转：两面都正立', () => {
    const b = imposeBooklet(
      [1, 2, 3, 4],
      base({ pageCount: 4, flip: 'shortEdge' }),
      1,
      1,
    )
    expect(b.sheets[0].front.left.up).toBe(true)
    expect(b.sheets[0].back.left.up).toBe(true)
    expect(b.sheets[0].back.topArrow).toBe('↑')
  })
})

describe('10 页补白', () => {
  it('tail：两空白在尾部，封底是第 10 页', () => {
    const r = impose(base({ pageCount: 10, blankMode: 'tail' }))
    const b = r.booklets[0]
    expect(b.paddedCount).toBe(12)
    expect(b.blankCount).toBe(2)
    expect(b.padded.slice(0, 10).map((p) => p.logicalPage)).toEqual(
      Array.from({ length: 10 }, (_, i) => i + 1),
    )
    expect(b.padded.slice(10).every((p) => p.blank)).toBe(true)
    expect(b.padded[9].role).toBe('backCover')
    // 外张正面变成 [12(空白), 1]
    expect(b.sheets[0].front.left.slotInfo.blank).toBe(true)
    expect(b.sheets[0].front.right.slotInfo.logicalPage).toBe(1)
    // 尾空白的另一张在外张背面右格，封底 10 落在内层第二张正面左格
    expect(b.sheets[0].back.right.slotInfo.blank).toBe(true)
    expect(b.sheets[1].front.left.slotInfo.logicalPage).toBe(10)
    expect(b.sheets[0].front.left.slotInfo.blankNote).toBe('尾部补白')
  })

  it('beforeBack：空白在封底前，封底仍占补齐序列最后一位', () => {
    const r = impose(base({ pageCount: 10, blankMode: 'beforeBack' }))
    const b = r.booklets[0]
    const seq = b.padded.map((p) => p.logicalPage)
    expect(seq).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, null, null, 10])
    expect(b.padded[11].role).toBe('backCover')
    expect(b.padded[9].blankNote).toBe('封底前补白')
    // 外张正面 [10, 1]：封底仍与封面同张
    expect(b.sheets[0].front.left.slotInfo.logicalPage).toBe(10)
    expect(b.sheets[0].front.right.slotInfo.logicalPage).toBe(1)
  })

  it('两种模式下真实内页编号都不被改写', () => {
    for (const blankMode of ['tail', 'beforeBack'] as const) {
      const b = impose(base({ pageCount: 10, blankMode })).booklets[0]
      const real = b.padded.filter((p) => !p.blank).map((p) => p.logicalPage)
      expect(real).toEqual(Array.from({ length: 10 }, (_, i) => i + 1))
    }
  })

  it('padPages 直接验证角色标注', () => {
    const p = padPages([1, 2, 3], 'tail', 1, 1)
    expect(p.map((x) => x.role)).toEqual([
      'cover',
      'insideFront',
      'backCover',
      'blank',
    ])
    // 单册时补白说明不带册号前缀
    expect(p[3].blankNote).toBe('尾部补白')
  })

  it('多册时补白说明带册号前缀', () => {
    const r = impose(base({ pageCount: 10 }), [6])
    const notes = r.booklets[0].padded.filter((p) => p.blank).map((p) => p.blankNote)
    expect(notes).toEqual(['第1册·尾部补白', '第1册·尾部补白'])
  })
})

describe('RTL 右翻阅读', () => {
  const r = impose(base({ direction: 'rtl' }))
  const b = r.booklets[0]

  it('外张正面 [1,8]，背面 [7,2]（LTR 的镜像）', () => {
    expect(b.sheets[0].front.left.slotInfo.logicalPage).toBe(1)
    expect(b.sheets[0].front.right.slotInfo.logicalPage).toBe(8)
    expect(b.sheets[0].back.left.slotInfo.logicalPage).toBe(7)
    expect(b.sheets[0].back.right.slotInfo.logicalPage).toBe(2)
  })

  it('内张正面 [3,6]，背面 [5,4]', () => {
    const s2 = b.sheets[1]
    expect([s2.front.left.slotInfo.logicalPage, s2.front.right.slotInfo.logicalPage]).toEqual([3, 6])
    expect([s2.back.left.slotInfo.logicalPage, s2.back.right.slotInfo.logicalPage]).toEqual([5, 4])
  })

  it('读者跨页整体镜像：封面在 far、内跨页左右对调、封底末跨页 near 为空', () => {
    const sp = readerSpreads(b, 'rtl')
    expect(sp[0].near).toBeNull()
    expect(sp[0].far?.logicalPage).toBe(1)
    expect(sp[1].near?.logicalPage).toBe(3)
    expect(sp[1].far?.logicalPage).toBe(2)
    expect(sp[4].near).toBeNull()
    expect(sp[4].far?.logicalPage).toBe(8)
  })

  it('10 页 RTL + beforeBack：封底仍与封面同张（正面 [10,1] 的左右对调为 [1,10]）', () => {
    const b2 = impose(
      base({ pageCount: 10, direction: 'rtl', blankMode: 'beforeBack' }),
    ).booklets[0]
    expect(b2.sheets[0].front.left.slotInfo.logicalPage).toBe(1)
    expect(b2.sheets[0].front.right.slotInfo.logicalPage).toBe(10)
  })

  it('RTL + 短边翻转：镜像公式且背面保持正立', () => {
    const r = impose(base({ direction: 'rtl', flip: 'shortEdge' }))
    const s1 = r.booklets[0].sheets[0]
    expect([s1.front.left.slotInfo.logicalPage, s1.front.right.slotInfo.logicalPage]).toEqual([1, 8])
    expect([s1.back.left.slotInfo.logicalPage, s1.back.right.slotInfo.logicalPage]).toEqual([7, 2])
    expect(s1.back.left.up).toBe(true)
    expect(s1.back.topArrow).toBe('↑')
  })

  it('右翻手工复核：每个补齐槽位都能反查且方向箭头齐全', () => {
    const r = impose(base({ pageCount: 10, direction: 'rtl', blankMode: 'beforeBack' }))
    for (const booklet of r.booklets) {
      for (const slot of booklet.padded) {
        const loc = locateSlot(r, slot.paddedIndex)
        expect(loc).not.toBeNull()
        expect(['↑', '↓']).toContain(loc!.cell.orientationArrow)
        expect(['→', '←']).toContain(loc!.cell.spineArrow)
      }
    }
  })
})

describe('拆册', () => {
  it('autoSplitPoints 按单册张数上限切', () => {
    expect(autoSplitPoints(24, 2)).toEqual([8, 16])
    expect(autoSplitPoints(8, 2)).toEqual([])
    expect(autoSplitPoints(9, 2)).toEqual([8])
  })

  it('10 页、单册 1 张（4 页）自动拆成 3 册，各自独立补白', () => {
    const r = impose(base({ pageCount: 10 }), autoSplitPoints(10, 1))
    expect(r.booklets).toHaveLength(3)
    expect(r.booklets.map((b) => b.realPageCount)).toEqual([4, 4, 2])
    expect(r.booklets.map((b) => b.blankCount)).toEqual([0, 0, 2])
    // 第三册从第 9 页开始，封面角色是逻辑页 9
    expect(r.booklets[2].padded[0].logicalPage).toBe(9)
    expect(r.booklets[2].padded[0].role).toBe('cover')
  })

  it('手工拆分点：上一册尾部空白与下一册开头分页清楚', () => {
    const r = impose(base({ pageCount: 10, blankMode: 'tail' }), [6])
    expect(r.booklets).toHaveLength(2)
    const [b1, b2] = r.booklets
    expect(b1.realPages).toEqual([1, 2, 3, 4, 5, 6])
    expect(b1.blankCount).toBe(2)
    expect(b1.padded.filter((p) => p.blank).every((p) => (p.blankNote ?? '').includes('第1册·'))).toBe(true)
    expect(b2.realPages).toEqual([7, 8, 9, 10])
    expect(b2.blankCount).toBe(0)
    expect(b2.padded[0].logicalPage).toBe(7)
  })

  it('非法拆分点被忽略，合法点排序去重', () => {
    const r = impose(base({ pageCount: 10 }), [0, 10, 6, 6, 3])
    expect(r.booklets.map((b) => b.realPages)).toEqual([
      [1, 2, 3],
      [4, 5, 6],
      [7, 8, 9, 10],
    ])
  })
})
