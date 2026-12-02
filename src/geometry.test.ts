import { describe, expect, it } from 'vitest'
import {
  aabbGap,
  allowedRotations,
  computeCut,
  findSpot,
  grainOk,
  notchRect,
  placementRect,
  rotatedSize,
  validatePlacement,
} from './geometry'
import type { Board, Placement, SignType } from './types'

const board: Board = {
  id: 'b1',
  name: '测试板',
  w: 400,
  h: 300,
  notches: [{ corner: 'tr', w: 80, h: 60 }],
  holes: [{ x: 200, y: 180, w: 80, h: 60 }],
}

function type(over: Partial<SignType> = {}): SignType {
  return { id: 't1', name: '课名牌', w: 100, h: 40, grain: 'none', color: '#000', count: 1, ...over }
}

function placement(over: Partial<Placement> = {}): Placement {
  return { id: 'p1', typeId: 't1', boardId: 'b1', x: 0, y: 0, rot: 0, ...over }
}

function check(
  rect: { x: number; y: number; w: number; h: number },
  t: SignType,
  rot: 0 | 90 | 180 | 270,
  others: Placement[] = [],
  kerf = 0,
) {
  return validatePlacement(rect, t, rot, board, {
    otherPlacements: others,
    typesById: new Map([[t.id, t]]),
    kerf,
  })
}

describe('几何基础', () => {
  it('90 度旋转交换外形尺寸', () => {
    expect(rotatedSize(100, 40, 90)).toEqual({ w: 40, h: 100 })
    expect(rotatedSize(100, 40, 0)).toEqual({ w: 100, h: 40 })
  })

  it('纹向限制可选方向', () => {
    expect(allowedRotations('horizontal')).toEqual([0, 180])
    expect(allowedRotations('vertical')).toEqual([90, 270])
    expect(allowedRotations('none')).toEqual([0, 90, 180, 270])
    expect(grainOk(90, 'horizontal')).toBe(false)
    expect(grainOk(270, 'vertical')).toBe(true)
  })

  it('缺角矩形贴合对应角', () => {
    expect(notchRect(board, { corner: 'tr', w: 80, h: 60 })).toEqual({ x: 320, y: 0, w: 80, h: 60 })
    expect(notchRect(board, { corner: 'bl', w: 30, h: 20 })).toEqual({ x: 0, y: 280, w: 30, h: 20 })
  })

  it('aabbGap 计算最近间距', () => {
    expect(aabbGap({ x: 0, y: 0, w: 10, h: 10 }, { x: 14, y: 0, w: 10, h: 10 })).toBe(4)
    expect(aabbGap({ x: 0, y: 0, w: 10, h: 10 }, { x: 10, y: 0, w: 10, h: 10 })).toBe(0)
  })
})

describe('摆放校验', () => {
  it('空位合格', () => {
    const v = check({ x: 20, y: 20, w: 100, h: 40 }, type(), 0)
    expect(v.valid).toBe(true)
    expect(v.margins).toEqual({ left: 20, top: 20, right: 280, bottom: 240 })
  })

  it('越界时给出具体边和距离', () => {
    const v = check({ x: -10, y: 280, w: 100, h: 40 }, type(), 0)
    expect(v.valid).toBe(false)
    const outside = v.issues.find((i) => i.kind === 'outside')
    expect(outside?.sides).toEqual(['left', 'bottom'])
    expect(outside?.message).toContain('超出左边 10 mm')
    expect(outside?.message).toContain('超出下边 20 mm')
  })

  it('压到缺角不合格并可定位', () => {
    const v = check({ x: 300, y: 0, w: 100, h: 40 }, type(), 0)
    expect(v.valid).toBe(false)
    expect(v.issues.some((i) => i.kind === 'notch')).toBe(true)
    expect(v.badRects.length).toBeGreaterThan(0)
  })

  it('压到已裁空位不合格', () => {
    const v = check({ x: 210, y: 190, w: 60, h: 30 }, type(), 0)
    expect(v.valid).toBe(false)
    expect(v.issues.some((i) => i.kind === 'hole')).toBe(true)
  })

  it('重叠与裁条间隙不足', () => {
    const t = type()
    const other = placement({ id: 'p2', x: 0, y: 0 })
    const overlap = check({ x: 50, y: 0, w: 100, h: 40 }, t, 0, [other], 4)
    expect(overlap.valid).toBe(false)
    expect(overlap.issues.some((i) => i.kind === 'overlap')).toBe(true)

    const tight = check({ x: 102, y: 0, w: 100, h: 40 }, t, 0, [other], 4)
    expect(tight.valid).toBe(false)
    const kerfIssue = tight.issues.find((i) => i.kind === 'kerf')
    expect(kerfIssue?.gap).toBe(2)

    const ok = check({ x: 104, y: 0, w: 100, h: 40 }, t, 0, [other], 4)
    expect(ok.valid).toBe(true)
  })

  it('纹向不符时明确拒绝', () => {
    const t = type({ grain: 'horizontal' })
    const v = check({ x: 0, y: 0, ...rotatedSize(t.w, t.h, 90) }, t, 90)
    expect(v.valid).toBe(false)
    expect(v.issues[0].kind).toBe('grain')
  })

  it('拖动的牌不会和自己碰撞', () => {
    const t = type()
    const self = placement({ id: 'p1', x: 0, y: 0 })
    const v = validatePlacement({ x: 0, y: 0, w: 100, h: 40 }, t, 0, board, {
      otherPlacements: [self],
      typesById: new Map([[t.id, t]]),
      kerf: 4,
      skipId: 'p1',
    })
    expect(v.valid).toBe(true)
  })
})

