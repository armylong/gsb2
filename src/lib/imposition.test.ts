import { describe, expect, it } from 'vitest'
import {
  buildReaderSpreads,
  buildSequence,
  buildVolumes,
  ceilToMultiple4,
  defaultVolumeSizes,
  imposeSequence,
  locatePage,
  type ImpositionConfig,
} from './imposition'

const baseConfig = (over: Partial<ImpositionConfig> = {}): ImpositionConfig => ({
  pageCount: 8,
  direction: 'ltr',
  flipAxis: 'vertical',
  blankPlacement: 'tail',
  maxSheetsPerVolume: 10,
  volumeSizes: [],
  ...over,
})

const slots = (side: { left: { ref: { slot: number } }; right: { ref: { slot: number } } }) => [
  side.left.ref.slot,
  side.right.ref.slot,
]

describe('ceilToMultiple4', () => {
  it('向上取到 4 的倍数', () => {
    expect(ceilToMultiple4(1)).toBe(4)
    expect(ceilToMultiple4(8)).toBe(8)
    expect(ceilToMultiple4(10)).toBe(12)
  })
})

describe('8 页基准(ltr,竖翻)', () => {
  const vol = buildVolumes(baseConfig())[0]

  it('不加白,两张纸', () => {
    expect(vol.sequence.length).toBe(8)
    expect(vol.blanks).toHaveLength(0)
    expect(vol.sheets).toHaveLength(2)
  })

  it('第一张:正面 [8,1],反面 [2,7]', () => {
    const s0 = vol.sheets[0]
    expect(slots(s0.front)).toEqual([8, 1])
    expect(slots(s0.back)).toEqual([2, 7])
  })

  it('第二张:正面 [6,3],反面 [4,5]', () => {
    const s1 = vol.sheets[1]
    expect(slots(s1.front)).toEqual([6, 3])
    expect(slots(s1.back)).toEqual([4, 5])
  })

  it('ltr 下内口均朝向中缝(左面板右边、右面板左边)', () => {
    for (const sheet of vol.sheets) {
      expect(sheet.front.left.gutterEdge).toBe('right')
      expect(sheet.front.right.gutterEdge).toBe('left')
      expect(sheet.back.left.gutterEdge).toBe('right')
      expect(sheet.back.right.gutterEdge).toBe('left')
    }
  })

  it('竖翻时正反面朝向都朝上', () => {
    for (const sheet of vol.sheets) {
      expect(sheet.front.left.orientationDeg).toBe(0)
      expect(sheet.back.left.orientationDeg).toBe(0)
    }
  })

  it('每个真实页恰好出现一次', () => {
    const pages = vol.sheets
      .flatMap((s) => [s.front.left, s.front.right, s.back.left, s.back.right])
      .map((p) => p.ref.page)
      .sort((a, b) => (a ?? 0) - (b ?? 0))
    expect(pages).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
  })
})

describe('横翻(翻短边)', () => {
  it('背面朝向旋转 180°', () => {
    const vol = buildVolumes(baseConfig({ flipAxis: 'horizontal' }))[0]
    expect(vol.sheets[0].front.left.orientationDeg).toBe(0)
    expect(vol.sheets[0].back.left.orientationDeg).toBe(180)
    expect(vol.sheets[0].back.right.orientationDeg).toBe(180)
  })
})

describe('10 页补白', () => {
  it('尾部补白:空白落在 11、12 槽位,首页仍与封底同张', () => {
    const vol = buildVolumes(baseConfig({ pageCount: 10, blankPlacement: 'tail' }))[0]
    expect(vol.sequence.length).toBe(12)
    expect(vol.blanks.map((b) => b.slot)).toEqual([11, 12])
    const s0 = vol.sheets[0]
    expect(slots(s0.front)).toEqual([12, 1])
    expect(slots(s0.back)).toEqual([2, 11])
    // 真实页编号不变
    expect(vol.sequence.map((r) => r.page).filter(Boolean)).toEqual(
      Array.from({ length: 10 }, (_, i) => i + 1),
    )
  })

  it('封底前补白:页 10 仍是封底并与封面同张,空白夹在 9 和 10 之间', () => {
    const vol = buildVolumes(
      baseConfig({ pageCount: 10, blankPlacement: 'beforeBackCover' }),
    )[0]
    expect(vol.sequence.map((r) => r.page)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, null, null, 10])
    const s0 = vol.sheets[0]
    expect(slots(s0.front)).toEqual([12, 1]) // 槽位 12 = 页 10
    expect(s0.front.left.ref.page).toBe(10)
    expect(slots(s0.back)).toEqual([2, 11])
    // 空白在槽位 10、11,分别落在第 1 张正面左、第 0 张反面右
    expect(vol.sheets[1].front.left.ref.blank).toBe(true)
    expect(vol.sheets[0].back.right.ref.blank).toBe(true)
  })

  it('补白数量正确:9 页补 3 页,12 页不补', () => {
    expect(buildVolumes(baseConfig({ pageCount: 9 }))[0].blanks).toHaveLength(3)
    expect(buildVolumes(baseConfig({ pageCount: 12 }))[0].blanks).toHaveLength(0)
  })
})

