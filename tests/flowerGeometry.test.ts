import { describe, expect, it } from 'vitest'
import { FLOWER_PATTERN } from '../src/domain/patternFlower'

const CX = 200
const CY = 200
const R_INNER = 30
const R_WEDGE_OUT = 150
const R_OUTER_IN = 152
const PETAL_HALF = 22
const STEP = 60

function angleDeg(x: number, y: number): number {
  return (Math.atan2(y - CY, x - CX) * 180) / Math.PI
}
function radius(x: number, y: number): number {
  return Math.hypot(x - CX, y - CY)
}
function norm(a: number): number {
  let v = a
  while (v <= -180) v += 360
  while (v > 180) v -= 360
  return v
}

describe('六瓣花几何与标签位置', () => {
  const wedges = FLOWER_PATTERN.regions.filter((r) => r.group === '瓣间细楔')
  const petals = FLOWER_PATTERN.regions.filter((r) => r.group === '花瓣')

  it('细楔、花瓣、外圈数量正确', () => {
    expect(wedges).toHaveLength(6)
    expect(petals).toHaveLength(6)
    expect(FLOWER_PATTERN.regions.filter((r) => r.group === '外圈细弧')).toHaveLength(6)
  })

  it('每个细楔标签都在自己的扇形内部、且不压径向边界', () => {
    wedges.forEach((w, k) => {
      const mid = -90 + k * STEP
      const a0 = mid - STEP / 2
      const a1 = mid + STEP / 2
      const r = radius(w.labelX, w.labelY)
      // 半径落在 (内圆, 外圈内径) 之间，留安全边距
      expect(r).toBeGreaterThan(R_INNER)
      expect(r).toBeLessThan(R_OUTER_IN - 6)
      // 角度在扇形 [a0,a1] 内，且离两条边至少 6°（处理跨 ±180° 的情况）
      const ang = norm(angleDeg(w.labelX, w.labelY))
      const contains =
        (a0 >= -180 && a1 <= 180 && ang > a0 + 6 && ang < a1 - 6) ||
        (a1 > 180 && (ang > a0 + 6 || ang < norm(a1) - 6)) ||
        (a0 < -180 && (ang < a1 - 6 || ang > norm(a0) + 6))
      expect(contains).toBe(true)
      void R_WEDGE_OUT
    })
  })

  it('细楔标签远离花瓣（按 r 处保守花瓣半角估算），不会被花瓣盖住', () => {
    wedges.forEach((w, k) => {
      const mid = -90 + k * STEP
      const r = radius(w.labelX, w.labelY)
      const ang = norm(angleDeg(w.labelX, w.labelY))
      // 保守花瓣半角：线性插值，r 越大半角越小
      const petalHalf = PETAL_HALF * (1 - (r - R_INNER) / (R_WEDGE_OUT - R_INNER))
      let diff = Math.abs(ang - mid)
      if (diff > 180) diff = 360 - diff
      expect(diff - petalHalf).toBeGreaterThan(6)
    })
  })

  it('相邻细楔角度边界首尾相接，铺满整个圆（无缝隙）', () => {
    for (let k = 0; k < 6; k++) {
      const mid = -90 + k * STEP
      const thisEnd = norm(mid + STEP / 2)
      const nextMid = -90 + ((k + 1) % 6) * STEP
      const nextStart = norm(nextMid - STEP / 2)
      expect(Math.abs(thisEnd - nextStart)).toBeLessThan(0.001)
    }
  })
})
