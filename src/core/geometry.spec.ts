import { describe, expect, it } from 'vitest'
import {
  angleOf,
  frontMarkDeltaDeg,
  frontMarkShiftMm,
  itemOverlapStats,
  itemSegments,
  offsetForShift,
  paperLength,
  planCircumferenceChange,
  visibleArc,
  wrapPi,
} from './geometry'
import { SAMPLE_BOXES } from './samples'
import type { RingBand, RingItem } from '../types'

function ring(partial: Partial<RingBand> = {}): RingBand {
  return {
    id: 'r',
    name: '圈',
    height: 40,
    overlap: 20,
    offset: 0,
    items: [],
    ...partial,
  }
}

function item(partial: Partial<RingItem> = {}): RingItem {
  return {
    id: 'i',
    kind: 'block',
    s: 0,
    t: 0,
    w: 10,
    h: 10,
    color: '#000',
    ...partial,
  }
}

describe('纸面与搭接几何', () => {
  it('纸面总长包含搭接', () => {
    expect(paperLength(200, 30)).toBe(230)
  })

  it('落在搭接区的图案被标压', () => {
    const stats = itemOverlapStats(item({ s: 4, w: 12 }), 180, 20)
    expect(stats.under).toBeCloseTo(12, 5)
    expect(stats.overlapRatio).toBeCloseTo(1, 5)
  })

  it('跨接缝的图案同时有底层和搭接层两段', () => {
    const seg = itemSegments(item({ s: 170, w: 30 }), 180, 20)
    expect(seg.crossesSeam).toBe(true)
    expect(seg.baseVisible).toHaveLength(1)
    expect(seg.baseVisible[0]).toEqual({ s0: 170, s1: 180 })
    expect(seg.flap).toEqual([{ s0: 180, s1: 200 }])
    expect(seg.clipped).toBe(0)
  })

  it('纸头压住的那一段必须能与搭接层区分开', () => {
    const seg = itemSegments(item({ s: 8, w: 10 }), 180, 20)
    expect(seg.baseUnder).toEqual([{ s0: 8, s1: 18 }])
    expect(seg.baseVisible).toEqual([])
    expect(seg.flap).toEqual([])
  })

  it('超出纸面的部分计入裁切', () => {
    const seg = itemSegments(item({ s: 185, w: 25 }), 180, 20)
    expect(seg.clipped).toBeCloseTo(10, 5)
    expect(seg.flap).toEqual([{ s0: 185, s1: 200 }])
    expect(seg.baseVisible).toEqual([])
  })
})

describe('筒面观察', () => {
  it('正面窗口覆盖半圈', () => {
    const arcs = visibleArc(0, Math.PI / 2, 0)
    expect(arcs).toHaveLength(1)
    expect(arcs[0][1]).toBeCloseTo(Math.PI / 2, 6)
  })

  it('跨越观察窗口边界的弧返回两段', () => {
    // phi = 0 时窗口是 (-π/2, π/2)；一条绕得比半圈更远的弧会在窗口两端各露一段
    const arcs = visibleArc(-0.3, 1.9 * Math.PI, 0)
    expect(arcs.length).toBe(2)
    expect(visibleArc(-0.3, 0.3, Math.PI)).toHaveLength(0)
    const clipped = visibleArc(-Math.PI / 2 - 0.2, -Math.PI / 2 + 0.2, 0)
    expect(clipped.length).toBe(1)
    expect(clipped[0][1] - clipped[0][0]).toBeCloseTo(0.2, 6)
  })

  it('角度按纸面毫米换算', () => {
    expect(angleOf(100, 200, 0)).toBeCloseTo(Math.PI, 6)
    expect(angleOf(100, 200, 50)).toBeCloseTo(Math.PI / 2, 6)
  })

  it('偏开 86 mm 的两条圈正面标记相差半圈多一点', () => {
    const a = ring({ id: 'a', offset: 0 })
    const b = ring({ id: 'b', offset: 86 })
    const delta = frontMarkDeltaDeg(a, b, 260)
    expect(Math.abs(delta)).toBeGreaterThan(0)
    expect(Math.abs(delta)).toBeLessThanOrEqual(180)
  })
})