describe('右翻(rtl)', () => {
  const vol = buildVolumes(baseConfig({ direction: 'rtl' }))[0]

  it('整版左右镜像:第一张正面 [1,8],反面 [7,2]', () => {
    expect(slots(vol.sheets[0].front)).toEqual([1, 8])
    expect(slots(vol.sheets[0].back)).toEqual([7, 2])
  })

  it('中缝方向恒朝版面中央(左面板右边、右面板左边),与方向无关', () => {
    expect(vol.sheets[0].front.left.gutterEdge).toBe('right')
    expect(vol.sheets[0].front.right.gutterEdge).toBe('left')
    expect(vol.sheets[0].back.left.gutterEdge).toBe('right')
    expect(vol.sheets[0].back.right.gutterEdge).toBe('left')
  })

  it('10 页 rtl + 封底前补白,封面页 1 与封底页 10 仍同张正面', () => {
    const v = buildVolumes(
      baseConfig({ pageCount: 10, direction: 'rtl', blankPlacement: 'beforeBackCover' }),
    )[0]
    expect(v.sheets[0].front.left.ref.page).toBe(1)
    expect(v.sheets[0].front.right.ref.page).toBe(10)
  })
})

describe('读者翻页预览', () => {
  it('ltr:封面在右,跨页连续,封底在左', () => {
    const vol = buildVolumes(baseConfig())[0]
    const spreads = buildReaderSpreads(vol, 'ltr')
    const pages = spreads.map((s) => [s.left?.page ?? null, s.right?.page ?? null])
    expect(pages).toEqual([
      [null, 1],
      [2, 3],
      [4, 5],
      [6, 7],
      [8, null],
    ])
  })

  it('rtl:封面在左,跨页左右对调,封底在右', () => {
    const vol = buildVolumes(baseConfig({ direction: 'rtl' }))[0]
    const spreads = buildReaderSpreads(vol, 'rtl')
    const pages = spreads.map((s) => [s.left?.page ?? null, s.right?.page ?? null])
    expect(pages).toEqual([
      [1, null],
      [3, 2],
      [5, 4],
      [7, 6],
      [null, 8],
    ])
  })

  it('补白页在翻页预览中保持加白后的位置', () => {
    const vol = buildVolumes(baseConfig({ pageCount: 10 }))[0]
    const spreads = buildReaderSpreads(vol, 'ltr')
    // 倒数第二个展口:真实页 10 在左,空白在右;封底展口左为空白
    const penultimate = spreads.at(-2)!
    expect(penultimate.left?.page).toBe(10)
    expect(penultimate.right?.blank).toBe(true)
    expect(spreads.at(-1)!.left?.blank).toBe(true)
  })
})

describe('页面定位', () => {
  it('能找到任意页的纸张、面、位置与中缝方向', () => {
    const vols = buildVolumes(baseConfig())
    expect(locatePage(vols, 1)).toMatchObject({
      volume: 0,
      sheetIndex: 0,
      side: 'front',
      position: 'right',
      gutterEdge: 'left',
    })
    expect(locatePage(vols, 7)).toMatchObject({ volume: 0, sheetIndex: 0, side: 'back' })
    expect(locatePage(vols, 999)).toBeNull()
  })

  it('rtl 下封面定位在正面左面板', () => {
    const vols = buildVolumes(baseConfig({ direction: 'rtl' }))
    expect(locatePage(vols, 1)?.position).toBe('left')
  })
})