describe('自动找位', () => {
  it('避开缺口和空位', () => {
    const t = type()
    const spot = findSpot(t, 0, board, [], new Map([[t.id, t]]), 4, 2)
    expect(spot).not.toBeNull()
    const v = check({ ...spot!, w: t.w, h: t.h }, t, 0)
    expect(v.valid).toBe(true)
    expect(spot!.x).toBeLessThan(320)
  })

  it('放不下时返回 null', () => {
    const big = type({ w: 500, h: 500 })
    expect(findSpot(big, 0, board, [], new Map([[big.id, big]]), 4, 10)).toBeNull()
  })
})

describe('切余料', () => {
  const t = type()
  const types = new Map([[t.id, t]])
  const p1 = placement({ id: 'a', x: 10, y: 10 })
  const p2 = placement({ id: 'b', x: 280, y: 10 }) // 280..380 跨过右侧刀线 x=320

  it('从右边切出余料，标出会经过的牌', () => {
    const cut = computeCut(board, [p1, p2], types, {
      boardId: 'b1',
      direction: 'right',
      thickness: 80,
    })
    expect(cut.offcut).toEqual({ x: 320, y: 0, w: 80, h: 300 })
    expect(cut.remaining).toEqual({ x: 0, y: 0, w: 320, h: 300 })
    expect(cut.crossed.map((c) => c.id)).toEqual(['b'])
    expect(cut.valid).toBe(false)
  })

  it('贴着刀线但没跨过时不算被切到', () => {
    const flush = placement({ id: 'c', x: 300, y: 10 }) // 300..400 跨线
    const safe = placement({ id: 'd', x: 220, y: 10 }) // 220..320 正好贴线
    const cut = computeCut(board, [safe], types, { boardId: 'b1', direction: 'right', thickness: 80 })
    expect(cut.crossed).toHaveLength(0)
    expect(cut.valid).toBe(true)

    const cut2 = computeCut(board, [flush], types, { boardId: 'b1', direction: 'right', thickness: 80 })
    expect(cut2.crossed.map((c) => c.id)).toEqual(['c'])
  })

  it('刀线切过缺角时报冲突', () => {
    // 右上缺角宽 80，正好在 x 320..400；从右边切 100 -> 刀线 x=300 不碰缺角
    const cutA = computeCut(board, [], types, { boardId: 'b1', direction: 'right', thickness: 100 })
    expect(cutA.featureConflicts).toHaveLength(0)
    // 从顶边切 30 -> 刀线 y=30，横穿右上缺角
    const cutB = computeCut(board, [], types, { boardId: 'b1', direction: 'top', thickness: 30 })
    expect(cutB.featureConflicts.length).toBeGreaterThan(0)
  })

  it('余料里完整包含的牌会跟着搬走', () => {
    const inside = placement({ id: 'e', x: 330, y: 200, rot: 0 })
    const small = type({ id: 't2', w: 60, h: 30 })
    types.set('t2', small)
    inside.typeId = 't2'
    const cut = computeCut(board, [inside], types, {
      boardId: 'b1',
      direction: 'right',
      thickness: 80,
    })
    expect(cut.carried.map((c) => c.id)).toEqual(['e'])
    expect(cut.crossed).toHaveLength(0)
  })

  it('裁条过宽时报错', () => {
    const cut = computeCut(board, [], types, { boardId: 'b1', direction: 'right', thickness: 395 })
    expect(cut.error).toContain('不足')
    expect(cut.valid).toBe(false)
  })

  it('四个方向的余料都贴着对应的边', () => {
    const left = computeCut(board, [], types, { boardId: 'b1', direction: 'left', thickness: 50 })
    expect(left.offcut).toEqual({ x: 0, y: 0, w: 50, h: 300 })
    const top = computeCut(board, [], types, { boardId: 'b1', direction: 'top', thickness: 50 })
    expect(top.offcut).toEqual({ x: 0, y: 0, w: 400, h: 50 })
    const bottom = computeCut(board, [], types, { boardId: 'b1', direction: 'bottom', thickness: 50 })
    expect(bottom.offcut).toEqual({ x: 0, y: 250, w: 400, h: 50 })
  })

  it('摆放矩形随之旋转', () => {
    const t90 = placement({ rot: 90 })
    expect(placementRect(t90, type())).toEqual({ x: 0, y: 0, w: 40, h: 100 })
  })
})
