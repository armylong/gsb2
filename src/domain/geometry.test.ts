import { describe, expect, it } from 'vitest'
import {
  BOARD_W,
  expectedNextDir,
  holePoint,
  makeHoles,
  pointOnSide,
  segmentSide,
  sideAfterStitch,
  sideBeforeStitch,
} from './geometry'
import type { Stitch } from './types'

function s(holeId: number, dir: 'down' | 'up'): Stitch {
  return { id: `s-${holeId}-${dir}`, holeId, dir }
}

describe('makeHoles 编号', () => {
  it('按行从 1 连续编号', () => {
    const holes = makeHoles(5, 4)
    expect(holes).toHaveLength(20)
    expect(holes[0]).toEqual({ id: 1, col: 0, row: 0 })
    expect(holes[5]).toEqual({ id: 6, col: 0, row: 1 })
    expect(holes[19]).toEqual({ id: 20, col: 4, row: 3 })
  })
})

describe('翻面左右镜像', () => {
  it('反面 x 坐标为正面对侧,y 不变', () => {
    const holes = makeHoles(5, 4)
    const leftTop = holes[0] // 1 号孔,正面左上角
    const front = pointOnSide(leftTop, 5, 4, 'front')
    const back = pointOnSide(leftTop, 5, 4, 'back')
    expect(back.x).toBeCloseTo(BOARD_W - front.x)
    expect(back.y).toBeCloseTo(front.y)
  })

  it('同一行最左与最右的孔,翻面后水平位置互换', () => {
    const holes = makeHoles(5, 4)
    const h1 = holes[0]
    const h5 = holes[4]
    const f1 = holePoint(h1, 5, 4)
    const b5 = pointOnSide(h5, 5, 4, 'back')
    expect(b5.x).toBeCloseTo(f1.x)
    expect(b5.y).toBeCloseTo(f1.y)
  })
})

describe('正反面推导', () => {
  const stitches = [s(1, 'down'), s(2, 'up'), s(3, 'down')]

  it('下针后线头在反面,挑上后线头在正面', () => {
    expect(sideAfterStitch(stitches[0])).toBe('back')
    expect(sideAfterStitch(stitches[1])).toBe('front')
  })

  it('下针前的线头面取上一针的结果', () => {
    expect(sideBeforeStitch(stitches, 0)).toBeNull()
    expect(sideBeforeStitch(stitches, 1)).toBe('back')
    expect(sideBeforeStitch(stitches, 2)).toBe('front')
  })

  it('线段所在面由前一针方向决定', () => {
    expect(segmentSide(stitches[0], stitches[1])).toBe('back')
    expect(segmentSide(stitches[1], stitches[2])).toBe('front')
  })

  it('期望的下一针方向与上一针相反', () => {
    expect(expectedNextDir([])).toBeNull()
    expect(expectedNextDir(stitches)).toBe('up')
    expect(expectedNextDir([s(1, 'up')])).toBe('down')
  })
})