describe('分册', () => {
  it('默认按单册张数上限拆分,12 页 / 上限 2 张恰好分两册且无需补白', () => {
    const vols = buildVolumes(baseConfig({ pageCount: 12, maxSheetsPerVolume: 2 }))
    expect(vols).toHaveLength(2)
    expect(vols[0].realPages).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(vols[1].realPages).toEqual([9, 10, 11, 12])
    expect(vols[0].blanks).toHaveLength(0)
    expect(vols[1].blanks).toHaveLength(0)
  })

  it('中间册非 4 的倍数时只在尾部补白,与下一册开头页号分清', () => {
    const vols = buildVolumes(
      baseConfig({ pageCount: 14, maxSheetsPerVolume: 2, volumeSizes: [6, 8] }),
    )
    expect(vols[0].realPages).toEqual([1, 2, 3, 4, 5, 6])
    expect(vols[0].blanks).toHaveLength(2)
    expect(vols[0].blankPlacement).toBe('tail')
    expect(vols[0].sequence.slice(-2).every((r) => r.blank)).toBe(true)
    expect(vols[1].realPages[0]).toBe(7)
    // 下一册开头是真实页,不与上一册空白混淆
    expect(vols[1].sequence[0].page).toBe(7)
    expect(vols[1].sequence[0].blank).toBe(false)
  })

  it('默认拆分算法对任意页数给出和为总页数的方案', () => {
    for (const pc of [1, 4, 7, 8, 9, 16, 17, 33]) {
      const sizes = defaultVolumeSizes(pc, 2)
      expect(sizes.reduce((a, b) => a + b, 0)).toBe(pc)
      expect(sizes.slice(0, -1).every((s) => s === 8)).toBe(true)
    }
  })

  it('自定义拆分点:上一册尾部空白与下一册开头页号分清', () => {
    const vols = buildVolumes(
      baseConfig({ pageCount: 10, maxSheetsPerVolume: 2, volumeSizes: [6, 4] }),
    )
    expect(vols[0].realPages.at(-1)).toBe(6)
    expect(vols[0].blanks).toHaveLength(2)
    expect(vols[0].blanks.every((b) => b.volume === 0)).toBe(true)
    expect(vols[1].realPages[0]).toBe(7)
    expect(vols[1].realPages).toEqual([7, 8, 9, 10])
  })

  it('超过张数上限的册被标记 exceedsLimit', () => {
    const vols = buildVolumes(
      baseConfig({ pageCount: 12, maxSheetsPerVolume: 2, volumeSizes: [12] }),
    )
    expect(vols[0].exceedsLimit).toBe(true)
  })

  it('各册拼版独立且全局页号不重复', () => {
    const vols = buildVolumes(baseConfig({ pageCount: 18, maxSheetsPerVolume: 2 }))
    const allPages = vols.flatMap((v) => v.sequence.map((r) => r.page)).filter(Boolean)
    expect(allPages.sort((a, b) => a! - b!)).toEqual(
      Array.from({ length: 18 }, (_, i) => i + 1),
    )
  })

  it('分数/非法拆分值被过滤,和不匹配时回退自动方案', () => {
    const vols = buildVolumes(
      baseConfig({ pageCount: 8, maxSheetsPerVolume: 2, volumeSizes: [2.5, 5.5] }),
    )
    // Math.floor 后 [2,5] 和为 7 ≠ 8 → 回退自动 [8]
    expect(vols).toHaveLength(1)
    expect(vols[0].realPages).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
  })

  it('含 0 或负数的拆分值被剔除', () => {
    const vols = buildVolumes(
      baseConfig({ pageCount: 8, maxSheetsPerVolume: 2, volumeSizes: [4, 0, -2, 4] }),
    )
    // 过滤后 [4,4],和为 8,生效
    expect(vols).toHaveLength(2)
    expect(vols.map((v) => v.realPages.length)).toEqual([4, 4])
  })
})

describe('buildSequence 直接验证', () => {
  it('封底前补白保留真实页编号与顺序', () => {
    const seq = buildSequence([1, 2, 3, 4, 5], 'beforeBackCover', 0)
    expect(seq.map((r) => r.page)).toEqual([1, 2, 3, 4, null, null, null, 5])
    expect(seq.filter((r) => r.blank).every((r) => r.label.includes('B1'))).toBe(true)
  })

  it('imposeSequence 槽位不越界', () => {
    const seq = buildSequence([1, 2, 3], 'tail', 0)
    const sheet = imposeSequence(seq, 'ltr', 'vertical', 0)
    const allSlots = [
      sheet.front.left.ref.slot,
      sheet.front.right.ref.slot,
      sheet.back.left.ref.slot,
      sheet.back.right.ref.slot,
    ]
    expect(allSlots.every((s) => s >= 1 && s <= 4)).toBe(true)
  })
})