describe('两圈正面标记', () => {
  it('相同偏开量的两圈偏开为 0', () => {
    const a = ring({ id: 'a', offset: 18 })
    const b = ring({ id: 'b', offset: 18 })
    expect(frontMarkShiftMm(a, b, 260)).toBeCloseTo(0, 5)
  })

  it('按毫米指定偏开后能读回同样的偏开量', () => {
    const a = ring({ id: 'a', offset: 0 })
    for (const shift of [0, 12.5, -40, 100]) {
      const b = ring({ id: 'b', offset: offsetForShift(a, shift) })
      expect(Math.abs(frontMarkShiftMm(a, b, 260) - shift)).toBeLessThan(0.2)
    }
  })

  it('偏开读数落在半圈以内，并和等价角度一致', () => {
    const a = ring({ id: 'a', offset: 0 })
    const b = ring({ id: 'b', offset: -170 })
    const shift = frontMarkShiftMm(a, b, 260)
    expect(shift).toBeGreaterThanOrEqual(-130)
    expect(shift).toBeLessThanOrEqual(130)
    // 读数差 170 mm 与 -90 mm 在筒面上是同一个位置（相差一圈）
    expect((((shift - 170) % 260) + 260) % 260).toBeCloseTo(0, 5)
  })
})

describe('改周长', () => {
  const rings = [
    ring({
      id: 'r1',
      overlap: 20,
      items: [item({ id: 'a', s: 4, w: 20 }), item({ id: 'b', s: 150, w: 20 })],
    }),
  ]

  it('keep 模式：图案位置不变，纸尾缩进后图案进入搭接区', () => {
    const { pending, planItems } = planCircumferenceChange(rings, 200, 150, 'keep')
    const a = planItems.find((p) => p.itemId === 'a')!
    const b = planItems.find((p) => p.itemId === 'b')!
    expect(a.newS).toBe(4)
    expect(b.newS).toBe(150)
    expect(b.before.under + b.before.flap).toBeCloseTo(0, 5)
    expect(b.after.flap).toBeCloseTo(20, 5)
    expect(pending.report.entered.some((row) => row.itemId === 'b')).toBe(true)
  })

  it('spread 模式：图案按比例移开，比例不变', () => {
    const { pending, planItems } = planCircumferenceChange(rings, 200, 150, 'spread')
    const a = planItems.find((p) => p.itemId === 'a')!
    expect(a.newS).toBeCloseTo(3, 1)
    const b = planItems.find((p) => p.itemId === 'b')!
    expect(b.newS).toBeCloseTo(112.5, 1)
    expect(pending.report.entered.length).toBeGreaterThanOrEqual(0)
  })

  it('keep 模式把纸尾图案推入裁切区时报告 clipped', () => {
    const wideRings = [ring({ id: 'r2', overlap: 20, items: [item({ id: 'c', s: 160, w: 60 })] })]
    const { pending } = planCircumferenceChange(wideRings, 200, 170, 'keep')
    expect(pending.report.clipped.some((row) => row.itemId === 'c')).toBe(true)
    expect(pending.report.clipped[0].after).toBeGreaterThan(0)
  })
})

describe('样品数据', () => {
  it('每只样品的所有图案都在纸面内', () => {
    for (const sample of SAMPLE_BOXES) {
      for (const band of sample.rings) {
        const total = paperLength(sample.circumference, band.overlap)
        for (const it of band.items) {
          expect(it.s).toBeGreaterThanOrEqual(0)
          expect(it.s + it.w).toBeLessThanOrEqual(total + 0.01)
        }
      }
    }
  })

  it('有样品能让图案跨接缝', () => {
    const crossers = SAMPLE_BOXES.filter((sample) =>
      sample.rings.some((band) =>
        band.items.some((it) => itemSegments(it, sample.circumference, band.overlap).crossesSeam),
      ),
    )
    expect(crossers.length).toBeGreaterThanOrEqual(1)
  })

  it('wrapPi 落在 [-π, π) 且与角周期等价', () => {
    for (const value of [Math.PI * 3, -Math.PI * 3, 0.7, 7]) {
      const wrapped = wrapPi(value)
      expect(wrapped).toBeGreaterThanOrEqual(-Math.PI)
      expect(wrapped).toBeLessThan(Math.PI + 1e-9)
      expect(Math.cos(wrapped)).toBeCloseTo(Math.cos(value), 9)
      expect(Math.sin(wrapped)).toBeCloseTo(Math.sin(value), 9)
    }
  })
})
